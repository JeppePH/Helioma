import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type {
  Generator,
  GradientShape,
  NoiseStyle,
  Repeat,
  Rgb,
  Space,
  Stop,
  TimeColor,
} from "../types";
import { ColorInput, NumberInput, Slider, rgbCss } from "../ui";
import { Icon } from "../icons";
import { hhmm, parseHhmm } from "../library";
import { addTime, colorAt, colorAtTime, GENERATORS, PALETTES, stopsAtTime, stopsCss } from "./generators";
import { compass, driftOnPlan, fresh, windFromForPlan } from "../signals";
import { ParamRow, useLayerLinks } from "./SignalLink";

type OnChange = (g: Generator, key: string) => void;

/** A small preview of what the generator looks like, for layer lists and the day bar. */
export function swatch(g: Generator): string {
  switch (g.kind) {
    case "solid":
    case "chase":
    case "sparkle":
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
      return stopsCss(g.palette, false, rgbCss);
    case "sky":
      return "linear-gradient(90deg, #ffcf8a, #8fb6ff)";
  }
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signedPct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
const compassOf = (deg: number) => ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const deg = (v: number) => `${Math.round(v)}°`;

/** A setting: label and control. With `param` (the generator field) it gets a signal button. */
function Row({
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

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <div className="gen-group">{title}</div>
      {children}
    </>
  );
}

function Choice<T extends string>({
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
  const defaults = GENERATORS.find((d) => d.kind === g.kind)?.make() as Record<string, unknown> | undefined;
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
    case "sky":
      return (
        <div className="grid2">
          <div className="small muted" style={{ gridColumn: "1 / -1" }}>
            Follows the real sun and clouds{g.elevation !== undefined ? ` (now: sun ${Math.round(g.elevation)}° high, ${compassOf(g.azimuth ?? 180)}, clouds ${Math.round(g.clouds ?? 0)}%)` : ""}.
            Set north on the floor plan (Mapping › Floor plan) so the sun side is right. Use Simulate a day to see it at any hour.
          </div>
          <Row param="sun_side" label="Sun side" hint="How much brighter and warmer the side facing the sun is">
            <Slider defaultValue={dv("sun_side")} value={g.sun_side} min={0} max={1} onChange={(v) => set({ sun_side: v }, "ss")} format={pct} />
          </Row>
          <Row param="night" label="Night" hint="How bright the night sky stays (50%: moonlit blue)">
            <Slider defaultValue={dv("night")} value={g.night} min={0} max={1} onChange={(v) => set({ night: v }, "n")} format={pct} />
          </Row>
          <Row param="cloud_effect" label="Clouds" hint="How much clouds grey and soften the light">
            <Slider defaultValue={dv("cloud_effect")} value={g.cloud_effect} min={0} max={1} onChange={(v) => set({ cloud_effect: v }, "ce")} format={pct} />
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
function DirectionInput({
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
 * to pick its colour. The clock button lets a colour change through the day. Presets and reverse
 * below.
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
  // The engine's clock (the simulated one while simulating), so the bar shows what the lights do.
  const hour = fresh(useLayerLinks()?.signals ?? null, "time.hour");
  const d = new Date();
  const now = hour === null ? d.getHours() * 60 + d.getMinutes() : hour * 60;
  const shown = stopsAtTime(stops, now);
  const timed = !!cur?.times?.length;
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
            className={`palette-stop ${i === sel ? "sel" : ""} ${s.times?.length ? "timed" : ""}`}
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
          style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}
        >
          {timed ? (
            <span
              className="time-now"
              style={{ background: rgbCss(shown[stops.indexOf(cur)].color) }}
              title="The colour now. Set its colours through the day below."
            />
          ) : (
            <ColorInput
              value={cur.color}
              onChange={(c) => setStop(sel, { color: c }, `c${sel}`)}
            />
          )}
          <button
            type="button"
            className={`sig-btn${timed ? " on" : ""}`}
            aria-pressed={timed}
            title={timed ? "Stop changing by time: one colour all day" : "Let this colour change by time of day"}
            onClick={() =>
              setStop(
                sel,
                {
                  times: timed
                    ? undefined
                    : [{ minute: (Math.ceil(now / 60) * 60) % 1440, color: cur.color, fade: 30 }],
                },
                "times",
              )
            }
          >
            <Icon name="modes" size={15} />
          </button>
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
      {cur?.times && timed && (
        <TimesEditor
          times={cur.times}
          now={now}
          onChange={(times, key) => setStop(sel, { times }, `t${sel}-${key}`)}
        />
      )}
    </div>
  );
}

/** A colour's times of day: the whole day on a bar, then one row per time. */
function TimesEditor({
  times,
  now,
  onChange,
}: {
  times: TimeColor[];
  now: number;
  onChange: (t: TimeColor[], key: string) => void;
}) {
  const sorted = [...times].sort((a, b) => a.minute - b.minute);
  const set = (i: number, c: Partial<TimeColor>, key: string) =>
    onChange(
      times.map((t, j) => (j === i ? { ...t, ...c } : t)),
      `${key}${i}`,
    );
  const day = Array.from({ length: 97 }, (_, i) => rgbCss(colorAtTime(times, i * 15) ?? [0, 0, 0]));
  return (
    <div className="times small">
      <div
        className="times-bar"
        style={{ background: `linear-gradient(90deg, ${day.join(", ")})` }}
        title="This colour through the day, midnight to midnight. The line is now."
      >
        <span className="now" style={{ left: `${(now / 1440) * 100}%` }} />
      </div>
      <div className="times-scale muted">
        {["00", "06", "12", "18", "24"].map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      {times.map((t, i) => {
        const at = sorted.indexOf(t);
        const before = sorted[(at + sorted.length - 1) % sorted.length];
        return (
          <div key={i} className="times-row">
            <input
              type="time"
              value={hhmm(t.minute)}
              onChange={(e) => {
                const m = parseHhmm(e.target.value);
                if (m !== null) set(i, { minute: m }, "m");
              }}
              // Put the rows in order once the time is typed, not while typing it.
              onBlur={() => times.some((x, j) => x !== sorted[j]) && onChange(sorted, "sort")}
              style={{ width: 116 }}
            />
            <ColorInput value={t.color} onChange={(c) => set(i, { color: c }, "c")} />
            <span className="grow" />
            {times.length > 1 && (
              <button type="button" className="ghost small" title="Remove this time" onClick={() => onChange(times.filter((_, j) => j !== i), "rm")}>
                ✕
              </button>
            )}
            {times.length > 1 && (
              <select
                className="times-fade"
                title="How it changes to this colour, which it reaches at the time on the left"
                value={t.fade === undefined ? "" : String(t.fade)}
                onChange={(e) => set(i, { fade: e.target.value === "" ? undefined : Number(e.target.value) }, "f")}
              >
                <option value="">Fade from {hhmm(before.minute)}</option>
                {![undefined, 0, 15, 30, 60, 120].includes(t.fade) && <option value={String(t.fade)}>Fade {t.fade} min</option>}
                <option value="120">Fade 2 h</option>
                <option value="60">Fade 1 h</option>
                <option value="30">Fade 30 min</option>
                <option value="15">Fade 15 min</option>
                <option value="0">At once</option>
              </select>
            )}
          </div>
        );
      })}
      <button type="button" className="small" style={{ marginTop: 6 }} onClick={() => onChange(addTime(times), "add")}>
        + Time
      </button>
    </div>
  );
}
