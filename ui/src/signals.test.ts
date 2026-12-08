import { describe, expect, it } from "vitest";
import { fresh, mapBinding, signalNames } from "./signals";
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
});
