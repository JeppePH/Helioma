// Palette colours that follow a signal: the same maths as color_at() in engine/src/generators.rs,
// and the edits the colour panel makes.
import { defaultInRange, fresh, KNOWN_SIGNALS, lightsValue, wrapOf } from "../signals";
import type { ColorFollow, ColorPoint, Generator, Rgb, SignalsView, Stop } from "../types";

/** The colour at `v`. Past the ends the end colours hold; with `wrap` the last goes on to the first. */
export function colorAtValue(points: ColorPoint[], v: number, wrap: number | null): Rgb | null {
  const since = (p: ColorPoint) => (wrap === null ? v - p.at : (((v - p.at) % wrap) + wrap) % wrap);
  const until = (p: ColorPoint) => (wrap ?? 0) - since(p);
  let prev: ColorPoint | undefined;
  let next: ColorPoint | undefined;
  for (const p of points) {
    if (since(p) >= 0 && (!prev || since(p) < since(prev))) prev = p;
    if (until(p) > 0 && (!next || until(p) < until(next))) next = p;
  }
  if (!prev || !next) return (prev ?? next)?.color ?? null;
  const [a, b] = [prev.color, next.color];
  const left = until(next);
  const gap = since(prev) + left;
  const fade = Math.min(next.fade ?? gap, gap);
  if (left >= fade) return a;
  const k = 1 - left / fade;
  return a.map((x, i) => x + (b[i] - x) * k) as Rgb;
}

/** Stops with the colours the lights show now. */
export function stopsNow(stops: Stop[], signals: SignalsView | null): Stop[] {
  return stops.map((s) => {
    const v = s.follow ? lightsValue(signals, s.follow.signal) : null;
    const color = s.follow && v !== null ? colorAtValue(s.follow.points, v, wrapOf(s.follow.signal)) : null;
    return color ? { ...s, color } : s;
  });
}

/** The colour stops of a generator with a palette. */
export function paletteOf(g: Generator): Stop[] {
  return g.kind === "gradient" ? g.stops : g.kind === "noise" || g.kind === "flames" || g.kind === "aurora" || g.kind === "particles" ? g.palette : [];
}

/** The values to start with for a signal; a sensor's from zero to about twice its value now. */
function startRange(signal: string, signals: SignalsView | null): [number, number] {
  const v = fresh(signals, signal);
  if (v !== null && v > 0 && !KNOWN_SIGNALS.some((k) => k.name === signal)) {
    const mag = 10 ** Math.floor(Math.log10(v * 2));
    return [0, Math.ceil((v * 2) / mag) * mag];
  }
  return defaultInRange(signal);
}

/** Let a colour follow `signal`. It starts as the same colour everywhere, so the lights don't change until a colour is picked. */
export function newColorFollow(signal: string, color: Rgb, signals: SignalsView | null): ColorFollow {
  if (signal === "time.hour") {
    return { signal, points: [{ at: Math.ceil(fresh(signals, signal) ?? 20) % 24, color, fade: 0.5 }] };
  }
  const [lo, hi] = startRange(signal, signals);
  return { signal, points: [{ at: lo, color }, { at: hi, color }] };
}

/** Another signal for the same colours, spread evenly over its usual range. */
export function changeSignal(f: ColorFollow, signal: string, signals: SignalsView | null): ColorFollow {
  if (signal === f.signal) return f;
  const [lo, hi] = startRange(signal, signals);
  const pts = sortPoints(f.points);
  // Round the whole circle, the end is the start again.
  const steps = wrapOf(signal) === hi - lo ? pts.length : Math.max(1, pts.length - 1);
  return {
    signal,
    points: pts.map((p, i) => ({ at: +(lo + ((hi - lo) * i) / steps).toFixed(2), color: p.color, ...(p.fade === 0 ? { fade: 0 } : {}) })),
  };
}

export function sortPoints(points: ColorPoint[]): ColorPoint[] {
  return [...points].sort((a, b) => a.at - b.at);
}

/** One more point after the last: two hours on for the time, else as far on as the last two are apart. */
export function addPoint(f: ColorFollow): ColorPoint[] {
  const wrap = wrapOf(f.signal);
  const pts = sortPoints(f.points);
  const last = pts[pts.length - 1];
  const gap = pts.length > 1 ? last.at - pts[pts.length - 2].at : 0;
  let at = last.at + (f.signal === "time.hour" ? 2 : wrap ? wrap / 8 : gap > 0 ? gap : 10);
  if (wrap) {
    at %= wrap;
    while (pts.some((p) => Math.abs(p.at - at) < 1e-6)) at = (at + wrap / 48) % wrap;
  }
  return sortPoints([...pts, { at: +at.toFixed(4), color: last.color }]);
}

/** The values the bar covers: the whole circle, or from the first point to the last. */
export function barRange(f: ColorFollow): [number, number] {
  const wrap = wrapOf(f.signal);
  if (wrap) return [0, wrap];
  const at = f.points.map((p) => p.at);
  const [lo, hi] = [Math.min(...at), Math.max(...at)];
  return hi > lo ? [lo, hi] : [lo - 1, hi + 1];
}
