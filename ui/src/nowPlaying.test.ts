import { describe, expect, it } from "vitest";
import { modeStatus, nowPlaying } from "./nowPlaying";
import type { LightState, Project } from "./types";

const project = {
  version: 2,
  name: "",
  stage: { width: 500, height: 300 },
  fps: 40,
  nodes: [],
  fixtures: [],
  scenes: [
    { id: "warm", name: "Warm white", layers: [] },
    { id: "draft", name: "Draft", layers: [] },
  ],
  modes: [{ id: "home", name: "Home", slots: [] }],
} as unknown as Project;

const house = (p: Partial<LightState> = {}): LightState => ({
  on: true,
  brightness: 0.5,
  scene: { layers: [] } as unknown as LightState["scene"],
  scene_id: "warm",
  mode: null,
  override_until: null,
  fade: 1,
  default_fade: 1,
  ...p,
});

describe("now playing", () => {
  it("names the scene and who picked it", () => {
    expect(nowPlaying(project, house(), null, null, null)).toEqual({
      scene: "Warm white",
      parts: ["set by Live"],
      editor: false,
    });
    expect(nowPlaying(project, house({ by: "home_assistant", mode: "home" }), null, null, null).parts).toEqual(["from mode Home", "set by Home Assistant"]);
    expect(nowPlaying(project, house({ on: false }), null, null, null).scene).toBe("Lights off");
  });

  it("a mode is paused, not running, while a scene picked by hand holds it", () => {
    expect(modeStatus(house({ mode: "home" }), "home")).toBe("running");
    expect(modeStatus(house({ mode: "home", override_until: 1_800_000_000 }), "home")).toBe("paused");
    expect(modeStatus(house({ mode: "home" }), "away")).toBeNull();
    expect(modeStatus(house(), "home")).toBeNull();
  });

  it("says when an editor has the lights and what comes back", () => {
    const np = nowPlaying(project, house(), null, null, {
      space: null,
      scene_id: "draft",
      mode: null,
      from: "scenes",
    });
    expect(np.scene).toBe("Draft");
    expect(np.editor).toBe(true);
    expect(np.parts[1]).toBe("Live's choice (Warm white) comes back when you leave Scenes");
  });

  it("a house preview reaches spaces that follow the house, not ones with their own scene", () => {
    const ed = {
      space: null,
      scene_id: "draft",
      mode: null,
      from: "scenes" as const,
    };
    expect(nowPlaying(project, house(), null, "garage", ed).editor).toBe(true);
    const own = house({
      spaces: {
        garage: { on: true, brightness: 1, fade: 1, scene_id: "warm" },
      },
    });
    const np = nowPlaying(project, own, null, "garage", ed);
    expect(np.editor).toBe(false);
    expect(np.scene).toBe("Warm white");
    expect(nowPlaying(project, house(), null, "garage", null).parts).toEqual(["follows the house", "set by Live"]);
  });
});
