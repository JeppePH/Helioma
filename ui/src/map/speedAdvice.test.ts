import { describe, expect, it } from "vitest";
import { nodeMaxHz, speedAdvice } from "./speedAdvice";

it("knows the fastest refresh per universes per output", () => {
  expect([1, 2, 3, 4].map(nodeMaxHz)).toEqual([185, 95, 64, 48]);
});

describe("speedAdvice", () => {
  it("wants a node in Sync mode below the frame rate", () => {
    expect(speedAdvice({ hz: 60, max_hz: 95, sync_mode: true }, 40)).toMatchObject({ warn: true });
    expect(speedAdvice({ hz: 40, max_hz: 95, sync_mode: true }, 40)).toMatchObject({ warn: true });
    const ok = speedAdvice({ hz: 30, max_hz: 95, sync_mode: true }, 40);
    expect(ok.warn).toBe(false);
    expect(ok.text).toContain("30 Hz");
  });
  it("wants a timed node at the frame rate", () => {
    const a = speedAdvice({ hz: 60, max_hz: 95, sync_mode: false }, 40);
    expect(a.warn).toBe(false);
    expect(a.text).toContain("same as Helioma's 40 fps");
  });
  it("says when the strips are too long for the speed", () => {
    expect(speedAdvice({ hz: 60, max_hz: 48, sync_mode: false }, 40)).toEqual({
      text: "With this strip length the node can do at most 48 Hz.",
      warn: true,
    });
  });
});
