# 0003 Tech stack: Rust engine, Tauri, React + PixiJS

Date: 2026-12-08 · Status: proposed (awaiting Jay's confirmation of Rust)

**Decision.** Engine in Rust (Tokio, Axum, rumqttc; tiny-skia now, wgpu later). Desktop shell Tauri 2. UI in React +
TypeScript + Vite, PixiJS for the map canvas, Zustand for state, Radix UI for controls.

**Why.** No GC pauses and low memory for a 24/7 frame loop; Tauri is Rust-native and small; React/PixiJS handles
tens of thousands of pixel dots with smooth pan and zoom.

**Alternative rejected.** TypeScript engine on Node: quicker start, weaker timing guarantees at scale.
