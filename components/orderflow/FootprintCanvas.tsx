"use client";
/**
 * Canvas footprint renderer (Phase 1). Virtualised price axis: only
 * rows inside the viewport are drawn. Incremental redraws are driven
 * by the parent via requestAnimationFrame throttling — incoming
 * trades never re-render the React tree.
 *
 * Colours are the bounded dark-stage tokens (app/tokens.css [data-stage]).
 */
import { useEffect, useRef } from "react";
import type { AggregatorSnapshot, FootprintBar } from "../../lib/orderflow/aggregate";

const UP = "#2EBD85";
const DOWN = "#F6465D";
const INK = "#E6EDF3";
const MUTED = "#8B98A5";
const GRID = "rgba(139,152,165,0.14)";
const LAVENDER = "#7C6BD9";

export interface FootprintView {
  candleWidth: number; // px per bar
  scrollBars: number; // bars scrolled back from the right edge
  fontScale: number;
  showNumbers: boolean;
}

function fmtVol(v: number): string {
  if (v >= 10000) return `${(v / 1000).toFixed(0)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return `${Math.round(v)}`;
}

function fmtTime(ts: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ts));
}

export function drawFootprint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  snap: AggregatorSnapshot,
  view: FootprintView,
  priceGroup: number,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0F141A";
  ctx.fillRect(0, 0, w, h);
  const bars = snap.bars;
  if (bars.length === 0) {
    ctx.fillStyle = MUTED;
    ctx.font = "13px Inter, sans-serif";
    ctx.fillText("No bars yet — press Play to stream the simulated session.", 16, 28);
    return;
  }
  const axisW = 56;
  const footerH = 34;
  const plotW = w - axisW;
  const plotH = h - footerH;
  const maxVisible = Math.max(1, Math.floor(plotW / view.candleWidth));
  const end = Math.max(0, bars.length - Math.floor(view.scrollBars));
  const start = Math.max(0, end - maxVisible);
  const visible = bars.slice(start, end);
  if (visible.length === 0) return;

  let lo = Infinity;
  let hi = -Infinity;
  for (const b of visible) {
    lo = Math.min(lo, b.low);
    hi = Math.max(hi, b.high);
  }
  const pad = Math.max(priceGroup * 2, (hi - lo) * 0.06);
  lo -= pad;
  hi += pad;
  const y = (price: number) => ((hi - price) / (hi - lo)) * plotH;
  const rowH = Math.max(3, (priceGroup / (hi - lo)) * plotH);

  // Grid + price axis (virtualised rows)
  ctx.font = `${11 * view.fontScale}px Inter, sans-serif`;
  const firstRow = Math.ceil(lo / priceGroup) * priceGroup;
  for (let p = firstRow; p <= hi; p += priceGroup) {
    const yy = y(p);
    if (yy < -rowH || yy > plotH + rowH) continue;
    ctx.strokeStyle = GRID;
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(plotW, yy);
    ctx.stroke();
    // Label every row only when rows are tall enough.
    if (rowH >= 11) {
      ctx.fillStyle = MUTED;
      ctx.fillText(p.toFixed(2), plotW + 6, yy + 4);
    }
  }

  const maxCellVol = Math.max(
    1,
    ...visible.flatMap((b) =>
      b.cells.map((c) => c.bidVol + c.askVol + c.neutralVol),
    ),
  );

  visible.forEach((bar: FootprintBar, i: number) => {
    const x = plotW - (visible.length - i) * view.candleWidth;
    const bw = view.candleWidth - 2;
    // Candle body outline
    ctx.strokeStyle = bar.close >= bar.open ? UP : DOWN;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y(bar.high), bw, Math.max(2, y(bar.low) - y(bar.high)));
    for (const cell of bar.cells) {
      const cy = y(cell.price + priceGroup);
      if (cy < -rowH || cy > plotH) continue; // virtualised
      const vol = cell.bidVol + cell.askVol + cell.neutralVol;
      const intensity = Math.min(1, vol / maxCellVol);
      const buyShare = vol > 0 ? cell.askVol / vol : 0.5;
      // Background tint: green when ask-dominated, red when bid-dominated.
      ctx.fillStyle =
        buyShare >= 0.5
          ? `rgba(46,189,133,${0.08 + intensity * 0.4})`
          : `rgba(246,70,93,${0.08 + intensity * 0.4})`;
      ctx.fillRect(x + 1, cy + 0.5, bw - 2, Math.max(2, rowH - 1));
      if (cell.imbalance) {
        ctx.strokeStyle = cell.stacked ? LAVENDER : cell.imbalance === "buy" ? UP : DOWN;
        ctx.lineWidth = cell.stacked ? 2 : 1;
        ctx.strokeRect(x + 1, cy + 0.5, bw - 2, Math.max(2, rowH - 1));
      }
      if (bar.pocPrice !== null && Math.abs(cell.price - bar.pocPrice) < 1e-9) {
        ctx.strokeStyle = "#F5C542";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 2, cy + 1.5, bw - 4, Math.max(2, rowH - 3));
      }
      if (view.showNumbers && bw >= 44 && rowH >= 10) {
        ctx.font = `${10 * view.fontScale}px Inter, sans-serif`;
        ctx.fillStyle = INK;
        const label = `${fmtVol(cell.bidVol)} × ${fmtVol(cell.askVol)}`;
        const tw = ctx.measureText(label).width;
        ctx.fillText(label, x + (bw - tw) / 2, cy + rowH / 2 + 3.5);
      }
    }
    // Footer: delta + time
    ctx.font = `${10 * view.fontScale}px Inter, sans-serif`;
    ctx.fillStyle = bar.delta >= 0 ? UP : DOWN;
    const dLabel = `${bar.delta >= 0 ? "+" : ""}${fmtVol(bar.delta)}`;
    ctx.fillText(dLabel, x + 2, plotH + 14);
    if (view.candleWidth >= 34) {
      ctx.fillStyle = MUTED;
      ctx.fillText(fmtTime(bar.start), x + 2, plotH + 28);
    }
  });

  // VWAP polyline
  ctx.strokeStyle = LAVENDER;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  visible.forEach((bar, i) => {
    const x = plotW - (visible.length - i - 0.5) * view.candleWidth;
    const yy = y(bar.vwap);
    if (i === 0) ctx.moveTo(x, yy);
    else ctx.lineTo(x, yy);
  });
  ctx.stroke();
  ctx.fillStyle = LAVENDER;
  ctx.font = "10px Inter, sans-serif";
  ctx.fillText("VWAP", 6, 14);

  // HOD line
  if (snap.hod !== null && snap.hod >= lo && snap.hod <= hi) {
    ctx.strokeStyle = "#F5C542";
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(0, y(snap.hod));
    ctx.lineTo(plotW, y(snap.hod));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#F5C542";
    ctx.fillText(`HOD ${snap.hod.toFixed(2)}`, 6, y(snap.hod) - 4);
  }
}

export function drawCvd(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  snap: AggregatorSnapshot,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0F141A";
  ctx.fillRect(0, 0, w, h);
  const bars = snap.bars;
  ctx.fillStyle = MUTED;
  ctx.font = "10px Inter, sans-serif";
  ctx.fillText("CVD (inferred)", 6, 12);
  if (bars.length < 2) return;
  const vals = bars.map((b) => b.cvd);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const range = hi - lo || 1;
  const y = (v: number) => h - 6 - ((v - lo) / range) * (h - 24);
  ctx.strokeStyle = GRID;
  ctx.beginPath();
  ctx.moveTo(0, y(0));
  ctx.lineTo(w, y(0));
  ctx.stroke();
  // Delta histogram
  const bw = w / bars.length;
  const maxDelta = Math.max(1, ...bars.map((b) => Math.abs(b.delta)));
  bars.forEach((b, i) => {
    ctx.fillStyle = b.delta >= 0 ? "rgba(46,189,133,0.5)" : "rgba(246,70,93,0.5)";
    const hh = (Math.abs(b.delta) / maxDelta) * (h / 3);
    ctx.fillRect(i * bw, b.delta >= 0 ? y(0) - hh : y(0), Math.max(1, bw - 1), hh);
  });
  ctx.strokeStyle = LAVENDER;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  bars.forEach((b, i) => {
    const x = (i + 0.5) * bw;
    if (i === 0) ctx.moveTo(x, y(b.cvd));
    else ctx.lineTo(x, y(b.cvd));
  });
  ctx.stroke();
}

export function drawProfile(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  snap: AggregatorSnapshot,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0F141A";
  ctx.fillRect(0, 0, w, h);
  const { levels, poc, vah, val } = snap.profile;
  ctx.fillStyle = MUTED;
  ctx.font = "10px Inter, sans-serif";
  ctx.fillText("Session volume profile", 6, 12);
  if (levels.length === 0) return;
  const maxVol = Math.max(...levels.map((l) => l.volume));
  const rowH = Math.max(2, (h - 20) / levels.length);
  levels.forEach((l, i) => {
    const yy = 16 + i * rowH;
    const inVA = vah !== null && val !== null && l.price <= vah && l.price >= val;
    ctx.fillStyle =
      poc !== null && Math.abs(l.price - poc) < 1e-9
        ? "#F5C542"
        : inVA
          ? "rgba(124,107,217,0.75)"
          : "rgba(139,152,165,0.4)";
    ctx.fillRect(44, yy, (l.volume / maxVol) * (w - 52), Math.max(1, rowH - 1));
    if (rowH >= 10) {
      ctx.fillStyle = MUTED;
      ctx.fillText(l.price.toFixed(2), 4, yy + rowH - 2);
    }
  });
  if (poc !== null) {
    ctx.fillStyle = "#F5C542";
    ctx.fillText(`POC ${poc.toFixed(2)}`, w - 76, 12);
  }
}

/** Canvas that redraws when `draw` identity or size changes. */
export function StageCanvas({
  draw,
  height,
  onWheelZoom,
  onDragPan,
}: {
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  height: number;
  onWheelZoom?: (deltaY: number) => void;
  onDragPan?: (dxPx: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dragX = useRef<number | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const parent = canvas.parentElement;
    const w = parent ? parent.clientWidth : 800;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, w, height);
  }, [draw, height]);

  return (
    <canvas
      ref={ref}
      style={{ display: "block", width: "100%", cursor: onDragPan ? "grab" : "default", touchAction: "none" }}
      onWheel={(e) => {
        if (onWheelZoom) {
          e.preventDefault();
          onWheelZoom(e.deltaY);
        }
      }}
      onPointerDown={(e) => {
        dragX.current = e.clientX;
      }}
      onPointerMove={(e) => {
        if (dragX.current !== null && onDragPan) {
          onDragPan(e.clientX - dragX.current);
          dragX.current = e.clientX;
        }
      }}
      onPointerUp={() => {
        dragX.current = null;
      }}
      onPointerLeave={() => {
        dragX.current = null;
      }}
    />
  );
}
