import type { Generator } from "../types";

export const GENERATORS: { kind: Generator["kind"]; label: string; help: string; make: () => Generator }[] = [
  { kind: "kelvin", label: "White (Kelvin)", help: "Warm to cool white light", make: () => ({ kind: "kelvin", kelvin: 2700 }) },
  { kind: "solid", label: "Solid colour", help: "One colour everywhere", make: () => ({ kind: "solid", color: [1, 0.25, 0.05] }) },
  {
    kind: "gradient",
    label: "Gradient",
    help: "Colours across the room or along each strip",
    make: () => ({
      kind: "gradient",
      stops: [
        { pos: 0, color: [1, 0.2, 0.02] },
        { pos: 1, color: [0.1, 0.2, 1] },
      ],
      angle: 0,
      speed: 0,
      space: "stage",
    }),
  },
  { kind: "rainbow", label: "Rainbow", help: "Moving hue wheel", make: () => ({ kind: "rainbow", speed: 0.05, scale: 1, angle: 0, space: "stage" }) },
  {
    kind: "noise",
    label: "Clouds",
    help: "Soft drifting clouds between two colours",
    make: () => ({ kind: "noise", color_a: [0.02, 0.05, 0.3], color_b: [0.6, 0.8, 1], scale: 1, speed: 0.1 }),
  },
  { kind: "chase", label: "Chase", help: "Segments running along every strip", make: () => ({ kind: "chase", color: [1, 1, 1], speed: 0.3, width: 0.1, count: 1 }) },
  { kind: "sparkle", label: "Sparkle", help: "Random pixels flash and fade", make: () => ({ kind: "sparkle", color: [1, 0.9, 0.7], density: 0.08, speed: 1.5 }) },
  { kind: "fire", label: "Fire", help: "Flames rising from the bottom", make: () => ({ kind: "fire", intensity: 0.6, speed: 0.8 }) },
  { kind: "breathe", label: "Breathe", help: "Slow pulse of one colour", make: () => ({ kind: "breathe", color: [1, 0.5, 0.15], period: 6, min: 0.15 }) },
];

export const labelOf = (k: Generator["kind"]) => GENERATORS.find((g) => g.kind === k)?.label ?? k;
