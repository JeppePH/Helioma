// Small shared controls.
import { useState, type CSSProperties, type ReactNode } from "react";
import { hhmm } from "./library";
import type { ColorOrder, Corner, Rgb } from "./types";
import { COLOR_ORDERS } from "./templates";

export function Dot({ ok, title }: { ok: boolean | null | "warn"; title?: string }) {
  const color = ok === null ? "#6b7079" : ok === "warn" ? "var(--warn)" : ok ? "var(--ok)" : "var(--bad)";
  return <span className="dot" style={{ background: color }} title={title} />;
}

/** A typed number box value: null while it can't be read yet ("", "-", "."), else clamped to the range. */
export function readNumberBox(text: string, min?: number, max?: number): number | null {
  if (!/\d/.test(text)) return null;
  let v = parseTyped(text);
  if (v === null) return null;
  if (min !== undefined) v = Math.max(min, v);
  if (max !== undefined) v = Math.min(max, v);
  return v;
}

const showNumber = (v: number) => (Number.isFinite(v) ? String(Number(v.toFixed(3))) : "");

/**
 * Number field. While it has focus, the box keeps exactly what was typed, so the last digit can be
 * deleted and ".2" reads as 0.2 (a comma works too). In-range values apply as they are typed; the rest
 * is clamped when the box loses focus or Enter is pressed, and an empty box goes back to the old value.
 */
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
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const v = readNumberBox(text, min, max);
    setText(null);
    if (v !== null && v !== value) onChange(v);
  };
  // Arrows and the up/down keys step to the next whole multiple of the step (1.37 goes up to 1.4 with 0.1),
  // so values stay round. Shift steps ten times as far.
  const stepSize = step ?? (Number.isInteger(value) ? 1 : 0.1);
  const nudge = (dir: 1 | -1, big = false) => {
    const base = text !== null ? (readNumberBox(text) ?? value) : value;
    const d = big ? stepSize * 10 : stepSize;
    const q = base / d;
    const next = (dir > 0 ? Math.floor(q + 1e-9) + 1 : Math.ceil(q - 1e-9) - 1) * d;
    const v = readNumberBox(String(+next.toFixed(6)), min, max);
    if (v === null) return;
    if (text !== null) setText(showNumber(v));
    if (v !== value) onChange(v);
  };
  return (
    <span className="number-box" style={{ width }}>
      <input
        type="text"
        inputMode="decimal"
        className="number-input"
        value={text ?? showNumber(value)}
        onFocus={(e) => {
          setText(showNumber(value));
          e.target.select();
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            setText(null);
            e.currentTarget.blur();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
          }
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const v = readNumberBox(raw);
          if (v === null) return;
          // Apply live only when it is already in range; out-of-range values wait for blur so typing "1" on the
          // way to "12" in a 10-99 box isn't pushed up to 10.
          if ((min === undefined || v >= min) && (max === undefined || v <= max) && v !== value) onChange(v);
        }}
      />
      <StepArrows onStep={nudge} />
    </span>
  );
}

/** The small up/down arrows inside a number or time box. */
function StepArrows({ onStep }: { onStep: (dir: 1 | -1, big: boolean) => void }) {
  const arrow = (dir: 1 | -1) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={dir > 0 ? "Increase" : "Decrease"}
      // Keep focus (and the typed text) in the box while an arrow is clicked.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => onStep(dir, e.shiftKey)}
    >
      <svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true">
        <path d={dir > 0 ? "M0.5 4.5 4 1 7.5 4.5" : "M0.5 0.5 4 4 7.5 0.5"} fill="none" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    </button>
  );
  return (
    <span className="number-steps">
      {arrow(1)}
      {arrow(-1)}
    </span>
  );
}

/** A typed 24-hour time as minutes of the day: "19:30", "19.30", "1930", "730" or "7". Null if it isn't a time up to `max`. */
export function readTime(text: string, max = 1439): number | null {
  const m = /^(\d{1,2})(?:[:.,]?(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const minutes = Number(m[2] ?? 0);
  const v = Number(m[1]) * 60 + minutes;
  return minutes < 60 && v <= max ? v : null;
}

/** The next whole multiple of `step` minutes up or down, going round midnight (or stopping at 24:00 when `max` is 1440). */
export function stepTime(minute: number, dir: 1 | -1, step: number, max = 1439): number {
  const q = minute / step;
  const next = (dir > 0 ? Math.floor(q) + 1 : Math.ceil(q) - 1) * step;
  return max >= 1440 ? Math.min(1440, Math.max(0, next)) : (next + 1440) % 1440;
}

/**
 * Time of day in minutes, always shown and typed as 24-hour HH:MM. The browser's own time box follows the
 * PC's language and shows AM/PM on an English (US) one. Up/down step a quarter of an hour, with Shift an hour.
 */
export function TimeInput({
  value,
  onChange,
  max = 1439,
  width = 72,
}: {
  value: number;
  onChange: (minute: number) => void;
  /** 1440 also allows 24:00, the end of the day. */
  max?: 1439 | 1440;
  width?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const nudge = (dir: 1 | -1, big: boolean) => {
    const v = stepTime((text === null ? null : readTime(text, max)) ?? value, dir, big ? 60 : 15, max);
    if (text !== null) setText(hhmm(v));
    if (v !== value) onChange(v);
  };
  return (
    <span className="number-box" style={{ width }}>
      <input
        type="text"
        inputMode="numeric"
        className="number-input"
        aria-label="Time, 24-hour"
        value={text ?? hhmm(value)}
        onFocus={(e) => {
          setText(hhmm(value));
          e.target.select();
        }}
        // What could be read is already applied; anything else goes back to the old value.
        onBlur={() => setText(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
          }
        }}
        onChange={(e) => {
          setText(e.target.value);
          const v = readTime(e.target.value, max);
          if (v !== null && v !== value) onChange(v);
        }}
      />
      <StepArrows onStep={nudge} />
    </span>
  );
}

/** A box for a value of `signal`: a time box for the clock, else a number. */
export function SignalValueInput({ signal, value, onChange }: { signal: string; value: number; onChange: (v: number) => void }) {
  if (signal === "time.hour" && value >= 0 && value <= 24) return <TimeInput value={Math.round(value * 60)} max={1440} onChange={(m) => onChange(m / 60)} />;
  return <NumberInput value={value} width={64} onChange={onChange} />;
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
  defaultValue,
  onReset,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  format?: (v: number) => string;
  /** Where a double-click on the slider puts it back to. */
  defaultValue?: number;
  /** A double-click calls this instead, for a slider whose default is "not set". */
  onReset?: () => void;
}) {
  const reset = onReset ?? (defaultValue === undefined ? undefined : () => onChange(defaultValue));
  return (
    <div className="row">
      <input
        type="range"
        className="grow"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={reset}
        title={reset ? "Double-click to reset" : undefined}
      />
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
