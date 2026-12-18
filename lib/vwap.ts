/**
 * vwap.ts — anchored VWAP lines for the Replay charts (pure, no DOM).
 *
 * Two anchors share one computation (no duplicated math):
 *   - Session (RTH) VWAP — Karandeep's spec, 2026-12-17: accumulated
 *     from the regular-session open (09:30 America/New_York), reset
 *     each regular session. Premarket volume is NEVER included and
 *     no point exists before 09:30 ET.
 *   - Premarket VWAP — accumulated from 04:00 America/New_York each
 *     trading day, continuing past the open through the 16:00 ET
 *     close, so it is THE VWAP during premarket (when the RTH line
 *     does not exist yet) and an extended-hours-anchored reference
 *     after 09:30, diverging from the RTH VWAP whenever premarket
 *     volume traded at different prices. No point before 04:00 ET.
 * Both stop at the 16:00 ET close (after-hours candles get null).
 *
 * Definition (both):
 *   VWAP(i) = Σ typicalPrice·volume / Σ volume,
 *   typicalPrice = (high + low + close) / 3,
 * summed from the anchor to candle i within the same ET trading day.
 *
 * No future data / no repaint: the value at index i depends only on
 * candles[0..i]. Appending later candles never changes earlier values,
 * and computing over a revealed prefix gives exactly the values the
 * full series has on that prefix — historical load, candle-by-candle
 * replay stepping, step-back/scrub, and the live-forming candle all
 * run through this one function, so they cannot disagree. The forming
 * candle contributes its currently-revealed OHLCV only.
 *
 * Honest degradation: a candle with zero (or non-finite/negative)
 * volume contributes nothing; until the anchored window has
 * accumulated any volume the value is null (no fabricated line).
 * Synthetic (`syn`) context candles are visual-only and never
 * accumulate. Full float precision is kept — sub-$1 penny prices are
 * never rounded here; rounding is display formatting only.
 */
import type { Candle } from "./types";
import { etDateString, etMinutesOfDay, REGULAR_SESSION_OPEN_MINUTES_ET } from "./dailyReplay";

/** 16:00 ET in minutes-of-day: regular-session close (exclusive).
 *  Both VWAP anchors stop accumulating / plotting here. */
export const REGULAR_SESSION_CLOSE_MINUTES_ET = 16 * 60;

/** 04:00 ET in minutes-of-day: premarket VWAP anchor (inclusive). */
export const PREMARKET_VWAP_ANCHOR_MINUTES_ET = 4 * 60;

/**
 * Anchored VWAP aligned to `candles` (chronological input assumed, as
 * everywhere in the replay engine). Returns one entry per candle:
 * the VWAP as of that candle, or null where no VWAP exists yet
 * (before the anchor, after the 16:00 ET close, or no accumulated
 * volume in the anchored window yet).
 *
 * `anchorMinutesEt` defaults to the 09:30 ET regular-session open —
 * the original session VWAP, behavior unchanged. Pass
 * PREMARKET_VWAP_ANCHOR_MINUTES_ET for the 04:00 ET premarket anchor.
 * Anchoring is by ET wall-clock minutes (etMinutesOfDay, Intl
 * America/New_York), so both anchors are DST-correct.
 */
export function computeVwapSeries(
  candles: readonly Candle[],
  anchorMinutesEt: number = REGULAR_SESSION_OPEN_MINUTES_ET,
): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let sessionDate: string | null = null;
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const mins = etMinutesOfDay(c.t);
    if (mins < anchorMinutesEt || mins >= REGULAR_SESSION_CLOSE_MINUTES_ET) {
      continue; // before the anchor / after-hours: no point, no accumulation
    }
    const date = etDateString(c.t);
    if (date !== sessionDate) {
      // New trading day: reset the anchor.
      sessionDate = date;
      cumPV = 0;
      cumV = 0;
    }
    if (!c.syn && Number.isFinite(c.v) && c.v > 0) {
      const typical = (c.h + c.l + c.c) / 3;
      if (Number.isFinite(typical)) {
        cumPV += typical * c.v;
        cumV += c.v;
      }
    }
    out[i] = cumV > 0 ? cumPV / cumV : null;
  }
  return out;
}

/**
 * Sample a VWAP computed on fine (1-minute) source candles onto the
 * coarser display candles of a higher timeframe: each display candle
 * takes the VWAP as of the last source candle inside its period, so
 * the line is the true 1-minute anchored VWAP at every timeframe
 * instead of a typical-price approximation over aggregated bars.
 * `source` must be the revealed prefix the display candles were
 * aggregated from — sampling can therefore never see future data.
 * Display candles with no source candle in their period get null.
 * `anchorMinutesEt` is forwarded to computeVwapSeries (default
 * 09:30 ET session VWAP).
 */
export function sampleVwapToDisplay(
  source: readonly Candle[],
  display: readonly Candle[],
  anchorMinutesEt: number = REGULAR_SESSION_OPEN_MINUTES_ET,
): (number | null)[] {
  const srcVwap = computeVwapSeries(source, anchorMinutesEt);
  const out: (number | null)[] = new Array(display.length).fill(null);
  let j = 0; // first source index not yet consumed
  for (let i = 0; i < display.length; i++) {
    const periodEnd = i + 1 < display.length ? display[i + 1].t : Infinity;
    let last: number | null = null;
    let seen = false;
    while (j < source.length && source[j].t < periodEnd) {
      if (source[j].t >= display[i].t) {
        seen = true;
        last = srcVwap[j];
      }
      j++;
    }
    // Source candles before this display period (shouldn't happen when
    // display is aggregated from source) are skipped by the t check
    // above but still consumed, keeping j monotonic.
    out[i] = seen ? last : null;
  }
  return out;
}

/** Last non-null VWAP value in a series (for legends), or null. */
export function lastVwapValue(series: readonly (number | null)[]): number | null {
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i] != null) return series[i];
  }
  return null;
}
