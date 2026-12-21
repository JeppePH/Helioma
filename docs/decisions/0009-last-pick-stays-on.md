# 0009: The last pick stays on

Date: 2026-12-21 · Decided by: Jay · Supersedes the "until timeout or resume" part of 0002 and the "follows the
house" choice of 0007

## Decision

- A scene or mode picked on Live or from Home Assistant stays on until something else is picked there. Picking a
  scene ends the running mode; there is no timed pause, hold time or Resume any more.
- **Follow the house** is gone. A scene or mode picked for all spaces (the house) plays in every space, also in one
  that had its own; one picked for a single space changes only that space, until the next pick for all of them.
  Brightness, on/off and Manual for the house leave the spaces' own picks alone.
- With no mode running the mode is called **Manual**, on Live and in Home Assistant.
- Only what was picked is highlighted. The scene a running mode shows is named ("Now playing", the Running sensor)
  but not marked as picked, so it can itself be picked to keep it on.
- A mode that an older version had paused does not come back after the update; its scene stays.

## Why

A picked scene that gave way to the mode after two hours was a surprise, and a highlighted scene next to a running
mode hid which of the two was in charge.
