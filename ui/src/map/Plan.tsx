// Room-first mapping: a floor plan picture under the map, a measuring tool to set its scale,
// and "walk the strips": each strip lights on the real LEDs in turn and you draw where it is.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { Fixture, Floorplan, Project, ProjectSpace } from "../types";
import { NumberInput, Slider } from "../ui";

type SetDraft = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

/** The floor plan picture, reloaded when `version` changes. Null until it loads (or when none). */
export function useFloorplanImage(version: number, placed: boolean): HTMLImageElement | null {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!placed) {
      setImg(null);
      return;
    }
    const i = new Image();
    i.onload = () => setImg(i);
    i.onerror = () => setImg(null);
    i.src = `/api/floorplan?v=${version}`;
  }, [version, placed]);
  return img;
}

/** What the map canvas draws for the floor plan: the picture and where it goes. */
export type PlanUnderlay = { img: CanvasImageSource; x: number; y: number; w: number; h: number; opacity: number };

/**
 * The picture as drawn: as it is, or with "lines only" the light background made transparent and
 * the dark lines recoloured. Done once per picture and setting, not per frame.
 */
export function usePlanSource(img: HTMLImageElement | null, fp: Floorplan | undefined): CanvasImageSource | null {
  const color = fp?.line_color;
  const threshold = fp?.line_threshold ?? 0.5;
  const key = color ? `${color.join(",")}|${threshold}` : "";
  return useMemo(() => {
    if (!img || img.naturalWidth === 0) return null;
    if (!color) return img;
    return linesOnly(img, color, threshold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, key]);
}

function linesOnly(img: HTMLImageElement, color: [number, number, number], threshold: number): HTMLCanvasElement {
  // At most 2048 px wide: plenty for a plan, and quick to process.
  const k = Math.min(1, 2048 / img.naturalWidth);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const d = data.data;
  const t = Math.min(0.95, Math.max(0, threshold));
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    // Transparent counts as background (white).
    const lum = ((0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255) * a + (1 - a);
    const dark = 1 - lum;
    // Lighter than the threshold: gone. Darker: fades in quickly, so thin anti-aliased lines stay.
    const alpha = Math.min(1, Math.max(0, (dark - (1 - t) * 0.5) / Math.max(0.05, (1 - t) * 0.5)));
    d[i] = color[0];
    d[i + 1] = color[1];
    d[i + 2] = color[2];
    d[i + 3] = Math.round(alpha * 255);
  }
  ctx.putImageData(data, 0, 0);
  return c;
}

/** The URL of the project's floor plan picture (space null) or a space's. */
export const planUrl = (space: string | null, version: number) =>
  space ? `/api/floorplan?space=${encodeURIComponent(space)}&v=${version}` : `/api/floorplan?v=${version}`;

/** Every placed floor plan (the project's under key "", each space's under its id). */
function placedPlans(project: Project): [string, Floorplan][] {
  const out: [string, Floorplan][] = project.floorplan ? [["", project.floorplan]] : [];
  for (const sp of project.spaces ?? []) if (sp.floorplan) out.push([sp.id, sp.floorplan]);
  return out;
}

/**
 * Every placed floor plan as the map canvas wants it (the project's, then each space's), so every
 * tab shows the same map. `images` has the loaded pictures by key ("" for the project's).
 */
export function usePlans(project: Project, version: number): { underlays: PlanUnderlay[]; images: Map<string, HTMLImageElement> } {
  const plans = placedPlans(project);
  const keys = plans.map(([k]) => k).join("|");
  const [images, setImages] = useState<Map<string, HTMLImageElement>>(new Map());
  useEffect(() => {
    let alive = true;
    const next = new Map<string, HTMLImageElement>();
    const want = keys === "" && !project.floorplan ? [] : keys.split("|");
    if (want.length === 0) setImages(next);
    for (const k of want) {
      const i = new Image();
      i.onload = () => {
        if (!alive) return;
        next.set(k, i);
        setImages(new Map(next));
      };
      i.src = planUrl(k || null, version);
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, version]);
  // "Lines only" pictures are worked out once per picture and setting.
  const cache = useRef(new Map<string, { img: HTMLImageElement; key: string; src: CanvasImageSource }>());
  const underlays = plans.flatMap(([k, fp]) => {
    const img = images.get(k);
    if (!img || img.naturalWidth === 0) return [];
    const ck = fp.line_color ? `${fp.line_color.join(",")}|${fp.line_threshold ?? 0.5}` : "";
    let hit = cache.current.get(k);
    if (!hit || hit.img !== img || hit.key !== ck) {
      hit = { img, key: ck, src: fp.line_color ? linesOnly(img, fp.line_color, fp.line_threshold ?? 0.5) : img };
      cache.current.set(k, hit);
    }
    return [{ ...fp, img: hit.src }];
  });
  return { underlays, images };
}

/** The placed floor plans as the map canvas wants them, so every tab shows the same map. */
export function usePlanUnderlay(project: Project): PlanUnderlay[] {
  const [version] = useState(() => Date.now());
  return usePlans(project, version).underlays;
}

/** Floor plan: upload, opacity, place, and scale it by measuring a known distance. */
export function FloorplanPanel({
  draft,
  setDraft,
  space = null,
  onSpace,
  img,
  onUploaded,
  measuring,
  setMeasuring,
  measured,
  onClose,
  onError,
  onFit,
}: {
  draft: Project;
  setDraft: SetDraft;
  /** Edit this space's floor plan; null: the project's. */
  space?: ProjectSpace | null;
  /** Switch between the selected space's own plan (true) and the one under everything. Absent: no space is selected. */
  onSpace?: (own: boolean) => void;
  img: HTMLImageElement | null;
  onUploaded: () => void;
  measuring: boolean;
  setMeasuring: (on: boolean) => void;
  /** The last measured line on the map, in cm. */
  measured: { a: [number, number]; b: [number, number] } | null;
  onClose: () => void;
  onError: (e: string | null) => void;
  /** Fit the map view to the content. */
  onFit?: () => void;
}) {
  const sid = space?.id ?? null;
  const fp = sid ? draft.spaces?.find((x) => x.id === sid)?.floorplan : draft.floorplan;
  /** Change the plan being edited (undefined: remove it). */
  const withPlan = (p: Project, f: (q: Floorplan | undefined) => Floorplan | undefined): Project => {
    if (sid) {
      return {
        ...p,
        spaces: (p.spaces ?? []).map((x) => {
          if (x.id !== sid) return x;
          const next = f(x.floorplan);
          const { floorplan: _old, ...rest } = x;
          void _old;
          return next ? { ...rest, floorplan: next } : rest;
        }),
      };
    }
    const next = f(p.floorplan);
    const { floorplan: _old, ...rest } = p;
    void _old;
    return next ? { ...rest, floorplan: next } : rest;
  };
  const [real, setReal] = useState(100);
  // Plans are often dimensioned in mm; the scale accepts mm, cm or m.
  const [unit, setUnit] = useState<"mm" | "cm" | "m">(() => {
    const u = localStorage.getItem("planUnit");
    return u === "mm" || u === "m" ? u : "cm";
  });
  useEffect(() => localStorage.setItem("planUnit", unit), [unit]);
  const realCm = real * (unit === "mm" ? 0.1 : unit === "m" ? 100 : 1);
  const set = (c: Partial<Floorplan>, key?: string) => setDraft((p) => withPlan(p, (q) => (q ? { ...q, ...c } : q)), key);

  const upload = async (file: File) => {
    try {
      const r = await fetch(planUrl(sid, Date.now()), { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!r.ok) throw new Error(await r.text());
      // Place it over the stage width, keeping its shape.
      const url = URL.createObjectURL(file);
      const probe = new Image();
      probe.onload = () => {
        const aspect = probe.naturalHeight / Math.max(1, probe.naturalWidth);
        // Over the space's box, or the stage.
        const [x, y, w] = space ? [space.x, space.y, space.w] : [0, 0, draft.stage.width];
        setDraft((p) => withPlan(p, (q) => ({ x, y, w, h: Math.round(w * aspect), opacity: q?.opacity ?? 0.5 })));
        URL.revokeObjectURL(url);
        onUploaded();
      };
      probe.src = url;
      onError(null);
    } catch (e) {
      onError(`Floor plan: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const len = measured ? Math.hypot(measured.b[0] - measured.a[0], measured.b[1] - measured.a[1]) : 0;
  const applyScale = () => {
    if (!fp || !measured || len < 1 || realCm <= 0) return;
    const f = realCm / len;
    const [ax, ay] = measured.a;
    setDraft((p) => withPlan(p, (q) => (q ? { ...q, x: ax + (q.x - ax) * f, y: ay + (q.y - ay) * f, w: q.w * f, h: q.h * f } : q)));
  };

  return (
    <div className="section">
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>
          Floor plan{space ? ` · ${space.name}` : ""}
        </h3>
        <button className="ghost small" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="small muted" style={{ margin: "4px 0 8px" }}>
        A drawing or photo of the room under the map, so you place strips where they really are. PNG, JPEG, SVG or WebP.
        {space
          ? (draft.spaces ?? []).length > 1
            ? " Each space has a plan of its own: click another one on the map for its plan."
            : ""
          : (draft.spaces ?? []).length > 0
            ? ` This is the plan under everything.${(draft.spaces ?? []).length > 1 ? " Click a space on the map to give it a plan of its own." : ""}`
            : ""}
      </div>
      {onSpace && (space ? draft.floorplan !== undefined : true) && (
        <button className="ghost small" style={{ marginBottom: 8 }} onClick={() => onSpace(!space)}>
          {space ? "Change the plan under everything" : "Change the space's own plan"}
        </button>
      )}
      <input
        type="file"
        style={{ maxWidth: "100%" }}
        accept="image/png,image/jpeg,image/svg+xml,image/webp"
        onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
      />
      <NorthSetting draft={draft} setDraft={setDraft} space={sid} />
      {fp && (
        <>
          <div className="grid2" style={{ marginTop: 8 }}>
            <label>Show</label>
            <Slider defaultValue={0.5} value={fp.opacity} onChange={(v) => set({ opacity: v }, "fp-op")} format={(v) => `${Math.round(v * 100)}%`} />
            <label>Lines only</label>
            <label className="row small" title="Plans are often dark lines on white: drop the white and draw the lines in a colour">
              <input type="checkbox" checked={!!fp.line_color} onChange={(e) => set({ line_color: e.target.checked ? [255, 255, 255] : undefined })} />
              remove the white background
            </label>
            {fp.line_color && (
              <>
                <label>Line colour</label>
                <input
                  type="color"
                  value={toHex(fp.line_color)}
                  onChange={(e) => set({ line_color: fromHex(e.target.value) }, "fp-color")}
                  style={{ width: 48, padding: 2 }}
                />
                <label title="Higher keeps fainter lines; lower keeps only the darkest">Keep lines</label>
                <Slider
                  value={fp.line_threshold ?? 0.5}
                  defaultValue={0.5}
                  onChange={(v) => set({ line_threshold: v }, "fp-th")}
                  format={(v) => (v < 0.35 ? "darkest" : v > 0.7 ? "faint too" : "most")}
                />
              </>
            )}
            <label>Left, top (cm)</label>
            <div className="row" style={{ gap: 4 }}>
              <NumberInput value={Math.round(fp.x)} width={64} step={5} onChange={(v) => set({ x: v }, "fp-x")} />
              <NumberInput value={Math.round(fp.y)} width={64} step={5} onChange={(v) => set({ y: v }, "fp-y")} />
            </div>
            <label>Width (cm)</label>
            <NumberInput value={Math.round(fp.w)} width={80} step={10} onChange={(v) => v > 0 && set({ w: v, h: (fp.h / fp.w) * v }, "fp-w")} />
          </div>
          {!img && <div className="small warn">The picture could not be loaded.</div>}
          <h3 style={{ marginTop: 12 }}>Scale</h3>
          <div className="small muted">Measure something whose length you know, like a wall or a door, then type its real length.</div>
          <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
            <button className={measuring ? "on" : ""} onClick={() => setMeasuring(!measuring)}>
              {measuring ? "Click two points…" : "Measure"}
            </button>
            {measured && (
              <>
                <span className="small">{len.toFixed(0)} cm on the map is really</span>
                <NumberInput value={real} min={0.01} width={70} onChange={setReal} />
                <select value={unit} onChange={(e) => setUnit(e.target.value as "mm" | "cm" | "m")} style={{ width: 64 }}>
                  <option value="mm">mm</option>
                  <option value="cm">cm</option>
                  <option value="m">m</option>
                </select>
                <button className="primary" onClick={applyScale}>
                  Scale the plan
                </button>
              </>
            )}
          </div>
          {measured && len >= 1 && (fp.w * realCm) / len > 10000 && (
            <div className="small warn" style={{ marginTop: 4 }}>
              That makes the plan {((fp.w * realCm) / len / 100).toFixed(0)} m wide. Building plans are usually in mm: pick mm.
            </div>
          )}
          <div className="small muted" style={{ marginTop: 4 }}>
            Plan is {(fp.w / 100).toFixed(2)} × {(fp.h / 100).toFixed(2)} m.
          </div>
          <div className="row" style={{ gap: 6, marginTop: 10 }}>
            {!space && (draft.spaces ?? []).length === 0 && (
            <button
              className="ghost small"
              onClick={() => {
                setDraft((p) => (p.floorplan ? stageToPlan(p, p.floorplan) : p));
                onFit?.();
              }}
              title="The stage (where content is drawn) becomes exactly the plan: the plan moves to 0,0 and the strips move with it"
            >
              Stage to plan size
            </button>
            )}
            <button
              className="ghost small danger"
              onClick={() => setDraft((p) => withPlan(p, () => undefined))}
            >
              Remove plan
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Which way north is on the plan, for the Sky layer's sun side. Drag the dial or type degrees. */
function NorthSetting({ draft, setDraft, space }: { draft: Project; setDraft: SetDraft; space: string | null }) {
  const sp = space ? draft.spaces?.find((x) => x.id === space) : undefined;
  const north = sp?.north ?? draft.north ?? 0;
  const setNorth = (v: number) => {
    const n = Math.round((((v % 360) + 360) % 360) * 10) / 10;
    if (sp) {
      setDraft((p) => ({ ...p, spaces: (p.spaces ?? []).map((x) => (x.id === sp.id ? { ...x, north: n } : x)) }), `north-${sp.id}`);
      return;
    }
    setDraft((p) => {
      const { north: _old, ...rest } = p;
      return n === 0 ? rest : { ...rest, north: n };
    }, "north");
  };
  const dial = useRef<SVGSVGElement>(null);
  const fromPointer = (e: { clientX: number; clientY: number; shiftKey: boolean }) => {
    const r = dial.current?.getBoundingClientRect();
    if (!r) return;
    const a = (Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) * 180) / Math.PI;
    setNorth(e.shiftKey ? Math.round(a) : Math.round(a / 5) * 5);
  };
  return (
    <div className="north-setting">
      <svg
        ref={dial}
        viewBox="-30 -30 60 60"
        width={60}
        height={60}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => e.buttons === 1 && fromPointer(e)}
        aria-label="North on the plan"
      >
        <circle r={27} className="dial" />
        <g transform={`rotate(${north})`}>
          <path d="M0 -14 L5 5 L0 1 L-5 5 Z" className="needle" />
          <text y={-17} textAnchor="middle" className="n">
            N
          </text>
        </g>
      </svg>
      <div className="grow">
        <b className="small">North on the plan</b>
        <div className="row small" style={{ gap: 6, marginTop: 4 }}>
          <NumberInput value={north} min={0} max={359} step={5} width={64} onChange={setNorth} />° clockwise from up
        </div>
        <div className="small muted" style={{ marginTop: 4 }}>
          Drag the dial so N points to real north. The Sky layer uses it to light the side of the house facing the sun.
        </div>
      </div>
    </div>
  );
}

/** Strips in the order to walk them: by zone, then by node, output and start pixel. */
export function walkOrder(p: Project): string[] {
  const zi = new Map((p.zones ?? []).map((z, i) => [z.id, i]));
  return [...p.fixtures]
    .sort(
      (a, b) =>
        (zi.get(a.zone ?? "") ?? 999) - (zi.get(b.zone ?? "") ?? 999) ||
        a.patch.node.localeCompare(b.patch.node) ||
        a.patch.output - b.patch.output ||
        (a.patch.start_pixel ?? 0) - (b.patch.start_pixel ?? 0),
    )
    .map((f) => f.id);
}

/** The bar shown while walking the strips. */
export function WalkBar({
  fixture,
  index,
  count,
  zoneName,
  nodeName,
  onBack,
  onSkip,
  onDone,
}: {
  fixture: Fixture;
  index: number;
  count: number;
  zoneName?: string;
  nodeName?: string;
  onBack: () => void;
  onSkip: () => void;
  onDone: () => void;
}) {
  return (
    <div className="banner walk">
      <b>
        Strip {index + 1} of {count}: {fixture.name}
      </b>
      <span className="small">
        {zoneName ? `${zoneName} · ` : ""}
        {nodeName ?? fixture.patch.node} · Out {fixture.patch.output} · {fixture.pixel_count} LEDs. It is lit white now. Click where its data enters, then along
        it to its end (double-click or Enter to finish). The LED count stays.
      </span>
      <span className="grow" />
      <button className="small" onClick={onBack} disabled={index === 0}>
        Back
      </button>
      <button className="small" onClick={onSkip}>
        Skip
      </button>
      <button className="small primary" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

function toHex(c: [number, number, number]): string {
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}

function fromHex(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Make the stage exactly the plan: the plan's corner becomes 0,0, and strips and layer boxes move with it so nothing shifts against the plan. */
export function stageToPlan(p: Project, fp: Floorplan): Project {
  const [dx, dy] = [-fp.x, -fp.y];
  const shift = (q: [number, number]): [number, number] => [q[0] + dx, q[1] + dy];
  return {
    ...p,
    floorplan: { ...fp, x: 0, y: 0 },
    stage: { width: Math.ceil(fp.w), height: Math.ceil(fp.h) },
    fixtures: p.fixtures.map((f) => ({ ...f, points: f.points.map(shift) })),
    scenes: p.scenes?.map((sc) => ({ ...sc, layers: sc.layers.map((l) => (l.area ? { ...l, area: { ...l.area, x: l.area.x + dx, y: l.area.y + dy } } : l)) })),
  };
}
