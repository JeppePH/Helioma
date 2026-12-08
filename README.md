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

## Develop on Windows (one command)

```
git clone https://github.com/JeppePH/Helioma D:\Helioma    # once
cd D:\Helioma
.\dev.cmd -Watch
```

`dev.cmd` pulls the branch you have checked out, builds the engine, starts it in the background (log in
`logs\engine.log`), installs UI packages when they changed, and opens the UI dev server in its own window
(http://localhost:5173, reloads by itself on UI changes). With `-Watch` it checks GitHub every 30 s and, when new
commits arrive, stops the engine, pulls, rebuilds and starts it again. It also restarts the engine if it exits.
Options: `-Branch main`, `-Interval 60`, `-Project D:\path\project.json`, `-NoPull`.

It uses `npm.cmd` and runs PowerShell with `-ExecutionPolicy Bypass` for this script only, so the system's
execution policy does not need changing. Local edits are never overwritten: with uncommitted changes it skips the
pull and says so.

## Run it by hand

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

## Nodes and fixtures

- **Nodes**: add by IP (any network, e.g. 192.168.1.x), or from the list of nodes that answered ArtPoll. Set
  universes per output and first universe to match the node's own settings; Helioma warns when the universes the
  node reports differ, with a button to use the node's values. **Node tools**: what the node reports (name, status,
  firmware, MAC, universes), open its web page, light all its fixtures, flash its status LED (ArtAddress locate), and
  rename it (ArtAddress; universes are never changed).
- **Fixtures**: **+ Fixture** on a node output opens templates: LED strips (30 to 144 LEDs/m), matrices (8x8, 16x16,
  32x8, any size, zig-zag or not, wired in rows or columns, any start corner, rotation) and rings. Strips can also be
  drawn on the map. New fixtures continue after the last one on that output. Each fixture has a colour order (keep
  RGB if the node reorders colours itself) and an LED type label. Select a fixture to edit it, drag it on the map, or
  **Identify** it on the real LEDs.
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
| `POST /api/identify` | `{"fixture": "strip1"}` or `{"node": "node1"}`, optional `"seconds"`: light it white, everything else dark |
| `POST /api/node-tools/{ip}/locate` | `{"on": true}`: flash the node's status LED (ArtAddress) |
| `POST /api/node-tools/{ip}/rename` | `{"short_name": "Kitchen"}`: write a name into the node (ArtAddress) |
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
- [~] Milestone 2: nodes by IP with node tools, fixtures (strip, matrix, ring) per output, draw/move/reshape on the
  map, identify, Save and live edit
  (next: arrays, floorplan, snapping to strip ends, walk pixels, undo)
- [ ] Milestone 3: Tauri desktop app, engine supervised, autostart, tray, installer
- [ ] Later: layers and scenes, colour pipeline and power budget, inputs and modes, Home Assistant
