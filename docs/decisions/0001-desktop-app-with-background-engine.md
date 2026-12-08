# 0001 Desktop app with a background engine, as a tray app on a Windows 11 server

Date: 2026-12-08 · Status: accepted (Jay)

**Decision.** Helioma is a desktop app (Tauri) that runs on Jay's Windows 11 server. It starts at login as a tray
app. The engine that renders and sends Art-Net runs as its own process, started and watched by the tray app, so
closing or crashing the window never stops the lights. A small watchdog restarts the engine (and the tray app) if
either exits.

**Why.** It must run stably 24/7. Browsers cannot send raw UDP or run headless; a single desktop process ties the
lights to a window. A Windows service was rejected: it runs in session 0 with no tray icon and unreliable GPU access.

**Consequences.**
- The server must log in by itself after a reboot (Windows auto-logon, or Sysinternals Autologon) so the tray app
  starts without anyone at the keyboard.
- Windows Update restarts should be scheduled for the night; the engine restores its last state on start.
- Sleep and display-off power settings must not suspend the machine.
