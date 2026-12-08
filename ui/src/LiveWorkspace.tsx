import { GENERATORS } from "./create/generators";
import { MapCanvas } from "./map/MapCanvas";
import { useContent, type PreviewMap } from "./preview";
import type { Health, LightState, Project, Scene } from "./types";
import { Dot, Slider } from "./ui";

interface Props {
  project: Project;
  light: LightState;
  onLight: (patch: Partial<LightState>) => void;
  preview: PreviewMap | null;
  health: Health | null;
}

const gen = (k: string) => GENERATORS.find((g) => g.kind === k)!.make();
const LOOKS: { name: string; scene: Scene }[] = [
  { name: "Warm white", scene: { layers: [layer("Warm white", { kind: "kelvin", kelvin: 2700 })] } },
  { name: "Daylight", scene: { layers: [layer("Daylight", { kind: "kelvin", kelvin: 5000 })] } },
  { name: "Candle", scene: { layers: [layer("Candle", { kind: "kelvin", kelvin: 1900 }), { ...layer("Flicker", gen("noise")), blend: "multiply", opacity: 0.35 }] } },
  { name: "Clouds", scene: { layers: [layer("Clouds", gen("noise"))] } },
  { name: "Fire", scene: { layers: [layer("Fire", gen("fire"))] } },
  { name: "Rainbow", scene: { layers: [layer("Rainbow", gen("rainbow"))] } },
  { name: "Sunset", scene: { layers: [layer("Sunset", { kind: "gradient", stops: [{ pos: 0, color: [1, 0.1, 0.01] }, { pos: 0.5, color: [1, 0.35, 0.02] }, { pos: 1, color: [0.25, 0.02, 0.3] }], angle: 90, speed: 0, space: "stage" })] } },
];

function layer(name: string, generator: Scene["layers"][number]["generator"]) {
  return { id: name.toLowerCase().replace(/\s+/g, "-"), name, enabled: true, generator, blend: "normal" as const, opacity: 1 };
}

/** Everyday control: on/off, brightness and one-tap looks. Applies at once, like a wall switch. */
export function LiveWorkspace({ project, light, onLight, preview, health }: Props) {
  const content = useContent(null, true);
  return (
    <div className="workspace">
      <aside className="side" style={{ width: 320 }}>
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
          <h3>Looks</h3>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {LOOKS.map((l) => (
              <button key={l.name} onClick={() => onLight({ scene: l.scene, on: true })}>
                {l.name}
              </button>
            ))}
          </div>
          <div className="small muted" style={{ marginTop: 8 }}>
            A look replaces the current layers. Build your own in Create.
          </div>
        </div>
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
