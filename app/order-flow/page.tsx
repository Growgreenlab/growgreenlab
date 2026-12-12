"use client";
/**
 * GrowGreenLab Order Flow & Footprint Engine — Phase 1 (preview branch).
 *
 * Runs on a deterministic SIMULATED fixture session, labelled as such
 * at all times. dxFeed/IQFeed sources are honest NOT CONNECTED stubs
 * until data access is granted. Aggressor side / delta / CVD are
 * INFERRED (Lee-Ready) and labelled inferred in the UI.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  OrderFlowAggregator,
  type AggregatorSnapshot,
  type CvdResetMode,
} from "../../lib/orderflow/aggregate";
import { FIXTURE_SYMBOL } from "../../lib/orderflow/fixture";
import {
  FixtureSource,
  dxFeedStub,
  iqFeedStub,
} from "../../lib/orderflow/source";
import type { DataSource, FeedInfo } from "../../lib/orderflow/types";
import {
  StageCanvas,
  drawCvd,
  drawFootprint,
  drawProfile,
  type FootprintView,
} from "../../components/orderflow/FootprintCanvas";
import { createClient, isSupabaseConfigured } from "../../lib/supabaseClient";

type SourceId = "fixture" | "dxfeed" | "iqfeed";

const fmt = (v: number | null, digits = 2) =>
  v === null ? "—" : v.toFixed(digits);
const fmtInt = (v: number) => Math.round(v).toLocaleString("en-US");
const fmtClock = (ts: number | null) =>
  ts === null
    ? "—"
    : new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date(ts)) + " ET";

export default function OrderFlowPage() {
  const fixtureRef = useRef<FixtureSource | null>(null);
  if (!fixtureRef.current) fixtureRef.current = new FixtureSource();
  const stubsRef = useRef<Record<string, DataSource> | null>(null);
  if (!stubsRef.current)
    stubsRef.current = { dxfeed: dxFeedStub(), iqfeed: iqFeedStub() };

  const [sourceId, setSourceId] = useState<SourceId>("fixture");
  const [feedInfo, setFeedInfo] = useState<FeedInfo | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(60);
  const [barMinutes, setBarMinutes] = useState(1);
  const [priceGroup, setPriceGroup] = useState(0.01);
  const [imbalanceRatio, setImbalanceRatio] = useState(3);
  const [cvdReset, setCvdReset] = useState<CvdResetMode>("daily");
  const [view, setView] = useState<FootprintView>({
    candleWidth: 64,
    scrollBars: 0,
    fontScale: 1,
    showNumbers: true,
  });
  const [snap, setSnap] = useState<AggregatorSnapshot | null>(null);
  const [account, setAccount] = useState<string>("guest");
  const aggRef = useRef<OrderFlowAggregator | null>(null);
  const dirtyRef = useRef(true);

  const rebuild = useCallback(() => {
    const agg = new OrderFlowAggregator(FIXTURE_SYMBOL, {
      barMinutes,
      priceGroup,
      imbalanceRatio,
      cvdReset,
    });
    aggRef.current = agg;
    const src = fixtureRef.current!;
    src.reset();
    dirtyRef.current = true;
  }, [barMinutes, priceGroup, imbalanceRatio, cvdReset]);

  useEffect(() => {
    rebuild();
    const src = fixtureRef.current!;
    const unsub = src.subscribe(FIXTURE_SYMBOL, (ev) => {
      aggRef.current?.ingest(ev);
      dirtyRef.current = true;
    });
    const unsubStatus = src.onStatus(setFeedInfo);
    src.connect();
    return () => {
      unsub();
      unsubStatus();
      src.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    rebuild();
    setPlaying(false);
  }, [rebuild]);

  // Throttled snapshot → canvas redraw (never per-tick React renders).
  useEffect(() => {
    const t = setInterval(() => {
      if (dirtyRef.current && aggRef.current) {
        dirtyRef.current = false;
        setSnap(aggRef.current.snapshot());
      }
    }, 150);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    supabase.auth.getUser().then(({ data }) => {
      setAccount(data.user?.email ?? "guest");
    });
  }, []);

  const selectSource = (id: SourceId) => {
    setSourceId(id);
    if (id === "fixture") {
      fixtureRef.current!.connect();
    } else {
      fixtureRef.current!.pause();
      setPlaying(false);
      const stub = stubsRef.current![id];
      stub.connect();
      setFeedInfo(stub.info());
    }
  };

  const togglePlay = () => {
    const src = fixtureRef.current!;
    src.speed = speed;
    if (playing) {
      src.pause();
      setPlaying(false);
    } else {
      src.play();
      setPlaying(true);
    }
  };

  const drawFp = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      if (snap) drawFootprint(ctx, w, h, snap, view, priceGroup);
    },
    [snap, view, priceGroup],
  );
  const drawCvdCb = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      if (snap) drawCvd(ctx, w, h, snap);
    },
    [snap],
  );
  const drawProfileCb = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      if (snap) drawProfile(ctx, w, h, snap);
    },
    [snap],
  );

  const stats = useMemo(
    () => [
      ["Symbol", `${FIXTURE_SYMBOL} (simulated)`],
      ["Session", snap?.phase ?? "—"],
      ["Last price", fmt(snap?.lastPrice ?? null)],
      ["HOD", fmt(snap?.hod ?? null)],
      ["Premarket HOD", fmt(snap?.premarketHod ?? null)],
      ["VWAP", fmt(snap?.vwap ?? null)],
      ["CVD (inferred)", snap ? fmtInt(snap.cvd) : "—"],
      ["Volume (eligible)", snap ? fmtInt(snap.totalEligibleVolume) : "—"],
      ["Unclassified %", snap ? `${snap.unclassifiedPct.toFixed(1)}%` : "—"],
      ["Last event", fmtClock(snap?.lastEventTs ?? null)],
    ],
    [snap],
  );

  const btn: React.CSSProperties = {
    padding: "6px 12px",
    borderRadius: 8,
    border: "1px solid var(--border, #ddd)",
    background: "var(--surface, #fff)",
    color: "var(--ink-900, #12284B)",
    cursor: "pointer",
    fontSize: 13,
  };
  const select: React.CSSProperties = { ...btn, padding: "5px 8px" };

  return (
    <main
      data-theme="light"
      style={{
        background: "#FAFAF8",
        color: "#12284B",
        minHeight: "100vh",
        padding: "20px clamp(12px, 3vw, 32px)",
        fontFamily: "Inter, sans-serif",
      }}
    >
      <header style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        <h1 style={{ fontSize: 22, margin: 0 }}>
          Order Flow &amp; Footprint{" "}
          <span style={{ color: "#7C6BD9" }}>Phase 1</span>
        </h1>
        <span
          style={{
            background: "#F5C542",
            color: "#12284B",
            fontWeight: 700,
            fontSize: 12,
            padding: "3px 10px",
            borderRadius: 999,
          }}
        >
          SIMULATED DATA — NOT LIVE MARKET DATA
        </span>
        <span style={{ fontSize: 13, opacity: 0.75 }}>
          Signed in as {account} · Aggressor side / delta / CVD are{" "}
          <strong>inferred</strong> (Lee-Ready), never exchange-reported.
        </span>
      </header>

      <section
        aria-label="Feed status"
        style={{
          marginTop: 14,
          padding: "10px 14px",
          border: "1px solid #E4E1F5",
          borderRadius: 12,
          background: "#fff",
          fontSize: 13,
          display: "flex",
          flexWrap: "wrap",
          gap: 16,
        }}
      >
        <label>
          Data source{" "}
          <select
            style={select}
            value={sourceId}
            onChange={(e) => selectSource(e.target.value as SourceId)}
          >
            <option value="fixture">Fixture (simulated)</option>
            <option value="dxfeed">dxFeed</option>
            <option value="iqfeed">IQFeed</option>
          </select>
        </label>
        <span>
          Status:{" "}
          <strong>
            {feedInfo?.status ?? "not-connected"}
          </strong>
          {feedInfo?.detail ? ` — ${feedInfo.detail}` : ""}
        </span>
        <span>Provenance: {feedInfo?.provenance ?? "simulated"}</span>
      </section>

      <section
        aria-label="Replay controls"
        style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
      >
        <button style={{ ...btn, background: "#7C6BD9", color: "#fff", border: "none" }} onClick={togglePlay} disabled={sourceId !== "fixture"}>
          {playing ? "Pause" : "Play"}
        </button>
        <button
          style={btn}
          disabled={sourceId !== "fixture"}
          onClick={() => {
            fixtureRef.current!.stepTrade();
            dirtyRef.current = true;
          }}
        >
          Step 1 trade
        </button>
        <button
          style={btn}
          disabled={sourceId !== "fixture"}
          onClick={() => {
            fixtureRef.current!.emitAll();
            dirtyRef.current = true;
          }}
        >
          Load full session
        </button>
        <button
          style={btn}
          onClick={() => {
            rebuild();
            setPlaying(false);
          }}
        >
          Reset
        </button>
        <label style={{ fontSize: 13 }}>
          Speed{" "}
          <select
            style={select}
            value={speed}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSpeed(v);
              fixtureRef.current!.speed = v;
            }}
          >
            <option value={10}>10×</option>
            <option value={60}>60×</option>
            <option value={300}>300×</option>
            <option value={1200}>1200×</option>
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          Bar{" "}
          <select style={select} value={barMinutes} onChange={(e) => setBarMinutes(Number(e.target.value))}>
            <option value={1}>1 min</option>
            <option value={5}>5 min</option>
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          Price grouping{" "}
          <select style={select} value={priceGroup} onChange={(e) => setPriceGroup(Number(e.target.value))}>
            <option value={0.01}>$0.01</option>
            <option value={0.02}>$0.02</option>
            <option value={0.05}>$0.05</option>
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          Imbalance{" "}
          <select style={select} value={imbalanceRatio} onChange={(e) => setImbalanceRatio(Number(e.target.value))}>
            <option value={2}>200%</option>
            <option value={3}>300%</option>
            <option value={4}>400%</option>
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          CVD reset{" "}
          <select style={select} value={cvdReset} onChange={(e) => setCvdReset(e.target.value as CvdResetMode)}>
            <option value="daily">Daily</option>
            <option value="premarket">Premarket + RTH</option>
            <option value="rth">RTH</option>
            <option value="continuous">Continuous</option>
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          <input
            type="checkbox"
            checked={view.showNumbers}
            onChange={(e) => setView((v) => ({ ...v, showNumbers: e.target.checked }))}
          />{" "}
          Cell numbers
        </label>
        <span style={{ fontSize: 12, opacity: 0.7 }}>
          Scroll on chart = candle width · drag = pan history
        </span>
      </section>

      <section
        aria-label="Session stats"
        style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 8 }}
      >
        {stats.map(([k, v]) => (
          <div
            key={k}
            style={{
              background: "#fff",
              border: "1px solid #E4E1F5",
              borderRadius: 10,
              padding: "6px 12px",
              fontSize: 13,
            }}
          >
            <span style={{ opacity: 0.65 }}>{k}: </span>
            <strong>{v}</strong>
          </div>
        ))}
      </section>

      <section
        data-stage
        style={{
          marginTop: 14,
          borderRadius: 14,
          overflow: "hidden",
          border: "1px solid #26303A",
          background: "#0F141A",
        }}
      >
        <StageCanvas
          draw={drawFp}
          height={520}
          onWheelZoom={(dy) =>
            setView((v) => ({
              ...v,
              candleWidth: Math.min(140, Math.max(18, v.candleWidth + (dy < 0 ? 6 : -6))),
            }))
          }
          onDragPan={(dx) =>
            setView((v) => ({
              ...v,
              scrollBars: Math.max(0, v.scrollBars + dx / Math.max(18, v.candleWidth)),
            }))
          }
        />
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 1, background: "#26303A" }}>
          <div style={{ background: "#0F141A" }}>
            <StageCanvas draw={drawCvdCb} height={130} />
          </div>
          <div style={{ background: "#0F141A" }}>
            <StageCanvas draw={drawProfileCb} height={130} />
          </div>
        </div>
      </section>

      <footer style={{ marginTop: 12, fontSize: 12.5, opacity: 0.8, lineHeight: 1.6 }}>
        <p>
          How to read this: each candle shows <strong>Bid volume × Ask volume</strong>{" "}
          per price level (inferred aggressor side). Green tint = ask-dominated,
          red = bid-dominated. Outlined cells are diagonal imbalances at the
          selected ratio; lavender outline = stacked imbalance run; gold outline
          = bar POC. Lavender line = session VWAP, dashed gold = High of Day.
          Footer number = bar delta (ask − bid, inferred).
        </p>
        <p>
          Phase 1 scope: provider-independent data layer, Lee-Ready
          classification with neutral handling, footprint + delta/CVD + session
          volume profile on a simulated fixture session. Live data requires
          dxFeed partner access or IQFeed developer registration — those
          sources above honestly report NOT CONNECTED until then. Nothing on
          this page is live market data.
        </p>
      </footer>
    </main>
  );
}
