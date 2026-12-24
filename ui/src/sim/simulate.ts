// Day simulator: pure helpers for the Simulate bar (presets, times, the Why panel).
import { colorAtValue, paletteOf } from "../create/colorFollow";
import { compass, formatSignal, mapBinding, signalLabel, wrapOf } from "../signals";
import type { Project, Scene, SignalsView, SimRequest, SimView, SunEvent } from "../types";
import { rgbCss } from "../ui";

/** What the bar holds. Lives in the UI only; the engine keeps its own copy for 10 minutes. */
export interface SimSettings {
  /** "2026-06-21" */
  date: string;
  /** Minutes after local midnight, 0..1439. */
  minute: number;
  /** Weather preset picked last (null: as now, or sliders moved by hand). */
  preset: string | null;
  /** Signal values to pretend: weather.* and sensor.*. */
  signals: Record<string, number>;
  /** Mode to simulate: undefined = the running one, null = none. */
  mode?: string | null;
}

export interface WeatherPreset {
  id: string;
  label: string;
  values: Record<string, number>;
}

/** Typical weather for each preset (WMO codes as Open-Meteo sends them). */
export const WEATHER_PRESETS: WeatherPreset[] = [
  {
    id: "clear",
    label: "Clear",
    values: {
      "weather.cloud_cover": 5,
      "weather.precipitation": 0,
      "weather.wind_speed": 2,
      "weather.wind_gusts": 4,
      "weather.temperature": 18,
      "weather.humidity": 55,
      "weather.code": 0,
    },
  },
  {
    id: "cloudy",
    label: "Cloudy",
    values: {
      "weather.cloud_cover": 95,
      "weather.precipitation": 0,
      "weather.wind_speed": 3,
      "weather.wind_gusts": 6,
      "weather.temperature": 12,
      "weather.humidity": 75,
      "weather.code": 3,
    },
  },
  {
    id: "rain",
    label: "Rain",
    values: {
      "weather.cloud_cover": 100,
      "weather.precipitation": 2.5,
      "weather.wind_speed": 5.5,
      "weather.wind_gusts": 10,
      "weather.temperature": 10,
      "weather.humidity": 92,
      "weather.code": 63,
    },
  },
  {
    id: "storm",
    label: "Storm",
    values: {
      "weather.cloud_cover": 100,
      "weather.precipitation": 8,
      "weather.wind_speed": 15,
      "weather.wind_gusts": 25,
      "weather.temperature": 14,
      "weather.humidity": 90,
      "weather.code": 95,
    },
  },
  {
    id: "snow",
    label: "Snow",
    values: {
      "weather.cloud_cover": 100,
      "weather.precipitation": 1.5,
      "weather.wind_speed": 3,
      "weather.wind_gusts": 5.5,
      "weather.temperature": -3,
      "weather.humidity": 88,
      "weather.code": 73,
    },
  },
  {
    id: "windy",
    label: "Windy",
    values: {
      "weather.cloud_cover": 40,
      "weather.precipitation": 0,
      "weather.wind_speed": 12.5,
      "weather.wind_gusts": 21,
      "weather.temperature": 8,
      "weather.humidity": 60,
      "weather.code": 2,
    },
  },
];

/** Weather sliders: signal, min, max, step. */
export const WEATHER_SLIDERS: [string, number, number, number][] = [
  ["weather.cloud_cover", 0, 100, 1],
  ["weather.temperature", -20, 35, 0.5],
  ["weather.wind_speed", 0, 30, 0.5],
  ["weather.wind_direction", 0, 359, 1],
  ["weather.precipitation", 0, 10, 0.1],
];

/** Play speeds: real minutes per simulated day. */
export const SPEEDS = [1, 2, 5] as const;

/** Simulated minutes to move per real second at `minutesPerDay`. */
export function minutesPerSecond(minutesPerDay: number): number {
  return 1440 / (minutesPerDay * 60);
}

export const hm = (minute: number) => {
  const m = ((Math.round(minute) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** "HH:MM" to minutes after midnight. */
export function minuteOf(s: string | null | undefined): number | null {
  const m = s ? /^(\d{1,2}):(\d{2})/.exec(s) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Move by `delta` minutes, rolling the date over midnight. */
export function advance(s: SimSettings, delta: number): SimSettings {
  let minute = s.minute + delta;
  let date = s.date;
  while (minute >= 1440) {
    minute -= 1440;
    date = addDays(date, 1);
  }
  while (minute < 0) {
    minute += 1440;
    date = addDays(date, -1);
  }
  return { ...s, date, minute };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The request the engine takes. */
export function toRequest(s: SimSettings): SimRequest {
  const req: SimRequest = { at: `${s.date}T${hm(Math.floor(s.minute))}`, signals: s.signals };
  if (s.mode !== undefined) req.mode = s.mode;
  return req;
}

/** Start at the engine's "now" ("2026-12-16 18:42:10"). */
export function startSettings(engineNow: string | undefined): SimSettings {
  const now = engineNow && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(engineNow) ? engineNow : new Date().toISOString().replace("T", " ");
  return { date: now.slice(0, 10), minute: Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16)), preset: null, signals: {} };
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tue 14 Jan, 06:30, cloudy" for the amber frame. */
export function frameLabel(s: SimSettings): string {
  const d = new Date(`${s.date}T12:00:00Z`);
  const day = `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
  const preset = WEATHER_PRESETS.find((p) => p.id === s.preset)?.label.toLowerCase();
  const weather = preset ?? (Object.keys(s.signals).length > 0 ? "weather set by hand" : "weather as now");
  return `${day}, ${hm(Math.floor(s.minute))}, ${weather}`;
}

/** Sky colour behind the scrubber, as a CSS gradient from the day's sun times. */
export function skyGradient(sun: Record<SunEvent, string | null> | null | undefined): string {
  const night = "#0d1020";
  const twilight = "#3a3360";
  const day = "#3d6d9e";
  const at = (e: SunEvent) => minuteOf(sun?.[e]);
  const [dawn, rise, set, dusk] = [at("dawn"), at("sunrise"), at("sunset"), at("dusk")];
  // No location, or no sunrise that day: one colour.
  if (rise === null || set === null) return sun ? night : "#1b1e24";
  const pct = (m: number) => `${((m / 1440) * 100).toFixed(2)}%`;
  const stops = [
    `${night} 0%`,
    `${night} ${pct(dawn ?? rise - 30)}`,
    `${twilight} ${pct(rise)}`,
    `${day} ${pct(Math.min(rise + 60, set))}`,
    `${day} ${pct(Math.max(set - 60, rise))}`,
    `${twilight} ${pct(set)}`,
    `${night} ${pct(dusk ?? set + 30)}`,
    `${night} 100%`,
  ];
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

/** One line of the Why panel. */
/**
 * The signals the lights follow right now: the simulated ones while a simulation runs, so a linked
 * setting shows the value the strips use. The simulator does not ease values, so neither does this.
 */
export function shownSignals(real: SignalsView | null, view: SimView | null): SignalsView | null {
  if (!real || !view) return real;
  return { ...real, signals: view.signals, smooth: undefined, now: view.unix };
}

export interface WhyLine {
  label: string;
  detail: string;
}

/** Each linked setting at the simulated moment: "Warm white: kelvin 2,350 ← Time of day 06:30". */
export function whyLinks(project: Project, scene: Scene | null, view: SimView): WhyLine[] {
  const value = (signal: string) => view.signals[signal]?.value;
  const show = (signal: string) => {
    const v = value(signal);
    return v === undefined ? `${signalLabel(signal)}: no value` : `${signalLabel(signal)} ${formatSignal(signal, v, view.signals[signal]?.unit ?? "")}`;
  };
  const num = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : +v.toFixed(2));
  const out: WhyLine[] = [];
  for (const l of scene?.layers ?? []) {
    if (!l.enabled) continue;
    if (l.generator.kind === "sky") {
      const e = value("sun.elevation");
      const a = value("sun.azimuth");
      const c = value("weather.cloud_cover");
      const sun = e === undefined ? "no location set" : `sun ${Math.round(e)}° ${e < 0 ? "below the horizon" : "high"}${a === undefined ? "" : `, ${compass(a)}`}`;
      out.push({ label: `${l.name}: sky`, detail: `${sun}, clouds ${c === undefined ? "unknown" : `${Math.round(c)}%`}, north ${project.north ?? 0}°` });
    }
    for (const f of l.follow ?? []) {
      if (f.enabled === false) continue;
      const v = value(f.signal);
      const result = v === undefined ? "keeps its own value" : f.param === "opacity" ? `${Math.round(mapBinding(f, v) * 100)}%` : num(mapBinding(f, v));
      out.push({ label: `${l.name}: ${f.param}`, detail: `${result} ← ${show(f.signal)}` });
    }
    for (const s of paletteOf(l.generator)) {
      if (!s.follow) continue;
      const v = value(s.follow.signal);
      const c = v === undefined ? null : colorAtValue(s.follow.points, v, wrapOf(s.follow.signal));
      out.push({ label: `${l.name}: colour at ${Math.round(s.pos * 100)}%`, detail: `${c ? rgbCss(c) : "keeps its own colour"} ← ${show(s.follow.signal)}` });
    }
  }
  for (const b of project.bindings ?? []) {
    if (!b.enabled || b.target.kind !== "brightness") continue;
    const v = value(b.signal);
    out.push({
      label: "Master brightness",
      detail: `${v === undefined ? "×100%" : `×${Math.round(Math.min(1, Math.max(0, mapBinding(b, v))) * 100)}%`} ← ${show(b.signal)}`,
    });
  }
  return out;
}
