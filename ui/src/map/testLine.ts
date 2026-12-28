// The test line: drawn on the map to light the LEDs under it on the real strips.
import type { Pt } from "../geometry";

export interface TestLine {
  a: Pt;
  b: Pt;
  /** How wide the line is, in cm. */
  width: number;
}

/** Distance from `p` to the line from `a` to `b`. */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** How many LEDs of how many strips are under the line. The engine picks them the same way (`TestLine` in output/mod.rs). */
export function underLine(line: TestLine, strips: { px: Pt[] }[]): { leds: number; strips: number } {
  const n = { leds: 0, strips: 0 };
  for (const { px } of strips) {
    const lit = px.filter((p) => distToSegment(p, line.a, line.b) <= line.width / 2).length;
    n.leds += lit;
    if (lit > 0) n.strips++;
  }
  return n;
}

/** Turn the end `p` so the line from `from` runs in 45° steps. */
export function straighten(from: Pt, p: Pt): Pt {
  const [dx, dy] = [p[0] - from[0], p[1] - from[1]];
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = dx * Math.cos(a) + dy * Math.sin(a);
  return [from[0] + Math.cos(a) * len, from[1] + Math.sin(a) * len];
}
