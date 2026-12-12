/**
 * Data sources for the order-flow engine.
 *
 * Phase 1 ships:
 *  - FixtureSource: deterministic SIMULATED session, streamable at
 *    adjustable speed with pause/step. The same event list drives
 *    "live" fixture streaming and replay, through the identical
 *    aggregation path (replay-parity proof).
 *  - DxFeedSource / IqFeedSource: interface stubs that report
 *    NOT CONNECTED. They never fabricate a live connection; real
 *    adapters land when data access is granted (dxFeed partner
 *    agreement / IQFeed developer registration).
 */
import { generateFixtureEvents, FIXTURE_LABEL, FIXTURE_SYMBOL } from "./fixture";
import type {
  DataSource,
  FeedInfo,
  MarketEvent,
} from "./types";

type Handler = (ev: MarketEvent) => void;
type StatusHandler = (info: FeedInfo) => void;

abstract class BaseSource implements DataSource {
  abstract readonly id: string;
  abstract readonly label: string;
  abstract readonly provenance: FeedInfo["provenance"];
  protected handlers = new Map<string, Set<Handler>>();
  protected statusHandlers = new Set<StatusHandler>();
  protected status: FeedInfo["status"] = "not-connected";
  protected detail: string | undefined;
  protected lastEventTs: number | null = null;

  info(): FeedInfo {
    return {
      sourceId: this.id,
      label: this.label,
      status: this.status,
      provenance: this.provenance,
      detail: this.detail,
      lastEventTs: this.lastEventTs,
    };
  }
  protected setStatus(status: FeedInfo["status"], detail?: string) {
    this.status = status;
    this.detail = detail;
    const info = this.info();
    this.statusHandlers.forEach((h) => h(info));
  }
  protected emit(ev: MarketEvent) {
    this.lastEventTs = ev.ts;
    this.handlers.get(ev.symbol)?.forEach((h) => h(ev));
  }
  subscribe(symbol: string, handler: Handler): () => void {
    let set = this.handlers.get(symbol);
    if (!set) {
      set = new Set();
      this.handlers.set(symbol, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }
  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }
  abstract connect(): void;
  abstract disconnect(): void;
}

export class FixtureSource extends BaseSource {
  readonly id = "fixture";
  readonly label = FIXTURE_LABEL;
  readonly provenance = "simulated" as const;
  private events: MarketEvent[];
  private cursor = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private simNow: number | null = null;
  /** Simulated seconds advanced per real second. */
  speed = 60;
  playing = false;

  constructor(seed = 20261211) {
    super();
    this.events = generateFixtureEvents(seed);
  }

  get symbol(): string {
    return FIXTURE_SYMBOL;
  }
  get totalEvents(): number {
    return this.events.length;
  }
  get position(): number {
    return this.cursor;
  }
  get sessionStart(): number {
    return this.events[0]?.ts ?? 0;
  }
  get sessionEnd(): number {
    return this.events[this.events.length - 1]?.ts ?? 0;
  }

  connect(): void {
    this.setStatus("connected", FIXTURE_LABEL);
  }

  disconnect(): void {
    this.pause();
    this.setStatus("not-connected");
  }

  /** Emit every event synchronously (tests / instant replay). */
  emitAll(): void {
    while (this.cursor < this.events.length) {
      this.emit(this.events[this.cursor++]);
    }
  }

  /** Emit events up to a simulated timestamp. Returns count emitted. */
  emitUntil(ts: number): number {
    let n = 0;
    while (
      this.cursor < this.events.length &&
      this.events[this.cursor].ts <= ts
    ) {
      this.emit(this.events[this.cursor++]);
      n++;
    }
    return n;
  }

  /** Step forward one trade (plus any quotes before it). */
  stepTrade(): boolean {
    let sawTrade = false;
    while (this.cursor < this.events.length && !sawTrade) {
      const ev = this.events[this.cursor++];
      this.emit(ev);
      if (ev.kind === "trade") sawTrade = true;
    }
    return sawTrade;
  }

  /**
   * Advance simulated time by `simMs` and emit everything due.
   * The page drives this from its single requestAnimationFrame loop
   * (emit → snapshot → draw in one frame, no interval jitter).
   * Returns true while events remain.
   */
  advance(simMs: number): boolean {
    if (this.simNow === null)
      this.simNow =
        this.cursor > 0 ? this.events[this.cursor - 1].ts : this.sessionStart;
    this.simNow += simMs;
    this.emitUntil(this.simNow);
    return this.cursor < this.events.length;
  }

  play(): void {
    if (this.playing) return;
    this.playing = true;
    this.setStatus("connected", FIXTURE_LABEL);
    const tickMs = 50;
    this.timer = setInterval(() => {
      if (!this.advance(this.speed * tickMs)) this.pause();
    }, tickMs);
  }

  pause(): void {
    this.playing = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  reset(): void {
    this.pause();
    this.cursor = 0;
    this.simNow = null;
    this.lastEventTs = null;
  }
}

class NotConnectedStub extends BaseSource {
  constructor(
    readonly id: string,
    readonly label: string,
    private reason: string,
  ) {
    super();
    this.detail = reason;
  }
  readonly provenance = "consolidated" as const;
  connect(): void {
    // Honest stub: no credentials/entitlement exist yet, so there is
    // no connection to make. Never simulate one.
    this.setStatus("not-connected", this.reason);
  }
  disconnect(): void {
    this.setStatus("not-connected", this.reason);
  }
}

export function dxFeedStub(): DataSource {
  return new NotConnectedStub(
    "dxfeed",
    "dxFeed",
    "NOT CONNECTED — dxFeed API access requires a partner (B2B/B2B2C) agreement; retail subscriptions are display-only inside partner platforms.",
  );
}

export function iqFeedStub(): DataSource {
  return new NotConnectedStub(
    "iqfeed",
    "IQFeed",
    "NOT CONNECTED — IQFeed adapter requires developer registration, an active subscription, and a Windows host running IQConnect.",
  );
}
