// The settings of an Image or video layer.
import type { Generator, MediaParams } from "../types";
import { Slider } from "../ui";
import { ClipPicker, clipSeconds, useClips } from "./ClipPicker";
import { Choice, DirectionInput, Group, pct, Row, signedPct } from "./GeneratorEditor";
import { MEDIA } from "./generators";

type Media = Extract<Generator, { kind: "media" }>;
type Num = { [K in keyof MediaParams]-?: MediaParams[K] extends number ? K : never }[keyof MediaParams];

export function MediaEditor({ g, set }: { g: Media; set: (c: Partial<MediaParams>, key: string) => void }) {
  const { clips } = useClips(g.clip);
  const clip = clips?.find((c) => c.id === g.clip);
  const moves = !clip || clip.frames > 1;
  const seconds = clip ? clipSeconds(clip) : 0;
  const slider = (key: Num, label: string, hint: string, min: number, max: number, format: (v: number) => string, step = 0.01) => (
    <Row param={key} label={label} hint={hint}>
      <Slider defaultValue={MEDIA[key]} value={g[key]} min={min} max={max} step={step} onChange={(v) => set({ [key]: v }, key)} format={format} />
    </Row>
  );
  const yes = (key: "mirror" | "tile" | "smooth", label: string, hint: string, off = "no", on = "yes") => (
    <Row label={label} hint={hint}>
      <Choice<"n" | "y">
        value={g[key] ? "y" : "n"}
        options={[
          ["n", off],
          ["y", on],
        ]}
        onChange={(v) => set({ [key]: v === "y" }, key)}
      />
    </Row>
  );
  /** The ends of the part that plays, kept at least a twentieth of a second (or 1 %) apart. */
  const gap = Math.min(0.5, seconds > 0 ? 0.05 / seconds : 0.01);
  const clock = (v: number) => `${(v * seconds).toFixed(1)} s`;

  return (
    <div className="grid2">
      <ClipPicker clip={g.clip} name={g.name} onPick={(c) => set({ clip: c.id, name: c.name, start: 0, end: 1 }, "clip")} />
      {g.clip && (
        <>
          <Group title="Look">
            {slider("softness", "Softness", "Blurs the picture. Strips see only thin lines of it, so soft shapes and slow colours read better than fine detail", 0, 1, pct)}
            {slider("brightness", "Brightness", "100%: as the clip is", 0, 3, pct)}
            {slider("contrast", "Contrast", "Higher makes the middle tones deeper, so bright parts stand out (1×: as the clip is)", 0.5, 3, (v) => `${v.toFixed(2)}×`)}
            {slider("saturation", "Colour", "Colour strength: 0% is grey, 100% as the clip is. LEDs look paler than a screen, so a little more helps", 0, 2, pct)}
            {slider("black", "Black level", "Everything darker than this goes fully dark, so dark parts of a clip don't glow grey", 0, 0.5, pct)}
          </Group>
          <Group title="Placement">
            <Row label="Fit" hint="Fill covers the area and cuts off what sticks out. Whole shows all of it. Stretch pulls it to the area's shape">
              <Choice<MediaParams["fit"]>
                value={g.fit}
                options={[
                  ["fill", "fill"],
                  ["whole", "whole"],
                  ["stretch", "stretch"],
                ]}
                onChange={(v) => set({ fit: v }, "fit")}
              />
            </Row>
            {slider("zoom", "Size", "Size of the picture on the area", 0.1, 5, pct)}
            {slider("x", "Left / right", "Moves the picture", -1, 1, signedPct)}
            {slider("y", "Up / down", "Moves the picture", -1, 1, (v) => signedPct(v))}
            {slider("angle", "Turn", "Clockwise", 0, 360, (v) => `${Math.round(v)}°`, 1)}
            {yes("mirror", "Mirror", "The map is seen from above, the ceiling from below. Mirror it when text or a picture must read right from the floor")}
            {yes("tile", "Past the edges", "What shows around a picture that doesn't fill the area", "dark", "mirrored")}
          </Group>
          {moves && (
            <Group title="Playback">
              {slider("speed", "Speed", "1× is the clip's own speed. Below 0 plays backwards. Slow clips stay smooth: frames fade into each other", -2, 4, (v) => `${v.toFixed(2)}×`)}
              <Row label="At the end">
                <Choice<MediaParams["loop"]>
                  value={g.loop}
                  options={[
                    ["repeat", "start over"],
                    ["bounce", "play back"],
                  ]}
                  onChange={(v) => set({ loop: v }, "loop")}
                />
              </Row>
              {g.loop === "repeat" && slider("blend", "Hide the loop", "The end fades into the start over this many seconds, so you don't see where the clip starts over", 0, 10, (v) => `${v.toFixed(1)} s`, 0.1)}
              {seconds > 0 && (
                <>
                  <Row label="From" hint="Where in the clip to start">
                    <Slider defaultValue={0} value={g.start} min={0} max={1} step={0.001} onChange={(v) => set({ start: Math.min(v, g.end - gap) }, "start")} format={clock} />
                  </Row>
                  <Row label="To" hint="Where in the clip to end">
                    <Slider defaultValue={1} value={g.end} min={0} max={1} step={0.001} onChange={(v) => set({ end: Math.max(v, g.start + gap) }, "end")} format={clock} />
                  </Row>
                </>
              )}
              {yes("smooth", "Between frames", "Fade from each frame to the next, or switch at once (for pixel art and hard cuts)", "switch", "fade")}
            </Group>
          )}
          <Group title="Slide">
            {slider("drift", "Slide", "The picture slides over the area, mirrored at its edges so it never ends. Areas a minute; good for a still picture", 0, 10, (v) => `${v.toFixed(2)}/min`)}
            {g.drift !== 0 && (
              <Row param="drift_angle" label="Toward">
                <DirectionInput value={g.drift_angle} onChange={(v) => set({ drift_angle: v }, "da")} />
              </Row>
            )}
          </Group>
        </>
      )}
    </div>
  );
}
