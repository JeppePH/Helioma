//! Home Assistant over MQTT: discovery messages so Helioma shows up as a device, state published
//! back, and commands turned into light-state changes. Home Assistant only sets state (on/off,
//! brightness, scene, mode, resume); everything else stays in Helioma (decision 0002).
//!
//! Entities, all on one device "Helioma":
//! - light (JSON schema): on/off, brightness, effect = saved scene, transition = crossfade
//! - select "Scene": the saved scenes
//! - select "Mode": the modes, plus "No mode"
//! - button "Resume schedule": hand control back to the mode
//! - number "Fade time": how long changes without their own transition take (scenes, on/off,
//!   brightness)
//! - sensor "Running": what runs now and why
//! - binary sensor "Problem": a node is offline, the frame rate is low or a node is power limited
//! - sensors "Nodes online", "Frame rate" and "Current": engine health
//! - one light per zone: on/off, brightness, transition, on top of the whole house's light

use crate::model::Project;
use crate::schedule::ScheduleStatus;
use crate::state::{LightState, LightStatePatch};
use serde_json::{json, Value};

pub const BASE: &str = "helioma";
pub const PREFIX: &str = "homeassistant";
pub const AVAILABILITY: &str = "helioma/status";
/// Home Assistant announces itself here ("online") after a restart; we then send discovery again.
pub const HA_STATUS: &str = "homeassistant/status";
pub const NO_MODE: &str = "No mode";
pub const NO_SCENE: &str = "Custom look";

pub const LIGHT_SET: &str = "helioma/light/set";
pub const SCENE_SET: &str = "helioma/scene/set";
pub const MODE_SET: &str = "helioma/mode/set";
pub const RESUME: &str = "helioma/resume";
pub const FADE_SET: &str = "helioma/fade/set";

/// Topics to subscribe to while Home Assistant is on.
pub const COMMANDS: [&str; 6] = [LIGHT_SET, SCENE_SET, MODE_SET, RESUME, FADE_SET, HA_STATUS];
/// Zone light commands: `helioma/zone/<zone>/set`.
pub const ZONE_SET_FILTER: &str = "helioma/zone/+/set";
/// Our light discovery messages as the broker keeps them, read back to remove deleted zones.
pub const LIGHT_CONFIGS: &str = "homeassistant/light/helioma/+/config";
const ZONE_CONFIG_PREFIX: &str = "homeassistant/light/helioma/zone_";

/// Largest fade time offered in Home Assistant, in seconds.
const FADE_MAX_HA: f32 = 300.0;

const ENTITIES: [(&str, &str); 11] = [
    ("light", "light"),
    ("select", "scene"),
    ("select", "mode"),
    ("button", "resume"),
    ("sensor", "running"),
    ("binary_sensor", "problem"),
    ("sensor", "nodes_online"),
    ("sensor", "fps"),
    ("sensor", "current"),
    ("number", "fade"),
    ("sensor", "problem_reason"),
];

pub const HEALTH_STATE: &str = "helioma/health/state";

fn config_topic(component: &str, object: &str) -> String {
    format!("{PREFIX}/{component}/{BASE}/{object}/config")
}

fn device() -> Value {
    json!({
        "identifiers": ["helioma"],
        "name": "Helioma",
        "manufacturer": "Helioma",
        "model": "LED mapping engine",
        "sw_version": env!("CARGO_PKG_VERSION"),
    })
}

/// Who sent the discovery message (Home Assistant shows it and asks for it).
fn origin() -> Value {
    json!({
        "name": "Helioma",
        "sw_version": env!("CARGO_PKG_VERSION"),
        "support_url": "https://github.com/JeppePH/Helioma",
    })
}

/// A zone id as one MQTT topic level and entity id: letters, digits, `_` and `-` kept.
pub fn zone_slug(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect()
}

fn zone_topic(id: &str, what: &str) -> String {
    format!("{BASE}/zone/{}/{what}", zone_slug(id))
}

/// A topic Home Assistant commands arrive on.
pub fn is_command(topic: &str) -> bool {
    COMMANDS.contains(&topic) || zone_of_topic(topic).is_some()
}

/// The zone slug in `helioma/zone/<slug>/set`.
fn zone_of_topic(topic: &str) -> Option<&str> {
    topic
        .strip_prefix("helioma/zone/")?
        .strip_suffix("/set")
        .filter(|s| !s.is_empty() && !s.contains('/'))
}

/// A retained zone light config the broker still holds for a zone that is gone.
pub fn stale_zone_config(topic: &str, payload: &[u8], p: &Project) -> bool {
    topic.starts_with(ZONE_CONFIG_PREFIX)
        && !payload.is_empty()
        && !p
            .zones
            .iter()
            .any(|z| config_topic("light", &format!("zone_{}", zone_slug(&z.id))) == topic)
}

/// A zone light config topic (to remove when the zone is gone).
pub fn is_zone_config(topic: &str) -> bool {
    topic.starts_with(ZONE_CONFIG_PREFIX)
}

fn scene_names(p: &Project) -> Vec<String> {
    p.scenes.iter().map(|s| s.name.clone()).collect()
}

/// Retained discovery messages (topic, JSON payload).
pub fn discovery(p: &Project) -> Vec<(String, String)> {
    let common = |object: &str| {
        json!({
            "unique_id": format!("helioma_{object}"),
            "object_id": format!("helioma_{object}"),
            "availability_topic": AVAILABILITY,
            "device": device(),
            "origin": origin(),
        })
    };
    let merge = |mut a: Value, b: Value| {
        if let (Some(a), Value::Object(b)) = (a.as_object_mut(), b) {
            a.extend(b);
        }
        a
    };
    let mut scenes = scene_names(p);
    let light = merge(
        common("light"),
        json!({
            "name": null,
            "schema": "json",
            "command_topic": LIGHT_SET,
            "state_topic": "helioma/light/state",
            "brightness": true,
            "brightness_scale": 255,
            "supported_color_modes": ["brightness"],
            "effect": !scenes.is_empty(),
            "effect_list": scenes,
            "icon": "mdi:led-strip-variant",
        }),
    );
    scenes.push(NO_SCENE.into());
    let scene = merge(
        common("scene"),
        json!({
            "name": "Scene",
            "command_topic": SCENE_SET,
            "state_topic": "helioma/scene/state",
            "options": scenes,
            "icon": "mdi:palette",
        }),
    );
    let mut modes = vec![NO_MODE.to_string()];
    modes.extend(p.modes.iter().map(|m| m.name.clone()));
    let mode = merge(
        common("mode"),
        json!({
            "name": "Mode",
            "command_topic": MODE_SET,
            "state_topic": "helioma/mode/state",
            "options": modes,
            "icon": "mdi:calendar-clock",
        }),
    );
    let resume = merge(
        common("resume"),
        json!({
            "name": "Resume schedule",
            "command_topic": RESUME,
            "payload_press": "PRESS",
            "icon": "mdi:play-circle-outline",
        }),
    );
    let running = merge(
        common("running"),
        json!({
            "name": "Running",
            "state_topic": "helioma/running/state",
            "icon": "mdi:information-outline",
        }),
    );
    let health = |object: &str, extra: Value| {
        merge(
            merge(
                common(object),
                json!({ "state_topic": HEALTH_STATE, "entity_category": "diagnostic" }),
            ),
            extra,
        )
    };
    let problem = health(
        "problem",
        json!({
            "name": "Problem",
            "device_class": "problem",
            "value_template": "{{ value_json.problem }}",
            "json_attributes_topic": HEALTH_STATE,
        }),
    );
    let nodes_online = health(
        "nodes_online",
        json!({
            "name": "Nodes online",
            "value_template": "{{ value_json.nodes_online }}",
            "unit_of_measurement": "nodes",
            "icon": "mdi:lan-connect",
        }),
    );
    let fps = health(
        "fps",
        json!({
            "name": "Frame rate",
            "value_template": "{{ value_json.fps }}",
            "unit_of_measurement": "fps",
            "state_class": "measurement",
            "icon": "mdi:speedometer",
        }),
    );
    let current = health(
        "current",
        json!({
            "name": "Current",
            "value_template": "{{ value_json.amps }}",
            "unit_of_measurement": "A",
            "device_class": "current",
            "state_class": "measurement",
        }),
    );
    let reason = health(
        "problem_reason",
        json!({
            "name": "Problem reason",
            "value_template": "{{ value_json.reason }}",
            "icon": "mdi:alert-circle-outline",
        }),
    );
    let fade = merge(
        common("fade"),
        json!({
            "name": "Fade time",
            "command_topic": FADE_SET,
            "state_topic": "helioma/fade/state",
            "min": 0,
            "max": FADE_MAX_HA,
            "step": 0.5,
            "mode": "box",
            "unit_of_measurement": "s",
            "device_class": "duration",
            "entity_category": "config",
            "icon": "mdi:transition",
        }),
    );
    [
        light,
        scene,
        mode,
        resume,
        running,
        problem,
        nodes_online,
        fps,
        current,
        fade,
        reason,
    ]
    .into_iter()
    .zip(ENTITIES)
    .map(|(v, (c, o))| (config_topic(c, o), v.to_string()))
    .chain(p.zones.iter().map(|z| {
        let object = format!("zone_{}", zone_slug(&z.id));
        let v = merge(
            common(&object),
            json!({
                "name": z.name,
                "schema": "json",
                "command_topic": zone_topic(&z.id, "set"),
                "state_topic": zone_topic(&z.id, "state"),
                "brightness": true,
                "brightness_scale": 255,
                "supported_color_modes": ["brightness"],
                "icon": "mdi:led-strip",
            }),
        );
        (config_topic("light", &object), v.to_string())
    }))
    .collect()
}

/// Empty retained messages that remove the entities from Home Assistant.
pub fn removal(p: &Project) -> Vec<(String, String)> {
    ENTITIES
        .iter()
        .map(|(c, o)| config_topic(c, o))
        .chain(
            p.zones
                .iter()
                .map(|z| config_topic("light", &format!("zone_{}", zone_slug(&z.id)))),
        )
        .map(|t| (t, String::new()))
        .collect()
}

/// Retained state messages (topic, payload).
pub fn state(l: &LightState, p: &Project, sched: &ScheduleStatus) -> Vec<(String, String)> {
    let scene = l
        .scene_id
        .as_deref()
        .and_then(|id| p.scene(id))
        .map(|s| s.name.clone());
    let mode = l
        .mode
        .as_deref()
        .and_then(|id| p.modes.iter().find(|m| m.id == id))
        .map(|m| m.name.clone());
    let mut light = json!({
        "state": if l.on { "ON" } else { "OFF" },
        "brightness": (l.brightness.clamp(0.0, 1.0) * 255.0).round() as u32,
        "color_mode": "brightness",
    });
    if let Some(s) = &scene {
        light["effect"] = json!(s);
    }
    let running = running_text(l, scene.as_deref(), mode.as_deref(), sched);
    let zones = p.zones.iter().map(|z| {
        let zl = l.zone(&z.id);
        let v = json!({
            "state": if zl.on { "ON" } else { "OFF" },
            "brightness": (zl.brightness.clamp(0.0, 1.0) * 255.0).round() as u32,
            "color_mode": "brightness",
        });
        (zone_topic(&z.id, "state"), v.to_string())
    });
    let mut out = vec![
        ("helioma/light/state".into(), light.to_string()),
        (
            "helioma/scene/state".into(),
            scene.unwrap_or_else(|| NO_SCENE.into()),
        ),
        (
            "helioma/mode/state".into(),
            mode.unwrap_or_else(|| NO_MODE.into()),
        ),
        ("helioma/running/state".into(), running),
        (
            "helioma/fade/state".into(),
            format!("{}", (l.default_fade * 10.0).round() / 10.0),
        ),
    ];
    out.extend(zones);
    out
}

fn running_text(
    l: &LightState,
    scene: Option<&str>,
    mode: Option<&str>,
    sched: &ScheduleStatus,
) -> String {
    if !l.on {
        return "Off".into();
    }
    let scene = scene.unwrap_or(NO_SCENE);
    let held = l
        .override_until
        .is_some_and(|t| t > chrono::Utc::now().timestamp());
    let s = match (mode, held) {
        (Some(m), true) => format!("{scene} (by hand, {m} paused)"),
        (Some(m), false) => match &sched.next_at {
            Some(t) => format!("{scene} ({m}, until {})", t.rsplit(' ').next().unwrap_or(t)),
            None => format!("{scene} ({m})"),
        },
        (None, _) => format!("{scene} (by hand)"),
    };
    // Home Assistant sensor states are limited to 255 characters.
    s.chars().take(250).collect()
}

/// Retained health message: problem ON/OFF and why, nodes online, frame rate, current and which
/// nodes are offline. Rounded so it changes only when something real changes.
pub fn health(
    h: &crate::health::Health,
    inputs: &crate::weather::InputsStatus,
) -> (String, String) {
    let offline: Vec<&str> = h
        .nodes
        .iter()
        .filter(|n| n.online != Some(true))
        .map(|n| n.name.as_str())
        .collect();
    let limited = h.nodes.iter().any(|n| n.power_limited);
    let fps = h.window.fps.round();
    let amps: f32 = h.nodes.iter().map(|n| n.amps).sum();
    let problems = problems(h, inputs);
    let v = json!({
        "problem": if problems.is_empty() { "OFF" } else { "ON" },
        "reason": reason_text(&problems),
        "nodes_online": h.nodes.len() - offline.len(),
        "nodes": h.nodes.len(),
        "offline": offline.join(", "),
        "fps": fps,
        "amps": (amps * 2.0).round() / 2.0,
        "power_limited": limited,
    });
    (HEALTH_STATE.into(), v.to_string())
}

/// What is wrong, most serious first, in words for a Home Assistant notification.
pub fn problems(h: &crate::health::Health, inputs: &crate::weather::InputsStatus) -> Vec<String> {
    let mut out = vec![];
    if let Some(e) = &h.project_error {
        out.push(format!("Project file not loaded: {e}"));
    }
    for n in &h.nodes {
        if n.online != Some(true) {
            let why = match n.seconds_since_reply {
                // Rounded to 10 s so the message doesn't change every few seconds.
                Some(s) => format!("no answer for {}", age((s / 10.0).round() as u64 * 10)),
                None => "never answered".into(),
            };
            out.push(format!("Node {} ({}) offline: {why}", n.name, n.ip));
        }
    }
    let fps = h.window.fps.round();
    if fps < h.fps_target as f64 * 0.9 {
        out.push(format!(
            "Frame rate {fps} of {} fps (PC too busy)",
            h.fps_target
        ));
    }
    for n in h.nodes.iter().filter(|n| n.power_limited) {
        out.push(format!("Node {} dimmed to its power limit", n.name));
    }
    let w = &inputs.weather;
    if w.enabled && !w.ok {
        if let Some(e) = &w.error {
            out.push(format!("Weather: {e}"));
        }
    }
    out
}

fn age(s: u64) -> String {
    match s {
        0..=89 => format!("{s} s"),
        90..=5399 => format!("{} min", (s + 30) / 60),
        _ => format!("{} h", (s + 1800) / 3600),
    }
}

/// "OK", or the problems joined, within Home Assistant's 255 characters for a state.
fn reason_text(problems: &[String]) -> String {
    if problems.is_empty() {
        return "OK".into();
    }
    let all = problems.join("; ");
    if all.chars().count() <= 250 {
        return all;
    }
    let mut s: String = all.chars().take(249).collect();
    s.push('…');
    s
}

/// What a command message asks for. Unknown names give an error to log.
pub fn command(topic: &str, payload: &[u8], p: &Project) -> Result<LightStatePatch, String> {
    let text = String::from_utf8_lossy(payload);
    let text = text.trim();
    let scene_by_name = |name: &str| {
        p.scenes
            .iter()
            .find(|s| s.name == name)
            .map(|s| s.id.clone())
            .ok_or_else(|| format!("no scene named '{name}'"))
    };
    let mut patch = LightStatePatch::default();
    match topic {
        LIGHT_SET => {
            let v: Value = serde_json::from_str(text).map_err(|e| format!("light command: {e}"))?;
            match v["state"].as_str() {
                Some("ON") => patch.on = Some(true),
                Some("OFF") => patch.on = Some(false),
                _ => {}
            }
            if let Some(b) = v["brightness"].as_f64() {
                patch.brightness = Some((b / 255.0) as f32);
            }
            if let Some(e) = v["effect"].as_str() {
                patch.scene_id = Some(scene_by_name(e)?);
            }
            if let Some(t) = v["transition"].as_f64() {
                patch.fade = Some(t as f32);
            }
        }
        SCENE_SET => {
            if text == NO_SCENE {
                return Err("'Custom look' is shown, not picked".into());
            }
            patch.scene_id = Some(scene_by_name(text)?);
        }
        MODE_SET => {
            patch.mode = Some(if text == NO_MODE {
                None
            } else {
                Some(
                    p.modes
                        .iter()
                        .find(|m| m.name == text)
                        .map(|m| m.id.clone())
                        .ok_or_else(|| format!("no mode named '{text}'"))?,
                )
            });
        }
        RESUME => patch.resume = true,
        FADE_SET => {
            let secs: f32 = text
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite() && *v >= 0.0)
                .ok_or_else(|| format!("fade time: '{text}' is not a number of seconds"))?;
            patch.default_fade = Some(secs.min(FADE_MAX_HA));
        }
        t => {
            let slug = zone_of_topic(t).ok_or_else(|| format!("not a command topic: {topic}"))?;
            let zone = p
                .zones
                .iter()
                .find(|z| zone_slug(&z.id) == slug)
                .ok_or_else(|| format!("no zone '{slug}'"))?;
            let v: Value = serde_json::from_str(text).map_err(|e| format!("zone command: {e}"))?;
            let mut z = crate::state::ZonePatch::default();
            match v["state"].as_str() {
                Some("ON") => z.on = Some(true),
                Some("OFF") => z.on = Some(false),
                _ => {}
            }
            if let Some(b) = v["brightness"].as_f64() {
                z.brightness = Some((b / 255.0) as f32);
            }
            if let Some(t) = v["transition"].as_f64() {
                patch.fade = Some(t as f32);
            }
            patch.zones.insert(zone.id.clone(), z);
        }
    }
    Ok(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schedule::{Mode, SavedScene};

    fn project() -> Project {
        let mut p = Project::empty();
        p.scenes = vec![
            SavedScene {
                id: "s1".into(),
                name: "Sunset".into(),
                scene: crate::render::Scene::warm_white(),
            },
            SavedScene {
                id: "s2".into(),
                name: "Cozy".into(),
                scene: crate::render::Scene::warm_white(),
            },
        ];
        p.modes = vec![Mode {
            id: "m1".into(),
            name: "Everyday".into(),
            slots: vec![],
        }];
        p
    }

    #[test]
    fn discovery_lists_scenes_and_modes() {
        let d = discovery(&project());
        assert_eq!(d.len(), 11);
        assert_eq!(d[9].0, "homeassistant/number/helioma/fade/config");
        assert_eq!(
            d[10].0,
            "homeassistant/sensor/helioma/problem_reason/config"
        );
        let fade: Value = serde_json::from_str(&d[9].1).unwrap();
        assert_eq!(fade["command_topic"], FADE_SET);
        assert_eq!(fade["origin"]["name"], "Helioma");
        let light: Value = serde_json::from_str(&d[0].1).unwrap();
        assert_eq!(d[0].0, "homeassistant/light/helioma/light/config");
        assert_eq!(light["effect_list"], json!(["Sunset", "Cozy"]));
        assert_eq!(light["schema"], "json");
        let mode: Value = serde_json::from_str(&d[2].1).unwrap();
        assert_eq!(mode["options"], json!(["No mode", "Everyday"]));
        assert!(removal(&project()).iter().all(|(_, p)| p.is_empty()));
    }

    fn with_zones() -> Project {
        let mut p = project();
        p.zones = vec![
            crate::model::Zone {
                id: "Living room".into(),
                name: "Living room".into(),
                color: "#fff".into(),
                space: None,
            },
            crate::model::Zone {
                id: "z2".into(),
                name: "Kitchen".into(),
                color: "#fff".into(),
                space: None,
            },
        ];
        p
    }

    #[test]
    fn each_zone_is_a_light() {
        let p = with_zones();
        let d = discovery(&p);
        assert_eq!(d.len(), 13);
        assert_eq!(
            d[11].0,
            "homeassistant/light/helioma/zone_living_room/config"
        );
        let z: Value = serde_json::from_str(&d[11].1).unwrap();
        assert_eq!(z["name"], "Living room");
        assert_eq!(z["command_topic"], "helioma/zone/living_room/set");
        assert_eq!(z["state_topic"], "helioma/zone/living_room/state");
        assert_eq!(z["unique_id"], "helioma_zone_living_room");
        assert_eq!(z["device"]["identifiers"], json!(["helioma"]));
        assert_eq!(removal(&p).len(), 13);

        let mut l = LightState::default();
        l.zones.insert(
            "z2".into(),
            crate::state::ZoneLight {
                on: false,
                brightness: 0.2,
            },
        );
        let st = state(&l, &p, &ScheduleStatus::default());
        let kitchen = st
            .iter()
            .find(|(t, _)| t == "helioma/zone/z2/state")
            .unwrap();
        let v: Value = serde_json::from_str(&kitchen.1).unwrap();
        assert_eq!(v["state"], "OFF");
        assert_eq!(v["brightness"], 51);
        let living = st
            .iter()
            .find(|(t, _)| t == "helioma/zone/living_room/state")
            .unwrap();
        assert!(living.1.contains("\"ON\""));
    }

    #[test]
    fn zone_commands_and_stale_configs() {
        let p = with_zones();
        assert!(is_command("helioma/zone/z2/set"));
        assert!(!is_command("helioma/zone/z2/state"));
        let c = command(
            "helioma/zone/z2/set",
            br#"{"state":"ON","brightness":255,"transition":3}"#,
            &p,
        )
        .unwrap();
        assert_eq!(
            c.zones.get("z2"),
            Some(&crate::state::ZonePatch {
                on: Some(true),
                brightness: Some(1.0)
            })
        );
        assert_eq!(c.fade, Some(3.0));
        assert_eq!(c.on, None);
        assert!(command("helioma/zone/gone/set", br#"{"state":"ON"}"#, &p).is_err());
        assert!(stale_zone_config(
            "homeassistant/light/helioma/zone_gone/config",
            b"{}",
            &p
        ));
        assert!(!stale_zone_config(
            "homeassistant/light/helioma/zone_z2/config",
            b"{}",
            &p
        ));
        assert!(!stale_zone_config(
            "homeassistant/light/helioma/zone_gone/config",
            b"",
            &p
        ));
        assert!(!stale_zone_config(
            "homeassistant/light/helioma/light/config",
            b"{}",
            &p
        ));
    }

    #[test]
    fn commands_become_patches() {
        let p = project();
        let c = command(
            LIGHT_SET,
            br#"{"state":"ON","brightness":51,"effect":"Cozy","transition":4}"#,
            &p,
        )
        .unwrap();
        assert_eq!(c.on, Some(true));
        assert!((c.brightness.unwrap() - 0.2).abs() < 1e-6);
        assert_eq!(c.scene_id.as_deref(), Some("s2"));
        assert_eq!(c.fade, Some(4.0));
        let off = command(LIGHT_SET, br#"{"state":"OFF"}"#, &p).unwrap();
        assert_eq!(off.on, Some(false));
        assert_eq!(off.brightness, None);
        assert_eq!(
            command(MODE_SET, b"Everyday", &p).unwrap().mode,
            Some(Some("m1".into()))
        );
        assert_eq!(command(MODE_SET, b"No mode", &p).unwrap().mode, Some(None));
        assert!(command(RESUME, b"PRESS", &p).unwrap().resume);
        assert_eq!(
            command(SCENE_SET, b"Sunset", &p)
                .unwrap()
                .scene_id
                .as_deref(),
            Some("s1")
        );
        assert!(command(SCENE_SET, b"Nope", &p).is_err());
        assert_eq!(
            command(FADE_SET, b"2.5", &p).unwrap().default_fade,
            Some(2.5)
        );
        assert_eq!(
            command(FADE_SET, b"9999", &p).unwrap().default_fade,
            Some(300.0)
        );
        assert!(command(FADE_SET, b"-1", &p).is_err());
        assert!(command(FADE_SET, b"slow", &p).is_err());
        assert!(command(LIGHT_SET, b"not json", &p).is_err());
    }

    #[test]
    fn state_round_trips_through_commands() {
        let p = project();
        let mut l = LightState {
            scene_id: Some("s1".into()),
            mode: Some("m1".into()),
            ..Default::default()
        };
        l.brightness = 0.5;
        let st = state(&l, &p, &ScheduleStatus::default());
        let light: Value = serde_json::from_str(&st[0].1).unwrap();
        assert_eq!(light["state"], "ON");
        assert_eq!(light["brightness"], 128);
        assert_eq!(light["effect"], "Sunset");
        assert_eq!(st[1].1, "Sunset");
        assert_eq!(st[2].1, "Everyday");
        assert_eq!(st[3].1, "Sunset (Everyday)");
        assert_eq!(st[4], ("helioma/fade/state".into(), "1".into()));
        l.on = false;
        assert_eq!(state(&l, &p, &ScheduleStatus::default())[3].1, "Off");
    }

    fn node(name: &str, online: Option<bool>, since: Option<f32>) -> crate::health::NodeHealth {
        crate::health::NodeHealth {
            id: name.to_lowercase(),
            name: name.into(),
            ip: "192.168.1.201".parse().unwrap(),
            sync: false,
            universes: 4,
            packets: 0,
            errors: 0,
            last_error: None,
            online,
            seconds_since_reply: since,
            amps: 1.0,
            watts: 5.0,
            power_limited: false,
        }
    }

    fn health_with(nodes: Vec<crate::health::NodeHealth>, fps: f64) -> crate::health::Health {
        crate::health::Health {
            version: "test",
            uptime_s: 100,
            fps_target: 40,
            window: crate::health::WindowSummary {
                fps,
                ..Default::default()
            },
            late_frames_total: 0,
            send_errors_total: 0,
            memory_mb: None,
            pixels: 0,
            universes: 0,
            nodes,
            project_error: None,
            project_path: String::new(),
            network: crate::health::NetworkHealth {
                interface: None,
                local: String::new(),
                poll_broadcast: std::net::Ipv4Addr::BROADCAST,
                warning: None,
            },
            warnings: vec![],
        }
    }

    #[test]
    fn health_says_why_there_is_a_problem() {
        let mut inputs = crate::weather::InputsStatus::default();
        let ok = health_with(vec![node("Kitchen", Some(true), Some(1.0))], 40.0);
        let (_, v) = health(&ok, &inputs);
        let v: Value = serde_json::from_str(&v).unwrap();
        assert_eq!(v["problem"], "OFF");
        assert_eq!(v["reason"], "OK");

        let mut bad = health_with(
            vec![
                node("Kitchen", Some(false), Some(124.0)),
                node("Hall", None, None),
            ],
            30.0,
        );
        bad.nodes[0].power_limited = true;
        inputs.weather.enabled = true;
        inputs.weather.error = Some("no source reachable".into());
        let (_, v) = health(&bad, &inputs);
        let v: Value = serde_json::from_str(&v).unwrap();
        assert_eq!(v["problem"], "ON");
        assert_eq!(
            v["reason"],
            "Node Kitchen (192.168.1.201) offline: no answer for 2 min; \
             Node Hall (192.168.1.201) offline: never answered; \
             Frame rate 30 of 40 fps (PC too busy); \
             Node Kitchen dimmed to its power limit; \
             Weather: no source reachable"
        );
    }

    #[test]
    fn reason_fits_in_a_home_assistant_state() {
        let long = vec!["x".repeat(300)];
        assert_eq!(reason_text(&long).chars().count(), 250);
    }
}
