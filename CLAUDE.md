# Helioma: working notes for contributors and Claude

Helioma turns every LED strip in a home into one living canvas: draw the strips where they hang, paint light
across them, and let the sun, the weather and the house move it through the day, on its own, 24/7.

Design proposal (source of truth for intent): https://claude.ai/artifact/W8rzaB5x4EDNybbBffnnLy
Decisions: `docs/decisions/` · Scope and milestones: `ROADMAP.md`

## Architecture in one screen

- `engine/` (Rust): the always-on process. Frame loop at a fixed rate (default 40 fps):
  inputs -> signals -> layer parameters -> stage render -> sample per LED -> universes -> ArtDmx + ArtSync.
- `ui/` (React + TypeScript + Vite, PixiJS for the map): a client of the engine. Never in the output path.
- `desktop/` (Tauri 2, planned): installs and supervises the engine, hosts the UI.
- The UI talks to the engine over HTTP (`/api/...`) and a WebSocket. The engine is the single source of truth;
  the UI preview shows what the engine sends, never a second renderer.

## Rules that keep it stable

1. Nothing in the frame loop may block, allocate per pixel, or wait on I/O. Inputs run in their own tasks and
   publish signals; the frame loop only reads the latest values.
2. The engine must survive the UI disappearing, inputs failing (MQTT down, no internet) and nodes going offline.
   Failures are logged and shown in health, never fatal.
3. Every state change that matters after a reboot (mode, scene, overrides, brightness) is persisted at once.
4. No new runtime dependency without a reason in the PR description.
5. Home Assistant only sets state (on/off, brightness, scene, mode). All lighting logic lives in Helioma.
   Modes are time slots + scenes + signal bindings, not a general rules engine.

## Conventions

- Units: stage coordinates in centimetres; colour as linear RGB f32 inside the engine, 8-bit only at output.
- Patch: node (IP) + output (1-8) + start pixel. Universe = first_universe + (output-1) * UPO + pixel / 170,
  matching the SkyLight LightNode ETH firmware (github.com/JeppePH/SkyLight_LightNode-ETH).
- Project files are versioned JSON (`"version"` field); add a migration when the schema changes.
- Rust: `cargo fmt`, `cargo clippy -- -D warnings`. TypeScript: strict mode, no `any`.
- Shared types between engine and UI live in the engine model; keep `ui/src/types.ts` in sync (later: generated).
- Branch per change, PR into `main`, squash merge. Commit messages in the imperative ("Add ArtPoll discovery").

## Commands

```
cargo test                                             # engine tests
cargo run -p helioma-engine -- examples/demo-project.json
cd ui && npm install && npm run dev                    # UI on Vite, proxies /api to :8080
cd ui && npm run build                                 # type-check + build
```

## Testing

- Pure logic (model, colour, sampling, Art-Net packets) gets unit tests.
- GitHub Actions (`.github/workflows/checks.yml`) runs fmt, clippy, engine tests, UI tests and build, and desktop
  clippy on Windows for every push to main and every PR. Keep it green; check it before telling Jay to update.
- Output is tested against a fake node that receives Art-Net on 127.0.0.1 (`tools/fake-node`).
- Before a release: 72-hour soak run with memory, CPU and frame-time checks: `soak.cmd` (tools/soak), report in
  `soak-results/<date-time>/report.md`.
