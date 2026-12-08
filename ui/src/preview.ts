import { useEffect, useState } from "react";

/** What the lights show: fixture id -> RGB bytes in wiring order. */
export type PreviewMap = Map<string, Uint8Array>;

/** Parse GET /api/preview (see Preview::encode in engine/src/app.rs). */
export function parsePreview(buf: ArrayBuffer): PreviewMap {
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const n = view.getUint32(0, true);
  let o = 4;
  const entries: [string, number][] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < n; i++) {
    const len = bytes[o];
    const id = dec.decode(bytes.subarray(o + 1, o + 1 + len));
    o += 1 + len;
    entries.push([id, view.getUint32(o, true)]);
    o += 4;
  }
  const out: PreviewMap = new Map();
  for (const [id, count] of entries) {
    out.set(id, bytes.subarray(o, o + count * 3));
    o += count * 3;
  }
  return out;
}

/** Poll the live preview about 10 times a second while `enabled`. */
export function usePreview(enabled: boolean): PreviewMap | null {
  const [data, setData] = useState<PreviewMap | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const r = await fetch("/api/preview");
        if (r.ok && !stop) setData(parsePreview(await r.arrayBuffer()));
      } catch {
        // engine away; keep the last frame
      }
      if (!stop) timer = window.setTimeout(tick, 100);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);
  return data;
}
