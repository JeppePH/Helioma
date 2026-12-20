import { describe, expect, it } from "vitest";
import { addSpace, boxFrom, fixturesIn, moveSpace, removeSpace, spaceOf, zonesIn } from "./spaces";
import type { Fixture, Project } from "./types";

const strip = (id: string, x0: number, x1: number, zone?: string): Fixture => ({
  id,
  name: id,
  points: [
    [x0, 50],
    [x1, 50],
  ],
  pixel_count: 10,
  patch: { node: "n", output: 1, start_pixel: 0 },
  ...(zone ? { zone } : {}),
});

const base: Project = {
  version: 2,
  name: "t",
  stage: { width: 300, height: 100 },
  fps: 40,
  nodes: [],
  fixtures: [strip("a", 10, 90, "kitchen"), strip("b", 180, 260, "garage"), strip("c", 120, 160)],
  zones: [
    { id: "kitchen", name: "Kitchen", color: "#fff" },
    { id: "garage", name: "Garage", color: "#fff" },
  ],
};

describe("spaces", () => {
  it("puts a strip in the space that holds its centre, like the engine", () => {
    expect(spaceOf(base, base.fixtures[0])).toBe(null);
    let p = addSpace(base, { x: 0, y: 0, w: 100, h: 100 }, "House").project;
    const r = addSpace(p, boxFrom([400, 100], [200, 0]));
    p = r.project;
    expect(r.id).toBe("space2");
    expect(p.spaces?.[1]).toMatchObject({ x: 200, y: 0, w: 200, h: 100 });
    // The stage grows to hold the new box.
    expect(p.stage.width).toBe(400);
    expect(fixturesIn(p, "space1").map((f) => f.id)).toEqual(["a"]);
    expect(fixturesIn(p, "space2").map((f) => f.id)).toEqual(["b"]);
    expect(spaceOf(p, p.fixtures[2])).toBe(null);
    // Zones go where their strips are, or where they were made.
    expect(zonesIn(p, "space1").map((z) => z.id)).toEqual(["kitchen"]);
    expect(zonesIn(p, null)).toHaveLength(2);
    const made = { ...p, zones: [...(p.zones ?? []), { id: "attic", name: "Attic", color: "#fff", space: "space2" }] };
    expect(zonesIn(made, "space2").map((z) => z.id)).toEqual(["garage", "attic"]);
  });

  it("moves a space with its strips and removes only the box", () => {
    let p = addSpace(base, { x: 0, y: 0, w: 100, h: 100 }).project;
    p = { ...p, zones: [{ id: "kitchen", name: "Kitchen", color: "#fff", space: "space1" }] };
    p = moveSpace(p, "space1", 0, 200);
    expect(p.spaces?.[0].y).toBe(200);
    expect(p.fixtures[0].points[0]).toEqual([10, 250]);
    expect(p.fixtures[1].points[0]).toEqual([180, 50]);
    expect(p.stage.height).toBe(300);
    p = removeSpace(p, "space1");
    expect(p.spaces).toBeUndefined();
    expect(p.zones?.[0].space).toBeUndefined();
    expect(p.fixtures).toHaveLength(3);
  });
});
