/**
 * Deterministic SIMULATED fixture data for Phase 1 development/QA.
 *
 * This is synthetic data generated from a seed — it is labelled
 * SIMULATED in the UI at all times and must never be presented as
 * live or recorded market data. It exists so the engine, renderer
 * and replay parity can be built and tested before real data access
 * (dxFeed partner / IQFeed developer) lands.
 *
 * Scenario: low-float penny runner "SIMX", Fri 2026-12-11 ET.
 *  - Premarket ramp $1.20 → $1.85 on expanding volume
 *  - RTH open drive, HOD breakout through $2.00
 *  - Absorption episode near $2.48–$2.50 (heavy aggressive buying,
 *    price stalls) then failure/pullback toward VWAP
 *  - Second push attempt late morning
 * Includes odd lots, midpoint (neutral) prints, wide-spread moments,
 * and a few late/bust prints that the eligibility filter must drop.
 *
 * Recorded-format drop-in: parseRecordedTicks() reads JSON Lines with
 * one normalized event per line (the same shape as TradeEvent /
 * QuoteEvent) so real recorded sessions can replace the generator
 * without touching the engine.
 */
import type { MarketEvent, QuoteEvent, TradeEvent } from "./types";

export const FIXTURE_SYMBOL = "SIMX";
export const FIXTURE_LABEL = "SIMULATED fixture — not market data";

/** 2026-12-11 04:00 ET = 09:00 UTC (EST). */
export const FIXTURE_SESSION_START = Date.UTC(2026, 11, 11, 9, 0, 0);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PhaseSpec {
  /** minutes from 04:00 ET */
  fromMin: number;
  toMin: number;
  startPrice: number;
  endPrice: number;
  tradesPerMin: number;
  buyBias: number; // 0..1 probability a trade lifts the ask
  avgSize: number;
  spread: number;
  /** price ceiling where aggressive buying gets absorbed */
  absorbAt?: number;
}

const PHASES: PhaseSpec[] = [
  { fromMin: 0, toMin: 150, startPrice: 1.2, endPrice: 1.42, tradesPerMin: 6, buyBias: 0.58, avgSize: 300, spread: 0.02 },
  { fromMin: 150, toMin: 330, startPrice: 1.42, endPrice: 1.85, tradesPerMin: 18, buyBias: 0.64, avgSize: 450, spread: 0.02 },
  { fromMin: 330, toMin: 345, startPrice: 1.85, endPrice: 2.18, tradesPerMin: 90, buyBias: 0.72, avgSize: 700, spread: 0.01 },
  { fromMin: 345, toMin: 375, startPrice: 2.18, endPrice: 2.5, tradesPerMin: 70, buyBias: 0.66, avgSize: 650, spread: 0.01, absorbAt: 2.5 },
  { fromMin: 375, toMin: 420, startPrice: 2.5, endPrice: 2.22, tradesPerMin: 55, buyBias: 0.38, avgSize: 600, spread: 0.02 },
  { fromMin: 420, toMin: 480, startPrice: 2.22, endPrice: 2.44, tradesPerMin: 40, buyBias: 0.6, avgSize: 500, spread: 0.01 },
];

export function generateFixtureEvents(seed = 20261211): MarketEvent[] {
  const rand = mulberry32(seed);
  const events: MarketEvent[] = [];
  let seq = 0;
  const id = () => `sim-${seq++}`;

  for (const phase of PHASES) {
    const minutes = phase.toMin - phase.fromMin;
    const totalTrades = Math.round(minutes * phase.tradesPerMin);
    for (let i = 0; i < totalTrades; i++) {
      const frac = totalTrades === 1 ? 0 : i / (totalTrades - 1);
      const minute = phase.fromMin + frac * minutes;
      const ts =
        FIXTURE_SESSION_START + Math.round(minute * 60_000 + rand() * 900);
      const drift =
        phase.startPrice + (phase.endPrice - phase.startPrice) * frac;
      const noise = (rand() - 0.5) * 0.03;
      let mid = Math.max(0.05, drift + noise);
      if (phase.absorbAt && mid > phase.absorbAt - 0.02) {
        // Absorption: price pinned just under the ceiling despite buying.
        mid = phase.absorbAt - 0.01 - rand() * 0.02;
      }
      const half = phase.spread / 2;
      const bid = Math.round((mid - half) * 100) / 100;
      const ask = Math.round((mid + half) * 100) / 100;
      const quote: QuoteEvent = {
        kind: "quote",
        id: id(),
        symbol: FIXTURE_SYMBOL,
        ts: ts - 50,
        bid,
        ask: Math.max(ask, bid + 0.01),
        bidSize: Math.round(100 + rand() * 4000),
        askSize: Math.round(100 + rand() * 4000),
        venue: "SIM",
        provenance: "simulated",
      };
      events.push(quote);

      const roll = rand();
      let price: number;
      if (roll < phase.buyBias) price = quote.ask;
      else if (roll < phase.buyBias + 0.32) price = quote.bid;
      else price = Math.round(((quote.bid + quote.ask) / 2) * 1000) / 1000; // midpoint → neutral/tick
      const size = Math.max(
        1,
        Math.round(phase.avgSize * (0.1 + Math.pow(rand(), 2) * 3)),
      );
      const extended = minute < 330;
      const trade: TradeEvent = {
        kind: "trade",
        id: id(),
        symbol: FIXTURE_SYMBOL,
        ts,
        price,
        size,
        venue: "SIM",
        conditions: extended ? ["form-t"] : [],
        extendedHours: extended,
        provenance: "simulated",
      };
      events.push(trade);

      // Occasional ineligible prints the filter must drop.
      if (rand() < 0.004) {
        events.push({
          ...trade,
          id: id(),
          ts: ts + 10,
          conditions: [rand() < 0.5 ? "late" : "bust"],
        });
      }
    }
  }
  events.sort((a, b) => a.ts - b.ts);
  return events;
}

/**
 * Parse recorded ticks (JSON Lines, one normalized event per line).
 * Lines starting with # are comments. Invalid lines throw with the
 * line number — recorded data must never be silently mangled.
 */
export function parseRecordedTicks(jsonl: string): MarketEvent[] {
  const out: MarketEvent[] = [];
  const lines = jsonl.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      throw new Error(`recorded ticks: invalid JSON on line ${i + 1}`);
    }
    const ev = obj as Partial<MarketEvent>;
    if (
      (ev.kind !== "trade" && ev.kind !== "quote" && ev.kind !== "book") ||
      typeof ev.id !== "string" ||
      typeof ev.symbol !== "string" ||
      typeof ev.ts !== "number"
    ) {
      throw new Error(`recorded ticks: malformed event on line ${i + 1}`);
    }
    out.push(ev as MarketEvent);
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}
