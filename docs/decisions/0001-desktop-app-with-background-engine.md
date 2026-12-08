# 0001 Desktop app with a background engine

Date: 2026-12-08 · Status: accepted (Jay)

**Decision.** Helioma is a desktop app (Tauri). The engine that renders and sends Art-Net runs as its own
background process, supervised by the app, so closing or crashing the window never stops the lights.

**Why.** It must run stably 24/7. Browsers cannot send raw UDP or run headless; a single desktop process ties the
lights to a window.

**Open.** Tray app at login + watchdog vs Windows service (service has no tray and unreliable GPU); dedicated host.
