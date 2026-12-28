import { describe, expect, it } from "vitest";
import type { Pt } from "../geometry";
import { straighten, underLine } from "./testLine";

const row = (y: number): { px: Pt[] } => ({ px: [0, 25, 50, 75, 100].map((x): Pt => [x, y]) });

describe("underLine", () => {
  it("counts the LEDs and strips a line crosses", () => {
    expect(underLine({ a: [50, 0], b: [50, 30], width: 5 }, [row(10), row(20), row(90)])).toEqual({ leds: 2, strips: 2 });
    expect(underLine({ a: [50, 0], b: [50, 30], width: 60 }, [row(10)])).toEqual({ leds: 3, strips: 1 });
  });

  it("ends where the line ends", () => {
    expect(underLine({ a: [50, 0], b: [50, 5], width: 5 }, [row(10)])).toEqual({ leds: 0, strips: 0 });
  });
});

describe("straighten", () => {
  it("keeps the line on the nearest 45° step", () => {
    const [x, y] = straighten([10, 10], [110, 18]);
    expect([Math.round(x), Math.round(y)]).toEqual([110, 10]);
    const [u, v] = straighten([0, 0], [50, 54]);
    expect(u).toBeCloseTo(v);
  });
});
