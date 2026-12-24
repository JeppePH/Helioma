import { describe, expect, it } from "vitest";
import { dimming } from "./dimming";
import type { Binding, LightState, Project, SignalsView } from "./types";

const link = (signal: string, c: Partial<Binding> = {}): Binding => ({
  id: signal,
  enabled: true,
  signal,
  target: { kind: "brightness" },
  in_min: 0,
  in_max: 100,
  out_min: 0,
  out_max: 1,
  ...c,
});
const project = (...bindings: Binding[]) => ({ bindings, sensors: [{ id: "lux", name: "Hall sensor", topic: "" }] }) as unknown as Project;
const light = (c: Partial<LightState> = {}) => ({ on: true, brightness: 1, ...c }) as LightState;
const view = (values: Record<string, number>, now = 100) =>
  ({ signals: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value, updated: 100, source: "x" }])), now }) as unknown as SignalsView;
const text = (p: Project, l: LightState, v: SignalsView | null, space: string | null = null) => dimming(p, l, space, v)?.text ?? null;

describe("dimming under the Live fader", () => {
  const sun = project(link("sun.elevation"));

  it("says what the strips are dimmed to, and by what", () => {
    expect(text(sun, light(), view({ "sun.elevation": 60 }))).toBe("Dimmed to 60% by sun height");
    expect(text(sun, light({ brightness: 0.8 }), view({ "sun.elevation": 60 }))).toBe("Dimmed to 48% by sun height (60%)");
    expect(dimming(sun, light({ brightness: 0.8 }), null, view({ "sun.elevation": 60 }))?.why).toContain("80% × 60% = 48%");
  });

  it("names every link that dims, sensors by their own name", () => {
    const p = project(link("sun.elevation"), link("sensor.lux"), link("time.hour", { out_min: 1 }));
    expect(text(p, light(), view({ "sun.elevation": 60, "sensor.lux": 50, "time.hour": 12 }))).toBe("Dimmed to 30% by sun height (60%) and Hall sensor (50%)");
  });

  it("is silent when nothing dims", () => {
    expect(text(sun, light(), view({ "sun.elevation": 100 }))).toBeNull();
    expect(text(sun, light({ on: false }), view({ "sun.elevation": 60 }))).toBeNull();
    expect(text(project(link("sun.elevation", { enabled: false })), light(), view({ "sun.elevation": 60 }))).toBeNull();
    // Missing or stale signals have no effect in the engine either.
    expect(text(sun, light(), null)).toBeNull();
    expect(text(sun, light(), view({ "sun.elevation": 60 }, 100 + 4 * 3600))).toBeNull();
  });

  it("counts the house's fader for a space that follows the house", () => {
    const v = view({ "sun.elevation": 60 });
    const spaces = (own: string | null) => light({ brightness: 0.5, spaces: { g: { on: true, brightness: 1, scene_id: own, mode: null, fade: 0 } } });
    expect(text(sun, spaces(null), v, "g")).toBe("Dimmed to 30% by the house (50%) and sun height (60%)");
    expect(text(sun, spaces("s"), v, "g")).toBe("Dimmed to 60% by sun height");
  });
});
