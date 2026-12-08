// Pure edits on a draft project. The engine validates again on Save.
import { pixelPositions } from "./geometry";
import type { ColorOrder, Fixture, Node, Project, Shape } from "./types";

export const PIXELS_PER_UNIVERSE = 170;
export const DEFAULT_LEDS_PER_M = 120;

const uniqueId = (prefix: string, taken: string[]) => {
  for (let i = 1; ; i++) if (!taken.includes(`${prefix}${i}`)) return `${prefix}${i}`;
};

export function addNode(p: Project, n: Omit<Node, "id">): Project {
  const id = uniqueId("node", p.nodes.map((x) => x.id));
  return { ...p, nodes: [...p.nodes, { ...n, id }] };
}

export function updateNode(p: Project, id: string, change: Partial<Omit<Node, "id">>): Project {
  return { ...p, nodes: p.nodes.map((n) => (n.id === id ? { ...n, ...change } : n)) };
}

/** Removes the node and every strip patched to it. */
export function removeNode(p: Project, id: string): Project {
  return { ...p, nodes: p.nodes.filter((n) => n.id !== id), fixtures: p.fixtures.filter((f) => f.patch.node !== id) };
}

export function stripsOn(p: Project, node: string, output: number): Fixture[] {
  return p.fixtures
    .filter((f) => f.patch.node === node && f.patch.output === output)
    .sort((a, b) => (a.patch.start_pixel ?? 0) - (b.patch.start_pixel ?? 0));
}

/** First free pixel after the last strip on an output. */
export function nextStartPixel(p: Project, node: string, output: number): number {
  return stripsOn(p, node, output).reduce((m, f) => Math.max(m, (f.patch.start_pixel ?? 0) + f.pixel_count), 0);
}

export function outputCapacity(n: Node): number {
  return n.universes_per_output * PIXELS_PER_UNIVERSE;
}

/** Universes carried by an output, as the LightNode numbers them. */
export function outputUniverses(n: Node, output: number): number[] {
  const first = n.first_universe + (output - 1) * n.universes_per_output;
  return Array.from({ length: n.universes_per_output }, (_, i) => first + i);
}

export function pixelsForLength(cm: number, ledsPerM: number): number {
  return Math.max(1, Math.round((cm / 100) * ledsPerM));
}

export function polylineLength(points: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++)
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return len;
}

/** Top-left corner of a free spot below everything already on the stage. */
export function freeSpot(p: Project): [number, number] {
  const ys = p.fixtures.flatMap((f) => pixelPositions(f).map((q) => q[1]));
  return [20, ys.length === 0 ? 20 : Math.ceil((Math.max(...ys) + 20) / 5) * 5];
}

/** A free spot for a new horizontal strip: below everything already on the stage. */
export function freeRow(p: Project, lengthCm: number): [number, number][] {
  const [x, y] = freeSpot(p);
  return [
    [x, y],
    [x + lengthCm, y],
  ];
}

export function addFixture(
  p: Project,
  f: {
    name?: string;
    node: string;
    output: number;
    pixel_count: number;
    points: [number, number][];
    shape?: Shape;
    color_order?: ColorOrder;
    led_type?: string;
  },
): { project: Project; id: string } {
  const id = uniqueId("strip", p.fixtures.map((x) => x.id));
  const start = nextStartPixel(p, f.node, f.output);
  const kind = f.shape?.kind === "matrix" ? "matrix" : f.shape?.kind === "ring" ? "ring" : "strip";
  const name = f.name || `Out ${f.output} ${kind} ${stripsOn(p, f.node, f.output).length + 1}`;
  const fixture: Fixture = {
    id,
    name,
    points: f.points,
    pixel_count: f.pixel_count,
    patch: { node: f.node, output: f.output, start_pixel: start },
    shape: f.shape ?? { kind: "polyline" },
    color_order: f.color_order ?? "RGB",
    ...(f.led_type ? { led_type: f.led_type } : {}),
  };
  return { project: fitStage({ ...p, fixtures: [...p.fixtures, fixture] }), id };
}

export function updateFixture(p: Project, id: string, change: Partial<Omit<Fixture, "id">>): Project {
  return fitStage({ ...p, fixtures: p.fixtures.map((f) => (f.id === id ? { ...f, ...change } : f)) });
}

export function updatePatch(p: Project, id: string, change: Partial<Fixture["patch"]>): Project {
  return { ...p, fixtures: p.fixtures.map((f) => (f.id === id ? { ...f, patch: { ...f.patch, ...change } } : f)) };
}

export function removeFixture(p: Project, id: string): Project {
  return { ...p, fixtures: p.fixtures.filter((f) => f.id !== id) };
}

export function updateShape(p: Project, id: string, shape: Shape): Project {
  const f = p.fixtures.find((x) => x.id === id)!;
  const pixel_count = shape.kind === "matrix" ? shape.cols * shape.rows : f.pixel_count;
  return updateFixture(p, id, { shape, pixel_count });
}

export function moveFixture(p: Project, id: string, dx: number, dy: number): Project {
  return updateFixture(p, id, {
    points: p.fixtures.find((f) => f.id === id)!.points.map(([x, y]) => [x + dx, y + dy] as [number, number]),
  });
}

/** Pixel 0 at the other end (strip), or the other way round (ring). */
export function reverseFixture(p: Project, id: string): Project {
  const f = p.fixtures.find((x) => x.id === id)!;
  if (f.shape?.kind === "ring") return updateFixture(p, id, { shape: { ...f.shape, clockwise: !f.shape.clockwise } });
  return updateFixture(p, id, { points: [...f.points].reverse() });
}

/** Grow the stage so every strip fits, with a margin. Never shrinks. */
export function fitStage(p: Project): Project {
  const pts = p.fixtures.flatMap((f) => [...f.points.slice(0, 1), ...pixelPositions(f)]);
  const w = Math.max(p.stage.width, ...pts.map((q) => q[0] + 20));
  const h = Math.max(p.stage.height, ...pts.map((q) => q[1] + 20));
  return w === p.stage.width && h === p.stage.height ? p : { ...p, stage: { width: w, height: h } };
}
