# 0011: Zones are lights over the scene

Date: 2026-12-28 · Asked for by: Jay · Replaces the "Zones" part of 0005

## Decision

A zone used to be a dimmer on some strips. It is now a light of its own, laid over what its space shows, like a layer
in Photoshop but switched like a lamp. Example: warm white work light around a desk while the room runs its mode.

- **On/off.** Off (the default), the zone does nothing and the space's scene or mode shows. On, its light fades in over it.
- **Light.** White with a colour temperature, or a saved scene (drawn in the space's box, as always).
- **Blend.** Replace (instead of the scene), Add (on top of it) or Multiply (a filter over it).
- **Mask.** The strips in the zone, or a box or ellipse drawn on the canvas, which covers every strip that runs through
  it. A soft edge (cm) fades the light out past the edge, onto the strips around it, within the same space.
- **Order.** Zones may overlap through areas and soft edges; the first in the list is on top. A strip is still in at most
  one zone.
- **Separate.** Brightness, scene, mode and on/off of the space, the house's brightness and scene, and dimming by signals do
  not change a zone. Turning the whole house off turns its zones off; one can then be turned on by itself.

The mask is part of the map (project file). What the zone does (on, light, brightness, blend) is state, kept in
`state.json` and set from Live or Home Assistant, where a zone is a light with colour temperature and scenes as effects.

## Consequences

- Off no longer means dark. To keep a zone's strips dark, turn it on at brightness 0 with Replace.
- The old per-zone dimmer levels (`zones` in `state.json`) are not read: after the update every zone is off.
- The day simulator leaves zones that are on alone, and the Scenes canvas shows a scene without them.
- How much of each zone a pixel gets is worked out once per map change (`engine/src/zones.rs`), not in the frame loop.
