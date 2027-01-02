import { describe, expect, it } from "vitest";
import {
  addFixture,
  addNode,
  freeRow,
  nextStartPixel,
  nodesByName,
  outputUniverses,
  pixelsForLength,
  removeNode,
  reverseFixture,
} from "./edit";
import type { Project } from "./types";

const empty: Project = { version: 1, name: "t", stage: { width: 500, height: 300 }, fps: 40, nodes: [], fixtures: [] };
const withNode = addNode(empty, {
  name: "Test node",
  ip: "192.168.1.201",
  universes_per_output: 2,
  first_universe: 0,
  sync: false,
});

describe("edit", () => {
  it("gives new nodes unique ids", () => {
    const p = addNode(withNode, { ...withNode.nodes[0], ip: "192.168.1.202" });
    expect(p.nodes.map((n) => n.id)).toEqual(["node1", "node2"]);
  });

  it("shows nodes by name, counting numbers, without changing the project", () => {
    const nodes = ["C10", "C5", "C4", "C1"].map((name, i) => ({ id: `node${i + 1}`, name }));
    expect(nodesByName(nodes).map((n) => n.name)).toEqual(["C1", "C4", "C5", "C10"]);
    expect(nodes[0].name).toBe("C10");
  });

  it("chains strips on one output", () => {
    let p = addFixture(withNode, { node: "node1", output: 3, pixel_count: 120, points: freeRow(withNode, 100) }).project;
    p = addFixture(p, { node: "node1", output: 3, pixel_count: 240, points: freeRow(p, 200) }).project;
    expect(p.fixtures.map((f) => f.patch.start_pixel)).toEqual([0, 120]);
    expect(nextStartPixel(p, "node1", 3)).toBe(360);
    expect(nextStartPixel(p, "node1", 4)).toBe(0);
    expect(p.fixtures[1].points[0][1]).toBeGreaterThan(p.fixtures[0].points[0][1]);
  });

  it("numbers universes like the LightNode", () => {
    expect(outputUniverses({ ...withNode.nodes[0], first_universe: 10 }, 3)).toEqual([14, 15]);
  });

  it("converts length to pixels", () => {
    expect(pixelsForLength(150, 120)).toBe(180);
  });

  it("grows the stage for long strips and removes strips with their node", () => {
    const { project } = addFixture(withNode, {
      node: "node1",
      output: 1,
      pixel_count: 10,
      points: [
        [0, 0],
        [900, 0],
      ],
    });
    expect(project.stage.width).toBe(920);
    expect(removeNode(project, "node1").fixtures).toEqual([]);
  });

  it("reverses direction", () => {
    const { project, id } = addFixture(withNode, {
      node: "node1",
      output: 1,
      pixel_count: 10,
      points: [
        [0, 0],
        [100, 0],
      ],
    });
    expect(reverseFixture(project, id).fixtures[0].points[0]).toEqual([100, 0]);
  });
});

import { duplicateFixture, firstFreeOutput, repackOutput } from "./edit";

describe("more edits", () => {
  it("duplicates below and chains on the output", () => {
    const { project, id } = addFixture(withNode, { node: "node1", output: 2, pixel_count: 50, points: [[0, 0], [100, 0]] });
    const d = duplicateFixture(project, id);
    const copy = d.project.fixtures.find((f) => f.id === d.id)!;
    expect(copy.patch.start_pixel).toBe(50);
    expect(copy.points[0][1]).toBe(10);
  });

  it("repacks start pixels without gaps", () => {
    let p = addFixture(withNode, { node: "node1", output: 1, pixel_count: 10, points: [[0, 0], [10, 0]] }).project;
    p = addFixture(p, { node: "node1", output: 1, pixel_count: 10, points: [[0, 10], [10, 10]] }).project;
    p = { ...p, fixtures: p.fixtures.map((f, i) => (i === 1 ? { ...f, patch: { ...f.patch, start_pixel: 40 } } : f)) };
    expect(repackOutput(p, "node1", 1).fixtures.map((f) => f.patch.start_pixel)).toEqual([0, 10]);
  });

  it("finds the first output with room", () => {
    const p = addFixture(withNode, { node: "node1", output: 1, pixel_count: 340, points: [[0, 0], [10, 0]] }).project;
    expect(firstFreeOutput(p)).toEqual({ node: "node1", output: 2 });
  });
});
