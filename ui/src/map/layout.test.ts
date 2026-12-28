import { describe, expect, it } from "vitest";
import { addNode } from "../edit";
import { bounds } from "../transform";
import type { Project } from "../types";
import {
  addStripRow,
  addZone,
  zoneFrom,
  align,
  arrayCopies,
  autoPatch,
  distribute,
  exportCsv,
  exportLayout,
  importCsv,
  importLayout,
  patchReport,
  raiseZone,
  removeZone,
  setZone,
  setZoneCover,
} from "./layout";

const empty: Project = {
  version: 1,
  name: "t",
  stage: { width: 500, height: 300 },
  fps: 40,
  nodes: [],
  fixtures: [],
};
let base = empty;
for (let i = 1; i <= 5; i++)
  base = addNode(base, {
    name: `Node ${i}`,
    ip: `192.168.1.${200 + i}`,
    universes_per_output: 2,
    first_universe: 0,
    sync: false,
  });

/** The first install: 40 strips of 1.5 m at 120/m (180 px each). */
const install = () =>
  addStripRow(
    base,
    {
      count: 40,
      lengthCm: 150,
      ledsPerM: 120,
      direction: "horizontal",
      spacingCm: 10,
      start: [0, 0],
      name: "Strip",
      snake: false,
    },
    "node1",
    1,
  );

describe("layout", () => {
  it("adds a row of strips", () => {
    const { project, ids } = install();
    expect(ids).toHaveLength(40);
    expect(project.fixtures.every((f) => f.pixel_count === 180)).toBe(true);
    expect(project.fixtures[39].points[0]).toEqual([0, 390]);
    expect(project.fixtures.reduce((s, f) => s + f.pixel_count, 0)).toBe(7200);
  });

  it("auto-patches 40 strips over five nodes, one output each when they fill it", () => {
    const { project, ids } = install();
    const r = autoPatch(project, ids, {
      nodes: project.nodes.map((n) => n.id),
      startOutput: 1,
      mode: "fill",
      order: "top-bottom",
    });
    expect(r.left).toBe(0);
    // 340 px per output: one 180 px strip each (two would be 360), so 8 per node.
    const f = r.project.fixtures;
    expect(f[0].patch).toEqual({ node: "node1", output: 1, start_pixel: 0 });
    expect(f[1].patch).toEqual({ node: "node1", output: 2, start_pixel: 0 });
    expect(f[8].patch).toEqual({ node: "node2", output: 1, start_pixel: 0 });
    expect(f[39].patch).toEqual({ node: "node5", output: 8, start_pixel: 0 });
    expect(patchReport(r.project).problems).toEqual([]);
  });

  it("fills outputs with short strips and stops when nodes run out", () => {
    let { project, ids } = addStripRow(
      base,
      {
        count: 6,
        lengthCm: 100,
        ledsPerM: 60,
        direction: "vertical",
        spacingCm: 5,
        start: [0, 0],
        name: "S",
        snake: true,
      },
      "node1",
      1,
    );
    expect(project.fixtures[1].points[0][1]).toBe(100); // snake: every other runs back
    let r = autoPatch(project, ids, {
      nodes: ["node1"],
      startOutput: 7,
      mode: "fill",
      order: "selection",
    });
    // 60 px each, 5 fit in 340: output 7 gets 5, output 8 gets 1.
    expect(r.project.fixtures.map((f) => `${f.patch.output}:${f.patch.start_pixel}`)).toEqual(["7:0", "7:60", "7:120", "7:180", "7:240", "8:0"]);
    r = autoPatch(project, ids, {
      nodes: ["node1"],
      startOutput: 4,
      mode: "one-per-output",
      order: "selection",
    });
    expect(r.placed).toBe(5);
    expect(r.left).toBe(1);
    project = r.project;
    ids = [];
    expect(project.fixtures).toHaveLength(6);
  });

  it("reports overlaps and overflow", () => {
    const { project } = install();
    // All 40 strips were added onto node1 out 1, one after another: way past 340 px.
    const rep = patchReport(project);
    expect(rep.pixels).toBe(7200);
    expect(rep.problems.length).toBeGreaterThan(0);
    const clash = {
      ...project,
      fixtures: project.fixtures.slice(0, 2).map((f) => ({ ...f, patch: { ...f.patch, start_pixel: 0 } })),
    };
    const r2 = patchReport(clash);
    expect(r2.problems.map((p) => p.text)).toEqual(["Strip 1: overlaps Strip 2 (pixels 0-179)", "Strip 2: overlaps Strip 1"]);
  });

  it("aligns and distributes", () => {
    let { project, ids } = install();
    project = {
      ...project,
      fixtures: project.fixtures.map((f, i) => ({
        ...f,
        points: f.points.map(([x, y]) => [x + (i % 3) * 7, y] as [number, number]),
      })),
    };
    const a = align(project, ids.slice(0, 3), "left");
    expect(a.fixtures.slice(0, 3).map((f) => bounds([f])![0])).toEqual([0, 0, 0]);
    const moved = {
      ...a,
      fixtures: a.fixtures.map((f, i) =>
        i === 1
          ? {
              ...f,
              points: f.points.map(([x, y]) => [x, y + 3] as [number, number]),
            }
          : f,
      ),
    };
    const d = distribute(moved, ids.slice(0, 3), "y");
    expect(d.fixtures.slice(0, 3).map((f) => f.points[0][1])).toEqual([0, 10, 20]);
    const g = distribute(moved, ids.slice(0, 3), "y", 50);
    expect(g.fixtures.slice(0, 3).map((f) => f.points[0][1])).toEqual([0, 50, 100]);
  });

  it("keeps one zone per fixture and clears it when the zone goes", () => {
    const { project, ids } = install();
    let r = addZone(project, "Ceiling");
    let p = setZone(r.project, ids.slice(0, 10), r.id);
    const r2 = addZone(p, "Wall");
    p = setZone(r2.project, ids.slice(5, 15), r2.id);
    expect(p.fixtures.filter((f) => f.zone === r.id)).toHaveLength(5);
    expect(p.fixtures.filter((f) => f.zone === r2.id)).toHaveLength(10);
    p = removeZone(p, r2.id);
    expect(p.fixtures.filter((f) => f.zone)).toHaveLength(5);
    r = { project: p, id: r.id };
    expect(patchReport(p).noZone).toBe(35);
  });

  it("makes a zone from the selection, or an empty one, in the picked space", () => {
    const { project, ids } = install();
    const a = zoneFrom(project, ids.slice(0, 3), "space1");
    expect(a.project.zones?.at(-1)).toMatchObject({ id: a.id, space: "space1" });
    expect(a.project.fixtures.filter((f) => f.zone === a.id).map((f) => f.id)).toEqual(ids.slice(0, 3));
    const b = zoneFrom(a.project, [], null);
    expect(b.project.zones).toHaveLength((project.zones?.length ?? 0) + 2);
    expect(b.project.zones?.at(-1)).not.toHaveProperty("space");
    expect(b.project.fixtures).toEqual(a.project.fixtures);
  });

  it("copies a group in an array with names counting on", () => {
    const { project, ids } = install();
    const r = arrayCopies(project, ids.slice(0, 2), 2, 200, 0);
    expect(r.ids).toHaveLength(4);
    expect(r.project.fixtures.slice(-4).map((f) => f.name)).toEqual(["Strip 41", "Strip 42", "Strip 43", "Strip 44"]);
    expect(new Set(r.project.fixtures.map((f) => f.name)).size).toBe(r.project.fixtures.length);
    expect(r.project.fixtures.at(-1)!.points[0]).toEqual([400, 10]);
  });

  it("round-trips CSV and JSON", () => {
    const { project, ids } = install();
    const z = addZone(project, "Ceiling");
    const p = setZone(z.project, ids.slice(0, 3), z.id);
    const csv = exportCsv(p);
    expect(csv.split("\n")[1]).toBe(`Strip 1,Ceiling,Node 1,1,0,180,polyline,"0 0; 150 0",1.5,,RGB`);
    // Edit: move Strip 1 to node 2 out 3, new zone, plus a new strip.
    const edited = csv.replace("Strip 1,Ceiling,Node 1,1,0,", "Strip 1,Window,192.168.1.202,3,0,") + 'New one,,Node 5,2,0,60,polyline,"0 500; 50 500",,,GRB\n';
    const r = importCsv(p, edited);
    expect(r.errors).toEqual([]);
    expect(r.added).toBe(1);
    expect(r.updated).toBe(40);
    const s1 = r.project.fixtures.find((f) => f.name === "Strip 1")!;
    expect(s1.patch).toEqual({ node: "node2", output: 3, start_pixel: 0 });
    expect(r.project.zones!.find((x) => x.id === s1.zone)!.name).toBe("Window");
    const n = r.project.fixtures.find((f) => f.name === "New one")!;
    expect(n.color_order).toBe("GRB");
    expect(n.patch.node).toBe("node5");
    expect(importCsv(p, "name,node\nX,nowhere\n").errors[0]).toContain("no node");

    const back = importLayout(empty, exportLayout(p));
    expect(back.fixtures).toEqual(p.fixtures);
    expect(back.zones).toEqual(p.zones);
    expect(() => importLayout(empty, '{"a":1}')).toThrow();
  });

  it("covers strips or an area, and moves up in the stack", () => {
    let p = addZone(addZone(empty, "A").project, "B").project;
    p = setZoneCover(p, "zone2", "ellipse", [0, 0, 300, 90]);
    expect(p.zones?.[1].area).toEqual({ x: 150, y: 45, w: 100, h: 30, rotation: 0, round: true });
    p = setZoneCover(p, "zone2", "box", [0, 0, 1, 1]);
    expect(p.zones?.[1].area).toMatchObject({ x: 150, round: false });
    expect(raiseZone(p, "zone2", "zone1").zones?.map((z) => z.name)).toEqual(["B", "A"]);
    expect(setZoneCover(p, "zone2", null, [0, 0, 1, 1]).zones?.[1].area).toBeUndefined();
  });
});
