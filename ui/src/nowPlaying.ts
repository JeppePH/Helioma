import type { EditorPreview, LightState, Project, ScheduleStatus } from "./types";

/** What plays now on the house or one space, and who decided it, for the line on the canvas. */
export interface NowPlaying {
  /** The scene playing, or "Lights off". */
  scene: string;
  /** Why, in reading order: the mode or a pause, and who is in charge ("set by Live"). */
  parts: string[];
  /** An editor page has the lights for now. */
  editor: boolean;
}

const byLabel = (light: { by?: string }) => (light.by === "home_assistant" ? "Home Assistant" : "Live");

/** How a mode stands on a light: running, paused by a scene picked by hand, or not picked (null). */
export function modeStatus(light: Pick<LightState, "mode" | "override_until">, id: string): "running" | "paused" | null {
  if (light.mode !== id) return null;
  return light.override_until === null ? "running" : "paused";
}

function clock(unix: number): string {
  return unix > 1e12
    ? "you resume"
    : new Date(unix * 1000).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
}

/**
 * What plays on `space` (null: the house). Live (or Home Assistant) picks a scene or a mode; an
 * editor page that is open plays its scene on top until it is left.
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
  // The light that decides: the space's own, or the house's for the house and spaces following it.
  const light =
    space && own && sp
      ? {
          on: sp.on && house.on,
          scene_id: sp.scene_id ?? null,
          mode: sp.mode ?? null,
          override_until: sp.override_until ?? null,
          by: sp.by,
        }
      : house;
  const sched = space && own ? (schedule?.spaces?.[space] ?? null) : schedule;
  const follows = !!space && !own;
  const live = (): string => {
    if (!light.on) return "off";
    const name = sceneName(light.scene_id);
    if (light.mode && light.override_until === null) return `mode ${modeName(light.mode)}`;
    return name;
  };

  // An editor page plays here: the house's preview reaches spaces that follow the house.
  const previewHere = !!editor && editor.scene_id !== null && (editor.space === space || (editor.space === null && follows));
  if (editor && previewHere) {
    const page = editor.from === "modes" ? "Modes" : "Scenes";
    return {
      scene: sceneName(editor.scene_id),
      parts: [
        editor.from === "modes" ? `previewing mode ${modeName(editor.mode)} in Modes` : "open in the Scenes editor",
        `Live's choice (${live()}) comes back when you leave ${page}`,
      ],
      editor: true,
    };
  }
  const setBy = `set by ${byLabel(light)}`;
  if (!light.on) {
    return {
      scene: "Lights off",
      parts: [!house.on && own ? `the house is off, set by ${byLabel(house)}` : setBy],
      editor: false,
    };
  }
  const notes: string[] = [];
  if (follows) notes.push("follows the house");
  if (light.mode) {
    const held = light.override_until !== null;
    notes.push(held ? `mode ${modeName(light.mode)} paused until ${clock(light.override_until!)}` : `from mode ${modeName(light.mode)}`);
    if (!held && sched?.instead) notes.push("weather/sensor scene");
  }
  return {
    scene: sceneName(light.scene_id),
    parts: [...notes, setBy],
    editor: false,
  };
}
