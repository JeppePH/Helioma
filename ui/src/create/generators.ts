// The six basic generators, their defaults, colour palettes and ready-made presets.
// Defaults mirror engine/src/generators.rs.
import type {
  ChaseParams,
  Generator,
  GradientParams,
  NoiseParams,
  Rgb,
  SkyParams,
  SparkleParams,
  Stop,
  TimeColor,
} from "../types";

export const GRADIENT: GradientParams = {
  stops: [
    { pos: 0, color: [1, 0.2, 0.02] },
    { pos: 1, color: [0.1, 0.2, 1] },
  ],
  shape: "linear",
  angle: 0,
  center: [0.5, 0.5],
  scale: 1,
  offset: 0,
  repeat: "clamp",
  speed: 0,
  space: "stage",
  hard: false,
};

export const NOISE: NoiseParams = {
  palette: [
    { pos: 0, color: [0.02, 0.05, 0.3] },
    { pos: 1, color: [0.6, 0.8, 1] },
  ],
  style: "smooth",
  scale: 3,
  detail: 3,
  roughness: 0.5,
  lacunarity: 2,
  evolve: 0.1,
  drift_angle: 0,
  drift_speed: 0,
  stretch: 1,
  contrast: 1,
  balance: 0,
  exponent: 1,
  sharpness: 0,
  fade: 0,
  fade_angle: 270,
  seed: 0,
  space: "stage",
};

export const CHASE: ChaseParams = {
  color: [1, 1, 1],
  background: [0, 0, 0],
  speed: 0.3,
  width: 0.1,
  count: 1,
  softness: 1,
  reverse: false,
  space: "strip",
  shape: "linear",
  angle: 0,
  center: [0.5, 0.5],
};
export const SPARKLE: SparkleParams = {
  color: [1, 0.9, 0.7],
  background: [0, 0, 0],
  density: 0.08,
  speed: 1.5,
  decay: 1,
};

export const SKY: SkyParams = {
  sun_side: 0.7,
  night: 0.5,
  cloud_effect: 0.7,
  contrast: 1,
  sun_width: 0.5,
  saturation: 1,
  glow: 1,
  warmth: 0,
  brightness: 1,
};

export const GENERATORS: {
  kind: Generator["kind"];
  label: string;
  help: string;
  make: () => Generator;
}[] = [
  {
    kind: "kelvin",
    label: "White",
    help: "White light, warm to cool",
    make: () => ({ kind: "kelvin", kelvin: 2700 }),
  },
  {
    kind: "solid",
    label: "Solid colour",
    help: "One colour everywhere",
    make: () => ({ kind: "solid", color: [1, 0.25, 0.05] }),
  },
  {
    kind: "gradient",
    label: "Gradient",
    help: "Colour stops: linear, radial, angular or diamond, moving or still",
    make: () => ({ kind: "gradient", ...structuredClone(GRADIENT) }),
  },
  {
    kind: "noise",
    label: "Noise",
    help: "Organic patterns: clouds, fire, water, aurora",
    make: () => ({ kind: "noise", ...structuredClone(NOISE) }),
  },
  {
    kind: "chase",
    label: "Chase",
    help: "Segments running along every strip, or across the whole map",
    make: () => ({ kind: "chase", ...CHASE }),
  },
  {
    kind: "sparkle",
    label: "Sparkle",
    help: "Random pixels flash and fade",
    make: () => ({ kind: "sparkle", ...SPARKLE }),
  },
  {
    kind: "sky",
    label: "Sky",
    help: "The real sky: follows the sun and the clouds, brighter on the side facing the sun",
    make: () => ({ kind: "sky", ...SKY }),
  },
];

export const labelOf = (k: Generator["kind"]) =>
  GENERATORS.find((g) => g.kind === k)?.label ?? k;

const hsv = (h: number): Rgb => {
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return Math.max(0, Math.min(1, Math.min(k, 4 - k)));
  };
  return [f(5), f(3), f(1)];
};
const st = (...cs: [number, Rgb][]): Stop[] =>
  cs.map(([pos, color]) => ({ pos, color }));

export const PALETTES: { name: string; stops: Stop[] }[] = [
  {
    name: "Rainbow",
    stops: Array.from({ length: 7 }, (_, i) => ({
      pos: i / 6,
      color: hsv((i % 6) / 6),
    })),
  },
  {
    name: "Sunset",
    stops: st(
      [0, [1, 0.1, 0.01]],
      [0.5, [1, 0.35, 0.02]],
      [1, [0.25, 0.02, 0.3]],
    ),
  },
  {
    name: "Fire",
    stops: st(
      [0, [0, 0, 0]],
      [0.35, [0.5, 0.02, 0]],
      [0.65, [1, 0.25, 0]],
      [0.85, [1, 0.6, 0.05]],
      [1, [1, 0.9, 0.4]],
    ),
  },
  {
    name: "Ocean",
    stops: st(
      [0, [0, 0.01, 0.08]],
      [0.5, [0, 0.15, 0.5]],
      [0.8, [0, 0.5, 0.7]],
      [1, [0.6, 0.9, 1]],
    ),
  },
  {
    name: "Aurora",
    stops: st(
      [0, [0, 0, 0.02]],
      [0.4, [0, 0.4, 0.15]],
      [0.7, [0.05, 0.9, 0.5]],
      [1, [0.5, 0.1, 0.8]],
    ),
  },
  {
    name: "Lava",
    stops: st(
      [0, [0.05, 0, 0]],
      [0.6, [0.6, 0.02, 0]],
      [0.85, [1, 0.3, 0]],
      [1, [1, 0.8, 0.2]],
    ),
  },
  { name: "Sky", stops: st([0, [0.02, 0.05, 0.3]], [1, [0.6, 0.8, 1]]) },
  {
    name: "Forest",
    stops: st(
      [0, [0.01, 0.04, 0.01]],
      [0.6, [0.1, 0.35, 0.05]],
      [1, [0.6, 0.8, 0.2]],
    ),
  },
  {
    name: "Candle",
    stops: st([0, [0.3, 0.06, 0]], [0.6, [1, 0.35, 0.05]], [1, [1, 0.7, 0.35]]),
  },
  { name: "Black to white", stops: st([0, [0, 0, 0]], [1, [1, 1, 1]]) },
];
const pal = (name: string) =>
  structuredClone(PALETTES.find((p) => p.name === name)!.stops);

/** Ready-made starting points, grouped by generator. */
export const PRESETS: {
  group: string;
  label: string;
  make: () => Generator;
}[] = [
  {
    group: "White",
    label: "Warm white",
    make: () => ({ kind: "kelvin", kelvin: 2700 }),
  },
  {
    group: "White",
    label: "Daylight",
    make: () => ({ kind: "kelvin", kelvin: 5000 }),
  },
  {
    group: "White",
    label: "Candle light",
    make: () => ({ kind: "kelvin", kelvin: 1900 }),
  },
  {
    group: "Sky",
    label: "Real sky",
    make: () => ({ kind: "sky", ...SKY }),
  },
  {
    group: "Sky",
    label: "Soft sky",
    make: () => ({ kind: "sky", ...SKY, sun_side: 0.35, night: 0.3, cloud_effect: 0.9, contrast: 0.7, saturation: 0.8 }),
  },
  {
    group: "Sky",
    label: "Vivid sky",
    make: () => ({ kind: "sky", ...SKY, contrast: 1.6, sun_width: 0.35, saturation: 1.3, glow: 1.6 }),
  },
  {
    group: "Solid",
    label: "Solid colour",
    make: () => ({ kind: "solid", color: [1, 0.25, 0.05] }),
  },
  {
    group: "Gradient",
    label: "Two colours",
    make: () => ({ kind: "gradient", ...structuredClone(GRADIENT) }),
  },
  {
    group: "Gradient",
    label: "Rainbow",
    make: () => ({
      kind: "gradient",
      ...structuredClone(GRADIENT),
      stops: pal("Rainbow"),
      repeat: "repeat",
      speed: 0.05,
    }),
  },
  {
    group: "Gradient",
    label: "Sunset",
    make: () => ({
      kind: "gradient",
      ...structuredClone(GRADIENT),
      stops: pal("Sunset"),
      angle: 90,
    }),
  },
  {
    group: "Gradient",
    label: "Glow from the centre",
    make: () => ({
      kind: "gradient",
      ...structuredClone(GRADIENT),
      shape: "radial",
      stops: st([0, [1, 0.5, 0.1]], [1, [0, 0, 0]]),
    }),
  },
  {
    group: "Gradient",
    label: "Colour wheel",
    make: () => ({
      kind: "gradient",
      ...structuredClone(GRADIENT),
      shape: "angular",
      stops: pal("Rainbow"),
      repeat: "repeat",
      speed: 0.03,
    }),
  },
  {
    group: "Gradient",
    label: "Ripples",
    make: () => ({
      kind: "gradient",
      ...structuredClone(GRADIENT),
      shape: "radial",
      stops: pal("Ocean"),
      scale: 3,
      repeat: "mirror",
      speed: 0.3,
    }),
  },
  {
    group: "Noise",
    label: "Clouds",
    make: () => ({
      kind: "noise",
      ...structuredClone(NOISE),
      drift_speed: 0.05,
    }),
  },
  {
    group: "Noise",
    label: "Fire",
    make: () => ({
      kind: "noise",
      ...structuredClone(NOISE),
      palette: pal("Fire"),
      style: "turbulent",
      scale: 5,
      detail: 4,
      evolve: 0.5,
      drift_angle: 270,
      drift_speed: 1,
      stretch: 0.6,
      contrast: 1.4,
      fade: 0.65,
    }),
  },
  {
    group: "Noise",
    label: "Aurora",
    make: () => ({
      kind: "noise",
      ...structuredClone(NOISE),
      palette: pal("Aurora"),
      style: "ridged",
      scale: 2,
      stretch: 3,
      evolve: 0.08,
      drift_speed: 0.03,
      contrast: 1.2,
    }),
  },
  {
    group: "Noise",
    label: "Water",
    make: () => ({
      kind: "noise",
      ...structuredClone(NOISE),
      palette: pal("Ocean"),
      style: "ridged",
      scale: 6,
      detail: 2,
      evolve: 0.3,
      contrast: 1.3,
    }),
  },
  {
    group: "Noise",
    label: "Lava",
    make: () => ({
      kind: "noise",
      ...structuredClone(NOISE),
      palette: pal("Lava"),
      scale: 2.5,
      detail: 4,
      evolve: 0.05,
      contrast: 1.6,
      balance: -0.2,
    }),
  },
  {
    group: "Noise",
    label: "Candle flicker",
    make: () => ({
      kind: "noise",
      ...structuredClone(NOISE),
      palette: pal("Candle"),
      scale: 1,
      detail: 2,
      evolve: 1.5,
      contrast: 0.8,
    }),
  },
  { group: "Chase", label: "Comet", make: () => ({ kind: "chase", ...CHASE }) },
  {
    group: "Chase",
    label: "Dashes",
    make: () => ({
      kind: "chase",
      ...CHASE,
      count: 6,
      width: 0.05,
      softness: 0,
      speed: 0.1,
    }),
  },
  {
    group: "Chase",
    label: "Sweep across",
    make: () => ({
      kind: "chase",
      ...CHASE,
      space: "stage",
      width: 0.25,
      speed: 0.15,
    }),
  },
  {
    group: "Chase",
    label: "Rings outward",
    make: () => ({
      kind: "chase",
      ...CHASE,
      space: "stage",
      shape: "radial",
      count: 3,
      width: 0.3,
      speed: 0.2,
    }),
  },
  {
    group: "Sparkle",
    label: "Twinkle",
    make: () => ({ kind: "sparkle", ...SPARKLE }),
  },
  {
    group: "Sparkle",
    label: "Starry night",
    make: () => ({
      kind: "sparkle",
      ...SPARKLE,
      color: [0.8, 0.85, 1],
      background: [0, 0, 0.01],
      density: 0.04,
      speed: 0.4,
      decay: 0.6,
    }),
  },
];

/** CSS gradient showing the stops (linear RGB shown as sRGB). */
export function stopsCss(
  stops: Stop[],
  hard = false,
  toCss: (c: Rgb) => string,
): string {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  if (s.length === 0) return "#000";
  if (s.length === 1) return toCss(s[0].color);
  const parts: string[] = [];
  s.forEach((x, i) => {
    if (hard && i > 0) parts.push(`${toCss(s[i - 1].color)} ${x.pos * 100}%`);
    parts.push(`${toCss(x.color)} ${x.pos * 100}%`);
  });
  return `linear-gradient(90deg, ${parts.join(", ")})`;
}

/** Colour between stops at `pos`, like palette() in the engine. */
export function colorAt(stops: Stop[], pos: number): Rgb {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  if (s.length === 0) return [0, 0, 0];
  if (pos <= s[0].pos) return s[0].color;
  for (let i = 1; i < s.length; i++) {
    if (pos <= s[i].pos) {
      const k = (pos - s[i - 1].pos) / Math.max(1e-6, s[i].pos - s[i - 1].pos);
      return s[i - 1].color.map((v, j) => v + (s[i].color[j] - v) * k) as Rgb;
    }
  }
  return s[s.length - 1].color;
}

const DAY = 1440;

/** The colour at `minute` of the day, like color_at_time() in the engine. Null without times. */
export function colorAtTime(times: TimeColor[], minute: number): Rgb | null {
  if (times.length === 0) return null;
  const since = (t: TimeColor) => (((minute - t.minute) % DAY) + DAY) % DAY;
  const until = (t: TimeColor) => DAY - since(t);
  const prev = times.reduce((a, b) => (since(b) < since(a) ? b : a));
  const next = times.reduce((a, b) => (until(b) < until(a) ? b : a));
  const left = until(next);
  const gap = since(prev) + left;
  const fade = Math.min(next.fade ?? gap, gap);
  if (left >= fade) return prev.color;
  const k = 1 - left / fade;
  return prev.color.map((v, i) => v + (next.color[i] - v) * k) as Rgb;
}

/** Stops with the colours they have at `minute` of the day. */
export function stopsAtTime(stops: Stop[], minute: number): Stop[] {
  return stops.map((s) => ({ ...s, color: colorAtTime(s.times ?? [], minute) ?? s.color }));
}

/** One more time for a colour: two hours after the latest one, starting from the same colour. */
export function addTime(times: TimeColor[]): TimeColor[] {
  const last = times.reduce((a, b) => (b.minute > a.minute ? b : a));
  let minute = (last.minute + 120) % DAY;
  while (times.some((t) => t.minute === minute)) minute = (minute + 30) % DAY;
  return [...times, { minute, color: last.color }].sort((a, b) => a.minute - b.minute);
}
