import { LOOKS } from "./create/looks";
import { MapCanvas } from "./map/MapCanvas";
import { useContent, type PreviewMap } from "./preview";
import { RunningCard } from "./schedule/ScheduleWorkspace";
import type { Health, LightState, Project, ScheduleStatus } from "./types";
import { Dot, Slider } from "./ui";

interface Props {
  project: Project;
  light: LightState;
  onLight: (patch: Partial<LightState> & { resume?: boolean }) => void;
  preview: PreviewMap | null;
  health: Health | null;
  schedule: ScheduleStatus | null;
}

/** Everyday control: on/off, brightness, mode and scenes. Applies at once, like a wall switch. */
export function LiveWorkspace({ project, light, onLight, preview, health, schedule }: Props) {
  const content = useContent(null, true);
  const scenes = project.scenes ?? [];
  const modes = project.modes ?? [];
  return (
    <div className="workspace">
      <aside className="side" style={{ width: 320, overflow: "auto" }}>
        <div className="section">
          <button className={light.on ? "primary" : ""} style={{ width: "100%", padding: 14, fontSize: 16 }} onClick={() => onLight({ on: !light.on })}>
            {light.on ? "Lights on" : "Lights off"}
          </button>
        </div>
        <div className="section">
          <h3>Brightness</h3>
          <Slider value={light.brightness} onChange={(v) => onLight({ brightness: v })} format={(v) => `${Math.round(v * 100)}%`} />
        </div>
        <div className="section">
          <RunningCard light={light} schedule={schedule} project={project} onLight={onLight} />
        </div>
        <div className="section">
          <h3>Mode</h3>
          <select value={light.mode ?? ""} onChange={(e) => onLight({ mode: e.target.value || null })} style={{ width: "100%" }}>
            <option value="">No mode (by hand)</option>
            {modes.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          {modes.length === 0 && <div className="small muted" style={{ marginTop: 6 }}>Make modes in the Modes tab.</div>}
        </div>
        <div className="section">
          <h3>Scenes</h3>
          {scenes.length === 0 && <div className="small muted">No saved scenes yet. Make them in the Scenes tab.</div>}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {scenes.map((s) => (
              <button key={s.id} className={light.scene_id === s.id ? "on" : ""} onClick={() => onLight({ scene_id: s.id, on: true })}>
                {s.name}
              </button>
            ))}
          </div>
          {light.mode && scenes.length > 0 && <div className="small muted" style={{ marginTop: 6 }}>Picking a scene pauses the mode for a while.</div>}
        </div>
        <details className="section">
          <summary className="small muted" style={{ cursor: "pointer" }}>
            Quick looks (not saved)
          </summary>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 8 }}>
            {LOOKS.map((l) => (
              <button key={l.name} onClick={() => onLight({ scene: l.scene, on: true })}>
                {l.name}
              </button>
            ))}
          </div>
        </details>
        {health && (
          <div className="section small">
            <div className="row">
              <Dot ok={health.fps >= health.fps_target * 0.95} /> {health.fps.toFixed(0)} fps
            </div>
            <div className="row">
              <Dot ok={health.nodes.every((n) => n.online)} /> {health.nodes.filter((n) => n.online).length}/{health.nodes.length} nodes online
            </div>
          </div>
        )}
      </aside>
      <div className="center">
        <MapCanvas project={project} preview={preview} selected={null} content={content} contentAlpha={0.35} />
      </div>
    </div>
  );
}
