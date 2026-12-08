import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, usePoll } from "./api";
import { CreateWorkspace } from "./create/CreateWorkspace";
import { HealthPanel } from "./HealthPanel";
import { useHistory } from "./history";
import { LiveWorkspace } from "./LiveWorkspace";
import { MapWorkspace } from "./map/MapWorkspace";
import { usePreview } from "./preview";
import { InputsWorkspace } from "./inputs/InputsWorkspace";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import type { Health, LightState, Project, ScheduleStatus, SignalsView } from "./types";
import { Dot } from "./ui";

type Workspace = "map" | "create" | "schedule" | "inputs" | "live";
interface Check {
  errors: string[];
  warnings: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const EMPTY: Project = { version: 1, name: "", stage: { width: 500, height: 300 }, fps: 40, nodes: [], fixtures: [] };

export function App() {
  const project = useHistory<Project>(EMPTY);
  const [saved, setSaved] = useState<{ project: Project } | null>(null);
  const lightPoll = usePoll<LightState>("/api/state", 2000);
  const light = lightPoll.data;
  const schedule = usePoll<ScheduleStatus>("/api/schedule", 2000);
  const signals = usePoll<SignalsView>("/api/signals", 3000);
  // The scene open in Create (and drawn under the LEDs on the map).
  const [editing, setEditing] = useState<string | null>(() => localStorage.getItem("editingScene"));
  const [live, setLive] = useState(() => localStorage.getItem("liveEdit") === "1");
  const [ws, setWs] = useState<Workspace>(() => (localStorage.getItem("workspace") as Workspace) || "map");
  const [check, setCheck] = useState<Check>({ errors: [], warnings: [] });
  const [error, setError] = useState<string | null>(null);
  const [showHealth, setShowHealth] = useState(false);
  const [askLeave, setAskLeave] = useState(false);
  const health = usePoll<Health>("/api/health", 1000);
  const preview = usePreview(true);

  useEffect(() => localStorage.setItem("liveEdit", live ? "1" : "0"), [live]);
  useEffect(() => localStorage.setItem("workspace", ws), [ws]);
  useEffect(() => localStorage.setItem("editingScene", editing ?? ""), [editing]);

  useEffect(() => {
    api
      .get<Project>("/api/project/saved")
      .then((p) => {
        project.reset(p);
        setSaved({ project: p });
      })
      .catch((e: unknown) => setError(`Engine not reachable: ${message(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const projectDirty = saved !== null && !same(project.value, saved.project);
  const dirty = projectDirty;
  const scenes = project.value.scenes ?? [];
  const editingScene = scenes.find((s) => s.id === editing) ?? null;
  // Under the LEDs: the scene open in Create, else what the lights show.
  const shownScene = editingScene ?? (light ? ((saved?.project.scenes ?? []).find((s) => s.id === light.scene_id) ?? light.scene) : { layers: [] });

  // What the lights run now: the draft in live mode, else the saved project.
  const onLights = live ? project.value : saved?.project;
  const pending = useMemo(() => {
    const out = new Set<string>();
    const liveById = new Map((onLights?.fixtures ?? []).map((f) => [f.id, JSON.stringify(f)]));
    for (const f of project.value.fixtures) if (liveById.get(f.id) !== JSON.stringify(f)) out.add(f.id);
    return out;
  }, [project.value, onLights]);

  // Check the draft, and in live mode send it, shortly after each change.
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!saved) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api.post<Check>("/api/project/check", project.value).then(setCheck).catch(() => undefined);
      if (live && projectDirty) api.put("/api/project?save=false", project.value).catch((e: unknown) => setError(message(e)));
    }, 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.value, live]);

  // In Live mode, editing a scene shows it on the lights (as a manual change).
  const lastEdited = useRef<string>("");
  useEffect(() => {
    const json = JSON.stringify(editingScene);
    const changed = lastEdited.current !== "" && lastEdited.current !== json;
    lastEdited.current = json;
    if (!live || !changed || !editingScene || light?.scene_id === editingScene.id) return;
    const t = window.setTimeout(() => setLightNow({ scene_id: editingScene.id }), 150);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingScene, live]);

  const save = useCallback(async () => {
    if (!saved) return;
    try {
      if (projectDirty || live) await api.put("/api/project", project.value);
      setSaved({ project: project.value });
      setError(null);
      setAskLeave(false);
    } catch (e) {
      setError(message(e));
    }
  }, [saved, projectDirty, live, project.value]);

  const revert = async () => {
    if (!saved) return;
    project.reset(saved.project);
    setAskLeave(false);
    await api.post("/api/project/revert", {}).catch(() => undefined);
  };

  const toggleLive = () => {
    if (live && dirty) setAskLeave(true);
    else setLive(!live);
  };

  /** Change the lights now (on/off, brightness, scene, mode, resume). */
  function setLightNow(patch: Partial<LightState> & { resume?: boolean; fade?: number }) {
    if (light) lightPoll.setData({ ...light, ...patch });
    api
      .put<LightState>("/api/state", patch)
      .then((s) => {
        lightPoll.setData(s);
        schedule.reload();
        window.setTimeout(schedule.reload, 1200);
      })
      .catch((e: unknown) => setError(message(e)));
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  const h = health.data;
  const offline = health.error !== null && h === null;
  const nodesOnline = h?.nodes.filter((n) => n.online).length ?? 0;
  const problems = (h?.warnings.length ?? 0) + (h && h.fps < h.fps_target * 0.95 ? 1 : 0);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Helioma</span>
        <div className="tabs">
          {(["map", "create", "schedule", "inputs", "live"] as const).map((w) => (
            <button key={w} className={ws === w ? "active" : ""} onClick={() => setWs(w)}>
              {{ map: "Map", create: "Scenes", schedule: "Modes", inputs: "Inputs", live: "Live" }[w]}
            </button>
          ))}
        </div>
        {ws !== "live" && (
          <>
            <button className="primary" onClick={() => void save()} disabled={!dirty} title="Ctrl+S">
              Save
            </button>
            <button onClick={() => void revert()} disabled={!dirty}>
              Revert
            </button>
            <label className="switch" title="Send every change to the lights as you make it">
              <input type="checkbox" checked={live} onChange={toggleLive} />
              Live
            </label>
            {dirty && <span className="small warn">{live ? "Unsaved, on the lights" : "Unsaved changes"}</span>}
          </>
        )}
        <span className="grow" />
        <span className="chip" onClick={() => setShowHealth(!showHealth)} title="Health">
          {h ? (
            <>
              <Dot ok={problems === 0 && nodesOnline === h.nodes.length} />
              {h.fps.toFixed(0)} fps · {nodesOnline}/{h.nodes.length} nodes
            </>
          ) : (
            <>
              <Dot ok={offline ? false : null} /> {offline ? "Engine not reachable" : "Connecting…"}
            </>
          )}
        </span>
      </header>

      {askLeave && (
        <div className="banner warn">
          Turn off Live with unsaved changes?
          <button className="primary" onClick={() => void save().then(() => setLive(false))}>
            Save
          </button>
          <button onClick={() => void revert().then(() => setLive(false))}>Revert</button>
          <button className="ghost" onClick={() => setAskLeave(false)}>
            Keep Live on
          </button>
        </div>
      )}
      {h?.project_error && (
        <div className="banner bad">
          Could not load {h.project_path}: {h.project_error}. Running an empty project; Save keeps the broken file as .json.bad.
        </div>
      )}
      {error && (
        <div className="banner bad">
          {error}
          <button className="ghost" onClick={() => setError(null)}>
            ✕
          </button>
        </div>
      )}
      {check.errors.length > 0 && <div className="banner bad">Can't save yet: {check.errors.join(" · ")}</div>}
      {check.warnings.length > 0 && ws === "map" && <div className="banner warn">{check.warnings.join(" · ")}</div>}

      <div style={{ flex: 1, minHeight: 0, display: "flex", position: "relative" }}>
        {saved && light && ws === "map" && (
          <MapWorkspace
            draft={project.value}
            setDraft={project.set}
            undo={project.undo}
            redo={project.redo}
            canUndo={project.canUndo}
            canRedo={project.canRedo}
            preview={preview}
            pending={pending}
            health={h}
            onError={setError}
            scene={shownScene}
          />
        )}
        {saved && light && ws === "create" && (
          <CreateWorkspace
            project={project.value}
            setProject={project.set}
            editing={editingScene?.id ?? null}
            setEditing={setEditing}
            light={light}
            savedProject={saved.project}
            onLight={setLightNow}
            preview={preview}
            live={live}
            onGoLive={() => setLive(true)}
          />
        )}
        {saved && light && ws === "schedule" && (
          <ScheduleWorkspace project={project.value} setProject={project.set} savedProject={saved.project} light={light} schedule={schedule.data} onLight={setLightNow} dirty={dirty} signals={signals.data} />
        )}
        {saved && light && ws === "inputs" && <InputsWorkspace project={project.value} setProject={project.set} signals={signals.data} dirty={dirty} onError={setError} />}
        {saved && light && ws === "live" && (
          <LiveWorkspace project={saved.project} light={light} onLight={setLightNow} preview={preview} health={h} schedule={schedule.data} />
        )}
        {showHealth && (
          <div className="drawer">
            <div className="section row">
              <h3 className="grow" style={{ margin: 0 }}>
                Health
              </h3>
              <button className="ghost" onClick={() => setShowHealth(false)}>
                ✕
              </button>
            </div>
            <div style={{ padding: 12 }}>
              <HealthPanel health={h} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
