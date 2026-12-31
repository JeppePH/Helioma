import { describe, expect, it } from "vitest";
import { KNOWN_SIGNALS } from "../signals";
import { LOOKS } from "./looks";

describe("premade scenes", () => {
  it("offers at most eight, simple and layered", () => {
    expect(LOOKS.length).toBeLessThanOrEqual(8);
    expect(LOOKS.some((l) => l.kind === "simple")).toBe(true);
    expect(LOOKS.some((l) => l.kind === "layered")).toBe(true);
    expect(new Set(LOOKS.map((l) => l.name)).size).toBe(LOOKS.length);
  });

  it("links only known signals to settings the layer has", () => {
    for (const look of LOOKS) {
      const links = look.scene.layers.flatMap((l) => (l.follow ?? []).map((f) => ({ l, f })));
      if (look.kind === "layered") {
        expect(look.scene.layers.length).toBeGreaterThan(1);
        expect(links.length).toBeGreaterThan(0);
      }
      for (const { l, f } of links) {
        expect(KNOWN_SIGNALS.map((k) => k.name)).toContain(f.signal);
        if (f.param !== "opacity") expect(typeof (l.generator as unknown as Record<string, unknown>)[f.param]).toBe("number");
      }
    }
  });
});
