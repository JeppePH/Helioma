// Edits to the scene library and modes in the project draft.
import type { Mode, Project, SavedScene, Scene, Slot, Start, SunEvent } from "./types";

export function uniqueId(prefix: string, taken: string[]): string {
  const base =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "item";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export function addScene(p: Project, name: string, scene: Scene): { project: Project; id: string } {
  const scenes = p.scenes ?? [];
  const id = uniqueId(
    name,
    scenes.map((s) => s.id),
  );
  return { project: { ...p, scenes: [...scenes, { id, name, layers: structuredClone(scene.layers), ...(scene.strips?.length ? { strips: structuredClone(scene.strips) } : {}) }] }, id };
}

export function updateScene(p: Project, id: string, f: (s: SavedScene) => SavedScene): Project {
  return { ...p, scenes: (p.scenes ?? []).map((s) => (s.id === id ? f(s) : s)) };
}

/** Modes whose slots use the scene (a scene in use can't be deleted). */
export function modesUsing(p: Project, sceneId: string): Mode[] {
  return (p.modes ?? []).filter((m) => m.slots.some((s) => s.scene === sceneId));
}

export function removeScene(p: Project, id: string): Project {
  return { ...p, scenes: (p.scenes ?? []).filter((s) => s.id !== id) };
}

export function addMode(p: Project, name: string): { project: Project; id: string } {
  const modes = p.modes ?? [];
  const id = uniqueId(
    name,
    modes.map((m) => m.id),
  );
  return { project: { ...p, modes: [...modes, { id, name, slots: [] }] }, id };
}

export function updateMode(p: Project, id: string, f: (m: Mode) => Mode): Project {
  return { ...p, modes: (p.modes ?? []).map((m) => (m.id === id ? f(m) : m)) };
}

export function removeMode(p: Project, id: string): Project {
  return { ...p, modes: (p.modes ?? []).filter((m) => m.id !== id) };
}

export const SUN_EVENTS: { id: SunEvent; label: string }[] = [
  { id: "dawn", label: "Dawn" },
  { id: "sunrise", label: "Sunrise" },
  { id: "noon", label: "Solar noon" },
  { id: "sunset", label: "Sunset" },
  { id: "dusk", label: "Dusk" },
];

export const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export const parseHhmm = (s: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? v : null;
};

/**
 * Minute of the day a slot starts today, using the engine's sun times ("HH:MM", local).
 * Null when unknown (sun times not available).
 */
export function startMinute(start: Start, sun: Record<SunEvent, string | null> | null | undefined): number | null {
  if (start.kind === "clock") return start.minute;
  const t = sun?.[start.event];
  if (!t) return null;
  const base = parseHhmm(t);
  return base === null ? null : (((base + start.offset) % 1440) + 1440) % 1440;
}

export function describeStart(start: Start): string {
  if (start.kind === "clock") return hhmm(start.minute);
  const ev = SUN_EVENTS.find((e) => e.id === start.event)?.label ?? start.event;
  if (start.offset === 0) return ev;
  return `${ev} ${start.offset > 0 ? "+" : "−"}${Math.abs(start.offset)} min`;
}

/** Today's slots in time order with their start minute (unknown ones last). */
export function timeline(m: Mode, sun: Record<SunEvent, string | null> | null | undefined): { slot: Slot; index: number; minute: number | null }[] {
  return m.slots.map((slot, index) => ({ slot, index, minute: startMinute(slot.start, sun) })).sort((a, b) => (a.minute ?? 9999) - (b.minute ?? 9999));
}

/** A ready-made mode: day at sunrise, evening before sunset, night at 23:00. */
export function starterSlots(scenes: string[]): Slot[] {
  const pick = (i: number) => scenes[Math.min(i, scenes.length - 1)];
  return [
    { start: { kind: "sun", event: "sunrise", offset: 0 }, scene: pick(0), fade: 60 },
    { start: { kind: "sun", event: "sunset", offset: -30 }, scene: pick(1), fade: 60 },
    { start: { kind: "clock", minute: 23 * 60 }, scene: pick(2), brightness: 0.2, fade: 120 },
  ];
}

/** Parts of the project that only change on Save (or with Preview on lights): the layout. */
export const LAYOUT_KEYS = ["name", "stage", "fps", "nodes", "fixtures", "zones", "floorplan"] as const;

/** `draft`'s scenes, modes and settings on top of `base`'s layout. */
export function withLayoutOf(base: Project, draft: Project): Project {
  const out: Record<string, unknown> = { ...draft };
  for (const k of LAYOUT_KEYS) out[k] = base[k];
  return out as unknown as Project;
}
