import { swatch } from "./create/GeneratorEditor";
import { Icon } from "./icons";
import { MapCanvas } from "./map/MapCanvas";
import type { PreviewMap } from "./preview";
import { RunningCard } from "./schedule/ScheduleWorkspace";
import type { Health, LightState, Project, SavedScene, ScheduleStatus } from "./types";
import { Dot } from "./ui";

interface Props {
  project: Project;
  light: LightState;
  onLight: (patch: Partial<LightState> & { resume?: boolean }) => void;
  preview: PreviewMap | null;
  health: Health | null;
  schedule: ScheduleStatus | null;
}

/** A scene as a strip of its colours: its enabled layers' swatches, top layer first. */
function sceneThumb(s: SavedScene): string {
  const layers = s.layers.filter((l) => l.enabled);
  if (layers.length === 0) return "#15171b";
  const top = layers[layers.length - 1];
  return swatch(top.generator);
}

/** Everyday control: on/off, brightness, mode and scenes. Applies at once, like a wall switch. */
export function LiveWorkspace({ project, light, onLight, preview, health, schedule }: Props) {
  const scenes = project.scenes ?? [];
  const modes = project.modes ?? [];
  const pct = Math.round(light.brightness * 100);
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
              <div className="small muted">{light.on ? "Lights on" : "Lights off"}</div>
              <div className="big-value">{light.on ? `${pct}%` : "Off"}</div>
            </div>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={light.brightness}
            onChange={(e) => onLight({ brightness: Number(e.target.value), on: true })}
            style={{ width: "100%", marginTop: 14 }}
            aria-label="Brightness"
          />
        </div>

        <RunningCard light={light} schedule={schedule} project={project} onLight={onLight} />

        <div className="live-card">
          <div className="section-title">Mode</div>
          <div className="mode-list">
            <button className={light.mode ? "" : "on"} onClick={() => onLight({ mode: null })}>
              <Icon name="identify" size={15} /> By hand
            </button>
            {modes.map((m) => (
              <button key={m.id} className={light.mode === m.id ? "on" : ""} onClick={() => onLight({ mode: m.id })}>
                <Icon name="modes" size={15} /> {m.name}
                {light.mode === m.id && <span className="grow" />}
                {light.mode === m.id && <span className="small muted">running</span>}
              </button>
            ))}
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
        <MapCanvas project={project} preview={preview} selected={null} look="show" />
      </div>
    </div>
  );
}
