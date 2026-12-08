import { useState } from "react";
import { api } from "./api";
import type { LightState, Pattern, Rgb } from "./types";

const toHex = (c: Rgb) =>
  "#" + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;

const defaults: Record<Pattern["kind"], Pattern> = {
  rainbow: { kind: "rainbow", speed: 0.1, scale: 1 },
  solid: { kind: "solid", color: [1, 0.6, 0.25] },
  chase: { kind: "chase", color: [1, 1, 1], speed: 0.3, width: 0.1 },
};

/** On/off, master brightness and test pattern. Every change is saved by the engine at once. */
export function OutputPanel({ state, onChange }: { state: LightState; onChange: (s: LightState) => void }) {
  const [error, setError] = useState<string | null>(null);
  const send = (patch: Partial<LightState>) => {
    onChange({ ...state, ...patch });
    api
      .put<LightState>("/api/state", patch)
      .then((s) => {
        onChange(s);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  };
  const p = state.pattern;

  return (
    <section>
      <label style={row}>
        <input type="checkbox" checked={state.on} onChange={(e) => send({ on: e.target.checked })} />
        Lights on
      </label>
      <label style={row}>
        Brightness
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(state.brightness * 100)}
          onChange={(e) => send({ brightness: Number(e.target.value) / 100 })}
          style={{ flex: 1 }}
        />
        <span style={{ width: 48, textAlign: "right", whiteSpace: "nowrap" }}>{Math.round(state.brightness * 100)} %</span>
      </label>
      <label style={row}>
        Test pattern
        <select value={p.kind} onChange={(e) => send({ pattern: defaults[e.target.value as Pattern["kind"]] })}>
          <option value="rainbow">Rainbow across the stage</option>
          <option value="solid">Solid colour</option>
          <option value="chase">Chase along each strip</option>
        </select>
      </label>
      {(p.kind === "solid" || p.kind === "chase") && (
        <label style={row}>
          Colour
          <input type="color" value={toHex(p.color)} onChange={(e) => send({ pattern: { ...p, color: fromHex(e.target.value) } })} />
        </label>
      )}
      {(p.kind === "rainbow" || p.kind === "chase") && (
        <label style={row}>
          Speed
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(p.speed * 100)}
            onChange={(e) => send({ pattern: { ...p, speed: Number(e.target.value) / 100 } })}
            style={{ flex: 1 }}
          />
        </label>
      )}
      {error && <p style={{ color: "#f77" }}>{error}</p>}
      <p style={hint}>The engine saves this at once and restores it after a restart, fading back in.</p>
    </section>
  );
}

const row = { display: "flex", alignItems: "center", gap: 8, marginBottom: 10 } as const;
const hint = { opacity: 0.6, fontSize: 12 } as const;
