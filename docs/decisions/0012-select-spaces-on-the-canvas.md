# 0012: Spaces are selected on the canvas, and each has its own brightness

Date: 2026-12-29 · Decided by: Jay · Changes 0007 (house brightness, space picker)

## Decision

- A space is a canvas for content, and all of them lie on one map. The "All spaces" dropdown in the top bar is gone.
- A click in a space selects it. A click beside them, or Esc, selects none, which means all. A click never moves the
  view; double-click zooms to the space. A project with one space has nothing to select.
- **Scenes** always tries the scene in one space; a click on another moves it there. To play a scene everywhere, pick it
  in Live. **Modes** previews in all spaces and lists what runs in each.
- **Live** shows on/off and brightness of every space at once. There is no brightness for all, only one on/off for
  everything. The mode and scene cards are about the selected space, or all of them.
- **Home Assistant** keeps its entities. The house light's brightness sets every space's and reports the average of those
  that are on, like a light group.
- A slot of a mode that sets a brightness sets it in the spaces the mode runs in.

## How

`LightState.brightness` is what was last set for the whole house. It no longer multiplies: each space's own brightness is
all that counts, also while the space shows the house's scene. `outside` holds the brightness of strips in no space once
it is set apart. `state.json` and session files carry a `version`; older ones have the house's brightness multiplied into
the spaces that followed it, once, so the lights look the same after the update.

## Why

The dropdown was a second way to navigate next to the canvas. Two brightnesses on top of each other made it hard to see
why a space was dim.
