import { useMemo, useState } from "react";
import { api, usePoll } from "../api";
import type { DiscoveredNode, NetInterface, Node, Project, Settings } from "../types";
import { Icon } from "../icons";
import { Dot } from "../ui";

const universes = (u: number[]) =>
  u.length === 0 ? "no universes" : u.length === 1 ? `universe ${u[0]}` : `universes ${u[0]}-${u[u.length - 1]} (${u.length})`;

function octets(ip: string): number[] {
  return ip.split(".").map(Number);
}

/** The card whose subnet holds `ip`, if any. */
export function cardFor(ip: string, cards: NetInterface[]): NetInterface | undefined {
  const a = octets(ip);
  return cards.find((c) => {
    const b = octets(c.ip);
    const m = octets(c.netmask);
    return b.every((v, k) => (v & m[k]) === (a[k] & m[k]));
  });
}

/**
 * Network card for Art-Net and every node that answers ArtPoll on it. Found nodes can be added to
 * the project from here; nodes already in it show their name and can be selected.
 */
export function NetworkPanel({
  draft,
  found,
  onAdd,
  onSelectNode,
  onScanned,
  onError,
}: {
  draft: Project;
  found: DiscoveredNode[];
  onAdd: (n: Omit<Node, "id">) => void;
  onSelectNode: (id: string) => void;
  onScanned: () => void;
  onError: (e: string | null) => void;
}) {
  const interfaces = usePoll<NetInterface[]>("/api/interfaces", 30000);
  const settings = usePoll<Settings>("/api/settings", 30000);
  const [scanning, setScanning] = useState(false);
  const cards = useMemo(() => (interfaces.data ?? []).filter((i) => !i.loopback), [interfaces.data]);
  const chosen = settings.data?.interface ?? "";
  const chosenCard = cards.find((c) => c.ip === chosen);
  const call = (p: Promise<unknown>) => p.then(() => onError(null)).catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));

  const scan = () => {
    setScanning(true);
    call(api.post("/api/discovery/scan", {}));
    // Replies come within a second; show them as soon as they are in.
    setTimeout(onScanned, 400);
    setTimeout(() => {
      onScanned();
      setScanning(false);
    }, 1500);
  };

  const pickCard = (ip: string) => {
    call(
      api.put<Settings>("/api/settings", { interface: ip || null }).then((s) => {
        settings.setData(s);
        scan();
      }),
    );
  };

  const sorted = [...found].sort((a, b) => octets(a.ip).reduce((x, v) => x * 256 + v, 0) - octets(b.ip).reduce((x, v) => x * 256 + v, 0));
  const inProject = (d: DiscoveredNode) => (d.project_node ? draft.nodes.find((n) => n.id === d.project_node) : undefined);
  const fresh = sorted.filter((d) => !inProject(d));
  const added = sorted.filter((d) => inProject(d));
  const mismatched = added.filter((d) => d.universes_match === false).length;

  // Open until the project has nodes, then folded to one line, unless the user chose otherwise.
  const [stored, setStored] = useState<boolean | null>(() => readFlag(OPEN_KEY));
  const open = stored ?? draft.nodes.length === 0;
  const setOpen = (v: boolean) => {
    localStorage.setItem(OPEN_KEY, JSON.stringify(v));
    setStored(v);
  };
  const [showAdded, setShowAdded] = useState(false);

  const cardLabel = chosenCard ? `${chosenCard.name}: ${chosenCard.ip}` : chosen ? `${chosen} (not on this PC now)` : "All cards";

  return (
    <div className="section">
      <div className="row" style={{ marginBottom: open ? 6 : 0 }}>
        <button className="ghost fold" onClick={() => setOpen(!open)} title={open ? "Fold the network section to one line" : "Show the network card and the nodes found on it"}>
          <Icon name="chevron" size={14} className={open ? "" : "folded"} />
          <h3 style={{ margin: 0 }}>Network</h3>
        </button>
        <span className="grow" />
        <button onClick={scan} disabled={scanning} title="Send ArtPoll now and list the nodes that answer">
          {scanning ? "Scanning…" : "Scan now"}
        </button>
      </div>
      {!open && (
        <div className="small muted fold-summary" onClick={() => setOpen(true)} title="Show the network card and the nodes found on it">
          <span className={chosen && !chosenCard ? "warn" : ""}>{cardLabel}</span>
          {" · "}
          {sorted.length === 0 ? (
            <span className="warn">no node answering</span>
          ) : (
            <>
              {sorted.length} found
              {fresh.length > 0 && (
                <>
                  {" · "}
                  <span className="new-tag">{fresh.length} not added</span>
                </>
              )}
              {mismatched > 0 && <span className="warn"> · {mismatched} universe mismatch</span>}
            </>
          )}
        </div>
      )}
      {open && (
        <>
          <label className="small muted">Network card for Art-Net</label>
          <select style={{ width: "100%", marginTop: 2 }} value={chosen} onChange={(e) => pickCard(e.target.value)}>
            <option value="">All cards</option>
            {cards.map((i) => (
              <option key={i.ip} value={i.ip}>
                {i.name}: {i.ip}
              </option>
            ))}
            {chosen && !chosenCard && <option value={chosen}>{chosen} (not on this PC now)</option>}
          </select>
          <div className="small muted" style={{ marginTop: 4 }}>
            {chosenCard
              ? `Looking for nodes on ${chosenCard.ip}/${chosenCard.netmask} (ArtPoll to ${chosenCard.broadcast}). Output to all nodes goes out on this card.`
              : "Looking for nodes on every card. Pick the card the nodes are wired to so Art-Net never goes out the wrong one."}
          </div>

          <div style={{ marginTop: 10 }}>
            {sorted.length === 0 ? (
              <div className="small warn">
                {scanning
                  ? "Waiting for replies…"
                  : "No node has answered yet. Check that the node is powered and cabled, and that its IP is in this card's subnet (a LightNode starts at 2.0.0.100 + DIP, mask 255.0.0.0)."}
              </div>
            ) : (
              <>
                <div className="small muted" style={{ marginBottom: 4 }}>
                  {fresh.length === 0
                    ? `${sorted.length} node${sorted.length === 1 ? "" : "s"} found, all in the project`
                    : `${fresh.length} new node${fresh.length === 1 ? "" : "s"} to add`}
                </div>
                {fresh.map((d) => {
                  const via = !chosenCard ? cardFor(d.ip, cards) : undefined;
                  return (
                    <div key={d.ip} className="card" style={{ padding: 8, marginBottom: 6 }}>
                      <div className="row">
                        <Dot ok={d.online} title={d.online ? "Answering" : `No reply for ${Math.round(d.seconds_since_reply)} s`} />
                        <b className="grow" title={d.long_name}>
                          {d.short_name || d.ip}
                        </b>
                        <button
                          className="primary"
                          onClick={() =>
                            onAdd({
                              name: d.short_name || d.ip,
                              ip: d.ip,
                              universes_per_output: d.suggested_universes_per_output,
                              first_universe: d.suggested_first_universe,
                              sync: false,
                            })
                          }
                          title={`Adds it with ${d.suggested_universes_per_output} universe(s) per output from universe ${d.suggested_first_universe}`}
                        >
                          Add
                        </button>
                      </div>
                      <div className="small muted" style={{ marginTop: 2 }}>
                        {d.ip} · {universes(d.universes)}
                        {via ? ` · on ${via.name}` : ""}
                      </div>
                      {d.node_report && <div className="small muted">{d.node_report}</div>}
                    </div>
                  );
                })}
                {added.length > 0 && (
                  <>
                    <button className="ghost small fold" onClick={() => setShowAdded(!showAdded)}>
                      <Icon name="chevron" size={13} className={showAdded ? "" : "folded"} />
                      Already in the project ({added.length})
                      {mismatched > 0 && <span className="warn"> · {mismatched} need a fix</span>}
                    </button>
                    {(showAdded ? added : added.filter((d) => d.universes_match === false)).map((d) => {
                      const n = inProject(d)!;
                      return (
                        <div
                          key={d.ip}
                          className="found-added"
                          onClick={() => onSelectNode(n.id)}
                          title={`${d.long_name || d.short_name} at ${d.ip}, ${universes(d.universes)}. Click to select ${n.name}.`}
                        >
                          <Dot ok={d.online} title={d.online ? "Answering" : `No reply for ${Math.round(d.seconds_since_reply)} s`} />
                          <span className="grow">{n.name}</span>
                          <span className="small muted">{d.ip}</span>
                          {d.universes_match === false && <div className="small warn found-warn">Universes differ from the project. Click to fix.</div>}
                        </div>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const OPEN_KEY = "wiringNetworkOpen";

function readFlag(key: string): boolean | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return typeof v === "boolean" ? v : null;
  } catch {
    return null;
  }
}
