import { describe, expect, it } from "vitest";
import type { Rgb, TimeColor } from "../types";
import { addTime, colorAtTime, stopsAtTime } from "./generators";

const blue: Rgb = [0.4, 0.6, 1];
const black: Rgb = [0, 0, 0];
const times: TimeColor[] = [
  { minute: 22 * 60, color: black },
  { minute: 20 * 60, color: blue, fade: 30 },
];

// The same cases as stop_colours_through_the_day in engine/src/generators.rs.
describe("colours by time of day", () => {
  it("reaches each colour at its time and holds the last one past midnight", () => {
    expect(colorAtTime(times, 1200)).toEqual(blue);
    expect(colorAtTime(times, 1260)![2]).toBeCloseTo(0.5);
    expect(colorAtTime(times, 1185)![2]).toBeCloseTo(0.5);
    for (const m of [1320, 0, 180, 720, 1170]) expect(colorAtTime(times, m)).toEqual(black);
    expect(colorAtTime([], 0)).toBeNull();
  });

  it("switches at once with no fade", () => {
    const t = [{ minute: 1380, color: blue, fade: 0 }, { minute: 60, color: black, fade: 600 }];
    expect(colorAtTime(t, 1379)).toEqual(black);
    expect(colorAtTime(t, 1380)).toEqual(blue);
    expect(colorAtTime(t, 0)![2]).toBeCloseTo(0.5);
  });

  it("leaves stops without times alone", () => {
    const stops = [{ pos: 0, color: blue }, { pos: 1, color: blue, times }];
    expect(stopsAtTime(stops, 0).map((s) => s.color)).toEqual([blue, black]);
  });

  it("adds a time two hours after the last, never on one that is taken", () => {
    expect(addTime([{ minute: 1200, color: blue }]).map((t) => t.minute)).toEqual([1200, 1320]);
    expect(addTime([{ minute: 0, color: blue }, { minute: 1320, color: blue }]).map((t) => t.minute)).toEqual([0, 30, 1320]);
  });
});
