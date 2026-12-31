// Turns a picture or video file into a clip for the engine: the browser decodes it (any codec it
// knows, on the graphics card if it can), scales it down and sends every frame as a small JPEG.
// See engine/src/clips.rs for what the engine does with them.
import { api } from "../api";
import type { ClipInfo } from "../types";

/** Longest side of a video frame. Strips can't show more: 640 across 6 m is a dot per LED. */
export const VIDEO_SIDE = 640;
/** Longest side of a picture (one frame, so it may be finer). */
export const PICTURE_SIDE = 1600;
/** Longest video, in seconds; the engine takes 36,000 frames. */
export const MAX_SECONDS = 1200;
const MAX_FPS = 30;
/** Frames are sent in batches of about this size. */
const BATCH = 4 * 1024 * 1024;
/** Frames turned into JPEGs at the same time. */
const ENCODERS = 6;

type Canvas = HTMLCanvasElement | OffscreenCanvas;

/** The size frames are stored in: at most `max` long, both sides a multiple of 16 so that the engine can halve them evenly. */
export function frameSize(w: number, h: number, max: number): [number, number] {
  const k = Math.min(1, max / Math.max(w, h));
  const even = (v: number) => Math.max(16, Math.round((v * k) / 16) * 16);
  return [even(w), even(h)];
}

/** Frame rate to store: the file's own, or a half or a third of it when it is above 30. */
export function storedFps(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return 25;
  return Math.max(0.5, fps / Math.ceil((fps - 0.5) / MAX_FPS || 1));
}

/** For frames shown for these times (ms, as in a GIF): the rate to store, and which one to show at each step. */
export function evenSteps(ms: number[]): { fps: number; frames: number[] } {
  // Browsers show frames without a time, or a very short one, for 100 ms.
  const d = ms.map((v) => (v > 10 ? v : 100));
  const total = d.reduce((a, b) => a + b, 0);
  const n = Math.max(1, Math.round((total / 1000) * Math.min(MAX_FPS, 1000 / Math.min(...d))));
  const frames: number[] = [];
  let end = d[0];
  for (let i = 0, f = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * total;
    while (t >= end && f < d.length - 1) end += d[++f];
    frames.push(f);
  }
  return { fps: (n * 1000) / total, frames };
}

/** Frames as the engine reads them: the length of each (u32, little endian), then the JPEG. */
export function packFrames(frames: Blob[]): Blob {
  return new Blob(
    frames.flatMap((f) => {
      const len = new DataView(new ArrayBuffer(4));
      len.setUint32(0, f.size, true);
      return [len.buffer as ArrayBuffer, f];
    }),
  );
}

function jpeg(c: Canvas, quality: number): Promise<Blob> {
  if ("convertToBlob" in c) return c.convertToBlob({ type: "image/jpeg", quality });
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("can't store the picture"))), "image/jpeg", quality));
}

export interface Progress {
  /** 0..1 */
  done: number;
}

class Upload {
  private batch: Promise<Blob>[] = [];
  private bytes = 0;
  private sent = 0;

  constructor(
    readonly id: string,
    private quality: number,
    private signal: AbortSignal,
  ) {}

  /**
   * Add what the canvas shows now. Up to `ENCODERS` frames are stored at the same time, so the next
   * frame must come on another canvas; `await add(c, true)` returns when this one may be used again.
   */
  async add(c: Canvas, whole = false): Promise<void> {
    this.signal.throwIfAborted();
    const b = jpeg(c, this.quality).then((x) => {
      this.bytes += x.size;
      return x;
    });
    // Looked at in send(); until then a failure must not count as unhandled.
    b.catch(() => undefined);
    this.batch.push(b);
    await (whole ? b : this.batch[this.batch.length - ENCODERS]);
    if (this.bytes >= BATCH) await this.send();
  }

  async send(): Promise<void> {
    if (this.batch.length === 0) return;
    const frames = await Promise.all(this.batch);
    this.batch = [];
    this.bytes = 0;
    const r = await fetch(`/api/media/${this.id}/frames?at=${this.sent}`, { method: "POST", body: packFrames(frames), signal: this.signal });
    if (!r.ok) {
      const e = (await r.json().catch(() => null)) as { error?: string } | null;
      throw new Error(e?.error ?? r.statusText);
    }
    this.sent += frames.length;
  }
}

/** Start a clip, let `fill` add its frames, and finish it (or give it up when that fails). */
async function store(
  file: File,
  size: [number, number],
  fps: number,
  quality: number,
  signal: AbortSignal,
  fill: (u: Upload) => Promise<void>,
): Promise<ClipInfo> {
  const name = file.name.replace(/\.[^.]+$/, "") || "Clip";
  const { id } = await api.post<{ id: string }>("/api/media", { name, aspect: size[0] / size[1], fps });
  try {
    const u = new Upload(id, quality, signal);
    await fill(u);
    await u.send();
    signal.throwIfAborted();
    return await api.post<ClipInfo>(`/api/media/${id}/done`, {});
  } catch (e) {
    await api.del(`/api/media/${id}`).catch(() => undefined);
    throw e;
  }
}

function canvasOf(w: number, h: number): { canvas: HTMLCanvasElement; draw: (src: CanvasImageSource) => void } {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.imageSmoothingQuality = "high";
  return {
    canvas,
    draw: (src) => {
      // See-through parts are dark.
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(src, 0, 0, w, h);
    },
  };
}

async function addPicture(file: File, signal: AbortSignal): Promise<ClipInfo> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {
      throw new Error("This kind of picture can't be read here. Save it as PNG or JPEG and add that.");
    });
    // An SVG without a size of its own: draw it large.
    const size: [number, number] = [img.naturalWidth || PICTURE_SIDE, img.naturalHeight || PICTURE_SIDE];
    const { canvas, draw } = canvasOf(...frameSize(...size, PICTURE_SIDE));
    draw(img);
    // Quality 1 also keeps the colours at full detail.
    return await store(file, size, 1, 1, signal, (u) => u.add(canvas, true));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A GIF, WebP, PNG or AVIF that moves. Null: it has one frame. */
async function addAnimation(file: File, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<ClipInfo | null> {
  const dec = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type });
  try {
    await dec.tracks.ready;
    await dec.completed;
    const count = dec.tracks.selectedTrack?.frameCount ?? 1;
    if (count < 2) return null;
    const times: number[] = [];
    let size: [number, number] = [1, 1];
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const { image } = await dec.decode({ frameIndex: i });
      times.push((image.duration ?? 0) / 1000);
      size = [image.displayWidth, image.displayHeight];
      image.close();
    }
    const { fps, frames } = evenSteps(times);
    const { canvas, draw } = canvasOf(...frameSize(...size, VIDEO_SIDE));
    return await store(file, size, fps, 0.95, signal, async (u) => {
      let shown = -1;
      for (const [i, f] of frames.slice(0, MAX_SECONDS * MAX_FPS).entries()) {
        if (f !== shown) {
          const { image } = await dec.decode({ frameIndex: f });
          draw(image);
          image.close();
          shown = f;
        }
        await u.add(canvas, true);
        onProgress({ done: (i + 1) / frames.length });
      }
    });
  } finally {
    dec.close();
  }
}

/** A video, with WebCodecs: as fast as the PC can decode it. */
async function addVideo(file: File, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<ClipInfo> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = (await input.canRead()) ? await input.getPrimaryVideoTrack().catch(() => null) : null;
    // Files it can't take apart, or without the codec: the browser's own player may know more.
    if (!track || !(await track.canDecode().catch(() => false))) return await addVideoSlowly(file, signal, onProgress);
    const size: [number, number] = [await track.getDisplayWidth(), await track.getDisplayHeight()];
    const first = await track.getFirstTimestamp();
    const seconds = Math.min(MAX_SECONDS, (await track.computeDuration()) - first);
    const fps = storedFps((await track.computePacketStats(200)).averagePacketRate);
    const n = Math.max(1, Math.round(seconds * fps));
    const [width, height] = frameSize(...size, VIDEO_SIDE);
    const sink = new CanvasSink(track, { width, height, fit: "fill", poolSize: ENCODERS + 2 });
    const times = Array.from({ length: n }, (_, i) => first + (i + 0.25) / fps);
    return await store(file, size, fps, 0.9, signal, async (u) => {
      let i = 0;
      for await (const c of sink.canvasesAtTimestamps(times)) {
        if (c) await u.add(c.canvas);
        onProgress({ done: ++i / n });
      }
    });
  } finally {
    input.dispose();
  }
}

/**
 * The same with a video element, stepping from frame to frame: slower, but it works where WebCodecs
 * is missing (the page opened from another computer over plain http).
 */
async function addVideoSlowly(file: File, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<ClipInfo> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  const next = (event: string) =>
    new Promise<void>((ok, no) => {
      const t = setTimeout(() => no(new Error("The video stopped loading.")), 20_000);
      const end = (f: () => void) => () => {
        clearTimeout(t);
        v.removeEventListener(event, good);
        v.removeEventListener("error", bad);
        f();
      };
      const good = end(ok);
      const bad = end(() => no(new Error("This can't be read here: it isn't a video, or its codec is missing. Convert it to MP4 with H.264 and add that.")));
      v.addEventListener(event, good);
      v.addEventListener("error", bad);
    });
  try {
    v.muted = true;
    v.preload = "auto";
    const ready = next("loadeddata");
    v.src = url;
    await ready;
    const size: [number, number] = [v.videoWidth, v.videoHeight];
    if (!size[0] || !Number.isFinite(v.duration)) throw new Error("There is no picture in this file.");
    const fps = 25;
    const n = Math.max(1, Math.floor(Math.min(MAX_SECONDS, v.duration) * fps));
    const { canvas, draw } = canvasOf(...frameSize(...size, VIDEO_SIDE));
    return await store(file, size, fps, 0.9, signal, async (u) => {
      for (let i = 0; i < n; i++) {
        const there = next("seeked");
        v.currentTime = Math.min((i + 0.5) / fps, v.duration);
        await there;
        draw(v);
        await u.add(canvas, true);
        onProgress({ done: (i + 1) / n });
      }
    });
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}

const PICTURE = /\.(png|jpe?g|jfif|webp|gif|svg|bmp|avif|ico|apng)$/i;

/** Make a clip of a file. Throws an Error with a message for people, or an AbortError. */
export async function addClip(file: File, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<ClipInfo> {
  if (!file.type.startsWith("image/") && !PICTURE.test(file.name)) {
    return "VideoDecoder" in window ? addVideo(file, signal, onProgress) : addVideoSlowly(file, signal, onProgress);
  }
  if ("ImageDecoder" in window && /gif|webp|png|avif/.test(file.type) && (await ImageDecoder.isTypeSupported(file.type))) {
    // A picture this decoder can't read may still open the plain way.
    const moving = await addAnimation(file, signal, onProgress).catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "EncodingError") return null;
      throw e;
    });
    if (moving) return moving;
  }
  return addPicture(file, signal);
}

/** The clip being added, kept outside the page so that it goes on when the layer is closed. */
export interface Job {
  name: string;
  done: number;
  error?: string;
  result?: ClipInfo;
  cancel: () => void;
}

let job: Job | null = null;
const listeners = new Set<() => void>();
const setJob = (j: Job | null) => {
  job = j;
  for (const l of listeners) l();
};

export const jobs = {
  get: () => job,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  clear: () => setJob(null),
  /** Add a file; one at a time. */
  start: (file: File): void => {
    if (job && !job.error && !job.result) return;
    const abort = new AbortController();
    const mine = { name: file.name, done: 0, cancel: () => abort.abort() };
    setJob(mine);
    let shown = 0;
    addClip(file, abort.signal, ({ done }) => {
      if (done - shown < 0.01) return;
      shown = done;
      setJob({ ...mine, done });
    }).then(
      (result) => setJob({ ...mine, done: 1, result }),
      (e: unknown) => setJob(abort.signal.aborted ? null : { ...mine, error: e instanceof Error ? e.message : String(e) }),
    );
  },
};
