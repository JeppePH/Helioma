# Helioma

Desktop app that maps LED strips onto a 2D stage, renders layered generators, and sends the result to LED nodes
over Art-Net (sACN later). Built to run 24/7: the engine runs on its own, and the window is only a viewer.

Design proposal: https://claude.ai/artifact/W8rzaB5x4EDNybbBffnnLy

## Layout

| Folder | What |
| --- | --- |
| `engine/` | Rust engine: project model, per-pixel sampler, Art-Net output, ArtPoll discovery, health, HTTP API on :8080 |
| `artnet/` | Art-Net 4 packets (ArtDmx, ArtSync, ArtPoll, ArtPollReply), shared by the engine and the fake node |
| `tools/fake-node/` | Pretend LightNode for testing without hardware |
| `ui/` | React + TypeScript UI (Vite): stage, output controls, nodes, health |
| `desktop/` | (milestone 3) Tauri shell that hosts the UI and supervises the engine |
| `examples/` | Example project files |
| `docs/` | Design notes |

## Run it

Needs Rust (https://rustup.rs) and Node.js 20+.

```
# Real nodes: edit examples/demo-project.json (node IP, universes per output), then
cargo run -p helioma-engine -- examples/demo-project.json

# No hardware: a fake LightNode on this PC (port 6455) and a project that points at it
cargo run -p helioma-fake-node
cargo run -p helioma-engine -- examples/fake-node-project.json

# UI, in another terminal
cd ui
npm install
npm run dev        # open the URL it prints
```

The project path you pass is remembered, so later starts need no argument. State (on/off, brightness, test
pattern) and settings (network card) are saved on every change in `%APPDATA%\Helioma` (`--data-dir` to change),
and restored after a restart, with a 1.5 s fade back in.

Your PC needs an address on the node network (LightNodes default to 2.0.0.x / 255.0.0.0). Pick that card under
**Nodes > Network card** so ArtPoll goes out on it.

### ArtSync

Off by default for every node: the LightNode runs in timed mode and shows the latest frame at its own rate. Tick
**ArtSync** for a node only when its DIP switches put it in Sync mode; Helioma then sends ArtSync after each frame.

## Nodes and strips

- **Nodes**: add by IP (any network, e.g. 192.168.1.x), or from the list of nodes that answered ArtPoll. Set
  universes per output and first universe to match the node's own settings.
- **Strips**: under each node output, **Add** places a strip of the chosen length and LEDs/m, **Draw** lets you click
  its start and end on the map. New strips continue after the last one on that output. Select a strip to edit its
  start pixel, pixel count, corners and direction (green dot = pixel 0), drag it on the map, or **Identify** it on the
  real LEDs.
- **Save and live edit**: edits stay in a draft until **Save** (Ctrl+S). With **Live edit** on, every change goes
  to the lights at once; leaving it with unsaved changes asks to save or revert.

## HTTP API

| Route | What |
| --- | --- |
| `GET /api/health` | Frame rate, frame time, jitter, dropped frames, memory, uptime, per-node status, warnings |
| `GET /api/project` | The project the lights show now |
| `PUT /api/project` | Validate, apply and save a project (`?save=false`: live edit, apply without saving) |
| `GET /api/project/saved`, `POST /api/project/revert` | The saved project; drop live-edit changes |
| `POST /api/project/check` | Errors and warnings (overlaps, pixels past an output) for a draft, without applying it |
| `POST /api/identify` | `{"fixture": "strip1", "seconds": 10}`: light one strip white, everything else dark |
| `GET/PUT /api/state` | On/off, brightness (0-1), test pattern; PUT takes any subset and saves at once |
| `GET /api/interfaces` | IPv4 network cards |
| `GET/PUT /api/settings` | `{"interface": "2.0.0.1"}` or `null` for all cards |
| `GET /api/discovery` | Nodes that answered ArtPoll, with universes and online state |

## Tests

```
cargo test            # includes an end-to-end run against fake nodes on 127.0.0.1 and 127.0.0.2
cd ui && npm test && npm run build
```

## Status

- [x] Milestone 0: Art-Net output of a test pattern, map view
- [x] Milestone 1: ArtPoll discovery, network card picker, fake node, health panel, state restored after restart,
  ArtSync per node (default off)
- [~] Milestone 2: nodes by IP, strips per output, draw/move/reshape on the map, identify, Save and live edit
  (next: arrays, floorplan, snapping to strip ends, walk pixels, undo)
- [ ] Milestone 3: Tauri desktop app, engine supervised, autostart, tray, installer
- [ ] Later: layers and scenes, colour pipeline and power budget, inputs and modes, Home Assistant
