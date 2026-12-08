import { useState } from "react";
import { api, usePoll } from "./api";
import { addNode, removeNode, updateNode } from "./edit";
import type { DiscoveredNode, Health, NetInterface, Node, Project, Settings } from "./types";

interface Props {
  draft: Project;
  onDraft: (p: Project) => void;
  health: Health | null;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Network card, nodes found by ArtPoll, adding nodes by IP, and editing the project's nodes. */
export function NodesPanel({ draft, onDraft, health }: Props) {
  const interfaces = usePoll<NetInterface[]>("/api/interfaces", 10000);
  const settings = usePoll<Settings>("/api/settings", 10000);
  const found = usePoll<DiscoveredNode[]>("/api/discovery", 2000);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", ip: "", upo: 2, first: 0 });

  const pickInterface = (ip: string) =>
    api
      .put<Settings>("/api/settings", { interface: ip === "" ? null : ip })
      .then((s) => {
        settings.setData(s);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  const ipTaken = (ip: string) => draft.nodes.some((n) => n.ip === ip);
  const formError = !IPV4.test(form.ip) ? "Enter an IPv4 address" : ipTaken(form.ip) ? "Already in the project" : null;

  const addManual = () => {
    if (formError) return;
    onDraft(
      addNode(draft, {
        name: form.name || form.ip,
        ip: form.ip,
        universes_per_output: form.upo,
        first_universe: form.first,
        sync: false,
      }),
    );
    setForm({ ...form, name: "", ip: "" });
  };

  const addFound = (d: DiscoveredNode) =>
    onDraft(
      addNode(draft, {
        name: d.short_name || d.ip,
        ip: d.ip,
        universes_per_output: d.suggested_universes_per_output,
        first_universe: d.suggested_first_universe,
        sync: false,
      }),
    );

  const set = (n: Node, change: Partial<Node>) => onDraft(updateNode(draft, n.id, change));
  const strips = (n: Node) => draft.fixtures.filter((f) => f.patch.node === n.id).length;

  return (
    <section>
      <h4 style={h}>Add a node by IP</h4>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        <input placeholder="IP, e.g. 192.168.1.201" value={form.ip} onChange={(e) => setForm({ ...form, ip: e.target.value.trim() })} />
        <input placeholder="Name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <label style={small}>
          Universes per output{" "}
          <select value={form.upo} onChange={(e) => setForm({ ...form, upo: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label style={small}>
          First universe{" "}
          <input
            type="number"
            min={0}
            style={{ width: 56 }}
            value={form.first}
            onChange={(e) => setForm({ ...form, first: Math.max(0, Number(e.target.value)) })}
          />
        </label>
      </div>
      <button onClick={addManual} disabled={formError !== null} style={{ marginTop: 6 }}>
        Add node
      </button>
      {form.ip && formError && <span style={{ ...small, marginLeft: 8, color: "#fc6" }}>{formError}</span>}
      <p style={hint}>Use the same universes per output and first universe as the node's own settings.</p>

      <h4 style={h}>Nodes in the project</h4>
      {draft.nodes.length === 0 && <p style={hint}>None yet.</p>}
      {draft.nodes.map((n) => (
        <div key={n.id} style={card}>
          <div style={{ display: "flex", gap: 6 }}>
            <input value={n.name} onChange={(e) => set(n, { name: e.target.value })} style={{ flex: 1 }} />
            <button
              onClick={() => onDraft(removeNode(draft, n.id))}
              title={strips(n) > 0 ? `Also removes its ${strips(n)} strip(s)` : "Remove node"}
            >
              Remove
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 6, ...small }}>
            <label>
              IP <input value={n.ip} onChange={(e) => set(n, { ip: e.target.value.trim() })} style={{ width: 120 }} />
            </label>
            <label>
              Universes/output{" "}
              <select value={n.universes_per_output} onChange={(e) => set(n, { universes_per_output: Number(e.target.value) })}>
                {[1, 2, 3, 4].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              First universe{" "}
              <input
                type="number"
                min={0}
                style={{ width: 56 }}
                value={n.first_universe}
                onChange={(e) => set(n, { first_universe: Math.max(0, Number(e.target.value)) })}
              />
            </label>
            <label title="Send ArtSync after each frame. Only for nodes set to Sync mode.">
              <input type="checkbox" checked={n.sync} onChange={(e) => set(n, { sync: e.target.checked })} /> ArtSync
            </label>
          </div>
          {!IPV4.test(n.ip) && <div style={{ ...small, color: "#fc6" }}>Not a valid IPv4 address</div>}
          <NodeStatus
            node={n}
            found={found.data?.find((d) => d.ip === n.ip) ?? null}
            health={health?.nodes.find((h) => h.id === n.id) ?? null}
            onUse={(d) =>
              set(n, { universes_per_output: d.suggested_universes_per_output, first_universe: d.suggested_first_universe })
            }
            onRenamed={found.reload}
            onError={setError}
          />
        </div>
      ))}

      <h4 style={h}>Found on the network</h4>
      {found.data?.length === 0 && (
        <p style={hint}>No replies to ArtPoll yet. It goes out every 3 seconds; you can also add a node by IP above.</p>
      )}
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
                {ipTaken(d.ip) ? <span style={hint}>in project</span> : <button onClick={() => addFound(d)}>Add</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h4 style={h}>Network card for Art-Net</h4>
      <select value={settings.data?.interface ?? ""} onChange={(e) => pickInterface(e.target.value)} style={{ width: "100%" }}>
        <option value="">All cards (let Windows choose)</option>
        {interfaces.data?.map((i) => (
          <option key={i.ip} value={i.ip}>
            {i.name}: {i.ip} / {i.netmask}
          </option>
        ))}
      </select>
      <p style={hint}>Pick the card on the same network as the nodes, so ArtPoll goes out there. Applies at once.</p>
      {error && <p style={{ color: "#f77" }}>{error}</p>}
    </section>
  );
}

const range = (u: number[]) => (u.length === 0 ? "none" : u.length === 1 ? `${u[0]}` : `${u[0]}-${u[u.length - 1]}`);

/** What the node itself reports (ArtPollReply), plus tools that talk to it over Art-Net. */
function NodeStatus({
  node,
  found,
  health,
  onUse,
  onRenamed,
  onError,
}: {
  node: Node;
  found: DiscoveredNode | null;
  health: Health["nodes"][number] | null;
  onUse: (d: DiscoveredNode) => void;
  onRenamed: () => void;
  onError: (e: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [locating, setLocating] = useState(false);
  const call = (p: Promise<unknown>) => p.then(() => onError(null)).catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const online = found ? found.online : (health?.online ?? null);

  return (
    <div style={{ marginTop: 6, ...small }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Dot ok={online} />
        <span style={{ flex: 1 }}>
          {found
            ? `${online ? "Online" : "No reply"} as "${found.short_name}"${found.node_report ? ` · ${found.node_report}` : ""}`
            : "Not found by ArtPoll yet"}
        </span>
        <button onClick={() => setOpen(!open)}>{open ? "Less" : "Node tools"}</button>
      </div>
      {found && found.universes_match === false && (
        <div style={{ color: "#fc6", marginTop: 4 }}>
          The node reports universes {range(found.universes)}, but Helioma sends {range(found.expected_universes)}.{" "}
          <button onClick={() => onUse(found)}>
            Use the node's settings ({found.suggested_universes_per_output}/output, first {found.suggested_first_universe})
          </button>
        </div>
      )}
      {health && health.errors > 0 && <div style={{ color: "#f77" }}>{health.errors} send errors: {health.last_error}</div>}
      {open && (
        <div style={{ marginTop: 6, display: "grid", gap: 6 }}>
          {found && (
            <div style={hint}>
              {found.long_name} · firmware {found.firmware} · MAC {found.mac} · reports {found.universes.length} universes (
              {range(found.universes)})
            </div>
          )}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <a href={`http://${node.ip}/`} target="_blank" rel="noreferrer" style={{ color: "#8bf" }}>
              Open the node's web page
            </a>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button
              title="Light every fixture on this node white for 10 s, everything else dark"
              onClick={() => call(api.post("/api/identify", { node: node.id, seconds: 10 }))}
            >
              Light its fixtures
            </button>
            <button
              title="Ask the node to flash its status LED (ArtAddress locate)"
              onClick={() => {
                call(api.post(`/api/node-tools/${node.ip}/locate`, { on: !locating }));
                setLocating(!locating);
              }}
            >
              {locating ? "Stop locate" : "Locate (flash its LED)"}
            </button>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <input placeholder="New name on the node" maxLength={17} value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} />
            <button
              disabled={name.trim() === ""}
              title="Writes the name into the node with ArtAddress. Universes and other settings are not changed."
              onClick={() => {
                call(api.post(`/api/node-tools/${node.ip}/rename`, { short_name: name.trim() }).then(onRenamed));
                setName("");
              }}
            >
              Rename node
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Dot({ ok }: { ok: boolean | null }) {
  const color = ok === null ? "#777" : ok ? "#4c4" : "#e44";
  return <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: color }} />;
}

const h = { margin: "16px 0 6px" } as const;
const hint = { opacity: 0.6, fontSize: 12 } as const;
const small = { fontSize: 12 } as const;
const table = { width: "100%", fontSize: 13, borderSpacing: "0 4px" } as const;
const card = { border: "1px solid #333", borderRadius: 4, padding: 8, marginBottom: 8 } as const;
