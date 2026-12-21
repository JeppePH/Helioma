import { describe, expect, it } from "vitest";
import { lightsValue } from "../signals";
import type { Project, Scene, SignalsView, SimView } from "../types";
import { addDays, advance, frameLabel, minuteOf, minutesPerSecond, shownSignals, skyGradient, startSettings, toRequest, whyLinks } from "./simulate";

describe("day simulator helpers", () => {
  it("starts at the engine's local time", () => {
    const s = startSettings("2026-12-16 18:42:10");
    expect(s.date).toBe("2026-12-16");
    expect(s.minute).toBe(18 * 60 + 42);
  });

  it("shows linked settings the simulated signals, not the eased live ones", () => {
    const cloud = (value: number, updated: number) => ({ "weather.cloud_cover": { value, updated, source: "x" } });
    const real = { signals: cloud(100, 1000), smooth: { ...cloud(100, 1000), "weather.cloud_cover~5000": cloud(99, 1000)["weather.cloud_cover"] }, now: 1000 } as unknown as SignalsView;
    // Another date: the readings count as current at the simulated moment.
    const view = { unix: 9_000_000, signals: cloud(29, 9_000_000) } as unknown as SimView;
    expect(lightsValue(shownSignals(real, view), "weather.cloud_cover")).toBe(29);
    expect(lightsValue(shownSignals(real, view), "weather.cloud_cover", 5)).toBe(29);
    expect(lightsValue(shownSignals(real, null), "weather.cloud_cover")).toBe(100);
  });

  it("builds the request, with the mode only when picked", () => {
    const s = { date: "2026-06-21", minute: 390.7, preset: null, signals: { "weather.cloud_cover": 90 } };
    expect(toRequest(s)).toEqual({ at: "2026-06-21T06:30", signals: { "weather.cloud_cover": 90 } });
    expect(toRequest({ ...s, mode: null }).mode).toBeNull();
    expect(toRequest({ ...s, mode: "home" }).mode).toBe("home");
  });

  it("rolls over midnight and month ends", () => {
    const s = { date: "2026-12-31", minute: 1430, preset: null, signals: {} };
    expect(advance(s, 20)).toMatchObject({ date: "2027-01-01", minute: 10 });
    expect(advance({ ...s, date: "2026-03-01", minute: 5 }, -10)).toMatchObject({ date: "2026-02-28", minute: 1435 });
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("plays a day in the chosen real minutes", () => {
    expect(minutesPerSecond(1) * 60).toBe(1440);
    expect(minutesPerSecond(5) * 300).toBeCloseTo(1440);
  });

  it("labels the frame", () => {
    expect(frameLabel({ date: "2026-01-13", minute: 390, preset: "cloudy", signals: {} })).toBe("Tue 13 Jan, 06:30, cloudy");
    expect(frameLabel({ date: "2026-01-13", minute: 390, preset: null, signals: {} })).toContain("weather as now");
  });

  it("draws the sky from sun times", () => {
    expect(minuteOf("07:05")).toBe(425);
    expect(minuteOf(null)).toBeNull();
    const g = skyGradient({ dawn: "07:00", sunrise: "08:00", noon: "12:00", sunset: "16:00", dusk: "17:00" });
    expect(g).toMatch(/^linear-gradient/);
    expect(g).toContain("33.33%"); // sunrise at 08:00
    expect(skyGradient(null)).toBe("#1b1e24");
  });

  it("explains linked settings with the simulated signal values", () => {
    const project = {
      bindings: [
        { id: "b", enabled: true, signal: "sensor.lux", target: { kind: "brightness" }, in_min: 0, in_max: 100, out_min: 1, out_max: 0.5 },
      ],
    } as unknown as Project;
    const scene = {
      layers: [
        {
          id: "l",
          name: "Warm white",
          enabled: true,
          generator: { kind: "kelvin", kelvin: 2700 },
          blend: "normal",
          opacity: 1,
          follow: [{ param: "kelvin", signal: "time.hour", in_min: 0, in_max: 0, out_min: 0, out_max: 0, points: [[6, 2200], [12, 5000]] }],
        },
      ],
    } as unknown as Scene;
    const view = {
      signals: { "time.hour": { value: 9, updated: 0, source: "clock", unit: "h" }, "sensor.lux": { value: 50, updated: 0, source: "simulated" } },
    } as unknown as SimView;
    const lines = whyLinks(project, scene, view);
    expect(lines[0]).toEqual({ label: "Warm white: kelvin", detail: "3,600 ← Time of day 09:00" });
    expect(lines[1].detail).toBe("×0.75 ← lux 50");
    const sky = { layers: [{ id: "s", name: "Sky", enabled: true, generator: { kind: "sky", sun_side: 0.7, night: 0.5, cloud_effect: 0.7 }, blend: "normal", opacity: 1 }] } as unknown as Scene;
    const skyView = {
      signals: { "sun.elevation": { value: -3.2, updated: 0, source: "sun" }, "sun.azimuth": { value: 310, updated: 0, source: "sun" } },
    } as unknown as SimView;
    expect(whyLinks({ north: 20 } as Project, sky, skyView)[0]).toEqual({ label: "Sky: sky", detail: "sun -3° below the horizon, NW, clouds unknown, north 20°" });
  });
});
