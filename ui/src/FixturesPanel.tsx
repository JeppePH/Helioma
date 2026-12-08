import { useState } from "react";
import {
  addFixture,
  freeSpot,
  outputCapacity,
  outputUniverses,
  pixelsForLength,
  polylineLength,
  removeFixture,
  reverseFixture,
  stripsOn,
  updateFixture,
  updatePatch,
  updateShape,
} from "./edit";
import { COLOR_ORDERS, TEMPLATES, type Template } from "./templates";
import type { ColorOrder, Corner, Fixture, Project, Shape } from "./types";

interface Props {
  draft: Project;
  onDraft: (p: Project) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Start draw mode on the map for a strip on this node output. */
  onDraw: (req: { node: string; output: number; ledsPerM: number; name: string; ledType: string; colorOrder: ColorOrder }) => void;
  onIdentify: (id: string | null) => void;
}

/** Fixtures per node output: add from templates, draw, edit patch, shape and colour order. */
export function FixturesPanel({ draft, onDraft, selected, onSelect, onDraw, onIdentify }: Props) {
  const sel = draft.fixtures.find((f) => f.id === selected) ?? null;
  const [target, setTarget] = useState<{ node: string; output: number } | null>(null);
  const node = target ? draft.nodes.find((n) => n.id === target.node) : undefined;

  return (
    <section>
      {sel && (
        <FixtureEditor key={sel.id} f={sel} draft={draft} onDraft={onDraft} onClose={() => onSelect(null)} onIdentify={onIdentify} />
      )}

      {target && node && (
        <AddFixtureForm
          draft={draft}
          node={target.node}
          output={target.output}
          title={`Add to ${node.name}, output ${target.output}`}
          onAdd={(project, id) => {
            onDraft(project);
            onSelect(id);
            setTarget(null);
          }}
          onDraw={(req) => {
            onDraw(req);
            setTarget(null);
          }}
          onCancel={() => setTarget(null)}
        />
      )}

      {draft.nodes.length === 0 && <p style={hint}>Add a node first, under Nodes.</p>}
      {draft.nodes.map((n) => (
        <div key={n.id} style={{ marginBottom: 14 }}>
          <h4 style={h}>
            {n.name} <span style={hint}>{n.ip}</span>
          </h4>
          {Array.from({ length: 8 }, (_, i) => i + 1).map((o) => {
            const list = stripsOn(draft, n.id, o);
            const used = list.reduce((m, f) => Math.max(m, (f.patch.start_pixel ?? 0) + f.pixel_count), 0);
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
                  <button onClick={() => setTarget({ node: n.id, output: o })}>+ Fixture</button>
                </div>
                <div style={{ height: 3, background: "#222", margin: "4px 0" }}>
                  <div style={{ height: 3, width: `${Math.min(100, (used / cap) * 100)}%`, background: used > cap ? "#e44" : "#4a7" }} />
                </div>
                {list.map((f) => (
                  <div key={f.id} onClick={() => onSelect(f.id)} style={{ ...stripRow, background: f.id === selected ? "#1d2a3d" : undefined }}>
                    <span style={{ flex: 1 }}>
                      {f.name} <span style={hint}>{kindLabel(f)}</span>
                    </span>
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
          <NumberInput value={draft.stage.width} min={10} onChange={(v) => onDraft({ ...draft, stage: { ...draft.stage, width: v } })} /> cm
        </label>
        <label>
          Height{" "}
          <NumberInput value={draft.stage.height} min={10} onChange={(v) => onDraft({ ...draft, stage: { ...draft.stage, height: v } })} /> cm
        </label>
      </div>
    </section>
  );
}

const kindLabel = (f: Fixture) =>
  f.shape?.kind === "matrix" ? `matrix ${f.shape.cols}x${f.shape.rows}` : f.shape?.kind === "ring" ? "ring" : "strip";

function AddFixtureForm({
  draft,
  node,
  output,
  title,
  onAdd,
  onDraw,
  onCancel,
}: {
  draft: Project;
  node: string;
  output: number;
  title: string;
  onAdd: (p: Project, id: string) => void;
  onDraw: Props["onDraw"];
  onCancel: () => void;
}) {
  const [t, setT] = useState<Template>(TEMPLATES[3]);
  const [name, setName] = useState("");
  const [order, setOrder] = useState<ColorOrder>("RGB");
  const [strip, setStrip] = useState({ lengthM: 1, ledsPerM: 120 });
  const [matrix, setMatrix] = useState({ cols: 8, rows: 8, spacing: 1, serpentine: true, vertical: false, start: "top_left" as Corner });
  const [ring, setRing] = useState({ pixels: 24, diameter: 6.6 });

  const pick = (id: string) => {
    const tpl = TEMPLATES.find((x) => x.id === id)!;
    setT(tpl);
    if (tpl.kind === "strip") setStrip({ lengthM: tpl.lengthM, ledsPerM: tpl.ledsPerM });
    if (tpl.kind === "matrix") setMatrix({ ...matrix, cols: tpl.cols, rows: tpl.rows, spacing: tpl.spacingCm });
    if (tpl.kind === "ring") setRing({ pixels: tpl.pixels, diameter: tpl.diameterCm });
  };

  const place = () => {
    const [x, y] = freeSpot(draft);
    const common = { name, node, output, color_order: order, led_type: t.ledType };
    if (t.kind === "strip") {
      const cm = strip.lengthM * 100;
      const r = addFixture(draft, { ...common, pixel_count: pixelsForLength(cm, strip.ledsPerM), points: [[x, y], [x + cm, y]] });
      onAdd(r.project, r.id);
    } else if (t.kind === "matrix") {
      const shape: Shape = {
        kind: "matrix",
        cols: matrix.cols,
        rows: matrix.rows,
        spacing: [matrix.spacing, matrix.spacing],
        serpentine: matrix.serpentine,
        vertical: matrix.vertical,
        start: matrix.start,
        rotation: 0,
      };
      const r = addFixture(draft, { ...common, shape, pixel_count: matrix.cols * matrix.rows, points: [[x, y]] });
      onAdd(r.project, r.id);
    } else {
      const radius = ring.diameter / 2;
      const shape: Shape = { kind: "ring", radius, start_angle: 0, clockwise: true };
      const r = addFixture(draft, { ...common, shape, pixel_count: ring.pixels, points: [[x + radius, y + radius]] });
      onAdd(r.project, r.id);
    }
  };

  const pixels =
    t.kind === "strip" ? pixelsForLength(strip.lengthM * 100, strip.ledsPerM) : t.kind === "matrix" ? matrix.cols * matrix.rows : ring.pixels;

  return (
    <div style={{ ...box, borderColor: "#4a7" }}>
      <b>{title}</b>
      <div style={grid}>
        <label style={{ gridColumn: "1 / 3" }}>
          Type{" "}
          <select value={t.id} onChange={(e) => pick(e.target.value)}>
            <optgroup label="Strips">
              {TEMPLATES.filter((x) => x.kind === "strip").map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Matrices">
              {TEMPLATES.filter((x) => x.kind === "matrix").map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Rings">
              {TEMPLATES.filter((x) => x.kind === "ring").map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label style={{ gridColumn: "1 / 3" }}>
          Name <input value={name} placeholder="optional" onChange={(e) => setName(e.target.value)} style={{ width: 200 }} />
        </label>
        {t.kind === "strip" && (
          <>
            <label>
              Length <NumberInput value={strip.lengthM} min={0.05} step={0.05} onChange={(v) => setStrip({ ...strip, lengthM: v })} /> m
            </label>
            <label>
              <NumberInput value={strip.ledsPerM} min={1} onChange={(v) => setStrip({ ...strip, ledsPerM: v })} /> LEDs/m
            </label>
          </>
        )}
        {t.kind === "matrix" && (
          <>
            <label>
              Columns <NumberInput value={matrix.cols} min={1} onChange={(v) => setMatrix({ ...matrix, cols: Math.round(v) })} />
            </label>
            <label>
              Rows <NumberInput value={matrix.rows} min={1} onChange={(v) => setMatrix({ ...matrix, rows: Math.round(v) })} />
            </label>
            <label>
              Pitch <NumberInput value={matrix.spacing} min={0.1} step={0.1} onChange={(v) => setMatrix({ ...matrix, spacing: v })} /> cm
            </label>
            <label>
              Pixel 0{" "}
              <CornerSelect value={matrix.start} onChange={(v) => setMatrix({ ...matrix, start: v })} />
            </label>
            <label>
              <input type="checkbox" checked={matrix.serpentine} onChange={(e) => setMatrix({ ...matrix, serpentine: e.target.checked })} /> Zig-zag
            </label>
            <label>
              <input type="checkbox" checked={matrix.vertical} onChange={(e) => setMatrix({ ...matrix, vertical: e.target.checked })} /> Wired in columns
            </label>
          </>
        )}
        {t.kind === "ring" && (
          <>
            <label>
              LEDs <NumberInput value={ring.pixels} min={1} onChange={(v) => setRing({ ...ring, pixels: Math.round(v) })} />
            </label>
            <label>
              Diameter <NumberInput value={ring.diameter} min={0.5} step={0.1} onChange={(v) => setRing({ ...ring, diameter: v })} /> cm
            </label>
          </>
        )}
        <label>
          Colour order <ColorOrderSelect value={order} onChange={setOrder} />
        </label>
      </div>
      <p style={hint}>
        {pixels} pixels. Colour order: keep RGB if the node already reorders colours; otherwise pick what the LEDs expect (WS2812B is
        usually GRB).
      </p>
      <div style={{ display: "flex", gap: 6 }}>
        <button onClick={place}>Add</button>
        {t.kind === "strip" && (
          <button onClick={() => onDraw({ node, output, ledsPerM: strip.ledsPerM, name, ledType: t.ledType, colorOrder: order })}>
            Draw on map
          </button>
        )}
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function FixtureEditor({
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
  const shape: Shape = f.shape ?? { kind: "polyline" };
  const setShape = (s: Shape) => onDraft(updateShape(draft, f.id, s));
  const setPoint = (i: number, axis: 0 | 1, v: number) =>
    onDraft(
      updateFixture(draft, f.id, {
        points: f.points.map((p, j) => (j === i ? (axis === 0 ? [v, p[1]] : [p[0], v]) : p)) as [number, number][],
      }),
    );
  const len = polylineLength(f.points);
  return (
    <div style={{ ...box, borderColor: "#5aa0ff" }}>
      <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
        <input value={f.name} onChange={(e) => onDraft(updateFixture(draft, f.id, { name: e.target.value }))} style={{ flex: 1 }} />
        <button onClick={onClose}>Close</button>
      </div>
      <div style={grid}>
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
          <NumberInput value={f.patch.start_pixel ?? 0} min={0} onChange={(v) => onDraft(updatePatch(draft, f.id, { start_pixel: Math.round(v) }))} />
        </label>
        <label>
          Pixels{" "}
          {shape.kind === "matrix" ? (
            <b>{f.pixel_count}</b>
          ) : (
            <NumberInput value={f.pixel_count} min={1} onChange={(v) => onDraft(updateFixture(draft, f.id, { pixel_count: Math.round(v) }))} />
          )}
        </label>
        <label>
          Colour order{" "}
          <ColorOrderSelect value={f.color_order ?? "RGB"} onChange={(v) => onDraft(updateFixture(draft, f.id, { color_order: v }))} />
        </label>
        <label>
          LED type{" "}
          <input value={f.led_type ?? ""} style={{ width: 90 }} onChange={(e) => onDraft(updateFixture(draft, f.id, { led_type: e.target.value || undefined }))} />
        </label>
      </div>

      {shape.kind === "polyline" && (
        <>
          <p style={hint}>
            {(len / 100).toFixed(2)} m on the map · {len > 0 ? ((f.pixel_count / len) * 100).toFixed(0) : 0} LEDs/m. Green dot = pixel 0.
          </p>
          <div style={{ ...small, marginBottom: 6 }}>
            {f.points.map((p, i) => (
              <div key={i} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 2 }}>
                <span style={{ width: 54, opacity: 0.6 }}>{i === 0 ? "Start" : i === f.points.length - 1 ? "End" : `Corner ${i}`}</span>
                x <NumberInput value={p[0]} onChange={(v) => setPoint(i, 0, v)} />
                y <NumberInput value={p[1]} onChange={(v) => setPoint(i, 1, v)} />
                {f.points.length > 2 && (
                  <button onClick={() => onDraft(updateFixture(draft, f.id, { points: f.points.filter((_, j) => j !== i) }))}>×</button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {shape.kind === "matrix" && (
        <div style={grid}>
          <label>
            Columns <NumberInput value={shape.cols} min={1} onChange={(v) => setShape({ ...shape, cols: Math.round(v) })} />
          </label>
          <label>
            Rows <NumberInput value={shape.rows} min={1} onChange={(v) => setShape({ ...shape, rows: Math.round(v) })} />
          </label>
          <label>
            Pitch x <NumberInput value={shape.spacing[0]} min={0.1} step={0.1} onChange={(v) => setShape({ ...shape, spacing: [v, shape.spacing[1]] })} /> cm
          </label>
          <label>
            Pitch y <NumberInput value={shape.spacing[1]} min={0.1} step={0.1} onChange={(v) => setShape({ ...shape, spacing: [shape.spacing[0], v] })} /> cm
          </label>
          <label>
            Pixel 0 <CornerSelect value={shape.start} onChange={(v) => setShape({ ...shape, start: v })} />
          </label>
          <label>
            Rotation <NumberInput value={shape.rotation} step={15} onChange={(v) => setShape({ ...shape, rotation: v })} />°
          </label>
          <label>
            <input type="checkbox" checked={shape.serpentine} onChange={(e) => setShape({ ...shape, serpentine: e.target.checked })} /> Zig-zag
          </label>
          <label>
            <input type="checkbox" checked={shape.vertical} onChange={(e) => setShape({ ...shape, vertical: e.target.checked })} /> Wired in columns
          </label>
          <label>
            Top-left x <NumberInput value={f.points[0][0]} onChange={(v) => setPoint(0, 0, v)} />
          </label>
          <label>
            y <NumberInput value={f.points[0][1]} onChange={(v) => setPoint(0, 1, v)} />
          </label>
        </div>
      )}
      {shape.kind === "ring" && (
        <div style={grid}>
          <label>
            Diameter <NumberInput value={shape.radius * 2} min={0.5} step={0.1} onChange={(v) => setShape({ ...shape, radius: v / 2 })} /> cm
          </label>
          <label>
            Pixel 0 at <NumberInput value={shape.start_angle} step={15} onChange={(v) => setShape({ ...shape, start_angle: v })} />°
          </label>
          <label>
            Centre x <NumberInput value={f.points[0][0]} onChange={(v) => setPoint(0, 0, v)} />
          </label>
          <label>
            y <NumberInput value={f.points[0][1]} onChange={(v) => setPoint(0, 1, v)} />
          </label>
        </div>
      )}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
        {shape.kind === "polyline" && (
          <button
            onClick={() => {
              const last = f.points[f.points.length - 1];
              onDraft(updateFixture(draft, f.id, { points: [...f.points, [last[0], last[1] + 50]] }));
            }}
          >
            Add corner
          </button>
        )}
        {shape.kind !== "matrix" && <button onClick={() => onDraft(reverseFixture(draft, f.id))}>Reverse direction</button>}
        <button
          onClick={() => onIdentify(f.id)}
          title="Light this fixture white on the real LEDs for 10 s (uses what is on the lights now: Save or live edit first)"
        >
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

/** Number field that lets you clear it while typing. */
export function NumberInput({
  value,
  onChange,
  min,
  step,
  width = 60,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  step?: number;
  width?: number;
}) {
  return (
    <input
      type="number"
      value={Number.isFinite(value) ? Number(value.toFixed(3)) : ""}
      min={min}
      step={step}
      style={{ width }}
      onChange={(e) => {
        if (e.target.value === "") return;
        const v = Number(e.target.value);
        if (Number.isFinite(v)) onChange(min !== undefined ? Math.max(min, v) : v);
      }}
    />
  );
}

function CornerSelect({ value, onChange }: { value: Corner; onChange: (v: Corner) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Corner)}>
      <option value="top_left">top left</option>
      <option value="top_right">top right</option>
      <option value="bottom_left">bottom left</option>
      <option value="bottom_right">bottom right</option>
    </select>
  );
}

function ColorOrderSelect({ value, onChange }: { value: ColorOrder; onChange: (v: ColorOrder) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as ColorOrder)}>
      {COLOR_ORDERS.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}

const h = { margin: "12px 0 6px" } as const;
const hint = { opacity: 0.6, fontSize: 12 } as const;
const small = { fontSize: 12 } as const;
const grid = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 12, margin: "6px 0" } as const;
const box = { border: "1px solid", borderRadius: 4, padding: 8, marginBottom: 12, fontSize: 13 } as const;
const outputRow = { borderTop: "1px solid #262626", padding: "6px 0", fontSize: 13 } as const;
const stripRow = { display: "flex", gap: 6, padding: "2px 4px 2px 58px", cursor: "pointer", borderRadius: 3 } as const;
