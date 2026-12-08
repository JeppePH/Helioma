import { useEffect, useMemo, useRef, useState } from "react";
import { pixelPositions, type Pt } from "../geometry";
import type { PreviewMap } from "../preview";
import type { Fixture, Project, Shape } from "../types";

export type Tool = "select" | "strip" | "matrix" | "ring";

export interface ToolOptions {
  ledsPerM: number;
  matrix: { cols: number; rows: number; pitch: number; serpentine: boolean; vertical: boolean };
  ring: { pixels: number; diameter: number };
}

export interface NewFixture {
  points: Pt[];
  pixel_count: number;
  shape: Shape;
}

interface Props {
  project: Project;
  preview: PreviewMap | null;
  selected: string | null;
  onSelect?: (id: string | null) => void;
  onMove?: (id: string, dx: number, dy: number, mergeKey: string) => void;
  tool?: Tool;
  options?: ToolOptions;
  onCreate?: (f: NewFixture) => void;
  onToolDone?: () => void;
  /** Bump to fit the view to the content. */
  fitSignal?: number;
  /** Fixtures in the draft but not on the lights yet. */
  pending?: Set<string>;
  /** Pixels left on the output new fixtures go to; the draw label turns red past it. */
  capacityLeft?: number;
}

const GRID_SNAP = 5; // cm
const SNAP_PX = 12;

/** The stage: live colours, selection, drag, zoom and pan, and draw tools. */
export function MapCanvas({
  project,
  preview,
  selected,
  onSelect,
  onMove,
  tool = "select",
  options,
  onCreate,
  onToolDone,
  fitSignal = 0,
  capacityLeft,
  pending,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState({ scale: 1.5, ox: 40, oy: 40 }); // px per cm, offset px
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [shift, setShift] = useState(false);
  const drag = useRef<{ kind: "move" | "pan"; id?: string; start: Pt; last: Pt; key: string; moved: boolean } | null>(null);
  const fitted = useRef(false);

  const positions = useMemo(() => project.fixtures.map((f) => ({ f, px: pixelPositions(f) })), [project.fixtures]);

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit to content on first load and when asked.
  useEffect(() => {
    if (size.w < 50) return;
    if (fitted.current && fitSignal === 0) return;
    fitted.current = true;
    const pts = positions.flatMap((p) => p.px);
    const xs = pts.length ? pts.map((p) => p[0]) : [0, project.stage.width];
    const ys = pts.length ? pts.map((p) => p[1]) : [0, project.stage.height];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const w = Math.max(x1 - x0, 50);
    const h = Math.max(y1 - y0, 50);
    const scale = Math.min((size.w - 120) / w, (size.h - 160) / h, 40);
    setView({ scale, ox: size.w / 2 - ((x0 + x1) / 2) * scale, oy: size.h / 2 + 20 - ((y0 + y1) / 2) * scale });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitSignal, size.w > 50]);

  // Cancel a half-drawn strip when the tool changes.
  useEffect(() => setDraft([]), [tool]);

  const toPx = (p: Pt): Pt => [view.ox + p[0] * view.scale, view.oy + p[1] * view.scale];
  const toCm = (x: number, y: number): Pt => [(x - view.ox) / view.scale, (y - view.oy) / view.scale];
  const mouseCm = (e: React.MouseEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return toCm(e.clientX - r.left, e.clientY - r.top);
  };

  /** Snap to ends of other strips, else to the grid; with Shift, keep 0/45/90 degrees from `from`. */
  const snap = (p: Pt, from?: Pt): Pt => {
    if (from && shift) {
      const dx = p[0] - from[0];
      const dy = p[1] - from[1];
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.round(Math.hypot(dx, dy) / GRID_SNAP) * GRID_SNAP;
      return [from[0] + Math.cos(a) * len, from[1] + Math.sin(a) * len];
    }
    let best: Pt | null = null;
    let bestD = SNAP_PX / view.scale;
    for (const { f } of positions) {
      if ((f.shape?.kind ?? "polyline") !== "polyline") continue;
      for (const q of [f.points[0], f.points[f.points.length - 1]]) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < bestD) [best, bestD] = [q, d];
      }
    }
    return best ?? [Math.round(p[0] / GRID_SNAP) * GRID_SNAP, Math.round(p[1] / GRID_SNAP) * GRID_SNAP];
  };

  const ghost = (): NewFixture | null => {
    if (!cursor || !options) return null;
    const c = snap(cursor);
    if (tool === "matrix") {
      const m = options.matrix;
      return {
        points: [c],
        pixel_count: m.cols * m.rows,
        shape: { kind: "matrix", cols: m.cols, rows: m.rows, spacing: [m.pitch, m.pitch], serpentine: m.serpentine, vertical: m.vertical, start: "top_left", rotation: 0 },
      };
    }
    if (tool === "ring") {
      return { points: [c], pixel_count: options.ring.pixels, shape: { kind: "ring", radius: options.ring.diameter / 2, start_angle: 0, clockwise: true } };
    }
    return null;
  };

  const stripLength = (pts: Pt[]) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);

  const finishStrip = (pts: Pt[]) => {
    const clean = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
    if (clean.length >= 2 && options && onCreate) {
      const len = stripLength(clean);
      onCreate({ points: clean, pixel_count: Math.max(1, Math.round((len / 100) * options.ledsPerM)), shape: { kind: "polyline" } });
    }
    setDraft([]);
  };

  // Keys for drawing.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShift(true);
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      if (typing) return;
      if (tool === "strip" && draft.length > 0) {
        if (e.key === "Enter") finishStrip(draft);
        if (e.key === "Escape") setDraft([]);
        if (e.key === "Backspace") setDraft(draft.slice(0, -1));
      } else if (e.key === "Escape" && tool !== "select") onToolDone?.();
    };
    const up = (e: KeyboardEvent) => e.key === "Shift" && setShift(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  });

  // Draw.
  useEffect(() => {
    const c = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0b0c0e";
    ctx.fillRect(0, 0, size.w, size.h);

    // Grid: 10 cm when zoomed in, else 50 cm; metre lines stronger.
    const step = view.scale > 3 ? 10 : 50;
    const [x0, y0] = toCm(0, 0);
    const [x1, y1] = toCm(size.w, size.h);
    ctx.lineWidth = 1;
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
      ctx.strokeStyle = x % 100 === 0 ? "#1c1f25" : "#14161a";
      line(ctx, toPx([x, y0]), toPx([x, y1]));
    }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
      ctx.strokeStyle = y % 100 === 0 ? "#1c1f25" : "#14161a";
      line(ctx, toPx([x0, y]), toPx([x1, y]));
    }

    for (const { f, px } of positions) {
      const sel = f.id === selected;
      const live = preview?.get(f.id);
      const colors = live && live.length === px.length * 3 ? live : null;
      const isPending = pending?.has(f.id) ?? false;
      const pitch = px.length > 1 ? Math.hypot(px[1][0] - px[0][0], px[1][1] - px[0][1]) * view.scale : 6;
      const r = Math.max(1.2, Math.min(5, pitch * 0.42));

      // Shape line under the pixels.
      if ((f.shape?.kind ?? "polyline") === "polyline" && f.points.length > 1) {
        ctx.strokeStyle = sel ? "rgba(90,160,255,0.55)" : "#22262d";
        ctx.lineWidth = sel ? r * 2 + 6 : r * 2 + 2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        f.points.forEach((p, i) => (i === 0 ? ctx.moveTo(...toPx(p)) : ctx.lineTo(...toPx(p))));
        ctx.stroke();
      } else if (sel) {
        ctx.fillStyle = "rgba(90,160,255,0.35)";
        for (const p of px) {
          const [x, y] = toPx(p);
          ctx.beginPath();
          ctx.arc(x, y, r + 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      for (let i = 0; i < px.length; i++) {
        const [x, y] = toPx(px[i]);
        if (colors) {
          const [cr, cg, cb] = [colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]];
          const lit = Math.max(cr, cg, cb);
          // Boost so dim pixels stay visible on screen; unlit pixels show as dark dots.
          const k = lit > 0 ? Math.min(255 / lit, 1 + (255 - lit) / 128) : 0;
          ctx.fillStyle = lit > 0 ? `rgb(${cr * k},${cg * k},${cb * k})` : "#2a2e36";
        } else {
          ctx.fillStyle = isPending ? "#55606f" : "#3a3f48";
        }
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (px.length > 0) {
        const [sx, sy] = toPx(px[0]);
        ctx.strokeStyle = sel ? "#5aa0ff" : "#3ecf6e";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sx, sy, r + 3, 0, Math.PI * 2);
        ctx.stroke();
        if (view.scale > 0.8 || sel) {
          ctx.fillStyle = sel ? "#cfe2ff" : "#7d838e";
          ctx.font = "11px system-ui";
          ctx.fillText(f.name + (isPending ? "  (not on lights)" : ""), sx + r + 6, sy - r - 4);
        }
      }
    }

    // Strip being drawn.
    if (tool === "strip" && draft.length > 0) {
      const pts = cursor ? [...draft, snap(cursor, draft[draft.length - 1])] : draft;
      ctx.strokeStyle = "#f5b041";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(...toPx(p)) : ctx.lineTo(...toPx(p))));
      ctx.stroke();
      ctx.setLineDash([]);
      const len = stripLength(pts);
      const n = options ? Math.round((len / 100) * options.ledsPerM) : 0;
      const [lx, ly] = toPx(pts[pts.length - 1]);
      const over = capacityLeft !== undefined && n > capacityLeft;
      const text = `${(len / 100).toFixed(2)} m · ${n} px` + (over ? ` · ${n - capacityLeft} px too many for this output` : "");
      label(ctx, text, lx + 12, ly + 18, over ? "#ff6b6b" : undefined);
    }
    // Snap target / ghost.
    if (cursor && tool !== "select") {
      const g = ghost();
      if (g) {
        const ghostPx = pixelPositions({ id: "", name: "", patch: { node: "", output: 1 }, ...g });
        ctx.fillStyle = "rgba(245,176,65,0.6)";
        for (const p of ghostPx) {
          const [x, y] = toPx(p);
          ctx.beginPath();
          ctx.arc(x, y, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const s = tool === "strip" && draft.length > 0 ? snap(cursor, draft[draft.length - 1]) : snap(cursor);
      const [x, y] = toPx(s);
      ctx.strokeStyle = "#f5b041";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  });

  const hit = (p: Pt): string | null => {
    const tol = 10 / view.scale;
    let best: { id: string; d: number } | null = null;
    for (const { f, px } of positions) {
      if ((f.shape?.kind ?? "polyline") === "polyline" && f.points.length > 1) {
        for (let i = 0; i + 1 < f.points.length; i++) {
          const d = distToSegment(p, f.points[i], f.points[i + 1]);
          if (d < tol && (!best || d < best.d)) best = { id: f.id, d };
        }
      } else {
        for (const q of px) {
          const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
          if (d < tol && (!best || d < best.d)) best = { id: f.id, d };
        }
      }
    }
    return best?.id ?? null;
  };

  const onDown = (e: React.MouseEvent) => {
    const p = mouseCm(e);
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      drag.current = { kind: "pan", start: [e.clientX, e.clientY], last: [e.clientX, e.clientY], key: "", moved: false };
      return;
    }
    if (e.button !== 0) return;
    if (tool === "strip") {
      const s = draft.length > 0 ? snap(p, draft[draft.length - 1]) : snap(p);
      if (e.detail >= 2 && draft.length >= 2) finishStrip(draft);
      else setDraft([...draft, s]);
      return;
    }
    if (tool === "matrix" || tool === "ring") {
      const g = ghost();
      if (g && onCreate) onCreate(g);
      return;
    }
    const id = hit(p);
    onSelect?.(id);
    drag.current = id
      ? { kind: "move", id, start: snap(p), last: snap(p), key: `drag-${Date.now()}`, moved: false }
      : { kind: "pan", start: [e.clientX, e.clientY], last: [e.clientX, e.clientY], key: "", moved: false };
  };

  const onMoveMouse = (e: React.MouseEvent) => {
    setCursor(mouseCm(e));
    const d = drag.current;
    if (!d || e.buttons === 0) return;
    if (d.kind === "pan") {
      const [dx, dy] = [e.clientX - d.last[0], e.clientY - d.last[1]];
      d.last = [e.clientX, e.clientY];
      setView((v) => ({ ...v, ox: v.ox + dx, oy: v.oy + dy }));
      return;
    }
    if (!onMove || !d.id) return;
    const s = snap(mouseCm(e));
    const [dx, dy] = [s[0] - d.last[0], s[1] - d.last[1]];
    if (dx !== 0 || dy !== 0) {
      onMove(d.id, dx, dy, d.key);
      d.last = s;
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const [mx, my] = [e.clientX - r.left, e.clientY - r.top];
    const k = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const scale = Math.min(60, Math.max(0.05, v.scale * k));
      const f = scale / v.scale;
      return { scale, ox: mx - (mx - v.ox) * f, oy: my - (my - v.oy) * f };
    });
  };

  const zoomBy = (k: number) =>
    setView((v) => {
      const scale = Math.min(60, Math.max(0.05, v.scale * k));
      const f = scale / v.scale;
      return { scale, ox: size.w / 2 - (size.w / 2 - v.ox) * f, oy: size.h / 2 - (size.h / 2 - v.oy) * f };
    });

  const cursorStyle = tool !== "select" ? "crosshair" : drag.current?.kind === "pan" ? "grabbing" : "default";
  const hint =
    tool === "strip"
      ? draft.length === 0
        ? "Click where the strip starts (data in). Snaps to 5 cm and to other strips' ends."
        : "Click to add corners · double-click or Enter to finish · Backspace undoes a point · Shift for 45° · Esc cancels"
      : tool === "matrix" || tool === "ring"
        ? "Click to place · Esc to stop"
        : "Click to select · drag to move · drag empty space or Alt-drag to pan · wheel to zoom";

  return (
    <div ref={wrap} style={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden" }}>
      <canvas
        ref={canvas}
        style={{ width: size.w, height: size.h, display: "block", cursor: cursorStyle }}
        onMouseDown={onDown}
        onMouseMove={onMoveMouse}
        onMouseUp={() => (drag.current = null)}
        onMouseLeave={() => {
          drag.current = null;
          setCursor(null);
        }}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div className="hud">
        {cursor ? `${cursor[0].toFixed(0)}, ${cursor[1].toFixed(0)} cm · ` : ""}
        {hint}
      </div>
      <div className="zoom">
        <button onClick={() => zoomBy(1 / 1.3)} title="Zoom out">
          −
        </button>
        <button onClick={() => zoomBy(1.3)} title="Zoom in">
          +
        </button>
      </div>
    </div>
  );
}

function line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
  ctx.beginPath();
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = "#f5b041") {
  ctx.font = "12px system-ui";
  const w = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(14,15,17,0.85)";
  ctx.fillRect(x - 4, y - 13, w + 8, 18);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export type { Fixture };
