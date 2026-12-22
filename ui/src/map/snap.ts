// Snapping while dragging on the map: a dragged box lines up with the space around it and with its
// neighbours. All pure, in stage centimetres.
import type { Pt } from "../geometry";
import { areaCorners, dragCorner } from "../transform";
import type { Area } from "../types";

/** x0, y0, x1, y1 */
export type Box = [number, number, number, number];

/** Something a dragged box can line up with. */
export interface SnapTarget {
  box: Box;
  /** Edges also snap to its centre lines, so a box can fill exactly half of it (for spaces). */
  centre?: boolean;
  /** Only when the gap between the two boxes is at most this (cm), so far-away things don't pull. */
  reach?: number;
}

/** A line to draw where two boxes line up: x = `at` (axis 0) or y = `at` (axis 1), between `from` and `to`. */
export interface Guide {
  axis: 0 | 1;
  at: number;
  from: number;
  to: number;
}

export interface Snapped {
  /** The movement to apply. */
  d: Pt;
  guides: Guide[];
}

const EPS = 0.02; // areas are kept to 0.01 cm

export function boxAround(pts: Pt[]): Box | null {
  if (pts.length === 0) return null;
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return b;
}

/** The upright box around a (maybe rotated) area. */
export function areaBox(a: Area): Box {
  return boxAround(areaCorners(a))!;
}

const shifted = (b: Box, d: Pt): Box => [b[0] + d[0], b[1] + d[1], b[2] + d[0], b[3] + d[1]];
const middle = (b: Box, axis: 0 | 1) => (b[axis] + b[axis + 2]) / 2;

function inReach(b: Box, t: SnapTarget): boolean {
  if (t.reach === undefined) return true;
  const gap = (axis: 0 | 1) => Math.max(0, t.box[axis] - b[axis + 2], b[axis] - t.box[axis + 2]);
  return Math.hypot(gap(0), gap(1)) <= t.reach;
}

/** Every pair [line of the box, line of the target] that may line up: edge to edge, middle to middle. */
function pairs(b: Box, t: SnapTarget, axis: 0 | 1): [number, number][] {
  const out: [number, number][] = [];
  const isPoint = b[axis] === b[axis + 2];
  for (const edge of isPoint ? [b[axis]] : [b[axis], b[axis + 2]]) {
    out.push([edge, t.box[axis]], [edge, t.box[axis + 2]]);
    if (t.centre) out.push([edge, middle(t.box, axis)]);
  }
  if (!isPoint) out.push([middle(b, axis), middle(t.box, axis)]);
  return out;
}

/** How far to push the box so it lines up on one axis, or null when nothing is within `tol`. */
function pull(b: Box, targets: SnapTarget[], tol: number, axis: 0 | 1): number | null {
  let best: number | null = null;
  for (const t of targets) {
    if (!inReach(b, t)) continue;
    for (const [from, to] of pairs(b, t, axis)) {
      const d = to - from;
      if (Math.abs(d) <= tol && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
  }
  return best;
}

/** The lines where the box touches or lines up with a target, one per position. */
export function guidesFor(b: Box, targets: SnapTarget[]): Guide[] {
  const out: Guide[] = [];
  for (const axis of [0, 1] as const) {
    const across = axis === 0 ? 1 : 0;
    for (const t of targets) {
      if (!inReach(b, t)) continue;
      for (const [from, at] of pairs(b, t, axis)) {
        if (Math.abs(at - from) > EPS) continue;
        const [lo, hi] = [Math.min(b[across], t.box[across]), Math.max(b[across + 2], t.box[across + 2])];
        const same = out.find((g) => g.axis === axis && Math.abs(g.at - at) <= EPS);
        if (same) [same.from, same.to] = [Math.min(same.from, lo), Math.max(same.to, hi)];
        else out.push({ axis, at, from: lo, to: hi });
      }
    }
  }
  return out;
}

/**
 * Move `box` by about `d`. Each axis lines up with the nearest target within `tol`; an axis with
 * nothing near moves in whole steps of `grid`.
 */
export function snapMove(box: Box, d: Pt, targets: SnapTarget[], tol: number, grid: number): Snapped {
  const raw = shifted(box, d);
  const axis = (i: 0 | 1) => {
    const p = pull(raw, targets, tol, i);
    return p === null ? Math.round(d[i] / grid) * grid : d[i] + p;
  };
  const out: Pt = [axis(0), axis(1)];
  return { d: out, guides: guidesFor(shifted(box, out), targets) };
}

/** A point pulled onto the nearest target lines; an axis with nothing near stays as it is. */
export function snapPoint(p: Pt, targets: SnapTarget[], tol: number): { p: Pt; pulled: [boolean, boolean]; guides: Guide[] } {
  const at = (q: Pt): Box => [q[0], q[1], q[0], q[1]];
  const [dx, dy] = [pull(at(p), targets, tol, 0), pull(at(p), targets, tol, 1)];
  const q: Pt = [p[0] + (dx ?? 0), p[1] + (dy ?? 0)];
  return { p: q, pulled: [dx !== null, dy !== null], guides: guidesFor(at(q), targets) };
}

/** Drag corner `i` of an area to `p` like dragCorner, with the corner snapping to the targets. */
export function snapCorner(a: Area, i: number, p: Pt, uniform: boolean, targets: SnapTarget[], tol: number): { area: Area; guides: Guide[] } {
  if (!uniform) {
    const s = snapPoint(p, targets, tol);
    return { area: dragCorner(a, i, s.p, false), guides: s.guides };
  }
  // With the shape kept, the corner runs along the diagonal: only the nearest line can be met.
  const free = dragCorner(a, i, p, true);
  const opp = areaCorners(a)[(i + 2) % 4];
  const q: Pt = [2 * free.x - opp[0], 2 * free.y - opp[1]];
  const s = snapPoint(q, targets, tol);
  let k: number | null = null;
  for (const axis of [0, 1] as const) {
    const run = q[axis] - opp[axis];
    if (!s.pulled[axis] || Math.abs(run) < 1) continue;
    const c = (s.p[axis] - opp[axis]) / run;
    if (c > 0 && (k === null || Math.abs(c - 1) < Math.abs(k - 1))) k = c;
  }
  // A nearly flat diagonal would need a big jump to reach the line; leave that one alone.
  if (k === null || Math.hypot(q[0] - opp[0], q[1] - opp[1]) * Math.abs(k - 1) > tol * 2) return { area: free, guides: [] };
  const end: Pt = [opp[0] + (q[0] - opp[0]) * k, opp[1] + (q[1] - opp[1]) * k];
  return { area: dragCorner(a, i, end, true), guides: guidesFor([end[0], end[1], end[0], end[1]], targets) };
}

/** Move that puts one of `ends` exactly on one of `others`, if any pair is within `tol` after moving by `d`. */
export function snapEnds(ends: Pt[], d: Pt, others: Pt[], tol: number): Pt | null {
  let best: Pt | null = null;
  let bestD = tol;
  for (const e of ends)
    for (const o of others) {
      const dist = Math.hypot(e[0] + d[0] - o[0], e[1] + d[1] - o[1]);
      if (dist < bestD) [best, bestD] = [[o[0] - e[0], o[1] - e[1]], dist];
    }
  return best;
}
