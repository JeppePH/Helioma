import { useState, type ReactNode } from "react";
import { addScene, modesUsing, removeScene, updateScene } from "../library";
import { MapCanvas } from "../map/MapCanvas";
import { usePlanUnderlay } from "../map/Plan";
import { areaAround, stageArea } from "../transform";
import { fixturesIn, spaceBounds, spaceById, spacesOf, zonesIn } from "../spaces";
import type { Area, Blend, Generator, Layer, LightState, Project, Scene, SignalsView } from "../types";
import { NumberInput, Slider } from "../ui";
import { Icon } from "../icons";
import { signalLabel, signalNames, windFromForPlan, wrapOf } from "../signals";
import { LayerLinksProvider, orphanFollows, ParamRow } from "./SignalLink";
import { GeneratorEditor, swatch } from "./GeneratorEditor";
import { GENERATORS, labelOf, PRESETS } from "./generators";
import { LOOKS } from "./looks";
import { SimStage } from "../sim/SimulateBar";
import type { Simulation } from "../sim/useSimulation";
import { SCENES_HELP } from "../pageHelp";

type SetProject = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

interface Props {
  project: Project;
  setProject: SetProject;
  /** Scene open for editing. */
  editing: string | null;
  setEditing: (id: string | null) => void;
  light: LightState;
  savedProject: Project;
  /** The scene the lights show, for the content picture under the LEDs (the same on every tab). */
  lightsScene?: Scene;
  onLight: (patch: Partial<LightState>) => void;
  signals: SignalsView | null;
  sim: Simulation;
  /** The picked space: the scene goes on its lights and is drawn in its box. Null: the house. */
  space?: string | null;
}

/** The scene library: pick a scene to edit, make new ones, show one on the lights. */
export function CreateWorkspace(props: Props) {
  const { project, setProject, editing, setEditing, light, savedProject, onLight } = props;
  // The canvas with the day simulator: the scene open here, through the day and the weather.
  const stage = (canvas: ReactNode) => (
    <SimStage sim={props.sim} project={savedProject} light={light} signals={props.signals} noMode>
      {canvas}
    </SimStage>
  );
  const scenes = project.scenes ?? [];
  const cur = scenes.find((s) => s.id === editing) ?? null;
  const [menu, setMenu] = useState(false);
  // The map shows the saved layout: what the lights run.
  const plan = usePlanUnderlay(savedProject);

  const create = (name: string, scene: Scene) => {
    const r = addScene(project, name, scene);
    setProject(r.project);
    setEditing(r.id);
    setMenu(false);
  };
  const usedBy = cur ? modesUsing(project, cur.id) : [];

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
          <button
            style={{ textAlign: "left" }}
            onClick={() => create("Current look", (savedProject.scenes ?? []).find((s) => s.id === light.scene_id) ?? light.scene)}
          >
            <b>What the lights show now</b> <span className="small muted">copy it</span>
          </button>
          <div className="small muted" style={{ marginTop: 6 }}>
            Or start from a premade scene
          </div>
          {LOOKS.map((l) => (
            <button
              key={l.name}
              style={{ display: "block", textAlign: "left", lineHeight: 1.35 }}
              onClick={() => create(l.name, l.scene)}
            >
              <div>
                <b>{l.name}</b>{" "}
                <span className="small muted">· {l.kind === "layered" ? `${l.scene.layers.length} layers with signals` : "simple"}</span>
              </div>
              <div className="small muted">{l.about}</div>
            </button>
          ))}
        </div>
      )}
      {scenes.length > 0 && (
        <div className="scene-list">
          {scenes.map((s) => (
            <button
              key={s.id}
              className={`scene-chip ${s.id === cur?.id ? "sel" : ""}`}
              onClick={() => setEditing(s.id)}
              title={light.scene_id === s.id ? "On the lights now" : undefined}
            >
              {light.scene_id === s.id && <span className="dot ok" />}
              {s.name}
            </button>
          ))}
        </div>
      )}
      {cur && (
        <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
          <input
            value={cur.name}
            onChange={(e) =>
              setProject(
                (p) =>
                  updateScene(p, cur.id, (s) => ({
                    ...s,
                    name: e.target.value,
                  })),
                `scene-name-${cur.id}`,
              )
            }
            style={{ fontWeight: 600 }}
          />
          <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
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
          {stage(
            <MapCanvas
              help={SCENES_HELP}
              project={savedProject}
              selected={null}
              look="show"
              floorplan={plan}
              contentScene={props.lightsScene}
              spaces={{ list: spacesOf(savedProject), current: props.space ?? null }}
              fitBox={boxOf(savedProject, props.space)}
            />,
          )}
        </div>
      </div>
    );
  }
  return (
    <SceneEditor
      key={cur.id}
      header={header}
      project={project}
      mapProject={savedProject}
      lightsScene={props.lightsScene}
      scene={cur}
      setScene={(f, key) =>
        setProject(
          (p) =>
            updateScene(p, cur.id, (s) => ({
              ...s,
              ...(typeof f === "function" ? f(s) : f),
            })),
          key,
        )
      }
      signals={props.signals}
      stage={stage}
      space={props.space ?? null}
    />
  );
}

/** The picked space's box for Fit, or null. */
function boxOf(p: Project, space: string | null | undefined): [number, number, number, number] | null {
  const sp = spaceById(p, space);
  return sp ? spaceBounds(sp) : null;
}

interface EditorProps {
  header: ReactNode;
  project: Project;
  /** The saved project (what the lights run), drawn on the map. */
  mapProject: Project;
  lightsScene?: Scene;
  scene: Scene;
  setScene: (s: Scene | ((s: Scene) => Scene), mergeKey?: string) => void;
  signals: SignalsView | null;
  stage: (canvas: ReactNode) => ReactNode;
  /** The picked space: layer boxes are in its own coordinates (its top-left corner is 0, 0). */
  space: string | null;
}

const BLENDS: Blend[] = ["normal", "add", "screen", "multiply", "max"];

/** Layer stack: generators blended on top of each other. Top of the list is drawn last. */
function SceneEditor({ header, project, mapProject, lightsScene, scene, setScene, signals, stage, space }: EditorProps) {
  // In a space, the scene is drawn inside its box: layer boxes are kept relative to the box's
  // corner, and "whole stage" means the whole space.
  const sp = spaceById(mapProject, space);
  const [ox, oy] = sp ? [sp.x, sp.y] : [0, 0];
  const areaProject: Project = sp
    ? {
        ...project,
        stage: { width: sp.w, height: sp.h },
        fixtures: fixturesIn(project, sp.id).map((f) => ({ ...f, points: f.points.map(([x, y]) => [x - ox, y - oy] as [number, number]) })),
        zones: zonesIn(project, sp.id),
      }
    : project;
  const north = sp?.north ?? project.north;
  const [open, setOpen] = useState<string | null>(scene.layers[scene.layers.length - 1]?.id ?? null);
  const [adding, setAdding] = useState(false);
  // Shown top-down like an image editor: last layer on top.
  const shown = [...scene.layers].reverse();
  const plan = usePlanUnderlay(mapProject);

  const update = (id: string, c: Partial<Layer>, key?: string) =>
    setScene(
      (s) => ({
        layers: s.layers.map((l) => (l.id === id ? { ...l, ...c } : l)),
      }),
      key,
    );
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
  const add = (label: string, generator: Generator) => {
    let n = 1;
    while (scene.layers.some((l) => l.id === `layer${n}`)) n++;
    const layer: Layer = {
      id: `layer${n}`,
      name: label,
      enabled: true,
      generator,
      blend: "normal",
      opacity: 1,
    };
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
            <div className="preset-menu">
              {GENERATORS.map((g) => {
                const group = g.kind === "kelvin" ? "White" : g.kind === "solid" ? "Solid" : labelOf(g.kind);
                return (
                  <div key={g.kind}>
                    <div className="small" style={{ marginTop: 6 }}>
                      <b>{g.label}</b> <span className="muted">{g.help}</span>
                    </div>
                    <div className="row" style={{ flexWrap: "wrap", gap: 4, marginTop: 3 }}>
                      {PRESETS.filter((p) => p.group === group).map((p) => (
                        <button key={p.label} className="small" onClick={() => add(p.label, p.make())}>
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div style={{ padding: 12 }}>
          {shown.length === 0 && <div className="empty">No layers: the lights are dark. Add one with + Layer.</div>}
          {shown.map((l) => (
            <div key={l.id} className={`layer ${open === l.id ? "sel" : ""}`}>
              <div className="layer-head" onClick={() => setOpen(open === l.id ? null : l.id)}>
                <input
                  type="checkbox"
                  checked={l.enabled}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => update(l.id, { enabled: e.target.checked })}
                  title="Show"
                />
                <span className="swatch" style={{ background: swatch(l.generator) }} />
                <span className="grow" style={{ opacity: l.enabled ? 1 : 0.5 }}>
                  {l.name}
                </span>
                {(l.follow?.length ?? 0) > 0 && (
                  <span
                    className="sig-badge"
                    title={`Follows signals: ${(l.follow ?? []).map((f) => `${f.param} ← ${signalLabel(f.signal)}${f.enabled === false ? " (paused)" : ""}`).join(", ")}`}
                  >
                    <Icon name="signal" size={12} />
                    {l.follow!.length}
                  </span>
                )}
                <span className="small muted">
                  {l.blend !== "normal" ? l.blend : ""} {Math.round(l.opacity * 100)}%
                </span>
                <button className="ghost small" title="Move up" onClick={(e) => (e.stopPropagation(), move(l.id, 1))}>
                  ▲
                </button>
                <button className="ghost small" title="Move down" onClick={(e) => (e.stopPropagation(), move(l.id, -1))}>
                  ▼
                </button>
              </div>
              {open === l.id && (
                <div className="layer-body">
                  <LayerLinksProvider
                    layer={l}
                    signals={signals}
                    names={signalNames(signals, (project.sensors ?? []).map((x) => x.id))}
                    onChange={(follow, key) => update(l.id, { follow }, key ? `${key}-${l.id}` : undefined)}
                    onLinked={(param, signal) => {
                      // Drift following the wind (or the sun) reads it as a compass bearing.
                      const g = l.generator;
                      if (param === "drift_angle" && wrapOf(signal) === 360 && g.kind === "noise" && !g.drift_compass) {
                        setGen(l.id, { ...g, drift_compass: true, drift_angle: windFromForPlan(g.drift_angle, project.north) }, `dirmode-${l.id}`);
                      }
                    }}
                  >
                  <div className="grid2" style={{ marginBottom: 8 }}>
                    <label>Name</label>
                    <input value={l.name} onChange={(e) => update(l.id, { name: e.target.value }, `name-${l.id}`)} />
                    <label>Blend</label>
                    <select value={l.blend} onChange={(e) => update(l.id, { blend: e.target.value as Blend })}>
                      {BLENDS.map((b) => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                    <ParamRow label="Opacity" param="opacity">
                      <Slider defaultValue={1} value={l.opacity} onChange={(v) => update(l.id, { opacity: v }, `op-${l.id}`)} format={(v) => `${Math.round(v * 100)}%`} />
                    </ParamRow>
                  </div>
                  <AreaEditor
                    layer={l}
                    project={areaProject}
                    inSpace={!!sp}
                    onChange={(a, key) => update(l.id, { area: a }, key ? `${key}-${l.id}` : undefined)}
                  />
                  <ZoneTargets layer={l} project={areaProject} onChange={(zones) => update(l.id, { zones: zones.length ? zones : undefined })} />
                  <GeneratorEditor g={l.generator} north={north} onChange={(g, key) => setGen(l.id, g, `${key}-${l.id}`)} />
                  </LayerLinksProvider>
                  {orphanFollows(l).map((f) => (
                    <div key={f.param} className="small muted row" style={{ marginTop: 6 }}>
                      <span className="grow">
                        {f.param} followed {signalLabel(f.signal)}, but this kind of layer has no such setting.
                      </span>
                      <button
                        className="ghost small"
                        onClick={() => {
                          const rest = (l.follow ?? []).filter((x) => x !== f);
                          update(l.id, { follow: rest.length ? rest : undefined });
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <div className="row" style={{ marginTop: 8 }}>
                    <span className="small muted grow">{labelOf(l.generator.kind)}</span>
                    <button
                      className="danger small"
                      onClick={() =>
                        setScene((s) => ({
                          layers: s.layers.filter((x) => x.id !== l.id),
                        }))
                      }
                    >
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
        <div className="toolbar">
          <span className="small muted" style={{ padding: "0 8px" }}>
            The scene you open here is on the lights. Edits show at once and save on their own; Ctrl+Z undoes.
          </span>
        </div>
        {stage(
  <MapCanvas
            help={SCENES_HELP}
            project={mapProject}
            selected={null}
            look="show"
            floorplan={plan}
            contentScene={lightsScene}
            spaces={{ list: spacesOf(mapProject), current: space }}
            fitBox={sp ? spaceBounds(sp) : null}
            layerEdit={{
              layers: scene.layers
                .filter((l) => l.enabled)
                .map((l) =>
                  !sp ? l : { ...l, area: l.area ? { ...l.area, x: l.area.x + ox, y: l.area.y + oy } : { x: ox + sp.w / 2, y: oy + sp.h / 2, w: sp.w, h: sp.h, rotation: 0 } },
                ),
              selected: open,
              onSelect: setOpen,
              onArea: (id, area, key) => update(id, { area: { ...area, x: area.x - ox, y: area.y - oy } }, key),
            }}
          />,
        )}
      </div>
    </div>
  );
}

/** Where the layer's content sits on the stage. */
/** Limit a layer to some zones: only their strips show it. */
function ZoneTargets({ layer, project, onChange }: { layer: Layer; project: Project; onChange: (zones: string[]) => void }) {
  const zones = project.zones ?? [];
  if (zones.length === 0) return null;
  const on = layer.zones ?? [];
  return (
    <div className="row" style={{ flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
      <span className="small muted">Zones</span>
      <button className={`small ${on.length ? "ghost" : "primary"}`} onClick={() => onChange([])} title="Every strip shows this layer">
        All
      </button>
      {zones.map((z) => (
        <button
          key={z.id}
          className={`small zone-chip ${on.includes(z.id) ? "on" : "ghost"}`}
          style={{ borderColor: z.color }}
          onClick={() => onChange(on.includes(z.id) ? on.filter((x) => x !== z.id) : [...on, z.id])}
          title={`Only strips in ${z.name} show this layer (pick several)`}
        >
          {z.name}
        </button>
      ))}
    </div>
  );
}

function AreaEditor({
  layer,
  project,
  inSpace,
  onChange,
}: {
  layer: Layer;
  project: Project;
  inSpace?: boolean;
  onChange: (a: Area | undefined, key?: string) => void;
}) {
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
        <button className={`small ${a ? "ghost" : "primary"}`} onClick={() => onChange(undefined)} title={`The content fills the whole ${inSpace ? "space" : "stage"}`}>
          {inSpace ? "Whole space" : "Whole stage"}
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
