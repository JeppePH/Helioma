# Helioma

Desktop app that maps LED strips onto a 2D stage, renders layered generators, and sends the result to LED nodes
over Art-Net (sACN later). Built to run 24/7: the engine runs on its own, and the window is only a viewer.

Design proposal: https://claude.ai/artifact/W8rzaB5x4EDNybbBffnnLy

## Layout

| Folder | What |
| --- | --- |
| `engine/` | Rust engine: project model, renderer, per-pixel sampler, Art-Net output, HTTP API on :8080 |
| `ui/` | React + TypeScript UI (Vite). Shows the stage and patch; will become the map editor |
| `desktop/` | (next) Tauri shell that bundles the UI and starts/monitors the engine |
| `examples/` | Example project files |
| `docs/` | Design notes |

## Run it (milestone 1: lights on)

Needs Rust (https://rustup.rs) and Node.js 20+.

```
# 1. Edit examples/demo-project.json: set your LightNode IP and outputs
cargo run -p helioma-engine -- examples/demo-project.json

# 2. In another terminal
cd ui
npm install
npm run dev        # open the URL it prints
```

The engine sends a moving rainbow at 40 fps as ArtDmx, followed by ArtSync, unicast to each node.
Your PC needs an address on the node network (default LightNode network is 2.0.0.x / 255.0.0.0).

## Tests

```
cargo test
```

## Status

- [x] Art-Net encoder (ArtDmx, ArtSync, ArtPoll) with tests
- [x] Project model: nodes, polyline fixtures, patch (node, output, start pixel)
- [x] Frame loop: generator sampled per pixel, packed into 170-pixel universes per LightNode output
- [x] HTTP API: /api/health, /api/project
- [x] UI: draws the mapped pixels and the patch table
- [ ] Tauri desktop shell + engine watchdog / Windows service
- [ ] Map editor (draw, move, duplicate, auto-patch), ArtPoll discovery
- [ ] Layer stack, scenes, inputs (time, sun, weather, MQTT), Home Assistant
