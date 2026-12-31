//! Lightning: a branching channel creeps across the room, strikes, flickers and glows out, and
//! lights the sky around it. Some strikes stay inside the clouds and only light the sky.
//!
//! A strike follows from its number and the settings alone (no state), so the lights, the map and
//! the previews agree. Its shape is a list of line pieces, too slow to work out for every pixel, so
//! each thread keeps the last few shapes (see [`with_bolt`]).
//!
//! **Flashing is limited on purpose.** Real strikes flicker at 10-25 flashes a second, the range
//! that can set off seizures, and here it would fill a room. WCAG 2.3.1 and ITU-R BT.1702 allow at
//! most three flashes in any second. So a strike has at most [`STROKES`] strokes, and strikes keep
//! to slots that leave more than a second between the last stroke of one and the first of the next.
//! The times depend on nothing but the slot, so several lightning layers flash together instead of
//! filling each other's gaps. No setting lifts the limit; the tests count the flashes.

use crate::generators::{hash01, value_noise, Space};
use crate::render::{PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::f32::consts::TAU;

/// Seconds per slot; each holds one strike or none.
const SLOT: f64 = 2.5;
/// Most strikes per minute (every slot taken).
pub const MAX_RATE: f32 = 24.0;
/// The first stroke comes this long after the slot starts (room for the leader) ..
const LEAD: f32 = 1.0;
/// .. plus up to this much. LEAD and JITTER keep strikes over a second apart, see the top.
const JITTER: f32 = 0.9;
/// Most strokes in a strike: the first flash and two flickers.
const STROKES: usize = 3;
/// Longest afterglow, seconds.
const MAX_AFTERGLOW: f32 = 4.0;
/// Light of the channel while it grows, before the strike.
const LEADER: f32 = 0.2;
/// How far the halo reaches, in half widths of the channel.
const HALO: f32 = 7.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Lightning {
    /// The channel.
    pub color: Rgb,
    /// The sky lit around it, the halo and the afterglow.
    pub sky: Rgb,
    /// Strikes per minute on average, 0..[`MAX_RATE`]. They come at random moments.
    pub rate: f32,
    /// How far the storm eases off before it builds up again, 0..1. Same clock as the showers in
    /// [`crate::rain::Rain`], so the two layers stay in step.
    pub showers: f32,
    /// Minutes from one storm to the next.
    pub cycle: f32,
    /// Share of the strikes that show a bolt, 0..1; the others only light the sky.
    pub bolts: f32,
    /// How strongly the sky lights up, 0 (only the bolt) ..1.
    pub glow: f32,
    /// How strongly the strike flickers after its first flash, 0..1.
    pub flicker: f32,
    /// Seconds until a strike has glowed out.
    pub afterglow: f32,
    /// Seconds the channel takes to grow before it strikes, 0..1.
    pub leader: f32,
    /// Channel width as a fraction of the area's longest side. From strip to strip: how far from
    /// the channel strips are struck, in the same proportion.
    pub size: f32,
    /// Across the area: how many and how long the side branches are, 0..1. From strip to
    /// strip: how many of the strips near the channel it takes.
    pub branches: f32,
    /// How crooked the channel is, 0..1.
    pub jagged: f32,
    /// The way strikes run, degrees (90 = down, 0 = to the right).
    pub angle: f32,
    /// How far strikes stray from `angle`, 0 (never) ..1 (any direction).
    pub spread: f32,
    /// From strip to strip (the default): the strips near the channel light up whole, so they are
    /// the bolt. Or across the area as a drawn channel, which strips far apart only show in dots.
    pub space: Space,
}

impl Default for Lightning {
    fn default() -> Self {
        Self {
            color: [0.9, 0.95, 1.0],
            sky: [0.3, 0.36, 1.0],
            rate: 6.0,
            showers: 0.0,
            cycle: 5.0,
            bolts: 0.7,
            glow: 0.4,
            flicker: 0.7,
            afterglow: 1.2,
            leader: 0.35,
            size: 0.045,
            branches: 0.6,
            jagged: 0.5,
            angle: 90.0,
            spread: 1.0,
            space: Space::Strip,
        }
    }
}

/// When a strike's strokes come, and how strong each is.
struct Strike {
    slot: u32,
    /// Seconds since the first stroke (negative: the channel is still growing).
    age: f32,
    /// Seconds from the first stroke to each.
    at: [f32; STROKES],
    /// Strength of each.
    power: [f32; STROKES],
    bolt: bool,
}

/// A stroke `t` seconds after it began: up within a frame, then gone in about `fall` seconds × 3.
fn pulse(t: f32, fall: f32) -> f32 {
    if t <= 0.0 {
        0.0
    } else {
        (t / 0.025).min(1.0) * (-(t - 0.025).max(0.0) / fall).exp()
    }
}

/// 1 when a chance `h` falls within `share`; the last bit fades, so a share that follows a
/// signal never makes a strike pop in or out half way.
fn chance(share: f32, h: f32) -> f32 {
    if share <= 0.0 {
        return 0.0;
    }
    ((share - h) / (share * 0.03)).clamp(0.0, 1.0)
}

impl Lightning {
    /// How strong the storm is at `t`, 0..1.
    fn level(&self, t: f64) -> f32 {
        let turn = (t / (self.cycle.max(0.1) as f64 * 60.0)).rem_euclid(1.0) as f32;
        1.0 - self.showers.clamp(0.0, 1.0) * (0.5 + 0.5 * (turn * TAU).cos())
    }

    /// The strike of slot `k`, if it has one that shows at `t`.
    fn strike(&self, k: i64, t: f64) -> Option<Strike> {
        let slot = (k as u32).wrapping_mul(2_654_435_761);
        let start = k as f64 * SLOT;
        let level = self.level(start);
        let share = self.rate.clamp(0.0, MAX_RATE) * SLOT as f32 / 60.0 * level;
        let there = chance(share, hash01(slot, 1));
        if there <= 0.0 {
            return None;
        }
        let age = (t - start) as f32 - LEAD - JITTER * hash01(slot, 2);
        let second = 0.09 + 0.08 * hash01(slot, 3);
        let third = second + 0.09 + 0.11 * hash01(slot, 4);
        if age < -self.leader.clamp(0.0, LEAD) || age > self.lasts() {
            return None;
        }
        // Storms far off are dimmer.
        let power = there * (0.7 + 0.3 * hash01(slot, 5)) * (0.5 + 0.5 * level);
        let flicker = self.flicker.clamp(0.0, 1.0) * power;
        Some(Strike {
            slot,
            age,
            at: [0.0, second, third],
            power: [
                power,
                flicker * (0.55 + 0.45 * hash01(slot, 6)),
                flicker * (0.35 + 0.65 * hash01(slot, 7)),
            ],
            bolt: hash01(slot, 8) < self.bolts.clamp(0.0, 1.0),
        })
    }

    /// Seconds from the first stroke until everything is dark.
    fn lasts(&self) -> f32 {
        // The strokes themselves need up to 0.37 s and their fall.
        self.afterglow.clamp(0.0, MAX_AFTERGLOW).max(1.1)
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let now = (t / SLOT).floor() as i64;
        let back = ((LEAD + JITTER + self.lasts()) as f64 / SLOT).floor() as i64;
        let mut out = [0.0f32; 3];
        for k in now - back..=now {
            if let Some(s) = self.strike(k, t) {
                let c = self.light(p, &s);
                out = std::array::from_fn(|i| out[i] + c[i]);
            }
        }
        out.map(|v| v.min(1.0))
    }

    fn light(&self, p: &PixelCtx, s: &Strike) -> Rgb {
        // How the strokes light the bolt; side branches only light up with the first.
        let stroke = |i: usize, fall| s.power[i] * pulse(s.age - s.at[i], fall);
        let first = stroke(0, 0.07);
        let all = first.max(stroke(1, 0.07)).max(stroke(2, 0.07));
        let left = if s.age > 0.0 && self.afterglow > 0.0 {
            (1.0 - s.age / self.afterglow.min(MAX_AFTERGLOW)).max(0.0)
        } else {
            0.0
        };
        // Glows out with a faint quiver, too small to count as flashing.
        let quiver = 1.0 - 0.12 * (0.5 + 0.5 * (s.age * 53.0).sin() * (s.age * 31.0).cos());
        let after = s.power[0] * 0.4 * left.powi(3) * quiver * (s.age / 0.025).clamp(0.0, 1.0);
        // While it grows: how far the channel has come, faster toward the end.
        let growing = s.age < 0.0;
        let come = if growing {
            (1.0 + s.age / self.leader.clamp(0.001, LEAD)).powf(1.4)
        } else {
            1.0
        };
        // The faint channel stays until the strike has taken over, so it doesn't blink.
        let grown = if growing {
            LEADER * s.power[0]
        } else {
            LEADER * s.power[0] * (1.0 - s.age / 0.025).max(0.0)
        };
        let grown = if self.leader > 0.0 { grown } else { 0.0 };
        let main = all.max(after).max(grown);
        let side = first.max(after * 0.6).max(grown);

        let (core, halo) = match (s.bolt, self.space) {
            (false, _) => (0.0, 0.0),
            // The picture under the strips has no strips to light: it shows the channel.
            (true, Space::Strip) if p.strip != 0 => self.on_strip(p, s, main, side, come),
            (true, _) => self.with_bolt(p, s.slot, |b| {
                b.light([p.sx, p.sy], self.size, main, side, come)
            }),
        };

        // The sky: each stroke lights it a little differently, so the flicker moves in the clouds.
        let glow = self.glow.clamp(0.0, 1.0);
        let mut sky = 0.0f32;
        if glow > 0.0 && !growing {
            let near = if s.bolt {
                let d = self.with_bolt(p, s.slot, |b| b.far([p.sx, p.sy]).0);
                0.12 + 0.88 * (-(d / 0.24).powi(2)).exp()
            } else {
                0.0
            };
            for i in 0..STROKES {
                let e = stroke(i, 0.11).max(if i == 0 { after * 0.5 } else { 0.0 });
                if e <= 0.0 {
                    continue;
                }
                let lit = if near > 0.0 {
                    near
                } else {
                    let (w, h) = extent(p.aspect);
                    let at = |salt| {
                        let wander = hash01(s.slot, salt + 2 + i as u32 * 2) - 0.5;
                        hash01(s.slot, salt) * 0.8 + 0.1 + wander * 0.35
                    };
                    let d = (p.sx - at(20) * w).hypot(p.sy - at(21) * h);
                    0.12 + 0.88 * (-(d / 0.38).powi(2)).exp()
                };
                let z = hash01(s.slot, 9) as f64 * 512.0 + i as f64 * 0.45;
                let cloud = value_noise(p.sx as f64 * 3.5, p.sy as f64 * 3.5, z);
                let cloud = ((cloud - 0.25) / 0.45).clamp(0.0, 1.0);
                sky = sky.max(e * lit * (0.3 + 0.7 * cloud));
            }
            // Without a bolt the sky is all there is to see, so it is brighter.
            sky *= if s.bolt { glow } else { glow.sqrt() };
        }

        // The channel cools from its own colour to the sky's as it glows out.
        let cool = if growing { 0.6 } else { 0.8 * (1.0 - left) };
        let violet = halo.max(sky) * (1.0 - core);
        std::array::from_fn(|i| {
            let c = self.color[i] + (self.sky[i] - self.color[i]) * cool;
            c * core + self.sky[i] * violet
        })
    }

    /// From strip to strip: a strike takes some of the strips along its channel. Returns their
    /// light, and the halo on the others.
    fn on_strip(&self, p: &PixelCtx, s: &Strike, main: f32, side: f32, come: f32) -> (f32, f32) {
        let (d, from) = self.with_bolt(p, s.slot, |b| b.far([p.sx, p.sy]));
        let near = 1.0 - d / (self.size * 4.5).clamp(0.01, 1.0);
        if near <= 0.0 || from > come {
            return (0.0, 0.0);
        }
        let near = (near * 2.0).min(1.0);
        let strip = p.strip ^ s.slot;
        let taken = hash01(strip, 11) < 0.3 + 0.7 * self.branches.clamp(0.0, 1.0);
        if !taken {
            return (0.0, 0.25 * near * side);
        }
        let kinks = value_noise(p.u as f64 * 9.0, hash01(strip, 13) as f64 * 512.0, 0.5);
        let kinks = ((kinks - 0.3) / 0.4).clamp(0.0, 1.0);
        // Half of them flicker with every stroke, the others only light up with the first.
        let e = if hash01(strip, 14) < 0.5 { main } else { side };
        let light = near * e * (1.0 - self.jagged.clamp(0.0, 1.0) * 0.8 * (1.0 - kinks));
        (light, 0.0)
    }

    /// Calls `f` with the shape of the strike in `slot`, from this thread's last few shapes if it
    /// is there. A frame needs one or two; more with spaces of different proportions.
    fn with_bolt<T>(&self, p: &PixelCtx, slot: u32, f: impl FnOnce(&Bolt) -> T) -> T {
        thread_local! {
            static BOLTS: RefCell<(Vec<Bolt>, usize)> = const { RefCell::new((Vec::new(), 0)) };
        }
        const KEEP: usize = 24;
        let key = (
            slot,
            [
                p.aspect,
                self.branches,
                self.jagged,
                self.angle,
                self.spread,
            ]
            .map(f32::to_bits),
        );
        BOLTS.with_borrow_mut(|(bolts, next)| {
            let at = bolts.iter().position(|b| b.key == key).unwrap_or_else(|| {
                let at = if bolts.len() < KEEP {
                    bolts.push(Bolt::default());
                    bolts.len() - 1
                } else {
                    *next = (*next + 1) % KEEP;
                    *next
                };
                bolts[at].draw(self, slot, p.aspect);
                bolts[at].key = key;
                at
            });
            f(&bolts[at])
        })
    }
}

/// Width and height of the area in units of its longest side.
fn extent(aspect: f32) -> (f32, f32) {
    let a = if aspect.is_finite() && aspect > 0.0 {
        aspect.clamp(0.01, 100.0)
    } else {
        1.0
    };
    (a.min(1.0), (1.0 / a).min(1.0))
}

/// A straight piece of the channel.
#[derive(Clone, Copy)]
struct Piece {
    a: [f32; 2],
    b: [f32; 2],
    /// When the growing channel gets here, 0..1.
    from: f32,
    light: f32,
    /// Width next to the main channel's.
    width: f32,
}

/// Pieces that lie together, so far-off pixels can skip them all.
struct Group {
    lo: [f32; 2],
    hi: [f32; 2],
    pieces: std::ops::Range<usize>,
    main: bool,
    light: f32,
    width: f32,
}

#[derive(Default)]
struct Bolt {
    key: (u32, [u32; 5]),
    pieces: Vec<Piece>,
    groups: Vec<Group>,
}

/// Pieces in the main channel, and in a group.
const MAIN: usize = 64;
const GROUP: usize = 8;

/// A line of `N` points from `a` to `b`, bent: each half's middle moves sideways by a share of its
/// length, down to the smallest piece. `n` (pieces) is a power of two under `N`.
fn crooked<const N: usize>(
    a: [f32; 2],
    b: [f32; 2],
    n: usize,
    bend: f32,
    seed: u32,
) -> [[f32; 2]; N] {
    let mut pts = [[0.0; 2]; N];
    pts[0] = a;
    pts[n] = b;
    let mut step = n;
    while step > 1 {
        for i in (0..n).step_by(step) {
            let (p, q) = (pts[i], pts[i + step]);
            let off = (hash01(seed, 100 + (i + step / 2) as u32) * 2.0 - 1.0) * bend;
            pts[i + step / 2] = [
                (p[0] + q[0]) / 2.0 - (q[1] - p[1]) * off,
                (p[1] + q[1]) / 2.0 + (q[0] - p[0]) * off,
            ];
        }
        step /= 2;
    }
    pts
}

/// Distance from `p` to the line from `a` to `b`.
fn distance(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let (px, py) = (p[0] - a[0], p[1] - a[1]);
    let k = ((px * dx + py * dy) / (dx * dx + dy * dy).max(1e-12)).clamp(0.0, 1.0);
    (px - dx * k).hypot(py - dy * k)
}

/// Light of the channel and its halo at `x` half widths from the middle.
fn profile(x: f32) -> (f32, f32) {
    let k = ((1.0 - x) / 0.6).clamp(0.0, 1.0);
    let h = (1.0 - x / HALO).max(0.0);
    (k * k * (3.0 - 2.0 * k), 0.7 * h * h * h)
}

impl Bolt {
    fn draw(&mut self, g: &Lightning, slot: u32, aspect: f32) {
        self.pieces.clear();
        self.groups.clear();
        let (w, h) = extent(aspect);
        let r = |salt| hash01(slot, salt);
        // A line through a spot near the middle, from one edge toward the other.
        let turn = (r(30) - 0.5) * 360.0 * g.spread.clamp(0.0, 1.0);
        let (dy, dx) = (g.angle + turn).to_radians().sin_cos();
        let mid = [(0.25 + 0.5 * r(31)) * w, (0.25 + 0.5 * r(32)) * h];
        let edge = |sx: f32, sy: f32| {
            let to = |m: f32, d: f32, size: f32| {
                if d > 1e-6 {
                    (size - m) / d
                } else if d < -1e-6 {
                    -m / d
                } else {
                    f32::MAX
                }
            };
            to(mid[0], sx, w).min(to(mid[1], sy, h))
        };
        let (behind, ahead) = (edge(-dx, -dy) + 0.02, edge(dx, dy));
        let len = behind + ahead * (0.7 + 0.35 * r(33));
        let start = [mid[0] - dx * behind, mid[1] - dy * behind];
        let end = [start[0] + dx * len, start[1] + dy * len];
        let bend = g.jagged.clamp(0.0, 1.0) * 0.45;
        let main = crooked::<{ MAIN + 1 }>(start, end, MAIN, bend, slot ^ 0x51);
        self.line(&main[..], true, (0.0, 1.0), (1.0, 0.85), (1.0, 0.8));

        let amount = g.branches.clamp(0.0, 1.0);
        for i in 0..8u32 {
            let there = chance(amount * 1.1, r(40 + i));
            if there <= 0.0 {
                continue;
            }
            let seed = slot ^ (i + 1).wrapping_mul(0x9e37_79b9);
            let at = 0.06 + 0.78 * (i as f32 + hash01(seed, 1)) / 8.0;
            let root = main[(at * MAIN as f32) as usize];
            // Forward and to one side, as channels split; the sides mostly alternate.
            let side = if (i % 2 == 0) == (hash01(seed, 2) < 0.8) {
                1.0
            } else {
                -1.0
            };
            let fork = |from: [f32; 2], angle: f32, reach: f32| {
                let (s, c) = (side * angle).sin_cos();
                [
                    from[0] + (dx * c - dy * s) * reach,
                    from[1] + (dx * s + dy * c) * reach,
                ]
            };
            let reach = len * (0.14 + 0.3 * hash01(seed, 3)) * (0.5 + 0.5 * amount) * there;
            let tip = fork(root, 0.35 + 0.6 * hash01(seed, 4), reach);
            let branch = crooked::<17>(root, tip, 16, bend, seed);
            let grow = (reach / len).min(1.0 - at);
            self.line(&branch, false, (at, at + grow), (0.75, 0.2), (0.7, 0.4));
            // And one twig from the branch.
            let root = branch[5 + (hash01(seed, 5) * 5.0) as usize];
            let tip = fork(root, -0.1 - 0.5 * hash01(seed, 6), reach * 0.45);
            let twig = crooked::<9>(root, tip, 8, bend, seed ^ 0x77);
            let mid = at + grow * 0.5;
            self.line(&twig, false, (mid, at + grow), (0.45, 0.12), (0.5, 0.35));
        }
    }

    /// Adds a line; when it grows, its light and its width go from the first value to the second.
    fn line(
        &mut self,
        pts: &[[f32; 2]],
        main: bool,
        from: (f32, f32),
        light: (f32, f32),
        width: (f32, f32),
    ) {
        let n = pts.len() - 1;
        for first in (0..n).step_by(GROUP) {
            let start = self.pieces.len();
            let mut g = Group {
                lo: pts[first],
                hi: pts[first],
                pieces: start..start,
                main,
                light: 0.0,
                width: 0.0,
            };
            for i in first..(first + GROUP).min(n) {
                let k = i as f32 / n as f32;
                let at = |(a, b): (f32, f32)| a + (b - a) * k;
                let piece = Piece {
                    a: pts[i],
                    b: pts[i + 1],
                    from: at(from),
                    light: at(light),
                    width: at(width),
                };
                for d in 0..2 {
                    g.lo[d] = g.lo[d].min(piece.b[d]);
                    g.hi[d] = g.hi[d].max(piece.b[d]);
                }
                g.light = g.light.max(piece.light);
                g.width = g.width.max(piece.width);
                self.pieces.push(piece);
            }
            g.pieces.end = self.pieces.len();
            self.groups.push(g);
        }
    }

    /// Light of the channel and of its halo at `p`, with the main channel at `main`, the side
    /// branches at `side`, grown to `come` (0..1).
    fn light(&self, p: [f32; 2], size: f32, main: f32, side: f32, come: f32) -> (f32, f32) {
        let half = (size * 0.5).clamp(0.001, 0.2);
        let (mut core, mut halo) = (0.0f32, 0.0f32);
        for g in &self.groups {
            let e = if g.main { main } else { side };
            let dx = (g.lo[0] - p[0]).max(p[0] - g.hi[0]).max(0.0);
            let dy = (g.lo[1] - p[1]).max(p[1] - g.hi[1]).max(0.0);
            // The most this group could give; most are too far off or already outshone.
            let (c, h) = profile(dx.hypot(dy) / (half * g.width));
            if e * g.light * c <= core && e * g.light * h <= halo {
                continue;
            }
            for s in &self.pieces[g.pieces.clone()] {
                if s.from > come {
                    break;
                }
                let (c, h) = profile(distance(p, s.a, s.b) / (half * s.width));
                core = core.max(e * s.light * c);
                halo = halo.max(e * s.light * h);
            }
        }
        (core, halo)
    }

    /// Roughly how far `p` is from the main channel, and when the growing channel gets to that
    /// place (0..1).
    fn far(&self, p: [f32; 2]) -> (f32, f32) {
        self.groups
            .iter()
            .filter(|g| g.main)
            .map(|g| {
                let pieces = &self.pieces[g.pieces.clone()];
                let first = pieces[0];
                (distance(p, first.a, pieces[pieces.len() - 1].b), first.from)
            })
            .fold((f32::MAX, 0.0), |a, b| if b.0 < a.0 { b } else { a })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FPS: f64 = 40.0;

    /// Pixels over a 1.5 × 1 area, in a few strips.
    fn room(n: u32) -> Vec<PixelCtx> {
        (0..n * n)
            .map(|i| {
                let (x, y) = ((i % n) as f32 + 0.5, (i / n) as f32 + 0.5);
                let (x, y) = (x / n as f32, y / n as f32);
                PixelCtx {
                    x,
                    y,
                    sx: x,
                    sy: y / 1.5,
                    u: x,
                    aspect: 1.5,
                    strip: 100 + i / n,
                    ..Default::default()
                }
            })
            .collect()
    }

    fn luminance(c: Rgb) -> f32 {
        0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    }

    /// When a pixel flashes: the times of the rises of 10% of full or more that a fall of as much
    /// comes before or after (WCAG 2.3.1).
    fn flashes(light: &[f32]) -> Vec<usize> {
        let (mut lo, mut hi, mut up, mut out) = (light[0], light[0], false, vec![]);
        for (i, &v) in light.iter().enumerate() {
            if up {
                hi = hi.max(v);
                if v <= hi - 0.1 {
                    (up, lo) = (false, v);
                }
            } else {
                lo = lo.min(v);
                if v >= lo + 0.1 {
                    (up, hi) = (true, v);
                    out.push(i);
                }
            }
        }
        out
    }

    /// The most flashes any pixel has within a second.
    fn most_flashes(g: &Lightning, seconds: f64) -> usize {
        room(9)
            .iter()
            .map(|p| {
                let light: Vec<f32> = (0..(seconds * FPS) as usize)
                    .map(|f| luminance(g.sample(p, f as f64 / FPS)))
                    .collect();
                let at = flashes(&light);
                (0..at.len())
                    .map(|i| {
                        at[i..]
                            .iter()
                            .filter(|&&f| f - at[i] <= FPS as usize)
                            .count()
                    })
                    .max()
                    .unwrap_or(0)
            })
            .max()
            .unwrap()
    }

    #[test]
    fn never_more_than_three_flashes_in_a_second() {
        // Everything that could add flashes at its worst, in white so all of it counts.
        for space in [Space::Stage, Space::Strip] {
            for (leader, afterglow, bolts) in [(1.0, 4.0, 1.0), (0.3, 0.3, 0.5), (0.0, 0.0, 0.0)] {
                let g = Lightning {
                    color: [1.0; 3],
                    sky: [1.0; 3],
                    rate: 999.0,
                    flicker: 1.0,
                    glow: 1.0,
                    size: 0.15,
                    branches: 1.0,
                    leader,
                    afterglow,
                    bolts,
                    space,
                    ..Lightning::default()
                };
                let most = most_flashes(&g, 60.0);
                assert!((1..=3).contains(&most), "{most} flashes: {g:?}");
            }
        }
    }

    /// Mean light over the room at `t`, and the brightest pixel.
    fn measure(g: &Lightning, t: f64) -> (f32, f32) {
        let px = room(40);
        let light = px.iter().map(|p| g.sample(p, t)[2]);
        light.fold((0.0, 0.0), |(sum, top), v| {
            assert!((0.0..=1.0).contains(&v), "{v}");
            (sum + v / px.len() as f32, top.max(v))
        })
    }

    /// The moments of the first strokes in the first `n` slots, without those fading in or out
    /// with the rate.
    fn strikes(g: &Lightning, n: i64) -> Vec<f64> {
        (0..n)
            .filter_map(|k| {
                let first = k as f64 * SLOT + LEAD as f64;
                let t = first + JITTER as f64;
                g.strike(k, t)
                    .filter(|s| s.power[0] >= 0.7)
                    .map(|s| t - s.age as f64)
            })
            .collect()
    }

    #[test]
    fn strikes_come_as_often_as_set() {
        let n = |rate| {
            strikes(
                &Lightning {
                    rate,
                    ..Lightning::default()
                },
                2400,
            )
            .len() as f32
                / 100.0
        };
        assert_eq!(n(0.0), 0.0);
        assert!((n(6.0) - 5.7).abs() < 0.6, "{}", n(6.0));
        assert!(n(MAX_RATE) > MAX_RATE * 0.9);
    }

    #[test]
    fn grows_strikes_and_glows_out() {
        let g = Lightning {
            bolts: 1.0,
            afterglow: 2.0,
            ..Lightning::default()
        };
        for t in strikes(&g, 120) {
            let at = |dt: f64| measure(&g, t + dt).0;
            let (early, late, hit, glow) = (at(-0.25), at(-0.02), at(0.03), at(0.8));
            assert!(early < late, "the channel grows: {early} {late}");
            assert!(hit > late * 3.0, "the strike stands out: {late} {hit}");
            assert!(glow > 0.0 && glow < hit * 0.4, "{hit} {glow}");
        }
    }

    #[test]
    fn a_strike_is_bright_and_leaves_most_of_the_room_to_the_sky() {
        let g = Lightning {
            bolts: 1.0,
            glow: 0.0,
            space: Space::Stage,
            ..Lightning::default()
        };
        for t in strikes(&g, 200) {
            let (mean, top) = measure(&g, t + 0.03);
            assert!(top > 0.4 && mean > 0.02 && mean < 0.35, "{mean} {top}");
        }
        // Lightning in the clouds lights the sky, and nothing when the sky is off.
        let sheet = |glow| Lightning {
            bolts: 0.0,
            glow,
            ..Lightning::default()
        };
        for t in strikes(&sheet(0.5), 120) {
            assert!(measure(&sheet(0.5), t + 0.03).1 > 0.1);
            assert_eq!(measure(&sheet(0.0), t + 0.03).1, 0.0);
        }
    }

    #[test]
    fn storms_come_and_go_with_the_rain() {
        let g = Lightning {
            showers: 1.0,
            cycle: 3.0,
            ..Lightning::default()
        };
        let rain = crate::rain::Rain {
            showers: 1.0,
            cycle: 3.0,
            intensity: 1.0,
            ..Default::default()
        };
        for t in [0.0, 20.0, 90.0, 200.0] {
            assert!((g.level(t) - rain.level(t)).abs() < 1e-5);
        }
    }

    #[test]
    fn odd_values_never_break_the_light() {
        let odd = Lightning {
            rate: f32::MAX,
            cycle: 0.0,
            afterglow: -1.0,
            leader: 9.0,
            size: 0.0,
            branches: 7.0,
            jagged: -2.0,
            spread: 40.0,
            ..Lightning::default()
        };
        for f in 0..400 {
            for aspect in [0.0, 0.001, 1.0, f32::INFINITY] {
                let p = PixelCtx {
                    aspect,
                    sx: 0.3,
                    sy: 0.01,
                    ..Default::default()
                };
                let c = odd.sample(&p, f as f64 / FPS);
                assert!(c.iter().all(|v| (0.0..=1.0).contains(v)), "{c:?}");
            }
        }
    }

    #[test]
    fn the_shape_does_not_depend_on_what_was_drawn_before() {
        let g = Lightning {
            bolts: 1.0,
            rate: MAX_RATE,
            ..Lightning::default()
        };
        let p = room(12);
        let t = strikes(&g, 1)[0] + 0.03;
        let want: Vec<Rgb> = p.iter().map(|p| g.sample(p, t)).collect();
        // Enough other shapes to push it out.
        for k in 0..100 {
            g.sample(&p[0], k as f64 * SLOT + 2.0);
        }
        let again: Vec<Rgb> = p.iter().map(|p| g.sample(p, t)).collect();
        assert_eq!(want, again);
        // A month in, strikes still come and look the same way.
        let month = (30.0 * 86400.0 / SLOT).floor() * SLOT;
        let top = (0..100)
            .map(|f| measure(&g, month + f as f64 / FPS).1)
            .fold(0.0, f32::max);
        assert!(top > 0.4, "{top}");
    }
}
