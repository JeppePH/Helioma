import type { Place, Project } from "./types";

/** "Aarhus, Central Jutland, Denmark" without repeats. */
export function placeLabel(p: Place): string {
  return p.detail ? `${p.name}, ${p.detail}` : p.name;
}

/** Great-circle distance in km. */
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round = (x: number) => Math.round(x * 10000) / 10000;

/**
 * Use `place` as the site. The time zone follows the place when it differs from the zone in use now
 * (the project's, else this PC's), so sun times and clock slots stay right for a site elsewhere.
 */
export function applyPlace(p: Project, place: Place, pcZone: string): { project: Project; timezone?: string } {
  const next: Project = {
    ...p,
    site: { latitude: round(place.latitude), longitude: round(place.longitude) },
    place: placeLabel(place),
  };
  const inUse = p.timezone ?? pcZone;
  if (place.timezone && place.timezone !== inUse) {
    next.timezone = place.timezone;
    return { project: next, timezone: place.timezone };
  }
  return { project: next };
}
