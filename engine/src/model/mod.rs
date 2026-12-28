//! Project model: stage, fixtures (LED strips) and their patch to nodes; saved scenes and modes.
use crate::schedule::{Mode, SavedScene, Site, Start};
use crate::signals::{Binding, SensorInput};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    /// Schema version of the project file. Bump it and add a migration when the schema changes.
    #[serde(default = "default_version")]
    pub version: u32,
    pub name: String,
    /// Stage size in centimetres.
    pub stage: Stage,
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub fixtures: Vec<Fixture>,
    /// Zones: named groups of fixtures (each fixture in at most one). Layers can target zones.
    #[serde(default)]
    pub zones: Vec<Zone>,
    /// Spaces: buildings or floors, each a box on the stage. A strip belongs to the space whose
    /// box holds its centre. Each space can show its own scene and mode (see `LightState`).
    /// Empty: the whole stage is one space.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spaces: Vec<Space>,
    #[serde(default = "default_fps")]
    pub fps: u32,
    /// The scene library.
    #[serde(default)]
    pub scenes: Vec<SavedScene>,
    /// Modes: time slots that pick scenes through the day.
    #[serde(default)]
    pub modes: Vec<Mode>,
    /// Location for sun times.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<Site>,
    /// Name of the place at the site, e.g. "Aarhus, Denmark". Only shown in the UI.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    /// IANA time zone of the site, e.g. `Europe/Copenhagen`, for clock slots and sun times.
    /// None: the engine computer's zone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
    /// Fetch the weather for the site (Open-Meteo) as `weather.*` signals.
    #[serde(default)]
    pub weather: bool,
    /// Sensors read from MQTT as `sensor.<id>` signals.
    #[serde(default)]
    pub sensors: Vec<SensorInput>,
    /// Signals steering brightness and layers.
    #[serde(default)]
    pub bindings: Vec<Binding>,
    /// Power and output quality.
    #[serde(default)]
    pub power: Power,
    /// Where the floor plan picture lies on the stage (the picture itself is stored next to the
    /// settings, `GET/PUT /api/floorplan`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floorplan: Option<Floorplan>,
    /// Which way north is on the plan: degrees clockwise from "up". 0: up is north.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub north: f32,
}

fn is_zero(v: &f32) -> bool {
    *v == 0.0
}

/// Placement of the floor plan picture, in centimetres on the stage.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Floorplan {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    #[serde(default = "half")]
    pub opacity: f32,
    /// "Lines only": the light background is dropped and the dark lines drawn in this colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_color: Option<[u8; 3]>,
    /// How dark a pixel must be to count as a line (0..1), for "lines only".
    #[serde(default = "half")]
    pub line_threshold: f32,
}

fn half() -> f32 {
    0.5
}

/// Output settings that keep power supplies safe and low light smooth.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Power {
    /// Current of one LED colour channel at full, in milliamps (WS2812B: about 20).
    #[serde(default = "default_ma")]
    pub ma_per_channel: f32,
    /// Current every LED draws even when dark (its driver chip), in milliamps (WS2812B: about
    /// 0.5 to 1). Counted in each node's draw and power limit.
    #[serde(default = "default_idle_ma")]
    pub idle_ma_per_led: f32,
    /// Dithering: levels between the 8-bit steps, shown by lighting a fixed share of
    /// neighbouring pixels one step higher. Never changes between frames, so it can't flicker.
    #[serde(default = "yes")]
    pub dither: bool,
    /// White balance: the most each LED channel (R, G, B) may give, 0..1. Lowers the channels
    /// that are too strong so white looks white. Strips can set their own.
    #[serde(default = "full_balance", skip_serializing_if = "is_full_balance")]
    pub white_balance: [f32; 3],
}

impl Default for Power {
    fn default() -> Self {
        Self {
            ma_per_channel: default_ma(),
            idle_ma_per_led: default_idle_ma(),
            dither: true,
            white_balance: full_balance(),
        }
    }
}

fn full_balance() -> [f32; 3] {
    [1.0; 3]
}

fn is_full_balance(b: &[f32; 3]) -> bool {
    *b == full_balance()
}

/// A white balance with every channel in 0..1 (NaN as 1).
pub fn clamp_balance(b: [f32; 3]) -> [f32; 3] {
    b.map(|v| if v.is_nan() { 1.0 } else { v.clamp(0.0, 1.0) })
}

fn default_ma() -> f32 {
    20.0
}

fn default_idle_ma() -> f32 {
    1.0
}

fn default_fps() -> u32 {
    40
}

/// 2: wind speed and gusts in m/s (were km/h).
/// 3: master brightness links give perceived brightness (was a share of the light).
pub const PROJECT_VERSION: u32 = 3;

/// A file without a version is from before versions were counted.
fn default_version() -> u32 {
    1
}

impl Project {
    /// Problems that make the project unusable. Softer issues (overlaps, pixels past an output)
    /// are warnings from the output patcher instead.
    pub fn validate(&self) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();
        if self.version > PROJECT_VERSION {
            errors.push(format!(
                "project version {} is newer than this engine ({PROJECT_VERSION})",
                self.version
            ));
        }
        if !(1..=200).contains(&self.fps) {
            errors.push(format!("frame rate {} must be 1 to 200", self.fps));
        }
        if !(self.stage.width > 0.0 && self.stage.height > 0.0) {
            errors.push("stage width and height must be above 0".into());
        }
        let mut ids = std::collections::HashSet::new();
        let mut ips = std::collections::HashSet::new();
        for n in &self.nodes {
            if n.id.is_empty() || !ids.insert(n.id.as_str()) {
                errors.push(format!("node id '{}' is empty or used twice", n.id));
            }
            if !ips.insert((n.ip, n.port)) {
                errors.push(format!("two nodes have IP {}", n.ip));
            }
            if !(1..=4).contains(&n.universes_per_output) {
                errors.push(format!("{}: universes per output must be 1 to 4", n.name));
            }
        }
        let mut zids = std::collections::HashSet::new();
        for z in &self.zones {
            if z.id.is_empty() || !zids.insert(z.id.as_str()) {
                errors.push(format!("zone id '{}' is empty or used twice", z.id));
            }
        }
        let mut sids = std::collections::HashSet::new();
        for sp in &self.spaces {
            if sp.id.is_empty() || !sids.insert(sp.id.as_str()) {
                errors.push(format!("space id '{}' is empty or used twice", sp.id));
            }
            if ![sp.x, sp.y, sp.w, sp.h].iter().all(|v| v.is_finite()) || sp.w <= 0.0 || sp.h <= 0.0
            {
                errors.push(format!("space {}: its box needs a size", sp.name));
            }
        }
        for z in &self.zones {
            let ok = z.area.is_none_or(|a| {
                [a.x, a.y, a.w, a.h, a.rotation]
                    .iter()
                    .all(|v| v.is_finite())
                    && a.w > 0.0
                    && a.h > 0.0
            });
            if !ok {
                errors.push(format!("zone {}: its area has no size", z.name));
            }
            if !(0.0..=MAX_SOFT_EDGE).contains(&z.soft_edge) {
                errors.push(format!(
                    "zone {}: the soft edge must be 0 to {MAX_SOFT_EDGE} cm",
                    z.name
                ));
            }
        }
        for z in &self.zones {
            if let Some(sp) = &z.space {
                if !sids.contains(sp.as_str()) {
                    errors.push(format!(
                        "zone {}: space '{sp}' is not in the project",
                        z.name
                    ));
                }
            }
        }
        let mut fids = std::collections::HashSet::new();
        for f in &self.fixtures {
            if let Some(z) = &f.zone {
                if !zids.contains(z.as_str()) {
                    errors.push(format!("{}: zone '{z}' is not in the project", f.name));
                }
            }
            if f.id.is_empty() || !fids.insert(f.id.as_str()) {
                errors.push(format!("strip id '{}' is empty or used twice", f.id));
            }
            if f.points.is_empty() || f.points.iter().flatten().any(|v| !v.is_finite()) {
                errors.push(format!(
                    "{}: needs at least one point with valid coordinates",
                    f.name
                ));
            }
            if f.pixel_count > MAX_PIXELS_PER_FIXTURE {
                errors.push(format!(
                    "{}: {} pixels is more than {MAX_PIXELS_PER_FIXTURE}",
                    f.name, f.pixel_count
                ));
            }
            if let Shape::Matrix { cols, rows, .. } = f.shape {
                if cols == 0 || rows == 0 || f.pixel_count != f.shape_pixels() {
                    errors.push(format!(
                        "{}: a {cols} x {rows} matrix must have {} pixels",
                        f.name,
                        f.shape_pixels()
                    ));
                }
            }
            if let Shape::Ring { radius, .. } = f.shape {
                if radius.is_nan() || radius <= 0.0 {
                    errors.push(format!("{}: ring radius must be above 0", f.name));
                }
            }
            if !self.nodes.iter().any(|n| n.id == f.patch.node) {
                errors.push(format!(
                    "{}: node '{}' is not in the project",
                    f.name, f.patch.node
                ));
            }
            if !(1..=8).contains(&f.patch.output) {
                errors.push(format!(
                    "{}: output {} must be 1 to 8",
                    f.name, f.patch.output
                ));
            }
        }
        if let Some(tz) = &self.timezone {
            if tz.parse::<chrono_tz::Tz>().is_err() {
                errors.push(format!(
                    "time zone '{tz}' is not known (use a name like Europe/Copenhagen)"
                ));
            }
        }
        let mut sids = std::collections::HashSet::new();
        for sc in &self.scenes {
            if sc.id.is_empty() || !sids.insert(sc.id.as_str()) {
                errors.push(format!("scene id '{}' is empty or used twice", sc.id));
            }
        }
        let mut mids = std::collections::HashSet::new();
        for m in &self.modes {
            if m.id.is_empty() || !mids.insert(m.id.as_str()) {
                errors.push(format!("mode id '{}' is empty or used twice", m.id));
            }
            for (i, sl) in m.slots.iter().enumerate() {
                if !sids.contains(sl.scene.as_str()) {
                    errors.push(format!(
                        "mode {}, slot {}: scene '{}' is not in the library",
                        m.name,
                        i + 1,
                        sl.scene
                    ));
                }
                if let Some(alt) = &sl.instead {
                    if !sids.contains(alt.scene.as_str()) {
                        errors.push(format!(
                            "mode {}, slot {}: other scene '{}' is not in the library",
                            m.name,
                            i + 1,
                            alt.scene
                        ));
                    }
                }
                match sl.start {
                    Start::Clock { minute } if minute >= 24 * 60 => {
                        errors.push(format!("mode {}, slot {}: time past 23:59", m.name, i + 1))
                    }
                    Start::Sun { offset, .. } if offset.abs() > 12 * 60 => errors.push(format!(
                        "mode {}, slot {}: sun offset beyond 12 hours",
                        m.name,
                        i + 1
                    )),
                    _ => {}
                }
            }
        }
        let mut sens = std::collections::HashSet::new();
        for se in &self.sensors {
            let ok = !se.id.is_empty()
                && se
                    .id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            if !ok || !sens.insert(se.id.as_str()) {
                errors.push(format!(
                    "sensor id '{}' must be unique and use only letters, digits, - and _",
                    se.id
                ));
            }
            if se.topic.trim().is_empty() {
                errors.push(format!("sensor {}: needs an MQTT topic", se.name));
            }
        }
        let mut bids = std::collections::HashSet::new();
        for b in &self.bindings {
            if b.id.is_empty() || !bids.insert(b.id.as_str()) {
                errors.push(format!("binding id '{}' is empty or used twice", b.id));
            }
            if ![b.in_min, b.in_max, b.out_min, b.out_max]
                .iter()
                .all(|v| v.is_finite())
            {
                errors.push(format!("binding {}: ranges must be numbers", b.id));
            }
        }
        if let Some(site) = self.site {
            if !(-90.0..=90.0).contains(&site.latitude)
                || !(-180.0..=180.0).contains(&site.longitude)
            {
                errors
                    .push("location: latitude must be -90 to 90 and longitude -180 to 180".into());
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    pub fn scene(&self, id: &str) -> Option<&SavedScene> {
        self.scenes.iter().find(|s| s.id == id)
    }

    /// Index in `spaces` of the space a fixture belongs to: the first whose box holds the
    /// fixture's centre (the middle of its pixels' bounding box). None: in no space.
    pub fn space_of(&self, f: &Fixture) -> Option<usize> {
        if self.spaces.is_empty() {
            return None;
        }
        let pts = f.pixel_positions();
        let pts = if pts.is_empty() {
            f.points.clone()
        } else {
            pts
        };
        let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
        for p in &pts {
            for k in 0..2 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        if pts.is_empty() {
            return None;
        }
        let c = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0];
        self.spaces.iter().position(|s| s.contains(c))
    }

    /// Which way north is in a space: its own setting, else the project's.
    pub fn north_of(&self, space: Option<&Space>) -> f32 {
        space.and_then(|s| s.north).unwrap_or(self.north)
    }

    pub fn empty() -> Self {
        Self {
            version: PROJECT_VERSION,
            name: "New project".into(),
            stage: Stage {
                width: 500.0,
                height: 300.0,
            },
            nodes: vec![],
            fixtures: vec![],
            zones: vec![],
            spaces: vec![],
            fps: default_fps(),
            scenes: vec![],
            modes: vec![],
            site: None,
            place: None,
            timezone: None,
            weather: false,
            sensors: vec![],
            bindings: vec![],
            power: Power::default(),
            floorplan: None,
            north: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Zone {
    pub id: String,
    pub name: String,
    /// Colour on the map, as `#rrggbb`.
    #[serde(default = "zone_color")]
    pub color: String,
    /// The space the zone was made in (id in `Project::spaces`). Lists only; the lights go by
    /// where each strip is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space: Option<String>,
    /// The part of the canvas the zone's light covers, on every strip that runs through it.
    /// None: the strips that are in the zone, whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area: Option<ZoneArea>,
    /// How far the zone's light fades out past its area or strips, in cm.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub soft_edge: f32,
}

/// Widest soft edge of a zone, in cm.
pub const MAX_SOFT_EDGE: f32 = 1000.0;

/// A zone's mask: a box or an ellipse on the stage, centre and size in cm.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ZoneArea {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// Degrees, clockwise.
    #[serde(default)]
    pub rotation: f32,
    /// An ellipse that fills the box, instead of the box itself.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub round: bool,
}

/// A building or floor: a named box on the stage, in centimetres (top-left corner and size).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Space {
    pub id: String,
    pub name: String,
    /// Colour on the map, as `#rrggbb`.
    #[serde(default = "zone_color")]
    pub color: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// Which way north is in this space, degrees clockwise from "up". None: the project's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub north: Option<f32>,
    /// Where this space's own floor plan picture lies on the stage (the picture is stored next to
    /// the settings, `GET/PUT /api/floorplan?space=<id>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floorplan: Option<Floorplan>,
}

impl Space {
    /// Is the stage point `p` (cm) inside the box?
    pub fn contains(&self, p: [f32; 2]) -> bool {
        p[0] >= self.x && p[0] <= self.x + self.w && p[1] >= self.y && p[1] <= self.y + self.h
    }
}

fn zone_color() -> String {
    "#5aa0ff".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Stage {
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    pub name: String,
    pub ip: IpAddr,
    /// Universes per output on the LightNode (1 to 4).
    #[serde(default = "default_upo")]
    pub universes_per_output: u16,
    /// The node's "first universe" setting.
    #[serde(default)]
    pub first_universe: u16,
    /// Send ArtSync after each frame. Only for nodes set to Sync mode; off by default
    /// (the LightNode then runs in timed mode and shows the latest data at its own rate).
    #[serde(default)]
    pub sync: bool,
    /// UDP port of the node. Always 6454 on real nodes; other values are for fake nodes in tests.
    #[serde(default = "default_port", skip_serializing_if = "is_default_port")]
    pub port: u16,
    /// What the node's power supply gives its strips, in amps. Frames that would draw more are
    /// dimmed for this node. None: no limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_amps: Option<f32>,
    /// Voltage of the node's strips and power supply, to show the limit and the draw in watts.
    #[serde(default = "default_volts", skip_serializing_if = "is_default_volts")]
    pub volts: f32,
}

fn default_volts() -> f32 {
    5.0
}

fn is_default_volts(v: &f32) -> bool {
    *v == default_volts()
}

fn default_upo() -> u16 {
    1
}

fn default_port() -> u16 {
    helioma_artnet::ARTNET_PORT
}

fn is_default_port(p: &u16) -> bool {
    *p == helioma_artnet::ARTNET_PORT
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Fixture {
    pub id: String,
    pub name: String,
    /// Polyline points on the stage, in centimetres. For a matrix, `points[0]` is its top-left
    /// corner; for a ring, its centre.
    pub points: Vec<[f32; 2]>,
    pub pixel_count: u32,
    pub patch: Patch,
    #[serde(default)]
    pub shape: Shape,
    /// Byte order the LEDs expect. RGB passes colours through unchanged, which is right when
    /// the node does the reordering.
    #[serde(default)]
    pub color_order: ColorOrder,
    /// Free-text LED type, e.g. "WS2812B 120/m". Informational for now; power data comes later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub led_type: Option<String>,
    /// This strip's own white balance (R, G, B, each 0..1), e.g. for LEDs from another batch.
    /// None: the project's (`Power::white_balance`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub white_balance: Option<[f32; 3]>,
    /// The zone the fixture belongs to (id in `Project::zones`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<String>,
    /// Switched off in the wiring, e.g. broken or not finished: dark in every scene and left out
    /// of the power count. Identify still lights it, so it can be found.
    #[serde(default, skip_serializing_if = "is_false")]
    pub off: bool,
    /// The most this strip gives, 0..1, to match a strip that is brighter than the others.
    /// None: full.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_brightness: Option<f32>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// How the pixels of a fixture are laid out.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Shape {
    /// Pixels spread evenly along `points`: a straight strip or one with corners.
    #[default]
    Polyline,
    /// A grid of `cols` x `rows` pixels, `spacing` cm apart, top-left corner at `points[0]`.
    Matrix {
        cols: u32,
        rows: u32,
        spacing: [f32; 2],
        /// Wired in zig-zag (every other line runs back).
        #[serde(default = "yes")]
        serpentine: bool,
        /// Wired column by column instead of row by row.
        #[serde(default)]
        vertical: bool,
        /// Corner where pixel 0 is.
        #[serde(default)]
        start: Corner,
        /// Clockwise rotation around the top-left corner, in degrees.
        #[serde(default)]
        rotation: f32,
    },
    /// Pixels evenly around a circle centred on `points[0]`.
    Ring {
        radius: f32,
        /// Where pixel 0 is, in degrees clockwise from 12 o'clock.
        #[serde(default)]
        start_angle: f32,
        #[serde(default = "yes")]
        clockwise: bool,
    },
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Corner {
    #[default]
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ColorOrder {
    #[default]
    Rgb,
    Rbg,
    Grb,
    Gbr,
    Brg,
    Bgr,
}

impl ColorOrder {
    /// For each byte on the wire, which of r (0), g (1), b (2) goes there.
    pub fn wire(self) -> [u8; 3] {
        match self {
            ColorOrder::Rgb => [0, 1, 2],
            ColorOrder::Rbg => [0, 2, 1],
            ColorOrder::Grb => [1, 0, 2],
            ColorOrder::Gbr => [1, 2, 0],
            ColorOrder::Brg => [2, 0, 1],
            ColorOrder::Bgr => [2, 1, 0],
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Patch {
    pub node: String,
    /// Output on the node, 1 to 8.
    pub output: u16,
    /// First pixel on that output (0-based), so several fixtures can share an output.
    #[serde(default)]
    pub start_pixel: u32,
}

pub const PIXELS_PER_UNIVERSE: u32 = 170;
/// A LightNode output carries at most 4 universes (680 pixels); allow some slack for odd setups.
pub const MAX_PIXELS_PER_FIXTURE: u32 = 4096;

impl Fixture {
    /// How much light the wiring lets this strip give, 0..1: 0 when it is off, else its max
    /// brightness.
    pub fn wiring_gain(&self) -> f32 {
        if self.off {
            return 0.0;
        }
        match self.max_brightness {
            Some(v) if v.is_nan() => 1.0,
            Some(v) => v.clamp(0.0, 1.0),
            None => 1.0,
        }
    }

    /// Number of pixels the shape defines (a matrix has exactly cols x rows).
    pub fn shape_pixels(&self) -> u32 {
        match self.shape {
            Shape::Matrix { cols, rows, .. } => cols.saturating_mul(rows),
            _ => self.pixel_count,
        }
    }

    /// Stage position of each pixel, in wiring order (pixel 0 first).
    pub fn pixel_positions(&self) -> Vec<[f32; 2]> {
        let Some(&origin) = self.points.first() else {
            return vec![];
        };
        match &self.shape {
            Shape::Polyline => self.polyline_positions(),
            Shape::Matrix {
                cols,
                rows,
                spacing,
                serpentine,
                vertical,
                start,
                rotation,
            } => {
                let (cols, rows) = (*cols, *rows);
                let n = (self.pixel_count.min(cols.saturating_mul(rows))) as usize;
                let (sin, cos) = rotation.to_radians().sin_cos();
                (0..n as u32)
                    .map(|i| {
                        let line_len = if *vertical { rows } else { cols };
                        let line = i / line_len;
                        let mut pos = i % line_len;
                        if *serpentine && line % 2 == 1 {
                            pos = line_len - 1 - pos;
                        }
                        let (mut col, mut row) = if *vertical { (line, pos) } else { (pos, line) };
                        if matches!(start, Corner::TopRight | Corner::BottomRight) {
                            col = cols - 1 - col;
                        }
                        if matches!(start, Corner::BottomLeft | Corner::BottomRight) {
                            row = rows - 1 - row;
                        }
                        let (x, y) = (col as f32 * spacing[0], row as f32 * spacing[1]);
                        [origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos]
                    })
                    .collect()
            }
            Shape::Ring {
                radius,
                start_angle,
                clockwise,
            } => {
                let n = self.pixel_count as usize;
                let dir = if *clockwise { 1.0 } else { -1.0 };
                (0..n)
                    .map(|i| {
                        let a = start_angle.to_radians()
                            + dir * std::f32::consts::TAU * i as f32 / n as f32;
                        [origin[0] + radius * a.sin(), origin[1] - radius * a.cos()]
                    })
                    .collect()
            }
        }
    }

    /// Pixels spread evenly along the polyline.
    fn polyline_positions(&self) -> Vec<[f32; 2]> {
        let n = self.pixel_count as usize;
        if n == 0 || self.points.is_empty() {
            return vec![];
        }
        if self.points.len() == 1 || n == 1 {
            return vec![self.points[0]; n];
        }
        let segs: Vec<f32> = self
            .points
            .windows(2)
            .map(|w| ((w[1][0] - w[0][0]).powi(2) + (w[1][1] - w[0][1]).powi(2)).sqrt())
            .collect();
        let total: f32 = segs.iter().sum();
        (0..n)
            .map(|i| {
                let mut d = total * i as f32 / (n - 1) as f32;
                for (k, len) in segs.iter().enumerate() {
                    if d <= *len || k == segs.len() - 1 {
                        let t = if *len > 0.0 { (d / len).min(1.0) } else { 0.0 };
                        let a = self.points[k];
                        let b = self.points[k + 1];
                        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                    }
                    d -= len;
                }
                unreachable!()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floorplan_lines_only_is_optional_and_round_trips() {
        let old: Floorplan = serde_json::from_str(r#"{"x":0,"y":0,"w":100,"h":50}"#).unwrap();
        assert_eq!((old.line_color, old.opacity), (None, 0.5));
        assert!(!serde_json::to_string(&old).unwrap().contains("line_color"));
        let fp = Floorplan {
            line_color: Some([255, 200, 0]),
            line_threshold: 0.7,
            ..old
        };
        let back: Floorplan = serde_json::from_str(&serde_json::to_string(&fp).unwrap()).unwrap();
        assert_eq!(back, fp);
    }

    #[test]
    fn positions_along_l_shape() {
        let f = Fixture {
            id: "f".into(),
            name: "f".into(),
            points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0]],
            pixel_count: 3,
            patch: Patch {
                node: "n".into(),
                output: 1,
                start_pixel: 0,
            },
            ..Default::default()
        };
        let p = f.pixel_positions();
        assert_eq!(p[0], [0.0, 0.0]);
        assert_eq!(p[1], [10.0, 0.0]);
        assert_eq!(p[2], [10.0, 10.0]);
    }

    #[test]
    fn a_strip_belongs_to_the_space_that_holds_its_centre() {
        let space = |id: &str, x: f32| Space {
            id: id.into(),
            name: id.into(),
            color: "#fff".into(),
            x,
            y: 0.0,
            w: 100.0,
            h: 100.0,
            north: Some(90.0),
            floorplan: None,
        };
        let mut p = Project::empty();
        let strip = |a: f32, b: f32| Fixture {
            points: vec![[a, 50.0], [b, 50.0]],
            pixel_count: 10,
            ..Default::default()
        };
        // Without spaces, nothing is in one.
        assert_eq!(p.space_of(&strip(10.0, 90.0)), None);
        p.spaces = vec![space("ground", 0.0), space("first", 200.0)];
        assert_eq!(p.space_of(&strip(10.0, 90.0)), Some(0));
        // Hanging over the edge: the centre decides.
        assert_eq!(p.space_of(&strip(180.0, 260.0)), Some(1));
        assert_eq!(p.space_of(&strip(120.0, 160.0)), None);
        assert_eq!(p.north_of(p.spaces.first()), 90.0);
        assert_eq!(p.north_of(None), 0.0);
        // A zone in a missing space and a space without a size are errors.
        p.zones = vec![Zone {
            id: "z".into(),
            name: "z".into(),
            color: "#fff".into(),
            space: Some("attic".into()),
            area: None,
            soft_edge: 0.0,
        }];
        p.spaces[1].w = 0.0;
        let errors = p.validate().unwrap_err();
        assert_eq!(errors.len(), 2, "{errors:?}");
    }

    fn fixture(shape: Shape, count: u32) -> Fixture {
        Fixture {
            id: "f".into(),
            name: "f".into(),
            points: vec![[100.0, 100.0]],
            pixel_count: count,
            shape,
            ..Default::default()
        }
    }

    #[test]
    fn serpentine_matrix_from_bottom_right() {
        let m = Shape::Matrix {
            cols: 3,
            rows: 2,
            spacing: [10.0, 5.0],
            serpentine: true,
            vertical: false,
            start: Corner::BottomRight,
            rotation: 0.0,
        };
        let p = fixture(m, 6).pixel_positions();
        // Bottom row right to left, then the top row back left to right.
        assert_eq!(
            p,
            vec![
                [120.0, 105.0],
                [110.0, 105.0],
                [100.0, 105.0],
                [100.0, 100.0],
                [110.0, 100.0],
                [120.0, 100.0]
            ]
        );
    }

    #[test]
    fn vertical_progressive_matrix() {
        let m = Shape::Matrix {
            cols: 2,
            rows: 2,
            spacing: [1.0, 1.0],
            serpentine: false,
            vertical: true,
            start: Corner::TopLeft,
            rotation: 0.0,
        };
        let p = fixture(m, 4).pixel_positions();
        assert_eq!(
            p,
            vec![
                [100.0, 100.0],
                [100.0, 101.0],
                [101.0, 100.0],
                [101.0, 101.0]
            ]
        );
    }

    #[test]
    fn ring_starts_at_twelve_and_turns_clockwise() {
        let r = Shape::Ring {
            radius: 10.0,
            start_angle: 0.0,
            clockwise: true,
        };
        let p = fixture(r, 4).pixel_positions();
        let close =
            |a: [f32; 2], b: [f32; 2]| (a[0] - b[0]).abs() < 1e-4 && (a[1] - b[1]).abs() < 1e-4;
        assert!(close(p[0], [100.0, 90.0]));
        assert!(close(p[1], [110.0, 100.0]));
        assert!(close(p[2], [100.0, 110.0]));
    }

    #[test]
    fn old_project_files_load_as_polylines() {
        let f: Fixture = serde_json::from_str(
            r#"{"id":"a","name":"a","points":[[0,0],[10,0]],"pixel_count":2,"patch":{"node":"n","output":1}}"#,
        )
        .unwrap();
        assert_eq!(f.shape, Shape::Polyline);
        assert_eq!(f.color_order, ColorOrder::Rgb);
    }

    #[test]
    fn validate_catches_bad_patch_and_duplicates() {
        let node = Node {
            id: "n".into(),
            name: "n".into(),
            ip: "192.168.1.201".parse().unwrap(),
            universes_per_output: 2,
            first_universe: 0,
            sync: false,
            port: 6454,
            max_amps: None,
            volts: 5.0,
        };
        let strip = |id: &str, node: &str, output: u16| Fixture {
            id: id.into(),
            name: id.into(),
            points: vec![[0.0, 0.0], [10.0, 0.0]],
            pixel_count: 10,
            patch: Patch {
                node: node.into(),
                output,
                start_pixel: 0,
            },
            ..Default::default()
        };
        let mut p = Project {
            nodes: vec![node.clone()],
            fixtures: vec![strip("a", "n", 1)],
            ..Project::empty()
        };
        assert!(p.validate().is_ok());
        p.nodes.push(Node {
            id: "m".into(),
            ..node
        });
        p.fixtures.push(strip("a", "ghost", 9));
        let errors = p.validate().unwrap_err();
        assert_eq!(errors.len(), 4, "{errors:?}"); // same IP, duplicate strip id, unknown node, bad output
    }
}
