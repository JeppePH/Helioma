import { zoneLight, zonesIn } from "./spaces";
import type { EditorPreview, LightState, Project, ScheduleStatus } from "./types";

/** What plays now on the house or one space, and who decided it, for the line on the canvas. */
export interface NowPlaying {
  /** The scene playing, or "Lights off". */
  scene: string;
  /** Why, in reading order: the mode, and who is in charge ("set by Live"). */
  parts: string[];
  /** The working scene (or a mode previewed in Modes) has the lights for now. */
  editor: boolean;
  /** The space it is about, in a project with several. */
  where?: string;
  /** The spaces play different things, and none is selected. */
  several?: boolean;
}

/** For the line on the canvas when no space is selected and they differ. */
export const SEVERAL: NowPlaying = { scene: "Each space plays its own", parts: ["click one to see what"], editor: false, several: true };

const byLabel = (light: { by?: string }) => (light.by === "home_assistant" ? "Home Assistant" : "Live");

/** The scene picked by hand, which stays on. Null while a mode runs: the scene it shows was not picked. */
export function pickedScene(light: Pick<LightState, "mode" | "scene_id">): string | null {
  return light.mode ? null : light.scene_id;
}

/**
 * What plays on `space` (null: the house). Live (or Home Assistant) picks a scene or a mode; the
 * working scene plays on top while "Show on strips" is on.
 */
export function nowPlaying(
  project: Project,
  house: LightState,
  schedule: ScheduleStatus | null,
  space: string | null,
  editor: EditorPreview | null | undefined,
): NowPlaying {
  const sceneName = (id: string | null | undefined) => (project.scenes ?? []).find((s) => s.id === id)?.name ?? (id ? id : "a free look");
  const modeName = (id: string | null | undefined) => (project.modes ?? []).find((m) => m.id === id)?.name ?? id ?? "";
  const sp = space ? house.spaces?.[space] : undefined;
  const own = !!sp && (!!sp.scene_id || !!sp.mode);
  // The light that decides: the space's own pick, else the house's.
  const light = !sp
    ? house
    : own
      ? {
          on: sp.on && house.on,
          scene_id: sp.scene_id ?? null,
          mode: sp.mode ?? null,
          by: sp.by,
        }
      : { ...house, on: sp.on && house.on, by: sp.on ? house.by : sp.by };
  const sched = space && own ? (schedule?.spaces?.[space] ?? null) : schedule;
  const lit = zonesIn(project, space).filter((z) => zoneLight(house, z.id).on);
  const zones = lit.length > 0 ? [`${lit.length === 1 ? "zone" : "zones"} ${lit.map((z) => z.name).join(", ")} on`] : [];
  const live = (): string => {
    if (!light.on) return "off";
    return light.mode ? `mode ${modeName(light.mode)}` : sceneName(light.scene_id);
  };

  // An editor page plays here, or in every space.
  const previewHere = !!editor && editor.scene_id !== null && (editor.space === space || editor.space === null);
  if (editor && previewHere) {
    return {
      scene: sceneName(editor.scene_id),
      parts: [
        editor.from === "modes" ? `previewing mode ${modeName(editor.mode)} in Modes` : "working scene, not Live's choice",
        `${live()} comes back after`,
        ...zones,
      ],
      editor: true,
    };
  }
  const setBy = `set by ${byLabel(light)}`;
  if (!light.on) {
    return {
      scene: "Lights off",
      parts: [!house.on && own ? `the house is off, set by ${byLabel(house)}` : setBy, ...zones],
      editor: false,
    };
  }
  const notes: string[] = [];
  if (light.mode) {
    notes.push(`from mode ${modeName(light.mode)}`);
    if (sched?.instead) notes.push("weather/sensor scene");
  }
  return {
    scene: sceneName(light.scene_id),
    parts: [...notes, setBy, ...zones],
    editor: false,
  };
}
