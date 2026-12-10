// Room-first mapping: a floor plan picture under the map, a measuring tool to set its scale,
// and "walk the strips": each strip lights on the real LEDs in turn and you draw where it is.
import { useEffect, useState } from "react";
import { api } from "../api";
import type { Fixture, Floorplan, Project } from "../types";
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

/** The placed floor plan as the map canvas wants it, so every tab shows the same map. */
export function usePlanUnderlay(project: Project): { img: HTMLImageElement; x: number; y: number; w: number; h: number; opacity: number } | null {
  const [version] = useState(() => Date.now());
  const img = useFloorplanImage(version, !!project.floorplan);
  return img && project.floorplan ? { img, ...project.floorplan } : null;
}

/** Floor plan: upload, opacity, place, and scale it by measuring a known distance. */
export function FloorplanPanel({
  draft,
  setDraft,
  img,
  onUploaded,
  measuring,
  setMeasuring,
  measured,
  onClose,
  onError,
}: {
  draft: Project;
  setDraft: SetDraft;
  img: HTMLImageElement | null;
  onUploaded: () => void;
  measuring: boolean;
  setMeasuring: (on: boolean) => void;
  /** The last measured line on the map, in cm. */
  measured: { a: [number, number]; b: [number, number] } | null;
  onClose: () => void;
  onError: (e: string | null) => void;
}) {
  const fp = draft.floorplan;
  const [real, setReal] = useState(100);
  const set = (c: Partial<Floorplan>, key?: string) => setDraft((p) => (p.floorplan ? { ...p, floorplan: { ...p.floorplan, ...c } } : p), key);

  const upload = async (file: File) => {
    try {
      const r = await fetch("/api/floorplan", { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!r.ok) throw new Error(await r.text());
      // Place it over the stage width, keeping its shape.
      const url = URL.createObjectURL(file);
      const probe = new Image();
      probe.onload = () => {
        const aspect = probe.naturalHeight / Math.max(1, probe.naturalWidth);
        const w = draft.stage.width;
        setDraft((p) => ({ ...p, floorplan: { x: 0, y: 0, w, h: Math.round(w * aspect), opacity: p.floorplan?.opacity ?? 0.5 } }));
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
    if (!fp || !measured || len < 1 || real <= 0) return;
    const f = real / len;
    const [ax, ay] = measured.a;
    setDraft((p) => {
      if (!p.floorplan) return p;
      const q = p.floorplan;
      const floorplan = { ...q, x: ax + (q.x - ax) * f, y: ay + (q.y - ay) * f, w: q.w * f, h: q.h * f };
      return { ...p, floorplan };
    });
  };

  return (
    <div className="section">
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>
          Floor plan
        </h3>
        <button className="ghost small" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="small muted" style={{ margin: "4px 0 8px" }}>
        A drawing or photo of the room under the map, so you place strips where they really are. PNG, JPEG, SVG or WebP.
      </div>
      <input
        type="file"
        style={{ maxWidth: "100%" }}
        accept="image/png,image/jpeg,image/svg+xml,image/webp"
        onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
      />
      {fp && (
        <>
          <div className="grid2" style={{ marginTop: 8 }}>
            <label>Show</label>
            <Slider value={fp.opacity} onChange={(v) => set({ opacity: v }, "fp-op")} format={(v) => `${Math.round(v * 100)}%`} />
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
                <NumberInput value={real} min={1} width={64} onChange={setReal} />
                <span className="small">cm</span>
                <button className="primary" onClick={applyScale}>
                  Scale the plan
                </button>
              </>
            )}
          </div>
          <div className="row" style={{ gap: 6, marginTop: 10 }}>
            <button
              className="ghost small"
              onClick={() =>
                setDraft((p) =>
                  p.floorplan
                    ? {
                        ...p,
                        stage: {
                          width: Math.ceil(p.floorplan.x + p.floorplan.w),
                          height: Math.ceil(p.floorplan.y + p.floorplan.h),
                        },
                      }
                    : p,
                )
              }
              title="Make the stage (the area content is drawn on) cover the plan"
            >
              Stage to plan size
            </button>
            <button
              className="ghost small danger"
              onClick={() =>
                setDraft((p) => {
                  const next = { ...p };
                  delete next.floorplan;
                  return next;
                })
              }
            >
              Remove plan
            </button>
          </div>
        </>
      )}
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
