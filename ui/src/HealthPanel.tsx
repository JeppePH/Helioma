import { nodesByName } from "./edit";
import { Dot } from "./ui";
import type { Health } from "./types";

const uptime = (s: number) => {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min ${s % 60} s`;
};

/** The same three levels as in Home Assistant. */
const LEVELS = [
  ["error", "Errors", "bad"],
  ["warning", "Warnings", "warn"],
  ["info", "Info", "muted"],
] as const;

/** Frame rate, timing, memory and per-node status, refreshed every second. */
export function HealthPanel({ health }: { health: Health | null }) {
  if (!health) return <p style={hint}>Waiting for the engine's first health report…</p>;
  const fpsOk = health.fps >= health.fps_target * 0.95;
  const rows: [string, string][] = [
    ["Frame rate", `${health.fps.toFixed(1)} / ${health.fps_target} fps`],
    ["Frame time", `${health.frame_time_ms_avg.toFixed(2)} ms avg, ${health.frame_time_ms_max.toFixed(2)} ms max`],
    ["Jitter", `${health.jitter_ms.toFixed(2)} ms`],
    ["Dropped frames", `${health.late_frames} last second, ${health.late_frames_total} total`],
    ["Send errors", `${health.send_errors_total} total`],
    ["Packets", `${Math.round(health.packets_per_second)} / s`],
    ["Output", `${health.pixels.toLocaleString()} pixels in ${health.universes} universes`],
    ["Memory", health.memory_mb === null ? "unknown" : `${health.memory_mb.toFixed(1)} MB`],
    ["Uptime", uptime(health.uptime_s)],
    ["Socket", `${health.network.local} · ArtPoll to ${health.network.poll_broadcast}`],
    ["Engine", `v${health.version}`],
  ];
  return (
    <section>
      <p>
        <Dot ok={fpsOk} /> {fpsOk ? "Running at full rate" : "Below target frame rate"}
      </p>
      {LEVELS.map(([level, title, cls]) => {
        const list = health.issues.filter((i) => i.level === level);
        return (
          list.length > 0 && (
            <div key={level}>
              <h4 className={cls} style={{ margin: "12px 0 4px" }}>
                {title}
              </h4>
              <ul style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: 13 }}>
                {list.map((i) => (
                  <li key={i.text}>{i.text}</li>
                ))}
              </ul>
            </div>
          )
        );
      })}
      <table style={table}>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td style={hint}>{k}</td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h4 style={{ margin: "16px 0 6px" }}>Nodes</h4>
      <table style={table}>
        <tbody>
          {nodesByName(health.nodes).map((n) => (
            <tr key={n.id}>
              <td>
                <Dot ok={n.online} /> {n.name}
                <div style={hint}>
                  {n.ip} · {n.universes} universes{n.sync ? " · ArtSync" : ""} · {n.amps.toFixed(1)} A{n.power_limited ? " (limited)" : ""}
                </div>
              </td>
              <td align="right" style={hint}>
                {n.online === null ? "no reply yet" : n.online ? "online" : `no reply for ${Math.round(n.seconds_since_reply ?? 0)} s`}
                {n.errors > 0 && <div style={{ color: "#f77" }}>{n.errors} send errors</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const hint = { opacity: 0.6, fontSize: 12 } as const;
const table = { width: "100%", fontSize: 13 } as const;
