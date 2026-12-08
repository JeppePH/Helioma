import { useEffect, useState } from "react";
import type { Project } from "./types";
import { StageView } from "./StageView";

export function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/project")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then(setProject)
      .catch((e) => setError(String(e)));
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <header style={{ padding: "8px 16px", borderBottom: "1px solid #333" }}>
        <strong>Helioma</strong> {project && <span style={{ opacity: 0.6 }}>· {project.name}</span>}
      </header>
      <main style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {error && <p style={{ padding: 16 }}>Engine not reachable: {error}</p>}
        {project && <StageView project={project} />}
        {project && (
          <aside style={{ width: 320, borderLeft: "1px solid #333", padding: 16, overflow: "auto" }}>
            <h3 style={{ marginTop: 0 }}>Patch</h3>
            <table style={{ width: "100%", fontSize: 13 }}>
              <thead>
                <tr><th align="left">Fixture</th><th>Node</th><th>Out</th><th>Px</th></tr>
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
          </aside>
        )}
      </main>
    </div>
  );
}
