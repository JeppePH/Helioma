// Signals: names, labels and binding maths shared by the Inputs and Modes screens.
import type { Binding, LinkShape, SignalsView } from "./types";

export const STALE_AFTER_S = 3 * 3600;

/** Built-in signals, always offered even before their first value arrives. */
export const KNOWN_SIGNALS: { name: string; label: string; unit: string }[] = [
  { name: "weather.cloud_cover", label: "Cloud cover", unit: "%" },
  { name: "weather.temperature", label: "Outdoor temperature", unit: "°C" },
  { name: "weather.precipitation", label: "Rain/snow", unit: "mm" },
  { name: "weather.wind_speed", label: "Wind speed", unit: "km/h" },
  { name: "weather.wind_gusts", label: "Wind gusts", unit: "km/h" },
  { name: "weather.wind_direction", label: "Wind direction (from)", unit: "°" },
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
  if (name === "weather.wind_gusts") return [0, 80];
  if (name === "weather.wind_direction") return [0, 360];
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

/**
 * A link's signal value as the lights use it: the engine's eased value (the link's own smoothing
 * when it has one), else the latest reading. Same lookup as Binding::output in the engine.
 */
export function lightsValue(view: SignalsView | null, signal: string, glide?: number): number | null {
  const pick = (name: string) => {
    const s = view?.smooth?.[name];
    return s && view && view.now - s.updated <= STALE_AFTER_S && Number.isFinite(s.value) ? s.value : null;
  };
  const own = glide === undefined ? null : pick(`${signal}~${Math.round(Math.max(0, glide) * 1000)}`);
  return own ?? pick(signal) ?? fresh(view, signal);
}

/** Signals that go round in a circle, with their period (same as wrap_of in the engine). */
export function wrapOf(signal: string): number | null {
  if (signal === "time.hour") return 24;
  if (signal === "weather.wind_direction" || signal === "sun.azimuth") return 360;
  return null;
}

/**
 * Where a noise layer drifts on the plan, degrees (0 = right, 90 = down): its drift direction,
 * or with compass on, the way a wind from that bearing blows given the plan's north. Same as
 * Noise::drift_on_plan in the engine.
 */
export function driftOnPlan(angle: number, compassOn: boolean | undefined, north: number | undefined): number {
  const a = compassOn ? angle + (north ?? 0) + 90 : angle;
  return ((a % 360) + 360) % 360;
}

/** The compass bearing a wind comes from to blow `plan` degrees on the plan (the reverse of driftOnPlan). */
export function windFromForPlan(plan: number, north: number | undefined): number {
  return Math.round((((plan - (north ?? 0) - 90) % 360) + 360) % 360);
}

/** Compass point for a direction in degrees (0 = N, 90 = E). */
export function compass(deg: number): string {
  const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return names[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/** Same as curve() in engine/src/signals.rs: straight lines between points, ends hold, and the clock wraps round midnight. */
export function curve(points: [number, number][], v: number, wrap: number | null): number {
  const mod = (x: number) => (wrap ? ((x % wrap) + wrap) % wrap : x);
  const pts = points
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    .map(([x, y]) => [mod(x), y] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  if (pts.length === 0) return 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const x = mod(v);
  const lerp = (a: [number, number], b: [number, number], t: number) => (Math.abs(b[0] - a[0]) < 1e-12 ? b[1] : a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]));
  if (x < first[0] || x >= last[0]) {
    if (wrap && pts.length > 1) return lerp(last, [first[0] + wrap, first[1]], x < first[0] ? x + wrap : x);
    return x < first[0] ? first[1] : last[1];
  }
  for (let i = 0; i + 1 < pts.length; i++) if (x >= pts[i][0] && x < pts[i + 1][0]) return lerp(pts[i], pts[i + 1], x);
  return last[1];
}

/** Same mapping as Binding::map in engine/src/signals.rs (a curve when it has two or more points). */
export function mapBinding(
  b: Pick<Binding, "in_min" | "in_max" | "out_min" | "out_max"> & { points?: [number, number][]; signal?: string; shape?: LinkShape; steps?: number },
  v: number,
): number {
  if (b.points && b.points.length >= 2) return curve(b.points, v, wrapOf(b.signal ?? ""));
  const span = b.in_max - b.in_min;
  const k = Math.abs(span) < 1e-12 ? (v >= b.in_max ? 1 : 0) : Math.min(1, Math.max(0, (v - b.in_min) / span));
  return b.out_min + (b.out_max - b.out_min) * shaped(k, b.shape, b.steps);
}

/** 0..1 along the range, shaped (same as shaped() in the engine). */
export function shaped(k: number, shape: LinkShape | undefined, steps: number | undefined): number {
  if (shape === "smooth") return k * k * (3 - 2 * k);
  if (shape === "steps") {
    const n = Math.min(10, Math.max(2, Math.round(steps ?? 3)));
    return Math.min(Math.floor(k * n), n - 1) / (n - 1);
  }
  return k;
}

/** Signals grouped for the picker. */
export function signalGroup(name: string): string {
  if (name.startsWith("sun.") || name.startsWith("time.")) return "Sun and time";
  if (name.startsWith("weather.")) return "Weather";
  if (name.startsWith("sensor.")) return "Sensors (MQTT)";
  return "Other";
}

export function signalUnit(view: SignalsView | null, name: string): string {
  return KNOWN_SIGNALS.find((k) => k.name === name)?.unit ?? view?.signals[name]?.unit ?? "";
}

/** A signal value for people: the clock as 10:31, wind direction with its compass point. */
export function formatSignal(name: string, v: number, unit = ""): string {
  if (name === "time.hour") return `${String(Math.floor(v)).padStart(2, "0")}:${String(Math.floor((v % 1) * 60)).padStart(2, "0")}`;
  if (name === "weather.wind_direction") return `${compass(v)} ${Math.round(v)}°`;
  const a = Math.abs(v);
  const r = a >= 100 ? Math.round(v) : a >= 10 ? +v.toFixed(1) : +v.toFixed(2);
  return `${r}${unit ? (unit === "°" ? "°" : ` ${unit}`) : ""}`;
}

/** A first curve from a straight range: for the clock a day shape, otherwise the range's two ends plus a middle point. */
export function startCurve(b: Pick<Binding, "in_min" | "in_max" | "out_min" | "out_max">, signal: string): [number, number][] {
  if (signal === "time.hour") {
    const lo = b.out_min;
    const hi = b.out_max;
    return [
      [6, lo],
      [12, hi],
      [18, lo + (hi - lo) * 0.5],
      [22, lo],
    ];
  }
  if (signal === "weather.wind_direction") {
    // Strongest when the wind comes from the south, weakest from the north (edit to taste).
    return [
      [0, b.out_min],
      [180, b.out_max],
    ];
  }
  const mid = (b.in_min + b.in_max) / 2;
  return [
    [b.in_min, b.out_min],
    [mid, (b.out_min + b.out_max) / 2],
    [b.in_max, b.out_max],
  ];
}

export function age(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}
