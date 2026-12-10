// Signals: names, labels and binding maths shared by the Inputs and Modes screens.
import type { Binding, SignalsView } from "./types";

export const STALE_AFTER_S = 3 * 3600;

/** Built-in signals, always offered even before their first value arrives. */
export const KNOWN_SIGNALS: { name: string; label: string; unit: string }[] = [
  { name: "weather.cloud_cover", label: "Cloud cover", unit: "%" },
  { name: "weather.temperature", label: "Outdoor temperature", unit: "°C" },
  { name: "weather.precipitation", label: "Rain/snow", unit: "mm" },
  { name: "weather.wind_speed", label: "Wind", unit: "km/h" },
  { name: "weather.humidity", label: "Humidity", unit: "%" },
  { name: "weather.code", label: "Weather code (WMO)", unit: "" },
  { name: "weather.is_day", label: "Daytime (1/0)", unit: "" },
  { name: "sun.elevation", label: "Sun height", unit: "°" },
  { name: "time.hour", label: "Time of day", unit: "h" },
];

/** Sensible input range to start a follow with, per signal. */
export function defaultInRange(name: string): [number, number] {
  if (name === "sun.elevation") return [-6, 30];
  if (name === "time.hour") return [6, 22];
  if (name === "weather.temperature") return [-5, 25];
  if (name === "weather.cloud_cover" || name === "weather.humidity") return [0, 100];
  if (name === "weather.wind_speed") return [0, 50];
  if (name === "weather.is_day") return [0, 1];
  return [0, 100];
}

export function signalLabel(name: string): string {
  const k = KNOWN_SIGNALS.find((s) => s.name === name);
  if (k) return k.label;
  return name.startsWith("sensor.") ? name.slice(7).replace(/[_-]/g, " ") : name;
}

/** All signal names to offer: built-in, sensors in the project, and any value seen. */
export function signalNames(view: SignalsView | null, sensorIds: string[]): string[] {
  const names = new Set<string>(KNOWN_SIGNALS.map((s) => s.name));
  for (const id of sensorIds) names.add(`sensor.${id}`);
  for (const n of Object.keys(view?.signals ?? {})) names.add(n);
  return [...names];
}

export function fresh(view: SignalsView | null, name: string): number | null {
  const s = view?.signals[name];
  if (!s || !view || view.now - s.updated > STALE_AFTER_S) return null;
  return s.value;
}

/** Same mapping as Binding::map in engine/src/signals.rs. */
export function mapBinding(b: Pick<Binding, "in_min" | "in_max" | "out_min" | "out_max">, v: number): number {
  const span = b.in_max - b.in_min;
  const k = Math.abs(span) < 1e-12 ? (v >= b.in_max ? 1 : 0) : Math.min(1, Math.max(0, (v - b.in_min) / span));
  return b.out_min + (b.out_max - b.out_min) * k;
}

export function age(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}
