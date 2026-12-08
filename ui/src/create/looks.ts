// Starting points for new scenes (and quick looks on the Live screen).
import type { Generator, Layer, Scene } from "../types";
import { GENERATORS } from "./generators";

const gen = (k: string) => GENERATORS.find((g) => g.kind === k)!.make();

function layer(name: string, generator: Generator): Layer {
  return { id: name.toLowerCase().replace(/\s+/g, "-"), name, enabled: true, generator, blend: "normal", opacity: 1 };
}

export const LOOKS: { name: string; scene: Scene }[] = [
  { name: "Warm white", scene: { layers: [layer("Warm white", { kind: "kelvin", kelvin: 2700 })] } },
  { name: "Daylight", scene: { layers: [layer("Daylight", { kind: "kelvin", kelvin: 5000 })] } },
  { name: "Candle", scene: { layers: [layer("Candle", { kind: "kelvin", kelvin: 1900 }), { ...layer("Flicker", gen("noise")), blend: "multiply", opacity: 0.35 }] } },
  { name: "Clouds", scene: { layers: [layer("Clouds", gen("noise"))] } },
  { name: "Fire", scene: { layers: [layer("Fire", gen("fire"))] } },
  { name: "Rainbow", scene: { layers: [layer("Rainbow", gen("rainbow"))] } },
  {
    name: "Sunset",
    scene: {
      layers: [
        layer("Sunset", {
          kind: "gradient",
          stops: [
            { pos: 0, color: [1, 0.1, 0.01] },
            { pos: 0.5, color: [1, 0.35, 0.02] },
            { pos: 1, color: [0.25, 0.02, 0.3] },
          ],
          angle: 90,
          speed: 0,
          space: "stage",
        }),
      ],
    },
  },
  { name: "Night light", scene: { layers: [layer("Night light", { kind: "kelvin", kelvin: 1800 })] } },
];
