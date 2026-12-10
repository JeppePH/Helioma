# 0005 Zones are a partition; edits reach the lights on Save or in live-edit mode

Date: 2026-12-08 · Status: accepted (Jay)

**Zones.** Every strip belongs to exactly one zone. Zones are what Home Assistant controls (on/off, brightness,
scene, mode), so two dimmers can never fight over the same strip. Groups, used to aim effects and masks, may
overlap freely.

**Editing.** Changes to the map and patch stay in a draft and reach the real lights only when you press Save.
A **live-edit mode** toggle sends every change to the lights immediately (for identifying and fine-tuning on site).
Leaving live-edit mode without saving offers to save or revert. Scene/layer edits follow the same rule.
