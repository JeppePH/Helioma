import type { CanvasHelp } from "./map/MapCanvas";

/** Help for the Scenes page, behind the ? in the canvas corner. */
export const SCENES_HELP: CanvasHelp = {
  title: "Scenes",
  storageKey: "showScenesHelp",
  content: (
    <ol>
      <li>
        Pick a scene on the left, or make one with <b>+ Scene</b>. The scene you
        open plays on the lights while you are here, so edits show at once and
        save on their own; <span className="kbd">Ctrl</span>+
        <span className="kbd">Z</span> undoes. When you leave Scenes, the lights
        go back to what Live picked.
      </li>
      <li>A scene is a stack of layers, each with a generator.</li>
      <li>
        A layer can cover every strip or only some zones. Place its content over
        the whole space, around the strips, or as a box you drag, resize and
        rotate here.
      </li>
      <li>
        Every space draws the scene inside its own box. On "All spaces" the
        scene repeats in each space without a scene or mode of its own.
      </li>
      <li>
        The small signal button beside a setting lets it follow the sun, the
        weather or a sensor.
      </li>
      <li>
        <b>Simulate a day</b> shows another time, date or weather, on the map
        and the lights.
      </li>
      <li>
        The canvas always shows what the lights send. The eye button shows the
        generated picture under the LEDs.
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
        always win; Scenes and Modes only borrow the lights while you have them
        open. The line at the top of the canvas says what plays and who set it.
      </li>
      <li>
        <b>Zones</b> turn each zone on or off and dim it on top of the whole
        house. Each zone is also a light in Home Assistant.
      </li>
      <li>
        <b>Simulate a day</b> shows another time, date or weather, on the map
        and the lights.
      </li>
      <li>The canvas always shows what the lights send.</li>
    </ol>
  ),
};
