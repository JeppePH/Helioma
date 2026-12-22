//! Smooth changes on the lights: crossfades between scenes and ramps of the light level (on/off
//! and brightness). A change that comes while another is still fading starts from what the lights
//! show at that moment, so quick changes from Home Assistant never jump.

use crate::render::{Look, PixelCtx, Rgb};
use std::sync::Arc;
use std::time::Instant;

/// Most scenes mixed at once while fades overlap. The faintest are dropped beyond this.
const MAX_MIX: usize = 3;

/// Slow at the start and end, so a fade has no visible kink.
pub fn ease(k: f32) -> f32 {
    let k = k.clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

fn progress(since: Instant, secs: f32, now: Instant) -> f32 {
    if secs <= 0.0 {
        return 1.0;
    }
    (now.saturating_duration_since(since).as_secs_f32() / secs).min(1.0)
}

/// A crossfade into the shown scene from a mix of earlier ones (weights add up to 1).
pub struct SceneFade {
    from: Vec<(Look, f32)>,
    since: Instant,
    secs: f32,
}

impl SceneFade {
    /// Fade from `prev` (what was shown) to the new scene over `secs`. `running`: a fade still
    /// going on; its mix at `now` becomes the starting point.
    pub fn start(running: Option<SceneFade>, prev: Look, secs: f32, now: Instant) -> Self {
        let mut from: Vec<(Look, f32)> = match running {
            Some(f) if !f.done(now) => {
                let k = ease(progress(f.since, f.secs, now));
                let mut m: Vec<_> = f
                    .from
                    .into_iter()
                    .map(|(s, w)| (s, w * (1.0 - k)))
                    .collect();
                m.push((prev, k));
                m
            }
            _ => vec![(prev, 1.0)],
        };
        // The same scene twice (A to B and back to A): one entry.
        let mut merged: Vec<(Look, f32)> = Vec::with_capacity(from.len());
        for (s, w) in from.drain(..) {
            match merged.iter_mut().find(|(m, _)| {
                m.local == s.local && (Arc::ptr_eq(&m.scene, &s.scene) || *m.scene == *s.scene)
            }) {
                Some((_, mw)) => *mw += w,
                None => merged.push((s, w)),
            }
        }
        merged.retain(|(_, w)| *w > 0.005);
        merged.sort_by(|a, b| b.1.total_cmp(&a.1));
        merged.truncate(MAX_MIX);
        let total: f32 = merged.iter().map(|(_, w)| w).sum();
        if total > 0.0 {
            for (_, w) in &mut merged {
                *w /= total;
            }
        }
        Self {
            from: merged,
            since: now,
            secs: secs.max(0.0),
        }
    }

    pub fn done(&self, now: Instant) -> bool {
        self.from.is_empty() || progress(self.since, self.secs, now) >= 1.0
    }

    /// Colour of a pixel at `now`, `to` being the look faded into. A pixel comes with its
    /// place on the stage and in its space (see [`Look`]).
    pub fn sampler<'a>(
        &'a self,
        to: &'a Look,
        now: Instant,
    ) -> impl Fn(&PixelCtx, &PixelCtx, f64) -> Rgb + 'a {
        let k = ease(progress(self.since, self.secs, now));
        move |g, l, t| {
            let b = to.sample(g, l, t);
            let mut c = [b[0] * k, b[1] * k, b[2] * k];
            for (s, w) in &self.from {
                let a = s.sample(g, l, t);
                let w = w * (1.0 - k);
                c[0] += a[0] * w;
                c[1] += a[1] * w;
                c[2] += a[2] * w;
            }
            c
        }
    }
}

/// The light level (perceived brightness 0..1, 0 when off), moving to its target over a fade.
#[derive(Debug, Clone, Copy)]
pub struct LevelRamp {
    from: f32,
    to: f32,
    since: Instant,
    secs: f32,
}

impl LevelRamp {
    pub fn new(level: f32, now: Instant) -> Self {
        Self {
            from: level,
            to: level,
            since: now,
            secs: 0.0,
        }
    }

    pub fn at(&self, now: Instant) -> f32 {
        let k = progress(self.since, self.secs, now);
        if k >= 1.0 {
            return self.to;
        }
        self.from + (self.to - self.from) * ease(k)
    }

    /// Head for `target` over `secs`, from where the level is now. The same target again
    /// changes nothing, so a running fade isn't restarted.
    pub fn set(&mut self, target: f32, secs: f32, now: Instant) {
        if (target - self.to).abs() < 1e-6 {
            return;
        }
        *self = Self {
            from: self.at(now),
            to: target,
            since: now,
            secs: secs.max(0.0),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn level_ramps_from_where_it_is() {
        let t0 = Instant::now();
        let mut r = LevelRamp::new(1.0, t0);
        r.set(0.0, 2.0, t0);
        assert_eq!(r.at(t0), 1.0);
        assert!((r.at(t0 + Duration::from_secs(1)) - 0.5).abs() < 1e-6);
        assert_eq!(r.at(t0 + Duration::from_secs(3)), 0.0);
        // Turned back on half way: starts from 0.5, not from 0 or 1.
        let mid = t0 + Duration::from_secs(1);
        r.set(1.0, 1.0, mid);
        assert!((r.at(mid) - 0.5).abs() < 1e-6);
        assert_eq!(r.at(mid + Duration::from_secs(1)), 1.0);
        // No fade: at once.
        r.set(0.2, 0.0, mid);
        assert_eq!(r.at(mid), 0.2);
    }

    #[test]
    fn overlapping_scene_fades_start_from_the_mix() {
        let t0 = Instant::now();
        use crate::render::Scene;
        let a = Look::stage(Arc::new(Scene::warm_white()));
        let mut b_scene = Scene::warm_white();
        b_scene.layers.clear();
        let b = Look::stage(Arc::new(b_scene));
        let f = SceneFade::start(None, a.clone(), 2.0, t0);
        assert_eq!(f.from.len(), 1);
        // Half way to B, go back to A: the mix starts as half A, half B.
        let mid = t0 + Duration::from_secs(1);
        let g = SceneFade::start(Some(f), b.clone(), 2.0, mid);
        assert_eq!(g.from.len(), 2);
        let wa: f32 = g
            .from
            .iter()
            .filter(|(s, _)| Arc::ptr_eq(&s.scene, &a.scene))
            .map(|x| x.1)
            .sum();
        assert!((wa - 0.5).abs() < 1e-6);
        assert!(!g.done(mid));
        assert!(g.done(mid + Duration::from_secs(2)));
        // A finished fade is forgotten.
        let h = SceneFade::start(Some(g), a.clone(), 1.0, mid + Duration::from_secs(5));
        assert_eq!(h.from.len(), 1);
        assert!(Arc::ptr_eq(&h.from[0].0.scene, &a.scene));
    }
}
