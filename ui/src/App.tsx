import { useEffect, useState } from "react";
import { api, usePoll } from "./api";
import type { Health, LightState, Project } from "./types";
import { StageView } from "./StageView";
import { OutputPanel } from "./OutputPanel";
import { NodesPanel, Dot } from "./NodesPanel";
import { HealthPanel } from "./HealthPanel";

type Tab = "output" | "nodes" | "health" | "patch";

export function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [light, setLight] = useState<LightState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("output");
  const health = usePoll<Health>("/api/health", 1000);

  useEffect(() => {
    Promise.all([api.get<Project>("/api/project"), api.get<LightState>("/api/state")])
      .then(([p, s]) => {
        setProject(p);
        setLight(s);
      })
      .catch((e: unknown) => setError(String(e)));
  }, []);

  const offline = health.error !== null && health.data === null;
  const nodesOnline = health.data?.nodes.filter((n) => n.online).length ?? 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <header style={{ padding: "8px 16px", borderBottom: "1px solid #333", display: "flex", gap: 16 }}>
        <strong>Helioma</strong>
        {project && <span style={{ opacity: 0.6 }}>{project.name}</span>}
        <span style={{ marginLeft: "auto", fontSize: 13 }}>
          {health.data ? (
            <>
              <Dot ok={health.data.fps >= health.data.fps_target * 0.95} /> {health.data.fps.toFixed(0)} fps ·{" "}
              {nodesOnline}/{health.data.nodes.length} nodes online
            </>
          ) : (
            <>
              <Dot ok={offline ? false : null} /> {offline ? "Engine not reachable" : "Connecting…"}
            </>
          )}
        </span>
      </header>
      <main style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {error && <p style={{ padding: 16 }}>Engine not reachable: {error}</p>}
        {project && <StageView project={project} />}
        {project && light && (
          <aside style={{ width: 360, borderLeft: "1px solid #333", padding: 16, overflow: "auto" }}>
            <nav style={{ display: "flex", gap: 4, marginBottom: 12 }}>
              {(["output", "nodes", "health", "patch"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  style={{ flex: 1, fontWeight: tab === t ? 700 : 400, textTransform: "capitalize" }}
                >
                  {t}
                </button>
              ))}
            </nav>
            {tab === "output" && <OutputPanel state={light} onChange={setLight} />}
            {tab === "nodes" && <NodesPanel project={project} onProject={setProject} />}
            {tab === "health" && <HealthPanel health={health.data} />}
            {tab === "patch" && <PatchTable project={project} />}
          </aside>
        )}
      </main>
    </div>
  );
}

function PatchTable({ project }: { project: Project }) {
  return (
    <table style={{ width: "100%", fontSize: 13 }}>
      <thead>
        <tr>
          <th align="left">Fixture</th>
          <th>Node</th>
          <th>Out</th>
          <th>Px</th>
        </tr>
      </thead>
      <tbody>
        {project.fixtures.map((f) => (
          <tr key={f.id}>
            <td>{f.name}</td>
            <td align="center">{f.patch.node}</td>
            <td align="center">{f.patch.output}</td>
            <td align="center">{f.pixel_count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
