import { useCallback, useEffect, useRef, useState } from "react";
import { api, usePoll } from "./api";
import type { Health, LightState, Project } from "./types";
import { type DrawRequest, StageView } from "./StageView";
import { OutputPanel } from "./OutputPanel";
import { NodesPanel, Dot } from "./NodesPanel";
import { HealthPanel } from "./HealthPanel";
import { FixturesPanel } from "./FixturesPanel";
import { addFixture, moveFixture, pixelsForLength, polylineLength, removeFixture } from "./edit";
import type { ColorOrder } from "./types";

type Tab = "fixtures" | "nodes" | "output" | "health";
interface Check {
  errors: string[];
  warnings: string[];
}

const same = (a: Project | null, b: Project | null) => JSON.stringify(a) === JSON.stringify(b);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function App() {
  const [saved, setSaved] = useState<Project | null>(null);
  const [draft, setDraft] = useState<Project | null>(null);
  const [liveEdit, setLiveEdit] = useState(false);
  const [askLeave, setAskLeave] = useState(false);
  const [check, setCheck] = useState<Check>({ errors: [], warnings: [] });
  const [light, setLight] = useState<LightState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("fixtures");
  const [selected, setSelected] = useState<string | null>(null);
  const [draw, setDraw] = useState<DrawRequest | null>(null);
  const health = usePoll<Health>("/api/health", 1000);
  const dirty = !same(draft, saved);

  useEffect(() => {
    Promise.all([api.get<Project>("/api/project/saved"), api.get<LightState>("/api/state")])
      .then(([p, s]) => {
        setSaved(p);
        setDraft(p);
        setLight(s);
      })
      .catch((e: unknown) => setError(message(e)));
  }, []);

  // Check the draft, and in live-edit mode send it to the lights, shortly after each change.
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!draft) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api.post<Check>("/api/project/check", draft).then(setCheck).catch(() => undefined);
      if (liveEdit) api.put("/api/project?save=false", draft).catch((e: unknown) => setError(message(e)));
    }, 120);
  }, [draft, liveEdit]);

  const save = useCallback(() => {
    if (!draft) return;
    api
      .put("/api/project", draft)
      .then(() => {
        setSaved(draft);
        setError(null);
        setAskLeave(false);
      })
      .catch((e: unknown) => setError(message(e)));
  }, [draft]);

  const revert = () => {
    setDraft(saved);
    setSelected(null);
    setAskLeave(false);
    api.post("/api/project/revert", {}).catch(() => undefined);
  };

  const toggleLive = () => {
    if (liveEdit && dirty) setAskLeave(true);
    else setLiveEdit(!liveEdit);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        save();
      } else if (!typing && e.key === "Delete" && selected && draft) {
        setDraft(removeFixture(draft, selected));
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, selected, draft]);

  const startDraw = ({
    node,
    output,
    ledsPerM,
    name,
    ledType,
    colorOrder,
  }: {
    node: string;
    output: number;
    ledsPerM: number;
    name: string;
    ledType: string;
    colorOrder: ColorOrder;
  }) =>
    setDraw({
      label: `New strip on ${draft?.nodes.find((n) => n.id === node)?.name ?? node} output ${output}`,
      onCancel: () => setDraw(null),
      onDone: (points) => {
        setDraw(null);
        setDraft((d) => {
          if (!d) return d;
          const { project, id } = addFixture(d, {
            name,
            led_type: ledType,
            color_order: colorOrder,
            node,
            output,
            pixel_count: pixelsForLength(polylineLength(points), ledsPerM),
            points,
          });
          setSelected(id);
          return project;
        });
      },
    });

  const identify = (id: string | null) =>
    api.post("/api/identify", { fixture: id, seconds: 10 }).catch((e: unknown) => setError(message(e)));

  const offline = health.error !== null && health.data === null;
  const nodesOnline = health.data?.nodes.filter((n) => n.online).length ?? 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <header style={{ padding: "8px 16px", borderBottom: "1px solid #333", display: "flex", gap: 12, alignItems: "center" }}>
        <strong>Helioma</strong>
        {draft && <span style={{ opacity: 0.6 }}>{draft.name}</span>}
        <button onClick={save} disabled={!dirty} title="Ctrl+S">
          Save
        </button>
        <button onClick={revert} disabled={!dirty}>
          Revert
        </button>
        <label style={{ fontSize: 13 }} title="Send every change to the lights at once (Save still writes it to disk)">
          <input type="checkbox" checked={liveEdit} onChange={toggleLive} /> Live edit
        </label>
        {dirty && <span style={{ fontSize: 12, color: "#fc6" }}>{liveEdit ? "Unsaved, shown on the lights" : "Unsaved, lights unchanged"}</span>}
        <span style={{ marginLeft: "auto", fontSize: 13 }}>
          {health.data ? (
            <>
              <Dot ok={health.data.fps >= health.data.fps_target * 0.95} /> {health.data.fps.toFixed(0)} fps · {nodesOnline}/
              {health.data.nodes.length} nodes online
            </>
          ) : (
            <>
              <Dot ok={offline ? false : null} /> {offline ? "Engine not reachable" : "Connecting…"}
            </>
          )}
        </span>
      </header>
      {askLeave && (
        <div style={bar}>
          Leave live edit with unsaved changes? <button onClick={() => { save(); setLiveEdit(false); }}>Save</button>{" "}
          <button onClick={() => { revert(); setLiveEdit(false); }}>Revert</button>{" "}
          <button onClick={() => setAskLeave(false)}>Stay in live edit</button>
        </div>
      )}
      {health.data?.project_error && (
        <div style={{ ...bar, borderColor: "#e44" }}>
          Could not load the project file: {health.data.project_error}. Helioma is running an empty project until you fix
          the file and restart, or build a new project here and Save (the broken file is then kept as .json.bad).
        </div>
      )}
      {(error || check.errors.length > 0) && (
        <div style={{ ...bar, borderColor: "#e44" }}>
          {error && <div>{error}</div>}
          {check.errors.map((e) => (
            <div key={e}>Can't save: {e}</div>
          ))}
        </div>
      )}
      <main style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {draft && (
          <StageView
            project={draft}
            selected={selected}
            onSelect={(id) => {
              setSelected(id);
              if (id) setTab("fixtures");
            }}
            onMove={(id, dx, dy) => setDraft((d) => (d ? moveFixture(d, id, dx, dy) : d))}
            draw={draw}
          />
        )}
        {draft && light && (
          <aside style={{ width: 400, borderLeft: "1px solid #333", padding: 16, overflow: "auto" }}>
            <nav style={{ display: "flex", gap: 4, marginBottom: 12 }}>
              {(["fixtures", "nodes", "output", "health"] as const).map((t) => (
                <button key={t} onClick={() => setTab(t)} style={{ flex: 1, fontWeight: tab === t ? 700 : 400, textTransform: "capitalize" }}>
                  {t}
                </button>
              ))}
            </nav>
            {tab === "fixtures" && (
              <FixturesPanel draft={draft} onDraft={setDraft} selected={selected} onSelect={setSelected} onDraw={startDraw} onIdentify={identify} />
            )}
            {tab === "nodes" && <NodesPanel draft={draft} onDraft={setDraft} health={health.data} />}
            {tab === "output" && <OutputPanel state={light} onChange={setLight} />}
            {tab === "health" && <HealthPanel health={health.data} />}
            {check.warnings.length > 0 && (
              <ul style={{ paddingLeft: 18, fontSize: 12, color: "#fc6" }}>
                {check.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </main>
    </div>
  );
}

const bar = { padding: "6px 16px", borderBottom: "1px solid #fc6", fontSize: 13, background: "#1b1b12" } as const;
