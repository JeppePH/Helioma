import { useEffect, useRef } from "react";
import type { Fixture, Project } from "./types";

/** Draws the stage and every mapped pixel. v0 uses Canvas 2D; PixiJS replaces it for large maps. */
export function StageView({ project }: { project: Project }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const { width, height } = project.stage;
    const scale = Math.min(canvas.width / width, canvas.height / height);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#333";
    ctx.strokeRect(0, 0, width * scale, height * scale);
    for (const f of project.fixtures) {
      for (const [x, y] of pixelPositions(f)) {
        ctx.fillStyle = "#ffd27a";
        ctx.beginPath();
        ctx.arc(x * scale, y * scale, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [project]);

  return <canvas ref={ref} width={1000} height={600} style={{ flex: 1, minWidth: 0 }} />;
}

/** Same rule as the engine: pixels spread evenly along the polyline. */
export function pixelPositions(f: Fixture): [number, number][] {
  const n = f.pixel_count;
  const pts = f.points;
  if (n === 0 || pts.length === 0) return [];
  if (pts.length === 1 || n === 1) return Array(n).fill(pts[0]);
  const segs = pts.slice(1).map((b, i) => Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]));
  const total = segs.reduce((a, b) => a + b, 0);
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    let d = (total * i) / (n - 1);
    for (let k = 0; k < segs.length; k++) {
      if (d <= segs[k] || k === segs.length - 1) {
        const t = segs[k] > 0 ? Math.min(d / segs[k], 1) : 0;
        const [a, b] = [pts[k], pts[k + 1]];
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        break;
      }
      d -= segs[k];
    }
  }
  return out;
}
