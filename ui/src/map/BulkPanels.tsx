// Panels for mapping at full scale: zones, the multi-selection inspector, bulk dialogs, the patch
// overview and layout import/export.
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import { freeSpot, outputCapacity, repackOutput } from "../edit";
import { bounds } from "../transform";
import { fixturesIn, spaceById, spacesOf, zoneSpace, zonesIn } from "../spaces";
import type { Fixture, Project } from "../types";
import { ColorOrderSelect, Modal, NumberInput } from "../ui";
import {
  addStripRow,
  addZone,
  align,
  arrayCopies,
  autoPatch,
  distribute,
  exportCsv,
  exportLayout,
  importCsv,
  importLayout,
  patchReport,
  removeMany,
  raiseZone,
  removeZone,
  reverseMany,
  rotateMany,
  setZone,
  setZoneCover,
  updateZone,
  zonesOf,
  type AutoPatch,
  type Edge,
  type Order,
} from "./layout";

type SetDraft = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

/** Key for fixtures without a zone in the hidden/locked sets. */
export const NO_ZONE = "";

// ---------- Zones ----------

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ZonesPanel({
  draft,
  setDraft,
  selIds,
  onSelect,
  hidden,
  locked,
  toggleHidden,
  toggleLocked,
  space = null,
  onSpace,
  naming = null,
  onNamed,
  editing = null,
  onEditArea,
  frame,
}: {
  draft: Project;
  setDraft: SetDraft;
  /** The picked space: only its zones are listed. Null: every zone. */
  space?: string | null;
  onSpace?: (id: string | null) => void;
  /** A zone just made: its name is focused, ready to type over. */
  naming?: string | null;
  onNamed?: () => void;
  /** The zone whose area is being drawn on the canvas. */
  editing?: string | null;
  onEditArea: (zone: string | null) => void;
  /** The picked space's box, for a new area. */
  frame: [number, number, number, number];
  selIds: string[];
  onSelect: (ids: string[]) => void;
  hidden: Set<string>;
  locked: Set<string>;
  toggleHidden: (zone: string) => void;
  toggleLocked: (zone: string) => void;
}) {
  const zones = zonesIn(draft, space);
  const inSpace = space === null ? null : new Set(fixturesIn(draft, space).map((f) => f.id));
  const members = (zone: string) => draft.fixtures.filter((f) => (f.zone ?? NO_ZONE) === zone && (zone !== NO_ZONE || !inSpace || inSpace.has(f.id)));
  const curSpace = spacesOf(draft).find((s) => s.id === space);
  const others = spacesOf(draft).filter((s) => s.id !== space);
  const row = (id: string, name: React.ReactNode, color: string | null, assign?: React.ReactNode, remove?: React.ReactNode, cover?: React.ReactNode) => {
    const fs = members(id);
    const px = fs.reduce((s, f) => s + f.pixel_count, 0);
    const allSel = fs.length > 0 && fs.every((f) => selIds.includes(f.id));
    return (
      <div key={id || "none"} className={`zone-row ${allSel ? "sel" : ""}`}>
        <div className="row" style={{ gap: 6 }}>
          {color !== null ? (
            <input
              type="color"
              className="zone-color"
              value={color}
              onChange={(e) => setDraft((p) => updateZone(p, id, { color: e.target.value }), `zc-${id}`)}
              title="Colour on the map"
            />
          ) : (
            <span className="zone-color none" />
          )}
          <div className="grow" style={{ minWidth: 0 }}>
            {name}
          </div>
          <span className="small muted" style={{ whiteSpace: "nowrap" }} title={`${px.toLocaleString()} px`}>
            {fs.length} strips
          </span>
          {remove}
        </div>
        <div className="row" style={{ gap: 2, marginTop: 2, justifyContent: "flex-end" }}>
          <button className="ghost small" title="Select every strip in this zone" disabled={fs.length === 0} onClick={() => onSelect(fs.map((f) => f.id))}>
            Select
          </button>
          {assign}
          <button
            className={`ghost small icon ${hidden.has(id) ? "off" : ""}`}
            title={hidden.has(id) ? "Hidden on the map: show" : "Hide on the map"}
            onClick={() => toggleHidden(id)}
          >
            {hidden.has(id) ? "◌" : "●"}
          </button>
          <button
            className={`ghost small icon ${locked.has(id) ? "on" : ""}`}
            title={locked.has(id) ? "Locked: can't be picked or moved on the map. Unlock" : "Lock: can't be picked or moved on the map"}
            onClick={() => toggleLocked(id)}
          >
            {locked.has(id) ? "🔒" : "🔓"}
          </button>
        </div>
        {cover}
      </div>
    );
  };
  return (
    <div className="section">
      <div className="row" style={{ marginBottom: 6 }}>
        <h3 className="grow" style={{ margin: 0 }}>
          {curSpace ? `${curSpace.name} · zones` : "Zones"}
        </h3>
      </div>
      <div className="small muted" style={{ marginBottom: 8 }}>
        A zone is a light of its own over the scene, turned on in <b>Live</b> or Home Assistant. It covers its strips, or an area you draw, with a soft edge if
        you like. Make one with <b>Zone</b> in the toolbar.
      </div>
      {zones.map((z, i) =>
        row(
          z.id,
          <input
            className="zone-name"
            value={z.name}
            ref={(el) => {
              if (el && naming === z.id && document.activeElement !== el) {
                el.focus();
                el.select();
              }
            }}
            onBlur={() => naming === z.id && onNamed?.()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
            }}
            onChange={(e) => setDraft((p) => updateZone(p, z.id, { name: e.target.value }), `zn-${z.id}`)}
          />,
          z.color,
          <button
            className="ghost small"
            disabled={selIds.length === 0}
            title="Move the selected strips into this zone"
            onClick={() => setDraft((p) => setZone(p, selIds, z.id))}
          >
            Add sel.
          </button>,
          <button className="ghost small" title="Remove the zone (its strips stay, without a zone)" onClick={() => setDraft((p) => removeZone(p, z.id))}>
            ✕
          </button>,
          <div className="row zone-cover">
            <select
              value={z.area ? (z.area.round ? "ellipse" : "box") : "strips"}
              title="What the zone's light covers: its strips, or every strip where it runs through an area"
              aria-label={`${z.name} covers`}
              onChange={(e) => {
                const cover = e.target.value === "strips" ? null : (e.target.value as "box" | "ellipse");
                setDraft((p) => setZoneCover(p, z.id, cover, frame));
                onEditArea(cover ? z.id : null);
              }}
            >
              <option value="strips">Its strips</option>
              <option value="box">Area: box</option>
              <option value="ellipse">Area: ellipse</option>
            </select>
            {z.area && (
              <button className={`small ${editing === z.id ? "on" : ""}`} aria-pressed={editing === z.id} title="Move, resize and turn the area on the canvas" onClick={() => onEditArea(editing === z.id ? null : z.id)}>
                {editing === z.id ? "Done" : "Edit"}
              </button>
            )}
            <span className="grow" />
            <label className="row small muted" style={{ gap: 4 }} title="How far the light fades out past the edge, onto the strips around it">
              Soft edge
              <NumberInput value={z.soft_edge ?? 0} min={0} max={1000} step={5} width={52} onChange={(v) => setDraft((p) => updateZone(p, z.id, { soft_edge: v }), `ze-${z.id}`)} />
              cm
            </label>
            {i > 0 && (
              <button className="ghost small" title={`Move up. Where zones overlap, the upper one lies on top`} aria-label={`Move ${z.name} up`} onClick={() => setDraft((p) => raiseZone(p, z.id, zones[i - 1].id))}>
                ▲
              </button>
            )}
          </div>,
        ),
      )}
      {row(NO_ZONE, <i className="muted">No zone</i>, null)}
      {space !== null && others.length > 0 && (
        <>
          <div className="space-group">Other spaces</div>
          {others.map((s) => (
            <button key={s.id} className="ghost row" style={{ width: "100%", gap: 8, justifyContent: "flex-start" }} onClick={() => onSpace?.(s.id)}>
              <span className="space-swatch" style={{ background: s.color }} />
              <span className="grow" style={{ textAlign: "left" }}>
                {s.name}
              </span>
              <span className="small muted">{plural(zonesIn(draft, s.id).length, "zone")}</span>
            </button>
          ))}
          <button className="ghost small" onClick={() => onSpace?.(null)}>
            Show all spaces
          </button>
        </>
      )}
    </div>
  );
}

/** Toolbar button. With strips selected it opens a menu to put them in a zone; otherwise it makes an empty one. */
export function ZoneButton({
  draft,
  space,
  selIds,
  open,
  setOpen,
  onPress,
  onNew,
  onAssign,
}: {
  draft: Project;
  space: string | null;
  selIds: string[];
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The button (or its key) was pressed: opens the menu, or makes an empty zone. */
  onPress: () => void;
  onNew: () => void;
  onAssign: (zone: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [open, setOpen]);
  const n = selIds.length;
  const ids = new Set(selIds);
  const inZones = new Set(draft.fixtures.filter((f) => ids.has(f.id)).map((f) => f.zone ?? NO_ZONE));
  const all = (zone: string) => inZones.size === 1 && inZones.has(zone);
  return (
    <div className="file-menu zone-menu" ref={box}>
      <button
        className={open ? "on" : "ghost"}
        onClick={onPress}
        title={n > 0 ? `Zone (Z): put the ${plural(n, "selected strip")} in a new or existing zone` : "Zone (Z): make a new empty zone. Select strips first to put them in it"}
      >
        <Icon name="zone" size={15} />
        <span className="lbl-place">Zone</span>
        {n > 0 && <span className="muted">▾</span>}
      </button>
      {open && n > 0 && (
        <div className="menu">
          <div className="menu-label">Put {plural(n, "strip")} in</div>
          <button className="accent-text" onClick={onNew}>
            + New zone
          </button>
          <div className="zone-menu-list">
            {zonesIn(draft, space).map((z) => (
              <button key={z.id} className={all(z.id) ? "on" : ""} onClick={() => onAssign(z.id)}>
                <span className="row" style={{ gap: 8, minWidth: 0 }}>
                  <span className="space-swatch" style={{ background: z.color }} />
                  <span className="zone-menu-name">{z.name}</span>
                </span>
                <span className="small muted">
                  {(space === null && spaceById(draft, zoneSpace(draft, z))?.name) || plural(draft.fixtures.filter((f) => f.zone === z.id).length, "strip")}
                </span>
              </button>
            ))}
          </div>
          {!all(NO_ZONE) && (
            <>
              <div className="menu-sep" />
              <button onClick={() => onAssign(null)}>No zone</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ZoneSelect({
  draft,
  value,
  onChange,
  mixed,
}: {
  draft: Project;
  value: string | undefined;
  onChange: (z: string | null) => void;
  mixed?: boolean;
}) {
  return (
    <select
      value={mixed ? "__mixed" : (value ?? "")}
      onChange={(e) => {
        if (e.target.value === "__new") return;
        onChange(e.target.value || null);
      }}
    >
      {mixed && (
        <option value="__mixed" disabled>
          (mixed)
        </option>
      )}
      <option value="">No zone</option>
      {zonesOf(draft).map((z) => (
        <option key={z.id} value={z.id}>
          {z.name}
        </option>
      ))}
    </select>
  );
}

// ---------- Multi-selection inspector ----------

export function MultiInspector({
  fs,
  draft,
  setDraft,
  onSelect,
  openDialog,
}: {
  fs: Fixture[];
  draft: Project;
  setDraft: SetDraft;
  onSelect: (ids: string[]) => void;
  openDialog: (d: Dialog) => void;
}) {
  const ids = fs.map((f) => f.id);
  const px = fs.reduce((s, f) => s + f.pixel_count, 0);
  const zonesIn = new Set(fs.map((f) => f.zone ?? ""));
  const outputs = new Set(fs.map((f) => `${f.patch.node}|${f.patch.output}`));
  const [gap, setGap] = useState(10);
  const offCount = fs.filter((f) => f.off).length;
  const setOff = (off: boolean) =>
    setDraft((p) => ({
      ...p,
      fixtures: p.fixtures.map((f) => (ids.includes(f.id) ? { ...f, off: off || undefined } : f)),
    }));
  const b = bounds(fs);
  const alignBtn = (edge: Edge, label: string, title: string) => (
    <button className="ghost small" title={title} onClick={() => setDraft((p) => align(p, ids, edge))}>
      {label}
    </button>
  );
  return (
    <>
      <div className="section">
        <div className="row">
          <b className="grow">{fs.length} strips selected</b>
          <button className="ghost" onClick={() => onSelect([])} title="Esc">
            ✕
          </button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {px.toLocaleString()} px on {outputs.size} output
          {outputs.size === 1 ? "" : "s"}
          {b ? ` · ${((b[2] - b[0]) / 100).toFixed(2)} × ${((b[3] - b[1]) / 100).toFixed(2)} m` : ""}
        </div>
      </div>
      <div className="section">
        <h3>Light</h3>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="ghost small" onClick={() => setOff(false)} disabled={offCount === 0}>
            Turn on
          </button>
          <button className="ghost small" onClick={() => setOff(true)} disabled={offCount === fs.length}>
            Turn off
          </button>
          <span className="small muted">{offCount === 0 ? "All on" : offCount === fs.length ? "All off in every scene" : `${offCount} of ${fs.length} off`}</span>
        </div>
      </div>
      <div className="section">
        <h3>Zone</h3>
        <ZoneSelect draft={draft} value={[...zonesIn][0] || undefined} mixed={zonesIn.size > 1} onChange={(z) => setDraft((p) => setZone(p, ids, z))} />
      </div>
      <div className="section">
        <h3>Patch</h3>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="primary" onClick={() => openDialog({ kind: "autopatch", ids })}>
            Auto-patch…
          </button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          Puts the strips one after another on outputs and nodes you pick, in map order.
        </div>
        <div className="grid2" style={{ marginTop: 8 }}>
          <label>Colour order</label>
          <ColorOrderSelect
            value={fs[0].color_order ?? "RGB"}
            mixed={new Set(fs.map((f) => f.color_order ?? "RGB")).size > 1}
            onChange={(v) =>
              setDraft((p) => ({
                ...p,
                fixtures: p.fixtures.map((f) => (ids.includes(f.id) ? { ...f, color_order: v } : f)),
              }))
            }
          />
          <label>LED type</label>
          <input
            placeholder={new Set(fs.map((f) => f.led_type ?? "")).size > 1 ? "(mixed)" : ""}
            value={new Set(fs.map((f) => f.led_type ?? "")).size === 1 ? (fs[0].led_type ?? "") : ""}
            onChange={(e) =>
              setDraft(
                (p) => ({
                  ...p,
                  fixtures: p.fixtures.map((f) => (ids.includes(f.id) ? { ...f, led_type: e.target.value || undefined } : f)),
                }),
                "multi-led",
              )
            }
          />
        </div>
      </div>
      <div className="section">
        <h3>Arrange</h3>
        <div className="grid2">
          <label>Align</label>
          <div className="row" style={{ gap: 2, flexWrap: "wrap" }}>
            {alignBtn("left", "⇤", "Left edges")}
            {alignBtn("hcenter", "↔", "Centres, horizontally")}
            {alignBtn("right", "⇥", "Right edges")}
            {alignBtn("top", "⤒", "Top edges")}
            {alignBtn("vcenter", "↕", "Centres, vertically")}
            {alignBtn("bottom", "⤓", "Bottom edges")}
          </div>
          <label>Spread</label>
          <div className="row" style={{ gap: 2 }}>
            <button className="ghost small" title="Even spacing left to right" onClick={() => setDraft((p) => distribute(p, ids, "x"))}>
              ⟷ even
            </button>
            <button className="ghost small" title="Even spacing top to bottom" onClick={() => setDraft((p) => distribute(p, ids, "y"))}>
              ↕ even
            </button>
          </div>
          <label>Gap</label>
          <div className="row" style={{ gap: 2 }}>
            <NumberInput value={gap} min={0} width={50} onChange={setGap} />
            <span className="small muted">cm</span>
            <button className="ghost small" title="Side by side with this gap" onClick={() => setDraft((p) => distribute(p, ids, "x", gap))}>
              ⟷
            </button>
            <button className="ghost small" title="Stacked with this gap" onClick={() => setDraft((p) => distribute(p, ids, "y", gap))}>
              ↕
            </button>
          </div>
          <label>Rotate</label>
          <div className="row" style={{ gap: 2 }}>
            <button className="ghost small" onClick={() => setDraft((p) => rotateMany(p, ids, -90))}>
              ⟲ 90°
            </button>
            <button className="ghost small" onClick={() => setDraft((p) => rotateMany(p, ids, 90))}>
              ⟳ 90°
            </button>
            <button className="ghost small" onClick={() => setDraft((p) => rotateMany(p, ids, 180))}>
              180°
            </button>
          </div>
        </div>
      </div>
      <div className="section row" style={{ flexWrap: "wrap" }}>
        <button onClick={() => openDialog({ kind: "array", ids })}>Copies in a row…</button>
        <button onClick={() => setDraft((p) => reverseMany(p, ids))} title="R: data in at the other end">
          Reverse
        </button>
        <button
          className="danger"
          onClick={() => {
            setDraft((p) => removeMany(p, ids));
            onSelect([]);
          }}
        >
          Delete {fs.length}
        </button>
      </div>
      <div className="section small muted">
        Drag any selected strip to move them all. Arrows nudge 1 cm (Shift 10 cm). <span className="kbd">Ctrl</span>+<span className="kbd">D</span> duplicates,{" "}
        <span className="kbd">Ctrl</span>+<span className="kbd">A</span> selects all.
      </div>
    </>
  );
}

// ---------- Dialogs ----------

export type Dialog = { kind: "rows" } | { kind: "autopatch"; ids: string[] } | { kind: "array"; ids: string[] } | { kind: "files" };

function PatchOptions({ draft, o, setO }: { draft: Project; o: AutoPatch; setO: (o: AutoPatch) => void }) {
  return (
    <div className="grid2">
      <label>Nodes</label>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        {draft.nodes.map((n) => (
          <label key={n.id} className="row small" style={{ gap: 3 }}>
            <input
              type="checkbox"
              checked={o.nodes.includes(n.id)}
              onChange={(e) =>
                setO({
                  ...o,
                  nodes: e.target.checked
                    ? draft.nodes.filter((x) => o.nodes.includes(x.id) || x.id === n.id).map((x) => x.id)
                    : o.nodes.filter((x) => x !== n.id),
                })
              }
            />
            {n.name}
          </label>
        ))}
      </div>
      <label>Start at</label>
      <select value={o.startOutput} onChange={(e) => setO({ ...o, startOutput: Number(e.target.value) })}>
        {[1, 2, 3, 4, 5, 6, 7, 8].map((x) => (
          <option key={x} value={x}>
            Out {x} on the first node
          </option>
        ))}
      </select>
      <label>Outputs</label>
      <div className="seg-choice">
        <button className={o.mode === "fill" ? "on" : ""} onClick={() => setO({ ...o, mode: "fill" })}>
          fill each output
        </button>
        <button className={o.mode === "one-per-output" ? "on" : ""} onClick={() => setO({ ...o, mode: "one-per-output" })}>
          one strip per output
        </button>
      </div>
      <label>Order</label>
      <select value={o.order} onChange={(e) => setO({ ...o, order: e.target.value as Order })}>
        <option value="top-bottom">Top to bottom</option>
        <option value="left-right">Left to right</option>
        <option value="name">By name</option>
        <option value="selection">As selected</option>
      </select>
    </div>
  );
}

const usePatchOptions = (draft: Project) =>
  useState<AutoPatch>(() => ({
    nodes: draft.nodes.map((n) => n.id),
    startOutput: 1,
    mode: "fill",
    order: "top-bottom",
  }));

function PatchSummary({ draft, before, ids, result }: { draft: Project; before: Project; ids: string[]; result: ReturnType<typeof autoPatch> }) {
  const used = new Map<string, Set<number>>();
  for (const f of result.project.fixtures)
    if (ids.includes(f.id)) {
      const s = used.get(f.patch.node) ?? new Set<number>();
      s.add(f.patch.output);
      used.set(f.patch.node, s);
    }
  const problems = patchReport(result.project).problems.length - patchReport(before).problems.filter((p) => !p.fixture || !ids.includes(p.fixture)).length;
  return (
    <div className="card small" style={{ marginTop: 10 }}>
      {result.placed} of {ids.length} strips patched
      {[...used].map(([n, outs]) => (
        <div key={n} className="muted">
          {draft.nodes.find((x) => x.id === n)?.name}: Out {[...outs].sort((a, b) => a - b).join(", ")}
        </div>
      ))}
      {result.left > 0 && <div className="bad">{result.left} don't fit: add a node or use more outputs.</div>}
      {problems > 0 && <div className="warn">{problems} patch problem(s) after this; see Patch.</div>}
    </div>
  );
}

export function AutoPatchDialog({ draft, setDraft, ids, onClose }: { draft: Project; setDraft: SetDraft; ids: string[]; onClose: () => void }) {
  const [o, setO] = usePatchOptions(draft);
  const result = useMemo(() => autoPatch(draft, ids, o), [draft, ids, o]);
  return (
    <Modal title={`Auto-patch ${ids.length} strip${ids.length === 1 ? "" : "s"}`} onClose={onClose}>
      <PatchOptions draft={draft} o={o} setO={setO} />
      <PatchSummary draft={draft} before={draft} ids={ids} result={result} />
      <div className="row" style={{ marginTop: 12, justifyContent: "flex-end" }}>
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={result.placed === 0}
          onClick={() => {
            setDraft(result.project);
            onClose();
          }}
        >
          Patch
        </button>
      </div>
    </Modal>
  );
}

export function RowsDialog({ draft, setDraft, onDone, onClose }: { draft: Project; setDraft: SetDraft; onDone: (ids: string[]) => void; onClose: () => void }) {
  const [row, setRow] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("stripRow") ?? "") as Record<string, unknown>;
      return {
        count: 8,
        lengthM: 1.5,
        ledsPerM: 120,
        direction: "horizontal" as const,
        spacingCm: 20,
        name: "Strip",
        snake: false,
        ledType: "",
        ...saved,
      };
    } catch {
      return {
        count: 8,
        lengthM: 1.5,
        ledsPerM: 120,
        direction: "horizontal" as "horizontal" | "vertical",
        spacingCm: 20,
        name: "Strip",
        snake: false,
        ledType: "",
      };
    }
  });
  const [start, setStart] = useState(() => freeSpot(draft));
  const [zone, setZoneId] = useState<string | null>(null);
  const [newZone, setNewZone] = useState("");
  const [o, setO] = usePatchOptions(draft);
  const set = (c: Partial<typeof row>) => setRow({ ...row, ...c });
  const pixels = Math.max(1, Math.round(row.lengthM * row.ledsPerM));
  const build = () => {
    let p = draft;
    let z = zone;
    if (newZone.trim()) {
      const r = addZone(p, newZone.trim());
      p = r.project;
      z = r.id;
    }
    const added = addStripRow(
      p,
      {
        count: row.count,
        lengthCm: row.lengthM * 100,
        ledsPerM: row.ledsPerM,
        direction: row.direction,
        spacingCm: row.spacingCm,
        start,
        name: row.name || "Strip",
        snake: row.snake,
        zone: z ?? undefined,
        ledType: row.ledType || undefined,
      },
      o.nodes[0] ?? draft.nodes[0]?.id ?? "",
      o.startOutput,
    );
    return {
      added,
      patched: autoPatch(added.project, added.ids, {
        ...o,
        order: "selection",
      }),
    };
  };
  const preview = draft.nodes.length > 0 ? build() : null;
  return (
    <Modal title="Add a row of strips" onClose={onClose}>
      <div className="grid2">
        <label>Strips</label>
        <div className="row">
          <NumberInput value={row.count} min={1} max={200} width={56} onChange={(v) => set({ count: Math.round(v) })} />
          <span className="small muted">named</span>
          <input value={row.name} onChange={(e) => set({ name: e.target.value })} style={{ width: 110 }} />
          <span className="small muted">1, 2, 3…</span>
        </div>
        <label>Each</label>
        <div className="row">
          <NumberInput value={row.lengthM} min={0.01} step={0.1} width={60} onChange={(v) => set({ lengthM: v })} /> m at
          <NumberInput value={row.ledsPerM} min={1} width={56} onChange={(v) => set({ ledsPerM: v })} /> LEDs/m
          <span className="small muted">= {pixels} px</span>
        </div>
        <label>Running</label>
        <div className="seg-choice">
          <button className={row.direction === "horizontal" ? "on" : ""} onClick={() => set({ direction: "horizontal" })}>
            left to right
          </button>
          <button className={row.direction === "vertical" ? "on" : ""} onClick={() => set({ direction: "vertical" })}>
            top to bottom
          </button>
        </div>
        <label>Spacing</label>
        <div className="row">
          <NumberInput value={row.spacingCm} min={0} width={60} onChange={(v) => set({ spacingCm: v })} /> cm between strips
          <label className="row small" style={{ gap: 3 }}>
            <input type="checkbox" checked={row.snake} onChange={(e) => set({ snake: e.target.checked })} /> every other runs back
          </label>
        </div>
        <label>First at</label>
        <div className="row small">
          x <NumberInput value={start[0]} width={60} onChange={(v) => setStart([v, start[1]])} /> y{" "}
          <NumberInput value={start[1]} width={60} onChange={(v) => setStart([start[0], v])} /> cm
        </div>
        <label>Zone</label>
        <div className="row">
          <ZoneSelect draft={draft} value={zone ?? undefined} onChange={setZoneId} />
          <input placeholder="or a new zone" value={newZone} onChange={(e) => setNewZone(e.target.value)} style={{ width: 130 }} />
        </div>
        <label>LED type</label>
        <input value={row.ledType} placeholder="e.g. WS2812B 120/m" onChange={(e) => set({ ledType: e.target.value })} />
      </div>
      <h3 style={{ marginTop: 14 }}>Patch</h3>
      {draft.nodes.length === 0 ? (
        <div className="small warn">Add a node first.</div>
      ) : (
        <>
          <PatchOptions draft={draft} o={o} setO={setO} />
          {preview && <PatchSummary draft={draft} before={draft} ids={preview.added.ids} result={preview.patched} />}
        </>
      )}
      <div className="row" style={{ marginTop: 12, justifyContent: "flex-end" }}>
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={!preview}
          onClick={() => {
            if (!preview) return;
            localStorage.setItem("stripRow", JSON.stringify(row));
            setDraft(preview.patched.project);
            onDone(preview.added.ids);
            onClose();
          }}
        >
          Add {row.count} strips ({(row.count * pixels).toLocaleString()} px)
        </button>
      </div>
    </Modal>
  );
}

export function ArrayDialog({
  draft,
  setDraft,
  ids,
  onDone,
  onClose,
}: {
  draft: Project;
  setDraft: SetDraft;
  ids: string[];
  onDone: (ids: string[]) => void;
  onClose: () => void;
}) {
  const b = bounds(draft.fixtures.filter((f) => ids.includes(f.id)));
  const h = b ? Math.ceil((b[3] - b[1] + 10) / 5) * 5 : 20;
  const [count, setCount] = useState(1);
  const [d, setD] = useState<[number, number]>([0, Math.max(10, h)]);
  return (
    <Modal title={`Copies of ${ids.length} strip${ids.length === 1 ? "" : "s"}`} onClose={onClose}>
      <div className="grid2">
        <label>Copies</label>
        <NumberInput value={count} min={1} max={100} width={60} onChange={(v) => setCount(Math.round(v))} />
        <label>Each moved</label>
        <div className="row small">
          x <NumberInput value={d[0]} width={64} onChange={(v) => setD([v, d[1]])} /> y{" "}
          <NumberInput value={d[1]} width={64} onChange={(v) => setD([d[0], v])} /> cm
        </div>
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>
        Copies keep the zone, LED type and colour order, and go on the same output after what is there. Auto-patch them after.
      </div>
      <div className="row" style={{ marginTop: 12, justifyContent: "flex-end" }}>
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          onClick={() => {
            const r = arrayCopies(draft, ids, count, d[0], d[1]);
            setDraft(r.project);
            onDone(r.ids);
            onClose();
          }}
        >
          Make {count * ids.length} strips
        </button>
      </div>
    </Modal>
  );
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FilesDialog({ draft, setDraft, onClose }: { draft: Project; setDraft: SetDraft; onClose: () => void }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const base = (draft.name || "helioma").replace(/[^\w-]+/g, "-").toLowerCase();
  const load = async (file: File) => {
    try {
      const text = await file.text();
      if (/\.csv$/i.test(file.name) || !text.trimStart().startsWith("{")) {
        const r = importCsv(draft, text);
        if (r.added + r.updated > 0) setDraft(r.project);
        setMsg({
          ok: r.errors.length === 0,
          text:
            `${r.updated} updated, ${r.added} added.` +
            (r.errors.length ? ` Skipped: ${r.errors.slice(0, 5).join("; ")}${r.errors.length > 5 ? "…" : ""}` : ""),
        });
      } else {
        const p = importLayout(draft, text);
        setDraft(p);
        setMsg({
          ok: true,
          text: `Loaded ${p.nodes.length} nodes, ${p.fixtures.length} strips, ${(p.zones ?? []).length} zones. Scenes and modes are unchanged.`,
        });
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <Modal title="Import and export the layout" onClose={onClose}>
      <h3>Export</h3>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <button onClick={() => download(`${base}-layout.json`, exportLayout(draft), "application/json")}>Layout (.json)</button>
        <button onClick={() => download(`${base}-strips.csv`, exportCsv(draft), "text/csv")}>Strip list (.csv)</button>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        The JSON has nodes, zones and strips, for a backup or another project. The CSV opens in a spreadsheet: name, zone, node, output, start pixel, pixels,
        points (cm), length, LED type, colour order.
      </div>
      <h3 style={{ marginTop: 14 }}>Import</h3>
      <input type="file" accept=".json,.csv,text/csv,application/json" onChange={(e) => e.target.files?.[0] && void load(e.target.files[0])} />
      <div className="small muted" style={{ marginTop: 6 }}>
        A layout or project .json replaces the nodes, zones and strips. A .csv updates strips by name and adds new ones (they need node, points and pixels).
        They reach the lights at once, and Undo takes them back.
      </div>
      {msg && (
        <div className={`small ${msg.ok ? "" : "warn"}`} style={{ marginTop: 8 }}>
          {msg.text}
        </div>
      )}
    </Modal>
  );
}

// ---------- Patch overview ----------

export function PatchView({
  draft,
  setDraft,
  selIds,
  onSelect,
  onShow,
}: {
  draft: Project;
  setDraft: SetDraft;
  selIds: string[];
  onSelect: (ids: string[]) => void;
  /** Select and show on the map. */
  onShow: (ids: string[]) => void;
}) {
  const rep = useMemo(() => patchReport(draft), [draft]);
  const zone = new Map(zonesOf(draft).map((z) => [z.id, z]));
  const sel = new Set(selIds);
  const click = (e: React.MouseEvent, id: string) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) onSelect(sel.has(id) ? selIds.filter((x) => x !== id) : [...selIds, id]);
    else onSelect([id]);
  };
  return (
    <div className="patch-view">
      <div className="patch-summary">
        <span>
          <b>{draft.nodes.length}</b> nodes
        </span>
        <span>
          <b>{draft.fixtures.length}</b> strips
        </span>
        <span>
          <b>{rep.pixels.toLocaleString()}</b> px
        </span>
        <span>
          <b>{rep.universes}</b> universes
        </span>
        <span className={rep.problems.length ? "bad" : "ok"}>
          <b>{rep.problems.length}</b> problem
          {rep.problems.length === 1 ? "" : "s"}
        </span>
        {rep.noZone > 0 && <span className="muted">{rep.noZone} without a zone</span>}
      </div>
      {rep.problems.length > 0 && (
        <div className="patch-problems">
          {rep.problems.map((p, i) => (
            <div key={i} className={p.fixture ? "link" : ""} onClick={() => p.fixture && onShow([p.fixture])}>
              ⚠ {p.text}
            </div>
          ))}
        </div>
      )}
      {draft.nodes.map((n) => {
        const outs = rep.outputs.filter((o) => o.node.id === n.id);
        const used = outs.reduce((s, o) => s + Math.min(o.used, o.capacity), 0);
        return (
          <div key={n.id} className="patch-node">
            <div className="row patch-node-head">
              <b className="grow">
                {n.name} <span className="small muted">{n.ip}</span>
              </b>
              <span className="small muted">
                {n.universes_per_output} universe
                {n.universes_per_output > 1 ? "s" : ""}/output from {n.first_universe} · {outs.length}/8 outputs · {used.toLocaleString()}/
                {(8 * outputCapacity(n)).toLocaleString()} px
              </span>
              <button
                className="ghost small"
                title="Close gaps on every output of this node"
                onClick={() => setDraft((p) => [1, 2, 3, 4, 5, 6, 7, 8].reduce((q, o) => repackOutput(q, n.id, o), p))}
              >
                Pack
              </button>
            </div>
            <table className="patch-table">
              <thead>
                <tr>
                  <th style={{ width: 110 }}>Output</th>
                  <th>Strip</th>
                  <th>Zone</th>
                  <th style={{ width: 90 }}>Pixels</th>
                  <th style={{ width: 60 }}>Count</th>
                  <th style={{ width: 80 }}>Universe</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {outs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="muted small">
                      Nothing patched to this node.
                    </td>
                  </tr>
                )}
                {outs.map((o) =>
                  o.entries.map((e, i) => {
                    const z = e.f.zone ? zone.get(e.f.zone) : undefined;
                    return (
                      <tr
                        key={e.f.id}
                        className={`${sel.has(e.f.id) ? "sel" : ""} ${e.problems.length ? "has-problem" : ""}`}
                        onClick={(ev) => click(ev, e.f.id)}
                        onDoubleClick={() => onShow([e.f.id])}
                      >
                        {i === 0 && (
                          <td rowSpan={o.entries.length} className="patch-out">
                            <div className="row" style={{ gap: 6 }}>
                              <b>Out {o.output}</b>
                              <span className={`small ${o.used > o.capacity ? "bad" : "muted"}`}>
                                {o.used}/{o.capacity}
                              </span>
                            </div>
                            <div className="bar" title={`${o.used}/${o.capacity} px`}>
                              <div
                                style={{
                                  width: `${Math.min(100, (o.used / o.capacity) * 100)}%`,
                                  background: o.used > o.capacity ? "var(--bad)" : undefined,
                                }}
                              />
                            </div>
                          </td>
                        )}
                        <td>{e.f.name}</td>
                        <td>
                          {z ? (
                            <span className="zone-tag" style={{ borderColor: z.color }}>
                              {z.name}
                            </span>
                          ) : (
                            <span className="muted small">none</span>
                          )}
                        </td>
                        <td className="mono">
                          {e.start}-{e.end - 1}
                        </td>
                        <td className="mono">{e.f.pixel_count}</td>
                        <td className="mono">{e.universes[0] === e.universes[1] ? e.universes[0] : `${e.universes[0]}-${e.universes[1]}`}</td>
                        <td className="small bad">{e.problems.join("; ")}</td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
          </div>
        );
      })}
      {rep.orphans.length > 0 && (
        <div className="patch-node">
          <b className="bad">Strips on a node that is not in the project</b>
          {rep.orphans.map((f) => (
            <div key={f.id} className="link" onClick={() => onShow([f.id])}>
              {f.name}
            </div>
          ))}
        </div>
      )}
      <div className="small muted" style={{ padding: "8px 0 24px" }}>
        Click a row to select (Ctrl/Shift for several), double-click to show it on the map. Select strips and use Auto-patch to re-patch them.
      </div>
    </div>
  );
}
