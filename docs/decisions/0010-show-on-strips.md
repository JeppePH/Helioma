# 0010: The working scene reaches the strips only when asked

Date: 2026-12-22 · Decided by: Jay · Supersedes "while a scene is open in Scenes it plays" in 0008

## Decision

- Opening or editing a scene leaves the strips on Live's choice. **Show on strips**, a button at the top of the canvas
  in Scenes and Mapping, puts the open scene on them. It is off at start and never remembered.
- While it is on the canvas has a blue frame and the line at the top says the working scene plays and what comes back.
- Opening Live (or any page but Scenes and Mapping) turns it off, so Live always shows Live's choice. A pick from Home
  Assistant turns it off too; edits don't take the strips back.
- With the button off, the Scenes canvas shows the open scene as the strips would show it, and says "on the canvas only"
  and what the strips play. Mapping and Live keep showing what the strips really get.
- Simulate a day in Scenes follows the button: canvas only while it is off.

## How

The engine draws the canvas-only scene (`engine/src/draft.rs`, `/api/preview?scene=`) with the same code as the frame
loop, outside it. The UI still never renders light itself.
