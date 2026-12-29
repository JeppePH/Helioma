//! Day simulator: the lights (and so the map) show what they would do at another time of day, on
//! another date or in other weather. What you see is what the lights send, also while simulating. It uses the same functions as
//! the live engine (the scheduler's `active_slot`, the slot's `scene_now`, `shown_scene_at`), so
//! a simulated moment shows exactly what the lights will show then.
//!
//! The simulation lives in memory only and is never saved. It ends by itself
//! [`EXPIRES_AFTER`] after the last change, so a closed window cannot leave the map simulating.

use crate::app::Shared;
use crate::model::Project;
use crate::output::OutputFrame;
use crate::render::Scene;
use crate::schedule::{active_slot, sun_today, SunToday};
use crate::signals::{Signal, Signals};
use crate::state::LightState;
use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A simulation ends this long after its last change (the UI sends a heartbeat while open).
pub const EXPIRES_AFTER: Duration = Duration::from_secs(600);
/// How often the simulated scene is worked out again (signals and slots change slowly; scrubbing
/// and Play also refresh it at once).
const DRAW_EVERY: Duration = Duration::from_millis(100);

/// What to simulate, as the UI sends it.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
pub struct SimRequest {
    /// Local date and time at the site: "2026-06-21T18:30" (seconds optional).
    pub at: String,
    /// Mode to simulate. Absent: the mode the lights run now. Null: no mode (the scene on the
    /// lights, with its signal links).
    #[serde(default, with = "crate::state::double_option")]
    pub mode: Option<Option<String>>,
    /// Signal values to pretend, e.g. `weather.cloud_cover: 90` or `sensor.living_lux: 5`.
    #[serde(default)]
    pub signals: BTreeMap<String, f64>,
    /// Simulate this scene for the canvas only: the strips keep playing Live's choice. Absent:
    /// the simulation is on the strips.
    #[serde(default)]
    pub draft: Option<crate::draft::DraftOf>,
}

/// A running simulation.
#[derive(Debug, Clone)]
pub struct Sim {
    pub request: SimRequest,
    pub at: NaiveDateTime,
    pub until: Instant,
    /// What the simulated moment looks like; the frame loop sends this while it is set.
    pub lights: Option<Arc<SimLights>>,
}

/// The simulated scenes and gains: the house's, and each space's (in the project's order).
#[derive(Debug, Clone, PartialEq)]
pub struct SimLights {
    pub house: Arc<Scene>,
    pub gain: f32,
    /// Per space: its own scene (None: the house's) and its gain.
    pub spaces: Vec<(Option<Arc<Scene>>, f32)>,
    /// Boxes (`x, y, w, h`) of the spaces with their own scene, for the map.
    pub boxes: Vec<([f32; 4], Arc<Scene>)>,
}

impl SimLights {
    /// Colour of a pixel in space `si`, gain included (see `OutputFrame::pixel_places`).
    pub fn sample(
        &self,
        si: usize,
        g: &crate::render::PixelCtx,
        l: &crate::render::PixelCtx,
        t: f64,
    ) -> crate::render::Rgb {
        let (c, k) = match self.spaces.get(si) {
            Some((Some(own), k)) => (own.sample(l, t), *k),
            Some((None, k)) => (self.house.sample(g, t), *k),
            None => (self.house.sample(g, t), self.gain),
        };
        [c[0] * k, c[1] * k, c[2] * k]
    }
}

/// The lights at a simulated moment: the house as `evaluate` gives it, and each space with a
/// scene or mode of its own evaluated the same way. Returns the house's explanation, with the
/// spaces' in `SimView::spaces`.
pub fn sim_lights<Tz: TimeZone>(
    project: &Project,
    light: &LightState,
    real: &Signals,
    req: &SimRequest,
    local: NaiveDateTime,
    tz: &Tz,
) -> (SimView, SimLights) {
    let (mut view, sim_light) = evaluate(project, light, real, req, local, tz);
    let house = Arc::new(crate::app::shown_scene_at(
        &sim_light,
        project,
        &view.signals,
        view.unix,
    ));
    let bound = crate::state::brightness_curve(view.bound_brightness);
    let gain = crate::state::brightness_curve(sim_light.outside_level()) * bound;
    let mut spaces = Vec::with_capacity(project.spaces.len());
    let mut boxes = Vec::new();
    for sp in &project.spaces {
        // `sim_light` has the brightness the house's simulated slot sets.
        let sl = sim_light.space(&sp.id);
        let own_gain = crate::state::brightness_curve(sl.brightness) * bound;
        if !sl.own() {
            spaces.push((None, own_gain));
            continue;
        }
        // The space's own mode (the request's mode is the house's).
        let sreq = SimRequest {
            at: String::new(),
            mode: None,
            signals: req.signals.clone(),
            draft: None,
        };
        let (mut sview, s_light) = evaluate(project, &sl.as_light(light), real, &sreq, local, tz);
        let mut as_house = light.clone();
        as_house.spaces.insert(
            sp.id.clone(),
            crate::state::SpaceLight {
                scene_id: s_light.scene_id.clone(),
                ..sl.clone()
            },
        );
        match crate::app::space_scene_at(&as_house, project, sp, &sview.signals, sview.unix) {
            Some(scene) => {
                let scene = Arc::new(scene);
                boxes.push(([sp.x, sp.y, sp.w, sp.h], scene.clone()));
                let k = crate::state::brightness_curve(s_light.brightness) * bound;
                spaces.push((Some(scene), k));
            }
            None => spaces.push((None, own_gain)),
        }
        sview.signals = Signals::default();
        sview.sun = None;
        view.spaces.insert(sp.id.clone(), sview);
    }
    (
        view,
        SimLights {
            house,
            gain,
            spaces,
            boxes,
        },
    )
}

/// The simulated moment, and why it looks the way it does.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SimView {
    /// "2026-06-21 18:30", local time at the site.
    pub at: String,
    pub unix: i64,
    pub mode: Option<String>,
    pub slot: Option<usize>,
    pub since: Option<String>,
    pub next_slot: Option<usize>,
    pub next_at: Option<String>,
    /// The saved scene shown (None: the free look on the lights).
    pub scene: Option<String>,
    /// The slot shows its other scene because of a signal.
    pub instead: bool,
    /// Brightness, 0..1, before signal links: the house's, or the space's in `spaces`.
    pub brightness: f32,
    /// Factor from signal links on master brightness, on the same perceptual scale.
    pub bound_brightness: f32,
    /// Every signal as the simulated moment sees it.
    pub signals: Signals,
    /// Names of the signals set by hand in the simulation.
    pub pretended: Vec<String>,
    pub sun: Option<SunToday>,
    /// Why the mode cannot run.
    pub problem: Option<String>,
    /// The real lights are off; the simulation shows them on.
    pub off_now: bool,
    /// Seconds until the simulation ends by itself.
    pub expires_in: u64,
    /// Spaces with a scene or mode of their own, by space id (their signals and sun are the
    /// house's).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub spaces: BTreeMap<String, SimView>,
}

/// Parse "2026-06-21T18:30", "2026-06-21T18:30:15" or the same with a space.
pub fn parse_at(s: &str) -> Option<NaiveDateTime> {
    let s = s.trim().replace(' ', "T");
    ["%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M"]
        .iter()
        .find_map(|f| NaiveDateTime::parse_from_str(&s, f).ok())
}

/// The UTC time of a local time; a time that a clock change skips counts as an hour later.
fn to_utc<Tz: TimeZone>(local: NaiveDateTime, tz: &Tz) -> chrono::DateTime<Utc> {
    tz.from_local_datetime(&local)
        .earliest()
        .or_else(|| {
            tz.from_local_datetime(&(local + chrono::Duration::hours(1)))
                .earliest()
        })
        .map(|t| t.with_timezone(&Utc))
        .unwrap_or_else(|| Utc.from_utc_datetime(&local))
}

/// Signals at a simulated moment: today's readings taken as current, the clock and the sun at
/// `utc`, then the values pretended in the request.
pub fn signals_at(
    project: &Project,
    real: &Signals,
    utc: chrono::DateTime<Utc>,
    pretend: &BTreeMap<String, f64>,
) -> Signals {
    let unix = utc.timestamp();
    let mut out: Signals = real
        .iter()
        .map(|(k, s)| {
            let mut s = s.clone();
            s.updated = unix;
            (k.clone(), s)
        })
        .collect();
    for (name, value, source, unit) in crate::weather::clock_signals(project, utc) {
        out.insert(
            name.into(),
            Signal {
                value,
                updated: unix,
                source: source.into(),
                unit: Some(unit.into()),
            },
        );
    }
    // Today's "is it day" reading would be wrong at another hour: follow the simulated sun.
    if let Some(e) = out.get("sun.elevation").map(|s| s.value) {
        let unit = out.get("weather.is_day").and_then(|s| s.unit.clone());
        out.insert(
            "weather.is_day".into(),
            Signal {
                value: if e > -0.833 { 1.0 } else { 0.0 },
                updated: unix,
                source: "sun".into(),
                unit,
            },
        );
    }
    for (name, &value) in pretend.iter().filter(|(_, v)| v.is_finite()) {
        let unit = out.get(name).and_then(|s| s.unit.clone());
        out.insert(
            name.clone(),
            Signal {
                value,
                updated: unix,
                source: "simulated".into(),
                unit,
            },
        );
    }
    out
}

/// What the lights would show at local time `local`: the explanation, and the light state the
/// simulated frame is drawn from.
pub fn evaluate<Tz: TimeZone>(
    project: &Project,
    light: &LightState,
    real: &Signals,
    req: &SimRequest,
    local: NaiveDateTime,
    tz: &Tz,
) -> (SimView, LightState) {
    let utc = to_utc(local, tz);
    let unix = utc.timestamp();
    let signals = signals_at(project, real, utc, &req.signals);
    let mode_id = match &req.mode {
        Some(m) => m.clone(),
        None => light.mode.clone(),
    };
    let mut view = SimView {
        at: local.format("%Y-%m-%d %H:%M").to_string(),
        unix,
        mode: mode_id.clone(),
        brightness: light.brightness,
        pretended: req.signals.keys().cloned().collect(),
        sun: project.site.map(|s| sun_today(s, local.date(), tz)),
        off_now: !light.on,
        scene: light.scene_id.clone(),
        ..Default::default()
    };
    let mut sim_light = light.clone();
    sim_light.on = true;
    let mode = mode_id
        .as_deref()
        .and_then(|id| project.modes.iter().find(|m| m.id == id));
    match (mode_id.as_deref(), mode) {
        (None, _) => {}
        (Some(id), None) => view.problem = Some(format!("mode '{id}' is not in the project")),
        (Some(_), Some(mode)) => {
            let needs_site = mode
                .slots
                .iter()
                .any(|s| matches!(s.start, crate::schedule::Start::Sun { .. }));
            if needs_site && project.site.is_none() {
                view.problem = Some("set the location to use sun times".into());
            }
            match active_slot(mode, project.site, local, tz) {
                None => {
                    view.problem
                        .get_or_insert_with(|| format!("mode {} has no slots", mode.name));
                }
                Some(a) => {
                    let slot = &mode.slots[a.slot];
                    let (scene_now, instead) = slot.scene_now(&signals, unix);
                    let scene_now = if project.scene(scene_now).is_some() {
                        scene_now
                    } else {
                        slot.scene.as_str()
                    };
                    view.slot = Some(a.slot);
                    view.instead = instead;
                    view.since = Some(a.since.format("%Y-%m-%d %H:%M").to_string());
                    view.next_slot = a.next.map(|(i, _)| i);
                    view.next_at = a.next.map(|(_, t)| t.format("%Y-%m-%d %H:%M").to_string());
                    if project.scene(scene_now).is_some() {
                        sim_light.scene_id = Some(scene_now.to_string());
                        view.scene = sim_light.scene_id.clone();
                    }
                    if let Some(b) = slot.brightness {
                        sim_light.set_brightness_following(b, slot.fade);
                    }
                }
            }
        }
    }
    view.brightness = sim_light.brightness;
    view.bound_brightness = crate::signals::brightness_factor(&project.bindings, &signals, unix);
    view.signals = signals;
    (view, sim_light)
}

/// One coloured band on the day scrubber: a slot from `from` to `to` (minutes after midnight).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Band {
    pub slot: usize,
    pub scene: String,
    pub from: u32,
    pub to: u32,
}

/// The day at a glance for the scrubber: sun times and which slot runs when.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Timeline {
    pub date: String,
    pub mode: Option<String>,
    pub sun: Option<SunToday>,
    pub bands: Vec<Band>,
}

pub fn timeline<Tz: TimeZone>(
    project: &Project,
    mode_id: Option<&str>,
    date: NaiveDate,
    tz: &Tz,
) -> Timeline {
    let mut bands: Vec<Band> = Vec::new();
    if let Some(mode) = mode_id.and_then(|id| project.modes.iter().find(|m| m.id == id)) {
        let midnight = date.and_hms_opt(0, 0, 0).unwrap_or_default();
        for minute in 0..1440u32 {
            let t = midnight + chrono::Duration::minutes(minute as i64);
            let Some(a) = active_slot(mode, project.site, t, tz) else {
                continue;
            };
            match bands.last_mut() {
                Some(b) if b.slot == a.slot && b.to == minute => b.to = minute + 1,
                _ => bands.push(Band {
                    slot: a.slot,
                    scene: mode.slots[a.slot].scene.clone(),
                    from: minute,
                    to: minute + 1,
                }),
            }
        }
    }
    Timeline {
        date: date.format("%Y-%m-%d").to_string(),
        mode: mode_id.map(str::to_string),
        sun: project.site.map(|s| sun_today(s, date, tz)),
        bands,
    }
}

/// Steps in the day at a glance: every 5 minutes.
pub const GLANCE_STEP_MIN: u32 = 5;
/// Pixels sampled per zone for the day at a glance.
const GLANCE_SAMPLES: usize = 20;

/// What to draw in the day at a glance: a date, and the mode and weather of the simulation.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
pub struct GlanceRequest {
    /// "2026-06-21"
    pub date: String,
    #[serde(default, with = "crate::state::double_option")]
    pub mode: Option<Option<String>>,
    #[serde(default)]
    pub signals: BTreeMap<String, f64>,
}

/// One zone's colour through the day.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GlanceRow {
    /// Zone id; None for strips in no zone.
    pub zone: Option<String>,
    pub name: String,
    /// `rrggbb` per step, as the lights would show it (brightness included).
    pub colors: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Glance {
    pub date: String,
    pub step_minutes: u32,
    pub rows: Vec<GlanceRow>,
}

/// The whole day of the house in one picture: each zone's average colour every
/// [`GLANCE_STEP_MIN`] minutes, from a few pixels per zone. Runs the same evaluation as the
/// simulator; meant for a blocking thread, never the frame loop.
pub fn glance<Tz: TimeZone>(
    project: &Project,
    light: &LightState,
    real: &Signals,
    req: &GlanceRequest,
    date: NaiveDate,
    tz: &Tz,
) -> Glance {
    let frame = OutputFrame::new(project);
    // A few pixels per zone, spread over its strips; strips without a zone form one more row.
    type Place = (usize, crate::render::PixelCtx, crate::render::PixelCtx);
    let mut groups: Vec<(Option<String>, String, Vec<Place>)> = project
        .zones
        .iter()
        .map(|z| (Some(z.id.clone()), z.name.clone(), Vec::new()))
        .collect();
    groups.push((None, "No zone".into(), Vec::new()));
    let index_of = |zone: u32| {
        project
            .zones
            .iter()
            .position(|z| crate::render::zone_hash(&z.id) == zone)
            .unwrap_or(project.zones.len())
    };
    let mut all: Vec<Vec<Place>> = vec![Vec::new(); groups.len()];
    for (si, g, l) in frame.pixel_places() {
        all[index_of(g.zone)].push((si, *g, *l));
    }
    for (g, pixels) in groups.iter_mut().zip(all) {
        let step = (pixels.len() / GLANCE_SAMPLES).max(1);
        g.2 = pixels
            .into_iter()
            .step_by(step)
            .take(GLANCE_SAMPLES)
            .collect();
    }
    groups.retain(|g| !g.2.is_empty());

    let midnight = date.and_hms_opt(0, 0, 0).unwrap_or_default();
    let sim_req = SimRequest {
        at: String::new(),
        mode: req.mode.clone(),
        signals: req.signals.clone(),
        draft: None,
    };
    let mut colors: Vec<String> = vec![String::new(); groups.len()];
    for minute in (0..1440).step_by(GLANCE_STEP_MIN as usize) {
        let local = midnight + chrono::Duration::minutes(minute as i64);
        let (_, lights) = sim_lights(project, light, real, &sim_req, local, tz);
        for (g, out) in groups.iter().zip(colors.iter_mut()) {
            let mut sum = [0.0f32; 3];
            for (si, gp, lp) in &g.2 {
                let c = lights.sample(*si, gp, lp, 0.0);
                for k in 0..3 {
                    sum[k] += c[k].clamp(0.0, 1.0);
                }
            }
            let n = g.2.len() as f32;
            let [r, gr, b] = sum.map(|v| crate::render::to_u8(v / n));
            out.push_str(&format!("{r:02x}{gr:02x}{b:02x}"));
        }
    }
    Glance {
        date: date.format("%Y-%m-%d").to_string(),
        step_minutes: GLANCE_STEP_MIN,
        rows: groups
            .into_iter()
            .zip(colors)
            .map(|((zone, name, _), colors)| GlanceRow { zone, name, colors })
            .collect(),
    }
}

/// The lights to simulate: Live's choice, with the scene open in Scenes in its place.
pub fn light_now(shared: &Shared, project: &Project) -> LightState {
    let draft = shared
        .sim
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|s| s.request.draft.as_ref().map(|d| d.as_preview()));
    let editor = draft.or_else(|| shared.editor.borrow().clone());
    crate::editor::for_simulation(&shared.light.borrow(), editor.as_ref(), project)
}

/// Evaluate the running simulation (if any) in the project's time zone.
pub fn view_now(shared: &Shared) -> Option<(SimView, SimLights)> {
    let (req, at, until) = {
        let g = shared.sim.lock().unwrap();
        let s = g.as_ref()?;
        (s.request.clone(), s.at, s.until)
    };
    let project = shared.project.borrow().clone();
    let light = light_now(shared, &project);
    let real = shared.signals.borrow().clone();
    let (mut view, lights) = match crate::schedule::site_tz(&project) {
        Some(tz) => sim_lights(&project, &light, &real, &req, at, &tz),
        None => sim_lights(&project, &light, &real, &req, at, &chrono::Local),
    };
    view.expires_in = until.saturating_duration_since(Instant::now()).as_secs();
    Some((view, lights))
}

/// Start or change the simulation. Every call also restarts the expiry clock.
pub fn set(shared: &Shared, request: SimRequest) -> Result<SimView, String> {
    let at = parse_at(&request.at).ok_or_else(|| {
        format!(
            "'{}' is not a date and time like 2026-06-21T18:30",
            request.at
        )
    })?;
    {
        let mut sim = shared.sim.lock().unwrap();
        // Keep the last moment on until the new one is worked out, so scrubbing never blinks.
        let lights = sim
            .take()
            .filter(|s| s.request.draft == request.draft)
            .and_then(|s| s.lights);
        *sim = Some(Sim {
            request,
            at,
            until: Instant::now() + EXPIRES_AFTER,
            lights,
        });
    }
    let view = refresh(shared);
    shared.sim_on.store(true, Ordering::Relaxed);
    Ok(view.unwrap_or_default())
}

/// Work out the simulated scene and gain for the frame loop. Returns the explanation.
fn refresh(shared: &Shared) -> Option<SimView> {
    let (view, lights) = view_now(shared)?;
    if let Some(s) = shared.sim.lock().unwrap().as_mut() {
        s.lights = Some(Arc::new(lights));
    }
    Some(view)
}

/// The simulated lights while a simulation runs (read by the frame loop each frame).
pub fn on_lights(shared: &Shared) -> Option<Arc<SimLights>> {
    if !shared.sim_on.load(Ordering::Relaxed) {
        return None;
    }
    strips_lights(shared)
}

/// The simulated lights, when the simulation is meant for the strips.
fn strips_lights(shared: &Shared) -> Option<Arc<SimLights>> {
    let g = shared.sim.lock().unwrap();
    let s = g.as_ref().filter(|s| s.request.draft.is_none())?;
    s.lights.clone()
}

/// The simulated lights of the scene `of`, when it is simulated for the canvas only.
pub fn draft_lights(shared: &Shared, of: &crate::draft::DraftOf) -> Option<SimLights> {
    let g = shared.sim.lock().unwrap();
    let s = g
        .as_ref()
        .filter(|s| s.request.draft.as_ref() == Some(of))?;
    s.lights.as_deref().cloned()
}

pub fn stop(shared: &Shared) {
    *shared.sim.lock().unwrap() = None;
    shared.sim_on.store(false, Ordering::Relaxed);
}

/// The scene the map should draw under the LEDs: the simulated one while simulating.
pub fn content_scene(shared: &Shared) -> Arc<Scene> {
    if let Some(l) = strips_lights(shared) {
        return l.house.clone();
    }
    shared.shown.lock().unwrap().clone()
}

/// The spaces the map should draw with scenes of their own: boxes (`x, y, w, h`) and scenes.
pub fn content_spaces(shared: &Shared) -> Vec<([f32; 4], Arc<Scene>)> {
    if let Some(l) = strips_lights(shared) {
        return l.boxes.clone();
    }
    shared.shown_spaces.lock().unwrap().clone()
}

/// Keeps the simulated scene up to date (project, light or signal changes) and ends a
/// simulation nobody has asked for in [`EXPIRES_AFTER`], so the house never stays in a simulated
/// time.
pub async fn run_simulation(shared: Arc<Shared>) {
    let mut ticker = tokio::time::interval(DRAW_EVERY);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticker.tick().await;
        let expired = shared
            .sim
            .lock()
            .unwrap()
            .as_ref()
            .map(|s| Instant::now() >= s.until);
        match expired {
            None => continue,
            Some(true) => {
                tracing::info!("day simulator ended (no change for 10 minutes)");
                stop(&shared);
            }
            Some(false) => {
                refresh(&shared);
            }
        }
    }
}
