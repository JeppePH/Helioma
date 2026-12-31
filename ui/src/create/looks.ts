// Premade starting points for new scenes: at most nine, simple ones and layered ones with signals.
// Most scenes start empty; these are for a quick start or to see how layers and signals work together.
import type { Follow, Generator, Layer, Scene } from "../types";
import { PRESETS } from "./generators";

const gen = (label: string) => PRESETS.find((p) => p.label === label)!.make();

function layer(name: string, generator: Generator, more: Partial<Layer> = {}): Layer {
  return {
    id: name.toLowerCase().replace(/\s+/g, "-"),
    name,
    enabled: true,
    generator,
    blend: "normal",
    opacity: 1,
    ...more,
  };
}

/** A straight link: the signal's in range maps onto the setting's out range. */
const link = (param: string, signal: string, [in_min, in_max]: [number, number], [out_min, out_max]: [number, number]): Follow => ({
  param,
  signal,
  in_min,
  in_max,
  out_min,
  out_max,
});

export interface Look {
  name: string;
  /** One line on what it does, shown in the + Scene menu. */
  about: string;
  /** Simple: one plain layer. Layered: several layers with settings that follow signals. */
  kind: "simple" | "layered";
  scene: Scene;
}

export const LOOKS: Look[] = [
  {
    name: "Warm white",
    about: "One layer of warm white light",
    kind: "simple",
    scene: { layers: [layer("Warm white", { kind: "kelvin", kelvin: 2700 })] },
  },
  {
    // Needs a location (Inputs) and north on the floor plan.
    name: "Living sky",
    about: "The real sky: follows the sun through the day",
    kind: "simple",
    scene: { layers: [layer("Sky", gen("Real sky"))] },
  },
  {
    name: "Rain",
    about: "Drops trickle down a window, build up to hard rain and ease off again",
    kind: "simple",
    scene: { layers: [layer("Rain", gen("Showers"))] },
  },
  {
    name: "Thunderstorm",
    about: "Rain builds up to a storm with lightning and eases off again",
    kind: "simple",
    scene: { layers: [layer("Rain", gen("Showers")), layer("Lightning", gen("Storm comes and goes"), { blend: "add" })] },
  },
  {
    name: "New Year's Eve",
    about: "Fireworks through the evening, with a grand finale from midnight to 00:20",
    kind: "simple",
    scene: {
      layers: [
        layer("Fireworks", gen("Fireworks"), {
          follow: [
            {
              ...link("amount", "time.hour", [0, 24], [0, 1]),
              points: [
                [0, 1],
                [0.33, 1],
                [0.5, 0.35],
                [23.75, 0.35],
                [23.99, 0.5],
              ],
            },
          ],
        }),
      ],
    },
  },
  {
    name: "Northern lights",
    about: "Curtains of aurora that hang calm, break out into a dance of rays and settle again",
    kind: "simple",
    scene: { layers: [layer("Aurora", gen("Northern lights"))] },
  },
  {
    name: "White through the day",
    about: "White follows the clock; an amber glow rises as the sun sets",
    kind: "layered",
    scene: {
      layers: [
        layer(
          "White",
          { kind: "kelvin", kelvin: 2700 },
          {
            follow: [
              {
                ...link("kelvin", "time.hour", [6, 22], [2200, 5000]),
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
        ),
        layer(
          "Sunset glow",
          { kind: "solid", color: [1, 0.35, 0.05] },
          {
            blend: "screen",
            opacity: 0,
            // Strongest just as the sun goes down, gone at full day and deep night.
            follow: [
              {
                ...link("opacity", "sun.elevation", [-6, 12], [0, 0.4]),
                points: [
                  [-6, 0],
                  [0, 0.4],
                  [12, 0],
                ],
                shape: "smooth",
              },
            ],
          },
        ),
      ],
    },
  },
  {
    name: "Weather window",
    about: "Daylight with clouds that thicken with the cloud cover and drift with the wind",
    kind: "layered",
    scene: {
      layers: [
        layer(
          "Daylight",
          { kind: "kelvin", kelvin: 5000 },
          // Sunny: a little warmer. Overcast: cool and flat.
          { follow: [link("kelvin", "weather.cloud_cover", [0, 100], [4500, 6500])] },
        ),
        layer(
          "Clouds",
          { ...(gen("Clouds") as Extract<Generator, { kind: "noise" }>), drift_compass: true, drift_angle: 270 },
          {
            blend: "multiply",
            opacity: 0.3,
            follow: [
              link("opacity", "weather.cloud_cover", [0, 100], [0.1, 0.6]),
              link("drift_angle", "weather.wind_direction", [0, 360], [0, 360]),
              link("drift_speed", "weather.wind_speed", [0, 15], [0.01, 0.3]),
            ],
          },
        ),
      ],
    },
  },
  {
    name: "Candle evening",
    about: "Candle light that flickers harder when the wind gusts outside",
    kind: "layered",
    scene: {
      layers: [
        layer("Candle", { kind: "kelvin", kelvin: 1900 }),
        layer("Flicker", gen("Candle flicker"), {
          blend: "multiply",
          opacity: 0.3,
          follow: [
            link("opacity", "weather.wind_gusts", [0, 25], [0.2, 0.5]),
            link("evolve", "weather.wind_gusts", [0, 25], [1, 3]),
          ],
        }),
      ],
    },
  },
];
