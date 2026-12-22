import { compass, curve, wrapOf } from "./signals";
import { NumberInput, TimeInput } from "./ui";

/**
 * A curve of points (signal value → setting), e.g. colour temperature through the day:
 * a small graph with the current value marked, and one row per point.
 */
export function CurveEditor({
  points,
  signal,
  scale = 1,
  unitIn = "",
  unitOut = "",
  now,
  onChange,
}: {
  points: [number, number][];
  signal: string;
  /** Shown output = stored output × scale (opacity and brightness as %). */
  scale?: number;
  unitIn?: string;
  unitOut?: string;
  /** The signal's value now, marked on the graph. */
  now: number | null;
  onChange: (points: [number, number][], key?: string) => void;
}) {
  const wrap = wrapOf(signal);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x0 = wrap ? 0 : Math.min(...xs);
  const x1 = wrap ? wrap : Math.max(...xs);
  const pad = (Math.max(...xs) - Math.min(...xs)) * 0.1 || 1;
  const lo = wrap ? x0 : x0 - pad;
  const hi = wrap ? x1 : x1 + pad;
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  if (y1 - y0 < 1e-9) {
    y0 -= 1;
    y1 += 1;
  }
  const W = 240;
  const H = 56;
  const px = (x: number) => ((x - lo) / (hi - lo)) * W;
  const py = (y: number) => H - 4 - ((y - y0) / (y1 - y0)) * (H - 8);
  const path = Array.from({ length: 81 }, (_, i) => {
    const x = lo + ((hi - lo) * i) / 80;
    return `${i ? "L" : "M"}${px(x).toFixed(1)},${py(curve(points, x, wrap)).toFixed(1)}`;
  }).join(" ");
  const order = points.map((p, i) => [p[0], i] as const).sort((a, b) => a[0] - b[0]);
  const set = (i: number, p: [number, number], key: string) => onChange(points.map((q, j) => (j === i ? p : q)), key);
  const add = () => {
    // A new point half way along the widest gap, on the curve.
    const s = [...points].sort((a, b) => a[0] - b[0]);
    let best = 0;
    for (let i = 1; i + 1 < s.length; i++) if (s[i + 1][0] - s[i][0] > s[best + 1][0] - s[best][0]) best = i;
    const x = s.length > 1 ? (s[best][0] + s[best + 1][0]) / 2 : s[0][0] + 1;
    const r = Math.round(x * 100) / 100;
    onChange([...points, [r, curve(points, r, wrap)]]);
  };
  const clock = wrap === 24;
  const ticks = clock ? [6, 12, 18] : wrap ? [90, 180, 270] : [];
  return (
    <div className="curve">
      <svg width={W} height={H} style={{ display: "block", background: "var(--panel-2, rgba(127,127,127,0.08))", borderRadius: 4 }}>
        {ticks.map((h) => <line key={h} x1={px(h)} x2={px(h)} y1={0} y2={H} stroke="currentColor" opacity={0.12} />)}
        <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} />
        {points.map((p, i) => (
          <circle key={i} cx={px(p[0])} cy={py(p[1])} r={3} fill="currentColor" />
        ))}
        {now !== null && <line x1={px(wrap ? ((now % wrap) + wrap) % wrap : now)} x2={px(wrap ? ((now % wrap) + wrap) % wrap : now)} y1={0} y2={H} stroke="#e8a33c" strokeWidth={1.5} />}
      </svg>
      {order.map(([, i]) => (
        <div key={i} className="row small" style={{ gap: 4, marginTop: 2 }}>
          <span className="muted">at</span>
          {clock ? (
            <TimeInput value={Math.round(points[i][0] * 60)} max={1440} onChange={(m) => set(i, [m / 60, points[i][1]], `cx-${i}`)} />
          ) : (
            <>
              <NumberInput value={points[i][0]} width={56} min={wrap ? 0 : undefined} max={wrap ?? undefined} step={wrap ? 15 : undefined} onChange={(x) => set(i, [x, points[i][1]], `cx-${i}`)} />
              <span className="muted" style={{ minWidth: 34 }}>{wrap ? compass(points[i][0]) : unitIn}</span>
            </>
          )}
          <span className="muted">→</span>
          <NumberInput value={+(points[i][1] * scale).toFixed(2)} width={64} onChange={(y) => set(i, [points[i][0], y / scale], `cy-${i}`)} />
          {unitOut}
          <span className="grow" />
          {points.length > 2 && (
            <button className="ghost small" title="Remove point" onClick={() => onChange(points.filter((_, j) => j !== i))}>
              ✕
            </button>
          )}
        </div>
      ))}
      <button className="ghost small" onClick={add} style={{ marginTop: 2 }}>
        + Point
      </button>
    </div>
  );
}
