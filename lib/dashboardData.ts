/**
 * dashboardData.ts — client data loader for /dashboard (dark UI preview).
 *
 * Reuses the Trade Journal's own building blocks so dashboard numbers
 * match the journal overview for the same account:
 * - simulator trades: replay_sessions + session_trades grouped with
 *   groupFillsIntoTrades (lib/journal.ts), same limits as journal;
 * - Daily Replay: unfinalized drafts excluded via computeDrExclusions,
 *   finalized pre-completion trades rebuilt via
 *   buildPreCompletionTradeFromEvents (lib/drDrafts.ts) — the same
 *   rules app/journal/page.tsx applies, minus evidence/export work
 *   the dashboard does not need;
 * - real-market trades: journal_real_trades + journal_real_fills
 *   through calcRealTrade; only CLOSED trades count (journal rule);
 * - plan adherence: journal_trade_meta.followed_plan over the closed
 *   set (trade_key match; DR pre-completion rows keyed by draft key).
 *
 * Queries are batched (.in(...)) instead of the journal's per-row
 * loops to keep the dashboard fast. Every DR/meta fetch is
 * best-effort: a pre-migration database degrades to "not recorded",
 * never a broken dashboard. No writes anywhere in this module.
 */
import { createClient, isSupabaseConfigured } from "./supabaseClient";
import {
  groupFillsIntoTrades, calcRealTrade,
  type GroupedTrade, type RawFill, type RealFill,
} from "./journal";
import {
  fetchDraftsForUser, computeDrExclusions,
  buildPreCompletionTradeFromEvents, type DrDraftRow,
} from "./drDrafts";
import type { DrEvent } from "./dailyReplayEvents";
import { loadEntitlement, type UsageStatus } from "./entitlements";
import type { DashboardTrade } from "./dashboardStats";

export interface DashboardUser {
  email: string;
  displayName: string | null;
}

export interface DashboardData {
  user: DashboardUser | null;
  entitlement: UsageStatus | null;
  /** Closed trades only — the stat input set. */
  trades: DashboardTrade[];
  /** Unfinalized Daily Replay drafts awaiting review. */
  draftsToReview: number;
  /** followed_plan annotations over the closed set. */
  planRecorded: number;
  planFollowed: number;
  error: string | null;
}

const EMPTY: DashboardData = {
  user: null, entitlement: null, trades: [],
  draftsToReview: 0, planRecorded: 0, planFollowed: 0, error: null,
};

export async function loadDashboardData(): Promise<DashboardData> {
  if (!isSupabaseConfigured()) {
    return { ...EMPTY, error: "Supabase is not configured." };
  }
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ...EMPTY }; // honest guest state

    const entitlement = await loadEntitlement(
      supabase as unknown as Parameters<typeof loadEntitlement>[0],
    ).catch(() => null);

    /* ---- simulator sessions + fills (batched) ---- */
    const { data: sessions, error: sErr } = await supabase
      .from("replay_sessions")
      .select("id,ticker,trade_date,source")
      .order("created_at", { ascending: false })
      .limit(200);
    if (sErr) throw new Error(sErr.message);
    const sessionRows = (sessions ?? []) as { id: string; ticker: string; trade_date: string; source: string }[];

    const simTrades: GroupedTrade[] = [];
    if (sessionRows.length > 0) {
      const fillsBySession = new Map<string, RawFill[]>();
      // Page through fills: PostgREST caps responses at max-rows.
      const PAGE = 1000, MAX = 50000;
      for (let from = 0; from < MAX; from += PAGE) {
        const { data: fillRows, error: fErr } = await supabase
          .from("session_trades")
          .select("*")
          .in("session_id", sessionRows.map((s) => s.id))
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE - 1);
        if (fErr || !fillRows) break;
        for (const f of fillRows as (RawFill & { session_id: string })[]) {
          const arr = fillsBySession.get(f.session_id) ?? [];
          arr.push(f);
          fillsBySession.set(f.session_id, arr);
        }
        if (fillRows.length < PAGE) break;
      }
      for (const s of sessionRows) {
        const fills = fillsBySession.get(s.id);
        if (fills && fills.length > 0) simTrades.push(...groupFillsIntoTrades(fills, s));
      }
    }

    /* ---- Daily Replay drafts: exclusion + pre-completion rows ---- */
    let drafts: DrDraftRow[] = [];
    try { drafts = await fetchDraftsForUser(supabase); } catch { drafts = []; }
    const draftsToReview = drafts.filter((d) => d.status === "draft").length;

    let excluded = new Set<string>();
    const preTrades: GroupedTrade[] = [];
    if (drafts.length > 0) {
      try {
        const { data: attRows } = await supabase
          .from("daily_replay_attempts")
          .select("id,session_id,dataset_id")
          .order("created_at", { ascending: false })
          .limit(500);
        const attempts = (attRows ?? []) as { id: string; session_id: string | null; dataset_id: string | null }[];
        const attemptBySession = new Map(
          attempts.filter((a) => a.session_id).map((a) => [a.session_id!, a.id]),
        );
        // Reset counts for draft-owning attempts (final generation),
        // mirroring the journal's exclusion inputs.
        const draftAttemptIds = [...new Set(drafts.map((d) => d.attemptId))];
        const resetCounts = new Map<string, number>();
        const { data: resetRows } = await supabase
          .from("daily_replay_events")
          .select("attempt_id")
          .in("attempt_id", draftAttemptIds)
          .eq("type", "session_reset")
          .limit(5000);
        for (const r of (resetRows ?? []) as { attempt_id: string }[]) {
          resetCounts.set(r.attempt_id, (resetCounts.get(r.attempt_id) ?? 0) + 1);
        }
        excluded = computeDrExclusions({
          trades: simTrades.map((t) => ({
            tradeKey: t.tradeKey,
            attemptId: attemptBySession.get(t.sessionId) ?? null,
          })),
          drafts,
          resetCounts,
        });

        // Finalized drafts on attempts with no session yet are
        // journal-visible now (2026-10-18 rule) — rebuild their rows
        // from recorded events exactly like the journal does.
        const sessionIds = new Set(sessionRows.map((s) => s.id));
        const finalizedAttemptIds = new Set(
          drafts.filter((d) => d.status === "finalized").map((d) => d.attemptId),
        );
        const candidates = attempts.filter(
          (a) => finalizedAttemptIds.has(a.id) && !(a.session_id && sessionIds.has(a.session_id)),
        );
        if (candidates.length > 0) {
          const dsIds = [...new Set(candidates.map((a) => a.dataset_id).filter(Boolean))] as string[];
          const datasetById = new Map<string, { ticker: string; tradeDate: string }>();
          if (dsIds.length > 0) {
            const { data: dsRows } = await supabase
              .from("daily_replay_datasets")
              .select("id,ticker,trade_date")
              .in("id", dsIds);
            for (const r of (dsRows ?? []) as { id: string; ticker: string; trade_date: string }[]) {
              datasetById.set(r.id, { ticker: r.ticker, tradeDate: r.trade_date });
            }
          }
          const eventsByAttempt = new Map<string, DrEvent[]>();
          const PAGE = 1000, MAX = 50000;
          for (let from = 0; from < MAX; from += PAGE) {
            const { data: evRows, error: evErr } = await supabase
              .from("daily_replay_events")
              .select("attempt_id,seq,type,wall_ts,market_idx,market_ts,payload")
              .in("attempt_id", candidates.map((a) => a.id))
              .order("attempt_id", { ascending: true })
              .order("seq", { ascending: true })
              .range(from, from + PAGE - 1);
            if (evErr || !evRows) break;
            for (const r of evRows as Record<string, unknown>[]) {
              const arr = eventsByAttempt.get(r.attempt_id as string) ?? [];
              arr.push({
                seq: Number(r.seq),
                type: r.type as DrEvent["type"],
                wallTs: r.wall_ts ? new Date(r.wall_ts as string).getTime() : 0,
                marketIdx: r.market_idx != null ? Number(r.market_idx) : null,
                marketTs: r.market_ts != null ? Number(r.market_ts) : null,
                payload: (r.payload ?? {}) as Record<string, unknown>,
              });
              eventsByAttempt.set(r.attempt_id as string, arr);
            }
            if (evRows.length < PAGE) break;
          }
          for (const a of candidates) {
            const ds = a.dataset_id ? datasetById.get(a.dataset_id) : undefined;
            if (!ds) continue;
            const events = eventsByAttempt.get(a.id) ?? [];
            for (const d of drafts) {
              if (d.attemptId !== a.id || d.status !== "finalized") continue;
              const row = buildPreCompletionTradeFromEvents(d, events, ds);
              if (row) preTrades.push(row);
            }
          }
        }
      } catch { /* DR enrichment optional — dashboard continues without it */ }
    }

    /* ---- real-market trades (batched fills) ---- */
    const { data: realRows, error: rErr } = await supabase
      .from("journal_real_trades")
      .select("id,ticker,trade_date,direction,stop_loss,target")
      .order("trade_date", { ascending: false })
      .limit(500);
    if (rErr) throw new Error(rErr.message);
    const realTrades = (realRows ?? []) as {
      id: string; ticker: string; trade_date: string;
      direction: "long" | "short"; stop_loss: number | null; target: number | null;
    }[];
    const fillsByTrade = new Map<string, RealFill[]>();
    if (realTrades.length > 0) {
      const { data: fillRows } = await supabase
        .from("journal_real_fills")
        .select("*")
        .in("trade_id", realTrades.map((t) => t.id))
        .order("fill_time", { ascending: true })
        .order("id", { ascending: true })
        .limit(10000);
      for (const f of (fillRows ?? []) as Record<string, unknown>[]) {
        const rf: RealFill = {
          id: f.id as string,
          side: f.side as RealFill["side"],
          qty: Number(f.qty),
          price: Number(f.price),
          fees: f.fees == null ? null : Number(f.fees),
          fill_time: (f.fill_time as string | null) ?? null,
        };
        const arr = fillsByTrade.get(f.trade_id as string) ?? [];
        arr.push(rf);
        fillsByTrade.set(f.trade_id as string, arr);
      }
    }

    /* ---- assemble closed set + plan adherence ---- */
    const trades: DashboardTrade[] = [];
    const closedKeys = new Set<string>();
    for (const t of simTrades) {
      if (excluded.has(t.tradeKey)) continue;
      trades.push({ ticker: t.ticker, tradeDate: t.tradeDate, realizedPnl: t.realizedPnl, source: "simulator" });
      closedKeys.add(t.tradeKey);
    }
    for (const t of preTrades) {
      trades.push({ ticker: t.ticker, tradeDate: t.tradeDate, realizedPnl: t.realizedPnl, source: "simulator" });
      closedKeys.add(t.tradeKey);
    }
    for (const rt of realTrades) {
      const calc = calcRealTrade(
        fillsByTrade.get(rt.id) ?? [], rt.direction,
        rt.stop_loss != null ? Number(rt.stop_loss) : null,
        rt.target != null ? Number(rt.target) : null,
      );
      if (!calc.isClosed) continue; // journal metrics are closed-only
      trades.push({ ticker: rt.ticker, tradeDate: rt.trade_date, realizedPnl: calc.netRealized, source: "real" });
      closedKeys.add(`real:${rt.id}`);
    }

    let planRecorded = 0, planFollowed = 0;
    try {
      const { data: metaRows } = await supabase
        .from("journal_trade_meta")
        .select("trade_key,followed_plan")
        .not("followed_plan", "is", null)
        .limit(2000);
      for (const m of (metaRows ?? []) as { trade_key: string; followed_plan: boolean }[]) {
        if (!closedKeys.has(m.trade_key)) continue;
        planRecorded++;
        if (m.followed_plan) planFollowed++;
      }
    } catch { /* annotations optional */ }

    return {
      user: {
        email: user.email ?? "",
        displayName: (user.user_metadata?.display_name as string | undefined) ?? null,
      },
      entitlement,
      trades,
      draftsToReview,
      planRecorded,
      planFollowed,
      error: null,
    };
  } catch (e) {
    return { ...EMPTY, error: e instanceof Error ? e.message : "Could not load dashboard data." };
  }
}
