import { useEffect, useState } from "react";
import { api, usePoll } from "../api";
import { uniqueId } from "../library";
import { CurveEditor } from "../CurveEditor";
import { age, compass, fresh, KNOWN_SIGNALS, mapBinding, signalLabel, signalNames, startCurve } from "../signals";
import type {
  Binding,
  BindingTarget,
  Health,
  MqttSettings,
  RemoteAccess,
  Project,
  ScheduleStatus,
  SensorInput,
  Settings,
  SignalsView,
  SourceStatus,
} from "../types";
import { Dot, NumberInput } from "../ui";
import { LocationSection, ManualChangesSection } from "../schedule/SiteSettings";

type SetProject = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

interface Props {
  project: Project;
  setProject: SetProject;
  signals: SignalsView | null;
  onError: (e: string | null) => void;
  health: Health | null;
  /** Put a backup on the lights and in the editor (saved at once). */
  onRestore: (p: Project) => void;
  /** "inputs": weather, MQTT and Home Assistant, sensors, brightness follows. "system": power and output, remote access, backups. */
  page: "inputs" | "system";
  schedule: ScheduleStatus | null;
}

const PRESETS: {
  label: string;
  help: string;
  make: (p: Project) => Omit<Binding, "id">;
}[] = [
  {
    label: "Dim when the room is bright",
    help: "a light sensor: more daylight, dimmer LEDs",
    make: (p) => ({
      enabled: true,
      signal: p.sensors?.[0] ? `sensor.${p.sensors[0].id}` : "sensor.lux",
      target: { kind: "brightness" },
      in_min: 20,
      in_max: 500,
      out_min: 1,
      out_max: 0.3,
    }),
  },
  {
    label: "Dim as the sun goes down",
    help: "sun height: full at day, softer at night",
    make: () => ({
      enabled: true,
      signal: "sun.elevation",
      target: { kind: "brightness" },
      in_min: -10,
      in_max: 10,
      out_min: 0.4,
      out_max: 1,
    }),
  },
  {
    label: "Dimmer late in the evening",
    help: "time of day: full in the day, 60 % in the evening, 25 % at night",
    make: () => ({
      enabled: true,
      signal: "time.hour",
      target: { kind: "brightness" },
      in_min: 6,
      in_max: 22,
      out_min: 0.25,
      out_max: 1,
      points: [
        [6, 0.25],
        [8, 1],
        [19, 1],
        [21, 0.6],
        [23, 0.25],
      ],
    }),
  },
];

/**
 * Settings: connections (weather, MQTT, Home Assistant, sensors), what the master brightness
 * follows, power and output, who may open Helioma from other computers, and backups. Layers
 * follow signals in the scene editor; this page only connects them.
 */
export function SettingsWorkspace({ project, setProject, signals, onError, health, onRestore, page, schedule }: Props) {
  const sensors = project.sensors ?? [];
  const bindings = project.bindings ?? [];
  const names = signalNames(
    signals,
    sensors.map((s) => s.id),
  );
  const setBindings = (f: (b: Binding[]) => Binding[], key?: string) => setProject((p) => ({ ...p, bindings: f(p.bindings ?? []) }), key);
  const setSensors = (f: (s: SensorInput[]) => SensorInput[], key?: string) => setProject((p) => ({ ...p, sensors: f(p.sensors ?? []) }), key);

  if (page === "system")
    return (
      <div className="workspace">
        <div className="center page">
          <div className="page-inner">
            <ManualChangesSection project={project} setProject={setProject} />
            <OutputSection project={project} setProject={setProject} health={health} />
            <RemoteSection onError={onError} />
            <BackupsSection onRestore={onRestore} onError={onError} />
          </div>
        </div>
      </div>
    );

  return (
    <div className="workspace">
      <aside className="side" style={{ width: 300, overflow: "auto" }}>
        <div className="section">
          <h3>Signals now</h3>
          <div className="small muted" style={{ marginBottom: 6 }}>
            Live numbers the light can follow. Grey: no value yet, or older than 3 hours (then ignored).
          </div>
          {names.map((n) => {
            const s = signals?.signals[n];
            const v = fresh(signals, n);
            return (
              <div
                key={n}
                className="row small"
                style={{
                  padding: "3px 0",
                  borderBottom: "1px solid var(--line)",
                }}
                title={n}
              >
                <Dot ok={v !== null ? true : null} />
                <span className="grow">{signalLabel(n)}</span>
                <span style={{ opacity: v === null ? 0.5 : 1 }}>{s ? `${round(s.value)}${s.unit ? ` ${s.unit}` : ""}${n === "weather.wind_direction" ? ` ${compass(s.value)}` : ""}` : "–"}</span>
                <span className="muted" style={{ width: 70, textAlign: "right" }}>
                  {s && signals ? age(signals.now - s.updated) : ""}
                </span>
              </div>
            );
          })}
        </div>
      </aside>

      <div className="center page">
        <div className="page-inner">
          <LocationSection project={project} setProject={setProject} schedule={schedule} />
          <section>
            <h3>Weather</h3>
            <label className="switch">
              <input type="checkbox" checked={project.weather ?? false} onChange={(e) => setProject((p) => ({ ...p, weather: e.target.checked }))} />
              Use the weather at the location (Open-Meteo, every 10 minutes)
            </label>
            <div className="small muted" style={{ marginTop: 4 }}>
              {project.site
                ? `Location ${project.place ?? `${project.site.latitude}, ${project.site.longitude}`} (set above).`
                : "Set the location above first."}{" "}
              Needs internet on the server.
            </div>
            <StatusLine s={signals?.inputs.weather} now={signals?.now} />
          </section>

          <section>
            <h3>MQTT broker</h3>
            <Broker onError={onError} status={signals?.inputs.mqtt} now={signals?.now} />
          </section>

          <section>
            <div className="row">
              <h3 className="grow" style={{ margin: 0 }}>
                Sensors
              </h3>
              <button
                onClick={() =>
                  setSensors((list) => {
                    const id = uniqueId(
                      "sensor",
                      list.map((s) => s.id),
                    );
                    return [...list, { id, name: "Sensor", topic: "" }];
                  })
                }
              >
                + Sensor
              </button>
            </div>
            <div className="small muted" style={{ margin: "4px 0 8px" }}>
              Each sensor reads a number from an MQTT topic (a plain number, ON/OFF, or a field in JSON such as Zigbee2MQTT's <code>illuminance</code>).
              Wildcards + and # work. Scripts can also push values over HTTP: <code>PUT /api/signals/sensor.name</code> with{" "}
              <code>
                {"{"}"value": 12{"}"}
              </code>
              .
            </div>
            {sensors.length > 0 && (
              <div className="sensor-row small muted">
                <span>Name</span>
                <span>Topic</span>
                <span>JSON field</span>
                <span>Unit</span>
                <span>Now</span>
                <span />
              </div>
            )}
            {sensors.map((s, i) => {
              const v = signals?.signals[`sensor.${s.id}`];
              const set = (c: Partial<SensorInput>, key: string) => setSensors((list) => list.map((x, j) => (j === i ? { ...x, ...c } : x)), `${key}-${i}`);
              return (
                <div key={i} className="sensor-row">
                  <div style={{ display: "grid" }}>
                    <input
                      value={s.name}
                      onChange={(e) => {
                        // The signal name follows the sensor name until a binding or slot uses it.
                        const signal = `sensor.${s.id}`;
                        const used =
                          bindings.some((b) => b.signal === signal) || (project.modes ?? []).some((m) => m.slots.some((sl) => sl.instead?.signal === signal));
                        const id = used
                          ? s.id
                          : uniqueId(
                              e.target.value || "sensor",
                              sensors.filter((_, j) => j !== i).map((x) => x.id),
                            ).replace(/-/g, "_");
                        set({ name: e.target.value, id }, "sname");
                      }}
                    />
                    <span className="small muted" title="Signal name">
                      sensor.{s.id}
                    </span>
                  </div>
                  <input value={s.topic} placeholder="zigbee2mqtt/living_sensor" onChange={(e) => set({ topic: e.target.value }, "topic")} />
                  <input value={s.field ?? ""} placeholder="(plain value)" onChange={(e) => set({ field: e.target.value || undefined }, "field")} />
                  <input value={s.unit ?? ""} placeholder="lx" onChange={(e) => set({ unit: e.target.value || undefined }, "unit")} />
                  <span className="small">{v ? round(v.value) : "–"}</span>
                  <button className="ghost small" onClick={() => setSensors((list) => list.filter((_, j) => j !== i))} title="Remove">
                    ✕
                  </button>
                </div>
              );
            })}
          </section>

          <section>
            <div className="row">
              <h3 className="grow" style={{ margin: 0 }}>
                Master brightness follows
              </h3>
              <select
                value=""
                onChange={(e) => {
                  const i = Number(e.target.value);
                  if (Number.isNaN(i) || e.target.value === "") return;
                  const b =
                    i < 0
                      ? {
                          enabled: true,
                          signal: "sun.elevation",
                          target: { kind: "brightness" } as BindingTarget,
                          in_min: 0,
                          in_max: 100,
                          out_min: 0,
                          out_max: 1,
                        }
                      : PRESETS[i].make(project);
                  setBindings((list) => [
                    ...list,
                    {
                      ...b,
                      id: uniqueId(
                        "binding",
                        list.map((x) => x.id),
                      ),
                    },
                  ]);
                }}
              >
                <option value="">+ Follow…</option>
                <option value="-1">Empty</option>
                {PRESETS.map((p, i) => (
                  <option key={p.label} value={i}>
                    {p.label} ({p.help})
                  </option>
                ))}
              </select>
            </div>
            <div className="small muted" style={{ margin: "4px 0 8px" }}>
              The master brightness can follow a signal, for example "dimmer when the room is bright". Values outside the range stay at the ends; a missing
              signal leaves the brightness as it is. A layer's own settings (colour temperature, speed, opacity…) follow signals in Scenes, under the layer. To
              switch scenes on a signal, use "otherwise" on a slot in Modes.
            </div>
            {bindings.filter((b) => b.target.kind === "brightness").length === 0 && (
              <div className="small muted">Nothing yet: the brightness is set by hand, by modes and by Home Assistant.</div>
            )}
            {bindings.map((b, i) =>
              b.target.kind !== "brightness" ? null : (
                <BindingRow
                  key={b.id}
                  b={b}
                  project={project}
                  names={names}
                  signals={signals}
                  onChange={(nb, key) => setBindings((list) => list.map((x, j) => (j === i ? nb : x)), key ? `${key}-${b.id}` : undefined)}
                  onRemove={() => setBindings((list) => list.filter((_, j) => j !== i))}
                />
              ),
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** Power supplies and how low light is drawn. */
function OutputSection({ project, setProject, health }: { project: Project; setProject: SetProject; health: Health | null }) {
  const power = project.power ?? { ma_per_channel: 20, dither: true };
  const set = (c: Partial<typeof power>, key?: string) => setProject((p) => ({ ...p, power: { ...power, ...c } }), key);
  const total = (health?.nodes ?? []).reduce((a, n) => a + n.amps, 0);
  return (
    <section>
      <h3>Power and output</h3>
      <div className="grid2" style={{ maxWidth: 520 }}>
        <label title="Current of one colour channel of one LED at full. WS2812B: about 20 mA (60 mA for full white).">LED current per colour</label>
        <div className="row">
          <NumberInput value={power.ma_per_channel} min={1} max={100} step={1} width={64} onChange={(v) => set({ ma_per_channel: v }, "ma")} /> mA
        </div>
        <label>Smooth low light</label>
        <label className="switch small" title="Temporal dithering: levels between the 256 steps, so dim scenes and slow fades don't step">
          <input type="checkbox" checked={power.dither} onChange={(e) => set({ dither: e.target.checked })} />
          dithering
        </label>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        Set each node's power supply (amps) in Mapping, on the node. Helioma dims a node's frame when its strips would draw more. Drawing now: about{" "}
        {total.toFixed(1)} A in all.
      </div>
    </section>
  );
}

/** Who else on the network may open Helioma. This PC always may. */
function RemoteSection({ onError }: { onError: (e: string | null) => void }) {
  const st = usePoll<Settings>("/api/settings", 0);
  const [pw, setPw] = useState("");
  const cur = st.data;
  const put = (body: Record<string, unknown>) =>
    api
      .put<Settings>("/api/settings", body)
      .then((s) => {
        st.setData(s);
        onError(null);
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  if (!cur) return null;
  return (
    <section>
      <h3>Other computers</h3>
      <div className="seg-choice" style={{ marginBottom: 6 }}>
        {(
          [
            ["open", "Anyone on the network"],
            ["password", "With a password"],
            ["off", "Only this PC"],
          ] as [RemoteAccess, string][]
        ).map(([v, label]) => (
          <button
            key={v}
            className={cur.remote === v ? "on" : ""}
            disabled={v === "password" && !cur.has_remote_password}
            title={v === "password" && !cur.has_remote_password ? "Set a password first" : undefined}
            onClick={() => void put({ remote: v })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 6 }}>
        <input type="password" placeholder={cur.has_remote_password ? "New password" : "Password"} value={pw} onChange={(e) => setPw(e.target.value)} />
        <button
          disabled={pw.length < 4}
          onClick={() => void put({ remote_password: pw, ...(cur.remote === "open" ? { remote: "password" } : {}) }).then(() => setPw(""))}
        >
          {cur.has_remote_password ? "Change password" : "Set password"}
        </button>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        Applies to the UI on port 8080 and the HTTP API (scripts send it as basic auth, any user name). The desktop app on this PC and MQTT are not affected.
        Passwords are stored encrypted for this Windows user.
      </div>
    </section>
  );
}

/** A copy of the project is kept before every map Save (the last 20). */
function BackupsSection({ onRestore, onError }: { onRestore: (p: Project) => void; onError: (e: string | null) => void }) {
  const list = usePoll<string[]>("/api/backups", 0);
  const [ask, setAsk] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const when = (n: string) => {
    const m = /project-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(n);
    if (!m) return n;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    return d.toLocaleString();
  };
  const restore = (n: string) =>
    api
      .get<Project>(`/api/backups/${encodeURIComponent(n)}`)
      .then((p) => {
        onRestore(p);
        setAsk(null);
        list.reload();
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const names = list.data ?? [];
  return (
    <section>
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>
          Backups
        </h3>
        <button className="ghost small" onClick={() => (setOpen(!open), list.reload())}>
          {open ? "Hide" : `Show (${names.length})`}
        </button>
      </div>
      <div className="small muted" style={{ margin: "4px 0 8px" }}>
        Helioma keeps a copy of the project every 30 minutes while it changes (the last 20).
      </div>
      {open &&
        names.map((n) => (
          <div key={n} className="row small" style={{ padding: "3px 0", borderBottom: "1px solid var(--line)" }}>
            <span className="grow">{when(n)}</span>
            {ask === n ? (
              <>
                <span className="warn">Replace the whole project with this copy?</span>
                <button className="small primary" onClick={() => void restore(n)}>
                  Restore
                </button>
                <button className="small ghost" onClick={() => setAsk(null)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="small" onClick={() => setAsk(n)}>
                Restore…
              </button>
            )}
          </div>
        ))}
    </section>
  );
}

function round(v: number): string {
  return Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : String(Math.round(v * 100) / 100);
}

function StatusLine({ s, now }: { s?: SourceStatus; now?: number }) {
  if (!s || !s.enabled) return null;
  return (
    <div className="row small" style={{ marginTop: 6 }}>
      <Dot ok={s.ok} />
      {s.ok ? `Working${s.updated && now ? `, last data ${age(now - s.updated)}` : ""}` : (s.error ?? "Connecting…")}
    </div>
  );
}

function Broker({ onError, status, now }: { onError: (e: string | null) => void; status?: SourceStatus; now?: number }) {
  const settings = usePoll<Settings>("/api/settings", 60000);
  const [m, setM] = useState<MqttSettings>({ host: "", port: 1883 });
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (settings.data && !edited) setM(settings.data.mqtt ?? { host: "", port: 1883 });
  }, [settings.data, edited]);
  const save = (next: MqttSettings | null) =>
    api
      .put<Settings>("/api/settings", { mqtt: next })
      .then((s) => {
        settings.setData(s);
        setEdited(false);
        onError(null);
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const set = (c: Partial<MqttSettings>) => {
    setM({ ...m, ...c });
    setEdited(true);
  };
  return (
    <div>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <input
          placeholder="Broker host, e.g. 192.168.1.10 or homeassistant.local"
          value={m.host}
          onChange={(e) => set({ host: e.target.value })}
          style={{ width: 300 }}
        />
        <NumberInput value={m.port} min={1} max={65535} width={70} onChange={(v) => set({ port: Math.round(v) })} />
        <input placeholder="User (optional)" value={m.username ?? ""} onChange={(e) => set({ username: e.target.value || undefined })} style={{ width: 140 }} />
        <input
          placeholder="Password"
          type="password"
          value={m.password ?? ""}
          onChange={(e) => set({ password: e.target.value || undefined })}
          style={{ width: 140 }}
        />
        <button className="primary" disabled={!edited} onClick={() => void save(m.host.trim() ? m : null)}>
          Connect
        </button>
        {settings.data?.mqtt && (
          <button className="ghost" onClick={() => void save(null)}>
            Disconnect
          </button>
        )}
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        Stored on the server, not in the project. Applies at once (no Save needed).
      </div>
      <StatusLine s={status} now={now} />
      <HomeAssistant saved={settings.data?.mqtt ?? null} onToggle={(on) => settings.data?.mqtt && void save({ ...settings.data.mqtt, home_assistant: on })} />
    </div>
  );
}

/** Home Assistant control over the same broker. Home Assistant only sets state; the scheduler,
 * scenes and inputs stay in Helioma. */
function HomeAssistant({ saved, onToggle }: { saved: MqttSettings | null; onToggle: (on: boolean) => void }) {
  const on = !!saved?.home_assistant;
  return (
    <div className="ha-box">
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={on} disabled={!saved} onChange={(e) => onToggle(e.target.checked)} />
        <b>Home Assistant</b>
        <span className="muted small">{saved ? "show Helioma as a device in Home Assistant" : "connect a broker first"}</span>
      </label>
      <div className="small muted" style={{ marginTop: 4 }}>
        Use the broker Home Assistant uses (for example the Mosquitto add-on) with its MQTT integration set up. Helioma then appears by itself under Settings,
        Devices as <b>Helioma</b>, with:
      </div>
      <ul className="small muted ha-list">
        <li>
          a <b>light</b>: on/off, brightness, and the saved scenes as effects (transition sets how long the change fades)
        </li>
        <li>
          <b>Scene</b> and <b>Mode</b> pickers, and a <b>Resume schedule</b> button
        </li>
        <li>
          a <b>Fade time</b> setting: how long changes without a transition take (the same as Fade on the Live page)
        </li>
        <li>
          a <b>Running</b> sensor: what shows now and why
        </li>
        <li>
          health: a <b>Problem</b> sensor (a node offline, low frame rate or a power limit), <b>Nodes online</b>, <b>Frame rate</b> and <b>Current</b>
        </li>
      </ul>
      <div className="small muted">
        A scene picked in Home Assistant pauses the mode for the hold time, like a scene picked here. Topics start with <code>helioma/</code>.
      </div>
    </div>
  );
}

function BindingRow({
  b,
  project,
  names,
  signals,
  onChange,
  onRemove,
}: {
  b: Binding;
  project: Project;
  names: string[];
  signals: SignalsView | null;
  onChange: (b: Binding, key?: string) => void;
  onRemove: () => void;
}) {
  const scenes = project.scenes ?? [];
  const t = b.target;
  const scene = t.kind !== "brightness" ? scenes.find((s) => s.id === t.scene) : undefined;
  const isKelvin = t.kind === "layer_kelvin";
  // Brightness and opacity are shown in %, Kelvin as is.
  const k = isKelvin ? 1 : 100;
  const unitOut = isKelvin ? "K" : "%";
  const unitIn = KNOWN_SIGNALS.find((s) => s.name === b.signal)?.unit ?? signals?.signals[b.signal]?.unit ?? "";
  const v = fresh(signals, b.signal);
  const out = v === null ? null : mapBinding(b, v);
  const curved = (b.points?.length ?? 0) >= 2;
  const setTarget = (kind: BindingTarget["kind"]) => {
    if (kind === "brightness") onChange({ ...b, target: { kind }, out_min: 1, out_max: 0.3 });
    else {
      const sc = scenes[0];
      const layer = (kind === "layer_kelvin" ? sc?.layers.find((l) => l.generator.kind === "kelvin") : sc?.layers[0])?.id ?? "";
      onChange({
        ...b,
        target: { kind, scene: sc?.id ?? "", layer },
        ...(kind === "layer_kelvin" ? { out_min: 4500, out_max: 2700 } : { out_min: 1, out_max: 0 }),
      });
    }
  };
  return (
    <div className="binding">
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <input type="checkbox" checked={b.enabled} onChange={(e) => onChange({ ...b, enabled: e.target.checked })} title="On" />
        <select value={b.signal} onChange={(e) => onChange({ ...b, signal: e.target.value, points: undefined })}>
          {!names.includes(b.signal) && <option value={b.signal}>{b.signal}</option>}
          {names.map((n) => (
            <option key={n} value={n}>
              {signalLabel(n)}
            </option>
          ))}
        </select>
        <span className="muted">steers the master brightness</span>
        <span className="grow" />
        <button
          className="ghost small"
          title={curved ? "Back to a straight range" : "Use a curve with several points, e.g. dimmer late in the evening"}
          onClick={() => onChange({ ...b, points: curved ? undefined : startCurve(b, b.signal) })}
        >
          {curved ? "Straight" : "Curve"}
        </button>
        <button className="ghost small" onClick={onRemove} title="Remove">
          ✕
        </button>
      </div>
      {curved ? (
        <div style={{ marginTop: 6 }}>
          <CurveEditor
            points={b.points!}
            signal={b.signal}
            scale={k}
            unitIn={unitIn}
            unitOut={unitOut}
            now={v}
            onChange={(points, key) => onChange({ ...b, points }, key)}
          />
          <div className={out === null ? "small muted" : "small"}>
            {out === null ? "no signal: no effect" : `now ${round(v!)} ${unitIn} → ${Math.round(out * k)} ${unitOut}`}
          </div>
        </div>
      ) : (
        <div className="row small" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
          <span className="muted">At</span>
          <NumberInput value={b.in_min} width={64} onChange={(x) => onChange({ ...b, in_min: x }, "in_min")} />
          {unitIn}
          <span className="muted">→</span>
          <NumberInput value={Math.round(b.out_min * k)} width={64} onChange={(x) => onChange({ ...b, out_min: x / k }, "out_min")} />
          {unitOut}
          <span className="muted" style={{ marginLeft: 10 }}>
            at
          </span>
          <NumberInput value={b.in_max} width={64} onChange={(x) => onChange({ ...b, in_max: x }, "in_max")} />
          {unitIn}
          <span className="muted">→</span>
          <NumberInput value={Math.round(b.out_max * k)} width={64} onChange={(x) => onChange({ ...b, out_max: x / k }, "out_max")} />
          {unitOut}
          <span className="grow" />
          <span className={out === null ? "muted" : ""}>
            {out === null ? "no signal: no effect" : `now ${round(v!)} ${unitIn} → ${Math.round(out * k)} ${unitOut}`}
          </span>
        </div>
      )}
    </div>
  );
}
