// Mirrors the engine's JSON (engine/src/model, state.rs, health.rs, discovery.rs, net.rs).

export interface Node {
  id: string;
  name: string;
  ip: string;
  universes_per_output: number;
  first_universe: number;
  sync: boolean;
  port?: number;
}

export type Corner = "top_left" | "top_right" | "bottom_left" | "bottom_right";
export type ColorOrder = "RGB" | "RBG" | "GRB" | "GBR" | "BRG" | "BGR";

export type Shape =
  | { kind: "polyline" }
  | {
      kind: "matrix";
      cols: number;
      rows: number;
      spacing: [number, number];
      serpentine: boolean;
      vertical: boolean;
      start: Corner;
      rotation: number;
    }
  | { kind: "ring"; radius: number; start_angle: number; clockwise: boolean };

export interface Fixture {
  id: string;
  name: string;
  /** Polyline points (cm). Matrix: points[0] is the top-left corner. Ring: points[0] is the centre. */
  points: [number, number][];
  pixel_count: number;
  patch: { node: string; output: number; start_pixel?: number };
  shape?: Shape;
  color_order?: ColorOrder;
  led_type?: string;
}

export interface Project {
  version: number;
  name: string;
  stage: { width: number; height: number };
  fps: number;
  nodes: Node[];
  fixtures: Fixture[];
  scenes?: SavedScene[];
  modes?: Mode[];
  site?: Site;
  override_minutes?: number;
  weather?: boolean;
  sensors?: SensorInput[];
  bindings?: Binding[];
}

export interface SavedScene {
  id: string;
  name: string;
  layers: Layer[];
}

export interface Site {
  latitude: number;
  longitude: number;
}

export type SunEvent = "dawn" | "sunrise" | "noon" | "sunset" | "dusk";
export type Start = { kind: "clock"; minute: number } | { kind: "sun"; event: SunEvent; offset: number };

export interface Slot {
  start: Start;
  scene: string;
  brightness?: number;
  fade: number;
  instead?: Instead;
}

export interface Mode {
  id: string;
  name: string;
  slots: Slot[];
}

export interface ScheduleStatus {
  now: string;
  mode: string | null;
  slot: number | null;
  scene: string | null;
  since: string | null;
  next_slot: number | null;
  next_at: string | null;
  override_until: number | null;
  sun: Record<SunEvent, string | null> | null;
  instead: boolean;
  problem: string | null;
}

export type Rgb = [number, number, number];
export type Space = "stage" | "strip";
export type Blend = "normal" | "add" | "multiply" | "screen" | "max";

export type Generator =
  | { kind: "solid"; color: Rgb }
  | { kind: "kelvin"; kelvin: number }
  | { kind: "gradient"; stops: { pos: number; color: Rgb }[]; angle: number; speed: number; space: Space }
  | { kind: "rainbow"; speed: number; scale: number; angle: number; space: Space }
  | { kind: "noise"; color_a: Rgb; color_b: Rgb; scale: number; speed: number }
  | { kind: "chase"; color: Rgb; speed: number; width: number; count: number }
  | { kind: "sparkle"; color: Rgb; density: number; speed: number }
  | { kind: "fire"; intensity: number; speed: number }
  | { kind: "breathe"; color: Rgb; period: number; min: number };

export interface Layer {
  id: string;
  name: string;
  enabled: boolean;
  generator: Generator;
  blend: Blend;
  opacity: number;
  /** Where on the stage the content is drawn (centre, size in cm, rotation in degrees clockwise). Absent: whole stage. */
  area?: Area;
}

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export interface Scene {
  layers: Layer[];
}

export interface LightState {
  on: boolean;
  brightness: number;
  /** The free look, shown when no saved scene is picked. */
  scene: Scene;
  scene_id: string | null;
  mode: string | null;
  /** Unix seconds; a huge number means until resumed. */
  override_until: number | null;
  fade: number;
}

export interface NodeHealth {
  id: string;
  name: string;
  ip: string;
  sync: boolean;
  universes: number;
  packets: number;
  errors: number;
  last_error: string | null;
  online: boolean | null;
  seconds_since_reply: number | null;
}

export interface Health {
  version: string;
  uptime_s: number;
  fps_target: number;
  fps: number;
  frame_time_ms_avg: number;
  frame_time_ms_max: number;
  jitter_ms: number;
  late_frames: number;
  packets_per_second: number;
  errors: number;
  late_frames_total: number;
  send_errors_total: number;
  memory_mb: number | null;
  pixels: number;
  universes: number;
  nodes: NodeHealth[];
  project_error: string | null;
  project_path: string;
  network: { interface: string | null; local: string; poll_broadcast: string; warning: string | null };
  warnings: string[];
}

export interface NetInterface {
  name: string;
  ip: string;
  netmask: string;
  broadcast: string;
  loopback: boolean;
}

export interface Settings {
  interface: string | null;
  project_path: string | null;
  mqtt: MqttSettings | null;
}

export interface MqttSettings {
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface Signal {
  value: number;
  updated: number;
  source: string;
  unit?: string;
}

export interface SourceStatus {
  enabled: boolean;
  ok: boolean;
  error: string | null;
  updated: number | null;
}

export interface SignalsView {
  signals: Record<string, Signal>;
  inputs: { weather: SourceStatus; mqtt: SourceStatus };
  now: number;
}

export interface SensorInput {
  id: string;
  name: string;
  topic: string;
  field?: string;
  unit?: string;
}

export type BindingTarget = { kind: "brightness" } | { kind: "layer_opacity"; scene: string; layer: string } | { kind: "layer_kelvin"; scene: string; layer: string };

export interface Binding {
  id: string;
  enabled: boolean;
  signal: string;
  target: BindingTarget;
  in_min: number;
  in_max: number;
  out_min: number;
  out_max: number;
}

export interface Instead {
  signal: string;
  above: boolean;
  value: number;
  scene: string;
}

export interface DiscoveredNode {
  ip: string;
  short_name: string;
  long_name: string;
  node_report: string;
  mac: string;
  firmware: number;
  universes: number[];
  online: boolean;
  seconds_since_reply: number;
  project_node: string | null;
  universes_match: boolean | null;
  expected_universes: number[];
  suggested_first_universe: number;
  suggested_universes_per_output: number;
}
