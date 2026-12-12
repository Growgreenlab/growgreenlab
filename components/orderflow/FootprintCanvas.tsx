"use client";
/**
 * Order-flow stage renderer (Phase 1.1 — ATAS-grade polish + perf).
 *
 * Performance contract:
 *  - One requestAnimationFrame loop, coalesced via schedule(): any
 *    number of invalidations per frame produce exactly one redraw.
 *  - Canvas backing stores are reallocated ONLY on size/DPR change
 *    (ResizeObserver), never per redraw.
 *  - No React state in the hot path: snapshot/view/crosshair live in
 *    refs owned by the page; pointer pan/zoom mutate refs and
 *    schedule a redraw. React re-renders only on toolbar changes.
 *  - Cached Intl formatter, precomputed colour palettes (no template
 *    strings per cell), textAlign instead of measureText, visible
 *    bars/cells only (virtualised both axes).
 *  - Price scale eases toward its target (no jump-cut reframing),
 *    CVD panel is x-aligned to the footprint, profile is y-aligned
 *    to the same price scale.
 *
 * Colours are the bounded dark-stage tokens. Aggressor side is
 * INFERRED (Lee-Ready) and labelled as such by the page chrome.
 */
import { useEffect, useRef } from "react";
import type {
  AggregatorSnapshot,
  FootprintBar,
} from "../../lib/orderflow/aggregate";

const UP = "#2EBD85";
const DOWN = "#F6465D";
const INK = "#E6EDF3";
const MUTED = "#8B98A5";
const FAINT = "#5B6B7A";
const GRID = "rgba(139,152,165,0.10)";
const GRID_MAJOR = "rgba(139,152,165,0.18)";
const LAVENDER = "#9D8DF1";
const GOLD = "#F5C542";
const STAGE_BG = "#0C1117";
const PRE_BG = "rgba(124,107,217,0.05)";

// Precomputed intensity palettes (24 steps) — no per-cell string building.
const PALETTE_STEPS = 24;
const BUY_BG: string[] = [];
const SELL_BG: string[] = [];
for (let i = 0; i < PALETTE_STEPS; i++) {
  const a = 0.05 + (i / (PALETTE_STEPS - 1)) * 0.52;
  BUY_BG.push(`rgba(46,189,133,${a.toFixed(3)})`);
  SELL_BG.push(`rgba(246,70,93,${a.toFixed(3)})`);
}
const paletteIdx = (intensity: number) =>
  Math.min(PALETTE_STEPS - 1, Math.max(0, Math.floor(intensity * PALETTE_STEPS)));

const timeFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export type CellMode = "bidask" | "delta" | "volume";

export interface StageView {
  candleWidth: number; // px per bar
  scrollBars: number; // bars scrolled back from the right edge (float)
  fontScale: number;
  showNumbers: boolean;
  cellMode: CellMode;
}

export interface StageState {
  snap: AggregatorSnapshot | null;
  view: StageView;
  priceGroup: number;
  /** wall-clock ms of last ingested trade (last-price tag pulse) */
  lastTradeWallTs: number;
}

export interface CrosshairInfo {
  bar: FootprintBar | null;
  price: number | null;
}

function fmtVol(v: number): string {
  const a = Math.abs(v);
  if (a >= 100000) return `${(v / 1000).toFixed(0)}k`;
  if (a >= 10000) return `${(v / 1000).toFixed(1)}k`;
  if (a >= 1000) return `${(v / 1000).toFixed(2)}k`;
  return `${Math.round(v)}`;
}

interface Scale {
  lo: number;
  hi: number;
  start: number; // first visible bar index
  end: number; // exclusive
  plotW: number;
  plotH: number;
}

const AXIS_W = 58;
const FOOTER_H = 40;

function visibleRange(
  snap: AggregatorSnapshot,
  view: StageView,
  plotW: number,
): { start: number; end: number } {
  const maxVisible = Math.max(1, Math.floor(plotW / view.candleWidth));
  const end = Math.max(
    0,
    snap.bars.length - Math.floor(view.scrollBars),
  );
  const start = Math.max(0, end - maxVisible);
  return { start, end };
}

function targetScale(
  snap: AggregatorSnapshot,
  view: StageView,
  priceGroup: number,
  plotW: number,
): { lo: number; hi: number; start: number; end: number } {
  const { start, end } = visibleRange(snap, view, plotW);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = start; i < end; i++) {
    const b = snap.bars[i];
    if (b.low < lo) lo = b.low;
    if (b.high > hi) hi = b.high;
  }
  if (!isFinite(lo)) {
    lo = 0;
    hi = 1;
  }
  const pad = Math.max(priceGroup * 3, (hi - lo) * 0.07);
  return { lo: lo - pad, hi: hi + pad, start, end };
}

export function drawFootprint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: StageState,
  scale: Scale,
  crosshair: { x: number; y: number } | null,
  nowMs: number,
) {
  const { snap, view, priceGroup } = state;
  ctx.fillStyle = STAGE_BG;
  ctx.fillRect(0, 0, w, h);
  if (!snap || snap.bars.length === 0) {
    ctx.fillStyle = MUTED;
    ctx.font = "13px Inter, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Streaming simulated session…", 16, 28);
    return;
  }
  const plotW = w - AXIS_W;
  const plotH = h - FOOTER_H;
  const { lo, hi, start, end } = scale;
  const range = hi - lo || 1;
  const y = (p: number) => ((hi - p) / range) * plotH;
  const rowH = Math.max(2, (priceGroup / range) * plotH);
  const cw = view.candleWidth;
  const bars = snap.bars;

  // Session shading + RTH divider
  for (let i = start; i < end; i++) {
    const b = bars[i];
    const x = plotW - (end - i) * cw;
    if (b.phase === "premarket") {
      ctx.fillStyle = PRE_BG;
      ctx.fillRect(x, 0, cw, plotH);
    }
    if (i > start && b.phase === "regular" && bars[i - 1].phase === "premarket") {
      ctx.strokeStyle = "rgba(157,141,241,0.55)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = LAVENDER;
      ctx.font = "600 10px Inter, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("RTH 09:30", x + 4, 13);
    }
  }
  if (start < end && bars[start].phase === "premarket") {
    ctx.fillStyle = FAINT;
    ctx.font = "600 10px Inter, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("PREMARKET", 6, 13);
  }

  // Grid + price axis (label spacing adapts to row height)
  const labelEvery = Math.max(1, Math.ceil(26 / rowH));
  ctx.font = `${11 * view.fontScale}px Inter, sans-serif`;
  ctx.textAlign = "left";
  const firstRowIdx = Math.ceil(lo / priceGroup);
  const lastRowIdx = Math.floor(hi / priceGroup);
  for (let r = firstRowIdx; r <= lastRowIdx; r++) {
    const p = r * priceGroup;
    const yy = y(p);
    if (yy < -rowH || yy > plotH + rowH) continue;
    const major = r % labelEvery === 0;
    ctx.strokeStyle = major ? GRID_MAJOR : GRID;
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(plotW, yy);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = MUTED;
      ctx.fillText(p.toFixed(2), plotW + 7, yy + 4);
    }
  }

  // Max cell volume across visible bars (intensity normalisation)
  let maxCellVol = 1;
  for (let i = start; i < end; i++) {
    for (const c of bars[i].cells) {
      const v = c.bidVol + c.askVol + c.neutralVol;
      if (v > maxCellVol) maxCellVol = v;
    }
  }

  const showText = view.showNumbers && cw >= 40 && rowH >= 9;
  const cellFont = `${Math.min(12, Math.max(9, rowH * 0.72)) * view.fontScale}px Inter, sans-serif`;
  const lastBarIdx = bars.length - 1;

  for (let i = start; i < end; i++) {
    const bar = bars[i];
    const x = plotW - (end - i) * cw;
    const bw = cw - 2;
    const up = bar.close >= bar.open;
    // Candle outline (body range) — ATAS-style thin frame
    ctx.strokeStyle = up ? "rgba(46,189,133,0.65)" : "rgba(246,70,93,0.65)";
    ctx.lineWidth = i === lastBarIdx ? 1.6 : 1;
    ctx.strokeRect(x, y(bar.high), bw, Math.max(2, y(bar.low) - y(bar.high)));
    for (const cell of bar.cells) {
      const cy = y(cell.price + priceGroup);
      if (cy < -rowH || cy > plotH) continue;
      const vol = cell.bidVol + cell.askVol + cell.neutralVol;
      const intensity = Math.sqrt(Math.min(1, vol / maxCellVol));
      const buyShare = vol > 0 ? cell.askVol / vol : 0.5;
      ctx.fillStyle =
        buyShare >= 0.5
          ? BUY_BG[paletteIdx(intensity)]
          : SELL_BG[paletteIdx(intensity)];
      ctx.fillRect(x + 1, cy + 0.5, bw - 2, Math.max(2, rowH - 1));
      // High-volume node emphasis
      if (vol >= maxCellVol * 0.7) {
        ctx.strokeStyle = "rgba(230,237,243,0.55)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 1, cy + 0.5, bw - 2, Math.max(2, rowH - 1));
      }
      if (cell.imbalance) {
        ctx.strokeStyle = cell.stacked
          ? LAVENDER
          : cell.imbalance === "buy"
            ? UP
            : DOWN;
        ctx.lineWidth = cell.stacked ? 2 : 1.2;
        ctx.strokeRect(x + 1.5, cy + 1, bw - 3, Math.max(2, rowH - 2));
      }
      if (bar.pocPrice !== null && Math.abs(cell.price - bar.pocPrice) < 1e-9) {
        ctx.fillStyle = GOLD;
        ctx.fillRect(x + 1, cy + rowH / 2 - 1, 3, 2);
      }
      if (showText) {
        ctx.font = cellFont;
        ctx.textAlign = "center";
        if (view.cellMode === "bidask") {
          ctx.fillStyle = "rgba(230,237,243,0.92)";
          ctx.fillText(
            `${fmtVol(cell.bidVol)} × ${fmtVol(cell.askVol)}`,
            x + bw / 2,
            cy + rowH / 2 + 3.5,
          );
        } else if (view.cellMode === "delta") {
          ctx.fillStyle = cell.delta >= 0 ? "#7CE8BC" : "#FF9AA9";
          ctx.fillText(
            `${cell.delta >= 0 ? "+" : ""}${fmtVol(cell.delta)}`,
            x + bw / 2,
            cy + rowH / 2 + 3.5,
          );
        } else {
          ctx.fillStyle = "rgba(230,237,243,0.92)";
          ctx.fillText(fmtVol(vol), x + bw / 2, cy + rowH / 2 + 3.5);
        }
      }
    }
    // Footer: delta / volume / time
    ctx.textAlign = "center";
    ctx.font = `600 ${10 * view.fontScale}px Inter, sans-serif`;
    ctx.fillStyle = bar.delta >= 0 ? UP : DOWN;
    ctx.fillText(
      `${bar.delta >= 0 ? "+" : ""}${fmtVol(bar.delta)}`,
      x + bw / 2,
      plotH + 13,
    );
    if (cw >= 30) {
      ctx.fillStyle = FAINT;
      ctx.font = `${9.5 * view.fontScale}px Inter, sans-serif`;
      ctx.fillText(fmtVol(bar.volume), x + bw / 2, plotH + 25);
    }
    if (cw >= 44) {
      ctx.fillStyle = MUTED;
      ctx.fillText(timeFmt.format(bar.start), x + bw / 2, plotH + 37);
    }
  }

  // VWAP polyline + right-edge label
  ctx.strokeStyle = LAVENDER;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let i = start; i < end; i++) {
    const x = plotW - (end - i - 0.5) * cw;
    const yy = y(bars[i].vwap);
    if (i === start) ctx.moveTo(x, yy);
    else ctx.lineTo(x, yy);
  }
  ctx.stroke();
  if (snap.vwap !== null && snap.vwap >= lo && snap.vwap <= hi) {
    ctx.fillStyle = LAVENDER;
    ctx.font = "600 10px Inter, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`VWAP ${snap.vwap.toFixed(2)}`, plotW + 7, y(snap.vwap) - 5);
  }

  // HOD line + tag
  if (snap.hod !== null && snap.hod >= lo && snap.hod <= hi) {
    ctx.strokeStyle = "rgba(245,197,66,0.8)";
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(0, y(snap.hod));
    ctx.lineTo(plotW, y(snap.hod));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = GOLD;
    ctx.font = "600 10px Inter, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`HOD ${snap.hod.toFixed(2)}`, 6, y(snap.hod) - 5);
  }

  // Last price line + axis tag (pulses briefly on new trades)
  if (snap.lastPrice !== null && snap.lastPrice >= lo && snap.lastPrice <= hi) {
    const yy = y(snap.lastPrice);
    const fresh = nowMs - state.lastTradeWallTs < 350;
    ctx.strokeStyle = fresh ? "rgba(230,237,243,0.85)" : "rgba(230,237,243,0.4)";
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(plotW, yy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = fresh ? "#E6EDF3" : "#33404D";
    ctx.fillRect(plotW + 2, yy - 9, AXIS_W - 4, 18);
    ctx.fillStyle = fresh ? "#0C1117" : INK;
    ctx.font = "700 11px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(snap.lastPrice.toFixed(2), plotW + AXIS_W / 2, yy + 4);
  }

  // Crosshair
  if (crosshair && crosshair.x < plotW && crosshair.y < plotH) {
    ctx.strokeStyle = "rgba(230,237,243,0.35)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(crosshair.x, 0);
    ctx.lineTo(crosshair.x, plotH);
    ctx.moveTo(0, crosshair.y);
    ctx.lineTo(plotW, crosshair.y);
    ctx.stroke();
    ctx.setLineDash([]);
    const price = hi - (crosshair.y / plotH) * range;
    ctx.fillStyle = "#33404D";
    ctx.fillRect(plotW + 2, crosshair.y - 9, AXIS_W - 4, 18);
    ctx.fillStyle = INK;
    ctx.font = "600 11px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(price.toFixed(2), plotW + AXIS_W / 2, crosshair.y + 4);
  }
  ctx.textAlign = "left";
}

export function drawCvd(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: StageState,
  scale: Scale,
) {
  const { snap, view } = state;
  ctx.fillStyle = STAGE_BG;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = MUTED;
  ctx.font = "600 10px Inter, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("CVD (inferred) + bar delta", 6, 12);
  if (!snap || snap.bars.length < 2) return;
  const plotW = w - AXIS_W;
  const { start, end } = scale;
  const bars = snap.bars;
  let lo = 0;
  let hi = 0;
  let maxDelta = 1;
  for (let i = start; i < end; i++) {
    lo = Math.min(lo, bars[i].cvd);
    hi = Math.max(hi, bars[i].cvd);
    maxDelta = Math.max(maxDelta, Math.abs(bars[i].delta));
  }
  const range = hi - lo || 1;
  const top = 16;
  const bottom = h - 6;
  const y = (v: number) => bottom - ((v - lo) / range) * (bottom - top);
  ctx.strokeStyle = GRID_MAJOR;
  ctx.beginPath();
  ctx.moveTo(0, y(0));
  ctx.lineTo(plotW, y(0));
  ctx.stroke();
  const cw = view.candleWidth;
  for (let i = start; i < end; i++) {
    const b = bars[i];
    const x = plotW - (end - i) * cw;
    const hh = (Math.abs(b.delta) / maxDelta) * ((bottom - top) / 2.6);
    ctx.fillStyle =
      b.delta >= 0 ? "rgba(46,189,133,0.55)" : "rgba(246,70,93,0.55)";
    ctx.fillRect(
      x + 1,
      b.delta >= 0 ? y(0) - hh : y(0),
      Math.max(1, cw - 3),
      hh,
    );
  }
  ctx.strokeStyle = LAVENDER;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let i = start; i < end; i++) {
    const x = plotW - (end - i - 0.5) * cw;
    if (i === start) ctx.moveTo(x, y(bars[i].cvd));
    else ctx.lineTo(x, y(bars[i].cvd));
  }
  ctx.stroke();
  ctx.fillStyle = LAVENDER;
  ctx.font = "700 11px Inter, sans-serif";
  ctx.fillText(fmtVol(snap.cvd), plotW + 7, y(bars[end - 1].cvd) + 4);
}

export function drawProfile(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: StageState,
  scale: Scale,
) {
  const { snap, priceGroup } = state;
  ctx.fillStyle = STAGE_BG;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = MUTED;
  ctx.font = "600 10px Inter, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("SESSION PROFILE", 6, 12);
  if (!snap || snap.profile.levels.length === 0) return;
  const { levels, poc, vah, val } = snap.profile;
  const plotH = h - FOOTER_H;
  const { lo, hi } = scale;
  const range = hi - lo || 1;
  const y = (p: number) => ((hi - p) / range) * plotH;
  const rowH = Math.max(2, (priceGroup / range) * plotH);
  let maxVol = 1;
  for (const l of levels) if (l.volume > maxVol) maxVol = l.volume;
  for (const l of levels) {
    const yy = y(l.price + priceGroup);
    if (yy < -rowH || yy > plotH) continue;
    const inVA = vah !== null && val !== null && l.price <= vah && l.price >= val;
    const isPoc = poc !== null && Math.abs(l.price - poc) < 1e-9;
    ctx.fillStyle = isPoc
      ? GOLD
      : inVA
        ? "rgba(157,141,241,0.8)"
        : "rgba(139,152,165,0.38)";
    ctx.fillRect(2, yy + 0.5, (l.volume / maxVol) * (w - 6), Math.max(1.5, rowH - 1));
  }
  if (poc !== null && poc >= lo && poc <= hi) {
    ctx.fillStyle = GOLD;
    ctx.font = "700 10px Inter, sans-serif";
    ctx.fillText(`POC ${poc.toFixed(2)}`, 6, y(poc) - 4);
  }
  if (vah !== null && val !== null) {
    ctx.fillStyle = MUTED;
    ctx.font = "10px Inter, sans-serif";
    ctx.fillText(`VA ${val.toFixed(2)}–${vah.toFixed(2)}`, 6, plotH + 14);
  }
}

/**
 * The stage: footprint (dominant) + profile (right, price-aligned) +
 * CVD (below footprint, time-aligned). All state via refs.
 */
export function FootprintStage({
  stateRef,
  invalidateRef,
  onCrosshair,
}: {
  stateRef: React.RefObject<StageState>;
  invalidateRef: React.MutableRefObject<(() => void) | null>;
  onCrosshair: (info: CrosshairInfo) => void;
}) {
  const mainRef = useRef<HTMLCanvasElement>(null);
  const cvdRef = useRef<HTMLCanvasElement>(null);
  const profileRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const crosshairRef = useRef<{ x: number; y: number } | null>(null);
  const scaleRef = useRef<Scale>({
    lo: 0,
    hi: 1,
    start: 0,
    end: 0,
    plotW: 0,
    plotH: 0,
  });
  const scaleInitRef = useRef(false);
  const dragRef = useRef<{ x: number; moved: boolean; vel: number; lastT: number } | null>(null);
  const momentumRef = useRef(0);

  useEffect(() => {
    const canvases = [mainRef.current, cvdRef.current, profileRef.current];
    const wrap = wrapRef.current;
    if (!wrap || canvases.some((c) => !c)) return;

    const sizeCanvas = (canvas: HTMLCanvasElement) => {
      const parent = canvas.parentElement!;
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      return { w, h, dpr };
    };

    const drawAll = () => {
      rafRef.current = 0;
      const state = stateRef.current;
      if (!state) return;
      const main = mainRef.current!;
      const { w, h, dpr } = sizeCanvas(main);
      const plotW = w - AXIS_W;
      // Ease price scale toward target (smooth reframing, no jumps).
      let settling = false;
      if (state.snap && state.snap.bars.length > 0) {
        const target = targetScale(state.snap, state.view, state.priceGroup, plotW);
        const s = scaleRef.current;
        if (!scaleInitRef.current) {
          s.lo = target.lo;
          s.hi = target.hi;
          scaleInitRef.current = true;
        } else {
          const k = 0.22;
          s.lo += (target.lo - s.lo) * k;
          s.hi += (target.hi - s.hi) * k;
          if (
            Math.abs(target.lo - s.lo) > (target.hi - target.lo) * 0.001 ||
            Math.abs(target.hi - s.hi) > (target.hi - target.lo) * 0.001
          )
            settling = true;
          else {
            s.lo = target.lo;
            s.hi = target.hi;
          }
        }
        s.start = target.start;
        s.end = target.end;
        s.plotW = plotW;
        s.plotH = h - FOOTER_H;
      }
      const ctx = main.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawFootprint(ctx, w, h, state, scaleRef.current, crosshairRef.current, performance.now());
      }
      const cvd = cvdRef.current!;
      const cs = sizeCanvas(cvd);
      const cctx = cvd.getContext("2d");
      if (cctx) {
        cctx.setTransform(cs.dpr, 0, 0, cs.dpr, 0, 0);
        drawCvd(cctx, cs.w, cs.h, state, scaleRef.current);
      }
      const prof = profileRef.current!;
      const ps = sizeCanvas(prof);
      const pctx = prof.getContext("2d");
      if (pctx) {
        pctx.setTransform(ps.dpr, 0, 0, ps.dpr, 0, 0);
        drawProfile(pctx, ps.w, ps.h, state, scaleRef.current);
      }
      // Pan momentum decay
      if (Math.abs(momentumRef.current) > 0.02 && !dragRef.current) {
        state.view.scrollBars = Math.max(
          0,
          state.view.scrollBars + momentumRef.current,
        );
        momentumRef.current *= 0.92;
        settling = true;
      } else {
        momentumRef.current = 0;
      }
      if (settling) schedule();
    };

    const schedule = () => {
      if (!rafRef.current) rafRef.current = requestAnimationFrame(drawAll);
    };
    invalidateRef.current = schedule;

    const ro = new ResizeObserver(() => schedule());
    ro.observe(wrap);
    schedule();
    return () => {
      ro.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      invalidateRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pointerPos = (e: React.PointerEvent) => {
    const rect = mainRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, w: rect.width, h: rect.height };
  };

  const emitCrosshair = (x: number, y: number, w: number, h: number) => {
    const state = stateRef.current;
    const s = scaleRef.current;
    if (!state?.snap || s.end <= s.start) {
      onCrosshair({ bar: null, price: null });
      return;
    }
    const plotW = w - AXIS_W;
    const plotH = h - FOOTER_H;
    const idx =
      s.end - 1 - Math.floor((plotW - x) / state.view.candleWidth);
    const bar =
      idx >= s.start && idx < s.end ? state.snap.bars[idx] : null;
    const price =
      y >= 0 && y <= plotH ? s.hi - (y / plotH) * (s.hi - s.lo) : null;
    onCrosshair({ bar, price });
  };

  return (
    <div ref={wrapRef} className="of-stage-grid">
      <div className="of-main-cell">
        <canvas
          ref={mainRef}
          style={{ display: "block", cursor: "crosshair", touchAction: "none" }}
          onWheel={(e) => {
            const state = stateRef.current;
            if (!state) return;
            e.preventDefault();
            if (e.shiftKey) {
              state.view.scrollBars = Math.max(
                0,
                state.view.scrollBars + (e.deltaY > 0 ? 3 : -3),
              );
            } else {
              const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
              state.view.candleWidth = Math.min(
                180,
                Math.max(14, state.view.candleWidth * factor),
              );
            }
            invalidateRef.current?.();
          }}
          onPointerDown={(e) => {
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            dragRef.current = { x: e.clientX, moved: false, vel: 0, lastT: performance.now() };
            momentumRef.current = 0;
          }}
          onPointerMove={(e) => {
            const state = stateRef.current;
            if (!state) return;
            const { x, y, w, h } = pointerPos(e);
            crosshairRef.current = { x, y };
            emitCrosshair(x, y, w, h);
            const drag = dragRef.current;
            if (drag) {
              const dx = e.clientX - drag.x;
              if (Math.abs(dx) > 2) drag.moved = true;
              const now = performance.now();
              const dt = Math.max(1, now - drag.lastT);
              const dBars = dx / state.view.candleWidth;
              state.view.scrollBars = Math.max(0, state.view.scrollBars + dBars);
              drag.vel = (dBars / dt) * 16.7;
              drag.x = e.clientX;
              drag.lastT = now;
            }
            invalidateRef.current?.();
          }}
          onPointerUp={() => {
            if (dragRef.current?.moved) momentumRef.current = dragRef.current.vel;
            dragRef.current = null;
            invalidateRef.current?.();
          }}
          onPointerLeave={() => {
            crosshairRef.current = null;
            onCrosshair({ bar: null, price: null });
            invalidateRef.current?.();
          }}
          onDoubleClick={() => {
            const state = stateRef.current;
            if (state) state.view.scrollBars = 0;
            invalidateRef.current?.();
          }}
        />
      </div>
      <div className="of-profile-cell">
        <canvas ref={profileRef} style={{ display: "block" }} />
      </div>
      <div className="of-cvd-cell">
        <canvas ref={cvdRef} style={{ display: "block" }} />
      </div>
    </div>
  );
}
