import { describe, expect, it } from "vitest";
import { pixelPositions } from "./geometry";
import { areaAround, areaCorners, dragCorner, inArea, rotateFixture, scaleFixture, setStripLength, stripLength } from "./transform";
import type { Fixture } from "./types";

const strip: Fixture = { id: "s", name: "s", points: [[0, 0], [100, 0]], pixel_count: 11, patch: { node: "n", output: 1 } };
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 1));

describe("transform", () => {
  it("rotates a strip around its centre, clockwise", () => {
    const r = rotateFixture(strip, 90);
    close(r.points[0], [50, -50]);
    close(r.points[1], [50, 50]);
    expect(r.pixel_count).toBe(11);
  });

  it("scales a strip and keeps the pixel count", () => {
    const s = scaleFixture(strip, 2);
    expect(stripLength(s)).toBeCloseTo(200);
    expect(s.pixel_count).toBe(11);
    expect(stripLength(setStripLength(strip, 150))).toBeCloseTo(150);
  });

  it("rotates a matrix with its pixels", () => {
    const m: Fixture = {
      ...strip,
      points: [[0, 0]],
      pixel_count: 4,
      shape: { kind: "matrix", cols: 2, rows: 2, spacing: [10, 10], serpentine: false, vertical: false, start: "top_left", rotation: 0 },
    };
    const before = pixelPositions(m);
    const after = pixelPositions(rotateFixture(m, 90));
    // Pixel 1 (right of pixel 0) is now below it.
    close(after[1], [after[0][0], after[0][1] + 10]);
    expect(before.length).toBe(after.length);
  });

  it("drags an area corner with the opposite corner fixed", () => {
    const a = { x: 50, y: 50, w: 100, h: 100, rotation: 0 };
    const b = dragCorner(a, 2, [200, 150], false);
    close(areaCorners(b)[0], [0, 0]);
    close(areaCorners(b)[2], [200, 150]);
    const u = dragCorner(a, 2, [200, 120], true);
    expect(u.w).toBeCloseTo(u.h);
  });

  it("knows what is inside a rotated area", () => {
    const a = { x: 0, y: 0, w: 100, h: 10, rotation: 90 };
    expect(inArea(a, [0, 40])).toBe(true);
    expect(inArea(a, [40, 0])).toBe(false);
  });

  it("fits an area around fixtures", () => {
    expect(areaAround([strip], 0)).toMatchObject({ x: 50, y: 0, w: 100 });
  });
});
