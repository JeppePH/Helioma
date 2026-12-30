import type { Node, NodeSpeed } from "../types";

/** The frame rates offered in System. Below 10 every movement stutters; above 60 most nodes can't follow. */
export const FPS_MIN = 10;
export const FPS_MAX = 60;

/** The most refreshes a second a LightNode can do: 30 us per LED on an output, plus 300 us (its firmware's sum). */
export const nodeMaxHz = (universesPerOutput: number) => Math.floor(1_000_000 / (universesPerOutput * 170 * 30 + 300));

/** Nodes whose strips are too long to show every frame. */
export const tooSlowFor = (nodes: Node[], fps: number) => nodes.filter((n) => nodeMaxHz(n.universes_per_output) < fps);

/** Which update speed suits the node, for its mode and Helioma's frame rate. */
export function speedAdvice(speed: NodeSpeed, fps: number): { text: string; warn: boolean } {
  if (speed.hz > speed.max_hz) {
    return { text: `With this strip length the node can do at most ${speed.max_hz} Hz.`, warn: true };
  }
  if (speed.sync_mode) {
    // The node refreshes by itself at this speed as well as on every ArtSync; at or above the
    // frame rate its own refreshes land between frames.
    const good = Math.max(1, Math.round(fps * 0.75));
    return {
      text: `The node is in Sync mode: set this below Helioma's ${fps} fps, e.g. ${good} Hz, so it refreshes when Helioma says so.`,
      warn: speed.hz >= fps,
    };
  }
  return { text: `The node is in timed mode: the same as Helioma's ${fps} fps suits best.`, warn: false };
}
