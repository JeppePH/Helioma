// The picture or video of a layer: what it shows now, the clips on this PC, and adding a new one.
import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import { api } from "../api";
import type { ClipInfo, Project } from "../types";
import { Modal } from "../ui";
import { jobs } from "./clipFiles";

const posterUrl = (id: string) => `/api/media/${encodeURIComponent(id)}/poster`;

/** The clip's picture as a CSS background. */
export const clipCss = (id: string) => (id ? `#16181d center / cover no-repeat url("${posterUrl(id)}")` : "#16181d");

export const clipSeconds = (c: ClipInfo) => c.frames / c.fps;

const time = (s: number) => (s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")} min`);
const megabytes = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} kB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`);
const about = (c: ClipInfo) => (c.frames === 1 ? `Picture · ${megabytes(c.bytes)}` : `${time(clipSeconds(c))} · ${megabytes(c.bytes)}`);

/** The clips on this PC, loaded again when `key` changes. */
export function useClips(key: unknown) {
  const [clips, setClips] = useState<ClipInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    api.get<ClipInfo[]>("/api/media").then(
      (c) => alive && (setClips(c), setError(null)),
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [key, n]);
  return { clips, error, reload: () => setN((x) => x + 1) };
}

/** Names of the scenes with a layer that shows the clip. */
export const scenesWith = (p: Project, clip: string): string[] =>
  (p.scenes ?? []).filter((s) => s.layers.some((l) => l.generator.kind === "media" && l.generator.clip === clip)).map((s) => s.name);

export function ClipPicker({ clip, name, onPick }: { clip: string; name: string; onPick: (c: ClipInfo) => void }) {
  const job = useSyncExternalStore(jobs.subscribe, jobs.get);
  const { clips, error, reload } = useClips(job?.result?.id);
  const [open, setOpen] = useState(false);
  const cur = clips?.find((c) => c.id === clip);
  // A file added from here goes into this layer when it is done; the job may outlive the panel.
  const mine = useRef(false);
  const pick = useRef(onPick);
  pick.current = onPick;
  const add = (f: File | undefined) => {
    if (!f) return;
    mine.current = true;
    jobs.start(f);
  };
  const result = job?.result;
  useEffect(() => {
    if (!result) return;
    if (mine.current) {
      mine.current = false;
      pick.current(result);
      setOpen(false);
    }
    jobs.clear();
  }, [result]);

  const adding = (
    <>
      {job && !job.error && !job.result && (
        <div className="clip-job">
          <div className="row small">
            <span className="grow clip-name">Adding {job.name}</span>
            <span className="muted">{Math.round(job.done * 100)}%</span>
            <button className="ghost small" onClick={job.cancel}>
              Cancel
            </button>
          </div>
          <div className="clip-bar">
            <div style={{ width: `${job.done * 100}%` }} />
          </div>
        </div>
      )}
      {job?.error && (
        <div className="row small warn" role="alert">
          <span className="grow">
            {job.name}: {job.error}
          </span>
          <button className="ghost small" onClick={jobs.clear}>
            ✕
          </button>
        </div>
      )}
    </>
  );
  const busy = !!job && !job.error;

  return (
    <div style={{ gridColumn: "1 / -1", display: "grid", gap: 8 }}>
      {clip && cur && (
        <div className="clip-now">
          <div className="clip-thumb" style={{ background: clipCss(cur.id) }} />
          <div className="grow">
            <div className="clip-name">{cur.name}</div>
            <div className="small muted">{about(cur)}</div>
          </div>
          <button className="small" onClick={() => setOpen(true)}>
            Change…
          </button>
        </div>
      )}
      {clip && clips && !cur && (
        <div className="small warn">
          {name ? `"${name}"` : "This clip"} is not on this PC, so the layer is dark. Add the file again or pick another.
        </div>
      )}
      {!cur && !busy && (!clip || clips) && <DropFile onFile={add} />}
      {!cur && !!clips?.length && (
        <button className="small" onClick={() => setOpen(true)}>
          Pick one you added before ({clips.length})
        </button>
      )}
      {!open && adding}
      {error && <div className="small warn">Can't list the clips: {error}</div>}
      {open && (
        <Modal title="Pictures and videos" onClose={() => setOpen(false)}>
          <div style={{ display: "grid", gap: 10 }}>
            {!busy && <DropFile onFile={add} />}
            {adding}
            <div className="clip-grid">
              {(clips ?? []).map((c) => (
                <ClipCard
                  key={c.id}
                  c={c}
                  on={c.id === clip}
                  onPick={() => {
                    onPick(c);
                    setOpen(false);
                  }}
                  onChanged={reload}
                />
              ))}
            </div>
            <div className="small muted">
              Clips stay on the PC Helioma runs on. A session file holds which clip a scene shows, not the clip itself.
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function DropFile({ onFile }: { onFile: (f: File | undefined) => void }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const drag = (on: boolean) => (e: DragEvent) => {
    e.preventDefault();
    setOver(on);
  };
  return (
    <button
      className={`clip-drop ${over ? "over" : ""}`}
      onClick={() => input.current?.click()}
      onDragEnter={drag(true)}
      onDragOver={drag(true)}
      onDragLeave={drag(false)}
      onDrop={(e) => {
        drag(false)(e);
        onFile(e.dataTransfer.files[0]);
      }}
    >
      <b>Add a picture or video</b>
      <span className="small muted">Drop a file here or click. MP4, MOV, WebM, MKV, GIF, JPEG, PNG, SVG</span>
      <input
        ref={input}
        type="file"
        hidden
        accept="image/*,video/*,.mkv,.mov,.ts"
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </button>
  );
}

function ClipCard({ c, on, onPick, onChanged }: { c: ClipInfo; on: boolean; onPick: () => void; onChanged: () => void }) {
  /** Set while asking whether to delete it: the scenes that show it. */
  const [ask, setAsk] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) => p.then(onChanged, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  return (
    <div className={`clip-card ${on ? "on" : ""}`}>
      <button className="clip-thumb" style={{ background: clipCss(c.id) }} onClick={onPick} title={`Show ${c.name}`} />
      <input
        defaultValue={c.name}
        aria-label="Name"
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        onBlur={(e) => {
          const name = e.target.value.trim();
          if (name && name !== c.name) void run(api.put(`/api/media/${c.id}`, { name }));
          else e.target.value = c.name;
        }}
      />
      {ask ? (
        <div className="small">
          {ask.length ? `Used in ${ask.join(", ")}, which will go dark there. ` : ""}Delete it?
          <div className="row" style={{ marginTop: 4 }}>
            <button className="small danger" onClick={() => void run(api.del(`/api/media/${c.id}`))}>
              Delete
            </button>
            <button className="small ghost" onClick={() => setAsk(null)}>
              Keep
            </button>
          </div>
        </div>
      ) : (
        <div className="row small muted">
          <span className="grow">{about(c)}</span>
          <button
            className="ghost small"
            title="Delete this clip from the PC"
            onClick={() =>
              void api.get<Project>("/api/project").then(
                (p) => setAsk(scenesWith(p, c.id)),
                (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
              )
            }
          >
            Delete
          </button>
        </div>
      )}
      {error && <div className="small warn">{error}</div>}
    </div>
  );
}
