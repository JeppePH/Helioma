//! Signals (live numbers from weather, the sun and sensors) and bindings that let them steer the
//! light: master brightness, a layer's opacity or a layer's colour temperature. A mode slot can
//! also show another scene while a signal is above or below a value. Still a scheduler, not a
//! rules engine (decision 0002).

use crate::render::{Generator, Scene};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The latest value of one signal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Signal {
    pub value: f64,
    /// Unix seconds of the last update.
    pub updated: i64,
    /// Where it came from: "weather", "sun", "mqtt" or "http".
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// All signals by name, e.g. `weather.cloud_cover`, `sun.elevation`, `sensor.living_lux`.
pub type Signals = BTreeMap<String, Signal>;

/// A signal older than this is treated as missing (a sensor that went quiet must not hold the
/// light in an odd state forever).
pub const STALE_AFTER_S: i64 = 3 * 3600;

pub fn fresh(signals: &Signals, name: &str, now: i64) -> Option<f64> {
    signals
        .get(name)
        .filter(|s| now - s.updated <= STALE_AFTER_S && s.value.is_finite())
        .map(|s| s.value)
}

/// Signals that go round in a circle, with their period: the clock (24 h) and the wind
/// direction (360°), so 350° → 10° glides through north and curves join across it.
pub fn wrap_of(signal: &str) -> Option<f64> {
    match signal {
        "time.hour" => Some(24.0),
        "weather.wind_direction" => Some(360.0),
        _ => None,
    }
}

/// Piecewise-linear curve through `points` (x, y), in any order. Outside the points the end
/// values hold; with `wrap` (e.g. 24 h) the last point joins the first across the wrap, so
/// "22:00 → 2000 K, 06:00 → 2200 K" also covers midnight.
pub fn curve(points: &[[f64; 2]], v: f64, wrap: Option<f64>) -> f64 {
    let mut pts: Vec<[f64; 2]> = points
        .iter()
        .copied()
        .filter(|p| p[0].is_finite() && p[1].is_finite())
        .map(|[x, y]| match wrap {
            Some(w) => [x.rem_euclid(w), y],
            None => [x, y],
        })
        .collect();
    if pts.is_empty() {
        return 0.0;
    }
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let (first, last) = (pts[0], pts[pts.len() - 1]);
    let v = match wrap {
        Some(w) => v.rem_euclid(w),
        None => v,
    };
    let lerp = |a: [f64; 2], b: [f64; 2], x: f64| {
        let span = b[0] - a[0];
        if span.abs() < 1e-12 {
            b[1]
        } else {
            a[1] + (b[1] - a[1]) * ((x - a[0]) / span)
        }
    };
    if v < first[0] || v >= last[0] {
        return match wrap {
            // Between the last point and the first one of the next turn.
            Some(w) if pts.len() > 1 => {
                let x = if v < first[0] { v + w } else { v };
                lerp(last, [first[0] + w, first[1]], x)
            }
            _ if v < first[0] => first[1],
            _ => last[1],
        };
    }
    for pair in pts.windows(2) {
        if v >= pair[0][0] && v < pair[1][0] {
            return lerp(pair[0], pair[1], v);
        }
    }
    last[1]
}

/// Seconds a signal's change takes to show fully on the lights, by source. The clock and the sun
/// change smoothly already; weather jumps every 10 minutes, so it glides for longest.
pub fn glide_seconds(source: &str) -> f64 {
    match source {
        "clock" | "sun" => 0.0,
        "weather" => 120.0,
        _ => 4.0,
    }
}

/// Signals as the lights see them: each value eases towards the latest reading instead of
/// jumping, so a weather update or a noisy sensor never makes a visible step.
#[derive(Debug, Default, Clone)]
pub struct Glide {
    pub smooth: Signals,
}

impl Glide {
    /// Move every value `dt` seconds towards `raw`. Returns true while any value is still moving.
    pub fn step(&mut self, raw: &Signals, dt: f64) -> bool {
        self.smooth.retain(|k, _| raw.contains_key(k));
        let mut moving = false;
        for (name, sig) in raw {
            let tau = glide_seconds(&sig.source);
            match self.smooth.get_mut(name) {
                Some(s) if tau > 0.0 && s.value.is_finite() && sig.value.is_finite() => {
                    let mut diff = sig.value - s.value;
                    if let Some(w) = wrap_of(name) {
                        diff = (diff + w / 2.0).rem_euclid(w) - w / 2.0;
                    }
                    // Linear-ish ease: an exponential approach that also finishes.
                    let k = (dt / tau * 3.0).min(1.0);
                    let step = diff * k;
                    if diff.abs() <= 1e-3 * sig.value.abs().max(1.0) || step.abs() >= diff.abs() {
                        s.value = sig.value;
                    } else {
                        s.value += step;
                        if let Some(w) = wrap_of(name) {
                            s.value = s.value.rem_euclid(w);
                        }
                        moving = true;
                    }
                    s.updated = sig.updated;
                    s.source.clone_from(&sig.source);
                    s.unit.clone_from(&sig.unit);
                }
                _ => {
                    self.smooth.insert(name.clone(), sig.clone());
                }
            }
        }
        moving
    }
}

/// A sensor read from MQTT.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SensorInput {
    /// Signal name without the `sensor.` prefix.
    pub id: String,
    pub name: String,
    pub topic: String,
    /// For JSON payloads: the field holding the number, dotted for nested (`"sensor.lux"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// Read a number from an MQTT payload: a plain number, ON/OFF/true/false, or a JSON object
/// with `field`.
pub fn parse_payload(payload: &[u8], field: Option<&str>) -> Option<f64> {
    let text = std::str::from_utf8(payload).ok()?.trim();
    if let Some(field) = field.filter(|f| !f.is_empty()) {
        let root: serde_json::Value = serde_json::from_str(text).ok()?;
        let mut v = &root;
        for key in field.split('.') {
            v = v.get(key)?;
        }
        return value_number(v);
    }
    match text.to_ascii_lowercase().as_str() {
        "on" | "true" | "open" | "detected" | "home" => return Some(1.0),
        "off" | "false" | "closed" | "clear" | "not_home" | "away" => return Some(0.0),
        _ => {}
    }
    text.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn value_number(v: &serde_json::Value) -> Option<f64> {
    match v {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        serde_json::Value::String(s) => parse_payload(s.as_bytes(), None),
        _ => None,
    }
}

/// What a binding steers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    /// Multiplies the master brightness (output 0..1).
    Brightness,
    /// Sets a layer's opacity (output 0..1).
    LayerOpacity { scene: String, layer: String },
    /// Sets the colour temperature of a Kelvin layer (output in kelvin).
    LayerKelvin { scene: String, layer: String },
}

/// Maps a signal from `in_min..in_max` to `out_min..out_max` (clamped; reversed ranges invert).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Binding {
    pub id: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    pub signal: String,
    pub target: Target,
    pub in_min: f64,
    pub in_max: f64,
    pub out_min: f64,
    pub out_max: f64,
    /// A day curve instead of the straight range: points (signal value, output). Two or more
    /// points replace `in_*`/`out_*`. Points on `time.hour` wrap round midnight.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<[f64; 2]>,
}

fn yes() -> bool {
    true
}

impl Binding {
    pub fn map(&self, v: f64) -> f64 {
        if self.points.len() >= 2 {
            return curve(&self.points, v, wrap_of(&self.signal));
        }
        let span = self.in_max - self.in_min;
        let k = if span.abs() < 1e-12 {
            if v >= self.in_max {
                1.0
            } else {
                0.0
            }
        } else {
            ((v - self.in_min) / span).clamp(0.0, 1.0)
        };
        self.out_min + (self.out_max - self.out_min) * k
    }

    /// The output now, or None when the binding is off or its signal is missing or stale.
    pub fn output(&self, signals: &Signals, now: i64) -> Option<f64> {
        if !self.enabled {
            return None;
        }
        fresh(signals, &self.signal, now).map(|v| self.map(v))
    }
}

/// Master brightness factor from all brightness bindings (multiplied; 1 when there are none).
pub fn brightness_factor(bindings: &[Binding], signals: &Signals, now: i64) -> f32 {
    bindings
        .iter()
        .filter(|b| b.target == Target::Brightness)
        .filter_map(|b| b.output(signals, now))
        .fold(1.0, |acc, v| acc * v.clamp(0.0, 1.0)) as f32
}

/// `scene` (saved as `scene_id`) with layer bindings applied. Returns None when no binding
/// touches it, so the caller can keep the original without copying.
pub fn bound_scene(
    scene: &Scene,
    scene_id: Option<&str>,
    bindings: &[Binding],
    signals: &Signals,
    now: i64,
) -> Option<Scene> {
    let id = scene_id?;
    let mut out: Option<Scene> = None;
    for b in bindings {
        let (s, layer) = match &b.target {
            Target::LayerOpacity { scene, layer } | Target::LayerKelvin { scene, layer } => {
                (scene, layer)
            }
            Target::Brightness => continue,
        };
        if s != id {
            continue;
        }
        let Some(v) = b.output(signals, now) else {
            continue;
        };
        let sc = out.get_or_insert_with(|| scene.clone());
        let Some(l) = sc.layers.iter_mut().find(|l| &l.id == layer) else {
            continue;
        };
        match (&b.target, &mut l.generator) {
            (Target::LayerOpacity { .. }, _) => l.opacity = v.clamp(0.0, 1.0) as f32,
            (Target::LayerKelvin { .. }, Generator::Kelvin { kelvin }) => {
                *kelvin = v.clamp(1000.0, 12000.0) as f32
            }
            _ => {}
        }
    }
    out
}

/// One setting of a layer following a signal: the signal's range `in_min..in_max` maps onto
/// `out_min..out_max` of the setting (clamped at the ends). `param` is `opacity` or the name of a
/// number in the layer's generator, e.g. `kelvin`, `speed`, `density`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Follow {
    pub param: String,
    pub signal: String,
    pub in_min: f64,
    pub in_max: f64,
    pub out_min: f64,
    pub out_max: f64,
    /// A curve instead of the straight range; see [`Binding::points`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<[f64; 2]>,
}

impl Follow {
    fn value(&self, signals: &Signals, now: i64) -> Option<f64> {
        let b = Binding {
            id: String::new(),
            enabled: true,
            signal: self.signal.clone(),
            target: Target::Brightness,
            in_min: self.in_min,
            in_max: self.in_max,
            out_min: self.out_min,
            out_max: self.out_max,
            points: self.points.clone(),
        };
        b.output(signals, now)
    }
}

/// `scene` with every layer's follows applied. None when nothing follows a fresh signal, so the
/// caller can keep the original without copying.
pub fn followed_scene(scene: &Scene, signals: &Signals, now: i64) -> Option<Scene> {
    let mut out: Option<Scene> = None;
    for (i, layer) in scene.layers.iter().enumerate() {
        for f in &layer.follow {
            let Some(v) = f.value(signals, now) else {
                continue;
            };
            let sc = out.get_or_insert_with(|| scene.clone());
            set_param(&mut sc.layers[i], &f.param, v);
        }
    }
    out
}

/// Set a number on a layer: its opacity, or a top-level number of its generator.
pub fn set_param(layer: &mut crate::render::Layer, param: &str, v: f64) {
    if param == "opacity" {
        layer.opacity = v.clamp(0.0, 1.0) as f32;
        return;
    }
    let v = if param == "kelvin" {
        v.clamp(1000.0, 12000.0)
    } else {
        v
    };
    let Ok(mut json) = serde_json::to_value(&layer.generator) else {
        return;
    };
    match json.get_mut(param) {
        Some(slot) if slot.is_number() => *slot = serde_json::json!(v),
        _ => return,
    }
    if let Ok(g) = serde_json::from_value(json) {
        layer.generator = g;
    }
}

/// Old project files kept layer bindings in `bindings`; they now live on the layer as follows.
/// Moves them there (for every scene) and keeps only brightness bindings in the list.
pub fn migrate_layer_bindings(project: &mut crate::model::Project) {
    let mut keep = Vec::new();
    for b in std::mem::take(&mut project.bindings) {
        let (scene, layer, param) = match &b.target {
            Target::LayerOpacity { scene, layer } => (scene, layer, "opacity"),
            Target::LayerKelvin { scene, layer } => (scene, layer, "kelvin"),
            Target::Brightness => {
                keep.push(b);
                continue;
            }
        };
        if !b.enabled {
            continue;
        }
        if let Some(l) = project
            .scenes
            .iter_mut()
            .filter(|s| &s.id == scene)
            .flat_map(|s| s.scene.layers.iter_mut())
            .find(|l| &l.id == layer)
        {
            l.follow.push(Follow {
                param: param.into(),
                signal: b.signal.clone(),
                in_min: b.in_min,
                in_max: b.in_max,
                out_min: b.out_min,
                out_max: b.out_max,
                points: b.points.clone(),
            });
        }
    }
    project.bindings = keep;
}

/// A slot's other scene while a signal is above or below a value, e.g. "if cloud cover is
/// above 80 %, show Cozy".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Instead {
    pub signal: String,
    pub above: bool,
    pub value: f64,
    pub scene: String,
}

impl Instead {
    /// True when the condition holds. A missing or stale signal never switches.
    pub fn holds(&self, signals: &Signals, now: i64) -> bool {
        match fresh(signals, &self.signal, now) {
            Some(v) if self.above => v > self.value,
            Some(v) => v < self.value,
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::Layer;

    fn sig(v: f64, updated: i64) -> Signal {
        Signal {
            value: v,
            updated,
            source: "http".into(),
            unit: None,
        }
    }

    #[test]
    fn payloads() {
        assert_eq!(parse_payload(b" 21.5 ", None), Some(21.5));
        assert_eq!(parse_payload(b"ON", None), Some(1.0));
        assert_eq!(parse_payload(b"nope", None), None);
        let j = br#"{"illuminance": 320, "battery": {"level": 80}, "occupancy": true}"#;
        assert_eq!(parse_payload(j, Some("illuminance")), Some(320.0));
        assert_eq!(parse_payload(j, Some("battery.level")), Some(80.0));
        assert_eq!(parse_payload(j, Some("occupancy")), Some(1.0));
        assert_eq!(parse_payload(j, Some("missing")), None);
    }

    fn binding(target: Target, range: (f64, f64, f64, f64)) -> Binding {
        Binding {
            id: "b".into(),
            enabled: true,
            signal: "sensor.lux".into(),
            target,
            in_min: range.0,
            in_max: range.1,
            out_min: range.2,
            out_max: range.3,
            points: vec![],
        }
    }

    #[test]
    fn brightness_follows_a_fresh_signal_only() {
        // More daylight in the room: dimmer LEDs.
        let b = vec![binding(Target::Brightness, (0.0, 500.0, 1.0, 0.2))];
        let mut s = Signals::new();
        assert_eq!(brightness_factor(&b, &s, 100), 1.0);
        s.insert("sensor.lux".into(), sig(250.0, 100));
        assert!((brightness_factor(&b, &s, 100) - 0.6).abs() < 1e-6);
        s.insert("sensor.lux".into(), sig(9000.0, 100));
        assert!((brightness_factor(&b, &s, 100) - 0.2).abs() < 1e-6);
        // Stale: ignored.
        assert_eq!(brightness_factor(&b, &s, 100 + STALE_AFTER_S + 1), 1.0);
    }

    #[test]
    fn layer_bindings_change_only_their_scene() {
        let scene = Scene {
            layers: vec![Layer {
                id: "white".into(),
                ..Layer::default()
            }],
        };
        let target = |s: &str| Target::LayerKelvin {
            scene: s.into(),
            layer: "white".into(),
        };
        let b = vec![
            binding(target("day"), (0.0, 100.0, 5000.0, 3000.0)),
            binding(
                Target::LayerOpacity {
                    scene: "day".into(),
                    layer: "white".into(),
                },
                (0.0, 100.0, 1.0, 0.5),
            ),
        ];
        let mut s = Signals::new();
        s.insert("sensor.lux".into(), sig(100.0, 0));
        let out = bound_scene(&scene, Some("day"), &b, &s, 0).unwrap();
        assert_eq!(
            out.layers[0].generator,
            Generator::Kelvin { kelvin: 3000.0 }
        );
        assert_eq!(out.layers[0].opacity, 0.5);
        assert!(bound_scene(&scene, Some("night"), &b, &s, 0).is_none());
        assert!(bound_scene(&scene, None, &b, &s, 0).is_none());
    }

    #[test]
    fn follows_set_any_number_of_a_layer() {
        let scene = Scene {
            layers: vec![Layer {
                id: "sparkle".into(),
                generator: Generator::Sparkle(Default::default()),
                follow: vec![
                    Follow {
                        param: "density".into(),
                        signal: "sensor.lux".into(),
                        in_min: 0.0,
                        in_max: 100.0,
                        out_min: 0.0,
                        out_max: 0.4,
                        points: vec![],
                    },
                    Follow {
                        param: "opacity".into(),
                        signal: "sensor.lux".into(),
                        in_min: 0.0,
                        in_max: 100.0,
                        out_min: 1.0,
                        out_max: 0.5,
                        points: vec![],
                    },
                ],
                ..Layer::default()
            }],
        };
        let mut s = Signals::new();
        assert!(followed_scene(&scene, &s, 0).is_none());
        s.insert("sensor.lux".into(), sig(50.0, 0));
        let out = followed_scene(&scene, &s, 0).unwrap();
        match &out.layers[0].generator {
            Generator::Sparkle(sp) => assert!((sp.density - 0.2).abs() < 1e-6),
            g => panic!("{g:?}"),
        }
        assert_eq!(out.layers[0].opacity, 0.75);
    }

    #[test]
    fn old_layer_bindings_move_onto_the_layer() {
        let mut p = crate::model::Project::empty();
        p.scenes.push(crate::schedule::SavedScene {
            id: "day".into(),
            name: "Day".into(),
            scene: Scene {
                layers: vec![Layer {
                    id: "white".into(),
                    ..Layer::default()
                }],
            },
        });
        p.bindings = vec![
            binding(
                Target::LayerKelvin {
                    scene: "day".into(),
                    layer: "white".into(),
                },
                (0.0, 100.0, 5000.0, 3000.0),
            ),
            binding(Target::Brightness, (0.0, 1.0, 1.0, 0.5)),
        ];
        migrate_layer_bindings(&mut p);
        assert_eq!(p.bindings.len(), 1);
        assert_eq!(p.scenes[0].scene.layers[0].follow[0].param, "kelvin");
    }

    #[test]
    fn instead_needs_a_fresh_signal() {
        let i = Instead {
            signal: "weather.cloud_cover".into(),
            above: true,
            value: 80.0,
            scene: "cozy".into(),
        };
        let mut s = Signals::new();
        assert!(!i.holds(&s, 0));
        s.insert("weather.cloud_cover".into(), sig(95.0, 0));
        assert!(i.holds(&s, 0));
        assert!(!i.holds(&s, STALE_AFTER_S + 1));
    }

    #[test]
    fn curves_interpolate_and_hold_their_ends() {
        let pts = [[10.0, 100.0], [0.0, 0.0], [20.0, 50.0]];
        assert_eq!(curve(&pts, -5.0, None), 0.0);
        assert_eq!(curve(&pts, 5.0, None), 50.0);
        assert_eq!(curve(&pts, 15.0, None), 75.0);
        assert_eq!(curve(&pts, 99.0, None), 50.0);
    }

    #[test]
    fn clock_curves_wrap_round_midnight() {
        // 22:00 → 2000 K, 06:00 → 2200 K, 12:00 → 5000 K.
        let pts = [[6.0, 2200.0], [12.0, 5000.0], [22.0, 2000.0]];
        let at = |h| curve(&pts, h, Some(24.0));
        assert_eq!(at(9.0), 3600.0);
        assert!((at(2.0) - 2100.0).abs() < 1e-9);
        assert!((at(23.0) - 2025.0).abs() < 1e-9);
        assert_eq!(at(22.0), 2000.0);
        assert_eq!(at(6.0), 2200.0);
        // A follow on time.hour with points uses the curve.
        let f = Follow {
            param: "kelvin".into(),
            signal: "time.hour".into(),
            in_min: 0.0,
            in_max: 1.0,
            out_min: 0.0,
            out_max: 1.0,
            points: pts.to_vec(),
        };
        let mut s = Signals::new();
        s.insert("time.hour".into(), sig(2.0, 0));
        assert!((f.value(&s, 0).unwrap() - 2100.0).abs() < 1e-9);
    }

    #[test]
    fn wind_direction_glides_through_north() {
        let mut raw = Signals::new();
        let wind = |v| Signal {
            source: "weather".into(),
            ..sig(v, 0)
        };
        raw.insert("weather.wind_direction".into(), wind(350.0));
        let mut g = Glide::default();
        g.step(&raw, 0.0);
        raw.insert("weather.wind_direction".into(), wind(10.0));
        g.step(&raw, 20.0);
        let v = g.smooth["weather.wind_direction"].value;
        // Turning the short way: past 350 towards 360/0, never down through 180.
        assert!(!(10.0..=350.0).contains(&v), "{v}");
        for _ in 0..100 {
            g.step(&raw, 20.0);
        }
        assert_eq!(g.smooth["weather.wind_direction"].value, 10.0);
        // A curve over direction joins across north.
        let pts = [[90.0, 0.0], [270.0, 100.0]];
        assert_eq!(curve(&pts, 0.0, wrap_of("weather.wind_direction")), 50.0);
    }

    #[test]
    fn weather_glides_and_clock_snaps() {
        let mut raw = Signals::new();
        raw.insert(
            "weather.cloud_cover".into(),
            Signal {
                source: "weather".into(),
                ..sig(0.0, 0)
            },
        );
        raw.insert(
            "time.hour".into(),
            Signal {
                source: "clock".into(),
                ..sig(23.9, 0)
            },
        );
        let mut g = Glide::default();
        assert!(!g.step(&raw, 0.1));
        raw.get_mut("weather.cloud_cover").unwrap().value = 100.0;
        raw.get_mut("time.hour").unwrap().value = 0.1;
        assert!(g.step(&raw, 1.0));
        let c = g.smooth["weather.cloud_cover"].value;
        assert!(c > 0.0 && c < 10.0, "{c}");
        assert_eq!(g.smooth["time.hour"].value, 0.1);
        let mut t = 0.0;
        while g.step(&raw, 0.1) {
            t += 0.1;
            assert!(t < 600.0);
        }
        assert_eq!(g.smooth["weather.cloud_cover"].value, 100.0);
        // A signal that is gone is gone at once.
        raw.remove("weather.cloud_cover");
        g.step(&raw, 0.1);
        assert!(!g.smooth.contains_key("weather.cloud_cover"));
    }

    #[test]
    fn sensor_glide_takes_the_short_way_round_the_clock() {
        let mut raw = Signals::new();
        raw.insert(
            "time.hour".into(),
            Signal {
                source: "http".into(),
                ..sig(23.0, 0)
            },
        );
        let mut g = Glide::default();
        g.step(&raw, 0.1);
        raw.get_mut("time.hour").unwrap().value = 1.0;
        g.step(&raw, 0.5);
        let v = g.smooth["time.hour"].value;
        assert!(!(1.0..=23.0).contains(&v), "{v}");
    }
}
