import { describe, expect, it } from "vitest";
import { nowPlaying, pickedScene } from "./nowPlaying";
import { previewUrl } from "./preview";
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

  it("a scene counts as picked only when no mode runs", () => {
    expect(pickedScene(house())).toBe("warm");
    expect(pickedScene(house({ mode: "home" }))).toBeNull();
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
    expect(np.parts[1]).toBe("Warm white comes back after");
  });

  it("a preview for all spaces plays in every space, one for a space only there", () => {
    const ed = {
      space: null as string | null,
      scene_id: "draft",
      mode: null,
      from: "scenes" as const,
    };
    const own = house({
      spaces: {
        garage: { on: true, brightness: 1, fade: 1, scene_id: "warm" },
      },
    });
    expect(nowPlaying(project, own, null, "garage", ed).editor).toBe(true);
    const np = nowPlaying(project, own, null, "garage", { ...ed, space: "attic" });
    expect(np.editor).toBe(false);
    expect(np.scene).toBe("Warm white");
    expect(nowPlaying(project, house(), null, "garage", null).parts).toEqual(["set by Live"]);
  });

  it("says when a space is off while it shows the house's scene", () => {
    const off = house({ spaces: { garage: { on: false, brightness: 1, fade: 1 } } });
    expect(nowPlaying(project, off, null, "garage", null).scene).toBe("Lights off");
    expect(nowPlaying(project, off, null, null, null).scene).toBe("Warm white");
  });
});

describe("the picture on the canvas", () => {
  it("is what the strips show, or the open scene drawn for the canvas only", () => {
    expect(previewUrl(null)).toBe("/api/preview");
    expect(previewUrl({ scene_id: "my scene", space: null })).toBe("/api/preview?scene=my+scene");
    expect(previewUrl({ scene_id: "a", space: "garage" })).toBe("/api/preview?scene=a&space=garage");
  });
});
