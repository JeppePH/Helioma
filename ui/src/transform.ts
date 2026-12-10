// Move, scale and rotate fixtures and layer areas on the stage.
import { pixelPositions, type Pt } from "./geometry";
import type { Area, Fixture, Project } from "./types";

/** Rotate `p` around `c` by `deg` degrees, clockwise on screen (y points down). */
export function rotatePt(p: Pt, c: Pt, deg: number): Pt {
  const r = (deg * Math.PI) / 180;
  const [s, k] = [Math.sin(r), Math.cos(r)];
  const [dx, dy] = [p[0] - c[0], p[1] - c[1]];
  return [c[0] + dx * k - dy * s, c[1] + dx * s + dy * k];
}

const round = (v: number) => Math.round(v * 100) / 100;
const roundPt = (p: Pt): Pt => [round(p[0]), round(p[1])];

/** Axis-aligned bounds of the pixels: [minX, minY, maxX, maxY]. */
export function bounds(fs: Fixture[]): [number, number, number, number] | null {
  const pts = fs.flatMap((f) => pixelPositions(f));
  if (pts.length === 0) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function centre(f: Fixture): Pt {
  const b = bounds([f]);
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : (f.points[0] ?? [0, 0]);
}

/** Turn the fixture by `deg` around `c`. The pixel count stays. */
export function rotateFixture(f: Fixture, deg: number, c: Pt = centre(f)): Fixture {
  const points = f.points.map((p) => roundPt(rotatePt(p, c, deg)));
  const shape = f.shape ?? { kind: "polyline" };
  if (shape.kind === "matrix") return { ...f, points, shape: { ...shape, rotation: norm(shape.rotation + deg) } };
  if (shape.kind === "ring") return { ...f, points, shape: { ...shape, start_angle: norm(shape.start_angle + deg) } };
  return { ...f, points };
}

/** Grow or shrink the fixture by `k` around `c`. The pixel count stays; the spacing changes. */
export function scaleFixture(f: Fixture, k: number, c: Pt = centre(f)): Fixture {
  k = Math.max(0.01, k);
  const points = f.points.map((p) => roundPt([c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]));
  const shape = f.shape ?? { kind: "polyline" };
  if (shape.kind === "matrix") return { ...f, points, shape: { ...shape, spacing: [round(shape.spacing[0] * k), round(shape.spacing[1] * k)] } };
  if (shape.kind === "ring") return { ...f, points, shape: { ...shape, radius: round(shape.radius * k) } };
  return { ...f, points };
}

export function movePoint(f: Fixture, i: number, p: Pt): Fixture {
  return { ...f, points: f.points.map((q, j) => (j === i ? roundPt(p) : q)) };
}

/** Length of a strip in cm (0 for other shapes). */
export function stripLength(f: Fixture): number {
  if ((f.shape?.kind ?? "polyline") !== "polyline") return 0;
  return f.points.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - f.points[i][0], p[1] - f.points[i][1]), 0);
}

/** Set a strip's length (cm) by scaling it around its first point; the pixel count stays. */
export function setStripLength(f: Fixture, cm: number): Fixture {
  const len = stripLength(f);
  return len > 0 ? scaleFixture(f, cm / len, f.points[0]) : f;
}

export function replaceFixture(p: Project, f: Fixture): Project {
  return { ...p, fixtures: p.fixtures.map((x) => (x.id === f.id ? f : x)) };
}

function norm(deg: number): number {
  const d = ((deg % 360) + 360) % 360;
  return round(d);
}

/** The area that covers the whole stage. */
export function stageArea(p: Project): Area {
  return { x: p.stage.width / 2, y: p.stage.height / 2, w: p.stage.width, h: p.stage.height, rotation: 0 };
}

/** An area around the given fixtures, with a margin of half a pixel pitch or 2 cm. */
export function areaAround(fs: Fixture[], margin = 2): Area | null {
  const b = bounds(fs);
  if (!b) return null;
  return {
    x: round((b[0] + b[2]) / 2),
    y: round((b[1] + b[3]) / 2),
    w: round(Math.max(b[2] - b[0], 1) + margin * 2),
    h: round(Math.max(b[3] - b[1], 1) + margin * 2),
    rotation: 0,
  };
}

/** Corners of an area in drawing order: top-left, top-right, bottom-right, bottom-left. */
export function areaCorners(a: Area): Pt[] {
  const c: Pt = [a.x, a.y];
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => rotatePt([a.x + (sx * a.w) / 2, a.y + (sy * a.h) / 2], c, a.rotation));
}

/** Is the stage point inside the area? */
export function inArea(a: Area, p: Pt): boolean {
  const [lx, ly] = rotatePt(p, [a.x, a.y], -a.rotation);
  return Math.abs(lx - a.x) <= a.w / 2 && Math.abs(ly - a.y) <= a.h / 2;
}

/**
 * Drag corner `i` (see areaCorners) of `a` to `p`, keeping the opposite corner still.
 * With `uniform`, the aspect ratio stays.
 */
export function dragCorner(a: Area, i: number, p: Pt, uniform: boolean): Area {
  const opp = areaCorners(a)[(i + 2) % 4];
  // Work in the area's own (unrotated) frame around the opposite corner.
  const [lx, ly] = rotatePt(p, opp, -a.rotation);
  let w = Math.abs(lx - opp[0]);
  let h = Math.abs(ly - opp[1]);
  if (uniform) {
    const k = Math.max(w / a.w, h / a.h);
    [w, h] = [a.w * k, a.h * k];
  }
  w = Math.max(w, 1);
  h = Math.max(h, 1);
  const sx = lx >= opp[0] ? 1 : -1;
  const sy = ly >= opp[1] ? 1 : -1;
  const c = rotatePt([opp[0] + (sx * w) / 2, opp[1] + (sy * h) / 2], opp, a.rotation);
  return { ...a, x: round(c[0]), y: round(c[1]), w: round(w), h: round(h) };
}
