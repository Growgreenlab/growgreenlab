/**
 * GrowGreenLab Order Flow Engine — provider-independent data model.
 *
 * Phase 1 (branch order-flow-phase1). The aggregation/classification core
 * consumes ONLY these normalized events. No dxFeed/IQFeed-specific format
 * may leak past a DataSource adapter.
 *
 * Provenance discipline (master prompt §1/§12): every series is labelled
 * exchange-reported, consolidated, inferred, estimated, or simulated.
 * Aggressor side on US equities is ALWAYS inferred — there is no
 * exchange-reported aggressor flag on the consolidated tape.
 */

export type Provenance =
  | "exchange-reported"
  | "consolidated"
  | "inferred"
  | "estimated"
  | "simulated";

export type SessionPhase = "premarket" | "regular" | "afterhours" | "closed";

export interface TradeEvent {
  kind: "trade";
  /** Unique event id from the source — used for dedup. */
  id: string;
  symbol: string;
  /** Exchange timestamp, ms since epoch. */
  ts: number;
  /** Local receive timestamp, ms since epoch (latency monitoring). */
  receivedTs?: number;
  price: number;
  size: number;
  venue?: string;
  /**
   * Sale-condition codes, normalized lowercase strings.
   * Recognized by the eligibility filter: "late", "out-of-sequence",
   * "bust", "cancel", "correction" (excluded from bars),
   * "form-t" / "extended" (extended-hours print, eligible, flagged).
   */
  conditions?: string[];
  extendedHours: boolean;
  provenance: Provenance;
}

export interface QuoteEvent {
  kind: "quote";
  id: string;
  symbol: string;
  ts: number;
  receivedTs?: number;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  venue?: string;
  provenance: Provenance;
}

/** Market-by-price book update (Phase 2 DOM/heatmap; type defined now). */
export interface BookEvent {
  kind: "book";
  id: string;
  symbol: string;
  ts: number;
  venue: string;
  side: "bid" | "ask";
  price: number;
  /** New aggregate size at this price level (0 = level removed). */
  size: number;
  provenance: Provenance;
}

export interface SessionEvent {
  kind: "session";
  id: string;
  symbol: string;
  ts: number;
  event: "halt" | "resume" | "session-open" | "session-close";
  phase: SessionPhase;
}

export type MarketEvent = TradeEvent | QuoteEvent | BookEvent | SessionEvent;

export type FeedStatus =
  | "not-connected"
  | "connecting"
  | "connected"
  | "stale"
  | "error";

export interface FeedInfo {
  sourceId: string;
  label: string;
  status: FeedStatus;
  provenance: Provenance;
  /** Human-readable detail, e.g. why a stub source is not connected. */
  detail?: string;
  lastEventTs: number | null;
}

/**
 * Provider-independent data source. Adapters (fixture, dxFeed, IQFeed)
 * implement this; the engine and UI never see provider formats.
 *
 * Reconnection semantics: on disconnect the adapter must emit a status
 * change, reconnect with backoff, resubscribe, and rely on event-id
 * dedup in the aggregator so replayed/backfilled events never
 * double-count volume (acceptance criterion 10).
 */
export interface DataSource {
  readonly id: string;
  readonly label: string;
  readonly provenance: Provenance;
  info(): FeedInfo;
  connect(): void;
  disconnect(): void;
  subscribe(
    symbol: string,
    handler: (ev: MarketEvent) => void,
  ): () => void;
  onStatus(handler: (info: FeedInfo) => void): () => void;
}

/* ------------------------------------------------------------------ */
/* Session calendar (America/New_York)                                 */
/* ------------------------------------------------------------------ */

const etFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour12: false,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export interface EtParts {
  date: string; // YYYY-MM-DD in ET
  minutes: number; // minutes since ET midnight
}

export function etParts(ts: number): EtParts {
  const parts = etFormatter.formatToParts(new Date(ts));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hour = Number(get("hour")) % 24;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + Number(get("minute")),
  };
}

export const PREMARKET_START_MIN = 4 * 60; // 04:00 ET
export const RTH_START_MIN = 9 * 60 + 30; // 09:30 ET
export const RTH_END_MIN = 16 * 60; // 16:00 ET
export const AFTERHOURS_END_MIN = 20 * 60; // 20:00 ET

export function sessionPhaseFor(ts: number): SessionPhase {
  const { minutes } = etParts(ts);
  if (minutes >= PREMARKET_START_MIN && minutes < RTH_START_MIN)
    return "premarket";
  if (minutes >= RTH_START_MIN && minutes < RTH_END_MIN) return "regular";
  if (minutes >= RTH_END_MIN && minutes < AFTERHOURS_END_MIN)
    return "afterhours";
  return "closed";
}
