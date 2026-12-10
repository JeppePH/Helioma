# 0002 Helioma is standalone; Home Assistant only sets state

Date: 2026-12-08 · Status: accepted (Jay)

**Decision.** All lighting logic (schedules, sun, weather, sensors) runs inside Helioma and works with no Home
Assistant. HA, over MQTT discovery, only sets on/off, brightness, scene and mode, and reads state back.

**Guard rail.** Internal logic is a mode and scene scheduler: a mode is time slots (fixed time or sun event +
offset) with a scene each, plus signal bindings. No general if-this-then-that rules engine.

**Priority.** Off > manual (HA or Live screen, until timeout or resume) > active mode > default.
