import { useCallback, useEffect, useRef, useState } from "react";
import type { Fixture, Project } from "./types";

type Pt = [number, number];

export interface DrawRequest {
  /** Called with the start and end point (stage cm) once two clicks are made. */
  onDone: (points: Pt[]) => void;
  onCancel: () => void;
  label: string;
}

interface Props {
  project: Project;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Move a strip by a delta in cm. */
  onMove: (id: string, dx: number, dy: number) => void;
  draw: DrawRequest | null;
}

const SNAP = 5; // cm
const snap = (v: number) => Math.round(v / SNAP) * SNAP;
const MARGIN = 24; // px

/** The stage with every mapped pixel. Click selects, drag moves, draw mode takes two clicks. */
export function StageView({ project, selected, onSelect, onMove, draw }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [drawStart, setDrawStart] = useState<Pt | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const drag = useRef<{ id: string; last: Pt; moved: boolean } | null>(null);

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setDrawStart(null);
    if (!draw) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && draw.onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draw]);

  const { width, height } = project.stage;
  const scale = Math.max(0.01, Math.min((size.w - 2 * MARGIN) / width, (size.h - 2 * MARGIN) / height));
  const toPx = useCallback(([x, y]: Pt): Pt => [MARGIN + x * scale, MARGIN + y * scale], [scale]);
  const toStage = (e: React.MouseEvent): Pt => {
    const r = ref.current!.getBoundingClientRect();
    return [(e.clientX - r.left - MARGIN) / scale, (e.clientY - r.top - MARGIN) / scale];
  };

  useEffect(() => {
    const canvas = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, size.w, size.h);
    // 50 cm grid
    ctx.strokeStyle = "#1a1a1a";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 50) line(ctx, toPx([x, 0]), toPx([x, height]));
    for (let y = 0; y <= height; y += 50) line(ctx, toPx([0, y]), toPx([width, y]));
    ctx.strokeStyle = "#444";
    const [ox, oy] = toPx([0, 0]);
    ctx.strokeRect(ox, oy, width * scale, height * scale);

    for (const f of project.fixtures) {
      const sel = f.id === selected;
      if (sel) {
        ctx.strokeStyle = "rgba(90,160,255,0.5)";
        ctx.lineWidth = 8;
        ctx.beginPath();
        f.points.forEach((p, i) => (i === 0 ? ctx.moveTo(...toPx(p)) : ctx.lineTo(...toPx(p))));
        ctx.stroke();
      }
      ctx.fillStyle = sel ? "#bcd8ff" : "#ffd27a";
      const r = Math.max(1, Math.min(2.5, scale * 0.4));
      for (const p of pixelPositions(f)) {
        const [x, y] = toPx(p);
        ctx.fillRect(x - r / 2, y - r / 2, r, r);
      }
      // Start marker shows the data direction.
      if (f.points.length > 0) {
        const [sx, sy] = toPx(f.points[0]);
        ctx.fillStyle = sel ? "#5aa0ff" : "#4c4";
        ctx.beginPath();
        ctx.arc(sx, sy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#999";
        ctx.font = "11px system-ui";
        ctx.fillText(f.name, sx + 6, sy - 6);
      }
    }

    if (draw && drawStart && cursor) {
      ctx.strokeStyle = "#5aa0ff";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      line(ctx, toPx(drawStart), toPx(cursor));
      ctx.setLineDash([]);
      const len = Math.hypot(cursor[0] - drawStart[0], cursor[1] - drawStart[1]);
      ctx.fillStyle = "#5aa0ff";
      ctx.fillText(`${(len / 100).toFixed(2)} m`, ...toPx(cursor));
    }
  }, [project, selected, size, scale, width, height, toPx, draw, drawStart, cursor]);

  const hit = (p: Pt): string | null => {
    const tol = 8 / scale;
    let best: { id: string; d: number } | null = null;
    for (const f of project.fixtures) {
      for (let i = 0; i < f.points.length; i++) {
        const a = f.points[i];
        const b = f.points[Math.min(i + 1, f.points.length - 1)];
        const d = distToSegment(p, a, b);
        if (d < tol && (!best || d < best.d)) best = { id: f.id, d };
      }
    }
    return best?.id ?? null;
  };

  const onDown = (e: React.MouseEvent) => {
    const p = toStage(e);
    if (draw) {
      const s: Pt = [snap(p[0]), snap(p[1])];
      if (!drawStart) setDrawStart(s);
      else if (s[0] !== drawStart[0] || s[1] !== drawStart[1]) {
        draw.onDone([drawStart, s]);
        setDrawStart(null);
      }
      return;
    }
    const id = hit(p);
    onSelect(id);
    if (id) drag.current = { id, last: [snap(p[0]), snap(p[1])], moved: false };
  };

  const onMoveMouse = (e: React.MouseEvent) => {
    const p = toStage(e);
    if (draw) {
      setCursor([snap(p[0]), snap(p[1])]);
      return;
    }
    const d = drag.current;
    if (!d || e.buttons !== 1) return;
    const s: Pt = [snap(p[0]), snap(p[1])];
    const dx = s[0] - d.last[0];
    const dy = s[1] - d.last[1];
    if (dx !== 0 || dy !== 0) {
      onMove(d.id, dx, dy);
      d.last = s;
      d.moved = true;
    }
  };

  return (
    <div ref={wrap} style={{ flex: 1, minWidth: 0, position: "relative", overflow: "hidden" }}>
      <canvas
        ref={ref}
        style={{ width: size.w, height: size.h, display: "block", cursor: draw ? "crosshair" : "default" }}
        onMouseDown={onDown}
        onMouseMove={onMoveMouse}
        onMouseUp={() => (drag.current = null)}
        onMouseLeave={() => (drag.current = null)}
      />
      {draw && (
        <div style={banner}>
          {draw.label}: click the start of the strip, then its end (snaps to {SNAP} cm). Esc cancels.
        </div>
      )}
    </div>
  );
}

const banner = {
  position: "absolute",
  top: 8,
  left: 8,
  right: 8,
  padding: "6px 10px",
  background: "#1d2a3d",
  border: "1px solid #5aa0ff",
  borderRadius: 4,
  fontSize: 13,
} as const;

function line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
  ctx.beginPath();
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  ctx.stroke();
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Same rule as the engine: pixels spread evenly along the polyline. */
export function pixelPositions(f: Fixture): Pt[] {
  const n = f.pixel_count;
  const pts = f.points;
  if (n === 0 || pts.length === 0) return [];
  if (pts.length === 1 || n === 1) return Array<Pt>(n).fill(pts[0]);
  const segs = pts.slice(1).map((b, i) => Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]));
  const total = segs.reduce((a, b) => a + b, 0);
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    let d = (total * i) / (n - 1);
    for (let k = 0; k < segs.length; k++) {
      if (d <= segs[k] || k === segs.length - 1) {
        const t = segs[k] > 0 ? Math.min(d / segs[k], 1) : 0;
        const [a, b] = [pts[k], pts[k + 1]];
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        break;
      }
      d -= segs[k];
    }
  }
  return out;
}
