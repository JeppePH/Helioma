import { describe, expect, it } from "vitest";
import { addSpace, boxFrom, fitStageToSpaces, fixturesIn, mergeLight, moveSpace, outsideStage, ownLook, removeSpace, spaceLight, spaceOf, toSpacePatch, zonesIn } from "./spaces";
import type { Fixture, LightState, Project } from "./types";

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
    // The stage (and so the house scene) stays as it was; it grows only when asked.
    expect(p.stage.width).toBe(300);
    expect(outsideStage(p, p.spaces![1])).toBe(true);
    expect(outsideStage(p, p.spaces![0])).toBe(false);
    expect(fitStageToSpaces(p).stage).toEqual({ width: 400, height: 100 });
    // A stage grown too big (by older versions) shrinks back to the spaces.
    const big = { ...p, stage: { width: 400, height: 900 } };
    expect(fitStageToSpaces(big).stage).toEqual({ width: 400, height: 100 });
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
    expect(p.stage.height).toBe(100);
    p = removeSpace(p, "space1");
    expect(p.spaces).toBeUndefined();
    expect(p.zones?.[0].space).toBeUndefined();
    expect(p.fixtures).toHaveLength(3);
  });
});

describe("a space's light", () => {
  const house: LightState = {
    on: true,
    brightness: 0.5,
    scene: { layers: [] },
    scene_id: "warm",
    mode: "day",
    override_until: null,
    fade: 1,
    default_fade: 1,
  };
  it("looks like the house's light and changes only the space", () => {
    const g = spaceLight(house, "garage");
    expect([g.on, g.brightness, g.scene_id, g.mode]).toEqual([true, 1, null, null]);
    expect(ownLook(house, "garage")).toBe(false);
    const patch = toSpacePatch("garage", { scene_id: "blue", on: true, fade: 0.5 });
    expect(patch).toEqual({ spaces: { garage: { scene_id: "blue", on: true } }, fade: 0.5 });
    const after = mergeLight(house, patch);
    expect(after.scene_id).toBe("warm");
    expect(ownLook(after, "garage")).toBe(true);
    expect(spaceLight(after, "garage").scene_id).toBe("blue");
    // Following the house again drops the scene and the mode.
    const back = mergeLight({ ...after, spaces: { garage: { ...after.spaces!.garage, mode: "night" } } }, toSpacePatch("garage", { scene_id: null }));
    expect(ownLook(back, "garage")).toBe(false);
  });
});
