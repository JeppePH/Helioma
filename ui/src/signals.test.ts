import { describe, expect, it } from "vitest";
import { compass, curve, driftOnPlan, fresh, mapBinding, signalNames, startCurve, windFromForPlan } from "./signals";
import { newLink } from "./create/SignalLink";
import type { Binding, SignalsView } from "./types";

const b: Binding = { id: "b", enabled: true, signal: "sensor.lux", target: { kind: "brightness" }, in_min: 0, in_max: 500, out_min: 1, out_max: 0.2 };

describe("signals", () => {
  it("maps like the engine, clamped and reversible", () => {
    expect(mapBinding(b, 250)).toBeCloseTo(0.6);
    expect(mapBinding(b, -10)).toBe(1);
    expect(mapBinding(b, 9999)).toBeCloseTo(0.2);
  });

  it("knows fresh values and offers sensor names", () => {
    const v: SignalsView = { signals: { "sensor.lux": { value: 3, updated: 100, source: "mqtt" } }, inputs: { weather: { enabled: false, ok: false, error: null, updated: null }, mqtt: { enabled: false, ok: false, error: null, updated: null } }, now: 200 };
    expect(fresh(v, "sensor.lux")).toBe(3);
    expect(fresh({ ...v, now: 100 + 4 * 3600 }, "sensor.lux")).toBeNull();
    expect(signalNames(v, ["door"])).toContain("sensor.door");
  });

  it("follows curves like the engine, wrapping the clock round midnight", () => {
    const pts: [number, number][] = [[6, 2200], [12, 5000], [22, 2000]];
    expect(curve(pts, 9, 24)).toBeCloseTo(3600);
    expect(curve(pts, 2, 24)).toBeCloseTo(2100);
    expect(curve(pts, 23, 24)).toBeCloseTo(2025);
    expect(curve(pts, 2, null)).toBe(2200);
    expect(mapBinding({ ...b, signal: "time.hour", points: pts }, 2)).toBeCloseTo(2100);
    expect(startCurve(b, "sensor.lux")).toEqual([[0, 1], [250, 0.6], [500, 0.2]]);
  });

  it("wind direction wraps through north", () => {
    const pts: [number, number][] = [[90, 0], [270, 100]];
    expect(mapBinding({ ...b, signal: "weather.wind_direction", points: pts }, 0)).toBeCloseTo(50);
    expect(mapBinding({ ...b, signal: "weather.wind_direction", points: pts }, 360)).toBeCloseTo(50);
    expect(compass(0)).toBe("N");
    expect(compass(250)).toBe("W");
    expect(compass(-45)).toBe("NW");
    expect(compass(350)).toBe("N");
  });
});

describe("link shapes", () => {
  const b = { in_min: 0, in_max: 100, out_min: 0, out_max: 1 };
  it("match the engine: linear, smooth, steps and invert", () => {
    expect(mapBinding(b, 25)).toBe(0.25);
    expect(mapBinding({ ...b, shape: "smooth" }, 25)).toBeCloseTo(0.15625);
    expect(mapBinding({ ...b, shape: "steps", steps: 3 }, 10)).toBe(0);
    expect(mapBinding({ ...b, shape: "steps", steps: 3 }, 50)).toBe(0.5);
    expect(mapBinding({ ...b, shape: "steps", steps: 3 }, 100)).toBe(1);
    expect(mapBinding({ ...b, out_min: 1, out_max: 0 }, 25)).toBe(0.75);
  });

  it("turns a wind bearing onto the plan like the engine", () => {
    // Up is north: from the west blows right (0), from the north blows down (90).
    expect(driftOnPlan(270, true, 0)).toBe(0);
    expect(driftOnPlan(0, true, 0)).toBe(90);
    // North to the right of up: from the west blows down.
    expect(driftOnPlan(270, true, 90)).toBe(90);
    expect(driftOnPlan(30, false, 90)).toBe(30);
    for (const north of [0, 35, 90, 270]) for (const plan of [0, 45, 90, 200]) expect(driftOnPlan(windFromForPlan(plan, north), true, north)).toBe(plan);
  });

  it("links a direction to the wind all the way round", () => {
    const dir = { key: "drift_angle", label: "Wind from", min: 0, max: 360, unit: "°" };
    expect(newLink("weather.wind_direction", dir, 90)).toEqual({ signal: "weather.wind_direction", in_min: 0, in_max: 360, out_min: 0, out_max: 360 });
  });
});
