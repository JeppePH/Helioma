import { swatch } from "./create/GeneratorEditor";
import { Icon } from "./icons";
import { MapCanvas } from "./map/MapCanvas";
import { usePlanUnderlay } from "./map/Plan";
import { modeStatus } from "./nowPlaying";
import { RunningCard } from "./schedule/ScheduleWorkspace";
import { SimStage } from "./sim/SimulateBar";
import type { Simulation } from "./sim/useSimulation";
import type { Health, LightState, Project, SavedScene, Scene, ScheduleStatus, SignalsView, ZoneLight } from "./types";
import { Dot, EditableValue, NumberInput } from "./ui";
import { LIVE_HELP } from "./pageHelp";
import { ownLook, spaceBounds, spaceById, spaceLight, spaceSchedule, spacesOf, toSpacePatch, zonesIn, type LightPatch } from "./spaces";

interface Props {
  project: Project;
  light: LightState;
  /** The scene the lights show, for the content picture under the LEDs. */
  contentScene?: Scene;
  onLight: (patch: LightPatch) => void;
  health: Health | null;
  schedule: ScheduleStatus | null;
  sim: Simulation;
  signals: SignalsView | null;
  /** The picked space: the cards control its light. Null: the whole house. */
  space?: string | null;
  setSpace?: (id: string | null) => void;
}

/** A scene as a strip of its colours: its enabled layers' swatches, top layer first. */
function sceneThumb(s: SavedScene): string {
  const layers = s.layers.filter((l) => l.enabled);
  if (layers.length === 0) return "#15171b";
  const top = layers[layers.length - 1];
  return swatch(top.generator);
}

/** Everyday control: on/off, brightness, mode and scenes. Applies at once, like a wall switch. */
export function LiveWorkspace({ project, contentScene, light: house, onLight: onHouse, health, schedule: houseSchedule, sim, signals, space = null, setSpace }: Props) {
  const plan = usePlanUnderlay(project);
  const scenes = project.scenes ?? [];
  const modes = project.modes ?? [];
  // With a space picked, the cards below show and change its light, shaped like the house's.
  const sp = spaceById(project, space);
  const light = sp ? spaceLight(house, sp.id) : house;
  const onLight = (p: LightPatch) => onHouse(sp ? toSpacePatch(sp.id, p) : p);
  const schedule = sp ? spaceSchedule(houseSchedule, sp.id) : houseSchedule;
  const own = sp ? ownLook(house, sp.id) : true;
  const zones = zonesIn(project, space);
  return (
    <div className="workspace">
      <aside className="side live-side">
        <div className="live-card">
          <div className="power-row">
            <button
              className={`power-btn ${light.on ? "on" : ""}`}
              onClick={() => onLight({ on: !light.on })}
              title={light.on ? "Turn the lights off" : "Turn the lights on"}
            >
              <Icon name="power" size={24} />
            </button>
            <div className="grow">
              <div className="small muted">
                {sp && <span className="space-swatch" style={{ background: sp.color, marginRight: 6 }} />}
                {sp ? `${sp.name} · ` : ""}
                {light.on ? "Lights on" : "Lights off"}
                {sp && !house.on && " (the house is off)"}
              </div>
              {light.on ? (
                <EditableValue
                  className="big-value"
                  value={light.brightness}
                  min={0}
                  max={1}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  style={{ display: "block", width: 90 }}
                  onChange={(v) => onLight({ brightness: v, on: true, fade: 0.15 })}
                />
              ) : (
                <div className="big-value">Off</div>
              )}
            </div>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={light.brightness}
            onChange={(e) => onLight({ brightness: Number(e.target.value), on: true, fade: 0.15 })}
            onDoubleClick={() => onLight({ brightness: 1, on: true, fade: 0.15 })}
            title="Double-click for full brightness"
            style={{ width: "100%", marginTop: 14 }}
            aria-label="Brightness"
          />
          <label
            className="row small muted"
            style={{ gap: 6, marginTop: 10 }}
            title="How long scene changes and on/off take, here and from Home Assistant (unless it sends its own transition)"
          >
            Fade
            <NumberInput value={light.default_fade ?? 1} min={0} max={300} step={0.5} width={60} onChange={(v) => onLight({ default_fade: v })} />s
          </label>
        </div>

        {!sp && spacesOf(project).length > 0 && <SpacesCard project={project} light={house} onLight={onHouse} onPick={setSpace} />}

        {zones.length > 0 && <ZonesCard project={{ ...project, zones }} light={house} onLight={onHouse} />}

        <RunningCard light={light} schedule={schedule} project={project} onLight={onLight} spaceName={sp?.name ?? null} />

        <div className="live-card">
          <div className="section-title">Mode</div>
          <div className="mode-list">
            {sp && (
              <button className={own ? "" : "on"} onClick={() => onLight({ scene_id: null })} title="Show the house's scene and follow its mode">
                <Icon name="live" size={15} /> Follow the house
              </button>
            )}
            <button className={light.mode || !own ? "" : "on"} onClick={() => onLight({ mode: null })}>
              <Icon name="identify" size={15} /> By hand
            </button>
            {modes.map((m) => {
              const status = modeStatus(light, m.id);
              return (
                <button
                  key={m.id}
                  className={status === "running" ? "on" : (status ?? "")}
                  onClick={() => onLight({ mode: m.id })}
                  title={status === "paused" ? `Paused by a scene picked by hand. Click to resume ${m.name}.` : undefined}
                >
                  <Icon name="modes" size={15} /> {m.name}
                  {status && <span className="grow" />}
                  {status && <span className={`small ${status === "paused" ? "warn" : "muted"}`}>{status}</span>}
                </button>
              );
            })}
          </div>
          {modes.length === 0 && (
            <div className="small muted" style={{ marginTop: 6 }}>
              Make modes in the Modes tab.
            </div>
          )}
        </div>

        <div className="live-card">
          <div className="section-title">Scenes</div>
          {scenes.length === 0 && <div className="small muted">No saved scenes yet. Make them in the Scenes tab.</div>}
          <div className="scene-grid">
            {scenes.map((s) => (
              <button key={s.id} className={`scene-card ${light.scene_id === s.id ? "on" : ""}`} onClick={() => onLight({ scene_id: s.id, on: true })}>
                <span className="thumb" style={{ background: sceneThumb(s) }} />
                <span className="name">{s.name}</span>
              </button>
            ))}
          </div>
          {light.mode && scenes.length > 0 && (
            <div className="small muted" style={{ marginTop: 8 }}>
              Picking a scene pauses the mode for a while.
            </div>
          )}
        </div>

        {health && (
          <div className="health-mini" style={{ padding: "0 4px" }}>
            <span>
              <Dot ok={health.fps >= health.fps_target * 0.95} /> {health.fps.toFixed(0)} fps
            </span>
            <span>
              <Dot ok={health.nodes.every((n) => n.online)} /> {health.nodes.filter((n) => n.online).length}/{health.nodes.length} nodes
            </span>
            <span>{health.nodes.reduce((a, n) => a + n.amps, 0).toFixed(1)} A</span>
          </div>
        )}
      </aside>
      <div className="center">
        <SimStage sim={sim} project={project} light={house} signals={signals}>
          <MapCanvas
            help={LIVE_HELP}
            project={project}
            selected={null}
            look="show"
            floorplan={plan}
            contentScene={contentScene}
            nowPlaying
            spaces={{ list: spacesOf(project), current: space, onPick: setSpace }}
            fitBox={sp ? spaceBounds(sp) : null}
          />
        </SimStage>
      </div>
    </div>
  );
}

/** Each space (building or floor): on/off, brightness, and what it shows. Its name picks it. */
function SpacesCard({ project, light, onLight, onPick }: { project: Project; light: LightState; onLight: (p: LightPatch) => void; onPick?: (id: string) => void }) {
  const sceneName = (id: string | null | undefined) => (project.scenes ?? []).find((s) => s.id === id)?.name ?? id ?? "";
  const modeName = (id: string | null | undefined) => (project.modes ?? []).find((m) => m.id === id)?.name ?? id ?? "";
  return (
    <div className="live-card">
      <div className="section-title">Spaces</div>
      {spacesOf(project).map((sp) => {
        const s = spaceLight(light, sp.id);
        const set = (p: LightPatch) => onLight(toSpacePatch(sp.id, p));
        const what = !ownLook(light, sp.id)
          ? "follows the house"
          : [s.scene_id ? sceneName(s.scene_id) : null, s.mode ? `mode ${modeName(s.mode)}${modeStatus(s, s.mode) === "paused" ? " paused" : ""}` : null].filter(Boolean).join(" · ");
        return (
          <div key={sp.id} style={{ marginTop: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <button className={`small ${s.on ? "on" : ""}`} onClick={() => set({ on: !s.on })} title={s.on ? `Turn ${sp.name} off` : `Turn ${sp.name} on`} aria-pressed={s.on}>
                <Icon name="power" size={13} />
              </button>
              <span className="space-swatch" style={{ background: sp.color }} />
              <button className="ghost" style={{ padding: "0 4px", fontWeight: 600 }} onClick={() => onPick?.(sp.id)} title={`Show ${sp.name}: its scene, mode and zones`}>
                {sp.name}
              </button>
              <span className="grow" />
              <span className="small muted">{s.on ? `${Math.round(s.brightness * 100)}%` : "Off"}</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={s.brightness}
              disabled={!s.on}
              onChange={(e) => set({ brightness: Number(e.target.value), on: true, fade: 0.15 })}
              onDoubleClick={() => set({ brightness: 1, on: true, fade: 0.15 })}
              title="Double-click for full brightness"
              aria-label={`${sp.name} brightness`}
              style={{ width: "100%" }}
            />
            <div className="small muted">{what}</div>
          </div>
        );
      })}
    </div>
  );
}

/** Each zone on its own: on/off and brightness, on top of the whole house (also a light in Home Assistant). */
function ZonesCard({ project, light, onLight }: { project: Project; light: LightState; onLight: (p: LightPatch) => void }) {
  const zoneOf = (id: string): ZoneLight => light.zones?.[id] ?? { on: true, brightness: 1 };
  const set = (id: string, z: Partial<ZoneLight>, fade?: number) =>
    onLight({ zones: { ...(light.zones ?? {}), [id]: { ...zoneOf(id), ...z } }, ...(fade !== undefined ? { fade } : {}) });
  return (
    <div className="live-card">
      <div className="section-title">Zones</div>
      {(project.zones ?? []).map((zone) => {
        const z = zoneOf(zone.id);
        return (
          <div key={zone.id} className="row" style={{ gap: 8, marginTop: 6 }}>
            <button
              className={`small ${z.on ? "on" : ""}`}
              onClick={() => set(zone.id, { on: !z.on })}
              title={z.on ? `Turn ${zone.name} off` : `Turn ${zone.name} on`}
              aria-pressed={z.on}
            >
              <Icon name="power" size={13} />
            </button>
            <span className="zone-dot" style={{ background: zone.color }} />
            <span style={{ minWidth: 80 }}>{zone.name}</span>
            <input
              type="range"
              className="grow"
              min={0}
              max={1}
              step={0.01}
              value={z.brightness}
              disabled={!z.on}
              onChange={(e) => set(zone.id, { brightness: Number(e.target.value), on: true }, 0.15)}
              onDoubleClick={() => set(zone.id, { brightness: 1, on: true }, 0.15)}
              title="Double-click for full brightness"
              aria-label={`${zone.name} brightness`}
            />
            <span className="small muted" style={{ width: 34, textAlign: "right" }}>
              {z.on ? `${Math.round(z.brightness * 100)}%` : "Off"}
            </span>
          </div>
        );
      })}
    </div>
  );
}
