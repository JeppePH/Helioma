import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { swatch } from "../create/GeneratorEditor";
import { Icon } from "../icons";
import { formatSignal, signalLabel } from "../signals";
import type { LightState, Project, SavedScene, SignalsView, SimGlance, SunEvent } from "../types";
import { Slider } from "../ui";
import { frameLabel, hm, minuteOf, skyGradient, SPEEDS, WEATHER_PRESETS, WEATHER_SLIDERS, whyLinks } from "./simulate";
import type { Simulation } from "./useSimulation";

interface Props {
  sim: Simulation;
  project: Project;
  light: LightState;
  signals: SignalsView | null;
  /** Scenes tab: the scene on the lights through the day, no mode picker. */
  noMode?: boolean;
  /** Scenes tab: the scene open for editing, which is the one simulated and explained. */
  openScene?: SavedScene | null;
  /** The simulation shows on the canvas only; the strips keep playing Live's choice. */
  canvasOnly?: boolean;
  children: ReactNode;
}

const SUN_MARKS: [SunEvent, string][] = [
  ["dawn", "Dawn"],
  ["sunrise", "Sunrise"],
  ["noon", "Noon"],
  ["sunset", "Sunset"],
  ["dusk", "Dusk"],
];

/**
 * The canvas with the day simulator: a "Simulate a day" button on the map, and when open an amber
 * frame round the map and the Simulate bar under it. The lights show the simulation too, unless it
 * is of a scene in Scenes that is not on the strips (`canvasOnly`); closing the bar, or 10 minutes without the window asking, goes back to now.
 */
export function SimStage({ sim, project, light, signals, noMode, openScene, canvasOnly, children }: Props) {
  return (
    <div className={`sim-stage ${sim.running ? "on" : ""}`}>
      <div className="sim-canvas">
        {children}
        {sim.running && sim.settings && <div className="sim-label">Simulated: {frameLabel(sim.settings)} · {canvasOnly ? "canvas only" : "on the lights too"}</div>}
        {!sim.open && !(noMode && !openScene) && (
          <button className="sim-open" onClick={() => sim.start(undefined)} title={`Show on the map${canvasOnly ? "" : " and the lights"} what they do at another time of day, on another date or in other weather`}>
            <Icon name="modes" size={14} /> Simulate a day
          </button>
        )}
      </div>
      {sim.open && sim.settings && <SimulateBar sim={sim} project={project} light={light} signals={signals} noMode={noMode} openScene={openScene} canvasOnly={canvasOnly} />}
    </div>
  );
}

function SimulateBar({ sim, project, light, signals, noMode, openScene, canvasOnly }: Omit<Props, "children">) {
  const s = sim.settings!;
  const [more, setMore] = useState(false);
  const [why, setWhy] = useState(true);
  const scenes = project.scenes ?? [];
  const modes = project.modes ?? [];
  const sensors = project.sensors ?? [];
  const sceneOf = (id: string | null | undefined) => scenes.find((x) => x.id === id);
  const setSignal = (name: string, v: number) => sim.change((x) => ({ ...x, preset: null, signals: { ...x.signals, [name]: v } }));
  const clearSignal = (name: string) =>
    sim.change((x) => {
      const rest = { ...x.signals };
      delete rest[name];
      return { ...x, signals: rest };
    });
  const v = sim.view;
  const valueOf = (name: string, fallback: number) => s.signals[name] ?? v?.signals[name]?.value ?? signals?.signals[name]?.value ?? fallback;
  const shownScene = openScene ?? (v?.scene ? sceneOf(v.scene) : null);
  const links = v ? whyLinks(project, shownScene ?? (v.scene === null ? light.scene : null), v) : [];
  const slot = v && v.mode && v.slot !== null ? modes.find((m) => m.id === v.mode)?.slots[v.slot] : undefined;

  return (
    <div className="sim-bar">
      <div className="sim-main">
        <div className="row sim-controls">
          <b className="sim-title">
            <Icon name="modes" size={14} /> Simulate
          </b>
          <input type="date" value={s.date} onChange={(e) => e.target.value && sim.change((x) => ({ ...x, date: e.target.value }))} />
          <input
            type="time"
            value={hm(Math.floor(s.minute))}
            onChange={(e) => {
              const m = minuteOf(e.target.value);
              if (m !== null) sim.change((x) => ({ ...x, minute: m }));
            }}
          />
          <button className={`icon-btn ${sim.playing ? "on" : ""}`} onClick={() => sim.play(sim.playing ? null : (SPEEDS[0] as number))} title={sim.playing ? "Pause" : "Play the day"}>
            <Icon name={sim.playing ? "pause" : "play"} size={13} />
          </button>
          <div className="seg-choice" title="How fast Play runs: real minutes per simulated day">
            {SPEEDS.map((sp) => (
              <button key={sp} className={sim.playing === sp ? "on" : ""} onClick={() => sim.play(sp)}>
                {sp} min/day
              </button>
            ))}
          </div>
          {!noMode && (
            <select
              value={s.mode === undefined ? "" : (s.mode ?? "-")}
              onChange={(e) => sim.change((x) => ({ ...x, mode: e.target.value === "" ? undefined : e.target.value === "-" ? null : e.target.value }))}
              title="Mode to simulate"
            >
              <option value="">{light.mode ? `Running mode (${modes.find((m) => m.id === light.mode)?.name ?? light.mode})` : "Running mode (none)"}</option>
              <option value="-">No mode (scene on the lights)</option>
              {modes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
          <span className="grow" />
          <button className={`small ${why ? "on" : "ghost"}`} onClick={() => setWhy(!why)}>
            Why?
          </button>
          <button className="small" onClick={sim.stop} title="End the simulation and go back to real time">
            <Icon name="close" size={12} /> Back to now
          </button>
        </div>

        <Scrubber sim={sim} project={project} showBands={!noMode} />
        <DayAtAGlance sim={sim} noMode={!!noMode} sceneId={openScene?.id} />

        <div className="row sim-weather">
          <span className="small muted">Weather</span>
          <div className="seg-choice">
            <button className={s.preset === null && Object.keys(s.signals).length === 0 ? "on" : ""} onClick={() => sim.change((x) => ({ ...x, preset: null, signals: {} }))}>
              As now
            </button>
            {WEATHER_PRESETS.map((p) => (
              <button
                key={p.id}
                className={s.preset === p.id ? "on" : ""}
                onClick={() => sim.change((x) => ({ ...x, preset: p.id, signals: { ...stripWeather(x.signals), ...p.values } }))}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button className="small ghost" onClick={() => setMore(!more)}>
            {more ? "Fewer" : "Sliders"}
            {sensors.length > 0 ? " and sensors" : ""}
          </button>
        </div>
        {more && (
          <div className="sim-sliders">
            {WEATHER_SLIDERS.map(([name, min, max, step]) => (
              <label key={name} className="small">
                <span className="muted">{signalLabel(name)}</span>
                <Slider value={valueOf(name, min)} min={min} max={max} step={step} onChange={(x) => setSignal(name, x)} onReset={() => clearSignal(name)} format={(x) => formatSignal(name, x)} />
              </label>
            ))}
            {sensors.map((sn) => {
              const name = `sensor.${sn.id}`;
              const now = signals?.signals[name]?.value ?? 0;
              const max = Math.max(100, Math.ceil(Math.abs(now) * 2));
              return (
                <label key={name} className="small">
                  <span className="muted">{sn.name}</span>
                  <Slider value={valueOf(name, now)} min={0} max={max} step={max > 200 ? 1 : 0.5} onChange={(x) => setSignal(name, x)} onReset={() => clearSignal(name)} format={(x) => formatSignal(name, x, sn.unit ?? "")} />
                </label>
              );
            })}
          </div>
        )}
        {sim.error && <div className="small bad">Simulator: {sim.error}</div>}
      </div>

      {why && (
        <div className="sim-why small">
          <div className="section-title">Why it looks like this</div>
          {!v && <div className="muted">…</div>}
          {v && (
            <>
              {v.mode ? (
                <div>
                  Mode <b>{modes.find((m) => m.id === v.mode)?.name ?? v.mode}</b>
                  {slot ? `, slot ${(v.slot ?? 0) + 1} since ${v.since?.slice(11)}` : ""}
                  {v.next_at ? ` · next at ${v.next_at.slice(11)}` : ""}
                </div>
              ) : (
                <div>No mode: {canvasOnly ? "the open scene, on the canvas only" : "the scene on the lights"}.</div>
              )}
              <div>
                Scene <b>{shownScene?.name ?? (v.scene ?? "free look")}</b>
                {v.instead && slot?.instead && (
                  <span className="warn">
                    {" "}
                    instead of {sceneOf(slot.scene)?.name ?? slot.scene}, because {signalLabel(slot.instead.signal)} is {slot.instead.above ? "above" : "below"}{" "}
                    {formatSignal(slot.instead.signal, slot.instead.value)}
                  </span>
                )}
              </div>
              <div>
                Brightness {Math.round(v.brightness * 100)}%{v.bound_brightness !== 1 ? ` × ${v.bound_brightness.toFixed(2)} from signals` : ""}
              </div>
              {links.length > 0 && (
                <ul className="sim-links">
                  {links.map((l, i) => (
                    <li key={i}>
                      <span className="muted">{l.label}</span> {l.detail}
                    </li>
                  ))}
                </ul>
              )}
              {v.problem && <div className="bad">{v.problem}</div>}
              {v.off_now && !canvasOnly && <div className="muted">The lights were off; the simulation lights them until Back to now.</div>}
              <div className="muted">
                Sun {formatSignal("sun.elevation", v.signals["sun.elevation"]?.value ?? 0, "°")}
                {v.pretended.length > 0 && ` · set here: ${setHere(v.pretended)}`}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** "weather, lux" rather than every weather field a preset sets. */
const setHere = (names: string[]) => [...new Set(names.map((n) => (n.startsWith("weather.") ? "weather" : signalLabel(n))))].join(", ");

const stripWeather = (signals: Record<string, number>) => Object.fromEntries(Object.entries(signals).filter(([k]) => !k.startsWith("weather.")));

/** The day as a sky (night, twilight, day), the mode's slots under it, and a thumb to drag. */
function Scrubber({ sim, project, showBands }: { sim: Simulation; project: Project; showBands: boolean }) {
  const s = sim.settings!;
  const bar = useRef<HTMLDivElement>(null);
  const t = sim.timeline;
  const sceneOf = (id: string) => (project.scenes ?? []).find((x) => x.id === id);
  const color = (id: string) => {
    const top = [...(sceneOf(id)?.layers ?? [])].reverse().find((l) => l.enabled);
    return top ? swatch(top.generator) : "#333";
  };
  const pick = (clientX: number) => {
    const r = bar.current?.getBoundingClientRect();
    if (!r) return;
    const m = Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * 1439);
    sim.change((x) => ({ ...x, minute: m }));
  };
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    sim.play(null);
    pick(e.clientX);
    const move = (ev: PointerEvent) => pick(ev.clientX);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const pct = (m: number) => `${(m / 1440) * 100}%`;
  return (
    <div className="sim-scrub" ref={bar} onPointerDown={down}>
      <div className="sky" style={{ background: skyGradient(t?.sun) }}>
        {SUN_MARKS.map(([e, label]) => {
          const m = minuteOf(t?.sun?.[e]);
          return m === null ? null : (
            <span key={e} className={`sun-mark ${e}`} style={{ left: pct(m) }} title={`${label} ${t?.sun?.[e]}`}>
              <span>
                {label} {t?.sun?.[e]}
              </span>
            </span>
          );
        })}
      </div>
      {showBands && (
        <div className="bands">
          {(t?.bands ?? []).map((b, i) => (
            <div
              key={i}
              className="band"
              style={{ left: pct(b.from), width: pct(b.to - b.from), background: color(b.scene) }}
              title={`${hm(b.from)}–${hm(b.to)} · slot ${b.slot + 1} · ${sceneOf(b.scene)?.name ?? b.scene}`}
            >
              {sceneOf(b.scene)?.name}
            </div>
          ))}
        </div>
      )}
      <div className="ticks">
        {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
          <span key={h} style={{ left: pct(h * 60) }}>
            {String(h).padStart(2, "0")}
          </span>
        ))}
      </div>
      <div className="thumb" style={{ left: pct(s.minute) }}>
        <span>{hm(Math.floor(s.minute))}</span>
      </div>
    </div>
  );
}

/**
 * The whole day of the house in one picture: one row per zone, its colour every 5 minutes, as
 * the engine works it out for this date, mode and weather. Click a moment to go there.
 */
function DayAtAGlance({ sim, noMode, sceneId }: { sim: Simulation; noMode: boolean; sceneId?: string }) {
  const s = sim.settings!;
  const [glance, setGlance] = useState<SimGlance | null>(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify({ date: s.date, mode: noMode ? null : s.mode, signals: s.signals, sceneId });
  useEffect(() => {
    let stop = false;
    const t = window.setTimeout(() => {
      setBusy(true);
      const body: { date: string; mode?: string | null; signals: Record<string, number> } = { date: s.date, signals: s.signals };
      if (noMode) body.mode = null;
      else if (s.mode !== undefined) body.mode = s.mode;
      api
        .post<SimGlance>("/api/simulate/glance", body)
        .then((g) => !stop && setGlance(g))
        .catch(() => !stop && setGlance(null))
        .finally(() => !stop && setBusy(false));
    }, 300);
    return () => {
      stop = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!glance || glance.rows.length === 0) return busy ? <div className="small muted">Working out the day…</div> : null;
  const jump = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const m = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 1439);
    sim.play(null);
    sim.change((x) => ({ ...x, minute: m }));
  };
  return (
    <div className="glance" onClick={jump} title="The day at a glance: each zone's light every 5 minutes. Click to go there.">
      {glance.rows.map((row) => (
        <GlanceRowCanvas key={row.zone ?? "-"} name={row.name} colors={row.colors} />
      ))}
      <div className="glance-thumb" style={{ left: `${(s.minute / 1440) * 100}%` }} />
    </div>
  );
}

function GlanceRowCanvas({ name, colors }: { name: string; colors: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const steps = colors.length / 6;
  useEffect(() => {
    const c = ref.current?.getContext("2d");
    if (!c) return;
    const img = c.createImageData(steps, 1);
    for (let i = 0; i < steps; i++) {
      // Light levels are linear; lift them for the screen so a dim night looks dim, not black.
      for (let k = 0; k < 3; k++) img.data[i * 4 + k] = 255 * Math.pow(parseInt(colors.slice(i * 6 + k * 2, i * 6 + k * 2 + 2), 16) / 255, 1 / 2.2);
      img.data[i * 4 + 3] = 255;
    }
    c.putImageData(img, 0, 0);
  }, [colors, steps]);
  return (
    <div className="glance-row">
      <canvas ref={ref} width={steps} height={1} />
      <span>{name}</span>
    </div>
  );
}
