"use client";

import { useEffect, useRef, useState } from "react";
import type { Candle, Fill } from "../lib/types";
import { formatEtTime } from "../lib/marketData";
import { yToPrice, xToIndex, indexToCenterX } from "../lib/crosshairMath";

// Webull-style palette: bright green/red on deep dark
const UP = "#2ebd85";
const DOWN = "#f6465d";
const GRID = "rgba(148, 163, 184, 0.09)";
const AXIS = "#8b9bab";
const HOD_COLOR = "#fbbf24";
const VWAP_COLOR = "#a78bfa";
const PREMARKET_VWAP_COLOR = "#f472b6"; // dashed pink, matches LwcChart + Indicators menu

// Viewport limits: px per candle slot
const MIN_SLOT = 1.5;
const MAX_SLOT = 48;
const DEFAULT_SLOT = 6; // ~150 candles visible at rest, like a pro terminal

export interface ChartOverlays {
  hod: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  fills: Fill[];
  lastPrice: number | null;
  pendingOrders: Array<{ side: "buy" | "sell"; price: number }>;
  /** MM:SS countdown to the forming candle's close (null when not playing). */
  countdown?: string | null;
}

interface Props {
  candles: Candle[];
  revealedCount: number; // render candles[0..revealedCount-1] only
  overlays: ChartOverlays;
  /** Fixed height; when omitted the chart fills its container. */
  height?: number;
  /** Candles before this index are pre-replay history: rendered dimmed. */
  historyCount?: number;
  /** Identity of the loaded session — the view refits when it changes. */
  sessionKey?: string;
  /** Optional session-VWAP values aligned to `candles` (lib/vwap),
   *  computed from the revealed prefix only; null = gap. Omit/null =
   *  no VWAP line. Same contract as LwcChart's vwapSeries. */
  vwapSeries?: (number | null)[] | null;
  /** Optional premarket-VWAP values aligned to `candles` (lib/vwap,
   *  04:00 ET anchor through the 16:00 ET close), same contract as
   *  vwapSeries. Drawn dashed pink, pill "PM VWAP". Omit/null = none. */
  premarketVwapSeries?: (number | null)[] | null;
}

/**
 * Hand-rolled canvas candlestick chart in a professional dark style with a
 * real viewport model: mouse-wheel / pinch zoom (anchored at the cursor),
 * drag to pan through history, double-click to reset. Candle width and
 * spacing scale together with zoom; volume bars share the same x-mapping
 * so everything stays aligned. Only the revealed prefix is ever drawn.
 */
export default function CandleChart({ candles, revealedCount, overlays, height, historyCount = 0, sessionKey = "", vwapSeries, premarketVwapSeries }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef({ slot: DEFAULT_SLOT, scrollX: 0, priceShift: 0 });
  // Crosshair hover position in canvas CSS pixels (null = hidden).
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const userZoomedRef = useRef(false);
  const prevNRef = useRef(0);
  const prevKeyRef = useRef("");
  const drawRef = useRef<() => void>(() => {});
  const fitViewRef = useRef<() => void>(() => {});
  const priceHRef = useRef(0);
  const propsRef = useRef({ candles, revealedCount, overlays, height, historyCount, vwapSeries, premarketVwapSeries });
  propsRef.current = { candles, revealedCount, overlays, height, historyCount, vwapSeries, premarketVwapSeries };
  const [canReset, setCanReset] = useState(false);

  const markZoomed = () => {
    if (!userZoomedRef.current) {
      userZoomedRef.current = true;
      setCanReset(true);
    }
  };

  // Mount-once: define draw/fit, attach listeners.
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const PAD_R = 68, PAD_B = 24, PAD_T = 14, PANE_GAP = 10;
    const plotW = () => wrap.clientWidth - PAD_R;
    const dataOf = () => {
      const p = propsRef.current;
      return p.candles.slice(0, Math.max(0, Math.min(p.revealedCount, p.candles.length)));
    };
    const clampScroll = (sx: number, slot: number, n: number) => {
      const w = plotW();
      if (n * slot <= w) return (w - n * slot) / 2; // center narrow content
      // Allow up to ~60% of a screen of empty space past either data edge,
      // so the live edge can be dragged to the center/left like Webull.
      const m = w * 0.6;
      return Math.min(m, Math.max(w - n * slot - m, sx));
    };
    // (vertical pan uses priceShift; see the drag handler)

    const fitView = () => {
      const w = plotW();
      const n = Math.max(1, dataOf().length);
      const slot = n * DEFAULT_SLOT <= w
        ? Math.min(MAX_SLOT, Math.max(MIN_SLOT, w / n))
        : DEFAULT_SLOT;
      viewRef.current = { slot, scrollX: clampScroll(w - n * slot, slot, n), priceShift: 0 };
      userZoomedRef.current = false;
      setCanReset(false);
    };
    fitViewRef.current = fitView;

    const zoomAt = (_cx: number, factor: number) => {
      const n = dataOf().length;
      if (n === 0) return;
      const v = viewRef.current;
      const w = plotW();
      // Anchor the midpoint of the visible DATA (not the screen center, which
      // includes empty margins). The candles you're looking at stay exactly
      // where they are while the zoom expands/contracts around them — the
      // view never slides sideways on its own.
      const i0 = Math.max(0, -v.scrollX / v.slot);
      const i1 = Math.min(n - 1, (w - v.scrollX) / v.slot);
      const midIdx = (i0 + i1) / 2;
      const midX = midIdx * v.slot + v.scrollX; // its current screen x
      // Never zoom out past "fit to width": at that point every candle is
      // visible, so horizontal panning would have nowhere to go (a dead end
      // that feels like broken dragging). The floor keeps pan always alive.
      const fitSlot = Math.min(MAX_SLOT, w / n);
      const slot = Math.min(MAX_SLOT, Math.max(Math.max(MIN_SLOT, fitSlot), v.slot * factor));
      if (slot === v.slot) return;
      v.slot = slot;
      v.scrollX = clampScroll(midX - midIdx * slot, slot, n); // keep data midpoint fixed
      markZoomed();
      drawRef.current();
    };

    const draw = () => {
      const p = propsRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = wrap.clientWidth;
      const h = p.height ?? Math.max(240, wrap.clientHeight);
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const pw = plotW();
      const volH = Math.floor(h * 0.24);
      const priceH = h - PAD_B - PAD_T - volH - PANE_GAP;
      priceHRef.current = priceH;
      const volTop = PAD_T + priceH + PANE_GAP;
      const v = viewRef.current;
      const slot = v.slot;
      const x = (i: number) => v.scrollX + i * slot + slot / 2;
      const bodyW = Math.max(1, Math.min(slot * 0.7, 22));

      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, "#0c1014");
      bgGrad.addColorStop(1, "#090c0f");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      const data = dataOf();
      const n = data.length;
      if (n === 0) {
        ctx.fillStyle = AXIS;
        ctx.font = "13px system-ui";
        ctx.fillText("Load a session to begin the replay.", 16, 40);
        return;
      }

      // visible window
      const i0 = Math.max(0, Math.floor((0 - v.scrollX) / slot));
      const i1 = Math.min(n - 1, Math.ceil((pw - v.scrollX) / slot));
      const d0 = Math.max(0, i0 - 1), d1 = Math.min(n - 1, i1 + 1);

      let lo = Infinity, hi = -Infinity, vMax = 0;
      for (let i = i0; i <= i1; i++) {
        const c = data[i];
        lo = Math.min(lo, c.l); hi = Math.max(hi, c.h);
        vMax = Math.max(vMax, c.v);
      }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      const pad = (hi - lo) * 0.08 || 1;
      hi += pad; lo -= pad;
      // Manual vertical pan (drag up/down): shifts the price window. Reset
      // by double-click / Reset zoom / new session.
      const range = hi - lo;
      const shift = Math.max(-range * 2, Math.min(range * 2, viewRef.current.priceShift));
      lo += shift; hi += shift;
      const y = (pr: number) => PAD_T + (1 - (pr - lo) / (hi - lo)) * priceH;
      const histN = Math.min(p.historyCount, n);

      // volume pane backdrop + separator
      ctx.fillStyle = "rgba(148, 163, 184, 0.03)";
      ctx.fillRect(0, volTop, pw, volH + PAD_B);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, volTop + 0.5); ctx.lineTo(pw, volTop + 0.5); ctx.stroke();

      // horizontal grid + price axis (decimals adapt to tight ranges)
      ctx.strokeStyle = GRID; ctx.fillStyle = AXIS;
      ctx.font = "11px ui-monospace, SFMono-Regular, monospace";
      ctx.lineWidth = 1;
      const ticks = 6;
      const tickStep = (hi - lo) / ticks;
      const dec = tickStep >= 0.05 ? 2 : tickStep >= 0.005 ? 3 : 4;
      for (let i = 0; i <= ticks; i++) {
        const pr = lo + ((hi - lo) * i) / ticks;
        const yy = Math.round(y(pr)) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(pw, yy); ctx.stroke();
        ctx.fillText(pr.toFixed(dec), pw + 8, yy + 4);
      }

      // vertical gridlines (~90px rhythm)
      ctx.strokeStyle = "rgba(148, 163, 184, 0.05)";
      const firstGrid = Math.ceil((0 - v.scrollX) / 90);
      for (let gx = firstGrid * 90; gx < pw; gx += 90) {
        const xx = Math.round(gx) + 0.5;
        ctx.beginPath(); ctx.moveTo(xx, PAD_T); ctx.lineTo(xx, volTop + volH); ctx.stroke();
      }

      // time axis: adaptive minute steps, aligned to marks, de-collided
      const stepMin = slot >= 28 ? 1 : slot >= 10 ? 5 : slot >= 3.5 ? 15 : 30;
      ctx.fillStyle = AXIS;
      ctx.textAlign = "center";
      let lastLabelX = -Infinity;
      for (let i = d0; i <= d1; i++) {
        // Use ET minutes (not browser-local) so labels align with ET boundaries
        const etMin = new Date(new Date(data[i].t).toLocaleString("en-US", { timeZone: "America/New_York" })).getMinutes();
        const xx = x(i);
        if (etMin % stepMin === 0 && xx - lastLabelX > 56 && xx > 34 && xx < pw - 10) {
          ctx.fillText(formatEtTime(data[i].t), xx, h - 8);
          lastLabelX = xx;
        }
      }
      const lastX = x(i1);
      if (lastX - lastLabelX > 40 && lastX < pw - 20) {
        ctx.fillStyle = "#a9bcc9";
        ctx.fillText(formatEtTime(data[i1].t), lastX, h - 8);
      }
      ctx.textAlign = "left";

      // volume bars — same x-mapping as candles, always aligned
      for (let i = d0; i <= d1; i++) {
        const c = data[i];
        const vh = vMax > 0 ? Math.max(1, (c.v / vMax) * (volH - 4)) : 0;
        ctx.globalAlpha = i < histN ? 0.28 : 1;
        ctx.fillStyle = c.c >= c.o ? "rgba(46,189,133,0.55)" : "rgba(246,70,93,0.55)";
        ctx.fillRect(x(i) - bodyW / 2, volTop + volH - vh, bodyW, vh);
      }
      ctx.globalAlpha = 1;

      // candles
      for (let i = d0; i <= d1; i++) {
        const c = data[i];
        const isUp = c.c >= c.o;
        const col = isUp ? UP : DOWN;
        const cx = x(i);
        const dimmed = i < histN;
        ctx.globalAlpha = dimmed ? 0.42 : 1;
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, bodyW * 0.16);
        ctx.beginPath(); ctx.moveTo(cx, y(c.h)); ctx.lineTo(cx, y(c.l)); ctx.stroke();
        const yo = y(c.o), yc = y(c.c);
        const top = Math.min(yo, yc);
        const bh = Math.max(1.5, Math.abs(yc - yo));
        ctx.fillStyle = col;
        if (i === n - 1 && !dimmed) { ctx.shadowColor = col; ctx.shadowBlur = 10; }
        ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
        ctx.shadowBlur = 0;
      }
      ctx.globalAlpha = 1;

      const pill = (text: string, color: string, yy: number, below = false) => {
        ctx.font = "600 10.5px ui-monospace, monospace";
        const tw = ctx.measureText(text).width;
        const pw2 = tw + 14, ph = 18;
        const px = 6, py = Math.max(PAD_T + 2, Math.min(PAD_T + priceH - ph - 2, below ? yy + 4 : yy - ph - 4));
        ctx.fillStyle = "rgba(6,10,12,0.9)";
        ctx.strokeStyle = color; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(px, py, pw2, ph, 9);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(text, px + 7, py + 12.5);
      };

      const hline = (price: number, color: string, label: string, dashed = true) => {
        const yy = y(price);
        if (yy < PAD_T || yy > PAD_T + priceH) return;
        ctx.strokeStyle = color; ctx.lineWidth = 1.2;
        ctx.setLineDash(dashed ? [6, 4] : []);
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(pw, yy); ctx.stroke();
        ctx.setLineDash([]);
        pill(label, color, yy);
      };

      // Anchored VWAP lines (opt-in): polylines over revealed
      // candles, broken at nulls (pre-anchor/after-hours/no volume).
      // Values come from the parent (lib/vwap over the revealed 1m
      // prefix), so this only ever draws what replay has already
      // revealed. Session VWAP solid lavender, pill above the line;
      // premarket VWAP dashed pink, pill below — the two stay
      // tellable-apart where they run close after the open.
      const vwapLine = (
        series: (number | null)[] | null | undefined,
        color: string,
        label: string,
        dashed: boolean,
      ) => {
        if (!series) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        ctx.setLineDash(dashed ? [7, 5] : []);
        let pen = false;
        let last: number | null = null;
        ctx.beginPath();
        for (let i = d0; i <= d1; i++) {
          const v = series[i];
          if (v == null) { pen = false; continue; }
          last = v;
          if (!pen) { ctx.moveTo(x(i), y(v)); pen = true; }
          else ctx.lineTo(x(i), y(v));
        }
        ctx.stroke();
        ctx.setLineDash([]);
        if (last != null) pill(`${label} ${last.toFixed(4)}`, color, y(last), dashed);
      };
      vwapLine(p.vwapSeries, VWAP_COLOR, "VWAP", false);
      vwapLine(p.premarketVwapSeries, PREMARKET_VWAP_COLOR, "PM VWAP", true);

      const ov = p.overlays;
      if (ov.hod != null) hline(ov.hod, HOD_COLOR, `HOD ${ov.hod.toFixed(2)}`);
      if (ov.stopLoss != null) hline(ov.stopLoss, DOWN, `SL ${ov.stopLoss.toFixed(2)}`);
      if (ov.takeProfit != null) hline(ov.takeProfit, UP, `TP ${ov.takeProfit.toFixed(2)}`);
      // working limit orders: sky-blue dashed lines
      const LMT = "#38bdf8";
      for (const o of ov.pendingOrders) {
        hline(o.price, LMT, `LMT ${o.side === "buy" ? "B" : "S"} ${o.price.toFixed(2)}`);
      }

      if (ov.lastPrice != null) {
        const pr = ov.lastPrice;
        const yy = Math.max(PAD_T, Math.min(PAD_T + priceH, y(pr)));
        const lastC = data[n - 1];
        const tagCol = pr >= lastC.o ? UP : DOWN;
        ctx.strokeStyle = tagCol; ctx.globalAlpha = 0.45; ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(0, Math.round(yy) + 0.5); ctx.lineTo(pw, Math.round(yy) + 0.5); ctx.stroke();
        ctx.setLineDash([]); ctx.globalAlpha = 1;
        const label = pr.toFixed(2);
        ctx.font = "700 11.5px ui-monospace, monospace";
        const tw = ctx.measureText(label).width;
        const pw2 = tw + 14, ph = 22;
        const py = Math.max(2, Math.min(h - ph - 2, yy - ph / 2));
        ctx.fillStyle = tagCol;
        ctx.shadowColor = tagCol; ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.roundRect(pw + 2, py, PAD_R - 5, ph, 5);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(label, pw + 9, py + 15);
        // Webull-style countdown: time left in the forming candle, pinned
        // just under the last-price tag in the axis.
        if (ov.countdown) {
          ctx.font = "700 11px ui-monospace, monospace";
          const ctw = ctx.measureText(ov.countdown).width;
          const cph = 20, cpw = ctw + 14;
          const cpy = Math.max(2, Math.min(h - cph - 2, py + ph + 4));
          ctx.fillStyle = "rgba(10, 14, 20, 0.92)";
          ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(pw + 2, cpy, PAD_R - 5, cph, 5);
          ctx.fill(); ctx.stroke();
          ctx.fillStyle = "#e2e8f0";
          ctx.fillText(ov.countdown, pw + 2 + (PAD_R - 5 - ctw) / 2, cpy + 14);
        }
      }

      for (const f of ov.fills) {
        if (f.candleIndex < d0 - 2 || f.candleIndex > d1 + 2 || f.candleIndex >= n) continue;
        const cx = x(f.candleIndex);
        const c = data[f.candleIndex];
        if (f.side === "buy") {
          const yy = y(c.l) + 12;
          ctx.fillStyle = UP;
          ctx.beginPath(); ctx.moveTo(cx, yy); ctx.lineTo(cx - 5, yy + 8); ctx.lineTo(cx + 5, yy + 8); ctx.closePath(); ctx.fill();
        } else {
          const yy = y(c.h) - 12;
          ctx.fillStyle = DOWN;
          ctx.beginPath(); ctx.moveTo(cx, yy); ctx.lineTo(cx - 5, yy - 8); ctx.lineTo(cx + 5, yy - 8); ctx.closePath(); ctx.fill();
        }
      }

      // Webull-style crosshair — drawn last, on top of everything. Uses
      // the same lo/hi/slot values this frame was rendered with, read
      // back through the tested inverses in lib/crosshairMath, so the
      // price/time tags always describe the cursor's true position and
      // stay correct through pan/zoom (draw() recomputes per frame).
      const hov = hoverRef.current;
      if (hov && hov.x >= 0 && hov.x <= pw && hov.y >= PAD_T && hov.y <= volTop + volH) {
        const ts = { scrollX: v.scrollX, slot };
        const idx = Math.max(0, Math.min(n - 1, xToIndex(hov.x, ts)));
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        // Vertical guide, centered on the hovered candle's slot.
        const cxPx = Math.round(indexToCenterX(idx, ts)) + 0.5;
        ctx.beginPath(); ctx.moveTo(cxPx, PAD_T); ctx.lineTo(cxPx, volTop + volH); ctx.stroke();
        // Horizontal guide + price tag — only over the price pane (over
        // the volume pane a price readout would be meaningless).
        if (hov.y <= PAD_T + priceH) {
          const cyPx = Math.round(hov.y) + 0.5;
          ctx.beginPath(); ctx.moveTo(0, cyPx); ctx.lineTo(pw, cyPx); ctx.stroke();
          const price = yToPrice(hov.y, { padTop: PAD_T, priceH, lo, hi });
          ctx.setLineDash([]);
          ctx.font = "700 11.5px ui-monospace, monospace";
          const ph = 22;
          const py = Math.max(2, Math.min(h - ph - 2, hov.y - ph / 2));
          ctx.fillStyle = "#334155";
          ctx.beginPath(); ctx.roundRect(pw + 2, py, PAD_R - 5, ph, 5); ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.fillText(price.toFixed(dec), pw + 9, py + 15);
          ctx.setLineDash([5, 5]);
        }
        ctx.setLineDash([]);
        // Time tag on the bottom axis, centered on the hovered candle.
        const tLabel = formatEtTime(data[idx].t);
        ctx.font = "11px ui-monospace, monospace";
        const tw = ctx.measureText(tLabel).width + 14;
        const tx = Math.max(0, Math.min(pw - tw, indexToCenterX(idx, ts) - tw / 2));
        ctx.fillStyle = "#334155";
        ctx.beginPath(); ctx.roundRect(tx, h - PAD_B + 2, tw, PAD_B - 4, 4); ctx.fill();
        ctx.fillStyle = "#e2e8f0";
        ctx.textAlign = "center";
        ctx.fillText(tLabel, tx + tw / 2, h - 8);
        ctx.textAlign = "left";
      }
    };
    drawRef.current = draw;

    // ---- interactions ----
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, Math.pow(1.0015, -e.deltaY));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });

    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; midX: number } | null = null;
    let drag: { x: number; y: number; scrollX: number; priceShift: number; t: number; vx: number; vy: number } | null = null;
    // Coalesce pointermove redraws to vsync: many moves per frame collapse
    // into a single canvas draw, which is what makes the drag feel buttery.
    let drawQueued = false;
    const queueDraw = () => {
      if (drawQueued) return;
      drawQueued = true;
      requestAnimationFrame(() => {
        drawQueued = false;
        drawRef.current();
      });
    };
    // Crosshair tracking: every pointermove (hover or drag) records the
    // cursor position; draw() renders the guides from it. Redraws ride
    // the same rAF coalescing as drags, so hover costs one draw/frame.
    const onHoverMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      hoverRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      queueDraw();
    };
    const onHoverLeave = () => {
      if (hoverRef.current) { hoverRef.current = null; queueDraw(); }
    };
    canvas.addEventListener("pointermove", onHoverMove);
    canvas.addEventListener("pointerleave", onHoverLeave);

    // Momentum (flick) animation state.
    let momentumId: number | null = null;
    const stopMomentum = () => {
      if (momentumId !== null) { cancelAnimationFrame(momentumId); momentumId = null; }
    };

    const onPointerDown = (e: PointerEvent) => {
      stopMomentum(); // a new gesture cancels any glide
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { canvas.setPointerCapture(e.pointerId); } catch { /* noop */ }
      const rect = canvas.getBoundingClientRect();
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = {
          dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          midX: (a.x + b.x) / 2 - rect.left,
        };
        drag = null;
      } else if (pointers.size === 1) {
        const now = performance.now();
        drag = { x: e.clientX, y: e.clientY, scrollX: viewRef.current.scrollX, priceShift: viewRef.current.priceShift, t: now, vx: 0, vy: 0 };
        canvas.style.cursor = "grabbing";
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const rect = canvas.getBoundingClientRect();
      const n = dataOf().length;
      if (pointers.size === 2 && pinch) {
        const [a, b] = [...pointers.values()];
        const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const midX = (a.x + b.x) / 2 - rect.left;
        if (dist !== pinch.dist) {
          zoomAt(midX, dist / pinch.dist);
          pinch = { dist, midX };
        }
      } else if (pointers.size === 1 && drag) {
        const v = viewRef.current;
        // Grab-style (Webull/TradingView): the candles follow your cursor.
        // Drag left to pull the live edge toward the center/left of the
        // screen. Hard clamp: the chart stays exactly where you leave it.
        v.scrollX = clampScroll(drag.scrollX + (e.clientX - drag.x), v.slot, n);
        // Vertical drag pans the price scale (grab-style: content follows
        // the cursor). Convert pixels to price using the last drawn range.
        const dy = e.clientY - drag.y;
        if (dy !== 0 && priceHRef.current > 0) {
          const p = propsRef.current;
          const data = p.candles.slice(0, Math.max(0, Math.min(p.revealedCount, p.candles.length)));
          let vlo = Infinity, vhi = -Infinity;
          for (const c of data) { if (c.l < vlo) vlo = c.l; if (c.h > vhi) vhi = c.h; }
          if (isFinite(vlo) && vhi > vlo) {
            v.priceShift = drag.priceShift + (dy / priceHRef.current) * (vhi - vlo);
          }
        }
        // Track velocity for the release flick (exponential moving average).
        const now = performance.now();
        const dt = Math.max(1, now - drag.t);
        const instVx = (e.clientX - drag.x) / dt;
        const instVy = (e.clientY - drag.y) / dt;
        const k = 0.35;
        drag.vx = drag.vx + (instVx - drag.vx) * k;
        drag.vy = drag.vy + (instVy - drag.vy) * k;
        drag.x = e.clientX; drag.y = e.clientY; drag.t = now;
        drag.scrollX = v.scrollX; drag.priceShift = v.priceShift;
        if (!userZoomedRef.current) markZoomed();
        queueDraw();
      }
    };
    const endPointer = (e: PointerEvent) => {
      // Touch: the crosshair follows the finger while it drags; when the
      // finger lifts there is no hover anymore — hide it (mouse hover
      // legitimately persists after pointerup).
      if (e.pointerType === "touch" && hoverRef.current) {
        hoverRef.current = null;
        queueDraw();
      }
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) {
        // Flick momentum: keep gliding with friction, like Webull.
        const fling = drag;
        drag = null;
        canvas.style.cursor = "grab";
        if (fling && (Math.abs(fling.vx) > 0.15 || Math.abs(fling.vy) > 0.15)) {
          const v = viewRef.current;
          const n = dataOf().length;
          let vx = fling.vx * 16; // px per frame at 60fps
          let vy = fling.vy * 16;
          const friction = 0.94;
          const step = () => {
            const prevX = v.scrollX;
            const prevShift = v.priceShift;
            v.scrollX = clampScroll(v.scrollX + vx, v.slot, n);
            // vertical momentum, converted with the last drawn price scale
            if (priceHRef.current > 0) {
              const p = propsRef.current;
              const data = p.candles.slice(0, Math.max(0, Math.min(p.revealedCount, p.candles.length)));
              let vlo = Infinity, vhi = -Infinity;
              for (const c of data) { if (c.l < vlo) vlo = c.l; if (c.h > vhi) vhi = c.h; }
              if (isFinite(vlo) && vhi > vlo) v.priceShift = v.priceShift + (vy / priceHRef.current) * (vhi - vlo);
            }
            vx *= friction; vy *= friction;
            const hitXEdge = v.scrollX === prevX;
            const hitYEdge = v.priceShift === prevShift;
            drawRef.current();
            if ((Math.abs(vx) > 0.4 || Math.abs(vy) > 0.4) && !(hitXEdge && hitYEdge)) {
              momentumId = requestAnimationFrame(step);
            } else {
              momentumId = null;
            }
          };
          momentumId = requestAnimationFrame(step);
        }
        // No snap-back: the chart stays exactly where the user left it.
      }
    };
    const onDblClick = () => { fitViewRef.current(); drawRef.current(); };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("dblclick", onDblClick);

    const ro = new ResizeObserver(() => {
      if (!userZoomedRef.current) fitViewRef.current();
      drawRef.current();
    });
    ro.observe(wrap);

    draw();
    return () => {
      stopMomentum();
      ro.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", endPointer);
      canvas.removeEventListener("pointercancel", endPointer);
      canvas.removeEventListener("pointermove", onHoverMove);
      canvas.removeEventListener("pointerleave", onHoverLeave);
      canvas.removeEventListener("dblclick", onDblClick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // React to data/prop changes: refit on a new session, keep the live
  // edge pinned while playing (unless the user zoomed/panned away).
  useEffect(() => {
    const n = Math.max(0, Math.min(revealedCount, candles.length));
    const prevN = prevNRef.current;
    if (prevKeyRef.current !== sessionKey) {
      prevKeyRef.current = sessionKey;
      fitViewRef.current(); // fresh session (ticker/date/source reload)
    } else if (prevNRef.current === 0 || n < prevN - 5) {
      fitViewRef.current();
    } else if (n > prevN && userZoomedRef.current) {
      // New candles arrived while panned: keep the live edge's screen
      // position (Webull-style follow). If the user dragged the forming
      // candles to the center, they stay centered as new ones form.
      const w = (wrapRef.current?.clientWidth ?? 800) - 68;
      const v = viewRef.current;
      const prevLiveX = (prevN - 1) * v.slot + v.scrollX;
      const gap = w - prevLiveX; // empty space that was right of the live edge
      if (gap >= -v.slot * 1.5 && gap <= w * 0.65) {
        const m = w * 0.6;
        const target = w - gap - (n - 1) * v.slot;
        v.scrollX = Math.min(m, Math.max(w - n * v.slot - m, target));
      }
      // else: user panned far from the live edge — leave the view alone.
    } else if (n > prevN && !userZoomedRef.current) {
      fitViewRef.current();
    }
    prevNRef.current = n;
    drawRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, revealedCount, overlays, height, sessionKey, vwapSeries, premarketVwapSeries]);

  return (
    <div ref={wrapRef} style={{ width: "100%", height: "100%", position: "relative", minHeight: 240 }}>
      <canvas ref={canvasRef} style={{ touchAction: "none", cursor: "grab", display: "block" }} />
      {canReset && (
        <button
          onClick={() => { fitViewRef.current(); drawRef.current(); }}
          title="Reset zoom (or double-click the chart)"
          style={{
            position: "absolute", top: 8, right: 76,
            background: "rgba(10, 15, 18, 0.85)", color: "#a9bcc9",
            border: "1px solid rgba(148, 163, 184, 0.25)", borderRadius: 8,
            fontSize: 11, padding: "5px 10px", cursor: "pointer",
          }}
        >
          Reset zoom
        </button>
      )}
    </div>
  );
}
