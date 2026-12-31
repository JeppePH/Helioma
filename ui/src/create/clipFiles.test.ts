import { describe, expect, it } from "vitest";
import { evenSteps, frameSize, packFrames, storedFps } from "./clipFiles";

describe("clips from files", () => {
  it("stores frames small, in sizes that halve evenly", () => {
    expect(frameSize(1920, 1080, 640)).toEqual([640, 368]);
    expect(frameSize(1080, 1920, 640)).toEqual([368, 640]);
    // Never larger than the file, never nothing.
    expect(frameSize(320, 240, 640)).toEqual([320, 240]);
    expect(frameSize(4000, 10, 640)).toEqual([640, 16]);
  });

  it("keeps the frame rate up to 30 and divides higher ones evenly", () => {
    expect(storedFps(23.976)).toBeCloseTo(23.976);
    expect(storedFps(30)).toBe(30);
    expect(storedFps(50)).toBe(25);
    expect(storedFps(59.94)).toBeCloseTo(29.97);
    expect(storedFps(120)).toBe(30);
    expect(storedFps(NaN)).toBe(25);
    expect(storedFps(0.1)).toBe(0.5);
  });

  it("gives every frame of an animation its time", () => {
    expect(evenSteps([100, 100, 100])).toEqual({ fps: 10, frames: [0, 1, 2] });
    // The second is held twice as long.
    expect(evenSteps([100, 200, 100]).frames).toEqual([0, 1, 1, 2]);
    // No time given: 100 ms, as browsers do.
    expect(evenSteps([0, 0]).fps).toBeCloseTo(10);
    expect(evenSteps([20, 20, 20]).fps).toBeLessThanOrEqual(34);
  });

  it("packs frames with their length", async () => {
    const b = new Uint8Array(await packFrames([new Blob(["abc"]), new Blob(["d"])]).arrayBuffer());
    expect([...b]).toEqual([3, 0, 0, 0, 97, 98, 99, 1, 0, 0, 0, 100]);
  });
});
