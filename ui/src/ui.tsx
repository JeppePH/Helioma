// Small shared controls.
import type { ReactNode } from "react";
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

export function ColorOrderSelect({ value, onChange }: { value: ColorOrder; onChange: (v: ColorOrder) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as ColorOrder)}>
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
export function ColorInput({ value, onChange }: { value: Rgb; onChange: (c: Rgb) => void }) {
  return <input type="color" value={toHex(value)} onChange={(e) => onChange(fromHex(e.target.value))} />;
}

export function rgbCss(c: Rgb): string {
  return toHex(c);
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
      <span className="small muted" style={{ width: 48, textAlign: "right" }}>
        {format ? format(value) : value.toFixed(2)}
      </span>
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
