import { useState } from "react";
import { api, usePoll } from "./api";
import type { DiscoveredNode, NetInterface, Node, Project, Settings } from "./types";

/** Network card picker, nodes found by ArtPoll, and the project's nodes with their ArtSync setting. */
export function NodesPanel({ project, onProject }: { project: Project; onProject: (p: Project) => void }) {
  const interfaces = usePoll<NetInterface[]>("/api/interfaces", 10000);
  const settings = usePoll<Settings>("/api/settings", 10000);
  const found = usePoll<DiscoveredNode[]>("/api/discovery", 2000);
  const [error, setError] = useState<string | null>(null);

  const run = <T,>(p: Promise<T>, then: (v: T) => void) =>
    p.then((v) => {
      then(v);
      setError(null);
    }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  const pickInterface = (ip: string) =>
    run(api.put<Settings>("/api/settings", { interface: ip === "" ? null : ip }), settings.setData);

  const addNode = (d: DiscoveredNode) =>
    run(
      api.post<Project>("/api/nodes", {
        name: d.short_name || d.ip,
        ip: d.ip,
        universes_per_output: d.suggested_universes_per_output,
        first_universe: d.suggested_first_universe,
      }),
      (p) => {
        onProject(p);
        found.reload();
      },
    );

  const setSync = (n: Node, sync: boolean) => run(api.patch<Project>(`/api/nodes/${n.id}`, { sync }), onProject);

  return (
    <section>
      <h4 style={h}>Network card for Art-Net</h4>
      <select
        value={settings.data?.interface ?? ""}
        onChange={(e) => pickInterface(e.target.value)}
        style={{ width: "100%" }}
      >
        <option value="">All cards (let Windows choose)</option>
        {interfaces.data?.map((i) => (
          <option key={i.ip} value={i.ip}>
            {i.name}: {i.ip} / {i.netmask}
          </option>
        ))}
      </select>
      <p style={hint}>Pick the card on the node network (LightNodes default to 2.0.0.x / 255.0.0.0).</p>

      <h4 style={h}>Found on the network</h4>
      {found.data?.length === 0 && <p style={hint}>No replies to ArtPoll yet. It goes out every 3 seconds.</p>}
      <table style={table}>
        <tbody>
          {found.data?.map((d) => (
            <tr key={d.ip}>
              <td>
                <Dot ok={d.online} /> {d.short_name || "(no name)"}
                <div style={hint}>
                  {d.ip} · {d.universes.length} universes · fw {d.firmware}
                </div>
              </td>
              <td align="right">
                {d.project_node ? (
                  <span style={hint}>in project</span>
                ) : (
                  <button onClick={() => addNode(d)}>Add</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h4 style={h}>Nodes in the project</h4>
      <table style={table}>
        <thead>
          <tr>
            <th align="left">Node</th>
            <th>UPO</th>
            <th title="Send ArtSync after each frame. Only for nodes set to Sync mode.">ArtSync</th>
          </tr>
        </thead>
        <tbody>
          {project.nodes.map((n) => (
            <tr key={n.id}>
              <td>
                {n.name}
                <div style={hint}>{n.ip}</div>
              </td>
              <td align="center">{n.universes_per_output}</td>
              <td align="center">
                <input type="checkbox" checked={n.sync} onChange={(e) => setSync(n, e.target.checked)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={hint}>
        ArtSync is off by default: the node shows the latest frame at its own rate. Turn it on only for nodes in
        Sync mode.
      </p>
      {error && <p style={{ color: "#f77" }}>{error}</p>}
    </section>
  );
}

export function Dot({ ok }: { ok: boolean | null }) {
  const color = ok === null ? "#777" : ok ? "#4c4" : "#e44";
  return <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: color }} />;
}

const h = { margin: "16px 0 6px" } as const;
const hint = { opacity: 0.6, fontSize: 12 } as const;
const table = { width: "100%", fontSize: 13, borderSpacing: "0 4px" } as const;
