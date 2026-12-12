/**
 * Aggressor-side classification — Lee-Ready (quote rule primary,
 * tick rule fallback). Output is ALWAYS provenance "inferred":
 * US equity tape data has no exchange-reported aggressor flag.
 *
 * Neutral handling: inside-spread trades with no tick direction are
 * classified "neutral" — counted in total volume, excluded from delta
 * by default (aggregator config), and surfaced via per-bar
 * unclassified % so inference quality is never hidden.
 */
import type { QuoteEvent, TradeEvent } from "./types";

export type AggressorSide = "buy" | "sell" | "neutral";
export type ClassifyMethod = "quote" | "tick" | "none";

export interface Classification {
  side: AggressorSide;
  method: ClassifyMethod;
  provenance: "inferred";
}

const INELIGIBLE_CONDITIONS = new Set([
  "late",
  "out-of-sequence",
  "bust",
  "cancel",
  "correction",
]);

/**
 * Trade-condition eligibility filter. Late/out-of-sequence prints and
 * busts/cancels/corrections are excluded from live bars (a correction
 * path applies them explicitly in a later phase). Form T / extended
 * prints are eligible and flagged via TradeEvent.extendedHours.
 */
export function isEligibleTrade(trade: TradeEvent): boolean {
  if (!(trade.price > 0) || !(trade.size > 0)) return false;
  for (const c of trade.conditions ?? []) {
    if (INELIGIBLE_CONDITIONS.has(c.toLowerCase())) return false;
  }
  return true;
}

/** Stateful per-symbol classifier (prevailing quote + tick direction). */
export class AggressorClassifier {
  private quote: QuoteEvent | null = null;
  private lastPrice: number | null = null;
  private lastDirection: "buy" | "sell" | null = null;

  onQuote(q: QuoteEvent): void {
    if (q.bid > 0 && q.ask >= q.bid) this.quote = q;
  }

  classify(trade: TradeEvent): Classification {
    const q = this.quote;
    let result: Classification;
    if (q && trade.price >= q.ask) {
      result = { side: "buy", method: "quote", provenance: "inferred" };
    } else if (q && trade.price <= q.bid) {
      result = { side: "sell", method: "quote", provenance: "inferred" };
    } else if (this.lastPrice !== null && trade.price > this.lastPrice) {
      result = { side: "buy", method: "tick", provenance: "inferred" };
    } else if (this.lastPrice !== null && trade.price < this.lastPrice) {
      result = { side: "sell", method: "tick", provenance: "inferred" };
    } else if (this.lastPrice !== null && this.lastDirection !== null) {
      // Zero tick: carry previous direction (Lee-Ready).
      result = {
        side: this.lastDirection,
        method: "tick",
        provenance: "inferred",
      };
    } else {
      result = { side: "neutral", method: "none", provenance: "inferred" };
    }
    if (this.lastPrice !== null && trade.price !== this.lastPrice) {
      this.lastDirection = trade.price > this.lastPrice ? "buy" : "sell";
    }
    this.lastPrice = trade.price;
    return result;
  }

  reset(): void {
    this.quote = null;
    this.lastPrice = null;
    this.lastDirection = null;
  }
}
