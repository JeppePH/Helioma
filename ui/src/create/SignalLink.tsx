// Signal links: a small signal button on every setting that can follow a signal (sun, time,
// weather, sensors). Grey: set by hand. Click it to pick a signal; once linked it turns blue and
// the slider shows the range the signal moves it in. Click the blue button to open the mapping.
import { createContext, useContext, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { CurveEditor } from "../CurveEditor";
import { Icon } from "../icons";
import { compass, defaultInRange, formatSignal, KNOWN_SIGNALS, lightsValue, fresh, mapBinding, signalGroup, signalLabel, signalUnit, startCurve, wrapOf } from "../signals";
import { particleLabels } from "./generators";
import type { Follow, Generator, Layer, LinkShape, SignalsView } from "../types";
import { NumberInput, SignalValueInput } from "../ui";

/** What a link needs: a signal and how its range maps onto the setting. Follows and brightness bindings both have it. */
export interface Link {
  signal: string;
  in_min: number;
  in_max: number;
  out_min: number;
  out_max: number;
  points?: [number, number][];
  enabled?: boolean;
  shape?: LinkShape;
  steps?: number;
  glide?: number;
}

/** A number of a layer that can follow a signal, with the range its slider uses. */
export interface Param {
  key: string;
  label: string;
  min: number;
  max: number;
  /** Shown value = stored value × scale (opacity as %). */
  scale?: number;
  unit?: string;
  /** A compass bearing: shown with its compass point. */
  compass?: boolean;
}

const OPACITY: Param = { key: "opacity", label: "Opacity", min: 0, max: 1, scale: 100, unit: "%" };
const PCT = { scale: 100, unit: "%" };

/** The numbers of a generator that can follow a signal (the ranges match their sliders). */
export function followableParams(g: Generator): Param[] {
  switch (g.kind) {
    case "kelvin":
      return [OPACITY, { key: "kelvin", label: "Temperature", min: 1800, max: 6500, unit: "K" }];
    case "solid":
      return [OPACITY];
    case "gradient":
      return [
        OPACITY,
        { key: "angle", label: "Direction", min: 0, max: 360, unit: "°" },
        { key: "scale", label: "Repeats", min: 0.1, max: 10, unit: "×" },
        { key: "offset", label: "Shift", min: -1, max: 1, ...PCT },
        { key: "speed", label: "Speed", min: -2, max: 2, unit: "/s" },
      ];
    case "noise":
      return [
        OPACITY,
        { key: "scale", label: "Size", min: 0.2, max: 30 },
        { key: "contrast", label: "Amplitude", min: 0, max: 4, unit: "×" },
        { key: "balance", label: "Offset", min: -1, max: 1, ...PCT },
        { key: "roughness", label: "Harmonic gain", min: 0, max: 1, ...PCT },
        { key: "lacunarity", label: "Harmonic spread", min: 1.2, max: 4, unit: "×" },
        { key: "evolve", label: "Change", min: 0, max: 3 },
        { key: "drift_speed", label: "Drift", min: 0, max: 3 },
        g.drift_compass
          ? { key: "drift_angle", label: "Wind from", min: 0, max: 360, unit: "°", compass: true }
          : { key: "drift_angle", label: "Drift direction", min: 0, max: 360, unit: "°" },
        { key: "sharpness", label: "Sharpness", min: 0, max: 1, ...PCT },
        { key: "exponent", label: "Exponent", min: 0.2, max: 5 },
        { key: "stretch", label: "Stretch", min: 0.2, max: 6, unit: "×" },
        { key: "fade", label: "Fade out", min: 0, max: 1, ...PCT },
      ];
    case "chase":
      return [
        OPACITY,
        { key: "count", label: "Count", min: 1, max: 20 },
        { key: "width", label: "Length", min: 0.01, max: 1, ...PCT },
        { key: "softness", label: "Tail", min: 0, max: 1, ...PCT },
        { key: "speed", label: "Speed", min: -2, max: 2, unit: "/s" },
        ...(g.space === "stage" && (g.shape ?? "linear") === "linear"
          ? [{ key: "angle", label: "Direction", min: 0, max: 360, unit: "°" }]
          : []),
      ];
    case "sparkle":
      return [
        OPACITY,
        { key: "density", label: "Density", min: 0, max: 0.5, ...PCT },
        { key: "speed", label: "Rate", min: 0.05, max: 8, unit: "/s" },
        { key: "decay", label: "Length", min: 0.05, max: 1, ...PCT },
      ];
    case "sky":
      return [
        OPACITY,
        { key: "sun_side", label: "Sun side", min: 0, max: 1, ...PCT },
        { key: "night_side", label: "Night side", min: 0, max: 2, ...PCT },
        { key: "night", label: "Night", min: 0, max: 1, ...PCT },
        { key: "contrast", label: "Contrast", min: 0, max: 2, ...PCT },
        { key: "sun_width", label: "Sun width", min: 0, max: 1, ...PCT },
        { key: "saturation", label: "Colour", min: 0, max: 2, ...PCT },
        { key: "glow", label: "Dawn and dusk glow", min: 0, max: 2, ...PCT },
        { key: "warmth", label: "Warmth", min: -1, max: 1, ...PCT },
        { key: "brightness", label: "Brightness", min: 0, max: 2, ...PCT },
      ];
    case "rain":
      return [
        OPACITY,
        { key: "intensity", label: "Intensity", min: 0, max: 1, ...PCT },
        { key: "showers", label: "Showers", min: 0, max: 1, ...PCT },
        { key: "speed", label: "Speed", min: 0, max: 3, unit: "×" },
        { key: "size", label: "Drop size", min: 0.005, max: 0.15, ...PCT },
        { key: "trail", label: "Trail", min: 0, max: 1, ...PCT },
        { key: "splash", label: "Splashes", min: 0, max: 1, ...PCT },
        ...(g.space === "stage" ? [{ key: "angle", label: "Falls toward", min: 0, max: 360, unit: "°" }] : []),
      ];
    case "lightning":
      return [
        OPACITY,
        { key: "rate", label: "Strikes per minute", min: 0, max: 24 },
        { key: "showers", label: "Storm eases off", min: 0, max: 1, ...PCT },
        { key: "bolts", label: "Bolts", min: 0, max: 1, ...PCT },
        { key: "glow", label: "Sky flash", min: 0, max: 1, ...PCT },
        { key: "flicker", label: "Flicker", min: 0, max: 1, ...PCT },
        { key: "afterglow", label: "Afterglow", min: 0, max: 4, unit: "s" },
        { key: "size", label: "Bolt width", min: 0.01, max: 0.15, ...PCT },
        { key: "branches", label: "Branches", min: 0, max: 1, ...PCT },
        { key: "angle", label: "Strikes toward", min: 0, max: 360, unit: "°" },
      ];
    case "flames":
      return [
        OPACITY,
        { key: "height", label: "Height", min: 0, max: 1.2, ...PCT },
        { key: "turbulence", label: "Wildness", min: 0, max: 1, ...PCT },
        { key: "speed", label: "Speed", min: 0, max: 3, unit: "×" },
        { key: "size", label: "Flame width", min: 0.03, max: 0.5, ...PCT },
        { key: "sparks", label: "Sparks", min: 0, max: 1, ...PCT },
        { key: "embers", label: "Embers", min: 0, max: 1, ...PCT },
        ...(g.space === "stage"
          ? [
              { key: "wind", label: "Wind", min: -1, max: 1, ...PCT },
              { key: "width", label: "Burning part", min: 0.1, max: 1, ...PCT },
              { key: "angle", label: "Rises toward", min: 0, max: 360, unit: "°" },
            ]
          : []),
      ];
    case "media":
      return [
        OPACITY,
        { key: "softness", label: "Softness", min: 0, max: 1, ...PCT },
        { key: "brightness", label: "Brightness", min: 0, max: 3, ...PCT },
        { key: "contrast", label: "Contrast", min: 0.5, max: 3, unit: "×" },
        { key: "saturation", label: "Colour", min: 0, max: 2, ...PCT },
        { key: "black", label: "Black level", min: 0, max: 0.5, ...PCT },
        { key: "zoom", label: "Size", min: 0.1, max: 5, ...PCT },
        { key: "x", label: "Left / right", min: -1, max: 1, ...PCT },
        { key: "y", label: "Up / down", min: -1, max: 1, ...PCT },
        { key: "angle", label: "Turn", min: 0, max: 360, unit: "°" },
        { key: "speed", label: "Speed", min: -2, max: 4, unit: "×" },
        { key: "drift", label: "Slide", min: 0, max: 10, unit: "/min" },
        { key: "drift_angle", label: "Slide toward", min: 0, max: 360, unit: "°" },
      ];
    case "particles": {
      const fw = g.effect === "fireworks";
      const snow = g.effect === "snow";
      return [
        OPACITY,
        { key: "amount", label: "Amount", min: 0, max: 1, ...PCT },
        { key: "speed", label: "Speed", min: 0, max: 3, unit: "×" },
        { key: "size", label: "Size", min: 0.005, max: 0.15, ...PCT },
        ...(snow ? [] : [{ key: "spread", label: particleLabels[g.effect].spread, min: 0, max: 2, ...PCT }]),
        ...(snow ? [] : [{ key: "trail", label: "Trail", min: 0, max: 1, ...PCT }]),
        ...(snow ? [] : [{ key: "flash", label: "Glow", min: 0, max: 1, ...PCT }]),
        { key: "twinkle", label: particleLabels[g.effect].twinkle, min: 0, max: 1, ...PCT },
        ...(fw ? [{ key: "gravity", label: "Gravity", min: 0, max: 2, ...PCT }] : []),
        ...(g.space === "stage" && g.effect !== "shooting_stars" ? [{ key: "wind", label: "Wind", min: -1, max: 1, ...PCT }] : []),
        ...(g.space === "stage" ? [{ key: "angle", label: particleLabels[g.effect].angle, min: 0, max: 360, unit: "°" }] : []),
      ];
    }
    case "aurora":
      return [
        OPACITY,
        { key: "activity", label: "Activity", min: 0, max: 1, ...PCT },
        { key: "storms", label: "Outbreaks", min: 0, max: 1, ...PCT },
        { key: "curtains", label: "Curtains", min: 1, max: 6 },
        { key: "height", label: "Height", min: 0.1, max: 1.5, ...PCT },
        { key: "folds", label: "Folds", min: 0, max: 1, ...PCT },
        { key: "rays", label: "Rays", min: 0, max: 1, ...PCT },
        { key: "glow", label: "Sky glow", min: 0, max: 1, ...PCT },
        { key: "size", label: "Size", min: 0.3, max: 3, unit: "×" },
        { key: "speed", label: "Speed", min: 0, max: 3, unit: "×" },
        ...(g.view === "side" ? [{ key: "angle", label: "Rays point", min: 0, max: 360, unit: "°" }] : []),
      ];
  }
}

export function currentValue(layer: Layer, key: string): number {
  if (key === "opacity") return layer.opacity;
  const v = (layer.generator as unknown as Record<string, unknown>)[key];
  return typeof v === "number" ? v : 0;
}

/** A setting's value for people, in its own units. */
export function formatParam(p: Param, v: number): string {
  if (p.compass && v >= 0 && v < 360) return `${compass(v)} ${Math.round(v)}°`;
  const x = v * (p.scale ?? 1);
  const a = Math.abs(x);
  const r = a >= 100 ? Math.round(x) : a >= 10 ? +x.toFixed(1) : +x.toFixed(2);
  return `${r}${p.unit ? (p.unit === "%" || p.unit === "°" || p.unit === "×" || p.unit === "/s" ? p.unit : ` ${p.unit}`) : ""}`;
}

/** A new link from `signal` onto `p`, starting at the setting's value now. */
export function newLink(signal: string, p: Param, now: number, signals: SignalsView | null = null): Link {
  let [in_min, in_max] = defaultInRange(signal);
  // A sensor's usual range isn't known: start from zero to about twice its value now.
  const v = fresh(signals, signal);
  if (!KNOWN_SIGNALS.some((k) => k.name === signal) && v !== null && v > in_max) {
    const mag = 10 ** Math.floor(Math.log10(v * 2));
    in_max = Math.ceil((v * 2) / mag) * mag;
  }
  // A direction following a direction (wind, sun): the same angle, all the way round.
  if (p.min === 0 && p.max === 360 && wrapOf(signal) === 360) return { signal, in_min: 0, in_max: 360, out_min: 0, out_max: 360 };
  // Towards the far end of the range from where the setting is now.
  const far = p.key === "kelvin" ? (now > 4000 ? 2700 : 5000) : now - p.min > (p.max - p.min) / 2 ? p.min : p.max;
  return { signal, in_min, in_max, out_min: now, out_max: far };
}

/** "Follows Wind speed, now 5 m/s → 1.02" */
function linkTitle(l: Link, p: Param, signals: SignalsView | null): string {
  const v = lightsValue(signals, l.signal, l.glide);
  const paused = l.enabled === false ? " (paused)" : "";
  if (v === null) return `Follows ${signalLabel(l.signal)}${paused}: no value yet, so the slider's own value is used`;
  return `Follows ${signalLabel(l.signal)}${paused}, now ${formatSignal(l.signal, v, signalUnit(signals, l.signal))} → ${formatParam(p, mapBinding(l, v))}`;
}

/** The small button at the end of a setting. */
export function SignalButton({ linked, open, paused, title, onClick }: { linked: boolean; open: boolean; paused?: boolean; title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`sig-btn${linked ? " on" : ""}${open ? " open" : ""}${paused ? " paused" : ""}`}
      title={title}
      aria-pressed={linked}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <Icon name="signal" size={15} />
    </button>
  );
}

const ICON: Record<string, ReactNode> = {
  "sun.elevation": "☀",
  "time.hour": "◷",
  "weather.cloud_cover": "☁",
  "weather.temperature": "🌡",
  "weather.precipitation": "☂",
  "weather.wind_speed": "≋",
  "weather.wind_gusts": "≋",
  "weather.wind_direction": "➚",
  // Drawn, because the 💧 character always shows in colour.
  "weather.humidity": <Icon name="drop" size={13} style={{ margin: "0 auto" }} />,
};

/** A searchable list of every signal, grouped, each with its live value. */
export function SignalPicker({
  names,
  signals,
  current,
  onPick,
  onClose,
}: {
  names: string[];
  signals: SignalsView | null;
  current?: string;
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [hl, setHl] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    // Next tick, so the click that opened it doesn't close it.
    const t = setTimeout(() => document.addEventListener("mousedown", down), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", down);
    };
  }, [onClose]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = names.filter((n) => {
    const text = `${signalLabel(n)} ${n} ${signalGroup(n)}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const groups: [string, string[]][] = [];
  for (const g of ["Sun and time", "Weather", "Sensors (MQTT)", "Other"]) {
    const list = shown.filter((n) => signalGroup(n) === g);
    if (list.length) groups.push([g, list]);
  }
  const flat = groups.flatMap(([, l]) => l);
  return (
    <div className="sig-pop" ref={ref} onClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        placeholder="Search signals…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setHl(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          else if (e.key === "ArrowDown") (e.preventDefault(), setHl((h) => Math.min(flat.length - 1, h + 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setHl((h) => Math.max(0, h - 1)));
          else if (e.key === "Enter" && flat[hl]) onPick(flat[hl]);
        }}
      />
      <div className="sig-list">
        {groups.map(([g, list]) => (
          <div key={g}>
            <div className="sig-grp">{g}</div>
            {list.map((n) => {
              const v = fresh(signals, n);
              const i = flat.indexOf(n);
              return (
                <div
                  key={n}
                  role="option"
                  aria-selected={n === current}
                  className={`sig-item${v === null ? " stale" : ""}${i === hl ? " hl" : ""}${n === current ? " cur" : ""}`}
                  onMouseEnter={() => setHl(i)}
                  onClick={() => onPick(n)}
                  title={n}
                >
                  <span className="sig-ic">{ICON[n] ?? (n.startsWith("sensor.") ? "◉" : "•")}</span>
                  <span>
                    <span className={`sig-dot${v === null ? " grey" : ""}`} />
                    {signalLabel(n)}
                  </span>
                  <span className="sig-v">{v === null ? "no value" : formatSignal(n, v, signalUnit(signals, n))}</span>
                </div>
              );
            })}
          </div>
        ))}
        {flat.length === 0 && <div className="small muted" style={{ padding: 8 }}>No signal matches.</div>}
      </div>
      <div className="sig-foot small muted">Sensors and MQTT are set up in Inputs.</div>
    </div>
  );
}

/** The slider of a linked setting: the range the signal moves it in, and where it is now. */
export function LinkedTrack({ link, param, base, signals, onClick }: { link: Link; param: Param; base: number; signals: SignalsView | null; onClick: () => void }) {
  const v = lightsValue(signals, link.signal, link.glide);
  const paused = link.enabled === false;
  const out = v === null || paused ? null : mapBinding(link, v);
  const pos = (x: number) => `${Math.min(100, Math.max(0, ((x - param.min) / (param.max - param.min)) * 100))}%`;
  const ys = link.points && link.points.length >= 2 ? link.points.map((p) => p[1]) : [link.out_min, link.out_max];
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  return (
    <div className="row grow" style={{ cursor: "pointer" }} onClick={onClick} title={linkTitle(link, param, signals)}>
      <div className={`sig-track grow${paused ? " paused" : ""}`}>
        <div className="bar" />
        <div className="range" style={{ left: pos(lo), width: `calc(${pos(hi)} - ${pos(lo)})` }} />
        {out === null ? <div className="base" style={{ left: pos(base) }} /> : <div className="live" style={{ left: pos(out) }} />}
      </div>
      <span className={`small ${out === null ? "muted" : "sig-live"}`} style={{ width: 48, textAlign: "right" }}>
        {formatParam(param, out ?? base)}
      </span>
    </div>
  );
}

const W = 296;
const H = 112;
const PAD = { l: 34, r: 10, t: 8, b: 16 };

/** The mapping as a graph: drag the two end points; the yellow line is the signal now. */
function RangeGraph({ link, param, now, onChange }: { link: Link; param: Param; now: number | null; onChange: (c: Partial<Link>, key: string) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<0 | 1 | null>(null);
  // The view stays put while dragging, so a point can't run away with it.
  const [frozen, setFrozen] = useState<[number, number, number, number] | null>(null);
  const wrap = wrapOf(link.signal);
  // Built-in signals show their usual range; others the link's range.
  const [d0, d1] = KNOWN_SIGNALS.some((k) => k.name === link.signal) ? defaultInRange(link.signal) : [link.in_min, link.in_max];
  let x0 = wrap ? 0 : Math.min(d0, d1, link.in_min, link.in_max);
  let x1 = wrap ? wrap : Math.max(d0, d1, link.in_min, link.in_max);
  if (!wrap) {
    const pad = (x1 - x0) * 0.15 || 1;
    // Signals that can't go below zero (cloud cover, lux, wind) start the view at zero.
    x0 = x0 >= 0 ? Math.max(0, x0 - pad) : x0 - pad;
    x1 += pad;
  }
  let y0 = Math.min(param.min, link.out_min, link.out_max);
  let y1 = Math.max(param.max, link.out_min, link.out_max);
  if (frozen) [x0, x1, y0, y1] = frozen;
  const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - y0) / (y1 - y0 || 1)) * (H - PAD.t - PAD.b);
  const path = Array.from({ length: 121 }, (_, i) => {
    const x = x0 + ((x1 - x0) * i) / 120;
    return `${i ? "L" : "M"}${sx(x).toFixed(1)},${sy(mapBinding(link, x)).toFixed(1)}`;
  }).join(" ");
  const snap = (v: number, span: number) => {
    const step = span > 200 ? 1 : span > 20 ? 0.5 : span > 2 ? 0.05 : 0.01;
    return Math.round(v / step) * step;
  };
  const move = (e: PointerEvent) => {
    if (drag === null || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    const x = snap(x0 + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (x1 - x0), x1 - x0);
    const y = Math.min(param.max, Math.max(param.min, y0 + ((H - PAD.b - py) / (H - PAD.t - PAD.b)) * (y1 - y0)));
    const ys = +snap(y * (param.scale ?? 1), (param.max - param.min) * (param.scale ?? 1)).toFixed(4) / (param.scale ?? 1);
    onChange(drag === 0 ? { in_min: x, out_min: ys } : { in_max: x, out_max: ys }, `drag${drag}`);
  };
  const nowX = now === null ? null : wrap ? ((now % wrap) + wrap) % wrap : Math.min(x1, Math.max(x0, now));
  const fmtX = (x: number) => (wrap ? formatSignal(link.signal, x, "") : `${x1 - x0 > 20 ? Math.round(x) : +x.toFixed(1)}`);
  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${W} ${H}`}
      className="sig-graph"
      onPointerMove={move}
      onPointerUp={() => (setDrag(null), setFrozen(null))}
      onPointerLeave={() => (setDrag(null), setFrozen(null))}
    >
      <rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} className="bg" />
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1={PAD.l} x2={W - PAD.r} y1={PAD.t + (H - PAD.t - PAD.b) * f} y2={PAD.t + (H - PAD.t - PAD.b) * f} className="grid" />
      ))}
      <rect
        x={Math.min(sx(link.in_min), sx(link.in_max))}
        y={PAD.t}
        width={Math.abs(sx(link.in_max) - sx(link.in_min))}
        height={H - PAD.t - PAD.b}
        className="span"
      />
      <path d={path} className="line" />
      {nowX !== null && (
        <>
          <line x1={sx(nowX)} x2={sx(nowX)} y1={PAD.t} y2={H - PAD.b} className="now" />
          <circle cx={sx(nowX)} cy={sy(mapBinding(link, nowX))} r={4} className="now-dot" />
        </>
      )}
      {([0, 1] as const).map((i) => (
        <circle
          key={i}
          cx={sx(i ? link.in_max : link.in_min)}
          cy={sy(i ? link.out_max : link.out_min)}
          r={5.5}
          className={`end${drag === i ? " drag" : ""}`}
          onPointerDown={(e) => {
            (e.target as Element).setPointerCapture?.(e.pointerId);
            setDrag(i);
            setFrozen([x0, x1, y0, y1]);
          }}
        >
          <title>Drag to set where the range {i ? "ends" : "starts"}</title>
        </circle>
      ))}
      <text x={PAD.l - 4} y={PAD.t + 8} className="lbl" textAnchor="end">
        {formatParam(param, y1)}
      </text>
      <text x={PAD.l - 4} y={H - PAD.b} className="lbl" textAnchor="end">
        {formatParam(param, y0)}
      </text>
      <text x={PAD.l} y={H - 3} className="lbl">
        {fmtX(x0)}
      </text>
      <text x={W - PAD.r} y={H - 3} className="lbl" textAnchor="end">
        {fmtX(x1)} {signalUnitShort(link.signal)}
      </text>
    </svg>
  );
}

function signalUnitShort(name: string): string {
  if (name === "time.hour" || name === "weather.wind_direction") return "";
  return signalUnit(null, name);
}

const GLIDES: [number | undefined, string][] = [
  [undefined, "Auto"],
  [0, "Off"],
  [1, "1 s"],
  [5, "5 s"],
  [15, "15 s"],
  [60, "1 min"],
  [300, "5 min"],
  [900, "15 min"],
];

function autoGlide(signal: string): string {
  if (signal.startsWith("weather.")) return "Auto (2 min for weather)";
  if (signal.startsWith("sun.") || signal.startsWith("time.")) return "Auto (none needed)";
  return "Auto (4 s for sensors)";
}

/**
 * The mapping of one link, opened under its setting: which signal, the graph, the ranges,
 * invert, shape, smoothing, what happens without a value, and pause / replace / unlink.
 */
export function LinkPanel<L extends Link>({
  link,
  param,
  names,
  signals,
  fallback,
  onChange,
  onRemove,
}: {
  link: L;
  param: Param;
  names: string[];
  signals: SignalsView | null;
  /** What the setting does without a value: its own slider, shown here. */
  fallback?: ReactNode;
  onChange: (l: L, key?: string) => void;
  onRemove: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const set = (c: Partial<Link>, key?: string) => onChange({ ...link, ...c }, key);
  // The value the lights use (eased), so "Now" matches the strips exactly.
  const v = lightsValue(signals, link.signal, link.glide);
  const unitIn = signalUnit(signals, link.signal);
  const sc = param.scale ?? 1;
  const curved = (link.points?.length ?? 0) >= 2;
  const shape: LinkShape | "curve" = curved ? "curve" : (link.shape ?? "linear");
  const paused = link.enabled === false;
  const out = v === null ? null : mapBinding(link, v);
  const setShape = (s: LinkShape | "curve") => {
    if (s === "curve") set({ points: curved ? link.points : startCurve(link, link.signal) });
    else set({ points: undefined, shape: s === "linear" ? undefined : s, steps: s === "steps" ? (link.steps ?? 3) : undefined });
  };
  const invert = () =>
    curved
      ? set({ points: link.points!.map(([x, y]) => [x, param.min + param.max - y] as [number, number]) })
      : set({ out_min: link.out_max, out_max: link.out_min });
  return (
    <div className={`sig-map${paused ? " paused" : ""}`} onClick={(e) => e.stopPropagation()}>
      <div className="row" style={{ gap: 6, position: "relative" }}>
        <button type="button" className="sig-chip" onClick={() => setPicking(!picking)} title="Replace the signal">
          <span className={`sig-dot${v === null ? " grey" : ""}`} />
          {signalLabel(link.signal)} <span className="muted">▾</span>
        </button>
        <span className="grow" />
        <span className="small muted">
          {paused ? "Paused" : v === null ? "No value yet" : `Now ${formatSignal(link.signal, v, unitIn)} → ${formatParam(param, out!)}`}
        </span>
        {picking && (
          <SignalPicker
            names={names}
            signals={signals}
            current={link.signal}
            onClose={() => setPicking(false)}
            onPick={(n) => {
              const nl = newLink(n, param, link.out_min, signals);
              // A direction following a direction maps the whole circle onto itself.
              const round = nl.in_max === 360 && nl.out_max === 360 && param.max === 360;
              set({ signal: n, in_min: nl.in_min, in_max: nl.in_max, ...(round ? { out_min: 0, out_max: 360 } : {}), points: undefined });
              setPicking(false);
            }}
          />
        )}
      </div>
      {curved ? (
        <div style={{ marginTop: 8 }}>
          <CurveEditor points={link.points!} signal={link.signal} scale={sc} unitIn={unitIn} unitOut={param.unit} now={v} onChange={(points, key) => set({ points }, key)} />
        </div>
      ) : (
        <>
          <RangeGraph link={link} param={param} now={v} onChange={(c, key) => set(c, key)} />
          <div className="sig-ranges">
            <span className="muted">{signalLabel(link.signal)}</span>
            <SignalValueInput signal={link.signal} value={link.in_min} onChange={(x) => set({ in_min: x }, "in0")} />
            <span className="muted">to</span>
            <SignalValueInput signal={link.signal} value={link.in_max} onChange={(x) => set({ in_max: x }, "in1")} />
            <span className="muted">{link.signal === "time.hour" ? "" : unitIn}</span>
            <span className="muted">{param.label}</span>
            <NumberInput value={+(link.out_min * sc).toFixed(3)} width={64} onChange={(x) => set({ out_min: x / sc }, "out0")} />
            <span className="muted">to</span>
            <NumberInput value={+(link.out_max * sc).toFixed(3)} width={64} onChange={(x) => set({ out_max: x / sc }, "out1")} />
            <span className="muted">{param.unit}</span>
          </div>
        </>
      )}
      <div className="sig-opts">
        <span className="muted">Shape</span>
        <div className="row" style={{ gap: 6 }}>
          <div className="seg-choice sig-seg">
            {(
              [
                ["linear", "Linear", "A straight line between the ends"],
                ["smooth", "Smooth", "Eases in and out at the ends"],
                ["steps", "Steps", "Jumps between a few levels"],
                ["curve", "Curve", "Free points, e.g. through the day"],
              ] as [LinkShape | "curve", string, string][]
            ).map(([s, label, hint]) => (
              <button key={s} type="button" className={`small${shape === s ? " on" : ""}`} title={hint} onClick={() => setShape(s)}>
                {label}
              </button>
            ))}
          </div>
          {shape === "steps" && (
            <select value={link.steps ?? 3} onChange={(e) => set({ steps: Number(e.target.value) })} title="Levels">
              {[2, 3, 4, 5, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n} levels
                </option>
              ))}
            </select>
          )}
        </div>
        <span className="muted">Smoothing</span>
        <select
          value={link.glide === undefined ? "auto" : String(link.glide)}
          onChange={(e) => set({ glide: e.target.value === "auto" ? undefined : Number(e.target.value) })}
          title="How long a change of the signal takes to show fully. Stops a jumpy sensor from flickering this setting."
        >
          {GLIDES.map(([g, label]) => (
            <option key={label} value={g === undefined ? "auto" : String(g)}>
              {g === undefined ? autoGlide(link.signal) : label}
            </option>
          ))}
          {link.glide !== undefined && !GLIDES.some(([g]) => g === link.glide) && <option value={String(link.glide)}>{link.glide} s</option>}
        </select>
        {fallback !== undefined && (
          <>
            <span className="muted" title="When the signal has no value, or none for 3 hours, or the link is paused">
              No value
            </span>
            <div>{fallback}</div>
          </>
        )}
      </div>
      <div className="row sig-actions">
        <button type="button" className="small" onClick={invert} title="Swap the ends: more signal, less of the setting">
          ⇅ Invert
        </button>
        <button type="button" className="small" onClick={() => set({ enabled: paused })} title={paused ? "Follow the signal again" : "Stop following for now and use the setting's own value"}>
          {paused ? "Resume" : "Pause"}
        </button>
        <span className="grow" />
        <button type="button" className="small danger" onClick={onRemove}>
          Unlink
        </button>
      </div>
    </div>
  );
}

/** What a layer's setting rows need to show and change their links. */
interface LayerLinks {
  layer: Layer;
  signals: SignalsView | null;
  names: string[];
  open: string | null;
  setOpen: (key: string | null) => void;
  setFollow: (follow: Follow[] | undefined, key?: string) => void;
  onLinked?: (param: string, signal: string) => void;
}

const LinkCtx = createContext<LayerLinks | null>(null);

/** Gives the setting rows inside it (ParamRow) their signal buttons for `layer`. */
export function LayerLinksProvider({
  layer,
  signals,
  names,
  onChange,
  onLinked,
  children,
}: {
  layer: Layer;
  signals: SignalsView | null;
  names: string[];
  onChange: (follow: Follow[] | undefined, key?: string) => void;
  /** A setting was just linked to a signal (picked or replaced). */
  onLinked?: (param: string, signal: string) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return <LinkCtx.Provider value={{ layer, signals, names, open, setOpen, setFollow: onChange, onLinked }}>{children}</LinkCtx.Provider>;
}

/** The layer's links, for controls that need to know which settings follow a signal. */
export function useLayerLinks(): { follow: Follow[]; signals: SignalsView | null; names: string[]; setFollow: (follow: Follow[] | undefined) => void; setOpen: (key: string | null) => void; onLinked?: (param: string, signal: string) => void } | null {
  const ctx = useContext(LinkCtx);
  return ctx && { follow: ctx.layer.follow ?? [], signals: ctx.signals, names: ctx.names, setFollow: (f) => ctx.setFollow(f), setOpen: ctx.setOpen, onLinked: ctx.onLinked };
}

/**
 * One setting in a two-column grid: label, its control and the signal button; when linked, the
 * control shows the signal's range and the mapping opens below. `param` is the generator field
 * (or "opacity"); a row without one, or outside a LayerLinksProvider, is a plain row.
 */
export function ParamRow({ label, hint, param, children }: { label: string; hint?: string; param?: string; children: ReactNode }) {
  const ctx = useContext(LinkCtx);
  const [picking, setPicking] = useState(false);
  const p = ctx && param ? followableParams(ctx.layer.generator).find((x) => x.key === param) : undefined;
  if (!ctx || !p) {
    return (
      <>
        <label title={hint}>{label}</label>
        {children}
      </>
    );
  }
  const list = ctx.layer.follow ?? [];
  const i = list.findIndex((f) => f.param === p.key);
  const f = i >= 0 ? list[i] : undefined;
  const isOpen = !!f && ctx.open === p.key;
  const base = currentValue(ctx.layer, p.key);
  const toggle = () => (f ? ctx.setOpen(isOpen ? null : p.key) : setPicking(!picking));
  return (
    <>
      <label title={hint}>{label}</label>
      <div className="row param-ctl">
        {f && f.enabled !== false ? (
          <LinkedTrack link={f} param={p} base={base} signals={ctx.signals} onClick={toggle} />
        ) : (
          // Not linked, or paused: the setting's own slider, set by hand.
          <div className="grow">{children}</div>
        )}
        <SignalButton
          linked={!!f}
          open={isOpen}
          paused={f?.enabled === false}
          title={f ? `${linkTitle(f, p, ctx.signals)}. Click to ${isOpen ? "close" : "open"} the mapping.` : `Let ${label.toLowerCase()} follow a signal: the sun, the time, the weather or a sensor`}
          onClick={toggle}
        />
        {picking && !f && (
          <SignalPicker
            names={ctx.names}
            signals={ctx.signals}
            onClose={() => setPicking(false)}
            onPick={(n) => {
              ctx.setFollow([...list, { param: p.key, ...newLink(n, p, base, ctx.signals) }]);
              ctx.onLinked?.(p.key, n);
              ctx.setOpen(p.key);
              setPicking(false);
            }}
          />
        )}
      </div>
      {isOpen && f && (
        <div style={{ gridColumn: "1 / -1" }}>
          <LinkPanel
            link={f}
            param={p}
            names={ctx.names}
            signals={ctx.signals}
            fallback={f.enabled === false ? undefined : children}
            onChange={(nf, key) => {
              ctx.setFollow(
                list.map((x, j) => (j === i ? nf : x)),
                key && `lnk-${p.key}-${key}`,
              );
              if (nf.signal !== f.signal) ctx.onLinked?.(p.key, nf.signal);
            }}
            onRemove={() => {
              ctx.setFollow(list.length > 1 ? list.filter((_, j) => j !== i) : undefined);
              ctx.setOpen(null);
            }}
          />
        </div>
      )}
    </>
  );
}

/** Follows on settings the layer's generator no longer has (e.g. after changing its kind). */
export function orphanFollows(layer: Layer): Follow[] {
  const keys = followableParams(layer.generator).map((p) => p.key);
  return (layer.follow ?? []).filter((f) => !keys.includes(f.param));
}
