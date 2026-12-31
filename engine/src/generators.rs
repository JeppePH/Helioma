//! The basic generators, each with a full set of parameters: solid colour, white (Kelvin),
//! gradient, noise, chase and sparkle, plus the sky, rain (`crate::rain`),
//! lightning (`crate::lightning`), fire (`crate::flames`), aurora (`crate::aurora`),
//! particles (`crate::particles`) and image or video (`crate::media`). Every generator returns linear RGB for one pixel.
//!
//! Older projects used rainbow, fire, breathe and a two-colour noise; they load as gradient,
//! noise and solid with the same look (see `Legacy`).

use crate::aurora::Aurora;
use crate::flames::Flames;
use crate::lightning::Lightning;
use crate::media::Media;
use crate::particles::Particles;
use crate::rain::Rain;
use crate::render::{kelvin_to_rgb, PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

/// One colour stop, `pos` 0..1.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Stop {
    pub pos: f32,
    pub color: Rgb,
    /// The colour follows a signal. While the signal has no value, `color` shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follow: Option<ColorFollow>,
}

/// A colour that follows a signal (the time, the sun, the weather, a sensor).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorFollow {
    pub signal: String,
    /// Colours at values of the signal, in any order.
    pub points: Vec<ColorPoint>,
}

/// The colour reached at a value of the signal. It stays until the next point's fade begins.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColorPoint {
    /// The signal's value, in its own unit (`time.hour`: 20.5 is 20:30).
    pub at: f64,
    pub color: Rgb,
    /// How far before `at` the change to this colour begins, in the signal's unit (0: at once).
    /// None: all the way from the point before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fade: Option<f64>,
}

/// The colour at `v` from `points`. Past the ends the end colours hold; with `wrap` (24 h, 360°)
/// the last point goes on to the first. None without points.
pub fn color_at(points: &[ColorPoint], v: f64, wrap: Option<f64>) -> Option<Rgb> {
    // Distance from a point up to the value, and on from the value to a point.
    let since = |p: &ColorPoint| match wrap {
        Some(w) => (v - p.at).rem_euclid(w),
        None => v - p.at,
    };
    let until = |p: &ColorPoint| wrap.unwrap_or(0.0) - since(p);
    let prev = points
        .iter()
        .filter(|p| since(p) >= 0.0)
        .min_by(|a, b| since(a).total_cmp(&since(b)));
    let next = points
        .iter()
        .filter(|p| until(p) > 0.0)
        .min_by(|a, b| until(a).total_cmp(&until(b)));
    let (prev, next) = match (prev, next) {
        (Some(p), Some(n)) => (p, n),
        (p, n) => return p.or(n).map(|p| p.color),
    };
    let left = until(next);
    let gap = since(prev) + left;
    let fade = next.fade.map_or(gap, |f| f.min(gap));
    Some(if left >= fade {
        prev.color
    } else {
        lerp(prev.color, next.color, (1.0 - left / fade) as f32)
    })
}

impl Generator {
    /// The palette's colour stops, for the generators that have a palette.
    pub fn stops_mut(&mut self) -> &mut [Stop] {
        match self {
            Generator::Gradient(g) => &mut g.stops,
            Generator::Noise(n) => &mut n.palette,
            Generator::Flames(f) => &mut f.palette,
            Generator::Particles(p) => &mut p.palette,
            Generator::Aurora(a) => &mut a.palette,
            _ => &mut [],
        }
    }

    /// Give palette colours that follow a signal their colour now. `value`: a signal's value, if
    /// it has one.
    pub fn follow_colors(&mut self, value: impl Fn(&str) -> Option<f64>) {
        for s in self.stops_mut() {
            let color = s.follow.as_ref().and_then(|f| {
                let v = value(&f.signal)?;
                color_at(&f.points, v, crate::signals::wrap_of(&f.signal))
            });
            if let Some(c) = color {
                s.color = c;
            }
        }
    }
}

/// How far a moving pattern has got: its phases at `at` (seconds since the engine started). From
/// there it moves at the rates its settings give ([`Generator::rates`]). When a setting that sets
/// a speed or a direction changes (a signal link, an edit), the engine starts a new Motion where
/// the old one had got to ([`crate::render::carry_motion`]), so the pattern turns or speeds up
/// smoothly instead of jumping. The default (zero at time zero) is plain `rate × t`.
///
/// Time and phases are f64: the engine runs for weeks, and an f32 count of seconds is only
/// good to 1/16 s after a week, which makes moving patterns stutter. Each generator brings its
/// phase back to a small number (wrapping, or splitting off the whole part) before f32 maths.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Motion {
    pub at: f64,
    pub base: [f64; 3],
}

impl Motion {
    pub fn phase(&self, rates: [f32; 3], t: f64) -> [f64; 3] {
        let dt = t - self.at;
        std::array::from_fn(|i| self.base[i] + rates[i] as f64 * dt)
    }
}

/// Where a pattern runs: across the room (its layer's area) or along each fixture.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Space {
    #[default]
    Stage,
    Strip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GradientShape {
    /// Bands across the area in a direction.
    #[default]
    Linear,
    /// Rings around the centre.
    Radial,
    /// Sweeps around the centre like a clock hand.
    Angular,
    /// Diamonds around the centre.
    Diamond,
}

/// What happens past the last colour stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Repeat {
    /// Keep the end colours.
    #[default]
    Clamp,
    /// Start over.
    Repeat,
    /// Go back and forth.
    Mirror,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Gradient {
    pub stops: Vec<Stop>,
    pub shape: GradientShape,
    /// Direction in degrees (0 = left to right, 90 = top to bottom); for angular, where it starts.
    pub angle: f32,
    /// Centre for radial, angular and diamond, 0..1 across the area.
    pub center: [f32; 2],
    /// How many times the colours fit across.
    pub scale: f32,
    /// Shift of the colours, 0..1.
    pub offset: f32,
    pub repeat: Repeat,
    /// Movement in repeats per second (negative: the other way).
    pub speed: f32,
    pub space: Space,
    /// Hard edges between stops instead of blends.
    pub hard: bool,
    #[serde(skip)]
    pub motion: Motion,
}

impl Default for Gradient {
    fn default() -> Self {
        Self {
            stops: vec![
                Stop {
                    pos: 0.0,
                    color: [1.0, 0.2, 0.02],
                    ..Stop::default()
                },
                Stop {
                    pos: 1.0,
                    color: [0.1, 0.2, 1.0],
                    ..Stop::default()
                },
            ],
            shape: GradientShape::Linear,
            angle: 0.0,
            center: [0.5, 0.5],
            scale: 1.0,
            offset: 0.0,
            repeat: Repeat::Clamp,
            speed: 0.0,
            space: Space::Stage,
            hard: false,
            motion: Motion::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoiseStyle {
    /// Soft clouds.
    #[default]
    Smooth,
    /// Billowing, with dark creases.
    Turbulent,
    /// Bright veins and ridges (lightning, water caustics, marble).
    Ridged,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Noise {
    /// Colours from low to high noise values.
    pub palette: Vec<Stop>,
    pub style: NoiseStyle,
    /// Size of the features: how many fit across the area.
    pub scale: f32,
    /// Octaves, 1..8: more gives finer detail.
    pub detail: u32,
    /// How strong each finer octave is, 0..1.
    pub roughness: f32,
    /// Size step between octaves (2 is usual).
    pub lacunarity: f32,
    /// How fast the pattern changes shape.
    pub evolve: f32,
    /// Direction the pattern drifts, degrees. On the plan (the default): the way it moves, 0 =
    /// right, 90 = down, 270 = up. With `drift_compass`: the compass bearing the wind comes from,
    /// as weather reports give it (0 = from the north, 90 = from the east).
    pub drift_angle: f32,
    /// `drift_angle` is a compass bearing (where the wind comes from), turned onto the plan with
    /// the plan's north, so the pattern blows the same way as the wind outside.
    pub drift_compass: bool,
    /// Drift speed in features per second.
    pub drift_speed: f32,
    /// Above 1: features stretched sideways; below 1: stretched up and down.
    pub stretch: f32,
    /// Amplitude: how far the noise swings around its level. 0 gives one flat colour.
    pub contrast: f32,
    /// Offset, -1..1: shifts every value toward the low or the high colours.
    pub balance: f32,
    /// Exponent applied to the 0..1 value: above 1 the low colours spread and the highs become
    /// sparse peaks; below 1 the opposite.
    pub exponent: f32,
    /// 0..1: 0 keeps soft gradients, 1 gives near-hard edges between low and high. Unlike
    /// amplitude it never pushes values past the ends of the palette.
    pub sharpness: f32,
    /// Darken toward one side, 0..1 (flames fade upward).
    pub fade: f32,
    /// Side to darken toward, degrees (270 = top).
    pub fade_angle: f32,
    /// Another number gives another pattern.
    pub seed: u32,
    pub space: Space,
    /// Which way north is on the plan, degrees clockwise from up (filled in from the project).
    #[serde(skip)]
    pub north: f32,
    #[serde(skip)]
    pub motion: Motion,
}

impl Default for Noise {
    fn default() -> Self {
        Self {
            palette: vec![
                Stop {
                    pos: 0.0,
                    color: [0.02, 0.05, 0.3],
                    ..Stop::default()
                },
                Stop {
                    pos: 1.0,
                    color: [0.6, 0.8, 1.0],
                    ..Stop::default()
                },
            ],
            style: NoiseStyle::Smooth,
            scale: 3.0,
            detail: 3,
            roughness: 0.5,
            lacunarity: 2.0,
            evolve: 0.1,
            drift_angle: 0.0,
            drift_compass: false,
            drift_speed: 0.0,
            stretch: 1.0,
            contrast: 1.0,
            balance: 0.0,
            exponent: 1.0,
            sharpness: 0.0,
            fade: 0.0,
            fade_angle: 270.0,
            seed: 0,
            space: Space::Stage,
            north: 0.0,
            motion: Motion::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Chase {
    pub color: Rgb,
    pub background: Rgb,
    /// Laps per second.
    pub speed: f32,
    /// Length of each segment as a fraction of the gap between segments' starts.
    pub width: f32,
    /// Segments per fixture (along each strip) or across the area (across the map).
    pub count: f32,
    /// 0: hard segment; 1: fading tail.
    pub softness: f32,
    /// Along each strip: run from the last pixel to the first. Across the map in rings: run
    /// inward. (A straight run across the map turns with `angle` instead.)
    pub reverse: bool,
    /// Along each strip (default, as before) or across the map as one wave.
    pub space: Space,
    /// Across the map: straight bands (linear) or rings from `center` (radial).
    pub shape: GradientShape,
    /// Across the map, straight: the way it runs in degrees (0 = left to right, 90 = top to bottom).
    pub angle: f32,
    /// Across the map, rings: where they start, 0..1 across the area.
    pub center: [f32; 2],
    #[serde(skip)]
    pub motion: Motion,
}

impl Default for Chase {
    fn default() -> Self {
        Self {
            color: [1.0; 3],
            background: [0.0; 3],
            speed: 0.3,
            width: 0.1,
            count: 1.0,
            softness: 1.0,
            reverse: false,
            space: Space::Strip,
            shape: GradientShape::Linear,
            angle: 0.0,
            center: [0.5, 0.5],
            motion: Motion::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sparkle {
    pub color: Rgb,
    pub background: Rgb,
    /// Fraction of pixels flashing at a time, 0..1.
    pub density: f32,
    /// Flashes per second per pixel.
    pub speed: f32,
    /// How long a flash lasts, as a fraction of its turn, 0.05..1.
    pub decay: f32,
    #[serde(skip)]
    pub motion: Motion,
}

impl Default for Sparkle {
    fn default() -> Self {
        Self {
            color: [1.0, 0.9, 0.7],
            background: [0.0; 3],
            density: 0.08,
            speed: 1.5,
            decay: 1.0,
            motion: Motion::default(),
        }
    }
}

/// The sky outside, for rooms that follow the real day. The engine fills in where the sun is
/// and which way north is (see [`Sky::live`]); the settings say how strongly the sun side stands
/// out and how bright the night stays. Clouds are a noise layer on top, not part of the sky.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sky {
    /// How much brighter and warmer the side facing the sun is, 0 (even) ..1.
    pub sun_side: f32,
    /// Brightness of the side facing away from the sun, 0 (black) ..2; 1 as the sky is. With the
    /// sun well under the horizon every side is the night side.
    pub night_side: f32,
    /// Night sky brightness, 0 (black between dusk and dawn) ..1; 0.5 is a moonlit blue.
    pub night: f32,
    /// Difference between the sun side and the shade side, 0 (none) ..2; 1 as the sky is.
    pub contrast: f32,
    /// How wide the sun side reaches round the room, 0 (a narrow beam) ..1 (all round); 0.5 natural.
    pub sun_width: f32,
    /// Colour strength, 0 (grey) ..2; 1 as the sky is.
    pub saturation: f32,
    /// Extra colour at dawn and dusk, 0 (none) ..2; 1 as the sky is.
    pub glow: f32,
    /// Shift towards warm (+) or cool (−) light, −1..1.
    pub warmth: f32,
    /// Overall brightness, 0..2.
    pub brightness: f32,
    /// Sun height in degrees (from `sun.elevation`).
    pub elevation: f32,
    /// Sun direction, degrees clockwise from north (from `sun.azimuth`).
    pub azimuth: f32,
    /// Which way north is on the plan, degrees clockwise from up (from the project).
    pub north: f32,
}

impl Default for Sky {
    fn default() -> Self {
        Self {
            sun_side: 0.7,
            night_side: 1.0,
            night: 0.5,
            contrast: 1.0,
            sun_width: 0.5,
            saturation: 1.0,
            glow: 1.0,
            warmth: 0.0,
            brightness: 1.0,
            // Until the engine fills them in: a fair afternoon, sun in the south.
            elevation: 30.0,
            azimuth: 180.0,
            north: 0.0,
        }
    }
}

/// Sky colours by sun height: (degrees, colour facing the sun, colour facing away).
const SKY_KEYS: [(f32, Rgb, Rgb); 8] = [
    (-18.0, [0.02, 0.03, 0.09], [0.02, 0.03, 0.09]),
    (-8.0, [0.10, 0.08, 0.22], [0.04, 0.06, 0.16]),
    // The blue hour, before the pink and orange at the horizon.
    (-5.0, [0.22, 0.18, 0.42], [0.08, 0.10, 0.28]),
    (-3.0, [0.75, 0.30, 0.35], [0.15, 0.15, 0.40]),
    (2.0, [1.00, 0.50, 0.18], [0.35, 0.40, 0.75]),
    (10.0, [1.00, 0.78, 0.50], [0.50, 0.65, 1.00]),
    (35.0, [1.00, 0.95, 0.88], [0.55, 0.72, 1.00]),
    (90.0, [1.00, 0.95, 0.88], [0.55, 0.72, 1.00]),
];

fn mix(a: Rgb, b: Rgb, k: f32) -> Rgb {
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let k = ((x - a) / (b - a)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

impl Sky {
    /// Fill in the sun and north from live values (signals and the project).
    pub fn live(&mut self, elevation: Option<f64>, azimuth: Option<f64>, north: f32) {
        if let Some(e) = elevation {
            self.elevation = e as f32;
        }
        if let Some(a) = azimuth {
            self.azimuth = a as f32;
        }
        self.north = north;
    }

    /// The two sky colours at the current sun height: facing the sun, facing away.
    fn colours(&self) -> (Rgb, Rgb) {
        let e = self.elevation.clamp(-18.0, 90.0);
        let i = SKY_KEYS
            .windows(2)
            .position(|w| e <= w[1].0)
            .unwrap_or(SKY_KEYS.len() - 2);
        let (a, b) = (SKY_KEYS[i], SKY_KEYS[i + 1]);
        let k = ((e - a.0) / (b.0 - a.0)).clamp(0.0, 1.0);
        (mix(a.1, b.1, k), mix(a.2, b.2, k))
    }

    pub fn sample(&self, p: &PixelCtx) -> Rgb {
        let (toward, away) = self.colours();
        // Which way the pixel lies from the middle of the room, as a compass bearing.
        let dx = (p.x - 0.5) * p.aspect.max(0.01);
        let dy = p.y - 0.5;
        let r = (dx.hypot(dy) / 0.5 * 2.0).min(1.0);
        let bearing = dx.atan2(-dy).to_degrees() - self.north;
        let d = (bearing - self.azimuth).to_radians();
        // 1 on the sun side, 0 opposite; near the middle of the room, in between. Sun width bends
        // the curve: narrow lights only the side right under the sun, wide reaches round.
        let k = 2f32.powf((0.5 - self.sun_width.clamp(0.0, 1.0)) * 4.0);
        let lobe = (0.5 + 0.5 * d.cos()).max(0.0).powf(k);
        let facing = 0.5 + (lobe - 0.5) * r;
        let side = self.sun_side.clamp(0.0, 1.0);
        // Contrast pushes the two sides further apart (or together), past the sky's own colours.
        let w = 0.5 + (facing - 0.5) * side * self.contrast.clamp(0.0, 2.0);
        let mut c = [0, 1, 2].map(|i| (away[i] + (toward[i] - away[i]) * w).max(0.0));
        // Night brightness: 0.5 keeps the colours above, 0 is black, 1 twice as bright. Close to 0
        // the dark also lasts until civil dawn (sun 6 degrees under the horizon), so at 0 the
        // first blue forms there, then the glow, as at a real sunrise; sunset is the reverse.
        let level = self.night.clamp(0.0, 1.0) * 2.0 - 1.0;
        let dark = (-level).max(0.0).powi(3);
        let (from, to) = (-10.0 + 4.0 * dark, -2.0 + 2.0 * dark);
        let night = 1.0 + level * (1.0 - smoothstep(from, to, self.elevation));
        // Colour strength, with extra at dawn and dusk (sun within a few degrees of the horizon).
        let twilight = 1.0 - smoothstep(3.0, 10.0, (self.elevation + 1.0).abs());
        let sat =
            self.saturation.clamp(0.0, 2.0) * (1.0 + (self.glow.clamp(0.0, 2.0) - 1.0) * twilight);
        let grey = 0.3 * c[0] + 0.55 * c[1] + 0.15 * c[2];
        c = c.map(|v| (grey + (v - grey) * sat).max(0.0));
        let warm = self.warmth.clamp(-1.0, 1.0) * 0.25;
        let tint = [1.0 + warm, 1.0, 1.0 - warm];
        // The night side: how far the pixel lies from the sun, everywhere once the sun is gone.
        let sunlit = facing * smoothstep(-10.0, -4.0, self.elevation);
        let shade = 1.0 + (self.night_side.clamp(0.0, 2.0) - 1.0) * (1.0 - sunlit);
        let gain = night * shade * self.brightness.clamp(0.0, 2.0);
        [0, 1, 2].map(|i| (c[i] * tint[i] * gain).max(0.0))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", from = "Legacy")]
pub enum Generator {
    /// One colour everywhere.
    Solid {
        color: Rgb,
    },
    /// White light at a colour temperature.
    Kelvin {
        kelvin: f32,
    },
    Gradient(Gradient),
    Noise(Noise),
    /// Lit segments running along every fixture.
    Chase(Chase),
    /// Random pixels flash and fade.
    Sparkle(Sparkle),
    /// The sky outside: its colour follows the sun's height, the side of the house facing the
    /// sun is lit warmer and brighter.
    Sky(Sky),
    /// Rain on a window, from trickling drops to hard rain.
    Rain(Rain),
    /// Branching strikes that flicker and glow out.
    Lightning(Lightning),
    /// Fire: flames rising from one edge, with sparks and embers. (`fire` in a project file is
    /// the retired generator that loads as noise.)
    Flames(Flames),
    /// A picture or video of your own.
    Media(Media),
    /// Sparks: fireworks, shooting stars, snow, embers.
    Particles(Particles),
    /// Northern lights: folding curtains with rays.
    Aurora(Aurora),
}

impl Default for Generator {
    fn default() -> Self {
        Generator::Kelvin { kelvin: 2700.0 }
    }
}

/// What project files may contain: today's generators plus the retired ones.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Legacy {
    Solid {
        color: Rgb,
    },
    Kelvin {
        kelvin: f32,
    },
    Gradient(Gradient),
    Noise(NoiseLegacy),
    Chase(Chase),
    Sparkle(Sparkle),
    Sky(Sky),
    Rain(Rain),
    Lightning(Lightning),
    Flames(Flames),
    Media(Media),
    Particles(Particles),
    Aurora(Aurora),
    Rainbow {
        #[serde(default)]
        speed: f32,
        #[serde(default = "one")]
        scale: f32,
        #[serde(default)]
        angle: f32,
        #[serde(default)]
        space: Space,
    },
    Fire {
        #[serde(default = "half")]
        intensity: f32,
        #[serde(default = "one")]
        speed: f32,
    },
    Breathe {
        color: Rgb,
    },
}

#[derive(Deserialize)]
struct NoiseLegacy {
    #[serde(flatten)]
    noise: Noise,
    color_a: Option<Rgb>,
    color_b: Option<Rgb>,
    speed: Option<f32>,
}

fn one() -> f32 {
    1.0
}

fn half() -> f32 {
    0.5
}

impl From<Legacy> for Generator {
    fn from(l: Legacy) -> Self {
        match l {
            Legacy::Solid { color } | Legacy::Breathe { color } => Generator::Solid { color },
            Legacy::Kelvin { kelvin } => Generator::Kelvin { kelvin },
            Legacy::Gradient(g) => Generator::Gradient(g),
            Legacy::Noise(n) => {
                let mut noise = n.noise;
                if let (Some(a), Some(b)) = (n.color_a, n.color_b) {
                    // Two-colour clouds: the old scale was 1/4 of today's.
                    noise.palette = [(0.0, a), (1.0, b)]
                        .map(|(pos, color)| Stop {
                            pos,
                            color,
                            ..Stop::default()
                        })
                        .to_vec();
                    noise.scale *= 4.0;
                }
                if let Some(s) = n.speed {
                    noise.evolve = s;
                }
                Generator::Noise(noise)
            }
            Legacy::Chase(c) => Generator::Chase(c),
            Legacy::Sparkle(s) => Generator::Sparkle(s),
            Legacy::Sky(s) => Generator::Sky(s),
            Legacy::Rain(r) => Generator::Rain(r),
            Legacy::Lightning(l) => Generator::Lightning(l),
            Legacy::Flames(f) => Generator::Flames(f),
            Legacy::Media(m) => Generator::Media(m),
            Legacy::Particles(p) => Generator::Particles(p),
            Legacy::Aurora(a) => Generator::Aurora(a),
            Legacy::Rainbow {
                speed,
                scale,
                angle,
                space,
            } => Generator::Gradient(Gradient {
                stops: rainbow(),
                angle,
                scale,
                repeat: Repeat::Repeat,
                speed: -speed,
                space,
                ..Gradient::default()
            }),
            Legacy::Fire { intensity, speed } => Generator::Noise(fire(intensity, speed)),
        }
    }
}

/// Hue wheel as colour stops.
pub fn rainbow() -> Vec<Stop> {
    (0..=6)
        .map(|i| Stop {
            pos: i as f32 / 6.0,
            color: crate::render::hsv((i % 6) as f32 / 6.0, 1.0, 1.0),
            ..Stop::default()
        })
        .collect()
}

/// Flames: noise drifting up through a fire palette, fading toward the top.
pub fn fire(intensity: f32, speed: f32) -> Noise {
    Noise {
        palette: vec![
            Stop {
                pos: 0.0,
                color: [0.0; 3],
                ..Stop::default()
            },
            Stop {
                pos: 0.35,
                color: [0.5, 0.02, 0.0],
                ..Stop::default()
            },
            Stop {
                pos: 0.65,
                color: [1.0, 0.25, 0.0],
                ..Stop::default()
            },
            Stop {
                pos: 0.85,
                color: [1.0, 0.6, 0.05],
                ..Stop::default()
            },
            Stop {
                pos: 1.0,
                color: [1.0, 0.9, 0.4],
                ..Stop::default()
            },
        ],
        style: NoiseStyle::Turbulent,
        scale: 5.0,
        detail: 4,
        evolve: speed * 0.6,
        drift_angle: 270.0,
        drift_speed: speed * 1.2,
        stretch: 0.6,
        contrast: 1.4,
        fade: 1.0 - intensity.clamp(0.0, 1.0) * 0.6,
        fade_angle: 270.0,
        ..Noise::default()
    }
}

impl Generator {
    /// True when the generator depends only on position (not on the order along a strip), so it
    /// can be drawn as an image of the stage.
    pub fn is_spatial(&self) -> bool {
        match self {
            Generator::Chase(c) => c.space == Space::Stage,
            Generator::Gradient(g) => g.space == Space::Stage,
            Generator::Noise(n) => n.space == Space::Stage,
            Generator::Rain(r) => r.space == Space::Stage,
            Generator::Flames(f) => f.space == Space::Stage,
            Generator::Particles(p) => p.space == Space::Stage,
            _ => true,
        }
    }

    /// How fast each phase of a moving pattern runs, per second, and where it has got to.
    /// None for generators that don't move.
    pub fn motion(&self) -> Option<(Motion, [f32; 3])> {
        match self {
            Generator::Gradient(g) => Some((g.motion, g.rates())),
            Generator::Noise(n) => Some((n.motion, n.rates())),
            Generator::Chase(c) => Some((c.motion, c.rates())),
            Generator::Sparkle(s) => Some((s.motion, s.rates())),
            Generator::Rain(r) => Some((r.motion, r.rates())),
            Generator::Flames(f) => Some((f.motion, f.rates())),
            Generator::Media(m) => Some((m.motion, m.rates())),
            Generator::Particles(p) => Some((p.motion, p.rates())),
            Generator::Aurora(a) => Some((a.motion, a.rates())),
            _ => None,
        }
    }

    /// A gradient that stands still and keeps its end colours: it shows just as it is set, never
    /// shifted by where it had moved to before (that could leave one end colour everywhere).
    pub fn rests(&self) -> bool {
        matches!(self, Generator::Gradient(g) if g.speed == 0.0 && g.repeat == Repeat::Clamp)
    }

    pub fn motion_mut(&mut self) -> Option<&mut Motion> {
        match self {
            Generator::Gradient(g) => Some(&mut g.motion),
            Generator::Noise(n) => Some(&mut n.motion),
            Generator::Chase(c) => Some(&mut c.motion),
            Generator::Sparkle(s) => Some(&mut s.motion),
            Generator::Rain(r) => Some(&mut r.motion),
            Generator::Flames(f) => Some(&mut f.motion),
            Generator::Media(m) => Some(&mut m.motion),
            Generator::Particles(p) => Some(&mut p.motion),
            Generator::Aurora(a) => Some(&mut a.motion),
            _ => None,
        }
    }

    /// `t` is seconds since start.
    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        match self {
            Generator::Solid { color } => *color,
            Generator::Kelvin { kelvin } => kelvin_to_rgb(*kelvin),
            Generator::Gradient(g) => g.sample(p, t),
            Generator::Noise(n) => n.sample(p, t),
            Generator::Chase(c) => c.sample(p, t),
            Generator::Sparkle(s) => s.sample(p, t),
            Generator::Sky(s) => s.sample(p),
            Generator::Rain(r) => r.sample(p, t),
            Generator::Lightning(l) => l.sample(p, t),
            Generator::Flames(f) => f.sample(p, t),
            Generator::Media(m) => m.sample(p, t),
            Generator::Particles(g) => g.sample(p, t),
            Generator::Aurora(a) => a.sample(p, t),
        }
    }
}

/// Offset from `center` with both axes in units of the area's shorter side, so circles stay round.
fn centred(p: &PixelCtx, center: [f32; 2]) -> (f32, f32) {
    let aspect = if p.aspect > 0.0 { p.aspect } else { 1.0 };
    let (dx, dy) = (p.x - center[0], p.y - center[1]);
    if aspect >= 1.0 {
        (dx * aspect, dy)
    } else {
        (dx, dy / aspect)
    }
}

/// Position 0..1 across the area in a direction (stage), or along the fixture (strip).
fn along(p: &PixelCtx, angle: f32, space: Space) -> f32 {
    match space {
        Space::Strip => p.u,
        Space::Stage => {
            let (s, c) = angle.to_radians().sin_cos();
            // Project the unit square onto the direction and normalise to 0..1.
            let v = p.x * c + p.y * s;
            let lo = c.min(0.0) + s.min(0.0);
            let hi = c.max(0.0) + s.max(0.0);
            if hi - lo > 1e-6 {
                (v - lo) / (hi - lo)
            } else {
                0.0
            }
        }
    }
}

impl Gradient {
    fn rates(&self) -> [f32; 3] {
        [self.speed, 0.0, 0.0]
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let base = match (self.space, self.shape) {
            (Space::Strip, _) | (_, GradientShape::Linear) => along(p, self.angle, self.space),
            (Space::Stage, shape) => {
                let (dx, dy) = centred(p, self.center);
                match shape {
                    GradientShape::Radial => (dx * dx + dy * dy).sqrt() * 2.0,
                    GradientShape::Angular => {
                        (dy.atan2(dx) / TAU - self.angle / 360.0).rem_euclid(1.0)
                    }
                    _ => {
                        let (s, c) = self.angle.to_radians().sin_cos();
                        let (rx, ry) = (dx * c + dy * s, -dx * s + dy * c);
                        (rx.abs() + ry.abs()) * 2.0
                    }
                }
            }
        };
        let pos = (base * self.scale + self.offset) as f64 - self.motion.phase(self.rates(), t)[0];
        let pos = match self.repeat {
            Repeat::Clamp => pos.clamp(0.0, 1.0) as f32,
            Repeat::Repeat => pos.rem_euclid(1.0) as f32,
            Repeat::Mirror => {
                let m = pos.rem_euclid(2.0) as f32;
                if m > 1.0 {
                    2.0 - m
                } else {
                    m
                }
            }
        };
        palette(&self.stops, pos, self.hard)
    }
}

impl Noise {
    /// The way the pattern moves on the plan, degrees (0 = right, 90 = down).
    pub fn drift_on_plan(&self) -> f32 {
        if self.drift_compass {
            // Wind from bearing B blows toward B + 180; on the plan that is B + 180 + north
            // clockwise from up, and "up" is 270 in the plan's angles.
            (self.drift_angle + self.north + 90.0).rem_euclid(360.0)
        } else {
            self.drift_angle
        }
    }

    fn rates(&self) -> [f32; 3] {
        let (ds, dc) = self.drift_on_plan().to_radians().sin_cos();
        [dc * self.drift_speed, ds * self.drift_speed, self.evolve]
    }

    /// Noise value 0..1 at the pixel (before the palette).
    pub fn value(&self, p: &PixelCtx, t: f64) -> f32 {
        let scale = self.scale.max(0.01);
        let stretch = self.stretch.clamp(0.05, 20.0);
        let (x, y) = match self.space {
            Space::Strip => (p.u * scale, 0.0),
            Space::Stage => (p.sx * scale / stretch, p.sy * scale),
        };
        // Noise coordinates in f64: the drift and evolve phases grow without bound.
        let [px, py, pz] = self.motion.phase(self.rates(), t);
        let x = x as f64 - px;
        let y = y as f64 - py;
        let seed = self.seed as f32 * 17.13;
        let z = pz + seed as f64;
        let octaves = self.detail.clamp(1, 8);
        let (mut sum, mut amp, mut freq, mut norm, mut norm2) = (0.0, 1.0, 1.0f32, 0.0, 0.0);
        for i in 0..octaves {
            let o = (i as f32 * 7.31) as f64;
            let f = freq as f64;
            let n = value_noise(
                x * f + o + seed as f64,
                y * f - o,
                z * (1.0 + i as f32 * 0.37) as f64,
            );
            let n = match self.style {
                NoiseStyle::Smooth => n,
                NoiseStyle::Turbulent => (n * 2.0 - 1.0).abs(),
                NoiseStyle::Ridged => {
                    let r = 1.0 - (n * 2.0 - 1.0).abs();
                    r * r
                }
            };
            sum += n * amp;
            norm += amp;
            norm2 += amp * amp;
            amp *= self.roughness.clamp(0.0, 1.0);
            freq *= self.lacunarity.clamp(1.1, 4.0);
        }
        let v = if norm > 0.0 { sum / norm } else { 0.0 };
        // Spread the values evenly whatever the style and detail: centre on the style's mean and
        // scale by its spread (octaves average out, so the spread shrinks with detail).
        let (mean, sd) = match self.style {
            NoiseStyle::Smooth => (0.51, 0.136),
            NoiseStyle::Turbulent => (0.23, 0.15),
            NoiseStyle::Ridged => (0.62, 0.22),
        };
        let sd = sd * if norm > 0.0 { norm2.sqrt() / norm } else { 1.0 };
        let mut v = (v - mean) / sd * 0.2 * self.contrast.max(0.0)
            + 0.5
            + self.balance.clamp(-1.0, 1.0) * 0.5;
        if self.fade > 0.0 && self.space == Space::Stage {
            let g = along(p, self.fade_angle, Space::Stage);
            v -= self.fade.clamp(0.0, 1.0) * g * 1.2;
        }
        let mut v = v.clamp(0.0, 1.0);
        if self.sharpness > 0.0 {
            v = gain(v, 0.5 + self.sharpness.clamp(0.0, 1.0) * 0.49);
        }
        let e = self.exponent.clamp(0.1, 10.0);
        if e != 1.0 {
            v = v.powf(e);
        }
        v
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        palette(&self.palette, self.value(p, t), false)
    }
}

impl Chase {
    fn rates(&self) -> [f32; 3] {
        [self.speed, 0.0, 0.0]
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let count = self.count.max(1.0);
        let head = self.motion.phase(self.rates(), t)[0].rem_euclid(1.0) as f32;
        let u = match (self.space, self.shape) {
            (Space::Strip, _) => {
                if self.reverse {
                    1.0 - p.u
                } else {
                    p.u
                }
            }
            (Space::Stage, GradientShape::Radial) => {
                let (dx, dy) = centred(p, self.center);
                // 0 at the centre, 1 at the middle of the nearest side: rings run outward.
                let r = (dx * dx + dy * dy).sqrt() * 2.0;
                if self.reverse {
                    -r
                } else {
                    r
                }
            }
            (Space::Stage, _) => along(p, self.angle, Space::Stage),
        };
        let d = ((head - u) * count).rem_euclid(1.0); // distance behind the nearest head
        let w = (self.width * count).clamp(0.001, 1.0);
        if d < w {
            let k = 1.0 - self.softness.clamp(0.0, 1.0) * (d / w);
            lerp(self.background, self.color, k)
        } else {
            self.background
        }
    }
}

impl Sparkle {
    fn rates(&self) -> [f32; 3] {
        [self.speed.max(0.01), 0.0, 0.0]
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let offset = hash01(p.seed, 7);
        let clock = self.motion.phase(self.rates(), t)[0] + offset as f64;
        let slot = clock.floor() as i64 as u32;
        let fract = (clock - clock.floor()) as f32;
        if hash01(p.seed ^ slot.wrapping_mul(2_654_435_761), 3) < self.density.clamp(0.0, 1.0) {
            let k = (1.0 - fract / self.decay.clamp(0.05, 1.0)).max(0.0);
            lerp(self.background, self.color, k * k)
        } else {
            self.background
        }
    }
}

/// Colour at `pos` (0..1) between stops (sorted by position or not).
pub fn palette(stops: &[Stop], pos: f32, hard: bool) -> Rgb {
    let mut prev: Option<&Stop> = None;
    let mut next: Option<&Stop> = None;
    for s in stops {
        if s.pos <= pos && prev.is_none_or(|p| s.pos >= p.pos) {
            prev = Some(s);
        }
        if s.pos > pos && next.is_none_or(|n| s.pos < n.pos) {
            next = Some(s);
        }
    }
    match (prev, next) {
        (None, None) => [0.0; 3],
        (Some(a), None) => a.color,
        (None, Some(b)) => b.color,
        (Some(a), Some(_)) if hard => a.color,
        (Some(a), Some(b)) => lerp(a.color, b.color, (pos - a.pos) / (b.pos - a.pos).max(1e-6)),
    }
}

fn lerp(a: Rgb, b: Rgb, k: f32) -> Rgb {
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

/// Perlin's gain: an S-curve through (0,0), (0.5,0.5) and (1,1); `g` 0.5 is no change, toward 1
/// it steepens the middle.
fn gain(x: f32, g: f32) -> f32 {
    let bias = |x: f32, b: f32| x.powf(b.ln() / 0.5f32.ln());
    if x < 0.5 {
        bias(2.0 * x, 1.0 - g) / 2.0
    } else {
        1.0 - bias(2.0 - 2.0 * x, 1.0 - g) / 2.0
    }
}

fn fade5(x: f32) -> f32 {
    x * x * x * (x * (x * 6.0 - 15.0) + 10.0)
}

fn hash(mut x: u32) -> u32 {
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846c_a68b);
    x ^ (x >> 16)
}

pub fn hash01(seed: u32, salt: u32) -> f32 {
    (hash(seed.wrapping_mul(31).wrapping_add(salt)) & 0xff_ffff) as f32 / 16_777_216.0
}

/// Dot product of the offset with one of 12 edge gradients picked by hashing the lattice point.
fn grad(xi: i32, yi: i32, zi: i32, x: f32, y: f32, z: f32) -> f32 {
    let h = hash(
        (xi as u32).wrapping_mul(73_856_093)
            ^ (yi as u32).wrapping_mul(19_349_663)
            ^ (zi as u32).wrapping_mul(83_492_791),
    ) % 12;
    match h {
        0 => x + y,
        1 => -x + y,
        2 => x - y,
        3 => -x - y,
        4 => x + z,
        5 => -x + z,
        6 => x - z,
        7 => -x - z,
        8 => y + z,
        9 => -y + z,
        10 => y - z,
        _ => -y - z,
    }
}

/// 3D gradient (Perlin) noise mapped to 0..1. Gradient noise has no blocky grid look.
/// Takes f64 so a far-drifted pattern keeps its detail: only the lattice cell needs the range,
/// the place inside it is small and done in f32.
pub(crate) fn value_noise(x: f64, y: f64, z: f64) -> f32 {
    let (xf, yf, zf) = (x.floor(), y.floor(), z.floor());
    let (xi, yi, zi) = (xf as i64 as i32, yf as i64 as i32, zf as i64 as i32);
    let (fx, fy, fz) = ((x - xf) as f32, (y - yf) as f32, (z - zf) as f32);
    let (u, v, w) = (fade5(fx), fade5(fy), fade5(fz));
    let g = |dx: i32, dy: i32, dz: i32| {
        grad(
            xi + dx,
            yi + dy,
            zi + dz,
            fx - dx as f32,
            fy - dy as f32,
            fz - dz as f32,
        )
    };
    let lerp1 = |a: f32, b: f32, k: f32| a + (b - a) * k;
    let n = lerp1(
        lerp1(
            lerp1(g(0, 0, 0), g(1, 0, 0), u),
            lerp1(g(0, 1, 0), g(1, 1, 0), u),
            v,
        ),
        lerp1(
            lerp1(g(0, 0, 1), g(1, 0, 1), u),
            lerp1(g(0, 1, 1), g(1, 1, 1), u),
            v,
        ),
        w,
    );
    // Perlin noise stays within about ±1; most values fall well inside.
    (n * 0.5 + 0.5).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px(x: f32, y: f32, u: f32) -> PixelCtx {
        PixelCtx {
            x,
            y,
            sx: x,
            sy: y,
            u,
            seed: 1,
            aspect: 1.0,
            ..Default::default()
        }
    }

    fn bw() -> Vec<Stop> {
        vec![
            Stop {
                pos: 0.0,
                color: [0.0; 3],
                ..Stop::default()
            },
            Stop {
                pos: 1.0,
                color: [1.0; 3],
                ..Stop::default()
            },
        ]
    }

    #[test]
    fn solid_and_kelvin() {
        let s = Generator::Solid {
            color: [0.1, 0.2, 0.3],
        };
        assert_eq!(s.sample(&px(0.3, 0.5, 0.0), 1.0), [0.1, 0.2, 0.3]);
        let warm = Generator::Kelvin { kelvin: 2700.0 }.sample(&px(0.0, 0.0, 0.0), 0.0);
        assert!(warm[0] > warm[2]);
    }

    #[test]
    fn gradient_shapes() {
        let g = |shape| Gradient {
            stops: bw(),
            shape,
            ..Gradient::default()
        };
        let lin = g(GradientShape::Linear);
        assert!(lin.sample(&px(0.0, 0.5, 0.0), 0.0)[0] < 0.01);
        assert!(lin.sample(&px(1.0, 0.5, 0.0), 0.0)[0] > 0.99);
        let rad = g(GradientShape::Radial);
        assert!(rad.sample(&px(0.5, 0.5, 0.0), 0.0)[0] < 0.01);
        assert!(rad.sample(&px(1.0, 0.5, 0.0), 0.0)[0] > 0.99);
        let ang = g(GradientShape::Angular);
        let right = ang.sample(&px(0.9, 0.5001, 0.0), 0.0)[0];
        let left = ang.sample(&px(0.1, 0.5, 0.0), 0.0)[0];
        assert!(right < 0.05 && (left - 0.5).abs() < 0.05, "{right} {left}");
        let dia = g(GradientShape::Diamond);
        assert!(dia.sample(&px(0.5, 0.5, 0.0), 0.0)[0] < 0.01);
        assert!(dia.sample(&px(0.75, 0.75, 0.0), 0.0)[0] > 0.99);
    }

    #[test]
    fn gradient_repeat_modes_and_hard_stops() {
        let base = Gradient {
            stops: bw(),
            scale: 2.0,
            ..Gradient::default()
        };
        let at = |g: &Gradient, x| g.sample(&px(x, 0.5, 0.0), 0.0)[0];
        // x = 0.75 is 1.5 along: clamp keeps white, repeat halfway again, mirror halfway back.
        assert!(at(&base, 0.75) > 0.99);
        let rep = Gradient {
            repeat: Repeat::Repeat,
            ..base.clone()
        };
        assert!((at(&rep, 0.75) - 0.5).abs() < 0.01);
        let mir = Gradient {
            repeat: Repeat::Mirror,
            ..base.clone()
        };
        assert!((at(&mir, 0.75) - 0.5).abs() < 0.01);
        assert!(at(&mir, 0.45) > 0.85);
        let hard = Gradient {
            hard: true,
            scale: 1.0,
            ..base
        };
        assert_eq!(at(&hard, 0.6), 0.0);
    }

    #[test]
    fn stop_colours_through_the_day() {
        let at = |at, color, fade| ColorPoint { at, color, fade };
        let day = Some(24.0);
        let (blue, black) = ([0.4, 0.6, 1.0], [0.0; 3]);
        // Light blue at 20:00 (fading in over 30 min), black at 22:00 (fading all the way).
        let points = [at(22.0, black, None), at(20.0, blue, Some(0.5))];
        let c = |h: f64| color_at(&points, h, day).unwrap();
        assert_eq!(c(20.0), blue);
        assert!((c(21.0)[2] - 0.5).abs() < 1e-5);
        assert!((c(19.75)[2] - 0.5).abs() < 1e-5);
        for h in [22.0, 23.99, 0.0, 3.0, 12.0, 19.5] {
            assert_eq!(c(h), black, "{h}");
        }
        assert_eq!(color_at(&[], 0.0, day), None);
        assert_eq!(color_at(&points[1..], 5.0, day), Some(blue));
        // At once, and a fade round midnight that is longer than the gap.
        let t = [at(23.0, blue, Some(0.0)), at(1.0, black, Some(10.0))];
        assert_eq!(color_at(&t, 22.99, day), Some(black));
        assert_eq!(color_at(&t, 23.0, day), Some(blue));
        assert!((color_at(&t, 0.0, day).unwrap()[2] - 0.5).abs() < 1e-5);
        // Two rows at the same time while editing: no panic, a finite colour.
        let same = [at(1.0, blue, None), at(1.0, black, None)];
        assert!(color_at(&same, 8.0, day).unwrap()[0].is_finite());
        assert!(color_at(&same, 1.0, None).unwrap()[0].is_finite());
    }

    #[test]
    fn stop_colours_along_a_signal_hold_at_the_ends() {
        let at = |at, v: f32, fade| ColorPoint {
            at,
            color: [v; 3],
            fade,
        };
        // Outdoor temperature: 0 at -5 °C, 1 at 25 °C, a switch to 0.2 at 30 °C.
        let points = [
            at(25.0, 1.0, None),
            at(-5.0, 0.0, None),
            at(30.0, 0.2, Some(0.0)),
        ];
        let c = |v: f64| color_at(&points, v, None).unwrap()[0];
        assert_eq!(c(-20.0), 0.0);
        assert!((c(10.0) - 0.5).abs() < 1e-5);
        assert_eq!(c(25.0), 1.0);
        assert_eq!(c(29.9), 1.0);
        assert_eq!(c(30.0), 0.2);
        assert_eq!(c(99.0), 0.2);
    }

    #[test]
    fn a_stop_keeps_its_own_colour_without_a_value() {
        let mut g = Generator::Noise(Noise {
            palette: vec![Stop {
                pos: 0.0,
                color: [1.0, 0.0, 0.0],
                follow: Some(ColorFollow {
                    signal: "sensor.co2".into(),
                    points: vec![ColorPoint {
                        at: 400.0,
                        color: [0.0, 1.0, 0.0],
                        fade: None,
                    }],
                }),
            }],
            ..Noise::default()
        });
        g.follow_colors(|_| None);
        assert_eq!(g.stops_mut()[0].color, [1.0, 0.0, 0.0]);
        g.follow_colors(|n| (n == "sensor.co2").then_some(900.0));
        assert_eq!(g.stops_mut()[0].color, [0.0, 1.0, 0.0]);
    }

    #[test]
    fn plain_stops_keep_their_file_format() {
        let s: Stop = serde_json::from_str(r#"{"pos":0.5,"color":[1.0,0.0,0.0]}"#).unwrap();
        assert!(s.follow.is_none());
        assert_eq!(
            serde_json::to_string(&s).unwrap(),
            r#"{"pos":0.5,"color":[1.0,0.0,0.0]}"#
        );
    }

    #[test]
    fn palette_with_unsorted_stops() {
        let stops = vec![
            Stop {
                pos: 1.0,
                color: [1.0; 3],
                ..Stop::default()
            },
            Stop {
                pos: 0.0,
                color: [0.0; 3],
                ..Stop::default()
            },
            Stop {
                pos: 0.5,
                color: [1.0, 0.0, 0.0],
                ..Stop::default()
            },
        ];
        assert_eq!(palette(&stops, 0.5, false), [1.0, 0.0, 0.0]);
        assert_eq!(palette(&stops, 0.25, false), [0.5, 0.0, 0.0]);
        assert_eq!(palette(&[], 0.3, false), [0.0; 3]);
    }

    #[test]
    fn noise_parameters_change_the_pattern_and_stay_in_range() {
        let n = Noise::default();
        let a = n.value(&px(0.3, 0.4, 0.0), 1.0);
        let seeded = Noise {
            seed: 5,
            ..n.clone()
        };
        assert_ne!(a, seeded.value(&px(0.3, 0.4, 0.0), 1.0));
        for style in [
            NoiseStyle::Smooth,
            NoiseStyle::Turbulent,
            NoiseStyle::Ridged,
        ] {
            let g = Noise {
                style,
                detail: 8,
                contrast: 3.0,
                drift_speed: 0.5,
                ..n.clone()
            };
            let mut lo: f32 = 1.0;
            let mut hi: f32 = 0.0;
            for i in 0..400 {
                let v = g.value(
                    &px((i % 20) as f32 / 20.0, (i / 20) as f32 / 20.0, 0.0),
                    i as f64 * 0.1,
                );
                assert!((0.0..=1.0).contains(&v));
                lo = lo.min(v);
                hi = hi.max(v);
            }
            assert!(hi - lo > 0.5, "{style:?} has range {lo}..{hi}");
        }
        // Fade darkens the top.
        let f = Noise {
            fade: 1.0,
            contrast: 0.0,
            ..n
        };
        assert!(f.value(&px(0.5, 0.0, 0.0), 0.0) < f.value(&px(0.5, 1.0, 0.0), 0.0));
    }

    #[test]
    fn amplitude_sharpness_and_exponent() {
        let n = Noise::default();
        let at = |g: &Noise, i: usize| {
            g.value(
                &px((i % 20) as f32 / 20.0, (i / 20) as f32 / 20.0, 0.0),
                0.0,
            )
        };
        // Zero amplitude: one flat level, moved by the offset.
        let flat = Noise {
            contrast: 0.0,
            balance: 0.4,
            ..n.clone()
        };
        assert!((0..400).all(|i| (at(&flat, i) - 0.7).abs() < 1e-5));
        // Sharpness pushes values away from the middle but keeps them in range and in order.
        let sharp = Noise {
            sharpness: 1.0,
            ..n.clone()
        };
        let mid = |g: &Noise| (0..400).filter(|&i| (0.3..0.7).contains(&at(g, i))).count();
        assert!(mid(&sharp) < mid(&n) / 2, "{} vs {}", mid(&sharp), mid(&n));
        for i in 0..400 {
            let (a, b) = (at(&n, i), at(&sharp, i));
            assert!((0.0..=1.0).contains(&b));
            assert_eq!(a < 0.5, b < 0.5);
        }
        // Exponent above 1 lowers the average, below 1 raises it.
        let mean = |g: &Noise| (0..400).map(|i| at(g, i)).sum::<f32>() / 400.0;
        assert!(
            mean(&Noise {
                exponent: 2.0,
                ..n.clone()
            }) < mean(&n) - 0.1
        );
        assert!(
            mean(&Noise {
                exponent: 0.5,
                ..n.clone()
            }) > mean(&n) + 0.1
        );
        // Older files without the new fields load with both off.
        let old: Noise = serde_json::from_str(r#"{"scale": 4.0}"#).unwrap();
        assert_eq!((old.exponent, old.sharpness), (1.0, 0.0));
    }

    #[test]
    fn chase_and_sparkle() {
        let c = Chase {
            speed: 0.0,
            ..Chase::default()
        };
        assert!(c.sample(&px(0.0, 0.0, 0.0), 0.0)[0] > 0.9);
        assert_eq!(c.sample(&px(0.0, 0.0, 0.5), 0.0), [0.0; 3]);
        let rev = Chase {
            reverse: true,
            ..c.clone()
        };
        assert!(rev.sample(&px(0.0, 0.0, 1.0), 0.0)[0] > 0.9);
        let hard = Chase {
            softness: 0.0,
            ..c.clone()
        };
        assert_eq!(hard.sample(&px(0.0, 0.0, 0.95), 0.0), [1.0; 3]);
        assert!(!Generator::Chase(c.clone()).is_spatial());
        let s = Sparkle {
            density: 0.0,
            background: [0.1; 3],
            ..Sparkle::default()
        };
        assert_eq!(s.sample(&px(0.0, 0.0, 0.0), 3.0), [0.1; 3]);
    }

    #[test]
    fn patterns_still_move_smoothly_after_a_month() {
        // An f32 count of seconds is only good to 1/4 s after a month: frames would repeat and
        // then jump. Each 40 fps frame must move the pattern by the same step as on day one.
        let month = 30.0 * 24.0 * 3600.0;
        let g = Gradient {
            repeat: Repeat::Repeat,
            speed: 0.05,
            ..Gradient::default()
        };
        let n = Noise {
            drift_speed: 0.05,
            ..Noise::default()
        };
        let p = px(0.3, 0.6, 0.3);
        let steps = |start: f64| -> (Vec<f32>, Vec<f32>) {
            let gs: Vec<f32> = (0..40)
                .map(|f| g.sample(&p, start + f as f64 / 40.0)[0])
                .collect();
            let ns: Vec<f32> = (0..40)
                .map(|f| n.value(&p, start + f as f64 / 40.0))
                .collect();
            (gs, ns)
        };
        for start in [0.0, month] {
            let (gs, ns) = steps(start);
            for w in gs.windows(2).chain(ns.windows(2)) {
                assert_ne!(w[0], w[1], "frame did not move at t = {start}");
            }
        }
        // The same motion from the same phase, whenever it started.
        let later = Motion {
            at: month,
            base: [0.25, 0.0, 0.0],
        };
        let early = Motion {
            at: 0.0,
            base: [0.25, 0.0, 0.0],
        };
        let a = later.phase([0.05, 0.0, 0.0], month + 0.025)[0];
        let b = early.phase([0.05, 0.0, 0.0], 0.025)[0];
        assert!((a - b).abs() < 1e-9);
        // Sparkle: the decay inside a slot is as fine as on day one.
        let s = Sparkle {
            density: 1.0,
            speed: 1.0,
            ..Sparkle::default()
        };
        let a: Vec<f32> = (0..10)
            .map(|f| s.sample(&p, month + f as f64 / 40.0)[0])
            .collect();
        assert!(a.windows(2).filter(|w| w[0] != w[1]).count() >= 8);
    }

    #[test]
    fn chase_across_the_map() {
        // Across the map, the head sits where the stage position says, whatever the strip order.
        let c = Chase {
            speed: 0.0,
            softness: 0.0,
            space: Space::Stage,
            ..Chase::default()
        };
        assert!(Generator::Chase(c.clone()).is_spatial());
        // Left to right, head at the start: the right edge (just behind it, wrapped) is lit on
        // every strip, whatever its u.
        assert_eq!(c.sample(&px(0.95, 0.3, 0.1), 0.0), [1.0; 3]);
        assert_eq!(c.sample(&px(0.5, 0.3, 0.0), 0.0), [0.0; 3]);
        // Top to bottom: the bottom is lit, the right edge higher up is not.
        let down = Chase {
            angle: 90.0,
            ..c.clone()
        };
        assert_eq!(down.sample(&px(0.3, 0.95, 0.5), 0.0), [1.0; 3]);
        assert_eq!(down.sample(&px(0.95, 0.5, 0.95), 0.0), [0.0; 3]);
        // Moving, the head reaches the middle after half a lap.
        let moving = Chase {
            speed: 0.5,
            ..c.clone()
        };
        assert_eq!(moving.sample(&px(0.48, 0.3, 0.0), 1.0), [1.0; 3]);
        // Rings: the centre is lit, then the ring grows outward (inward when reversed).
        let ring = Chase {
            shape: GradientShape::Radial,
            speed: 0.25,
            ..c.clone()
        };
        assert_eq!(ring.sample(&px(0.5, 0.5, 0.0), 0.0), [1.0; 3]);
        assert_eq!(ring.sample(&px(0.5, 0.25, 0.0), 0.0), [0.0; 3]);
        assert_eq!(ring.sample(&px(0.5, 0.26, 0.0), 2.0), [1.0; 3]);
        let inward = Chase {
            reverse: true,
            ..ring.clone()
        };
        assert_eq!(inward.sample(&px(0.5, 0.26, 0.0), 2.0), [0.0; 3]);
        assert_eq!(inward.sample(&px(0.5, 0.26, 0.0), 2.2), [1.0; 3]);
        // Older chases have no space and keep running along each strip.
        let old: Chase = serde_json::from_str(r#"{"speed": 0.3}"#).unwrap();
        assert_eq!(old.space, Space::Strip);
    }

    #[test]
    fn old_generators_still_load() {
        let old = r#"[
            {"kind":"noise","color_a":[0,0,1],"color_b":[1,1,1],"scale":1.0,"speed":0.2},
            {"kind":"rainbow","speed":0.05,"scale":1.0,"angle":0.0,"space":"stage"},
            {"kind":"fire","intensity":0.6,"speed":0.8},
            {"kind":"breathe","color":[1,0.5,0.1],"period":6,"min":0.1},
            {"kind":"chase","color":[1,1,1],"speed":0.3,"width":0.1,"count":1},
            {"kind":"gradient","stops":[{"pos":0,"color":[1,0,0]},{"pos":1,"color":[0,0,1]}],"angle":0,"speed":0,"space":"stage"},
            {"kind":"kelvin","kelvin":2700}
        ]"#;
        let g: Vec<Generator> = serde_json::from_str(old).unwrap();
        match &g[0] {
            Generator::Noise(n) => {
                assert_eq!(n.palette[0].color, [0.0, 0.0, 1.0]);
                assert_eq!((n.scale, n.evolve), (4.0, 0.2));
            }
            other => panic!("{other:?}"),
        }
        assert!(
            matches!(&g[1], Generator::Gradient(r) if r.repeat == Repeat::Repeat && r.stops.len() == 7)
        );
        assert!(matches!(&g[2], Generator::Noise(f) if f.fade > 0.0));
        assert_eq!(
            g[3],
            Generator::Solid {
                color: [1.0, 0.5, 0.1]
            }
        );
        assert!(matches!(&g[4], Generator::Chase(c) if c.softness == 1.0));
        // And today's format round-trips.
        for x in &g {
            let back: Generator = serde_json::from_str(&serde_json::to_string(x).unwrap()).unwrap();
            assert_eq!(&back, x);
        }
    }

    #[test]
    fn compass_drift_blows_with_the_wind() {
        let n = |from: f32, north: f32| Noise {
            drift_angle: from,
            drift_compass: true,
            north,
            ..Noise::default()
        };
        // Up is north: wind from the west blows to the right, from the north blows down.
        assert!((n(270.0, 0.0).drift_on_plan() - 0.0).abs() < 1e-3);
        assert!((n(0.0, 0.0).drift_on_plan() - 90.0).abs() < 1e-3);
        assert!((n(180.0, 0.0).drift_on_plan() - 270.0).abs() < 1e-3);
        // North to the right of up: east is down, so wind from the west blows down.
        assert!((n(270.0, 90.0).drift_on_plan() - 90.0).abs() < 1e-3);
        // Off: the angle is the way on the plan, north or not.
        let plan = Noise {
            drift_angle: 30.0,
            north: 90.0,
            ..Noise::default()
        };
        assert_eq!(plan.drift_on_plan(), 30.0);
    }

    #[test]
    fn compass_drift_moves_the_pattern_that_way() {
        // Wind from the west, north up: the pattern moves right, so what is at x now shows up
        // further right a second later.
        let n = Noise {
            drift_angle: 270.0,
            drift_compass: true,
            drift_speed: 0.5,
            evolve: 0.0,
            ..Noise::default()
        };
        let a = n.value(&px(0.3, 0.4, 0.0), 0.0);
        let b = n.value(&px(0.3 + 0.5 / n.scale, 0.4, 0.0), 1.0);
        assert!((a - b).abs() < 1e-4, "{a} vs {b}");
    }
}

#[cfg(test)]
mod bench {
    use super::*;

    /// `cargo test --release -p helioma-engine -- --ignored noise_cost --nocapture`
    #[test]
    #[ignore]
    fn noise_cost() {
        let n = Noise {
            detail: 8,
            ..Noise::default()
        };
        let start = std::time::Instant::now();
        let mut acc = 0.0;
        for f in 0..40 {
            for i in 0..7200u32 {
                let p = PixelCtx {
                    x: (i % 120) as f32 / 120.0,
                    y: (i / 120) as f32 / 60.0,
                    sx: (i % 120) as f32 / 120.0,
                    sy: (i / 120) as f32 / 120.0,
                    aspect: 2.0,
                    ..Default::default()
                };
                acc += n.sample(&p, f as f64 / 40.0)[0];
            }
        }
        println!(
            "7200 px x 40 frames, 8 octaves: {:?} per frame ({acc})",
            start.elapsed() / 40
        );
    }
}

#[cfg(test)]
mod stats {
    use super::*;
    #[test]
    #[ignore]
    fn noise_stats() {
        for style in [
            NoiseStyle::Smooth,
            NoiseStyle::Turbulent,
            NoiseStyle::Ridged,
        ] {
            let mut v = vec![];
            for i in 0..20000 {
                let (x, y) = ((i % 200) as f64 * 0.037, (i / 200) as f64 * 0.041);
                let n = value_noise(x, y, 0.3);
                v.push(match style {
                    NoiseStyle::Smooth => n,
                    NoiseStyle::Turbulent => (n * 2.0 - 1.0).abs(),
                    NoiseStyle::Ridged => (1.0 - (n * 2.0 - 1.0).abs()).powi(2),
                });
            }
            let m = v.iter().sum::<f32>() / v.len() as f32;
            let sd = (v.iter().map(|x| (x - m).powi(2)).sum::<f32>() / v.len() as f32).sqrt();
            println!("{style:?} mean {m:.3} sd {sd:.3}");
        }
    }
}

#[cfg(test)]
mod sky_tests {
    use super::*;

    /// A pixel at the edge of a square room: up, down, right or left on the plan.
    fn at((x, y): (f32, f32)) -> PixelCtx {
        PixelCtx {
            x,
            y,
            aspect: 1.0,
            ..Default::default()
        }
    }
    const UP: (f32, f32) = (0.5, 0.0);
    const DOWN: (f32, f32) = (0.5, 1.0);
    const RIGHT: (f32, f32) = (1.0, 0.5);
    const LEFT: (f32, f32) = (0.0, 0.5);
    fn sum(c: Rgb) -> f32 {
        c[0] + c[1] + c[2]
    }
    fn sky(elevation: f32, azimuth: f32) -> Sky {
        Sky {
            elevation,
            azimuth,
            ..Sky::default()
        }
    }

    #[test]
    fn the_sun_side_is_brighter_and_warmer() {
        // Afternoon sun in the south-west; up is north, so the bottom-left of the plan faces it.
        let s = sky(25.0, 225.0);
        let sun = s.sample(&at(DOWN));
        let shade = s.sample(&at(UP));
        assert!(sum(sun) > sum(shade), "{sun:?} {shade:?}");
        assert!(sun[0] / sun[2] > shade[0] / shade[2], "{sun:?} {shade:?}");
        // West (left) is nearer the sun than east (right).
        assert!(sum(s.sample(&at(LEFT))) > sum(s.sample(&at(RIGHT))));
    }

    #[test]
    fn north_turns_the_plan() {
        // Sun due east. With up = north, the right side faces it; with north to the right of up
        // (90°), east is down on the plan.
        let mut s = sky(20.0, 90.0);
        assert!(sum(s.sample(&at(RIGHT))) > sum(s.sample(&at(DOWN))));
        s.north = 90.0;
        assert!(sum(s.sample(&at(DOWN))) > sum(s.sample(&at(RIGHT))));
    }

    #[test]
    fn dusk_glows_and_night_is_dark_blue() {
        let dusk = sky(0.0, 300.0);
        let glow = dusk.sample(&at(LEFT));
        assert!(glow[0] > glow[2], "orange toward the setting sun {glow:?}");
        let night = sky(-20.0, 0.0).sample(&at(UP));
        assert!(night[2] > night[0] && sum(night) < 0.2, "{night:?}");
        let darker = Sky {
            night: 0.0,
            ..sky(-20.0, 0.0)
        };
        assert!(sum(darker.sample(&at(UP))) < 1e-6);
    }

    #[test]
    fn night_at_zero_is_black_with_a_blue_dawn_and_dusk() {
        let black = |elevation: f32| Sky {
            night: 0.0,
            ..sky(elevation, 130.0)
        };
        for e in [-40.0, -18.0, -10.0, -8.0, -6.0] {
            for p in [UP, DOWN, LEFT, RIGHT] {
                assert_eq!(black(e).sample(&at(p)), [0.0; 3], "sun at {e}");
            }
        }
        // The first light is blue all round, then the sun side turns orange.
        for p in [UP, DOWN, LEFT, RIGHT] {
            let c = black(-5.0).sample(&at(p));
            assert!(c[2] > 0.01 && c[2] > 1.5 * c[0], "{c:?}");
        }
        let glow = black(0.0).sample(&at(DOWN));
        assert!(glow[0] > glow[2], "{glow:?}");
        // It fades in without a jump, and the day is as before.
        let mut last = 0.0;
        for i in 0..=70 {
            let now = sum(black(-6.0 + i as f32 * 0.1).sample(&at(DOWN)));
            assert!(now >= last && now - last < 0.1, "{last} -> {now}");
            last = now;
        }
        for e in [0.0, 10.0, 40.0] {
            assert_eq!(black(e).sample(&at(DOWN)), sky(e, 130.0).sample(&at(DOWN)));
        }
    }

    #[test]
    fn night_side_dims_only_the_side_away_from_the_sun() {
        let with = |night_side: f32, elevation: f32| Sky {
            night_side,
            ..sky(elevation, 180.0)
        };
        for e in [0.0, 25.0] {
            // The sun is in the south: down on the plan.
            let (dark, plain) = (with(0.0, e), with(1.0, e));
            assert!(sum(dark.sample(&at(UP))) < 1e-4);
            let (a, b) = (sum(dark.sample(&at(DOWN))), sum(plain.sample(&at(DOWN))));
            assert!((a - b).abs() < 1e-4, "{a} {b}");
            // In between it fades, and above 1 the night side gets brighter.
            let side = sum(dark.sample(&at(LEFT))) / sum(plain.sample(&at(LEFT)));
            assert!((0.3..0.7).contains(&side), "{side}");
            assert!(sum(with(1.5, e).sample(&at(UP))) > sum(plain.sample(&at(UP))) * 1.4);
        }
        // At night there is no sun side left.
        for p in [UP, DOWN, LEFT, RIGHT] {
            assert!(sum(with(0.0, -15.0).sample(&at(p))) < 1e-6);
        }
    }

    #[test]
    fn the_extra_settings_do_what_they_say() {
        let base = sky(25.0, 180.0);
        let with = |f: fn(&mut Sky)| {
            let mut s = base.clone();
            f(&mut s);
            s
        };
        let spread = |s: &Sky| sum(s.sample(&at(DOWN))) - sum(s.sample(&at(UP)));
        assert!(spread(&with(|s| s.contrast = 2.0)) > spread(&base) * 1.5);
        assert!(spread(&with(|s| s.contrast = 0.0)).abs() < 1e-4);
        // A narrow sun leaves the sides (90° from the sun) darker than a wide one.
        let side = |s: &Sky| sum(s.sample(&at(LEFT)));
        assert!(side(&with(|s| s.sun_width = 0.0)) < side(&with(|s| s.sun_width = 1.0)));
        let grey = with(|s| s.saturation = 0.0).sample(&at(UP));
        assert!((grey[0] - grey[2]).abs() < 1e-4 && (grey[0] - grey[1]).abs() < 1e-4);
        let warm = with(|s| s.warmth = 1.0).sample(&at(UP));
        let cool = with(|s| s.warmth = -1.0).sample(&at(UP));
        assert!(warm[0] / warm[2] > cool[0] / cool[2]);
        let b = base.sample(&at(UP));
        let half = with(|s| s.brightness = 0.5).sample(&at(UP));
        assert!((sum(half) - sum(b) / 2.0).abs() < 1e-4);
        // Glow only matters near the horizon.
        let dusk = Sky {
            glow: 2.0,
            ..sky(0.0, 270.0)
        };
        let plain = sky(0.0, 270.0);
        let sat = |c: Rgb| c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]);
        assert!(sat(dusk.sample(&at(LEFT))) > sat(plain.sample(&at(LEFT))));
        assert_eq!(with(|s| s.glow = 2.0).sample(&at(UP)), b);
    }

    #[test]
    fn live_values_fill_in() {
        let mut s = Sky::default();
        s.live(Some(-4.0), Some(270.0), 45.0);
        assert_eq!((s.elevation, s.azimuth, s.north), (-4.0, 270.0, 45.0));
        let g: Generator = serde_json::from_str(r#"{"kind":"sky","sun_side":0.3}"#).unwrap();
        assert_eq!(
            g,
            Generator::Sky(Sky {
                sun_side: 0.3,
                ..Sky::default()
            })
        );
    }
}
