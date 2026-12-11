import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, usePoll } from "./api";
import { CreateWorkspace } from "./create/CreateWorkspace";
import { HealthPanel } from "./HealthPanel";
import { useHistory } from "./history";
import { Icon } from "./icons";
import { LiveWorkspace } from "./LiveWorkspace";
import { MapWorkspace } from "./map/MapWorkspace";
import { usePreview } from "./preview";
import { SettingsWorkspace } from "./inputs/InputsWorkspace";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { FileMenu, useSession, useSessionTitle } from "./session";
import type { Health, LightState, Project, ScheduleStatus, SignalsView } from "./types";
import { Dot } from "./ui";

type Workspace = "map" | "create" | "schedule" | "inputs" | "live" | "system";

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
  const [libError, setLibError] = useState<string | null>(null);
  const [ws, setWs] = useState<Workspace>(() => (localStorage.getItem("workspace") as Workspace) || "map");
  const [check, setCheck] = useState<Check>({ errors: [], warnings: [] });
  const [error, setError] = useState<string | null>(null);
  const [showHealth, setShowHealth] = useState(false);
  const health = usePoll<Health>("/api/health", 1000);
  const preview = usePreview(true);
  const session = useSession();
  useSessionTitle(session.data);
  // Bumped when another session is opened, so every workspace starts fresh.
  const [generation, setGeneration] = useState(0);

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
      lightPoll.reload();
      schedule.reload();
      signals.reload();
      setGeneration((g) => g + 1);
    });

  const projectDirty = saved !== null && !same(project.value, saved.project);
  // Everything saves on its own: mapping, scenes, modes and settings. Undo takes a change back.
  const scenes = project.value.scenes ?? [];
  const editingScene = scenes.find((s) => s.id === editing) ?? null;
  // The scene the lights show now (for the content picture under the LEDs).
  const lightsScene = light ? ((saved?.project.scenes ?? []).find((s) => s.id === light.scene_id) ?? light.scene) : undefined;

  // Placed strips are on the lights straight away (a moment after the last change), so nothing is drawn inactive.
  const pending = useMemo(() => new Set<string>(), []);

  // Check the draft shortly after each change.
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!saved) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api
        .post<Check>("/api/project/check", project.value)
        .then(setCheck)
        .catch(() => undefined);
    }, 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.value]);

  // Every change goes to the lights and is saved right after the edit (typing a pixel count shows on the LEDs as you type).
  useEffect(() => {
    if (!saved || !projectDirty) return;
    const now = project.value;
    const t = window.setTimeout(() => {
      api
        .put("/api/project?backup=false", now)
        .then(() => {
          setSaved({ project: now });
          setLibError(null);
        })
        .catch((e: unknown) => setLibError(message(e)));
    }, 120);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.value, saved, projectDirty]);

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

  /** Save now instead of after the short wait (Ctrl+S). */
  const save = useCallback(async () => {
    if (!saved || !projectDirty) return;
    try {
      await api.put("/api/project?backup=false", project.value);
      setLibError(null);
      setSaved({ project: project.value });
      session.reload();
    } catch (e) {
      setLibError(message(e));
    }
  }, [saved, projectDirty, project.value]);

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
        <FileMenu session={session} mapDirty={projectDirty} onLoaded={sessionLoaded} onError={setError} />
        {(
          [
            [
              ["map", "Mapping", "map"],
              ["create", "Scenes", "scenes"],
              ["live", "Live", "live"],
            ],
            [
              ["schedule", "Modes", "modes"],
              ["inputs", "Inputs", "sun"],
            ],
          ] as const
        ).map((group, gi) => (
          // Setting up and running the lights first; what drives them over the day in a group of its own.
          <nav key={gi} className="tabs">
            {group.map(([w, label, icon]) => (
              <button key={w} className={ws === w ? "active" : ""} onClick={() => setWs(w)}>
                <Icon name={icon} size={15} />
                {label}
              </button>
            ))}
          </nav>
        ))}
        <span className="grow" />
        <div className="top-actions">
          {ws !== "live" && (
            <>
              <span className="status-pill" title="Everything saves and reaches the lights on its own. Ctrl+Z undoes.">
                {projectDirty ? (
                  "Saving…"
                ) : (
                  <>
                    <Icon name="check" size={12} /> Saved
                  </>
                )}
              </span>
              {ws !== "map" && (
                <>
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
        <button
          className={`settings-tab ${ws === "system" ? "active" : ""}`}
          onClick={() => setWs("system")}
          title="System: power and output, remote access, backups"
        >
          <Icon name="settings" size={15} />
          System
        </button>
      </header>

      {h?.project_error && (
        <div className="banner bad">
          Could not load {h.project_path}: {h.project_error}. Running an empty project; saving keeps the broken file as .json.bad.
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
          Could not save: {libError}
          <button className="ghost" onClick={() => setLibError(null)}>
            ✕
          </button>
        </div>
      )}
      {check.errors.length > 0 && <div className="banner bad">Not on the lights yet: {check.errors.join(" · ")}</div>}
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
            contentScene={lightsScene}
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
            lightsScene={lightsScene}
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
            dirty={projectDirty}
            signals={signals.data}
          />
        )}
        {saved && light && (ws === "inputs" || ws === "system") && (
          <SettingsWorkspace
            key={ws}
            page={ws}
            schedule={schedule.data}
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
          <LiveWorkspace
            contentScene={lightsScene}
            project={saved.project}
            light={light}
            onLight={setLightNow}
            preview={preview}
            health={h}
            schedule={schedule.data}
          />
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
