/**
 * Order-flow aggregation engine — pure TypeScript, framework-free.
 *
 * Builds footprint bars (Bid×Ask cells per price level), delta, CVD,
 * session volume profile, VWAP and HOD from normalized events.
 *
 * Design invariants (acceptance criteria 3–7, 10):
 *  - delta = askVol − bidVol, per level, per bar, everywhere.
 *  - Sum of all cell volumes = sum of eligible source trade sizes.
 *  - CVD / VWAP are derived at snapshot time from time-ordered bars,
 *    so out-of-order arrival cannot corrupt running totals.
 *  - Duplicate event ids are dropped (reconnection safety).
 *  - The identical code path serves live streaming and replay.
 */
import { AggressorClassifier, isEligibleTrade } from "./classify";
import {
  etParts,
  sessionPhaseFor,
  PREMARKET_START_MIN,
  RTH_START_MIN,
  type MarketEvent,
  type SessionPhase,
} from "./types";

export type CvdResetMode =
  | "daily"
  | "premarket"
  | "rth"
  | "manual"
  | "continuous";

export interface AggregatorConfig {
  barMinutes: number;
  /** Price-level grouping in dollars (0.01 default; 0.005/0.001 sub-$1). */
  priceGroup: number;
  /** Diagonal imbalance ratio, e.g. 3 = 300%. */
  imbalanceRatio: number;
  /** Minimum aggressive volume for an imbalance flag (low-liquidity guard). */
  imbalanceMinVolume: number;
  /** Consecutive imbalances that form a stack. */
  stackedCount: number;
  cvdReset: CvdResetMode;
  /** Split neutral volume 50/50 into bid/ask instead of excluding. */
  neutralSplit: boolean;
}

export const DEFAULT_CONFIG: AggregatorConfig = {
  barMinutes: 1,
  priceGroup: 0.01,
  imbalanceRatio: 3,
  imbalanceMinVolume: 100,
  stackedCount: 3,
  cvdReset: "daily",
  neutralSplit: false,
};

export interface FootprintCell {
  price: number;
  bidVol: number;
  askVol: number;
  neutralVol: number;
  trades: number;
  delta: number;
  imbalance: "buy" | "sell" | null;
  stacked: boolean;
}

export interface FootprintBar {
  start: number;
  phase: SessionPhase;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  bidVol: number;
  askVol: number;
  neutralVol: number;
  delta: number;
  deltaPct: number;
  /** Cumulative delta after this bar (inferred). */
  cvd: number;
  /** Session VWAP after this bar. */
  vwap: number;
  /** % of bar volume with no classifiable aggressor side. */
  unclassifiedPct: number;
  pocPrice: number | null;
  cells: FootprintCell[]; // sorted price descending
}

export interface VolumeProfile {
  poc: number | null;
  vah: number | null;
  val: number | null;
  totalVolume: number;
  levels: { price: number; volume: number }[]; // price descending
}

export interface AggregatorSnapshot {
  symbol: string;
  bars: FootprintBar[];
  profile: VolumeProfile;
  hod: number | null;
  premarketHod: number | null;
  rthHod: number | null;
  vwap: number | null;
  cvd: number;
  totalEligibleVolume: number;
  totalNeutralVolume: number;
  unclassifiedPct: number;
  lastEventTs: number | null;
  lastPrice: number | null;
  phase: SessionPhase;
  duplicatesDropped: number;
  ineligibleDropped: number;
}

interface MutableCell {
  price: number;
  bidVol: number;
  askVol: number;
  neutralVol: number;
  trades: number;
}

interface MutableBar {
  start: number;
  /** Incremented on every ingest touching this bar (snapshot cache). */
  version: number;
  /** Cached ET date + CVD reset key inputs (avoid Intl per snapshot). */
  etDate: string;
  etMinutes: number;
  open: number;
  high: number;
  low: number;
  close: number;
  firstTs: number;
  lastTs: number;
  volume: number;
  bidVol: number;
  askVol: number;
  neutralVol: number;
  pvSum: number;
  cells: Map<number, MutableCell>;
}

export class OrderFlowAggregator {
  private cfg: AggregatorConfig;
  private classifier = new AggressorClassifier();
  private bars = new Map<number, MutableBar>();
  private seenIds = new Set<string>();
  private profileLevels = new Map<number, number>();
  private manualCvdEpoch = 0;
  private configVersion = 0;
  private profileVersion = 0;
  private barCache = new Map<
    number,
    { version: number; configVersion: number; bar: FootprintBar }
  >();
  private profileCache: { version: number; profile: VolumeProfile } | null =
    null;
  private orderedCache: MutableBar[] | null = null;
  private cvdEpochByBar = new Map<number, number>();

  totalEligibleVolume = 0;
  totalNeutralVolume = 0;
  duplicatesDropped = 0;
  ineligibleDropped = 0;
  lastEventTs: number | null = null;
  lastPrice: number | null = null;
  hod: number | null = null;
  premarketHod: number | null = null;
  rthHod: number | null = null;

  constructor(
    readonly symbol: string,
    config: Partial<AggregatorConfig> = {},
  ) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
  }

  get config(): AggregatorConfig {
    return this.cfg;
  }

  setConfig(patch: Partial<AggregatorConfig>): void {
    this.cfg = { ...this.cfg, ...patch };
    this.configVersion++;
  }

  /** Manual CVD reset: bars from now on start a new CVD epoch. */
  resetCvd(): void {
    this.manualCvdEpoch++;
    this.configVersion++;
  }

  private groupPrice(price: number): number {
    const g = this.cfg.priceGroup;
    // Round to avoid float dust in map keys.
    return Math.round(Math.floor(price / g + 1e-9) * g * 1e6) / 1e6;
  }

  private barStart(ts: number): number {
    const span = this.cfg.barMinutes * 60_000;
    return Math.floor(ts / span) * span;
  }

  /** Ingest one normalized event. Returns true if it changed state. */
  ingest(ev: MarketEvent): boolean {
    if (ev.symbol !== this.symbol) return false;
    if (this.seenIds.has(ev.id)) {
      this.duplicatesDropped++;
      return false;
    }
    this.seenIds.add(ev.id);
    if (ev.kind === "quote") {
      this.classifier.onQuote(ev);
      this.lastEventTs = ev.ts;
      return true;
    }
    if (ev.kind !== "trade") return false;
    if (!isEligibleTrade(ev)) {
      this.ineligibleDropped++;
      return false;
    }
    this.lastEventTs = ev.ts;
    this.lastPrice = ev.price;
    const { side } = this.classifier.classify(ev);

    const start = this.barStart(ev.ts);
    let bar = this.bars.get(start);
    if (!bar) {
      const parts = etParts(start);
      bar = {
        start,
        version: 0,
        etDate: parts.date,
        etMinutes: parts.minutes,
        open: ev.price,
        high: ev.price,
        low: ev.price,
        close: ev.price,
        firstTs: ev.ts,
        lastTs: ev.ts,
        volume: 0,
        bidVol: 0,
        askVol: 0,
        neutralVol: 0,
        pvSum: 0,
        cells: new Map(),
      };
      this.bars.set(start, bar);
      this.cvdEpochByBar.set(start, this.manualCvdEpoch);
      this.orderedCache = null;
    }
    if (ev.ts <= bar.firstTs) {
      bar.open = ev.price;
      bar.firstTs = ev.ts;
    }
    if (ev.ts >= bar.lastTs) {
      bar.close = ev.price;
      bar.lastTs = ev.ts;
    }
    bar.version++;
    bar.high = Math.max(bar.high, ev.price);
    bar.low = Math.min(bar.low, ev.price);
    bar.volume += ev.size;
    bar.pvSum += ev.price * ev.size;

    const level = this.groupPrice(ev.price);
    let cell = bar.cells.get(level);
    if (!cell) {
      cell = { price: level, bidVol: 0, askVol: 0, neutralVol: 0, trades: 0 };
      bar.cells.set(level, cell);
    }
    cell.trades++;

    const split = this.cfg.neutralSplit && side === "neutral";
    const bidAdd = side === "sell" ? ev.size : split ? ev.size / 2 : 0;
    const askAdd = side === "buy" ? ev.size : split ? ev.size / 2 : 0;
    const neutralAdd = side === "neutral" && !split ? ev.size : 0;
    cell.bidVol += bidAdd;
    cell.askVol += askAdd;
    cell.neutralVol += neutralAdd;
    bar.bidVol += bidAdd;
    bar.askVol += askAdd;
    bar.neutralVol += neutralAdd;
    if (side === "neutral") this.totalNeutralVolume += ev.size;

    this.profileLevels.set(
      level,
      (this.profileLevels.get(level) ?? 0) + ev.size,
    );
    this.profileVersion++;
    this.totalEligibleVolume += ev.size;

    const phase = sessionPhaseFor(ev.ts);
    this.hod = this.hod === null ? ev.price : Math.max(this.hod, ev.price);
    if (phase === "premarket")
      this.premarketHod =
        this.premarketHod === null
          ? ev.price
          : Math.max(this.premarketHod, ev.price);
    if (phase === "regular")
      this.rthHod =
        this.rthHod === null ? ev.price : Math.max(this.rthHod, ev.price);
    return true;
  }

  private cvdResetKey(bar: MutableBar): string {
    const mode = this.cfg.cvdReset;
    if (mode === "continuous") return "all";
    if (mode === "manual")
      return `manual-${this.cvdEpochByBar.get(bar.start) ?? 0}`;
    const date = bar.etDate;
    const minutes = bar.etMinutes;
    if (mode === "daily") return date;
    if (mode === "rth")
      return minutes >= RTH_START_MIN ? `${date}-rth` : `${date}-pre`;
    // premarket: reset at premarket start and again at RTH start
    if (minutes >= RTH_START_MIN) return `${date}-rth`;
    if (minutes >= PREMARKET_START_MIN) return `${date}-pre`;
    return `${date}-off`;
  }

  private buildCells(bar: MutableBar): FootprintCell[] {
    const sorted = [...bar.cells.values()].sort((a, b) => b.price - a.price);
    const { imbalanceRatio, imbalanceMinVolume, stackedCount } = this.cfg;
    const cells: FootprintCell[] = sorted.map((c, i) => {
      // Diagonal imbalance: ask vol at this level vs bid vol one level
      // below (buy), bid vol here vs ask vol one level above (sell).
      const below = sorted[i + 1];
      const above = sorted[i - 1];
      let imbalance: "buy" | "sell" | null = null;
      if (
        below &&
        c.askVol >= imbalanceMinVolume &&
        c.askVol >= imbalanceRatio * Math.max(below.bidVol, 1)
      ) {
        imbalance = "buy";
      } else if (
        above &&
        c.bidVol >= imbalanceMinVolume &&
        c.bidVol >= imbalanceRatio * Math.max(above.askVol, 1)
      ) {
        imbalance = "sell";
      }
      return {
        price: c.price,
        bidVol: c.bidVol,
        askVol: c.askVol,
        neutralVol: c.neutralVol,
        trades: c.trades,
        delta: c.askVol - c.bidVol,
        imbalance,
        stacked: false,
      };
    });
    // Stacked: runs of >= stackedCount consecutive same-side imbalances.
    let runSide: "buy" | "sell" | null = null;
    let runStart = 0;
    for (let i = 0; i <= cells.length; i++) {
      const side = i < cells.length ? cells[i].imbalance : null;
      if (side !== runSide) {
        if (runSide !== null && i - runStart >= stackedCount) {
          for (let j = runStart; j < i; j++) cells[j].stacked = true;
        }
        runSide = side;
        runStart = i;
      }
    }
    return cells;
  }

  private buildProfile(): VolumeProfile {
    if (this.profileCache && this.profileCache.version === this.profileVersion)
      return this.profileCache.profile;
    const profile = this.buildProfileUncached();
    this.profileCache = { version: this.profileVersion, profile };
    return profile;
  }

  private buildProfileUncached(): VolumeProfile {
    const levels = [...this.profileLevels.entries()]
      .map(([price, volume]) => ({ price, volume }))
      .sort((a, b) => b.price - a.price);
    const total = levels.reduce((s, l) => s + l.volume, 0);
    if (levels.length === 0 || total === 0)
      return { poc: null, vah: null, val: null, totalVolume: 0, levels };
    let pocIdx = 0;
    for (let i = 1; i < levels.length; i++)
      if (levels[i].volume > levels[pocIdx].volume) pocIdx = i;
    // Value area: expand from POC until >= 70% of volume included.
    const target = total * 0.7;
    let lo = pocIdx;
    let hi = pocIdx;
    let included = levels[pocIdx].volume;
    while (included < target && (lo > 0 || hi < levels.length - 1)) {
      const upVol = lo > 0 ? levels[lo - 1].volume : -1;
      const downVol = hi < levels.length - 1 ? levels[hi + 1].volume : -1;
      if (upVol >= downVol) {
        lo--;
        included += levels[lo].volume;
      } else {
        hi++;
        included += levels[hi].volume;
      }
    }
    return {
      poc: levels[pocIdx].price,
      vah: levels[lo].price,
      val: levels[hi].price,
      totalVolume: total,
      levels,
    };
  }

  snapshot(): AggregatorSnapshot {
    if (!this.orderedCache)
      this.orderedCache = [...this.bars.values()].sort(
        (a, b) => a.start - b.start,
      );
    const ordered = this.orderedCache;
    let cvd = 0;
    let cvdKey: string | null = null;
    let pvCum = 0;
    let volCum = 0;
    let vwapDate: string | null = null;
    const bars: FootprintBar[] = ordered.map((b) => {
      const key = this.cvdResetKey(b);
      if (key !== cvdKey) {
        cvd = 0;
        cvdKey = key;
      }
      const delta = b.askVol - b.bidVol;
      cvd += delta;
      const date = b.etDate;
      if (date !== vwapDate) {
        pvCum = 0;
        volCum = 0;
        vwapDate = date;
      }
      pvCum += b.pvSum;
      volCum += b.volume;
      const vwap = volCum > 0 ? pvCum / volCum : b.close;
      // Closed bars are immutable: reuse the built bar (cells included)
      // and only patch the cumulative fields. Only the live bar rebuilds.
      const cached = this.barCache.get(b.start);
      if (
        cached &&
        cached.version === b.version &&
        cached.configVersion === this.configVersion
      ) {
        cached.bar.cvd = cvd;
        cached.bar.vwap = vwap;
        return cached.bar;
      }
      const cells = this.buildCells(b);
      let pocPrice: number | null = null;
      let pocVol = -1;
      for (const c of cells) {
        const v = c.bidVol + c.askVol + c.neutralVol;
        if (v > pocVol) {
          pocVol = v;
          pocPrice = c.price;
        }
      }
      const bar: FootprintBar = {
        start: b.start,
        phase: sessionPhaseFor(b.start),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        bidVol: b.bidVol,
        askVol: b.askVol,
        neutralVol: b.neutralVol,
        delta,
        deltaPct: b.volume > 0 ? (delta / b.volume) * 100 : 0,
        cvd,
        vwap,
        unclassifiedPct:
          b.volume > 0 ? (b.neutralVol / b.volume) * 100 : 0,
        pocPrice,
        cells,
      };
      this.barCache.set(b.start, {
        version: b.version,
        configVersion: this.configVersion,
        bar,
      });
      return bar;
    });
    const last = bars[bars.length - 1];
    return {
      symbol: this.symbol,
      bars,
      profile: this.buildProfile(),
      hod: this.hod,
      premarketHod: this.premarketHod,
      rthHod: this.rthHod,
      vwap: last ? last.vwap : null,
      cvd: last ? last.cvd : 0,
      totalEligibleVolume: this.totalEligibleVolume,
      totalNeutralVolume: this.totalNeutralVolume,
      unclassifiedPct:
        this.totalEligibleVolume > 0
          ? (this.totalNeutralVolume / this.totalEligibleVolume) * 100
          : 0,
      lastEventTs: this.lastEventTs,
      lastPrice: this.lastPrice,
      phase:
        this.lastEventTs !== null
          ? sessionPhaseFor(this.lastEventTs)
          : "closed",
      duplicatesDropped: this.duplicatesDropped,
      ineligibleDropped: this.ineligibleDropped,
    };
  }
}
