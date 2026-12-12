/**
 * Unit tests for the order-flow engine (Phase 1).
 * Run: npx -y tsx lib/orderflow/orderflow.test.ts
 *
 * Covers acceptance criteria 2–7, 10, 11 (fixture-level):
 * classification transparency, delta = ask − bid, CVD + resets,
 * footprint totals = eligible source volume, profile totals,
 * dedup/out-of-order safety, replay parity.
 */
import { OrderFlowAggregator } from "./aggregate";
import { AggressorClassifier, isEligibleTrade } from "./classify";
import {
  generateFixtureEvents,
  parseRecordedTicks,
  FIXTURE_SYMBOL,
} from "./fixture";
import { FixtureSource, dxFeedStub, iqFeedStub } from "./source";
import type { QuoteEvent, TradeEvent } from "./types";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FAIL: ${name}`);
  }
}
function approx(name: string, a: number, b: number, eps = 1e-6) {
  check(`${name} (${a} ≈ ${b})`, Math.abs(a - b) <= eps);
}

/* 2026-12-11 EST (UTC-5): 09:30 ET = 14:30 UTC */
const T = (h: number, m: number, s = 0) =>
  Date.UTC(2026, 11, 11, h + 5, m, s);
let seq = 0;
const quote = (ts: number, bid: number, ask: number): QuoteEvent => ({
  kind: "quote",
  id: `q${seq++}`,
  symbol: "TEST",
  ts,
  bid,
  ask,
  bidSize: 1000,
  askSize: 1000,
  provenance: "consolidated",
});
const trade = (
  ts: number,
  price: number,
  size: number,
  conditions: string[] = [],
): TradeEvent => ({
  kind: "trade",
  id: `t${seq++}`,
  symbol: "TEST",
  ts,
  price,
  size,
  conditions,
  extendedHours: false,
  provenance: "consolidated",
});

/* ---------------- classification (criterion 2) ---------------- */
{
  const c = new AggressorClassifier();
  c.onQuote(quote(T(9, 30), 2.0, 2.02));
  check("trade at ask = buy (quote rule)",
    c.classify(trade(T(9, 30, 1), 2.02, 100)).side === "buy");
  check("trade at bid = sell (quote rule)",
    c.classify(trade(T(9, 30, 2), 2.0, 100)).side === "sell");
  check("classification labelled inferred",
    c.classify(trade(T(9, 30, 3), 2.02, 100)).provenance === "inferred");

  const c2 = new AggressorClassifier();
  c2.onQuote(quote(T(9, 30), 2.0, 2.04));
  c2.classify(trade(T(9, 30, 1), 2.0, 100)); // sell, last=2.00
  check("inside-spread uptick = buy (tick rule)",
    c2.classify(trade(T(9, 30, 2), 2.02, 100)).side === "buy");
  check("zero tick carries direction",
    c2.classify(trade(T(9, 30, 3), 2.02, 100)).side === "buy");
  check("inside-spread downtick = sell",
    c2.classify(trade(T(9, 30, 4), 2.01, 100)).side === "sell");

  const c3 = new AggressorClassifier();
  check("no quote, no history = neutral",
    c3.classify(trade(T(9, 30), 2.01, 100)).side === "neutral");

  check("late print ineligible",
    !isEligibleTrade(trade(T(9, 30), 2.0, 100, ["late"])));
  check("bust ineligible",
    !isEligibleTrade(trade(T(9, 30), 2.0, 100, ["bust"])));
  check("form-t eligible",
    isEligibleTrade(trade(T(9, 30), 2.0, 100, ["form-t"])));
  check("zero size ineligible", !isEligibleTrade(trade(T(9, 30), 2.0, 0)));
}

/* ---------------- delta / CVD / totals (criteria 3,4,6,7) ---------------- */
{
  const agg = new OrderFlowAggregator("TEST");
  agg.ingest(quote(T(9, 30), 2.0, 2.01));
  agg.ingest(trade(T(9, 30, 5), 2.01, 1000)); // buy
  agg.ingest(trade(T(9, 30, 10), 2.0, 400)); // sell
  agg.ingest(trade(T(9, 31, 5), 2.01, 600)); // buy, next bar
  const snap = agg.snapshot();
  check("two bars built", snap.bars.length === 2);
  approx("bar1 delta = ask − bid", snap.bars[0].delta, 600);
  approx("bar1 deltaPct", snap.bars[0].deltaPct, (600 / 1400) * 100);
  approx("CVD accumulates", snap.bars[1].cvd, 1200);
  approx("snapshot CVD = last bar CVD", snap.cvd, 1200);
  const cellVol = snap.bars.reduce(
    (s, b) =>
      s + b.cells.reduce((x, c) => x + c.bidVol + c.askVol + c.neutralVol, 0),
    0,
  );
  approx("footprint totals = eligible volume", cellVol, 2000);
  approx("profile total = eligible volume", snap.profile.totalVolume, 2000);
  check("profile POC exists", snap.profile.poc !== null);
  check("VAH >= POC >= VAL",
    snap.profile.vah! >= snap.profile.poc! &&
      snap.profile.poc! >= snap.profile.val!);
  approx("HOD tracked", snap.hod!, 2.01);
  check("VWAP within traded range", snap.vwap! >= 2.0 && snap.vwap! <= 2.01);
}

/* ---------------- CVD resets (criterion 5) ---------------- */
{
  const build = (mode: "daily" | "rth" | "premarket" | "continuous") => {
    const agg = new OrderFlowAggregator("TEST", { cvdReset: mode });
    agg.ingest(quote(T(8, 0), 1.5, 1.51));
    agg.ingest(trade(T(8, 0, 5), 1.51, 500)); // premarket buy
    agg.ingest(quote(T(9, 30), 1.6, 1.61));
    agg.ingest(trade(T(9, 30, 5), 1.61, 300)); // RTH buy
    return agg.snapshot();
  };
  approx("daily CVD carries premarket into RTH", build("daily").cvd, 800);
  approx("rth CVD resets at 09:30", build("rth").cvd, 300);
  approx("premarket CVD resets at 09:30", build("premarket").cvd, 300);
  approx("continuous CVD never resets", build("continuous").cvd, 800);

  const agg = new OrderFlowAggregator("TEST", { cvdReset: "manual" });
  agg.ingest(quote(T(9, 30), 2.0, 2.01));
  agg.ingest(trade(T(9, 30, 5), 2.01, 500));
  agg.resetCvd();
  agg.ingest(trade(T(9, 31, 5), 2.01, 200));
  approx("manual CVD reset", agg.snapshot().cvd, 200);
}

/* ---------------- neutral handling ---------------- */
{
  const agg = new OrderFlowAggregator("TEST");
  agg.ingest(trade(T(9, 30, 1), 2.005, 1000)); // no quote/history → neutral
  const snap = agg.snapshot();
  approx("neutral counted in volume", snap.totalEligibleVolume, 1000);
  approx("neutral excluded from delta", snap.bars[0].delta, 0);
  approx("unclassified % = 100", snap.unclassifiedPct, 100);

  const agg2 = new OrderFlowAggregator("TEST", { neutralSplit: true });
  agg2.ingest(trade(T(9, 30, 1), 2.005, 1000));
  const s2 = agg2.snapshot();
  approx("neutralSplit: bid half", s2.bars[0].bidVol, 500);
  approx("neutralSplit: ask half", s2.bars[0].askVol, 500);
}

/* ---------------- imbalance + stacked ---------------- */
{
  const agg = new OrderFlowAggregator("TEST", {
    imbalanceRatio: 3,
    imbalanceMinVolume: 100,
    stackedCount: 3,
  });
  // Build 4 ascending levels each with heavy ask vs tiny bid below.
  let ts = T(9, 30);
  for (const level of [2.0, 2.01, 2.02, 2.03]) {
    agg.ingest(quote(ts, level - 0.01, level));
    agg.ingest(trade(ts + 1000, level, 900)); // buy at ask
    agg.ingest(quote(ts + 2000, level, level + 0.01));
    agg.ingest(trade(ts + 3000, level, 100)); // sell at bid
    ts += 5000;
  }
  const bar = agg.snapshot().bars[0];
  const buyImb = bar.cells.filter((c) => c.imbalance === "buy");
  check("diagonal buy imbalances flagged", buyImb.length >= 3);
  check("stacked imbalances flagged", bar.cells.some((c) => c.stacked));

  const aggSmall = new OrderFlowAggregator("TEST", {
    imbalanceRatio: 3,
    imbalanceMinVolume: 100,
  });
  aggSmall.ingest(quote(T(9, 30), 1.99, 2.0));
  aggSmall.ingest(trade(T(9, 30, 1), 2.0, 30)); // below min volume
  aggSmall.ingest(quote(T(9, 30, 2), 2.0, 2.01));
  aggSmall.ingest(trade(T(9, 30, 3), 2.0, 1));
  check("min-volume floor blocks tiny imbalance",
    aggSmall.snapshot().bars[0].cells.every((c) => c.imbalance === null));
}

/* ---------------- dedup + out-of-order (criterion 10) ---------------- */
{
  const agg = new OrderFlowAggregator("TEST");
  const q = quote(T(9, 30), 2.0, 2.01);
  const t1 = trade(T(9, 31, 5), 2.01, 500);
  const t0 = trade(T(9, 30, 5), 2.01, 300);
  agg.ingest(q);
  agg.ingest(t1); // later bar first (out of order)
  agg.ingest(t0);
  agg.ingest(t1); // duplicate after "reconnect"
  agg.ingest(q); // duplicate quote
  const snap = agg.snapshot();
  approx("dedup: volume counted once", snap.totalEligibleVolume, 800);
  check("duplicates counted", snap.duplicatesDropped === 2);
  approx("out-of-order CVD still correct", snap.cvd, 800);
  check("bars time-ordered", snap.bars[0].start < snap.bars[1].start);
}

/* ---------------- price grouping sub-$1 ---------------- */
{
  const agg = new OrderFlowAggregator("TEST", { priceGroup: 0.005 });
  agg.ingest(quote(T(9, 30), 0.501, 0.502));
  agg.ingest(trade(T(9, 30, 1), 0.502, 100));
  agg.ingest(trade(T(9, 30, 2), 0.503, 100));
  const cells = agg.snapshot().bars[0].cells;
  check("sub-$1 grouping merges into 0.005 level",
    cells.length === 1 && Math.abs(cells[0].price - 0.5) < 1e-9);
}

/* ---------------- fixture + replay parity (criterion 11) ---------------- */
{
  const events = generateFixtureEvents();
  check("fixture deterministic",
    JSON.stringify(generateFixtureEvents()) === JSON.stringify(events));
  check("fixture has premarket + RTH trades",
    events.some((e) => e.kind === "trade" && e.extendedHours) &&
      events.some((e) => e.kind === "trade" && !e.extendedHours));
  check("fixture provenance simulated",
    events.every((e) => e.kind === "session" || e.provenance === "simulated"));

  // Path A: direct ingest (recorded/replay path).
  const a = new OrderFlowAggregator(FIXTURE_SYMBOL);
  for (const ev of events) a.ingest(ev);
  const snapA = a.snapshot();

  // Path B: FixtureSource streaming path.
  const src = new FixtureSource();
  const b = new OrderFlowAggregator(FIXTURE_SYMBOL);
  src.subscribe(FIXTURE_SYMBOL, (ev) => b.ingest(ev));
  src.connect();
  src.emitAll();
  const snapB = b.snapshot();

  check("replay parity: identical bars",
    JSON.stringify(snapA.bars) === JSON.stringify(snapB.bars));
  approx("fixture eligible volume > 0", snapA.totalEligibleVolume,
    snapB.totalEligibleVolume);
  check("fixture ineligible prints dropped", snapA.ineligibleDropped > 0);
  check("fixture HOD near absorption ceiling",
    snapA.hod !== null && snapA.hod >= 2.45 && snapA.hod <= 2.55);
  check("fixture premarket HOD < RTH HOD",
    snapA.premarketHod !== null &&
      snapA.rthHod !== null &&
      snapA.premarketHod < snapA.rthHod);
  const cellVol = snapA.bars.reduce(
    (s, bar) =>
      s + bar.cells.reduce((x, c) => x + c.bidVol + c.askVol + c.neutralVol, 0),
    0,
  );
  approx("fixture footprint totals = eligible", cellVol,
    snapA.totalEligibleVolume);
  approx("fixture profile total = eligible", snapA.profile.totalVolume,
    snapA.totalEligibleVolume);
  check("fixture unclassified % reported",
    snapA.unclassifiedPct >= 0 && snapA.unclassifiedPct < 50);
}

/* ---------------- Phase 1.1 tape realism + advance parity ---------------- */
{
  const events = generateFixtureEvents();
  const tradeTs = events.filter((e) => e.kind === "trade").map((e) => e.ts);
  // Burst clustering: busiest 1s window >> median 1s count (RTH).
  const perSec = new Map<number, number>();
  for (const ts of tradeTs) {
    const s = Math.floor(ts / 1000);
    perSec.set(s, (perSec.get(s) ?? 0) + 1);
  }
  const counts = [...perSec.values()].sort((a, b) => a - b);
  const median = counts[Math.floor(counts.length / 2)];
  const maxSec = counts[counts.length - 1];
  check("fixture tape is bursty (max 1s >> median 1s)", maxSec >= median * 4);
  check("fixture RTH intensity is tape-like (>40k trades)", tradeTs.length > 40000);

  // advance() in small slices == emitAll (rAF playback parity).
  const src = new FixtureSource();
  const c = new OrderFlowAggregator(FIXTURE_SYMBOL);
  src.subscribe(FIXTURE_SYMBOL, (ev) => c.ingest(ev));
  src.connect();
  let guard = 0;
  while (src.advance(16_700) && guard++ < 100000) { /* 16.7 sim-sec/frame */ }
  const a2 = new OrderFlowAggregator(FIXTURE_SYMBOL);
  for (const ev of events) a2.ingest(ev);
  check("advance-sliced playback parity: identical bars",
    JSON.stringify(c.snapshot().bars) === JSON.stringify(a2.snapshot().bars));
}

/* ---------------- recorded-format loader ---------------- */
{
  const jsonl = [
    "# recorded session",
    JSON.stringify(quote(T(9, 30), 2.0, 2.01)),
    JSON.stringify(trade(T(9, 30, 5), 2.01, 250)),
  ].join("\n");
  const evs = parseRecordedTicks(jsonl);
  check("recorded loader parses events", evs.length === 2);
  let threw = false;
  try {
    parseRecordedTicks("{not json}");
  } catch {
    threw = true;
  }
  check("recorded loader rejects malformed lines", threw);
}

/* ---------------- honest stubs ---------------- */
{
  for (const stub of [dxFeedStub(), iqFeedStub()]) {
    stub.connect();
    check(`${stub.id} stub reports not-connected`,
      stub.info().status === "not-connected");
    check(`${stub.id} stub explains why`,
      (stub.info().detail ?? "").includes("NOT CONNECTED"));
  }
}

console.log(
  `\norderflow.test: ${passed} passed, ${failed} failed, 0 skipped`,
);
if (failed > 0) process.exit(1);
