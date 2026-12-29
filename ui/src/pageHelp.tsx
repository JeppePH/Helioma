import type { CanvasHelp } from "./map/MapCanvas";

/** Help for the Scenes page, behind the ? in the canvas corner. */
export const SCENES_HELP: CanvasHelp = {
  title: "Scenes",
  storageKey: "showScenesHelp",
  content: (
    <ol>
      <li>
        Pick a scene on the left, or make one with <b>+ Scene</b>. Edits
        save on their own; <span className="kbd">Ctrl</span>+
        <span className="kbd">Z</span> undoes.
      </li>
      <li>
        The scene shows on the canvas only, and the strips keep playing what
        Live picked. <b>Show on strips</b> at the top puts it on the strips too,
        and a blue frame marks the canvas while it is on. Turn it off, or go to
        another page than Scenes or Mapping, and Live's choice is back.
      </li>
      <li>A scene is a stack of layers, each with a generator.</li>
      <li>
        A layer can cover every strip or only some zones. Place its content over
        the whole space, around the strips, or as a box you drag, resize and
        rotate here. A box snaps to the edges and centre of the space and to
        other layers' boxes; hold <span className="kbd">Ctrl</span> while
        dragging to place it freely.
      </li>
      <li>
        With several spaces, you try the scene in one of them. Click another to
        move it there; the others keep playing. Double-click a space to zoom to
        it. To play a scene everywhere, pick it in Live.
      </li>
      <li>
        The small signal button beside a setting lets it follow the sun, the
        weather or a sensor.
      </li>
      <li>
        <b>Simulate a day</b> shows another time, date or weather, on the
        strips too while <b>Show on strips</b> is on.
      </li>
      <li>
        The eye button shows the generated picture under the LEDs.
      </li>
    </ol>
  ),
};

/** Help for the Live page, behind the ? in the canvas corner. */
export const LIVE_HELP: CanvasHelp = {
  title: "Live",
  storageKey: "showLiveHelp",
  content: (
    <ol>
      <li>
        Turn the lights on or off and set the brightness. The fade time applies
        here and to Home Assistant.
      </li>
      <li>
        Live decides what plays: a <b>Mode</b> runs scenes by time of day, or
        pick one of the <b>Scenes</b> to keep it on. Live and Home Assistant
        always win. Opening Live turns off <b>Show on strips</b>, so the scene
        you were working on makes way for Live's choice. The line at the top of the canvas says what plays and who set it.
      </li>
      <li>
        <b>Zones</b> are lights of their own over the scene, such as work light
        at a desk. Turn one on for white or a scene, and choose if it replaces,
        adds to or multiplies what is under it. Off, the scene is back. Turning
        all lights off turns the zones off too. Each zone is also a light in
        Home Assistant.
      </li>
      <li>
        <b>Simulate a day</b> shows another time, date or weather, on the map
        and the lights.
      </li>
      <li>The canvas always shows what the lights send.</li>
    </ol>
  ),
};
