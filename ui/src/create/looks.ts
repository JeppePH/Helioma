// Starting points for new scenes (and quick looks on the Live screen).
import type { Generator, Layer, Scene } from "../types";
import { PRESETS } from "./generators";

const gen = (label: string) => PRESETS.find((p) => p.label === label)!.make();

function layer(name: string, generator: Generator): Layer {
  return {
    id: name.toLowerCase().replace(/\s+/g, "-"),
    name,
    enabled: true,
    generator,
    blend: "normal",
    opacity: 1,
  };
}

export const LOOKS: { name: string; scene: Scene }[] = [
  {
    // The real sky through the day: needs a location (Inputs) and north on the floor plan.
    name: "Living sky",
    scene: { layers: [layer("Sky", gen("Real sky"))] },
  },
  {
    name: "Warm white",
    scene: { layers: [layer("Warm white", { kind: "kelvin", kelvin: 2700 })] },
  },
  {
    // Bright, cool white with a slow, faint drift like light from a cloudy sky.
    name: "Daylight",
    scene: {
      layers: [layer("Daylight", { kind: "kelvin", kelvin: 5500 }), { ...layer("Sky drift", gen("Clouds")), blend: "multiply", opacity: 0.2 }],
    },
  },
  {
    // Colour temperature follows the clock: warm at night, cool white at midday.
    name: "White through the day",
    scene: {
      layers: [
        {
          ...layer("White through the day", { kind: "kelvin", kelvin: 2700 }),
          follow: [
            {
              param: "kelvin",
              signal: "time.hour",
              in_min: 6,
              in_max: 22,
              out_min: 2200,
              out_max: 5000,
              points: [
                [6, 2200],
                [9, 4000],
                [13, 5000],
                [17, 4000],
                [20, 2700],
                [22.5, 2000],
              ],
            },
          ],
        },
      ],
    },
  },
  {
    name: "Candle",
    scene: {
      layers: [
        layer("Candle", { kind: "kelvin", kelvin: 1900 }),
        {
          ...layer("Flicker", gen("Candle flicker")),
          blend: "multiply",
          opacity: 0.35,
        },
      ],
    },
  },
  { name: "Clouds", scene: { layers: [layer("Clouds", gen("Clouds"))] } },
  { name: "Fire", scene: { layers: [layer("Fire", gen("Fire"))] } },
  { name: "Rainbow", scene: { layers: [layer("Rainbow", gen("Rainbow"))] } },
  { name: "Sunset", scene: { layers: [layer("Sunset", gen("Sunset"))] } },
  { name: "Aurora", scene: { layers: [layer("Aurora", gen("Aurora"))] } },
  {
    // A very dim deep amber glow: enough to find your way, not enough to wake you.
    name: "Night light",
    scene: { layers: [{ ...layer("Night light", { kind: "solid", color: [1, 0.35, 0.05] }), opacity: 0.12 }] },
  },
];
