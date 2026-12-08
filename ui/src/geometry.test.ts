import { describe, expect, it } from "vitest";
import { pixelPositions } from "./geometry";
import type { Fixture } from "./types";

const base: Fixture = {
  id: "f",
  name: "f",
  points: [[100, 100]],
  pixel_count: 0,
  patch: { node: "n", output: 1 },
};

// Same cases as the engine tests in engine/src/model/mod.rs.
describe("pixelPositions", () => {
  it("serpentine matrix from bottom right", () => {
    const f: Fixture = {
      ...base,
      pixel_count: 6,
      shape: { kind: "matrix", cols: 3, rows: 2, spacing: [10, 5], serpentine: true, vertical: false, start: "bottom_right", rotation: 0 },
    };
    expect(pixelPositions(f)).toEqual([
      [120, 105],
      [110, 105],
      [100, 105],
      [100, 100],
      [110, 100],
      [120, 100],
    ]);
  });

  it("vertical progressive matrix", () => {
    const f: Fixture = {
      ...base,
      pixel_count: 4,
      shape: { kind: "matrix", cols: 2, rows: 2, spacing: [1, 1], serpentine: false, vertical: true, start: "top_left", rotation: 0 },
    };
    expect(pixelPositions(f)).toEqual([
      [100, 100],
      [100, 101],
      [101, 100],
      [101, 101],
    ]);
  });

  it("ring starts at twelve and turns clockwise", () => {
    const f: Fixture = { ...base, pixel_count: 4, shape: { kind: "ring", radius: 10, start_angle: 0, clockwise: true } };
    const p = pixelPositions(f);
    expect(p[0][0]).toBeCloseTo(100);
    expect(p[0][1]).toBeCloseTo(90);
    expect(p[1][0]).toBeCloseTo(110);
    expect(p[1][1]).toBeCloseTo(100);
  });

  it("polyline without a shape", () => {
    const f: Fixture = { ...base, points: [[0, 0], [10, 0], [10, 10]], pixel_count: 3 };
    expect(pixelPositions(f)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
  });
});
