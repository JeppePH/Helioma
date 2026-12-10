import { describe, expect, it } from "vitest";
import { applyPlace, distanceKm, placeLabel } from "./location";
import type { Place, Project } from "./types";

const base = { version: 1, nodes: [], fixtures: [] } as unknown as Project;
const aarhus: Place = { name: "Aarhus", detail: "Central Jutland, Denmark", latitude: 56.156741, longitude: 10.210763, timezone: "Europe/Copenhagen" };

describe("location", () => {
  it("labels a place", () => {
    expect(placeLabel(aarhus)).toBe("Aarhus, Central Jutland, Denmark");
    expect(placeLabel({ ...aarhus, detail: "" })).toBe("Aarhus");
  });

  it("sets the site and keeps the zone when it already matches", () => {
    const r = applyPlace(base, aarhus, "Europe/Copenhagen");
    expect(r.project.site).toEqual({ latitude: 56.1567, longitude: 10.2108 });
    expect(r.project.place).toBe("Aarhus, Central Jutland, Denmark");
    expect(r.project.timezone).toBeUndefined();
    expect(r.timezone).toBeUndefined();
  });

  it("moves the zone to a place elsewhere", () => {
    const r = applyPlace({ ...base, timezone: "Europe/Copenhagen" }, { ...aarhus, name: "Lisbon", timezone: "Europe/Lisbon" }, "Europe/Copenhagen");
    expect(r.project.timezone).toBe("Europe/Lisbon");
    expect(r.timezone).toBe("Europe/Lisbon");
  });

  it("measures distance", () => {
    // Copenhagen to Aarhus is about 157 km.
    expect(distanceKm(55.6761, 12.5683, 56.1567, 10.2108)).toBeGreaterThan(150);
    expect(distanceKm(55.6761, 12.5683, 56.1567, 10.2108)).toBeLessThan(165);
  });
});
