//! Per-pixel sampling of test patterns.
//! v1 milestone 1: patterns are functions of the pixel context evaluated at each LED.
//! Later: layers render to a stage canvas (CPU or GPU) that is sampled here.

use serde::{Deserialize, Serialize};

/// Linear RGB, 0..1 per channel. Converted to 8 bits only at output.
pub type Rgb = [f32; 3];

/// Where a pixel is, in both coordinate systems a generator may use.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PixelCtx {
    /// Stage position normalised to 0..1 across the stage.
    pub x: f32,
    pub y: f32,
    /// Position along its strip, 0 at the first pixel and 1 at the last.
    pub u: f32,
    /// Pixel index on its strip.
    pub index: u32,
}

/// Built-in test patterns for checking a map and the output path.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Pattern {
    /// Hue wave moving across the stage.
    Rainbow { speed: f32, scale: f32 },
    /// One colour everywhere.
    Solid { color: Rgb },
    /// A lit segment running along every strip, from its first pixel to its last.
    Chase { color: Rgb, speed: f32, width: f32 },
}

impl Default for Pattern {
    fn default() -> Self {
        Pattern::Rainbow {
            speed: 0.1,
            scale: 1.0,
        }
    }
}

impl Pattern {
    /// `t` is seconds since start.
    pub fn sample(&self, p: &PixelCtx, t: f32) -> Rgb {
        match self {
            Pattern::Rainbow { speed, scale } => {
                hsv((p.x * scale + t * speed).rem_euclid(1.0), 1.0, 1.0)
            }
            Pattern::Solid { color } => *color,
            Pattern::Chase {
                color,
                speed,
                width,
            } => {
                let head = (t * speed).rem_euclid(1.0);
                let d = (head - p.u).rem_euclid(1.0); // distance behind the head, wrapping
                let w = width.max(0.001);
                if d < w {
                    let k = 1.0 - d / w;
                    [color[0] * k, color[1] * k, color[2] * k]
                } else {
                    [0.0; 3]
                }
            }
        }
    }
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

/// Linear 0..1 to 8 bits, clamped. Gamma and white balance come with the colour pipeline.
#[inline]
pub fn to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px(u: f32) -> PixelCtx {
        PixelCtx {
            x: 0.0,
            y: 0.0,
            u,
            index: 0,
        }
    }

    #[test]
    fn solid_is_constant() {
        let p = Pattern::Solid {
            color: [1.0, 0.5, 0.0],
        };
        assert_eq!(p.sample(&px(0.3), 12.0), [1.0, 0.5, 0.0]);
    }

    #[test]
    fn chase_lights_only_near_head() {
        let p = Pattern::Chase {
            color: [1.0, 1.0, 1.0],
            speed: 0.5,
            width: 0.1,
        };
        // At t=1 the head is at u=0.5.
        assert_eq!(p.sample(&px(0.5), 1.0), [1.0, 1.0, 1.0]);
        assert_eq!(p.sample(&px(0.9), 1.0), [0.0; 3]);
        assert!(p.sample(&px(0.45), 1.0)[0] > 0.0);
    }

    #[test]
    fn to_u8_clamps_and_rounds() {
        assert_eq!(to_u8(-1.0), 0);
        assert_eq!(to_u8(2.0), 255);
        assert_eq!(to_u8(0.5), 128);
    }

    #[test]
    fn hsv_primaries() {
        assert_eq!(hsv(0.0, 1.0, 1.0), [1.0, 0.0, 0.0]);
        assert_eq!(to_u8(hsv(1.0 / 3.0, 1.0, 1.0)[1]), 255);
    }
}
