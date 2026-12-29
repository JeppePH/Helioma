// The line under the Live brightness: what the master brightness links do to it.
import { KNOWN_SIGNALS, lightsValue, mapBinding, signalLabel } from "./signals";
import type { LightState, Project, SignalsView } from "./types";

export interface Dimming {
  /** "Dimmed to 48% by sun height (60%)" */
  text: string;
  /** How that number comes about. */
  why: string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const list = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** A signal's name inside a sentence: "sun height", a sensor by the name it has in Inputs. */
function nameOf(project: Project, signal: string): string {
  const sensor = (project.sensors ?? []).find((s) => `sensor.${s.id}` === signal);
  if (sensor) return sensor.name;
  const label = signalLabel(signal);
  return KNOWN_SIGNALS.some((k) => k.name === signal) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}

/**
 * What dims `light` below its fader. Null when no link dims it now
 * or the light is off. All levels are on the fader's scale, so they multiply (same maths as
 * brightness_factor in the engine).
 */
export function dimming(project: Project, light: Pick<LightState, "on" | "brightness">, signals: SignalsView | null): Dimming | null {
  if (!light.on) return null;
  const parts = (project.bindings ?? []).flatMap((b) => {
    if (!b.enabled || b.target.kind !== "brightness") return [];
    const v = lightsValue(signals, b.signal, b.glide);
    if (v === null) return [];
    const level = Math.min(1, Math.max(0, mapBinding(b, v)));
    return pct(level) === "100%" ? [] : [{ name: nameOf(project, b.signal), level }];
  });
  if (parts.length === 0) return null;
  const result = parts.reduce((a, p) => a * p.level, light.brightness);
  const alone = parts.length === 1 && pct(parts[0].level) === pct(result);
  return {
    text: `Dimmed to ${pct(result)} by ${list(parts.map((p) => (alone ? p.name : `${p.name} (${pct(p.level)})`)))}`,
    why: `${[pct(light.brightness), ...parts.map((p) => pct(p.level))].join(" × ")} = ${pct(result)}. Set under "Master brightness follows" in Inputs.`,
  };
}
