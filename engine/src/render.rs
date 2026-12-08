//! Stage rendering and per-pixel sampling.
//! v0: generators are functions of (x, y, t) evaluated at each pixel position.
//! Later: layers render to a stage canvas (CPU or GPU) that is sampled here.

pub type Rgb = [u8; 3];

pub trait Generator: Send + Sync {
    /// `x`, `y` normalised to 0..1 across the stage, `t` seconds since start.
    fn sample(&self, x: f32, y: f32, t: f32) -> Rgb;
}

/// Hue wave moving across the stage: a test pattern for checking a new map.
pub struct RainbowWave {
    pub speed: f32,
    pub scale: f32,
}

impl Generator for RainbowWave {
    fn sample(&self, x: f32, _y: f32, t: f32) -> Rgb {
        hsv((x * self.scale + t * self.speed).fract(), 1.0, 1.0)
    }
}

pub fn hsv(h: f32, s: f32, v: f32) -> Rgb {
    let i = (h * 6.0).floor();
    let f = h * 6.0 - i;
    let p = v * (1.0 - s);
    let q = v * (1.0 - f * s);
    let t = v * (1.0 - (1.0 - f) * s);
    let (r, g, b) = match i as i32 % 6 {
        0 => (v, t, p),
        1 => (q, v, p),
        2 => (p, v, t),
        3 => (p, q, v),
        4 => (t, p, v),
        _ => (v, p, q),
    };
    [(r * 255.0) as u8, (g * 255.0) as u8, (b * 255.0) as u8]
}
