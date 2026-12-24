//! The scene open in Scenes, drawn for the canvas only.
//!
//! Opening a scene in Scenes leaves the strips alone until "Show on strips" is pressed (see
//! [`crate::editor`]). Until then the canvas asks here what the strips would show with that scene
//! on them: the same scene, links, brightness and wiring as the frame loop uses, rendered when
//! asked for and never sent. Nothing here runs in, or waits on, the frame loop.

use crate::app::{Preview, Shared};
use crate::editor::{with_preview, Preview as Borrowed};
use crate::model::Project;
use crate::output::OutputFrame;
use crate::render::{carry_motion, keep_motion, Scene};
use crate::signals::Signals;
use crate::sim::SimLights;
use crate::state::{brightness_curve, LightState};
use serde::Deserialize;
use std::sync::Arc;
use std::time::Instant;

/// Which scene to draw, and where: a space, or the house (every space that follows it).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct DraftOf {
    pub scene_id: String,
    #[serde(default)]
    pub space: Option<String>,
}

impl DraftOf {
    /// The draft as a preview on the lights would be, to work out what it looks like there.
    pub fn as_preview(&self) -> Borrowed {
        Borrowed {
            space: self.space.clone(),
            scene_id: Some(self.scene_id.clone()),
            mode: None,
            from: "scenes",
            until: Instant::now(),
        }
    }
}

/// The last picture drawn, kept so patterns run on smoothly from one request to the next.
#[derive(Default)]
pub struct Canvas {
    of: Option<DraftOf>,
    lights: Option<SimLights>,
    /// Pixels laid out for this project.
    frame: Option<(Arc<Project>, OutputFrame)>,
}

/// What the strips would show now under `light`, without the fades.
pub fn lights_now(
    project: &Project,
    light: &LightState,
    signals: &Signals,
    unix: i64,
) -> SimLights {
    let bound = brightness_curve(crate::signals::brightness_factor(
        &project.bindings,
        signals,
        unix,
    ));
    let gain = brightness_curve(light.level()) * bound;
    let own_base = if light.on { bound } else { 0.0 };
    let mut spaces = Vec::with_capacity(project.spaces.len());
    let mut boxes = Vec::new();
    for sp in &project.spaces {
        let level = brightness_curve(light.space(&sp.id).level());
        match crate::app::space_scene_at(light, project, sp, signals, unix) {
            Some(scene) => {
                let scene = Arc::new(scene);
                boxes.push(([sp.x, sp.y, sp.w, sp.h], scene.clone()));
                spaces.push((Some(scene), own_base * level));
            }
            None => spaces.push((None, gain * level)),
        }
    }
    SimLights {
        house: Arc::new(crate::app::shown_scene_at(light, project, signals, unix)),
        gain,
        spaces,
        boxes,
    }
}

/// Let the patterns in `next` run on from `prev`, as the frame loop does after an edit.
fn carry(next: &mut Arc<Scene>, prev: Option<&Arc<Scene>>, t: f64) {
    let mut scene = (**next).clone();
    if let Some(p) = prev {
        keep_motion(&mut scene, p);
        if scene == **p {
            *next = p.clone();
            return;
        }
    }
    carry_motion(&mut scene, prev.map(|p| &**p), t);
    *next = Arc::new(scene);
}

impl Canvas {
    /// Bring the lights up to date for `of`.
    fn update(&mut self, shared: &Shared, project: &Project, of: &DraftOf, t: f64) -> SimLights {
        // While the day simulator runs for this scene, its moment is the one to draw.
        let mut next = crate::sim::draft_lights(shared, of).unwrap_or_else(|| {
            let light = with_preview(&shared.light.borrow(), Some(&of.as_preview()), project);
            let signals = shared.smooth.lock().unwrap().clone();
            lights_now(project, &light, &signals, chrono::Utc::now().timestamp())
        });
        let prev = self.lights.take().filter(|_| self.of.as_ref() == Some(of));
        carry(&mut next.house, prev.as_ref().map(|p| &p.house), t);
        let mut own = Vec::with_capacity(next.boxes.len());
        for (i, (scene, _)) in next.spaces.iter_mut().enumerate() {
            let Some(scene) = scene else { continue };
            let before = prev.as_ref().and_then(|p| p.spaces.get(i)?.0.as_ref());
            carry(scene, before, t);
            own.push(scene.clone());
        }
        for (b, scene) in next.boxes.iter_mut().zip(own) {
            b.1 = scene;
        }
        self.of = Some(of.clone());
        self.lights = Some(next.clone());
        next
    }

    /// The colour of every pixel with `of` on the strips (see [`Preview::encode`]).
    pub fn pixels(&mut self, shared: &Shared, of: &DraftOf) -> Vec<u8> {
        let project = shared.project.borrow().clone();
        let t = shared.started.elapsed().as_secs_f64();
        let lights = self.update(shared, &project, of, t);
        if !matches!(&self.frame, Some((p, _)) if Arc::ptr_eq(p, &project)) {
            self.frame = Some((project.clone(), OutputFrame::new(&project)));
        }
        let Some((_, frame)) = self.frame.as_mut() else {
            return Vec::new();
        };
        for i in 0..frame.zone_ids.len() {
            let level = shared.light.borrow().zone(&frame.zone_ids[i]).level();
            frame.set_zone_gain(i, brightness_curve(level));
        }
        frame.render_with(|si, g, l, t| lights.sample(si, g, l, t), t, 1.0, None);
        let mut out = Preview::default();
        out.update(frame);
        out.encode()
    }

    /// The scenes to draw under the LEDs: the house's, and the spaces' with one of their own.
    pub fn scenes(&mut self, shared: &Shared, of: &DraftOf) -> SimLights {
        let project = shared.project.borrow().clone();
        let t = shared.started.elapsed().as_secs_f64();
        self.update(shared, &project, of, t)
    }
}
