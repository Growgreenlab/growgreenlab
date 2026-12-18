/**
 * vwap.test.ts — session VWAP (lib/vwap.ts).
 * Run: npx -y tsx lib/vwap.test.ts
 */
import { computeVwapSeries, sampleVwapToDisplay, lastVwapValue, PREMARKET_VWAP_ANCHOR_MINUTES_ET } from "./vwap";
import { etToUtcMs } from "./marketData";
import type { Candle } from "./types";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) passed++;
  else { failed++; console.error(`FAIL: ${name}`); }
}
function approx(name: string, actual: number | null, expected: number, eps = 1e-9) {
  check(`${name} (got ${actual}, want ${expected})`, actual != null && Math.abs(actual - expected) < eps);
}
const C = (date: string, hhmm: string, o: number, h: number, l: number, c: number, v: number, syn?: boolean): Candle =>
  ({ t: etToUtcMs(date, hhmm), o, h, l, c, v, ...(syn ? { syn: true } : {}) });

/* Basic accumulation: typical price (H+L+C)/3, volume-weighted. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "09:30", 2.0, 2.10, 1.90, 2.00, 1000), // typ 2.00
    C("2026-12-14", "09:31", 2.2, 2.30, 2.10, 2.20, 3000), // typ 2.20
  ]);
  approx("first candle VWAP = its typical price", s[0], 2.0);
  approx("second candle VWAP volume-weighted", s[1], (2.0 * 1000 + 2.2 * 3000) / 4000);
}

/* Premarket excluded: no points before 09:30, volume not accumulated. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "04:00", 5, 5, 5, 5, 999999),
    C("2026-12-14", "09:29", 5, 5, 5, 5, 999999),
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 1000),
  ]);
  check("premarket 04:00 null", s[0] === null);
  check("premarket 09:29 null", s[1] === null);
  approx("open VWAP ignores premarket volume", s[2], 2.0);
}

/* After-hours: line stops at 16:00, AH volume never accumulates. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "15:59", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "16:00", 9, 9, 9, 9, 999999),
    C("2026-12-14", "19:59", 9, 9, 9, 9, 999999),
  ]);
  approx("15:59 has VWAP", s[0], 2.0);
  check("16:00 null", s[1] === null);
  check("after-hours null", s[2] === null);
}

/* Reset each regular session (multi-day). */
{
  const s = computeVwapSeries([
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "15:59", 4, 4.1, 3.9, 4, 1000),
    C("2026-12-15", "09:30", 1, 1.1, 0.9, 1, 500),
  ]);
  approx("day1 close VWAP", s[1], 3.0);
  approx("day2 resets to its own typical price", s[2], 1.0);
}

/* DST boundary: 09:30 ET anchor correct in EST and EDT weeks.
   2026 DST ends Sun Nov 1; Fri Oct 30 is EDT (UTC-4), Mon Nov 2 EST (UTC-5).
   etToUtcMs encodes that; VWAP must treat both 09:30s as session open
   and both 09:29s as premarket. */
{
  for (const date of ["2026-10-30", "2026-11-02", "2026-03-06", "2026-03-09"]) {
    const s = computeVwapSeries([
      C(date, "09:29", 5, 5, 5, 5, 999999),
      C(date, "09:30", 2, 2.1, 1.9, 2, 1000),
    ]);
    check(`${date} 09:29 premarket null`, s[0] === null);
    approx(`${date} 09:30 open VWAP`, s[1], 2.0);
  }
}

/* Zero volume: honest null until volume arrives, then carry-forward. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 0),
    C("2026-12-14", "09:31", 2, 2.1, 1.9, 2, 0),
    C("2026-12-14", "09:32", 3, 3.1, 2.9, 3, 100),
    C("2026-12-14", "09:33", 9, 9, 9, 9, 0),
  ]);
  check("zero-volume open null", s[0] === null && s[1] === null);
  approx("first volume sets VWAP", s[2], 3.0);
  approx("zero-volume candle carries VWAP", s[3], 3.0);
}

/* All-zero volume dataset: no fabricated line anywhere. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 0),
    C("2026-12-14", "10:00", 2, 2.1, 1.9, 2, 0),
  ]);
  check("no volume => all null", s.every((x) => x === null));
  check("lastVwapValue null", lastVwapValue(s) === null);
}

/* Penny precision: sub-$1 values keep full float precision. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "09:30", 0.1234, 0.1357, 0.1111, 0.1244, 333),
    C("2026-12-14", "09:31", 0.2, 0.2131, 0.1902, 0.2011, 777),
  ]);
  const t1 = (0.1357 + 0.1111 + 0.1244) / 3;
  const t2 = (0.2131 + 0.1902 + 0.2011) / 3;
  approx("penny VWAP exact", s[1], (t1 * 333 + t2 * 777) / 1110, 1e-12);
  check("penny VWAP not rounded to cents", Math.abs((s[1] ?? 0) * 100 - Math.round((s[1] ?? 0) * 100)) > 1e-6);
}

/* Synthetic context candles never accumulate. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "09:30", 9, 9, 9, 9, 999999, true),
    C("2026-12-14", "09:31", 2, 2.1, 1.9, 2, 1000),
  ]);
  check("syn-only session start null", s[0] === null);
  approx("syn volume ignored", s[1], 2.0);
}

/* No future data / no repaint / step-back determinism:
   prefix values identical whether computed alone or with later
   candles appended; stepping back shows VWAP as of that candle. */
{
  const day = [
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "09:31", 2.2, 2.3, 2.1, 2.2, 3000),
    C("2026-12-14", "09:32", 1.5, 1.6, 1.4, 1.5, 5000),
    C("2026-12-14", "09:33", 3, 3.1, 2.9, 3, 100),
  ];
  const full = computeVwapSeries(day);
  for (let n = 1; n <= day.length; n++) {
    const prefix = computeVwapSeries(day.slice(0, n));
    check(`prefix ${n} identical to full-series prefix`,
      prefix.every((v, i) => v === full[i]));
  }
  // Forming-candle consistency: partial OHLCV of candle i, then final —
  // earlier points unchanged, only point i moves.
  const forming = [...day.slice(0, 2), C("2026-12-14", "09:32", 1.5, 1.55, 1.45, 1.52, 2000)];
  const f = computeVwapSeries(forming);
  check("forming candle leaves earlier VWAP untouched", f[0] === full[0] && f[1] === full[1]);
  check("forming VWAP differs from final until candle completes", f[2] !== full[2]);
}

/* sampleVwapToDisplay: 5m display takes 1m VWAP at period end. */
{
  const src = [
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "09:31", 2.2, 2.3, 2.1, 2.2, 3000),
    C("2026-12-14", "09:35", 3, 3.1, 2.9, 3, 1000),
  ];
  const disp = [
    C("2026-12-14", "09:30", 2, 2.3, 1.9, 2.2, 4000),
    C("2026-12-14", "09:35", 3, 3.1, 2.9, 3, 1000),
  ];
  const s = sampleVwapToDisplay(src, disp);
  approx("5m bar VWAP = 1m VWAP at 09:31", s[0], (2.0 * 1000 + 2.2 * 3000) / 4000);
  approx("next 5m bar accumulates", s[1], (2.0 * 1000 + 2.2 * 3000 + 3.0 * 1000) / 5000);
  // 1m display == source series exactly.
  const s1 = sampleVwapToDisplay(src, src);
  const direct = computeVwapSeries(src);
  check("1m sampling identical to direct series", s1.every((v, i) => v === direct[i]));
  check("lastVwapValue picks last non-null", lastVwapValue([null, 1.5, null]) === 1.5);
}

/* ================= Premarket VWAP (04:00 ET anchor) =================
   Same function, PREMARKET_VWAP_ANCHOR_MINUTES_ET anchor: accumulates
   04:00–16:00 ET, so it exists during premarket and continues past
   the open as an extended-hours anchor diverging from RTH VWAP. */
const PM = PREMARKET_VWAP_ANCHOR_MINUTES_ET;
check("premarket anchor constant is 04:00 ET", PM === 4 * 60);

/* 04:00 anchor start: nothing before 04:00, first point at 04:00,
   and pre-04:00 volume never accumulates. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "03:59", 9, 9, 9, 9, 999999),
    C("2026-12-14", "04:00", 2, 2.1, 1.9, 2, 1000), // typ 2.00
    C("2026-12-14", "04:01", 2.2, 2.3, 2.1, 2.2, 3000), // typ 2.20
  ], PM);
  check("PM VWAP null before 04:00", s[0] === null);
  approx("PM VWAP starts at 04:00 ignoring earlier volume", s[1], 2.0);
  approx("PM VWAP accumulates premarket volume-weighted", s[2], (2.0 * 1000 + 2.2 * 3000) / 4000);
}

/* Premarket accumulation across the premarket session, then
   continuation past 09:30 diverging from the RTH VWAP (which starts
   fresh at the open on the same candles). */
{
  const day = [
    C("2026-12-14", "04:00", 1, 1.1, 0.9, 1, 10000), // typ 1.00, heavy premarket
    C("2026-12-14", "07:15", 1.5, 1.6, 1.4, 1.5, 5000), // typ 1.50
    C("2026-12-14", "09:29", 2, 2.1, 1.9, 2, 1000), // typ 2.00
    C("2026-12-14", "09:30", 3, 3.1, 2.9, 3, 1000), // typ 3.00, open
    C("2026-12-14", "10:00", 3, 3.1, 2.9, 3, 1000),
    C("2026-12-14", "15:59", 3, 3.1, 2.9, 3, 1000),
    C("2026-12-14", "16:00", 9, 9, 9, 9, 999999),
    C("2026-12-14", "20:00", 9, 9, 9, 9, 999999),
  ];
  const pm = computeVwapSeries(day, PM);
  const rth = computeVwapSeries(day);
  approx("PM VWAP at 07:15 premarket accumulation", pm[1], (1.0 * 10000 + 1.5 * 5000) / 15000);
  approx("PM VWAP at 09:29 (last premarket minute)", pm[2], (10000 + 7500 + 2000) / 16000);
  check("RTH VWAP still null in premarket on same data", rth[0] === null && rth[2] === null);
  approx("RTH VWAP starts fresh at 09:30", rth[3], 3.0);
  approx("PM VWAP continues past 09:30 incl. premarket volume", pm[3], (19500 + 3000) / 17000);
  check("PM and RTH VWAP diverge after the open", pm[3] != null && rth[3] != null && Math.abs(pm[3] - rth[3]) > 0.5);
  approx("PM VWAP still accumulating at 15:59", pm[5], (19500 + 9000) / 19000);
  check("PM VWAP stops at 16:00 close", pm[6] === null);
  check("PM VWAP null after-hours", pm[7] === null);
}

/* Daily reset: next day's 04:00 starts from its own volume only,
   even when the prior day ran to the close. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "04:00", 5, 5.1, 4.9, 5, 10000),
    C("2026-12-14", "15:59", 5, 5.1, 4.9, 5, 10000),
    C("2026-12-15", "03:59", 9, 9, 9, 9, 999999),
    C("2026-12-15", "04:00", 1, 1.1, 0.9, 1, 500),
  ], PM);
  approx("PM day1 close VWAP", s[1], 5.0);
  check("PM day2 null before its 04:00", s[2] === null);
  approx("PM day2 resets to its own typical price", s[3], 1.0);
}

/* DST boundary: 04:00 ET anchor correct in EST and EDT weeks
   (same boundary dates as the RTH anchor test). */
{
  for (const date of ["2026-10-30", "2026-11-02", "2026-03-06", "2026-03-09"]) {
    const s = computeVwapSeries([
      C(date, "03:59", 9, 9, 9, 9, 999999),
      C(date, "04:00", 2, 2.1, 1.9, 2, 1000),
      C(date, "09:30", 2, 2.1, 1.9, 2, 1000),
    ], PM);
    check(`${date} PM null at 03:59 ET`, s[0] === null);
    approx(`${date} PM starts 04:00 ET`, s[1], 2.0);
    approx(`${date} PM continuous through 09:30 ET`, s[2], 2.0);
  }
}

/* Zero volume / synthetic: honest nulls, same rules as RTH VWAP. */
{
  const s = computeVwapSeries([
    C("2026-12-14", "04:00", 2, 2.1, 1.9, 2, 0),
    C("2026-12-14", "05:00", 9, 9, 9, 9, 999999, true), // syn never accumulates
    C("2026-12-14", "06:00", 3, 3.1, 2.9, 3, 100),
    C("2026-12-14", "06:01", 9, 9, 9, 9, 0),
  ], PM);
  check("PM zero-volume 04:00 null", s[0] === null);
  check("PM syn-only still null", s[1] === null);
  approx("PM first real volume sets VWAP", s[2], 3.0);
  approx("PM zero-volume candle carries VWAP", s[3], 3.0);
  const none = computeVwapSeries([
    C("2026-12-14", "04:00", 2, 2.1, 1.9, 2, 0),
    C("2026-12-14", "09:30", 2, 2.1, 1.9, 2, 0),
  ], PM);
  check("PM no volume => all null, no fabricated line", none.every((x) => x === null));
}

/* Penny precision in premarket (sub-$1, unrounded). */
{
  const s = computeVwapSeries([
    C("2026-12-14", "04:00", 0.1234, 0.1357, 0.1111, 0.1244, 333),
    C("2026-12-14", "04:01", 0.2, 0.2131, 0.1902, 0.2011, 777),
  ], PM);
  const t1 = (0.1357 + 0.1111 + 0.1244) / 3;
  const t2 = (0.2131 + 0.1902 + 0.2011) / 3;
  approx("PM penny VWAP exact", s[1], (t1 * 333 + t2 * 777) / 1110, 1e-12);
}

/* Prefix / no-repaint determinism for the premarket anchor:
   stepping back through premarket shows exactly the values first
   computed; appending the RTH session never rewrites premarket. */
{
  const day = [
    C("2026-12-14", "04:00", 1, 1.1, 0.9, 1, 10000),
    C("2026-12-14", "06:30", 1.5, 1.6, 1.4, 1.5, 5000),
    C("2026-12-14", "09:29", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "09:30", 3, 3.1, 2.9, 3, 1000),
    C("2026-12-14", "12:00", 2.5, 2.6, 2.4, 2.5, 2000),
  ];
  const full = computeVwapSeries(day, PM);
  for (let n = 1; n <= day.length; n++) {
    const prefix = computeVwapSeries(day.slice(0, n), PM);
    check(`PM prefix ${n} identical to full-series prefix`,
      prefix.every((v, i) => v === full[i]));
  }
  // Forming premarket candle: earlier points untouched.
  const forming = [day[0], C("2026-12-14", "06:30", 1.5, 1.55, 1.45, 1.52, 2000)];
  const f = computeVwapSeries(forming, PM);
  check("PM forming candle leaves earlier VWAP untouched", f[0] === full[0]);
  check("PM forming VWAP differs from final until candle completes", f[1] !== full[1]);
}

/* Timeframe sampling invariance: 5m/15m/1H display bars take the
   1m PM VWAP as of the last source candle in the period — the same
   values the 1m chart shows at those minutes, premarket included. */
{
  // Dense-enough 1m source across premarket + open for sampling.
  const src = [
    C("2026-12-14", "04:00", 1, 1.1, 0.9, 1, 1000),
    C("2026-12-14", "04:01", 1.2, 1.3, 1.1, 1.2, 1000),
    C("2026-12-14", "04:04", 1.4, 1.5, 1.3, 1.4, 1000),
    C("2026-12-14", "04:05", 1.6, 1.7, 1.5, 1.6, 1000),
    C("2026-12-14", "04:14", 1.8, 1.9, 1.7, 1.8, 1000),
    C("2026-12-14", "04:15", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "04:59", 2.2, 2.3, 2.1, 2.2, 1000),
    C("2026-12-14", "05:00", 2.4, 2.5, 2.3, 2.4, 1000),
    C("2026-12-14", "09:30", 3, 3.1, 2.9, 3, 1000),
  ];
  const direct = computeVwapSeries(src, PM);
  const disp5 = [
    C("2026-12-14", "04:00", 1, 1.5, 0.9, 1.4, 3000),
    C("2026-12-14", "04:05", 1.6, 1.9, 1.5, 1.8, 2000),
    C("2026-12-14", "04:15", 2, 2.1, 1.9, 2, 1000),
    C("2026-12-14", "04:55", 2.2, 2.3, 2.1, 2.2, 1000),
    C("2026-12-14", "05:00", 2.4, 2.5, 2.3, 2.4, 1000),
    C("2026-12-14", "09:30", 3, 3.1, 2.9, 3, 1000),
  ];
  const s5 = sampleVwapToDisplay(src, disp5, PM);
  check("PM 5m bar = 1m PM VWAP at 04:04", s5[0] === direct[2]);
  check("PM 5m bar = 1m PM VWAP at 04:14", s5[1] === direct[4]);
  check("PM 5m bar at 04:15 = 1m value", s5[2] === direct[5]);
  check("PM 5m bar at 04:55 takes 04:59 source value", s5[3] === direct[6]);
  check("PM 5m value past open includes premarket", s5[5] === direct[8] && (s5[5] ?? 9) < 3);
  const disp15 = [
    C("2026-12-14", "04:00", 1, 1.9, 0.9, 1.8, 5000),
    C("2026-12-14", "04:15", 2, 2.3, 1.9, 2.2, 2000),
    C("2026-12-14", "05:00", 2.4, 2.5, 2.3, 2.4, 1000),
  ];
  const s15 = sampleVwapToDisplay(src, disp15, PM);
  check("PM 15m bar = 1m PM VWAP at 04:14", s15[0] === direct[4]);
  check("PM 15m bar = 1m PM VWAP at 04:59", s15[1] === direct[6]);
  const disp1h = [
    C("2026-12-14", "04:00", 1, 2.3, 0.9, 2.2, 7000),
    C("2026-12-14", "05:00", 2.4, 2.5, 2.3, 2.4, 1000),
    C("2026-12-14", "09:00", 3, 3.1, 2.9, 3, 1000),
  ];
  const s1h = sampleVwapToDisplay(src, disp1h, PM);
  check("PM 1H bar = 1m PM VWAP at 04:59", s1h[0] === direct[6]);
  check("PM 1H bar = 1m PM VWAP at 05:00", s1h[1] === direct[7]);
  // 1m display == source series exactly.
  const s1 = sampleVwapToDisplay(src, src, PM);
  check("PM 1m sampling identical to direct series", s1.every((v, i) => v === direct[i]));
  // Default anchor through the sampler is still the RTH VWAP:
  // premarket display bars null, open bar fresh.
  const rth5 = sampleVwapToDisplay(src, disp5);
  check("sampler default anchor unchanged (RTH, premarket null)",
    rth5[0] === null && rth5[4] === null && rth5[5] === 3);
}

console.log(`=== VWAP RESULT: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
