# 0006 Target scale for v1

Date: 2026-12-08 · Status: accepted (Jay)

**First install.** 5 LightNodes, about 40 strips of 1-2 m at 120 LEDs/m: roughly 4,800 to 9,600 LEDs
(estimate ~7,200).

**What follows.**
- A 2 m strip is 240 LEDs, more than one universe (170), so nodes run at 2 universes per output (340 LEDs/output,
  node max 95 Hz). That is up to 80 universes in total, about 1.7 MB/s at 40 fps: easy for the network and CPU.
- The CPU renderer is enough for v1; GPU (wgpu) only for shader layers later.
- Design headroom: 20 nodes / 50,000 LEDs without changing the architecture; UI map must stay smooth at that size.
- Power matters: 240 LEDs at full white can draw over 10 A at 5 V per output (estimate; depends on the LED type),
  so the power budget feature is part of v1, not a nice-to-have.
