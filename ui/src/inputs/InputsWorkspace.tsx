import { useEffect, useState } from "react";
import { api, usePoll } from "../api";
import { uniqueId } from "../library";
import { LinkPanel, type Param } from "../create/SignalLink";
import { age, compass, fresh, signalLabel, signalNames } from "../signals";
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
  Startup,
  UpdateStatus,
  SignalsView,
  SourceStatus,
} from "../types";
import { BalanceInput, Dot, NumberInput } from "../ui";
import { FPS_MAX, FPS_MIN, nodeMaxHz, tooSlowFor } from "../map/speedAdvice";
import { LocationSection } from "../schedule/SiteSettings";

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
            <StartupSection onError={onError} />
            <UpdatesSection onError={onError} />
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
              Use the weather at the location (Open-Meteo, or MET Norway as backup, every 10 minutes)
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
              The master brightness can follow a signal, for example "dimmer when the room is bright". It dims from the brightness set in Live, on the same
              scale: 50% looks half as bright. Values outside the range stay at the ends; a missing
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
  const watts = (health?.nodes ?? []).reduce((a, n) => a + n.watts, 0);
  const slow = tooSlowFor(project.nodes, project.fps);
  return (
    <section>
      <h3>Power and output</h3>
      <div className="grid2" style={{ maxWidth: 520 }}>
        <label title="How many pictures a second Helioma makes and sends to all nodes. 40 suits most homes.">Frame rate</label>
        <div className="row">
          <NumberInput
            value={project.fps}
            min={FPS_MIN}
            max={FPS_MAX}
            step={5}
            width={64}
            onChange={(v) => setProject((p) => ({ ...p, fps: Math.round(v) }), "fps")}
          />{" "}
          fps
          {health && health.fps_target === project.fps && health.fps < health.fps_target * 0.95 && (
            <span className="small warn">this PC reaches {health.fps.toFixed(0)}</span>
          )}
        </div>
        <label title="Current of one colour channel of one LED at full. WS2812B: about 20 mA (60 mA for full white).">LED current per colour</label>
        <div className="row">
          <NumberInput value={power.ma_per_channel} min={1} max={100} step={1} width={64} onChange={(v) => set({ ma_per_channel: v }, "ma")} /> mA
        </div>
        <label title="Current every LED's driver chip draws even when the LED is dark. WS2812B: about 0.5 to 1 mA. Counted in each node's power limit.">
          Idle current per LED
        </label>
        <div className="row">
          <NumberInput
            value={power.idle_ma_per_led ?? 1}
            min={0}
            max={10}
            step={0.1}
            width={64}
            onChange={(v) => set({ idle_ma_per_led: Math.max(0, v) }, "idle")}
          />{" "}
          mA
        </div>
        <label>Fine dim levels</label>
        <label
          className="switch small"
          title="Shows levels between the 256 steps by lighting a fixed share of neighbouring LEDs one step brighter, so slow fades don't jump and very dim scenes still glow. The pattern never changes from frame to frame, so it doesn't flicker."
        >
          <input type="checkbox" checked={power.dither} onChange={(e) => set({ dither: e.target.checked })} />
          spread over neighbouring LEDs
        </label>
        <label title="Lower a colour that is too strong until white looks white. Strips can set their own in Mapping.">White balance</label>
        <BalanceInput value={power.white_balance ?? [1, 1, 1]} onChange={(v) => set({ white_balance: v }, "balance")} />
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        The frame rate is Helioma's own, for all nodes. Each node also has its own update speed: Mapping, on the node.
      </div>
      {slow.length > 0 && (
        <div className="small warn" style={{ marginTop: 4 }}>
          {slow.map((n) => `${n.name} can show at most ${nodeMaxHz(n.universes_per_output)} fps`).join(", ")} with{" "}
          {slow.length > 1 ? "their" : "its"} universes per output, so some frames are skipped there.
        </div>
      )}
      <div className="small muted" style={{ marginTop: 6 }}>
        Set each node's power supply (watts and volts) in Mapping, on the node. Helioma dims a node's frame when its strips would draw more. Drawing
        now: about {total.toFixed(1)} A ({watts.toFixed(0)} W) in all.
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

/** Will the lights come back after a power cut or a Windows Update restart? Helioma is an app, so
 * Windows must sign in by itself and Helioma must start at login. */
function StartupSection({ onError }: { onError: (e: string | null) => void }) {
  const st = usePoll<Startup>("/api/system/startup", 15000);
  const s = st.data;
  if (!s || !s.checked) return null;
  const setLogin = (on: boolean) =>
    void api
      .put<Startup>("/api/system/startup", { start_at_login: on })
      .then((r) => {
        st.setData(r);
        onError(null);
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const otherUser =
    s.auto_logon && s.auto_logon_user && s.this_user && bare(s.auto_logon_user).toLowerCase() !== bare(s.this_user).toLowerCase();
  return (
    <section>
      <h3>Start with Windows</h3>
      <label className="switch" title={s.can_set ? undefined : "Only for Helioma installed with the setup .exe"}>
        <input type="checkbox" checked={s.start_at_login === true} disabled={!s.can_set} onChange={(e) => setLogin(e.target.checked)} />
        Start Helioma when Windows starts (in the tray, when this user signs in)
      </label>
      {!s.can_set && <div className="small muted">This copy runs from source (dev.cmd); install Helioma to use this.</div>}
      <h4 style={{ margin: "14px 0 6px" }}>After a power cut</h4>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {s.ready
          ? "The lights come back by themselves after a power cut or a Windows Update restart."
          : "The lights stay off after a power cut or a Windows Update restart until someone signs in and starts Helioma. Fix the red lines below."}
      </div>
      <div className="row small" style={{ marginBottom: 4 }}>
        <Dot ok={null} />
        <span>
          The PC turns itself on when power returns: set <b>Restore on AC power loss</b> (or <b>AC back</b>) to <b>Power on</b> in the PC's
          BIOS. Helioma can't check this.
        </span>
      </div>
      <div className="row small" style={{ marginBottom: 4 }}>
        <Dot ok={s.auto_logon === true && !otherUser} />
        <span>
          {s.auto_logon
            ? otherUser
              ? `Windows signs in by itself, but as ${s.auto_logon_user}, not ${s.this_user} who runs Helioma.`
              : `Windows signs in by itself${s.auto_logon_user ? ` as ${s.auto_logon_user}` : ""}.`
            : "Windows does not sign in by itself."}
          {(!s.auto_logon || otherUser) && (
            <>
              {" "}
              Set it up with Microsoft's free <b>Autologon</b> tool (Sysinternals): run it, type this user's password, click Enable. If Windows
              asks for Windows Hello, first switch off <i>Settings › Accounts › Sign-in options › Only allow Windows Hello sign-in</i>.
            </>
          )}
        </span>
      </div>
      <div className="row small">
        <Dot ok={s.start_at_login === true} />
        <span>
          {s.start_at_login
            ? "Helioma starts at login, in the tray."
            : "Helioma does not start at login: switch on Start Helioma when Windows starts, above."}
        </span>
      </div>
    </section>
  );
}

/** Updates from GitHub releases: install a newer version, or go back to an earlier one. */
function UpdatesSection({ onError }: { onError: (e: string | null) => void }) {
  const st = usePoll<UpdateStatus>("/api/system/update", 5000);
  const [checking, setChecking] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const s = st.data;
  if (!s) return null;
  const check = () => {
    setChecking(true);
    void api
      .post<UpdateStatus>("/api/system/update/check", {})
      .then((r) => {
        st.setData(r);
        onError(null);
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setChecking(false));
  };
  const install = (version: string) =>
    void api
      .post<UpdateStatus>("/api/system/update/install", { version })
      .then((r) => {
        st.setData(r);
        onError(null);
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "");
  return (
    <section>
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>
          Updates
        </h3>
        <button className="ghost small" disabled={checking || !!s.busy} onClick={check}>
          {checking ? "Checking…" : "Check now"}
        </button>
      </div>
      <div className="small" style={{ marginTop: 8 }}>
        This is Helioma {s.current}.{" "}
        {s.error ? (
          <span className="warn">Can't check for updates: {s.error}</span>
        ) : s.newer ? (
          <b>Helioma {s.newer.version} is out{s.newer.published ? ` (${when(s.newer.published)})` : ""}.</b>
        ) : s.checked ? (
          "It is the newest version."
        ) : (
          "Not checked yet."
        )}
      </div>
      {s.busy && (
        <div className="small" style={{ marginTop: 6 }}>
          {s.busy}… Helioma closes and starts again by itself in about a minute; the lights hold their last picture meanwhile.
        </div>
      )}
      {s.newer && !s.busy && (
        <div style={{ marginTop: 8 }}>
          {s.newer.notes && (
            <pre className="small muted" style={{ whiteSpace: "pre-wrap", maxHeight: 160, overflow: "auto", margin: "0 0 8px" }}>
              {s.newer.notes}
            </pre>
          )}
          {s.installed ? (
            <button onClick={() => install(s.newer!.version)}>Install {s.newer.version}</button>
          ) : (
            <div className="small muted">This copy runs from source (dev.cmd); update it with update.cmd.</div>
          )}
        </div>
      )}
      {s.installed && s.earlier.length > 0 && !s.busy && (
        <div className="small" style={{ marginTop: 8 }}>
          <button className="ghost small" onClick={() => setEarlier((v) => !v)}>
            {earlier ? "Hide earlier versions" : "Go back to an earlier version…"}
          </button>
          {earlier &&
            s.earlier.map((r) => (
              <div key={r.version} className="row" style={{ gap: 8, marginTop: 4 }}>
                <span className="grow">
                  {r.version}
                  {r.published ? `, ${when(r.published)}` : ""}
                </span>
                <button className="ghost small" onClick={() => install(r.version)}>
                  Go back to {r.version}
                </button>
              </div>
            ))}
        </div>
      )}
      <div className="small muted" style={{ marginTop: 6 }}>
        Helioma looks for a new version every 6 hours and never installs one by itself. Your project, scenes and settings stay as they are.
      </div>
    </section>
  );
}

function bare(user: string): string {
  return user.split("\\").pop()!.split("@")[0];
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
    return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium", hourCycle: "h23" });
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
      {s.ok ? `Working${s.via ? ` via ${s.via}` : ""}${s.updated && now ? `, last data ${age(now - s.updated)}` : ""}` : (s.error ?? "Connecting…")}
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
          a <b>light per zone</b>: on/off and brightness for that zone, on top of the whole house (also on the Live page)
        </li>
        <li>
          <b>Scene</b> and <b>Mode</b> pickers; the mode <b>Manual</b> means a scene was picked by hand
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
        A scene or mode picked in Home Assistant stays on until something else is picked, like on Live. Topics start with <code>helioma/</code>.
      </div>
    </div>
  );
}

/** One signal steering the master brightness: the same mapping panel as a layer's settings. */
function BindingRow({
  b,
  names,
  signals,
  onChange,
  onRemove,
}: {
  b: Binding;
  names: string[];
  signals: SignalsView | null;
  onChange: (b: Binding, key?: string) => void;
  onRemove: () => void;
}) {
  return (
    <div style={{ marginBottom: 8, maxWidth: 440 }}>
      <LinkPanel link={b} param={BRIGHTNESS} names={names} signals={signals} onChange={onChange} onRemove={onRemove} />
    </div>
  );
}

const BRIGHTNESS: Param = { key: "brightness", label: "Brightness", min: 0, max: 1, scale: 100, unit: "%" };
