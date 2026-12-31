# Helioma user guide

Helioma turns every LED strip in the house into one canvas. You draw the strips where they hang, make scenes,
and let modes, the sun, the weather and Home Assistant move the light through the day. It runs on one Windows PC
and sends Art-Net to SkyLight LightNodes.

This guide is for running Helioma in a house. For building it from source, see the [README](../../README.md).

1. [Install](#install)
2. [After a power cut](#after-a-power-cut)
3. [Map the strips](#map-the-strips)
4. [Scenes](#scenes)
5. [Modes](#modes)
6. [Inputs: location, weather and sensors](#inputs-location-weather-and-sensors)
7. [Live](#live)
8. [Home Assistant](#home-assistant)
9. [Colour and power](#colour-and-power)
10. [Updates and backups](#updates-and-backups)
11. [When something is wrong](#when-something-is-wrong)

## Install

1. Download `Helioma_<version>_x64-setup.exe` from the [releases](https://github.com/JeppePH/Helioma/releases)
   and run it. It installs for your Windows user only, in `%LOCALAPPDATA%\Helioma`, and needs no admin rights.
2. The installer asks once (a Windows admin prompt) to let the Helioma engine through Windows Firewall. Say yes:
   without it Helioma can't find the LightNodes, and other devices can't open Helioma. If you said no, run the
   installer again.
3. Start **Helioma** from the Start menu. It sits in the tray next to the clock. Closing the window only hides it;
   the lights keep running. The tray menu has **Restart engine**, **Open log folder**, **Close Helioma (lights keep
   running)** and **Stop engine and close**.

Helioma has two parts: the **engine**, a background process that makes the light and sends it to the nodes, and
the **window** you work in. The window watches the engine and starts it again if it stops.

The PC needs a network card on the same network as the LightNodes. The nodes come set to 2.0.0.x / 255.0.0.0, or
use the address you gave them.

## After a power cut

For the lights to come back by themselves after a power cut, three things must happen. **System > After a power
cut** checks the two that Windows controls:

- **The PC turns on by itself.** Set "power on after power loss" (often called *AC back* or *Restore on AC power
  loss*) in the PC's BIOS. Helioma can't check this.
- **Windows signs in by itself.** Use Microsoft Sysinternals **Autologon**. Helioma only checks it.
- **Helioma starts with Windows.** Switch on **System > Start with Windows** (or **Start at login** in the tray).
  It is off by default.

Helioma then restores what the lights were doing (on/off, brightness, scene, mode, zones) and fades in over about
1.5 seconds. The LightNodes hold their last picture until Helioma sends again.

## Map the strips

**Mapping** is where the strips go. Every change reaches the lights at once and is saved on its own. Ctrl+Z and
Ctrl+Y undo and redo.

The left side is the wiring, in two tabs:

- **Network**: pick the network card, **Scan now**, and **Add** the nodes that answer.
- **Nodes**: the nodes in the project. Each lists its 8 outputs with how full they are; click an output to send new
  strips there. Clicking an output also lights it white on the real LEDs, so you can find where it hangs.
  **+ Node by IP** adds a node that doesn't answer.
  A node's panel also shows its **Update speed**: how often the node itself refreshes its LEDs, which is not Helioma's
  frame rate. **Set** changes it on the node at once, without a restart, and the node keeps it. In timed mode use
  Helioma's frame rate (System > Power and output); in Sync mode set it lower, e.g. 30 Hz at 40 fps.

Three toolbar buttons each open a panel on the right. Press the button again to close it:

- **Spaces** (B): the buildings or floors. **+ New space**, then click two corners on the map. Strips inside the box
  belong to it. Pick a space to rename, move or resize it.
- **Zones** (Z): lights of their own over the scene, on the Live page and in Home Assistant. Select strips, then
  **+ New zone**, or **Add sel.** on an existing one. Each strip is in at most one zone. A zone can be hidden or
  locked while you work on the rest.
- **Floor plan**: put a drawing or photo of the room under the map, then measure a wall you know to set the
  scale (mm, cm or m).

To draw, pick **Strip**, **Matrix** or **Circle**, then click where it starts and click where it ends. A new strip
gets the pixels still free on its output. Set its pixel count and length afterwards in the panel on the right;
pixels per metre follows from those.

Select a strip to move it, turn it or change its length. The panel on the right has its patch (node, output,
start pixel), colour order, LED type, white balance and shape. **Pixel 0 at the other end** (R) flips its
direction. While a strip is selected it lights on the real LEDs: pixel 0 green, fading to white.

**Light** in the strip panel (or the ON/OFF pill on its row under Nodes) switches a strip off: it stays dark in
every scene and is left out of the power count, for a strip that is broken or not finished. Identify still lights
it. **Max brightness** caps one strip in every scene, to match a strip that is brighter than the others.

For many strips at once: **+ Strips** adds a row of parallel strips and patches them; drag a box or Ctrl-click to
select several and align, spread or **Auto-patch** them. **Walk the strips** lights each strip in turn and you
click where it really is. **Patch** (P) lists every output with its pixel ranges and universes, and the problems:
overlaps, strips past the end of an output, missing nodes.

**Test line** (T) checks that the strips hang where they are drawn. Draw a line across them on the map: the LEDs
under it light white on the real strips, so in the room the light should run in the same straight line. Drag the line
or its ends to try other spots; the strips follow as you drag. If a strip's light is out of line, drag that strip on
the map until it fits: it moves in 1 cm steps without snapping, and the arrow keys nudge it. **Width** sets how wide the line is, and **Other lights
off** keeps everything else dark meanwhile (untick it to let the scene play on). **Done** or Esc brings the lights back.

## Scenes

A scene is a stack of layers. Each layer is a generator (solid colour, colour temperature, gradient, noise,
chase, sparkle, sky, rain, lightning, fire, aurora, particles such as fireworks and snow, image or video) with a blend mode and opacity, and can cover only some zones. The scene open in **Scenes**
is always on the lights, so you see the real result as you edit. **+ Scene** starts empty, from what the lights
show now, or from a ready look.

**Image or video** plays your own picture or clip across the strips: add the layer, then drop a file on it. Strips see
only thin lines of the picture, so clips with large, slow shapes and strong colours work best (ink in water, clouds,
light leaks, slow abstract loops); faces and text get lost. **Soft and slow** turns nearly any clip into calm light.
Turn on **Mirror** if something must read the right way round from the floor.

To cut something out of the layers below, set a layer's blend to **subtract**: where the layer is bright, the light
below goes away, and where it is dark, the light below stays. Its colour doesn't matter. A chase set to subtract, for
example, is a dark gap running through the scene. Opacity sets how much is removed.

**Strips** (under the layers) gives each strip its own opacity in this scene, plus **M** (mute: dark in this scene)
and **S** (solo: when any strip is solo, only solo strips light). They are saved with the scene, so one scene can
darken a strip that another uses fully.

Most settings have a small **signal button**. Grey means set by hand. Click it to link the setting to a signal
(sun height, time of day, weather, a sensor); it turns blue and the setting follows the signal. Click the blue
button to shape the link: the range, a curve with points, invert, smoothing, pause or unlink. A curve on the time
of day wraps round midnight, for example "2200 K at 06:00, 5000 K at 13:00, 2000 K at 22:30".

A **palette colour can follow a signal** too: pick the colour on the bar in a gradient or noise layer and click the
signal button beside it. Then list colours along the signal, for example light blue at 20:00 and black at 22:00 on
the time of day, or blue at 0 °C and orange at 25 °C on the outdoor temperature. Each colour is reached at its value,
fading from the one before (or at once), and holds past the ends. The bar shows the colours along the signal and
where it is now.

The **Sky** generator shows the real sky: its colour follows the sun's height, the side of the house facing the
sun is lit warmer. Set where north is on the floor plan for it to know which side is which.
**Sun side** sets how much the side facing the sun stands out, **Night side** how bright the side facing away is.
Turn **Night** down to 0 % for a completely black night: the first blue then forms shortly before sunrise, turns to the
morning glow, and after sunset the same happens in reverse.
For clouds, add a **Noise** layer on top of the sky: give it two colours, dark grey and
white, set the blend to Multiply, and let its opacity follow the cloud cover if you want them to come and go with the weather.

## Modes

A mode runs the house through the day: a list of slots, each starting at a clock time or a sun event (dawn,
sunrise, noon, sunset, dusk, plus or minus minutes) on some or all weekdays. Each slot shows a scene, with an
optional brightness and a fade. A slot can show **another scene while a signal is above or below a value**, for
example "if cloud cover is above 80 %, show Cozy".

Pick a mode on **Live** to let it run. It runs until you pick something else there or in Home
Assistant. Picking a scene ends the mode: **Manual** lights up and the scene stays on until you pick another scene
or a mode. Only what you picked is highlighted, not the scene a running mode shows.

**Simulate a day** (Live, Scenes, Modes) plays any date, time and weather on the map and on the lights. **Why?**
explains what is showing and why. A simulation ends by itself 10 minutes after the window stops asking for it,
and **Back to now** ends it at once.

## Inputs: location, weather and sensors

- **Location**: search a city or use this PC's position. Sun times and clock slots use its time zone.
- **Weather**: cloud cover, temperature, rain, wind speed and gusts (m/s), wind direction, humidity. From
  Open-Meteo every 10 minutes, with MET Norway as a backup. Needs internet.
- **Sensors over MQTT**: set the broker, then add sensors by topic (wildcards `+` and `#`) and an optional JSON
  field. Each becomes a signal.
- **Master brightness** can follow a signal too, with the same link panel as a scene setting. It only dims, from the
  brightness set in Live and on the same scale: Live at 80 % and a signal at 60 % gives 48 %. Live shows this under the
  fader.

**Signals now** shows every signal with its age. A signal older than 3 hours is ignored. New readings glide in:
weather over about 2 minutes, sensors over about 4 seconds.

## Live

**Live** is the everyday page: the power button and brightness for the whole house, a card per zone with its own
power button and brightness, the fade time, what is running and why, the modes and the scenes. Changes apply at
once, like a wall switch.

A zone's brightness works on top of the house's: a zone at 50 % with the house at 80 % shows about 40 %. Zones
not touched stay on at full.

Other devices on the network can open Helioma at `http://<pc-name>:8080`. **System > Other computers** sets who
may: anyone on the network, anyone with a password, or only this PC.

## Home Assistant

Helioma does the lighting; Home Assistant only switches it: on/off, brightness, scene, mode, zones and spaces.

1. In Home Assistant, set up the MQTT integration with a broker (for example the Mosquitto add-on).
2. In Helioma, **Inputs > MQTT broker**: enter the same broker and tick **Home Assistant**.
3. Helioma appears in Home Assistant under **Settings > Devices** as **Helioma**, with:
   - a **light** for the whole house: on/off, brightness, the saved scenes as effects, and transition as the
     fade time;
   - a **light per zone**: on/off and brightness for that zone;
   - per space (building or floor): a **light** (on/off, brightness, its own scene as effect) and **scene** and
     **mode** pickers;
   - **Scene** and **Mode** pickers. Mode **Manual** means a scene was picked by hand; the scene picker reads
     **Set by the mode** while a mode runs;
   - a **Fade time** setting for changes that give no transition;
   - a **Running** sensor, and **Nodes online**, **Frame rate** and **Current**;
   - **Error**, **Warning** and **Info**, on while there is something to tell, each with a **reason** sensor that
     says what:

     | Level | What turns it on |
     | --- | --- |
     | Error | A node is offline, the project file can't be loaded, sending to a node fails, the network card's Art-Net port is taken, or Helioma crashed and was restarted (shown for 10 minutes) |
     | Warning | The frame rate is too low, weather data is missing, or a strip's patch is wrong |
     | Info | A node is dimmed to its power limit |

     Short dips don't count: a node must be gone for about 30 seconds, the frame rate low for 30 seconds and the
     weather missing for 5 minutes. The fps button in the top bar shows the same list.

A deleted zone or space disappears from Home Assistant, also when it was deleted while Helioma was off.

For a message on your phone, make an automation in Home Assistant (change the notify action to your phone). The
second trigger is for when Helioma or its PC stops, because then Helioma can't report anything itself:

```yaml
triggers:
  - trigger: state
    entity_id: binary_sensor.helioma_problem
    to: "on"
  - trigger: state
    entity_id: binary_sensor.helioma_problem
    to: "unavailable"
    for: "00:02:00"
actions:
  - action: notify.mobile_app_your_phone
    data:
      title: Helioma
      message: >
        {{ 'Helioma is not running'
           if trigger.to_state.state == 'unavailable'
           else trigger.to_state.attributes.reason }}
```

**Error** was called **Problem** up to 0.9.14 and keeps its entity id, so automations made for it still work. They now
react to errors only. Check the id on the device page if you renamed it.

## Colour and power

Under **System > Power and output**:

- **Frame rate**: how many pictures a second Helioma makes and sends to all nodes, 10 to 60 (default 40). It is separate
  from each node's own **Update speed** (Mapping, on the node). A node with 4 universes per output can show at most 48.
- **LED current per colour**: about 20 mA for WS2812B. With a power supply set on a node (Mapping, on the node: watts
  at the strips' voltage, e.g. 100 W at 5 V), Helioma dims that node's frame when its strips would draw more. Health
  shows amps and watts per node.
- **Idle current per LED**: what each LED's chip draws even when dark, about 0.5 to 1 mA for WS2812B (default 1).
  It counts in each node's draw and limit: 1,400 dark LEDs already take about 1.4 A.
- **Fine dim levels**: shows levels between the 256 steps by lighting a fixed share of neighbouring LEDs one step
  brighter (a quarter step: every fourth LED). Slow fades don't jump and very dim scenes still glow. The pattern never
  changes between frames, so it doesn't flicker. The whole colour steps together, so a dim warm white stays one clean
  tint along the strip instead of a mix of orange and white LEDs. Turn it off if you'd rather every LED shows exactly the same level.
- **White balance**: the most the red, green and blue LEDs may give. If warm white looks too pink, lower red or
  blue a little until it looks right. A strip from another batch can have its own balance (Mapping, the strip,
  **More > White balance > own**). The map keeps showing the colour meant, not the correction.

Brightness is perceptual: 50 % looks half as bright, which is about a fifth of the light.

## Updates and backups

**System > Updates** checks GitHub for a new version every 6 hours (or **Check now**). **Install** downloads it,
closes Helioma, installs it and starts it again in about a minute. The nodes hold their last picture meanwhile,
and the light state comes back. **Go back to an earlier version** installs an older release the same way.
Nothing installs without a click.

**System > Backups** keeps copies of the project; **Restore** puts one back. **File > Save** writes the whole
session (map, floor plan, scenes, modes, light state) to a `.helioma` file you can keep elsewhere; it holds no
passwords or PC settings.

## When something is wrong

| What you see | What to check |
| --- | --- |
| A node shows offline | Its power and network cable; that the network card picked under Network is the one on the node network; that the firewall rule exists (run the installer again). |
| Nothing found on **Scan now** | The network card, and that the PC has an address on the nodes' network. |
| A strip shows the wrong colours | Its colour order (Mapping, the strip, **More**). |
| A strip starts in the wrong place or overlaps another | **Patch** (P) lists overlaps and strips past the end of an output. |
| Lights dim on their own on one node | The node's power supply limit; health and Home Assistant show it under Info. |
| Frame rate below the target | The PC is too busy: lower **System > Power and output > Frame rate**; health and the Home Assistant **Warning reason** say so. |
| Weather shows an error | The PC's internet connection. The error says why; MET Norway is tried when Open-Meteo fails. |
| The window shows old screens after an update | Press Ctrl+F5 in the window. |

The engine log is in `%APPDATA%\Helioma\logs` (tray: **Open log folder**): one file a day, the last 14 kept.
