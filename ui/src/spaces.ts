// Spaces: buildings and floors as boxes on the stage (decision 0007). A strip belongs to the
// space whose box holds its centre, the same rule as the engine's `Project::space_of`. All pure.
import { pixelPositions, type Pt } from "./geometry";
import type { Fixture, LightState, Project, ProjectSpace, ScheduleStatus, SpaceLight, SpacePatch, Zone } from "./types";

export const SPACE_COLORS = ["#e3a33b", "#6aa8ff", "#58c98b", "#d27be0", "#ef7a6a", "#4fd1c5", "#c9b458", "#9aa7ff"];

export function spacesOf(p: Project): ProjectSpace[] {
  return p.spaces ?? [];
}

export function spaceById(p: Project, id: string | null | undefined): ProjectSpace | null {
  return id ? (spacesOf(p).find((s) => s.id === id) ?? null) : null;
}

export function inBox(s: ProjectSpace, q: Pt): boolean {
  return q[0] >= s.x && q[0] <= s.x + s.w && q[1] >= s.y && q[1] <= s.y + s.h;
}

/** The middle of a fixture's pixels' bounding box. */
export function fixtureCentre(f: Fixture): Pt | null {
  const pts = pixelPositions(f);
  const use = pts.length > 0 ? pts : f.points;
  if (use.length === 0) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const q of use) {
    x0 = Math.min(x0, q[0]);
    y0 = Math.min(y0, q[1]);
    x1 = Math.max(x1, q[0]);
    y1 = Math.max(y1, q[1]);
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

/** Id of the space a fixture is in, or null. */
export function spaceOf(p: Project, f: Fixture): string | null {
  const spaces = spacesOf(p);
  if (spaces.length === 0) return null;
  const c = fixtureCentre(f);
  return c ? (spaces.find((s) => inBox(s, c))?.id ?? null) : null;
}

/** Fixtures in a space; with null, every fixture. */
export function fixturesIn(p: Project, space: string | null): Fixture[] {
  return space === null ? p.fixtures : p.fixtures.filter((f) => spaceOf(p, f) === space);
}

/** The space a zone belongs to: where it was made, else where most of its strips are. */
export function zoneSpace(p: Project, z: Zone): string | null {
  if (z.space && spaceById(p, z.space)) return z.space;
  const counts = new Map<string | null, number>();
  for (const f of p.fixtures) if (f.zone === z.id) counts.set(spaceOf(p, f), (counts.get(spaceOf(p, f)) ?? 0) + 1);
  let best: [string | null, number] = [null, 0];
  for (const [s, n] of counts) if (n > best[1]) best = [s, n];
  return best[0];
}

/** Zones of a space; with null, every zone. */
export function zonesIn(p: Project, space: string | null): Zone[] {
  const zones = p.zones ?? [];
  return space === null ? zones : zones.filter((z) => zoneSpace(p, z) === space);
}

/**
 * The stage that just holds every space (and any strip in no space), from 0, 0. The house scene
 * is drawn across the stage, so changing it stretches that scene: only done when asked, never as
 * a side effect of drawing or moving a space.
 */
export function fittedStage(p: Project): { width: number; height: number } {
  const spaces = spacesOf(p);
  if (spaces.length === 0) return p.stage;
  let [w, h] = [1, 1];
  for (const s of spaces) [w, h] = [Math.max(w, s.x + s.w), Math.max(h, s.y + s.h)];
  for (const f of p.fixtures) {
    if (spaceOf(p, f) !== null) continue;
    for (const [x, y] of pixelPositions(f).length > 0 ? pixelPositions(f) : f.points) [w, h] = [Math.max(w, x), Math.max(h, y)];
  }
  return { width: Math.ceil(w), height: Math.ceil(h) };
}

/** Grow or shrink the stage to just hold every space (see `fittedStage`). */
export function fitStageToSpaces(p: Project): Project {
  const st = fittedStage(p);
  return st.width === p.stage.width && st.height === p.stage.height ? p : { ...p, stage: st };
}

/** Does the space reach past the stage (where the house scene is drawn)? */
export function outsideStage(p: Project, s: ProjectSpace): boolean {
  return s.x < 0 || s.y < 0 || s.x + s.w > p.stage.width || s.y + s.h > p.stage.height;
}

/** A box from two corners, in whole centimetres. */
export function boxFrom(a: Pt, b: Pt): { x: number; y: number; w: number; h: number } {
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return { x: Math.round(x0), y: Math.round(y0), w: Math.max(1, Math.round(x1 - x0)), h: Math.max(1, Math.round(y1 - y0)) };
}

export function addSpace(p: Project, box: { x: number; y: number; w: number; h: number }, name?: string): { project: Project; id: string } {
  const spaces = spacesOf(p);
  const taken = new Set(spaces.map((s) => s.id));
  let n = 1;
  while (taken.has(`space${n}`)) n++;
  const id = `space${n}`;
  const space: ProjectSpace = {
    id,
    name: name || `Space ${spaces.length + 1}`,
    color: SPACE_COLORS[spaces.length % SPACE_COLORS.length],
    ...box,
  };
  return { project: { ...p, spaces: [...spaces, space] }, id };
}

export function updateSpace(p: Project, id: string, change: Partial<Omit<ProjectSpace, "id">>): Project {
  return { ...p, spaces: spacesOf(p).map((s) => (s.id === id ? { ...s, ...change } : s)) };
}

/** Move a space with every strip in it (and its floor plan, if it has one). */
export function moveSpace(p: Project, id: string, dx: number, dy: number): Project {
  const s = spaceById(p, id);
  if (!s || (dx === 0 && dy === 0)) return p;
  const inside = new Set(fixturesIn(p, id).map((f) => f.id));
  const r = (v: number) => Math.round(v * 100) / 100;
  const moved: Project = {
    ...p,
    fixtures: p.fixtures.map((f) => (inside.has(f.id) ? { ...f, points: f.points.map(([x, y]) => [r(x + dx), r(y + dy)] as Pt) } : f)),
    spaces: spacesOf(p).map((x) => (x.id === id ? { ...x, x: r(x.x + dx), y: r(x.y + dy) } : x)),
  };
  return moved;
}

/** Remove a space's box. Its strips stay where they are; its zones are no longer tied to it. */
export function removeSpace(p: Project, id: string): Project {
  const spaces = spacesOf(p).filter((s) => s.id !== id);
  const zones = (p.zones ?? []).map((z) => {
    if (z.space !== id) return z;
    const { space: _drop, ...rest } = z;
    void _drop;
    return rest;
  });
  const out: Project = { ...p, zones };
  if (spaces.length > 0) out.spaces = spaces;
  else delete out.spaces;
  return out;
}

/** The space's box as [x0, y0, x1, y1], for fitting the view. */
export function spaceBounds(s: ProjectSpace): [number, number, number, number] {
  return [s.x, s.y, s.x + s.w, s.y + s.h];
}

// ---------- A space's light, in the shape of the house's ----------

/** A change to the lights as the pages send it (the house's fields). */
export type LightPatch = Omit<Partial<LightState>, "spaces"> & { resume?: boolean; fade?: number; spaces?: Record<string, SpacePatch> };

/** Does the space show a scene or mode of its own (rather than the house's)? */
export function ownLook(light: LightState, id: string): boolean {
  const s = light.spaces?.[id];
  return !!s && (!!s.scene_id || !!s.mode);
}

/**
 * The space's light shaped like the house's, so the house's cards can show and change it: its own
 * on/off, brightness, scene, mode and hold. A space that follows the house has no scene or mode.
 */
export function spaceLight(light: LightState, id: string): LightState {
  const s: SpaceLight = light.spaces?.[id] ?? { on: true, brightness: 1, fade: light.fade };
  return {
    ...light,
    on: s.on,
    brightness: s.brightness,
    scene_id: s.scene_id ?? null,
    mode: s.mode ?? null,
    override_until: s.override_until ?? null,
    fade: s.fade,
  };
}

/** A house-shaped change turned into a change of one space (scene, mode, on/off, brightness). */
export function toSpacePatch(id: string, patch: LightPatch): LightPatch {
  const { on, brightness, scene_id, mode, resume, fade, zones, default_fade } = patch;
  const sp: SpacePatch = {};
  if (on !== undefined) sp.on = on;
  if (brightness !== undefined) sp.brightness = brightness;
  if (scene_id !== undefined) sp.scene_id = scene_id;
  if (mode !== undefined) sp.mode = mode;
  if (resume) sp.resume = true;
  const out: LightPatch = { spaces: { [id]: sp } };
  if (fade !== undefined) out.fade = fade;
  if (zones !== undefined) out.zones = zones;
  if (default_fade !== undefined) out.default_fade = default_fade;
  return out;
}

/** The schedule as one space sees it: its own mode's slot, or nothing when it has none. */
export function spaceSchedule(schedule: ScheduleStatus | null, id: string): ScheduleStatus | null {
  if (!schedule) return null;
  const own = schedule.spaces?.[id];
  const empty = { mode: null, slot: null, scene: null, since: null, next_slot: null, next_at: null, override_until: null, instead: false, problem: null };
  return { ...schedule, ...(own ?? empty), now: schedule.now, sun: schedule.sun, spaces: undefined };
}

/** Optimistic local merge of a change (the engine's answer replaces it a moment later). */
export function mergeLight(light: LightState, patch: LightPatch): LightState {
  const { spaces, resume: _r, ...rest } = patch;
  void _r;
  const next: LightState = { ...light, ...rest };
  if (spaces) {
    const all = { ...(light.spaces ?? {}) };
    for (const [id, sp] of Object.entries(spaces)) {
      const cur: SpaceLight = all[id] ?? { on: true, brightness: 1, fade: light.fade };
      const merged: SpaceLight = { ...cur };
      if (sp.on !== undefined) merged.on = sp.on;
      if (sp.brightness !== undefined) merged.brightness = sp.brightness;
      if (sp.scene_id !== undefined) merged.scene_id = sp.scene_id;
      if (sp.scene_id === null) merged.mode = null;
      if (sp.mode !== undefined) merged.mode = sp.mode;
      all[id] = merged;
    }
    next.spaces = all;
  }
  return next;
}
