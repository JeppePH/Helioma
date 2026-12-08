//! Generators, layers and per-pixel sampling.
//!
//! A scene is a stack of layers. Each layer is a generator evaluated at every pixel, then blended
//! onto the layers below with a blend mode and opacity. Generators see both coordinate systems:
//! the stage (room) and the strip (position along the fixture).

use serde::{Deserialize, Serialize};

/// Linear RGB, 0..1 per channel. Converted to 8 bits only at output.
pub type Rgb = [f32; 3];

/// Where a pixel is, in both coordinate systems a generator may use.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PixelCtx {
    /// Stage position normalised to 0..1 across the stage width and height.
    pub x: f32,
    pub y: f32,
    /// Stage position in units of the stage's longest side (keeps shapes round in noise).
    pub sx: f32,
    pub sy: f32,
    /// Position along its fixture, 0 at the first pixel and 1 at the last.
    pub u: f32,
    /// Pixel index on its fixture.
    pub index: u32,
    /// A number unique to this pixel in the project, for random-looking effects.
    pub seed: u32,
    /// Stage position in centimetres, for layers placed in an area of the stage.
    pub cx: f32,
    pub cy: f32,
}

/// A rectangle on the stage that a layer's content is drawn into: centre, size (cm) and rotation
/// (degrees, clockwise). Pixels outside it do not see the layer.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    #[serde(default)]
    pub rotation: f32,
}

impl Area {
    /// The pixel in the area's own 0..1 coordinates, or None when it is outside.
    pub fn local(&self, p: &PixelCtx) -> Option<PixelCtx> {
        let (w, h) = (self.w.max(0.01), self.h.max(0.01));
        let (dx, dy) = (p.cx - self.x, p.cy - self.y);
        let (s, c) = self.rotation.to_radians().sin_cos();
        let lx = dx * c + dy * s;
        let ly = -dx * s + dy * c;
        let (nx, ny) = (lx / w + 0.5, ly / h + 0.5);
        if !(0.0..=1.0).contains(&nx) || !(0.0..=1.0).contains(&ny) {
            return None;
        }
        let longest = w.max(h);
        Some(PixelCtx {
            x: nx,
            y: ny,
            sx: nx * w / longest,
            sy: ny * h / longest,
            ..*p
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Scene {
    pub layers: Vec<Layer>,
}

impl Scene {
    pub fn warm_white() -> Self {
        Scene {
            layers: vec![Layer {
                id: "layer1".into(),
                name: "Warm white".into(),
                generator: Generator::Kelvin { kelvin: 2700.0 },
                ..Layer::default()
            }],
        }
    }

    /// The colour at `p` from the layers `include` picks (used to draw the content image, which
    /// leaves out effects that only exist along strips).
    pub fn sample_where(&self, p: &PixelCtx, t: f32, include: impl Fn(&Layer) -> bool) -> Rgb {
        let mut out = [0.0; 3];
        for l in self.layers.iter().filter(|l| include(l)) {
            if !l.enabled || l.opacity <= 0.0 {
                continue;
            }
            let c = match &l.area {
                None => l.generator.sample(p, t),
                Some(a) => match a.local(p) {
                    Some(q) => l.generator.sample(&q, t),
                    None => continue,
                },
            };
            out = l.blend.apply(out, c, l.opacity.min(1.0));
        }
        out
    }

    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        self.sample_where(p, t, |_| true)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Layer {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub generator: Generator,
    pub blend: Blend,
    pub opacity: f32,
    /// Where on the stage the content is drawn. None: the whole stage.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area: Option<Area>,
}

impl Default for Layer {
    fn default() -> Self {
        Self {
            id: "layer".into(),
            name: "Layer".into(),
            enabled: true,
            generator: Generator::default(),
            blend: Blend::Normal,
            opacity: 1.0,
            area: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Blend {
    #[default]
    Normal,
    Add,
    Multiply,
    Screen,
    Max,
}

impl Blend {
    pub fn apply(self, base: Rgb, c: Rgb, opacity: f32) -> Rgb {
        let mut out = [0.0; 3];
        for i in 0..3 {
            let (b, c) = (base[i], c[i]);
            let mixed = match self {
                Blend::Normal => c,
                Blend::Add => b + c,
                Blend::Multiply => b * c,
                Blend::Screen => 1.0 - (1.0 - b.min(1.0)) * (1.0 - c.min(1.0)),
                Blend::Max => b.max(c),
            };
            out[i] = b + (mixed - b) * opacity;
        }
        out
    }
}

/// One colour stop of a gradient, `pos` 0..1.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Stop {
    pub pos: f32,
    pub color: Rgb,
}

/// Where a generator's pattern runs: across the room or along each fixture.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Space {
    #[default]
    Stage,
    Strip,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Generator {
    /// One colour everywhere.
    Solid { color: Rgb },
    /// White light at a colour temperature.
    Kelvin { kelvin: f32 },
    /// Colour stops along a direction, optionally moving.
    Gradient {
        stops: Vec<Stop>,
        /// Direction in degrees: 0 = left to right, 90 = top to bottom.
        angle: f32,
        /// Scroll speed in repeats per second (0 = still).
        speed: f32,
        #[serde(default)]
        space: Space,
    },
    /// Hue wheel moving across the stage or along strips.
    Rainbow {
        speed: f32,
        /// Repeats across the stage (or along a strip).
        scale: f32,
        #[serde(default)]
        angle: f32,
        #[serde(default)]
        space: Space,
    },
    /// Soft drifting clouds between two colours.
    Noise {
        color_a: Rgb,
        color_b: Rgb,
        /// Cloud density: higher gives smaller clouds.
        scale: f32,
        speed: f32,
    },
    /// Lit segments running along every fixture.
    Chase {
        color: Rgb,
        speed: f32,
        /// Length of each segment as a fraction of the fixture.
        width: f32,
        /// Segments per fixture.
        #[serde(default = "one")]
        count: f32,
    },
    /// Random pixels flash and fade.
    Sparkle {
        color: Rgb,
        /// Fraction of pixels lit at any time, 0..1.
        density: f32,
        /// Flashes per second per pixel.
        speed: f32,
    },
    /// Flames rising from the bottom of the stage.
    Fire { intensity: f32, speed: f32 },
    /// The whole colour pulses slowly.
    Breathe {
        color: Rgb,
        /// Seconds per breath.
        period: f32,
        /// Lowest level, 0..1.
        min: f32,
    },
}

fn one() -> f32 {
    1.0
}

impl Default for Generator {
    fn default() -> Self {
        Generator::Kelvin { kelvin: 2700.0 }
    }
}

impl Generator {
    /// True when the generator depends only on position (not on the order along a strip), so it
    /// can be drawn as an image of the stage.
    pub fn is_spatial(&self) -> bool {
        match self {
            Generator::Chase { .. } => false,
            Generator::Gradient { space, .. } | Generator::Rainbow { space, .. } => {
                *space == Space::Stage
            }
            _ => true,
        }
    }

    /// `t` is seconds since start.
    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        match self {
            Generator::Solid { color } => *color,
            Generator::Kelvin { kelvin } => kelvin_to_rgb(*kelvin),
            Generator::Gradient {
                stops,
                angle,
                speed,
                space,
            } => {
                let pos = (along(p, *angle, *space) - t * speed).rem_euclid(1.0);
                gradient(stops, pos)
            }
            Generator::Rainbow {
                speed,
                scale,
                angle,
                space,
            } => hsv(
                (along(p, *angle, *space) * scale + t * speed).rem_euclid(1.0),
                1.0,
                1.0,
            ),
            Generator::Noise {
                color_a,
                color_b,
                scale,
                speed,
            } => {
                let s = scale.max(0.01) * 4.0;
                let n = fbm(p.sx * s, p.sy * s, t * speed);
                lerp(*color_a, *color_b, smooth(n))
            }
            Generator::Chase {
                color,
                speed,
                width,
                count,
            } => {
                let count = count.max(1.0);
                let head = (t * speed).rem_euclid(1.0);
                let d = ((head - p.u) * count).rem_euclid(1.0); // distance behind the nearest head
                let w = (width * count).clamp(0.001, 1.0);
                if d < w {
                    scale(*color, 1.0 - d / w)
                } else {
                    [0.0; 3]
                }
            }
            Generator::Sparkle {
                color,
                density,
                speed,
            } => {
                let offset = hash01(p.seed, 7);
                let clock = t * speed.max(0.01) + offset;
                let slot = clock.floor() as u32;
                if hash01(p.seed ^ slot.wrapping_mul(2_654_435_761), 3) < density.clamp(0.0, 1.0) {
                    scale(*color, (1.0 - clock.fract()).powi(2))
                } else {
                    [0.0; 3]
                }
            }
            Generator::Fire { intensity, speed } => {
                // Height from the bottom (0) to the top (1); flickering noise rising upward.
                let h = 1.0 - p.y;
                let n = fbm(p.sx * 6.0, p.sy * 6.0 + t * speed * 2.0, t * speed);
                let heat = (n * 1.4 - h * (1.6 - intensity.clamp(0.0, 1.0))).clamp(0.0, 1.0);
                fire_palette(heat)
            }
            Generator::Breathe { color, period, min } => {
                let phase = (t / period.max(0.1)).rem_euclid(1.0);
                let k = 0.5 - 0.5 * (phase * std::f32::consts::TAU).cos();
                let min = min.clamp(0.0, 1.0);
                scale(*color, min + (1.0 - min) * k)
            }
        }
    }
}

/// Position 0..1 along a direction (stage space) or along the fixture (strip space).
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

fn gradient(stops: &[Stop], pos: f32) -> Rgb {
    let Some(first) = stops.first() else {
        return [0.0; 3];
    };
    if pos <= first.pos {
        return first.color;
    }
    let mut prev = first;
    for s in &stops[1..] {
        if pos <= s.pos {
            let span = (s.pos - prev.pos).max(1e-6);
            return lerp(prev.color, s.color, (pos - prev.pos) / span);
        }
        prev = s;
    }
    prev.color
}

fn lerp(a: Rgb, b: Rgb, k: f32) -> Rgb {
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

fn scale(c: Rgb, k: f32) -> Rgb {
    [c[0] * k, c[1] * k, c[2] * k]
}

fn smooth(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

fn hash(mut x: u32) -> u32 {
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846c_a68b);
    x ^ (x >> 16)
}

fn hash01(seed: u32, salt: u32) -> f32 {
    (hash(seed.wrapping_mul(31).wrapping_add(salt)) & 0xff_ffff) as f32 / 16_777_216.0
}

fn lattice(x: i32, y: i32, z: i32) -> f32 {
    let h = hash(
        (x as u32).wrapping_mul(73_856_093)
            ^ (y as u32).wrapping_mul(19_349_663)
            ^ (z as u32).wrapping_mul(83_492_791),
    );
    (h & 0xffff) as f32 / 65535.0
}

/// Smooth 3D value noise, 0..1.
fn value_noise(x: f32, y: f32, z: f32) -> f32 {
    let (xi, yi, zi) = (x.floor() as i32, y.floor() as i32, z.floor() as i32);
    let (u, v, w) = (
        smooth(x - x.floor()),
        smooth(y - y.floor()),
        smooth(z - z.floor()),
    );
    let mut acc = 0.0;
    for dz in 0..2 {
        for dy in 0..2 {
            for dx in 0..2 {
                let wx = if dx == 0 { 1.0 - u } else { u };
                let wy = if dy == 0 { 1.0 - v } else { v };
                let wz = if dz == 0 { 1.0 - w } else { w };
                acc += wx * wy * wz * lattice(xi + dx, yi + dy, zi + dz);
            }
        }
    }
    acc
}

/// Three octaves of noise, 0..1.
fn fbm(x: f32, y: f32, z: f32) -> f32 {
    (value_noise(x, y, z) * 0.57
        + value_noise(x * 2.0, y * 2.0, z * 1.3) * 0.29
        + value_noise(x * 4.0, y * 4.0, z * 1.7) * 0.14)
        .clamp(0.0, 1.0)
}

fn fire_palette(h: f32) -> Rgb {
    // black -> deep red -> orange -> yellow
    let r = (h * 3.0).min(1.0);
    let g = ((h - 0.35) * 2.2).clamp(0.0, 1.0) * 0.75;
    let b = ((h - 0.8) * 4.0).clamp(0.0, 1.0) * 0.3;
    [r * r, g * g, b]
}

/// Colour of a black body at `kelvin`, scaled so the brightest channel is 1.
/// Tanner Helland's fit, converted to linear light.
pub fn kelvin_to_rgb(kelvin: f32) -> Rgb {
    let t = kelvin.clamp(1000.0, 12000.0) / 100.0;
    let r = if t <= 66.0 {
        255.0
    } else {
        329.699 * (t - 60.0).powf(-0.133_204_76)
    };
    let g = if t <= 66.0 {
        99.470_8 * t.ln() - 161.119_57
    } else {
        288.122_16 * (t - 60.0).powf(-0.075_514_85)
    };
    let b = if t >= 66.0 {
        255.0
    } else if t <= 19.0 {
        0.0
    } else {
        138.517_73 * (t - 10.0).ln() - 305.044_8
    };
    let lin = |v: f32| (v.clamp(0.0, 255.0) / 255.0).powf(2.2);
    let c = [lin(r), lin(g), lin(b)];
    let m = c[0].max(c[1]).max(c[2]).max(1e-6);
    [c[0] / m, c[1] / m, c[2] / m]
}

pub fn hsv(h: f32, s: f32, v: f32) -> Rgb {
    let i = (h * 6.0).floor();
    let f = h * 6.0 - i;
    let p = v * (1.0 - s);
    let q = v * (1.0 - f * s);
    let t = v * (1.0 - (1.0 - f) * s);
    match i as i32 % 6 {
        0 => [v, t, p],
        1 => [q, v, p],
        2 => [p, v, t],
        3 => [p, q, v],
        4 => [t, p, v],
        _ => [v, p, q],
    }
}

/// An image of the stage content (spatial layers only, sRGB-encoded for the screen) for the map: `u16 cols, u16 rows` (little
/// endian), then RGB bytes row by row. Each image pixel is sampled at its centre.
pub fn content_image(scene: &Scene, stage: (f32, f32), cols: u32, t: f32) -> Vec<u8> {
    let (sw, sh) = (stage.0.max(1.0), stage.1.max(1.0));
    let cols = cols.clamp(1, 400);
    let rows = ((cols as f32 * sh / sw).round() as u32).clamp(1, 400);
    let longest = sw.max(sh);
    let mut out = Vec::with_capacity(4 + (cols * rows * 3) as usize);
    out.extend_from_slice(&(cols as u16).to_le_bytes());
    out.extend_from_slice(&(rows as u16).to_le_bytes());
    for r in 0..rows {
        for c in 0..cols {
            let cx = (c as f32 + 0.5) / cols as f32 * sw;
            let cy = (r as f32 + 0.5) / rows as f32 * sh;
            let p = PixelCtx {
                x: cx / sw,
                y: cy / sh,
                sx: cx / longest,
                sy: cy / longest,
                cx,
                cy,
                seed: r * cols + c,
                ..Default::default()
            };
            let rgb = scene.sample_where(&p, t, |l| l.generator.is_spatial());
            // Screens expect sRGB: encode so warm white looks like warm white, not orange.
            out.extend(rgb.iter().map(|v| to_u8(v.max(0.0).powf(1.0 / 2.2))));
        }
    }
    out
}

/// Linear 0..1 to 8 bits, clamped. Gamma and white balance come with the colour pipeline.
#[inline]
pub fn to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px(x: f32, u: f32) -> PixelCtx {
        PixelCtx {
            x,
            y: 0.5,
            sx: x,
            sy: 0.5,
            u,
            index: 0,
            seed: 1,
            ..Default::default()
        }
    }

    #[test]
    fn solid_and_kelvin() {
        let s = Generator::Solid {
            color: [1.0, 0.5, 0.0],
        };
        assert_eq!(s.sample(&px(0.3, 0.0), 12.0), [1.0, 0.5, 0.0]);
        let warm = kelvin_to_rgb(2700.0);
        assert_eq!(warm[0], 1.0);
        assert!(warm[2] < warm[1] && warm[1] < 1.0, "{warm:?}");
        let cool = kelvin_to_rgb(6500.0);
        assert!(cool.iter().all(|&c| c > 0.9), "{cool:?}");
    }

    #[test]
    fn chase_lights_only_near_head() {
        let p = Generator::Chase {
            color: [1.0; 3],
            speed: 0.5,
            width: 0.1,
            count: 1.0,
        };
        // At t=1 the head is at u=0.5.
        assert_eq!(p.sample(&px(0.0, 0.5), 1.0), [1.0; 3]);
        assert_eq!(p.sample(&px(0.0, 0.9), 1.0), [0.0; 3]);
        assert!(p.sample(&px(0.0, 0.45), 1.0)[0] > 0.0);
    }

    #[test]
    fn gradient_left_to_right() {
        let g = Generator::Gradient {
            stops: vec![
                Stop {
                    pos: 0.0,
                    color: [1.0, 0.0, 0.0],
                },
                Stop {
                    pos: 1.0,
                    color: [0.0, 0.0, 1.0],
                },
            ],
            angle: 0.0,
            speed: 0.0,
            space: Space::Stage,
        };
        assert_eq!(g.sample(&px(0.0, 0.0), 0.0), [1.0, 0.0, 0.0]);
        let mid = g.sample(&px(0.5, 0.0), 0.0);
        assert!((mid[0] - 0.5).abs() < 1e-5 && (mid[2] - 0.5).abs() < 1e-5);
    }

    #[test]
    fn blend_modes() {
        let base = [0.5, 0.5, 0.5];
        let c = [1.0, 0.0, 0.5];
        assert_eq!(Blend::Normal.apply(base, c, 1.0), c);
        assert_eq!(Blend::Normal.apply(base, c, 0.0), base);
        assert_eq!(Blend::Add.apply(base, c, 1.0), [1.5, 0.5, 1.0]);
        assert_eq!(Blend::Multiply.apply(base, c, 1.0), [0.5, 0.0, 0.25]);
        assert_eq!(Blend::Max.apply(base, c, 1.0), [1.0, 0.5, 0.5]);
    }

    #[test]
    fn scene_stacks_layers_and_skips_disabled() {
        let solid = |color| Layer {
            generator: Generator::Solid { color },
            ..Layer::default()
        };
        let scene = Scene {
            layers: vec![
                solid([1.0, 0.0, 0.0]),
                Layer {
                    blend: Blend::Add,
                    opacity: 0.5,
                    ..solid([0.0, 0.0, 1.0])
                },
                Layer {
                    enabled: false,
                    ..solid([0.0, 1.0, 0.0])
                },
            ],
        };
        assert_eq!(scene.sample(&px(0.0, 0.0), 0.0), [1.0, 0.0, 0.5]);
    }

    #[test]
    fn area_places_content_on_the_stage() {
        let layer = Layer {
            generator: Generator::Gradient {
                stops: vec![
                    Stop {
                        pos: 0.0,
                        color: [0.0; 3],
                    },
                    Stop {
                        pos: 1.0,
                        color: [1.0; 3],
                    },
                ],
                angle: 0.0,
                speed: 0.0,
                space: Space::Stage,
            },
            area: Some(Area {
                x: 100.0,
                y: 50.0,
                w: 100.0,
                h: 20.0,
                rotation: 0.0,
            }),
            ..Layer::default()
        };
        let scene = Scene {
            layers: vec![layer.clone()],
        };
        let at = |cx: f32, cy: f32| PixelCtx {
            cx,
            cy,
            ..Default::default()
        };
        // Left edge of the box is black, the right edge white, outside it nothing.
        assert!(scene.sample(&at(51.0, 50.0), 0.0)[0] < 0.05);
        assert!(scene.sample(&at(149.0, 50.0), 0.0)[0] > 0.95);
        assert_eq!(scene.sample(&at(160.0, 50.0), 0.0), [0.0; 3]);
        assert_eq!(scene.sample(&at(100.0, 70.0), 0.0), [0.0; 3]);
        // Rotated 90 degrees clockwise: the gradient now runs top to bottom.
        let mut rotated = layer;
        rotated.area.as_mut().unwrap().rotation = 90.0;
        let scene = Scene {
            layers: vec![rotated],
        };
        assert!(scene.sample(&at(100.0, 1.0), 0.0)[0] < 0.05);
        assert!(scene.sample(&at(100.0, 99.0), 0.0)[0] > 0.95);
        assert_eq!(scene.sample(&at(140.0, 50.0), 0.0), [0.0; 3]);
    }

    #[test]
    fn content_image_has_stage_aspect() {
        let img = content_image(&Scene::warm_white(), (400.0, 200.0), 40, 0.0);
        assert_eq!(u16::from_le_bytes([img[0], img[1]]), 40);
        assert_eq!(u16::from_le_bytes([img[2], img[3]]), 20);
        assert_eq!(img.len(), 4 + 40 * 20 * 3);
        assert_eq!(img[4], 255);
    }

    #[test]
    fn generators_stay_in_range_over_time() {
        let gens = [
            Generator::Noise {
                color_a: [0.0; 3],
                color_b: [1.0; 3],
                scale: 1.0,
                speed: 0.3,
            },
            Generator::Sparkle {
                color: [1.0; 3],
                density: 0.3,
                speed: 2.0,
            },
            Generator::Fire {
                intensity: 0.7,
                speed: 1.0,
            },
            Generator::Breathe {
                color: [1.0; 3],
                period: 4.0,
                min: 0.1,
            },
            Generator::Rainbow {
                speed: 0.1,
                scale: 1.0,
                angle: 45.0,
                space: Space::Stage,
            },
            Generator::Kelvin { kelvin: 1800.0 },
        ];
        for g in &gens {
            for i in 0..200u32 {
                let p = PixelCtx {
                    x: (i % 17) as f32 / 17.0,
                    y: (i % 13) as f32 / 13.0,
                    sx: (i % 17) as f32 / 17.0,
                    sy: (i % 13) as f32 / 13.0,
                    u: (i % 7) as f32 / 7.0,
                    index: i,
                    seed: i,
                    ..Default::default()
                };
                let c = g.sample(&p, i as f32 * 0.37);
                assert!(
                    c.iter().all(|v| v.is_finite() && *v >= 0.0 && *v <= 1.0001),
                    "{g:?} gave {c:?}"
                );
            }
        }
    }

    #[test]
    fn to_u8_clamps_and_rounds() {
        assert_eq!(to_u8(-1.0), 0);
        assert_eq!(to_u8(2.0), 255);
        assert_eq!(to_u8(0.5), 128);
    }
}
