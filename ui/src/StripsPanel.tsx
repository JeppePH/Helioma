import { useState } from "react";
import {
  addFixture,
  DEFAULT_LEDS_PER_M,
  freeRow,
  outputCapacity,
  outputUniverses,
  pixelsForLength,
  polylineLength,
  removeFixture,
  reverseFixture,
  stripsOn,
  updateFixture,
  updatePatch,
} from "./edit";
import type { Fixture, Project } from "./types";

interface Props {
  draft: Project;
  onDraft: (p: Project) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Start draw mode on the map for a strip on this node output. */
  onDraw: (node: string, output: number, ledsPerM: number) => void;
  onIdentify: (id: string | null) => void;
}

/** Strips per node output: add, draw, edit patch and shape. */
export function StripsPanel({ draft, onDraft, selected, onSelect, onDraw, onIdentify }: Props) {
  const [ledsPerM, setLedsPerM] = useState(DEFAULT_LEDS_PER_M);
  const [lengthM, setLengthM] = useState(1);
  const sel = draft.fixtures.find((f) => f.id === selected) ?? null;

  const add = (node: string, output: number) => {
    const cm = lengthM * 100;
    const { project, id } = addFixture(draft, {
      node,
      output,
      pixel_count: pixelsForLength(cm, ledsPerM),
      points: freeRow(draft, cm),
    });
    onDraft(project);
    onSelect(id);
  };

  return (
    <section>
      {sel && (
        <StripEditor
          key={sel.id}
          f={sel}
          draft={draft}
          onDraft={onDraft}
          onClose={() => onSelect(null)}
          onIdentify={onIdentify}
        />
      )}

      <h4 style={h}>New strips</h4>
      <div style={{ display: "flex", gap: 12, ...small }}>
        <label>
          Length{" "}
          <input type="number" min={0.1} step={0.1} value={lengthM} style={{ width: 56 }} onChange={(e) => setLengthM(Math.max(0.1, Number(e.target.value)))} /> m
        </label>
        <label>
          <input type="number" min={1} value={ledsPerM} style={{ width: 56 }} onChange={(e) => setLedsPerM(Math.max(1, Number(e.target.value)))} /> LEDs/m
        </label>
      </div>
      <p style={hint}>
        <b>Add</b> places a {lengthM} m strip ({pixelsForLength(lengthM * 100, ledsPerM)} px) below the others.{" "}
        <b>Draw</b> lets you click its start and end on the map. Each new strip continues after the last one on that output.
      </p>

      {draft.nodes.length === 0 && <p style={hint}>Add a node first, under Nodes.</p>}
      {draft.nodes.map((n) => (
        <div key={n.id} style={{ marginBottom: 14 }}>
          <h4 style={h}>
            {n.name} <span style={hint}>{n.ip}</span>
          </h4>
          {Array.from({ length: 8 }, (_, i) => i + 1).map((o) => {
            const strips = stripsOn(draft, n.id, o);
            const used = strips.reduce((m, f) => Math.max(m, (f.patch.start_pixel ?? 0) + f.pixel_count), 0);
            const cap = outputCapacity(n);
            const unis = outputUniverses(n, o);
            return (
              <div key={o} style={outputRow}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <b style={{ width: 52 }}>Out {o}</b>
                  <span style={{ ...hint, flex: 1 }}>
                    univ {unis[0]}
                    {unis.length > 1 ? `-${unis[unis.length - 1]}` : ""} ·{" "}
                    <span style={{ color: used > cap ? "#f77" : undefined }}>
                      {used}/{cap} px
                    </span>
                  </span>
                  <button onClick={() => add(n.id, o)}>Add</button>
                  <button onClick={() => onDraw(n.id, o, ledsPerM)}>Draw</button>
                </div>
                <div style={{ height: 3, background: "#222", margin: "4px 0" }}>
                  <div style={{ height: 3, width: `${Math.min(100, (used / cap) * 100)}%`, background: used > cap ? "#e44" : "#4a7" }} />
                </div>
                {strips.map((f) => (
                  <div
                    key={f.id}
                    onClick={() => onSelect(f.id)}
                    style={{ ...stripRow, background: f.id === selected ? "#1d2a3d" : undefined }}
                  >
                    <span style={{ flex: 1 }}>{f.name}</span>
                    <span style={hint}>
                      px {f.patch.start_pixel ?? 0}-{(f.patch.start_pixel ?? 0) + f.pixel_count - 1}
                    </span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ))}

      <h4 style={h}>Stage</h4>
      <div style={{ display: "flex", gap: 12, ...small }}>
        <label>
          Width{" "}
          <input type="number" min={10} value={draft.stage.width} style={{ width: 64 }} onChange={(e) => onDraft({ ...draft, stage: { ...draft.stage, width: Math.max(10, Number(e.target.value)) } })} /> cm
        </label>
        <label>
          Height{" "}
          <input type="number" min={10} value={draft.stage.height} style={{ width: 64 }} onChange={(e) => onDraft({ ...draft, stage: { ...draft.stage, height: Math.max(10, Number(e.target.value)) } })} /> cm
        </label>
      </div>
    </section>
  );
}

function StripEditor({
  f,
  draft,
  onDraft,
  onClose,
  onIdentify,
}: {
  f: Fixture;
  draft: Project;
  onDraft: (p: Project) => void;
  onClose: () => void;
  onIdentify: (id: string | null) => void;
}) {
  const len = polylineLength(f.points);
  const density = len > 0 ? (f.pixel_count / len) * 100 : 0;
  const setPoint = (i: number, axis: 0 | 1, v: number) =>
    onDraft(
      updateFixture(draft, f.id, {
        points: f.points.map((p, j) => (j === i ? (axis === 0 ? [v, p[1]] : [p[0], v]) : p)) as [number, number][],
      }),
    );
  return (
    <div style={{ border: "1px solid #5aa0ff", borderRadius: 4, padding: 8, marginBottom: 12, fontSize: 13 }}>
      <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
        <input value={f.name} onChange={(e) => onDraft(updateFixture(draft, f.id, { name: e.target.value }))} style={{ flex: 1 }} />
        <button onClick={onClose}>Close</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, ...small }}>
        <label>
          Node{" "}
          <select value={f.patch.node} onChange={(e) => onDraft(updatePatch(draft, f.id, { node: e.target.value }))}>
            {draft.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Output{" "}
          <select value={f.patch.output} onChange={(e) => onDraft(updatePatch(draft, f.id, { output: Number(e.target.value) }))}>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
        <label>
          Start pixel{" "}
          <input type="number" min={0} style={{ width: 60 }} value={f.patch.start_pixel ?? 0} onChange={(e) => onDraft(updatePatch(draft, f.id, { start_pixel: Math.max(0, Number(e.target.value)) }))} />
        </label>
        <label>
          Pixels{" "}
          <input type="number" min={1} style={{ width: 60 }} value={f.pixel_count} onChange={(e) => onDraft(updateFixture(draft, f.id, { pixel_count: Math.max(1, Number(e.target.value)) }))} />
        </label>
      </div>
      <p style={hint}>
        {(len / 100).toFixed(2)} m on the map · {density.toFixed(0)} LEDs/m. Green dot on the map = pixel 0.
      </p>
      <div style={{ ...small, marginBottom: 6 }}>
        {f.points.map((p, i) => (
          <div key={i} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 2 }}>
            <span style={{ width: 54, opacity: 0.6 }}>{i === 0 ? "Start" : i === f.points.length - 1 ? "End" : `Corner ${i}`}</span>
            x <input type="number" value={p[0]} style={{ width: 60 }} onChange={(e) => setPoint(i, 0, Number(e.target.value))} />
            y <input type="number" value={p[1]} style={{ width: 60 }} onChange={(e) => setPoint(i, 1, Number(e.target.value))} />
            {f.points.length > 2 && (
              <button onClick={() => onDraft(updateFixture(draft, f.id, { points: f.points.filter((_, j) => j !== i) }))}>×</button>
            )}
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button
          onClick={() => {
            const last = f.points[f.points.length - 1];
            onDraft(updateFixture(draft, f.id, { points: [...f.points, [last[0], last[1] + 50]] }));
          }}
        >
          Add corner
        </button>
        <button onClick={() => onDraft(reverseFixture(draft, f.id))}>Reverse direction</button>
        <button onClick={() => onDraft(updateFixture(draft, f.id, { pixel_count: Math.max(1, Math.round((len / 100) * DEFAULT_LEDS_PER_M)) }))}>
          Pixels from length ({DEFAULT_LEDS_PER_M}/m)
        </button>
        <button onClick={() => onIdentify(f.id)} title="Light this strip white on the real installation for 10 s (uses what is on the lights now: Save or live edit first)">
          Identify
        </button>
        <button
          onClick={() => {
            onDraft(removeFixture(draft, f.id));
            onClose();
          }}
          style={{ color: "#f77" }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

const h = { margin: "12px 0 6px" } as const;
const hint = { opacity: 0.6, fontSize: 12 } as const;
const small = { fontSize: 12 } as const;
const outputRow = { borderTop: "1px solid #262626", padding: "6px 0", fontSize: 13 } as const;
const stripRow = { display: "flex", gap: 6, padding: "2px 4px 2px 58px", cursor: "pointer", borderRadius: 3 } as const;
