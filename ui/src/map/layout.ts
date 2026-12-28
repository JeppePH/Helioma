// Bulk edits for mapping at scale: zones, align and distribute, arrays, auto-patch, the patch
// report with conflicts, and layout import/export (JSON and CSV). All pure.
import { addFixture, fitStage, outputCapacity, PIXELS_PER_UNIVERSE, polylineLength } from "../edit";
import type { Pt } from "../geometry";
import { bounds, rotateFixture } from "../transform";
import type { ColorOrder, Fixture, Node, Project, Zone } from "../types";

export const ZONE_COLORS = ["#5aa0ff", "#f5b041", "#3ecf6e", "#e86bd8", "#ff6b6b", "#4fd1c5", "#b28dff", "#d4e157", "#ff9f68", "#90a4ae"];

const uniqueId = (prefix: string, taken: Set<string>) => {
  for (let i = 1; ; i++) if (!taken.has(`${prefix}${i}`)) return `${prefix}${i}`;
};

const byId = (p: Project, ids: string[]) => {
  const set = new Set(ids);
  return p.fixtures.filter((f) => set.has(f.id));
};

const mapFixtures = (p: Project, ids: string[], fn: (f: Fixture) => Fixture): Project => {
  const set = new Set(ids);
  return fitStage({
    ...p,
    fixtures: p.fixtures.map((f) => (set.has(f.id) ? fn(f) : f)),
  });
};

const shift = (f: Fixture, dx: number, dy: number): Fixture =>
  dx === 0 && dy === 0
    ? f
    : {
        ...f,
        points: f.points.map(([x, y]) => [round(x + dx), round(y + dy)] as Pt),
      };

const round = (v: number) => Math.round(v * 100) / 100;

// ---------- Zones ----------

export function zonesOf(p: Project): Zone[] {
  return p.zones ?? [];
}

export function addZone(p: Project, name?: string): { project: Project; id: string } {
  const zones = zonesOf(p);
  const id = uniqueId("zone", new Set(zones.map((z) => z.id)));
  const zone: Zone = {
    id,
    name: name || `Zone ${zones.length + 1}`,
    color: ZONE_COLORS[zones.length % ZONE_COLORS.length],
  };
  return { project: { ...p, zones: [...zones, zone] }, id };
}

/** A new zone holding `ids` (none: an empty zone), tied to `space` when one is picked. */
export function zoneFrom(p: Project, ids: string[], space: string | null): { project: Project; id: string } {
  const r = addZone(p);
  const project = space ? updateZone(r.project, r.id, { space }) : r.project;
  return { project: ids.length > 0 ? setZone(project, ids, r.id) : project, id: r.id };
}

export function updateZone(p: Project, id: string, change: Partial<Omit<Zone, "id">>): Project {
  return {
    ...p,
    zones: zonesOf(p).map((z) => (z.id === id ? { ...z, ...change } : z)),
  };
}

/** Zones lie on top of each other in list order, the first on top. Move one a step up. */
export function raiseZone(p: Project, id: string, above: string): Project {
  const zones = zonesOf(p).filter((z) => z.id !== id);
  const zone = zonesOf(p).find((z) => z.id === id);
  const at = zones.findIndex((z) => z.id === above);
  if (!zone || at < 0) return p;
  return { ...p, zones: [...zones.slice(0, at), zone, ...zones.slice(at)] };
}

/** What a zone's light covers: its strips (null), or an area. A new area starts around the zone's
 * strips, or in the middle of `frame` (x0, y0, x1, y1). */
export function setZoneCover(p: Project, id: string, cover: "box" | "ellipse" | null, frame: [number, number, number, number]): Project {
  return {
    ...p,
    zones: zonesOf(p).map((z) => {
      if (z.id !== id) return z;
      const { area: old, ...rest } = z;
      if (cover === null) return rest;
      let area = old;
      if (!area) {
        const b = bounds(p.fixtures.filter((f) => f.zone === id));
        const [x0, y0, x1, y1] = frame;
        area = b
          ? { x: round((b[0] + b[2]) / 2), y: round((b[1] + b[3]) / 2), w: round(b[2] - b[0] + 20), h: round(b[3] - b[1] + 20), rotation: 0 }
          : { x: round((x0 + x1) / 2), y: round((y0 + y1) / 2), w: round((x1 - x0) / 3), h: round((y1 - y0) / 3), rotation: 0 };
      }
      return { ...rest, area: { ...area, round: cover === "ellipse" } };
    }),
  };
}

/** Removes the zone; its fixtures stay, without a zone. Layers that targeted it stop matching. */
export function removeZone(p: Project, id: string): Project {
  return {
    ...p,
    zones: zonesOf(p).filter((z) => z.id !== id),
    fixtures: p.fixtures.map((f) => (f.zone === id ? withoutZone(f) : f)),
  };
}

const withoutZone = (f: Fixture): Fixture => {
  const { zone: _drop, ...rest } = f;
  void _drop;
  return rest;
};

/** Put fixtures in a zone (null: no zone). A fixture is only ever in one zone. */
export function setZone(p: Project, ids: string[], zone: string | null): Project {
  const set = new Set(ids);
  return {
    ...p,
    fixtures: p.fixtures.map((f) => (set.has(f.id) ? (zone ? { ...f, zone } : withoutZone(f)) : f)),
  };
}

// ---------- Move, align, distribute ----------

export function moveMany(p: Project, ids: string[], dx: number, dy: number): Project {
  return mapFixtures(p, ids, (f) => shift(f, dx, dy));
}

export function removeMany(p: Project, ids: string[]): Project {
  const set = new Set(ids);
  return { ...p, fixtures: p.fixtures.filter((f) => !set.has(f.id)) };
}

/** Turn the group around its common centre. */
export function rotateMany(p: Project, ids: string[], deg: number): Project {
  const b = bounds(byId(p, ids));
  if (!b) return p;
  const c: Pt = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  return mapFixtures(p, ids, (f) => rotateFixture(f, deg, c));
}

/** Pixel 0 at the other end, for every strip in the group. */
export function reverseMany(p: Project, ids: string[]): Project {
  return mapFixtures(p, ids, (f) => {
    const kind = f.shape?.kind ?? "polyline";
    if (kind === "ring" && f.shape?.kind === "ring") return { ...f, shape: { ...f.shape, clockwise: !f.shape.clockwise } };
    if (kind === "polyline") return { ...f, points: [...f.points].reverse() };
    return f;
  });
}

export type Edge = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";

export function align(p: Project, ids: string[], edge: Edge): Project {
  const fs = byId(p, ids);
  const all = bounds(fs);
  if (!all || fs.length < 2) return p;
  const target = {
    left: all[0],
    right: all[2],
    hcenter: (all[0] + all[2]) / 2,
    top: all[1],
    bottom: all[3],
    vcenter: (all[1] + all[3]) / 2,
  }[edge];
  return mapFixtures(p, ids, (f) => {
    const b = bounds([f]);
    if (!b) return f;
    const at = {
      left: b[0],
      right: b[2],
      hcenter: (b[0] + b[2]) / 2,
      top: b[1],
      bottom: b[3],
      vcenter: (b[1] + b[3]) / 2,
    }[edge];
    const horizontal = edge === "left" || edge === "right" || edge === "hcenter";
    return horizontal ? shift(f, round(target - at), 0) : shift(f, 0, round(target - at));
  });
}

/**
 * Spread the group along an axis. Without `gap`, centres are spaced evenly between the first and
 * the last; with `gap` (cm), fixtures are stacked edge to edge with that gap, from the first one.
 */
export function distribute(p: Project, ids: string[], axis: "x" | "y", gap?: number): Project {
  const fs = byId(p, ids)
    .map((f) => ({ f, b: bounds([f])! }))
    .filter((x) => x.b);
  if (fs.length < 2) return p;
  const [lo, hi] = axis === "x" ? [0, 2] : [1, 3];
  const mid = (b: number[]) => (b[lo] + b[hi]) / 2;
  fs.sort((a, b) => mid(a.b) - mid(b.b));
  const moves = new Map<string, number>();
  if (gap === undefined) {
    const first = mid(fs[0].b);
    const step = (mid(fs[fs.length - 1].b) - first) / (fs.length - 1);
    fs.forEach((x, i) => moves.set(x.f.id, first + step * i - mid(x.b)));
  } else {
    let edge = fs[0].b[hi];
    fs.forEach((x, i) => {
      if (i === 0) return;
      const d = edge + gap - x.b[lo];
      moves.set(x.f.id, d);
      edge = x.b[hi] + d;
    });
  }
  return mapFixtures(p, ids, (f) => {
    const d = round(moves.get(f.id) ?? 0);
    return axis === "x" ? shift(f, d, 0) : shift(f, 0, d);
  });
}

// ---------- Copies and new rows ----------

/**
 * `count` copies of the group, each `dx`, `dy` further on. Copies keep the zone and go onto the
 * same output after what is there; use auto-patch to spread them out.
 */
export function arrayCopies(p: Project, ids: string[], count: number, dx: number, dy: number): { project: Project; ids: string[] } {
  const fs = byId(p, ids);
  let project = p;
  const made: string[] = [];
  for (let k = 1; k <= count; k++) {
    for (const f of fs) {
      const r = addFixture(project, {
        name: copyName(f.name, project),
        node: f.patch.node,
        output: f.patch.output,
        pixel_count: f.pixel_count,
        points: f.points.map(([x, y]) => [round(x + dx * k), round(y + dy * k)] as Pt),
        shape: f.shape,
        color_order: f.color_order,
        led_type: f.led_type,
      });
      project = f.zone ? setZone(r.project, [r.id], f.zone) : r.project;
      made.push(r.id);
    }
  }
  return { project, ids: made };
}

/** "Wall 3" -> the next free number in the series ("Wall 41"); other names get " 2", " 3"... */
function copyName(name: string, p: Project): string {
  const m = /^(.*?)(\d+)$/.exec(name);
  const prefix = m ? m[1] : `${name} `;
  let max = m ? 0 : 1;
  for (const f of p.fixtures) {
    if (!f.name.startsWith(prefix)) continue;
    const rest = f.name.slice(prefix.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return `${prefix}${max + 1}`;
}

export interface StripRow {
  count: number;
  lengthCm: number;
  ledsPerM: number;
  /** Direction of each strip. */
  direction: "horizontal" | "vertical";
  /** Distance between neighbouring strips (cm), across their direction. */
  spacingCm: number;
  start: Pt;
  name: string;
  zone?: string;
  ledType?: string;
  colorOrder?: ColorOrder;
  /** Every other strip runs back (data in at alternate ends). */
  snake: boolean;
}

/** Add a row of parallel strips; returns their ids in order. They are patched by `autoPatch` after. */
export function addStripRow(p: Project, row: StripRow, node: string, output: number): { project: Project; ids: string[] } {
  let project = p;
  const ids: string[] = [];
  const pixels = Math.max(1, Math.round((row.lengthCm / 100) * row.ledsPerM));
  for (let i = 0; i < row.count; i++) {
    const across = i * row.spacingCm;
    const [x, y] = row.start;
    let pts: Pt[] =
      row.direction === "horizontal"
        ? [
            [x, y + across],
            [x + row.lengthCm, y + across],
          ]
        : [
            [x + across, y],
            [x + across, y + row.lengthCm],
          ];
    if (row.snake && i % 2 === 1) pts = [pts[1], pts[0]];
    const r = addFixture(project, {
      name: `${row.name} ${i + 1}`,
      node,
      output,
      pixel_count: pixels,
      points: pts,
      color_order: row.colorOrder,
      led_type: row.ledType,
    });
    project = row.zone ? setZone(r.project, [r.id], row.zone) : r.project;
    ids.push(r.id);
  }
  return { project, ids };
}

// ---------- Auto-patch ----------

export type Order = "selection" | "left-right" | "top-bottom" | "name";

export function sortFixtures(fs: Fixture[], order: Order): Fixture[] {
  if (order === "selection") return fs;
  if (order === "name") return [...fs].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const key = (f: Fixture) => {
    const b = bounds([f]);
    return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0, 0];
  };
  const [i, j] = order === "left-right" ? [0, 1] : [1, 0];
  return [...fs].sort((a, b) => key(a)[i] - key(b)[i] || key(a)[j] - key(b)[j]);
}

export interface AutoPatch {
  /** Nodes to fill, in order. */
  nodes: string[];
  /** Output to start on (on the first node). */
  startOutput: number;
  /** Fill each output before moving on, or give each fixture its own output. */
  mode: "fill" | "one-per-output";
  order: Order;
}

/**
 * Patch fixtures one after another onto outputs: each goes after what is already on the output
 * (from fixtures not being patched), and moves to the next output when it would not fit, then to
 * the next node. Returns how many could not be placed (out of outputs).
 */
export function autoPatch(p: Project, ids: string[], o: AutoPatch): { project: Project; placed: number; left: number } {
  const set = new Set(ids);
  const ordered = sortFixtures(
    ids.map((id) => p.fixtures.find((f) => f.id === id)).filter((f): f is Fixture => !!f),
    o.order,
  );
  const nodes = o.nodes.map((id) => p.nodes.find((n) => n.id === id)).filter((n): n is Node => !!n);
  const others = p.fixtures.filter((f) => !set.has(f.id));
  const usedBy = (node: string, output: number) =>
    others.filter((f) => f.patch.node === node && f.patch.output === output).reduce((m, f) => Math.max(m, (f.patch.start_pixel ?? 0) + f.pixel_count), 0);

  const patch = new Map<string, Fixture["patch"]>();
  let ni = 0;
  let out = Math.min(8, Math.max(1, o.startOutput));
  let pixel = nodes[0] ? usedBy(nodes[0].id, out) : 0;
  const advance = () => {
    out++;
    if (out > 8) {
      ni++;
      out = 1;
    }
    pixel = nodes[ni] ? usedBy(nodes[ni].id, out) : 0;
  };
  let placed = 0;
  for (const f of ordered) {
    if (!nodes[ni]) break;
    if (o.mode === "one-per-output" && placed > 0) advance();
    // Move on until it fits (a fixture longer than a whole output goes on an empty one).
    for (let guard = 0; nodes[ni] && guard < 8 * nodes.length + 1; guard++) {
      const cap = outputCapacity(nodes[ni]);
      if (pixel + f.pixel_count <= cap || (pixel === 0 && f.pixel_count > cap)) break;
      advance();
    }
    if (!nodes[ni]) break;
    patch.set(f.id, { node: nodes[ni].id, output: out, start_pixel: pixel });
    pixel += f.pixel_count;
    placed++;
  }
  return {
    project: {
      ...p,
      fixtures: p.fixtures.map((f) => (patch.has(f.id) ? { ...f, patch: patch.get(f.id)! } : f)),
    },
    placed,
    left: ordered.length - placed,
  };
}

// ---------- Patch report ----------

export interface PatchEntry {
  f: Fixture;
  start: number;
  end: number; // exclusive
  universes: [number, number];
  problems: string[];
}

export interface OutputReport {
  node: Node;
  output: number;
  universes: number[];
  capacity: number;
  used: number;
  entries: PatchEntry[];
}

export interface PatchReport {
  outputs: OutputReport[];
  /** Fixtures whose node is not in the project. */
  orphans: Fixture[];
  problems: { fixture?: string; text: string }[];
  pixels: number;
  universes: number;
  noZone: number;
}

export function patchReport(p: Project): PatchReport {
  const problems: PatchReport["problems"] = [];
  const outputs: OutputReport[] = [];
  let universes = 0;
  for (const n of p.nodes) {
    for (let o = 1; o <= 8; o++) {
      const fs = p.fixtures
        .filter((f) => f.patch.node === n.id && f.patch.output === o)
        .sort((a, b) => (a.patch.start_pixel ?? 0) - (b.patch.start_pixel ?? 0));
      if (fs.length === 0) continue;
      const capacity = outputCapacity(n);
      const first = n.first_universe + (o - 1) * n.universes_per_output;
      const entries: PatchEntry[] = fs.map((f) => {
        const start = f.patch.start_pixel ?? 0;
        const end = start + f.pixel_count;
        return {
          f,
          start,
          end,
          universes: [first + Math.floor(start / PIXELS_PER_UNIVERSE), first + Math.floor((end - 1) / PIXELS_PER_UNIVERSE)],
          problems: [],
        };
      });
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.end > capacity) {
          e.problems.push(`runs ${e.end - capacity} px past the end of the output (${capacity} px)`);
        }
        for (let j = i + 1; j < entries.length; j++) {
          const g = entries[j];
          if (g.start < e.end && e.start < g.end) {
            const text = `overlaps ${g.f.name} (pixels ${Math.max(e.start, g.start)}-${Math.min(e.end, g.end) - 1})`;
            e.problems.push(text);
            g.problems.push(`overlaps ${e.f.name}`);
          }
        }
        for (const t of e.problems) problems.push({ fixture: e.f.id, text: `${e.f.name}: ${t}` });
      }
      const used = Math.max(...entries.map((e) => e.end));
      universes += Math.min(n.universes_per_output, Math.ceil(Math.min(used, capacity) / PIXELS_PER_UNIVERSE));
      outputs.push({
        node: n,
        output: o,
        universes: Array.from({ length: n.universes_per_output }, (_, i) => first + i),
        capacity,
        used,
        entries,
      });
    }
  }
  const orphans = p.fixtures.filter((f) => !p.nodes.some((n) => n.id === f.patch.node));
  for (const f of orphans)
    problems.push({
      fixture: f.id,
      text: `${f.name}: its node is not in the project`,
    });
  // The same IP twice would send two sets of data to one node.
  const ips = new Map<string, string>();
  for (const n of p.nodes) {
    if (ips.has(n.ip))
      problems.push({
        text: `${n.name} and ${ips.get(n.ip)} have the same IP ${n.ip}`,
      });
    ips.set(n.ip, n.name);
  }
  return {
    outputs,
    orphans,
    problems,
    pixels: p.fixtures.reduce((s, f) => s + f.pixel_count, 0),
    universes,
    noZone: p.fixtures.filter((f) => !f.zone).length,
  };
}

// ---------- Import and export ----------

export interface LayoutFile {
  helioma_layout: 1;
  stage: Project["stage"];
  nodes: Node[];
  zones: Zone[];
  fixtures: Fixture[];
}

export function exportLayout(p: Project): string {
  const file: LayoutFile = {
    helioma_layout: 1,
    stage: p.stage,
    nodes: p.nodes,
    zones: zonesOf(p),
    fixtures: p.fixtures,
  };
  return JSON.stringify(file, null, 2);
}

/** Replace nodes, zones and fixtures with a layout file's (or a whole project file's). Scenes and modes stay. */
export function importLayout(p: Project, text: string): Project {
  const v = JSON.parse(text) as Partial<LayoutFile> & Partial<Project>;
  if (!Array.isArray(v.fixtures) || !Array.isArray(v.nodes)) throw new Error("not a Helioma layout or project file (no nodes and fixtures)");
  for (const f of v.fixtures) {
    if (typeof f.id !== "string" || !Array.isArray(f.points) || typeof f.pixel_count !== "number" || !f.patch)
      throw new Error(`fixture ${JSON.stringify(f).slice(0, 60)} is incomplete`);
  }
  return fitStage({
    ...p,
    stage: v.stage ?? p.stage,
    nodes: v.nodes,
    zones: v.zones ?? [],
    fixtures: v.fixtures,
  });
}

export const CSV_COLUMNS = ["name", "zone", "node", "output", "start_pixel", "pixels", "shape", "points", "length_m", "led_type", "color_order"] as const;

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row per fixture. Points are "x y; x y" in cm. Opens in any spreadsheet. */
export function exportCsv(p: Project): string {
  const zone = new Map(zonesOf(p).map((z) => [z.id, z.name]));
  const node = new Map(p.nodes.map((n) => [n.id, n.name]));
  const rows = p.fixtures.map((f) =>
    [
      f.name,
      f.zone ? (zone.get(f.zone) ?? "") : "",
      node.get(f.patch.node) ?? f.patch.node,
      f.patch.output,
      f.patch.start_pixel ?? 0,
      f.pixel_count,
      f.shape?.kind ?? "polyline",
      f.points.map(([x, y]) => `${round(x)} ${round(y)}`).join("; "),
      (f.shape?.kind ?? "polyline") === "polyline" ? round(polylineLength(f.points) / 100) : "",
      f.led_type ?? "",
      f.color_order ?? "RGB",
    ]
      .map(csvCell)
      .join(","),
  );
  return [CSV_COLUMNS.join(","), ...rows].join("\n") + "\n";
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const sep = text.split("\n")[0].includes(";") && !text.split("\n")[0].includes(",") ? ";" : ",";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

export interface CsvResult {
  project: Project;
  added: number;
  updated: number;
  errors: string[];
}

/**
 * Update fixtures by name from a CSV (same columns as the export; only `name` is required).
 * Unknown names become new strips (they need `points` and `pixels`). Zones are made by name;
 * nodes are found by name or IP.
 */
export function importCsv(p: Project, text: string): CsvResult {
  const rows = parseCsv(text);
  if (rows.length === 0) return { project: p, added: 0, updated: 0, errors: ["the file is empty"] };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => head.indexOf(name);
  if (col("name") < 0) return { project: p, added: 0, updated: 0, errors: ["no 'name' column"] };
  let project = p;
  let added = 0;
  let updated = 0;
  const errors: string[] = [];
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (name: string) => {
      const c = col(name);
      return c >= 0 ? (r[c] ?? "").trim() : "";
    };
    const name = get("name");
    if (!name) return;
    const change: Partial<Fixture> = {};
    const patch: Partial<Fixture["patch"]> = {};
    const nodeText = get("node");
    if (nodeText) {
      const n = project.nodes.find((x) => x.name === nodeText || x.ip === nodeText || x.id === nodeText);
      if (!n) {
        errors.push(`line ${line}: no node '${nodeText}'`);
        return;
      }
      patch.node = n.id;
    }
    const num = (s: string) => (s === "" ? undefined : Number(s.replace(",", ".")));
    const output = num(get("output"));
    if (output !== undefined) {
      if (!Number.isInteger(output) || output < 1 || output > 8) {
        errors.push(`line ${line}: output must be 1 to 8`);
        return;
      }
      patch.output = output;
    }
    const start = num(get("start_pixel"));
    if (start !== undefined && Number.isFinite(start)) patch.start_pixel = Math.max(0, Math.round(start));
    const pixels = num(get("pixels"));
    if (pixels !== undefined) {
      if (!Number.isFinite(pixels) || pixels < 1) {
        errors.push(`line ${line}: pixels must be 1 or more`);
        return;
      }
      change.pixel_count = Math.round(pixels);
    }
    const ptsText = get("points");
    if (ptsText) {
      const pts = ptsText.split(";").map((s) => s.trim().split(/\s+/).map(Number));
      if (pts.some((q) => q.length !== 2 || q.some((v) => !Number.isFinite(v)))) {
        errors.push(`line ${line}: points must look like "0 0; 120 0"`);
        return;
      }
      change.points = pts as Pt[];
    }
    if (get("led_type")) change.led_type = get("led_type");
    const order = get("color_order").toUpperCase();
    if (order) {
      if (!["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"].includes(order)) {
        errors.push(`line ${line}: colour order '${order}' is not RGB, GRB, ...`);
        return;
      }
      change.color_order = order as ColorOrder;
    }
    const zoneName = get("zone");
    let zone: string | null | undefined = col("zone") >= 0 ? null : undefined;
    if (zoneName) {
      const z = zonesOf(project).find((x) => x.name === zoneName || x.id === zoneName);
      if (z) zone = z.id;
      else {
        const r2 = addZone(project, zoneName);
        project = r2.project;
        zone = r2.id;
      }
    }
    const existing = project.fixtures.find((f) => f.name === name);
    if (existing) {
      if (existing.shape?.kind === "matrix" && change.pixel_count !== undefined) delete change.pixel_count;
      project = {
        ...project,
        fixtures: project.fixtures.map((f) => (f.id === existing.id ? { ...f, ...change, patch: { ...f.patch, ...patch } } : f)),
      };
      if (zone !== undefined) project = setZone(project, [existing.id], zone);
      updated++;
    } else {
      const node = patch.node ?? project.nodes[0]?.id;
      if (!node || !change.points || change.points.length < 2 || !change.pixel_count) {
        errors.push(`line ${line}: new strip '${name}' needs node, points (two or more) and pixels`);
        return;
      }
      const r2 = addFixture(project, {
        name,
        node,
        output: patch.output ?? 1,
        pixel_count: change.pixel_count,
        points: change.points,
        color_order: change.color_order,
        led_type: change.led_type,
      });
      project = r2.project;
      if (patch.start_pixel !== undefined)
        project = {
          ...project,
          fixtures: project.fixtures.map((f) => (f.id === r2.id ? { ...f, patch: { ...f.patch, start_pixel: patch.start_pixel } } : f)),
        };
      if (zone) project = setZone(project, [r2.id], zone);
      added++;
    }
  });
  return { project: fitStage(project), added, updated, errors };
}
