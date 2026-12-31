// Mirrors the engine's JSON (engine/src/model, state.rs, health.rs, discovery.rs, net.rs).

export interface Node {
  id: string;
  name: string;
  ip: string;
  universes_per_output: number;
  first_universe: number;
  sync: boolean;
  port?: number;
  /** What the node's power supply gives its strips (A); frames that would draw more are dimmed. */
  max_amps?: number;
  /** Voltage of the node's strips and supply, for watts. Absent: 5. */
  volts?: number;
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
  /** This strip's own white balance (R, G, B, 0..1); absent: the project's. */
  white_balance?: Rgb;
  /** Zone id; a fixture is in at most one zone. */
  zone?: string;
  /** Switched off in the wiring: dark in every scene and left out of the power count. */
  off?: boolean;
  /** The most this strip gives, 0..1. Absent: full. */
  max_brightness?: number;
}

export interface Zone {
  id: string;
  name: string;
  /** Map colour, #rrggbb. */
  color: string;
  /** The space the zone was made in (lists only). */
  space?: string;
  /** Its light covers this part of the canvas, on every strip that runs through it. Absent: the strips in the zone, whole. */
  area?: ZoneArea;
  /** How far its light fades out past the area or strips, in cm. Absent: a hard edge. */
  soft_edge?: number;
}

/** A zone's mask on the stage: a box, or the ellipse that fills it. */
export interface ZoneArea extends Area {
  round?: boolean;
}

/** A building or floor: a named box on the stage (cm, top-left corner and size). */
export interface ProjectSpace {
  id: string;
  name: string;
  /** Map colour, #rrggbb. */
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Which way north is here, degrees clockwise from up. Absent: the project's. */
  north?: number;
  /** This space's own floor plan (picture: GET/PUT /api/floorplan?space=<id>). */
  floorplan?: Floorplan;
}

export interface Project {
  version: number;
  name: string;
  stage: { width: number; height: number };
  fps: number;
  nodes: Node[];
  fixtures: Fixture[];
  zones?: Zone[];
  /** Buildings or floors. A strip belongs to the space whose box holds its centre. */
  spaces?: ProjectSpace[];
  scenes?: SavedScene[];
  modes?: Mode[];
  site?: Site;
  /** Name of the place at the site, e.g. "Aarhus, Denmark". Only shown in the UI. */
  place?: string;
  weather?: boolean;
  sensors?: SensorInput[];
  bindings?: Binding[];
  /** IANA time zone of the site, e.g. Europe/Copenhagen. Absent: the engine PC's zone. */
  timezone?: string;
  power?: Power;
  floorplan?: Floorplan;
  /** Which way north is on the plan: degrees clockwise from up. Absent: up is north. */
  north?: number;
}

export interface Power {
  /** mA of one colour channel at full (WS2812B about 20). */
  ma_per_channel: number;
  /** mA every LED draws even when dark (WS2812B about 0.5 to 1). Absent: 1. */
  idle_ma_per_led?: number;
  dither: boolean;
  /** Most each LED channel (R, G, B) may give, 0..1, so white looks white. Absent: [1, 1, 1]. */
  white_balance?: Rgb;
}

/** Placement of the floor plan picture on the stage, in cm. */
export interface Floorplan {
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  /** "Lines only": the light background is dropped and the dark lines drawn in this colour (RGB). */
  line_color?: [number, number, number];
  /** How dark a pixel must be to count as a line (0..1). */
  line_threshold?: number;
}

export interface SavedScene {
  id: string;
  name: string;
  layers: Layer[];
  /** Per-strip opacity, mute and solo in this scene; only strips that differ are listed. */
  strips?: StripLook[];
}

/** A scene's own setting for one strip. */
export interface StripLook {
  /** Fixture id. */
  id: string;
  /** 0..1. Absent: 1. */
  opacity?: number;
  /** Dark in this scene. */
  mute?: boolean;
  /** When any strip is solo, only solo strips light. */
  solo?: boolean;
}

export interface Site {
  latitude: number;
  longitude: number;
}

/** A place found by name or from this PC's internet address (GET /api/geo/...). */
export interface Place {
  name: string;
  /** Region and country. */
  detail: string;
  latitude: number;
  longitude: number;
  timezone?: string;
}

export type SunEvent = "dawn" | "sunrise" | "noon" | "sunset" | "dusk";
export type Start = { kind: "clock"; minute: number } | { kind: "sun"; event: SunEvent; offset: number };

export interface Slot {
  start: Start;
  scene: string;
  brightness?: number;
  fade: number;
  instead?: Instead;
  /** Days the slot starts on, 1 = Monday to 7 = Sunday. Absent or empty: every day. */
  days?: number[];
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
  sun: Record<SunEvent, string | null> | null;
  instead: boolean;
  problem: string | null;
  /** Spaces with modes of their own, by space id. */
  spaces?: Record<string, ScheduleStatus>;
  /** What the Scenes or Modes page plays now (absent: nothing, Live's choice plays). */
  editor?: EditorPreview | null;
}

/** Day simulator request: a local time at the site, and signal values to pretend. */
export interface SimRequest {
  at: string;
  /** Absent: the mode the lights run. null: no mode. */
  mode?: string | null;
  signals?: Record<string, number>;
  /** Simulate this scene on the canvas only; absent: on the strips. */
  draft?: DraftOf;
}

/** What the lights would show at the simulated moment, and why. */
export interface SimView {
  at: string;
  unix: number;
  mode: string | null;
  slot: number | null;
  since: string | null;
  next_slot: number | null;
  next_at: string | null;
  scene: string | null;
  instead: boolean;
  brightness: number;
  bound_brightness: number;
  signals: Record<string, Signal>;
  pretended: string[];
  sun: Record<SunEvent, string | null> | null;
  problem: string | null;
  off_now: boolean;
  expires_in: number;
  /** Spaces with a scene or mode of their own, by space id. */
  spaces?: Record<string, SimView>;
}

export interface SimBand {
  slot: number;
  scene: string;
  /** Minutes after local midnight. */
  from: number;
  to: number;
}

export interface GlanceRow {
  zone: string | null;
  name: string;
  /** "rrggbb" per step. */
  colors: string;
}

export interface SimGlance {
  date: string;
  step_minutes: number;
  rows: GlanceRow[];
}

export interface SimTimeline {
  date: string;
  mode: string | null;
  sun: Record<SunEvent, string | null> | null;
  bands: SimBand[];
}

export type Rgb = [number, number, number];
export type Space = "stage" | "strip";
export type Blend = "normal" | "add" | "multiply" | "screen" | "max" | "subtract";

export interface Stop {
  pos: number;
  color: Rgb;
  /** The colour follows a signal. While the signal has no value, `color` shows. */
  follow?: ColorFollow;
}

/** A colour that follows a signal (the time, the sun, the weather, a sensor). */
export interface ColorFollow {
  signal: string;
  points: ColorPoint[];
}

/** The colour reached at a value of the signal; it stays until the next point's fade begins. */
export interface ColorPoint {
  /** The signal's value, in its own unit (time.hour: 20.5 is 20:30). */
  at: number;
  color: Rgb;
  /** How far before `at` the change to this colour begins, in the signal's unit (0: at once). Absent: all the way from the point before. */
  fade?: number;
}

export type GradientShape = "linear" | "radial" | "angular" | "diamond";
export type Repeat = "clamp" | "repeat" | "mirror";
export type NoiseStyle = "smooth" | "turbulent" | "ridged";

export interface GradientParams {
  stops: Stop[];
  shape: GradientShape;
  angle: number;
  center: [number, number];
  scale: number;
  offset: number;
  repeat: Repeat;
  speed: number;
  space: Space;
  hard: boolean;
}

export interface NoiseParams {
  palette: Stop[];
  style: NoiseStyle;
  scale: number;
  detail: number;
  roughness: number;
  lacunarity: number;
  evolve: number;
  /** Plan: the way it moves (0 = right, 90 = down). Compass: the bearing the wind comes from (0 = N, 90 = E). */
  drift_angle: number;
  /** drift_angle is a compass bearing, turned onto the plan with its north. Absent: on the plan. */
  drift_compass?: boolean;
  drift_speed: number;
  stretch: number;
  /** Amplitude. */
  contrast: number;
  /** Offset. */
  balance: number;
  exponent: number;
  sharpness: number;
  fade: number;
  fade_angle: number;
  seed: number;
  space: Space;
}

export interface ChaseParams {
  color: Rgb;
  background: Rgb;
  speed: number;
  width: number;
  count: number;
  softness: number;
  reverse: boolean;
  /** Along each strip (older chases have none: strip) or across the map. */
  space?: Space;
  /** Across the map: straight bands or rings from the centre. */
  shape?: "linear" | "radial";
  /** Across the map, straight: the way it runs (0 = left to right, 90 = top to bottom). */
  angle?: number;
  /** Across the map, rings: where they start, 0..1 across the area. */
  center?: [number, number];
}

export interface SparkleParams {
  color: Rgb;
  background: Rgb;
  density: number;
  speed: number;
  decay: number;
}

// Mirrors engine/src/generators.rs.
export type Generator =
  | { kind: "solid"; color: Rgb }
  | { kind: "kelvin"; kelvin: number }
  | ({ kind: "gradient" } & GradientParams)
  | ({ kind: "noise" } & NoiseParams)
  | ({ kind: "chase" } & ChaseParams)
  | ({ kind: "sparkle" } & SparkleParams)
  | ({ kind: "sky" } & SkyParams)
  | ({ kind: "rain" } & RainParams)
  | ({ kind: "lightning" } & LightningParams)
  | ({ kind: "flames" } & FlamesParams)
  | ({ kind: "aurora" } & AuroraParams)
  | ({ kind: "media" } & MediaParams)
  | ({ kind: "particles" } & ParticlesParams);

export type ParticleEffect = "fireworks" | "shooting_stars" | "snow" | "embers";
export type Burst = "mixed" | "peony" | "chrysanthemum" | "willow" | "palm" | "ring" | "crackle";

/** Sparks that shoot out, fall and fade; see engine/src/particles.rs. */
export interface ParticlesParams {
  effect: ParticleEffect;
  /** Each particle picks one of the colours; embers cool from the left one to the right one. */
  palette: Stop[];
  background: Rgb;
  /** 0: none ..1: a grand finale, a blizzard. */
  amount: number;
  speed: number;
  /** Width of a spark, as a fraction of the longest side of the area (or of the strip). */
  size: number;
  spread: number;
  trail: number;
  /** Fireworks: how strongly the stars fall, 0..2. */
  gravity: number;
  twinkle: number;
  flash: number;
  /** Sideways, -1..1. */
  wind: number;
  burst: Burst;
  rockets: boolean;
  /** The way they go (fireworks: fall) across the area (90 = down). */
  angle: number;
  space: Space;
  reverse: boolean;
  seed: number;
}

/** Branching strikes; see engine/src/lightning.rs. */
export interface LightningParams {
  color: Rgb;
  sky: Rgb;
  /** Strikes per minute, 0..24. */
  rate: number;
  showers: number;
  cycle: number;
  /** Share of the strikes that show a bolt. */
  bolts: number;
  /** How strongly the sky lights up. */
  glow: number;
  flicker: number;
  /** Seconds. */
  afterglow: number;
  /** Seconds the channel grows before it strikes. */
  leader: number;
  size: number;
  branches: number;
  jagged: number;
  angle: number;
  spread: number;
  space: Space;
}

/** Fire (kind `flames`; `fire` is the retired noise fire); see engine/src/flames.rs. */
export interface FlamesParams {
  /** From burnt out (0) to the hottest core (1). */
  palette: Stop[];
  /** How far the flames reach, as a fraction of the way across; 0: embers only. */
  height: number;
  /** Width of one flame, as a fraction of the longest side of the area. */
  size: number;
  speed: number;
  /** 0: calm ..1: wild. */
  turbulence: number;
  sparks: number;
  embers: number;
  /** Leans the flames, -1..1. */
  wind: number;
  /** How much of the edge burns, 0.1..1. */
  width: number;
  /** The way the flames rise across the area (270 = up). */
  angle: number;
  space: Space;
  /** Along each strip: from the last pixel to the first. */
  reverse: boolean;
}

/** A picture or video of your own; see engine/src/media.rs. */
export interface MediaParams {
  /** Id of the clip (see ClipInfo). Empty: none chosen. */
  clip: string;
  name: string;
  /** Cover the area, show all of the picture, or pull it to the area's shape. */
  fit: "fill" | "whole" | "stretch";
  zoom: number;
  /** Shift, in widths and heights of the area. */
  x: number;
  y: number;
  angle: number;
  mirror: boolean;
  /** Past its edges the picture goes on mirrored instead of dark. */
  tile: boolean;
  /** 1: the clip's own; below 0 backwards. */
  speed: number;
  loop: "repeat" | "bounce";
  /** Seconds over which the end fades into the start. */
  blend: number;
  /** The part that plays, 0..1. */
  start: number;
  end: number;
  /** Fade from frame to frame. */
  smooth: boolean;
  /** Sliding over the area, longest sides per minute, toward drift_angle. */
  drift: number;
  drift_angle: number;
  softness: number;
  brightness: number;
  contrast: number;
  saturation: number;
  black: number;
}

/** A clip on the PC the engine runs on (engine/src/clips.rs). */
export interface ClipInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  aspect: number;
  fps: number;
  /** 1: a picture. */
  frames: number;
  bytes: number;
  added: number;
}

/** Northern lights; see engine/src/aurora.rs. */
export interface AuroraParams {
  /** From the lower edge of a curtain (0) to the tips of its rays (1). */
  palette: Stop[];
  background: Rgb;
  /** 0: a calm, even arc ..1: a dancing storm. */
  activity: number;
  /** 0: always as active ..1: calms right down between outbreaks. */
  storms: number;
  /** Minutes from one outbreak to the next. */
  cycle: number;
  curtains: number;
  /** Share of the area. */
  height: number;
  folds: number;
  rays: number;
  glow: number;
  size: number;
  speed: number;
  /** From the side: the way the rays point (270 = up). */
  angle: number;
  view: "side" | "overhead";
  /** Overhead: where the rays meet. */
  center: [number, number];
  seed: number;
}

/** Rain on a window; see engine/src/rain.rs. */
export interface RainParams {
  color: Rgb;
  background: Rgb;
  /** 0: a few drops trickling down ..1: hard rain. */
  intensity: number;
  /** 0: steady ..1: eases off to a few drops between showers. */
  showers: number;
  /** Minutes from one shower to the next. */
  cycle: number;
  speed: number;
  /** Drop width, as a fraction of the longest side of the area (or of the strip). */
  size: number;
  trail: number;
  splash: number;
  /** The way the drops fall across the area (90 = down). */
  angle: number;
  space: Space;
  reverse: boolean;
}

/** The sky outside. The engine fills in the sun and north; see Sky in engine/src/generators.rs. */
export interface SkyParams {
  /** How much brighter and warmer the side facing the sun is, 0..1. */
  sun_side: number;
  /** Brightness of the side facing away from the sun, 0 (black) ..2 (1: as the sky is). */
  night_side: number;
  /** Night sky brightness, 0..1 (0.5: moonlit blue, 0: black between dusk and dawn). */
  night: number;
  /** Difference between sun side and shade side, 0..2 (1: as the sky is). */
  contrast: number;
  /** How far the sun side reaches round the room, 0 (narrow) ..1 (all round); 0.5 natural. */
  sun_width: number;
  /** Colour strength, 0 (grey) ..2 (1: as the sky is). */
  saturation: number;
  /** Extra colour at dawn and dusk, 0..2 (1: as the sky is). */
  glow: number;
  /** Shift towards warm (+) or cool (−) light, −1..1. */
  warmth: number;
  /** Overall brightness, 0..2. */
  brightness: number;
  /** Live: sun height (°), direction (° from north), north on the plan (°). */
  elevation?: number;
  azimuth?: number;
  north?: number;
}

export interface Layer {
  id: string;
  name: string;
  enabled: boolean;
  generator: Generator;
  blend: Blend;
  opacity: number;
  /** Where on the stage the content is drawn (centre, size in cm, rotation in degrees clockwise). Absent: whole stage. */
  area?: Area;
  /** Only fixtures in these zones show the layer. Absent or empty: every fixture. */
  zones?: string[];
  /** Settings that follow a signal. */
  follow?: Follow[];
}

/** One setting following a signal: the signal's in_min..in_max maps onto out_min..out_max. */
export interface Follow {
  /** "opacity" or a number of the generator, e.g. "kelvin", "speed". */
  param: string;
  signal: string;
  in_min: number;
  in_max: number;
  out_min: number;
  out_max: number;
  /** A curve instead of the straight range: [signal value, output] points (two or more). */
  points?: [number, number][];
  /** False: paused, the setting keeps its own value. Absent: on. */
  enabled?: boolean;
  /** How the range maps: straight, eased at the ends, or in steps. Absent: linear. */
  shape?: LinkShape;
  /** Levels for the "steps" shape (2–10, default 3). */
  steps?: number;
  /** Smoothing in seconds: absent follows the signal's own glide (weather 2 min, sensors 4 s), 0 is raw. */
  glide?: number;
}

export type LinkShape = "linear" | "smooth" | "steps";

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export interface Scene {
  layers: Layer[];
  strips?: StripLook[];
}

export interface LightState {
  /** Off turns everything off, every space included. */
  on: boolean;
  /** Last set for the whole house: every space, and the strips outside them. */
  brightness: number;
  /** Of the strips outside every space, once set apart. */
  outside?: number;
  /** The free look, shown when no saved scene is picked. */
  scene: Scene;
  scene_id: string | null;
  mode: string | null;
  /** Fade time of the last change, in seconds. */
  fade: number;
  /** Fade for changes that give none (buttons, Home Assistant without a transition), in seconds. */
  default_fade: number;
  /** Each zone's own light, laid over what its space shows. A zone not listed is off. */
  zone_lights?: Record<string, ZoneLight>;
  /** Each space's own light. A space not listed is on at the house's brightness and shows its scene. */
  spaces?: Record<string, SpaceLight>;
  /** Who last picked the scene, mode or on/off. Absent: Live. */
  by?: SetBy;
}

/** Who made the last choice of what plays. */
export type SetBy = "live" | "home_assistant";

/** A scene drawn for the canvas only, as the strips would show it (space null: the house). */
export interface DraftOf {
  scene_id: string;
  space: string | null;
}

/** What Scenes, Mapping or Modes shows on the strips when asked to, on top of Live's choice. */
export interface EditorPreview {
  /** The space it plays in; null: the house. */
  space: string | null;
  /** The scene playing (for a mode, its slot's scene now). */
  scene_id: string | null;
  mode: string | null;
  from: "scenes" | "modes";
}

/** A space's light. Without its own scene it shows the house's; the brightness is its own either way. */
export interface SpaceLight {
  on: boolean;
  brightness: number;
  scene_id?: string | null;
  mode?: string | null;
  fade: number;
  by?: SetBy;
}

/** A change to one space (PUT /api/state `spaces`). scene_id null: follow the house again. */
export interface SpacePatch {
  on?: boolean;
  brightness?: number;
  scene_id?: string | null;
  mode?: string | null;
}

/** A zone's own light. Off: its strips show the space's scene. */
export interface ZoneLight {
  on: boolean;
  /** Perceived brightness, 0..1. */
  brightness: number;
  /** White of this colour temperature, when no scene is picked. */
  kelvin: number;
  scene_id?: string | null;
  /** How it meets the scene under it; "normal": instead of it. */
  blend: Blend;
  fade?: number;
}

/** A change to one zone (PUT /api/state `zone_lights`). `kelvin` drops the scene. */
export type ZonePatch = Partial<Omit<ZoneLight, "fade">>;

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
  amps: number;
  /** The same in watts, at the node's voltage. */
  watts: number;
  power_limited: boolean;
}

/** The LED refresh speed set on a node itself (its "Update speed"), not Helioma's frame rate. */
export interface NodeSpeed {
  hz: number;
  /** The most the node can do with its strip length. */
  max_hz: number;
  /** The node's DIP switches say Sync mode. */
  sync_mode: boolean;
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
  /** What is wrong now, most serious first. */
  issues: { level: "error" | "warning" | "info"; text: string }[];
}

export interface NetInterface {
  name: string;
  ip: string;
  netmask: string;
  broadcast: string;
  loopback: boolean;
}

export type RemoteAccess = "open" | "password" | "off";

/** A release on GitHub with an installer. Mirrors engine `update::Release`. */
export interface Release {
  version: string;
  name: string;
  notes: string;
  published: string | null;
  url: string;
  installer: string;
  size: number;
}

/** GET /api/system/update. Mirrors engine `update::Status`. */
export interface UpdateStatus {
  current: string;
  installed: boolean;
  newer: Release | null;
  earlier: Release[];
  checked: number | null;
  error: string | null;
  busy: string | null;
}

/** GET /api/system/startup: will the lights come back after a power cut. Mirrors engine `startup::Startup`. */
export interface Startup {
  /** False when the engine isn't on Windows: nothing could be checked. */
  checked: boolean;
  auto_logon: boolean | null;
  auto_logon_user: string | null;
  this_user: string | null;
  start_at_login: boolean | null;
  /** Start at login can be switched from here (an installed Helioma). */
  can_set: boolean;
  ready: boolean;
}

export interface Settings {
  interface: string | null;
  project_path: string | null;
  mqtt: MqttSettings | null;
  remote: RemoteAccess;
  has_remote_password: boolean;
}

export interface MqttSettings {
  host: string;
  port: number;
  username?: string;
  password?: string;
  /** Home Assistant finds Helioma (MQTT discovery) and can set on/off, brightness, scene, mode. */
  home_assistant?: boolean;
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
  /** Where the data came from when not the usual source. */
  via?: string | null;
}

export interface SignalsView {
  signals: Record<string, Signal>;
  /** The values the lights use: eased, plus "name~ms" copies for links with their own smoothing. */
  smooth?: Record<string, Signal>;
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

export type BindingTarget =
  | { kind: "brightness" }
  | { kind: "layer_opacity"; scene: string; layer: string }
  | { kind: "layer_kelvin"; scene: string; layer: string };

export interface Binding {
  id: string;
  enabled: boolean;
  signal: string;
  target: BindingTarget;
  in_min: number;
  in_max: number;
  out_min: number;
  out_max: number;
  /** A curve instead of the straight range: [signal value, output] points (two or more). */
  points?: [number, number][];
  /** How the range maps: straight, eased at the ends, or in steps. Absent: linear. */
  shape?: LinkShape;
  /** Levels for the "steps" shape (2–10, default 3). */
  steps?: number;
  /** Smoothing in seconds: absent follows the signal's own glide (weather 2 min, sensors 4 s), 0 is raw. */
  glide?: number;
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
  /** The node says its status LEDs are flashing. */
  locating: boolean;
  universes: number[];
  online: boolean;
  seconds_since_reply: number;
  project_node: string | null;
  universes_match: boolean | null;
  expected_universes: number[];
  suggested_first_universe: number;
  suggested_universes_per_output: number;
}
