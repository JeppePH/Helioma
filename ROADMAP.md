# Roadmap

Each milestone ends with something visible on real LEDs.

| # | Milestone | Done when |
| --- | --- | --- |
| 0 | Scaffold (done) | Engine sends a test pattern as ArtDmx + ArtSync; UI shows the map |
| 1 | Lights on, reliably | ArtPoll discovery, interface picker, fake node tool, health panel, state restored after restart |
| 2 | Map it | Draw/edit polyline strips, arrays, snapping, floorplan, auto-patch, identify and walk pixels, undo |
| 3 | Desktop | Tauri app, engine supervised in the background, autostart, tray, installer with firewall rule |
| 4 | Layers and scenes | Layer stack, blend modes, masks, ~8 generators (stage + strip space), scenes with crossfades |
| 5 | Colour quality | Perceptual dimming, gamma and white balance per strip type, Kelvin, power budget per output/PSU |
| 6 | Living light | Signals and bindings; time, sun, weather, MQTT inputs; modes (time slots + scenes) |
| 7 | Smart home | Home Assistant MQTT discovery: zones as lights, scenes as effects, mode select, state back |
| 8 | Release 1.0 | 72-hour soak test passes, Live workspace on phone, docs |

## v1 includes

Fast 2D mapping · layer stack and scenes · colour pipeline and power budget · time/sun/weather/MQTT inputs ·
modes · Home Assistant control of on/off, brightness, scene, mode · Art-Net to SkyLight LightNodes · desktop app
with a background engine that runs 24/7.

## v1 excludes

Timeline shows and music sync · video playback · 3D and camera mapping · moving heads and DMX fixture libraries ·
general rules engine · own MQTT broker · cloud and user accounts · user scripting (shader layer comes after v1) ·
node configuration beyond rename and identify · sACN (after v1 unless needed).
