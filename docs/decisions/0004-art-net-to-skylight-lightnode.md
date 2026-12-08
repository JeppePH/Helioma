# 0004 Output: Art-Net 4 unicast to SkyLight LightNodes, with ArtSync

Date: 2026-12-08 · Status: accepted

**Decision.** Art-Net 4 is the primary output. One ArtDmx per universe, unicast per node, then ArtSync. Patch model
and universe math follow the LightNode firmware (8 outputs, 1-4 universes per output, 170 RGB pixels per universe).
sACN comes after v1.

**Open.** Run all nodes in Sync mode (recommended). Firmware work (temporal dithering) in scope or not.
