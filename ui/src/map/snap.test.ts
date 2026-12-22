import { describe, expect, it } from "vitest";
import { areaCorners } from "../transform";
import type { Area } from "../types";
import { areaBox, snapCorner, snapEnds, snapMove, snapPoint, type SnapTarget } from "./snap";

const space: SnapTarget = { box: [0, 0, 400, 300], centre: true };
const other: SnapTarget = { box: [200, 50, 300, 150] };

describe("snapMove", () => {
  it("lines an edge up with the space, each axis on its own", () => {
    const s = snapMove([50, 50, 150, 100], [-46, 33], [space], 8, 1);
    expect(s.d).toEqual([-50, 33]);
    expect(s.guides).toEqual([{ axis: 0, at: 0, from: 0, to: 300 }]);
  });

  it("centres a box in the space", () => {
    const s = snapMove([0, 0, 100, 100], [147, 104], [space], 8, 1);
    expect(s.d).toEqual([150, 100]);
    expect(s.guides.map((g) => [g.axis, g.at])).toEqual([
      [0, 200],
      [1, 150],
    ]);
  });

  it("puts a box side by side with another, and picks the nearest line", () => {
    // Right edge to the other's left edge; tops line up too.
    expect(snapMove([0, 0, 100, 100], [96, 47], [other], 8, 1).d).toEqual([100, 50]);
    // 6 cm from the first line, 2 cm from the second.
    const near: SnapTarget = { box: [108, 0, 109, 10] };
    expect(snapMove([0, 0, 50, 50], [106, 20], [{ box: [100, 0, 101, 10] }, near], 8, 1).d[0]).toBe(108);
  });

  it("moves in grid steps when nothing is near or snapping is off", () => {
    expect(snapMove([50, 50, 60, 60], [22, 38], [space], 5, 5)).toEqual({ d: [20, 40], guides: [] });
    expect(snapMove([50, 50, 150, 100], [-46.4, 0], [], 8, 1)).toEqual({ d: [-46, 0], guides: [] });
  });

  it("ignores targets out of reach", () => {
    const far: SnapTarget = { box: [0, 1000, 100, 1010], reach: 100 };
    expect(snapMove([0, 0, 50, 50], [47, 0], [far], 8, 1).d[0]).toBe(47);
    expect(snapMove([0, 900, 50, 950], [47, 0], [far], 8, 1).d[0]).toBe(50);
  });
});

describe("snapCorner", () => {
  const a: Area = { x: 50, y: 50, w: 100, h: 100, rotation: 0 };

  it("resizes to half the space", () => {
    const s = snapCorner(a, 2, [196, 297], false, [space], 8);
    expect(areaBox(s.area)).toEqual([0, 0, 200, 300]);
    expect(s.guides.length).toBe(2);
  });

  it("keeps the shape with Shift and still meets the nearest line", () => {
    const s = snapCorner(a, 2, [196, 120], true, [space], 8);
    expect(s.area.w).toBeCloseTo(200);
    expect(s.area.h).toBeCloseTo(200);
    expect(s.guides).toEqual([{ axis: 0, at: 200, from: 0, to: 300 }]);
  });

  it("puts the corner of a rotated box on the line, with the opposite corner still", () => {
    const r: Area = { x: 200, y: 150, w: 100, h: 60, rotation: 30 };
    const s = snapCorner(r, 2, [395, 240], false, [space], 8);
    const [was, now] = [areaCorners(r), areaCorners(s.area)];
    expect(now[2][0]).toBeCloseTo(400, 1);
    expect(now[2][1]).toBeCloseTo(240, 1);
    expect(now[0][0]).toBeCloseTo(was[0][0], 1);
    expect(now[0][1]).toBeCloseTo(was[0][1], 1);
  });

  it("follows the mouse freely without targets", () => {
    expect(areaBox(snapCorner(a, 2, [196, 297], false, [], 8).area)).toEqual([0, 0, 196, 297]);
  });
});

describe("points and strip ends", () => {
  it("pulls a point onto lines", () => {
    expect(snapPoint([398, 80], [space], 8)).toMatchObject({ p: [400, 80], pulled: [true, false] });
  });

  it("joins the nearest strip ends", () => {
    expect(snapEnds([[0, 0], [100, 0]], [48, 22], [[150, 20], [500, 0]], 8)).toEqual([50, 20]);
    expect(snapEnds([[0, 0]], [48, 22], [[150, 20]], 8)).toBeNull();
  });
});
