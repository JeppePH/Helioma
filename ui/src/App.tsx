import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, usePoll } from "./api";
import { CreateWorkspace } from "./create/CreateWorkspace";
import { HealthPanel } from "./HealthPanel";
import { useHistory } from "./history";
import { Icon } from "./icons";
import { withLayoutOf } from "./library";
import { LiveWorkspace } from "./LiveWorkspace";
import { MapWorkspace } from "./map/MapWorkspace";
import { usePreview } from "./preview";
import { SettingsWorkspace } from "./inputs/InputsWorkspace";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { FileMenu, useSession, useSessionTitle } from "./session";
import type { Health, LightState, Project, ScheduleStatus, SignalsView } from "./types";
import { Dot } from "./ui";

type Workspace = "map" | "create" | "schedule" | "inputs" | "live";

interface Check {
  errors: string[];
  warnings: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const EMPTY: Project = {
  version: 1,
  name: "",
  stage: { width: 500, height: 300 },
  fps: 40,
  nodes: [],
  fixtures: [],
};

export function App() {
  const project = useHistory<Project>(EMPTY);
  const [saved, setSaved] = useState<{ project: Project } | null>(null);
  const lightPoll = usePoll<LightState>("/api/state", 2000);
  const light = lightPoll.data;
  const schedule = usePoll<ScheduleStatus>("/api/schedule", 2000);
  const signals = usePoll<SignalsView>("/api/signals", 3000);
  // The scene open in Create (and drawn under the LEDs on the map).
  const [editing, setEditing] = useState<string | null>(() => localStorage.getItem("editingScene"));
  // "Preview on lights": map edits go to the lights at once, before Save.
  const [live, setLive] = useState(() => localStorage.getItem("liveEdit") === "1");
  const [libError, setLibError] = useState<string | null>(null);
  const [ws, setWs] = useState<Workspace>(() => (localStorage.getItem("workspace") as Workspace) || "map");
  const [check, setCheck] = useState<Check>({ errors: [], warnings: [] });
  const [error, setError] = useState<string | null>(null);
  const [showHealth, setShowHealth] = useState(false);
  const [askLeave, setAskLeave] = useState(false);
  const health = usePoll<Health>("/api/health", 1000);
  const preview = usePreview(true);
  const session = useSession();
  useSessionTitle(session.data);
  // Bumped when another session is opened, so every workspace starts fresh.
  const [generation, setGeneration] = useState(0);

  useEffect(() => localStorage.setItem("liveEdit", live ? "1" : "0"), [live]);
  useEffect(() => localStorage.setItem("workspace", ws), [ws]);
  useEffect(() => localStorage.setItem("editingScene", editing ?? ""), [editing]);

  const loadSaved = useCallback(
    () =>
      api
        .get<Project>("/api/project/saved")
        .then((p) => {
          project.reset(p);
          setSaved({ project: p });
        })
        .catch((e: unknown) => setError(`Engine not reachable: ${message(e)}`)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => void loadSaved(), [loadSaved]);

  /** Another session is now the running one: load it into the editor. */
  const sessionLoaded = () =>
    void loadSaved().then(() => {
      setAskLeave(false);
      lightPoll.reload();
      schedule.reload();
      signals.reload();
      setGeneration((g) => g + 1);
    });

  const projectDirty = saved !== null && !same(project.value, saved.project);
  // Scenes, modes and settings save on their own; only the layout waits for Save.
  const libraryNow = saved ? withLayoutOf(saved.project, project.value) : null;
  const libraryDirty = saved !== null && libraryNow !== null && !same(libraryNow, saved.project);
  const dirty = saved !== null && !same(withLayoutOf(project.value, saved.project), saved.project);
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
      api
        .post<Check>("/api/project/check", project.value)
        .then(setCheck)
        .catch(() => undefined);
      if (live && projectDirty) api.put("/api/project?save=false", project.value).catch((e: unknown) => setError(message(e)));
    }, 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.value, live]);

  // Scenes, modes and settings save on their own, shortly after the last change.
  useEffect(() => {
    if (!saved || !libraryDirty || !libraryNow) return;
    const t = window.setTimeout(() => {
      api
        .put("/api/project?backup=false", libraryNow)
        .then(() => {
          setSaved({ project: libraryNow });
          setLibError(null);
          // With Preview on lights, the lights keep showing the unsaved layout.
          if (live && dirty) return api.put("/api/project?save=false", project.value);
        })
        .catch((e: unknown) => setLibError(message(e)));
    }, 500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.value, saved, libraryDirty]);

  // Editing a scene shows it on the lights, once the edit is saved (a manual change: a running
  // mode pauses for the hold time). Can be switched off in the scene editor.
  const [showWhileEditing, setShowWhileEditing] = useState(() => localStorage.getItem("showWhileEditing") !== "0");
  useEffect(() => localStorage.setItem("showWhileEditing", showWhileEditing ? "1" : "0"), [showWhileEditing]);
  const lastEdited = useRef<string>("");
  useEffect(() => {
    const json = JSON.stringify(editingScene);
    const changed = lastEdited.current !== "" && lastEdited.current !== json && ws === "create";
    lastEdited.current = json;
    if (!showWhileEditing || !changed || !editingScene || light?.scene_id === editingScene.id) return;
    const savedIt = (saved?.project.scenes ?? []).find((s) => s.id === editingScene.id);
    if (!savedIt || !same(savedIt, editingScene)) return;
    setLightNow({ scene_id: editingScene.id, on: true, fade: 0.5 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingScene, saved, showWhileEditing]);

  const save = useCallback(async () => {
    if (!saved) return;
    try {
      if (projectDirty || live) await api.put("/api/project", project.value);
      setLibError(null);
      setSaved({ project: project.value });
      setError(null);
      setAskLeave(false);
      session.reload();
    } catch (e) {
      setError(message(e));
    }
  }, [saved, projectDirty, live, project.value]);

  /** Drop unsaved map changes; scenes and modes are kept (they are saved already). */
  const revert = async () => {
    if (!saved) return;
    project.set(withLayoutOf(saved.project, project.value));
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
      // The map has its own undo keys; elsewhere undo here (not while typing in a field).
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, select");
      if (ws !== "map" && !typing && (e.ctrlKey || e.metaKey)) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) {
          e.preventDefault();
          project.undo();
        } else if (k === "y" || (k === "z" && e.shiftKey)) {
          e.preventDefault();
          project.redo();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, ws, project.undo, project.redo]);

  const h = health.data;
  const offline = health.error !== null && h === null;
  const nodesOnline = h?.nodes.filter((n) => n.online).length ?? 0;
  const problems = (h?.warnings.length ?? 0) + (h && h.fps < h.fps_target * 0.95 ? 1 : 0);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">
          <span className="brand-mark" />
          Helioma
        </span>
        <FileMenu session={session} mapDirty={dirty} onLoaded={sessionLoaded} onError={setError} />
        <nav className="tabs">
          {(
            [
              ["map", "Mapping", "map"],
              ["create", "Scenes", "scenes"],
              ["schedule", "Modes", "modes"],
              ["live", "Live", "live"],
            ] as const
          ).map(([w, label, icon]) => (
            <button key={w} className={ws === w ? "active" : ""} onClick={() => setWs(w)}>
              <Icon name={icon} size={15} />
              {label}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <div className="top-actions">
          {ws === "map" ? (
            <>
              {dirty && <span className="status-pill warn">{live ? "Not saved · on the lights" : "Not saved"}</span>}
              <label className="switch small" title="Send map changes to the lights as you make them, before Save">
                <input type="checkbox" checked={live} onChange={toggleLive} />
                Preview on lights
              </label>
              <button className="ghost" onClick={() => void revert()} disabled={!dirty} title="Drop the map changes since the last Save">
                Revert
              </button>
              <button className="primary" onClick={() => void save()} disabled={!dirty} title="Ctrl+S">
                <Icon name="save" size={14} />
                Save
              </button>
            </>
          ) : (
            <>
              {dirty && (
                <button className="status-pill warn" onClick={() => setWs("map")} title="Mapping has changes that are not saved">
                  Mapping not saved
                </button>
              )}
              {ws !== "live" && (
                <>
                  <span className="status-pill" title="Scenes, modes and settings save on their own. Ctrl+Z undoes.">
                    {libraryDirty ? (
                      "Saving…"
                    ) : (
                      <>
                        <Icon name="check" size={12} /> Saved
                      </>
                    )}
                  </span>
                  <button className="icon-btn" onClick={project.undo} disabled={!project.canUndo} title="Undo (Ctrl+Z)">
                    <Icon name="undo" />
                  </button>
                  <button className="icon-btn" onClick={project.redo} disabled={!project.canRedo} title="Redo (Ctrl+Y)">
                    <Icon name="redo" />
                  </button>
                </>
              )}
            </>
          )}
        </div>
        <button className={`chip health-chip ${showHealth ? "on" : ""}`} onClick={() => setShowHealth(!showHealth)} title="Health">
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
        </button>
        <button className={`settings-tab ${ws === "inputs" ? "active" : ""}`} onClick={() => setWs("inputs")} title="Settings">
          <Icon name="settings" size={15} />
          Settings
        </button>
      </header>

      {askLeave && (
        <div className="banner warn">
          Stop previewing with unsaved map changes?
          <button className="primary" onClick={() => void save().then(() => setLive(false))}>
            Save
          </button>
          <button onClick={() => void revert().then(() => setLive(false))}>Revert</button>
          <button className="ghost" onClick={() => setAskLeave(false)}>
            Keep previewing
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
      {libError && (
        <div className="banner bad">
          Could not save scenes and modes: {libError}
          <button className="ghost" onClick={() => setLibError(null)}>
            ✕
          </button>
        </div>
      )}
      {check.errors.length > 0 && <div className="banner bad">Can't save yet: {check.errors.join(" · ")}</div>}
      {check.warnings.length > 0 && ws === "map" && <div className="banner warn">{check.warnings.join(" · ")}</div>}

      <div key={generation} style={{ flex: 1, minHeight: 0, display: "flex", position: "relative" }}>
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
            signals={signals.data}
            showWhileEditing={showWhileEditing}
            setShowWhileEditing={setShowWhileEditing}
          />
        )}
        {saved && light && ws === "schedule" && (
          <ScheduleWorkspace
            project={project.value}
            setProject={project.set}
            savedProject={saved.project}
            light={light}
            schedule={schedule.data}
            onLight={setLightNow}
            dirty={libraryDirty}
            signals={signals.data}
          />
        )}
        {saved && light && ws === "inputs" && (
          <SettingsWorkspace
            project={project.value}
            setProject={project.set}
            signals={signals.data}
            onError={setError}
            health={h}
            onRestore={(p) =>
              void api
                .put("/api/project", p)
                .then(() => {
                  project.reset(p);
                  setSaved({ project: p });
                  setError(null);
                })
                .catch((e: unknown) => setError(message(e)))
            }
          />
        )}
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
