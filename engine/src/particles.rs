//! Particles: sparks that shoot out, fall and fade. One generator with four effects: fireworks,
//! shooting stars, snow and embers.
//!
//! Where every particle is follows from its number and the time (closed formulas, no simulation
//! step), so nothing builds up over weeks, a dropped frame leaves no trace, and the map, the day
//! simulator and the lights all see the same show. Once per frame the particles that are alive
//! are worked out as short streaks and sorted into a grid ([`Frame`]); a pixel then only looks at
//! the few streaks near it. The frame is kept per thread ([`FRAMES`]), as the pixels of one frame
//! are all asked for by the same thread, and its buffers are reused.
//!
//! Made for LED strips with gaps between them: particles are drawn as streaks that cover all the
//! way they moved, so a fast spark never jumps over a strip; they are soft discs several LEDs
//! wide, so slow ones glide instead of stepping; and a burst also lights up its surroundings.

use crate::generators::{hash01, Motion, Space, Stop};
use crate::render::{PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::f32::consts::{PI, TAU};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    /// Rockets that rise and burst.
    #[default]
    Fireworks,
    /// Meteors with a glowing train.
    ShootingStars,
    /// Flakes that sink and sway.
    Snow,
    /// Glowing sparks that rise from one side, wander and cool.
    Embers,
}

/// How a firework bursts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Burst {
    /// A bit of everything.
    #[default]
    Mixed,
    /// A ball of coloured stars.
    Peony,
    /// A ball of stars that draw lines behind them.
    Chrysanthemum,
    /// Golden stars that hang and droop for a long time.
    Willow,
    /// A few thick arms.
    Palm,
    /// A ring, seen at a slant.
    Ring,
    /// Stars that end in crackling white sparks.
    Crackle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Particles {
    pub effect: Effect,
    /// Fireworks, shooting stars, snow: each picks one of the colours. Embers: from hot (left) to
    /// cold (right) as they cool.
    pub palette: Vec<Stop>,
    pub background: Rgb,
    /// How many: 0 none ..1 a grand finale, a blizzard.
    pub amount: f32,
    /// How fast it all goes; 1 is natural, 0 stands still.
    pub speed: f32,
    /// Width of a spark as a fraction of the area's longest side (or of the strip's length).
    pub size: f32,
    /// Fireworks: how wide they burst. Shooting stars: how much their directions differ.
    /// Embers: how far they fly. 0..2, 1 natural.
    pub spread: f32,
    /// Length of the trail, 0..1; 0.5 natural.
    pub trail: f32,
    /// Fireworks: how strongly the stars fall, 0 (seen from right below) ..2.
    pub gravity: f32,
    /// Crackle, glitter or flicker, 0..1.
    pub twinkle: f32,
    /// How strongly bursts, meteors and the fire under the embers light up their surroundings,
    /// 0..1.
    pub flash: f32,
    /// Sideways wind, -1..1.
    pub wind: f32,
    pub burst: Burst,
    /// Fireworks: show the rocket on its way up.
    pub rockets: bool,
    /// The way they go across the area, degrees (90 = down). For fireworks, the way they fall.
    pub angle: f32,
    /// Across the area, or each strip on its own, away from its first pixel.
    pub space: Space,
    /// On strips: away from the last pixel.
    pub reverse: bool,
    /// Another number gives another show.
    pub seed: u32,
    #[serde(skip)]
    pub motion: Motion,
}

impl Default for Particles {
    fn default() -> Self {
        let colors: [Rgb; 6] = [
            [1.0, 0.03, 0.02],
            [1.0, 0.42, 0.06],
            [0.05, 1.0, 0.12],
            [0.05, 0.22, 1.0],
            [0.75, 0.05, 1.0],
            [1.0, 0.8, 0.6],
        ];
        Self {
            effect: Effect::Fireworks,
            palette: colors
                .iter()
                .enumerate()
                .map(|(i, &color)| Stop {
                    pos: i as f32 / 5.0,
                    color,
                    ..Stop::default()
                })
                .collect(),
            background: [0.0; 3],
            amount: 0.4,
            speed: 1.0,
            size: 0.035,
            spread: 1.0,
            trail: 0.5,
            gravity: 1.0,
            twinkle: 0.3,
            flash: 0.5,
            wind: 0.0,
            burst: Burst::Mixed,
            rockets: true,
            angle: 90.0,
            space: Space::Stage,
            reverse: false,
            seed: 0,
            motion: Motion::default(),
        }
    }
}

type P2 = [f32; 2];

fn add(a: P2, b: P2, k: f32) -> P2 {
    [a[0] + b[0] * k, a[1] + b[1] * k]
}

fn scale(c: Rgb, k: f32) -> Rgb {
    c.map(|v| v * k)
}

fn mix(a: Rgb, b: Rgb, k: f32) -> Rgb {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * k)
}

fn smooth(a: f32, b: f32, x: f32) -> f32 {
    let k = ((x - a) / (b - a)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

fn mix_seed(a: u32, b: u32) -> u32 {
    a.wrapping_mul(73_856_093) ^ b.wrapping_mul(19_349_663)
}

/// Numbers 0..1 that spread evenly however many are taken: `k` times an irrational step.
fn spread_out(k: i64, step: u32) -> f32 {
    ((k as u32).wrapping_mul(step) >> 8) as f32 / (1 << 24) as f32
}
/// Golden ratio, and the two steps of its version in the plane (R2), times 2^32.
const GOLDEN: u32 = 2_654_435_769;
const R2: [u32; 2] = [3_242_174_889, 2_447_445_414];

/// 1 when number `k` is there at `amount`, fading in as the amount passes it, so nothing pops up
/// when the amount changes. Those that are there are spread evenly over time.
fn present(amount: f32, k: i64) -> f32 {
    ((amount.clamp(0.0, 1.0) * 1.05 - spread_out(k, GOLDEN)) / 0.05).clamp(0.0, 1.0)
}

/// A piece of a particle's path: a soft line from `a` to `b`, its colour (times its light) going
/// from `ca` to `cb`.
#[derive(Clone, Copy)]
struct Streak {
    a: P2,
    d: P2,
    /// 1 / length², 0 for a dot.
    inv_len2: f32,
    r: f32,
    ca: Rgb,
    cb: Rgb,
    /// Pieces of one particle don't add up where they join.
    id: u32,
}

/// Light around a burst.
struct Glow {
    at: P2,
    inv_r2: f32,
    color: Rgb,
    /// The glow of a cloud of stars: strongest at its rim. Else brightest in the middle.
    cloud: bool,
}

/// Cells along the longest side.
const GRID: f32 = 32.0;

/// Everything alive at one moment, ready to be asked for the light at a place.
#[derive(Default)]
struct Frame {
    /// What this frame shows: the settings, time, shape of the area and strip.
    of: Option<(Particles, f64, f32, u32)>,
    /// Along a strip only the distance along it counts.
    flat: bool,
    streaks: Vec<Streak>,
    glows: Vec<Glow>,
    cols: usize,
    rows: usize,
    /// Streaks of cell i: `items[starts[i]..starts[i + 1]]`.
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl Frame {
    fn streak(&mut self, id: u32, mut a: P2, mut b: P2, r: f32, ca: Rgb, cb: Rgb) {
        if self.flat {
            (a[1], b[1]) = (0.0, 0.0);
        }
        let d = [b[0] - a[0], b[1] - a[1]];
        let len2 = d[0] * d[0] + d[1] * d[1];
        self.streaks.push(Streak {
            a,
            d,
            inv_len2: if len2 > 1e-10 { 1.0 / len2 } else { 0.0 },
            r,
            ca,
            cb,
            id,
        });
    }

    /// A particle and its trail: where it is at `age` and where it was up to `tail` seconds
    /// before, in `steps` pieces. The trail's light falls from `head` to nothing in `trail_color`.
    #[allow(clippy::too_many_arguments)]
    fn particle(
        &mut self,
        id: u32,
        path: impl Fn(f32) -> P2,
        age: f32,
        tail: f32,
        steps: u32,
        r: f32,
        head: Rgb,
        trail_color: Rgb,
    ) {
        // Always at least the way it moved during a frame, at full light.
        let blur = age.min(0.03);
        let mut from = path(age);
        let to = path(age - blur);
        self.streak(id, from, to, r, head, head);
        from = to;
        let tail = tail.min(age) - blur;
        if tail <= 0.0 {
            return;
        }
        let light = |k: f32| {
            let left = (1.0 - k) * (1.0 - k);
            // The head's own colour passes into the trail's quickly.
            mix(trail_color, head, (1.0 - k * 4.0).max(0.0)).map(|v| v * left)
        };
        for i in 0..steps {
            let (k0, k1) = (i as f32 / steps as f32, (i + 1) as f32 / steps as f32);
            let next = path(age - blur - tail * k1);
            self.streak(id, from, next, r * (1.0 - 0.45 * k0), light(k0), light(k1));
            from = next;
        }
    }

    fn glow(&mut self, mut at: P2, r: f32, color: Rgb, cloud: bool) {
        if self.flat {
            at[1] = 0.0;
        }
        if color[0].max(color[1]).max(color[2]) > 0.002 {
            self.glows.push(Glow {
                at,
                inv_r2: 1.0 / (r * r).max(1e-6),
                color,
                cloud,
            });
        }
    }

    /// The cells a streak may touch.
    fn cells(&self, s: &Streak) -> impl Iterator<Item = usize> {
        let (cols, rows) = (self.cols, self.rows);
        let range = |a: f32, d: f32, n: usize| {
            let (lo, hi) = (a.min(a + d) - s.r, a.max(a + d) + s.r);
            // Light outside the area reaches no pixel.
            if hi < 0.0 || lo * GRID >= n as f32 {
                return 0..0;
            }
            let last = ((hi * GRID) as usize).min(n - 1);
            (lo.max(0.0) * GRID) as usize..last + 1
        };
        let xs = range(s.a[0], s.d[0], cols);
        range(s.a[1], s.d[1], rows).flat_map(move |y| xs.clone().map(move |x| y * cols + x))
    }

    /// Sort the streaks into the grid (counting sort: no list per cell).
    fn sort(&mut self) {
        let n = self.cols * self.rows;
        let mut starts = std::mem::take(&mut self.starts);
        let mut items = std::mem::take(&mut self.items);
        starts.clear();
        starts.resize(n + 1, 0);
        for s in &self.streaks {
            self.cells(s).for_each(|c| starts[c + 1] += 1);
        }
        for i in 0..n {
            starts[i + 1] += starts[i];
        }
        items.clear();
        items.resize(starts[n] as usize, 0);
        // Fill from the back of each cell's run, last streak first, so the order is kept.
        let mut ends: [u32; (GRID as usize + 1) * (GRID as usize + 1)] =
            [0; (GRID as usize + 1) * (GRID as usize + 1)];
        ends[..n].copy_from_slice(&starts[1..]);
        for (i, s) in self.streaks.iter().enumerate().rev() {
            self.cells(s).for_each(|c| {
                ends[c] -= 1;
                items[ends[c] as usize] = i as u32;
            });
        }
        self.starts = starts;
        self.items = items;
    }

    fn light(&self, p: P2) -> Rgb {
        let mut out = [0.0f32; 3];
        for g in &self.glows {
            let (dx, dy) = (p[0] - g.at[0], p[1] - g.at[1]);
            // A bell without exp: smooth, and gone at 1.
            let k = 1.0 - (dx * dx + dy * dy) * g.inv_r2;
            if k <= 0.0 {
                continue;
            }
            // The cloud rises from 0.3 in the middle to 1 near the rim, then fades out.
            let v = if g.cloud {
                (0.35 + 1.1 * (1.0 - k)) * smooth(0.0, 0.6, k)
            } else {
                k * k * k
            };
            for i in 0..3 {
                out[i] += g.color[i] * v;
            }
        }
        let cell = |v: f32, n: usize| ((v.max(0.0) * GRID) as usize).min(n - 1);
        let c = cell(p[1], self.rows) * self.cols + cell(p[0], self.cols);
        let run = &self.items[self.starts[c] as usize..self.starts[c + 1] as usize];
        // Particles add up; of one particle's pieces the brightest here counts.
        let (mut id, mut best, mut color) = (u32::MAX, 0.0f32, [0.0; 3]);
        for &i in run {
            let s = &self.streaks[i as usize];
            let v = [p[0] - s.a[0], p[1] - s.a[1]];
            let k = ((v[0] * s.d[0] + v[1] * s.d[1]) * s.inv_len2).clamp(0.0, 1.0);
            let (dx, dy) = (v[0] - s.d[0] * k, v[1] - s.d[1] * k);
            let near = 1.0 - (dx * dx + dy * dy) / (s.r * s.r);
            if near <= 0.0 {
                continue;
            }
            if s.id != id {
                for j in 0..3 {
                    out[j] += color[j];
                }
                (id, best, color) = (s.id, 0.0, [0.0; 3]);
            }
            let c = scale(mix(s.ca, s.cb, k), near * near);
            let top = c[0].max(c[1]).max(c[2]);
            if top > best {
                (best, color) = (top, c);
            }
        }
        for j in 0..3 {
            out[j] += color[j];
        }
        out
    }
}

/// Frames kept per thread. Several are asked for in turn while scenes fade into each other, with
/// more than one particle layer, and with spaces of different shapes.
const FRAMES_KEPT: usize = 32;

thread_local! {
    static FRAMES: RefCell<Vec<Frame>> = const { RefCell::new(Vec::new()) };
}

/// The area as the particles see it: its size, and the way they go.
struct View {
    w: f32,
    h: f32,
    /// The way they go (fireworks: the way they fall), and across that.
    way: P2,
    side: P2,
    /// Length of the area along `way` and `side`.
    long: f32,
    wide: f32,
    flat: bool,
}

impl View {
    /// `along`, `across`: 0..1 over the area, seen the way the particles go.
    fn at(&self, along: f32, across: f32) -> P2 {
        let mid = [self.w / 2.0, self.h / 2.0];
        add(
            add(mid, self.way, (along - 0.5) * self.long),
            self.side,
            (across - 0.5) * self.wide,
        )
    }
}

impl Particles {
    pub fn rates(&self) -> [f32; 3] {
        // Time as the particles feel it, and how far the wind has carried the snow. The amount is
        // not in here: it changes how many there are, not where they are.
        let s = self.speed.max(0.0);
        [s, s * self.wind.clamp(-1.0, 1.0) * 0.15, 0.0]
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let (at, aspect, strip) = match self.space {
            Space::Stage => ([p.sx, p.sy], p.aspect, 0),
            Space::Strip => ([p.u, 0.0], 1.0, p.strip),
        };
        let light = FRAMES.with_borrow_mut(|frames| {
            let is = |f: &Frame| {
                f.of.as_ref()
                    .is_some_and(|o| o.1 == t && o.3 == strip && o.2 == aspect && o.0 == *self)
            };
            match frames.iter().position(is) {
                // The one just used stays in front.
                Some(0) => {}
                Some(i) => frames.swap(0, i),
                None => {
                    // Reuse a frame of another moment, else the one at the back.
                    let old = |f: &Frame| f.of.as_ref().is_none_or(|o| o.1 != t);
                    let i = match frames.iter().position(old) {
                        Some(i) => i,
                        None if frames.len() < FRAMES_KEPT => {
                            frames.push(Frame::default());
                            frames.len() - 1
                        }
                        None => frames.len() - 1,
                    };
                    frames.swap(0, i);
                    self.fill(&mut frames[0], t, aspect, strip);
                }
            }
            frames[0].light(at)
        });
        // More light than an LED has: it keeps its colour and turns white from the middle, like
        // an overexposed photo, instead of clipping to a flat patch.
        let sum: Rgb = std::array::from_fn(|i| self.background[i] + light[i]);
        let top = sum[0].max(sum[1]).max(sum[2]);
        if top <= 1.0 {
            return sum;
        }
        let white = 0.75 * (1.0 - 1.0 / (1.0 + (top - 1.0) * 0.6));
        mix(scale(sum, 1.0 / top), [1.0; 3], white)
    }

    fn fill(&self, f: &mut Frame, t: f64, aspect: f32, strip: u32) {
        f.of = Some((self.clone(), t, aspect, strip));
        f.streaks.clear();
        f.glows.clear();
        f.flat = self.space == Space::Strip;
        let aspect = if aspect > 0.0 { aspect } else { 1.0 };
        let (w, h) = match self.space {
            Space::Strip => (1.0, 0.0),
            Space::Stage => ((aspect).min(1.0), (1.0 / aspect).min(1.0)),
        };
        f.cols = (w * GRID).ceil().max(1.0) as usize;
        f.rows = (h * GRID).ceil().max(1.0) as usize;
        let (s, c) = match self.space {
            Space::Stage => self.angle.to_radians().sin_cos(),
            // On strips they go away from the first pixel; what falls comes back to it.
            Space::Strip if self.reverse != (self.effect == Effect::Fireworks) => (0.0, -1.0),
            Space::Strip => (0.0, 1.0),
        };
        let view = View {
            w,
            h,
            way: [c, s],
            side: [-s, c],
            long: w * c.abs() + h * s.abs(),
            wide: w * s.abs() + h * c.abs(),
            flat: f.flat,
        };
        let phase = self.motion.phase(self.rates(), t);
        let seed = mix_seed(self.seed.wrapping_add(1), strip);
        match self.effect {
            Effect::Fireworks => self.fireworks(f, &view, phase[0], seed),
            Effect::ShootingStars => self.shooting_stars(f, &view, phase[0], seed),
            Effect::Snow => self.snow(f, &view, phase, seed),
            Effect::Embers => self.embers(f, &view, phase[0], seed),
        }
        f.sort();
    }

    fn radius(&self) -> f32 {
        (self.size * 0.5).clamp(0.002, 0.15)
    }

    /// One of the palette's colours.
    fn pick(&self, h: f32) -> Rgb {
        let n = self.palette.len();
        match n {
            0 => [1.0; 3],
            _ => self.palette[((h * n as f32) as usize).min(n - 1)].color,
        }
    }

    /// Calls `each` with the number, seed, age and strength of everything started in the last
    /// `life` seconds, when one could start every `every` seconds.
    fn started(
        &self,
        phase: f64,
        seed: u32,
        every: f64,
        life: f64,
        mut each: impl FnMut(i64, u32, f32, f32),
    ) {
        // Each strip starts at its own moment.
        let phase = phase + 1000.0 * hash01(seed, 90) as f64;
        let first = ((phase - life) / every).floor() as i64 - 1;
        let last = (phase / every).floor() as i64;
        for k in first..=last {
            let own = mix_seed(seed, k as u32);
            let age = phase - (k as f64 + 0.9 * hash01(own, 91) as f64) * every;
            let there = present(self.amount, k);
            if age > 0.0 && age < life && there > 0.0 {
                each(k, own, age as f32, there);
            }
        }
    }

    fn fireworks(&self, f: &mut Frame, view: &View, phase: f64, seed: u32) {
        let every = if view.flat { 1.6 } else { 0.42 };
        self.started(phase, seed, every, 7.0, |k, own, age, there| {
            self.shell(f, view, k, own, age, there, phase)
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn shell(
        &self,
        f: &mut Frame,
        view: &View,
        k: i64,
        own: u32,
        age: f32,
        there: f32,
        phase: f64,
    ) {
        let h = |salt| hash01(own, salt);
        let kind = match self.burst {
            Burst::Mixed => match (h(1) * 100.0) as u32 {
                0..28 => Burst::Peony,
                28..55 => Burst::Chrysanthemum,
                55..68 => Burst::Willow,
                68..79 => Burst::Palm,
                79..88 => Burst::Ring,
                _ => Burst::Crackle,
            },
            b => b,
        };
        // Stars, air drag, how long they burn, trail (s), width, weight. The stars come to rest
        // after about 1 / drag seconds, then sink.
        let (stars, drag, life, tail, width, weight) = match kind {
            Burst::Peony | Burst::Mixed => (64, 3.0, 1.7, 0.10, 1.0, 1.0),
            Burst::Chrysanthemum => (56, 2.6, 2.1, 0.38, 0.85, 1.0),
            Burst::Willow => (44, 1.9, 3.8, 0.95, 0.8, 1.3),
            Burst::Palm => (13, 2.2, 2.3, 0.75, 1.5, 1.4),
            Burst::Ring => (36, 3.0, 1.8, 0.16, 1.1, 0.8),
            Burst::Crackle => (50, 3.0, 1.9, 0.14, 0.9, 1.0),
        };
        // A strip has room for a few.
        let stars = if view.flat { stars / 4 + 1 } else { stars };
        let r = self.radius();
        let color = match kind {
            Burst::Willow => [1.0, 0.42, 0.06],
            _ => self.pick(h(2)),
        };
        // Bursts high up, spread evenly over the area.
        let along = 0.14 + 0.42 * (spread_out(k, R2[0]) + 0.25 * h(3)).fract();
        let across = 0.1 + 0.8 * (spread_out(k, R2[1]) + 0.2 * h(4)).fract();
        let burst = view.at(along, across);
        let rise = if self.rockets {
            0.75 + 0.45 * h(5)
        } else {
            0.0
        };
        if age < rise {
            let from = view.at(1.02, across + 0.12 * (h(6) - 0.5));
            let path = |a: f32| {
                // Slows down as it climbs.
                let left = 1.0 - (a / rise).clamp(0.0, 1.0);
                let sway = (a * 9.0 + h(7) * TAU).sin() * 0.004;
                let to = [burst[0] - from[0], burst[1] - from[1]];
                add(add(from, to, 1.0 - left * left), view.side, sway)
            };
            let dim = there * (0.35 + 0.35 * (1.0 - age / rise));
            let gold = [1.0, 0.5, 0.15];
            f.particle(
                own,
                path,
                age,
                0.1 + 0.4 * self.trail,
                4,
                r * 0.8,
                scale(gold, dim),
                scale([1.0, 0.3, 0.05], dim * 0.7),
            );
            return;
        }
        let age = age - rise;
        let life = life * (0.9 + 0.2 * h(8));
        if age > life * 1.15 {
            return;
        }
        // Radius of the ball when the stars have come to rest.
        let ball = 0.27 * self.spread.clamp(0.0, 3.0) * (0.7 + 0.55 * h(9));
        let flash = self.flash.clamp(0.0, 1.0) * there;
        let reach = |a: f32| (1.0 - (-drag * a).exp()) / drag;
        let fall = 0.26 * self.gravity.clamp(0.0, 3.0) * weight;
        let sunk = |a: f32| (a - reach(a)) / drag * drag.min(2.5) * 0.5;
        let blow = self.wind.clamp(-1.0, 1.0) * 0.12;
        // The bang, then the glow of the stars together. It grows with them, so strips between
        // the stars see the burst sweep past too.
        f.glow(
            burst,
            ball * 1.3 + 0.05,
            scale(
                mix(color, [1.0, 0.8, 0.55], 0.6),
                1.5 * flash * (-age / 0.09).exp(),
            ),
            false,
        );
        let second = match kind {
            // Some shells change colour halfway.
            Burst::Peony | Burst::Chrysanthemum | Burst::Ring if h(12) < 0.4 => self.pick(h(13)),
            _ => color,
        };
        let cooling = (1.0 - age / (life * 1.15)).powi(2);
        f.glow(
            add(
                add(burst, view.way, fall * sunk(age)),
                view.side,
                blow * sunk(age),
            ),
            (ball * drag * reach(age) + r) * 1.35,
            scale(
                mix(color, second, smooth(0.35, 0.5, age / life)),
                0.5 * flash * cooling * if kind == Burst::Ring { 0.5 } else { 1.0 },
            ),
            true,
        );
        // A ring lies on a tilted plane; a palm's arms and a ball's stars go every way.
        let (tilt, turn) = (0.25 + 0.6 * h(10), h(11) * TAU);
        let crackle = match kind {
            Burst::Crackle => 1.0,
            _ => self.twinkle.clamp(0.0, 1.0),
        };
        let tail = tail * 2.0 * self.trail.clamp(0.0, 1.0);
        for i in 0..stars {
            let star = mix_seed(own, i + 1);
            let own_life = life * (0.8 + 0.35 * hash01(star, 20));
            if age >= own_life {
                continue;
            }
            // Even over the ball (a spiral from pole to pole), then shaken a little.
            let n = stars as f32;
            let dir: P2 = match kind {
                Burst::Ring => {
                    let (s, c) = ((i as f32 + 0.3 * hash01(star, 21)) / n * TAU).sin_cos();
                    let (ts, tc) = turn.sin_cos();
                    [c * tc - s * tilt * ts, c * ts + s * tilt * tc]
                }
                Burst::Palm => {
                    let a = (i as f32 + 0.6 * hash01(star, 21)) / n * TAU + turn;
                    let out = 0.75 + 0.25 * hash01(star, 22);
                    [a.cos() * out, a.sin() * out]
                }
                _ => {
                    let z = 1.0 - 2.0 * (i as f32 + hash01(star, 21)) / n;
                    let a = i as f32 * PI * (3.0 - 5f32.sqrt()) + turn + 0.4 * hash01(star, 22);
                    let out = (1.0 - z * z).max(0.0).sqrt();
                    [a.cos() * out, a.sin() * out]
                }
            };
            // On a strip the ball seen from the side is a line, evenly filled.
            let dir = if view.flat {
                let side = 1.0 - 2.0 * (i as f32 + hash01(star, 21)) / n;
                [side, 0.0]
            } else {
                dir
            };
            let push = ball * drag * (0.92 + 0.16 * hash01(star, 23));
            let path = |a: f32| {
                let sink = sunk(a);
                add(
                    add(add(burst, dir, push * reach(a)), view.way, fall * sink),
                    view.side,
                    blow * sink,
                )
            };
            let x = age / own_life;
            // Burns steadily, then dies away.
            let mut light = there * (1.0 - smooth(0.45, 1.0, x)).max(0.0);
            // Toward the end the stars start to crackle: short bright pops.
            let late = crackle * smooth(0.35, 0.6, x);
            let mut pop = 0.0;
            if late > 0.0 {
                let beat = phase * 13.0 + hash01(star, 24) as f64;
                let on = hash01(star, 100 + (beat.floor() as i64 as u32 & 0xffff)) < 0.35;
                let fade = 1.0 - beat.fract() as f32;
                pop = if on { fade * late } else { 0.0 };
                light *= 1.0 - 0.75 * late;
                pop *= there * (1.0 - smooth(0.85, 1.0, x));
            }
            let burning = mix(color, second, smooth(0.35, 0.5, x));
            // White hot at first, then its own colour, then a last red glow.
            let hot = (-age / 0.12).exp();
            let burning = mix(burning, [1.0, 0.35, 0.08], 0.35 * smooth(0.7, 1.0, x));
            let head = mix(burning, [1.6, 1.4, 1.1], hot * 0.8);
            let head: Rgb =
                std::array::from_fn(|j| head[j] * light * 1.1 + [1.0, 0.9, 0.75][j] * pop * 1.3);
            let trail = scale(mix(burning, [1.0, 0.4, 0.08], 0.25), light * 0.85);
            let steps = if tail > 0.4 { 6 } else { 3 };
            f.particle(star, path, age, tail, steps, r * width, head, trail);
        }
    }

    fn shooting_stars(&self, f: &mut Frame, view: &View, phase: f64, seed: u32) {
        let every = if view.flat { 5.0 } else { 0.7 };
        let r = self.radius();
        self.started(phase, seed, every, 3.5, |k, own, age, there| {
            let h = |salt| hash01(own, salt);
            let life = 0.6 + 0.7 * h(1);
            // The train glows on after the meteor is gone.
            let after = 0.25 + 1.4 * self.trail.clamp(0.0, 1.0);
            if age > life + after {
                return;
            }
            let from = view.at(-0.05 + 0.4 * h(2), spread_out(k, R2[1]));
            let turn = (h(3) - 0.5) * 1.2 * self.spread.clamp(0.0, 3.0);
            let (s, c) = turn.sin_cos();
            let dir: P2 = std::array::from_fn(|i| view.way[i] * c + view.side[i] * s);
            let far = view.long * (0.55 + 0.5 * h(4));
            let path = |a: f32| {
                let x = (a / life).clamp(0.0, 1.0);
                add(from, dir, far * x)
            };
            let color = self.pick(h(5));
            // Brighter toward the end; some end in a flare.
            let glow = |a: f32| {
                let x = a / life;
                let flare = if h(6) < 0.35 {
                    1.4 * (-((x - 0.82) / 0.07).powi(2)).exp()
                } else {
                    0.0
                };
                (smooth(0.0, 0.25, x) * (1.0 - smooth(0.85, 1.0, x)) * (0.5 + 0.6 * x) + flare)
                    * there
                    * (0.55 + 0.6 * h(7))
            };
            // The train: each place keeps the light it got as the meteor passed, and cools.
            const PIECES: u32 = 28;
            let left = |a: f32, i: u32| {
                let since = age - a;
                if since < 0.0 {
                    return [0.0; 3];
                }
                let cool = (1.0 - since / after).max(0.0).powi(3);
                let beat = (phase * 9.0 + hash01(own, 40 + i) as f64 * 7.0).fract() as f32;
                let shimmer = 1.0 - self.twinkle.clamp(0.0, 1.0) * (0.5 + 0.5 * (beat * TAU).cos());
                scale(color, glow(a) * cool * shimmer * 0.75)
            };
            for i in 0..PIECES {
                let (a0, a1) = (
                    life * i as f32 / PIECES as f32,
                    life * (i + 1) as f32 / PIECES as f32,
                );
                if a0 > age || age - a1 > after {
                    continue;
                }
                let a1 = a1.min(age);
                f.streak(
                    own,
                    path(a0),
                    path(a1),
                    r * 1.1,
                    left(a0, i),
                    left(a1, i + 1),
                );
            }
            if age < life {
                let head = scale(mix(color, [1.0; 3], 0.6), glow(age) * 1.8);
                f.particle(own ^ 1, path, age, 0.0, 0, r * 1.5, head, head);
                // Light around it, so strips it passes between see it go by.
                let halo = glow(age) * self.flash.clamp(0.0, 1.0);
                f.glow(path(age), 0.17 + r * 2.0, scale(color, 0.6 * halo), false);
            }
        });
    }

    fn snow(&self, f: &mut Frame, view: &View, phase: [f64; 3], seed: u32) {
        let count = if view.flat { 12 } else { 260 };
        let r = self.radius();
        // Room outside the area, so flakes come and go out of sight.
        let edge = r * 3.0 + 0.05;
        let (long, wide) = (view.long + 2.0 * edge, view.wide + 2.0 * edge);
        for i in 0..count {
            let there = present(self.amount, i as i64);
            if there <= 0.0 {
                continue;
            }
            let own = mix_seed(seed, i + 1);
            let h = |salt| hash01(own, salt);
            // Near flakes are large, bright and quick; far ones small, dim and slow.
            let near = h(1) * h(1);
            let pace = 0.045 + 0.075 * near + 0.02 * h(2);
            let sunk = phase[0] * pace as f64 / long as f64 + h(3) as f64;
            // A new way down each time round.
            let round = mix_seed(own, sunk.floor() as i64 as u32);
            let along = sunk.rem_euclid(1.0) as f32;
            let start = hash01(round, 4) as f64;
            let blown = phase[1] * (0.6 + 0.8 * near) as f64 / wide as f64;
            let across = (start + blown).rem_euclid(1.0) as f32;
            let turn = |per: f64, at: f32| {
                ((phase[0] / per + at as f64).rem_euclid(1.0) as f32 * TAU).sin()
            };
            let sway =
                0.018 * turn(4.0 + 3.0 * h(5) as f64, h(6)) + 0.007 * turn(1.7 + h(7) as f64, h(8));
            // From the area's edge, in lengths of its longest side.
            let at = add(
                view.at(0.0, 0.0),
                view.way,
                along * long - edge + if view.flat { sway } else { 0.3 * sway },
            );
            let at = add(at, view.side, across * wide - edge + sway);
            // Now and then a flake catches the light.
            let glint = turn(2.0 + 3.0 * h(9) as f64, h(10)).max(0.0).powi(24);
            let light =
                there * (0.12 + 0.75 * near) + there * self.twinkle.clamp(0.0, 1.0) * glint * 0.8;
            let c = scale(self.pick(h(11)), light);
            f.streak(own, at, at, r * (0.75 + 0.9 * near), c, c);
        }
    }

    fn embers(&self, f: &mut Frame, view: &View, phase: f64, seed: u32) {
        let every = if view.flat { 0.5 } else { 0.03 };
        let r = self.radius();
        // The fire below: a few patches of light along the edge, breathing.
        let patches: u32 = if view.flat { 1 } else { 5 };
        let hot = crate::generators::palette(&self.palette, 0.3, false);
        for i in 0..patches {
            let h = |salt: u32| hash01(mix_seed(seed, i + 1), 300 + salt);
            let wave =
                |per: f64, at: f32| ((phase / per + at as f64).rem_euclid(1.0) as f32 * TAU).sin();
            let breath = 0.7
                + 0.18 * wave(2.3 + h(1) as f64, h(2))
                + 0.12 * wave(0.7 + 0.4 * h(3) as f64, h(4));
            let light = 0.6 * self.flash.clamp(0.0, 1.0) * self.amount.clamp(0.0, 1.0).sqrt();
            f.glow(
                view.at(0.0, (i as f32 + 0.5) / patches as f32),
                0.3 * view.long.max(0.5),
                scale(hot, light * breath),
                false,
            );
        }
        self.started(phase, seed, every, 5.5, |_, own, age, there| {
            let h = |salt| hash01(own, salt);
            // Most die young, a few get far.
            let life = 1.4 + 4.0 * h(1) * h(1);
            if age >= life {
                return;
            }
            let from = view.at(-0.03, h(2));
            let far = view.long
                * self.spread.clamp(0.0, 3.0)
                * (0.25 + 0.75 * (life - 1.4) / 4.0)
                * (0.8 + 0.4 * h(3));
            let (wide, blow) = (0.02 + 0.05 * h(4), self.wind.clamp(-1.0, 1.0) * 0.2);
            let path = |a: f32| {
                let x = a / life;
                // Fast out of the fire, slower as it cools, wandering more and more.
                let up = far * (1.6 * x - 0.6 * x * x);
                let curl = (a * (1.6 + 1.5 * h(5)) + h(6) * TAU).sin()
                    + 0.4 * (a * (4.0 + 3.0 * h(7)) + h(8) * TAU).sin();
                add(
                    add(from, view.way, up),
                    view.side,
                    curl * wide * x.sqrt() + blow * a * x.sqrt(),
                )
            };
            let x = age / life;
            let beat = phase * (7.0 + 5.0 * h(9)) as f64 + h(10) as f64;
            let (a, b) = (beat.floor() as i64 as u32, beat.fract() as f32);
            let shake = |n: u32| hash01(own, 200 + (n & 0xffff));
            let flicker = shake(a) + (shake(a.wrapping_add(1)) - shake(a)) * smooth(0.0, 1.0, b);
            let light = there
                * smooth(0.0, 0.05, x)
                * (1.0 - x).powf(1.3)
                * (0.5 + 0.9 * h(11))
                * (1.0 - self.twinkle.clamp(0.0, 1.0) * 0.85 * flicker);
            let c = scale(crate::generators::palette(&self.palette, x, false), light);
            let tail = 0.9 * self.trail.clamp(0.0, 1.0);
            f.particle(
                own,
                path,
                age,
                tail,
                3,
                r * (0.7 + 0.6 * h(12)),
                c,
                scale(c, 0.5),
            );
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EFFECTS: [Effect; 4] = [
        Effect::Fireworks,
        Effect::ShootingStars,
        Effect::Snow,
        Effect::Embers,
    ];

    fn px(x: f32, y: f32) -> PixelCtx {
        PixelCtx {
            x,
            y,
            sx: x,
            sy: y,
            u: x,
            aspect: 1.0,
            strip: 77,
            ..Default::default()
        }
    }

    fn sum(c: Rgb) -> f32 {
        c[0] + c[1] + c[2]
    }

    /// Mean light of a frame, over 30 x 30 places.
    fn light(g: &Particles, t: f64) -> f32 {
        (0..900)
            .map(|i| sum(g.sample(&px((i % 30) as f32 / 29.0, (i / 30) as f32 / 29.0), t)))
            .sum::<f32>()
            / 900.0
    }

    fn mean(g: &Particles, from: f64) -> f32 {
        (0..60)
            .map(|i| light(g, from + i as f64 * 0.37))
            .sum::<f32>()
            / 60.0
    }

    #[test]
    fn more_of_them_with_the_amount_and_none_at_zero() {
        for effect in EFFECTS {
            for space in [Space::Stage, Space::Strip] {
                let m = |amount| {
                    let g = Particles {
                        effect,
                        space,
                        amount,
                        ..Particles::default()
                    };
                    mean(&g, 100.0)
                };
                let (none, some, many) = (m(0.0), m(0.3), m(1.0));
                assert_eq!(none, 0.0, "{effect:?} {space:?}");
                assert!(
                    0.0 < some && some < many,
                    "{effect:?} {space:?}: {some} {many}"
                );
            }
        }
    }

    #[test]
    fn a_change_of_amount_never_makes_them_jump() {
        // A link to a signal moves the amount a little at a time: so must the light.
        for effect in EFFECTS {
            let at = |amount| {
                let g = Particles {
                    effect,
                    amount,
                    ..Particles::default()
                };
                light(&g, 200.0)
            };
            let top = at(1.0).max(0.01);
            for i in 0..200 {
                let (a, b) = (at(i as f32 / 200.0), at((i + 1) as f32 / 200.0));
                assert!((a - b).abs() < top * 0.25, "{effect:?} {i}: {a} {b}");
            }
        }
    }

    #[test]
    fn a_burst_opens_outward_and_stars_fall() {
        // One shell: find it just after the bang and follow where its light is.
        let g = Particles {
            amount: 0.02,
            burst: Burst::Peony,
            rockets: false,
            twinkle: 0.0,
            flash: 0.0,
            ..Particles::default()
        };
        let start = (0..200_000)
            .map(|i| i as f64 * 0.02)
            .find(|&t| light(&g, t) > 0.0)
            .unwrap();
        // Middle of the light and how far it reaches from there.
        let shape = |t: f64| {
            let all: Vec<_> = (0..3600)
                .map(|i| ((i % 60) as f32 / 59.0, (i / 60) as f32 / 59.0))
                .map(|(x, y)| (x, y, sum(g.sample(&px(x, y), t))))
                .collect();
            let n: f32 = all.iter().map(|p| p.2).sum();
            let (x, y) = (
                all.iter().map(|p| p.0 * p.2).sum::<f32>() / n,
                all.iter().map(|p| p.1 * p.2).sum::<f32>() / n,
            );
            let wide = all
                .iter()
                .map(|p| (p.0 - x).hypot(p.1 - y) * p.2)
                .sum::<f32>()
                / n;
            (y, wide)
        };
        let (early, open, late) = (shape(start + 0.05), shape(start + 0.5), shape(start + 1.3));
        assert!(open.1 > early.1 * 2.0, "{early:?} {open:?}");
        assert!(late.0 > open.0 + 0.02, "{open:?} {late:?}");
    }

    #[test]
    fn a_fast_spark_never_jumps_over_a_strip() {
        // Meteors go straight down past a level strip. The strip must see every one that lights
        // up above and below it, at 40 frames a second.
        let g = Particles {
            effect: Effect::ShootingStars,
            amount: 1.0,
            spread: 0.0,
            trail: 0.0,
            flash: 0.0,
            size: 0.01,
            ..Particles::default()
        };
        let mut seen = [[0.0f32; 200]; 3];
        for f in 0..80 {
            let t = 50.0 + f as f64 / 40.0;
            for (row, y) in [0.5, 0.53, 0.56].iter().enumerate() {
                for (i, v) in seen[row].iter_mut().enumerate() {
                    *v = v.max(sum(g.sample(&px(i as f32 / 199.0, *y), t)));
                }
            }
        }
        let mut passed = 0;
        for i in 0..200 {
            if seen[0][i] > 0.5 && seen[2][i] > 0.5 {
                passed += 1;
                assert!(seen[1][i] > 0.2, "{i}: {}", seen[1][i]);
            }
        }
        assert!(passed > 0);
    }

    #[test]
    fn the_same_show_whoever_asks_and_in_any_order() {
        // Layers, spaces and scenes take turns within a frame; the kept frames must not mix.
        let all: Vec<Particles> = (0..40)
            .map(|i| Particles {
                effect: EFFECTS[i % 4],
                seed: i as u32,
                amount: 0.8,
                ..Particles::default()
            })
            .collect();
        let p = px(0.4, 0.4);
        let alone: Vec<Rgb> = all.iter().map(|g| g.sample(&p, 33.0)).collect();
        for (g, c) in all.iter().zip(&alone).rev() {
            assert_eq!(g.sample(&p, 33.0), *c);
        }
        let other = std::thread::spawn({
            let g = all[4].clone();
            move || g.sample(&p, 33.0)
        });
        assert_eq!(other.join().unwrap(), alone[4]);
    }

    #[test]
    fn each_strip_has_its_own_show() {
        let g = Particles {
            space: Space::Strip,
            amount: 1.0,
            ..Particles::default()
        };
        let strip = |strip, x: f32| -> Vec<Rgb> {
            (0..100)
                .map(|i| {
                    let p = PixelCtx {
                        u: i as f32 / 99.0,
                        strip,
                        ..px(x, 0.5)
                    };
                    g.sample(&p, 12.0)
                })
                .collect()
        };
        assert_eq!(strip(5, 0.1), strip(5, 0.9));
        assert_ne!(strip(5, 0.1), strip(6, 0.1));
    }

    #[test]
    fn goes_on_smoothly_after_a_month_and_with_odd_values() {
        let month = 30.0 * 24.0 * 3600.0;
        for effect in EFFECTS {
            let g = Particles {
                effect,
                amount: 0.7,
                ..Particles::default()
            };
            let (now, later) = (mean(&g, 100.0), mean(&g, month));
            assert!((now - later).abs() < now * 0.6, "{effect:?}: {now} {later}");
            // A step of a frame moves it, and only a little.
            let step = |t: f64| (light(&g, t) - light(&g, t + 0.025)).abs();
            let moved: f32 = (0..40).map(|i| step(month + i as f64 * 0.025)).sum();
            assert!(moved > 0.0 && moved < 40.0 * later, "{effect:?}: {moved}");
            for (size, speed, spread) in [(0.0, -1.0, -5.0), (9.0, 50.0, 9.0)] {
                let odd = Particles {
                    size,
                    speed,
                    spread,
                    trail: 9.0,
                    gravity: -3.0,
                    wind: 7.0,
                    palette: vec![],
                    ..g.clone()
                };
                for aspect in [0.0, 0.01, 1.0, 80.0] {
                    let p = PixelCtx {
                        aspect,
                        ..px(1.4, -0.3)
                    };
                    let c = odd.sample(&p, 5.0);
                    assert!(c.iter().all(|v| v.is_finite()), "{effect:?} {c:?}");
                }
            }
        }
    }

    #[test]
    fn a_file_with_only_the_effect_loads() {
        let g: crate::generators::Generator =
            serde_json::from_str(r#"{"kind":"particles","effect":"embers"}"#).unwrap();
        let back = serde_json::to_string(&g).unwrap();
        assert!(back.contains(r#""effect":"embers""#) && !back.contains("motion"));
    }

    /// `cargo test --release -p helioma-engine -- --ignored particles_cost --nocapture`
    #[test]
    #[ignore]
    fn particles_cost() {
        for effect in EFFECTS {
            for space in [Space::Stage, Space::Strip] {
                let g = Particles {
                    effect,
                    space,
                    amount: 1.0,
                    ..Particles::default()
                };
                let mut worst = std::time::Duration::ZERO;
                for f in 0..200 {
                    let t = 100.0 + f as f64 / 40.0;
                    let start = std::time::Instant::now();
                    for i in 0..7200u32 {
                        let p = PixelCtx {
                            u: (i % 180) as f32 / 179.0,
                            strip: i / 180 + 5,
                            ..px((i % 120) as f32 / 120.0, (i / 120) as f32 / 60.0)
                        };
                        std::hint::black_box(g.sample(&p, t));
                    }
                    worst = worst.max(start.elapsed());
                }
                println!("7200 px, {effect:?} {space:?}: worst frame {worst:?}");
            }
        }
    }
}
