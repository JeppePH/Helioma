import { useEffect, useMemo, useState } from "react";
import { api, usePoll } from "../api";
import {
  addFixture,
  addNode,
  duplicateFixture,
  firstFreeOutput,
  moveFixture,
  nextStartPixel,
  outputCapacity,
  outputUniverses,
  polylineLength,
  removeFixture,
  removeNode,
  repackOutput,
  reverseFixture,
  stripsOn,
  updateFixture,
  updateNode,
  updatePatch,
  updateShape,
} from "../edit";
import { useContent, type PreviewMap } from "../preview";
import { replaceFixture, rotateFixture, setStripLength } from "../transform";
import type { DiscoveredNode, Fixture, Health, NetInterface, Node, Project, Scene, Settings, Shape } from "../types";
import { ColorOrderSelect, CornerSelect, Dot, NumberInput } from "../ui";
import { MapCanvas, type NewFixture, type Tool, type ToolOptions } from "./MapCanvas";

interface Props {
  draft: Project;
  setDraft: (p: Project | ((p: Project) => Project), mergeKey?: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  preview: PreviewMap | null;
  pending: Set<string>;
  health: Health | null;
  onError: (e: string | null) => void;
  /** The scene being edited, drawn under the LEDs. */
  scene: Scene;
}

type Target = { node: string; output: number };
type Selection = { kind: "fixture"; id: string } | { kind: "node"; id: string } | null;

const DENSITIES = [30, 60, 96, 120, 144];
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function MapWorkspace({ draft, setDraft, undo, redo, canUndo, canRedo, preview, pending, health, onError, scene }: Props) {
  const [showContent, setShowContent] = useState(() => localStorage.getItem("showContent") !== "0");
  useEffect(() => localStorage.setItem("showContent", showContent ? "1" : "0"), [showContent]);
  const content = useContent(scene, showContent);
  const [sel, setSel] = useState<Selection>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [fit, setFit] = useState(0);
  const [identifyOnSelect, setIdentifyOnSelect] = useState(() => localStorage.getItem("identifyOnSelect") !== "0");
  const [opts, setOpts] = useState<ToolOptions>(() => {
    try {
      return JSON.parse(localStorage.getItem("toolOptions") ?? "") as ToolOptions;
    } catch {
      return { ledsPerM: 120, matrix: { cols: 16, rows: 16, pitch: 1, serpentine: true, vertical: false }, ring: { pixels: 24, diameter: 6.6 } };
    }
  });
  useEffect(() => localStorage.setItem("toolOptions", JSON.stringify(opts)), [opts]);
  useEffect(() => localStorage.setItem("identifyOnSelect", identifyOnSelect ? "1" : "0"), [identifyOnSelect]);
  const found = usePoll<DiscoveredNode[]>("/api/discovery", 2000);

  // Draw onto the picked output, or the first one with room.
  const active = target && draft.nodes.some((n) => n.id === target.node) ? target : firstFreeOutput(draft);
  const activeNode = draft.nodes.find((n) => n.id === active?.node);
  const capacityLeft = active && activeNode ? outputCapacity(activeNode) - nextStartPixel(draft, active.node, active.output) : undefined;
  const selectedFixture = sel?.kind === "fixture" ? (draft.fixtures.find((f) => f.id === sel.id) ?? null) : null;
  const selectedNode = sel?.kind === "node" ? (draft.nodes.find((n) => n.id === sel.id) ?? null) : null;

  // Light the selected fixture on the real LEDs.
  useEffect(() => {
    if (!identifyOnSelect) return;
    const id = selectedFixture?.id;
    if (id && !pending.has(id)) {
      api.post("/api/identify", { fixture: id, seconds: 15 }).catch(() => undefined);
      return () => void api.post("/api/identify", { fixture: null }).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFixture?.id, identifyOnSelect]);

  const create = (f: NewFixture) => {
    if (!active) {
      onError("Add a node first: + Node in the left panel.");
      return;
    }
    const r = addFixture(draft, { ...f, node: active.node, output: active.output });
    setDraft(r.project);
    setSel({ kind: "fixture", id: r.id });
    if (tool === "matrix" || tool === "ring") setTool("select");
  };

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (mod && e.key.toLowerCase() === "d" && selectedFixture) {
        e.preventDefault();
        const r = duplicateFixture(draft, selectedFixture.id);
        setDraft(r.project);
        setSel({ kind: "fixture", id: r.id });
      } else if (mod) {
        return;
      } else if (e.key === "Delete" || (e.key === "Backspace" && tool === "select")) {
        if (selectedFixture) {
          setDraft((p) => removeFixture(p, selectedFixture.id));
          setSel(null);
        }
      } else if (e.key.startsWith("Arrow") && selectedFixture) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const [dx, dy] = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key] ?? [0, 0];
        setDraft((p) => moveFixture(p, selectedFixture.id, dx, dy), `nudge-${selectedFixture.id}`);
      } else if (e.key === "v") setTool("select");
      else if (e.key === "s") setTool("strip");
      else if (e.key === "m") setTool("matrix");
      else if (e.key === "o") setTool("ring");
      else if (e.key === "f") setFit((n) => n + 1);
      else if (e.key === "r" && selectedFixture) setDraft((p) => reverseFixture(p, selectedFixture.id));
      else if (e.key === "Escape") {
        if (tool !== "select") setTool("select");
        else setSel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="workspace">
      <aside className="side">
        <OutputsTree
          draft={draft}
          setDraft={setDraft}
          active={active}
          onActive={(t) => {
            setTarget(t);
            setSel(null);
          }}
          sel={sel}
          onSel={setSel}
          found={found.data ?? []}
          health={health}
        />
      </aside>

      <div className="center">
        <div className="toolbar">
          <ToolButton tool="select" cur={tool} set={setTool} label="Select" k="V" />
          <ToolButton tool="strip" cur={tool} set={setTool} label="Strip" k="S" />
          <ToolButton tool="matrix" cur={tool} set={setTool} label="Matrix" k="M" />
          <ToolButton tool="ring" cur={tool} set={setTool} label="Ring" k="O" />
          <span className="sep" />
          <span className="small muted" style={{ whiteSpace: "nowrap" }}>Draws to</span>
          <select
            value={active ? `${active.node}|${active.output}` : ""}
            onChange={(e) => {
              const [node, output] = e.target.value.split("|");
              setTarget({ node, output: Number(output) });
            }}
            disabled={!active}
          >
            {!active && <option value="">no node yet</option>}
            {draft.nodes.flatMap((n) =>
              Array.from({ length: 8 }, (_, i) => i + 1).map((o) => (
                <option key={`${n.id}|${o}`} value={`${n.id}|${o}`}>
                  {n.name} · Out {o} ({nextStartPixel(draft, n.id, o)}/{outputCapacity(n)} px)
                </option>
              )),
            )}
          </select>
          <span className="sep" />
          <button className="ghost" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
            ↶
          </button>
          <button className="ghost" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Y)">
            ↷
          </button>
          <button className="ghost" onClick={() => setFit((n) => n + 1)} title="Fit to view (F)">
            Fit
          </button>
          <label className="switch small" title="Light the selected fixture white on the real LEDs">
            <input type="checkbox" checked={identifyOnSelect} onChange={(e) => setIdentifyOnSelect(e.target.checked)} />
            Identify
          </label>
          <label className="switch small" title="Show the generated content under the LEDs">
            <input type="checkbox" checked={showContent} onChange={(e) => setShowContent(e.target.checked)} />
            Content
          </label>
        </div>
        {tool !== "select" && <ToolOptionsBar tool={tool} opts={opts} setOpts={setOpts} />}
        {draft.nodes.length === 0 && (
          <div className="empty" style={{ position: "absolute", top: "40%", left: 0, right: 0, zIndex: 1, pointerEvents: "none" }}>
            Start by adding a node: <b>+ Node</b> on the left. Then pick an output and draw strips here.
          </div>
        )}
        <MapCanvas
          project={draft}
          preview={preview}
          selected={selectedFixture?.id ?? null}
          onSelect={(id) => setSel(id ? { kind: "fixture", id } : null)}
          onMove={(id, dx, dy, key) => setDraft((p) => moveFixture(p, id, dx, dy), key)}
          tool={tool}
          options={opts}
          onCreate={create}
          onToolDone={() => setTool("select")}
          fitSignal={fit}
          pending={pending}
          capacityLeft={capacityLeft}
          onReplace={(f, key) => setDraft((p) => replaceFixture(p, f), key)}
          content={content}
          contentAlpha={0.45}
        />
        {activeNode && active && tool !== "select" && (
          <div className="hud" style={{ bottom: 40 }}>
            New fixtures go to <b style={{ color: "var(--accent)" }}>{activeNode.name} · Out {active.output}</b>, starting at pixel{" "}
            {nextStartPixel(draft, active.node, active.output)} (universe {outputUniverses(activeNode, active.output).join(", ")})
          </div>
        )}
      </div>

      <aside className="side right">
        {selectedFixture ? (
          <FixtureInspector
            key={selectedFixture.id}
            f={selectedFixture}
            draft={draft}
            setDraft={setDraft}
            pending={pending.has(selectedFixture.id)}
            onClose={() => setSel(null)}
            onSelect={(id) => setSel({ kind: "fixture", id })}
          />
        ) : selectedNode ? (
          <NodeInspector
            key={selectedNode.id}
            node={selectedNode}
            draft={draft}
            setDraft={setDraft}
            found={found.data?.find((d) => d.ip === selectedNode.ip) ?? null}
            health={health?.nodes.find((h) => h.id === selectedNode.id) ?? null}
            onRemoved={() => setSel(null)}
            onRenamed={found.reload}
            onError={onError}
          />
        ) : (
          <Help draft={draft} />
        )}
      </aside>
    </div>
  );
}

function ToolButton({ tool, cur, set, label, k }: { tool: Tool; cur: Tool; set: (t: Tool) => void; label: string; k: string }) {
  return (
    <button className={cur === tool ? "on" : "ghost"} onClick={() => set(tool)} title={`${label} (${k})`}>
      {label}
    </button>
  );
}

function ToolOptionsBar({ tool, opts, setOpts }: { tool: Tool; opts: ToolOptions; setOpts: (o: ToolOptions) => void }) {
  if (tool === "strip")
    return (
      <div className="toolopts">
        LEDs per metre
        {DENSITIES.map((d) => (
          <button key={d} className={opts.ledsPerM === d ? "on" : "ghost"} onClick={() => setOpts({ ...opts, ledsPerM: d })}>
            {d}
          </button>
        ))}
        <NumberInput value={opts.ledsPerM} min={1} width={56} onChange={(v) => setOpts({ ...opts, ledsPerM: v })} />
      </div>
    );
  if (tool === "matrix") {
    const m = opts.matrix;
    const set = (c: Partial<ToolOptions["matrix"]>) => setOpts({ ...opts, matrix: { ...m, ...c } });
    return (
      <div className="toolopts">
        <NumberInput value={m.cols} min={1} width={48} onChange={(v) => set({ cols: Math.round(v) })} /> ×
        <NumberInput value={m.rows} min={1} width={48} onChange={(v) => set({ rows: Math.round(v) })} /> pixels, pitch
        <NumberInput value={m.pitch} min={0.1} step={0.1} width={56} onChange={(v) => set({ pitch: v })} /> cm
        <label className="row">
          <input type="checkbox" checked={m.serpentine} onChange={(e) => set({ serpentine: e.target.checked })} /> zig-zag
        </label>
        <label className="row">
          <input type="checkbox" checked={m.vertical} onChange={(e) => set({ vertical: e.target.checked })} /> wired in columns
        </label>
      </div>
    );
  }
  if (tool === "ring")
    return (
      <div className="toolopts">
        <NumberInput value={opts.ring.pixels} min={1} width={56} onChange={(v) => setOpts({ ...opts, ring: { ...opts.ring, pixels: Math.round(v) } })} />{" "}
        LEDs, diameter
        <NumberInput value={opts.ring.diameter} min={0.5} step={0.1} width={60} onChange={(v) => setOpts({ ...opts, ring: { ...opts.ring, diameter: v } })} /> cm
      </div>
    );
  return null;
}

function OutputsTree({
  draft,
  setDraft,
  active,
  onActive,
  sel,
  onSel,
  found,
  health,
}: {
  draft: Project;
  setDraft: Props["setDraft"];
  active: Target | null;
  onActive: (t: Target) => void;
  sel: Selection;
  onSel: (s: Selection) => void;
  found: DiscoveredNode[];
  health: Health | null;
}) {
  const [adding, setAdding] = useState(draft.nodes.length === 0);
  const [showEmpty, setShowEmpty] = useState<Record<string, boolean>>({});
  const newFound = found.filter((d) => !draft.nodes.some((n) => n.ip === d.ip));

  return (
    <>
      <div className="section">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 className="grow" style={{ margin: 0 }}>
            Nodes and outputs
          </h3>
          <button onClick={() => setAdding(!adding)}>{adding ? "Close" : "+ Node"}</button>
        </div>
        {adding && (
          <AddNode
            draft={draft}
            found={newFound}
            onAdd={(n) => {
              setDraft((p) => addNode(p, n));
              setAdding(false);
            }}
          />
        )}
        {!adding && newFound.length > 0 && (
          <div className="small warn" style={{ cursor: "pointer" }} onClick={() => setAdding(true)}>
            {newFound.length} node(s) found on the network. Click to add.
          </div>
        )}
      </div>
      {draft.nodes.map((n) => {
        const h = health?.nodes.find((x) => x.id === n.id);
        const outs = Array.from({ length: 8 }, (_, i) => i + 1);
        const anyEmptyHidden = outs.some((o) => stripsOn(draft, n.id, o).length === 0);
        return (
          <div key={n.id} style={{ padding: "6px 4px" }}>
            <div className={`tree-node ${sel?.kind === "node" && sel.id === n.id ? "sel" : ""}`} onClick={() => onSel({ kind: "node", id: n.id })}>
              <Dot ok={h?.online ?? null} title={h?.online ? "Online" : h?.online === false ? "No reply" : "Not seen yet"} />
              <b className="grow">{n.name}</b>
              <span className="small muted">{n.ip}</span>
            </div>
            {outs.map((o) => {
              const list = stripsOn(draft, n.id, o);
              const isActive = active?.node === n.id && active.output === o;
              if (list.length === 0 && !isActive && !showEmpty[n.id]) return null;
              const used = nextStartPixel(draft, n.id, o);
              const cap = outputCapacity(n);
              return (
                <div key={o}>
                  <div className={`tree-out ${isActive ? "active" : ""}`} onClick={() => onActive({ node: n.id, output: o })} title="Click to draw new fixtures onto this output">
                    <div className="row">
                      <span className="grow">Out {o}</span>
                      <span className={`small ${used > cap ? "bad" : "muted"}`}>
                        {used}/{cap} px
                      </span>
                    </div>
                    <div className="bar">
                      <div style={{ width: `${Math.min(100, (used / cap) * 100)}%`, background: used > cap ? "var(--bad)" : undefined }} />
                    </div>
                  </div>
                  {list.map((f) => (
                    <div key={f.id} className={`tree-fix ${sel?.kind === "fixture" && sel.id === f.id ? "sel" : ""}`} onClick={() => onSel({ kind: "fixture", id: f.id })}>
                      <span className="grow">{f.name}</span>
                      <span className="small muted">{f.pixel_count}</span>
                    </div>
                  ))}
                </div>
              );
            })}
            {anyEmptyHidden && (
              <button className="ghost small" style={{ marginLeft: 16 }} onClick={() => setShowEmpty({ ...showEmpty, [n.id]: !showEmpty[n.id] })}>
                {showEmpty[n.id] ? "Hide empty outputs" : "Show all 8 outputs"}
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

function AddNode({ draft, found, onAdd }: { draft: Project; found: DiscoveredNode[]; onAdd: (n: Omit<Node, "id">) => void }) {
  const [ip, setIp] = useState("");
  const [name, setName] = useState("");
  const [upo, setUpo] = useState(2);
  const [first, setFirst] = useState(0);
  const taken = draft.nodes.some((n) => n.ip === ip);
  const ok = IPV4.test(ip) && !taken;
  return (
    <div className="card" style={{ display: "grid", gap: 8 }}>
      {found.length > 0 && (
        <div>
          <div className="small muted" style={{ marginBottom: 4 }}>
            Found on the network
          </div>
          {found.map((d) => (
            <div key={d.ip} className="row" style={{ marginBottom: 4 }}>
              <Dot ok={d.online} />
              <span className="grow">
                {d.short_name || d.ip} <span className="small muted">{d.ip}</span>
              </span>
              <button
                className="primary"
                onClick={() =>
                  onAdd({ name: d.short_name || d.ip, ip: d.ip, universes_per_output: d.suggested_universes_per_output, first_universe: d.suggested_first_universe, sync: false })
                }
              >
                Add
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="small muted">Or by IP address</div>
      <input autoFocus placeholder="192.168.1.201" value={ip} onChange={(e) => setIp(e.target.value.trim())} onKeyDown={(e) => e.key === "Enter" && ok && onAdd({ name: name || ip, ip, universes_per_output: upo, first_universe: first, sync: false })} />
      <input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <div className="row small">
        Universes/output
        <select value={upo} onChange={(e) => setUpo(Number(e.target.value))}>
          {[1, 2, 3, 4].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        First
        <NumberInput value={first} min={0} width={52} onChange={setFirst} />
      </div>
      <button className="primary" disabled={!ok} onClick={() => onAdd({ name: name || ip, ip, universes_per_output: upo, first_universe: first, sync: false })}>
        Add node
      </button>
      {ip && !ok && <span className="small warn">{taken ? "Already added" : "Enter an IPv4 address"}</span>}
    </div>
  );
}

function FixtureInspector({
  f,
  draft,
  setDraft,
  pending,
  onClose,
  onSelect,
}: {
  f: Fixture;
  draft: Project;
  setDraft: Props["setDraft"];
  pending: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const shape: Shape = f.shape ?? { kind: "polyline" };
  const set = (c: Partial<Fixture>, key?: string) => setDraft((p) => updateFixture(p, f.id, c), key);
  const setShape = (s: Shape) => setDraft((p) => updateShape(p, f.id, s), `shape-${f.id}`);
  const node = draft.nodes.find((n) => n.id === f.patch.node);
  const start = f.patch.start_pixel ?? 0;
  const len = polylineLength(f.points);
  const unis = node ? outputUniverses(node, f.patch.output) : [];
  const firstUni = node ? node.first_universe + (f.patch.output - 1) * node.universes_per_output + Math.floor(start / 170) : 0;
  const lastUni = node ? node.first_universe + (f.patch.output - 1) * node.universes_per_output + Math.floor((start + f.pixel_count - 1) / 170) : 0;
  const over = node ? start + f.pixel_count > outputCapacity(node) : false;

  return (
    <>
      <div className="section">
        <div className="row">
          <input className="grow" value={f.name} onChange={(e) => set({ name: e.target.value }, `name-${f.id}`)} style={{ fontWeight: 600 }} />
          <button className="ghost" onClick={onClose} title="Esc">
            ✕
          </button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {shape.kind === "matrix" ? `Matrix ${shape.cols} × ${shape.rows}` : shape.kind === "ring" ? "Ring" : `Strip, ${(len / 100).toFixed(2)} m`} ·{" "}
          {f.pixel_count} px · universe {firstUni}
          {lastUni !== firstUni ? `-${lastUni}` : ""}
          {pending && <span className="warn"> · not on the lights yet</span>}
        </div>
        {over && <div className="small bad">Runs past the end of this output ({unis.length * 170} px). Use another output or fewer pixels.</div>}
      </div>

      <div className="section">
        <h3>Patch</h3>
        <div className="grid2">
          <label>Node</label>
          <select value={f.patch.node} onChange={(e) => setDraft((p) => updatePatch(p, f.id, { node: e.target.value, start_pixel: nextStartPixel(p, e.target.value, f.patch.output) }))}>
            {draft.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
          <label>Output</label>
          <select value={f.patch.output} onChange={(e) => setDraft((p) => updatePatch(p, f.id, { output: Number(e.target.value), start_pixel: nextStartPixel(removeFixture(p, f.id), f.patch.node, Number(e.target.value)) }))}>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((o) => (
              <option key={o} value={o}>
                Out {o}
              </option>
            ))}
          </select>
          <label>Start pixel</label>
          <div className="row">
            <NumberInput value={start} min={0} onChange={(v) => setDraft((p) => updatePatch(p, f.id, { start_pixel: Math.round(v) }), `start-${f.id}`)} />
            <button className="ghost small" title="Close gaps: fixtures on this output follow each other" onClick={() => setDraft((p) => repackOutput(p, f.patch.node, f.patch.output))}>
              Pack output
            </button>
          </div>
          <label>Pixels</label>
          {shape.kind === "matrix" ? (
            <span>{f.pixel_count}</span>
          ) : (
            <div className="row">
              <NumberInput value={f.pixel_count} min={1} onChange={(v) => set({ pixel_count: Math.round(v) }, `px-${f.id}`)} />
              {shape.kind === "polyline" && len > 0 && <span className="small muted">{((f.pixel_count / len) * 100).toFixed(0)}/m</span>}
            </div>
          )}
          <label>Colour order</label>
          <ColorOrderSelect value={f.color_order ?? "RGB"} onChange={(v) => set({ color_order: v })} />
          <label>LED type</label>
          <input value={f.led_type ?? ""} placeholder="e.g. WS2812B 120/m" onChange={(e) => set({ led_type: e.target.value || undefined }, `led-${f.id}`)} />
        </div>
      </div>

      <div className="section">
        <h3>Place</h3>
        <div className="grid2">
          {shape.kind === "polyline" && len > 0 && (
            <>
              <label>Length</label>
              <div className="row">
                <NumberInput value={Math.round(len) / 100} min={0.01} step={0.05} width={70} onChange={(v) => set({ points: setStripLength(f, v * 100).points }, `len-${f.id}`)} />
                <span className="small muted">m (keeps the LED count)</span>
              </div>
            </>
          )}
          <label>Rotate</label>
          <div className="row">
            <button className="ghost small" onClick={() => setDraft((p) => replaceFixture(p, rotateFixture(f, -90)))} title="Turn 90° left">
              ⟲ 90°
            </button>
            <button className="ghost small" onClick={() => setDraft((p) => replaceFixture(p, rotateFixture(f, 90)))} title="Turn 90° right">
              ⟳ 90°
            </button>
            <button className="ghost small" onClick={() => setDraft((p) => replaceFixture(p, rotateFixture(f, 180)))}>
              180°
            </button>
          </div>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          On the map: drag to move, pull a corner to resize, the round handle rotates.
        </div>
      </div>

      <div className="section">
        <h3>Shape</h3>
        {shape.kind === "polyline" && (
          <div className="grid2">
            {f.points.map((p, i) => (
              <PointRow
                key={i}
                label={i === 0 ? "Start" : i === f.points.length - 1 ? "End" : `Corner ${i}`}
                p={p}
                onChange={(q) => set({ points: f.points.map((x, j) => (j === i ? q : x)) }, `pt-${f.id}-${i}`)}
              />
            ))}
          </div>
        )}
        {shape.kind === "matrix" && (
          <div className="grid2">
            <label>Size</label>
            <div className="row">
              <NumberInput value={shape.cols} min={1} width={52} onChange={(v) => setShape({ ...shape, cols: Math.round(v) })} /> ×
              <NumberInput value={shape.rows} min={1} width={52} onChange={(v) => setShape({ ...shape, rows: Math.round(v) })} />
            </div>
            <label>Pitch</label>
            <div className="row">
              <NumberInput value={shape.spacing[0]} min={0.1} step={0.1} width={56} onChange={(v) => setShape({ ...shape, spacing: [v, v] })} /> cm
            </div>
            <label>Pixel 0</label>
            <CornerSelect value={shape.start} onChange={(v) => setShape({ ...shape, start: v })} />
            <label>Wiring</label>
            <div className="row small">
              <label className="row">
                <input type="checkbox" checked={shape.serpentine} onChange={(e) => setShape({ ...shape, serpentine: e.target.checked })} /> zig-zag
              </label>
              <label className="row">
                <input type="checkbox" checked={shape.vertical} onChange={(e) => setShape({ ...shape, vertical: e.target.checked })} /> columns
              </label>
            </div>
            <label>Rotation</label>
            <div className="row">
              <NumberInput value={shape.rotation} step={90} width={60} onChange={(v) => setShape({ ...shape, rotation: v })} />°
            </div>
            <PointRow label="Top left" p={f.points[0]} onChange={(q) => set({ points: [q] }, `pt-${f.id}`)} />
          </div>
        )}
        {shape.kind === "ring" && (
          <div className="grid2">
            <label>Diameter</label>
            <div className="row">
              <NumberInput value={shape.radius * 2} min={0.5} step={0.1} onChange={(v) => setShape({ ...shape, radius: v / 2 })} /> cm
            </div>
            <label>Pixel 0 at</label>
            <div className="row">
              <NumberInput value={shape.start_angle} step={15} onChange={(v) => setShape({ ...shape, start_angle: v })} />° from 12 o'clock
            </div>
            <PointRow label="Centre" p={f.points[0]} onChange={(q) => set({ points: [q] }, `pt-${f.id}`)} />
          </div>
        )}
      </div>

      <div className="section row" style={{ flexWrap: "wrap" }}>
        {shape.kind === "polyline" && (
          <button onClick={() => set({ points: [...f.points, [f.points[f.points.length - 1][0], f.points[f.points.length - 1][1] + 50]] })}>Add corner</button>
        )}
        {shape.kind !== "matrix" && (
          <button onClick={() => setDraft((p) => reverseFixture(p, f.id))} title="R">
            Reverse
          </button>
        )}
        <button
          onClick={() => {
            const r = duplicateFixture(draft, f.id);
            setDraft(r.project);
            onSelect(r.id);
          }}
          title="Ctrl+D"
        >
          Duplicate
        </button>
        <button className="danger" onClick={() => setDraft((p) => removeFixture(p, f.id))} title="Delete">
          Delete
        </button>
      </div>
      <div className="section small muted">
        Arrow keys nudge 1 cm (Shift: 10 cm). The green ring marks pixel 0, where data enters.
      </div>
    </>
  );
}

function PointRow({ label, p, onChange }: { label: string; p: [number, number]; onChange: (p: [number, number]) => void }) {
  return (
    <>
      <label>{label}</label>
      <div className="row small">
        x <NumberInput value={p[0]} width={60} onChange={(v) => onChange([v, p[1]])} /> y <NumberInput value={p[1]} width={60} onChange={(v) => onChange([p[0], v])} /> cm
      </div>
    </>
  );
}

const range = (u: number[]) => (u.length === 0 ? "none" : u.length === 1 ? `${u[0]}` : `${u[0]}-${u[u.length - 1]}`);

function NodeInspector({
  node,
  draft,
  setDraft,
  found,
  health,
  onRemoved,
  onRenamed,
  onError,
}: {
  node: Node;
  draft: Project;
  setDraft: Props["setDraft"];
  found: DiscoveredNode | null;
  health: Health["nodes"][number] | null;
  onRemoved: () => void;
  onRenamed: () => void;
  onError: (e: string | null) => void;
}) {
  const [newName, setNewName] = useState("");
  const [locating, setLocating] = useState(false);
  const set = (c: Partial<Node>, key?: string) => setDraft((p) => updateNode(p, node.id, c), key);
  const call = (p: Promise<unknown>) => p.then(() => onError(null)).catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const fixtures = draft.fixtures.filter((f) => f.patch.node === node.id).length;
  const online = found?.online ?? health?.online ?? null;
  const interfaces = usePoll<NetInterface[]>("/api/interfaces", 30000);
  const settings = usePoll<Settings>("/api/settings", 30000);
  const reachable = useMemo(() => {
    const ip = node.ip.split(".").map(Number);
    const ifs = interfaces.data ?? [];
    return ifs.some((i) => {
      const a = i.ip.split(".").map(Number);
      const m = i.netmask.split(".").map(Number);
      return a.every((v, k) => (v & m[k]) === (ip[k] & m[k]));
    });
  }, [interfaces.data, node.ip]);

  return (
    <>
      <div className="section">
        <div className="row">
          <Dot ok={online} />
          <input className="grow" value={node.name} onChange={(e) => set({ name: e.target.value }, `nname-${node.id}`)} style={{ fontWeight: 600 }} />
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {found ? `${online ? "Online" : "No reply"} as "${found.short_name}"${found.node_report ? ` · ${found.node_report}` : ""}` : "Not found by ArtPoll yet"}
        </div>
        {interfaces.data && !reachable && IPV4.test(node.ip) && (
          <div className="small warn" style={{ marginTop: 4 }}>
            No network card on this PC is in the same subnet as {node.ip}.
          </div>
        )}
        {found?.universes_match === false && (
          <div className="small warn" style={{ marginTop: 6 }}>
            The node reports universes {range(found.universes)}, Helioma sends {range(found.expected_universes)}.{" "}
            <button onClick={() => set({ universes_per_output: found.suggested_universes_per_output, first_universe: found.suggested_first_universe })}>Use the node's settings</button>
          </div>
        )}
        {health && health.errors > 0 && <div className="small bad">{health.errors} send errors: {health.last_error}</div>}
      </div>
      <div className="section">
        <h3>Settings</h3>
        <div className="grid2">
          <label>IP address</label>
          <input value={node.ip} onChange={(e) => set({ ip: e.target.value.trim() }, `nip-${node.id}`)} />
          <label>Universes/output</label>
          <select value={node.universes_per_output} onChange={(e) => set({ universes_per_output: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((v) => (
              <option key={v} value={v}>
                {v} ({v * 170} px per output)
              </option>
            ))}
          </select>
          <label>First universe</label>
          <NumberInput value={node.first_universe} min={0} onChange={(v) => set({ first_universe: Math.round(v) }, `nfu-${node.id}`)} />
          <label title="Send ArtSync after each frame. Only for nodes set to Sync mode.">ArtSync</label>
          <label className="switch small">
            <input type="checkbox" checked={node.sync} onChange={(e) => set({ sync: e.target.checked })} />
            {node.sync ? "On (node in Sync mode)" : "Off (node in timed mode)"}
          </label>
        </div>
      </div>
      <div className="section">
        <h3>Node tools</h3>
        <div className="row" style={{ flexWrap: "wrap", marginBottom: 8 }}>
          <button onClick={() => call(api.post("/api/identify", { node: node.id, seconds: 10 }))} title="Light every fixture on this node white for 10 s">
            Light its fixtures
          </button>
          <button
            onClick={() => {
              call(api.post(`/api/node-tools/${node.ip}/locate`, { on: !locating }));
              setLocating(!locating);
            }}
          >
            {locating ? "Stop locate" : "Flash its LED"}
          </button>
          <a href={`http://${node.ip}/`} target="_blank" rel="noreferrer" style={{ color: "var(--accent-2)", alignSelf: "center" }}>
            Web page ↗
          </a>
        </div>
        <div className="row">
          <input className="grow" maxLength={17} placeholder="Rename the node itself" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button
            disabled={!newName.trim()}
            onClick={() => {
              call(api.post(`/api/node-tools/${node.ip}/rename`, { short_name: newName.trim() }).then(onRenamed));
              set({ name: newName.trim() });
              setNewName("");
            }}
          >
            Rename
          </button>
        </div>
        {found && (
          <div className="small muted" style={{ marginTop: 8 }}>
            {found.long_name} · firmware {found.firmware} · MAC {found.mac} · {found.universes.length} universes ({range(found.universes)})
          </div>
        )}
      </div>
      <div className="section">
        <h3>Network card</h3>
        <select
          style={{ width: "100%" }}
          value={settings.data?.interface ?? ""}
          onChange={(e) => call(api.put<Settings>("/api/settings", { interface: e.target.value || null }).then(settings.setData))}
        >
          <option value="">All cards (let Windows choose)</option>
          {interfaces.data?.map((i) => (
            <option key={i.ip} value={i.ip}>
              {i.name}: {i.ip}
            </option>
          ))}
        </select>
        <div className="small muted" style={{ marginTop: 4 }}>
          ArtPoll discovery goes out on this card. Applies at once to all nodes.
        </div>
      </div>
      <div className="section">
        <button
          className="danger"
          onClick={() => {
            setDraft((p) => removeNode(p, node.id));
            onRemoved();
          }}
        >
          Remove node{fixtures > 0 ? ` and its ${fixtures} fixture(s)` : ""}
        </button>
      </div>
    </>
  );
}

function Help({ draft }: { draft: Project }) {
  const px = draft.fixtures.reduce((s, f) => s + f.pixel_count, 0);
  return (
    <div className="section">
      <h3>Mapping</h3>
      <ol style={{ paddingLeft: 18, margin: "0 0 12px", lineHeight: 1.7 }}>
        <li>
          <b>+ Node</b> on the left (found ones appear there).
        </li>
        <li>Click an output in the tree. New fixtures go there.</li>
        <li>
          Pick <b>Strip</b> (<span className="kbd">S</span>) and click along where the LEDs hang, from the data end. Double-click to
          finish.
        </li>
        <li>Click a fixture to edit it; with Identify on, it lights up on the real LEDs.</li>
        <li>
          <b>Save</b> (<span className="kbd">Ctrl</span>+<span className="kbd">S</span>), or turn on <b>Live</b> to see changes at once.
        </li>
      </ol>
      <div className="small muted">
        {draft.nodes.length} nodes · {draft.fixtures.length} fixtures · {px.toLocaleString()} pixels
      </div>
      <div className="small muted" style={{ marginTop: 8, lineHeight: 1.8 }}>
        <span className="kbd">V</span> select · <span className="kbd">S</span> strip · <span className="kbd">M</span> matrix ·{" "}
        <span className="kbd">O</span> ring · <span className="kbd">F</span> fit · <span className="kbd">Ctrl</span>+<span className="kbd">Z</span> undo ·{" "}
        <span className="kbd">Ctrl</span>+<span className="kbd">D</span> duplicate · <span className="kbd">R</span> reverse · <span className="kbd">Del</span> delete
      </div>
    </div>
  );
}
