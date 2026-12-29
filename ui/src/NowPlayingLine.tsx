import { createContext, useContext } from "react";
import { Icon } from "./icons";
import type { NowPlaying } from "./nowPlaying";

/** What plays on the picked space (or the house) now; null hides the line (the day simulator has the lights). */
export const NowPlayingContext = createContext<NowPlaying | null>(null);

/** "Show on strips" in Scenes and Mapping: the scene worked on takes the strips from Live while it is on. */
export interface OnStrips {
  on: boolean;
  toggle: () => void;
  /** The scene worked on; null: none is open. */
  scene: string | null;
  /** The canvas shows that scene while the strips play something else (Scenes, button off). */
  canvasOnly: boolean;
  /** The day simulator runs; its label has the top of the canvas. */
  simulating: boolean;
}

/** Null on the pages without the button. */
export const OnStripsContext = createContext<OnStrips | null>(null);

function OnStripsButton({ s }: { s: OnStrips }) {
  return (
    <button
      className={`strips-btn ${s.on ? "on" : ""}`}
      aria-pressed={s.on}
      disabled={s.scene === null}
      onClick={s.toggle}
      title={
        s.scene === null
          ? "Open a scene in Scenes first"
          : s.on
            ? "Give the strips back to Live's choice"
            : `Show the scene you are working on (${s.scene}) on the strips instead of Live's choice, until you turn this off or leave Scenes and Mapping`
      }
    >
      <Icon name="live" size={13} /> {s.on ? "On the strips" : "Show on strips"}
    </button>
  );
}

/**
 * What plays and who set it, over the canvas or in a side panel (`inline`). In Scenes and Mapping it
 * also holds the "Show on strips" button, and the canvas gets a frame while that is on.
 */
export function NowPlayingLine({ inline = false, low = false }: { inline?: boolean; low?: boolean }) {
  const np = useContext(NowPlayingContext);
  const strips = useContext(OnStripsContext);
  const button = inline ? null : strips;
  if (!np && !button) return null;
  const text = np ? [np.where ? `${np.scene} (${np.where})` : np.scene, ...np.parts].join(" · ") : "";
  return (
    <>
      {button?.on && <div className="strips-frame" />}
      <div className={`now-playing ${np?.editor ? "editor" : ""} ${inline ? "inline" : ""} ${low || button?.simulating ? "low" : ""} ${button ? "with-btn" : ""}`}>
        {button && <OnStripsButton s={button} />}
        {np && (
          <span className="now-playing-text" title={`${button?.canvasOnly ? "On the strips" : "Now playing"}: ${text}`}>
            {button?.canvasOnly ? (
              <>
                <b>{button.scene}</b>
                {np.where && ` in ${np.where}`} on the canvas only <span className="muted">· strips play</span> <b>{np.scene}</b>
              </>
            ) : (
              <>
                {!np.several && <span className="muted">{np.where ? `${np.where} plays` : "Now playing"}</span>} <b>{np.scene}</b>
              </>
            )}
            {np.parts.map((p, i) => (
              <span key={i} className={i === 0 && np.editor ? "" : "muted"}>
                {" "}
                · {p}
              </span>
            ))}
          </span>
        )}
      </div>
    </>
  );
}
