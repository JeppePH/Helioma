import { describe, expect, it } from "vitest";
import type { ColorPoint, Rgb, SignalsView } from "../types";
import { addPoint, barRange, changeSignal, colorAtValue, newColorFollow, stopsNow } from "./colorFollow";

const blue: Rgb = [0.4, 0.6, 1];
const black: Rgb = [0, 0, 0];
const evening: ColorPoint[] = [
  { at: 22, color: black },
  { at: 20, color: blue, fade: 0.5 },
];
const view = (signals: Record<string, number>): SignalsView =>
  ({ now: 1000, signals: Object.fromEntries(Object.entries(signals).map(([k, value]) => [k, { value, updated: 1000, source: "x" }])) }) as unknown as SignalsView;

// The same cases as the color_at() tests in engine/src/generators.rs.
describe("colours that follow a signal", () => {
  it("reaches each colour at its time and holds the last one past midnight", () => {
    expect(colorAtValue(evening, 20, 24)).toEqual(blue);
    expect(colorAtValue(evening, 21, 24)![2]).toBeCloseTo(0.5);
    expect(colorAtValue(evening, 19.75, 24)![2]).toBeCloseTo(0.5);
    for (const h of [22, 0, 3, 12, 19.5]) expect(colorAtValue(evening, h, 24)).toEqual(black);
    expect(colorAtValue([], 0, 24)).toBeNull();
  });

  it("holds the end colours of a signal that doesn't go round", () => {
    const pts: ColorPoint[] = [{ at: 25, color: blue }, { at: -5, color: black }, { at: 30, color: black, fade: 0 }];
    expect(colorAtValue(pts, -20, null)).toEqual(black);
    expect(colorAtValue(pts, 10, null)![2]).toBeCloseTo(0.5);
    expect(colorAtValue(pts, 29.9, null)).toEqual(blue);
    expect(colorAtValue(pts, 99, null)).toEqual(black);
  });

  it("shows the stop's own colour while the signal has no value", () => {
    const stops = [{ pos: 0, color: blue, follow: { signal: "sensor.x", points: [{ at: 1, color: black }] } }];
    expect(stopsNow(stops, view({}))[0].color).toEqual(blue);
    expect(stopsNow(stops, view({ "sensor.x": 5 }))[0].color).toEqual(black);
  });

  it("starts without changing the light, over a range that fits the signal", () => {
    expect(newColorFollow("time.hour", blue, view({ "time.hour": 19.2 })).points).toEqual([{ at: 20, color: blue, fade: 0.5 }]);
    expect(newColorFollow("weather.cloud_cover", blue, null).points.map((p) => p.at)).toEqual([0, 100]);
    expect(newColorFollow("sensor.co2", blue, view({ "sensor.co2": 620 })).points.map((p) => p.at)).toEqual([0, 2000]);
  });

  it("keeps the colours when the signal is replaced", () => {
    const f = changeSignal({ signal: "time.hour", points: evening }, "weather.cloud_cover", null);
    expect(f.points).toEqual([{ at: 0, color: blue }, { at: 100, color: black }]);
    expect(changeSignal(f, "weather.wind_direction", null).points.map((p) => p.at)).toEqual([0, 180]);
  });

  it("adds a point after the last, never on one that is taken", () => {
    const at = (signal: string, ...v: number[]) => addPoint({ signal, points: v.map((x) => ({ at: x, color: blue })) }).map((p) => p.at);
    expect(at("time.hour", 20)).toEqual([20, 22]);
    expect(at("time.hour", 0, 22)).toEqual([0, 0.5, 22]);
    expect(at("weather.temperature", -5, 25)).toEqual([-5, 25, 55]);
  });

  it("covers the points on the bar", () => {
    expect(barRange({ signal: "time.hour", points: evening })).toEqual([0, 24]);
    expect(barRange({ signal: "sensor.x", points: [{ at: 0, color: blue }, { at: 100, color: blue }] })).toEqual([0, 100]);
    expect(barRange({ signal: "sensor.x", points: [{ at: 5, color: blue }] })).toEqual([4, 6]);
  });
});
