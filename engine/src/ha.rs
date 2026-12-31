//! Home Assistant over MQTT: discovery messages so Helioma shows up as a device, state published
//! back, and commands turned into light-state changes. Home Assistant only sets state (on/off,
//! brightness, scene, mode); everything else stays in Helioma (decision 0002).
//!
//! Entities, all on one device "Helioma":
//! - light (JSON schema): on/off, brightness, effect = saved scene, transition = crossfade
//! - select "Scene": the saved scenes
//! - select "Mode": the modes, plus "No mode"
//! - number "Fade time": how long changes without their own transition take (scenes, on/off,
//!   brightness)
//! - sensor "Running": what runs now and why
//! - binary sensor "Problem": a node is offline, the frame rate is low or a node is power limited
//! - on/off sensors "Error", "Warning" and "Info", each with a "reason" text sensor
//! - sensors "Nodes online", "Frame rate" and "Current": engine health
//! - one light per zone: on/off, brightness, white (colour temperature) or effect = a scene,
//!   transition. On, it lies over what its space shows; off, the space's scene is back
//! - per space (building or floor): a light (on/off, brightness, effect = its own scene) and
//!   selects for its scene and mode

use crate::model::Project;
use crate::schedule::ScheduleStatus;
use crate::state::{LightState, LightStatePatch, KELVIN_RANGE};
use serde_json::{json, Value};

pub const BASE: &str = "helioma";
pub const PREFIX: &str = "homeassistant";
pub const AVAILABILITY: &str = "helioma/status";
/// Home Assistant announces itself here ("online") after a restart; we then send discovery again.
pub const HA_STATUS: &str = "homeassistant/status";
/// No mode runs: the scene was picked by hand and stays on.
pub const NO_MODE: &str = "Manual";
/// What `NO_MODE` was called before 0.9.9; still accepted, for existing automations.
const NO_MODE_OLD: &str = "No mode";
pub const NO_SCENE: &str = "Custom look";
/// The scene pickers while a mode runs: no scene is picked, so any scene can be (also the one the
/// mode shows now). The Running sensor names the scene that shows.
pub const BY_MODE: &str = "Set by the mode";
/// Entities of older versions, removed from Home Assistant.
pub const RETIRED_CONFIGS: [&str; 1] = ["homeassistant/button/helioma/resume/config"];
/// Offered on a space's selects before 0.9.9; still accepted, for existing automations.
const FOLLOW: &str = "Follow the house";

pub const LIGHT_SET: &str = "helioma/light/set";
pub const SCENE_SET: &str = "helioma/scene/set";
pub const MODE_SET: &str = "helioma/mode/set";
pub const FADE_SET: &str = "helioma/fade/set";

/// Topics to subscribe to while Home Assistant is on.
pub const COMMANDS: [&str; 5] = [LIGHT_SET, SCENE_SET, MODE_SET, FADE_SET, HA_STATUS];
/// Zone light commands: `helioma/zone/<zone>/set`.
pub const ZONE_SET_FILTER: &str = "helioma/zone/+/set";
/// Space commands: `helioma/space/<space>/<light|scene|mode>/set`.
pub const SPACE_SET_FILTER: &str = "helioma/space/+/+/set";
/// Our light and select discovery messages as the broker keeps them, read back to remove deleted
/// zones and spaces.
pub const LIGHT_CONFIGS: &str = "homeassistant/light/helioma/+/config";
pub const SELECT_CONFIGS: &str = "homeassistant/select/helioma/+/config";
/// Config topics of entities that come and go with zones and spaces.
const DYNAMIC_CONFIG_PREFIXES: [&str; 3] = [
    "homeassistant/light/helioma/zone_",
    "homeassistant/light/helioma/space_",
    "homeassistant/select/helioma/space_",
];

/// Largest fade time offered in Home Assistant, in seconds.
const FADE_MAX_HA: f32 = 300.0;

const ENTITIES: [(&str, &str); 15] = [
    ("light", "light"),
    ("select", "scene"),
    ("select", "mode"),
    ("sensor", "running"),
    ("binary_sensor", "problem"),
    ("sensor", "nodes_online"),
    ("sensor", "fps"),
    ("sensor", "current"),
    ("number", "fade"),
    ("sensor", "problem_reason"),
    ("binary_sensor", "warning"),
    ("sensor", "warning_reason"),
    ("binary_sensor", "info"),
    ("sensor", "info_reason"),
    ("sensor", "status"),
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

/// Colour temperature as Home Assistant sends it over MQTT unless told otherwise.
fn mireds(kelvin: f32) -> u32 {
    (1e6 / kelvin.max(1.0)).round() as u32
}

fn zone_topic(id: &str, what: &str) -> String {
    format!("{BASE}/zone/{}/{what}", zone_slug(id))
}

/// `helioma/space/<slug>/<entity>/<what>`, entity being light, scene or mode.
fn space_topic(id: &str, entity: &str, what: &str) -> String {
    format!("{BASE}/space/{}/{entity}/{what}", zone_slug(id))
}

/// A topic Home Assistant commands arrive on.
pub fn is_command(topic: &str) -> bool {
    COMMANDS.contains(&topic) || zone_of_topic(topic).is_some() || space_of_topic(topic).is_some()
}

/// The space slug and entity in `helioma/space/<slug>/<entity>/set`.
fn space_of_topic(topic: &str) -> Option<(&str, &str)> {
    let rest = topic.strip_prefix("helioma/space/")?.strip_suffix("/set")?;
    let (slug, entity) = rest.split_once('/')?;
    (!slug.is_empty() && matches!(entity, "light" | "scene" | "mode")).then_some((slug, entity))
}

/// The zone slug in `helioma/zone/<slug>/set`.
fn zone_of_topic(topic: &str) -> Option<&str> {
    topic
        .strip_prefix("helioma/zone/")?
        .strip_suffix("/set")
        .filter(|s| !s.is_empty() && !s.contains('/'))
}

/// A retained zone or space config the broker still holds for a zone or space that is gone.
pub fn stale_config(topic: &str, payload: &[u8], p: &Project) -> bool {
    is_dynamic_config(topic) && !payload.is_empty() && !discovery(p).iter().any(|(t, _)| t == topic)
}

/// A zone or space config topic (to remove when the zone or space is gone).
pub fn is_dynamic_config(topic: &str) -> bool {
    DYNAMIC_CONFIG_PREFIXES.iter().any(|p| topic.starts_with(p))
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
    scenes.extend([NO_SCENE.into(), BY_MODE.into()]);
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
    // On while there is an issue of this level; `key` is its field in the health message.
    let level = |object: &str, name: &str, key: &str, reason_key: &str, extra: Value| {
        health(
            object,
            merge(
                json!({
                    "name": name,
                    "value_template": format!("{{{{ value_json.{key} }}}}"),
                    "json_attributes_topic": HEALTH_STATE,
                    "json_attributes_template":
                        format!("{{{{ {{'reason': value_json.{reason_key}}} | tojson }}}}"),
                }),
                extra,
            ),
        )
    };
    let level_reason = |object: &str, name: &str, key: &str, icon: &str| {
        health(
            object,
            json!({
                "name": name,
                "value_template": format!("{{{{ value_json.{key} }}}}"),
                "icon": icon,
            }),
        )
    };
    let is_problem = json!({ "device_class": "problem" });
    // Errors keep the ids of the older Problem sensor, so automations made for it still work.
    let error = level("problem", "Error", "problem", "reason", is_problem.clone());
    let error_reason = level_reason(
        "problem_reason",
        "Error reason",
        "reason",
        "mdi:alert-circle-outline",
    );
    let warning = level(
        "warning",
        "Warning",
        "warning",
        "warning_reason",
        is_problem,
    );
    let warning_reason = level_reason(
        "warning_reason",
        "Warning reason",
        "warning_reason",
        "mdi:alert-outline",
    );
    let info = level(
        "info",
        "Info",
        "info",
        "info_reason",
        json!({ "icon": "mdi:information-outline" }),
    );
    let info_reason = level_reason(
        "info_reason",
        "Info reason",
        "info_reason",
        "mdi:information-outline",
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
    let status = health(
        "status",
        json!({
            "name": "Status",
            "value_template": "{{ value_json.status }}",
            "icon": "mdi:message-alert-outline",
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
        running,
        error,
        nodes_online,
        fps,
        current,
        fade,
        error_reason,
        warning,
        warning_reason,
        info,
        info_reason,
        status,
    ]
    .into_iter()
    .zip(ENTITIES)
    .map(|(v, (c, o))| (config_topic(c, o), v.to_string()))
    .chain(p.zones.iter().map(|z| {
        let object = format!("zone_{}", zone_slug(&z.id));
        let scenes = scene_names(p);
        let v = merge(
            common(&object),
            json!({
                "name": z.name,
                "schema": "json",
                "command_topic": zone_topic(&z.id, "set"),
                "state_topic": zone_topic(&z.id, "state"),
                "brightness": true,
                "brightness_scale": 255,
                "supported_color_modes": ["color_temp"],
                "min_mireds": mireds(*KELVIN_RANGE.end()),
                "max_mireds": mireds(*KELVIN_RANGE.start()),
                "effect": !scenes.is_empty(),
                "effect_list": scenes,
                "icon": "mdi:led-strip",
            }),
        );
        (config_topic("light", &object), v.to_string())
    }))
    .chain(p.spaces.iter().flat_map(|sp| {
        let object = format!("space_{}", zone_slug(&sp.id));
        let scenes = scene_names(p);
        let light = merge(
            common(&object),
            json!({
                "name": sp.name,
                "schema": "json",
                "command_topic": space_topic(&sp.id, "light", "set"),
                "state_topic": space_topic(&sp.id, "light", "state"),
                "brightness": true,
                "brightness_scale": 255,
                "supported_color_modes": ["brightness"],
                "effect": !scenes.is_empty(),
                "effect_list": scenes,
                "icon": "mdi:home-floor-1",
            }),
        );
        let mut scene_opts = scene_names(p);
        scene_opts.extend([NO_SCENE.into(), BY_MODE.into()]);
        let scene = merge(
            common(&format!("{object}_scene")),
            json!({
                "name": format!("{} scene", sp.name),
                "command_topic": space_topic(&sp.id, "scene", "set"),
                "state_topic": space_topic(&sp.id, "scene", "state"),
                "options": scene_opts,
                "icon": "mdi:palette",
            }),
        );
        let mut mode_opts = vec![NO_MODE.to_string()];
        mode_opts.extend(p.modes.iter().map(|m| m.name.clone()));
        let mode = merge(
            common(&format!("{object}_mode")),
            json!({
                "name": format!("{} mode", sp.name),
                "command_topic": space_topic(&sp.id, "mode", "set"),
                "state_topic": space_topic(&sp.id, "mode", "state"),
                "options": mode_opts,
                "icon": "mdi:calendar-clock",
            }),
        );
        [
            (config_topic("light", &object), light.to_string()),
            (
                config_topic("select", &format!("{object}_scene")),
                scene.to_string(),
            ),
            (
                config_topic("select", &format!("{object}_mode")),
                mode.to_string(),
            ),
        ]
    }))
    .collect()
}

/// Empty retained messages that remove the entities from Home Assistant.
pub fn removal(p: &Project) -> Vec<(String, String)> {
    ENTITIES
        .iter()
        .map(|(c, o)| config_topic(c, o))
        .chain(
            discovery(p)
                .into_iter()
                .map(|(t, _)| t)
                .filter(|t| is_dynamic_config(t)),
        )
        .chain(RETIRED_CONFIGS.map(String::from))
        .map(|t| (t, String::new()))
        .collect()
}

/// The house light's brightness: like a light group's, the average of the spaces (and of the
/// strips outside them, if any) that are on, or of all of them when none is. Setting it sets
/// them all.
fn house_brightness(l: &LightState, p: &Project) -> f32 {
    let mut parts: Vec<(bool, f32)> = p
        .spaces
        .iter()
        .map(|sp| l.space(&sp.id))
        .map(|sl| (sl.on, sl.brightness))
        .collect();
    if parts.is_empty() || p.fixtures.iter().any(|f| p.space_of(f).is_none()) {
        parts.push((true, l.outside.unwrap_or(l.brightness)));
    }
    if parts.iter().any(|(on, _)| *on) {
        parts.retain(|(on, _)| *on);
    }
    parts.iter().map(|(_, b)| b.clamp(0.0, 1.0)).sum::<f32>() / parts.len() as f32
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
        "brightness": (house_brightness(l, p) * 255.0).round() as u32,
        "color_mode": "brightness",
    });
    // Only a scene picked by hand counts as picked, not the one a running mode shows.
    let picked = scene.clone().filter(|_| mode.is_none());
    // Null, not left out: Home Assistant keeps the last effect when the field is missing.
    light["effect"] = json!(picked);
    let running = running_text(l, scene.as_deref(), mode.as_deref(), sched);
    let zones = p.zones.iter().map(|z| {
        let zl = l.zone(&z.id);
        let v = json!({
            "state": if zl.on { "ON" } else { "OFF" },
            "brightness": (zl.brightness.clamp(0.0, 1.0) * 255.0).round() as u32,
            "color_mode": "color_temp",
            "color_temp": mireds(zl.kelvin),
            "effect": zl.scene_id.as_deref().and_then(|id| p.scene(id)).map(|s| &s.name),
        });
        (zone_topic(&z.id, "state"), v.to_string())
    });
    let mut out = vec![
        ("helioma/light/state".into(), light.to_string()),
        (
            "helioma/scene/state".into(),
            match (&mode, picked) {
                (Some(_), _) => BY_MODE.into(),
                (None, Some(s)) => s,
                (None, None) => NO_SCENE.into(),
            },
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
    for sp in &p.spaces {
        let sl = l.space(&sp.id);
        // Without a pick of its own the space shows the house's.
        let (scene_id, mode_id) = if sl.own() {
            (&sl.scene_id, &sl.mode)
        } else {
            (&l.scene_id, &l.mode)
        };
        let picked = scene_id
            .as_deref()
            .filter(|_| mode_id.is_none())
            .and_then(|id| p.scene(id))
            .map(|s| s.name.clone());
        let mut light = json!({
            "state": if sl.on { "ON" } else { "OFF" },
            "brightness": (sl.brightness.clamp(0.0, 1.0) * 255.0).round() as u32,
            "color_mode": "brightness",
        });
        light["effect"] = json!(picked);
        let scene = match picked {
            Some(s) => s,
            None if mode_id.is_some() => BY_MODE.into(),
            None => NO_SCENE.into(),
        };
        let mode = match mode_id.as_deref() {
            Some(id) => p
                .modes
                .iter()
                .find(|m| m.id == id)
                .map(|m| m.name.clone())
                .unwrap_or_else(|| NO_MODE.into()),
            None => NO_MODE.into(),
        };
        out.push((space_topic(&sp.id, "light", "state"), light.to_string()));
        out.push((space_topic(&sp.id, "scene", "state"), scene));
        out.push((space_topic(&sp.id, "mode", "state"), mode));
    }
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
    let s = match mode {
        Some(m) => match &sched.next_at {
            Some(t) => format!("{scene} ({m}, until {})", t.rsplit(' ').next().unwrap_or(t)),
            None => format!("{scene} ({m})"),
        },
        None => format!("{scene} (by hand)"),
    };
    // Home Assistant sensor states are limited to 255 characters.
    s.chars().take(250).collect()
}

/// Retained health message: errors, warnings and info ON/OFF and why, nodes online, frame rate,
/// current and which nodes are offline. Rounded so it changes only when something real changes.
pub fn health(h: &crate::health::Health) -> (String, String) {
    use crate::issues::Level;
    let offline: Vec<&str> = h
        .nodes
        .iter()
        .filter(|n| n.online != Some(true))
        .map(|n| n.name.as_str())
        .collect();
    let limited = h.nodes.iter().any(|n| n.power_limited);
    let fps = h.window.fps.round();
    let amps: f32 = h.nodes.iter().map(|n| n.amps).sum();
    let of = |level: Level| -> Vec<&str> {
        let same = h.issues.iter().filter(|i| i.level == level);
        same.map(|i| i.text.as_str()).collect()
    };
    let (errors, warnings, info) = (of(Level::Error), of(Level::Warning), of(Level::Info));
    let on = |list: &[&str]| if list.is_empty() { "OFF" } else { "ON" };
    let v = json!({
        "status": status_line(&[("Error", &errors), ("Warning", &warnings), ("Info", &info)]),
        "problem": on(&errors),
        "reason": reason_text(&errors),
        "warning": on(&warnings),
        "warning_reason": reason_text(&warnings),
        "info": on(&info),
        "info_reason": reason_text(&info),
        "nodes_online": h.nodes.len() - offline.len(),
        "nodes": h.nodes.len(),
        "offline": offline.join(", "),
        "fps": fps,
        "amps": (amps * 2.0).round() / 2.0,
        "power_limited": limited,
    });
    (HEALTH_STATE.into(), v.to_string())
}

/// Everything there is to tell in one line, most serious first, such as
/// "Error: Node A offline; Node B offline | Warning: Weather: timeout". "OK" when there is nothing.
fn status_line(levels: &[(&str, &[&str])]) -> String {
    let parts: Vec<String> = levels
        .iter()
        .filter(|(_, issues)| !issues.is_empty())
        .map(|(name, issues)| format!("{name}: {}", issues.join("; ")))
        .collect();
    if parts.is_empty() {
        return reason_text(&[]);
    }
    reason_text(&[&parts.join(" | ")])
}

/// "OK", or the problems joined, within Home Assistant's 255 characters for a state.
fn reason_text(problems: &[&str]) -> String {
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
            if text == NO_SCENE || text == BY_MODE {
                return Err(format!("'{text}' is shown, not picked"));
            }
            patch.scene_id = Some(scene_by_name(text)?);
        }
        MODE_SET => {
            patch.mode = Some(if text == NO_MODE || text == NO_MODE_OLD {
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
        FADE_SET => {
            let secs: f32 = text
                .parse()
                .ok()
                .filter(|v: &f32| v.is_finite() && *v >= 0.0)
                .ok_or_else(|| format!("fade time: '{text}' is not a number of seconds"))?;
            patch.default_fade = Some(secs.min(FADE_MAX_HA));
        }
        t if space_of_topic(t).is_some() => {
            let (slug, entity) = space_of_topic(t).unwrap_or_default();
            let space = p
                .spaces
                .iter()
                .find(|s| zone_slug(&s.id) == slug)
                .ok_or_else(|| format!("no space '{slug}'"))?;
            let mut sp = crate::state::SpacePatch::default();
            match entity {
                "light" => {
                    let v: Value =
                        serde_json::from_str(text).map_err(|e| format!("space command: {e}"))?;
                    match v["state"].as_str() {
                        Some("ON") => sp.on = Some(true),
                        Some("OFF") => sp.on = Some(false),
                        _ => {}
                    }
                    if let Some(b) = v["brightness"].as_f64() {
                        sp.brightness = Some((b / 255.0) as f32);
                    }
                    if let Some(e) = v["effect"].as_str() {
                        sp.scene_id = Some(Some(scene_by_name(e)?));
                    }
                    if let Some(t) = v["transition"].as_f64() {
                        patch.fade = Some(t as f32);
                    }
                }
                "scene" => {
                    sp.scene_id = Some(match text {
                        FOLLOW => None,
                        NO_SCENE | BY_MODE => return Err(format!("'{text}' is shown, not picked")),
                        name => Some(scene_by_name(name)?),
                    })
                }
                _ => match text {
                    FOLLOW => sp.scene_id = Some(None),
                    NO_MODE | NO_MODE_OLD => sp.mode = Some(None),
                    name => {
                        sp.mode = Some(Some(
                            p.modes
                                .iter()
                                .find(|m| m.name == name)
                                .map(|m| m.id.clone())
                                .ok_or_else(|| format!("no mode named '{name}'"))?,
                        ))
                    }
                },
            }
            patch.spaces.insert(space.id.clone(), sp);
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
            if let Some(m) = v["color_temp"].as_f64().filter(|m| *m > 0.0) {
                z.kelvin = Some((1e6 / m) as f32);
            }
            if let Some(e) = v["effect"].as_str() {
                z.scene_id = Some(Some(scene_by_name(e)?));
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
        assert_eq!(d.len(), 15);
        assert_eq!(d[14].0, "homeassistant/sensor/helioma/status/config");
        assert_eq!(d[8].0, "homeassistant/number/helioma/fade/config");
        assert_eq!(d[9].0, "homeassistant/sensor/helioma/problem_reason/config");
        assert_eq!(
            d[10].0,
            "homeassistant/binary_sensor/helioma/warning/config"
        );
        assert_eq!(d[13].0, "homeassistant/sensor/helioma/info_reason/config");
        let error: Value = serde_json::from_str(&d[4].1).unwrap();
        assert_eq!(error["unique_id"], "helioma_problem");
        assert_eq!(error["value_template"], "{{ value_json.problem }}");
        assert_eq!(
            error["json_attributes_template"],
            "{{ {'reason': value_json.reason} | tojson }}"
        );
        let fade: Value = serde_json::from_str(&d[8].1).unwrap();
        assert_eq!(fade["command_topic"], FADE_SET);
        assert_eq!(fade["origin"]["name"], "Helioma");
        let light: Value = serde_json::from_str(&d[0].1).unwrap();
        assert_eq!(d[0].0, "homeassistant/light/helioma/light/config");
        assert_eq!(light["effect_list"], json!(["Sunset", "Cozy"]));
        assert_eq!(light["schema"], "json");
        let mode: Value = serde_json::from_str(&d[2].1).unwrap();
        assert_eq!(mode["options"], json!(["Manual", "Everyday"]));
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
                area: None,
                soft_edge: 0.0,
            },
            crate::model::Zone {
                id: "z2".into(),
                name: "Kitchen".into(),
                color: "#fff".into(),
                space: None,
                area: None,
                soft_edge: 0.0,
            },
        ];
        p
    }

    #[test]
    fn each_zone_is_a_light() {
        let p = with_zones();
        let d = discovery(&p);
        assert_eq!(d.len(), 17);
        assert_eq!(
            d[15].0,
            "homeassistant/light/helioma/zone_living_room/config"
        );
        let z: Value = serde_json::from_str(&d[15].1).unwrap();
        assert_eq!(z["name"], "Living room");
        assert_eq!(z["command_topic"], "helioma/zone/living_room/set");
        assert_eq!(z["state_topic"], "helioma/zone/living_room/state");
        assert_eq!(z["unique_id"], "helioma_zone_living_room");
        assert_eq!(z["device"]["identifiers"], json!(["helioma"]));
        assert_eq!(removal(&p).len(), 18);

        let mut l = LightState::default();
        l.zones.insert(
            "z2".into(),
            crate::state::ZoneLight {
                on: true,
                brightness: 0.2,
                kelvin: 4000.0,
                scene_id: Some("s2".into()),
                ..Default::default()
            },
        );
        let st = state(&l, &p, &ScheduleStatus::default());
        let kitchen = st
            .iter()
            .find(|(t, _)| t == "helioma/zone/z2/state")
            .unwrap();
        let v: Value = serde_json::from_str(&kitchen.1).unwrap();
        assert_eq!(v["state"], "ON");
        assert_eq!(v["brightness"], 51);
        assert_eq!(v["color_temp"], 250);
        assert_eq!(v["effect"], "Cozy");
        assert_eq!(z["min_mireds"], 154);
        assert_eq!(z["max_mireds"], 500);
        assert_eq!(z["effect_list"], json!(["Sunset", "Cozy"]));
        let living = st
            .iter()
            .find(|(t, _)| t == "helioma/zone/living_room/state")
            .unwrap();
        assert!(living.1.contains("\"OFF\""));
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
                brightness: Some(1.0),
                ..Default::default()
            })
        );
        let c = command(
            "helioma/zone/z2/set",
            br#"{"state":"ON","color_temp":250}"#,
            &p,
        );
        assert_eq!(c.unwrap().zones["z2"].kelvin, Some(4000.0));
        let c = command(
            "helioma/zone/z2/set",
            br#"{"state":"ON","effect":"Cozy"}"#,
            &p,
        );
        assert_eq!(c.unwrap().zones["z2"].scene_id, Some(Some("s2".into())));
        let c = command(
            "helioma/zone/z2/set",
            br#"{"state":"ON","brightness":255,"transition":3}"#,
            &p,
        )
        .unwrap();
        assert_eq!(c.fade, Some(3.0));
        assert_eq!(c.on, None);
        assert!(command("helioma/zone/gone/set", br#"{"state":"ON"}"#, &p).is_err());
        assert!(stale_config(
            "homeassistant/light/helioma/zone_gone/config",
            b"{}",
            &p
        ));
        assert!(!stale_config(
            "homeassistant/light/helioma/zone_z2/config",
            b"{}",
            &p
        ));
        assert!(!stale_config(
            "homeassistant/light/helioma/zone_gone/config",
            b"",
            &p
        ));
        assert!(!stale_config(
            "homeassistant/light/helioma/light/config",
            b"{}",
            &p
        ));
    }

    #[test]
    fn each_space_has_a_light_and_scene_and_mode_selects() {
        let mut p = project();
        p.spaces = vec![crate::model::Space {
            id: "garage".into(),
            name: "Garage".into(),
            color: "#4c8".into(),
            x: 0.0,
            y: 0.0,
            w: 100.0,
            h: 100.0,
            north: None,
            floorplan: None,
        }];
        let d = discovery(&p);
        let find = |t: &str| -> Value {
            serde_json::from_str(&d.iter().find(|(x, _)| x == t).unwrap().1).unwrap()
        };
        let light = find("homeassistant/light/helioma/space_garage/config");
        assert_eq!(light["name"], "Garage");
        assert_eq!(light["command_topic"], "helioma/space/garage/light/set");
        assert_eq!(light["effect_list"], json!(["Sunset", "Cozy"]));
        let scene = find("homeassistant/select/helioma/space_garage_scene/config");
        assert_eq!(
            scene["options"],
            json!(["Sunset", "Cozy", "Custom look", "Set by the mode"])
        );
        let mode = find("homeassistant/select/helioma/space_garage_mode/config");
        assert_eq!(mode["options"], json!(["Manual", "Everyday"]));
        assert_eq!(removal(&p).len(), 19);

        // Commands.
        assert!(is_command("helioma/space/garage/mode/set"));
        assert!(!is_command("helioma/space/garage/other/set"));
        let c = command("helioma/space/garage/scene/set", b"Cozy", &p).unwrap();
        assert_eq!(c.spaces["garage"].scene_id, Some(Some("s2".into())));
        let c = command("helioma/space/garage/mode/set", b"Follow the house", &p).unwrap();
        assert_eq!(c.spaces["garage"].scene_id, Some(None));
        let c = command("helioma/space/garage/mode/set", b"Everyday", &p).unwrap();
        assert_eq!(c.spaces["garage"].mode, Some(Some("m1".into())));
        let c = command(
            "helioma/space/garage/light/set",
            br#"{"state":"OFF","transition":2}"#,
            &p,
        )
        .unwrap();
        assert_eq!(c.spaces["garage"].on, Some(false));
        assert_eq!(c.fade, Some(2.0));
        assert!(command("helioma/space/gone/scene/set", b"Cozy", &p).is_err());

        // The house light sets every space's brightness and reports their average.
        let sched = ScheduleStatus::default();
        let mut l = LightState::default();
        let mut two = p.clone();
        two.fixtures.clear();
        let mut attic = two.spaces[0].clone();
        attic.id = "attic".into();
        two.spaces.push(attic);
        command(LIGHT_SET, br#"{"state":"ON","brightness":102}"#, &two)
            .unwrap()
            .apply(&mut l);
        assert_eq!(l.space("garage").brightness, 0.4);
        command(
            "helioma/space/attic/light/set",
            br#"{"brightness":204}"#,
            &two,
        )
        .unwrap()
        .apply(&mut l);
        assert!((house_brightness(&l, &two) - 0.6).abs() < 1e-6);
        // One that is off does not count.
        command(
            "helioma/space/garage/light/set",
            br#"{"state":"OFF"}"#,
            &two,
        )
        .unwrap()
        .apply(&mut l);
        assert!((house_brightness(&l, &two) - 0.8).abs() < 1e-6);

        // State: what the house shows, then its own scene.
        let mut l = LightState::default();
        let get =
            |out: &[(String, String)], t: &str| out.iter().find(|(x, _)| x == t).unwrap().1.clone();
        let out = state(&l, &p, &sched);
        assert_eq!(get(&out, "helioma/space/garage/scene/state"), NO_SCENE);
        assert_eq!(get(&out, "helioma/space/garage/mode/state"), NO_MODE);
        command("helioma/space/garage/scene/set", b"Cozy", &p)
            .unwrap()
            .apply(&mut l);
        let out = state(&l, &p, &sched);
        assert_eq!(get(&out, "helioma/space/garage/scene/state"), "Cozy");
        assert_eq!(get(&out, "helioma/space/garage/mode/state"), NO_MODE);
        assert!(get(&out, "helioma/space/garage/light/state").contains("\"effect\":\"Cozy\""));

        command("helioma/space/garage/mode/set", b"Everyday", &p)
            .unwrap()
            .apply(&mut l);
        let out = state(&l, &p, &sched);
        assert_eq!(get(&out, "helioma/space/garage/scene/state"), BY_MODE);
        assert_eq!(get(&out, "helioma/space/garage/mode/state"), "Everyday");

        // A deleted space's entities are stale.
        assert!(!stale_config(
            "homeassistant/select/helioma/space_garage_mode/config",
            b"{}",
            &p
        ));
        assert!(stale_config(
            "homeassistant/select/helioma/space_gone_mode/config",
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
        assert_eq!(command(MODE_SET, b"Manual", &p).unwrap().mode, Some(None));
        assert_eq!(command(MODE_SET, b"No mode", &p).unwrap().mode, Some(None));
        assert!(command(SCENE_SET, BY_MODE.as_bytes(), &p).is_err());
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
        // The mode is what was picked, not the scene it shows.
        assert_eq!(light["effect"], Value::Null);
        assert_eq!(st[1].1, BY_MODE);
        assert_eq!(st[2].1, "Everyday");
        assert_eq!(st[3].1, "Sunset (Everyday)");
        assert_eq!(st[4], ("helioma/fade/state".into(), "1".into()));
        // Picking that same scene keeps it on: the mode ends.
        command(SCENE_SET, b"Sunset", &p).unwrap().apply(&mut l);
        let st = state(&l, &p, &ScheduleStatus::default());
        let light: Value = serde_json::from_str(&st[0].1).unwrap();
        assert_eq!(light["effect"], "Sunset");
        assert_eq!(st[1].1, "Sunset");
        assert_eq!(st[2].1, NO_MODE);
        assert_eq!(st[3].1, "Sunset (by hand)");
        l.on = false;
        assert_eq!(state(&l, &p, &ScheduleStatus::default())[3].1, "Off");
    }

    #[test]
    fn each_level_has_its_own_state_and_reason() {
        use crate::issues::{Issue, Level};
        let mut h = crate::health::Health {
            version: "test",
            uptime_s: 100,
            fps_target: 40,
            window: Default::default(),
            late_frames_total: 0,
            send_errors_total: 0,
            memory_mb: None,
            pixels: 0,
            universes: 0,
            nodes: vec![],
            project_error: None,
            project_path: String::new(),
            network: crate::health::NetworkHealth {
                interface: None,
                local: String::new(),
                poll_broadcast: std::net::Ipv4Addr::BROADCAST,
                warning: None,
            },
            issues: vec![],
        };
        let get =
            |h: &crate::health::Health| -> Value { serde_json::from_str(&health(h).1).unwrap() };
        let v = get(&h);
        for k in ["problem", "warning", "info"] {
            assert_eq!(v[k], "OFF");
        }
        assert_eq!(v["reason"], "OK");
        assert_eq!(v["status"], "OK");
        // Only the power limit: no error, so automations on it stay quiet.
        h.issues = vec![Issue {
            level: Level::Info,
            text: "Node C1 dimmed to its power limit".into(),
        }];
        let v = get(&h);
        assert_eq!(
            (&v["problem"], &v["warning"]),
            (&json!("OFF"), &json!("OFF"))
        );
        assert_eq!(v["info"], "ON");
        assert_eq!(v["info_reason"], "Node C1 dimmed to its power limit");
        for text in ["Node A offline", "Node B offline"] {
            h.issues.push(Issue {
                level: Level::Error,
                text: text.into(),
            });
        }
        let v = get(&h);
        assert_eq!(v["problem"], "ON");
        assert_eq!(v["reason"], "Node A offline; Node B offline");
        assert_eq!(v["warning_reason"], "OK");
        assert_eq!(
            v["status"],
            "Error: Node A offline; Node B offline | Info: Node C1 dimmed to its power limit"
        );
    }

    #[test]
    fn reason_fits_in_a_home_assistant_state() {
        let long = "x".repeat(300);
        assert_eq!(reason_text(&[&long]).chars().count(), 250);
    }
}
