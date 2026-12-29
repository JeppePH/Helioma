import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pixelPositions, type Pt } from "../geometry";
import { useContent, usePreview, useShowContent } from "../preview";
import { NowPlayingLine } from "../NowPlayingLine";
import { Icon } from "../icons";
import type { PlanUnderlay } from "./Plan";
import {
  areaCorners,
  bounds,
  inArea,
  movePoint,
  rotateFixture,
  rotatePt,
  scaleFixture,
  stageArea,
  stripLength as fixtureLength,
} from "../transform";
import type { Area, DraftOf, Fixture, Project, ProjectSpace, Shape, Zone } from "../types";
import { inBox, spaceBounds } from "../spaces";
import { distToSegment, straighten, type TestLine } from "./testLine";
import { areaBox, boxAround, snapCorner, snapEnds, snapMove, snapPoint, type Box, type Guide, type SnapTarget } from "./snap";

export type Tool = "select" | "strip" | "matrix" | "ring" | "measure" | "space" | "test";

/** Spaces (buildings, floors) drawn as boxes on the map. */
export interface SpaceBoxes {
  list: ProjectSpace[];
  /** The selected space; the others are drawn faint. Null: none, so all of them. */
  current: string | null;
  /** A click in a space or on its name selects it, one beside them all selects none (null). */
  onPick?: (id: string | null, on: "name" | "canvas") => void;
  /** Dragging a space's name tab moves the space and its strips. */
  onMove?: (id: string, dx: number, dy: number, mergeKey: string) => void;
  /** The Space tool's two clicks: a new box, from corner to corner. */
  onDraw?: (a: Pt, b: Pt) => void;
}

export interface ToolOptions {
  ledsPerM: number;
  /** Pixels a new strip gets: what is still free on the output it goes to. Else from ledsPerM. */
  stripPixels?: number;
  matrix: {
    cols: number;
    rows: number;
    pitch: number;
    serpentine: boolean;
    vertical: boolean;
  };
  ring: { pixels: number; diameter: number };
}

export interface NewFixture {
  points: Pt[];
  pixel_count: number;
  shape: Shape;
}

interface Props {
  project: Project;
  /** Selected fixtures (several with Shift/Ctrl-click or a box drag). */
  selected: string[] | null;
  onSelect?: (ids: string[]) => void;
  /** Move the selected fixtures together. */
  onMove?: (ids: string[], dx: number, dy: number, mergeKey: string) => void;
  /** Fixtures not drawn (hidden zones). */
  hidden?: Set<string>;
  /** Fixtures that can't be picked or moved on the map (locked zones). */
  locked?: Set<string>;
  /** Zone colour per fixture, drawn under its pixels. */
  colors?: Map<string, string>;
  tool?: Tool;
  options?: ToolOptions;
  onCreate?: (f: NewFixture) => void;
  onToolDone?: () => void;
  /** Bump to fit the view to the content. */
  fitSignal?: number;
  /** Fixtures in the draft but not on the lights yet. */
  pending?: Set<string>;
  /** Pixels left on the output new fixtures go to; the draw label turns red past it. */
  capacityLeft?: number;
  /** Handle edits (resize, rotate, move a point) of the selected fixture. */
  onReplace?: (f: Fixture, mergeKey: string) => void;
  /** Edit layer areas instead of fixtures (fixtures are locked). */
  layerEdit?: LayerEdit;
  /** Zones whose areas are drawn: the outline, and dashed where their soft edge ends. */
  zoneAreas?: Zone[];
  /** The scene whose generated picture can be shown under the LEDs (the eye button). */
  contentScene?: unknown;
  /** Draw this scene as the strips would show it, instead of what they show now (Scenes, until "Show on strips"). */
  draft?: DraftOf | null;
  /** Show the "Now playing" line over the canvas ("low": under a toolbar at the top). */
  nowPlaying?: boolean | "low";
  /** Floor plan pictures under everything, placed in cm (the project's and each space's). */
  floorplan?: PlanUnderlay | PlanUnderlay[] | null;
  /** The same canvas everywhere, showing what the lights output. "edit" (Mapping) adds wiring marks, names and zone tints on top. */
  look?: "edit" | "show";
  /** Measure tool: two clicks give a distance (cm). */
  onMeasure?: (a: [number, number], b: [number, number]) => void;
  /** The line the test tool lights the LEDs under, if one is drawn. */
  testLine?: TestLine | null;
  /** The test line was drawn or moved. */
  onTestLine?: (a: Pt, b: Pt) => void;
  /** What the ? button in the top-right corner shows: help for this page. */
  help?: CanvasHelp;
  /** Buildings and floors as boxes. */
  spaces?: SpaceBoxes;
}

export interface CanvasHelp {
  title: string;
  /** localStorage key that remembers whether the help is open. */
  storageKey: string;
  defaultOpen?: boolean;
  content: ReactNode;
}

export interface LayerEdit {
  layers: { id: string; name: string; area?: Area }[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onArea: (id: string, area: Area, mergeKey: string) => void;
  /** The box of the space the areas are in: dragged areas snap to its edges and centre. */
  frame: [number, number, number, number];
}

type Drag =
  | { kind: "pan"; last: Pt; moved: boolean; click?: boolean }
  | { kind: "move"; ids: string[]; start: Pt; box: Box; ends: Pt[]; done: Pt; key: string }
  | { kind: "marquee"; start: Pt; cur: Pt; additive: boolean }
  | { kind: "scale" | "rotate"; orig: Fixture; c: Pt; start: Pt; key: string }
  | { kind: "point"; orig: Fixture; i: number; key: string }
  | { kind: "area-move"; id: string; orig: Area; start: Pt; key: string }
  | { kind: "area-corner"; id: string; orig: Area; i: number; key: string }
  | { kind: "area-rotate"; id: string; orig: Area; start: Pt; key: string }
  | { kind: "test-end"; other: Pt; grab: Pt }
  | { kind: "test-move"; a: Pt; b: Pt; start: Pt }
  | { kind: "space-move"; orig: ProjectSpace; start: Pt; done: Pt; key: string };

type Handle = { kind: "rotate" } | { kind: "corner"; i: number } | { kind: "point"; i: number };

const GRID_SNAP = 5; // cm
/** The view shared by every map canvas: zoom and the stage point (cm) at the middle. */
let sharedView: { scale: number; cx: number; cy: number } | null = null;
const SNAP_PX = 12;
/** Lining up with edges and centres pulls a little less than strip ends, as there are many more of them. */
const ALIGN_PX = 8;
/** Strips only line up with strips this near (screen px). */
const REACH_PX = 150;

/** The stage: live colours, selection, drag, zoom and pan, and draw tools. */
export function MapCanvas({
  project,
  selected,
  onSelect,
  onMove,
  hidden,
  locked,
  colors,
  tool = "select",
  options,
  onCreate,
  onToolDone,
  fitSignal = 0,
  capacityLeft,
  pending,
  onReplace,
  layerEdit,
  zoneAreas,
  floorplan,
  contentScene,
  nowPlaying = false,
  draft: canvasScene = null,
  onMeasure,
  testLine,
  onTestLine,
  look = "edit",
  help,
  spaces,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // Offscreen canvas for the LED glow (blurred and added over the map).
  const glowCanvas = useRef<HTMLCanvasElement | null>(null);
  const glowBlur = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ scale: 1.5, ox: 40, oy: 40 }); // px per cm, offset px
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [shift, setShift] = useState(false);
  const space = useRef(false);
  const drag = useRef<Drag | null>(null);
  /** The press that may start a test line also cleared the selection: a click without a drag does only that. */
  const cleared = useRef(false);
  const [dragLabel, setDragLabel] = useState<string | null>(null);
  // Where the dragged thing lines up with something, drawn as lines.
  const [guides, setGuides] = useState<Guide[]>([]);
  const fitted = useRef(false);
  // Where each space's name tab was drawn (screen px: x, y, w, h), for clicks.
  const spaceTabs = useRef<{ id: string; r: [number, number, number, number] }[]>([]);
  // The canvas polls the lights itself, so a new frame redraws only the canvas, not the whole app.
  const preview = usePreview(true, canvasScene);
  const [showContent, setShowContent] = useShowContent();
  // The Fit button in the corner; the page can also ask for a fit (F key, new floor plan).
  const [fitLocal, setFitLocal] = useState(0);
  const fitAsked = fitSignal + fitLocal;
  const [helpOpen, setHelpOpen] = useState(() => {
    if (!help) return false;
    const v = localStorage.getItem(help.storageKey);
    return v === null ? !!help.defaultOpen : v !== "0";
  });
  const toggleHelp = () => {
    if (!help) return;
    localStorage.setItem(help.storageKey, helpOpen ? "0" : "1");
    setHelpOpen(!helpOpen);
  };
  const content = useContent(contentScene, showContent && contentScene !== undefined, canvasScene);
  // The content image as a small canvas, scaled up over the stage when drawing.
  const contentCanvas = useMemo(() => {
    if (!content) return null;
    const c = document.createElement("canvas");
    c.width = content.cols;
    c.height = content.rows;
    const img = new ImageData(content.cols, content.rows);
    for (let i = 0; i < content.cols * content.rows; i++) {
      img.data[i * 4] = content.rgb[i * 3];
      img.data[i * 4 + 1] = content.rgb[i * 3 + 1];
      img.data[i * 4 + 2] = content.rgb[i * 3 + 2];
      img.data[i * 4 + 3] = 255;
    }
    c.getContext("2d")!.putImageData(img, 0, 0);
    return c;
  }, [content]);

  const allPositions = useMemo(() => project.fixtures.map((f) => ({ f, px: pixelPositions(f) })), [project.fixtures]);
  const positions = useMemo(() => (hidden && hidden.size > 0 ? allPositions.filter(({ f }) => !hidden.has(f.id)) : allPositions), [allPositions, hidden]);
  const selSet = useMemo(() => new Set(selected ?? []), [selected]);
  const selFixture = !layerEdit && (tool === "select" || tool === "test") && onReplace && selSet.size === 1 ? (project.fixtures.find((f) => selSet.has(f.id)) ?? null) : null;
  /** Bounds of a multi-selection, for the group box. */
  const groupBounds = useMemo(() => {
    if (layerEdit || selSet.size < 2) return null;
    let b: [number, number, number, number] | null = null;
    for (const { f, px } of positions) {
      if (!selSet.has(f.id)) continue;
      for (const q of px) b = b ? [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])] : [q[0], q[1], q[0], q[1]];
    }
    return b;
  }, [positions, selSet, layerEdit]);

  /** The selected layer's area; a layer without one covers the stage. */
  const selLayer = layerEdit?.layers.find((l) => l.id === layerEdit.selected) ?? null;
  const selArea: Area | null = selLayer ? (selLayer.area ?? stageArea(project)) : null;

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Mapping, Scenes and Live share one view: switching tabs keeps the zoom and the spot in the middle.
  useEffect(() => {
    if (!fitted.current || size.w < 50) return;
    sharedView = { scale: view.scale, cx: (size.w / 2 - view.ox) / view.scale, cy: (size.h / 2 - view.oy) / view.scale };
  }, [view, size]);

  /** Zoom and move the view to show a box (cm: x0, y0, x1, y1). */
  const showBox = ([x0, y0, x1, y1]: [number, number, number, number]) => {
    const scale = Math.min((size.w - 120) / Math.max(x1 - x0, 50), (size.h - 160) / Math.max(y1 - y0, 50), 40);
    setView({
      scale,
      ox: size.w / 2 - ((x0 + x1) / 2) * scale,
      oy: size.h / 2 + 20 - ((y0 + y1) / 2) * scale,
    });
  };

  // Fit to content on first load (unless another tab already set the view) and when asked.
  useEffect(() => {
    if (size.w < 50) return;
    if (!fitted.current && fitAsked === 0 && sharedView) {
      fitted.current = true;
      const v = sharedView;
      setView({ scale: v.scale, ox: size.w / 2 - v.cx * v.scale, oy: size.h / 2 - v.cy * v.scale });
      return;
    }
    if (fitted.current && fitAsked === 0) return;
    fitted.current = true;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const { px } of positions)
      for (const q of px) {
        x0 = Math.min(x0, q[0]);
        x1 = Math.max(x1, q[0]);
        y0 = Math.min(y0, q[1]);
        y1 = Math.max(y1, q[1]);
      }
    // The spaces count (or, without spaces, the stage), so Fit shows all of them.
    const boxes = (project.spaces ?? []).length > 0 ? (project.spaces ?? []).map(spaceBounds) : [[0, 0, project.stage.width, project.stage.height]];
    for (const b of boxes) [x0, x1, y0, y1] = [Math.min(x0, b[0]), Math.max(x1, b[2]), Math.min(y0, b[1]), Math.max(y1, b[3])];
    showBox([x0, y0, x1, y1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitAsked, size.w > 50]);

  // Cancel a half-drawn strip when the tool changes.
  useEffect(() => setDraft([]), [tool]);

  const toPx = (p: Pt): Pt => [view.ox + p[0] * view.scale, view.oy + p[1] * view.scale];
  const toCm = (x: number, y: number): Pt => [(x - view.ox) / view.scale, (y - view.oy) / view.scale];
  const mouseCm = (e: React.MouseEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return toCm(e.clientX - r.left, e.clientY - r.top);
  };

  const alignTol = ALIGN_PX / view.scale;
  /** The spaces as snap targets; without spaces, the whole canvas is one. */
  const spaceTargets = (keep: (s: ProjectSpace) => boolean): SnapTarget[] => {
    const list = project.spaces ?? [];
    if (list.length === 0) return [{ box: [0, 0, project.stage.width, project.stage.height], centre: true }];
    return list.filter(keep).map((s) => ({ box: spaceBounds(s), centre: true }));
  };
  /** A corner of a space being drawn: lines up with the other spaces, else snaps like the other tools. */
  const spaceCorner = (p: Pt) => {
    const s = snapPoint(p, (project.spaces ?? []).map((x) => ({ box: spaceBounds(x) })), alignTol);
    const g = snap(p);
    const q: Pt = [s.pulled[0] ? s.p[0] : g[0], s.pulled[1] ? s.p[1] : g[1]];
    return { p: q, guides: s.guides };
  };
  const stripEnds = (keep: (id: string) => boolean): Pt[] =>
    positions
      .filter(({ f }) => (f.shape?.kind ?? "polyline") === "polyline" && f.points.length > 0 && keep(f.id))
      .flatMap(({ f }) => [f.points[0], f.points[f.points.length - 1]]);

  /** Snap to ends of other strips, else to the grid; with Shift, keep 0/45/90 degrees from `from`. */
  const snap = (p: Pt, from?: Pt, exclude?: string): Pt => {
    if (from && shift) {
      const dx = p[0] - from[0];
      const dy = p[1] - from[1];
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.round(Math.hypot(dx, dy) / GRID_SNAP) * GRID_SNAP;
      return [from[0] + Math.cos(a) * len, from[1] + Math.sin(a) * len];
    }
    let best: Pt | null = null;
    let bestD = SNAP_PX / view.scale;
    for (const { f } of positions) {
      if ((f.shape?.kind ?? "polyline") !== "polyline" || f.id === exclude) continue;
      for (const q of [f.points[0], f.points[f.points.length - 1]]) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < bestD) [best, bestD] = [q, d];
      }
    }
    return best ?? [Math.round(p[0] / GRID_SNAP) * GRID_SNAP, Math.round(p[1] / GRID_SNAP) * GRID_SNAP];
  };

  const stripLength = (pts: Pt[]) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);

  /** What two clicks make: a strip from a to b, a matrix with corners a and b, or a circle with centre a through b. */
  const shapeFrom = (a: Pt, b: Pt): NewFixture | null => {
    if (!options) return null;
    if (tool === "strip") {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1) return null;
      return {
        points: [a, b],
        pixel_count: options.stripPixels ?? Math.max(1, Math.round((len / 100) * options.ledsPerM)),
        shape: { kind: "polyline" },
      };
    }
    if (tool === "matrix") {
      const [w, h] = [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
      if (w < 1 && h < 1) return null;
      const pitch = Math.max(0.1, options.matrix.pitch);
      // At most 16 a side to start with; the real count is set afterwards (the size stays).
      const count = (d: number) => Math.max(1, Math.min(16, Math.round(d / pitch) + 1));
      const [cols, rows] = [count(w), count(h)];
      return {
        points: [[Math.min(a[0], b[0]), Math.min(a[1], b[1])]],
        pixel_count: cols * rows,
        shape: {
          kind: "matrix",
          cols,
          rows,
          spacing: [cols > 1 ? w / (cols - 1) : pitch, rows > 1 ? h / (rows - 1) : pitch],
          serpentine: options.matrix.serpentine,
          vertical: options.matrix.vertical,
          start: "top_left",
          rotation: 0,
        },
      };
    }
    if (tool === "ring") {
      const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (r < 0.5) return null;
      return {
        points: [a],
        pixel_count: Math.max(3, Math.round(((2 * Math.PI * r) / 100) * options.ledsPerM)),
        shape: { kind: "ring", radius: r, start_angle: 0, clockwise: true },
      };
    }
    return null;
  };
  /** The shape being drawn: first click done, the cursor is the second. */
  const drawing = (): NewFixture | null =>
    draft.length === 1 && cursor ? shapeFrom(draft[0], tool === "strip" ? snap(cursor, draft[0]) : snap(cursor)) : null;

  /** Handle positions in screen pixels for the selected fixture or layer area. */
  const handles = (): {
    corners: Pt[];
    rotate: Pt;
    anchor: Pt;
    points: Pt[];
  } | null => {
    if (selArea) {
      const corners = areaCorners(selArea).map(toPx);
      const anchor: Pt = [(corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2];
      const up = rotatePt([0, -28], [0, 0], selArea.rotation);
      return {
        corners,
        anchor,
        rotate: [anchor[0] + up[0], anchor[1] + up[1]],
        points: [],
      };
    }
    if (!selFixture) return null;
    const b = bounds([selFixture]);
    if (!b) return null;
    const [a, z] = [toPx([b[0], b[1]]), toPx([b[2], b[3]])];
    const pad = 12;
    const corners: Pt[] = [
      [a[0] - pad, a[1] - pad],
      [z[0] + pad, a[1] - pad],
      [z[0] + pad, z[1] + pad],
      [a[0] - pad, z[1] + pad],
    ];
    const anchor: Pt = [(corners[0][0] + corners[1][0]) / 2, corners[0][1]];
    const isStrip = (selFixture.shape?.kind ?? "polyline") === "polyline";
    return {
      corners,
      anchor,
      rotate: [anchor[0], anchor[1] - 28],
      points: isStrip ? selFixture.points.map(toPx) : [],
    };
  };

  const hitHandle = (sx: number, sy: number): Handle | null => {
    const h = handles();
    if (!h) return null;
    const near = (q: Pt, r = 8) => Math.hypot(sx - q[0], sy - q[1]) <= r;
    if (near(h.rotate, 10)) return { kind: "rotate" };
    for (let i = 0; i < h.points.length; i++) if (near(h.points[i])) return { kind: "point", i };
    for (let i = 0; i < 4; i++) if (near(h.corners[i])) return { kind: "corner", i };
    return null;
  };

  // Keys for drawing.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShift(true);
      // Alt during a drag turns snapping off; it must not open the window menu on Windows.
      if (e.key === "Alt" && drag.current) e.preventDefault();
      if (e.key === " " && !(e.target instanceof HTMLInputElement)) {
        space.current = true;
        if (e.target === document.body) e.preventDefault();
      }
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      if (typing) return;
      if (draft.length > 0 && tool !== "select") {
        if (e.key === "Escape") setDraft([]);
      } else if (e.key === "Escape" && tool !== "select") onToolDone?.();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShift(false);
      if (e.key === " ") space.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  });

  // Draw.
  useEffect(() => {
    const c = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const show = look === "show";
    ctx.fillStyle = "#07080a";
    ctx.fillRect(0, 0, size.w, size.h);

    // Grid only while drawing, so the map otherwise looks the same on every tab.
    if (tool !== "select") {
      // Grid: 10 cm when zoomed in, else 50 cm; metre lines stronger.
      const step = view.scale > 3 ? 10 : 50;
      const [x0, y0] = toCm(0, 0);
      const [x1, y1] = toCm(size.w, size.h);
      ctx.lineWidth = 1;
      for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
        ctx.strokeStyle = x % 100 === 0 ? "#1c1f25" : "#14161a";
        line(ctx, toPx([x, y0]), toPx([x, y1]));
      }
      for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
        ctx.strokeStyle = y % 100 === 0 ? "#1c1f25" : "#14161a";
        line(ctx, toPx([x0, y]), toPx([x1, y]));
      }
    }

    // Floor plans under everything.
    for (const fp of Array.isArray(floorplan) ? floorplan : floorplan ? [floorplan] : []) {
      const [p0, p1] = [toPx([fp.x, fp.y]), toPx([fp.x + fp.w, fp.y + fp.h])];
      ctx.save();
      ctx.globalAlpha = fp.opacity;
      ctx.drawImage(fp.img, p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
      ctx.restore();
    }

    // The generated picture, faint, under the LEDs (only when asked for with the eye button),
    // over the box the engine drew it for (around every space).
    if (contentCanvas && content) {
      const [c0, c1] = [toPx([content.x, content.y]), toPx([content.x + content.w, content.y + content.h])];
      ctx.save();
      ctx.globalAlpha = 0.4;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(contentCanvas, c0[0], c0[1], c1[0] - c0[0], c1[1] - c0[1]);
      ctx.restore();
    }
    // Without spaces, the whole canvas is one: a thin white line around it.
    if ((project.spaces ?? []).length === 0) {
      const [s0, s1] = [toPx([0, 0]), toPx([project.stage.width, project.stage.height])];
      ctx.strokeStyle = "rgba(255,255,255,0.4)";
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(s0[0]) + 0.5, Math.round(s0[1]) + 0.5, Math.round(s1[0] - s0[0]), Math.round(s1[1] - s0[1]));
    }

    // Spaces: a dashed box each with its name on a tab; the selected one solid, the others then
    // faint. A single space needs no selecting, so its name shows in Mapping only.
    spaceTabs.current = [];
    const several = (spaces?.list.length ?? 0) > 1;
    for (const sp of spaces?.list ?? []) {
      const current = several && spaces?.current === sp.id;
      const faint = several ? spaces?.current != null && !current : look === "show";
      const [a, z] = [toPx([sp.x, sp.y]), toPx([sp.x + sp.w, sp.y + sp.h])];
      ctx.save();
      ctx.globalAlpha = faint ? (several ? 0.6 : 0.35) : 1;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = current ? 3 : 1.5;
      ctx.setLineDash(current ? [] : [7, 5]);
      ctx.strokeRect(Math.round(a[0]) + 0.5, Math.round(a[1]) + 0.5, Math.round(z[0] - a[0]), Math.round(z[1] - a[1]));
      ctx.setLineDash([]);
      if (!several && look === "show") {
        ctx.restore();
        continue;
      }
      ctx.font = "600 12px system-ui";
      const tw = ctx.measureText(sp.name).width + 16;
      const tab: [number, number, number, number] = [Math.round(a[0]), Math.round(a[1]) - 21, tw, 21];
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.roundRect(tab[0], tab[1], tab[2], tab[3], [5, 5, 0, 0]);
      ctx.fill();
      ctx.fillStyle = "#111";
      ctx.fillText(sp.name, tab[0] + 8, tab[1] + 15);
      ctx.restore();
      spaceTabs.current.push({ id: sp.id, r: tab });
    }

    for (const z of zoneAreas ?? []) {
      if (!z.area) continue;
      const { w, h, rotation, round } = z.area;
      const c = toPx([z.area.x, z.area.y]);
      const outline = (grow: number) => {
        const [rx, ry] = [(w / 2 + grow) * view.scale, (h / 2 + grow) * view.scale];
        ctx.beginPath();
        if (round) ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        else ctx.roundRect(-rx, -ry, rx * 2, ry * 2, grow * view.scale);
      };
      ctx.save();
      ctx.translate(c[0], c[1]);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.strokeStyle = z.color;
      ctx.lineWidth = 1.5;
      outline(0);
      ctx.fillStyle = z.color + "14";
      ctx.fill();
      ctx.stroke();
      if (z.soft_edge) {
        ctx.globalAlpha = 0.6;
        ctx.setLineDash([4, 5]);
        outline(z.soft_edge);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Layer areas: all faint, the selected one bright.
    if (layerEdit) {
      for (const l of layerEdit.layers) {
        if (!l.area || l.id === layerEdit.selected) continue;
        ctx.strokeStyle = "rgba(200,200,220,0.35)";
        ctx.setLineDash([3, 5]);
        poly(ctx, areaCorners(l.area).map(toPx));
        ctx.setLineDash([]);
      }
    }

    // Only draw what is on screen; dots below 2.2 px radius are squares (much faster at 7k pixels).
    const margin = 20;
    const onScreen = (x: number, y: number) => x > -margin && y > -margin && x < size.w + margin && y < size.h + margin;
    const radius = (px: Pt[]) => {
      const pitch = px.length > 1 ? Math.hypot(px[1][0] - px[0][0], px[1][1] - px[0][1]) * view.scale : 6;
      return Math.max(1.2, Math.min(5, pitch * 0.42));
    };
    /** Screen colour of pixel i: what the LED shows, lifted so dim pixels still read; null when dark or unknown. */
    const ledColor = (live: Uint8Array | null, i: number): [number, number, number] | null => {
      if (!live) return null;
      const [cr, cg, cb] = [live[i * 3], live[i * 3 + 1], live[i * 3 + 2]];
      const lit = Math.max(cr, cg, cb);
      if (lit === 0) return null;
      const k = Math.min(255 / lit, 1 + (255 - lit) / 128);
      return [cr * k, cg * k, cb * k];
    };
    // Fixtures the lights don't run yet (pending) are drawn inactive.
    const liveOf = (f: { id: string }, n: number) => {
      if (pending?.has(f.id)) return null;
      const live = preview?.get(f.id);
      return live && live.length === n * 3 ? live : null;
    };

    // 1. Rails: the strip itself, in its zone colour (dark in the display view), selection in blue.
    for (const { f, px } of positions) {
      const sel = selSet.has(f.id);
      const zoneColor = show ? undefined : colors?.get(f.id);
      const r = radius(px);
      if ((f.shape?.kind ?? "polyline") === "polyline" && f.points.length > 1) {
        ctx.strokeStyle = sel ? "rgba(90,160,255,0.55)" : zoneColor ? zoneColor + "33" : "#121418";
        ctx.lineWidth = sel ? r * 2 + 6 : r * 2 + 3;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        f.points.forEach((p, i) => (i === 0 ? ctx.moveTo(...toPx(p)) : ctx.lineTo(...toPx(p))));
        ctx.stroke();
      } else if (sel || zoneColor) {
        ctx.fillStyle = sel ? "rgba(90,160,255,0.35)" : zoneColor + "33";
        for (const p of px) {
          const [x, y] = toPx(p);
          ctx.beginPath();
          ctx.arc(x, y, r + 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 2. Glow: lit LEDs drawn bigger on an offscreen canvas, blurred and added on top, like light on a wall.
    // Drawn and blurred at quarter resolution, then scaled up: the blur is the costliest step of a frame.
    if (preview) {
      const GS = 0.25;
      const gw = Math.max(1, Math.ceil(size.w * GS));
      const gh = Math.max(1, Math.ceil(size.h * GS));
      const g = (glowCanvas.current ??= document.createElement("canvas"));
      const b = (glowBlur.current ??= document.createElement("canvas"));
      for (const cv of [g, b]) {
        if (cv.width !== gw || cv.height !== gh) {
          cv.width = gw;
          cv.height = gh;
        }
      }
      const gx = g.getContext("2d")!;
      gx.setTransform(GS, 0, 0, GS, 0, 0);
      gx.clearRect(0, 0, size.w, size.h);
      let any = false;
      let sumR = 0;
      for (const { f, px } of positions) {
        const live = liveOf(f, px.length);
        if (!live) continue;
        const r = radius(px);
        sumR += r;
        const gr = Math.max(2, r * 1.8);
        for (let i = 0; i < px.length; i++) {
          const x = view.ox + px[i][0] * view.scale;
          const y = view.oy + px[i][1] * view.scale;
          if (!onScreen(x, y)) continue;
          const col = ledColor(live, i);
          if (!col) continue;
          any = true;
          gx.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
          gx.fillRect(x - gr, y - gr, gr * 2, gr * 2);
        }
      }
      if (any) {
        const avgR = sumR / Math.max(1, positions.length);
        const blur = Math.max(4, Math.min(28, avgR * 4)) * GS;
        const bx = b.getContext("2d")!;
        bx.setTransform(1, 0, 0, 1, 0, 0);
        bx.clearRect(0, 0, gw, gh);
        bx.globalCompositeOperation = "lighter";
        bx.filter = `blur(${blur}px)`;
        bx.globalAlpha = 0.85;
        bx.drawImage(g, 0, 0);
        bx.filter = `blur(${blur * 2.5}px)`;
        bx.globalAlpha = 0.45;
        bx.drawImage(g, 0, 0);
        bx.filter = "none";
        bx.globalAlpha = 1;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "low";
        ctx.drawImage(b, 0, 0, gw / GS, gh / GS);
        ctx.restore();
      }
    }

    // 3. LED cores, data-in marks and names.
    const labels: [number, number, number, number][] = [];
    ctx.font = "11px system-ui";
    for (const { f, px } of positions) {
      const sel = selSet.has(f.id);
      const liveColors = liveOf(f, px.length);
      const isPending = pending?.has(f.id) ?? false;
      const r = radius(px);
      const square = r < 2.2;
      const greyFill = isPending ? "#55606f" : "#30353e";
      for (let i = 0; i < px.length; i++) {
        const x = view.ox + px[i][0] * view.scale;
        const y = view.oy + px[i][1] * view.scale;
        if (!onScreen(x, y)) continue;
        if (liveColors) {
          const col = ledColor(liveColors, i);
          // Cores a little whiter than the glow, like a real LED; unlit ones are dark dots.
          ctx.fillStyle = col ? `rgb(${col[0] * 0.75 + 64},${col[1] * 0.75 + 64},${col[2] * 0.75 + 64})` : "#1f2329";
        } else {
          ctx.fillStyle = greyFill;
        }
        if (square) {
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
          continue;
        }
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (px.length > 0 && !show) {
        const [sx, sy] = toPx(px[0]);
        // Data-in mark: small, and only when zoomed in enough to matter or the strip is selected.
        if (sel || view.scale > 1.2) {
          ctx.strokeStyle = sel ? "#5aa0ff" : "rgba(62,207,110,0.8)";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(sx, sy, r + 2.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        const text = f.name + (isPending ? "  (not on the lights)" : "");
        const lx = sx + r + 6;
        const ly = sy - r - 4;
        const lw = text.length * 6;
        const free = !labels.some((q) => lx < q[0] + q[2] && q[0] < lx + lw && ly - 11 < q[1] && q[1] - 11 < ly);
        if ((view.scale > 1 || (sel && selSet.size === 1)) && (free || (sel && selSet.size === 1))) {
          labels.push([lx, ly, lw, 11]);
          ctx.fillStyle = sel ? "#cfe2ff" : "#9aa0ab";
          ctx.font = "11px system-ui";
          ctx.shadowColor = "rgba(0,0,0,0.95)";
          ctx.shadowBlur = 4;
          ctx.fillText(text, lx, ly);
          ctx.shadowBlur = 0;
        }
      }
    }

    // Transform handles.
    const h = handles();
    if (h) {
      ctx.strokeStyle = "#5aa0ff";
      ctx.lineWidth = 1.5;
      ctx.setLineDash(selArea ? [] : [5, 4]);
      poly(ctx, h.corners);
      ctx.setLineDash([]);
      line(ctx, h.anchor, h.rotate);
      ctx.fillStyle = "#0b0c0e";
      ctx.beginPath();
      ctx.arc(h.rotate[0], h.rotate[1], 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (const c of h.corners) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(c[0] - 4, c[1] - 4, 8, 8);
        ctx.strokeRect(c[0] - 4, c[1] - 4, 8, 8);
      }
      for (const q of h.points) {
        ctx.fillStyle = "#5aa0ff";
        ctx.fillRect(q[0] - 4, q[1] - 4, 8, 8);
        ctx.strokeStyle = "#fff";
        ctx.strokeRect(q[0] - 4, q[1] - 4, 8, 8);
      }
      if (selLayer) {
        ctx.fillStyle = "#cfe2ff";
        ctx.font = "11px system-ui";
        ctx.fillText(selLayer.name + (selLayer.area ? "" : " (whole space)"), h.corners[3][0], h.corners[3][1] + 14);
      }
    }
    if (groupBounds) {
      const [a, z] = [toPx([groupBounds[0], groupBounds[1]]), toPx([groupBounds[2], groupBounds[3]])];
      ctx.strokeStyle = "#5aa0ff";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(a[0] - 10, a[1] - 10, z[0] - a[0] + 20, z[1] - a[1] + 20);
      ctx.setLineDash([]);
      label(ctx, `${selSet.size} selected`, a[0] - 10, a[1] - 16, "#cfe2ff");
    }
    // Lines where the dragged box lines up with the space or another box.
    const drawnGuides = tool === "space" && cursor ? spaceCorner(cursor).guides : guides;
    if (drawnGuides.length > 0) {
      ctx.strokeStyle = "#ff5fa2";
      ctx.lineWidth = 1;
      for (const g of drawnGuides) {
        const [a, z] = g.axis === 0 ? [toPx([g.at, g.from]), toPx([g.at, g.to])] : [toPx([g.from, g.at]), toPx([g.to, g.at])];
        const crisp = (q: Pt): Pt => [Math.round(q[0]) + 0.5, Math.round(q[1]) + 0.5];
        line(ctx, crisp(a), crisp(z));
      }
    }
    const dm = drag.current;
    if (dm?.kind === "marquee") {
      const [a, z] = [toPx(dm.start), toPx(dm.cur)];
      ctx.fillStyle = "rgba(90,160,255,0.08)";
      ctx.fillRect(Math.min(a[0], z[0]), Math.min(a[1], z[1]), Math.abs(z[0] - a[0]), Math.abs(z[1] - a[1]));
      ctx.strokeStyle = "#5aa0ff";
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.min(a[0], z[0]), Math.min(a[1], z[1]), Math.abs(z[0] - a[0]), Math.abs(z[1] - a[1]));
    }
    if (dragLabel && cursor) {
      const [x, y] = toPx(cursor);
      label(ctx, dragLabel, x + 14, y + 22);
    }

    // The shape being drawn, from the first click to the cursor.
    const d = drawing();
    if (d && draft.length === 1 && cursor) {
      const [a, b] = [toPx(draft[0]), toPx(tool === "strip" ? snap(cursor, draft[0]) : snap(cursor))];
      ctx.strokeStyle = "#f5b041";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      if (tool === "strip") line(ctx, a, b);
      else if (tool === "matrix") ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      else {
        ctx.beginPath();
        ctx.arc(a[0], a[1], Math.hypot(b[0] - a[0], b[1] - a[1]), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(245,176,65,0.75)";
      for (const q of pixelPositions({ id: "", name: "", patch: { node: "", output: 1 }, ...d })) {
        const [x, y] = toPx(q);
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
      const n = d.pixel_count;
      const over = capacityLeft !== undefined && n > capacityLeft;
      const size =
        d.shape.kind === "polyline"
          ? `${(stripLength(d.points) / 100).toFixed(2)} m · ${((n / Math.max(1, stripLength(d.points))) * 100).toFixed(0)} per m`
          : d.shape.kind === "matrix"
            ? `${d.shape.cols} × ${d.shape.rows}`
            : `⌀ ${((d.shape.radius * 2) / 100).toFixed(2)} m`;
      label(
        ctx,
        d.shape.kind === "polyline" ? `${n} px · ${size}` : `${size} · ${n} px` + (over ? ` · ${n - capacityLeft} px too many for this output` : ""),
        b[0] + 12,
        b[1] + 18,
        over ? "#ff6b6b" : undefined,
      );
    }
    // A new space: the box from the first click to the cursor, with its size.
    if (tool === "space" && draft.length === 1 && cursor) {
      const b = spaceCorner(cursor).p;
      const [p, q] = [toPx(draft[0]), toPx(b)];
      ctx.strokeStyle = "#f5b041";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([7, 5]);
      ctx.strokeRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
      ctx.setLineDash([]);
      label(ctx, `${(Math.abs(b[0] - draft[0][0]) / 100).toFixed(2)} × ${(Math.abs(b[1] - draft[0][1]) / 100).toFixed(2)} m`, q[0] + 12, q[1] + 18);
    }
    // Measure: a line from the first click to the cursor, with its length.
    if (tool === "measure" && draft.length === 1 && cursor) {
      const [a, b] = [toPx(draft[0]), toPx(cursor)];
      ctx.strokeStyle = "#4fc3f7";
      ctx.lineWidth = 2;
      line(ctx, a, b);
      label(ctx, `${Math.hypot(cursor[0] - draft[0][0], cursor[1] - draft[0][1]).toFixed(0)} cm on the map`, b[0] + 12, b[1] + 18);
    }
    // The test line: as wide as it lights, with an end to drag on each side.
    if (tool === "test" && testLine) {
      const [a, b] = [toPx(testLine.a), toPx(testLine.b)];
      ctx.save();
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(79,195,247,0.22)";
      ctx.lineWidth = Math.max(2, testLine.width * view.scale);
      line(ctx, a, b);
      ctx.strokeStyle = "#4fc3f7";
      ctx.lineWidth = 1.5;
      line(ctx, a, b);
      ctx.fillStyle = "#0b0c0e";
      for (const q of [a, b]) {
        ctx.beginPath();
        ctx.arc(q[0], q[1], 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
    // Snap target / ghost.
    if (cursor && tool !== "select" && tool !== "test") {
      const s = tool === "space" ? spaceCorner(cursor).p : tool === "strip" && draft.length > 0 ? snap(cursor, draft[0]) : snap(cursor);
      const [x, y] = toPx(s);
      ctx.strokeStyle = "#f5b041";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  });

  const hit = (p: Pt): string | null => {
    const tol = 10 / view.scale;
    let best: { id: string; d: number } | null = null;
    for (const { f, px } of positions) {
      if (locked?.has(f.id)) continue;
      if ((f.shape?.kind ?? "polyline") === "polyline" && f.points.length > 1) {
        for (let i = 0; i + 1 < f.points.length; i++) {
          const d = distToSegment(p, f.points[i], f.points[i + 1]);
          if (d < tol && (!best || d < best.d)) best = { id: f.id, d };
        }
      } else {
        for (const q of px) {
          const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
          if (d < tol && (!best || d < best.d)) best = { id: f.id, d };
        }
      }
    }
    return best?.id ?? null;
  };

  const screen = (e: React.MouseEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const key = () => `drag-${Date.now()}`;
  const startPan = (e: React.MouseEvent) =>
    (drag.current = {
      kind: "pan",
      last: [e.clientX, e.clientY],
      moved: false,
    });

  const onDown = (e: React.MouseEvent) => {
    const p = mouseCm(e);
    if (e.button === 1 || e.button === 2 || (e.button === 0 && (e.altKey || space.current))) {
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    if (tool === "strip" || tool === "matrix" || tool === "ring") {
      // Click, click: the first click starts the shape, the second finishes it.
      if (draft.length === 0) setDraft([snap(p)]);
      else {
        const f = shapeFrom(draft[0], tool === "strip" ? snap(p, draft[0]) : snap(p));
        if (f && onCreate) onCreate(f);
        setDraft([]);
      }
      return;
    }
    if (tool === "space") {
      if (draft.length === 0) setDraft([spaceCorner(p).p]);
      else {
        const b = spaceCorner(p).p;
        if (Math.abs(b[0] - draft[0][0]) >= 10 && Math.abs(b[1] - draft[0][1]) >= 10) spaces?.onDraw?.(draft[0], b);
        setDraft([]);
      }
      return;
    }
    if (tool === "measure") {
      if (draft.length === 0) setDraft([p]);
      else {
        onMeasure?.(draft[0], p);
        setDraft([]);
      }
      return;
    }
    const [sx, sy] = screen(e);
    const handle = hitHandle(sx, sy);
    if (tool === "test") {
      if (draft.length > 0) {
        onTestLine?.(draft[0], shift ? straighten(draft[0], p) : p);
        setDraft([]);
        return;
      }
      // On the line there already: an end moves that end, the rest moves the whole line.
      const l = testLine;
      const near = (q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]) * view.scale <= 10;
      const off = l ? distToSegment(p, l.a, l.b) : Infinity;
      const strip = hit(p);
      if (l && near(l.b)) drag.current = { kind: "test-end", other: l.a, grab: [l.b[0] - p[0], l.b[1] - p[1]] };
      else if (l && near(l.a)) drag.current = { kind: "test-end", other: l.b, grab: [l.a[0] - p[0], l.a[1] - p[1]] };
      else if (l && !handle && off <= (strip ? 8 / view.scale : Math.max(l.width / 2, 8 / view.scale))) {
        drag.current = { kind: "test-move", a: l.a, b: l.b, start: p };
      } else if (!handle && !strip) {
        // Anywhere without a strip starts a new line: drag it out, or click where it ends.
        cleared.current = selSet.size > 0;
        if (cleared.current) onSelect?.([]);
        setDraft([p]);
      }
      // A strip or its handles: picked and moved as with the Select tool, to fit it to the light.
      if (drag.current || (!handle && !strip)) return;
    }
    // A space's name tab: select the space, and drag to move it with its strips.
    if (!(layerEdit && handle) && spaces && tool !== "test") {
      const tab = [...spaceTabs.current].reverse().find(({ r }) => sx >= r[0] && sx <= r[0] + r[2] && sy >= r[1] && sy <= r[1] + r[3]);
      if (tab) {
        const orig = spaces.list.find((x) => x.id === tab.id);
        if (!spaces.onMove || layerEdit || !orig) spaces.onPick?.(tab.id, "name");
        else drag.current = { kind: "space-move", orig, start: p, done: [0, 0], key: key() };
        return;
      }
    }

    if (layerEdit) {
      if (selLayer && selArea) {
        if (handle?.kind === "rotate") {
          drag.current = {
            kind: "area-rotate",
            id: selLayer.id,
            orig: selArea,
            start: p,
            key: key(),
          };
          return;
        }
        if (handle?.kind === "corner") {
          drag.current = {
            kind: "area-corner",
            id: selLayer.id,
            orig: selArea,
            i: handle.i,
            key: key(),
          };
          return;
        }
      }
      // A click on a strip's LEDs picks the strip (Shift/Ctrl adds or removes), as in Mapping.
      // The LEDs win over a layer box under them; drag the box where it has no LEDs, or by its handles.
      const strip = onSelect ? hit(p) : null;
      if (strip) {
        if (e.shiftKey || e.ctrlKey || e.metaKey) onSelect?.(selSet.has(strip) ? [...selSet].filter((x) => x !== strip) : [...selSet, strip]);
        else if (selSet.size !== 1 || !selSet.has(strip)) onSelect?.([strip]);
        return;
      }
      // Topmost layer with an area under the mouse, else keep the selection.
      const under = [...layerEdit.layers].reverse().find((l) => l.area && inArea(l.area, p));
      // The selected box wins where boxes overlap; a whole-stage layer moves only by its handles.
      const target = selLayer?.area && inArea(selLayer.area, p) ? selLayer : under;
      if (target) {
        if (target.id !== layerEdit.selected) layerEdit.onSelect(target.id);
        drag.current = {
          kind: "area-move",
          id: target.id,
          orig: target.area ?? stageArea(project),
          start: p,
          key: key(),
        };
      } else drag.current = { kind: "pan", last: [e.clientX, e.clientY], moved: false, click: true };
      return;
    }

    if (selFixture && handle) {
      const b = bounds([selFixture])!;
      const c: Pt = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      if (handle.kind === "rotate")
        drag.current = {
          kind: "rotate",
          orig: selFixture,
          c,
          start: p,
          key: key(),
        };
      else if (handle.kind === "corner")
        drag.current = {
          kind: "scale",
          orig: selFixture,
          c,
          start: p,
          key: key(),
        };
      else
        drag.current = {
          kind: "point",
          orig: selFixture,
          i: handle.i,
          key: key(),
        };
      return;
    }
    if (!onSelect) {
      // Nothing to pick but spaces (Live): a click selects one, a drag pans.
      drag.current = { kind: "pan", last: [e.clientX, e.clientY], moved: false, click: true };
      return;
    }
    const id = hit(p);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (id && additive) {
      onSelect?.(selSet.has(id) ? [...selSet].filter((x) => x !== id) : [...selSet, id]);
      return;
    }
    if (id) {
      const ids = selSet.has(id) ? [...selSet] : [id];
      if (!selSet.has(id)) onSelect?.(ids);
      const moving = new Set(ids);
      const box = boxAround(allPositions.filter(({ f }) => moving.has(f.id)).flatMap(({ px }) => px));
      if (box) drag.current = { kind: "move", ids, start: p, box, ends: stripEnds((x) => moving.has(x)), done: [0, 0], key: key() };
    } else drag.current = { kind: "marquee", start: p, cur: p, additive };
  };

  /** What a layer's box lines up with: its space, and the other layers' boxes. */
  const areaTargets = (id: string): SnapTarget[] =>
    layerEdit
      ? [{ box: layerEdit.frame, centre: true }, ...layerEdit.layers.flatMap((l) => (l.area && l.id !== id ? [{ box: areaBox(l.area) }] : []))]
      : [];

  const onMoveMouse = (e: React.MouseEvent) => {
    const p = mouseCm(e);
    setCursor(p);
    // A new test line follows the mouse, so the strips light while it is drawn.
    if (tool === "test" && draft.length > 0 && !drag.current && Math.hypot(p[0] - draft[0][0], p[1] - draft[0][1]) * view.scale > 5) onTestLine?.(draft[0], e.shiftKey ? straighten(draft[0], p) : p);
    const d = drag.current;
    if (!d || e.buttons === 0) return;
    // Ctrl while dragging moves freely. Alt works too once the drag is on (before it, Alt-drag pans).
    // With the test line up, strips are fitted to the light in the room, so nothing snaps.
    const free = e.ctrlKey || e.metaKey || e.altKey || tool === "test";
    switch (d.kind) {
      case "pan": {
        const [dx, dy] = [e.clientX - d.last[0], e.clientY - d.last[1]];
        d.last = [e.clientX, e.clientY];
        d.moved = true;
        setView((v) => ({ ...v, ox: v.ox + dx, oy: v.oy + dy }));
        return;
      }
      case "move": {
        if (!onMove) return;
        const raw: Pt = [p[0] - d.start[0], p[1] - d.start[1]];
        const moving = new Set(d.ids);
        const reach = REACH_PX / view.scale;
        const targets: SnapTarget[] = [];
        if (!free) {
          targets.push(...spaceTargets((x) => inBox(x, p)));
          for (const { f, px } of positions) {
            const box = moving.has(f.id) ? null : boxAround(px);
            if (box) targets.push({ box, reach });
          }
        }
        // A strip's end on another strip's end wins, so strips join up exactly.
        const join = free ? null : snapEnds(d.ends, raw, stripEnds((x) => !moving.has(x)), SNAP_PX / view.scale);
        const s = join ? { d: join, guides: [] } : snapMove(d.box, raw, targets, alignTol, free ? 1 : GRID_SNAP);
        setGuides(s.guides);
        const [dx, dy] = [s.d[0] - d.done[0], s.d[1] - d.done[1]];
        if (dx !== 0 || dy !== 0) {
          onMove(d.ids, dx, dy, d.key);
          d.done = s.d;
        }
        return;
      }
      case "marquee": {
        d.cur = p;
        setDragLabel(null);
        return;
      }
      case "scale": {
        const k0 = Math.hypot(d.start[0] - d.c[0], d.start[1] - d.c[1]);
        let k = k0 > 0 ? Math.hypot(p[0] - d.c[0], p[1] - d.c[1]) / k0 : 1;
        k = Math.round(k * 100) / 100;
        const f = scaleFixture(d.orig, k, d.c);
        const len = fixtureLength(f);
        setDragLabel(`${Math.round(k * 100)}%` + (len > 0 ? ` · ${(len / 100).toFixed(2)} m · ${Math.round(f.pixel_count / (len / 100))} LEDs/m` : ""));
        onReplace?.(f, d.key);
        return;
      }
      case "rotate": {
        const deg = angleDelta(d.c, d.start, p, shift);
        setDragLabel(`${deg}°`);
        onReplace?.(rotateFixture(d.orig, deg, d.c), d.key);
        return;
      }
      case "point": {
        const q: Pt = free ? [Math.round(p[0]), Math.round(p[1])] : snap(p, undefined, d.orig.id);
        const f = movePoint(d.orig, d.i, q);
        const len = fixtureLength(f);
        setDragLabel(`${(len / 100).toFixed(2)} m · ${f.pixel_count} px`);
        onReplace?.(f, d.key);
        return;
      }
      case "test-end": {
        const q: Pt = [p[0] + d.grab[0], p[1] + d.grab[1]];
        onTestLine?.(d.other, e.shiftKey ? straighten(d.other, q) : q);
        return;
      }
      case "test-move": {
        const [dx, dy] = [p[0] - d.start[0], p[1] - d.start[1]];
        onTestLine?.([d.a[0] + dx, d.a[1] + dy], [d.b[0] + dx, d.b[1] + dy]);
        return;
      }
      case "space-move": {
        const targets = free ? [] : (spaces?.list ?? []).filter((x) => x.id !== d.orig.id).map((x) => ({ box: spaceBounds(x) }));
        const s = snapMove(spaceBounds(d.orig), [p[0] - d.start[0], p[1] - d.start[1]], targets, alignTol, free ? 1 : GRID_SNAP);
        setGuides(s.guides);
        const [dx, dy] = [s.d[0] - d.done[0], s.d[1] - d.done[1]];
        if (dx !== 0 || dy !== 0) {
          spaces?.onMove?.(d.orig.id, dx, dy, d.key);
          d.done = s.d;
          setDragLabel(`${d.orig.name} · ${Math.round(d.orig.x + s.d[0])}, ${Math.round(d.orig.y + s.d[1])} cm`);
        }
        return;
      }
      case "area-move": {
        const s = snapMove(areaBox(d.orig), [p[0] - d.start[0], p[1] - d.start[1]], free ? [] : areaTargets(d.id), alignTol, 1);
        setGuides(s.guides);
        layerEdit?.onArea(d.id, { ...d.orig, x: d.orig.x + s.d[0], y: d.orig.y + s.d[1] }, d.key);
        return;
      }
      case "area-corner": {
        const { area: a, guides: lines } = snapCorner(d.orig, d.i, p, shift, free ? [] : areaTargets(d.id), alignTol);
        setGuides(lines);
        setDragLabel(`${Math.round(a.w)} × ${Math.round(a.h)} cm`);
        layerEdit?.onArea(d.id, a, d.key);
        return;
      }
      case "area-rotate": {
        const deg = angleDelta([d.orig.x, d.orig.y], d.start, p, shift);
        const rotation = (((d.orig.rotation + deg) % 360) + 360) % 360;
        setDragLabel(`${rotation}°`);
        layerEdit?.onArea(d.id, { ...d.orig, rotation }, d.key);
        return;
      }
    }
  };

  /** The space at a point (cm), the one drawn on top where they overlap. */
  const spaceAt = (p: Pt) => [...(spaces?.list ?? [])].reverse().find((sp) => inBox(sp, p)) ?? null;

  /** The drag ends: at `at` (cm) with the button, or null when the mouse left the canvas. */
  const endDrag = (at: Pt | null) => {
    const d = drag.current;
    if (d?.kind === "pan" && d.click && !d.moved && at) {
      // In the layer view, a click on empty canvas (no LEDs, no layer box) drops the strip selection.
      if (layerEdit && selSet.size > 0) onSelect?.([]);
      spaces?.onPick?.(spaceAt(at)?.id ?? null, "canvas");
    }
    if (d?.kind === "space-move" && d.done[0] === 0 && d.done[1] === 0) spaces?.onPick?.(d.orig.id, "name");
    if (d?.kind === "marquee" && !layerEdit && tool === "select") {
      const [x0, x1] = [Math.min(d.start[0], d.cur[0]), Math.max(d.start[0], d.cur[0])];
      const [y0, y1] = [Math.min(d.start[1], d.cur[1]), Math.max(d.start[1], d.cur[1])];
      const tiny = (x1 - x0) * view.scale < 3 && (y1 - y0) * view.scale < 3;
      // A click on empty space clears the selection; a box picks every fixture it touches.
      const touched = tiny
        ? []
        : positions.filter(({ f, px }) => !locked?.has(f.id) && px.some((q) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1)).map(({ f }) => f.id);
      onSelect?.(d.additive ? [...new Set([...selSet, ...touched])] : touched);
      if (tiny && !d.additive && at) spaces?.onPick?.(spaceAt(at)?.id ?? null, "canvas");
    }
    drag.current = null;
    setDragLabel(null);
    setGuides([]);
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const [mx, my] = [e.clientX - r.left, e.clientY - r.top];
    const k = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const scale = Math.min(60, Math.max(0.05, v.scale * k));
      const f = scale / v.scale;
      return { scale, ox: mx - (mx - v.ox) * f, oy: my - (my - v.oy) * f };
    });
  };

  const zoomBy = (k: number) =>
    setView((v) => {
      const scale = Math.min(60, Math.max(0.05, v.scale * k));
      const f = scale / v.scale;
      return {
        scale,
        ox: size.w / 2 - (size.w / 2 - v.ox) * f,
        oy: size.h / 2 - (size.h / 2 - v.oy) * f,
      };
    });

  /** Over a strip or the test line, which can be dragged. */
  const overTest =
    tool === "test" &&
    draft.length === 0 &&
    cursor !== null &&
    (hit(cursor) !== null || (!!testLine && distToSegment(cursor, testLine.a, testLine.b) <= Math.max(testLine.width / 2, 8 / view.scale)));
  const cursorStyle = overTest ? "move" : tool !== "select" ? "crosshair" : drag.current?.kind === "pan" ? "grabbing" : "default";
  const hint =
    tool === "space"
      ? draft.length === 0
        ? "Click one corner of the new space (a building or a floor)"
        : "Click the opposite corner · Esc cancels. Strips inside the box belong to the space."
      : tool === "test"
      ? draft.length > 0
        ? "Click where the line ends · Shift keeps 45° steps"
        : testLine
          ? "Drag the line, its ends, or a strip to fit it (arrows nudge) · draw elsewhere for a new line · Esc ends"
          : "Draw a line across the strips: the LEDs under it light on the real strips · Shift keeps 45° steps"
      : tool === "strip"
      ? draft.length === 0
        ? "Click where the strip starts (data in). Snaps to 5 cm and to other strips' ends."
        : "Click where it ends · Shift keeps 45° steps · Esc cancels. Set pixels and length after."
      : tool === "matrix"
        ? draft.length === 0
          ? "Click one corner of the matrix"
          : "Click the opposite corner · Esc cancels. Set its size in pixels after."
        : tool === "ring"
          ? draft.length === 0
            ? "Click the centre of the circle"
            : "Click on the edge · Esc cancels. Set pixels and diameter after."
          : layerEdit
            ? onSelect
              ? `Click a strip's LEDs to pick it (Shift/Ctrl adds) · drag a layer's box to move it · corners resize · round handle rotates · ${(spaces?.list.length ?? 0) > 1 ? "click another space to try the scene there" : "boxes snap, hold Ctrl to move freely · drag outside to pan"}`
              : "Drag the box to move it · corners resize (Shift keeps shape) · round handle rotates (Shift: 15° steps) · boxes snap, hold Ctrl to move freely · drag outside to pan"
            : selFixture
              ? "Drag to move (snaps; press Ctrl while dragging to move freely) · corners resize · round handle rotates (Shift: 15° steps) · blue squares move a strip's corners"
              : selSet.size > 1
                ? "Drag any selected strip to move them all · Shift/Ctrl-click adds or removes · arrows nudge"
                : "Click to select · Shift/Ctrl-click or drag a box for several · right-drag, Space-drag or Alt-drag pans · wheel zooms";

  return (
    <div
      ref={wrap}
      style={{
        flex: 1,
        minHeight: 0,
        position: "relative",
        overflow: "hidden",
      }}
    >
      <canvas
        ref={canvas}
        // Absolute, so the canvas never holds its box open: the side panels always fit in the window.
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: size.w,
          height: size.h,
          display: "block",
          cursor: cursorStyle,
        }}
        onMouseDown={onDown}
        onMouseMove={onMoveMouse}
        onMouseUp={(e) => {
          // A test line dragged out ends on release; after a click only, the next click ends it.
          if (tool === "test" && e.button === 0 && draft.length > 0) {
            const p = mouseCm(e);
            if (Math.hypot(p[0] - draft[0][0], p[1] - draft[0][1]) * view.scale > 5 || cleared.current) setDraft([]);
            cleared.current = false;
          }
          endDrag(mouseCm(e));
        }}
        onDoubleClick={(e) => {
          // In a space: zoom to it. Beside them: everything again.
          if (!spaces?.onPick || tool !== "select") return;
          const p = mouseCm(e);
          if (onSelect && hit(p)) return;
          const sp = spaceAt(p);
          if (sp) showBox(spaceBounds(sp));
          else if (spaces.list.length > 0) setFitLocal((n) => n + 1);
        }}
        onMouseLeave={() => {
          endDrag(null);
          setCursor(null);
        }}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      {look === "show" && !layerEdit && spaces?.onPick && spaces.list.length > 1 && (
        <div className="hud">Click a space to select it, or beside them for all · double-click zooms to it</div>
      )}
      {(look !== "show" || layerEdit) && (
        <div className="hud">
          {cursor ? `${cursor[0].toFixed(0)}, ${cursor[1].toFixed(0)} cm · ` : ""}
          {hint}
        </div>
      )}
      {project.north !== undefined && project.north !== 0 && (
        <div className="map-compass" title={`North is ${project.north}° clockwise from up (set in Mapping › Floor plan)`}>
          <svg viewBox="-12 -12 24 24" width={24} height={24}>
            <g transform={`rotate(${project.north})`}>
              <path d="M0 -10 L4 3 L0 1 L-4 3 Z" fill="#f5b041" />
            </g>
          </svg>
        </div>
      )}
      {nowPlaying && <NowPlayingLine low={nowPlaying === "low"} />}
      <div className="zoom">
        {contentScene !== undefined && (
          <button
            className={showContent ? "on" : ""}
            onClick={() => setShowContent(!showContent)}
            title={`Content: show the generated picture under the LEDs (${showContent ? "on" : "off"}).`}
          >
            <Icon name="eye" size={15} />
          </button>
        )}
        <button onClick={() => zoomBy(1 / 1.3)} title="Zoom out">
          −
        </button>
        <button onClick={() => zoomBy(1.3)} title="Zoom in">
          +
        </button>
        <button onClick={() => setFitLocal((n) => n + 1)} title="Fit to view (F in Mapping)">
          <Icon name="fit" size={15} />
        </button>
      </div>
      {help && (
        <button className={`canvas-help-btn ${helpOpen ? "on" : ""}`} onClick={toggleHelp} title={helpOpen ? "Hide the help" : "Help for this page"}>
          <Icon name="help" size={17} />
        </button>
      )}
      {help && helpOpen && (
        <div className="canvas-help">
          <div className="row" style={{ marginBottom: 6 }}>
            <h3 className="grow" style={{ margin: 0 }}>
              {help.title}
            </h3>
            <button className="icon-btn" onClick={toggleHelp} title="Hide the help (the ? button brings it back)">
              <Icon name="close" />
            </button>
          </div>
          {help.content}
        </div>
      )}
    </div>
  );
}

function line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
  ctx.beginPath();
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  ctx.stroke();
}

/** Degrees turned around `c` from `a` to `b`, whole degrees; 15° steps with Shift. */
function angleDelta(c: Pt, a: Pt, b: Pt, coarse: boolean): number {
  const d = ((Math.atan2(b[1] - c[1], b[0] - c[0]) - Math.atan2(a[1] - c[1], a[0] - c[0])) * 180) / Math.PI;
  return coarse ? Math.round(d / 15) * 15 : Math.round(d);
}

function poly(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(...p) : ctx.lineTo(...p)));
  ctx.closePath();
  ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = "#f5b041") {
  ctx.font = "12px system-ui";
  const w = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(14,15,17,0.85)";
  ctx.fillRect(x - 4, y - 13, w + 8, 18);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export type { Fixture };
