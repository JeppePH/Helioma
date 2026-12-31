//! Northern lights: curtains of light that hang, fold and wave, with rays running up through them.
//!
//! Built the way the real thing works (after Lawlor and Genetti, "Interactive Volume Rendering
//! Aurora on the GPU"): a curtain is a thin sheet standing on a line, its footprint. The footprint
//! wanders, waves and folds back over itself; the light at a point is how much of the sheet you
//! look through there, times how much a real aurora glows at that height. Folds seen edge-on
//! brighten by themselves, the lower edge is sharp and the top fades out.
//!
//! A fold can cross the same spot several times, so this can't be worked out pixel by pixel. The
//! first pixel of a frame draws all curtains into a small field (2-3 ms for three curtains), and
//! every pixel reads its colour from it. The field is kept per thread, holds nothing that lasts
//! from frame to frame, and is allocated once.

use crate::generators::{hash01, palette, Motion, Stop};
use crate::render::{PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::f32::consts::TAU;

/// Where the curtains are seen from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum View {
    /// Hanging across the area, rays standing up.
    #[default]
    Side,
    /// From right underneath: a corona, with the rays meeting at the centre.
    Overhead,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Aurora {
    /// Colours from the lower edge of a curtain (0) to the tips of its rays (1).
    pub palette: Vec<Stop>,
    /// The night sky behind.
    pub background: Rgb,
    /// 0: a calm, even arc ..1: a dancing storm of rays and folds.
    pub activity: f32,
    /// How far the aurora calms down between outbreaks, 0 (always at `activity`) ..1.
    pub storms: f32,
    /// Minutes from one outbreak to the next.
    pub cycle: f32,
    /// How many curtains, 1..6. Parts of one fade in.
    pub curtains: f32,
    /// How tall they are, as a share of the area.
    pub height: f32,
    /// How deeply they fold, 0 (straight) ..1.
    pub folds: f32,
    /// How clearly the rays stand out, 0 (smooth) ..1.
    pub rays: f32,
    /// Faint light in the sky around the curtains, 0..1.
    pub glow: f32,
    /// Size of folds and rays; 1 is natural for a room.
    pub size: f32,
    /// 1 is natural, 0 stands still.
    pub speed: f32,
    /// Seen from the side: the way the rays point, degrees (270 = up on the map).
    pub angle: f32,
    pub view: View,
    /// Overhead: where the rays meet, 0..1 across the area.
    pub center: [f32; 2],
    /// Another number gives another aurora.
    pub seed: u32,
    #[serde(skip)]
    pub motion: Motion,
}

/// Oxygen green over a pink nitrogen edge, up through blue-green and violet to red.
fn natural() -> Vec<Stop> {
    [
        (0.0, [1.0, 0.06, 0.42]),
        (0.09, [0.16, 1.0, 0.10]),
        (0.32, [0.0, 0.95, 0.38]),
        (0.52, [0.05, 0.45, 0.90]),
        (0.72, [0.50, 0.08, 1.0]),
        (1.0, [1.0, 0.02, 0.35]),
    ]
    .into_iter()
    .map(|(pos, color)| Stop {
        pos,
        color,
        ..Stop::default()
    })
    .collect()
}

impl Default for Aurora {
    fn default() -> Self {
        Self {
            palette: natural(),
            background: [0.0, 0.002, 0.012],
            activity: 0.6,
            storms: 0.0,
            cycle: 8.0,
            curtains: 3.0,
            height: 0.55,
            folds: 0.6,
            rays: 0.7,
            glow: 0.3,
            size: 1.0,
            speed: 1.0,
            angle: 270.0,
            view: View::Side,
            center: [0.5, 0.5],
            seed: 0,
            motion: Motion::default(),
        }
    }
}

/// The field: columns along the curtains, rows up along the rays.
const COLS: usize = 320;
const ROWS: usize = 160;
/// Pieces a curtain's footprint is cut into.
const PIECES: usize = 400;
/// Steps in the table of light by height, which reaches from `LOW` to `HIGH` curtain heights.
const STEPS: usize = 256;
const LOW: f32 = -0.12;
const HIGH: f32 = 1.25;
/// How many looks the lower edge has, from plain to its own colour, and how high it reaches.
const EDGES: usize = 24;
const EDGE: f32 = 0.09;
const MAX_CURTAINS: usize = 6;

/// A field cell: red, green, blue and a spare that keeps the row loop on whole vectors.
type Cell = [f32; 4];

type Tables = [[Cell; STEPS]; EDGES];

/// One drawn moment of one aurora.
struct Field {
    of: Option<(Aurora, f32)>,
    t: f64,
    used: u64,
    cells: Vec<Cell>,
}

/// Fields kept per thread: enough for a fade between two scenes in a few spaces at once.
const KEPT: usize = 6;

struct Fields {
    clock: u64,
    kept: Vec<Field>,
    /// Where a field is drawn before it is softened.
    raw: Vec<Cell>,
}

thread_local! {
    static FIELDS: RefCell<Fields> = const {
        RefCell::new(Fields { clock: 0, kept: Vec::new(), raw: Vec::new() })
    };
}

fn smooth(a: f32, b: f32, x: f32) -> f32 {
    let k = ((x - a) / (b - a)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

fn mix(a: f32, b: f32, k: f32) -> f32 {
    a + (b - a) * k
}

/// Smooth noise in -1..1 over a place `x` and a time `t`. With `period` > 0 the place wraps.
fn noise(x: f64, t: f64, period: i64, salt: u32) -> f32 {
    let (xf, tf) = (x.floor(), t.floor());
    let (fx, ft) = ((x - xf) as f32, (t - tf) as f32);
    let (xi, ti) = (xf as i64, tf as i64);
    let ease = |k: f32| k * k * k * (k * (k * 6.0 - 15.0) + 10.0);
    let g = |dx: i64, dt: i64| {
        let mut c = xi + dx;
        if period > 0 {
            c = c.rem_euclid(period);
        }
        let h = (c as u32).wrapping_mul(73_856_093) ^ ((ti + dt) as u32).wrapping_mul(19_349_663);
        // A slope in x and one in t, each -1..1.
        let a = hash01(h, salt) * 2.0 - 1.0;
        let b = hash01(h, salt ^ 0x55) * 2.0 - 1.0;
        a * (fx - dx as f32) + b * (ft - dt as f32)
    };
    let (u, v) = (ease(fx), ease(ft));
    let n = mix(mix(g(0, 0), g(1, 0), u), mix(g(0, 1), g(1, 1), u), v);
    (n * 2.0).clamp(-1.0, 1.0)
}

/// The area of a tent one column to each side and 1 high, up to `x`. Sharing light out between
/// columns by it is smooth: a fold's bright edge slides from one to the next without a jump, and
/// an even curtain stays perfectly even.
fn under_tent(x: f32) -> f32 {
    let x = x.clamp(-1.0, 1.0);
    0.5 + x - 0.5 * x * x.abs()
}

/// How much an aurora glows at `v` curtain heights above its lower edge (peak 1). The electrons
/// stop within a few kilometres at the bottom, so that edge is sharp; above it the light follows
/// the thinning air.
fn glow_at(v: f32) -> f32 {
    let r = (-(v - 0.05) * 2.9).exp();
    let deep = ((r - 1.0).max(0.0) * 4.2).powi(2);
    let light = r.min(1.0) * (-deep).exp();
    light * (1.0 - smooth(0.7, HIGH, v))
}

/// Where a pixel is: along the curtains and up along the rays, both in the area's longest side.
struct Frame {
    half_x: f32,
    low: f32,
    high: f32,
    /// Distance after which a curtain closes on itself (overhead), in noise steps. 0: open.
    period: i64,
}

impl Aurora {
    pub fn rates(&self) -> [f32; 3] {
        // The aurora's own clock in seconds, and the outbreaks in cycles.
        [self.speed.max(0.0), 1.0 / (self.cycle.max(0.1) * 60.0), 0.0]
    }

    /// How active it is now, 0..1, with the outbreaks: it builds up slowly, breaks out within
    /// seconds and calms down again, as real substorms do.
    pub fn level(&self, t: f64) -> f32 {
        // A new layer starts a little before an outbreak, so there is soon something to see.
        let clock = self.motion.phase(self.rates(), t)[1] + 0.35;
        let turn = clock.floor();
        let x = (clock - turn) as f32;
        let burst = if x < 0.55 {
            0.35 * smooth(0.0, 0.55, x)
        } else {
            mix(0.35, 1.0, smooth(0.55, 0.62, x)) * (1.0 - smooth(0.68, 1.0, x))
        };
        let strength = 0.75 + 0.25 * hash01(turn as i64 as u32, self.seed ^ 91);
        let calm = self.storms.clamp(0.0, 1.0);
        self.activity.clamp(0.0, 1.0) * (1.0 - calm * (1.0 - burst * strength))
    }

    fn frame(&self, aspect: f32) -> Frame {
        let (hw, hh) = if aspect >= 1.0 {
            (0.5, 0.5 / aspect)
        } else {
            (0.5 * aspect, 0.5)
        };
        match self.view {
            View::Side => {
                let (s, c) = self.angle.to_radians().sin_cos();
                let up = (c * hw).abs() + (s * hh).abs();
                Frame {
                    half_x: ((s * hw).abs() + (c * hh).abs()).max(0.01),
                    low: -up.max(0.01),
                    high: up.max(0.01),
                    period: 0,
                }
            }
            View::Overhead => {
                // Rays point at the centre: the lower edges are out by the walls.
                let far = |c: f32, h: f32| ((c - 0.5).abs() * 2.0 + 1.0) * h;
                let r = far(self.center[0], hw).hypot(far(self.center[1], hh));
                // Whole folds round the circle, about as wide as from the side.
                let around = (2.0 / self.size.clamp(0.2, 5.0)).round().max(1.0);
                Frame {
                    half_x: around * 0.5,
                    low: -r,
                    high: 0.0,
                    period: around as i64,
                }
            }
        }
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let aspect = if p.aspect > 0.0 { p.aspect } else { 1.0 };
        let f = self.frame(aspect);
        let (w, h) = if aspect >= 1.0 {
            (1.0, 1.0 / aspect)
        } else {
            (aspect, 1.0)
        };
        let (x, up, wraps) = match self.view {
            View::Side => {
                let (s, c) = self.angle.to_radians().sin_cos();
                let (dx, dy) = ((p.x - 0.5) * w, (p.y - 0.5) * h);
                (dy * c - dx * s, dx * c + dy * s, false)
            }
            View::Overhead => {
                let (dx, dy) = ((p.x - self.center[0]) * w, (p.y - self.center[1]) * h);
                (dy.atan2(dx) / TAU * 2.0 * f.half_x, -dx.hypot(dy), true)
            }
        };
        let col = (x / f.half_x * 0.5 + 0.5) * COLS as f32 - 0.5;
        let row = (up - f.low) / (f.high - f.low) * ROWS as f32 - 0.5;
        let c = self.with_field(aspect, t, |cells| {
            let (c0, r0) = (col.floor(), row.floor());
            let (kc, kr) = (col - c0, row - r0);
            let at = |dc: i64, dr: i64| {
                let c = c0 as i64 + dc;
                let c = if wraps {
                    c.rem_euclid(COLS as i64)
                } else {
                    c.clamp(0, COLS as i64 - 1)
                };
                let r = (r0 as i64 + dr).clamp(0, ROWS as i64 - 1);
                &cells[c as usize * ROWS + r as usize]
            };
            let (a, b, c, d) = (at(0, 0), at(1, 0), at(0, 1), at(1, 1));
            std::array::from_fn(|i| mix(mix(a[i], b[i], kc), mix(c[i], d[i], kc), kr))
        });
        std::array::from_fn(|i| self.background[i] + c[i] * (1.0 - self.background[i]))
    }

    /// The field at `t`, drawn if this thread hasn't yet.
    fn with_field(&self, aspect: f32, t: f64, read: impl FnOnce(&[Cell]) -> Rgb) -> Rgb {
        FIELDS.with_borrow_mut(
            |Fields {
                 clock,
                 kept: fields,
                 raw,
             }| {
                *clock += 1;
                let is = |f: &Field| {
                    f.t == t
                        && f.of
                            .as_ref()
                            .is_some_and(|(a, asp)| *asp == aspect && a == self)
                };
                let i = match fields.iter().position(is) {
                    Some(i) => i,
                    None => {
                        // The one unused for longest makes way.
                        let i = if fields.len() < KEPT && fields.iter().all(|f| f.t == t) {
                            fields.push(Field {
                                of: None,
                                t,
                                used: 0,
                                cells: vec![[0.0; 4]; COLS * ROWS],
                            });
                            fields.len() - 1
                        } else {
                            (0..fields.len()).min_by_key(|&i| fields[i].used).unwrap()
                        };
                        let f = &mut fields[i];
                        self.draw(aspect, t, raw, &mut f.cells);
                        f.t = t;
                        if !f.of.as_ref().is_some_and(|(a, _)| a == self) {
                            f.of = Some((self.clone(), aspect));
                        } else if let Some((_, asp)) = &mut f.of {
                            *asp = aspect;
                        }
                        i
                    }
                };
                fields[i].used = *clock;
                read(&fields[i].cells)
            },
        )
    }

    /// Draws every curtain at `t` into `cells` (column by column, each from the bottom up).
    fn draw(&self, aspect: f32, t: f64, raw: &mut Vec<Cell>, cells: &mut [Cell]) {
        raw.resize(COLS * ROWS, [0.0; 4]);
        raw.fill([0.0; 4]);
        let f = self.frame(aspect);
        let level = self.level(t);
        let clock = self.motion.phase(self.rates(), t)[0];

        // Light by height above the lower edge. The colour at the very edge only shows where a
        // curtain is bright: the later the table, the more of it.
        let tables: Tables = std::array::from_fn(|e| {
            let edge = EDGE * (1.0 - e as f32 / (EDGES - 1) as f32);
            std::array::from_fn(|i| {
                let v = LOW + (HIGH - LOW) * (i as f32 + 0.5) / STEPS as f32;
                let c = palette(&self.palette, v.clamp(edge, 1.0), false);
                let g = glow_at(v);
                [c[0] * g, c[1] * g, c[2] * g, 0.0]
            })
        });
        // The sky's glow has the colour of the curtains' body, and no edge.
        let body = palette(&self.palette, 0.25, false);

        let n = self.curtains.clamp(1.0, MAX_CURTAINS as f32);
        for i in 0..(n.ceil() as usize) {
            let there = (n - i as f32).min(1.0);
            self.curtain(i, n, there, level, clock, &f, &tables, body, raw);
        }
        // Overhead all rays meet at the centre, too narrow there to tell apart: they melt together.
        if f.period > 0 {
            for r in 0..ROWS {
                let near = 1.0 - smooth(0.02, 0.4, 1.0 - r as f32 / ROWS as f32);
                if near > 0.0 {
                    let mean: Cell = std::array::from_fn(|q| {
                        raw.iter().skip(r).step_by(ROWS).map(|c| c[q]).sum::<f32>() / COLS as f32
                    });
                    for c in raw.iter_mut().skip(r).step_by(ROWS) {
                        *c = std::array::from_fn(|q| mix(c[q], mean[q], near));
                    }
                }
            }
        }
        // A sheet has some thickness: soften across the rays, so none is thinner than a few LEDs.
        // And where much light adds up it levels off, keeping its colour.
        let column = |c: i64| {
            let c = if f.period > 0 {
                c.rem_euclid(COLS as i64)
            } else {
                c.clamp(0, COLS as i64 - 1)
            };
            &raw[c as usize * ROWS..][..ROWS]
        };
        for (c, out) in cells.as_chunks_mut::<ROWS>().0.iter_mut().enumerate() {
            let c = c as i64;
            let (a, b, m, d, e) = (
                column(c - 2),
                column(c - 1),
                column(c),
                column(c + 1),
                column(c + 2),
            );
            for r in 0..ROWS {
                let v: Cell = std::array::from_fn(|q| {
                    (a[r][q] + e[r][q] + 2.0 * (b[r][q] + d[r][q]) + 3.0 * m[r][q]) / 9.0
                });
                let m = v[0].max(v[1]).max(v[2]);
                let k = 1.0 / (1.0 + m * m).sqrt();
                out[r] = v.map(|v| v * k);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn curtain(
        &self,
        i: usize,
        n: f32,
        there: f32,
        level: f32,
        clock: f64,
        f: &Frame,
        tables: &Tables,
        body: Rgb,
        cells: &mut [Cell],
    ) {
        let salt = |k: u32| self.seed.wrapping_mul(7919) ^ (i as u32 * 131 + k * 17 + 1);
        let size = self.size.clamp(0.2, 5.0);
        // Along the curtain in "folds": one is about half the room at size 1.
        let per = if f.period > 0 { 1.0 } else { 1.0 / size };
        let around = |k: i64| f.period * k;
        let range = f.high - f.low;
        let rows = ROWS as f32 / range;
        let height = (self.height.clamp(0.05, 2.0) * range).max(0.01);
        let folds = self.folds.clamp(0.0, 1.0);
        let rays = self.rays.clamp(0.0, 1.0);

        // Its place: the curtains share the area, each wandering slowly.
        let step = range / n;
        let wander = noise(clock * 0.011, 0.5, 0, salt(1));
        let base = if f.period > 0 {
            // Seen from underneath the curtains stand round you, well away from the centre.
            range * (0.05 + 0.4 * (i as f32 + 0.5) / n + 0.08 * wander) + f.low
        } else {
            f.low + step * (i as f32 + 0.5 + 0.45 * wander) - 0.32 * height
        };
        // Curtains come and go one by one; a second one is always up while the first is down.
        let breath = 0.72 + 0.28 * (clock * 0.045 + i as f64 * 2.4).sin() as f32;
        let power = there * breath * mix(1.15, 1.7, level);

        // Fold sizes, in lengths of the area.
        let wave = 0.19 * size * folds * mix(0.4, 1.0, level);
        let curl = 0.07 * size * folds * smooth(0.15, 0.9, level);
        let spin = if i.is_multiple_of(2) { 1.0 } else { -1.0 };
        let sway = 0.75 * step.min(height) * folds.max(0.15);
        let slope = 0.6 * step.min(height) * noise(clock * 0.009, 0.5, 0, salt(10)) * folds;

        // One piece of the footprint: across, up, light and how tall its rays are.
        let at = |k: usize| {
            let margin = if f.period > 0 { 0.0 } else { 0.25 * size };
            let s = (k as f32 / PIECES as f32 * 2.0 - 1.0) * (f.half_x + margin);
            let u = (s * per) as f64;
            // Slow bends of the whole curtain, then waves that run along it, then curls on them.
            let bend = noise(u * 1.0 + 0.37 * i as f64, clock * 0.03, around(1), salt(2));
            let warp = noise(u * 2.0, clock * 0.05, around(2), salt(3));
            let a =
                (u * 2.0 - clock * 0.045 * spin as f64).rem_euclid(1.0) as f32 * TAU + warp * 4.0;
            let where_curls = smooth(
                -0.25,
                0.45,
                noise(u * 1.0, clock * 0.07, around(1), salt(4)),
            );
            let b =
                (u * 5.0 + clock * 0.16 * spin as f64).rem_euclid(1.0) as f32 * TAU + warp * 5.0;
            let (asin, acos) = a.sin_cos();
            let (bsin, bcos) = b.sin_cos();
            let c = curl * where_curls;
            let across = s + wave * 0.9 * acos + c * bcos * spin;
            let tilt = if f.period > 0 {
                0.0
            } else {
                slope * s / f.half_x
            };
            // Turned half against each other, so a fold runs down in an S rather than as a loop.
            let fall = 0.45 * asin + 0.75 * acos * spin;
            let up = base + tilt + sway * bend + wave * 0.6 * fall + c * 0.7 * bsin;

            // Light running along the curtain: broad patches, and surges when it is active.
            let patch = noise(u * 1.5 - clock * 0.03, clock * 0.05, 0, salt(5));
            let patch = if f.period > 0 {
                noise(u * 2.0, clock * 0.05, around(2), salt(5))
            } else {
                patch
            };
            let surge = noise(u * 2.0, clock * 0.35, around(2), salt(6));
            let lit = 0.6 + 0.75 * patch + level * 1.1 * surge.max(0.0);

            // Rays: bundles, and fine ones in them that flicker when it is active.
            let bundle = noise(u * 9.0, clock * 0.13, around(9), salt(7));
            let fine = noise(u * 26.0, clock * 0.4, around(26), salt(8));
            let quick = noise(u * 17.0, clock * 1.1, around(17), salt(9));
            let ray = 0.5 + 0.55 * bundle + 0.45 * fine + 0.35 * level * quick;
            let ray = smooth(0.0, 1.0, ray);
            let clear = rays * mix(0.35, 1.0, level);
            let light = lit.max(0.08) * mix(1.0, 0.06 + 2.2 * ray * ray, clear);
            let tall = mix(1.0, 0.5 + 0.95 * ray, clear) * mix(0.8, 1.05, level);
            (
                across,
                up,
                light,
                height * tall,
                lit.max(0.08),
                level * light,
            )
        };

        let per_col = 2.0 * f.half_x / COLS as f32;
        let ds = 2.0 * (f.half_x + if f.period > 0 { 0.0 } else { 0.25 * size }) / PIECES as f32;
        let glow = self.glow.clamp(0.0, 1.0) * 0.10;
        // Per column: how much haze, and that times how high it hangs.
        let mut hazes = [(0.0f32, 0.0f32); COLS];
        // The light of one piece, row by row.
        let mut light_up = [[0.0f32; 4]; ROWS];
        let mut from = at(0);
        for k in 0..PIECES {
            let to = at(k + 1);
            // Spread the piece's light over the columns it covers: the less room it takes across
            // (the sheet seen edge-on), the brighter they get.
            let (a, b) = (from.0.min(to.0), from.0.max(to.0));
            let (ca, cb) = ((a + f.half_x) / per_col, (b + f.half_x) / per_col);
            let cb = cb.max(ca + 0.01);
            let whole = ds / per_col * power / (cb - ca);
            let up = (from.1 + to.1) * 0.5;
            let tall = (from.3 + to.3) * 0.5;
            let light = (from.2 + to.2) * 0.5 * whole;
            let haze = (from.4 + to.4) * 0.5 * whole * glow;
            let hot = smooth(0.3, 1.6, (from.5 + to.5) * 0.5) * (EDGES - 1) as f32;
            let table = &tables[(hot + 0.5) as usize];
            let v_step = 1.0 / (rows * tall);
            let first = (up - f.low + LOW * tall) * rows - 0.5;
            let last = (up - f.low + HIGH * tall) * rows - 0.5;
            let r0 = first.ceil().max(0.0) as usize;
            let r1 = (last.floor().max(-1.0) + 1.0).min(ROWS as f32) as usize;
            let v0 = ((r0 as f32 + 0.5) / rows + f.low - up) / tall;
            // Steps in the table as whole numbers of 1/65536, which is quicker than f32 per row.
            let scale = STEPS as f32 / (HIGH - LOW) * 65536.0;
            let e0 = ((v0 - LOW) * scale) as u32;
            let e_step = (v_step * scale) as u32;
            for (j, g) in light_up[..r1.saturating_sub(r0)].iter_mut().enumerate() {
                *g = table[(((e0 + j as u32 * e_step) >> 16) as usize).min(STEPS - 1)];
            }
            for c in ((ca - 0.5).floor() as i64)..((cb + 0.5).ceil() as i64) {
                let middle = c as f32 + 0.5;
                let share = under_tent(cb - middle) - under_tent(ca - middle);
                let c = if f.period > 0 {
                    c.rem_euclid(COLS as i64)
                } else if (0..COLS as i64).contains(&c) {
                    c
                } else {
                    continue;
                };
                let column = &mut cells[c as usize * ROWS..][..ROWS];
                let l = light * share;
                for (cell, g) in column[r0..r1.max(r0)].iter_mut().zip(&light_up) {
                    for q in 0..4 {
                        cell[q] += g[q] * l;
                    }
                }
                hazes[c as usize].0 += haze * share;
                hazes[c as usize].1 += haze * share * up;
            }
            from = to;
        }
        // Haze knows no rays or folds: even it out along the curtain, there and back.
        for _ in 0..2 {
            let mut run = hazes[COLS / 2];
            for h in hazes.iter_mut() {
                run.0 += (h.0 - run.0) * 0.08;
                run.1 += (h.1 - run.1) * 0.08;
                *h = run;
            }
            hazes.reverse();
        }
        for ((h, sum), column) in hazes.iter().zip(cells.as_chunks_mut::<ROWS>().0) {
            if *h <= 0.0 {
                continue;
            }
            let mid = (sum / h - f.low + 0.35 * height) * rows - 0.5;
            let width = 1.0 / (0.75 * height * rows);
            for (r, cell) in column.iter_mut().enumerate() {
                let d = (r as f32 - mid) * width;
                let g = h / (1.0 + d * d * (2.0 + d * d));
                for q in 0..3 {
                    cell[q] += body[q] * g;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generators::Generator;

    const W: usize = 60;

    fn frame(g: &Aurora, t: f64) -> Vec<Rgb> {
        (0..W * W)
            .map(|i| {
                let (x, y) = ((i % W) as f32 + 0.5, (i / W) as f32 + 0.5);
                let p = PixelCtx {
                    x: x / W as f32,
                    y: y / W as f32,
                    aspect: 1.5,
                    ..Default::default()
                };
                g.sample(&p, t)
            })
            .collect()
    }

    fn change(a: &[Rgb], b: &[Rgb]) -> (f32, f32) {
        let d = |(a, b): (&Rgb, &Rgb)| (0..3).map(|q| (a[q] - b[q]).abs()).fold(0.0, f32::max);
        let all: Vec<f32> = a.iter().zip(b).map(d).collect();
        (
            all.iter().sum::<f32>() / all.len() as f32,
            all.iter().copied().fold(0.0, f32::max),
        )
    }

    /// The mean change over a second, at ten moments from `from` on.
    fn pace(g: &Aurora, from: f64) -> f32 {
        let at = |i: i32| from + i as f64 * 17.0;
        let one = |i| change(&frame(g, at(i)), &frame(g, at(i) + 1.0)).0;
        (0..10).map(one).sum::<f32>() / 10.0
    }

    #[test]
    fn a_storm_dances_and_a_calm_arc_hardly_moves() {
        let calm = Aurora {
            activity: 0.0,
            ..Aurora::default()
        };
        let storm = Aurora {
            activity: 1.0,
            ..Aurora::default()
        };
        assert!(pace(&storm, 0.0) > 3.0 * pace(&calm, 0.0));
        let still = Aurora {
            speed: 0.0,
            ..storm
        };
        assert_eq!(pace(&still, 5.0), 0.0);
    }

    #[test]
    fn always_something_to_see_and_never_a_broken_colour() {
        for view in [View::Side, View::Overhead] {
            for activity in [0.0, 1.0] {
                let g = Aurora {
                    view,
                    activity,
                    ..Aurora::default()
                };
                for i in 0..15 {
                    let f = frame(&g, i as f64 * 31.0);
                    assert!(f.iter().flatten().all(|v| (0.0..=1.0).contains(v)));
                    let peak = f.iter().flatten().copied().fold(0.0, f32::max);
                    assert!(peak > 0.4, "{view:?} {activity} at {i}: {peak}");
                }
            }
        }
        // Odd values from a signal or a file.
        let odd = Aurora {
            size: 0.0,
            height: 0.0,
            cycle: 0.0,
            curtains: 99.0,
            speed: -1.0,
            palette: vec![],
            ..Aurora::default()
        };
        assert!(frame(&odd, 3.0).iter().flatten().all(|v| v.is_finite()));
    }

    #[test]
    fn no_jumps_from_frame_to_frame() {
        let g = Aurora {
            activity: 0.2,
            ..Aurora::default()
        };
        for i in 0..30 {
            let t = i as f64 * 13.7;
            let (_, most) = change(&frame(&g, t), &frame(&g, t + 0.025));
            assert!(most < 0.12, "{most} at {t}");
        }
    }

    #[test]
    fn the_lower_edge_is_sharp_and_the_top_fades() {
        // One straight, smooth curtain: up a column the light rises quickly and falls slowly.
        let g = Aurora {
            curtains: 1.0,
            folds: 0.0,
            rays: 0.0,
            glow: 0.0,
            activity: 0.0,
            background: [0.0; 3],
            ..Aurora::default()
        };
        let at = |y: f32| {
            let p = PixelCtx {
                x: 0.5,
                y,
                aspect: 1.0,
                ..Default::default()
            };
            g.sample(&p, 10.0)[1]
        };
        let up: Vec<f32> = (0..400).map(|i| at(1.0 - i as f32 / 400.0)).collect();
        let top = (0..400).max_by(|&a, &b| up[a].total_cmp(&up[b])).unwrap();
        let half = |v: &&f32| **v > up[top] * 0.5;
        let below = up[..top].iter().rev().take_while(half).count();
        let above = up[top..].iter().take_while(half).count();
        assert!(above > 4 * below.max(1), "{below} below, {above} above");
    }

    #[test]
    fn overhead_closes_on_itself() {
        // Just above and below the line where the angle wraps round.
        let g = Aurora {
            view: View::Overhead,
            ..Aurora::default()
        };
        for i in 0..20 {
            let at = |y| {
                let p = PixelCtx {
                    x: 0.02 * i as f32,
                    y,
                    aspect: 1.0,
                    ..Default::default()
                };
                g.sample(&p, 40.0)
            };
            let (a, b) = (at(0.4999), at(0.5001));
            assert!((0..3).all(|q| (a[q] - b[q]).abs() < 0.02), "{a:?} {b:?}");
        }
    }

    #[test]
    fn outbreaks_come_and_go() {
        let g = Aurora {
            activity: 1.0,
            storms: 1.0,
            cycle: 2.0,
            ..Aurora::default()
        };
        let levels: Vec<f32> = (0..120).map(|s| g.level(s as f64)).collect();
        assert!(levels.iter().copied().fold(1.0, f32::min) < 0.02);
        assert!(levels.iter().copied().fold(0.0, f32::max) > 0.7);
        // Steady without them.
        assert_eq!(Aurora::default().level(33.0), 0.6);
    }

    #[test]
    fn moves_the_same_after_two_months() {
        let g = Aurora::default();
        let (now, later) = (pace(&g, 0.0), pace(&g, 60.0 * 24.0 * 3600.0));
        assert!((now - later).abs() < now * 0.5, "{now} {later}");
    }

    #[test]
    fn scenes_drawn_in_turn_keep_their_own_picture() {
        // Two auroras pixel by pixel, as in a fade between scenes, give what each gives alone.
        let (a, b) = (
            Aurora::default(),
            Aurora {
                seed: 5,
                ..Aurora::default()
            },
        );
        let (fa, fb) = (frame(&a, 9.0), frame(&b, 9.0));
        assert_ne!(fa, fb);
        let p = PixelCtx {
            x: 0.5 / W as f32,
            y: 0.5 / W as f32,
            aspect: 1.5,
            ..Default::default()
        };
        for _ in 0..3 {
            assert_eq!(a.sample(&p, 9.0), fa[0]);
            assert_eq!(b.sample(&p, 9.0), fb[0]);
        }
    }

    #[test]
    fn loads_with_defaults_and_the_noise_aurora_stays_noise() {
        let g: Generator = serde_json::from_str(r#"{"kind":"aurora","activity":0.2}"#).unwrap();
        let want = Aurora {
            activity: 0.2,
            ..Aurora::default()
        };
        assert_eq!(g, Generator::Aurora(want));
        let again = serde_json::from_str(&serde_json::to_string(&g).unwrap()).unwrap();
        assert_eq!(g, again);
        let old = r#"{"kind":"noise","style":"ridged","scale":2,"stretch":3,"evolve":0.08}"#;
        assert!(matches!(serde_json::from_str(old), Ok(Generator::Noise(_))));
    }
}
