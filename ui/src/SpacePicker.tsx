// The space picker next to the logo: which building or floor Mapping, Scenes, Modes and Live
// work on, or all of them.
import { useEffect, useRef, useState } from "react";
import { fixturesIn, spacesOf } from "./spaces";
import type { Project } from "./types";

export function SpacePicker({
  project,
  space,
  onPick,
  onNew,
}: {
  project: Project;
  /** The picked space id; null: all spaces. */
  space: string | null;
  onPick: (id: string | null) => void;
  /** Start drawing a new space on the Mapping canvas. */
  onNew: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const spaces = spacesOf(project);
  const cur = spaces.find((s) => s.id === space) ?? null;
  const pick = (id: string | null) => {
    onPick(id);
    setOpen(false);
  };
  return (
    <div className="file-menu space-picker" ref={box}>
      <button
        className={`space-btn ${open ? "active" : ""}`}
        onClick={() => setOpen(!open)}
        title="Space: the building or floor you work on. Each space has its own zones, scene, mode and light."
      >
        <span className="space-swatch" style={{ background: cur?.color ?? "#9aa0aa" }} />
        <span className="space-name">{cur?.name ?? "All spaces"}</span>
        <span className="muted">▾</span>
      </button>
      {open && (
        <div className="menu" style={{ minWidth: 260 }}>
          <div className="menu-label">Spaces</div>
          <button className={space === null ? "on" : ""} onClick={() => pick(null)}>
            <span className="row" style={{ gap: 8 }}>
              <span className="space-swatch" style={{ background: "#9aa0aa" }} />
              All spaces
            </span>
            <span className="small muted">{spaces.length === 0 ? "the whole house" : "overview"}</span>
          </button>
          {spaces.map((s) => (
            <button key={s.id} className={space === s.id ? "on" : ""} onClick={() => pick(s.id)}>
              <span className="row" style={{ gap: 8 }}>
                <span className="space-swatch" style={{ background: s.color }} />
                {s.name}
              </span>
              <span className="small muted">{fixturesIn(project, s.id).length} strips</span>
            </button>
          ))}
          <div className="menu-sep" />
          <button
            className="accent-text"
            onClick={() => {
              setOpen(false);
              onNew();
            }}
            title="Draw a box on the Mapping canvas: a building or a floor"
          >
            + New space (draw a box)
          </button>
          {spaces.length === 0 && (
            <div className="menu-note small muted">
              A space is a building or a floor. Draw one box per space on the canvas; strips inside a box belong to it, and each space can have its own zones,
              scene, mode and brightness.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
