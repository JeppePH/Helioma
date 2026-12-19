// Small shared controls.
import { useState, type CSSProperties, type ReactNode } from "react";
import type { ColorOrder, Corner, Rgb } from "./types";
import { COLOR_ORDERS } from "./templates";

export function Dot({ ok, title }: { ok: boolean | null; title?: string }) {
  const color = ok === null ? "#6b7079" : ok ? "var(--ok)" : "var(--bad)";
  return <span className="dot" style={{ background: color }} title={title} />;
}

/** Number field that ignores an empty box while typing. */
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
  width = 64,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
}) {
  return (
    <input
      type="number"
      value={Number.isFinite(value) ? Number(value.toFixed(3)) : ""}
      min={min}
      max={max}
      step={step}
      style={{ width }}
      onChange={(e) => {
        if (e.target.value === "") return;
        let v = Number(e.target.value);
        if (!Number.isFinite(v)) return;
        if (min !== undefined) v = Math.max(min, v);
        if (max !== undefined) v = Math.min(max, v);
        onChange(v);
      }}
    />
  );
}

export function CornerSelect({ value, onChange }: { value: Corner; onChange: (v: Corner) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Corner)}>
      <option value="top_left">Top left</option>
      <option value="top_right">Top right</option>
      <option value="bottom_left">Bottom left</option>
      <option value="bottom_right">Bottom right</option>
    </select>
  );
}

/** Colour order picker. With `mixed` (several strips with different orders) it shows "(mixed)", so any pick,
 *  including the order some strips already have, sets it on all of them. */
export function ColorOrderSelect({
  value,
  mixed,
  onChange,
}: {
  value: ColorOrder;
  mixed?: boolean;
  onChange: (v: ColorOrder) => void;
}) {
  return (
    <select value={mixed ? "__mixed" : value} onChange={(e) => onChange(e.target.value as ColorOrder)}>
      {mixed && (
        <option value="__mixed" disabled>
          (mixed)
        </option>
      )}
      {COLOR_ORDERS.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}

const toHex = (c: Rgb) =>
  "#" + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) ** (1 / 2.2) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): Rgb => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255) ** 2.2) as Rgb;

/** Colour picker for linear RGB (the engine's colour space); the picker shows sRGB. */
/** White balance as three percentages: the most the red, green and blue LEDs may give. */
export function BalanceInput({ value, onChange }: { value: Rgb; onChange: (v: Rgb) => void }) {
  return (
    <div className="row" style={{ gap: 6 }}>
      {(["R", "G", "B"] as const).map((name, k) => (
        <label key={name} className="row" style={{ gap: 3 }} title={`Most the ${["red", "green", "blue"][k]} LEDs may give`}>
          {name}
          <NumberInput
            value={Math.round(value[k] * 100)}
            min={0}
            max={100}
            step={1}
            width={52}
            onChange={(v) => onChange(value.map((x, i) => (i === k ? v / 100 : x)) as Rgb)}
          />
        </label>
      ))}
      %
    </div>
  );
}

export function ColorInput({ value, onChange }: { value: Rgb; onChange: (c: Rgb) => void }) {
  return <input type="color" value={toHex(value)} onChange={(e) => onChange(fromHex(e.target.value))} />;
}

export function rgbCss(c: Rgb): string {
  return toHex(c);
}

/**
 * How a slider's shown number relates to its value: a format ending in "%" shows value × 100,
 * so a typed 50 means 0.5. Everything else is typed as the value itself.
 */
export function displayScale(format: ((v: number) => string) | undefined, probe: number): number {
  if (!format) return 1;
  return /%\s*$/.test(format(probe)) ? 100 : 1;
}

/** Reads a typed number ("50", "50 %", "1,5", "-3.2°"); null if there is none. */
export function parseTyped(text: string): number | null {
  const m = text.replace(",", ".").match(/-?\d*\.?\d+(?:e-?\d+)?/i);
  if (!m) return null;
  const v = Number(m[0]);
  return Number.isFinite(v) ? v : null;
}

/** A typed value as a slider value: undo the display scale, clamp to the range, whole numbers for whole steps. */
export function typedValue(typed: number, { min, max, step, scale }: { min: number; max: number; step: number; scale: number }): number {
  let v = typed / scale;
  if (step >= 1) v = Math.round(v);
  else v = +v.toFixed(6);
  return Math.min(max, Math.max(min, v));
}

/**
 * The number beside a slider. Double-click to type an exact value: Enter or clicking away sets it
 * (clamped to the slider's range), Esc cancels.
 */
export function EditableValue({
  value,
  onChange,
  min,
  max,
  step,
  format,
  className = "small muted",
  style,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  className?: string;
  style?: CSSProperties;
}) {
  const [text, setText] = useState<string | null>(null);
  const scale = displayScale(format, value);
  const commit = () => {
    if (text === null) return;
    const t = parseTyped(text);
    setText(null);
    if (t !== null) {
      const v = typedValue(t, { min, max, step, scale });
      if (v !== value) onChange(v);
    }
  };
  if (text !== null) {
    return (
      <input
        className={`value-edit ${className.includes("big-value") ? "big-value" : ""}`}
        autoFocus
        value={text}
        style={style}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            e.stopPropagation();
            setText(null);
          }
        }}
      />
    );
  }
  const shown = +(value * scale).toFixed(step >= 1 ? 0 : 4);
  return (
    <span
      className={`${className} value-editable`}
      style={style}
      title={`Double-click to type a value (${+(min * scale).toFixed(4)} to ${+(max * scale).toFixed(4)})`}
      onDoubleClick={() => setText(String(shown))}
    >
      {format ? format(value) : value.toFixed(2)}
    </span>
  );
}

export function Slider({
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.01,
  format,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  format?: (v: number) => string;
}) {
  return (
    <div className="row">
      <input type="range" className="grow" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <EditableValue value={value} onChange={onChange} min={min} max={max} step={step} format={format} style={{ width: 48, textAlign: "right" }} />
    </div>
  );
}

/** A dialog over the page; a click outside or ✕ closes it. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title}>
        <div className="row" style={{ marginBottom: 10 }}>
          <h3 className="grow" style={{ margin: 0 }}>
            {title}
          </h3>
          <button className="ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
