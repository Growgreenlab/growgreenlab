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
 * Phase 1.1 tape realism: trades arrive as a clustered point process
 * (bursts at the breakout/absorption, lulls in quiet premarket),
 * spread tightens in bursts and widens in lulls, sizes are
 * heavy-tailed with occasional block prints, and the mid price is a
 * momentum random walk pulled toward each phase target — so playback
 * breathes like a real penny tape instead of metronome spacing.
 * Still fully deterministic from the seed; replay parity unchanged.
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
  /** mean trades per minute before burst modulation */
  tradesPerMin: number;
  buyBias: number; // 0..1 probability a trade lifts the ask
  avgSize: number;
  /** price ceiling where aggressive buying gets absorbed */
  absorbAt?: number;
  /** hard cap for the mid price in this phase (keeps HOD honest) */
  capMid?: number;
}

const PHASES: PhaseSpec[] = [
  { fromMin: 0, toMin: 150, startPrice: 1.2, endPrice: 1.42, tradesPerMin: 14, buyBias: 0.58, avgSize: 220, capMid: 1.5 },
  { fromMin: 150, toMin: 330, startPrice: 1.42, endPrice: 1.85, tradesPerMin: 55, buyBias: 0.64, avgSize: 280, capMid: 1.9 },
  { fromMin: 330, toMin: 345, startPrice: 1.85, endPrice: 2.18, tradesPerMin: 520, buyBias: 0.72, avgSize: 380, capMid: 2.3 },
  { fromMin: 345, toMin: 375, startPrice: 2.18, endPrice: 2.5, tradesPerMin: 430, buyBias: 0.66, avgSize: 360, absorbAt: 2.5 },
  { fromMin: 375, toMin: 420, startPrice: 2.5, endPrice: 2.22, tradesPerMin: 300, buyBias: 0.38, avgSize: 340, capMid: 2.5 },
  { fromMin: 420, toMin: 480, startPrice: 2.22, endPrice: 2.44, tradesPerMin: 230, buyBias: 0.6, avgSize: 300, capMid: 2.46 },
];

export function generateFixtureEvents(seed = 20261211): MarketEvent[] {
  const rand = mulberry32(seed);
  const events: MarketEvent[] = [];
  let seq = 0;
  const id = () => `sim-${seq++}`;
  let lastBid = -1;
  let lastAsk = -1;

  for (const phase of PHASES) {
    const phaseMs = (phase.toMin - phase.fromMin) * 60_000;
    const phaseStart = FIXTURE_SESSION_START + phase.fromMin * 60_000;
    let t = 0; // ms into phase
    let mid = phase.startPrice;
    let momentum = 0;
    // Burst envelope: resampled every 1.5–6 sim-seconds.
    let burst = 1;
    let burstUntil = 0;
    while (t < phaseMs) {
      if (t >= burstUntil) {
        const r = rand();
        burst = r < 0.18 ? 2.5 + rand() * 3.5 : r < 0.38 ? 0.12 + rand() * 0.25 : 0.6 + rand() * 0.9;
        burstUntil = t + 1500 + rand() * 4500;
      }
      const ratePerMs = (phase.tradesPerMin / 60_000) * burst;
      // Exponential inter-arrival => clustered, tape-like timing.
      const dt = -Math.log(1 - rand()) / ratePerMs;
      t += Math.max(1, dt);
      if (t >= phaseMs) break;
      const frac = t / phaseMs;
      const target =
        phase.startPrice + (phase.endPrice - phase.startPrice) * frac;
      // Momentum random walk pulled toward the phase target.
      momentum = momentum * 0.92 + (rand() - 0.5) * 0.004;
      mid += momentum + (target - mid) * 0.012;
      if (phase.absorbAt && mid > phase.absorbAt - 0.04) {
        // Absorption: price pinned just under the ceiling despite buying.
        mid = phase.absorbAt - 0.02 - rand() * 0.025;
        momentum = Math.min(momentum, 0);
      }
      if (phase.capMid) mid = Math.min(mid, phase.capMid);
      mid = Math.max(0.05, mid);
      // Spread tightens in bursts, widens in lulls (penny-stock reality).
      const spread = burst > 2 ? 0.01 : burst < 0.4 ? 0.03 : 0.02;
      const half = spread / 2;
      const bid = Math.round((mid - half) * 100) / 100;
      const ask = Math.max(Math.round((mid + half) * 100) / 100, bid + 0.01);
      const ts = phaseStart + Math.round(t);
      // Quote only when the book actually changes (real feeds quote far
      // more often than they trade; classification needs the prevailing
      // NBBO, which is unchanged between identical quotes).
      if (bid !== lastBid || ask !== lastAsk) {
        lastBid = bid;
        lastAsk = ask;
        const quote: QuoteEvent = {
          kind: "quote",
          id: id(),
          symbol: FIXTURE_SYMBOL,
          ts: ts - 30,
          bid,
          ask,
          bidSize: Math.round(100 + rand() * 4000),
          askSize: Math.round(100 + rand() * 4000),
          venue: "SIM",
          provenance: "simulated",
        };
        events.push(quote);
      }
      const roll = rand();
      let price: number;
      if (roll < phase.buyBias) price = ask;
      else if (roll < phase.buyBias + 0.3) price = bid;
      else price = Math.round(((bid + ask) / 2) * 1000) / 1000; // midpoint → neutral/tick
      // Heavy-tailed sizes with occasional block prints.
      let size = Math.max(
        1,
        Math.round(phase.avgSize * (0.05 + Math.pow(rand(), 2.4) * 3.2)),
      );
      if (rand() < 0.008) size *= 6 + Math.round(rand() * 8);
      const minute = phase.fromMin + t / 60_000;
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
      if (rand() < 0.003) {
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
