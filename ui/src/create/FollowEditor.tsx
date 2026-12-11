import { CurveEditor } from "../CurveEditor";
import { defaultInRange, fresh, KNOWN_SIGNALS, mapBinding, signalLabel, signalNames, startCurve } from "../signals";
import type { Follow, Generator, Layer, SignalsView } from "../types";
import { NumberInput } from "../ui";

/** A number of a layer that can follow a signal, with the range its slider uses. */
export interface Param {
  key: string;
  label: string;
  min: number;
  max: number;
  /** Shown value = stored value × scale (opacity as %). */
  scale?: number;
  unit?: string;
}

const OPACITY: Param = {
  key: "opacity",
  label: "Opacity",
  min: 0,
  max: 1,
  scale: 100,
  unit: "%",
};

/** The numbers of a generator that make sense to follow a signal. */
export function followableParams(g: Generator): Param[] {
  switch (g.kind) {
    case "kelvin":
      return [
        OPACITY,
        {
          key: "kelvin",
          label: "Temperature",
          min: 1800,
          max: 6500,
          unit: "K",
        },
      ];
    case "solid":
      return [OPACITY];
    case "gradient":
      return [
        OPACITY,
        { key: "speed", label: "Speed", min: -2, max: 2 },
        { key: "offset", label: "Offset", min: 0, max: 1 },
        { key: "angle", label: "Direction", min: 0, max: 360, unit: "°" },
        { key: "scale", label: "Size", min: 0.1, max: 4 },
      ];
    case "noise":
      return [
        OPACITY,
        { key: "evolve", label: "Change", min: 0, max: 3 },
        { key: "drift_speed", label: "Drift", min: 0, max: 3 },
        { key: "scale", label: "Size", min: 0.2, max: 30 },
        { key: "contrast", label: "Amplitude", min: 0, max: 4 },
        { key: "balance", label: "Offset", min: -1, max: 1 },
        { key: "roughness", label: "Harmonic gain", min: 0, max: 1 },
        { key: "lacunarity", label: "Harmonic spread", min: 1.2, max: 4 },
        { key: "sharpness", label: "Sharpness", min: 0, max: 1 },
        { key: "exponent", label: "Exponent", min: 0.2, max: 5 },
        { key: "fade", label: "Fade out", min: 0, max: 1 },
      ];
    case "chase":
      return [
        OPACITY,
        { key: "speed", label: "Speed", min: 0, max: 3 },
        { key: "width", label: "Width", min: 0.01, max: 1 },
        { key: "count", label: "Count", min: 1, max: 20 },
      ];
    case "sparkle":
      return [
        OPACITY,
        { key: "density", label: "Density", min: 0, max: 1 },
        { key: "speed", label: "Speed", min: 0, max: 10 },
        { key: "decay", label: "Decay", min: 0, max: 1 },
      ];
  }
}

function currentValue(layer: Layer, key: string): number {
  if (key === "opacity") return layer.opacity;
  const v = (layer.generator as unknown as Record<string, unknown>)[key];
  return typeof v === "number" ? v : 0;
}

/**
 * Settings of a layer that follow a signal: sun height, time of day, weather or a sensor.
 * "When cloud cover goes from 0 to 100 %, temperature goes from 4000 to 2700 K."
 */
export function FollowEditor({
  layer,
  signals,
  sensorIds,
  onChange,
}: {
  layer: Layer;
  signals: SignalsView | null;
  sensorIds: string[];
  onChange: (follow: Follow[] | undefined, key?: string) => void;
}) {
  const params = followableParams(layer.generator);
  const list = layer.follow ?? [];
  const set = (i: number, c: Partial<Follow>, key?: string) =>
    onChange(
      list.map((f, j) => (j === i ? { ...f, ...c } : f)),
      key,
    );
  const free = params.filter((p) => !list.some((f) => f.param === p.key));
  const names = signalNames(signals, sensorIds);

  const add = (key: string) => {
    const p = params.find((x) => x.key === key);
    if (!p) return;
    const signal = "sun.elevation";
    const [in_min, in_max] = defaultInRange(signal);
    const now = currentValue(layer, key);
    // Start from the current value at the low end of the signal, and the top of the range.
    onChange([
      ...list,
      {
        param: key,
        signal,
        in_min,
        in_max,
        out_min: now,
        out_max: key === "kelvin" ? 5000 : p.max,
      },
    ]);
  };

  return (
    <div style={{ marginBottom: 8 }}>
      {list.map((f, i) => {
        const p = params.find((x) => x.key === f.param) ?? {
          key: f.param,
          label: f.param,
          min: 0,
          max: 1,
        };
        const sc = p.scale ?? 1;
        const v = fresh(signals, f.signal);
        const out = v === null ? null : mapBinding(f, v);
        const curved = (f.points?.length ?? 0) >= 2;
        const unitIn = KNOWN_SIGNALS.find((k) => k.name === f.signal)?.unit ?? signals?.signals[f.signal]?.unit ?? "";
        return (
          <div key={f.param} className="follow">
            <div className="row" style={{ gap: 4 }}>
              <b className="small">{p.label}</b>
              <span className="small muted">follows</span>
              <select
                value={f.signal}
                onChange={(e) => {
                  const [in_min, in_max] = defaultInRange(e.target.value);
                  set(i, { signal: e.target.value, in_min, in_max, points: undefined });
                }}
              >
                {names.map((n) => (
                  <option key={n} value={n}>
                    {signalLabel(n)}
                  </option>
                ))}
              </select>
              <span className="grow" />
              <button
                className="ghost small"
                title={curved ? "Back to a straight range" : "Use a curve with several points, e.g. through the day"}
                onClick={() => set(i, { points: curved ? undefined : startCurve(f, f.signal) })}
              >
                {curved ? "Straight" : "Curve"}
              </button>
              <button className="ghost small" title="Stop following" onClick={() => onChange(list.length > 1 ? list.filter((_, j) => j !== i) : undefined)}>
                ✕
              </button>
            </div>
            {curved ? (
              <div style={{ marginTop: 4 }}>
                <CurveEditor points={f.points!} signal={f.signal} scale={sc} unitIn={unitIn} unitOut={p.unit} now={v} onChange={(points, key) => set(i, { points }, key && `${key}-${i}`)} />
              </div>
            ) : (
            <div className="row small" style={{ gap: 4, flexWrap: "wrap", marginTop: 4 }}>
              from
              <NumberInput value={f.in_min} width={56} onChange={(x) => set(i, { in_min: x }, `fi0-${i}`)} />
              to
              <NumberInput value={f.in_max} width={56} onChange={(x) => set(i, { in_max: x }, `fi1-${i}`)} />
              <span className="muted">→</span>
              <NumberInput value={+(f.out_min * sc).toFixed(2)} width={64} onChange={(x) => set(i, { out_min: x / sc }, `fo0-${i}`)} />
              to
              <NumberInput value={+(f.out_max * sc).toFixed(2)} width={64} onChange={(x) => set(i, { out_max: x / sc }, `fo1-${i}`)} />
              {p.unit}
            </div>
            )}
            <div className="small muted" style={{ marginTop: 2 }}>
              {v === null ? "No value yet: the slider setting is used." : `Now ${v} → ${+(out! * sc).toFixed(2)}${p.unit ?? ""}`}
            </div>
          </div>
        );
      })}
      {free.length > 0 && (
        <select value="" onChange={(e) => add(e.target.value)} title="Let a setting change with the sun, the time of day, the weather or a sensor">
          <option value="">Follow… (sun, time, weather, sensor)</option>
          {free.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
