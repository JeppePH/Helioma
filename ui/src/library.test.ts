import { describe, expect, it } from "vitest";
import { addScene, describeStart, modesUsing, parseHhmm, startMinute, timeline, uniqueId, withLayoutOf } from "./library";
import type { Mode, Project } from "./types";

const P: Project = { version: 1, name: "", stage: { width: 100, height: 100 }, fps: 40, nodes: [], fixtures: [] };
const sun = { dawn: "07:55", sunrise: "08:35", noon: "12:06", sunset: "15:37", dusk: "16:18" };

describe("library", () => {
  it("makes unique ids from names", () => {
    expect(uniqueId("Evening glow", [])).toBe("evening-glow");
    expect(uniqueId("Evening", ["evening", "evening-2"])).toBe("evening-3");
  });

  it("adds scenes as copies", () => {
    const layers = [{ id: "a", name: "a", enabled: true, generator: { kind: "kelvin" as const, kelvin: 2700 }, blend: "normal" as const, opacity: 1 }];
    const { project, id } = addScene(P, "Warm", { layers });
    expect(id).toBe("warm");
    expect(project.scenes![0].layers).not.toBe(layers);
  });

  it("works out start times from sun times", () => {
    expect(startMinute({ kind: "clock", minute: 600 }, null)).toBe(600);
    expect(startMinute({ kind: "sun", event: "sunset", offset: -30 }, sun)).toBe(15 * 60 + 7);
    expect(startMinute({ kind: "sun", event: "sunset", offset: 0 }, null)).toBeNull();
    expect(describeStart({ kind: "sun", event: "sunset", offset: -30 })).toBe("Sunset −30 min");
    expect(parseHhmm("7:05")).toBe(425);
    expect(parseHhmm("24:00")).toBeNull();
  });

  it("orders a mode's slots by time and finds who uses a scene", () => {
    const m: Mode = {
      id: "home",
      name: "Home",
      slots: [
        { start: { kind: "clock", minute: 23 * 60 }, scene: "night", fade: 30 },
        { start: { kind: "sun", event: "sunrise", offset: 0 }, scene: "day", fade: 30 },
      ],
    };
    expect(timeline(m, sun).map((t) => t.slot.scene)).toEqual(["day", "night"]);
    expect(modesUsing({ ...P, modes: [m] }, "day").length).toBe(1);
  });
});

describe("withLayoutOf", () => {
  it("keeps the saved layout and takes scenes and modes from the draft", () => {
    const saved = { version: 1, name: "a", stage: { width: 1, height: 1 }, fps: 40, nodes: [], fixtures: [], scenes: [] } as Project;
    const draft = { ...saved, fps: 30, scenes: [{ id: "s", name: "S", layers: [] }] } as Project;
    const out = withLayoutOf(saved, draft);
    expect(out.fps).toBe(40);
    expect(out.scenes?.length).toBe(1);
  });
});
