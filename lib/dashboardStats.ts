/**
 * dashboardStats.ts — pure stat computation for the dark dashboard
 * preview (/dashboard, branch ui-dark-dashboard).
 *
 * Input is the same closed-trade set the Trade Journal overview
 * aggregates (simulator + Daily Replay finalized + real-market,
 * unfinalized DR drafts excluded by the loader in
 * lib/dashboardData.ts). Nothing here fabricates numbers: every
 * field is derived from the trades passed in, and empty input
 * yields explicit nulls / "no trades" states for the UI.
 *
 * Conventions (aligned with lib/journalAnalytics.ts):
 * - WIN when realizedPnl > 0, LOSS when < 0, BREAKEVEN when = 0.
 * - Trade win % = wins / (wins + losses); breakevens excluded
 *   from the denominator (journalAnalytics convention). Null when
 *   there are no decided trades.
 * - Day win % = winning days / (winning + losing days); a day is
 *   the sum of that tradeDate's realized P&L. Breakeven days are
 *   counted separately for the W/BE/L gauge and excluded from the
 *   denominator. Null when no decided days.
 * - Avg win / avg loss are means over winning / losing trades;
 *   avg loss is returned as a negative number. Null when the side
 *   has no trades.
 * - Best/worst trade and day are the max/min realized P&L entries;
 *   null on empty input. Ties resolve to the earliest date.
 * - Cumulative equity series is chronological by tradeDate; the
 *   range filter keeps trades with tradeDate >= (today - days + 1)
 *   and cumulates from zero inside the window, so the curve shows
 *   P&L earned within the selected range.
 */

export interface DashboardTrade {
  ticker: string;
  /** YYYY-MM-DD as stored in the journal. */
  tradeDate: string;
  realizedPnl: number;
  source: "simulator" | "real";
}

export interface BestWorst {
  label: string; // ticker for trades, YYYY-MM-DD for days
  pnl: number;
  tradeDate: string;
}

export interface DashboardStats {
  tradeCount: number;
  netPnl: number;
  wins: number;
  losses: number;
  breakevens: number;
  /** Percent 0–100, breakevens excluded; null when undecided. */
  tradeWinPct: number | null;
  tradingDays: number;
  winDays: number;
  beDays: number;
  lossDays: number;
  /** Percent 0–100, breakeven days excluded; null when undecided. */
  dayWinPct: number | null;
  avgWin: number | null;
  /** Negative number (mean losing trade). */
  avgLoss: number | null;
  bestTrade: BestWorst | null;
  worstTrade: BestWorst | null;
  bestDay: BestWorst | null;
  worstDay: BestWorst | null;
  /** Most recent tradeDate, or null when empty. */
  lastTradeDate: string | null;
}

export function computeDashboardStats(trades: DashboardTrade[]): DashboardStats {
  const sorted = [...trades].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  let netPnl = 0, wins = 0, losses = 0, breakevens = 0;
  let grossWin = 0, grossLoss = 0;
  let bestTrade: BestWorst | null = null;
  let worstTrade: BestWorst | null = null;
  const byDay = new Map<string, number>();

  for (const t of sorted) {
    netPnl += t.realizedPnl;
    byDay.set(t.tradeDate, (byDay.get(t.tradeDate) ?? 0) + t.realizedPnl);
    if (t.realizedPnl > 0) { wins++; grossWin += t.realizedPnl; }
    else if (t.realizedPnl < 0) { losses++; grossLoss += t.realizedPnl; }
    else breakevens++;
    if (!bestTrade || t.realizedPnl > bestTrade.pnl) {
      bestTrade = { label: t.ticker, pnl: t.realizedPnl, tradeDate: t.tradeDate };
    }
    if (!worstTrade || t.realizedPnl < worstTrade.pnl) {
      worstTrade = { label: t.ticker, pnl: t.realizedPnl, tradeDate: t.tradeDate };
    }
  }

  let winDays = 0, beDays = 0, lossDays = 0;
  let bestDay: BestWorst | null = null;
  let worstDay: BestWorst | null = null;
  for (const date of [...byDay.keys()].sort()) {
    const pnl = byDay.get(date)!;
    if (pnl > 0) winDays++;
    else if (pnl < 0) lossDays++;
    else beDays++;
    if (!bestDay || pnl > bestDay.pnl) bestDay = { label: date, pnl, tradeDate: date };
    if (!worstDay || pnl < worstDay.pnl) worstDay = { label: date, pnl, tradeDate: date };
  }

  const decidedTrades = wins + losses;
  const decidedDays = winDays + lossDays;
  return {
    tradeCount: sorted.length,
    netPnl,
    wins, losses, breakevens,
    tradeWinPct: decidedTrades > 0 ? (wins / decidedTrades) * 100 : null,
    tradingDays: byDay.size,
    winDays, beDays, lossDays,
    dayWinPct: decidedDays > 0 ? (winDays / decidedDays) * 100 : null,
    avgWin: wins > 0 ? grossWin / wins : null,
    avgLoss: losses > 0 ? grossLoss / losses : null,
    bestTrade, worstTrade, bestDay, worstDay,
    lastTradeDate: sorted.length > 0 ? sorted[sorted.length - 1].tradeDate : null,
  };
}

export interface EquityPoint {
  tradeDate: string;
  /** Cumulative realized P&L within the selected window. */
  cumPnl: number;
}

export type EquityRange = 7 | 30 | 90 | "all";

/** Trades inside the selected period window (all = everything). */
export function periodTrades(
  trades: DashboardTrade[],
  range: EquityRange,
  today: Date = new Date(),
): DashboardTrade[] {
  if (range === "all") return trades;
  const start = new Date(today);
  start.setDate(start.getDate() - (range - 1));
  const startStr = localDateStr(start);
  return trades.filter((t) => t.tradeDate >= startStr);
}

/**
 * Net P&L + count for the equal-length window immediately before
 * the selected period — the honest "vs previous period" baseline.
 * Null for "all" (no previous window exists).
 */
export function previousPeriod(
  trades: DashboardTrade[],
  range: EquityRange,
  today: Date = new Date(),
): { netPnl: number; tradeCount: number } | null {
  if (range === "all") return null;
  const end = new Date(today);
  end.setDate(end.getDate() - range);
  const start = new Date(today);
  start.setDate(start.getDate() - (2 * range - 1));
  const startStr = localDateStr(start);
  const endStr = localDateStr(end);
  const prev = trades.filter((t) => t.tradeDate >= startStr && t.tradeDate <= endStr);
  return {
    netPnl: prev.reduce((s, t) => s + t.realizedPnl, 0),
    tradeCount: prev.length,
  };
}

/** Per-day realized P&L inside the period, chronological (sparkline input). */
export function dailyPnlSeries(
  trades: DashboardTrade[],
  range: EquityRange,
  today: Date = new Date(),
): { tradeDate: string; pnl: number }[] {
  const byDay = new Map<string, number>();
  for (const t of periodTrades(trades, range, today)) {
    byDay.set(t.tradeDate, (byDay.get(t.tradeDate) ?? 0) + t.realizedPnl);
  }
  return [...byDay.keys()].sort().map((d) => ({ tradeDate: d, pnl: byDay.get(d)! }));
}

/** YYYY-MM-DD for a Date in local time (matches journal date strings). */
export function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function cumulativeEquity(
  trades: DashboardTrade[],
  range: EquityRange,
  today: Date = new Date(),
): EquityPoint[] {
  let startStr: string | null = null;
  if (range !== "all") {
    const start = new Date(today);
    start.setDate(start.getDate() - (range - 1));
    startStr = localDateStr(start);
  }
  const sorted = [...trades]
    .filter((t) => startStr === null || t.tradeDate >= startStr)
    .sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  // One point per trading day: end-of-day cumulative.
  const points: EquityPoint[] = [];
  let cum = 0;
  for (const t of sorted) {
    cum += t.realizedPnl;
    const last = points[points.length - 1];
    if (last && last.tradeDate === t.tradeDate) last.cumPnl = cum;
    else points.push({ tradeDate: t.tradeDate, cumPnl: cum });
  }
  return points;
}
