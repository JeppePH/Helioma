// The basic generators, their defaults, colour palettes and ready-made presets.
// Defaults mirror engine/src/generators.rs.
import type {
  AuroraParams,
  Blend,
  ChaseParams,
  FlamesParams,
  Generator,
  GradientParams,
  LightningParams,
  MediaParams,
  NoiseParams,
  ParticleEffect,
  ParticlesParams,
  RainParams,
  Rgb,
  SkyParams,
  SparkleParams,
  Stop,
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
  night_side: 1,
  night: 0.5,
  contrast: 1,
  sun_width: 0.5,
  saturation: 1,
  glow: 1,
  warmth: 0,
  brightness: 1,
};

export const RAIN: RainParams = {
  color: [0.65, 0.85, 1],
  background: [0.004, 0.012, 0.035],
  intensity: 0.3,
  showers: 0,
  cycle: 5,
  speed: 1,
  size: 0.03,
  trail: 0.5,
  splash: 0.5,
  angle: 90,
  space: "stage",
  reverse: false,
};

export const LIGHTNING: LightningParams = {
  color: [0.9, 0.95, 1],
  sky: [0.3, 0.36, 1],
  rate: 6,
  showers: 0,
  cycle: 5,
  bolts: 0.7,
  glow: 0.4,
  flicker: 0.7,
  afterglow: 1.2,
  leader: 0.35,
  size: 0.045,
  branches: 0.6,
  jagged: 0.5,
  angle: 90,
  spread: 1,
  space: "strip",
};

/** How a new layer goes over the ones below: lightning is dark between strikes, so it adds light. */
export const blendFor = (g: Generator): Blend => (g.kind === "lightning" ? "add" : "normal");

/** The palette is PALETTES' "Flames". */
export const FLAMES: Omit<FlamesParams, "palette"> = {
  height: 0.6,
  size: 0.14,
  speed: 1,
  turbulence: 0.5,
  sparks: 0.4,
  embers: 0.6,
  wind: 0,
  width: 1,
  angle: 270,
  space: "stage",
  reverse: false,
};

export const AURORA: AuroraParams = {
  palette: [
    { pos: 0, color: [1, 0.06, 0.42] },
    { pos: 0.09, color: [0.16, 1, 0.1] },
    { pos: 0.32, color: [0, 0.95, 0.38] },
    { pos: 0.52, color: [0.05, 0.45, 0.9] },
    { pos: 0.72, color: [0.5, 0.08, 1] },
    { pos: 1, color: [1, 0.02, 0.35] },
  ],
  background: [0, 0.002, 0.012],
  activity: 0.6,
  storms: 0,
  cycle: 8,
  curtains: 3,
  height: 0.55,
  folds: 0.6,
  rays: 0.7,
  glow: 0.3,
  size: 1,
  speed: 1,
  angle: 270,
  view: "side",
  center: [0.5, 0.5],
  seed: 0,
};

export const MEDIA: MediaParams = {
  clip: "",
  name: "",
  fit: "fill",
  zoom: 1,
  x: 0,
  y: 0,
  angle: 0,
  mirror: false,
  tile: false,
  speed: 1,
  loop: "repeat",
  blend: 0,
  start: 0,
  end: 1,
  smooth: true,
  drift: 0,
  drift_angle: 0,
  softness: 0.1,
  brightness: 1,
  contrast: 1,
  saturation: 1.2,
  black: 0.03,
};

/** Evenly spaced colour stops. */
const evenly = (...colors: Rgb[]): Stop[] => colors.map((color, i) => ({ pos: colors.length > 1 ? i / (colors.length - 1) : 0, color }));

export const PARTICLES: ParticlesParams = {
  effect: "fireworks",
  palette: evenly([1, 0.03, 0.02], [1, 0.42, 0.06], [0.05, 1, 0.12], [0.05, 0.22, 1], [0.75, 0.05, 1], [1, 0.8, 0.6]),
  background: [0, 0, 0],
  amount: 0.4,
  speed: 1,
  size: 0.035,
  spread: 1,
  trail: 0.5,
  gravity: 1,
  twinkle: 0.3,
  flash: 0.5,
  wind: 0,
  burst: "mixed",
  rockets: true,
  angle: 90,
  space: "stage",
  reverse: false,
  seed: 0,
};

/** Where each effect starts: what differs from the fireworks above. */
export const PARTICLE_EFFECTS: Record<ParticleEffect, ParticlesParams> = {
  fireworks: PARTICLES,
  shooting_stars: {
    ...PARTICLES,
    effect: "shooting_stars",
    palette: evenly([0.6, 0.8, 1], [1, 0.95, 0.85], [1, 0.7, 0.35]),
    background: [0.002, 0.005, 0.02],
    amount: 0.3,
    angle: 30,
  },
  snow: {
    ...PARTICLES,
    effect: "snow",
    palette: evenly([0.75, 0.87, 1], [1, 1, 1]),
    background: [0.006, 0.014, 0.04],
    amount: 0.5,
  },
  embers: {
    ...PARTICLES,
    effect: "embers",
    palette: evenly([1, 0.55, 0.12], [1, 0.2, 0.01], [0.5, 0.02, 0]),
    amount: 0.5,
    twinkle: 0.4,
    angle: 270,
  },
};

/** What the shared settings are called for each effect. */
export const particleLabels: Record<ParticleEffect, { name: string; spread: string; twinkle: string; angle: string }> = {
  fireworks: { name: "fireworks", spread: "Burst size", twinkle: "Crackle", angle: "Falls toward" },
  shooting_stars: { name: "shooting stars", spread: "Spread", twinkle: "Twinkle", angle: "Flies toward" },
  snow: { name: "snow", spread: "", twinkle: "Glitter", angle: "Falls toward" },
  embers: { name: "embers", spread: "Reach", twinkle: "Flicker", angle: "Rises toward" },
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
    help: "Organic patterns: clouds, fire, water",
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
    help: "The real sky: follows the sun, brighter on the side facing the sun",
    make: () => ({ kind: "sky", ...SKY }),
  },
  {
    kind: "rain",
    label: "Rain",
    help: "From drops trickling down a window to hard rain",
    make: () => ({ kind: "rain", ...RAIN }),
  },
  {
    kind: "lightning",
    label: "Lightning",
    help: "Strikes that flicker and glow out; put it over other layers",
    make: () => ({ kind: "lightning", ...LIGHTNING }),
  },
  {
    kind: "particles",
    label: "Particles",
    help: "Sparks that shoot out, fall and fade: fireworks, shooting stars, snow, embers",
    make: () => ({ kind: "particles", ...PARTICLES }),
  },
  {
    kind: "flames",
    label: "Fire",
    help: "Flames that rise from one side, with sparks and embers",
    make: () => flames(),
  },
  {
    kind: "media",
    label: "Image or video",
    help: "Your own picture or clip across the ceiling",
    make: () => ({ kind: "media", ...MEDIA }),
  },
  {
    kind: "aurora",
    label: "Aurora",
    help: "Northern lights: curtains that fold and wave, with rays",
    make: () => ({ kind: "aurora", ...structuredClone(AURORA) }),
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
    name: "Flames",
    stops: st(
      [0, [0, 0, 0]],
      [0.2, [0.12, 0.004, 0]],
      [0.45, [0.75, 0.07, 0]],
      [0.7, [1, 0.24, 0.008]],
      [0.9, [1, 0.44, 0.05]],
      [1, [1, 0.62, 0.18]],
    ),
  },
  {
    name: "Gas flame",
    stops: st(
      [0, [0, 0, 0]],
      [0.2, [0.004, 0.004, 0.1]],
      [0.5, [0.01, 0.06, 0.7]],
      [0.8, [0.05, 0.35, 1]],
      [1, [0.5, 0.8, 1]],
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
const flames = (more: Partial<FlamesParams> = {}): Generator => ({
  kind: "flames",
  palette: pal("Flames"),
  ...FLAMES,
  ...more,
});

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
    make: () => ({ kind: "sky", ...SKY, sun_side: 0.35, night: 0.3, contrast: 0.7, saturation: 0.8 }),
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
    label: "Aurora mist",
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
  {
    group: "Rain",
    label: "Drops on a window",
    make: () => ({ kind: "rain", ...RAIN, intensity: 0.1, trail: 0.7, splash: 0.2 }),
  },
  {
    group: "Rain",
    label: "Steady rain",
    make: () => ({ kind: "rain", ...RAIN, intensity: 0.5 }),
  },
  {
    group: "Rain",
    label: "Hard rain",
    make: () => ({ kind: "rain", ...RAIN, intensity: 1, splash: 0.8 }),
  },
  {
    group: "Rain",
    label: "Showers",
    make: () => ({ kind: "rain", ...RAIN, intensity: 1, showers: 1 }),
  },
  {
    group: "Lightning",
    label: "Thunderstorm",
    make: () => ({ kind: "lightning", ...LIGHTNING }),
  },
  {
    group: "Lightning",
    label: "Storm comes and goes",
    make: () => ({ kind: "lightning", ...LIGHTNING, rate: 10, showers: 1 }),
  },
  {
    group: "Lightning",
    label: "Crawling lightning",
    make: () => ({ kind: "lightning", ...LIGHTNING, rate: 5, bolts: 1, glow: 0.2, flicker: 0.4, leader: 1, afterglow: 2.5, branches: 0.9, jagged: 0.7 }),
  },
  {
    group: "Lightning",
    label: "Lightning in the clouds",
    make: () => ({ kind: "lightning", ...LIGHTNING, bolts: 0, glow: 0.3, afterglow: 1.6 }),
  },
  {
    group: "Lightning",
    label: "Drawn bolt",
    make: () => ({ kind: "lightning", ...LIGHTNING, bolts: 1, glow: 0.3, space: "stage" }),
  },
  { group: "Fire", label: "Fireplace", make: () => flames() },
  {
    group: "Fire",
    label: "Low, calm fire",
    make: () => flames({ height: 0.35, size: 0.1, turbulence: 0.15, sparks: 0.15, speed: 0.8, embers: 0.8 }),
  },
  {
    group: "Fire",
    label: "Campfire",
    make: () => flames({ width: 0.4, height: 0.65, size: 0.1, turbulence: 0.6, sparks: 0.8, embers: 0.8 }),
  },
  {
    group: "Fire",
    label: "Blaze",
    make: () => flames({ height: 0.85, size: 0.17, turbulence: 0.9, sparks: 1, speed: 1.2 }),
  },
  {
    group: "Fire",
    label: "Torches on strips",
    make: () => flames({ space: "strip", height: 0.7, turbulence: 0.6 }),
  },
  {
    group: "Fire",
    label: "Gas flame",
    make: () => flames({ palette: pal("Gas flame"), height: 0.4, size: 0.08, turbulence: 0.15, sparks: 0, embers: 0 }),
  },
  {
    group: "Image or video",
    label: "Your clip",
    make: () => ({ kind: "media", ...MEDIA }),
  },
  {
    // Turns nearly any clip into calm light: soft shapes, half speed, no visible loop.
    group: "Image or video",
    label: "Soft and slow",
    make: () => ({ kind: "media", ...MEDIA, softness: 0.45, speed: 0.5, blend: 3, contrast: 1.2, saturation: 1.4 }),
  },
  {
    group: "Image or video",
    label: "Sliding picture",
    make: () => ({ kind: "media", ...MEDIA, softness: 0.2, zoom: 1.5, drift: 0.5 }),
  },
  {
    group: "Particles",
    label: "Fireworks",
    make: () => ({ kind: "particles", ...PARTICLES }),
  },
  {
    group: "Particles",
    label: "Grand finale",
    make: () => ({ kind: "particles", ...PARTICLES, amount: 1, spread: 1.15, twinkle: 0.5 }),
  },
  {
    group: "Particles",
    label: "Golden willows",
    make: () => ({ kind: "particles", ...PARTICLES, burst: "willow", trail: 0.7, spread: 1.2 }),
  },
  {
    group: "Particles",
    label: "Fireworks on each strip",
    make: () => ({ kind: "particles", ...PARTICLES, space: "strip" }),
  },
  {
    group: "Particles",
    label: "Shooting stars",
    make: () => ({ kind: "particles", ...PARTICLE_EFFECTS.shooting_stars }),
  },
  {
    group: "Particles",
    label: "Snow",
    make: () => ({ kind: "particles", ...PARTICLE_EFFECTS.snow }),
  },
  {
    group: "Particles",
    label: "Embers",
    make: () => ({ kind: "particles", ...PARTICLE_EFFECTS.embers }),
  },
  {
    group: "Aurora",
    label: "Northern lights",
    make: () => ({ kind: "aurora", ...structuredClone(AURORA), activity: 0.9, storms: 0.7 }),
  },
  {
    group: "Aurora",
    label: "Quiet arc",
    make: () => ({ kind: "aurora", ...structuredClone(AURORA), activity: 0.1, curtains: 2, height: 0.7, speed: 0.7 }),
  },
  {
    group: "Aurora",
    label: "Aurora storm",
    make: () => ({ kind: "aurora", ...structuredClone(AURORA), activity: 1, folds: 0.8, rays: 0.9 }),
  },
  {
    group: "Aurora",
    label: "Aurora overhead",
    make: () => ({ kind: "aurora", ...structuredClone(AURORA), activity: 0.8, view: "overhead" }),
  },
  {
    group: "Aurora",
    label: "Red aurora",
    make: () => ({
      kind: "aurora",
      ...structuredClone(AURORA),
      palette: st(
        [0, [0.1, 0.9, 0.12]],
        [0.12, [0.7, 0.4, 0.05]],
        [0.3, [1, 0.04, 0.03]],
        [0.7, [0.9, 0, 0.12]],
        [1, [0.45, 0, 0.5]],
      ),
      height: 0.8,
      activity: 0.45,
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
