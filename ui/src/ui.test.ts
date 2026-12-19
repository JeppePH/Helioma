import { describe, expect, it } from "vitest";
import { displayScale, parseTyped, readNumberBox, typedValue } from "./ui";

describe("typing a slider value", () => {
  it("reads typed numbers", () => {
    expect(parseTyped("50")).toBe(50);
    expect(parseTyped("50 %")).toBe(50);
    expect(parseTyped("1,5")).toBe(1.5);
    expect(parseTyped("-3.2°")).toBe(-3.2);
    expect(parseTyped("abc")).toBeNull();
  });
  it("uses percent for % formats", () => {
    expect(displayScale((v) => `${Math.round(v * 100)}%`, 0.4)).toBe(100);
    expect(displayScale((v) => `${v.toFixed(2)}×`, 0.4)).toBe(1);
    expect(displayScale(undefined, 0.4)).toBe(1);
  });
  it("clamps and rounds", () => {
    expect(typedValue(50, { min: 0, max: 1, step: 0.01, scale: 100 })).toBe(0.5);
    expect(typedValue(250, { min: 0, max: 1, step: 0.01, scale: 100 })).toBe(1);
    expect(typedValue(-4, { min: 0, max: 10, step: 1, scale: 1 })).toBe(0);
    expect(typedValue(3.6, { min: 0, max: 10, step: 1, scale: 1 })).toBe(4);
    expect(typedValue(0.123, { min: 0, max: 1, step: 0.01, scale: 1 })).toBe(0.123);
  });
});

describe("typing in a number box", () => {
  it("waits while the box can't be read yet", () => {
    expect(readNumberBox("")).toBeNull();
    expect(readNumberBox("-")).toBeNull();
    expect(readNumberBox(".")).toBeNull();
  });
  it("reads a leading point as zero", () => {
    expect(readNumberBox(".2")).toBe(0.2);
    expect(readNumberBox(",5")).toBe(0.5);
    expect(readNumberBox("-.25")).toBe(-0.25);
    expect(readNumberBox("3.")).toBe(3);
  });
  it("clamps to the range", () => {
    expect(readNumberBox("150", 0, 100)).toBe(100);
    expect(readNumberBox("-2", 0, 100)).toBe(0);
  });
});
