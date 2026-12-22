# 0008: Live decides what plays

Date: 2026-12-21 · Decided by: Jay · "While a scene is open in Scenes it plays" is superseded by 0010

## Decision

- **Live** (or Home Assistant) is the only place that decides what plays in the long run: a fixed scene or
  a mode, for the house and for each space. Live and Home Assistant always overrule everything else.
- **Scenes** and **Modes** are editors. While a scene is open in Scenes it plays (so edits show on the
  strips), and a mode can be previewed in Modes. Leaving the page gives the lights back to Live's choice.
  An editor never changes Live's choice and never pauses its mode.
- The editor's preview lives in engine memory only (`/api/editor`), never in `state.json`. The UI renews it
  every few seconds; without renewals it ends by itself after 12 s, so a closed or crashed UI can't leave
  the lights on a draft.
- A scene, mode or on/off change from Live or Home Assistant ends a preview at once. The page's renewals
  don't take the lights back; only opening or editing a scene again does.
- The state remembers who made the last choice (`by`: Live or Home Assistant), and every canvas shows a
  "Now playing: <scene> · <mode or editor> · set by <who>" line for the picked space.

## Why

It was hard to tell what controlled the lights: opening a scene in Scenes put it on the lights for good
and paused the running mode. One owner for the long-run choice makes the house predictable.
