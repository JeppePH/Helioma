// Pixel positions per fixture shape. Must match Fixture::pixel_positions in engine/src/model/mod.rs.
import type { Fixture } from "./types";

export type Pt = [number, number];

export function pixelPositions(f: Fixture): Pt[] {
  const origin = f.points[0];
  if (!origin) return [];
  const shape = f.shape ?? { kind: "polyline" };
  if (shape.kind === "matrix") {
    const { cols, rows, spacing, serpentine, vertical, start, rotation } = shape;
    const n = Math.min(f.pixel_count, cols * rows);
    const rad = (rotation * Math.PI) / 180;
    const [sin, cos] = [Math.sin(rad), Math.cos(rad)];
    const out: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const lineLen = vertical ? rows : cols;
      const line = Math.floor(i / lineLen);
      let pos = i % lineLen;
      if (serpentine && line % 2 === 1) pos = lineLen - 1 - pos;
      let [col, row] = vertical ? [line, pos] : [pos, line];
      if (start === "top_right" || start === "bottom_right") col = cols - 1 - col;
      if (start === "bottom_left" || start === "bottom_right") row = rows - 1 - row;
      const [x, y] = [col * spacing[0], row * spacing[1]];
      out.push([origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos]);
    }
    return out;
  }
  if (shape.kind === "ring") {
    const n = f.pixel_count;
    const dir = shape.clockwise ? 1 : -1;
    return Array.from({ length: n }, (_, i) => {
      const a = (shape.start_angle * Math.PI) / 180 + (dir * 2 * Math.PI * i) / n;
      return [origin[0] + shape.radius * Math.sin(a), origin[1] - shape.radius * Math.cos(a)] as Pt;
    });
  }
  return polylinePositions(f.points, f.pixel_count);
}

/** Pixels spread evenly along the polyline. */
export function polylinePositions(pts: Pt[], n: number): Pt[] {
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

/** Size of the fixture on the stage (cm), for placing it. */
export function extent(f: Fixture): Pt {
  const p = pixelPositions(f);
  if (p.length === 0) return [0, 0];
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}
