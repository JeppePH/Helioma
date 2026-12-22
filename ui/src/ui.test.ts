import { describe, expect, it } from "vitest";
import { displayScale, parseTyped, readNumberBox, readTime, stepTime, typedValue } from "./ui";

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

describe("typing in a time box", () => {
  it("reads 24-hour times", () => {
    expect(readTime("19:30")).toBe(19 * 60 + 30);
    expect(readTime("19.30")).toBe(19 * 60 + 30);
    expect(readTime("1930")).toBe(19 * 60 + 30);
    expect(readTime("730")).toBe(7 * 60 + 30);
    expect(readTime("7")).toBe(7 * 60);
    expect(readTime("00:00")).toBe(0);
  });
  it("waits while the box isn't a time", () => {
    for (const t of ["", "19:", "19:3", "24:00", "25", "12:60", "7 pm"]) expect(readTime(t)).toBeNull();
  });
  it("allows 24:00 only where the day's end is a value", () => {
    expect(readTime("24:00", 1440)).toBe(1440);
    expect(readTime("24:01", 1440)).toBeNull();
  });
  it("steps to round times and wraps round midnight", () => {
    expect(stepTime(7 * 60 + 5, 1, 15)).toBe(7 * 60 + 15);
    expect(stepTime(7 * 60 + 5, -1, 15)).toBe(7 * 60);
    expect(stepTime(23 * 60 + 50, 1, 15)).toBe(0);
    expect(stepTime(0, -1, 15)).toBe(23 * 60 + 45);
    expect(stepTime(23 * 60 + 50, 1, 15, 1440)).toBe(1440);
    expect(stepTime(0, -1, 15, 1440)).toBe(0);
  });
});
