/**
 * dashboardStats.test.ts — hand-computed fixtures for the dark
 * dashboard stat engine (lib/dashboardStats.ts).
 * Run: npx -y tsx lib/dashboardStats.test.ts
 */
import {
  computeDashboardStats, cumulativeEquity, periodTrades,
  previousPeriod, dailyPnlSeries, type DashboardTrade,
} from "./dashboardStats";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) passed++;
  else { failed++; console.error(`FAIL: ${name}`); }
}
function approx(name: string, actual: number | null, expected: number, eps = 1e-9) {
  check(`${name} (got ${actual}, want ${expected})`, actual != null && Math.abs(actual - expected) < eps);
}
const T = (ticker: string, tradeDate: string, realizedPnl: number): DashboardTrade =>
  ({ ticker, tradeDate, realizedPnl, source: "real" });

/* Empty input: honest nulls, no fabricated zeros-as-stats. */
const empty = computeDashboardStats([]);
check("empty tradeCount 0", empty.tradeCount === 0);
check("empty netPnl 0", empty.netPnl === 0);
check("empty tradeWinPct null", empty.tradeWinPct === null);
check("empty dayWinPct null", empty.dayWinPct === null);
check("empty avgWin/avgLoss null", empty.avgWin === null && empty.avgLoss === null);
check("empty best/worst null", empty.bestTrade === null && empty.worstTrade === null && empty.bestDay === null && empty.worstDay === null);
check("empty lastTradeDate null", empty.lastTradeDate === null);
check("empty equity []", cumulativeEquity([], "all").length === 0);

/* Mixed set:
 * 2026-12-07: +120, -40  -> day +80 (win)
 * 2026-12-08: -60, +60   -> day 0 (breakeven day)
 * 2026-12-09: 0 (be trade), -25 -> day -25 (loss)
 * net = 55; wins 2, losses 3, be 1; tradeWin% = 2/5 = 40
 * days: W1 BE1 L1; dayWin% = 1/2 = 50
 * avgWin = 90, avgLoss = -125/3
 * best trade +120 AAA, worst -60 BBB; best day 12-07 +80, worst 12-09 -25 */
const trades = [
  T("AAA", "2026-12-07", 120), T("BBB", "2026-12-07", -40),
  T("BBB", "2026-12-08", -60), T("CCC", "2026-12-08", 60),
  T("DDD", "2026-12-09", 0), T("EEE", "2026-12-09", -25),
];
const s = computeDashboardStats(trades);
check("count 6", s.tradeCount === 6);
approx("net 55", s.netPnl, 55);
check("W/L/BE 2/3/1", s.wins === 2 && s.losses === 3 && s.breakevens === 1);
approx("tradeWinPct 40 (BE excluded)", s.tradeWinPct, 40);
check("days W/BE/L 1/1/1", s.winDays === 1 && s.beDays === 1 && s.lossDays === 1 && s.tradingDays === 3);
approx("dayWinPct 50 (BE day excluded)", s.dayWinPct, 50);
approx("avgWin 90", s.avgWin, 90);
approx("avgLoss -41.666…", s.avgLoss, -125 / 3);
check("best trade AAA +120", s.bestTrade?.label === "AAA" && s.bestTrade.pnl === 120);
check("worst trade BBB -60", s.worstTrade?.label === "BBB" && s.worstTrade.pnl === -60);
check("best day 2026-12-07 +80", s.bestDay?.label === "2026-12-07" && s.bestDay.pnl === 80);
check("worst day 2026-12-09 -25", s.worstDay?.label === "2026-12-09" && s.worstDay.pnl === -25);
check("lastTradeDate", s.lastTradeDate === "2026-12-09");

/* All-breakeven: win% null (no decided trades), not 0%. */
const be = computeDashboardStats([T("AAA", "2026-12-01", 0)]);
check("all-BE tradeWinPct null", be.tradeWinPct === null);
check("all-BE dayWinPct null", be.dayWinPct === null);
check("all-BE day counted", be.beDays === 1);

/* Equity: one point per day, end-of-day cumulative. */
const eq = cumulativeEquity(trades, "all");
check("equity 3 points", eq.length === 3);
approx("eq day1 80", eq[0].cumPnl, 80);
approx("eq day2 80", eq[1].cumPnl, 80);
approx("eq day3 55", eq[2].cumPnl, 55);

/* Range filter anchored to today: 30d window ending 2026-12-12
 * starts 2026-11-13; older trade excluded, cumulation restarts. */
const ranged = cumulativeEquity(
  [T("OLD", "2026-10-01", 500), T("NEW", "2026-12-10", 30), T("NEW", "2026-12-11", -10)],
  30,
  new Date(2026, 11, 12),
);
check("30d equity excludes old trade", ranged.length === 2);
approx("30d cum restarts in window", ranged[1].cumPnl, 20);
const ranged90 = cumulativeEquity(
  [T("OLD", "2026-10-01", 500), T("NEW", "2026-12-10", 30)],
  90,
  new Date(2026, 11, 12),
);
check("90d equity includes Oct trade", ranged90.length === 2);
approx("90d cum 530", ranged90[1].cumPnl, 530);

/* Period helpers (differentiation pass): 7d window ending
 * 2026-12-12 starts 2026-12-06; previous window 11-29..12-05. */
const periodSet = [
  T("OLD", "2026-11-20", 999), T("PREV", "2026-12-01", 40),
  T("PREV", "2026-12-05", -10), T("CUR", "2026-12-06", 25),
  T("CUR", "2026-12-12", -5), T("CUR", "2026-12-12", 15),
];
const today = new Date(2026, 11, 12);
check("7d periodTrades keeps 3", periodTrades(periodSet, 7, today).length === 3);
check("all periodTrades keeps everything", periodTrades(periodSet, "all", today).length === 6);
const prev = previousPeriod(periodSet, 7, today);
check("previousPeriod count 2", prev?.tradeCount === 2);
approx("previousPeriod net 30", prev?.netPnl ?? null, 30);
check("previousPeriod all is null", previousPeriod(periodSet, "all", today) === null);
const daily = dailyPnlSeries(periodSet, 7, today);
check("daily series 2 days", daily.length === 2);
approx("daily day1 25", daily[0].pnl, 25);
approx("daily day2 10", daily[1].pnl, 10);
check("daily empty period []", dailyPnlSeries([], 30, today).length === 0);

console.log(`\n=== DASHBOARD STATS RESULT: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
