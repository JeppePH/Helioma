import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "../icons";
import { FloorplanPanel, usePlans, WalkBar, walkOrder } from "./Plan";
import { api, usePoll } from "../api";
import {
  addFixture,
  addNode,
  duplicateFixture,
  firstFreeOutput,
  moveFixture,
  nextStartPixel,
  nodesByName,
  outputCapacity,
  outputUniverses,
  polylineLength,
  removeFixture,
  removeNode,
  repackOutput,
  reverseFixture,
  stripsOn,
  updateFixture,
  updateNode,
  updatePatch,
  updateShape,
} from "../edit";
import { bounds, replaceFixture, rotateFixture, setStripLength } from "../transform";
import type { DiscoveredNode, Fixture, Health, NetInterface, Node, Project, ProjectSpace, Scene, Shape } from "../types";
import { BalanceInput, ColorOrderSelect, CornerSelect, Dot, NumberInput, Slider } from "../ui";
import { ArrayDialog, AutoPatchDialog, FilesDialog, MultiInspector, NO_ZONE, PatchView, RowsDialog, ZonesPanel, ZoneSelect, type Dialog } from "./BulkPanels";
import { arrayCopies, moveMany, removeMany, reverseMany, setZone, updateZone, zoneFrom, zonesOf } from "./layout";
import { underLine, type TestLine } from "./testLine";
import { pixelPositions } from "../geometry";
import { MapCanvas, type NewFixture, type Tool, type ToolOptions } from "./MapCanvas";
import { addSpace, boxFrom, fixturesIn, homeZone, moveSpace, removeSpace, spaceBounds, spaceById, spacesOf, updateSpace, zoneSpace, zonesIn } from "../spaces";
import { cardFor, NetworkPanel } from "./NetworkPanel";
import { NodeSpeedSection } from "./NodeSpeed";

interface Props {
  draft: Project;
  setDraft: (p: Project | ((p: Project) => Project), mergeKey?: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  pending: Set<string>;
  health: Health | null;
  /** The scene the lights show, for the content picture under the LEDs. */
  contentScene?: Scene;
  onError: (e: string | null) => void;
  /** The selected space (building or floor); null: none, so all of them. */
  space: string | null;
  setSpace: (id: string | null) => void;
}

/** What the toolbar's Spaces, Zones and Floor plan buttons open in the right-hand panel, one at a time. */
type Panel = "spaces" | "zones" | "plan";

type Target = { node: string; output: number };

/** How long clicking an output in Wiring lights it on the real LEDs. */
const LIT_OUTPUT_SECONDS = 10;

// Identify requests go out one after another, so a "stop" from one panel can't overtake the
// "light this" from the next. Each replaces the one before, so while one is on its way only the
// latest waits (dragging the test line makes many).
let identifyNext: Record<string, unknown> | null = null;
let identifyBusy = false;
function identify(body: Record<string, unknown>) {
  identifyNext = body;
  if (!identifyBusy) void sendIdentify();
}
async function sendIdentify() {
  identifyBusy = true;
  while (identifyNext) {
    const next = identifyNext;
    identifyNext = null;
    await api.post("/api/identify", next).catch(() => undefined);
  }
  identifyBusy = false;
}

type Selection = { kind: "fixture"; id: string } | { kind: "node"; id: string } | null;

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function MapWorkspace({ draft, setDraft, undo, redo, canUndo, canRedo, pending, health, onError, contentScene, space, setSpace }: Props) {
  const [selIds, setSelIds] = useState<string[]>([]);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [fit, setFit] = useState(0);
  const [panel, setPanel] = useState<Panel | null>(null);
  const spaces = spacesOf(draft);
  // A single space needs no selecting: the panels show it.
  const curSpace = spaces.length === 1 ? spaces[0] : spaceById(draft, space);
  // The floor plan being edited: the space's own, or the one under everything. A home that had its
  // plan before its first space keeps editing that one.
  const [sharedPlan, setSharedPlan] = useState<boolean | null>(null);
  useEffect(() => setSharedPlan(null), [space]);
  const planSpace = (sharedPlan ?? (spaces.length === 1 && !!draft.floorplan && !curSpace?.floorplan)) ? null : curSpace;
  const [view, setView] = useState<"map" | "patch">(() => (localStorage.getItem("mapView") === "patch" ? "patch" : "map"));
  useEffect(() => localStorage.setItem("mapView", view), [view]);
  // The left side is the wiring only: the network and what answers on it, then the project's nodes.
  const [leftTab, setLeftTab] = useState<"network" | "nodes">(() => {
    const t = localStorage.getItem("mapWiringTab");
    return t === "network" || t === "nodes" ? t : draft.nodes.length === 0 ? "network" : "nodes";
  });
  const [planVersion, setPlanVersion] = useState(() => Date.now());
  const plans = usePlans(draft, planVersion);
  const [measured, setMeasured] = useState<{ a: [number, number]; b: [number, number] } | null>(null);
  // Walk the strips: the fixture ids in order and where we are.
  const [walk, setWalk] = useState<{ ids: string[]; i: number } | null>(null);
  const walkId = walk ? walk.ids[walk.i] : null;
  const walkFixture = walkId ? (draft.fixtures.find((f) => f.id === walkId) ?? null) : null;
  useEffect(() => localStorage.setItem("mapWiringTab", leftTab), [leftTab]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [hiddenZones, setHiddenZones] = useStoredSet("hiddenZones");
  const [lockedZones, setLockedZones] = useStoredSet("lockedZones");
  const [identifyOnSelect, setIdentifyOnSelect] = useState(() => localStorage.getItem("identifyOnSelect") !== "0");
  const [opts, setOpts] = useState<ToolOptions>(() => {
    try {
      return JSON.parse(localStorage.getItem("toolOptions") ?? "") as ToolOptions;
    } catch {
      return {
        ledsPerM: 120,
        matrix: {
          cols: 16,
          rows: 16,
          pitch: 1,
          serpentine: true,
          vertical: false,
        },
        ring: { pixels: 24, diameter: 6.6 },
      };
    }
  });
  useEffect(() => localStorage.setItem("toolOptions", JSON.stringify(opts)), [opts]);
  useEffect(() => localStorage.setItem("identifyOnSelect", identifyOnSelect ? "1" : "0"), [identifyOnSelect]);
  const found = usePoll<DiscoveredNode[]>("/api/discovery", 2000);

  // Zones: colour per fixture, and which fixtures are hidden or locked on the map.
  const { colors, hidden, locked } = useMemo(() => {
    const zc = new Map(zonesOf(draft).map((z) => [z.id, z.color]));
    const colors = new Map<string, string>();
    const hidden = new Set<string>();
    const locked = new Set<string>();
    for (const f of draft.fixtures) {
      const z = f.zone ?? NO_ZONE;
      const c = f.zone ? zc.get(f.zone) : undefined;
      if (c) colors.set(f.id, c);
      if (hiddenZones.has(z)) hidden.add(f.id);
      if (lockedZones.has(z)) locked.add(f.id);
    }
    return { colors, hidden, locked };
  }, [draft.fixtures, draft.zones, hiddenZones, lockedZones]);

  // Drop ids of fixtures that are gone (undo, delete, import).
  const live = useMemo(() => {
    const ids = new Set(draft.fixtures.map((f) => f.id));
    return selIds.filter((id) => ids.has(id));
  }, [selIds, draft.fixtures]);
  const selectFixtures = (ids: string[]) => {
    setSelIds(ids);
    setSelNode(null);
    // Picking something shows its settings on the right. The zones stay, to put the picked strips in one.
    if (ids.length > 0) setPanel((p) => (p === "zones" ? p : null));
  };
  const selectNode = (id: string) => {
    setSelNode(id);
    setSelIds([]);
    setPanel(null);
  };
  const openPanel = (p: Panel) => {
    // Zones work on the picked strips; the other two take the place of their settings.
    if (p === "zones") setSelNode(null);
    else {
      selectFixtures([]);
      setView("map");
    }
    setPanel(p);
  };
  const togglePanel = (p: Panel) => (panel === p ? setPanel(null) : openPanel(p));
  const drawSpace = () => {
    openPanel("spaces");
    setTool("space");
  };

  // Draw onto the picked output, or the first one with room.
  const active = target && draft.nodes.some((n) => n.id === target.node) ? target : firstFreeOutput(draft);
  const activeNode = draft.nodes.find((n) => n.id === active?.node);
  const capacityLeft = active && activeNode ? outputCapacity(activeNode) - nextStartPixel(draft, active.node, active.output) : undefined;
  const selectedFixture = live.length === 1 ? (draft.fixtures.find((f) => f.id === live[0]) ?? null) : null;
  const selectedMany = live.length > 1 ? draft.fixtures.filter((f) => live.includes(f.id)) : [];
  const selectedNode = selNode ? (draft.nodes.find((n) => n.id === selNode) ?? null) : null;
  const sel: Selection = selectedNode ? { kind: "node", id: selectedNode.id } : selectedFixture ? { kind: "fixture", id: selectedFixture.id } : null;

  // Light the selected fixtures on the real LEDs.
  // Not during the line test: there the line shows where a picked strip is.
  const identifyKey = tool === "test" ? "" : live.filter((id) => !pending.has(id)).join(",");
  useEffect(() => {
    if (!identifyOnSelect || !identifyKey) return;
    // Stays lit until another strip is picked or Identify is turned off: renewed before the engine's 10-minute limit.
    const send = () => identify({ fixtures: identifyKey.split(","), seconds: 600 });
    send();
    const t = window.setInterval(send, 300_000);
    return () => {
      window.clearInterval(t);
      identify({ fixture: null });
    };
  }, [identifyKey, identifyOnSelect]);

  // Clicking an output in Wiring lights all of it for a few seconds, strips drawn or not, so
  // people see where it hangs before they draw it.
  const [litOut, setLitOut] = useState<(Target & { at: number }) | null>(null);
  const lightsPicked = useRef(false);
  lightsPicked.current = identifyOnSelect && identifyKey !== "";
  useEffect(() => {
    if (identifyKey) setLitOut(null);
  }, [identifyKey]);
  useEffect(() => {
    if (!litOut || !identifyOnSelect) return;
    identify({ node: litOut.node, output: litOut.output, seconds: LIT_OUTPUT_SECONDS });
    const t = window.setTimeout(() => setLitOut(null), LIT_OUTPUT_SECONDS * 1000);
    return () => {
      window.clearTimeout(t);
      // Picking a strip takes over identify by itself; otherwise turn the output off.
      if (!lightsPicked.current) identify({ fixture: null });
    };
  }, [litOut, identifyOnSelect]);

  // The test line: the LEDs under it light on the real strips, to compare with the room.
  const [testAt, setTestAt] = useState<Pick<TestLine, "a" | "b"> | null>(null);
  const [testWidth, setTestWidth] = useState(() => Number(localStorage.getItem("testLineWidth")) || 5);
  const [testOthersOff, setTestOthersOff] = useState(() => localStorage.getItem("testLineOthersOff") !== "0");
  useEffect(() => localStorage.setItem("testLineWidth", String(testWidth)), [testWidth]);
  useEffect(() => localStorage.setItem("testLineOthersOff", testOthersOff ? "1" : "0"), [testOthersOff]);
  const testing = tool === "test";
  const testLine = useMemo(() => (testing && testAt ? { ...testAt, width: testWidth } : null), [testing, testAt, testWidth]);
  const allPixels = useMemo(() => (testing ? draft.fixtures.map((f) => ({ px: pixelPositions(f) })) : []), [testing, draft.fixtures]);
  const testHits = useMemo(() => testLine && underLine(testLine, allPixels), [testLine, allPixels]);
  /** Back to what was playing: a strip moved during the test is dropped too, so it doesn't light up instead. */
  const endTest = () => {
    selectFixtures([]);
    setTool("select");
  };
  const startTest = () => {
    selectFixtures([]);
    setLitOut(null);
    setWalk(null);
    setTestAt(null);
    setView("map");
    setTool("test");
  };
  useEffect(() => {
    if (!testLine) return;
    // Renewed while it is up, so the lights come back by themselves if the window goes away.
    const send = () => identify({ line: { from: testLine.a, to: testLine.b, width: testLine.width, others_off: testOthersOff }, seconds: 90 });
    send();
    const t = window.setInterval(send, 30_000);
    return () => window.clearInterval(t);
  }, [testLine, testOthersOff]);
  const testLit = testLine !== null;
  useEffect(() => {
    if (!testLit) return;
    // Always: a picked strip that lights up instead asks for it after this.
    return () => identify({ fixture: null });
  }, [testLit]);

  // While walking, light the current strip (for 2 minutes, or until the next one).
  useEffect(() => {
    if (!walkId) return;
    if (pending.has(walkId)) return;
    identify({ fixtures: [walkId], seconds: 120 });
    return () => identify({ fixture: null });
  }, [walkId, pending]);
  useEffect(() => {
    if (walk && tool !== "strip") setWalk(null);
  }, [tool]);
  useEffect(() => {
    // Closing a panel ends the tool started from it.
    return () => {
      if (panel === "plan") setMeasured(null);
      setTool((t) => ((panel === "plan" && t === "measure") || (panel === "spaces" && t === "space") ? "select" : t));
    };
  }, [panel]);

  const create = (f: NewFixture) => {
    if (walk && walkFixture) {
      // Walking: the drawn line becomes this strip's shape; its LED count and patch stay.
      setDraft((p) => ({
        ...p,
        fixtures: p.fixtures.map((x) => (x.id === walkFixture.id ? { ...x, points: f.points, shape: { kind: "polyline" } } : x)),
      }));
      if (walk.i + 1 < walk.ids.length) setWalk({ ...walk, i: walk.i + 1 });
      else {
        setWalk(null);
        setTool("select");
        selectFixtures(walk.ids);
      }
      return;
    }
    if (!active) {
      onError("Add a node first: Network in the left panel lists the nodes found on the network.");
      return;
    }
    const r = addFixture(draft, {
      ...f,
      node: active.node,
      output: active.output,
    });
    setDraft(r.project);
    selectFixtures([r.id]);
    setPanel(null);
    // One shape per pick: back to Select with the new fixture selected, to set its pixels and length.
    setTool("select");
  };

  const duplicateSelection = () => {
    if (live.length === 0) return;
    const b = bounds(draft.fixtures.filter((f) => live.includes(f.id)));
    const dy = b ? Math.max(10, Math.ceil((b[3] - b[1] + 10) / 5) * 5) : 20;
    const r = arrayCopies(draft, live, 1, 0, dy);
    setDraft(r.project);
    selectFixtures(r.ids);
  };

  // A new zone takes the selected strips, or starts empty.
  const [namingZone, setNamingZone] = useState<string | null>(null);
  const newZone = () => {
    const r = zoneFrom(draft, live, curSpace?.id ?? null);
    setDraft(r.project);
    // Its name is ready to type over.
    setNamingZone(r.id);
  };
  // The zone whose area is drawn on the canvas; its box has the handles, and strips stay put.
  const [areaZone, setAreaZone] = useState<string | null>(null);
  const areaZones = zonesOf(draft).filter((z) => z.area && !hiddenZones.has(z.id));
  const editingArea = view === "map" && panel === "zones" && tool === "select" && areaZones.some((z) => z.id === areaZone);
  /** The box a zone's area is made in and snaps to: its space's, or without spaces the stage. */
  const frameOf = (id: string | null): [number, number, number, number] => {
    const z = zonesOf(draft).find((x) => x.id === id);
    const s = spaceById(draft, z && zoneSpace(draft, z)) ?? curSpace ?? spaces[0];
    return s ? spaceBounds(s) : [0, 0, draft.stage.width, draft.stage.height];
  };
  const showView = (v: "map" | "patch") => {
    setView(v);
    // Spaces, the floor plan and the test line are on the map.
    if (v === "patch") {
      setPanel((p) => (p === "zones" ? p : null));
      setTool((t) => (t === "test" ? "select" : t));
    }
  };

  // For the Network tab's label: nodes that answer but aren't added, or are set up differently.
  const newNodes = (found.data ?? []).filter((d) => !d.project_node || !draft.nodes.some((n) => n.id === d.project_node)).length;
  const mismatched = (found.data ?? []).some((d) => d.project_node && d.universes_match === false);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (dialog) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (mod && e.key.toLowerCase() === "d" && live.length > 0) {
        e.preventDefault();
        duplicateSelection();
      } else if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectFixtures(draft.fixtures.filter((f) => !hidden.has(f.id) && !locked.has(f.id)).map((f) => f.id));
      } else if (mod) {
        return;
      } else if (e.key === "Delete" || (e.key === "Backspace" && tool === "select")) {
        if (live.length > 0) {
          setDraft((p) => removeMany(p, live));
          selectFixtures([]);
        }
      } else if (e.key.startsWith("Arrow") && live.length > 0) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const [dx, dy] = {
          ArrowLeft: [-d, 0],
          ArrowRight: [d, 0],
          ArrowUp: [0, -d],
          ArrowDown: [0, d],
        }[e.key] ?? [0, 0];
        const movable = live.filter((id) => !locked.has(id));
        setDraft((p) => moveMany(p, movable, dx, dy), `nudge-${movable.join(",")}`);
      } else if (e.key === "v") setTool("select");
      else if (e.key === "s") setTool("strip");
      else if (e.key === "m") setTool("matrix");
      else if (e.key === "c") setTool("ring");
      else if (e.key === "t") startTest();
      else if (e.key === "b") togglePanel("spaces");
      else if (e.key === "z") togglePanel("zones");
      else if (e.key === "p") showView(view === "map" ? "patch" : "map");
      else if (e.key === "f") setFit((n) => n + 1);
      else if (e.key === "r" && live.length > 0) setDraft((p) => reverseMany(p, live));
      else if (e.key === "Escape") {
        if (editingArea) setAreaZone(null);
        else if (testing) endTest();
        else if (tool !== "select") setTool("select");
        else if (live.length > 0 || selNode) selectFixtures([]);
        else if (space !== null) setSpace(null);
        else setPanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="workspace">
      <aside className="side">
        <div className="seg-choice side-tabs">
          <button
            className={leftTab === "network" ? "on" : ""}
            onClick={() => setLeftTab("network")}
            title="The network card, and the nodes found on it"
          >
            Network
            {newNodes > 0 ? <span className="new-tag">{newNodes} new</span> : mismatched && <span className="warn">!</span>}
          </button>
          <button
            className={leftTab === "nodes" ? "on" : ""}
            onClick={() => setLeftTab("nodes")}
            title="The project's nodes, and the strips wired to each output"
          >
            Nodes ({draft.nodes.length})
          </button>
        </div>
        {leftTab === "network" ? (
          <NetworkPanel
            draft={draft}
            found={found.data ?? []}
            onAdd={(n) => setDraft((p) => addNode(p, n))}
            onSelectNode={selectNode}
            onScanned={found.reload}
            onError={onError}
          />
        ) : (
          <NodesTree
            draft={draft}
            setDraft={setDraft}
            active={active}
            onActive={(t) => {
              setTarget(t);
              selectFixtures([]);
              setTool((x) => (x === "test" ? "select" : x));
              if (identifyOnSelect) setLitOut({ ...t, at: Date.now() });
            }}
            lit={identifyOnSelect ? litOut : null}
            sel={sel}
            selIds={live}
            onSel={(s, additive) => {
              if (s?.kind === "node") selectNode(s.id);
              else if (s?.kind === "fixture") selectFixtures(additive ? (live.includes(s.id) ? live.filter((x) => x !== s.id) : [...live, s.id]) : [s.id]);
              else selectFixtures([]);
            }}
            health={health}
          />
        )}
      </aside>

      <div className="center map-center">
        <div className="toolbar">
          <div className="seg-choice">
            <button className={view === "map" ? "on" : ""} onClick={() => showView("map")} title="Map (P switches)">
              <Icon name="map" size={15} />
            </button>
            <button className={view === "patch" ? "on" : ""} onClick={() => showView("patch")} title="Patch: every output and its pixel ranges (P switches)">
              <Icon name="patch" size={15} />
            </button>
          </div>
          <span className="sep" />
          {view === "map" && (
            <>
              <ToolButton tool="select" cur={tool} set={setTool} label="Select" k="V" icon="select" />
              <ToolButton tool="strip" cur={tool} set={setTool} label="Strip" k="S" icon="strip" />
              <ToolButton tool="matrix" cur={tool} set={setTool} label="Matrix" k="M" icon="grid" />
              <ToolButton tool="ring" cur={tool} set={setTool} label="Circle" k="C" icon="circle" />
            </>
          )}
          <button className="ghost" onClick={() => setDialog({ kind: "rows" })} title="Add many strips at once, patched for you">
            <Icon name="rows" size={15} />
            <span className="lbl-draw">Strips…</span>
          </button>
          <span className="sep" />
          {/* The building or floor, its zones, and the picture under it: each opens on the right. */}
          <PanelButton panel="spaces" cur={panel} toggle={togglePanel} label="Spaces" icon="building" title="Spaces (B): the buildings or floors, each a box on the map" />
          <PanelButton panel="zones" cur={panel} toggle={togglePanel} label="Zones" icon="zone" title="Zones (Z): lights of their own over the scene. Select strips to put them in one" />
          <PanelButton panel="plan" cur={panel} toggle={togglePanel} label="Floor plan" icon="image" title="Floor plan: a picture of the room under the map, with its real scale" />
          {view === "map" && (
            <>
              <span className="sep" />
              <button
                className={`icon-btn ${walk ? "on" : ""}`}
                disabled={draft.fixtures.length === 0}
                onClick={() => {
                  if (walk) setWalk(null);
                  else {
                    const ids = walkOrder(draft);
                    setWalk({ ids, i: 0 });
                    setTool("strip");
                  }
                }}
                title="Walk the strips: light each strip in turn on the real LEDs and draw where it is"
              >
                <Icon name="walk" />
              </button>
              <button
                className={`icon-btn ${testing ? "on" : ""}`}
                aria-pressed={testing}
                disabled={draft.fixtures.length === 0}
                onClick={() => (testing ? endTest() : startTest())}
                title="Test line (T): draw a line on the map and the LEDs under it light on the real strips, to check that they hang where they are drawn"
              >
                <Icon name="testline" />
              </button>
            </>
          )}
          <span className="sep" />
          <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
            <Icon name="undo" />
          </button>
          <button className="icon-btn" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Y)">
            <Icon name="redo" />
          </button>
          <button className="icon-btn" onClick={() => setDialog({ kind: "files" })} title="Export or import the layout as JSON or CSV">
            <Icon name="file" />
          </button>
          <button
            className={`icon-btn ${identifyOnSelect ? "on" : ""}`}
            onClick={() => setIdentifyOnSelect(!identifyOnSelect)}
            title={`Identify: light the selected fixtures white on the real LEDs while the rest keeps playing (${identifyOnSelect ? "on" : "off"})`}
          >
            <Icon name="identify" />
          </button>
        </div>
        {view === "patch" ? (
          <PatchView
            draft={draft}
            setDraft={setDraft}
            selIds={live}
            onSelect={selectFixtures}
            onShow={(ids) => {
              selectFixtures(ids);
              setView("map");
            }}
          />
        ) : (
          <>
            <MapCanvas
              project={draft}
              selected={live}
              onSelect={editingArea ? undefined : selectFixtures}
              onMove={(ids, dx, dy, key) => setDraft((p) => moveMany(p, ids, dx, dy), key)}
              hidden={hidden}
              locked={locked}
              colors={colors}
              tool={tool}
              options={{ ...opts, stripPixels: capacityLeft !== undefined && capacityLeft > 0 ? capacityLeft : undefined }}
              onCreate={create}
              onToolDone={() => (testing ? endTest() : setTool("select"))}
              fitSignal={fit}
              pending={pending}
              capacityLeft={capacityLeft}
              onReplace={(f, key) => setDraft((p) => replaceFixture(p, f), key)}
              zoneAreas={areaZones}
              layerEdit={
                editingArea
                  ? {
                      layers: areaZones,
                      selected: areaZone,
                      onSelect: setAreaZone,
                      onArea: (id, area, key) => setDraft((p) => homeZone(updateZone(p, id, { area: { ...zonesOf(p).find((z) => z.id === id)?.area, ...area } }), id), key),
                      frame: frameOf(areaZone),
                    }
                  : undefined
              }
              contentScene={contentScene}
              nowPlaying="low"
              floorplan={plans.underlays}
              help={{ title: "Mapping", storageKey: "showMapHelp", defaultOpen: true, content: <Help draft={draft} /> }}
              spaces={{
                list: spacesOf(draft),
                current: space,
                onPick: (id, on) => {
                  setSpace(id);
                  if (on === "name") openPanel("spaces");
                },
                onMove: (id, dx, dy, key) => setDraft((p) => moveSpace(p, id, dx, dy), key),
                onDraw: (a, b) => {
                  const n = spacesOf(draft).length;
                  const r = addSpace(draft, boxFrom(a, b), n === 0 ? "Ground floor" : undefined);
                  setDraft(r.project);
                  setSpace(r.id);
                  setTool("select");
                  openPanel("spaces");
                },
              }}
              testLine={testLine}
              onTestLine={(a, b) => setTestAt({ a, b })}
              onMeasure={(a, b) => {
                setMeasured({ a, b });
                setTool("select");
              }}
            />
            {walk && walkFixture && (
              <WalkBar
                fixture={walkFixture}
                index={walk.i}
                count={walk.ids.length}
                zoneName={zonesOf(draft).find((z) => z.id === walkFixture.zone)?.name}
                nodeName={draft.nodes.find((n) => n.id === walkFixture.patch.node)?.name}
                onBack={() => setWalk({ ...walk, i: Math.max(0, walk.i - 1) })}
                onSkip={() => (walk.i + 1 < walk.ids.length ? setWalk({ ...walk, i: walk.i + 1 }) : setWalk(null))}
                onDone={() => setWalk(null)}
              />
            )}
            {testing && (
              <div className="banner walk test-line">
                <b>Test line</b>
                <span className="small">
                  {!testLine || !testHits
                    ? "Draw a line across the strips. The LEDs under it light white on the real strips."
                    : testHits.leds === 0
                      ? "No LEDs under the line."
                      : `${testHits.leds} LED${testHits.leds === 1 ? "" : "s"} on ${testHits.strips} strip${testHits.strips === 1 ? "" : "s"} lit. Is one out of line in the room? Drag that strip on the map until it fits.`}
                </span>
                <span className="grow" />
                <label className="row small" style={{ gap: 6 }}>
                  Width <NumberInput value={testWidth} min={1} max={500} width={52} onChange={setTestWidth} /> cm
                </label>
                <label className="row small" style={{ gap: 4 }} title="Everything not under the line goes dark while you test. Off: the scene keeps playing">
                  <input type="checkbox" checked={testOthersOff} onChange={(e) => setTestOthersOff(e.target.checked)} /> Other lights off
                </label>
                <button className="small primary" onClick={endTest}>
                  Done
                </button>
              </div>
            )}
            {activeNode && active && tool !== "select" && !testing && (
              <div className="hud" style={{ bottom: 40 }}>
                New fixtures go to{" "}
                <b style={{ color: "var(--accent)" }}>
                  {activeNode.name} · Out {active.output}
                </b>
                , starting at pixel {nextStartPixel(draft, active.node, active.output)} (universe {outputUniverses(activeNode, active.output).join(", ")})
              </div>
            )}
          </>
        )}
      </div>

      {(panel || selectedMany.length > 1 || selectedFixture || selectedNode) && (
        <aside className="side right">
          {panel === "plan" ? (
            <FloorplanPanel
              key={planSpace?.id ?? ""}
              draft={draft}
              setDraft={setDraft}
              space={planSpace}
              onSpace={curSpace ? (own) => setSharedPlan(!own) : undefined}
              img={plans.images.get(planSpace?.id ?? "") ?? null}
              onUploaded={() => setPlanVersion(Date.now())}
              measuring={tool === "measure"}
              setMeasuring={(on) => setTool(on ? "measure" : "select")}
              measured={measured}
              onClose={() => setPanel(null)}
              onError={onError}
              onFit={() => window.setTimeout(() => setFit((n) => n + 1), 50)}
            />
          ) : panel === "spaces" ? (
            <SpacesPanel
              draft={draft}
              setDraft={setDraft}
              space={curSpace}
              onPick={setSpace}
              drawing={tool === "space"}
              onDraw={() => (tool === "space" ? setTool("select") : drawSpace())}
              onClose={() => setPanel(null)}
            />
          ) : panel === "zones" ? (
            <ZonesPanel
              draft={draft}
              setDraft={setDraft}
              naming={namingZone}
              onNamed={() => setNamingZone(null)}
              onNew={newZone}
              onClose={() => setPanel(null)}
              editing={editingArea ? areaZone : null}
              onEditArea={(id) => {
                setAreaZone(id);
                if (id) {
                  selectFixtures([]);
                  setTool("select");
                  setView("map");
                }
              }}
              frameOf={frameOf}
              selIds={live}
              onSelect={selectFixtures}
              hidden={hiddenZones}
              locked={lockedZones}
              toggleHidden={(z) => setHiddenZones((s) => toggle(s, z))}
              toggleLocked={(z) => setLockedZones((s) => toggle(s, z))}
            />
          ) : selectedMany.length > 1 ? (
            <MultiInspector fs={selectedMany} draft={draft} setDraft={setDraft} onSelect={selectFixtures} openDialog={setDialog} />
          ) : selectedFixture ? (
            <FixtureInspector
              key={selectedFixture.id}
              f={selectedFixture}
              draft={draft}
              setDraft={setDraft}
              pending={pending.has(selectedFixture.id)}
              onClose={() => selectFixtures([])}
              onSelect={(id) => selectFixtures([id])}
              openDialog={setDialog}
            />
          ) : selectedNode ? (
            <NodeInspector
              key={selectedNode.id}
              node={selectedNode}
              draft={draft}
              setDraft={setDraft}
              found={found.data?.find((d) => d.ip === selectedNode.ip) ?? null}
              health={health?.nodes.find((h) => h.id === selectedNode.id) ?? null}
              onRemoved={() => setSelNode(null)}
              onRefresh={found.reload}
              onError={onError}
            />
          ) : null}
        </aside>
      )}
      {dialog?.kind === "rows" && <RowsDialog draft={draft} setDraft={setDraft} onDone={selectFixtures} onClose={() => setDialog(null)} />}
      {dialog?.kind === "autopatch" && <AutoPatchDialog draft={draft} setDraft={setDraft} ids={dialog.ids} onClose={() => setDialog(null)} />}
      {dialog?.kind === "array" && <ArrayDialog draft={draft} setDraft={setDraft} ids={dialog.ids} onDone={selectFixtures} onClose={() => setDialog(null)} />}
      {dialog?.kind === "files" && <FilesDialog draft={draft} setDraft={setDraft} onClose={() => setDialog(null)} />}
    </div>
  );
}

function toggle(s: Set<string>, k: string): Set<string> {
  const n = new Set(s);
  if (n.has(k)) n.delete(k);
  else n.add(k);
  return n;
}

/** A set of strings kept in localStorage (view state, not part of the project). */
function useStoredSet(key: string): [Set<string>, (f: (s: Set<string>) => Set<string>) => void] {
  const [s, setS] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const update = (f: (s: Set<string>) => Set<string>) =>
    setS((cur) => {
      const next = f(cur);
      localStorage.setItem(key, JSON.stringify([...next]));
      return next;
    });
  return [s, update];
}

function ToolButton({
  tool,
  cur,
  set,
  label,
  k,
  icon,
}: {
  tool: Tool;
  cur: Tool;
  set: (t: Tool) => void;
  label: string;
  k: string;
  icon: IconName;
}) {
  return (
    <button className={cur === tool ? "on" : "ghost"} onClick={() => set(tool)} title={`${label} (${k})`}>
      <Icon name={icon} size={15} />
      <span className="lbl-draw">{label}</span>
    </button>
  );
}

/** Opens and closes one of the right-hand panels. */
function PanelButton({
  panel,
  cur,
  toggle,
  label,
  icon,
  title,
}: {
  panel: Panel;
  cur: Panel | null;
  toggle: (p: Panel) => void;
  label: string;
  icon: IconName;
  title: string;
}) {
  return (
    <button className={cur === panel ? "on" : "ghost"} aria-pressed={cur === panel} onClick={() => toggle(panel)} title={title}>
      <Icon name={icon} size={15} />
      <span className="lbl-place">{label}</span>
    </button>
  );
}

function NodesTree({
  draft,
  setDraft,
  active,
  onActive,
  lit,
  sel,
  selIds,
  onSel,
  health,
}: {
  draft: Project;
  setDraft: Props["setDraft"];
  active: Target | null;
  onActive: (t: Target) => void;
  /** The output lit on the real LEDs right now, if any. */
  lit: Target | null;
  sel: Selection;
  selIds: string[];
  onSel: (s: Selection, additive?: boolean) => void;
  health: Health | null;
}) {
  const [adding, setAdding] = useState(false);
  const [showEmpty, setShowEmpty] = useState<Record<string, boolean>>({});
  const [folded, setFolded] = useStoredSet("foldedNodes");
  const zoneColor = new Map(zonesOf(draft).map((z) => [z.id, z.color]));
  const nodeOf = (fid: string) => draft.fixtures.find((f) => f.id === fid)?.patch.node;

  // Selecting a strip on the canvas unfolds its node so it shows here. Only on a new selection,
  // so a node can still be folded while one of its strips stays selected.
  const selKey = selIds.join(",");
  useEffect(() => {
    const nodes = new Set(selIds.map(nodeOf));
    setFolded((s) => ([...s].some((id) => nodes.has(id)) ? new Set([...s].filter((id) => !nodes.has(id))) : s));
  }, [selKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div className="section">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 className="grow" style={{ margin: 0 }}>
            Nodes ({draft.nodes.length})
          </h3>
          {draft.nodes.length > 1 && (
            <button
              className="ghost small"
              onClick={() => setFolded(() => (folded.size === draft.nodes.length ? new Set() : new Set(draft.nodes.map((n) => n.id))))}
              title="Fold or unfold every node"
            >
              {folded.size === draft.nodes.length ? "Unfold all" : "Fold all"}
            </button>
          )}
          <button onClick={() => setAdding(!adding)} title="Add a node that does not answer ArtPoll, by its IP">
            {adding ? "Close" : "+ Node by IP"}
          </button>
        </div>
        {adding && (
          <AddNode
            draft={draft}
            onAdd={(n) => {
              setDraft((p) => addNode(p, n));
              setAdding(false);
            }}
          />
        )}
        {draft.nodes.length === 0 && !adding && <div className="small muted">Add the nodes found in the Network tab, or by IP.</div>}
      </div>
      {nodesByName(draft.nodes).map((n) => {
        const h = health?.nodes.find((x) => x.id === n.id);
        const outs = Array.from({ length: 8 }, (_, i) => i + 1);
        const anyEmptyHidden = outs.some((o) => stripsOn(draft, n.id, o).length === 0);
        const strips = draft.fixtures.filter((f) => f.patch.node === n.id);
        const px = strips.reduce((a, f) => a + f.pixel_count, 0);
        const isFolded = folded.has(n.id);
        return (
          <div key={n.id} style={{ padding: "6px 4px" }}>
            <div className={`tree-node ${sel?.kind === "node" && sel.id === n.id ? "sel" : ""}`} onClick={() => onSel({ kind: "node", id: n.id })}>
              <button
                className="ghost fold-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setFolded((s) => toggle(s, n.id));
                }}
                title={isFolded ? "Show this node's outputs and strips" : "Fold this node to one line"}
              >
                <Icon name="chevron" size={14} className={isFolded ? "folded" : ""} />
              </button>
              <Dot ok={h?.online ?? null} title={h?.online ? "Online" : h?.online === false ? "No reply" : "Not seen yet"} />
              <div className="grow" style={{ minWidth: 0 }}>
                <b>{n.name}</b>
                <div className={`small ${strips.length === 0 ? "warn" : "muted"}`}>
                  {strips.length === 0 ? "No strips on the canvas yet" : `${strips.length} strip${strips.length === 1 ? "" : "s"} · ${px} px`}
                </div>
              </div>
              <span className="small muted">{n.ip}</span>
            </div>
            {!isFolded && (
              <div className="tree-outs">
              {outs.map((o) => {
                const list = stripsOn(draft, n.id, o);
                const isActive = active?.node === n.id && active.output === o;
                const isLit = lit?.node === n.id && lit.output === o;
                if (list.length === 0 && !isActive && !showEmpty[n.id]) return null;
                const used = nextStartPixel(draft, n.id, o);
                const cap = outputCapacity(n);
                return (
                  <div key={o}>
                    <div
                      className={`tree-out ${isActive ? "active" : ""}`}
                      onClick={() => onActive({ node: n.id, output: o })}
                      title="Click to draw new fixtures onto this output. With Identify on, the whole output lights white on the real LEDs for 10 s while the rest keeps playing, so you can see where it hangs."
                    >
                      <div className="row">
                        <span className="grow">Out {o}</span>
                        {isLit && (
                          <span className="lit-tag" title="Lit white on the real LEDs">
                            <Icon name="identify" size={13} /> lit
                          </span>
                        )}
                        <span className={`small ${used > cap ? "bad" : "muted"}`}>
                          {used}/{cap} px
                        </span>
                      </div>
                      <div className="bar">
                        <div
                          style={{
                            width: `${Math.min(100, (used / cap) * 100)}%`,
                            background: used > cap ? "var(--bad)" : undefined,
                          }}
                        />
                      </div>
                    </div>
                    {list.map((f) => (
                      <div
                        key={f.id}
                        className={`tree-fix ${selIds.includes(f.id) ? "sel" : ""}`}
                        onClick={(e) => onSel({ kind: "fixture", id: f.id }, e.ctrlKey || e.metaKey || e.shiftKey)}
                      >
                        {f.zone && <span className="zone-dot" style={{ background: zoneColor.get(f.zone) }} />}
                        <span className="grow" style={{ opacity: f.off ? 0.45 : 1, textDecoration: f.off ? "line-through" : undefined }}>
                          {f.name}
                        </span>
                        {f.max_brightness !== undefined && !f.off && (
                          <span className="small muted" title="Max brightness">
                            max {Math.round(f.max_brightness * 100)}%
                          </span>
                        )}
                        <span className="small muted">{f.pixel_count}</span>
                        <button
                          className={`ghost strip-power ${f.off ? "off" : ""}`}
                          title={f.off ? "Off in every scene. Click to turn it on." : "Turn this strip off in every scene (and out of the power count)"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDraft((p) => updateFixture(p, f.id, { off: f.off ? undefined : true }));
                          }}
                        >
                          {f.off ? "off" : "on"}
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })}
              {anyEmptyHidden && (
                <button className="ghost small" style={{ marginLeft: 16 }} onClick={() => setShowEmpty({ ...showEmpty, [n.id]: !showEmpty[n.id] })}>
                  {showEmpty[n.id] ? "Hide empty outputs" : "Show all 8 outputs"}
                </button>
              )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function AddNode({ draft, onAdd }: { draft: Project; onAdd: (n: Omit<Node, "id">) => void }) {
  const [ip, setIp] = useState("");
  const [name, setName] = useState("");
  const [upo, setUpo] = useState(2);
  const [first, setFirst] = useState(0);
  const taken = draft.nodes.some((n) => n.ip === ip);
  const ok = IPV4.test(ip) && !taken;
  return (
    <div className="card" style={{ display: "grid", gap: 8 }}>
      <div className="small muted">IP address of the node</div>
      <input
        autoFocus
        placeholder="192.168.1.201"
        value={ip}
        onChange={(e) => setIp(e.target.value.trim())}
        onKeyDown={(e) =>
          e.key === "Enter" &&
          ok &&
          onAdd({
            name: name || ip,
            ip,
            universes_per_output: upo,
            first_universe: first,
            sync: false,
          })
        }
      />
      <input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <div className="row small">
        Universes/output
        <select value={upo} onChange={(e) => setUpo(Number(e.target.value))}>
          {[1, 2, 3, 4].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        First
        <NumberInput value={first} min={0} width={52} onChange={setFirst} />
      </div>
      <button
        className="primary"
        disabled={!ok}
        onClick={() =>
          onAdd({
            name: name || ip,
            ip,
            universes_per_output: upo,
            first_universe: first,
            sync: false,
          })
        }
      >
        Add node
      </button>
      {ip && !ok && <span className="small warn">{taken ? "Already added" : "Enter an IPv4 address"}</span>}
    </div>
  );
}

/** Every space, a button to draw one, and the picked one's settings. */
function SpacesPanel({
  draft,
  setDraft,
  space,
  onPick,
  drawing,
  onDraw,
  onClose,
}: {
  draft: Project;
  setDraft: Props["setDraft"];
  /** The space whose settings show; null: none is selected. */
  space: ProjectSpace | null;
  onPick: (id: string | null) => void;
  /** The next two clicks on the map draw a new space. */
  drawing: boolean;
  onDraw: () => void;
  onClose: () => void;
}) {
  const spaces = spacesOf(draft);
  return (
    <>
      <div className="section">
        <div className="row">
          <h3 className="grow" style={{ margin: 0 }}>
            Spaces
          </h3>
          <button className="ghost small" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="small muted" style={{ margin: "4px 0 8px" }}>
          A space is a building or a floor: a box on the map. Strips inside it belong to it, and it can have its own zones, floor plan, scene, mode and brightness.
        </div>
        <button className={drawing ? "on" : ""} aria-pressed={drawing} onClick={onDraw}>
          {drawing ? "Click two corners on the map…" : "+ New space"}
        </button>
        {spaces.length > 0 && (
          <div className="space-list">
            {spaces.map((s) => (
              <button key={s.id} className={space?.id === s.id ? "on" : "ghost"} onClick={() => onPick(s.id)}>
                <span className="space-swatch" style={{ background: s.color }} />
                <span className="name">{s.name}</span>
                <span className="small muted">{fixturesIn(draft, s.id).length} strips</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {!space && spaces.length > 1 && <div className="section small muted">Click a space on the map, or here, for its settings.</div>}
      {space && <SpaceInspector key={space.id} s={space} draft={draft} setDraft={setDraft} onRemoved={() => onPick(null)} />}
    </>
  );
}

function SpaceInspector({
  s,
  draft,
  setDraft,
  onRemoved,
}: {
  s: ProjectSpace;
  draft: Project;
  setDraft: Props["setDraft"];
  onRemoved: () => void;
}) {
  const set = (c: Partial<ProjectSpace>, key?: string) => setDraft((p) => updateSpace(p, s.id, c), key);
  const strips = fixturesIn(draft, s.id);
  const px = strips.reduce((n, f) => n + f.pixel_count, 0);
  return (
    <>
      <div className="section">
        <div className="row">
          <input type="color" className="zone-color" value={s.color} onChange={(e) => set({ color: e.target.value }, `sc-${s.id}`)} title="Colour on the map" />
          <input className="grow" value={s.name} onChange={(e) => set({ name: e.target.value }, `sn-${s.id}`)} style={{ fontWeight: 600 }} />
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {strips.length} strips · {px.toLocaleString()} px · {zonesIn(draft, s.id).length} zones
        </div>
      </div>
      <div className="section">
        <div className="grid2">
          <label>Left, top</label>
          <div className="row">
            <NumberInput value={s.x} width={64} onChange={(v) => setDraft((p) => moveSpace(p, s.id, v - s.x, 0), `sx-${s.id}`)} />
            <NumberInput value={s.y} width={64} onChange={(v) => setDraft((p) => moveSpace(p, s.id, 0, v - s.y), `sy-${s.id}`)} />
            <span className="small muted">cm</span>
          </div>
          <label>Size</label>
          <div className="row">
            <NumberInput value={s.w} min={10} width={64} onChange={(v) => set({ w: Math.round(v) }, `sw-${s.id}`)} />
            <span className="small muted">×</span>
            <NumberInput value={s.h} min={10} width={64} onChange={(v) => set({ h: Math.round(v) }, `sh-${s.id}`)} />
            <span className="small muted">cm</span>
          </div>
          <label>North</label>
          <div className="row">
            <NumberInput
              value={s.north ?? draft.north ?? 0}
              min={-360}
              max={360}
              width={64}
              onChange={(v) => set({ north: (((Math.round(v) % 360) + 360) % 360) }, `snorth-${s.id}`)}
            />
            <span className="small muted">°{s.north === undefined ? " (the project's)" : ""}</span>
          </div>
        </div>
        <div className="small muted" style={{ marginTop: 8 }}>
          Moving the space (here, or by dragging its name on the map) takes its strips along. Strips whose centre is inside the box belong to the space.
        </div>
      </div>
      <div className="section">
        <button className="ghost" onClick={() => {
          setDraft((p) => removeSpace(p, s.id));
          onRemoved();
        }} title="Remove the box. Its strips and zones stay; Ctrl+Z brings it back.">
          <Icon name="trash" size={14} /> Delete space
        </button>
      </div>
    </>
  );
}

function FixtureInspector({
  f,
  draft,
  setDraft,
  pending,
  onClose,
  onSelect,
  openDialog,
}: {
  f: Fixture;
  draft: Project;
  setDraft: Props["setDraft"];
  pending: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
  openDialog: (d: Dialog) => void;
}) {
  const shape: Shape = f.shape ?? { kind: "polyline" };
  const set = (c: Partial<Fixture>, key?: string) => setDraft((p) => updateFixture(p, f.id, c), key);
  const setShape = (s: Shape) => setDraft((p) => updateShape(p, f.id, s), `shape-${f.id}`);
  const node = draft.nodes.find((n) => n.id === f.patch.node);
  const start = f.patch.start_pixel ?? 0;
  const len = polylineLength(f.points);
  const unis = node ? outputUniverses(node, f.patch.output) : [];
  const firstUni = node ? node.first_universe + (f.patch.output - 1) * node.universes_per_output + Math.floor(start / 170) : 0;
  const lastUni = node ? node.first_universe + (f.patch.output - 1) * node.universes_per_output + Math.floor((start + f.pixel_count - 1) / 170) : 0;
  const over = node ? start + f.pixel_count > outputCapacity(node) : false;
  const onOutput = draft.fixtures.filter((x) => x.patch.node === f.patch.node && x.patch.output === f.patch.output);
  const used = (o: number) => draft.fixtures.filter((x) => x.patch.node === f.patch.node && x.patch.output === o).reduce((n, x) => n + x.pixel_count, 0);
  // Other strips on this output whose pixel range runs into this one.
  const overlaps = onOutput.filter((x) => {
    if (x.id === f.id) return false;
    const a = x.patch.start_pixel ?? 0;
    return a < start + f.pixel_count && start < a + x.pixel_count;
  });

  return (
    <>
      <div className="section">
        <div className="row">
          <input className="grow" value={f.name} onChange={(e) => set({ name: e.target.value }, `name-${f.id}`)} style={{ fontWeight: 600 }} />
          <button className="ghost" onClick={onClose} title="Esc">
            ✕
          </button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {shape.kind === "matrix" ? `Matrix ${shape.cols} × ${shape.rows}` : shape.kind === "ring" ? "Ring" : `Strip, ${(len / 100).toFixed(2)} m`} ·{" "}
          {f.pixel_count} px · universe {firstUni}
          {lastUni !== firstUni ? `-${lastUni}` : ""}
          {pending && <span className="warn"> · not on the lights yet</span>}
        </div>
        {over && <div className="small bad">Runs past the end of this output ({unis.length * 170} px). Use another output or fewer pixels.</div>}
      </div>

      <div className="section">
        <div className="grid2">
          <label title="Off: this strip stays dark in every scene and is left out of the power count, e.g. while it is broken or not finished. Identify still lights it.">
            Light
          </label>
          <label className="switch small">
            <input type="checkbox" checked={!f.off} onChange={(e) => set({ off: e.target.checked ? undefined : true })} />
            {f.off ? <span className="warn">Off in every scene</span> : "On"}
          </label>
          <label title="The most this strip gives in every scene, to match a strip that is brighter than the others">Max brightness</label>
          <Slider
            value={f.max_brightness ?? 1}
            defaultValue={1}
            onChange={(v) => set({ max_brightness: v >= 0.995 ? undefined : v }, `maxb-${f.id}`)}
            format={(v) => `${Math.round(v * 100)}%`}
          />
        </div>
      </div>

      <div className="section">
        <div className="grid2">
          <label>Pixels</label>
          {shape.kind === "matrix" ? (
            <span>
              {f.pixel_count} <span className="small muted">(set the size below)</span>
            </span>
          ) : (
            <div className="row">
              <NumberInput value={f.pixel_count} min={1} width={72} onChange={(v) => set({ pixel_count: Math.round(v) }, `px-${f.id}`)} />
              {shape.kind === "polyline" && len > 0 && (
                <>
                  <span className="small muted" title="Pixels divided by the strip's length on the map">
                    {((f.pixel_count / len) * 100).toFixed(0)} per m
                  </span>
                </>
              )}
            </div>
          )}
          {shape.kind === "polyline" && len > 0 && (
            <>
              <label>Length</label>
              <div className="row">
                <NumberInput
                  value={Math.round(len) / 100}
                  min={0.01}
                  step={0.1}
                  width={72}
                  onChange={(v) => set({ points: setStripLength(f, v * 100).points }, `len-${f.id}`)}
                />
                <span className="small muted">m, same pixels</span>
              </div>
            </>
          )}
          <label>Node</label>
          <select
            value={f.patch.node}
            onChange={(e) =>
              setDraft((p) =>
                updatePatch(p, f.id, {
                  node: e.target.value,
                  start_pixel: nextStartPixel(removeFixture(p, f.id), e.target.value, f.patch.output),
                }),
              )
            }
          >
            {nodesByName(draft.nodes).map((n) => (
              <option key={n.id} value={n.id}>
                {n.name} ({n.ip})
              </option>
            ))}
          </select>
          <label>Output</label>
          <select
            value={f.patch.output}
            onChange={(e) =>
              setDraft((p) =>
                updatePatch(p, f.id, {
                  output: Number(e.target.value),
                  start_pixel: nextStartPixel(removeFixture(p, f.id), f.patch.node, Number(e.target.value)),
                }),
              )
            }
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((o) => (
              <option key={o} value={o}>
                Out {o}
                {node ? ` (${used(o)}/${outputCapacity(node)} px used)` : ""}
              </option>
            ))}
          </select>
          <label>Start pixel</label>
          <div className="row">
            <NumberInput
              value={start}
              min={0}
              width={72}
              onChange={(v) => setDraft((p) => updatePatch(p, f.id, { start_pixel: Math.round(v) }), `start-${f.id}`)}
            />
            <button
              className="ghost small"
              title="Close gaps and overlaps: the strips on this output follow each other"
              onClick={() => setDraft((p) => repackOutput(p, f.patch.node, f.patch.output))}
            >
              Pack output
            </button>
          </div>
          <label>Zone</label>
          <ZoneSelect draft={draft} value={f.zone} onChange={(z) => setDraft((p) => setZone(p, [f.id], z))} />
          {shape.kind !== "matrix" && (
            <>
              <label>Direction</label>
              <div className="row">
                <button className="ghost small" onClick={() => setDraft((p) => reverseFixture(p, f.id))} title="Pixel 0 at the other end (R)">
                  Reverse
                </button>
                <span className="small muted">data enters at the green end</span>
              </div>
            </>
          )}
        </div>
        {overlaps.length > 0 && (
          <div className="small bad" style={{ marginTop: 6 }}>
            Shares pixels with {overlaps.map((o) => `${o.name} (${o.patch.start_pixel ?? 0}–${(o.patch.start_pixel ?? 0) + o.pixel_count - 1})`).join(", ")} on
            this output. <b>Pack output</b> puts them after each other.
          </div>
        )}
      </div>

      <div className="section">
        <h3>More</h3>
        <div className="grid2">
          <label>Colour order</label>
          <ColorOrderSelect value={f.color_order ?? "RGB"} onChange={(v) => set({ color_order: v })} />
          <label>LED type</label>
          <input value={f.led_type ?? ""} placeholder="e.g. WS2812B 120/m" onChange={(e) => set({ led_type: e.target.value || undefined }, `led-${f.id}`)} />
          <label title="Lower a colour that is too strong on this strip, e.g. LEDs from another batch. Off: the balance under System > Power and output.">
            White balance
          </label>
          <div className="row" style={{ gap: 8 }}>
            <label className="switch small">
              <input
                type="checkbox"
                checked={f.white_balance !== undefined}
                onChange={(e) => set({ white_balance: e.target.checked ? (draft.power?.white_balance ?? [1, 1, 1]) : undefined })}
              />
              own
            </label>
            {f.white_balance && <BalanceInput value={f.white_balance} onChange={(v) => set({ white_balance: v }, `balance-${f.id}`)} />}
          </div>
        </div>
      </div>

      <div className="section">
        <h3>Place</h3>
        <div className="grid2">
          <label>Rotate</label>
          <div className="row">
            <button className="ghost small" onClick={() => setDraft((p) => replaceFixture(p, rotateFixture(f, -90)))} title="Turn 90° left">
              ⟲ 90°
            </button>
            <button className="ghost small" onClick={() => setDraft((p) => replaceFixture(p, rotateFixture(f, 90)))} title="Turn 90° right">
              ⟳ 90°
            </button>
            <button className="ghost small" onClick={() => setDraft((p) => replaceFixture(p, rotateFixture(f, 180)))}>
              180°
            </button>
          </div>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          On the map: drag to move, pull a corner to resize, the round handle rotates.
        </div>
      </div>

      <div className="section">
        <h3>Shape</h3>
        {shape.kind === "polyline" && (
          <div className="grid2">
            {f.points.map((p, i) => (
              <PointRow
                key={i}
                label={i === 0 ? "Start" : i === f.points.length - 1 ? "End" : `Corner ${i}`}
                p={p}
                onChange={(q) => set({ points: f.points.map((x, j) => (j === i ? q : x)) }, `pt-${f.id}-${i}`)}
              />
            ))}
          </div>
        )}
        {shape.kind === "matrix" && (
          <div className="grid2">
            <label>Size</label>
            <div className="row">
              <NumberInput value={shape.cols} min={1} width={52} onChange={(v) => setShape(resizeMatrix(shape, Math.round(v), shape.rows))} /> ×
              <NumberInput value={shape.rows} min={1} width={52} onChange={(v) => setShape(resizeMatrix(shape, shape.cols, Math.round(v)))} />
              <span className="small muted">pixels, same size</span>
            </div>
            <label>Pitch</label>
            <div className="row">
              <NumberInput value={shape.spacing[0]} min={0.1} step={0.1} width={56} onChange={(v) => setShape({ ...shape, spacing: [v, v] })} /> cm
            </div>
            <label>Pixel 0</label>
            <CornerSelect value={shape.start} onChange={(v) => setShape({ ...shape, start: v })} />
            <label>Wiring</label>
            <div className="row small">
              <label className="row">
                <input type="checkbox" checked={shape.serpentine} onChange={(e) => setShape({ ...shape, serpentine: e.target.checked })} /> zig-zag
              </label>
              <label className="row">
                <input type="checkbox" checked={shape.vertical} onChange={(e) => setShape({ ...shape, vertical: e.target.checked })} /> columns
              </label>
            </div>
            <label>Rotation</label>
            <div className="row">
              <NumberInput value={shape.rotation} step={90} width={60} onChange={(v) => setShape({ ...shape, rotation: v })} />°
            </div>
            <PointRow label="Top left" p={f.points[0]} onChange={(q) => set({ points: [q] }, `pt-${f.id}`)} />
          </div>
        )}
        {shape.kind === "ring" && (
          <div className="grid2">
            <label>Diameter</label>
            <div className="row">
              <NumberInput value={shape.radius * 2} min={0.5} step={0.1} onChange={(v) => setShape({ ...shape, radius: v / 2 })} /> cm
            </div>
            <label>Pixel 0 at</label>
            <div className="row">
              <NumberInput value={shape.start_angle} step={15} onChange={(v) => setShape({ ...shape, start_angle: v })} />° from 12 o'clock
            </div>
            <PointRow label="Centre" p={f.points[0]} onChange={(q) => set({ points: [q] }, `pt-${f.id}`)} />
          </div>
        )}
      </div>

      <div className="section row" style={{ flexWrap: "wrap" }}>
        {shape.kind === "polyline" && (
          <button
            onClick={() =>
              set({
                points: [...f.points, [f.points[f.points.length - 1][0], f.points[f.points.length - 1][1] + 50]],
              })
            }
          >
            Add corner
          </button>
        )}
        <button
          onClick={() => {
            const r = duplicateFixture(draft, f.id);
            setDraft(r.project);
            onSelect(r.id);
          }}
          title="Ctrl+D"
        >
          Duplicate
        </button>
        <button onClick={() => openDialog({ kind: "array", ids: [f.id] })}>Copies…</button>
        <button className="danger" onClick={() => setDraft((p) => removeFixture(p, f.id))} title="Delete">
          Delete
        </button>
      </div>
      <div className="section small muted">Arrow keys nudge 1 cm (Shift: 10 cm). The green ring marks pixel 0, where data enters.</div>
    </>
  );
}

function PointRow({ label, p, onChange }: { label: string; p: [number, number]; onChange: (p: [number, number]) => void }) {
  return (
    <>
      <label>{label}</label>
      <div className="row small">
        x <NumberInput value={p[0]} width={60} onChange={(v) => onChange([v, p[1]])} /> y{" "}
        <NumberInput value={p[1]} width={60} onChange={(v) => onChange([p[0], v])} /> cm
      </div>
    </>
  );
}

const range = (u: number[]) => (u.length === 0 ? "none" : u.length === 1 ? `${u[0]}` : `${u[0]}-${u[u.length - 1]}`);

function NodeInspector({
  node,
  draft,
  setDraft,
  found,
  health,
  onRemoved,
  onRefresh,
  onError,
}: {
  node: Node;
  draft: Project;
  setDraft: Props["setDraft"];
  found: DiscoveredNode | null;
  health: Health["nodes"][number] | null;
  onRemoved: () => void;
  /** Fetch the found nodes again. */
  onRefresh: () => void;
  onError: (e: string | null) => void;
}) {
  const [newName, setNewName] = useState("");
  /** What the flash button last asked for, until the node says it does it. */
  const [locateAsked, setLocateAsked] = useState<boolean | null>(null);
  const locating = locateAsked ?? found?.locating ?? false;
  const set = (c: Partial<Node>, key?: string) => setDraft((p) => updateNode(p, node.id, c), key);
  const volts = node.volts ?? 5;
  /** Supply in watts at a voltage; stored as amps. 0 W: no limit. */
  const setSupply = (watts: number, v: number, key: string) =>
    setDraft(
      (p) => ({
        ...p,
        nodes: p.nodes.map((n) => {
          if (n.id !== node.id) return n;
          const next: Node = { ...n };
          if (watts > 0) next.max_amps = watts / v;
          else delete next.max_amps;
          if (v === 5) delete next.volts;
          else next.volts = v;
          return next;
        }),
      }),
      key,
    );
  const call = (p: Promise<unknown>) => p.then(() => onError(null)).catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  const fixtures = draft.fixtures.filter((f) => f.patch.node === node.id).length;
  const online = found?.online ?? health?.online ?? null;
  useEffect(() => {
    if (locateAsked === null) return;
    if (found?.locating === locateAsked) {
      setLocateAsked(null);
      return;
    }
    const t = setTimeout(() => {
      setLocateAsked(null);
      onError(`${node.name} (${node.ip}) did not confirm that its board LEDs ${locateAsked ? "flash" : "stopped flashing"}. Check that it is online.`);
    }, 8000);
    return () => clearTimeout(t);
  }, [locateAsked, found?.locating, node.name, node.ip, onError]);
  const interfaces = usePoll<NetInterface[]>("/api/interfaces", 30000);
  const reachable = useMemo(() => !!cardFor(node.ip, interfaces.data ?? []), [interfaces.data, node.ip]);

  return (
    <>
      <div className="section">
        <div className="row">
          <Dot ok={online} />
          <input className="grow" value={node.name} onChange={(e) => set({ name: e.target.value }, `nname-${node.id}`)} style={{ fontWeight: 600 }} />
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {found
            ? `${online ? "Online" : "No reply"} as "${found.short_name}"${found.node_report ? ` · ${found.node_report}` : ""}`
            : "Not found by ArtPoll yet"}
        </div>
        {interfaces.data && !reachable && IPV4.test(node.ip) && (
          <div className="small warn" style={{ marginTop: 4 }}>
            No network card on this PC is in the same subnet as {node.ip}.
          </div>
        )}
        {found?.universes_match === false && (
          <div className="small warn" style={{ marginTop: 6 }}>
            The node reports universes {range(found.universes)}, Helioma sends {range(found.expected_universes)}.{" "}
            <button
              onClick={() =>
                set({
                  universes_per_output: found.suggested_universes_per_output,
                  first_universe: found.suggested_first_universe,
                })
              }
            >
              Use the node's settings
            </button>
          </div>
        )}
        {health && health.errors > 0 && (
          <div className="small bad">
            {health.errors} send errors: {health.last_error}
          </div>
        )}
      </div>
      <div className="section">
        <h3>Settings</h3>
        <div className="grid2">
          <label>IP address</label>
          <input value={node.ip} onChange={(e) => set({ ip: e.target.value.trim() }, `nip-${node.id}`)} />
          <label>Universes/output</label>
          <select value={node.universes_per_output} onChange={(e) => set({ universes_per_output: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((v) => (
              <option key={v} value={v}>
                {v} ({v * 170} px per output)
              </option>
            ))}
          </select>
          <label>First universe</label>
          <NumberInput value={node.first_universe} min={0} onChange={(v) => set({ first_universe: Math.round(v) }, `nfu-${node.id}`)} />
          <label title="Send ArtSync after each frame. Only for nodes set to Sync mode.">ArtSync</label>
          <label className="switch small">
            <input type="checkbox" checked={node.sync} onChange={(e) => set({ sync: e.target.checked })} />
            {node.sync ? "On (node in Sync mode)" : "Off (node in timed mode)"}
          </label>
          <label title="What the node's power supply gives its strips, and their voltage. Frames that would draw more are dimmed on this node only.">
            Power supply
          </label>
          <div className="row" style={{ gap: 4 }}>
            <NumberInput
              value={Math.round((node.max_amps ?? 0) * volts * 10) / 10}
              min={0}
              step={10}
              width={64}
              onChange={(v) => setSupply(Math.max(0, v), volts, `nwatts-${node.id}`)}
            />
            <span className="small">W at</span>
            <NumberInput
              value={volts}
              min={1}
              max={48}
              step={1}
              width={48}
              onChange={(v) => setSupply((node.max_amps ?? 0) * volts, Math.max(1, v), `nvolts-${node.id}`)}
            />
            <span className="small">V {node.max_amps ? `(${node.max_amps.toFixed(1)} A)` : "(no limit)"}</span>
          </div>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          Full white on all its strips: about {fullWhiteAmps(draft, node.id).toFixed(1)} A ({(fullWhiteAmps(draft, node.id) * volts).toFixed(0)} W), dark LEDs
          included.
          {health
            ? ` Drawing now: ${health.amps.toFixed(1)} A (${health.watts.toFixed(0)} W)${health.power_limited ? ", dimmed to stay under the limit" : ""}.`
            : ""}
        </div>
      </div>
      {IPV4.test(node.ip) && <NodeSpeedSection key={node.ip} ip={node.ip} fps={draft.fps} />}
      <div className="section">
        <h3>Node tools</h3>
        <div className="row" style={{ flexWrap: "wrap", marginBottom: 8 }}>
          <button onClick={() => identify({ node: node.id, seconds: 10 })} title="Light every strip on this node white for 10 s">
            Light its fixtures
          </button>
          <button
            className={locating ? "on" : ""}
            title="Flash the small status LEDs on the node's own board (not its strips), to find the box"
            onClick={() => {
              const on = !locating;
              setLocateAsked(on);
              api
                .post(`/api/node-tools/${node.ip}/locate`, { on })
                .then(() => {
                  onError(null);
                  setTimeout(onRefresh, 300); // the node answers at once
                })
                .catch((e: unknown) => {
                  setLocateAsked(null);
                  onError(e instanceof Error ? e.message : String(e));
                });
            }}
          >
            {locating ? "Stop flashing" : "Flash LEDs on its board"}
          </button>
          <a href={`http://${node.ip}/`} target="_blank" rel="noreferrer" style={{ color: "var(--accent-2)", alignSelf: "center" }}>
            Web page ↗
          </a>
        </div>
        <div className="row">
          <input className="grow" maxLength={17} placeholder="Rename the node itself" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button
            disabled={!newName.trim()}
            onClick={() => {
              call(
                api
                  .post(`/api/node-tools/${node.ip}/rename`, {
                    short_name: newName.trim(),
                  })
                  .then(onRefresh),
              );
              set({ name: newName.trim() });
              setNewName("");
            }}
          >
            Rename
          </button>
        </div>
        {found && (
          <div className="small muted" style={{ marginTop: 8 }}>
            {found.long_name} · firmware {found.firmware} · MAC {found.mac} · {found.universes.length} universes ({range(found.universes)})
          </div>
        )}
      </div>
      <div className="section">
        <button
          className="danger"
          onClick={() => {
            setDraft((p) => removeNode(p, node.id));
            onRemoved();
          }}
        >
          Remove node{fixtures > 0 ? ` and its ${fixtures} fixture(s)` : ""}
        </button>
      </div>
    </>
  );
}

/** Estimated current of a node's strips at full white (all three channels at full, plus idle current). White balance is not counted. */
function fullWhiteAmps(p: Project, node: string): number {
  const ma = p.power?.ma_per_channel ?? 20;
  const idle = p.power?.idle_ma_per_led ?? 1;
  // Strips switched off are left out; max brightness lowers a strip's share.
  const strips = p.fixtures.filter((f) => f.patch.node === node && !f.off);
  const px = strips.reduce((a, f) => a + f.pixel_count, 0);
  const lit = strips.reduce((a, f) => a + f.pixel_count * Math.min(1, Math.max(0, f.max_brightness ?? 1)), 0);
  return (lit * 3 * ma + px * idle) / 1000;
}

function Help({ draft }: { draft: Project }) {
  const px = draft.fixtures.reduce((s, f) => s + f.pixel_count, 0);
  return (
    <div>
      <ol>
        <li>
          <b>Floor plan</b> (in the toolbar): put a drawing of the room under the map and measure a wall to give it its real scale.
        </li>
        <li>
          <b>Network</b> (left): pick the network card, see every node that answers on it and add them. <b>Nodes</b> (left) lists the added ones with their
          outputs and strips; <b>+ Node by IP</b> there is for one that does not answer.
        </li>
        <li>
          Add the strips: <b>+ Strips…</b> adds a row and patches it over the nodes. Or pick <b>Strip</b>, <b>Matrix</b> or <b>Circle</b> and click twice on the
          map (a strip from its data end). A new strip gets the pixels still free on its output; change them on the right.
        </li>
        <li>
          <b>Walk the strips</b>: each strip lights white on the real LEDs in turn; draw where you see it on the plan.
        </li>
        <li>
          <b>Test line</b> (<span className="kbd">T</span>): draw a line across the strips and the LEDs under it light on the real ones. If the light in the
          room isn't in one straight line, a strip is out of place on the map: drag it until its light fits. Drag the line to try other spots.
        </li>
        <li>
          <b>Spaces</b> (several buildings or floors): open <b>Spaces</b> in the toolbar, press <b>+ New space</b> and click two corners to draw a box per building or floor. Strips inside a box belong
          to it. Click a space to select it, beside them (or <span className="kbd">Esc</span>) for none, and double-click to zoom to it. Drag a space's name to
          move it with its strips.
        </li>
        <li>
          Dragged strips snap to each other's ends and line up with nearby strips and the space; spaces line up with each other. Press{" "}
          <span className="kbd">Ctrl</span> while dragging to move freely.
        </li>
        <li>
          <b>Zones</b> (in the toolbar): select strips and put them in a new or existing zone, for example the lights around a desk. A zone is a light of its
          own over the scene: turn it on in <b>Live</b>. It can also cover an area you draw instead of whole strips, with a soft edge.
        </li>
        <li>
          <b>Show on strips</b> (top) plays the scene open in Scenes on the strips instead of Live's choice, until you turn it off or open another page than
          Scenes or Mapping.
        </li>
        <li>
          Changes reach the lights as you make them and save on their own; <span className="kbd">Ctrl</span>+<span className="kbd">Z</span> undoes. <b>Patch</b>{" "}
          (<span className="kbd">P</span>) lists every output and any clashes.
        </li>
      </ol>
      <div className="small muted">
        {draft.nodes.length} nodes · {draft.fixtures.length} fixtures · {(draft.zones ?? []).length} zones · {px.toLocaleString()} pixels
      </div>
      <div className="small muted" style={{ marginTop: 8, lineHeight: 1.8 }}>
        <span className="kbd">V</span> select · <span className="kbd">S</span> strip · <span className="kbd">M</span> matrix · <span className="kbd">C</span>{" "}
        circle · <span className="kbd">B</span> spaces · <span className="kbd">Z</span> zones · <span className="kbd">P</span> patch · <span className="kbd">F</span> fit · <span className="kbd">Ctrl</span>+<span className="kbd">A</span>{" "}
        all · <span className="kbd">Ctrl</span>+<span className="kbd">D</span> duplicate · <span className="kbd">R</span> reverse ·{" "}
        <span className="kbd">Del</span> delete · right-drag or <span className="kbd">Space</span>-drag pans
      </div>
    </div>
  );
}

type MatrixShape = Extract<Shape, { kind: "matrix" }>;
/** New pixel counts for a matrix that keep its outer size (the pitch changes). */
function resizeMatrix(m: MatrixShape, cols: number, rows: number): MatrixShape {
  const span = (n: number, pitch: number) => (n > 1 ? (n - 1) * pitch : 0);
  const [w, h] = [span(m.cols, m.spacing[0]), span(m.rows, m.spacing[1])];
  const pitch = (n: number, size: number, old: number) => (n > 1 && size > 0 ? size / (n - 1) : old);
  return { ...m, cols: Math.max(1, cols), rows: Math.max(1, rows), spacing: [pitch(cols, w, m.spacing[0]), pitch(rows, h, m.spacing[1])] };
}
