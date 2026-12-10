import { useRef, useState } from "react";
import { Icon } from "../icons";
import { swatch } from "../create/GeneratorEditor";
import { addMode, describeStart, hhmm, parseHhmm, removeMode, starterSlots, SUN_EVENTS, timeline, updateMode } from "../library";
import { fresh, signalLabel, signalNames } from "../signals";
import type { LightState, Mode, Project, ScheduleStatus, SignalsView, Slot, Start, SunEvent } from "../types";
import { NumberInput } from "../ui";
import { LocationFinder } from "./LocationFinder";

type SetProject = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

interface Props {
  project: Project;
  setProject: SetProject;
  savedProject: Project;
  light: LightState;
  schedule: ScheduleStatus | null;
  onLight: (patch: Partial<LightState> & { resume?: boolean }) => void;
  dirty: boolean;
  signals: SignalsView | null;
}

/** Modes: which scene shows when, through the day. */
export function ScheduleWorkspace({ project, setProject, savedProject, light, schedule, onLight, dirty, signals }: Props) {
  const names = signalNames(
    signals,
    (project.sensors ?? []).map((s) => s.id),
  );
  const modes = project.modes ?? [];
  const scenes = project.scenes ?? [];
  const [selId, setSelId] = useState<string | null>(() => light.mode ?? modes[0]?.id ?? null);
  const sel = modes.find((m) => m.id === selId) ?? modes[0] ?? null;
  const setMode = (f: (m: Mode) => Mode, key?: string) => sel && setProject((p) => updateMode(p, sel.id, f), key);
  const running = modes.find((m) => m.id === light.mode);
  const savedHasSel = sel ? (savedProject.modes ?? []).some((m) => m.id === sel.id) : false;

  const newMode = () => {
    const r = addMode(project, modes.length === 0 ? "Home" : "Mode");
    setProject(r.project);
    setSelId(r.id);
  };

  return (
    <div className="workspace">
      <aside className="side" style={{ width: 300 }}>
        <div className="section">
          <h3>Running now</h3>
          <RunningCard light={light} schedule={schedule} project={savedProject} onLight={onLight} />
        </div>
        <div className="section">
          <div className="row">
            <h3 className="grow" style={{ margin: 0 }}>
              Modes
            </h3>
            <button className="primary" onClick={newMode}>
              + Mode
            </button>
          </div>
          <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
            {modes.length === 0 && <div className="small muted">A mode picks scenes through the day, for example Home, Away or Holiday.</div>}
            {modes.map((m) => (
              <button
                key={m.id}
                className={m.id === sel?.id ? "on" : ""}
                style={{
                  textAlign: "left",
                  display: "flex",
                  alignItems: "center",
                }}
                onClick={() => setSelId(m.id)}
              >
                {running?.id === m.id && <span className="dot ok" title="Running" />}
                <span className="grow">{m.name}</span>
                <span className="small muted">{m.slots.length} slots</span>
              </button>
            ))}
          </div>
        </div>
        <div className="section">
          <h3>Location</h3>
          <LocationFinder setProject={setProject} />
          {project.place && project.site && (
            <div className="small" style={{ marginBottom: 6 }}>
              <Icon name="pin" size={12} /> {project.place}
            </div>
          )}
          <div className="grid2">
            <label>Latitude</label>
            <NumberInput
              value={project.site?.latitude ?? 0}
              step={0.01}
              width={90}
              onChange={(v) =>
                setProject(
                  (p) => ({
                    ...p,
                    site: { latitude: v, longitude: p.site?.longitude ?? 0 },
                    place: undefined,
                  }),
                  "site-lat",
                )
              }
            />
            <label>Longitude</label>
            <NumberInput
              value={project.site?.longitude ?? 0}
              step={0.01}
              width={90}
              onChange={(v) =>
                setProject(
                  (p) => ({
                    ...p,
                    site: { latitude: p.site?.latitude ?? 0, longitude: v },
                    place: undefined,
                  }),
                  "site-lon",
                )
              }
            />
          </div>
          <TimeZoneInput
            value={project.timezone}
            onChange={(tz) =>
              setProject((p) => {
                const next = { ...p };
                if (tz) next.timezone = tz;
                else delete next.timezone;
                return next;
              }, "tz")
            }
          />
          {!project.site && (
            <div className="small warn" style={{ marginTop: 6 }}>
              Set the location to use sunrise and sunset: search a city, use this PC's location, or type latitude and longitude (e.g. Copenhagen: 55.68, 12.57).
            </div>
          )}
          {schedule?.sun && (
            <div className="small muted" style={{ marginTop: 6 }}>
              Today: dawn {schedule.sun.dawn ?? "–"} · sunrise {schedule.sun.sunrise ?? "–"} · sunset {schedule.sun.sunset ?? "–"} · dusk{" "}
              {schedule.sun.dusk ?? "–"}
            </div>
          )}
        </div>
        <div className="section">
          <h3>Manual changes</h3>
          <div className="row small">
            Hold for
            <NumberInput
              value={project.override_minutes ?? 120}
              min={0}
              step={15}
              width={64}
              onChange={(v) =>
                setProject(
                  (p) => ({
                    ...p,
                    override_minutes: Math.max(0, Math.round(v)),
                  }),
                  "override",
                )
              }
            />
            min
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Picking a scene by hand (here, on Live or from Home Assistant) pauses the mode this long. 0: until you press Resume.
          </div>
        </div>
      </aside>

      <div className="center page">
        {scenes.length === 0 ? (
          <div className="empty">Make a few scenes first (in Scenes), then add a mode that picks them through the day.</div>
        ) : !sel ? (
          <div className="empty">
            No modes yet. <button onClick={newMode}>+ Mode</button>
          </div>
        ) : (
          <div className="page-inner" style={{ maxWidth: 940, gap: 16 }}>
            <div className="row" style={{ gap: 8, marginBottom: 14 }}>
              <input
                className="grow"
                value={sel.name}
                onChange={(e) => setMode((m) => ({ ...m, name: e.target.value }), `mode-name-${sel.id}`)}
                style={{ fontWeight: 600, fontSize: 16 }}
              />
              {light.mode === sel.id ? (
                <button onClick={() => onLight({ mode: null })} title="Stop the mode; scenes change only by hand">
                  Stop mode
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={!savedHasSel || dirty}
                  title={!savedHasSel || dirty ? "Saving…" : "Let this mode pick the scenes from now on"}
                  onClick={() => onLight({ mode: sel.id })}
                >
                  <Icon name="play" size={13} /> Run this mode
                </button>
              )}
              <button
                className="ghost danger"
                disabled={light.mode === sel.id}
                title={light.mode === sel.id ? "Stop it first" : "Delete this mode"}
                onClick={() => {
                  setProject((p) => removeMode(p, sel.id));
                  setSelId(null);
                }}
              >
                Delete
              </button>
            </div>

            <div className="panel-card">
              <DayBar
                mode={sel}
                project={project}
                schedule={schedule}
                onMove={(index, start, key) =>
                  setMode(
                    (m) => ({
                      ...m,
                      slots: m.slots.map((x, i) => (i === index ? { ...x, start } : x)),
                    }),
                    key,
                  )
                }
              />
            </div>

            <div className="panel-card">
              <h3 style={{ margin: "0 0 4px" }}>Slots</h3>
              <div className="small muted" style={{ marginBottom: 6 }}>
                Each slot starts at a time or a sun event and shows its scene until the next slot starts. A slot can start on some days only, for example a
                later morning at weekends.
              </div>
              {sel.slots.length === 0 && (
                <div className="empty" style={{ textAlign: "left" }}>
                  No slots yet.{" "}
                  <button
                    onClick={() =>
                      setMode((m) => ({
                        ...m,
                        slots: starterSlots(scenes.map((s) => s.id)),
                      }))
                    }
                  >
                    Add day, evening and night
                  </button>{" "}
                  or add one below.
                </div>
              )}
              {sel.slots.length > 0 && (
                <div className="slot-row small muted" style={{ paddingBottom: 2 }}>
                  <span>Starts</span>
                  <span>Scene</span>
                  <span>Brightness</span>
                  <span>Fade (s)</span>
                  <span />
                </div>
              )}
              {timeline(sel, schedule?.sun).map(({ slot, index }) => (
                <SlotRow
                  key={index}
                  slot={slot}
                  scenes={scenes}
                  names={names}
                  signals={signals}
                  onChange={(s, key) =>
                    setMode(
                      (m) => ({
                        ...m,
                        slots: m.slots.map((x, i) => (i === index ? s : x)),
                      }),
                      key ? `${key}-${sel.id}-${index}` : undefined,
                    )
                  }
                  onRemove={() =>
                    setMode((m) => ({
                      ...m,
                      slots: m.slots.filter((_, i) => i !== index),
                    }))
                  }
                />
              ))}
              <button
                style={{ marginTop: 10 }}
                onClick={() =>
                  setMode((m) => ({
                    ...m,
                    slots: [
                      ...m.slots,
                      {
                        start: { kind: "clock", minute: 12 * 60 },
                        scene: scenes[0].id,
                        fade: 30,
                      },
                    ],
                  }))
                }
              >
                + Slot
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function SlotRow({
  slot,
  scenes,
  names,
  signals,
  onChange,
  onRemove,
}: {
  slot: Slot;
  scenes: { id: string; name: string }[];
  names: string[];
  signals: SignalsView | null;
  onChange: (s: Slot, key?: string) => void;
  onRemove: () => void;
}) {
  const st = slot.start;
  const setStart = (start: Start, key?: string) => onChange({ ...slot, start }, key);
  const alt = slot.instead;
  const v = alt ? fresh(signals, alt.signal) : null;
  const holds = alt && v !== null ? (alt.above ? v > alt.value : v < alt.value) : false;
  return (
    <>
      <div className="slot-row">
        <div className="row" style={{ gap: 4 }}>
          <select
            value={st.kind === "clock" ? "clock" : st.event}
            onChange={(e) => {
              const v = e.target.value;
              setStart(
                v === "clock"
                  ? { kind: "clock", minute: 12 * 60 }
                  : {
                      kind: "sun",
                      event: v as SunEvent,
                      offset: st.kind === "sun" ? st.offset : 0,
                    },
              );
            }}
          >
            <option value="clock">At time</option>
            {SUN_EVENTS.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          {st.kind === "clock" ? (
            <input
              type="time"
              value={hhmm(st.minute)}
              onChange={(e) => {
                const m = parseHhmm(e.target.value);
                if (m !== null) setStart({ kind: "clock", minute: m }, "time");
              }}
              style={{ width: 96 }}
            />
          ) : (
            <span className="row" style={{ gap: 2 }} title="Minutes before (−) or after (+) the sun event">
              <NumberInput value={st.offset} step={5} width={56} onChange={(v) => setStart({ ...st, offset: Math.round(v) }, "offset")} />
              <span className="small muted">min</span>
            </span>
          )}
        </div>
        <select value={slot.scene} onChange={(e) => onChange({ ...slot, scene: e.target.value })}>
          {!scenes.some((s) => s.id === slot.scene) && <option value={slot.scene}>(missing scene)</option>}
          {scenes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          value={slot.brightness === undefined ? "keep" : String(Math.round(slot.brightness * 100))}
          onChange={(e) => {
            const v = e.target.value;
            const next = { ...slot };
            if (v === "keep") delete next.brightness;
            else next.brightness = Number(v) / 100;
            onChange(next);
          }}
          title="Brightness to set when the slot starts"
        >
          <option value="keep">keep</option>
          {[100, 80, 60, 50, 40, 30, 20, 10, 5].map((b) => (
            <option key={b} value={b}>
              {b}%
            </option>
          ))}
          {slot.brightness !== undefined && ![100, 80, 60, 50, 40, 30, 20, 10, 5].includes(Math.round(slot.brightness * 100)) && (
            <option value={Math.round(slot.brightness * 100)}>{Math.round(slot.brightness * 100)}%</option>
          )}
        </select>
        <NumberInput value={slot.fade} min={0} max={600} step={5} width={70} onChange={(v) => onChange({ ...slot, fade: Math.max(0, v) }, "fade")} />
        <button className="ghost small" onClick={onRemove} title="Remove slot">
          ✕
        </button>
      </div>
      <div className="slot-alt small">
        <DaysPicker
          days={slot.days}
          onChange={(days) => {
            const next = { ...slot };
            if (days.length === 0) delete next.days;
            else next.days = days;
            onChange(next);
          }}
        />
        {!alt ? (
          <button
            className="ghost small"
            onClick={() =>
              onChange({
                ...slot,
                instead: {
                  signal: "weather.cloud_cover",
                  above: true,
                  value: 80,
                  scene: scenes.find((s) => s.id !== slot.scene)?.id ?? slot.scene,
                },
              })
            }
            title="Show another scene while the weather or a sensor says so"
          >
            + otherwise, on weather or a sensor…
          </button>
        ) : (
          <>
            <span className="muted">Otherwise show</span>
            <select
              value={alt.scene}
              onChange={(e) =>
                onChange({
                  ...slot,
                  instead: { ...alt, scene: e.target.value },
                })
              }
            >
              {scenes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <span className="muted">while</span>
            <select
              value={alt.signal}
              onChange={(e) =>
                onChange({
                  ...slot,
                  instead: { ...alt, signal: e.target.value },
                })
              }
            >
              {!names.includes(alt.signal) && <option value={alt.signal}>{alt.signal}</option>}
              {names.map((n) => (
                <option key={n} value={n}>
                  {signalLabel(n)}
                </option>
              ))}
            </select>
            <select
              value={alt.above ? "above" : "below"}
              onChange={(e) =>
                onChange({
                  ...slot,
                  instead: { ...alt, above: e.target.value === "above" },
                })
              }
            >
              <option value="above">is above</option>
              <option value="below">is below</option>
            </select>
            <NumberInput value={alt.value} width={64} onChange={(x) => onChange({ ...slot, instead: { ...alt, value: x } }, "alt-value")} />
            <span className={holds ? "warn" : "muted"}>{v === null ? "(no value yet)" : `now ${Math.round(v * 10) / 10}${holds ? ": showing it" : ""}`}</span>
            <button
              className="ghost small"
              onClick={() => {
                const next = { ...slot };
                delete next.instead;
                onChange(next);
              }}
              title="Remove"
            >
              ✕
            </button>
          </>
        )}
      </div>
    </>
  );
}

/** The day from 00:00 to 24:00, coloured by the scene each slot shows, with a marker for now. */
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** 1 = Monday … 7 = Sunday, from the schedule's "YYYY-MM-DD hh:mm:ss" (site time). */
function weekdayOf(now: string | undefined): number {
  const d = now ? new Date(`${now.slice(0, 10)}T12:00:00Z`) : new Date();
  return ((d.getUTCDay() + 6) % 7) + 1;
}

const runsOn = (slot: Slot, day: number) => !slot.days || slot.days.length === 0 || slot.days.includes(day);

/**
 * The day as coloured segments, one per slot, in the colour of its scene. Drag the edge where a
 * slot starts to move its start (a sun slot moves its offset). Pick a weekday to see that day.
 */
function DayBar({
  mode,
  project,
  schedule,
  onMove,
}: {
  mode: Mode;
  project: Project;
  schedule: ScheduleStatus | null;
  onMove: (index: number, start: Start, key: string) => void;
}) {
  const today = weekdayOf(schedule?.now);
  const [day, setDay] = useState(today);
  const bar = useRef<HTMLDivElement>(null);
  const known = timeline(mode, schedule?.sun).filter((t) => t.minute !== null && runsOn(t.slot, day)) as {
    slot: Slot;
    index: number;
    minute: number;
  }[];
  const unknown = mode.slots.filter((s) => runsOn(s, day)).length - known.length;
  const sceneOf = (id: string) => (project.scenes ?? []).find((s) => s.id === id);
  const color = (id: string) => {
    const top = [...(sceneOf(id)?.layers ?? [])].reverse().find((l) => l.enabled);
    return top ? swatch(top.generator) : "#333";
  };
  const segs: { from: number; to: number; slot: Slot }[] = [];
  if (known.length > 0) {
    const last = known[known.length - 1];
    if (known[0].minute > 0) segs.push({ from: 0, to: known[0].minute, slot: last.slot });
    known.forEach((k, i) =>
      segs.push({
        from: k.minute,
        to: known[i + 1]?.minute ?? 1440,
        slot: k.slot,
      }),
    );
  }
  const nowM = schedule && day === today ? Number(schedule.now.slice(11, 13)) * 60 + Number(schedule.now.slice(14, 16)) : null;
  const [dragging, setDragging] = useState<{ index: number; minute: number } | null>(null);

  const startDrag = (e: React.PointerEvent, k: { slot: Slot; index: number; minute: number }) => {
    e.preventDefault();
    const el = bar.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const key = `daybar-${Date.now()}`;
    const orig = k.slot.start;
    const move = (ev: PointerEvent) => {
      const m = Math.round((Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)) * 1440) / 5) * 5;
      const minute = Math.min(1435, m);
      setDragging({ index: k.index, minute });
      if (orig.kind === "clock") onMove(k.index, { kind: "clock", minute }, key);
      else onMove(k.index, { ...orig, offset: Math.max(-720, Math.min(720, orig.offset + minute - k.minute)) }, key);
    };
    const up = () => {
      setDragging(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div>
      <div className="row" style={{ gap: 4, marginBottom: 6 }}>
        {WEEKDAYS.map((d, i) => (
          <button key={d} className={`small ${day === i + 1 ? "on" : "ghost"}`} onClick={() => setDay(i + 1)} title={i + 1 === today ? "Today" : undefined}>
            {d}
            {i + 1 === today ? " ·" : ""}
          </button>
        ))}
        <span className="small muted grow" style={{ textAlign: "right" }}>
          Drag an edge to move a slot&apos;s start.
        </span>
      </div>
      <div className="daybar" ref={bar}>
        {segs.length === 0 && (
          <div className="seg" style={{ flex: 1, background: "#1b1e24" }}>
            No slots
          </div>
        )}
        {segs.map((s, i) => (
          <div
            key={i}
            className="seg"
            style={{
              width: `${((s.to - s.from) / 1440) * 100}%`,
              background: color(s.slot.scene),
            }}
            title={`${hhmm(s.from)}–${hhmm(s.to % 1440)} · ${sceneOf(s.slot.scene)?.name ?? s.slot.scene} · from ${describeStart(s.slot.start)}`}
          >
            {sceneOf(s.slot.scene)?.name}
          </div>
        ))}
        {known.map((k) => (
          <div
            key={`h${k.index}`}
            className="edge"
            style={{ left: `calc(${(k.minute / 1440) * 100}% - 4px)` }}
            onPointerDown={(e) => startDrag(e, k)}
            title={`${sceneOf(k.slot.scene)?.name ?? ""} starts ${hhmm(k.minute)} (${describeStart(k.slot.start)})`}
          />
        ))}
        {nowM !== null && <div className="now" style={{ left: `${(nowM / 1440) * 100}%` }} title={`Now ${hhmm(nowM)}`} />}
      </div>
      <div className="dayticks">
        {["00", "03", "06", "09", "12", "15", "18", "21", "24"].map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
      {dragging && <div className="small">Starts {hhmm(dragging.minute)}</div>}
      {unknown > 0 && <div className="small warn">{unknown} slot(s) use sun times; set the location to place them.</div>}
    </div>
  );
}

/** What runs now and why, with Resume when a manual change holds the mode. */
export function RunningCard({
  light,
  schedule,
  project,
  onLight,
}: {
  light: LightState;
  schedule: ScheduleStatus | null;
  project: Project;
  onLight: (p: Partial<LightState> & { resume?: boolean }) => void;
}) {
  const mode = (project.modes ?? []).find((m) => m.id === light.mode);
  const sceneName = (id: string | null | undefined) => (project.scenes ?? []).find((s) => s.id === id)?.name ?? (id ? id : "a free look");
  const held = light.override_until !== null && light.mode !== null;
  const until = held
    ? light.override_until! > 1e12
      ? "until you resume"
      : `until ${new Date(light.override_until! * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "";
  const nextSlot = mode && schedule?.next_slot !== null && schedule?.next_slot !== undefined ? mode.slots[schedule.next_slot] : null;
  return (
    <div className="status-card small" style={{ display: "grid", gap: 4 }}>
      <div>
        <b>{light.on ? sceneName(light.scene_id) : "Lights off"}</b>
        {light.on && ` · ${Math.round(light.brightness * 100)}%`}
      </div>
      {!mode && <div className="muted">No mode: scenes change only by hand.</div>}
      {mode && !held && (
        <div className="muted">
          Mode <b>{mode.name}</b>
          {schedule?.since ? ` since ${schedule.since.slice(11)}` : ""}
          {schedule?.instead ? " (weather/sensor scene)" : ""}
          {nextSlot && schedule?.next_at ? ` · next ${sceneName(nextSlot.scene)} at ${schedule.next_at.slice(11)}` : ""}
        </div>
      )}
      {mode && held && (
        <div className="row" style={{ gap: 6 }}>
          <span className="warn grow">
            {mode.name} paused {until} (picked by hand)
          </span>
          <button className="small" onClick={() => onLight({ resume: true })}>
            Resume
          </button>
        </div>
      )}
      {schedule?.problem && light.mode && <div className="bad">{schedule.problem}</div>}
    </div>
  );
}

/** Days a slot starts on. */
function DaysPicker({ days, onChange }: { days?: number[]; onChange: (d: number[]) => void }) {
  const d = [...(days ?? [])].sort();
  const key = d.join(",");
  const presets: [string, number[], string][] = [
    ["", [], "every day"],
    ["1,2,3,4,5", [1, 2, 3, 4, 5], "Mon–Fri"],
    ["6,7", [6, 7], "Sat–Sun"],
  ];
  const known = presets.some(([k]) => k === key);
  return (
    <span className="row" style={{ gap: 4 }}>
      <select
        value={known ? key : "custom"}
        onChange={(e) => {
          const p = presets.find(([k]) => k === e.target.value);
          if (p) onChange(p[1]);
          else onChange(d.length ? d : [1]);
        }}
        title="Days this slot starts on"
      >
        {presets.map(([k, , label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
        <option value="custom">some days…</option>
      </select>
      {!known &&
        WEEKDAYS.map((w, i) => (
          <button
            key={w}
            className={`small ${d.includes(i + 1) ? "on" : "ghost"}`}
            onClick={() => onChange(d.includes(i + 1) ? d.filter((x) => x !== i + 1) : [...d, i + 1].sort())}
          >
            {w.slice(0, 2)}
          </button>
        ))}
    </span>
  );
}

/** IANA time zone of the site; empty: the engine PC's own zone. */
function TimeZoneInput({ value, onChange }: { value?: string; onChange: (tz: string | undefined) => void }) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return (
    <div className="grid2" style={{ marginTop: 6 }}>
      <label title="Clock slots and sun times use this zone. Empty: the zone of the PC the engine runs on.">Time zone</label>
      <div className="row" style={{ gap: 4 }}>
        <input
          list="tz-list"
          value={value ?? ""}
          placeholder={`PC's zone (${here})`}
          onChange={(e) => onChange(e.target.value.trim() || undefined)}
          style={{ width: 150 }}
        />
        <datalist id="tz-list">
          {zones.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        {!value && (
          <button className="ghost small" onClick={() => onChange(here)} title="Fix the zone, so a PC set to another zone can't move the schedule">
            Set
          </button>
        )}
      </div>
    </div>
  );
}
