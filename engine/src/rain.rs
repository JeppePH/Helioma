//! Rain on a window, from a few drops trickling down the glass to hard rain. One setting,
//! `intensity`, goes all the way; three kinds of drops take over from each other as it rises:
//! runners (slow, stop and go, with a wet trail), streaks (fast, straight) and splashes.
//!
//! Every drop is worked out from the pixel's own place and the time (no list of drops), so a pixel
//! costs the same in a drizzle and a downpour.

use crate::generators::{hash01, Motion, Space};
use crate::render::{PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Rain {
    /// The light in the drops.
    pub color: Rgb,
    /// The glass behind them.
    pub background: Rgb,
    /// How hard it rains: 0 a few drops trickling down a window ..1 hard rain.
    pub intensity: f32,
    /// Showers, 0..1: how far the rain eases off toward a few drops before it builds up to
    /// `intensity` again. 0: steady rain.
    pub showers: f32,
    /// Minutes from one shower to the next.
    pub cycle: f32,
    /// How fast the drops fall; 1 is natural, 0 stands still.
    pub speed: f32,
    /// Drop width as a fraction of the area's longest side (or of the strip's length).
    pub size: f32,
    /// How long a wet trail the drops leave, 0..1.
    pub trail: f32,
    /// Drops that burst on the glass, 0 (none) ..1.
    pub splash: f32,
    /// The way the drops fall, degrees (90 = down, 0 = to the right). Across the area only.
    pub angle: f32,
    /// Across the area, or down each strip from its first pixel to its last.
    pub space: Space,
    /// Down each strip: from the last pixel to the first.
    pub reverse: bool,
    #[serde(skip)]
    pub motion: Motion,
}

impl Default for Rain {
    fn default() -> Self {
        Self {
            color: [0.65, 0.85, 1.0],
            background: [0.004, 0.012, 0.035],
            intensity: 0.3,
            showers: 0.0,
            cycle: 5.0,
            speed: 1.0,
            size: 0.03,
            trail: 0.5,
            splash: 0.5,
            angle: 90.0,
            space: Space::Stage,
            reverse: false,
            motion: Motion::default(),
        }
    }
}

/// One kind of falling drop.
struct Drops {
    /// How far they have fallen (lengths of the area).
    phase: f64,
    /// Distance between two drops in the same lane.
    gap: f32,
    /// Half the width of a drop.
    radius: f32,
    /// Length of the trail behind a drop.
    tail: f32,
    /// How bright the trail is next to the drop, 0..1.
    wet: f32,
    /// Share of the drops that are there, 0..1.
    density: f32,
    /// How far a drop wanders to the side, in lanes.
    wander: f32,
    /// 0: falls evenly ..1: stops and goes.
    stick: f32,
    salt: u32,
}

fn mix_seed(a: u32, b: u32) -> u32 {
    a.wrapping_mul(73_856_093) ^ b.wrapping_mul(19_349_663)
}

/// 1 when the drop with chance `h` is there at `density`, fading in as the density passes it, so
/// drops never pop up when the rain changes.
fn present(density: f32, h: f32) -> f32 {
    ((density * 1.15 - h) / 0.15).clamp(0.0, 1.0)
}

fn smooth(a: f32, b: f32, x: f32) -> f32 {
    let k = ((x - a) / (b - a)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

impl Drops {
    /// Light at `a` along the fall. `across`: distance to the side, None on a strip, which is one
    /// lane of its own (`strip`).
    fn light(&self, a: f32, across: Option<f32>, strip: u32) -> f32 {
        if self.density <= 0.0 {
            return 0.0;
        }
        let r = self.radius;
        let width = r * 3.0;
        let (lane, side) = match across {
            Some(x) => {
                let l = (x / width).floor();
                (l as i32 as u32, x - (l + 0.5) * width)
            }
            None => (strip, 0.0),
        };
        let lane = mix_seed(lane, self.salt);
        // Each lane has its own pace and start.
        let mut fallen =
            self.phase * (0.75 + 0.5 * hash01(lane, 1)) as f64 + (hash01(lane, 2) * 7.0) as f64;
        if self.stick > 0.0 {
            // Two waves out of step: slow, nearly still, then a quick run. Never backwards.
            let wave = |per: f64, k: f32| {
                k as f64 * (fallen * per * std::f64::consts::TAU).sin()
                    / (per * std::f64::consts::TAU)
            };
            fallen += self.stick.min(1.0) as f64 * (wave(3.0, 0.55) + wave(7.3, 0.4));
        }
        let q = (fallen - a as f64) / self.gap as f64;
        let k = q.floor();
        let drop = mix_seed(lane, k as i64 as u32);
        let there = present(self.density, hash01(drop, 3));
        if there <= 0.0 {
            return 0.0;
        }
        let tail = self.tail * (0.6 + 0.8 * hash01(drop, 4));
        // Behind the drop's middle (negative: in front of it), at its own place in the gap.
        let room = (self.gap - 2.0 * r - tail).max(0.0);
        let behind = (q - k) as f32 * self.gap - r - room * hash01(drop, 5);
        let head = (1.0 - (behind / r).powi(2)).max(0.0);
        let mut along = head;
        if behind > 0.0 && tail > 0.0 {
            // The trail ends before the next drop's front, however long it is set.
            let end = tail.min(self.gap - 2.0 * r).max(1e-4);
            let left = (1.0 - behind / end).max(0.0);
            along = along.max(self.wet * left * left);
        }
        if along <= 0.0 {
            return 0.0;
        }
        let sideways = if across.is_some() {
            // The path is fixed on the glass, so the trail lies where the drop ran.
            let free = width / 2.0 - r;
            let path = (a * 23.0 + hash01(lane, 6) * TAU).sin() * self.wander
                + (hash01(drop, 7) * 2.0 - 1.0) * (1.0 - self.wander);
            let d = (side - path * free) / r;
            (1.0 - d * d).max(0.0)
        } else {
            1.0
        };
        there * along * sideways * (0.55 + 0.45 * hash01(drop, 8))
    }
}

impl Rain {
    pub fn rates(&self) -> [f32; 3] {
        // Runners and streaks in lengths of the area per second, splashes in turns per second.
        // The intensity is not in here: it changes how many drops there are, not their pace.
        let s = self.speed.max(0.0);
        [0.07 * s, 1.1 * s, 1.7 * s]
    }

    /// How hard it rains right now, 0..1, with the showers.
    pub fn level(&self, t: f64) -> f32 {
        let turn = (t / (self.cycle.max(0.1) as f64 * 60.0)).rem_euclid(1.0) as f32;
        let ease = 0.5 + 0.5 * (turn * TAU).cos();
        self.intensity.clamp(0.0, 1.0) * (1.0 - self.showers.clamp(0.0, 1.0) * ease)
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let (a, across) = match self.space {
            Space::Strip => (if self.reverse { 1.0 - p.u } else { p.u }, None),
            Space::Stage => {
                let (s, c) = self.angle.to_radians().sin_cos();
                (p.sx * c + p.sy * s, Some(p.sy * c - p.sx * s))
            }
        };
        let level = self.level(t);
        let phase = self.motion.phase(self.rates(), t);
        let r = (self.size * 0.5).clamp(0.001, 0.2);
        let trail = self.trail.clamp(0.0, 1.0);
        let hard = smooth(0.15, 1.0, level);
        let runners = Drops {
            phase: phase[0],
            gap: (0.5f32).max(r * 6.0),
            radius: r,
            tail: trail * 0.5,
            wet: 0.4,
            density: 0.3 + 0.45 * level,
            wander: 0.6,
            stick: 1.0,
            salt: 11,
        };
        // Two sheets of streaks, the second only in harder rain.
        let streaks = |salt: u32, pace: f64, density: f32| Drops {
            phase: phase[1] * pace,
            gap: (0.4f32).max(r * 6.0),
            radius: r * 0.7,
            tail: 0.06 + trail * 0.2,
            wet: 0.8,
            density,
            wander: 0.0,
            stick: 0.0,
            salt,
        };
        let mut v = runners.light(a, across, p.strip) * (1.0 - 0.4 * hard);
        v = v.max(streaks(23, 1.0, hard * 0.8).light(a, across, p.strip) * 0.9);
        v = v.max(streaks(37, 1.35, smooth(0.5, 1.0, level) * 0.7).light(a, across, p.strip) * 0.7);
        let (flash, ring) = self.splashes(a, across, p.strip, phase[2], r, level);
        let v = v.max(flash).max(ring).min(1.0);
        // The hit itself is whiter than the drops, so it stands out among the streaks.
        let white = flash * 0.6;
        std::array::from_fn(|i| {
            let c = self.color[i] + (self.color[i].max(1.0) - self.color[i]) * white;
            self.background[i] + (c - self.background[i]) * v
        })
    }

    /// Drops that hit the glass: a short bright flash, and a ring that spreads from it (on a strip:
    /// two dots running apart). Returns the light of each.
    fn splashes(
        &self,
        a: f32,
        across: Option<f32>,
        strip: u32,
        phase: f64,
        r: f32,
        level: f32,
    ) -> (f32, f32) {
        let density = self.splash.clamp(0.0, 1.0) * (0.06 + 0.6 * level * level);
        if density <= 0.0 {
            return (0.0, 0.0);
        }
        let cell = r * 10.0;
        let ca = (a / cell).floor();
        let (cb, b) = match across {
            Some(x) => {
                let c = (x / cell).floor();
                (c as i32 as u32, x - c * cell)
            }
            None => (strip, 0.0),
        };
        let seed = mix_seed(mix_seed(ca as i32 as u32, cb), 53);
        let clock = phase + hash01(seed, 1) as f64;
        let turn = clock.floor();
        let age = (clock - turn) as f32;
        let hit = mix_seed(seed, turn as i64 as u32);
        let there = present(density, hash01(hit, 2));
        if there <= 0.0 {
            return (0.0, 0.0);
        }
        // The ring stays inside its cell at its widest (4.2 r).
        let place = |salt| r * 4.2 + hash01(hit, salt) * (cell - r * 8.4);
        let da = a - ca * cell - place(3);
        let db = if across.is_some() { b - place(4) } else { 0.0 };
        let d = da.hypot(db) / r;
        let flash = (1.0 - (d / 1.5).powi(2)).max(0.0) * (1.0 - age * 4.0).max(0.0);
        let off = (d - 0.8 - 2.6 * age.sqrt()) / 0.8;
        let ring = (1.0 - off * off).max(0.0) * (1.0 - age).powi(2) * 0.9;
        (there * flash, there * ring)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn bw(intensity: f32) -> Rain {
        Rain {
            color: [1.0; 3],
            background: [0.0; 3],
            intensity,
            ..Rain::default()
        }
    }

    /// The mean light, and the mean change from one 40 fps frame to the next.
    fn measure(g: &Rain, from: f64) -> (f32, f32) {
        let (mut light, mut change, mut n) = (0.0, 0.0, 0.0);
        for f in 0..40 {
            let t = from + f as f64 * 0.7;
            for i in 0..900 {
                let p = px((i % 30) as f32 / 30.0, (i / 30) as f32 / 30.0);
                let (a, b) = (g.sample(&p, t)[0], g.sample(&p, t + 0.025)[0]);
                assert!((0.0..=1.0).contains(&a), "{a}");
                light += a;
                change += (a - b).abs();
                n += 1.0;
            }
        }
        (light / n, change / n)
    }

    #[test]
    fn from_slow_drops_to_hard_rain() {
        for space in [Space::Stage, Space::Strip] {
            let m = |i| measure(&Rain { space, ..bw(i) }, 0.0);
            let (drops, rain, hard) = (m(0.0), m(0.5), m(1.0));
            assert!(drops.0 > 0.005, "{space:?}: some drops at 0, {drops:?}");
            assert!(
                drops.0 < rain.0 && rain.0 < hard.0,
                "{space:?}: {drops:?} {rain:?} {hard:?}"
            );
            assert!(hard.1 > drops.1 * 5.0, "{space:?}: {drops:?} {hard:?}");
        }
    }

    #[test]
    fn drops_fall_the_way_they_are_set() {
        // Runners only, no trail: follow the light's middle down a lane over a short time.
        let moved = |g: &Rain| {
            let mid = |t: f64| {
                let (mut sum, mut at) = (0.0, 0.0);
                for i in 0..2000 {
                    let u = i as f32 / 2000.0;
                    let v = g.sample(
                        &PixelCtx {
                            u,
                            strip: 5,
                            ..px(0.0, 0.0)
                        },
                        t,
                    )[0];
                    sum += v;
                    at += v * u;
                }
                (sum > 1.0).then_some(at / sum)
            };
            (0..200)
                .filter_map(|i| Some(mid(i as f64 + 0.1)? - mid(i as f64)?))
                .filter(|d| d.abs() < 0.05)
                .sum::<f32>()
        };
        let down = Rain {
            space: Space::Strip,
            trail: 0.0,
            splash: 0.0,
            ..bw(0.0)
        };
        assert!(moved(&down) > 0.0);
        assert!(
            moved(&Rain {
                reverse: true,
                ..down
            }) < 0.0
        );
    }

    #[test]
    fn splashes_stand_out_in_hard_rain() {
        // The brightest spot of a frame, averaged over many: near white with splashes.
        let peak = |splash| {
            let g = Rain {
                splash,
                color: [0.5; 3],
                ..bw(1.0)
            };
            let frame = |t: f64| {
                (0..3600)
                    .map(|i| g.sample(&px((i % 60) as f32 / 60.0, (i / 60) as f32 / 60.0), t)[0])
                    .fold(0.0, f32::max)
            };
            (0..40).map(|i| frame(i as f64 * 0.31)).sum::<f32>() / 40.0
        };
        let (with, without) = (peak(1.0), peak(0.0));
        assert!(with > without * 1.3, "{with} {without}");
    }

    #[test]
    fn on_strips_only_the_place_along_the_strip_counts() {
        let g = Rain {
            space: Space::Strip,
            ..bw(1.0)
        };
        for i in 0..100 {
            let at = |x, y| PixelCtx {
                u: i as f32 / 99.0,
                ..px(x, y)
            };
            assert_eq!(g.sample(&at(0.1, 0.9), 3.0), g.sample(&at(0.8, 0.2), 3.0));
        }
    }

    #[test]
    fn showers_build_up_and_ease_off() {
        let g = Rain {
            showers: 1.0,
            cycle: 2.0,
            ..bw(0.8)
        };
        assert!(g.level(0.0) < 1e-6);
        assert!((g.level(60.0) - 0.8).abs() < 1e-5);
        assert!(g.level(120.0) < 1e-6);
        assert_eq!(bw(0.8).level(33.0), 0.8);
        // Odd values from a signal or a file never give a broken colour.
        let odd = Rain {
            size: 0.0,
            cycle: 0.0,
            trail: 9.0,
            speed: -1.0,
            ..g
        };
        assert!(odd.sample(&px(0.3, 0.3), 5.0)[0].is_finite());
    }

    #[test]
    fn still_smooth_after_a_month() {
        let month = 30.0 * 24.0 * 3600.0;
        let (now, later) = (measure(&bw(0.6), 0.0).1, measure(&bw(0.6), month).1);
        assert!((now - later).abs() < now * 0.4, "{now} {later}");
    }
}
