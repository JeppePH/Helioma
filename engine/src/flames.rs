//! Fire: flames that rise from one edge of the area (or from one end of every strip), with cooling
//! tips that tear loose, sparks and a bed of embers.
//!
//! It follows how a real fire moves. Hot gas speeds up as it rises (its speed grows with the square
//! root of the height, McCaffrey, NBSIR 79-1910), so the pattern at a height is what left the
//! burning edge a while ago, `rise_time` earlier. The fire feeds unevenly: when the edge gives less,
//! that gap travels up too, and the tip above it is cut off and burns out by itself. Wide flames
//! pulse slower than narrow ones (frequency ~ 1 / sqrt(width)).
//!
//! Everything is worked out from the pixel's own place and the time, with no simulation grid to
//! keep, so it runs for weeks, at any size, and every preview shows the same fire.
//!
//! Its name in project files is `flames`: `fire` is the retired generator that loads as noise.

use crate::generators::{hash01, palette, value_noise, Motion, Space, Stop};
use crate::render::{PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Flames {
    /// Colours from burnt out (0) to the hottest core (1).
    pub palette: Vec<Stop>,
    /// How far the flames reach, as a fraction of the way across the area (or of the strip).
    /// 0: only the embers glow.
    pub height: f32,
    /// Width of one flame as a fraction of the area's longest side.
    pub size: f32,
    /// How fast it burns; 1 is natural, 0 stands still.
    pub speed: f32,
    /// 0: calm, steady flames ..1: wild ones that whip about and tear apart.
    pub turbulence: f32,
    /// Sparks that fly up and burn out, 0 (none) ..1.
    pub sparks: f32,
    /// Glow of the bed of embers at the burning edge, 0..1.
    pub embers: f32,
    /// Leans the flames to one side, -1..1 (0: straight). Across the area only.
    pub wind: f32,
    /// How much of the edge burns, 0.1 (a small campfire in the middle) ..1 (all of it).
    pub width: f32,
    /// The way the flames rise, degrees (270 = up, 90 = down). Across the area only.
    pub angle: f32,
    /// Across the area, or along each strip from its first pixel to its last.
    pub space: Space,
    /// Along each strip: from the last pixel to the first.
    pub reverse: bool,
    #[serde(skip)]
    pub motion: Motion,
}

fn stop(pos: f32, color: Rgb) -> Stop {
    Stop {
        pos,
        color,
        ..Stop::default()
    }
}

impl Default for Flames {
    fn default() -> Self {
        Self {
            palette: vec![
                stop(0.0, [0.0; 3]),
                stop(0.2, [0.12, 0.004, 0.0]),
                stop(0.45, [0.75, 0.07, 0.0]),
                stop(0.7, [1.0, 0.24, 0.008]),
                stop(0.9, [1.0, 0.44, 0.05]),
                stop(1.0, [1.0, 0.62, 0.18]),
            ],
            height: 0.6,
            size: 0.14,
            speed: 1.0,
            turbulence: 0.5,
            sparks: 0.4,
            embers: 0.6,
            wind: 0.0,
            width: 1.0,
            angle: 270.0,
            space: Space::Stage,
            reverse: false,
            motion: Motion::default(),
        }
    }
}

/// A pixel's place in the fire.
struct Place {
    /// Distance from the burning edge, 0..1 of the way across.
    up: f32,
    /// Distance along the edge from its middle, in units of the area's longest side.
    side: f32,
    /// Half the length of the edge.
    half: f32,
    /// The way across, in units of the area's longest side.
    span: f32,
    /// The strip, when each one burns by itself.
    strip: Option<u32>,
}

fn smooth(a: f32, b: f32, x: f32) -> f32 {
    let k = ((x - a) / (b - a)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

/// Noise around 0, mostly within -1..1.
fn noise(x: f64, y: f64, z: f64) -> f32 {
    (value_noise(x, y, z) - 0.5) * 3.4
}

/// Seconds the gas takes from the burning edge up to `up`, at natural speed.
fn rise_time(up: f32) -> f32 {
    const START: f32 = 0.03;
    1.5 * ((up.max(0.0) + START).sqrt() - START.sqrt())
}

/// How high (in reaches) the tallest flame can come.
const TALLEST: f32 = 1.9;

impl Flames {
    pub fn rates(&self) -> [f32; 3] {
        let s = self.speed.max(0.0);
        // Puffs per second, slow changes of shape, launches of sparks.
        [s * self.puffs(), s * 0.35, s * 0.55]
    }

    /// Puffs per second at natural speed.
    fn puffs(&self) -> f32 {
        0.72 / self.width_of_flame().sqrt()
    }

    fn width_of_flame(&self) -> f32 {
        self.size.clamp(0.02, 1.0)
    }

    fn place(&self, p: &PixelCtx) -> Place {
        match self.space {
            Space::Strip => Place {
                up: if self.reverse { 1.0 - p.u } else { p.u },
                side: 0.0,
                half: 1.0,
                span: 1.0,
                strip: Some(p.strip),
            },
            Space::Stage => {
                let aspect = if p.aspect > 0.0 { p.aspect } else { 1.0 };
                let (w, h) = (aspect.min(1.0), (1.0 / aspect).min(1.0));
                let (s, c) = self.angle.to_radians().sin_cos();
                let (x, y) = (p.sx - w / 2.0, p.sy - h / 2.0);
                let span = (w * c.abs() + h * s.abs()).max(1e-3);
                Place {
                    up: ((x * c + y * s) / span + 0.5).max(0.0),
                    side: y * c - x * s,
                    half: ((w * s.abs() + h * c.abs()) / 2.0).max(1e-3),
                    span,
                    strip: None,
                }
            }
        }
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let mut at = self.place(p);
        // Wind bends the flames more the higher they are.
        at.side -= self.wind.clamp(-1.0, 1.0) * 0.9 * at.up * (0.4 + 0.6 * at.up) * at.span;
        let phase = self.motion.phase(self.rates(), t);
        let heat = self.flame(&at, phase).max(self.bed(&at, phase[1]));
        let spark = self.spark(&at, phase[2]);
        palette(&self.palette, heat.max(spark).clamp(0.0, 1.0), false)
    }

    /// How hot the flames are at a place, 0 (burnt out) ..1.
    fn flame(&self, at: &Place, phase: [f64; 3]) -> f32 {
        let height = self.height.clamp(0.0, 2.0);
        if height < 0.01 || at.up > height * TALLEST {
            return 0.0;
        }
        let wild = self.turbulence.clamp(0.0, 1.0);
        // When the gas that is here now left the edge, in puffs.
        let left = phase[0] - (rise_time(at.up) * self.puffs()) as f64;
        let z = phase[1];
        let rel = at.up / height;
        let lane = match at.strip {
            Some(s) => hash01(s, 5) as f64 * 4000.0,
            None => 0.0,
        };
        let x = lane + (at.side / self.width_of_flame()) as f64;
        // The flames snake: slow swings, and quicker curls that grow on the way up.
        let grow = rel.min(1.5);
        let swing = noise(x * 0.35 + 11.0, left * 0.55, z) * (0.15 + 0.55 * wild) * grow;
        let curl = noise(x * 1.1, left * 1.15 + 31.0, z) * (0.08 + 0.5 * wild) * grow.sqrt();
        let x = x + (swing + curl) as f64;
        // How much the edge gave when this gas left it: sets how far this flame reaches.
        let feed = noise(x * 0.42 + 71.0, left * 0.62, z * 0.5);
        let reach = (1.0 + feed * (0.32 + 0.45 * wild)).clamp(0.25, TALLEST);
        let c = rel / reach;
        // Tongues: wide at the foot, split into finer ones further up.
        let body = noise(x * 0.9, left * 0.8 + 53.0, z);
        let fine = noise(x * 2.1 + 17.0, left * 1.7, z * 1.4);
        let tongues = body * 0.75 + fine * (0.2 + 0.25 * wild);
        // Hot all through near the foot, cooling and tearing toward the tip.
        let mut heat = 0.84 - 0.8 * c * c.sqrt() + tongues * (0.26 + 0.42 * smooth(0.0, 0.6, c));
        heat -= self.edge(at, rel);
        // The hottest spots level off softly instead of clipping to one flat patch.
        if heat > 0.75 {
            0.75 + 0.25 * (1.0 - (-(heat - 0.75) / 0.25).exp())
        } else {
            heat
        }
    }

    /// Cooling toward the ends of a fire that burns on part of the edge only.
    fn edge(&self, at: &Place, rel: f32) -> f32 {
        let width = self.width.clamp(0.1, 1.0);
        let part = smooth(1.0, 0.9, width);
        if part <= 0.0 || at.strip.is_some() {
            return 0.0;
        }
        // Air drawn in from the sides pushes the flames together on the way up.
        let out = at.side.abs() / (at.half * width) * (1.0 + 0.8 * rel.min(1.5));
        part * (out * out * 0.5 + 2.0 * smooth(0.75, 1.25, out))
    }

    /// The bed of embers: a slow, uneven glow along the edge.
    fn bed(&self, at: &Place, z: f64) -> f32 {
        const DEEP: f32 = 0.09;
        if self.embers <= 0.0 || at.up > DEEP {
            return 0.0;
        }
        let x = match at.strip {
            Some(s) => hash01(s, 9) as f64 * 4000.0,
            None => (at.side / self.width_of_flame()) as f64,
        };
        let glow = 0.55 + 0.25 * noise(x * 2.5, at.up as f64 * 25.0, z * 1.3);
        let deep = 1.0 - (at.up / DEEP).powi(2);
        self.embers.min(1.0) * glow * deep - self.edge(at, 0.0)
    }

    /// Sparks: each flies up from the fire on a curling path, slows down and burns out.
    fn spark(&self, at: &Place, phase: f64) -> f32 {
        if self.sparks <= 0.0 {
            return 0.0;
        }
        let r = (self.width_of_flame() * 0.08).clamp(0.008, 0.03);
        let lane_width = r * 9.0;
        // Two sets of lanes, half a lane apart, so sparks cross each other's paths.
        (0..2u32)
            .map(|set| {
                let (lane, x) = match at.strip {
                    Some(s) => (s, 0.0),
                    None => {
                        let l = at.side / lane_width + set as f32 * 0.5;
                        (l.floor() as i32 as u32, (l - l.floor() - 0.5) * lane_width)
                    }
                };
                let lane = lane.wrapping_mul(73_856_093) ^ (set + 1).wrapping_mul(19_349_663);
                let clock = phase + hash01(lane, 1) as f64;
                let turn = clock.floor();
                let age = (clock - turn) as f32;
                let id = lane ^ (turn as i64 as u32).wrapping_mul(83_492_791);
                if hash01(id, 2) > self.sparks.min(1.0) * 0.6 {
                    return 0.0;
                }
                // Fast at first, then drifting; it goes out before its turn ends.
                let height = self.height.clamp(0.0, 1.2);
                let from = height * 0.35 * hash01(id, 3);
                let far = 0.35 + height * (0.6 + 0.6 * hash01(id, 4));
                let slow = 1.0 - age;
                let up = from + far * (1.0 - slow * slow);
                let pace = far * 2.0 * slow;
                let free = lane_width / 2.0 - r * 1.2;
                let path = (hash01(id, 5) * TAU + age * (4.0 + 5.0 * hash01(id, 6))).sin();
                let across = if at.strip.is_some() {
                    0.0
                } else {
                    (x - path * free) / r
                };
                // A short streak while it is fast, a dot when it hangs.
                let long = r + pace * at.span * 0.03;
                let along = (up - at.up) * at.span / long;
                let near = 1.0 - across * across - along * along;
                if near <= 0.0 {
                    return 0.0;
                }
                let life = 0.6 + 0.4 * hash01(id, 7);
                // Bright for most of its flight, then it dies quickly.
                let cool = (1.0 - (age / life).powi(2)).max(0.0);
                let flicker = 0.85 + 0.15 * (age * 60.0 + hash01(id, 8) * TAU).sin();
                near.sqrt() * cool.sqrt() * flicker
            })
            .fold(0.0, f32::max)
            * (1.0 - self.edge(at, 0.3)).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generators::Generator;

    fn px(x: f32, y: f32) -> PixelCtx {
        PixelCtx {
            x,
            y,
            sx: x,
            sy: y,
            u: y,
            aspect: 1.0,
            strip: 77,
            ..Default::default()
        }
    }

    /// Heat shown as grey, flames only.
    fn plain() -> Flames {
        Flames {
            palette: vec![stop(0.0, [0.0; 3]), stop(1.0, [1.0; 3])],
            sparks: 0.0,
            embers: 0.0,
            ..Flames::default()
        }
    }

    /// Mean light of a row across the area at height `y`, over a while.
    fn row(g: &Flames, y: f32, from: f64) -> f32 {
        let mut sum = 0.0;
        for f in 0..60 {
            for i in 0..30 {
                sum += g.sample(&px(i as f32 / 29.0, y), from + f as f64 * 0.7)[0];
            }
        }
        sum / 1800.0
    }

    #[test]
    fn cools_from_the_burning_edge_to_the_tips() {
        let g = plain();
        let rows = [0.98, 0.7, 0.45, 0.2].map(|y| row(&g, y, 0.0));
        assert!(rows.windows(2).all(|w| w[0] > w[1] * 1.2), "{rows:?}");
        assert!(rows[0] > 0.6, "{rows:?}");
        // Turned round, it burns from the top.
        let down = Flames { angle: 90.0, ..g };
        assert!(row(&down, 0.02, 0.0) > row(&down, 0.8, 0.0) * 2.0);
    }

    #[test]
    fn flames_rise() {
        // What shows at one height shows a little higher up a moment later, not a moment before.
        let g = plain();
        let at = |y: f32, t: f64| g.sample(&px(0.5, y), t)[0];
        let differs = |lag: f64| {
            (0..4000)
                .map(|i| 10.0 + i as f64 * 0.05)
                .map(|t| (at(0.7, t) - at(0.61, t + lag)).abs())
                .sum::<f32>()
        };
        let (after, before) = (differs(0.12), differs(-0.12));
        assert!(after < before * 0.7, "{after} {before}");
    }

    #[test]
    fn height_sets_how_far_they_reach() {
        let at = |height| Flames { height, ..plain() };
        assert!(row(&at(1.0), 0.4, 0.0) > row(&at(0.5), 0.4, 0.0) * 1.5);
        assert_eq!(row(&at(0.0), 0.9, 0.0), 0.0);
        // Without flames the embers still glow at the edge, and only there.
        let bed = Flames {
            embers: 1.0,
            ..at(0.0)
        };
        assert!(row(&bed, 0.99, 0.0) > 0.3);
        assert_eq!(row(&bed, 0.8, 0.0), 0.0);
    }

    #[test]
    fn a_campfire_burns_in_the_middle_only() {
        let g = Flames {
            width: 0.3,
            ..plain()
        };
        let mean = |x: f32| {
            (0..50)
                .map(|i| g.sample(&px(x, 0.9), i as f64)[0])
                .sum::<f32>()
        };
        assert!(mean(0.5) > 20.0);
        assert_eq!(mean(0.05) + mean(0.95), 0.0);
    }

    #[test]
    fn sparks_fly_above_the_flames_and_are_bright() {
        let g = Flames {
            sparks: 1.0,
            height: 0.3,
            ..plain()
        };
        let brightest = (0..60)
            .flat_map(|f| (0..2500).map(move |i| (f, i)))
            .map(|(f, i)| {
                // Higher than the tallest flame.
                let p = px((i % 50) as f32 / 50.0, 0.2 + (i / 50) as f32 / 220.0);
                g.sample(&p, f as f64 * 0.4)[0]
            })
            .fold(0.0, f32::max);
        assert!(brightest > 0.6, "{brightest}");
    }

    #[test]
    fn each_strip_burns_by_itself_from_its_first_pixel() {
        let g = Flames {
            space: Space::Strip,
            ..plain()
        };
        let at = |g: &Flames, strip, u, t| {
            g.sample(
                &PixelCtx {
                    u,
                    strip,
                    ..px(0.2, 0.2)
                },
                t,
            )[0]
        };
        let sum = |g: &Flames, u| (0..50).map(|i| at(g, 5, u, i as f64)).sum::<f32>();
        assert!(sum(&g, 0.02) > sum(&g, 0.8) * 2.0);
        assert!((0..20).any(|i| (at(&g, 5, 0.5, i as f64) - at(&g, 6, 0.5, i as f64)).abs() > 0.2));
        let turned = Flames { reverse: true, ..g };
        assert!(sum(&turned, 0.98) > sum(&turned, 0.2) * 2.0);
    }

    #[test]
    fn no_jumps_between_frames_even_after_a_month() {
        // The mean change from one 40 fps frame to the next stays small, so strips never strobe.
        let g = Flames {
            sparks: 0.0,
            ..Flames::default()
        };
        let change = |from: f64| {
            let mut sum = 0.0;
            for i in 0..6000 {
                let p = px((i % 20) as f32 / 20.0, (i / 20 % 20) as f32 / 20.0);
                let t = from + (i / 400) as f64 * 0.9;
                sum += (g.sample(&p, t)[0] - g.sample(&p, t + 0.025)[0]).abs();
            }
            sum / 6000.0
        };
        let (now, later) = (change(0.0), change(30.0 * 24.0 * 3600.0));
        assert!(now > 0.002 && now < 0.05, "{now}");
        assert!((now - later).abs() < now * 0.4, "{now} {later}");
    }

    #[test]
    fn odd_values_never_give_a_broken_colour() {
        let g = Flames {
            height: 9.0,
            size: 0.0,
            speed: -1.0,
            turbulence: 7.0,
            sparks: 5.0,
            embers: 5.0,
            wind: -9.0,
            width: 0.0,
            ..Flames::default()
        };
        for i in 0..400 {
            let p = PixelCtx {
                aspect: 0.0,
                ..px((i % 20) as f32 / 19.0, (i / 20) as f32 / 19.0)
            };
            let c = g.sample(&p, i as f64);
            assert!(c.iter().all(|v| (0.0..=1.0).contains(v)), "{c:?}");
        }
    }

    #[test]
    fn the_old_fire_still_loads_as_noise() {
        let old: Generator =
            serde_json::from_str(r#"{"kind":"fire","intensity":0.6,"speed":1.0}"#).unwrap();
        assert!(matches!(old, Generator::Noise(_)));
        let new: Generator = serde_json::from_str(r#"{"kind":"flames"}"#).unwrap();
        assert_eq!(new, Generator::Flames(Flames::default()));
        let json = serde_json::to_string(&new).unwrap();
        assert!(json.contains(r#""kind":"flames""#));
        assert_eq!(serde_json::from_str::<Generator>(&json).unwrap(), new);
    }
}
