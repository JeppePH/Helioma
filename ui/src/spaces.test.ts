import { describe, expect, it } from "vitest";
import { addSpace, allSpaces, boxFrom, fixturesIn, fixturesOutside, homeZone, mergeLight, moveSpace, oneLight, ownLook, removeSpace, spaceLight, spaceOf, toAll, toSpacePatch, zoneLight, zonesIn } from "./spaces";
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
    // The stage stays as it was: scenes are drawn inside each space's box.
    expect(p.stage.width).toBe(300);
    expect(fixturesIn(p, "space1").map((f) => f.id)).toEqual(["a"]);
    expect(fixturesIn(p, "space2").map((f) => f.id)).toEqual(["b"]);
    expect(spaceOf(p, p.fixtures[2])).toBe(null);
    // Zones go where their strips are, or where they were made.
    expect(zonesIn(p, "space1").map((z) => z.id)).toEqual(["kitchen"]);
    expect(zonesIn(p, null)).toHaveLength(2);
    const made = { ...p, zones: [...(p.zones ?? []), { id: "attic", name: "Attic", color: "#fff", space: "space2" }] };
    expect(zonesIn(made, "space2").map((z) => z.id)).toEqual(["garage", "attic"]);
  });

  it("finds the strips outside, and moves a zone to the space it is drawn in", () => {
    let p = addSpace(base, { x: 0, y: 0, w: 100, h: 100 }).project;
    expect(fixturesOutside(base)).toEqual([]);
    p = addSpace(p, { x: 170, y: 0, w: 100, h: 100 }).project;
    expect(fixturesOutside(p).map((f) => f.id)).toEqual(["c"]);
    expect(homeZone(p, "garage").zones?.[1].space).toBe("space2");
    const area = { x: 50, y: 50, w: 10, h: 10, rotation: 0 };
    p = { ...p, zones: [{ id: "z", name: "Z", color: "#fff", space: "space2", area }] };
    expect(homeZone(p, "z").zones?.[0].space).toBe("space1");
    p = { ...p, zones: [{ id: "z", name: "Z", color: "#fff", space: "space2" }] };
    expect(homeZone(p, "z").zones?.[0].space).toBe("space2");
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
    fade: 1,
    default_fade: 1,
  };
  it("looks like the house's light and changes only the space", () => {
    const g = spaceLight(house, "garage");
    expect([g.on, g.brightness, g.scene_id, g.mode]).toEqual([true, 0.5, "warm", "day"]);
    expect(ownLook(house, "garage")).toBe(false);
    const patch = toSpacePatch("garage", { scene_id: "blue", on: true, fade: 0.5 });
    expect(patch).toEqual({ spaces: { garage: { scene_id: "blue", on: true } }, fade: 0.5 });
    const after = mergeLight(house, patch);
    expect(after.scene_id).toBe("warm");
    expect(ownLook(after, "garage")).toBe(true);
    expect(spaceLight(after, "garage").scene_id).toBe("blue");
    expect(spaceLight(after, "garage").mode).toBeNull();
    // A pick for the house reaches the space again.
    const back = mergeLight(after, { mode: "day" });
    expect(ownLook(back, "garage")).toBe(false);
  });

  const two = [
    { id: "garage", name: "Garage", color: "#fff", x: 0, y: 0, w: 100, h: 100 },
    { id: "attic", name: "Attic", color: "#fff", x: 200, y: 0, w: 100, h: 100 },
  ];
  it("sets every space's brightness with the house's, as the engine does", () => {
    let l = mergeLight(house, { spaces: { garage: { brightness: 0.2, scene_id: "blue" } } });
    l = mergeLight(l, { outside: 0.9 });
    expect([l.outside, l.brightness, l.spaces?.garage.brightness]).toEqual([0.9, 0.5, 0.2]);
    l = mergeLight(l, { brightness: 0.4 });
    expect([l.outside, l.spaces?.garage.brightness, spaceLight(l, "attic").brightness]).toEqual([undefined, 0.4, 0.4]);
  });

  it("knows whether every space shows the same, and Manual reaches them all", () => {
    const p = { ...base, spaces: two };
    expect(allSpaces(p, house)).toMatchObject({ same: true, light: { scene_id: "warm", mode: "day" } });
    const night = mergeLight(house, { spaces: { garage: { mode: "night" } } });
    expect(allSpaces(p, night).same).toBe(false);
    expect(toAll(p, night, { mode: null })).toEqual({ mode: null, spaces: { garage: { mode: null } } });
    expect(toAll(p, night, { on: true })).toEqual({ on: true });
  });

  it("is one switch and one slider with a single space", () => {
    const p = { ...base, spaces: [two[0]] };
    const l = mergeLight(house, { spaces: { garage: { on: false, brightness: 0.3 } } });
    expect(oneLight(p, l)).toMatchObject({ on: false, brightness: 0.3 });
    expect(toAll(p, l, { on: true })).toEqual({ on: true, spaces: { garage: { on: true } } });
    expect(oneLight(base, house)).toBe(house);
  });

  it("gives zones a light of their own that the house's off turns off", () => {
    const base = { on: true, brightness: 1, scene: { layers: [] }, scene_id: "a", mode: null, fade: 1, default_fade: 1 };
    let l = mergeLight(base, { zone_lights: { desk: { on: true, scene_id: "b" } } });
    expect(zoneLight(l, "desk")).toMatchObject({ on: true, scene_id: "b", brightness: 1, blend: "normal" });
    l = mergeLight(l, { zone_lights: { desk: { kelvin: 4000 } } });
    expect(zoneLight(l, "desk")).toMatchObject({ on: true, scene_id: null, kelvin: 4000 });
    l = mergeLight(l, { scene_id: "c" });
    expect(zoneLight(l, "desk").on).toBe(true);
    l = mergeLight(l, { on: false });
    expect(zoneLight(l, "desk").on).toBe(false);
  });
});
