# Helioma

Desktop app that maps LED strips onto a 2D stage, renders layered generators, and sends the result to LED nodes
over Art-Net (sACN later). Built to run 24/7: the engine runs on its own, and the window is only a viewer.

Design proposal: https://claude.ai/artifact/W8rzaB5x4EDNybbBffnnLy

## Layout

| Folder | What |
| --- | --- |
| `engine/` | Rust engine: project model, per-pixel sampler, Art-Net output, ArtPoll discovery, health, HTTP API on :8080 |
| `artnet/` | Art-Net 4 packets (ArtDmx, ArtSync, ArtPoll, ArtPollReply), shared by the engine and the fake node |
| `tools/fake-node/` | Pretend LightNode for testing without hardware |
| `ui/` | React + TypeScript UI (Vite): stage, output controls, nodes, health |
| `desktop/` | Tauri desktop app: the window, a tray icon, start at login, and a watchdog that keeps the engine running |
| `examples/` | Example project files |
| `docs/` | Design notes |

## Install on the lighting PC

```
.\build-installer.cmd
```

builds `desktop\target\release\bundle\nsis\Helioma_<version>_x64-setup.exe` (engine, UI and desktop app in one
installer; installs for the current user, no admin rights). After installing:

- Start **Helioma** from the Start menu. It keeps running as an icon in the tray next to the clock. **Start at login**
  is an option in the tray menu and under **System > Start with Windows**, off by default.
- The **engine** is a separate background process that renders and sends Art-Net. The app starts it and checks it
  every 3 s; if it stops answering for about 9 s, or exits, it is started again. Closing the window only hides it;
  the lights keep running. Its log is in `%APPDATA%\Helioma\logs` (tray: **Open log folder**): one file per day
  (`engine-2026-12-16.log`), the newest 14 kept and at most 50 MB a day, so a long run can't fill the disk.
  `engine.console.log` only holds a crash's last words.
- Tray menu: Open Helioma, engine status (fps, pixels), Restart engine, Start at login, **Close Helioma (lights
  keep running)**, and **Stop engine and close**.
- After a restart of the PC, start Helioma again (or tick **Start at login**). For lights that come back by
  themselves after a power cut, Windows must also sign in by itself (Sysinternals **Autologon**) and the PC's BIOS must
  power on after power loss; **System > After a power cut** checks the first two. The engine also serves the UI on http://<pc>:8080, so a browser on the network can open it too.

## Updates and releases

**System > Updates** looks at the GitHub releases every 6 hours (or **Check now**) and shows a newer version with
its notes. **Install** downloads the setup .exe to `%APPDATA%\Helioma\updates`, closes Helioma, installs it
silently and starts it again (about a minute; the nodes hold their last picture, and the light state comes back).
**Go back to an earlier version** installs an older release the same way. Nothing is installed without a click. A
copy run from source (`dev.cmd`) updates with `update.cmd` instead. The repository must be public for this.

To make a release: set the same version in `engine/Cargo.toml`, `desktop/Cargo.toml`,
`desktop/tauri.conf.json` and `ui/package.json`, merge, then push a tag `v<version>` (or run the **Release**
workflow on GitHub with that tag). The workflow tests, builds the installer and publishes it as a release.

## Develop on Windows (one command)

```
git clone https://github.com/JeppePH/Helioma D:\Helioma    # once
cd D:\Helioma
.\dev.cmd -Watch
```

`dev.cmd` pulls the branch you have checked out, builds the engine, starts it in the background (log in
`logs\engine.log`), installs UI packages when they changed, starts the UI dev server (http://localhost:5173,
reloads by itself on UI changes) and opens it in the Helioma desktop window (`-Browser` to skip the window; the
first desktop build takes a few minutes). It closes an installed Helioma first so the two don't fight over the
engine. With `-Watch` it checks GitHub every 30 s and, when new
commits arrive, stops the engine, pulls, rebuilds and starts it again. It also restarts the engine if it exits.
Options: `-Branch main`, `-Interval 60`, `-Project D:\path\project.json`, `-NoPull`, `-Browser`.

It uses `npm.cmd` and runs PowerShell with `-ExecutionPolicy Bypass` for this script only, so the system's
execution policy does not need changing. Local edits are never overwritten: with uncommitted changes it skips the
pull and says so.

## Update to the latest version

```
cd D:\Helioma
.\update.cmd
```

(or double-click `update.cmd` in Explorer). It pulls the latest `main` from GitHub, shows what is new, installs UI
packages when they changed and builds the engine and the desktop app, without starting anything; start it as usual
with `dev.cmd`. A Helioma started from this folder by `dev.cmd` is stopped first so its files can be replaced.
Local edits are never overwritten: with uncommitted changes it stops and says so.
Options: `-Installer` (also build a new setup .exe), `-Branch <name>`, `-NoBuild` (only pull).

## Soak test

```
.\soak.cmd                  # 72 hours; --hours 24 or --minutes 15 for shorter runs
```

builds the engine in release mode and runs it against five fake LightNodes on 127.0.0.2 to 127.0.0.6 with 40 strips
and 7,000 pixels, like the first install, switching scenes every 10 minutes. It takes a sample every minute and
writes `soak-results\<date-time>\report.md` (pass or fail per check: no crashes or restarts, frame rate, late
frames, send errors, packets at the nodes, memory trend, render time; CPU for information) and `samples.csv` every
10 minutes, so a run stopped early still has a report. It uses port 18090 and its own data folder, so it can run
next to Helioma, but the two share the CPU; for clean numbers close Helioma first or run it on another PC. The engine runs as its own copy, `helioma-soak-engine.exe` in the results folder, so updating or restarting Helioma
during a run doesn't end it.

## Run it by hand

Needs Rust (https://rustup.rs) and Node.js 20+.

```
# Real nodes: edit examples/demo-project.json (node IP, universes per output), then
cargo run -p helioma-engine -- examples/demo-project.json

# No hardware: a fake LightNode on this PC (port 6455) and a project that points at it
cargo run -p helioma-fake-node
cargo run -p helioma-engine -- examples/fake-node-project.json

# UI, in another terminal
cd ui
npm install
npm run dev        # open the URL it prints
```

The project path you pass is remembered, so later starts need no argument. State (on/off, brightness, test
pattern) and settings (network card) are saved on every change in `%APPDATA%\Helioma` (`--data-dir` to change),
and restored after a restart, with a 1.5 s fade back in.

Your PC needs an address on the node network (LightNodes default to 2.0.0.x / 255.0.0.0). Pick that card under
**Map > Network and wiring > Network** so ArtPoll and output go out on it. With **All cards**, ArtPoll goes to
the broadcast address of every card.

### ArtSync

Off by default for every node: the LightNode runs in timed mode and shows the latest frame at its own rate. Tick
**ArtSync** for a node only when its DIP switches put it in Sync mode; Helioma then sends ArtSync after each frame.

## Workspaces

The UI has five workspaces, picked at the top: **Live**, **Map**, **Scenes**, **Modes** and **Settings**. The map always shows the
real colours the engine sends (polled from `/api/preview`).

**Saving.** Map changes (nodes, strips, zones, floor plan) wait for **Save** (Ctrl+S); **Preview on lights** sends them to the
lights at once before you save, and **Revert** drops them. Scenes, modes and settings save on their own half a second after a
change; Ctrl+Z / Ctrl+Y undo and redo everywhere. A scene open in Scenes shows on the canvas only, while the strips keep
playing what Live picked. **Show on strips** (at the top of the canvas in Scenes and Mapping) plays it on the strips too, with
a blue frame round the canvas; turning it off, or opening another page, gives the strips back to Live's choice.

### Map: nodes, outputs and fixtures

- **Floor plan** (toolbar): upload a drawing or photo of the room (PNG, JPEG, SVG, WebP; stored in the data folder, its
  place in the project). **Measure** a wall or door whose length you know and type its real length to scale the plan;
  **Stage to plan size** makes the stage cover it.
- **Walk the strips** (toolbar): each strip in turn (by zone, then wiring) lights white on the real LEDs for up to two
  minutes. Click where its data enters and along it to its end; the strip takes that shape, keeps its LED count and patch,
  and the next one lights. Back, Skip and Done in the bar.
- **Left: Rooms and zones** first (one zone per room or area), **Network and wiring** second.
- **Network and wiring: Network** at the top: the network card picker, **Scan now**, and every node that answers
  ArtPoll on that card with its IP, name and universes. **Add** puts a found node in the project with its own
  universe settings; nodes already in it show their name. **+ Node by IP** adds one that does not answer.
- **Network and wiring: outputs tree.** Each node lists its 8 outputs with a fill bar (pixels used of the output's
  capacity) and the fixtures on it. Click an output to make new fixtures go there.
- **Draw tools** (toolbar or keys): **S** strip (click points, snaps to 5 cm and to other strips' ends, Shift for 45
  degrees, double-click or Enter to finish), **M** matrix (under ⋯), **V** select. Rings in older projects still load and
  can be edited, but are no longer drawn new. The tool options bar sets LEDs/m
  and matrix/ring sizes. A new fixture is patched to the active output and continues after the last pixel on it.
  The draw label turns red when the strip has more pixels than the output has room for.
- **Select** a fixture to drag it, pull a corner handle to resize it (the LED count stays, the spacing changes), turn
  it with the round handle (Shift: 15° steps), or drag the blue squares to move a strip's corners. The inspector
  sets the exact length and turns by 90°. Arrow keys nudge, **R** reverses, Ctrl+D duplicates, Del deletes.
- **Content** (toolbar switch) draws the generated picture under the LEDs, so you can place strips on it.
  With **Identify on select** on, the selected fixture lights white on the real LEDs for 15 s.
- **Inspector** (right): patch, start pixel, **Pack output** (close gaps), pixel count, colour order, LED type and
  the shape settings. For a node: universes, ArtSync, a fix button when the node reports other universes, light its
  fixtures, flash the status LEDs on its board, rename it, open its web page in the PC's browser.
- Undo/redo (Ctrl+Z / Ctrl+Y) for every edit. Fixtures not yet on the lights are drawn grey.

#### Mapping at full scale

- **+ Strips…** adds a row of parallel strips in one go (count, length, LEDs/m, direction, spacing, every other
  one reversed, zone, LED type) and patches them over the nodes you tick, with a preview of the outputs used.
- **Several at once**: drag a box on empty space, Shift/Ctrl-click, Ctrl+A, or **Select** on a zone. Drag any of them
  to move them all; arrows nudge, Ctrl+D duplicates, R reverses, Del deletes. The inspector aligns (edges, centres),
  spreads (even, or a fixed gap), turns the group, sets zone, colour order and LED type, makes **copies in a row**,
  and **Auto-patch…**: strips one after another on outputs and nodes, in map order, filling each output or one
  strip per output, after what is already there. Pan with right-drag, Space-drag or Alt-drag.
- **Spaces** (toolbar, or B): a building or a floor, a box per space on the one map. Strips inside a box belong to it. Click a
  space to select it, beside them (or Esc) for none, double-click to zoom to it; this works the same in Mapping, Scenes and
  Live. Scenes tries the scene in one space at a time. Live has on/off and brightness for every space, and the mode and
  scene you pick go to the selected space, or to all of them. In Home Assistant each space has a light, a scene and a mode;
  dimming the house light sets every space. See `docs/decisions/0012-select-spaces-on-the-canvas.md`.
- **Zones**: each strip is in one zone, shown in its colour on the map. **Zones** in the toolbar (or Z)
  opens the list on the right, which stays open while you pick strips: **+ New zone** takes the selected strips and
  **Add sel.** puts them in an existing one. Hide or lock a zone to work on
  the rest. In a scene, a layer can cover only some zones (**Zones** chips under Covers).
  A zone has a light of its own that lies over the scene when turned on in Live or Home Assistant, such as work light at
  a desk: white or a scene, with its own brightness, and **Replace**, **Add** or **Multiply** for how it meets the scene.
  Off, the scene is back. It covers its strips, or an area (box or ellipse) drawn on the canvas that also cuts through
  strips; **Soft edge** fades it out past the edge. Where zones overlap, the upper one in the list is on top. See
  `docs/decisions/0011-zones-are-lights-over-the-scene.md`.
- **Patch** (toolbar, or P): every node and output with pixel ranges, universes and load, plus a list of problems
  (overlaps, strips past the end of an output, missing nodes, duplicate IPs). Click a row to select, double-click
  to show it on the map; **Pack** closes gaps on a node.
- **Files**: export the layout as JSON (nodes, zones, strips) or a CSV strip list for a spreadsheet; import a JSON
  (replaces the layout, scenes and modes stay) or a CSV (updates strips by name, adds new ones, makes zones by
  name). Nothing reaches the lights before Save.
- Checked with the first install's size: 5 nodes, 40 strips, 8,400 px, 80 universes; the engine renders a frame in
  about 2 ms, and the map only draws what is on screen.

### Scenes: the library

Scenes are saved in the project. **+ Scene** starts one empty, from what the lights show now, or from a ready look
(warm white, daylight, candle, clouds, fire, rainbow, sunset, night light). Pick a scene to edit its layers;
**Show on lights** puts it on the lights now. A scene used by a mode can't be deleted. **Strips** sets each strip's
opacity, mute and solo in that scene. In Map, a strip can be switched off (dark in every scene, out of the power
count) or given a max brightness.

### Modes: scenes through the day

A mode is a list of slots. A slot can start on some days only (every day, Mon–Fri, Sat–Sun or picked days), for example a
later morning at weekends. The day bar shows one weekday at a time (today first); drag the edge where a slot starts to move
it (a sun slot moves its offset). Clock slots and sun times use the site's **time zone** (set under Location; empty: the
engine PC's zone). Each slot starts at a clock time or a sun event (dawn, sunrise, solar noon, sunset, dusk,
plus or minus minutes) and shows a scene until the next slot starts, with an optional brightness and a crossfade
time. The day bar shows the whole day with a marker for now. Set the location (latitude, longitude) for sun times.
Pick the mode on **Live** (or in Home Assistant) to run it. The last pick stays on: a mode runs until another mode or
a scene is picked, and a picked scene ends the mode (**Manual**) and stays until something else is picked.

### Day simulator

**Simulate a day** (on the map in Live and Scenes, and next to a mode in Modes) shows what the lights would do at any
date, time and weather, on the map and on the lights alike (in Scenes on the lights only with **Show on strips**). An amber frame
marks the map while it simulates; **Back to now** returns the lights to real time with a short blend.
The bar under the map has a date, a 24-hour scrubber (night, twilight and day from the site's sun times, with the
mode's slots under it), Play at 1, 2 or 5 minutes per day, weather presets (clear, cloudy, rain, storm, snow, windy),
sliders for the weather and each sensor, and a mode picker. **Why?** explains the moment: mode, slot and scene, a
weather or sensor scene that took over, brightness, and every linked setting with its signal value. In Scenes it
plays the open scene through the day (no mode), so day curves can be checked at 06:30 or in January.
Under the scrubber, **the day at a glance** shows each zone's light every 5 minutes for that date, mode and weather;
click it to jump there.
The engine keeps a simulation in memory only and never changes the real state (mode, scene, brightness). It ends by
itself 10 minutes after the window last asked for it (window closed, PC asleep), so the house never stays in a
simulated time. Leaving Live or Scenes also ends it.

### Settings: weather, sensors, Home Assistant, power, access, backups

Signals are live numbers the light can follow:
- **Weather** (switch on in Settings; needs the location and internet): `weather.cloud_cover`, `temperature`,
  `precipitation`, `wind_speed` and `wind_gusts` (m/s), `humidity`, `code` (WMO), `is_day`, from Open-Meteo every 10 minutes.
- **Sun height**: `sun.elevation` in degrees, every 5 seconds.
- **Time of day**: `time.hour` (7.5 = 07:30, site time), every 5 seconds.
- **Sensors over MQTT**: set the broker in Settings (stored in settings.json, not the project), then add sensors:
  topic (wildcards `+` and `#`), optional JSON field (`illuminance`, `battery.level`), unit. Each becomes
  `sensor.<id>`. Payloads can be a number, ON/OFF/true/false, or JSON.
- **HTTP**: `PUT /api/signals/sensor.name` with `{"value": 12}` from any script or Home Assistant automation.

A signal older than 3 hours is ignored. On the lights, a new reading glides in instead of jumping: weather over about
2 minutes (it only updates every 10), sensors and HTTP over about 4 seconds; the clock and the sun are already smooth.
Signals steer the light in three places:

- **Follow…** under a layer in Scenes: any number of the layer (opacity, colour temperature, speed, density, size…) follows
  a signal's range, for example "temperature from 2400 K at sunset to 5000 K with the sun high". Old layer bindings move
  onto their layer when a project loads. **Curve** turns the straight range into points, for a shape through the day:
  "2200 K at 06:00, 5000 K at 13:00, 2700 K at 20:00, 2000 K at 22:30". Curves on the time of day wrap round midnight.
  The look **White through the day** starts a scene with this curve.
- **Master brightness follows** in Settings: a signal's range onto the master brightness (eased over about 1.5 s), for
  example "more daylight in the room, dimmer LEDs". Brightness can use a **Curve** too; the preset **Dimmer late in the
  evening** is full in the day, 60 % at 21:00 and 25 % at night. The link multiplies with the brightness set in Live, on
  the same perceptual scale, and Live says so under the fader: "Dimmed to 48% by sun height (60%)". Links saved before
  project version 3 gave a share of the light; they are converted when a project loads (50 % becomes 73 %), so the
  lights stay as bright at the ends and points of each link.
- A mode slot can show **another scene while a signal is above or below a value** ("if cloud cover is above 80 %, show
  Cozy").

**Power and output** (Settings): LED current per colour (WS2812B about 20 mA), idle current per LED (about 1 mA, drawn
even when dark), and dithering. Each node can have a power supply in watts at its strip voltage (Map, on the node); a
frame that would draw more, idle current included, is dimmed on that node only, and health shows amps and watts per
node. Brightness is perceptual (50 % looks half as bright, about a fifth of the light), and dithering gives
levels between the 256 steps by lighting a fixed share of neighbouring LEDs one step higher. The pattern doesn't change
between frames, so dim scenes don't flicker.

**Other computers** (Settings): anyone on the network (default), with a password (HTTP basic auth, any user name, so
scripts can send it), or only this PC. This PC is always let in. On Windows the remote password and the MQTT password
are stored encrypted for the Windows user (DPAPI).

**Backups** (Settings): a copy of the project from before every map Save, and every 30 minutes while scenes and modes
change, in `%APPDATA%\Helioma\backups` (the last 20). **Restore…** puts one back on the lights and in the editor.

### Sessions (File menu)

A session file (`*.helioma`) is the whole setup in one file: map, patch and zones, scenes, modes, inputs and follows,
power, the floor plan picture, and what the lights are doing (on, brightness, scene, mode). This PC's settings (network
card, MQTT broker and passwords, remote access) are not in it, so a session file never carries a secret and can be
moved to another PC.

- **File > Open session…** (Ctrl+O) and **Recent**: the native Open dialog. The current project goes to Backups first,
  then the lights switch to the opened session. A plain project `.json` (an old `project.json`, a backup, an example)
  opens too. Helioma asks first when the session has changes not in its file, or the map has unsaved changes.
- **Save session** writes to the open session's file; **Save session as…** picks a new one (native Save dialog).
- The dot after the session name in the top bar (and the window title) means it changed since it was saved to its file.
- Clips for Image or video layers are too large for the session file. They stay in `%APPDATA%\Helioma\media`; on another
  PC, copy that folder along or add the files again. A layer whose clip is missing stays dark, and Health says which.
- Helioma always runs from its working copy in `%APPDATA%\Helioma`, saved on every change; the session file is only
  written on Save. So after a restart Helioma is exactly where it left off, with the same session name, even if the
  session file sits on a USB stick that is gone.
- In a browser on another computer the menu offers **Download session file** and **Load session file…** instead: other
  computers cannot pick file paths on the Helioma PC.

### Home Assistant

Turn on **Home Assistant** under the MQTT broker in Settings (use the broker Home Assistant uses, with its MQTT
integration set up). Helioma announces itself with MQTT discovery and appears as the device **Helioma** with:

- a light (`light.helioma_light`): on/off, brightness, the saved scenes as effects; `transition` sets how long
  that change fades (scene crossfade, dimming and on/off all fade)
- `number.helioma_fade_time` (config): the fade for changes that send no transition, such as the Scene picker;
  the same as **Fade** on the Live page (default 1 s)
- `select.helioma_scene` and `select.helioma_mode` ("Manual": no mode runs, the picked scene stays; the scene picker
  reads "Set by the mode" while a mode runs)
- `sensor.helioma_running`: what shows now and why, for example "Sunset (Home, until 23:00)"
- health (diagnostic): `binary_sensor.helioma_problem` (a node offline, frame rate low, a node power limited, the
  project file not loaded, the weather not fetched; the offline nodes as an attribute),
  `sensor.helioma_problem_reason` (what is wrong in words, e.g. "Node Kitchen (192.168.1.201) offline: no answer for
  2 min", or "OK"; ready for a notification), `sensor.helioma_nodes_online`, `sensor.helioma_fps`,
  `sensor.helioma_current` (A)

Home Assistant only sets state (decision 0002). A scene or mode picked there stays on until something else is
picked, like on Live. Topics: `helioma/light/set` (JSON), `helioma/scene/set`, `helioma/mode/set`, `helioma/fade/set` (seconds),
states under `helioma/*/state`, availability on `helioma/status` (last will "offline"). Names, not ids, are sent, so
renaming a scene or mode updates the entities. Turning the switch off removes the entities.

### Layers and generators (pixel mapping)

Every layer draws onto the 2D stage, and every LED takes the colour at the spot where it sits: moving a strip on
the map changes what it shows. A layer covers the whole stage, or a box you place on the stage: drag it to move,
pull a corner to resize (Shift keeps its shape), turn it with the round handle, or use **Fit to fixture** / **All
fixtures**. LEDs outside a layer's box don't see that layer. Effects that run along strips (chase, or a gradient or
noise set to run along the strip) follow the wiring instead, limited to the box.

A scene is a stack of layers. Each layer has a generator, a blend mode (normal, add, multiply, screen, max, subtract) and an
opacity. **Subtract** removes the layers below where this layer is bright, whatever its colour. The generators are below, each with many settings; **+ Layer** offers each with ready presets.

- **Solid** colour, and **White** by colour temperature (Kelvin).
- **Gradient**: any number of colour stops (click the bar to add one, drag to move, palette presets, reverse,
  hard edges), shape linear / radial / angular / diamond, direction, centre, size, offset, repeat
  (clamp / repeat / mirror), speed, and across the area or along each strip. Rainbow is a gradient preset.
- **Noise** (was Clouds): colour palette, style (smooth / turbulent / ridged), size, detail (octaves), roughness,
  detail step, stretch, contrast, balance, variation (seed), evolve speed, drift direction and speed, and a fade
  towards one side. Fire (a simple one; see **Fire** below), aurora mist, water, lava and candle flicker are noise presets.
- Any colour in a gradient, noise, fire or aurora palette can **follow a signal** (time, sun, weather, a sensor): a list of colours
  at values of the signal, with fades between them. Without a value the colour's own setting shows.
- **Chase**: colour, background, speed, width, count, softness, direction.
- **Sparkle**: colour, background, density, speed, decay.
- **Rain**: rain on a window. **Intensity** goes from a few drops trickling down with a wet trail to hard rain with
  fast streaks and splashes; it can follow a signal, such as Rain/snow from the weather. **Showers** lets the rain
  ease off and build up again on its own, every so many minutes. Also drop size, trail, splashes, speed, colours of
  the drops and the glass, and the way it falls: across the area, or along each strip. The premade scene **Rain** goes from
  drops to hard rain and back every 5 minutes.
- **Lightning**: strikes at random moments, dark in between, so it goes over other layers (a new one is set to add).
  A bolt creeps across the room, strikes, flickers and glows out, and lights the sky around it; some strikes stay in
  the clouds. It runs from strip to strip, lighting the strips along its path whole, or across the area as a thin
  drawn bolt for strips that hang close together. Settings: strikes per minute (can follow a signal), share of bolts, sky
  flash, flicker, afterglow, build-up, colours, width, branches, jagged, direction, and a storm that eases off and
  builds up in step with a Rain layer's showers. A lightning layer never flashes more than three times in a second, the limit
  in WCAG 2.3.1 for people with photosensitive epilepsy; lower **Sky flash** to keep the flashing off most of the room.
  The premade scene **Thunderstorm** has rain and lightning together.
- **Fire**: flames that rise from one side of the area (or from one end of each strip), speed up on the way, tear
  loose at the tips, cool and burn out. **Height**, flame width, **Wildness** (calm to whipping), sparks, embers,
  speed, colours, the way it rises, how much of the side burns (a campfire in the middle) and **Wind**, which leans
  the flames. The settings and the colours can follow signals. In project files it is called `flames`.
- **Image or video**: your own picture or clip. Drop a file on the layer (MP4, MOV, WebM, MKV, GIF, JPEG, PNG, SVG);
  Helioma converts it once and keeps it with the other clips on this PC, up to 640 pixels wide, 30 frames a second and
  20 minutes for a video. **Look**: softness (strips show soft shapes better than fine detail), brightness, contrast,
  colour, black level. **Placement**: fill / whole / stretch, size, position, turn, mirror (a ceiling is seen from
  below), and dark or mirrored past the edges. **Playback**: speed (also backwards), start over or play back and forth,
  **Hide the loop** (the end fades into the start), which part plays, and fading between frames. **Slide** moves a
  picture over the ceiling without an end. Most settings can follow a signal.
- **Particles**: sparks that shoot out, fall and fade, as one of four effects. **Fireworks**: rockets rise and burst as
  balls, balls with trails, golden willows, palms, rings or crackling stars (or mixed). **Shooting stars**: meteors with
  a train that glows on. **Snow**: near and far flakes that sink and sway. **Embers**: glowing sparks that rise from one
  side, flicker and cool. **Amount** goes from none to a grand finale and can follow a signal, such as the time. **Glow**
  lights up the strips around a burst, so it shows where strips hang far apart. **Gravity** at 0 % shows bursts as
  seen from right below, which suits a ceiling. Also colours, background, size, trail, crackle, speed, direction and
  wind, across the area or with a show of its own on each strip. The premade scene **New Year's Eve** plays fireworks
  with a grand finale from midnight to 00:20.
- **Aurora**: northern lights. Curtains of light hang across the area, wave and fold over themselves, with rays running
  up through them. **Activity** goes from a calm, even arc to a dancing storm; it can follow a signal. **Outbreaks**
  lets it calm down and break out again on its own, every so many minutes. The colours run from the lower edge of a
  curtain to the tips of its rays. Also number of curtains, height, folds, rays, size, speed, sky colour and glow, and
  where it is seen from: from the side, with the way the rays point, or from right underneath, with the rays meeting
  in one point. The premade scene **Northern lights** has an outbreak every 8 minutes.
- **Sky**: the real sky outside. Its colours follow the sun's height (night blue, dawn and dusk glow, daylight);
  the side of the house facing the sun is brighter and warmer. Settings: sun side,
  night side (brightness of the side facing away from the sun; at night every side),
  night brightness (0 %: completely black, with blue only around sunrise and sunset), contrast (sun side vs shade side), sun width (narrow patch to all round),
  colour strength, dawn and dusk glow, warmth and brightness; all of them can follow a signal. It needs the location (Inputs) for the sun and
  **north on the plan** (Mapping › Floor plan: drag the dial so N points north). Signal `sun.azimuth` gives the
  sun's direction (degrees from north). The look **Living sky** is a scene with just this layer.
  For clouds, put a Noise layer on top: colours from dark grey to white, blend Multiply, and its opacity following
  the cloud cover.

Projects saved with the old generators (rainbow, clouds, fire, breathe) still load, converted to the new ones.

### Live

On/off, brightness, what runs now and why, the mode, the saved scenes and the engine's health.

## HTTP API

| Route | What |
| --- | --- |
| `GET /api/health` | Frame rate, frame time, jitter, dropped frames, memory, uptime, per-node status, warnings |
| `GET /api/project` | The project the lights show now |
| `PUT /api/project` | Validate, apply and save a project (`?save=false`: live edit, apply without saving) |
| `GET /api/project/saved`, `POST /api/project/revert` | The saved project; drop live-edit changes |
| `POST /api/project/check` | Errors and warnings (overlaps, pixels past an output) for a draft, without applying it |
| `POST /api/identify` | `{"fixture": "strip1"}`, `{"fixtures": ["strip1", "strip2"]}` or `{"node": "node1"}`, optional `"seconds"`: light it white while the rest keeps playing. `{"line": {"from": [0, 50], "to": [300, 50], "width": 5, "others_off": true}}` (cm) lights the LEDs under a line on the map |
| `POST /api/node-tools/{ip}/locate` | `{"on": true}`: flash the status LEDs on the node's board (ArtAddress); `locating` in `/api/discovery` says whether it does |
| `POST /api/node-tools/{ip}/rename` | `{"short_name": "Kitchen"}`: write a name into the node (ArtAddress) |
| `GET/PUT /api/state` | On/off, brightness (0-1), `scene_id` (saved scene), `scene` (free look), `mode` (id or null), `fade` (s); `zone_lights` (per zone id: `on`, `brightness`, `kelvin` or `scene_id`, `blend`: `normal`, `add`, `multiply`); PUT takes any subset and saves at once |
| `GET /api/signals` | All signals with value, unit, source and time, plus weather and MQTT status |
| `PUT /api/signals/{name}` | `{"value": 12, "unit": "lx"}`: push a sensor value |
| `GET /api/schedule` | The running mode, its current and next slot, today's sun times |
| `GET/PUT/DELETE /api/simulate` | Day simulator: `{"at": "2026-06-21T18:30", "mode": "home", "signals": {"weather.cloud_cover": 90}}` puts what the lights would do then on the lights (and the map); the real state is not changed. Memory only; ends 10 min after the last PUT. GET returns the slot, scene, signals and brightness behind it |
| `POST /api/simulate/glance` | `{"date": "2026-06-21", "mode": "home", "signals": {…}}`: each zone's colour every 5 minutes (`rrggbb` per step) |
| `GET /api/simulate/timeline` | `?date=2026-06-21&mode=home`: sun times and which slot runs when (minutes after midnight) |
| `GET /api/preview` | Binary: the colour of every mapped pixel, per fixture, for the live map |
| `POST /api/content` | `{"scene": …, "cols": 200}`: binary image of the stage content (the scene on the lights when `scene` is left out; the simulated scene while simulating) |
| `GET /api/interfaces` | IPv4 network cards |
| `GET/PUT /api/settings` | `{"interface": "2.0.0.1"}` or `null` for all cards; `{"mqtt": {"host", "port", "username", "password"}}` or `null` (password masked in GET) |
| `GET /api/discovery` | Nodes that answered ArtPoll, with universes and online state |
| `POST /api/discovery/scan` | Clear the list and send ArtPoll now |
| `GET/PUT /api/floorplan` | The floor plan picture (PUT the file with its content type) |
| `GET /api/backups`, `GET /api/backups/{name}` | Project backups, newest first, and one of them |
| `GET /api/session` | The session: file path, name, `changed` since saved to the file, recent files |
| `POST /api/session/save` | `{}` saves to the session's file; `{"path": "…"}` saves as (this PC only) |
| `POST /api/session/open` | `{"path": "…"}`: open a session or project file (this PC only) |
| `GET /api/media`, `POST /api/media`, `POST /api/media/{id}/frames?at=N`, `POST /api/media/{id}/done` | The clips for Image or video; add one (see `engine/src/media_api.rs`) |
| `PUT /api/media/{id}`, `DELETE /api/media/{id}`, `GET /api/media/{id}/poster` | Rename or delete a clip; a picture of it |
| `GET /api/session/file`, `POST /api/session/load` | Download the session file; upload one (the body is the file) |
| `POST /api/session/forget` | `{"path": "…"}`: take a file off the recent list |

`PUT /api/project?backup=false` saves without a backup (scenes and modes saving on their own; a backup is still made every
30 minutes). `PUT /api/settings` also takes `{"remote": "open" | "password" | "off"}` and `{"remote_password": "…"}`.

## Tests

```
cargo test            # includes an end-to-end run against fake nodes on 127.0.0.1 and 127.0.0.2
cd ui && npm test && npm run build
```

## Status

- [x] Milestone 0: Art-Net output of a test pattern, map view
- [x] Milestone 1: ArtPoll discovery, network card picker, fake node, health panel, state restored after restart,
  ArtSync per node (default off)
- [~] Milestone 2: nodes by IP with node tools, fixtures (strip, matrix, ring) per output, draw/move/reshape on the
  map with snapping, identify, undo, Save and live edit, live colours on the map
  (next: arrays, floorplan image, walk pixels)
- [x] Layers and generators with blend modes, opacity and areas on the stage; saved scenes with crossfades
- [x] Modes: clock and sun slots, the last pick stays on
- [x] Inputs: weather, sun height, MQTT and HTTP sensors, bindings, slot alternatives
- [x] Home Assistant over MQTT discovery: light, scene, mode, running sensor
- [x] Full-scale mapping: zones, multi-select, align/spread, rows of strips, auto-patch, patch overview, CSV/JSON
- [x] Milestone 3: Tauri desktop app, engine supervised, autostart, tray, installer (built and run on Linux; Windows installer to be tried on the server)
- [ ] Later: scenes library, colour pipeline and power budget, inputs and modes
