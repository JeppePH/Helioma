import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { NodeSpeed } from "../types";
import { NumberInput } from "../ui";
import { speedAdvice } from "./speedAdvice";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The node's own update speed. It is stored on the node, so it is read from there, and only
 * changes when Set is pressed (no autosave and no undo, unlike the project's settings).
 */
export function NodeSpeedSection({ ip, fps }: { ip: string; fps: number }) {
  const path = `/api/node-tools/${ip}/speed`;
  const [speed, setSpeed] = useState<NodeSpeed | null>(null);
  const [wanted, setWanted] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const alive = useRef(true);

  const run = useCallback((p: Promise<NodeSpeed>, done: string | null) => {
    setBusy(true);
    setNote(null);
    p.then((s) => {
      if (!alive.current) return;
      setSpeed(s);
      setWanted(null);
      if (done) setNote({ text: done, bad: false });
    })
      .catch((e: unknown) => {
        if (alive.current) setNote({ text: message(e), bad: true });
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  }, []);

  useEffect(() => {
    alive.current = true;
    // A moment's wait, so typing a new IP address doesn't ask every address on the way.
    const t = setTimeout(() => run(api.get<NodeSpeed>(path), null), 400);
    return () => {
      alive.current = false;
      clearTimeout(t);
    };
  }, [path, run]);

  const hz = wanted ?? speed?.hz ?? 0;
  const advice = speed ? speedAdvice({ ...speed, hz }, fps) : null;
  return (
    <div className="section">
      <h3>On the node itself</h3>
      {speed ? (
        <>
          <div className="grid2">
            <label title="How often the node refreshes its LEDs by itself. Stored on the node.">Update speed</label>
            <div className="row" style={{ gap: 4 }}>
              <NumberInput value={hz} min={1} max={250} step={1} width={56} onChange={(v) => setWanted(Math.round(v))} />
              <span className="small">Hz</span>
              <button
                disabled={busy}
                title="Change it on the node now. No restart; the node remembers it."
                onClick={() => {
                  if (hz !== speed.hz) run(api.put<NodeSpeed>(path, { hz }), `The node now runs at ${hz} Hz.`);
                }}
              >
                Set
              </button>
              {hz !== speed.hz && <span className="small muted">now {speed.hz} Hz</span>}
            </div>
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            How often the node refreshes its LEDs, not Helioma's frame rate.
          </div>
          {advice && (
            <div className={`small ${advice.warn ? "warn" : "muted"}`} style={{ marginTop: 4 }}>
              {advice.text}
            </div>
          )}
        </>
      ) : busy ? (
        <div className="small muted">Reading the node's update speed…</div>
      ) : (
        <button onClick={() => run(api.get<NodeSpeed>(path), null)}>Read update speed again</button>
      )}
      {note && (
        <div className={`small ${note.bad ? "warn" : "muted"}`} style={{ marginTop: 6 }}>
          {note.bad ? `Update speed: ${note.text}.` : note.text}
        </div>
      )}
    </div>
  );
}
