// Spaces: buildings and floors as boxes on the stage (decision 0007). A strip belongs to the
// space whose box holds its centre, the same rule as the engine's `Project::space_of`. All pure.
import { pixelPositions, type Pt } from "./geometry";
import type { Fixture, LightState, Project, ProjectSpace, ScheduleStatus, SpaceLight, SpacePatch, Zone, ZoneLight, ZonePatch } from "./types";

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

/** The space a zone belongs to: where it was made, else where its area or most of its strips are. */
export function zoneSpace(p: Project, z: Zone): string | null {
  if (z.space && spaceById(p, z.space)) return z.space;
  const { area } = z;
  if (area) return spacesOf(p).find((s) => inBox(s, [area.x, area.y]))?.id ?? null;
  const counts = new Map<string | null, number>();
  for (const f of p.fixtures) if (f.zone === z.id) counts.set(spaceOf(p, f), (counts.get(spaceOf(p, f)) ?? 0) + 1);
  let best: [string | null, number] = [null, 0];
  for (const [s, n] of counts) if (n > best[1]) best = [s, n];
  return best[0];
}

/** Strips outside every space, in a project that has spaces. */
export function fixturesOutside(p: Project): Fixture[] {
  return spacesOf(p).length === 0 ? [] : p.fixtures.filter((f) => spaceOf(p, f) === null);
}

/** Tie a zone to the space it lies in now: where its area is, else where most of its strips are. */
export function homeZone(p: Project, id: string): Project {
  return {
    ...p,
    zones: (p.zones ?? []).map((z) => {
      if (z.id !== id) return z;
      const { space: old, ...rest } = z;
      const now = zoneSpace(p, rest);
      // An empty zone, or one between the spaces, stays where it was.
      return now ? { ...rest, space: now } : old ? z : rest;
    }),
  };
}

/** Zones of a space; with null, every zone. */
export function zonesIn(p: Project, space: string | null): Zone[] {
  const zones = p.zones ?? [];
  return space === null ? zones : zones.filter((z) => zoneSpace(p, z) === space);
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

/** Move a space with every strip and zone area in it (and its floor plan, if it has one). */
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
  if (p.zones) {
    moved.zones = p.zones.map((z) =>
      z.area && inBox(s, [z.area.x, z.area.y]) ? { ...z, area: { ...z.area, x: r(z.area.x + dx), y: r(z.area.y + dy) } } : z,
    );
  }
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

/** The space's box as [x0, y0, x1, y1]. */
export function spaceBounds(s: ProjectSpace): [number, number, number, number] {
  return [s.x, s.y, s.x + s.w, s.y + s.h];
}

// ---------- A space's light, in the shape of the house's ----------

/** A change to the lights as the pages send it (the house's fields). */
export type LightPatch = Omit<Partial<LightState>, "spaces" | "zone_lights"> & {
  fade?: number;
  spaces?: Record<string, SpacePatch>;
  zone_lights?: Record<string, ZonePatch>;
};

/** A zone's light until it is set: off, and warm white when turned on (as in the engine). */
export const ZONE_LIGHT: ZoneLight = { on: false, brightness: 1, kelvin: 3000, blend: "normal" };

export function zoneLight(light: LightState, id: string): ZoneLight {
  return light.zone_lights?.[id] ?? ZONE_LIGHT;
}

/** Does the space show a scene or mode of its own (rather than the house's)? */
export function ownLook(light: LightState, id: string): boolean {
  const s = light.spaces?.[id];
  return !!s && (!!s.scene_id || !!s.mode);
}

/**
 * The space's light shaped like the house's, so the house's cards can show and change it: its own
 * on/off, brightness, scene, and mode. Without a pick of its own it has the house's scene and mode.
 */
export function spaceLight(light: LightState, id: string): LightState {
  const s: SpaceLight = light.spaces?.[id] ?? { on: true, brightness: light.brightness, fade: light.fade };
  return {
    ...light,
    on: s.on,
    brightness: s.brightness,
    ...(ownLook(light, id) ? { scene_id: s.scene_id ?? null, mode: s.mode ?? null, by: s.by } : {}),
    fade: s.fade,
  };
}

/**
 * What every space shows, in the house's shape: its scene and mode when they all have the same.
 * `same` is false when they differ; the house's own pick then says little.
 */
export function allSpaces(p: Project, light: LightState): { light: LightState; same: boolean } {
  const looks = spacesOf(p).map((s) => spaceLight(light, s.id));
  if (looks.length === 0) return { light, same: true };
  const [first] = looks;
  const same = looks.every((l) => l.scene_id === first.scene_id && l.mode === first.mode);
  return { light: same ? { ...light, scene_id: first.scene_id, mode: first.mode, by: first.by } : light, same };
}

/**
 * The light of a home that is one canvas: no spaces, or a single one. The space's own on/off and
 * brightness (Home Assistant can set them) show in the one switch and slider.
 */
export function oneLight(p: Project, light: LightState): LightState {
  const [only] = spacesOf(p);
  if (!only) return light;
  const s = spaceLight(light, only.id);
  return { ...s, on: light.on && s.on };
}

/** A pick or switch for every space: also ends the modes spaces run by themselves (Manual). */
export function toAll(p: Project, light: LightState, patch: LightPatch): LightPatch {
  const spaces: Record<string, SpacePatch> = {};
  if (patch.mode === null) for (const s of spacesOf(p)) if (light.spaces?.[s.id]?.mode) spaces[s.id] = { mode: null };
  const [only, second] = spacesOf(p);
  if (patch.on && only && !second) spaces[only.id] = { ...spaces[only.id], on: true };
  return Object.keys(spaces).length > 0 ? { ...patch, spaces: { ...spaces, ...patch.spaces } } : patch;
}

/** A house-shaped change turned into a change of one space (scene, mode, on/off, brightness). */
export function toSpacePatch(id: string, patch: LightPatch): LightPatch {
  const { on, brightness, scene_id, mode, fade, zone_lights, default_fade } = patch;
  const sp: SpacePatch = {};
  if (on !== undefined) sp.on = on;
  if (brightness !== undefined) sp.brightness = brightness;
  if (scene_id !== undefined) sp.scene_id = scene_id;
  if (mode !== undefined) sp.mode = mode;
  const out: LightPatch = { spaces: { [id]: sp } };
  if (fade !== undefined) out.fade = fade;
  if (zone_lights !== undefined) out.zone_lights = zone_lights;
  if (default_fade !== undefined) out.default_fade = default_fade;
  return out;
}

/** The schedule as one space sees it: its own mode's slot, the house's when the house's mode runs there, or nothing. */
export function spaceSchedule(schedule: ScheduleStatus | null, light: LightState, id: string): ScheduleStatus | null {
  if (!schedule || !ownLook(light, id)) return schedule;
  const own = schedule.spaces?.[id];
  const empty = { mode: null, slot: null, scene: null, since: null, next_slot: null, next_at: null, instead: false, problem: null };
  return { ...schedule, ...(own ?? empty), now: schedule.now, sun: schedule.sun, spaces: undefined };
}

/** Optimistic local merge of a change (the engine's answer replaces it a moment later). */
export function mergeLight(light: LightState, patch: LightPatch): LightState {
  const { spaces, zone_lights, ...rest } = patch;
  const next: LightState = { ...light, ...rest };
  // The house's brightness is every space's, and that of the strips outside them.
  if (rest.brightness !== undefined) {
    const b = rest.brightness;
    if (rest.outside === undefined) delete next.outside;
    if (next.spaces) next.spaces = Object.fromEntries(Object.entries(next.spaces).map(([id, s]) => [id, { ...s, brightness: b }]));
  }
  // A scene picked by hand ends the mode, as in the engine.
  if (rest.scene_id !== undefined && rest.mode === undefined) next.mode = null;
  // A pick for the house reaches every space.
  if ((rest.scene_id || rest.mode) && next.spaces) {
    next.spaces = Object.fromEntries(Object.entries(next.spaces).map(([id, s]) => [id, { ...s, scene_id: null, mode: null }]));
  }
  // Turning everything off includes the zones; a zone can then be turned on by itself.
  if (rest.on === false && light.zone_lights) {
    next.zone_lights = Object.fromEntries(Object.entries(light.zone_lights).map(([id, z]) => [id, { ...z, on: false }]));
  }
  if (zone_lights) {
    const all = { ...(next.zone_lights ?? {}) };
    for (const [id, z] of Object.entries(zone_lights)) {
      all[id] = { ...(all[id] ?? ZONE_LIGHT), ...(z.kelvin !== undefined ? { scene_id: null } : {}), ...z };
    }
    next.zone_lights = all;
  }
  if (spaces) {
    const all = { ...(next.spaces ?? {}) };
    for (const [id, sp] of Object.entries(spaces)) {
      const cur: SpaceLight = all[id] ?? { on: true, brightness: next.brightness, fade: light.fade };
      const merged: SpaceLight = { ...cur };
      if (sp.on !== undefined) merged.on = sp.on;
      if (sp.brightness !== undefined) merged.brightness = sp.brightness;
      if (sp.scene_id !== undefined) merged.scene_id = sp.scene_id;
      if (sp.scene_id !== undefined) merged.mode = null;
      if (sp.mode !== undefined) {
        // Manual where the house's pick shows: keep that scene here.
        if (sp.mode === null && !merged.scene_id) merged.scene_id = next.scene_id;
        merged.mode = sp.mode;
      }
      all[id] = merged;
    }
    next.spaces = all;
  }
  return next;
}
