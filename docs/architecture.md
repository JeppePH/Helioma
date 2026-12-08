# Architecture (summary)

Full proposal: https://claude.ai/artifact/W8rzaB5x4EDNybbBffnnLy

- Desktop app (Tauri). The engine is a separate process/service so closing the window never stops the lights.
- Frame (default 40 fps): inputs -> signals -> layer parameters -> stage render -> sample per LED -> universes -> ArtDmx + ArtSync.
- Stage coordinates are centimetres. Fixtures are polylines with a pixel count; pixels are spread evenly along them.
- Patch: node (IP) + output (1-8) + start pixel. Universe = node.first_universe + (output-1) * UPO + pixel/170,
  matching the SkyLight LightNode ETH firmware.
- Smart home: MQTT, with Home Assistant discovery (zones as lights, scenes as effects).
