"use client";
/**
 * GrowGreenLab Order Flow & Footprint Engine — Phase 1.1 (preview).
 *
 * Professional ATAS-style workspace on a deterministic SIMULATED
 * fixture session, labelled simulated at all times. "Feel real" =
 * rendering quality, tape realism and zero lag — never fake live
 * data. dxFeed/IQFeed remain honest NOT CONNECTED stubs. Aggressor
 * side / delta / CVD are INFERRED (Lee-Ready) and labelled inferred.
 *
 * Hot path: ONE requestAnimationFrame loop drives fixture advance →
 * aggregator snapshot → canvas invalidation. No per-tick React state;
 * header stats update via DOM refs at 4 Hz; toolbar settings are the
 * only React state (infrequent by nature).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  OrderFlowAggregator,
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
  FootprintStage,
  type CellMode,
  type CrosshairInfo,
  type StageState,
} from "../../components/orderflow/FootprintCanvas";
import { createClient, isSupabaseConfigured } from "../../lib/supabaseClient";

type SourceId = "fixture" | "dxfeed" | "iqfeed";

const clockFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const fmt = (v: number | null, d = 2) => (v === null ? "—" : v.toFixed(d));
const fmtInt = (v: number) => Math.round(v).toLocaleString("en-US");

export default function OrderFlowPage() {
  const fixtureRef = useRef<FixtureSource | null>(null);
  if (!fixtureRef.current) fixtureRef.current = new FixtureSource();
  const stubsRef = useRef<Record<string, DataSource> | null>(null);
  if (!stubsRef.current)
    stubsRef.current = { dxfeed: dxFeedStub(), iqfeed: iqFeedStub() };

  const aggRef = useRef<OrderFlowAggregator | null>(null);
  const dirtyRef = useRef(true);
  const playingRef = useRef(false);
  const speedRef = useRef(60);
  const sourceRef = useRef<SourceId>("fixture");
  const invalidateRef = useRef<(() => void) | null>(null);
  const stateRef = useRef<StageState>({
    snap: null,
    view: {
      candleWidth: 72,
      scrollBars: 0,
      fontScale: 1,
      showNumbers: true,
      cellMode: "bidask",
    },
    priceGroup: 0.01,
    lastTradeWallTs: 0,
  });

  const [sourceId, setSourceId] = useState<SourceId>("fixture");
  const [feedInfo, setFeedInfo] = useState<FeedInfo | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(60);
  const [barMinutes, setBarMinutes] = useState(1);
  const [priceGroup, setPriceGroup] = useState(0.01);
  const [imbalanceRatio, setImbalanceRatio] = useState(3);
  const [cvdReset, setCvdReset] = useState<CvdResetMode>("daily");
  const [cellMode, setCellMode] = useState<CellMode>("bidask");
  const [showNumbers, setShowNumbers] = useState(true);
  const [account, setAccount] = useState<string>("guest");

  const statsRef = useRef<HTMLDivElement>(null);
  const crosshairRef = useRef<HTMLDivElement>(null);

  const rebuild = useCallback(() => {
    aggRef.current = new OrderFlowAggregator(FIXTURE_SYMBOL, {
      barMinutes,
      priceGroup,
      imbalanceRatio,
      cvdReset,
    });
    fixtureRef.current!.reset();
    stateRef.current.priceGroup = priceGroup;
    stateRef.current.view.scrollBars = 0;
    stateRef.current.snap = null;
    dirtyRef.current = true;
    invalidateRef.current?.();
  }, [barMinutes, priceGroup, imbalanceRatio, cvdReset]);

  // Wire source → aggregator once; settings changes rebuild the aggregator.
  useEffect(() => {
    const src = fixtureRef.current!;
    const unsub = src.subscribe(FIXTURE_SYMBOL, (ev) => {
      aggRef.current?.ingest(ev);
      if (ev.kind === "trade")
        stateRef.current.lastTradeWallTs = performance.now();
      dirtyRef.current = true;
    });
    const unsubStatus = src.onStatus(setFeedInfo);
    src.connect();
    return () => {
      unsub();
      unsubStatus();
      src.disconnect();
    };
  }, []);

  useEffect(() => {
    rebuild();
    playingRef.current = false;
    setPlaying(false);
  }, [rebuild]);

  // Single rAF loop: advance tape → snapshot (only when dirty) → draw.
  useEffect(() => {
    let raf = 0;
    let lastT = performance.now();
    let lastStats = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dtMs = Math.min(100, now - lastT);
      lastT = now;
      if (playingRef.current && sourceRef.current === "fixture") {
        const remaining = fixtureRef.current!.advance(
          speedRef.current * dtMs,
        );
        if (!remaining) {
          playingRef.current = false;
          setPlaying(false);
        }
      }
      if (dirtyRef.current && aggRef.current) {
        dirtyRef.current = false;
        stateRef.current.snap = aggRef.current.snapshot();
        invalidateRef.current?.();
      }
      if (now - lastStats > 250 && statsRef.current) {
        lastStats = now;
        const s = stateRef.current.snap;
        statsRef.current.textContent = s
          ? `${FIXTURE_SYMBOL} (simulated) · ${s.phase} · Last ${fmt(s.lastPrice)} · HOD ${fmt(s.hod)} · PM HOD ${fmt(s.premarketHod)} · VWAP ${fmt(s.vwap)} · CVD ${fmtInt(s.cvd)} (inferred) · Vol ${fmtInt(s.totalEligibleVolume)} · Unclassified ${s.unclassifiedPct.toFixed(1)}% · ${s.lastEventTs ? clockFmt.format(s.lastEventTs) + " ET" : "—"}`
          : `${FIXTURE_SYMBOL} (simulated) · press Play`;
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Autoplay the simulated tape on open so the workspace is alive.
  useEffect(() => {
    const t = setTimeout(() => {
      if (sourceRef.current === "fixture") {
        playingRef.current = true;
        setPlaying(true);
      }
    }, 350);
    return () => clearTimeout(t);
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
    sourceRef.current = id;
    if (id === "fixture") {
      fixtureRef.current!.connect();
    } else {
      playingRef.current = false;
      setPlaying(false);
      const stub = stubsRef.current![id];
      stub.connect();
      setFeedInfo(stub.info());
    }
  };

  const togglePlay = () => {
    const next = !playingRef.current;
    playingRef.current = next;
    setPlaying(next);
  };

  /** Chunked full-session load — never freezes the UI thread. */
  const loadFullSession = () => {
    playingRef.current = false;
    setPlaying(false);
    const src = fixtureRef.current!;
    const step = () => {
      const done = !src.advance(30 * 60_000); // 30 sim-min per frame
      dirtyRef.current = true;
      if (!done) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const onCrosshair = useCallback((info: CrosshairInfo) => {
    const el = crosshairRef.current;
    if (!el) return;
    if (!info.bar) {
      el.textContent = "Crosshair: hover the footprint for OHLC · delta · volume";
      return;
    }
    const b = info.bar;
    el.textContent =
      `${clockFmt.format(b.start)} ET · O ${b.open.toFixed(2)} H ${b.high.toFixed(2)} ` +
      `L ${b.low.toFixed(2)} C ${b.close.toFixed(2)} · Δ ${b.delta >= 0 ? "+" : ""}${fmtInt(b.delta)} ` +
      `(${b.deltaPct.toFixed(0)}%) · Vol ${fmtInt(b.volume)} · CVD ${fmtInt(b.cvd)} · ` +
      `POC ${b.pocPrice?.toFixed(2) ?? "—"}` +
      (info.price !== null ? ` · @ ${info.price.toFixed(2)}` : "");
  }, []);

  const btn: React.CSSProperties = {
    padding: "6px 12px",
    borderRadius: 8,
    border: "1px solid #E4E1F5",
    background: "#fff",
    color: "#12284B",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 600,
  };
  const select: React.CSSProperties = { ...btn, padding: "5px 8px", fontWeight: 500 };
  const label: React.CSSProperties = { fontSize: 12.5, color: "#3D4E63" };

  return (
    <main
      data-theme="light"
      style={{
        background: "#FAFAF8",
        color: "#12284B",
        minHeight: "100vh",
        padding: "16px clamp(10px, 2.5vw, 28px)",
        fontFamily: "Inter, sans-serif",
      }}
    >
      <style>{`
        .of-stage-grid{display:grid;grid-template-columns:minmax(0,1fr) 168px;grid-template-rows:560px 124px;gap:1px;background:#26303A}
        .of-main-cell{background:#0C1117;min-width:0}
        .of-profile-cell{background:#0C1117;min-width:0}
        .of-cvd-cell{background:#0C1117;grid-column:1/2;min-width:0}
        @media (max-width:760px){
          .of-stage-grid{grid-template-columns:minmax(0,1fr);grid-template-rows:440px 110px 150px}
          .of-cvd-cell{grid-column:auto}
        }
      `}</style>

      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
        }}
      >
        <h1 style={{ fontSize: 21, margin: 0, letterSpacing: -0.3 }}>
          Order Flow &amp; Footprint{" "}
          <span style={{ color: "#7C6BD9" }}>Phase 1.1</span>
        </h1>
        <span
          style={{
            background: "#F5C542",
            color: "#12284B",
            fontWeight: 800,
            fontSize: 11.5,
            padding: "3px 10px",
            borderRadius: 999,
            letterSpacing: 0.4,
          }}
        >
          SIMULATED DATA — NOT LIVE MARKET DATA
        </span>
        <span style={{ fontSize: 12.5, opacity: 0.75 }}>
          {account} · aggressor side / delta / CVD are{" "}
          <strong>inferred</strong> (Lee-Ready)
        </span>
      </header>

      <div
        ref={statsRef}
        aria-label="Session stats"
        style={{
          marginTop: 10,
          fontSize: 13,
          fontWeight: 600,
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
          overflowX: "auto",
          paddingBottom: 2,
        }}
      >
        {FIXTURE_SYMBOL} (simulated) · press Play
      </div>

      <section
        aria-label="Workspace toolbar"
        style={{
          marginTop: 8,
          padding: "8px 10px",
          border: "1px solid #E4E1F5",
          borderRadius: 12,
          background: "#fff",
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
        }}
      >
        <button
          style={{ ...btn, background: "#7C6BD9", color: "#fff", border: "none", minWidth: 76 }}
          onClick={togglePlay}
          disabled={sourceId !== "fixture"}
        >
          {playing ? "❚❚ Pause" : "▶ Play"}
        </button>
        <button
          style={btn}
          disabled={sourceId !== "fixture"}
          onClick={() => {
            fixtureRef.current!.stepTrade();
            dirtyRef.current = true;
          }}
        >
          Step trade
        </button>
        <button style={btn} disabled={sourceId !== "fixture"} onClick={loadFullSession}>
          Load full session
        </button>
        <button
          style={btn}
          onClick={() => {
            rebuild();
            playingRef.current = false;
            setPlaying(false);
          }}
        >
          Reset
        </button>
        <label style={label}>
          Speed{" "}
          <select
            style={select}
            value={speed}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSpeed(v);
              speedRef.current = v;
            }}
          >
            <option value={10}>10×</option>
            <option value={30}>30×</option>
            <option value={60}>60×</option>
            <option value={300}>300×</option>
            <option value={1200}>1200×</option>
          </select>
        </label>
        <span style={{ width: 1, height: 22, background: "#E4E1F5" }} />
        <label style={label}>
          Cells{" "}
          <select
            style={select}
            value={cellMode}
            onChange={(e) => {
              const v = e.target.value as CellMode;
              setCellMode(v);
              stateRef.current.view.cellMode = v;
              invalidateRef.current?.();
            }}
          >
            <option value="bidask">Bid × Ask</option>
            <option value="delta">Delta</option>
            <option value="volume">Volume</option>
          </select>
        </label>
        <label style={label}>
          Bar{" "}
          <select style={select} value={barMinutes} onChange={(e) => setBarMinutes(Number(e.target.value))}>
            <option value={1}>1 min</option>
            <option value={5}>5 min</option>
          </select>
        </label>
        <label style={label}>
          Grouping{" "}
          <select style={select} value={priceGroup} onChange={(e) => setPriceGroup(Number(e.target.value))}>
            <option value={0.01}>$0.01</option>
            <option value={0.02}>$0.02</option>
            <option value={0.05}>$0.05</option>
          </select>
        </label>
        <label style={label}>
          Imbalance{" "}
          <select style={select} value={imbalanceRatio} onChange={(e) => setImbalanceRatio(Number(e.target.value))}>
            <option value={2}>200%</option>
            <option value={3}>300%</option>
            <option value={4}>400%</option>
          </select>
        </label>
        <label style={label}>
          CVD reset{" "}
          <select style={select} value={cvdReset} onChange={(e) => setCvdReset(e.target.value as CvdResetMode)}>
            <option value="daily">Daily</option>
            <option value="premarket">Premarket + RTH</option>
            <option value="rth">RTH</option>
            <option value="continuous">Continuous</option>
          </select>
        </label>
        <label style={label}>
          <input
            type="checkbox"
            checked={showNumbers}
            onChange={(e) => {
              setShowNumbers(e.target.checked);
              stateRef.current.view.showNumbers = e.target.checked;
              invalidateRef.current?.();
            }}
          />{" "}
          Numbers
        </label>
        <span style={{ width: 1, height: 22, background: "#E4E1F5" }} />
        <label style={label}>
          Source{" "}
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
        <span style={{ fontSize: 12, color: "#3D4E63" }}>
          <strong>{feedInfo?.status ?? "not-connected"}</strong>
          {feedInfo?.detail ? ` — ${feedInfo.detail}` : ""}
        </span>
      </section>

      <section
        data-stage
        style={{
          marginTop: 10,
          borderRadius: 14,
          overflow: "hidden",
          border: "1px solid #26303A",
          background: "#0C1117",
          boxShadow: "0 10px 30px rgba(18,40,75,0.14)",
        }}
      >
        <FootprintStage
          stateRef={stateRef}
          invalidateRef={invalidateRef}
          onCrosshair={onCrosshair}
        />
      </section>

      <div
        ref={crosshairRef}
        style={{
          marginTop: 8,
          fontSize: 12.5,
          fontVariantNumeric: "tabular-nums",
          color: "#3D4E63",
          minHeight: 18,
        }}
      >
        Crosshair: hover the footprint for OHLC · delta · volume
      </div>

      <footer style={{ marginTop: 6, fontSize: 12.5, opacity: 0.85, lineHeight: 1.6 }}>
        <p style={{ margin: "4px 0" }}>
          Scroll = candle width · Shift+scroll = pan · drag = pan with
          momentum · double-click = back to live edge. Green = ask-dominated,
          red = bid-dominated, intensity = cell volume. Outlined cells are
          diagonal imbalances; lavender = stacked run; gold tick = bar POC;
          white frame = high-volume node. Lavender line = VWAP, dashed gold =
          HOD, dotted white = last price. Premarket is shaded; RTH divider at
          09:30 ET.
        </p>
        <p style={{ margin: "4px 0" }}>
          Simulated fixture tape (bursts, lulls, spread changes) through the
          real aggregation engine. Live data requires dxFeed partner access
          or IQFeed developer registration — those sources honestly report
          NOT CONNECTED until then. Nothing here is live market data.
        </p>
      </footer>
    </main>
  );
}
