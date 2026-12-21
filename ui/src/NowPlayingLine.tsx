import { createContext, useContext } from "react";
import type { NowPlaying } from "./nowPlaying";

/** What plays on the picked space (or the house) now; null hides the line (the day simulator has the lights). */
export const NowPlayingContext = createContext<NowPlaying | null>(null);

/** "Now playing: Warm white · set by Live", over the canvas or in a side panel (`inline`). */
export function NowPlayingLine({ inline = false, low = false }: { inline?: boolean; low?: boolean }) {
  const np = useContext(NowPlayingContext);
  if (!np) return null;
  const text = [np.scene, ...np.parts].join(" · ");
  return (
    <div
      className={`now-playing ${np.editor ? "editor" : ""} ${inline ? "inline" : ""} ${low ? "low" : ""}`}
      title={`Now playing: ${text}. Live (or Home Assistant) decides what plays; Scenes and Modes only borrow the lights while open.`}
    >
      <span className="muted">Now playing</span> <b>{np.scene}</b>
      {np.parts.map((p, i) => (
        <span key={i} className={i === 0 && np.editor ? "" : "muted"}>
          {" "}
          · {p}
        </span>
      ))}
    </div>
  );
}
