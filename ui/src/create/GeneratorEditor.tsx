import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type {
  Burst,
  ColorFollow,
  ColorPoint,
  Generator,
  GradientShape,
  NoiseStyle,
  ParticleEffect,
  Repeat,
  Rgb,
  SignalsView,
  Space,
  Stop,
} from "../types";
import { ColorInput, NumberInput, TimeInput, Slider, rgbCss } from "../ui";
import { hhmm } from "../library";
import { addPoint, barRange, changeSignal, colorAtValue, newColorFollow, sortPoints, stopsNow } from "./colorFollow";
import { clipCss } from "./ClipPicker";
import { MediaEditor } from "./MediaEditor";
import { colorAt, GENERATORS, PALETTES, PARTICLE_EFFECTS, particleLabels, stopsCss } from "./generators";
import { compass, driftOnPlan, formatSignal, lightsValue, signalLabel, signalUnit, windFromForPlan, wrapOf } from "../signals";
import { ParamRow, SignalButton, SignalPicker, useLayerLinks } from "./SignalLink";

type OnChange = (g: Generator, key: string) => void;

/** A small preview of what the generator looks like, for layer lists and the day bar. */
export function swatch(g: Generator): string {
  switch (g.kind) {
    case "solid":
    case "chase":
    case "sparkle":
    case "rain":
    case "lightning":
      return rgbCss(g.color);
    case "kelvin":
      return g.kelvin < 3500
        ? "#ffb46b"
        : g.kelvin < 5000
          ? "#ffd9b0"
          : "#f4f6ff";
    case "gradient":
      return stopsCss(g.stops, g.hard, rgbCss);
    case "noise":
    case "flames":
    case "aurora":
      return stopsCss(g.palette, false, rgbCss);
    case "particles":
      return stopsCss(g.palette, g.effect !== "embers", rgbCss);
    case "sky":
      return "linear-gradient(90deg, #ffcf8a, #8fb6ff)";
    case "media":
      return clipCss(g.clip);
  }
}

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const signedPct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
const compassOf = (deg: number) => ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const deg = (v: number) => `${Math.round(v)}°`;

/** A setting: label and control. With `param` (the generator field) it gets a signal button. */
export function Row({
  label,
  children,
  hint,
  param,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  param?: string;
}) {
  return (
    <ParamRow label={label} hint={hint} param={param}>
      {children}
    </ParamRow>
  );
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <div className="gen-group">{title}</div>
      {children}
    </>
  );
}

export function Choice<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg-choice">
      {options.map(([v, label]) => (
        <button
          key={v}
          className={v === value ? "on small" : "small"}
          onClick={() => onChange(v)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Every setting of one generator, grouped into colours, shape, motion and detail. */
export function GeneratorEditor({
  g,
  onChange,
  north,
}: {
  g: Generator;
  onChange: OnChange;
  /** Which way north is on the plan (degrees clockwise from up), for compass directions. */
  north?: number;
}) {
  const links = useLayerLinks();
  const followed = (param: string) => !!links?.follow.some((f) => f.param === param);
  const [more, setMore] = useState(false);
  // The new-layer value of each setting, for double-click reset on the sliders.
  const defaults = (g.kind === "particles" ? PARTICLE_EFFECTS[g.effect] : GENERATORS.find((d) => d.kind === g.kind)?.make()) as
    | Record<string, unknown>
    | undefined;
  const dv = (key: string, i?: number): number | undefined => {
    const x = defaults?.[key];
    const n = i === undefined ? x : Array.isArray(x) ? x[i] : undefined;
    return typeof n === "number" ? n : undefined;
  };
  const set = (c: Partial<Generator>, key: string) =>
    onChange({ ...g, ...c } as Generator, key);
  const space = (v: Space, key = "space") => (
    <Row label="Runs">
      <Choice<Space>
        value={v}
        options={[
          ["stage", "across the area"],
          ["strip", "along each strip"],
        ]}
        onChange={(s) => set({ space: s }, key)}
      />
    </Row>
  );

  switch (g.kind) {
    case "solid":
      return (
        <div className="grid2">
          <Row label="Colour">
            <ColorInput
              value={g.color}
              onChange={(c) => set({ color: c }, "c")}
            />
          </Row>
        </div>
      );
    case "kelvin":
      return (
        <div className="grid2">
          <Row param="kelvin" label="Temperature">
            <Slider defaultValue={dv("kelvin")}
              value={g.kelvin}
              min={1800}
              max={6500}
              step={50}
              onChange={(v) => set({ kelvin: v }, "k")}
              format={(v) => `${v} K`}
            />
          </Row>
        </div>
      );
    case "gradient":
      return (
        <div className="grid2">
          <Group title="Colours">
            <div style={{ gridColumn: "1 / -1" }}>
              <PaletteEditor
                stops={g.stops}
                hard={g.hard}
                onChange={(stops, key) => set({ stops }, key)}
              />
            </div>
            <Row label="Edges">
              <Choice<"soft" | "hard">
                value={g.hard ? "hard" : "soft"}
                options={[
                  ["soft", "blended"],
                  ["hard", "hard bands"],
                ]}
                onChange={(v) => set({ hard: v === "hard" }, "hard")}
              />
            </Row>
          </Group>
          <Group title="Shape">
            {space(g.space)}
            {g.space === "stage" && (
              <Row label="Type">
                <Choice<GradientShape>
                  value={g.shape}
                  options={[
                    ["linear", "linear"],
                    ["radial", "radial"],
                    ["angular", "angular"],
                    ["diamond", "diamond"],
                  ]}
                  onChange={(v) => set({ shape: v }, "shape")}
                />
              </Row>
            )}
            {g.space === "stage" && g.shape !== "radial" && (
              <Row param="angle" label={g.shape === "angular" ? "Start angle" : "Direction"}>
                <Slider defaultValue={dv("angle")}
                  value={g.angle}
                  min={0}
                  max={360}
                  step={1}
                  onChange={(v) => set({ angle: v }, "angle")}
                  format={deg}
                />
              </Row>
            )}
            {g.space === "stage" && g.shape !== "linear" && (
              <>
                <Row label="Centre X">
                  <Slider defaultValue={dv("center", 0)}
                    value={g.center[0]}
                    min={0}
                    max={1}
                    onChange={(v) => set({ center: [v, g.center[1]] }, "cx")}
                    format={pct}
                  />
                </Row>
                <Row label="Centre Y">
                  <Slider defaultValue={dv("center", 1)}
                    value={g.center[1]}
                    min={0}
                    max={1}
                    onChange={(v) => set({ center: [g.center[0], v] }, "cy")}
                    format={pct}
                  />
                </Row>
              </>
            )}
            <Row param="scale" label="Repeats" hint="How many times the colours fit across">
              <Slider defaultValue={dv("scale")}
                value={g.scale}
                min={0.1}
                max={10}
                step={0.05}
                onChange={(v) => set({ scale: v }, "scale")}
                format={(v) => `${v.toFixed(2)}×`}
              />
            </Row>
            <Row label="Past the end">
              <Choice<Repeat>
                value={g.repeat}
                options={[
                  ["clamp", "hold"],
                  ["repeat", "repeat"],
                  ["mirror", "mirror"],
                ]}
                onChange={(v) => set({ repeat: v }, "repeat")}
              />
            </Row>
            <Row param="offset" label="Shift">
              <Slider defaultValue={dv("offset")}
                value={g.offset}
                min={-1}
                max={1}
                onChange={(v) => set({ offset: v }, "offset")}
                format={pct}
              />
            </Row>
          </Group>
          <Group title="Motion">
            <Row param="speed"
              label="Speed"
              hint="Repeats per second; negative runs the other way"
            >
              <Slider defaultValue={dv("speed")}
                value={g.speed}
                min={-2}
                max={2}
                step={0.01}
                onChange={(v) => set({ speed: v }, "speed")}
                format={(v) => (v === 0 ? "still" : `${v.toFixed(2)}/s`)}
              />
            </Row>
            {g.speed !== 0 && g.repeat === "clamp" && (
              <div className="small warn" style={{ gridColumn: "1 / -1" }}>
                Moving with "hold" slides the colours off: pick repeat or
                mirror.
              </div>
            )}
          </Group>
        </div>
      );
    case "noise":
      return (
        <div className="grid2">
          <Group title="Colours">
            <div style={{ gridColumn: "1 / -1" }}>
              <PaletteEditor
                stops={g.palette}
                onChange={(palette, key) => set({ palette }, key)}
              />
            </div>
          </Group>
          <Group title="Noise">
            <Row param="scale" label="Size" hint="How many features fit across (frequency)">
              <Slider defaultValue={dv("scale")}
                value={g.scale}
                min={0.2}
                max={30}
                step={0.1}
                onChange={(v) => set({ scale: v }, "scale")}
                format={(v) => v.toFixed(1)}
              />
            </Row>
            <Row param="contrast"
              label="Amplitude"
              hint="How far the noise swings: 0 is one flat colour"
            >
              <Slider defaultValue={dv("contrast")}
                value={g.contrast}
                min={0}
                max={4}
                step={0.05}
                onChange={(v) => set({ contrast: v }, "contrast")}
                format={(v) => (v === 0 ? "flat" : `${v.toFixed(2)}×`)}
              />
            </Row>
            <Row param="balance"
              label="Offset"
              hint="Shifts every value toward the low or the high colours"
            >
              <Slider defaultValue={dv("balance")}
                value={g.balance}
                min={-1}
                max={1}
                onChange={(v) => set({ balance: v }, "balance")}
                format={(v) =>
                  v === 0
                    ? "even"
                    : v < 0
                      ? `${Math.round(-v * 100)}% low`
                      : `${Math.round(v * 100)}% high`
                }
              />
            </Row>
          </Group>
          <Group title="Harmonics">
            <Row label="Harmonics" hint="Octaves: layers of finer noise">
              <Slider defaultValue={dv("detail")}
                value={g.detail}
                min={1}
                max={8}
                step={1}
                onChange={(v) => set({ detail: v }, "detail")}
                format={(v) => `${v}`}
              />
            </Row>
            <Row param="roughness"
              label="Harmonic gain"
              hint="Persistence: how strong each finer layer is"
            >
              <Slider defaultValue={dv("roughness")}
                value={g.roughness}
                min={0}
                max={1}
                onChange={(v) => set({ roughness: v }, "rough")}
                format={pct}
              />
            </Row>
            <Row param="lacunarity"
              label="Harmonic spread"
              hint="Lacunarity: size step between layers"
            >
              <Slider defaultValue={dv("lacunarity")}
                value={g.lacunarity}
                min={1.2}
                max={4}
                step={0.05}
                onChange={(v) => set({ lacunarity: v }, "lac")}
                format={(v) => `${v.toFixed(2)}×`}
              />
            </Row>
          </Group>
          <Group title="Motion">
            <Row param="evolve" label="Change" hint="How fast the pattern changes shape">
              <Slider defaultValue={dv("evolve")}
                value={g.evolve}
                min={0}
                max={3}
                step={0.01}
                onChange={(v) => set({ evolve: v }, "evolve")}
                format={(v) => (v === 0 ? "frozen" : v.toFixed(2))}
              />
            </Row>
            <Row param="drift_speed" label="Drift">
              <Slider defaultValue={dv("drift_speed")}
                value={g.drift_speed}
                min={0}
                max={3}
                step={0.01}
                onChange={(v) => set({ drift_speed: v }, "drift")}
                format={(v) => (v === 0 ? "none" : v.toFixed(2))}
              />
            </Row>
            {(g.drift_speed > 0 || followed("drift_speed") || g.drift_compass) && g.space === "stage" && (
              <>
                <Row label="Direction is" hint="On the plan: up, down, left or right on the floor plan. Compass: where the wind comes from, turned with north on the floor plan so the lights blow the same way as outside.">
                  <Choice<"plan" | "compass">
                    value={g.drift_compass ? "compass" : "plan"}
                    options={[
                      ["plan", "on the plan"],
                      ["compass", "compass"],
                    ]}
                    onChange={(v) => {
                      // Keep the way it moves on the plan when switching.
                      const plan = driftOnPlan(g.drift_angle, g.drift_compass, north);
                      set({ drift_compass: v === "compass", drift_angle: v === "compass" ? windFromForPlan(plan, north) : Math.round(plan) }, "dirmode");
                    }}
                  />
                </Row>
                <Row
                  param="drift_angle"
                  label={g.drift_compass ? "Wind from" : "Drift direction"}
                  hint={g.drift_compass ? "The compass direction the wind comes from, as a weather report gives it" : "The way the pattern moves on the plan"}
                >
                  {g.drift_compass ? (
                    <CompassInput value={g.drift_angle} north={north ?? 0} onChange={(v) => set({ drift_angle: v }, "dir")} />
                  ) : (
                    <DirectionInput value={g.drift_angle} onChange={(v) => set({ drift_angle: v }, "dir")} />
                  )}
                </Row>
              </>
            )}
          </Group>
          <div style={{ gridColumn: "1 / -1" }}>
            <button className="ghost small" onClick={() => setMore(!more)}>
              {more ? "Fewer settings" : "More settings…"}
            </button>
          </div>
          {more && (
            <>
              <Group title="Shape">
                <Row param="sharpness"
                  label="Sharpness"
                  hint="Soft gradients or crisp edges between low and high"
                >
                  <Slider defaultValue={dv("sharpness")}
                    value={g.sharpness}
                    min={0}
                    max={1}
                    onChange={(v) => set({ sharpness: v }, "sharp")}
                    format={(v) => (v === 0 ? "soft" : pct(v))}
                  />
                </Row>
                <Row param="exponent"
                  label="Exponent"
                  hint="Above 1: sparse bright peaks; below 1: sparse dark gaps"
                >
                  <Slider defaultValue={dv("exponent")}
                    value={g.exponent}
                    min={0.2}
                    max={5}
                    step={0.05}
                    onChange={(v) => set({ exponent: v }, "exp")}
                    format={(v) => v.toFixed(2)}
                  />
                </Row>
                <Row label="Style">
                  <Choice<NoiseStyle>
                    value={g.style}
                    options={[
                      ["smooth", "smooth"],
                      ["turbulent", "turbulent"],
                      ["ridged", "ridged"],
                    ]}
                    onChange={(v) => set({ style: v }, "style")}
                  />
                </Row>
                {space(g.space)}
                {g.space === "stage" && (
                  <Row param="stretch"
                    label="Stretch"
                    hint="Above 1: wide features; below 1: tall features"
                  >
                    <Slider defaultValue={dv("stretch")}
                      value={g.stretch}
                      min={0.2}
                      max={6}
                      step={0.05}
                      onChange={(v) => set({ stretch: v }, "stretch")}
                      format={(v) => `${v.toFixed(2)}×`}
                    />
                  </Row>
                )}
                <Row label="Seed" hint="Another number gives another pattern">
                  <div className="row">
                    <NumberInput
                      value={g.seed}
                      min={0}
                      step={1}
                      width={64}
                      onChange={(v) => set({ seed: Math.round(v) }, "seed")}
                    />
                    <button
                      className="ghost small"
                      onClick={() =>
                        set(
                          { seed: Math.floor(Math.random() * 10000) },
                          "seed-r",
                        )
                      }
                    >
                      New
                    </button>
                  </div>
                </Row>
              </Group>
              {g.space === "stage" && (
                <Group title="Fade">
                  <Row param="fade"
                    label="Fade out"
                    hint="Darken toward one side, like flames fading upward"
                  >
                    <Slider defaultValue={dv("fade")}
                      value={g.fade}
                      min={0}
                      max={1}
                      onChange={(v) => set({ fade: v }, "fade")}
                      format={(v) => (v === 0 ? "none" : pct(v))}
                    />
                  </Row>
                  {g.fade > 0 && (
                    <Row label="Toward">
                      <DirectionInput
                        value={g.fade_angle}
                        onChange={(v) => set({ fade_angle: v }, "fdir")}
                      />
                    </Row>
                  )}
                </Group>
              )}
            </>
          )}
        </div>
      );
    case "chase": {
      const chaseSpace: Space = g.space ?? "strip";
      const chaseShape = g.shape ?? "linear";
      const chaseCenter = g.center ?? [0.5, 0.5];
      return (
        <div className="grid2">
          <Group title="Colours">
            <Row label="Colour">
              <ColorInput
                value={g.color}
                onChange={(c) => set({ color: c }, "c")}
              />
            </Row>
            <Row label="Background">
              <ColorInput
                value={g.background}
                onChange={(c) => set({ background: c }, "bg")}
              />
            </Row>
          </Group>
          <Group title="Where">
            <Row label="Runs">
              <Choice<Space>
                value={chaseSpace}
                options={[
                  ["strip", "along each strip"],
                  ["stage", "across the map"],
                ]}
                onChange={(v) => set({ space: v }, "space")}
              />
            </Row>
            {chaseSpace === "stage" && (
              <Row label="Shape">
                <Choice<"linear" | "radial">
                  value={chaseShape}
                  options={[
                    ["linear", "straight"],
                    ["radial", "rings"],
                  ]}
                  onChange={(v) => set({ shape: v }, "shape")}
                />
              </Row>
            )}
            {chaseSpace === "stage" && chaseShape === "linear" && (
              <Row param="angle" label="Direction" hint="The way it runs over the map (0°: left to right, 90°: top to bottom)">
                <DirectionInput value={g.angle ?? 0} onChange={(v) => set({ angle: v }, "angle")} />
              </Row>
            )}
            {chaseSpace === "stage" && chaseShape === "radial" && (
              <>
                <Row label="Centre X">
                  <Slider
                    value={chaseCenter[0]}
                    min={0}
                    max={1}
                    onChange={(v) => set({ center: [v, chaseCenter[1]] }, "cx")}
                    format={pct}
                  />
                </Row>
                <Row label="Centre Y">
                  <Slider
                    value={chaseCenter[1]}
                    min={0}
                    max={1}
                    onChange={(v) => set({ center: [chaseCenter[0], v] }, "cy")}
                    format={pct}
                  />
                </Row>
              </>
            )}
          </Group>
          <Group title="Segments">
            <Row param="count" label="Count">
              <Slider defaultValue={dv("count")}
                value={g.count}
                min={1}
                max={20}
                step={1}
                onChange={(v) => set({ count: v }, "n")}
                format={(v) => `${v}`}
              />
            </Row>
            <Row param="width" label="Length">
              <Slider defaultValue={dv("width")}
                value={g.width}
                min={0.01}
                max={1}
                onChange={(v) => set({ width: v }, "w")}
                format={pct}
              />
            </Row>
            <Row param="softness" label="Tail" hint="0: hard block; 100%: fades out behind">
              <Slider defaultValue={dv("softness")}
                value={g.softness}
                min={0}
                max={1}
                onChange={(v) => set({ softness: v }, "soft")}
                format={pct}
              />
            </Row>
          </Group>
          <Group title="Motion">
            <Row param="speed" label="Speed" hint="Laps per second">
              <Slider defaultValue={dv("speed")}
                value={g.speed}
                min={-2}
                max={2}
                step={0.01}
                onChange={(v) => set({ speed: v }, "v")}
                format={(v) => `${v.toFixed(2)}/s`}
              />
            </Row>
            {chaseSpace === "strip" && (
              <Row label="Direction">
                <Choice<"f" | "r">
                  value={g.reverse ? "r" : "f"}
                  options={[
                    ["f", "from data in"],
                    ["r", "toward data in"],
                  ]}
                  onChange={(v) => set({ reverse: v === "r" }, "rev")}
                />
              </Row>
            )}
            {chaseSpace === "stage" && chaseShape === "radial" && (
              <Row label="Direction">
                <Choice<"f" | "r">
                  value={g.reverse ? "r" : "f"}
                  options={[
                    ["f", "outward"],
                    ["r", "inward"],
                  ]}
                  onChange={(v) => set({ reverse: v === "r" }, "rev")}
                />
              </Row>
            )}
          </Group>
        </div>
      );
    }
    case "sky": {
      // The engine fills these in; the saved layer only holds placeholders.
      const now = (name: string) => links?.signals?.signals[name]?.value;
      const [sun, from] = [now("sun.elevation"), now("sun.azimuth")];
      const sunText =
        sun === undefined
          ? " (no sun position: set the location in Inputs)"
          : ` (now: sun ${Math.abs(Math.round(sun))}° ${sun < 0 ? "below the horizon" : "high"}${from === undefined ? "" : `, ${compassOf(from)}`})`;
      return (
        <div className="grid2">
          <div className="small muted" style={{ gridColumn: "1 / -1" }}>
            Follows the real sun{links?.signals ? sunText : ""}.
            Set north on the floor plan (Mapping › Floor plan) so the sun side is right. Use Simulate a day to see it at any hour.
            For clouds, add a Noise layer on top: dark grey to white, blend Multiply.
          </div>
          <Row param="sun_side" label="Sun side" hint="How much brighter and warmer the side facing the sun is">
            <Slider defaultValue={dv("sun_side")} value={g.sun_side} min={0} max={1} onChange={(v) => set({ sun_side: v }, "ss")} format={pct} />
          </Row>
          <Row param="night_side" label="Night side" hint="How bright the side facing away from the sun is (100%: as the sky is, 0%: black). At night that is every side">
            <Slider defaultValue={dv("night_side")} value={g.night_side ?? 1} min={0} max={2} onChange={(v) => set({ night_side: v }, "ns")} format={pct} />
          </Row>
          <Row param="night" label="Night" hint="Only while the sun is down: how bright the night sky stays (50%: moonlit blue, 0%: completely black, with blue only around sunrise and sunset)">
            <Slider defaultValue={dv("night")} value={g.night} min={0} max={1} onChange={(v) => set({ night: v }, "n")} format={pct} />
          </Row>
          <Row param="contrast" label="Contrast" hint="How different the sun side and the shade side are (100%: as the sky is)">
            <Slider defaultValue={dv("contrast")} value={g.contrast ?? 1} min={0} max={2} onChange={(v) => set({ contrast: v }, "ct")} format={pct} />
          </Row>
          <Row param="sun_width" label="Sun width" hint="How far the sun side reaches round the room: low is a narrow patch, high reaches all round">
            <Slider defaultValue={dv("sun_width")} value={g.sun_width ?? 0.5} min={0} max={1} onChange={(v) => set({ sun_width: v }, "sw")} format={pct} />
          </Row>
          <Row param="saturation" label="Colour" hint="Colour strength: 0% is grey, 100% as the sky is">
            <Slider defaultValue={dv("saturation")} value={g.saturation ?? 1} min={0} max={2} onChange={(v) => set({ saturation: v }, "sat")} format={pct} />
          </Row>
          <Row param="glow" label="Dawn and dusk glow" hint="Extra colour while the sun is near the horizon (100%: as the sky is)">
            <Slider defaultValue={dv("glow")} value={g.glow ?? 1} min={0} max={2} onChange={(v) => set({ glow: v }, "gl")} format={pct} />
          </Row>
          <Row param="warmth" label="Warmth" hint="Shift the whole sky warmer (+) or cooler (−)">
            <Slider defaultValue={dv("warmth")} value={g.warmth ?? 0} min={-1} max={1} onChange={(v) => set({ warmth: v }, "wm")} format={signedPct} />
          </Row>
          <Row param="brightness" label="Brightness" hint="Overall brightness of this layer (100%: as the sky is)">
            <Slider defaultValue={dv("brightness")} value={g.brightness ?? 1} min={0} max={2} onChange={(v) => set({ brightness: v }, "br")} format={pct} />
          </Row>
        </div>
      );
    }
    case "rain":
      return (
        <div className="grid2">
          <Group title="Rain">
            <Row param="intensity" label="Intensity" hint="0%: a few drops trickling down a window, 100%: hard rain">
              <Slider defaultValue={dv("intensity")} value={g.intensity} min={0} max={1} onChange={(v) => set({ intensity: v }, "in")} format={pct} />
            </Row>
            <Row param="showers" label="Showers" hint="The rain eases off and builds up to the intensity again. 0%: steady rain, 100%: down to a few drops in between">
              <Slider defaultValue={dv("showers")} value={g.showers} min={0} max={1} onChange={(v) => set({ showers: v }, "sh")} format={pct} />
            </Row>
            <Row label="Shower every" hint="Minutes from one shower to the next. Has no effect while Showers is 0%">
              <Slider defaultValue={dv("cycle")} value={g.cycle} min={0.5} max={60} step={0.5} onChange={(v) => set({ cycle: v }, "cy")} format={(v) => `${v} min`} />
            </Row>
          </Group>
          <Group title="Colours">
            <Row label="Drops">
              <ColorInput value={g.color} onChange={(c) => set({ color: c }, "c")} />
            </Row>
            <Row label="Glass" hint="The colour behind the drops">
              <ColorInput value={g.background} onChange={(c) => set({ background: c }, "bg")} />
            </Row>
          </Group>
          <Group title="Drops">
            <Row param="size" label="Drop size" hint="Drop width, as a share of the area's longest side (or of the strip's length)">
              <Slider defaultValue={dv("size")} value={g.size} min={0.005} max={0.15} step={0.005} onChange={(v) => set({ size: v }, "sz")} format={(v) => `${(v * 100).toFixed(1)}%`} />
            </Row>
            <Row param="trail" label="Trail" hint="How long a wet trail the drops leave">
              <Slider defaultValue={dv("trail")} value={g.trail} min={0} max={1} onChange={(v) => set({ trail: v }, "tr")} format={pct} />
            </Row>
            <Row param="splash" label="Splashes" hint="Drops that burst on the glass">
              <Slider defaultValue={dv("splash")} value={g.splash} min={0} max={1} onChange={(v) => set({ splash: v }, "sp")} format={pct} />
            </Row>
          </Group>
          <Group title="Motion">
            {space(g.space)}
            <Row param="speed" label="Speed">
              <Slider defaultValue={dv("speed")} value={g.speed} min={0} max={3} step={0.05} onChange={(v) => set({ speed: v }, "v")} format={(v) => `${v.toFixed(2)}×`} />
            </Row>
            {g.space === "stage" ? (
              <Row param="angle" label="Falls toward" hint="↓ is down on the map">
                <DirectionInput value={g.angle} onChange={(v) => set({ angle: v }, "a")} />
              </Row>
            ) : (
              <Row label="Direction">
                <Choice<"f" | "r">
                  value={g.reverse ? "r" : "f"}
                  options={[
                    ["f", "from data in"],
                    ["r", "toward data in"],
                  ]}
                  onChange={(v) => set({ reverse: v === "r" }, "rev")}
                />
              </Row>
            )}
          </Group>
        </div>
      );
    case "lightning":
      return (
        <div className="grid2">
          <Group title="Storm">
            <Row param="rate" label="Strikes" hint="Per minute on average; they come at random moments">
              <Slider defaultValue={dv("rate")} value={g.rate} min={0} max={24} step={0.5} onChange={(v) => set({ rate: v }, "r")} format={(v) => `${v}/min`} />
            </Row>
            <Row param="bolts" label="Bolts" hint="Share of the strikes that show a bolt. The others stay in the clouds and only light the sky">
              <Slider defaultValue={dv("bolts")} value={g.bolts} min={0} max={1} onChange={(v) => set({ bolts: v }, "bo")} format={pct} />
            </Row>
            <Row param="showers" label="Eases off" hint="The storm eases off and builds up again. 0%: steady. With the same time as Showers in a Rain layer, the two stay in step">
              <Slider defaultValue={dv("showers")} value={g.showers} min={0} max={1} onChange={(v) => set({ showers: v }, "sh")} format={pct} />
            </Row>
            <Row label="Storm every" hint="Minutes from one storm to the next. Has no effect while Eases off is 0%">
              <Slider defaultValue={dv("cycle")} value={g.cycle} min={0.5} max={60} step={0.5} onChange={(v) => set({ cycle: v }, "cy")} format={(v) => `${v} min`} />
            </Row>
          </Group>
          <Group title="Flash">
            <Row param="glow" label="Sky flash" hint="How strongly a strike lights the rest of the room. 0%: only the bolt">
              <Slider defaultValue={dv("glow")} value={g.glow} min={0} max={1} onChange={(v) => set({ glow: v }, "gl")} format={pct} />
            </Row>
            <Row param="flicker" label="Flicker" hint="How strongly a strike flickers after the first flash. Never more than three flashes in a second, the limit for people sensitive to flashing light">
              <Slider defaultValue={dv("flicker")} value={g.flicker} min={0} max={1} onChange={(v) => set({ flicker: v }, "fl")} format={pct} />
            </Row>
            <Row param="afterglow" label="Afterglow" hint="How long a strike takes to glow out">
              <Slider defaultValue={dv("afterglow")} value={g.afterglow} min={0} max={4} step={0.1} onChange={(v) => set({ afterglow: v }, "ag")} format={(v) => `${v.toFixed(1)} s`} />
            </Row>
            <Row label="Build-up" hint="How long the bolt creeps across the room before it strikes">
              <Slider defaultValue={dv("leader")} value={g.leader} min={0} max={1} step={0.05} onChange={(v) => set({ leader: v }, "le")} format={(v) => `${v.toFixed(2)} s`} />
            </Row>
          </Group>
          <Group title="Colours">
            <Row label="Bolt">
              <ColorInput value={g.color} onChange={(c) => set({ color: c }, "c")} />
            </Row>
            <Row label="Sky" hint="The light around the bolt, and the afterglow">
              <ColorInput value={g.sky} onChange={(c) => set({ sky: c }, "sk")} />
            </Row>
          </Group>
          <Group title="Bolt">
            <Row label="Runs" hint="Strip to strip: the strips along the bolt light up whole. Across the area: a thin drawn bolt, best where strips hang close together">
              <Choice<Space>
                value={g.space}
                options={[
                  ["strip", "strip to strip"],
                  ["stage", "across the area"],
                ]}
                onChange={(s) => set({ space: s }, "space")}
              />
            </Row>
            <Row param="size" label="Width" hint={g.space === "strip" ? "How far from the bolt's path strips are struck" : "Width of the bolt, as a share of the area's longest side"}>
              <Slider defaultValue={dv("size")} value={g.size} min={0.01} max={0.15} step={0.005} onChange={(v) => set({ size: v }, "sz")} format={(v) => `${(v * 100).toFixed(1)}%`} />
            </Row>
            <Row param="branches" label="Branches" hint={g.space === "strip" ? "How many of the strips along the path are struck" : "How many side branches, and how long"}>
              <Slider defaultValue={dv("branches")} value={g.branches} min={0} max={1} onChange={(v) => set({ branches: v }, "br")} format={pct} />
            </Row>
            <Row label="Jagged" hint={g.space === "strip" ? "How crooked the path is, and how uneven the light along each strip" : "How crooked the bolt is"}>
              <Slider defaultValue={dv("jagged")} value={g.jagged} min={0} max={1} onChange={(v) => set({ jagged: v }, "j")} format={pct} />
            </Row>
            <Row label="Stray" hint="How far strikes stray from the direction. 100%: any way across the room">
              <Slider defaultValue={dv("spread")} value={g.spread} min={0} max={1} onChange={(v) => set({ spread: v }, "sp")} format={pct} />
            </Row>
            {g.spread < 1 && (
              <Row param="angle" label="Strikes toward" hint="↓ is down on the map">
                <DirectionInput value={g.angle} onChange={(v) => set({ angle: v }, "a")} />
              </Row>
            )}
          </Group>
        </div>
      );
    case "flames":
      return (
        <div className="grid2">
          <Group title="Flames">
            <Row param="height" label="Height" hint="How far the flames reach. 0%: only the embers glow">
              <Slider defaultValue={dv("height")} value={g.height} min={0} max={1.2} onChange={(v) => set({ height: v }, "height")} format={pct} />
            </Row>
            <Row param="size" label="Flame width" hint="Width of one flame, as a share of the area's longest side. Wider flames move slower">
              <Slider defaultValue={dv("size")} value={g.size} min={0.03} max={0.5} onChange={(v) => set({ size: v }, "size")} format={pct} />
            </Row>
            <Row param="turbulence" label="Wildness" hint="0%: calm, steady flames, 100%: they whip about and tear apart">
              <Slider defaultValue={dv("turbulence")} value={g.turbulence} min={0} max={1} onChange={(v) => set({ turbulence: v }, "turbulence")} format={pct} />
            </Row>
            <Row param="sparks" label="Sparks" hint="Sparks that fly up and burn out">
              <Slider defaultValue={dv("sparks")} value={g.sparks} min={0} max={1} onChange={(v) => set({ sparks: v }, "sparks")} format={pct} />
            </Row>
            <Row param="embers" label="Embers" hint="Glow of the embers where the fire starts">
              <Slider defaultValue={dv("embers")} value={g.embers} min={0} max={1} onChange={(v) => set({ embers: v }, "embers")} format={pct} />
            </Row>
          </Group>
          <Group title="Colours">
            <div style={{ gridColumn: "1 / -1" }}>
              <PaletteEditor stops={g.palette} onChange={(palette, key) => set({ palette }, key)} />
            </div>
          </Group>
          <Group title="Motion">
            {space(g.space)}
            <Row param="speed" label="Speed" hint="1× is the pace of a real fire">
              <Slider defaultValue={dv("speed")} value={g.speed} min={0} max={3} step={0.05} onChange={(v) => set({ speed: v }, "speed")} format={(v) => `${v.toFixed(2)}×`} />
            </Row>
            {g.space === "stage" ? (
              <>
                <Row param="angle" label="Rises toward" hint="The flames start at the opposite side. ↑ is up on the map">
                  <DirectionInput value={g.angle} onChange={(v) => set({ angle: v }, "angle")} />
                </Row>
                <Row param="width" label="Burning part" hint="How much of the side burns: less gives a campfire in the middle">
                  <Slider defaultValue={dv("width")} value={g.width} min={0.1} max={1} onChange={(v) => set({ width: v }, "width")} format={pct} />
                </Row>
                <Row param="wind" label="Wind" hint="Leans the flames to one side">
                  <Slider defaultValue={dv("wind")} value={g.wind} min={-1} max={1} onChange={(v) => set({ wind: v }, "wind")} format={signedPct} />
                </Row>
              </>
            ) : (
              <Row label="Direction">
                <Choice<"f" | "r">
                  value={g.reverse ? "r" : "f"}
                  options={[
                    ["f", "from data in"],
                    ["r", "toward data in"],
                  ]}
                  onChange={(v) => set({ reverse: v === "r" }, "rev")}
                />
              </Row>
            )}
          </Group>
        </div>
      );
    case "media":
      return <MediaEditor g={g} set={set} />;
    case "particles": {
      const fw = g.effect === "fireworks";
      const snow = g.effect === "snow";
      const names = particleLabels[g.effect];
      return (
        <div className="grid2">
          <Group title="Effect">
            <Row label="Effect" hint="Picking another one starts from its own colours and settings">
              <select
                value={g.effect}
                onChange={(e) => set({ ...PARTICLE_EFFECTS[e.target.value as ParticleEffect], space: g.space, reverse: g.reverse }, "effect")}
              >
                <option value="fireworks">Fireworks</option>
                <option value="shooting_stars">Shooting stars</option>
                <option value="snow">Snow</option>
                <option value="embers">Embers</option>
              </select>
            </Row>
            {fw && (
              <Row label="Bursts">
                <select value={g.burst} onChange={(e) => set({ burst: e.target.value as Burst }, "burst")}>
                  <option value="mixed">Mixed</option>
                  <option value="peony">Ball</option>
                  <option value="chrysanthemum">Ball with trails</option>
                  <option value="willow">Golden willow</option>
                  <option value="palm">Palm</option>
                  <option value="ring">Ring</option>
                  <option value="crackle">Crackling</option>
                </select>
              </Row>
            )}
            <Row param="amount" label="Amount" hint="How many. 0%: none, 100%: a grand finale, a blizzard. Can follow a signal">
              <Slider defaultValue={dv("amount")} value={g.amount} min={0} max={1} onChange={(v) => set({ amount: v }, "am")} format={pct} />
            </Row>
          </Group>
          <Group title="Colours">
            <div style={{ gridColumn: "1 / -1" }}>
              <PaletteEditor stops={g.palette} onChange={(palette, key) => set({ palette }, key)} />
              <div className="small muted" style={{ marginTop: 4 }}>
                {g.effect === "embers" ? "Embers go through the colours from left to right as they cool." : "Each one picks one of these colours."}
              </div>
            </div>
            <Row label="Background">
              <ColorInput value={g.background} onChange={(c) => set({ background: c }, "bg")} />
            </Row>
          </Group>
          <Group title="Look">
            <Row param="size" label="Size" hint="Width of a spark, as a share of the area's longest side (or of the strip's length). Larger ones are easier to see on strips that hang far apart">
              <Slider defaultValue={dv("size")} value={g.size} min={0.005} max={0.15} step={0.005} onChange={(v) => set({ size: v }, "sz")} format={(v) => `${(v * 100).toFixed(1)}%`} />
            </Row>
            {!snow && (
              <>
                <Row param="spread" label={names.spread}>
                  <Slider defaultValue={dv("spread")} value={g.spread} min={0} max={2} onChange={(v) => set({ spread: v }, "sprd")} format={pct} />
                </Row>
                <Row param="trail" label="Trail">
                  <Slider defaultValue={dv("trail")} value={g.trail} min={0} max={1} onChange={(v) => set({ trail: v }, "tr")} format={pct} />
                </Row>
                <Row param="flash" label="Glow" hint="How strongly they light up their surroundings, so the strips in between see them too">
                  <Slider defaultValue={dv("flash")} value={g.flash} min={0} max={1} onChange={(v) => set({ flash: v }, "fl")} format={pct} />
                </Row>
              </>
            )}
            <Row param="twinkle" label={names.twinkle}>
              <Slider defaultValue={dv("twinkle")} value={g.twinkle} min={0} max={1} onChange={(v) => set({ twinkle: v }, "tw")} format={pct} />
            </Row>
          </Group>
          <Group title="Motion">
            {space(g.space)}
            <Row param="speed" label="Speed">
              <Slider defaultValue={dv("speed")} value={g.speed} min={0} max={3} step={0.05} onChange={(v) => set({ speed: v }, "v")} format={(v) => `${v.toFixed(2)}×`} />
            </Row>
            {fw && (
              <>
                <Row param="gravity" label="Gravity" hint="How strongly the stars fall. 0%: they stay where they burst, as seen from right below">
                  <Slider defaultValue={dv("gravity")} value={g.gravity} min={0} max={2} onChange={(v) => set({ gravity: v }, "gr")} format={pct} />
                </Row>
                <Row label="Rockets">
                  <Choice<"y" | "n">
                    value={g.rockets ? "y" : "n"}
                    options={[
                      ["y", "rise first"],
                      ["n", "bursts only"],
                    ]}
                    onChange={(v) => set({ rockets: v === "y" }, "ro")}
                  />
                </Row>
              </>
            )}
            {g.space === "stage" ? (
              <>
                <Row param="angle" label={names.angle} hint="↓ is down on the map">
                  <DirectionInput value={g.angle} onChange={(v) => set({ angle: v }, "a")} />
                </Row>
                {g.effect !== "shooting_stars" && (
                  <Row param="wind" label="Wind" hint="Blows them sideways">
                    <Slider defaultValue={dv("wind")} value={g.wind} min={-1} max={1} onChange={(v) => set({ wind: v }, "wi")} format={signedPct} />
                  </Row>
                )}
              </>
            ) : (
              <Row label="Direction">
                <Choice<"f" | "r">
                  value={g.reverse ? "r" : "f"}
                  options={[
                    ["f", "from data in"],
                    ["r", "toward data in"],
                  ]}
                  onChange={(v) => set({ reverse: v === "r" }, "rev")}
                />
              </Row>
            )}
          </Group>
        </div>
      );
    }
    case "aurora":
      return (
        <div className="grid2">
          <Group title="Aurora">
            <Row param="activity" label="Activity" hint="0%: a calm, even arc; 100%: a dancing storm of rays and folds">
              <Slider defaultValue={dv("activity")} value={g.activity} min={0} max={1} onChange={(v) => set({ activity: v }, "ac")} format={pct} />
            </Row>
            <Row param="storms" label="Outbreaks" hint="The aurora calms down and breaks out again on its own. 0%: always as active, 100%: nearly still in between">
              <Slider defaultValue={dv("storms")} value={g.storms} min={0} max={1} onChange={(v) => set({ storms: v }, "st")} format={pct} />
            </Row>
            <Row label="Outbreak every" hint="Minutes from one outbreak to the next. Has no effect while Outbreaks is 0%">
              <Slider defaultValue={dv("cycle")} value={g.cycle} min={1} max={60} step={0.5} onChange={(v) => set({ cycle: v }, "cy")} format={(v) => `${v} min`} />
            </Row>
          </Group>
          <Group title="Colours, lower edge to ray tips">
            <div style={{ gridColumn: "1 / -1" }}>
              <PaletteEditor stops={g.palette} onChange={(palette, key) => set({ palette }, key)} />
            </div>
            <Row label="Sky" hint="The colour behind the curtains">
              <ColorInput value={g.background} onChange={(c) => set({ background: c }, "bg")} />
            </Row>
            <Row param="glow" label="Sky glow" hint="Faint light in the sky around the curtains">
              <Slider defaultValue={dv("glow")} value={g.glow} min={0} max={1} onChange={(v) => set({ glow: v }, "gl")} format={pct} />
            </Row>
          </Group>
          <Group title="Curtains">
            <Row param="curtains" label="Curtains" hint="How many hang behind each other">
              <Slider defaultValue={dv("curtains")} value={g.curtains} min={1} max={6} step={1} onChange={(v) => set({ curtains: v }, "n")} format={(v) => `${+v.toFixed(1)}`} />
            </Row>
            <Row param="height" label="Height" hint="How tall the curtains are, as a share of the area">
              <Slider defaultValue={dv("height")} value={g.height} min={0.1} max={1.5} step={0.05} onChange={(v) => set({ height: v }, "h")} format={pct} />
            </Row>
            <Row param="folds" label="Folds" hint="How deeply they wave and fold over themselves">
              <Slider defaultValue={dv("folds")} value={g.folds} min={0} max={1} onChange={(v) => set({ folds: v }, "fo")} format={pct} />
            </Row>
            <Row param="rays" label="Rays" hint="How clearly the rays stand out. 0%: smooth curtains">
              <Slider defaultValue={dv("rays")} value={g.rays} min={0} max={1} onChange={(v) => set({ rays: v }, "ry")} format={pct} />
            </Row>
            <Row param="size" label="Size" hint="Size of the folds and rays">
              <Slider defaultValue={dv("size")} value={g.size} min={0.3} max={3} step={0.05} onChange={(v) => set({ size: v }, "sz")} format={(v) => `${v.toFixed(2)}×`} />
            </Row>
            <Row label="Seed" hint="Another number gives another aurora">
              <div className="row">
                <NumberInput value={g.seed} min={0} step={1} width={64} onChange={(v) => set({ seed: Math.round(v) }, "seed")} />
                <button className="ghost small" onClick={() => set({ seed: Math.floor(Math.random() * 10000) }, "seed-r")}>
                  New
                </button>
              </div>
            </Row>
          </Group>
          <Group title="View and motion">
            <Row label="Seen" hint="From underneath the rays meet in one point, as when an aurora is right overhead">
              <Choice<"side" | "overhead">
                value={g.view}
                options={[
                  ["side", "from the side"],
                  ["overhead", "from underneath"],
                ]}
                onChange={(v) => set({ view: v }, "view")}
              />
            </Row>
            {g.view === "side" ? (
              <Row param="angle" label="Rays point" hint="↑ is up on the map">
                <DirectionInput value={g.angle} onChange={(v) => set({ angle: v }, "a")} />
              </Row>
            ) : (
              <>
                <Row label="Centre X">
                  <Slider defaultValue={dv("center", 0)} value={g.center[0]} min={0} max={1} onChange={(v) => set({ center: [v, g.center[1]] }, "cx")} format={pct} />
                </Row>
                <Row label="Centre Y">
                  <Slider defaultValue={dv("center", 1)} value={g.center[1]} min={0} max={1} onChange={(v) => set({ center: [g.center[0], v] }, "cy")} format={pct} />
                </Row>
              </>
            )}
            <Row param="speed" label="Speed" hint="0 stands still">
              <Slider defaultValue={dv("speed")} value={g.speed} min={0} max={3} step={0.05} onChange={(v) => set({ speed: v }, "v")} format={(v) => `${v.toFixed(2)}×`} />
            </Row>
          </Group>
        </div>
      );
    case "sparkle":
      return (
        <div className="grid2">
          <Group title="Colours">
            <Row label="Flash">
              <ColorInput
                value={g.color}
                onChange={(c) => set({ color: c }, "c")}
              />
            </Row>
            <Row label="Background">
              <ColorInput
                value={g.background}
                onChange={(c) => set({ background: c }, "bg")}
              />
            </Row>
          </Group>
          <Group title="Flashes">
            <Row param="density" label="Density">
              <Slider defaultValue={dv("density")}
                value={g.density}
                min={0}
                max={0.5}
                onChange={(v) => set({ density: v }, "d")}
                format={pct}
              />
            </Row>
            <Row param="speed" label="Rate">
              <Slider defaultValue={dv("speed")}
                value={g.speed}
                min={0.05}
                max={8}
                step={0.05}
                onChange={(v) => set({ speed: v }, "v")}
                format={(v) => `${v.toFixed(2)}/s`}
              />
            </Row>
            <Row param="decay" label="Length" hint="How long each flash glows">
              <Slider defaultValue={dv("decay")}
                value={g.decay}
                min={0.05}
                max={1}
                onChange={(v) => set({ decay: v }, "decay")}
                format={pct}
              />
            </Row>
          </Group>
        </div>
      );
  }
}

/** Angle with arrow buttons for the common directions. */
export function DirectionInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (v: number) => void;
}) {
  const dirs: [number, string][] = [
    [270, "↑"],
    [0, "→"],
    [90, "↓"],
    [180, "←"],
  ];
  return (
    <div className="row" style={{ gap: 4 }}>
      {dirs.map(([a, l]) => (
        <button
          key={a}
          className={Math.round(value) === a ? "on small" : "ghost small"}
          onClick={() => onChange(a)}
        >
          {l}
        </button>
      ))}
      <NumberInput
        value={Math.round(value)}
        min={0}
        max={360}
        step={5}
        width={56}
        onChange={onChange}
      />
      °
    </div>
  );
}

/** A compass bearing (where the wind comes from): compass points, degrees, and a small dial with the way it blows on the plan. */
function CompassInput({ value, north, onChange }: { value: number; north: number; onChange: (v: number) => void }) {
  const points = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const v = ((Math.round(value) % 360) + 360) % 360;
  // The way it blows, clockwise from up on the plan.
  const toward = (v + 180 + north) % 360;
  // Drag the dial: point the arrow the way the wind should blow on the plan.
  const fromPointer = (e: ReactPointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const a = (Math.atan2(e.clientX - r.left - r.width / 2, -(e.clientY - r.top - r.height / 2)) * 180) / Math.PI;
    const from = (((a - north + 180) % 360) + 360) % 360;
    onChange(e.shiftKey ? Math.round(from) % 360 : (Math.round(from / 5) * 5) % 360);
  };
  return (
    <div className="row" style={{ gap: 4, alignItems: "center" }}>
      <svg
        viewBox="-14 -14 28 28"
        width={30}
        height={30}
        aria-label={`Blows toward ${compass(v + 180)}`}
        style={{ flex: "none", cursor: "pointer", touchAction: "none" }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => e.buttons === 1 && fromPointer(e)}
      >
        <title>{`Wind from ${compass(v)}, blowing toward ${compass(v + 180)}. The arrow is the way it blows on the floor plan (drag to turn it); the dot is north.`}</title>
        <circle r={12.5} fill="none" stroke="currentColor" opacity={0.3} />
        <circle r={2} cx={12.5 * Math.sin((north * Math.PI) / 180)} cy={-12.5 * Math.cos((north * Math.PI) / 180)} fill="#f5b041" />
        <g transform={`rotate(${toward})`}>
          <path d="M0 -10 L4 -3 L1 -3 L1 9 L-1 9 L-1 -3 L-4 -3 Z" fill="currentColor" />
        </g>
      </svg>
      <select value={v % 45 === 0 ? String(v) : ""} onChange={(e) => e.target.value !== "" && onChange(Number(e.target.value))} title="Compass point the wind comes from">
        {v % 45 !== 0 && <option value="">{compass(v)}</option>}
        {points.map((p, i) => (
          <option key={p} value={String(i * 45)}>
            {p}
          </option>
        ))}
      </select>
      <NumberInput value={v} min={0} max={359} step={5} width={60} onChange={(x) => onChange(((Math.round(x) % 360) + 360) % 360)} />
    </div>
  );
}

/**
 * Colour stops on a bar: click the bar to add a stop, drag a marker to move it, click a marker
 * to pick its colour. The signal button lets a colour follow a signal. Presets and reverse below.
 */
export function PaletteEditor({
  stops,
  hard = false,
  onChange,
}: {
  stops: Stop[];
  hard?: boolean;
  onChange: (s: Stop[], key: string) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState(0);
  const drag = useRef<{ i: number; key: string } | null>(null);
  const cur = stops[Math.min(sel, stops.length - 1)];
  const links = useLayerLinks();
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(true);
  const shown = stopsNow(stops, links?.signals ?? null);
  const follow = cur?.follow;
  const posAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return (
      Math.round(
        Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * 1000,
      ) / 1000
    );
  };
  const setStop = (i: number, c: Partial<Stop>, key: string) =>
    onChange(
      stops.map((s, j) => (j === i ? { ...s, ...c } : s)),
      key,
    );
  return (
    <div className="palette">
      <div
        ref={bar}
        className="palette-bar"
        style={{ background: stopsCss(shown, hard, rgbCss) }}
        title="Click to add a colour"
        onPointerDown={(e) => {
          if (e.target !== bar.current) return;
          const pos = posAt(e.clientX);
          onChange(
            [...stops, { pos, color: colorAt(shown, pos) as Rgb }],
            "add",
          );
          setSel(stops.length);
        }}
      >
        {shown.map((s, i) => (
          <div
            key={i}
            className={`palette-stop ${i === sel ? "sel" : ""} ${s.follow ? "linked" : ""}`}
            style={{ left: `${s.pos * 100}%`, background: rgbCss(s.color) }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setSel(i);
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              drag.current = { i, key: `drag-${Date.now()}` };
            }}
            onPointerMove={(e) => {
              if (drag.current?.i === i)
                setStop(i, { pos: posAt(e.clientX) }, drag.current.key);
            }}
            onPointerUp={() => (drag.current = null)}
          />
        ))}
      </div>
      {cur && (
        <div
          className="row small"
          style={{ gap: 6, marginTop: 6, flexWrap: "wrap", position: "relative" }}
        >
          {follow ? (
            <span
              className="color-now"
              style={{ background: rgbCss(shown[stops.indexOf(cur)].color) }}
              title={`Follows ${signalLabel(follow.signal)}: this is the colour now`}
            />
          ) : (
            <ColorInput
              value={cur.color}
              onChange={(c) => setStop(sel, { color: c }, `c${sel}`)}
            />
          )}
          {links && (
            <SignalButton
              linked={!!follow}
              open={!!follow && open}
              title={
                follow
                  ? `Follows ${signalLabel(follow.signal)}. Click to ${open ? "close" : "open"} its colours.`
                  : "Let this colour follow a signal: the time, the sun, the weather or a sensor"
              }
              onClick={() => (follow ? setOpen(!open) : setPicking(!picking))}
            />
          )}
          {links && picking && !follow && (
            <SignalPicker
              names={links.names}
              signals={links.signals}
              onClose={() => setPicking(false)}
              onPick={(n) => {
                setStop(sel, { follow: newColorFollow(n, cur.color, links.signals) }, "follow");
                setOpen(true);
                setPicking(false);
              }}
            />
          )}
          <span className="muted">at</span>
          <NumberInput
            value={Math.round(cur.pos * 100)}
            min={0}
            max={100}
            width={54}
            onChange={(v) => setStop(sel, { pos: v / 100 }, `p${sel}`)}
          />
          %
          <button
            className="ghost small"
            disabled={stops.length <= 2}
            onClick={() => {
              onChange(
                stops.filter((_, j) => j !== sel),
                "rm",
              );
              setSel(0);
            }}
          >
            Remove
          </button>
          <span className="grow" />
          <button
            className="ghost small"
            title="Reverse the colours"
            onClick={() =>
              onChange(
                stops.map((s) => ({ ...s, pos: 1 - s.pos })),
                "rev",
              )
            }
          >
            ⇄
          </button>
          <select
            value=""
            onChange={(e) => {
              const p = PALETTES.find((x) => x.name === e.target.value);
              if (p) {
                onChange(structuredClone(p.stops), "preset");
                setSel(0);
              }
            }}
          >
            <option value="">Palette…</option>
            {PALETTES.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </select>
        </div>
      )}
      {links && follow && open && (
        <ColorFollowPanel
          follow={follow}
          own={cur.color}
          signals={links.signals}
          names={links.names}
          onChange={(f, key) => setStop(sel, { follow: f }, `f${sel}-${key}`)}
          onOwn={(c) => setStop(sel, { color: c }, `c${sel}`)}
        />
      )}
    </div>
  );
}

const TIME_FADES: [number, string][] = [
  [2, "Fade 2 h"],
  [1, "Fade 1 h"],
  [0.5, "Fade 30 min"],
  [0.25, "Fade 15 min"],
];

/** A colour that follows a signal: its colours along the signal on a bar, then one row per point. */
function ColorFollowPanel({
  follow,
  own,
  signals,
  names,
  onChange,
  onOwn,
}: {
  follow: ColorFollow;
  /** The stop's own colour, shown while the signal has no value. */
  own: Rgb;
  signals: SignalsView | null;
  names: string[];
  onChange: (f: ColorFollow | undefined, key: string) => void;
  onOwn: (c: Rgb) => void;
}) {
  const [picking, setPicking] = useState(false);
  const { signal, points } = follow;
  const clock = signal === "time.hour";
  const wrap = wrapOf(signal);
  const unit = signalUnit(signals, signal);
  const now = lightsValue(signals, signal);
  const show = (v: number) => (clock ? hhmm(Math.round(v * 60) % 1440) : formatSignal(signal, v, unit));
  const setPoints = (p: ColorPoint[], key: string) => onChange({ ...follow, points: p }, key);
  const set = (i: number, c: Partial<ColorPoint>, key: string) =>
    setPoints(
      points.map((p, j) => (j === i ? { ...p, ...c } : p)),
      `${key}${i}`,
    );
  const sorted = sortPoints(points);
  const [lo, hi] = barRange(follow);
  const at = (k: number) => lo + (hi - lo) * k;
  const bar = Array.from({ length: 97 }, (_, i) => rgbCss(colorAtValue(points, at(i / 96), wrap) ?? own));
  return (
    <div className="color-follow small">
      <div className="row" style={{ gap: 6, position: "relative", marginBottom: 8 }}>
        <button type="button" className="sig-chip" onClick={() => setPicking(!picking)} title="Replace the signal">
          <span className={`sig-dot${now === null ? " grey" : ""}`} />
          {signalLabel(signal)} <span className="muted">▾</span>
        </button>
        <span className="grow" />
        <span className="muted">{now === null ? "No value yet" : `Now ${show(now)}`}</span>
        {picking && (
          <SignalPicker
            names={names}
            signals={signals}
            current={signal}
            onClose={() => setPicking(false)}
            onPick={(n) => {
              onChange(changeSignal(follow, n, signals), "signal");
              setPicking(false);
            }}
          />
        )}
      </div>
      <div className="cf-bar" style={{ background: `linear-gradient(90deg, ${bar.join(", ")})` }} title="This colour along the signal. The line is now.">
        {now !== null && <span className="now" style={{ left: `${Math.min(100, Math.max(0, ((now - lo) / (hi - lo)) * 100))}%` }} />}
      </div>
      <div className="cf-scale muted">
        {clock ? ["00", "06", "12", "18", "24"].map((h) => <span key={h}>{h}</span>) : [0, 0.5, 1].map((k) => <span key={k}>{show(+at(k).toPrecision(3))}</span>)}
      </div>
      {points.map((p, i) => {
        const k = sorted.indexOf(p);
        // The first point has one before it only when the signal goes round.
        const before = k > 0 ? sorted[k - 1] : wrap && points.length > 1 ? sorted[sorted.length - 1] : null;
        // Put the rows in order once the value is typed, not while typing it.
        const sort = () => points.some((x, j) => x !== sorted[j]) && setPoints(sorted, "sort");
        return (
          <div key={i} className="cf-row">
            {clock ? (
              <span onBlur={sort}>
                <TimeInput value={Math.round(p.at * 60) % 1440} onChange={(m) => set(i, { at: m / 60 }, "at")} />
              </span>
            ) : (
              <span className="row" style={{ gap: 4 }} onBlur={sort}>
                <NumberInput value={p.at} width={76} min={wrap ? 0 : undefined} max={wrap ?? undefined} onChange={(v) => set(i, { at: v }, "at")} />
                <span className="muted">{unit}</span>
              </span>
            )}
            <ColorInput value={p.color} onChange={(c) => set(i, { color: c }, "c")} />
            <span className="grow" />
            {points.length > 1 && (
              <button type="button" className="ghost small" title="Remove this colour" onClick={() => setPoints(points.filter((_, j) => j !== i), "rm")}>
                ✕
              </button>
            )}
            {before && (
              <select
                className="cf-fade"
                title="How it changes to this colour, which it reaches at the value above"
                value={p.fade === undefined ? "" : String(p.fade)}
                onChange={(e) => set(i, { fade: e.target.value === "" ? undefined : Number(e.target.value) }, "f")}
              >
                <option value="">Fade from {show(before.at)}</option>
                {clock &&
                  TIME_FADES.map(([h, label]) => (
                    <option key={h} value={String(h)}>
                      {label}
                    </option>
                  ))}
                {!!p.fade && !(clock && TIME_FADES.some(([h]) => h === p.fade)) && <option value={String(p.fade)}>Fade over {+p.fade.toFixed(2)} {unit}</option>}
                <option value="0">At once</option>
              </select>
            )}
          </div>
        );
      })}
      {!clock && (
        <div className="row" style={{ gap: 6, marginTop: 8 }} title="The colour while the signal has no value, or none for 3 hours">
          <span className="muted">No value</span>
          <ColorInput value={own} onChange={onOwn} />
        </div>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        <button type="button" className="small" onClick={() => setPoints(addPoint(follow), "add")}>
          + Colour
        </button>
        <span className="grow" />
        <button type="button" className="small danger" title="Stop following: one colour again" onClick={() => onChange(undefined, "unlink")}>
          Unlink
        </button>
      </div>
    </div>
  );
}
