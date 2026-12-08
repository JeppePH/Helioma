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
}

fn yes() -> bool {
    true
}

impl Binding {
    pub fn map(&self, v: f64) -> f64 {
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
}
