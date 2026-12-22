import { useEffect, useState } from "react";
import type { DraftOf } from "./types";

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

/** Frames per second the map shows the lights at. */
export const PREVIEW_FPS = 30;

/** Where the engine gives the pixels: what the strips show, or a scene drawn for the canvas only. */
export function previewUrl(draft: DraftOf | null): string {
  if (!draft) return "/api/preview";
  const q = new URLSearchParams({ scene: draft.scene_id });
  if (draft.space) q.set("space", draft.space);
  return `/api/preview?${q.toString()}`;
}

/**
 * Poll the live preview PREVIEW_FPS times a second while `enabled` (paused while the window is hidden).
 * With `draft`, that scene as the strips would show it, while they keep playing Live's choice.
 */
export function usePreview(enabled: boolean, draft: DraftOf | null = null): PreviewMap | null {
  const [data, setData] = useState<PreviewMap | null>(null);
  const url = previewUrl(draft);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let timer: number | undefined;
    const period = 1000 / PREVIEW_FPS;
    let due = performance.now();
    const tick = async () => {
      if (!document.hidden) {
        try {
          const r = await fetch(url);
          if (r.ok && !stop) setData(parsePreview(await r.arrayBuffer()));
        } catch {
          // engine away; keep the last frame
        }
      }
      // Fixed deadlines, so slow fetches and late timers don't stretch the rate; after a stall, start afresh.
      const now = performance.now();
      due = Math.max(due + period, now);
      if (!stop) timer = window.setTimeout(tick, due - now);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [enabled, url]);
  return data;
}

/** An image of the stage content (see content_image in engine/src/render.rs). */
export interface ContentImage {
  cols: number;
  rows: number;
  /** The box it covers, in cm. */
  x: number;
  y: number;
  w: number;
  h: number;
  rgb: Uint8Array;
}

export function parseContent(buf: ArrayBuffer): ContentImage | null {
  if (buf.byteLength < 20) return null;
  const v = new DataView(buf);
  const cols = v.getUint16(0, true);
  const rows = v.getUint16(2, true);
  const [x, y, w, h] = [4, 8, 12, 16].map((o) => v.getFloat32(o, true));
  const rgb = new Uint8Array(buf, 20);
  return rgb.length === cols * rows * 3 ? { cols, rows, x, y, w, h, rgb } : null;
}

/**
 * Poll the content image about 8 times a second while `enabled`. The engine draws the scene its
 * frame loop renders (signal links applied), so the canvas shows exactly what the strips get;
 * `scene` only makes it fetch again at once after an edit. With `draft`, that scene is drawn instead.
 */
export function useContent(scene: unknown, enabled: boolean, draft: DraftOf | null = null): ContentImage | null {
  const [img, setImg] = useState<ContentImage | null>(null);
  const body = enabled ? JSON.stringify({ cols: 200, draft }) : "";
  const changed = enabled ? JSON.stringify(scene) : "";
  useEffect(() => {
    if (!enabled) {
      setImg(null);
      return;
    }
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const r = await fetch("/api/content", { method: "POST", headers: { "Content-Type": "application/json" }, body });
        if (r.ok && !stop) setImg(parseContent(await r.arrayBuffer()));
      } catch {
        // engine away
      }
      if (!stop) timer = window.setTimeout(tick, 120);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [body, changed, enabled]);
  return img;
}

/** "Show content": the generated picture under the LEDs on every map. One setting for all tabs, remembered. */
export function useShowContent(): [boolean, (on: boolean) => void] {
  const read = () => localStorage.getItem("showContent") !== "0";
  const [on, setOn] = useState(read);
  useEffect(() => {
    const f = () => setOn(read());
    window.addEventListener("helioma-show-content", f);
    return () => window.removeEventListener("helioma-show-content", f);
  }, []);
  const set = (v: boolean) => {
    localStorage.setItem("showContent", v ? "1" : "0");
    window.dispatchEvent(new Event("helioma-show-content"));
  };
  return [on, set];
}
