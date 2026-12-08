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
    name: "Warm white",
    scene: { layers: [layer("Warm white", { kind: "kelvin", kelvin: 2700 })] },
  },
  {
    name: "Daylight",
    scene: { layers: [layer("Daylight", { kind: "kelvin", kelvin: 5000 })] },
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
    name: "Night light",
    scene: { layers: [layer("Night light", { kind: "kelvin", kelvin: 1800 })] },
  },
];
