# 0004 Output: Art-Net 4 unicast to SkyLight LightNodes, ArtSync optional

Date: 2026-12-08 · Status: accepted (Jay)

**Decision.** Art-Net 4 is the primary output. One ArtDmx per universe, unicast per node. Patch model and universe
math follow the LightNode firmware (8 outputs, 1-4 universes per output, 170 RGB pixels per universe).
sACN comes after v1.

**ArtSync is a per-node option, default off.** Without it the node runs in its timed mode and refreshes the LEDs at
its own update speed with whatever data arrived last. That is fine for ambient light. Sync only matters for fast
motion across several nodes, where outputs could otherwise update a frame apart. When a node has sync on, Helioma
sends ArtSync after the frame and the node must be in Sync mode (DIP setting).

**Guidance.** In timed mode, set Helioma's frame rate and the node's update speed to the same value (or the node to
a multiple), so slow fades don't judder from frames being shown twice.

**Out of scope.** No LightNode firmware changes in this project (Jay). Firmware ideas are collected separately: https://claude.ai/artifact/JczsW1nfycU6hNudjpBQAY

**Note.** The v0 scaffold always sends ArtSync; make it follow the per-node setting in milestone 1.
