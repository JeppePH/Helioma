import { describe, expect, it } from "vitest";
import { stageToPlan } from "./Plan";
import type { Project } from "../types";

describe("stageToPlan", () => {
  it("moves the plan to 0,0, sizes the stage to it and moves strips and layer boxes along", () => {
    const fp = { x: -1284, y: -8541, w: 2000, h: 1000, opacity: 0.5 };
    const p = {
      version: 1,
      name: "t",
      stage: { width: 500, height: 300 },
      fps: 40,
      nodes: [],
      fixtures: [
        {
          id: "a",
          name: "a",
          points: [
            [-1000, -8000],
            [-900, -8000],
          ],
          pixel_count: 10,
          patch: { node: "n", output: 1 },
        },
      ],
      scenes: [{ id: "s", name: "s", layers: [{ id: "l", name: "l", enabled: true, area: { x: -1284, y: -8541, w: 10, h: 10, rotation: 0 } }] }],
      floorplan: fp,
    } as unknown as Project;
    const q = stageToPlan(p, fp);
    expect(q.stage).toEqual({ width: 2000, height: 1000 });
    expect([q.floorplan?.x, q.floorplan?.y]).toEqual([0, 0]);
    expect(q.fixtures[0].points[0]).toEqual([284, 541]);
    expect(q.scenes?.[0].layers[0].area).toMatchObject({ x: 0, y: 0 });
  });
});
