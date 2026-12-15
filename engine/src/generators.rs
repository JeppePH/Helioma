//! The basic generators, each with a full set of parameters: solid colour, white (Kelvin),
//! gradient, noise, chase and sparkle. Every generator returns linear RGB for one pixel.
//!
//! Older projects used rainbow, fire, breathe and a two-colour noise; they load as gradient,
//! noise and solid with the same look (see `Legacy`).

use crate::render::{kelvin_to_rgb, PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

/// One colour stop, `pos` 0..1.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Stop {
    pub pos: f32,
    pub color: Rgb,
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
}

impl Default for Gradient {
    fn default() -> Self {
        Self {
            stops: vec![
                Stop {
                    pos: 0.0,
                    color: [1.0, 0.2, 0.02],
                },
                Stop {
                    pos: 1.0,
                    color: [0.1, 0.2, 1.0],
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
    /// Direction the pattern drifts, degrees (0 = right, 90 = down, 270 = up).
    pub drift_angle: f32,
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
}

impl Default for Noise {
    fn default() -> Self {
        Self {
            palette: vec![
                Stop {
                    pos: 0.0,
                    color: [0.02, 0.05, 0.3],
                },
                Stop {
                    pos: 1.0,
                    color: [0.6, 0.8, 1.0],
                },
            ],
            style: NoiseStyle::Smooth,
            scale: 3.0,
            detail: 3,
            roughness: 0.5,
            lacunarity: 2.0,
            evolve: 0.1,
            drift_angle: 0.0,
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
    /// Segments per fixture.
    pub count: f32,
    /// 0: hard segment; 1: fading tail.
    pub softness: f32,
    /// Run from the last pixel to the first.
    pub reverse: bool,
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
}

impl Default for Sparkle {
    fn default() -> Self {
        Self {
            color: [1.0, 0.9, 0.7],
            background: [0.0; 3],
            density: 0.08,
            speed: 1.5,
            decay: 1.0,
        }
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
                    noise.palette = vec![Stop { pos: 0.0, color: a }, Stop { pos: 1.0, color: b }];
                    noise.scale *= 4.0;
                }
                if let Some(s) = n.speed {
                    noise.evolve = s;
                }
                Generator::Noise(noise)
            }
            Legacy::Chase(c) => Generator::Chase(c),
            Legacy::Sparkle(s) => Generator::Sparkle(s),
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
            },
            Stop {
                pos: 0.35,
                color: [0.5, 0.02, 0.0],
            },
            Stop {
                pos: 0.65,
                color: [1.0, 0.25, 0.0],
            },
            Stop {
                pos: 0.85,
                color: [1.0, 0.6, 0.05],
            },
            Stop {
                pos: 1.0,
                color: [1.0, 0.9, 0.4],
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
            Generator::Chase(_) => false,
            Generator::Gradient(g) => g.space == Space::Stage,
            Generator::Noise(n) => n.space == Space::Stage,
            _ => true,
        }
    }

    /// `t` is seconds since start.
    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        match self {
            Generator::Solid { color } => *color,
            Generator::Kelvin { kelvin } => kelvin_to_rgb(*kelvin),
            Generator::Gradient(g) => g.sample(p, t),
            Generator::Noise(n) => n.sample(p, t),
            Generator::Chase(c) => c.sample(p, t),
            Generator::Sparkle(s) => s.sample(p, t),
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
    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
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
        let pos = base * self.scale + self.offset - t * self.speed;
        let pos = match self.repeat {
            Repeat::Clamp => pos.clamp(0.0, 1.0),
            Repeat::Repeat => pos.rem_euclid(1.0),
            Repeat::Mirror => {
                let m = pos.rem_euclid(2.0);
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
    /// Noise value 0..1 at the pixel (before the palette).
    pub fn value(&self, p: &PixelCtx, t: f32) -> f32 {
        let scale = self.scale.max(0.01);
        let stretch = self.stretch.clamp(0.05, 20.0);
        let (mut x, mut y) = match self.space {
            Space::Strip => (p.u * scale, 0.0),
            Space::Stage => (p.sx * scale / stretch, p.sy * scale),
        };
        let (ds, dc) = self.drift_angle.to_radians().sin_cos();
        x -= dc * self.drift_speed * t;
        y -= ds * self.drift_speed * t;
        let seed = self.seed as f32 * 17.13;
        let z = t * self.evolve + seed;
        let octaves = self.detail.clamp(1, 8);
        let (mut sum, mut amp, mut freq, mut norm, mut norm2) = (0.0, 1.0, 1.0, 0.0, 0.0);
        for i in 0..octaves {
            let o = i as f32 * 7.31;
            let n = value_noise(
                x * freq + o + seed,
                y * freq - o,
                z * (1.0 + i as f32 * 0.37),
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

    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        palette(&self.palette, self.value(p, t), false)
    }
}

impl Chase {
    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        let count = self.count.max(1.0);
        let head = (t * self.speed).rem_euclid(1.0);
        let u = if self.reverse { 1.0 - p.u } else { p.u };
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
    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        let offset = hash01(p.seed, 7);
        let clock = t * self.speed.max(0.01) + offset;
        let slot = clock.floor() as u32;
        if hash01(p.seed ^ slot.wrapping_mul(2_654_435_761), 3) < self.density.clamp(0.0, 1.0) {
            let k = (1.0 - clock.fract() / self.decay.clamp(0.05, 1.0)).max(0.0);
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
fn value_noise(x: f32, y: f32, z: f32) -> f32 {
    let (xf, yf, zf) = (x.floor(), y.floor(), z.floor());
    let (xi, yi, zi) = (xf as i32, yf as i32, zf as i32);
    let (fx, fy, fz) = (x - xf, y - yf, z - zf);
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
            },
            Stop {
                pos: 1.0,
                color: [1.0; 3],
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
    fn palette_with_unsorted_stops() {
        let stops = vec![
            Stop {
                pos: 1.0,
                color: [1.0; 3],
            },
            Stop {
                pos: 0.0,
                color: [0.0; 3],
            },
            Stop {
                pos: 0.5,
                color: [1.0, 0.0, 0.0],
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
                    i as f32 * 0.1,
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
        let hard = Chase { softness: 0.0, ..c };
        assert_eq!(hard.sample(&px(0.0, 0.0, 0.95), 0.0), [1.0; 3]);
        let s = Sparkle {
            density: 0.0,
            background: [0.1; 3],
            ..Sparkle::default()
        };
        assert_eq!(s.sample(&px(0.0, 0.0, 0.0), 3.0), [0.1; 3]);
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
                acc += n.sample(&p, f as f32 / 40.0)[0];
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
                let (x, y) = ((i % 200) as f32 * 0.037, (i / 200) as f32 * 0.041);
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
