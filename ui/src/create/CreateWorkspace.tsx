import { useEffect, useState, type ReactNode } from "react";
import { addScene, modesUsing, removeScene, updateScene } from "../library";
import { MapCanvas } from "../map/MapCanvas";
import { usePlanUnderlay } from "../map/Plan";
import { areaAround, stageArea } from "../transform";
import { fixturesIn, spaceBounds, spaceById, spacesOf, zonesIn } from "../spaces";
import type { Area, Blend, DraftOf, Fixture, Generator, Layer, LightState, Project, Scene, SignalsView, StripLook } from "../types";
import { NumberInput, Slider } from "../ui";
import { Icon } from "../icons";
import { signalLabel, signalNames, windFromForPlan, wrapOf } from "../signals";
import { LayerLinksProvider, orphanFollows, ParamRow } from "./SignalLink";
import { paletteOf } from "./colorFollow";
import { GeneratorEditor, swatch } from "./GeneratorEditor";
import { GENERATORS, labelOf, PRESETS } from "./generators";
import { LOOKS } from "./looks";
import { SimStage } from "../sim/SimulateBar";
import { shownSignals } from "../sim/simulate";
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
  /** The open scene drawn on the canvas only; null while the canvas shows the strips. */
  draft: DraftOf | null;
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
    <SimStage sim={props.sim} project={savedProject} light={light} signals={props.signals} openScene={cur} canvasOnly={!!props.draft} noMode>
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
              title={light.scene_id === s.id ? "Live's choice" : undefined}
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
              nowPlaying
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
      signals={shownSignals(props.signals, props.sim.view)}
      stage={stage}
      draft={props.draft}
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
  draft: DraftOf | null;
  /** The picked space: layer boxes are in its own coordinates (its top-left corner is 0, 0). */
  space: string | null;
}

const BLENDS: Blend[] = ["normal", "add", "screen", "multiply", "max"];

/** Layer stack: generators blended on top of each other. Top of the list is drawn last. */
function SceneEditor({ header, project, mapProject, lightsScene, scene, setScene, signals, stage, draft, space }: EditorProps) {
  // Every scene is drawn inside each space's box: layer boxes are kept relative to the box's
  // corner, and "whole" means the whole space. On "All spaces" the house scene repeats in every
  // space; its boxes are shown and edited in the first one.
  const pickedSpace = spaceById(mapProject, space);
  const sp = pickedSpace ?? spacesOf(mapProject)[0] ?? null;
  const [ox, oy] = sp ? [sp.x, sp.y] : [0, 0];
  const areaProject: Project = sp
    ? {
        ...project,
        stage: { width: sp.w, height: sp.h },
        fixtures: fixturesIn(project, sp.id).map((f) => ({ ...f, points: f.points.map(([x, y]) => [x - ox, y - oy] as [number, number]) })),
        zones: pickedSpace ? zonesIn(project, sp.id) : project.zones,
      }
    : project;
  const north = pickedSpace?.north ?? project.north;
  const [open, setOpen] = useState<string | null>(scene.layers[scene.layers.length - 1]?.id ?? null);
  const [adding, setAdding] = useState(false);
  // Strips picked on the canvas (or in the Strips list): their options open in the right-hand column, as in Mapping.
  const [picked, setPicked] = useState<string[]>([]);
  const spaceFixtures = pickedSpace ? fixturesIn(project, pickedSpace.id) : project.fixtures;
  const pickedHere = picked.filter((id) => spaceFixtures.some((f) => f.id === id));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target instanceof HTMLElement && e.target.closest("input, textarea, select"))) return;
      setPicked([]);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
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
            {scene.layers.some((l) => l.area) && (
              <button
                className="ghost small"
                onClick={() => setScene((s) => ({ ...s, layers: s.layers.map((l) => (l.area ? { ...l, area: undefined } : l)) }))}
                title={`Make every layer cover the whole ${sp ? "space" : "stage"} again (drops their boxes). Ctrl+Z undoes it.`}
              >
                All {sp ? "whole space" : "whole stage"}
              </button>
            )}
            <button className="primary" onClick={() => setAdding(!adding)}>
              {adding ? "Close" : "+ Layer"}
            </button>
          </div>
          {!pickedSpace && sp && spacesOf(mapProject).length > 1 && (
            <div className="small muted" style={{ marginTop: 6 }}>
              This scene is drawn inside every space without a scene or mode of its own. Layer boxes are shown in {sp.name}.
            </div>
          )}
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
                {(l.follow?.length ?? 0) + linkedStops(l).length > 0 && (
                  <span
                    className="sig-badge"
                    title={`Follows signals: ${[
                      ...(l.follow ?? []).map((f) => `${f.param} ← ${signalLabel(f.signal)}${f.enabled === false ? " (paused)" : ""}`),
                      ...linkedStops(l).map((s) => `colour at ${Math.round(s.pos * 100)}% ← ${signalLabel(s.follow!.signal)}`),
                    ].join(", ")}`}
                  >
                    <Icon name="signal" size={12} />
                    {(l.follow?.length ?? 0) + linkedStops(l).length}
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
        <StripLooks
          fixtures={spaceFixtures}
          picked={pickedHere}
          onPick={setPicked}
          zones={project.zones ?? []}
          looks={scene.strips ?? []}
          onChange={(strips, key) => setScene((s) => ({ ...s, strips: strips.length ? strips : undefined }), key)}
        />
      </aside>
      <div className="center">
        {stage(
  <MapCanvas
            help={SCENES_HELP}
            project={mapProject}
            selected={pickedHere}
            onSelect={setPicked}
            look="show"
            floorplan={plan}
            contentScene={draft ? scene : lightsScene}
            draft={draft}
            nowPlaying
            spaces={{ list: spacesOf(mapProject), current: space }}
            fitBox={pickedSpace ? spaceBounds(pickedSpace) : null}
            layerEdit={{
              frame: sp ? spaceBounds(sp) : [0, 0, mapProject.stage.width, mapProject.stage.height],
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
      {pickedHere.length > 0 && (
        <aside className="side right">
          <StripPanel
            fixtures={spaceFixtures.filter((f) => pickedHere.includes(f.id))}
            zones={project.zones ?? []}
            looks={scene.strips ?? []}
            onChange={(strips, key) => setScene((s) => ({ ...s, strips: strips.length ? strips : undefined }), key)}
            onPick={setPicked}
          />
        </aside>
      )}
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

/** A strip look with only what differs from the default, or null when nothing does. */
function tidyLook(l: StripLook): StripLook | null {
  const out: StripLook = { id: l.id };
  if (l.opacity !== undefined && l.opacity < 0.995) out.opacity = Math.max(0, l.opacity);
  if (l.mute) out.mute = true;
  if (l.solo) out.solo = true;
  return Object.keys(out).length > 1 ? out : null;
}

/** Set Mute or Solo on several strips at once, keeping the rest of each look. */
function pickAll(looks: StripLook[], ids: string[], change: Partial<StripLook>): StripLook[] {
  const byId = new Map(looks.map((l) => [l.id, l]));
  for (const id of ids) {
    const next = tidyLook({ ...(byId.get(id) ?? { id }), ...change });
    if (next) byId.set(id, next);
    else byId.delete(id);
  }
  return [...byId.values()];
}

/** The right-hand column for strips picked on the canvas: how they look in this scene. */
function StripPanel({
  fixtures,
  zones,
  looks,
  onChange,
  onPick,
}: {
  fixtures: Fixture[];
  zones: { id: string; name: string; color: string }[];
  looks: StripLook[];
  onChange: (looks: StripLook[], key?: string) => void;
  onPick: (ids: string[]) => void;
}) {
  const byId = new Map(looks.map((l) => [l.id, l]));
  const ids = fixtures.map((f) => f.id);
  const one = fixtures.length === 1 ? fixtures[0] : null;
  const ls = fixtures.map((f) => byId.get(f.id));
  const allMuted = ls.every((l) => l?.mute);
  const allSolo = ls.every((l) => l?.solo);
  const ops = ls.map((l) => l?.opacity ?? 1);
  const op = ops.reduce((a, b) => a + b, 0) / Math.max(1, ops.length);
  const mixedOp = ops.some((o) => Math.abs(o - ops[0]) > 0.005);
  const anyLook = ls.some((l) => l);
  const anySolo = looks.some((l) => l.solo);
  const set = (change: Partial<StripLook>, key?: string) => onChange(pickAll(looks, ids, change), key);
  const zone = (id?: string | null) => zones.find((z) => z.id === id);
  const z = one ? zone(one.zone) : undefined;
  const off = fixtures.filter((f) => f.off);
  const dark = (f: Fixture) => {
    const l = byId.get(f.id);
    return f.off || l?.mute || (anySolo && !l?.solo);
  };
  const len = (f: Fixture) => f.points.reduce((n, p, i) => (i ? n + Math.hypot(p[0] - f.points[i - 1][0], p[1] - f.points[i - 1][1]) : 0), 0);
  const kind = (f: Fixture) =>
    f.shape?.kind === "matrix" ? `Matrix ${f.shape.cols} × ${f.shape.rows}` : f.shape?.kind === "ring" ? "Ring" : `Strip, ${(len(f) / 100).toFixed(2)} m`;
  return (
    <>
      <div className="section">
        <div className="row">
          <h3 className="grow" style={{ margin: 0, textTransform: "none", letterSpacing: 0, fontSize: 14 }}>
            {one ? one.name : `${fixtures.length} strips`}
          </h3>
          <button className="ghost" onClick={() => onPick([])} title="Close (Esc)">
            ✕
          </button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {one ? (
            <>
              {kind(one)} · {one.pixel_count} px
              {z && (
                <>
                  {" · "}
                  <span className="zone-dot" style={{ background: z.color, display: "inline-block", verticalAlign: "middle" }} /> {z.name}
                </>
              )}
            </>
          ) : (
            `${fixtures.reduce((n, f) => n + f.pixel_count, 0)} px · Shift/Ctrl-click adds or removes strips`
          )}
        </div>
        {off.length > 0 && (
          <div className="small warn" style={{ marginTop: 6 }}>
            {one ? "This strip is" : `${off.length} of these strips are`} off in the wiring (Mapping), so dark in every scene.
          </div>
        )}
      </div>

      <div className="section">
        <div className="row">
          <h3 className="grow" style={{ margin: 0 }}>
            In this scene
          </h3>
          {anyLook && (
            <button className="ghost small" onClick={() => onChange(looks.filter((l) => !ids.includes(l.id)))} title="Back to full, no mute or solo">
              Reset
            </button>
          )}
        </div>
        <div className="grid2" style={{ marginTop: 8 }}>
          <label title="How much of the scene this strip shows (100%: all of it)">Opacity</label>
          <Slider
            value={op}
            defaultValue={1}
            onChange={(v) => set({ opacity: v }, `strip-op-${ids.join(",")}`)}
            format={(v) => (mixedOp ? `~${Math.round(v * 100)}%` : `${Math.round(v * 100)}%`)}
          />
          <label title="Mute: dark in this scene">Mute</label>
          <label className="switch small">
            <input type="checkbox" checked={allMuted} onChange={(e) => set({ mute: e.target.checked })} />
            {allMuted ? <span className="warn">Dark in this scene</span> : ls.some((l) => l?.mute) ? "Some muted" : "Off"}
          </label>
          <label title="Solo: when any strip is solo, only solo strips light">Solo</label>
          <label className="switch small">
            <input type="checkbox" checked={allSolo} onChange={(e) => set({ solo: e.target.checked })} />
            {allSolo ? "Only solo strips light" : ls.some((l) => l?.solo) ? "Some solo" : "Off"}
          </label>
        </div>
        {anySolo && !allSolo && (
          <div className="small warn" style={{ marginTop: 6 }}>
            Another strip is solo in this scene, so strips that aren&apos;t solo stay dark.
          </div>
        )}
      </div>

      {!one && (
        <div className="section">
          <div className="strip-looks" style={{ marginTop: 0 }}>
            {fixtures.map((f) => {
              const l = byId.get(f.id);
              const zc = zone(f.zone)?.color;
              return (
                <div key={f.id} className="strip-look">
                  <span className="zone-dot" style={zc ? { background: zc } : undefined} />
                  <span className="grow name" style={{ opacity: dark(f) ? 0.45 : 1, cursor: "pointer" }} title="Pick only this strip" onClick={() => onPick([f.id])}>
                    {f.name}
                  </span>
                  <span className="small muted pct">{Math.round((l?.opacity ?? 1) * 100)}%</span>
                  <button className={`small ms ${l?.mute ? "on mute" : "ghost"}`} title="Mute: dark in this scene" onClick={() => onChange(pickAll(looks, [f.id], { mute: !l?.mute }))}>
                    M
                  </button>
                  <button className={`small ms ${l?.solo ? "on solo" : "ghost"}`} title="Solo: when any strip is solo, only solo strips light" onClick={() => onChange(pickAll(looks, [f.id], { solo: !l?.solo }))}>
                    S
                  </button>
                  <button className="ghost small ms" title="Take it out of the pick" onClick={() => onPick(ids.filter((x) => x !== f.id))}>
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="section small muted">Light on/off, max brightness and white balance are set per strip in Mapping and hold in every scene.</div>
    </>
  );
}

/** Per-strip opacity, Mute and Solo in this scene. Folded by default; the head sums it up. */
function StripLooks({
  fixtures,
  picked,
  onPick,
  zones,
  looks,
  onChange,
}: {
  fixtures: Fixture[];
  /** Strips picked on the canvas: highlighted in the list; their options open in the right-hand column. */
  picked: string[];
  onPick: (ids: string[]) => void;
  zones: { id: string; color: string }[];
  looks: StripLook[];
  onChange: (looks: StripLook[], key?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const zoneColor = new Map(zones.map((z) => [z.id, z.color]));
  const byId = new Map(looks.map((l) => [l.id, l]));
  const anySolo = looks.some((l) => l.solo);
  const set = (id: string, change: Partial<StripLook>, key?: string) => onChange(pickAll(looks, [id], change), key);
  const here = new Set(fixtures.map((f) => f.id));
  const mine = looks.filter((l) => here.has(l.id));
  const muted = mine.filter((l) => l.mute).length;
  const solo = mine.filter((l) => l.solo).length;
  const dimmed = mine.filter((l) => !l.mute && (l.opacity ?? 1) < 1).length;
  const summary =
    mine.length === 0
      ? "Every strip shows the whole scene"
      : [solo && `${solo} solo`, muted && `${muted} muted`, dimmed && `${dimmed} dimmed`].filter(Boolean).join(" · ");
  const sorted = [...fixtures].sort((a, b) => (a.zone ?? "").localeCompare(b.zone ?? "") || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const pickedSet = new Set(picked);
  const row = (f: Fixture) => {
    const l = byId.get(f.id);
    const op = l?.opacity ?? 1;
    const dark = f.off || l?.mute || (anySolo && !l?.solo);
    const isPicked = pickedSet.has(f.id);
    return (
      <div key={f.id} className={`strip-look${isPicked ? " picked" : ""}`}>
        {f.zone ? <span className="zone-dot" style={{ background: zoneColor.get(f.zone) }} /> : <span className="zone-dot" />}
        <span
          className="grow name"
          style={{ opacity: dark ? 0.45 : 1, cursor: "pointer" }}
          title={`${f.off ? `${f.name}: off in the wiring (Mapping)` : f.name} · click to pick it and open its options (Shift/Ctrl adds)`}
          onClick={(e) =>
            onPick(e.shiftKey || e.ctrlKey || e.metaKey ? (isPicked ? picked.filter((x) => x !== f.id) : [...picked, f.id]) : isPicked && picked.length === 1 ? [] : [f.id])
          }
        >
          {f.name}
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={op}
          title={`Opacity ${Math.round(op * 100)}% (double-click: 100%)`}
          onChange={(e) => set(f.id, { opacity: Number(e.target.value) }, `strip-op-${f.id}`)}
          onDoubleClick={() => set(f.id, { opacity: 1 })}
        />
        <span className="small muted pct">{Math.round(op * 100)}%</span>
        <button className={`small ms ${l?.mute ? "on mute" : "ghost"}`} title="Mute: dark in this scene" onClick={() => set(f.id, { mute: !l?.mute })}>
          M
        </button>
        <button className={`small ms ${l?.solo ? "on solo" : "ghost"}`} title="Solo: when any strip is solo, only solo strips light" onClick={() => set(f.id, { solo: !l?.solo })}>
          S
        </button>
      </div>
    );
  };
  return (
    <div className="section">
      <div className="row">
        <button className="ghost fold-btn" onClick={() => setOpen(!open)} title={open ? "Fold" : "Show every strip"}>
          <Icon name="chevron" size={14} className={open ? "" : "folded"} />
        </button>
        <h3 className="grow" style={{ margin: 0, cursor: "pointer" }} onClick={() => setOpen(!open)}>
          Strips
        </h3>
        {mine.length > 0 && (
          <button className="ghost small" onClick={() => onChange(looks.filter((l) => !here.has(l.id)))} title="Every strip back to full, no mute or solo">
            Reset
          </button>
        )}
      </div>
      <div className={`small ${anySolo ? "warn" : "muted"}`} style={{ marginTop: 4 }}>
        {summary}
        {anySolo && ": only solo strips light in this scene"}
      </div>
      {open && (
        <div className="strip-looks">
          {sorted.length === 0 && <div className="small muted">No strips here yet.</div>}
          {sorted.map(row)}
        </div>
      )}
    </div>
  );
}

/** The layer's palette colours that follow a signal. */
const linkedStops = (l: Layer) => paletteOf(l.generator).filter((s) => s.follow);
