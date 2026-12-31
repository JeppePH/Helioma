//! Image and video: a picture or clip of your own across the ceiling.
//!
//! The frames come from [`crate::clips`]. This part places the picture on the area, moves it, and
//! makes it fit for LED strips: read in linear light, softened to what strips can show, with real
//! blacks and strong colours.

use crate::clips::{self, Clip, Frame, Timeline};
use crate::generators::Motion;
use crate::render::{PixelCtx, Rgb};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::sync::Arc;

/// How the picture's shape meets the area's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Fit {
    /// Cover the area; what sticks out is cut off.
    #[default]
    Fill,
    /// Show all of the picture, with dark around it.
    Whole,
    /// Pull it to the area's shape.
    Stretch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Loop {
    /// Start over.
    #[default]
    Repeat,
    /// Back and forth.
    Bounce,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Media {
    /// Id of the clip (see [`crate::clips`]). Empty: none chosen.
    pub clip: String,
    /// The clip's name, to say which one is missing on another PC.
    pub name: String,
    pub fit: Fit,
    /// Size of the picture; 1 as `fit` makes it.
    pub zoom: f32,
    /// Shift to the right and down, in widths and heights of the area.
    pub x: f32,
    pub y: f32,
    /// Turned clockwise, degrees.
    pub angle: f32,
    /// Left and right swapped (a ceiling is seen from below, a floor plan from above).
    pub mirror: bool,
    /// Past its edges the picture goes on mirrored instead of dark.
    pub tile: bool,
    /// 1 is the clip's own speed, 0 stands still, below 0 plays backwards.
    pub speed: f32,
    #[serde(rename = "loop")]
    pub looping: Loop,
    /// Seconds over which the end of the clip fades into its start.
    pub blend: f32,
    /// The part of the clip that plays, 0..1.
    pub start: f32,
    pub end: f32,
    /// Fade from one frame to the next instead of switching.
    pub smooth: bool,
    /// The picture slides over the area: lengths of the longest side per minute. It goes on
    /// mirrored past its edges.
    pub drift: f32,
    /// The way it slides, degrees (0 = right, 90 = down).
    pub drift_angle: f32,
    /// Blur, 0..1.
    pub softness: f32,
    pub brightness: f32,
    /// 1 as the clip is; higher makes the middle tones deeper.
    pub contrast: f32,
    /// Colour strength, 0 (grey) ..2; 1 as the clip is.
    pub saturation: f32,
    /// Everything darker than this becomes black, 0..0.5.
    pub black: f32,
    #[serde(skip)]
    pub source: Source,
    #[serde(skip)]
    pub motion: Motion,
}

/// The clip itself, looked up when a scene is put on.
#[derive(Debug, Clone, Default)]
pub struct Source(pub Option<Arc<Clip>>);

impl PartialEq for Source {
    fn eq(&self, o: &Self) -> bool {
        match (&self.0, &o.0) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            (None, None) => true,
            _ => false,
        }
    }
}

impl Default for Media {
    fn default() -> Self {
        Self {
            clip: String::new(),
            name: String::new(),
            fit: Fit::Fill,
            zoom: 1.0,
            x: 0.0,
            y: 0.0,
            angle: 0.0,
            mirror: false,
            tile: false,
            speed: 1.0,
            looping: Loop::Repeat,
            blend: 0.0,
            start: 0.0,
            end: 1.0,
            smooth: true,
            drift: 0.0,
            drift_angle: 0.0,
            softness: 0.1,
            brightness: 1.0,
            contrast: 1.0,
            saturation: 1.2,
            black: 0.03,
            source: Source::default(),
            motion: Motion::default(),
        }
    }
}

/// Steps of the tone table.
const TONES: usize = 256;

/// Everything that is the same for all pixels of one frame of the lights.
struct View {
    media: Media,
    t: u64,
    aspect: u32,
    frames: Vec<(Arc<Frame>, f32)>,
    /// Blur step (see [`Frame::sample`]).
    lod: f32,
    /// From the middle of the area (in heights of it) to 0..1 on the picture.
    to_uv: [f32; 4],
    shift: [f32; 2],
    tile: bool,
    /// Width of the soft edge around a picture that doesn't fill the area.
    edge: [f32; 2],
    /// Brightness out for brightness in, by the square root of it. None: as it is.
    tones: Option<Box<[f32; TONES + 1]>>,
}

/// Views kept per thread: enough for a scene with a few clips fading into another.
const VIEWS: usize = 6;

thread_local! {
    static CACHE: RefCell<(usize, Vec<View>)> = const { RefCell::new((0, Vec::new())) };
}

impl Media {
    /// Look up the clip. Called whenever a scene is put on, never per pixel.
    pub fn attach(&mut self) {
        self.source = Source(clips::get(&self.clip));
    }

    /// What is wrong with the clip, for the health list.
    pub fn problem(&self) -> Option<String> {
        if self.clip.is_empty() {
            return None;
        }
        let name = if self.name.is_empty() {
            "a clip"
        } else {
            &self.name
        };
        match self.source.0.as_ref().filter(|c| !c.is_removed()) {
            None => Some(format!("Image or video: \"{name}\" is not on this PC")),
            Some(c) => c
                .error()
                .map(|e| format!("Image or video: \"{name}\" can't play: {e}")),
        }
    }

    /// Clip seconds per second, and the slide right and down in longest sides per second.
    pub fn rates(&self) -> [f32; 3] {
        let (s, c) = self.drift_angle.to_radians().sin_cos();
        let v = self.drift / 60.0;
        [self.speed.clamp(-8.0, 8.0), v * c, v * s]
    }

    fn timeline(&self, c: &Clip) -> Timeline {
        let n = c.frames as f64;
        let from = (self.start.clamp(0.0, 1.0) as f64 * n).floor().min(n - 1.0);
        let to = (self.end.clamp(0.0, 1.0) as f64 * n).ceil().max(from + 1.0);
        Timeline {
            from,
            to,
            fps: c.fps,
            bounce: self.looping == Loop::Bounce,
            fade: self.blend as f64,
            smooth: self.smooth,
        }
    }

    fn view(
        &self,
        clip: &Arc<Clip>,
        aspect: f32,
        t: f64,
        mut frames: Vec<(Arc<Frame>, f32)>,
    ) -> View {
        let rates = self.rates();
        let phase = self.motion.phase(rates, t);
        frames.clear();
        clip.frames_at(self.timeline(clip), phase[0], rates[0] as f64, &mut frames);

        // Sizes in heights of the area: the area is `aspect` wide and 1 high.
        let pic = clip.aspect.clamp(0.01, 100.0);
        let (s, c) = self.angle.to_radians().sin_cos();
        let (s1, c1) = (s.abs(), c.abs());
        // The box the turned area needs, seen from the picture.
        let (bw, bh) = (aspect * c1 + s1, aspect * s1 + c1);
        let (w, h) = match self.fit {
            Fit::Fill => {
                let h = (bw / pic).max(bh);
                (h * pic, h)
            }
            Fit::Whole => {
                let h = (aspect / (pic * c1 + s1)).min(1.0 / (pic * s1 + c1));
                (h * pic, h)
            }
            Fit::Stretch => (bw, bh),
        };
        let zoom = self.zoom.clamp(0.05, 50.0);
        let (w, h) = (w * zoom, h * zoom);
        let flip = if self.mirror { -1.0 } else { 1.0 };
        let to_uv = [flip * c / w, flip * s / w, -s / h, c / h];
        // Shift and slide, in the same units; f64 and wrapped, so weeks of sliding stay exact.
        let longest = aspect.max(1.0) as f64;
        let dx = self.x as f64 * aspect as f64 + phase[1] * longest;
        let dy = self.y as f64 + phase[2] * longest;
        let (sd, cd) = (self.angle as f64).to_radians().sin_cos();
        let mut shift = [
            0.5 - flip as f64 * (cd * dx + sd * dy) / w as f64,
            0.5 - (cd * dy - sd * dx) / h as f64,
        ];
        let tile = self.tile || self.drift != 0.0;
        if tile {
            shift = shift.map(|x| x.rem_euclid(2.0));
        }
        let shift = shift.map(|x| x as f32);

        // Softness is a distance on the area, whatever the size of the picture on it: up to 15 %
        // of the longest side. 0.577 pixels is the blur of the frame as it is.
        let blur = self.softness.clamp(0.0, 1.0).powi(2) * 0.15 * aspect.max(1.0);
        let lod = (blur / w.max(h) * clip.side / 0.577).max(1.0).log2();
        let soft = blur.max(w.max(h) / clip.side);

        let (contrast, black) = (self.contrast.clamp(0.1, 4.0), self.black.clamp(0.0, 0.9));
        let tones = (contrast != 1.0 || black > 0.0).then(|| {
            Box::new(std::array::from_fn(|i| {
                // As the eye sees it: 0..1 in even steps.
                let seen = (i as f32 / TONES as f32).powf(2.0 / 2.2);
                let v = ((seen - black) / (1.0 - black)).max(0.0);
                v.powf(contrast * 2.2)
            }))
        });
        View {
            media: self.clone(),
            t: t.to_bits(),
            aspect: aspect.to_bits(),
            frames,
            lod,
            to_uv,
            shift,
            tile,
            edge: [soft / w, soft / h],
            tones,
        }
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let Some(clip) = &self.source.0 else {
            return [0.0; 3];
        };
        let aspect = if p.aspect > 0.0 { p.aspect } else { 1.0 };
        CACHE.with_borrow_mut(|(next, views)| {
            let (tb, ab) = (t.to_bits(), aspect.to_bits());
            let known = views
                .iter()
                .position(|v| v.t == tb && v.aspect == ab && v.media == *self);
            let i = known.unwrap_or_else(|| {
                *next = (*next + 1) % VIEWS;
                let i = (*next).min(views.len());
                // The first pixel of this layer in this frame: work out what they share.
                if i < views.len() {
                    let old = std::mem::take(&mut views[i].frames);
                    views[i] = self.view(clip, aspect, t, old);
                } else {
                    views.push(self.view(clip, aspect, t, vec![]));
                }
                i
            });
            self.shade(&views[i], (p.x - 0.5) * aspect, p.y - 0.5)
        })
    }

    fn shade(&self, v: &View, dx: f32, dy: f32) -> Rgb {
        let mut uv = [
            v.to_uv[0] * dx + v.to_uv[1] * dy + v.shift[0],
            v.to_uv[2] * dx + v.to_uv[3] * dy + v.shift[1],
        ];
        let mut gain = self.brightness.clamp(0.0, 4.0);
        for (x, edge) in uv.iter_mut().zip(v.edge) {
            if v.tile {
                let m = x.rem_euclid(2.0);
                *x = if m > 1.0 { 2.0 - m } else { m };
            } else {
                let out = (-*x).max(*x - 1.0).max(0.0);
                if out > 0.0 {
                    let k = (1.0 - out / edge).max(0.0);
                    gain *= k * k * (3.0 - 2.0 * k);
                }
            }
        }
        if gain <= 0.0 {
            return [0.0; 3];
        }
        let mut c = [0.0f32; 3];
        for (f, share) in &v.frames {
            let s = f.sample(uv[0], uv[1], v.lod);
            for i in 0..3 {
                c[i] += s[i] * share;
            }
        }
        let sat = self.saturation.clamp(0.0, 4.0);
        if sat != 1.0 {
            let grey = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
            c = c.map(|x| (grey + (x - grey) * sat).max(0.0));
        }
        let top = c[0].max(c[1]).max(c[2]);
        if top <= 0.0 {
            return [0.0; 3];
        }
        // Black and contrast work on the brightest channel and take the others along, so dark
        // colours keep their tint instead of losing a channel.
        let mut want = top;
        if let Some(tones) = &v.tones {
            let x = top.min(1.0).sqrt() * TONES as f32;
            let i = (x as usize).min(TONES - 1);
            want = tones[i] + (tones[i + 1] - tones[i]) * (x - i as f32);
        }
        // Never past full: a channel cut off would change the colour.
        let k = (want * gain).min(1.0) / top;
        c.map(|x| x * k)
    }
}

/// What is wrong with the clips in `scene`.
pub fn problems(scene: &crate::render::Scene) -> impl Iterator<Item = String> + '_ {
    scene
        .layers
        .iter()
        .filter(|l| l.enabled)
        .filter_map(|l| match &l.generator {
            crate::generators::Generator::Media(m) => m.problem(),
            _ => None,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clips::tests::{add, framed, ramp, SPLIT};
    use std::time::Duration;

    /// Red left, green right, 3:2.
    fn split(dir: &std::path::Path) -> Media {
        let mut m = Media {
            clip: add(dir, 1.0, &framed(&[SPLIT])).id,
            softness: 0.0,
            saturation: 1.0,
            black: 0.0,
            ..Media::default()
        };
        m.attach();
        // Until its picture is decoded.
        for _ in 0..200 {
            at(&m, 0.5, 0.5, 1.5, 0.0);
            std::thread::sleep(Duration::from_millis(5));
            if at(&m, 0.45, 0.5, 1.5, 1e-9)[0] > 0.95 {
                break;
            }
        }
        m
    }

    fn at(m: &Media, x: f32, y: f32, aspect: f32, t: f64) -> Rgb {
        let p = PixelCtx {
            x,
            y,
            aspect,
            ..Default::default()
        };
        m.sample(&p, t)
    }

    fn colour(c: Rgb) -> char {
        match c {
            [r, g, _] if r > 0.8 && g < 0.1 => 'r',
            [r, g, _] if r < 0.1 && g > 0.8 => 'g',
            [r, g, b] if r + g + b < 0.02 => '-',
            _ => '?',
        }
    }

    /// The colours at five points across and down the middle.
    fn cross(m: &Media, aspect: f32) -> (String, String) {
        let xs = [0.02, 0.25, 0.4, 0.75, 0.98];
        (
            xs.iter()
                .map(|&x| colour(at(m, x, 0.5, aspect, 0.0)))
                .collect(),
            xs.iter()
                .map(|&y| colour(at(m, 0.5, y, aspect, 0.0)))
                .collect(),
        )
    }

    #[test]
    fn the_picture_lies_as_set() {
        let dir = tempfile::tempdir().unwrap();
        let m = split(dir.path());
        assert_eq!(cross(&m, 1.5).0, "rrrgg");
        assert_eq!(
            cross(
                &Media {
                    mirror: true,
                    ..m.clone()
                },
                1.5
            )
            .0,
            "gggrr"
        );
        // A quarter turn clockwise: its left side is on top.
        let turned = Media {
            angle: 90.0,
            ..m.clone()
        };
        assert_eq!(cross(&turned, 1.5).1, "rrrgg");
        // All of it on a wide area: dark on both sides; filling covers it.
        let whole = Media {
            fit: Fit::Whole,
            ..m.clone()
        };
        assert_eq!(cross(&whole, 2.0).0, "-rrg-");
        assert_eq!(cross(&m, 4.0).0, "rrrgg");
        // Half as large, and going on mirrored around it.
        let small = Media {
            zoom: 0.5,
            ..m.clone()
        };
        assert_eq!(
            cross(&small, 1.5).0,
            "-?rg-".replace('?', &colour(at(&small, 0.25, 0.5, 1.5, 0.0)).to_string())
        );
        assert_eq!(
            cross(
                &Media {
                    tile: true,
                    ..small
                },
                1.5
            )
            .0,
            "rrrgg"
        );
        // Moved to the right by a quarter: the seam moves with it.
        let moved = Media {
            x: 0.25,
            ..m.clone()
        };
        assert_eq!(colour(at(&moved, 0.7, 0.5, 1.5, 0.0)), 'r');
        assert_eq!(colour(at(&moved, 0.8, 0.5, 1.5, 0.0)), 'g');
    }

    #[test]
    fn a_drifting_picture_moves_the_way_it_says_without_an_end() {
        let dir = tempfile::tempdir().unwrap();
        let m = Media {
            drift: 60.0,
            ..split(dir.path())
        };
        // A width a second: after a quarter second the middle of the picture is at 0.75.
        assert_eq!(colour(at(&m, 0.7, 0.5, 1.5, 0.25)), 'r');
        assert_eq!(colour(at(&m, 0.8, 0.5, 1.5, 0.25)), 'g');
        for i in 0..100 {
            let (x, t) = (i as f32 / 100.0, i as f64 * 0.37);
            assert_ne!(colour(at(&m, x, 0.5, 1.5, t)), '-');
            // Mirrored, it is back where it was after two widths; also after a month.
            let (a, b) = (at(&m, x, 0.5, 1.5, t), at(&m, x, 0.5, 1.5, t + 2_592_000.0));
            assert!((a[0] - b[0]).abs() < 0.01);
        }
    }

    #[test]
    fn colours_keep_their_tint() {
        let dir = tempfile::tempdir().unwrap();
        let info = ramp(dir.path());
        let mut m = Media {
            clip: info.id,
            speed: 0.0,
            start: 0.5,
            softness: 0.0,
            black: 0.0,
            ..Media::default()
        };
        m.attach();
        let grey = |m: &Media, want: f32| {
            // The player needs a moment for a new part of the clip.
            let mut c = [0.0; 3];
            for i in 0..200 {
                c = at(m, 0.5, 0.5, 1.5, i as f64);
                if (c[0] - want).abs() < 0.03 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!((c[0] - want).abs() < 0.03, "{c:?}, not {want}");
            assert!((c[0] - c[1]).abs() < 0.01 && (c[0] - c[2]).abs() < 0.01);
        };
        // Frame 5 of 0..9 is 142 of 255.
        let lin = (142.0f32 / 255.0).powf(2.2);
        grey(&m, lin);
        grey(
            &Media {
                brightness: 2.0,
                ..m.clone()
            },
            lin * 2.0,
        );
        grey(
            &Media {
                brightness: 4.0,
                ..m.clone()
            },
            1.0,
        );
        grey(
            &Media {
                contrast: 2.0,
                ..m.clone()
            },
            lin * lin,
        );
        grey(
            &Media {
                black: 0.6,
                ..m.clone()
            },
            0.0,
        );
    }

    #[test]
    fn a_scene_finds_its_clip_and_keeps_its_place() {
        let dir = tempfile::tempdir().unwrap();
        let id = ramp(dir.path()).id;
        // As a scene from before a setting existed would have it.
        let json = format!(r#"{{"layers":[{{"generator":{{"kind":"media","clip":"{id}"}}}}]}}"#);
        let light = crate::state::LightState {
            scene: serde_json::from_str(&json).unwrap(),
            scene_id: None,
            ..Default::default()
        };
        let project = crate::model::Project::empty();
        let shown = || crate::app::shown_scene(&light, &project, &Default::default());
        let mut a = shown();
        assert_eq!(problems(&a).count(), 0);
        crate::render::carry_motion(&mut a, None, 7.0);
        // The same scene worked out again is the same, so the clip plays on.
        let mut b = shown();
        crate::render::keep_motion(&mut b, &a);
        assert_eq!(a, b);
        clips::remove(&id).unwrap();
        assert_eq!(problems(&a).count(), 1);
        assert_eq!(problems(&shown()).count(), 1);
    }

    #[test]
    fn a_missing_clip_is_dark_and_reported() {
        let mut m = Media::default();
        m.attach();
        assert_eq!(m.problem(), None);
        m.clip = "gone".into();
        m.name = "Beach.mp4".into();
        m.attach();
        assert_eq!(at(&m, 0.5, 0.5, 1.0, 0.0), [0.0; 3]);
        assert!(m.problem().unwrap().contains("Beach.mp4"));
    }
}
