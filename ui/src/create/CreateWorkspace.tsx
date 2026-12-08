import { useState, type ReactNode } from "react";
import { addScene, modesUsing, removeScene, updateScene } from "../library";
import { MapCanvas } from "../map/MapCanvas";
import { useContent, type PreviewMap } from "../preview";
import { areaAround, stageArea } from "../transform";
import type { Area, Blend, Generator, Layer, LightState, Project, Rgb, Scene, Space } from "../types";
import { ColorInput, NumberInput, Slider, rgbCss } from "../ui";
import { GENERATORS, labelOf } from "./generators";
import { LOOKS } from "./looks";

type SetProject = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

interface Props {
  project: Project;
  setProject: SetProject;
  /** Scene open for editing. */
  editing: string | null;
  setEditing: (id: string | null) => void;
  light: LightState;
  savedProject: Project;
  onLight: (patch: Partial<LightState>) => void;
  preview: PreviewMap | null;
  live: boolean;
  onGoLive: () => void;
}

/** The scene library: pick a scene to edit, make new ones, show one on the lights. */
export function CreateWorkspace(props: Props) {
  const { project, setProject, editing, setEditing, light, savedProject, onLight } = props;
  const scenes = project.scenes ?? [];
  const cur = scenes.find((s) => s.id === editing) ?? null;
  const [menu, setMenu] = useState(false);

  const create = (name: string, scene: Scene) => {
    const r = addScene(project, name, scene);
    setProject(r.project);
    setEditing(r.id);
    setMenu(false);
  };
  const usedBy = cur ? modesUsing(project, cur.id) : [];
  const savedHasIt = cur ? (savedProject.scenes ?? []).some((s) => s.id === cur.id) : false;
  const onLights = cur !== null && light.scene_id === cur.id;

  const header = (
    <div className="section">
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>
          Scene
        </h3>
        <button className="primary" onClick={() => setMenu(!menu)}>
          {menu ? "Close" : "+ Scene"}
        </button>
      </div>
      {menu && (
        <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
          <button style={{ textAlign: "left" }} onClick={() => create("Scene", { layers: [] })}>
            <b>Empty</b> <span className="small muted">start from nothing</span>
          </button>
          <button style={{ textAlign: "left" }} onClick={() => create("Current look", (savedProject.scenes ?? []).find((s) => s.id === light.scene_id) ?? light.scene)}>
            <b>What the lights show now</b> <span className="small muted">copy it</span>
          </button>
          {LOOKS.map((l) => (
            <button key={l.name} style={{ textAlign: "left" }} onClick={() => create(l.name, l.scene)}>
              {l.name}
            </button>
          ))}
        </div>
      )}
      {scenes.length > 0 && (
        <div className="scene-list">
          {scenes.map((s) => (
            <button key={s.id} className={`scene-chip ${s.id === cur?.id ? "sel" : ""}`} onClick={() => setEditing(s.id)} title={light.scene_id === s.id ? "On the lights now" : undefined}>
              {light.scene_id === s.id && <span className="dot ok" />}
              {s.name}
            </button>
          ))}
        </div>
      )}
      {cur && (
        <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
          <input value={cur.name} onChange={(e) => setProject((p) => updateScene(p, cur.id, (s) => ({ ...s, name: e.target.value })), `scene-name-${cur.id}`)} style={{ fontWeight: 600 }} />
          <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
            <button
              className={onLights ? "ghost small" : "small"}
              disabled={onLights || (!savedHasIt && !props.live)}
              title={!savedHasIt && !props.live ? "Save first (or turn on Live)" : "Show this scene on the lights now"}
              onClick={() => onLight({ scene_id: cur.id })}
            >
              {onLights ? "On the lights" : "▶ Show on lights"}
            </button>
            <button className="ghost small" onClick={() => create(`${cur.name} copy`, cur)}>
              Duplicate
            </button>
            <button
              className="ghost small danger"
              disabled={usedBy.length > 0}
              title={usedBy.length ? `Used by ${usedBy.map((m) => m.name).join(", ")}` : "Delete this scene"}
              onClick={() => {
                setProject((p) => removeScene(p, cur.id));
                setEditing(scenes.find((s) => s.id !== cur.id)?.id ?? null);
              }}
            >
              Delete
            </button>
          </div>
          {usedBy.length > 0 && <div className="small muted">Used by mode {usedBy.map((m) => m.name).join(", ")}.</div>}
        </div>
      )}
    </div>
  );

  if (!cur) {
    return (
      <div className="workspace">
        <aside className="side" style={{ width: 340 }}>
          {header}
          <div className="empty" style={{ padding: 16 }}>
            {scenes.length === 0 ? "No saved scenes yet. Make one with + Scene, for example from what the lights show now." : "Pick a scene above to edit it."}
          </div>
        </aside>
        <div className="center">
          <MapCanvas project={project} preview={props.preview} selected={null} />
        </div>
      </div>
    );
  }
  return (
    <SceneEditor
      key={cur.id}
      header={header}
      project={project}
      scene={cur}
      setScene={(f, key) => setProject((p) => updateScene(p, cur.id, (s) => ({ ...s, ...(typeof f === "function" ? f(s) : f) })), key)}
      preview={props.preview}
      live={props.live}
      onGoLive={props.onGoLive}
    />
  );
}

interface EditorProps {
  header: ReactNode;
  project: Project;
  scene: Scene;
  setScene: (s: Scene | ((s: Scene) => Scene), mergeKey?: string) => void;
  preview: PreviewMap | null;
  live: boolean;
  onGoLive: () => void;
}

const BLENDS: Blend[] = ["normal", "add", "screen", "multiply", "max"];

/** Layer stack: generators blended on top of each other. Top of the list is drawn last. */
function SceneEditor({ header, project, scene, setScene, preview, live, onGoLive }: EditorProps) {
  const [open, setOpen] = useState<string | null>(scene.layers[scene.layers.length - 1]?.id ?? null);
  const [adding, setAdding] = useState(false);
  // Shown top-down like an image editor: last layer on top.
  const shown = [...scene.layers].reverse();
  const content = useContent(scene, true);

  const update = (id: string, c: Partial<Layer>, key?: string) =>
    setScene((s) => ({ layers: s.layers.map((l) => (l.id === id ? { ...l, ...c } : l)) }), key);
  const setGen = (id: string, g: Generator, key: string) => update(id, { generator: g }, key);
  const move = (id: string, dir: 1 | -1) =>
    setScene((s) => {
      const i = s.layers.findIndex((l) => l.id === id);
      const j = i + dir;
      if (j < 0 || j >= s.layers.length) return s;
      const layers = [...s.layers];
      [layers[i], layers[j]] = [layers[j], layers[i]];
      return { layers };
    });
  const add = (g: (typeof GENERATORS)[number]) => {
    let n = 1;
    while (scene.layers.some((l) => l.id === `layer${n}`)) n++;
    const layer: Layer = { id: `layer${n}`, name: g.label, enabled: true, generator: g.make(), blend: "normal", opacity: 1 };
    setScene((s) => ({ layers: [...s.layers, layer] }));
    setOpen(layer.id);
    setAdding(false);
  };

  return (
    <div className="workspace">
      <aside className="side" style={{ width: 340 }}>
        {header}
        <div className="section">
          <div className="row">
            <h3 className="grow" style={{ margin: 0 }}>
              Layers
            </h3>
            <button className="primary" onClick={() => setAdding(!adding)}>
              {adding ? "Close" : "+ Layer"}
            </button>
          </div>
          {adding && (
            <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
              {GENERATORS.map((g) => (
                <button key={g.kind} style={{ textAlign: "left" }} onClick={() => add(g)}>
                  <b>{g.label}</b> <span className="small muted">{g.help}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div style={{ padding: 12 }}>
          {shown.length === 0 && <div className="empty">No layers: the lights are dark. Add one with + Layer.</div>}
          {shown.map((l) => (
            <div key={l.id} className={`layer ${open === l.id ? "sel" : ""}`}>
              <div className="layer-head" onClick={() => setOpen(open === l.id ? null : l.id)}>
                <input type="checkbox" checked={l.enabled} onClick={(e) => e.stopPropagation()} onChange={(e) => update(l.id, { enabled: e.target.checked })} title="Show" />
                <span className="swatch" style={{ background: swatch(l.generator) }} />
                <span className="grow" style={{ opacity: l.enabled ? 1 : 0.5 }}>
                  {l.name}
                </span>
                <span className="small muted">{l.blend !== "normal" ? l.blend : ""} {Math.round(l.opacity * 100)}%</span>
                <button className="ghost small" title="Move up" onClick={(e) => (e.stopPropagation(), move(l.id, 1))}>
                  ▲
                </button>
                <button className="ghost small" title="Move down" onClick={(e) => (e.stopPropagation(), move(l.id, -1))}>
                  ▼
                </button>
              </div>
              {open === l.id && (
                <div className="layer-body">
                  <div className="grid2" style={{ marginBottom: 8 }}>
                    <label>Name</label>
                    <input value={l.name} onChange={(e) => update(l.id, { name: e.target.value }, `name-${l.id}`)} />
                    <label>Blend</label>
                    <select value={l.blend} onChange={(e) => update(l.id, { blend: e.target.value as Blend })}>
                      {BLENDS.map((b) => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                    <label>Opacity</label>
                    <Slider value={l.opacity} onChange={(v) => update(l.id, { opacity: v }, `op-${l.id}`)} format={(v) => `${Math.round(v * 100)}%`} />
                  </div>
                  <AreaEditor layer={l} project={project} onChange={(a, key) => update(l.id, { area: a }, key ? `${key}-${l.id}` : undefined)} />
                  <GeneratorEditor g={l.generator} onChange={(g, key) => setGen(l.id, g, `${key}-${l.id}`)} />
                  <div className="row" style={{ marginTop: 8 }}>
                    <span className="small muted grow">{labelOf(l.generator.kind)}</span>
                    <button className="danger small" onClick={() => setScene((s) => ({ layers: s.layers.filter((x) => x.id !== l.id) }))}>
                      Delete layer
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </aside>
      <div className="center">
        {!live && (
          <div className="banner warn">
            The picture shows this scene; the LEDs show what the lights show now. Edits reach the lights when you Save, or at once with Live on.
            <button onClick={onGoLive}>Turn on Live</button>
          </div>
        )}
        <MapCanvas
          project={project}
          preview={preview}
          selected={null}
          content={content}
          contentAlpha={0.9}
          layerEdit={{
            layers: scene.layers.filter((l) => l.enabled),
            selected: open,
            onSelect: setOpen,
            onArea: (id, area, key) => update(id, { area }, key),
          }}
        />
      </div>
    </div>
  );
}

/** Where the layer's content sits on the stage. */
function AreaEditor({ layer, project, onChange }: { layer: Layer; project: Project; onChange: (a: Area | undefined, key?: string) => void }) {
  const a = layer.area;
  const [fitTo, setFitTo] = useState("");
  const fit = (ids: string[]) => {
    const fs = project.fixtures.filter((f) => ids.includes(f.id));
    const r = areaAround(fs);
    if (r) onChange(r);
  };
  const num = (k: keyof Area, label: string) => (
    <>
      <label>{label}</label>
      <NumberInput value={a ? a[k] : 0} step={k === "rotation" ? 1 : 5} width={72} onChange={(v) => a && onChange({ ...a, [k]: v }, `area-${k}`)} />
    </>
  );
  return (
    <div style={{ marginBottom: 8 }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
        <span className="small muted">Covers</span>
        <button className={`small ${a ? "ghost" : "primary"}`} onClick={() => onChange(undefined)} title="The content fills the whole stage">
          Whole stage
        </button>
        <button className="ghost small" onClick={() => fit(project.fixtures.map((f) => f.id))} title="Fit the content around all fixtures">
          All fixtures
        </button>
        <select
          value={fitTo}
          onChange={(e) => {
            setFitTo("");
            if (e.target.value) fit([e.target.value]);
          }}
          title="Fit the content around one fixture"
        >
          <option value="">Fit to fixture…</option>
          {project.fixtures.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        {!a && (
          <button className="ghost small" onClick={() => onChange(stageArea(project))} title="Place the content as a box you can move, resize and rotate">
            Custom box
          </button>
        )}
      </div>
      {a && (
        <div className="grid2" style={{ marginTop: 6 }}>
          {num("x", "Centre X (cm)")}
          {num("y", "Centre Y (cm)")}
          {num("w", "Width (cm)")}
          {num("h", "Height (cm)")}
          {num("rotation", "Rotation (°)")}
        </div>
      )}
      <div className="small muted" style={{ marginTop: 4 }}>
        Or drag the box on the map: corners resize, the round handle rotates.
      </div>
    </div>
  );
}

export function swatch(g: Generator): string {
  switch (g.kind) {
    case "solid":
    case "chase":
    case "sparkle":
    case "breathe":
      return rgbCss(g.color);
    case "kelvin":
      return g.kelvin < 3500 ? "#ffb46b" : g.kelvin < 5000 ? "#ffd9b0" : "#f4f6ff";
    case "gradient":
      return `linear-gradient(90deg, ${g.stops.map((s) => rgbCss(s.color)).join(", ")})`;
    case "rainbow":
      return "linear-gradient(90deg, red, yellow, lime, cyan, blue, magenta)";
    case "noise":
      return `linear-gradient(135deg, ${rgbCss(g.color_a)}, ${rgbCss(g.color_b)})`;
    case "fire":
      return "linear-gradient(0deg, #400, #f50, #fd3)";
  }
}

function GeneratorEditor({ g, onChange }: { g: Generator; onChange: (g: Generator, key: string) => void }) {
  const row = (label: string, el: React.ReactNode) => (
    <>
      <label>{label}</label>
      {el}
    </>
  );
  const color = (label: string, v: Rgb, set: (c: Rgb) => void) => row(label, <ColorInput value={v} onChange={set} />);
  const speed = (v: number, set: (n: number) => void, max = 1) => row("Speed", <Slider value={v} min={-max} max={max} step={0.01} onChange={set} />);
  const space = (v: Space, set: (s: Space) => void) =>
    row(
      "Runs",
      <select value={v} onChange={(e) => set(e.target.value as Space)}>
        <option value="stage">across the room</option>
        <option value="strip">along each fixture</option>
      </select>,
    );
  let body: React.ReactNode;
  switch (g.kind) {
    case "solid":
      body = color("Colour", g.color, (c) => onChange({ ...g, color: c }, "c"));
      break;
    case "kelvin":
      body = row("Temperature", <Slider value={g.kelvin} min={1800} max={6500} step={50} onChange={(v) => onChange({ ...g, kelvin: v }, "k")} format={(v) => `${v} K`} />);
      break;
    case "gradient":
      body = (
        <>
          {g.stops.map((s, i) => (
            <div key={i} style={{ display: "contents" }}>
              {row(
                i === 0 ? "From" : i === g.stops.length - 1 ? "To" : `Stop ${i}`,
                <div className="row">
                  <ColorInput value={s.color} onChange={(c) => onChange({ ...g, stops: g.stops.map((x, j) => (j === i ? { ...x, color: c } : x)) }, `s${i}`)} />
                  {g.stops.length > 2 && (
                    <button className="ghost small" onClick={() => onChange({ ...g, stops: g.stops.filter((_, j) => j !== i) }, "rm")}>
                      ✕
                    </button>
                  )}
                </div>,
              )}
            </div>
          ))}
          {row(
            "",
            <button
              className="small"
              onClick={() => {
                const stops = [...g.stops, { pos: 1, color: [1, 1, 1] as Rgb }].map((s, i, a) => ({ ...s, pos: i / (a.length - 1) }));
                onChange({ ...g, stops }, "add");
              }}
            >
              + Colour
            </button>,
          )}
          {space(g.space, (v) => onChange({ ...g, space: v }, "sp"))}
          {g.space === "stage" && row("Direction", <Slider value={g.angle} min={0} max={360} step={5} onChange={(v) => onChange({ ...g, angle: v }, "a")} format={(v) => `${v}°`} />)}
          {speed(g.speed, (v) => onChange({ ...g, speed: v }, "v"))}
        </>
      );
      break;
    case "rainbow":
      body = (
        <>
          {space(g.space, (v) => onChange({ ...g, space: v }, "sp"))}
          {g.space === "stage" && row("Direction", <Slider value={g.angle} min={0} max={360} step={5} onChange={(v) => onChange({ ...g, angle: v }, "a")} format={(v) => `${v}°`} />)}
          {row("Repeats", <Slider value={g.scale} min={0.1} max={5} onChange={(v) => onChange({ ...g, scale: v }, "s")} />)}
          {speed(g.speed, (v) => onChange({ ...g, speed: v }, "v"))}
        </>
      );
      break;
    case "noise":
      body = (
        <>
          {color("Colour A", g.color_a, (c) => onChange({ ...g, color_a: c }, "a"))}
          {color("Colour B", g.color_b, (c) => onChange({ ...g, color_b: c }, "b"))}
          {row("Cloud size", <Slider value={g.scale} min={0.1} max={5} onChange={(v) => onChange({ ...g, scale: v }, "s")} format={(v) => (v < 1 ? "large" : v < 2.5 ? "medium" : "small")} />)}
          {speed(g.speed, (v) => onChange({ ...g, speed: v }, "v"))}
        </>
      );
      break;
    case "chase":
      body = (
        <>
          {color("Colour", g.color, (c) => onChange({ ...g, color: c }, "c"))}
          {row("Segments", <NumberInput value={g.count} min={1} max={20} onChange={(v) => onChange({ ...g, count: Math.round(v) }, "n")} />)}
          {row("Length", <Slider value={g.width} min={0.01} max={1} onChange={(v) => onChange({ ...g, width: v }, "w")} />)}
          {speed(g.speed, (v) => onChange({ ...g, speed: v }, "v"), 2)}
        </>
      );
      break;
    case "sparkle":
      body = (
        <>
          {color("Colour", g.color, (c) => onChange({ ...g, color: c }, "c"))}
          {row("Density", <Slider value={g.density} min={0} max={0.5} onChange={(v) => onChange({ ...g, density: v }, "d")} format={(v) => `${Math.round(v * 100)}%`} />)}
          {row("Rate", <Slider value={g.speed} min={0.1} max={5} onChange={(v) => onChange({ ...g, speed: v }, "v")} format={(v) => `${v.toFixed(1)}/s`} />)}
        </>
      );
      break;
    case "fire":
      body = (
        <>
          {row("Height", <Slider value={g.intensity} min={0} max={1} onChange={(v) => onChange({ ...g, intensity: v }, "i")} />)}
          {speed(g.speed, (v) => onChange({ ...g, speed: v }, "v"), 3)}
        </>
      );
      break;
    case "breathe":
      body = (
        <>
          {color("Colour", g.color, (c) => onChange({ ...g, color: c }, "c"))}
          {row("Period", <Slider value={g.period} min={1} max={30} step={0.5} onChange={(v) => onChange({ ...g, period: v }, "p")} format={(v) => `${v} s`} />)}
          {row("Lowest", <Slider value={g.min} min={0} max={1} onChange={(v) => onChange({ ...g, min: v }, "m")} format={(v) => `${Math.round(v * 100)}%`} />)}
        </>
      );
      break;
  }
  return <div className="grid2">{body}</div>;
}
