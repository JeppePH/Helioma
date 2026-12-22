import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { DraftOf, SimRequest, SimTimeline, SimView } from "../types";
import { advance, minutesPerSecond, startSettings, toRequest, type SimSettings } from "./simulate";

/** Re-send the simulation this often so the engine keeps it (it drops it 10 minutes after the last one). */
const HEARTBEAT_MS = 60_000;
/** Play moves the time this often. */
const PLAY_STEP_MS = 200;

export interface Simulation {
  /** The bar is open (the simulation may still be paused because this tab has no canvas). */
  open: boolean;
  /** The engine is simulating for this window. */
  running: boolean;
  settings: SimSettings | null;
  view: SimView | null;
  timeline: SimTimeline | null;
  /** Real minutes per simulated day while playing, else null. */
  playing: number | null;
  error: string | null;
  start: (mode?: string | null) => void;
  stop: () => void;
  change: (f: (s: SimSettings) => SimSettings) => void;
  play: (minutesPerDay: number | null) => void;
}

/**
 * The day simulator for the whole window: one simulation, shown on the canvas of the tabs that
 * have one (`active`). `noMode` simulates the scene on the lights through the day instead of a
 * mode (the Scenes tab). `draft`: simulate that scene on the canvas only; null: on the strips.
 */
export function useSimulation(active: boolean, noMode: boolean, engineNow: string | undefined, draft: DraftOf | null): Simulation {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<SimSettings | null>(null);
  const [view, setView] = useState<SimView | null>(null);
  const [timeline, setTimeline] = useState<SimTimeline | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = open && active && settings !== null;
  const runningRef = useRef(running);
  runningRef.current = running;

  // One request at a time; the newest settings win. A reply that arrives after stopping is undone.
  const busy = useRef(false);
  const next = useRef<SimRequest | null>(null);
  const flush = useCallback(() => {
    if (busy.current || !next.current) return;
    const req = next.current;
    next.current = null;
    busy.current = true;
    api
      .put<SimView>("/api/simulate", req)
      .then((v) => {
        if (runningRef.current) setView(v);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        busy.current = false;
        if (!runningRef.current) void api.del("/api/simulate").catch(() => undefined);
        flush();
      });
  }, []);

  const request = settings ? { ...toRequest(noMode ? { ...settings, mode: null } : settings), ...(draft ? { draft } : {}) } : null;
  const requestJson = JSON.stringify(request);
  useEffect(() => {
    if (!running || !request) return;
    next.current = request;
    flush();
    const t = window.setInterval(() => {
      next.current = request;
      flush();
    }, HEARTBEAT_MS);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, requestJson, flush]);

  // Hand the map back to the lights when the bar closes or the tab has no canvas.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) {
      next.current = null;
      setView(null);
      void api.del("/api/simulate").catch(() => undefined);
    }
    wasRunning.current = running;
  }, [running]);
  // ...and when the window closes (the engine would also end it after 10 minutes).
  useEffect(() => {
    const bye = () => {
      if (runningRef.current) void fetch("/api/simulate", { method: "DELETE", keepalive: true }).catch(() => undefined);
    };
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  }, []);

  const date = settings?.date;
  const mode = noMode ? null : settings?.mode;
  useEffect(() => {
    if (!open || !date) return;
    const q = new URLSearchParams({ date });
    if (mode) q.set("mode", mode);
    api
      .get<SimTimeline>(`/api/simulate/timeline?${q.toString()}`)
      .then(setTimeline)
      .catch(() => setTimeline(null));
  }, [open, date, mode]);

  useEffect(() => {
    if (playing === null || !running) return;
    const step = (minutesPerSecond(playing) * PLAY_STEP_MS) / 1000;
    const t = window.setInterval(() => setSettings((s) => (s ? advance(s, step) : s)), PLAY_STEP_MS);
    return () => window.clearInterval(t);
  }, [playing, running]);

  return {
    open,
    running,
    settings,
    view: running ? view : null,
    timeline,
    playing,
    error,
    start: (m) => {
      setSettings({ ...startSettings(engineNow), mode: m });
      setOpen(true);
    },
    stop: () => {
      setOpen(false);
      setPlaying(null);
    },
    change: (f) => setSettings((s) => (s ? f(s) : s)),
    play: setPlaying,
  };
}
