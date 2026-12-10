// Sessions: File > Open, Save, Save as and recent files. A session file holds the whole setup
// (map, scenes, modes, inputs, floor plan, what the lights do) but not this PC's settings.
import { useEffect, useRef, useState } from "react";
import { api, usePoll } from "./api";
import { Modal } from "./ui";

export interface SessionInfo {
  path: string | null;
  name: string;
  /** Changed since it was last saved to or opened from a file. */
  changed: boolean;
  recent: { path: string; name: string; exists: boolean }[];
}

interface FileFilter {
  name: string;
  extensions: string[];
}
interface TauriDialog {
  open(o: { title?: string; multiple?: boolean; directory?: boolean; filters?: FileFilter[]; defaultPath?: string }): Promise<string | string[] | null>;
  save(o: { title?: string; filters?: FileFilter[]; defaultPath?: string }): Promise<string | null>;
}
interface TauriGlobal {
  dialog?: TauriDialog;
  window?: { getCurrentWindow(): { setTitle(t: string): Promise<void> } };
}

/** The desktop app's native dialogs; null in a browser on another computer. */
function tauri(): TauriGlobal | null {
  return (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__ ?? null;
}
const nativeDialogs = () => tauri()?.dialog ?? null;

const SESSION_FILTERS: FileFilter[] = [
  { name: "Helioma session", extensions: ["helioma"] },
  { name: "Helioma project (.json)", extensions: ["json"] },
];

export function useSession() {
  return usePoll<SessionInfo>("/api/session", 3000);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Window title: session name, a dot when it has changes not saved to the file. */
export function useSessionTitle(info: SessionInfo | null) {
  useEffect(() => {
    const title = info ? `${info.name}${info.changed ? " •" : ""} – Helioma` : "Helioma";
    document.title = title;
    tauri()
      ?.window?.getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }, [info?.name, info?.changed]);
}

type Pending = { kind: "path"; path: string } | { kind: "upload"; file: File } | { kind: "new"; keepMap: boolean };

/**
 * The File menu. `onLoaded` runs after another session became the running one (reload the editor).
 * `mapDirty`: the map has changes that are not saved (opening another session drops them).
 */
export function FileMenu({
  session,
  mapDirty,
  onLoaded,
  onError,
}: {
  session: ReturnType<typeof useSession>;
  mapDirty: boolean;
  onLoaded: () => void;
  onError: (e: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const info = session.data;
  const dialogs = nativeDialogs();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 3000);
    return () => window.clearTimeout(t);
  }, [note]);

  const run = async (what: () => Promise<SessionInfo>, done?: string) => {
    setBusy(true);
    try {
      const i = await what();
      session.setData(i);
      onError(null);
      if (done) setNote(done);
      return true;
    } catch (e) {
      onError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveAs = async () => {
    setOpen(false);
    if (!dialogs) return;
    const path = await dialogs.save({
      title: "Save session as",
      filters: SESSION_FILTERS.slice(0, 1),
      defaultPath: info?.path ?? `${info?.name && info.name !== "Untitled" ? info.name : "My lights"}.helioma`,
    });
    if (path) return run(() => api.post<SessionInfo>("/api/session/save", { path }), "Session saved");
    return false;
  };

  const save = async () => {
    setOpen(false);
    if (!info?.path) return dialogs ? saveAs() : download();
    return run(() => api.post<SessionInfo>("/api/session/save", {}), "Session saved");
  };

  const download = () => {
    setOpen(false);
    const a = document.createElement("a");
    a.href = "/api/session/file";
    a.download = `${info?.name ?? "session"}.helioma`;
    a.click();
    return true;
  };

  /** Ask before replacing a session with changes, then load. */
  const want = (p: Pending) => {
    setOpen(false);
    // New always asks: it needs the "keep the map" choice, and the lights change.
    if (p.kind === "new" || info?.changed || mapDirty) setAsk(p);
    else void load(p);
  };

  const load = async (p: Pending) => {
    setAsk(null);
    const ok = await run(async () => {
      if (p.kind === "new") return api.post<SessionInfo>("/api/session/new", { keep_map: p.keepMap });
      if (p.kind === "path") return api.post<SessionInfo>("/api/session/open", { path: p.path });
      const r = await fetch("/api/session/load", { method: "POST", headers: { "Content-Type": "text/plain" }, body: await p.file.text() });
      const text = await r.text();
      if (!r.ok) {
        let msg = text;
        try {
          msg = (JSON.parse(text) as { error?: string }).error ?? text;
        } catch {
          // not JSON
        }
        throw new Error(msg);
      }
      return JSON.parse(text) as SessionInfo;
    }, p.kind === "new" ? "New session" : "Session opened");
    if (ok) onLoaded();
    else session.reload();
  };

  const pick = async () => {
    setOpen(false);
    if (!dialogs) return upload.current?.click();
    const r = await dialogs.open({ title: "Open session", multiple: false, directory: false, filters: SESSION_FILTERS });
    const path = Array.isArray(r) ? r[0] : r;
    if (path) want({ kind: "path", path });
  };

  const forget = (path: string) => void run(() => api.post<SessionInfo>("/api/session/forget", { path }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        void pick();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const recent = info?.recent ?? [];

  return (
    <div className="file-menu" ref={box}>
      <button className={`ghost ${open ? "active" : ""}`} onClick={() => setOpen(!open)} disabled={busy} title={info?.path ?? "Not saved to a file yet"}>
        File
      </button>
      <span className="small muted session-name" title={info?.path ?? "Not saved to a file yet"}>
        {info?.name ?? ""}
        {info?.changed && <span className="warn" title="Changed since the session file was saved"> •</span>}
        {note && <span className="muted"> · {note}</span>}
      </span>
      {open && (
        <div className="menu">
          <button onClick={() => want({ kind: "new", keepMap: false })}>New session…</button>
          <button onClick={() => void pick()}>
            {dialogs ? "Open session…" : "Load session file…"}
            <span className="kbd">Ctrl+O</span>
          </button>
          {recent.length > 0 && dialogs && (
            <>
              <div className="menu-label">Recent</div>
              {recent.map((r) => (
                <div key={r.path} className="menu-row">
                  <button
                    className="grow"
                    disabled={!r.exists}
                    title={r.exists ? r.path : `${r.path} (not found)`}
                    onClick={() => want({ kind: "path", path: r.path })}
                  >
                    <span className="recent">
                      <span>
                        {r.name}
                        {r.path === info?.path && <span className="muted"> (open)</span>}
                        {!r.exists && <span className="warn"> (not found)</span>}
                      </span>
                      <span className="muted small path">
                        <bdi>{r.path}</bdi>
                      </span>
                    </span>
                  </button>
                  <button className="ghost small" title="Remove from the list" onClick={() => forget(r.path)}>
                    ✕
                  </button>
                </div>
              ))}
            </>
          )}
          <div className="menu-sep" />
          {dialogs ? (
            <>
              <button onClick={() => void save()} disabled={!info}>
                Save session
                {info?.path && <span className="muted small">{info.changed ? "" : " (no changes)"}</span>}
              </button>
              <button onClick={() => void saveAs()}>Save session as…</button>
            </>
          ) : (
            <button onClick={download}>Download session file</button>
          )}
          <div className="menu-note small muted">
            A session file has the map, scenes, modes, inputs, floor plan and what the lights are doing. This PC's settings (network card, MQTT, passwords,
            remote access) stay out of it.
            {mapDirty && " Unsaved map changes are not in it until you Save the map."}
          </div>
        </div>
      )}
      <input
        ref={upload}
        type="file"
        accept=".helioma,.json,application/json"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) want({ kind: "upload", file: f });
        }}
      />
      {ask && (
        <Modal title={ask.kind === "new" ? "Start a new session?" : "Open another session?"} onClose={() => setAsk(null)}>
          {ask.kind === "new" && (
            <>
              <p style={{ marginTop: 0 }}>A new session starts with no scenes, modes, inputs or follows, and is not saved to a file until you Save it.</p>
              <label className="row" style={{ marginBottom: 10 }}>
                <input type="checkbox" checked={ask.keepMap} onChange={(e) => setAsk({ kind: "new", keepMap: e.target.checked })} />
                Keep the map: nodes, strips, zones, floor plan, location and power
              </label>
              {!ask.keepMap && <p className="small warn">Without the map the lights go dark until strips are added again.</p>}
            </>
          )}
          <p style={{ marginTop: ask.kind === "new" ? 6 : 0 }}>
            {info?.changed && (
              <>
                <b>{info.name}</b> has changes that are not in its session file.{" "}
              </>
            )}
            {mapDirty && "The map has changes that are not saved; they will be dropped. "}
            The current project stays in Backups (Settings) either way
            {ask.kind === "new" ? "." : ", and the lights switch to the other session."}
          </p>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="ghost" onClick={() => setAsk(null)}>
              Cancel
            </button>
            {info?.changed && (
              <button
                onClick={() =>
                  void (async () => {
                    const pending = ask;
                    const saved = dialogs ? await save() : download();
                    if (saved) await load(pending);
                  })()
                }
              >
                {ask.kind === "new" ? (dialogs ? "Save, then start new" : "Download, then start new") : dialogs ? "Save, then open" : "Download, then open"}
              </button>
            )}
            <button className="primary" onClick={() => void load(ask)}>
              {ask.kind === "new" ? (info?.changed ? "Start new without saving" : "Start new session") : "Open without saving"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
