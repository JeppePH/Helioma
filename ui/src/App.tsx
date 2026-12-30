import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, usePoll } from "./api";
import { CreateWorkspace } from "./create/CreateWorkspace";
import { HealthPanel } from "./HealthPanel";
import { useHistory } from "./history";
import { Icon } from "./icons";
import { LiveWorkspace } from "./LiveWorkspace";
import { MapWorkspace } from "./map/MapWorkspace";
import { SettingsWorkspace } from "./inputs/InputsWorkspace";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { FileMenu, useSession, useSessionTitle } from "./session";
import { nowPlaying, SEVERAL } from "./nowPlaying";
import { NowPlayingContext, OnStripsContext } from "./NowPlayingLine";
import { allSpaces, mergeLight, spaceById, spaceLight, spaceSchedule, spacesOf, type LightPatch } from "./spaces";
import { useSimulation } from "./sim/useSimulation";
import type { DraftOf, EditorPreview, Health, LightState, Project, ScheduleStatus, SignalsView } from "./types";
import { Dot } from "./ui";

type Workspace = "map" | "create" | "schedule" | "inputs" | "live" | "system";

interface Check {
  errors: string[];
  warnings: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const EMPTY: Project = {
  version: 3,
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
  const session = useSession();
  useSessionTitle(session.data);
  // Bumped when another session is opened, so every workspace starts fresh.
  const [generation, setGeneration] = useState(0);

  useEffect(() => localStorage.setItem("workspace", ws), [ws]);
  // The space selected on the canvas, on Mapping and Live; null: none, so all of them. With a
  // single space there is nothing to select.
  const [pickedSpace, setPickedSpace] = useState<string | null>(null);
  const spaces = spacesOf(project.value);
  const only = spaces.length === 1 ? spaces[0].id : null;
  const space = spaces.length > 1 ? (spaceById(project.value, pickedSpace)?.id ?? null) : null;
  // Scenes always tries the scene in one space: the last one selected.
  const [lastSpace, setLastSpace] = useState<string | null>(() => localStorage.getItem("space") || null);
  const sceneSpace = spaceById(project.value, lastSpace)?.id ?? spaces[0]?.id ?? null;
  const setSpace = (id: string | null) => {
    setPickedSpace(id);
    if (id === null) return;
    setLastSpace(id);
    localStorage.setItem("space", id);
  };
  useEffect(() => localStorage.setItem("editingScene", editing ?? ""), [editing]);
  // "Show on strips" in Scenes and Mapping: the open scene takes the strips from Live while it is on.
  // Never remembered, and off again on every other page.
  const [onStrips, setOnStrips] = useState(false);
  const openScene = (saved?.project.scenes ?? []).find((s) => s.id === editing) ?? null;
  // Until then the open scene is drawn on the Scenes canvas only.
  const draft: DraftOf | null = ws === "create" && openScene && !onStrips ? { scene_id: openScene.id, space: sceneSpace } : null;
  // The day simulator: shown on the canvas in Scenes and Live (Scenes: the scene being edited through the day).
  const sim = useSimulation(ws === "live" || (ws === "create" && openScene !== null), ws === "create", schedule.data?.now, draft);
  const goTo = (w: Workspace) => {
    if (w !== "create" && w !== "map") setOnStrips(false);
    // A scene simulated in Scenes must not move to the strips by opening Live.
    if (ws === "create" && w !== "create") sim.stop();
    setWs(w);
  };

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

  // Live (or Home Assistant) decides what plays. The other pages only borrow the lights when asked to:
  // "Show on strips" in Scenes and Mapping plays the open scene, so edits show on the strips, and
  // "Preview" in Modes plays a mode. Turning it off or leaving gives the lights back to Live's choice.
  // Nothing here changes that choice or ends its mode. The engine ends the preview by itself when the
  // renewals stop.
  const [previewMode, setPreviewMode] = useState<string | null>(null);
  useEffect(() => {
    if (ws !== "schedule") setPreviewMode(null);
  }, [ws]);
  const savedIds = saved?.project;
  const editorAsk: {
    space: string | null;
    scene_id?: string;
    mode?: string;
  } | null =
    (ws === "create" || ws === "map") && onStrips && openScene
      ? { space: sceneSpace, scene_id: openScene.id }
      : ws === "schedule" && previewMode && (savedIds?.modes ?? []).some((m) => m.id === previewMode)
        ? { space: null, mode: previewMode }
        : null;
  const editorKey = JSON.stringify(editorAsk);
  const editorOn = useRef(false);
  const editorAsked = useRef(false);
  editorAsked.current = editorAsk !== null;
  useEffect(() => {
    if (!editorAsk) {
      if (editorOn.current) void api.del("/api/editor").then(schedule.reload, () => undefined);
      editorOn.current = false;
      return;
    }
    // Turning it on (or picking another scene) claims the lights; the renewals only keep the same preview going, so a
    // change from Live or Home Assistant in the meantime is not undone.
    let renew = false;
    let ended = false;
    const send = () =>
      api
        .put<EditorPreview | null>("/api/editor", { ...editorAsk, renew })
        .then((p) => {
          if (ended) {
            // Turned off while the answer was on its way.
            if (p !== null && !editorAsked.current) void api.del("/api/editor").then(schedule.reload, () => undefined);
            return;
          }
          renew = true;
          editorOn.current = p !== null;
          if (p === null) {
            // Live or Home Assistant took the lights back: stop asking.
            window.clearInterval(t);
            setOnStrips(false);
            if (editorAsk.mode) setPreviewMode(null);
            schedule.reload();
          }
        })
        .catch(() => undefined);
    void send().then(schedule.reload);
    const t = window.setInterval(() => void send(), 4000);
    return () => {
      ended = true;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorKey]);
  // Closing the window gives the lights back at once (the engine also would, a few seconds later).
  useEffect(() => {
    const off = () => {
      if (editorOn.current) void fetch("/api/editor", { method: "DELETE", keepalive: true });
    };
    window.addEventListener("pagehide", off);
    return () => window.removeEventListener("pagehide", off);
  }, []);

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

  /** Change the lights now (on/off, brightness, scene, mode). */
  function setLightNow(patch: LightPatch) {
    if (light) lightPoll.setData(mergeLight(light, patch));
    api
      .put<LightState>("/api/state", patch)
      .then((s) => {
        lightPoll.setData(s);
        schedule.reload();
        window.setTimeout(schedule.reload, 1200);
      })
      .catch((e: unknown) => setError(message(e)));
  }

  // The line over the canvas: what plays in the selected space (or everywhere) and who set it.
  const editor = schedule.data?.editor ?? null;
  const lineSpace = ws === "create" ? sceneSpace : ws === "schedule" ? only : (editor?.space ?? space ?? only);
  const playing = (() => {
    if (!saved || !light || sim.running) return null;
    if (lineSpace === null && !editor && !allSpaces(saved.project, light).same) return SEVERAL;
    if (lineSpace === null) {
      const [first] = spacesOf(saved.project);
      return nowPlaying(saved.project, allSpaces(saved.project, light).light, first ? spaceSchedule(schedule.data, light, first.id) : schedule.data, null, editor);
    }
    const np = nowPlaying(saved.project, light, schedule.data, lineSpace, editor);
    return spaces.length > 1 ? { ...np, where: spaceById(project.value, lineSpace)?.name } : np;
  })();

  const strips =
    ws === "create" || ws === "map"
      ? {
          on: onStrips && openScene !== null,
          toggle: () => setOnStrips(!onStrips),
          scene: openScene?.name ?? null,
          canvasOnly: draft !== null,
          simulating: sim.running,
        }
      : null;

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
  const issues = h?.issues ?? [];
  const healthDot =
    issues.some((i) => i.level === "error") || nodesOnline < (h?.nodes.length ?? 0) ? false : issues.some((i) => i.level === "warning") ? "warn" : true;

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
              <button key={w} className={ws === w ? "active" : ""} onClick={() => goTo(w)}>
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
              <Dot ok={healthDot} />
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
          onClick={() => goTo("system")}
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

      <NowPlayingContext.Provider value={playing}>
        <OnStripsContext.Provider value={strips}>
        <div
          key={generation}
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            position: "relative",
          }}
        >
          {saved && light && ws === "map" && (
            <MapWorkspace
              draft={project.value}
              setDraft={project.set}
              undo={project.undo}
              redo={project.redo}
              canUndo={project.canUndo}
              canRedo={project.canRedo}
              pending={pending}
              health={h}
              onError={setError}
              contentScene={lightsScene}
              space={space}
              setSpace={setSpace}
            />
          )}
          {saved && light && ws === "create" && (
            <CreateWorkspace
              project={project.value}
              setProject={project.set}
              editing={editingScene?.id ?? null}
              setEditing={setEditing}
              light={sceneSpace ? spaceLight(light, sceneSpace) : light}
              savedProject={saved.project}
              lightsScene={lightsScene}
              draft={draft}
              space={sceneSpace}
              setSpace={setSpace}
              signals={signals.data}
              sim={sim}
            />
          )}
          {saved && light && ws === "schedule" && (
            <ScheduleWorkspace
              project={project.value}
              setProject={project.set}
              savedProject={saved.project}
              light={light}
              schedule={schedule.data}
              dirty={projectDirty}
              signals={signals.data}
              previewMode={previewMode}
              onPreviewMode={setPreviewMode}
              onSimulate={(mode) => {
                sim.start(mode);
                goTo("live");
              }}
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
              health={h}
              schedule={schedule.data}
              sim={sim}
              signals={signals.data}
              space={space}
              setSpace={setSpace}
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
        </OnStripsContext.Provider>
      </NowPlayingContext.Provider>
    </div>
  );
}
