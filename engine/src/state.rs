//! State that must survive a restart, saved to disk on every change.
//!
//! - `state.json`: what the lights are doing (on/off, brightness, the scene's layers). Later: mode, overrides.
//! - `settings.json`: engine settings (network card, project file).

use crate::render::{Blend, Scene};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LightState {
    /// How to read the file: see [`LightState::migrate`].
    pub version: u32,
    /// Off turns everything off, every space included.
    pub on: bool,
    /// The brightness last set for the whole house, 0..1. Setting it sets every space's, so
    /// nothing dims the lights that their own sliders don't show. It counts for spaces not listed
    /// in `spaces`, and for strips outside every space unless `outside` is set.
    pub brightness: f32,
    /// Brightness of the strips outside every space, once it is set apart from the house's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outside: Option<f32>,
    /// The look shown when no saved scene is picked (or the picked one is missing).
    pub scene: Scene,
    /// The saved scene the lights show (id in the project's library).
    pub scene_id: Option<String>,
    /// The mode that picks scenes through the day. None: `scene_id` was picked by hand and stays.
    pub mode: Option<String>,
    /// Fade time of the last change (scene, on/off, brightness), in seconds.
    pub fade: f32,
    /// Fade for changes that don't say how long to take (the UI's buttons, Home Assistant without
    /// a transition), in seconds.
    pub default_fade: f32,
    /// Each zone's own light (id in the project's zones), laid over what its space shows. A zone
    /// not listed is off: its strips show the space. (Up to 0.9.10 `zones` held a dimmer per
    /// zone, which meant something else, so it is not read.)
    #[serde(rename = "zone_lights", skip_serializing_if = "BTreeMap::is_empty")]
    pub zones: BTreeMap<String, ZoneLight>,
    /// Each space's own light (id in the project's spaces). A space not listed is on, at the
    /// house's brightness, and shows the house's scene.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub spaces: BTreeMap<String, SpaceLight>,
    /// Who last picked the scene, the mode or on/off (Live, or Home Assistant).
    #[serde(skip_serializing_if = "SetBy::is_live")]
    pub by: SetBy,
}

/// Who made the last choice of what plays. A mode's slot changes keep the choice of whoever
/// started the mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SetBy {
    /// The Live page (or any other API client).
    #[default]
    Live,
    HomeAssistant,
}

impl SetBy {
    fn is_live(&self) -> bool {
        *self == SetBy::Live
    }
}

/// One space's light. Without its own scene the space shows the whole house's scene (drawn inside
/// its box, like every scene). Its brightness is its own either way; the house's on/off still
/// turns it off.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpaceLight {
    pub on: bool,
    /// Perceived brightness, 0..1.
    pub brightness: f32,
    /// The space's own saved scene. None: it follows the house.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    /// The space's own mode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    /// Fade time of the space's last change, in seconds.
    pub fade: f32,
    /// Who last picked the space's scene, mode or on/off.
    #[serde(skip_serializing_if = "SetBy::is_live")]
    pub by: SetBy,
}

impl Default for SpaceLight {
    fn default() -> Self {
        Self {
            on: true,
            brightness: 1.0,
            scene_id: None,
            mode: None,
            fade: 1.0,
            by: SetBy::Live,
        }
    }
}

impl SpaceLight {
    /// Perceived level, 0..1: the brightness, or 0 when off.
    pub fn level(&self) -> f32 {
        if self.on {
            self.brightness.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    /// Shows a scene of its own instead of following the house.
    pub fn own(&self) -> bool {
        self.scene_id.is_some() || self.mode.is_some()
    }

    /// The same as not being listed, in a house at brightness `house`.
    fn is_default(&self, house: f32) -> bool {
        self.on && self.brightness == house && !self.own()
    }

    /// The space as a light state of its own (for the scheduler and the day simulator, which
    /// work on a `LightState`).
    pub fn as_light(&self, house: &LightState) -> LightState {
        LightState {
            version: STATE_VERSION,
            on: self.on,
            brightness: self.brightness,
            outside: None,
            scene: crate::render::Scene::default(),
            scene_id: self.scene_id.clone(),
            mode: self.mode.clone(),
            fade: self.fade,
            default_fade: house.default_fade,
            zones: BTreeMap::new(),
            spaces: BTreeMap::new(),
            by: self.by,
        }
    }
}

/// A change to one space: only the fields that are set change.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct SpacePatch {
    pub on: Option<bool>,
    pub brightness: Option<f32>,
    /// Present and null: follow the house again (and drop the space's mode). A scene id: show
    /// it in this space.
    #[serde(default, with = "double_option")]
    pub scene_id: Option<Option<String>>,
    /// Present and null: no mode of its own.
    #[serde(default, with = "double_option")]
    pub mode: Option<Option<String>>,
}

/// Colour temperature of a zone that has not been set: warm white.
pub const ZONE_KELVIN: f32 = 3000.0;
/// Coldest and warmest white a zone gives.
pub const KELVIN_RANGE: std::ops::RangeInclusive<f32> = 2000.0..=6500.0;

/// A zone's own light: a layer over the scene or mode of its space. While it is on it covers,
/// adds to or multiplies what is under it; off, the space shows as if the zone was not there.
/// The house's and the space's brightness and on/off do not reach it, except that turning the
/// house off turns its zones off too.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ZoneLight {
    pub on: bool,
    /// Perceived brightness, 0..1.
    pub brightness: f32,
    /// White of this colour temperature, when no scene is picked.
    pub kelvin: f32,
    /// A saved scene instead of white.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    /// How the light meets what is under it (`Normal`: instead of it).
    pub blend: Blend,
    /// Fade time of the zone's last change, in seconds.
    pub fade: f32,
}

impl Default for ZoneLight {
    fn default() -> Self {
        Self {
            on: false,
            brightness: 1.0,
            kelvin: ZONE_KELVIN,
            scene_id: None,
            blend: Blend::Normal,
            fade: 1.0,
        }
    }
}

/// A change to one zone: only the fields that are set change.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct ZonePatch {
    pub on: Option<bool>,
    pub brightness: Option<f32>,
    /// White of this colour temperature (instead of a scene).
    pub kelvin: Option<f32>,
    /// Null: white. A scene id: that scene.
    #[serde(default, with = "double_option")]
    pub scene_id: Option<Option<String>>,
    pub blend: Option<Blend>,
}

impl Default for LightState {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            on: true,
            brightness: 0.5,
            outside: None,
            scene: Scene::warm_white(),
            scene_id: None,
            mode: None,
            fade: 1.0,
            default_fade: 1.0,
            zones: BTreeMap::new(),
            spaces: BTreeMap::new(),
            by: SetBy::Live,
        }
    }
}

/// Version of [`LightState`] in `state.json` and session files.
pub const STATE_VERSION: u32 = 2;

/// Longest fade, in seconds.
pub const MAX_FADE: f32 = 600.0;

/// How the eye sees light: output = perceived brightness to this power.
pub const BRIGHTNESS_GAMMA: f32 = 2.2;

/// Perceived brightness (0..1) to light output (0..1).
pub fn brightness_curve(b: f32) -> f32 {
    b.clamp(0.0, 1.0).powf(BRIGHTNESS_GAMMA)
}

impl LightState {
    /// The scene to show: the picked saved scene, else the free look.
    pub fn resolve<'a>(&'a self, project: &'a crate::model::Project) -> &'a Scene {
        self.scene_id
            .as_deref()
            .and_then(|id| project.scene(id))
            .map(|s| &s.scene)
            .unwrap_or(&self.scene)
    }

    /// Perceived level (0..1) of the strips outside every space, 0 when off. Fades move this.
    pub fn outside_level(&self) -> f32 {
        if self.on {
            self.outside.unwrap_or(self.brightness).clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    /// Set the brightness of the house: of every space, and of the strips outside them.
    pub fn set_brightness(&mut self, b: f32, fade: f32) {
        self.set_brightness_where(b, fade, |_| true);
    }

    /// Set the brightness where the house's scene shows (a slot of the house's mode does this);
    /// spaces with a scene or mode of their own keep theirs.
    pub fn set_brightness_following(&mut self, b: f32, fade: f32) {
        self.set_brightness_where(b, fade, |sp| !sp.own());
    }

    fn set_brightness_where(&mut self, b: f32, fade: f32, which: impl Fn(&SpaceLight) -> bool) {
        self.brightness = b.clamp(0.0, 1.0);
        self.outside = None;
        for sp in self.spaces.values_mut().filter(|sp| which(sp)) {
            sp.brightness = self.brightness;
            sp.fade = fade;
        }
    }

    /// Bring a state written as `version` (0: before versions) up to date. Up to 0.9.12 the
    /// house's brightness dimmed the spaces showing its scene on top of their own; it goes into
    /// theirs, so the lights look the same.
    pub fn migrate(&mut self, version: u32) {
        if version < 2 {
            let house = self.brightness;
            for sp in self.spaces.values_mut().filter(|sp| !sp.own()) {
                sp.brightness *= house;
            }
        }
        self.version = STATE_VERSION;
    }

    /// A zone's own light (off when not set).
    pub fn zone(&self, id: &str) -> ZoneLight {
        self.zones.get(id).cloned().unwrap_or_default()
    }

    /// A space's own light (as the house when not set: its brightness and last fade).
    pub fn space(&self, id: &str) -> SpaceLight {
        self.spaces.get(id).cloned().unwrap_or(SpaceLight {
            brightness: self.brightness,
            fade: self.fade,
            ..SpaceLight::default()
        })
    }

    pub fn gain(&self) -> f32 {
        if self.on {
            brightness_curve(self.brightness)
        } else {
            0.0
        }
    }
}

/// A partial update from the API: only the fields that are set change.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LightStatePatch {
    pub on: Option<bool>,
    /// Of the whole house: every space, and the strips outside them.
    pub brightness: Option<f32>,
    /// Of the strips outside every space only.
    pub outside: Option<f32>,
    /// A free look (not from the library). Picks no saved scene.
    pub scene: Option<Scene>,
    /// Show a saved scene.
    pub scene_id: Option<String>,
    /// Present and null: no mode. Absent: unchanged.
    #[serde(default, with = "double_option")]
    pub mode: Option<Option<String>>,
    /// Fade for this change (scene, on/off, brightness), in seconds. Absent: `default_fade`.
    pub fade: Option<f32>,
    /// Set the fade used when a change gives none.
    pub default_fade: Option<f32>,
    /// Zones to change, by zone id.
    #[serde(default, rename = "zone_lights")]
    pub zones: BTreeMap<String, ZonePatch>,
    /// Spaces to change, by space id.
    #[serde(default)]
    pub spaces: BTreeMap<String, SpacePatch>,
    /// Who sends the change (set by the engine, not read from the request).
    #[serde(skip)]
    pub by: SetBy,
}

pub(crate) mod double_option {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Option::<T>::deserialize(d).map(Some)
    }
}

impl LightStatePatch {
    /// Check ids against the project before applying.
    pub fn check(&self, project: &crate::model::Project) -> Result<(), String> {
        if let Some(id) = &self.scene_id {
            if project.scene(id).is_none() {
                return Err(format!("scene '{id}' is not in the library"));
            }
        }
        if let Some(Some(id)) = &self.mode {
            if !project.modes.iter().any(|m| &m.id == id) {
                return Err(format!("mode '{id}' is not in the project"));
            }
        }
        for (id, z) in &self.zones {
            if !project.zones.iter().any(|z| &z.id == id) {
                return Err(format!("zone '{id}' is not in the project"));
            }
            if let Some(Some(sc)) = &z.scene_id {
                if project.scene(sc).is_none() {
                    return Err(format!("scene '{sc}' is not in the library"));
                }
            }
        }
        for (id, sp) in &self.spaces {
            if !project.spaces.iter().any(|s| &s.id == id) {
                return Err(format!("space '{id}' is not in the project"));
            }
            if let Some(Some(sc)) = &sp.scene_id {
                if project.scene(sc).is_none() {
                    return Err(format!("scene '{sc}' is not in the library"));
                }
            }
            if let Some(Some(m)) = &sp.mode {
                if !project.modes.iter().any(|x| &x.id == m) {
                    return Err(format!("mode '{m}' is not in the project"));
                }
            }
        }
        Ok(())
    }

    /// Apply to `s`. The last pick stays on: a scene picked by hand ends the running mode, and a
    /// mode runs until a scene or another mode is picked.
    pub fn apply(self, s: &mut LightState) {
        if let Some(d) = self.default_fade.filter(|f| f.is_finite()) {
            s.default_fade = d.clamp(0.0, MAX_FADE);
        }
        let visible = self.on.is_some()
            || self.brightness.is_some()
            || self.outside.is_some()
            || self.scene.is_some()
            || self.scene_id.is_some()
            || !self.zones.is_empty()
            || !self.spaces.is_empty();
        let fade = self
            .fade
            .filter(|f| f.is_finite())
            .unwrap_or(s.default_fade)
            .clamp(0.0, MAX_FADE);
        if visible {
            s.fade = fade;
        }
        // A scene or mode for the whole house reaches every space: the last pick wins.
        if self.scene.is_some() || self.scene_id.is_some() || matches!(self.mode, Some(Some(_))) {
            for sp in s.spaces.values_mut().filter(|sp| sp.own()) {
                sp.scene_id = None;
                sp.mode = None;
                sp.fade = fade;
            }
        }
        // Before the spaces' own changes, which win when both are sent.
        if let Some(b) = self.brightness.filter(|b| b.is_finite()) {
            s.set_brightness(b, fade);
        }
        if let Some(b) = self.outside.filter(|b| b.is_finite()) {
            s.outside = Some(b.clamp(0.0, 1.0));
        }
        let house = s.brightness;
        s.spaces.retain(|_, sp| !sp.is_default(house));
        for (id, p) in self.spaces {
            let mut cur = s.space(&id);
            cur.fade = fade;
            if p.on.is_some() || p.scene_id.is_some() || p.mode.is_some() {
                cur.by = self.by;
            }
            if let Some(on) = p.on {
                cur.on = on;
            }
            if let Some(b) = p.brightness.filter(|b| b.is_finite()) {
                cur.brightness = b.clamp(0.0, 1.0);
            }
            // A scene of its own, or null to follow the house again: the space's mode ends.
            if let Some(sc) = p.scene_id {
                cur.scene_id = sc;
                cur.mode = None;
            }
            if let Some(mode) = p.mode {
                // Manual where the house's pick shows: keep that scene here, without its mode.
                if mode.is_none() && !cur.own() {
                    cur.scene_id = s.scene_id.clone();
                }
                cur.mode = mode;
            }
            if cur.is_default(house) {
                s.spaces.remove(&id);
            } else {
                s.spaces.insert(id, cur);
            }
        }
        if let Some(on) = self.on {
            s.on = on;
            // Everything off means everything; a zone can then be turned on by itself.
            if !on {
                for z in s.zones.values_mut().filter(|z| z.on) {
                    z.on = false;
                    z.fade = fade;
                }
            }
        }
        for (id, z) in self.zones {
            let cur = s.zones.entry(id).or_default();
            cur.fade = fade;
            if let Some(on) = z.on {
                cur.on = on;
            }
            if let Some(b) = z.brightness.filter(|b| b.is_finite()) {
                cur.brightness = b.clamp(0.0, 1.0);
            }
            if let Some(k) = z.kelvin.filter(|k| k.is_finite()) {
                cur.kelvin = k.clamp(*KELVIN_RANGE.start(), *KELVIN_RANGE.end());
                cur.scene_id = None;
            }
            if let Some(sc) = z.scene_id {
                cur.scene_id = sc;
            }
            if let Some(b) = z.blend {
                cur.blend = b;
            }
        }
        let manual = self.scene.is_some() || self.scene_id.is_some();
        if manual || self.on.is_some() || self.mode.is_some() {
            s.by = self.by;
        }
        if let Some(sc) = self.scene {
            s.scene = sc;
            s.scene_id = None;
        }
        if let Some(id) = self.scene_id {
            s.scene_id = Some(id);
        }
        if manual {
            s.mode = None;
        }
        if let Some(mode) = self.mode {
            s.mode = mode;
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// IPv4 address of the network card used for Art-Net. None: all cards.
    pub interface: Option<Ipv4Addr>,
    /// Project file to load at start.
    pub project_path: Option<PathBuf>,
    /// MQTT broker for sensors and Home Assistant.
    pub mqtt: Option<MqttSettings>,
    /// Who else on the network may open the UI and use the HTTP API. This PC always may.
    pub remote: RemoteAccess,
    /// Password for `RemoteAccess::Password` (any user name).
    #[serde(with = "crate::secret::field", skip_serializing_if = "Option::is_none")]
    pub remote_password: Option<String>,
    /// The session file last saved or opened (File > Save writes here). None: not saved to a
    /// file yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_path: Option<PathBuf>,
    /// Session files used lately, newest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub recent_sessions: Vec<PathBuf>,
    /// Fingerprint of the session when it was last saved to or opened from a file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_digest: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteAccess {
    /// Anyone on the network.
    #[default]
    Open,
    /// With the password (HTTP basic auth, so scripts can send it too).
    Password,
    /// Only this PC.
    Off,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MqttSettings {
    pub host: String,
    #[serde(default = "mqtt_port")]
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(
        default,
        with = "crate::secret::field",
        skip_serializing_if = "Option::is_none"
    )]
    pub password: Option<String>,
    /// Let Home Assistant find Helioma (MQTT discovery) and set on/off, brightness, scene and mode.
    #[serde(default)]
    pub home_assistant: bool,
}

fn mqtt_port() -> u16 {
    1883
}

/// Read JSON from `path`, or the default if the file is missing.
/// A file that exists but cannot be read is kept as `<name>.bad` and the default is used,
/// so a corrupt file never stops the engine.
pub fn load_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return T::default(),
        Err(e) => {
            tracing::error!("cannot read {}: {e}; using defaults", path.display());
            return T::default();
        }
    };
    match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            let bad = path.with_extension("json.bad");
            tracing::error!(
                "{} is not valid ({e}); kept as {} and using defaults",
                path.display(),
                bad.display()
            );
            let _ = std::fs::rename(path, bad);
            T::default()
        }
    }
}

/// Load `state.json`. Before 0.9.9 a scene picked by hand only paused the mode
/// (`override_until`); such a scene now stays on, so its mode ends instead of coming back.
pub fn load_light(path: &Path) -> LightState {
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Hold {
        override_until: Option<i64>,
        spaces: BTreeMap<String, Hold>,
        version: u32,
    }
    let hold: Hold = std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let mut light: LightState = load_or_default(path);
    if hold.override_until.is_some() {
        light.mode = None;
    }
    for (id, sp) in &mut light.spaces {
        if hold
            .spaces
            .get(id)
            .is_some_and(|h| h.override_until.is_some())
        {
            sp.mode = None;
        }
    }
    light.migrate(hold.version);
    light
}

/// Write JSON atomically: to a temp file next to it, then rename over the old one,
/// so a crash or power cut mid-write never leaves a half-written file.
pub fn save_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(value).map_err(std::io::Error::other)?;
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

/// Default folder for state and settings: %APPDATA%\Helioma on Windows, ~/.config/helioma elsewhere.
pub fn default_data_dir() -> PathBuf {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("Helioma");
    }
    if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
        return PathBuf::from(xdg).join("helioma");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join(".config").join("helioma");
    }
    PathBuf::from("helioma-data")
}

/// Copy `file` into `dir` as `project-<UTC time>.json` before it is overwritten, and keep only
/// the newest `keep` copies. Does nothing when the file does not exist yet.
pub fn backup(file: &Path, dir: &Path, keep: usize) -> std::io::Result<Option<PathBuf>> {
    if !file.exists() {
        return Ok(None);
    }
    std::fs::create_dir_all(dir)?;
    let name = format!(
        "project-{}.json",
        chrono::Utc::now().format("%Y%m%d-%H%M%S%.3f")
    );
    let to = dir.join(name);
    std::fs::copy(file, &to)?;
    let mut all: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("project-") && n.ends_with(".json"))
        })
        .collect();
    all.sort();
    let extra = all.len().saturating_sub(keep);
    for old in &all[..extra] {
        let _ = std::fs::remove_file(old);
    }
    Ok(Some(to))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_space_scene_ends_its_mode_and_null_follows_the_house() {
        use super::*;
        let mut s = LightState {
            mode: Some("home".into()),
            ..Default::default()
        };
        let patch = |p: SpacePatch| LightStatePatch {
            spaces: [("garage".to_string(), p)].into(),
            ..Default::default()
        };
        patch(SpacePatch {
            mode: Some(Some("evening".into())),
            ..Default::default()
        })
        .apply(&mut s);
        assert!(s.space("garage").own());
        patch(SpacePatch {
            scene_id: Some(Some("work".into())),
            ..Default::default()
        })
        .apply(&mut s);
        let g = s.space("garage");
        assert_eq!((g.scene_id.as_deref(), g.mode), (Some("work"), None));
        assert_eq!(s.mode.as_deref(), Some("home"), "the house's mode runs on");
        // Following the house again drops the scene and the mode, and nothing is stored.
        patch(SpacePatch {
            scene_id: Some(None),
            ..Default::default()
        })
        .apply(&mut s);
        assert!(s.spaces.is_empty());
        // Ids are checked against the project.
        let mut p = crate::model::Project::empty();
        assert!(patch(SpacePatch::default()).check(&p).is_err());
        p.spaces.push(crate::model::Space {
            id: "garage".into(),
            name: "Garage".into(),
            color: "#fff".into(),
            x: 0.0,
            y: 0.0,
            w: 10.0,
            h: 10.0,
            north: None,
            floorplan: None,
        });
        assert!(patch(SpacePatch::default()).check(&p).is_ok());
        let missing = patch(SpacePatch {
            scene_id: Some(Some("nope".into())),
            ..Default::default()
        });
        assert!(missing.check(&p).is_err());
    }

    #[test]
    fn who_picked_what_plays_is_kept() {
        use super::*;
        let mut s = LightState::default();
        LightStatePatch {
            scene_id: Some("party".into()),
            by: SetBy::HomeAssistant,
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.by, SetBy::HomeAssistant);
        // Brightness alone is not a choice of what plays.
        LightStatePatch {
            brightness: Some(0.2),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.by, SetBy::HomeAssistant);
        LightStatePatch {
            mode: Some(Some("home".into())),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.by, SetBy::Live);
        // The request can't claim to be Home Assistant.
        let p: LightStatePatch =
            serde_json::from_str(r#"{"on": true, "by": "home_assistant"}"#).unwrap();
        assert_eq!(p.by, SetBy::Live);
    }

    #[test]
    fn backups_keep_the_newest() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("project.json");
        let backups = dir.path().join("backups");
        assert!(super::backup(&file, &backups, 3).unwrap().is_none());
        for i in 0..5 {
            std::fs::write(&file, format!("{i}")).unwrap();
            super::backup(&file, &backups, 3).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let mut names: Vec<_> = std::fs::read_dir(&backups)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        names.sort();
        assert_eq!(names.len(), 3);
        assert_eq!(std::fs::read_to_string(&names[2]).unwrap(), "4");
    }

    use super::*;

    #[test]
    fn round_trip_and_atomic_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        assert_eq!(load_or_default::<LightState>(&path), LightState::default());
        let s = LightState {
            version: STATE_VERSION,
            on: false,
            brightness: 0.2,
            outside: Some(0.7),
            scene: Scene::default(),
            scene_id: Some("evening".into()),
            mode: Some("home".into()),
            fade: 2.0,
            default_fade: 3.5,
            zones: [(
                "kitchen".to_string(),
                ZoneLight {
                    on: true,
                    brightness: 0.4,
                    kelvin: 4000.0,
                    scene_id: Some("work".into()),
                    blend: Blend::Add,
                    fade: 0.5,
                },
            )]
            .into(),
            spaces: [(
                "garage".to_string(),
                SpaceLight {
                    brightness: 0.6,
                    scene_id: Some("work".into()),
                    mode: Some("garage".into()),
                    by: SetBy::HomeAssistant,
                    ..SpaceLight::default()
                },
            )]
            .into(),
            by: SetBy::HomeAssistant,
        };
        save_json(&path, &s).unwrap();
        assert_eq!(load_or_default::<LightState>(&path), s);
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn a_zone_has_a_light_of_its_own() {
        let mut p = crate::model::Project::empty();
        p.zones = vec![crate::model::Zone {
            id: "desk".into(),
            name: "Desk".into(),
            color: "#fff".into(),
            space: None,
            area: None,
            soft_edge: 0.0,
        }];
        let patch = |z: ZonePatch| LightStatePatch {
            zones: [("desk".to_string(), z)].into(),
            ..Default::default()
        };
        let mut s = LightState {
            scene_id: Some("party".into()),
            ..Default::default()
        };
        assert!(!s.zone("desk").on);
        let on = patch(ZonePatch {
            on: Some(true),
            brightness: Some(2.0),
            ..Default::default()
        });
        on.check(&p).unwrap();
        on.clone().apply(&mut s);
        let z = s.zone("desk");
        assert!(z.on && z.brightness == 1.0 && z.kelvin == ZONE_KELVIN);
        // A scene, then white again.
        patch(ZonePatch {
            scene_id: Some(Some("work".into())),
            ..Default::default()
        })
        .apply(&mut s);
        assert_eq!(s.zone("desk").scene_id.as_deref(), Some("work"));
        patch(ZonePatch {
            kelvin: Some(9000.0),
            ..Default::default()
        })
        .apply(&mut s);
        assert_eq!(s.zone("desk").scene_id, None);
        assert_eq!(s.zone("desk").kelvin, 6500.0);
        // Another scene for the house leaves the zone alone; turning the house off does not.
        LightStatePatch {
            scene_id: Some("calm".into()),
            ..Default::default()
        }
        .apply(&mut s);
        assert!(s.zone("desk").on);
        LightStatePatch {
            on: Some(false),
            ..Default::default()
        }
        .apply(&mut s);
        assert!(!s.zone("desk").on);
        // On by itself while the house is off.
        on.apply(&mut s);
        assert!(s.zone("desk").on && !s.on);
        let unknown = LightStatePatch {
            zones: [("nope".to_string(), ZonePatch::default())].into(),
            ..Default::default()
        };
        assert!(unknown.check(&p).is_err());
        let no_scene = patch(ZonePatch {
            scene_id: Some(Some("nope".into())),
            ..Default::default()
        });
        assert!(no_scene.check(&p).is_err());
    }

    #[test]
    fn zone_dimmers_of_older_versions_do_not_turn_zones_on() {
        let old = r#"{"on":true,"brightness":0.5,"zones":{"desk":{"on":true,"brightness":0.4}}}"#;
        let s: LightState = serde_json::from_str(old).unwrap();
        assert!(s.zones.is_empty());
    }

    #[test]
    fn corrupt_file_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, "{ not json").unwrap();
        assert_eq!(load_or_default::<LightState>(&path), LightState::default());
        assert!(dir.path().join("state.json.bad").exists());
    }

    #[test]
    fn patch_clamps_brightness_and_keeps_other_fields() {
        let mut s = LightState::default();
        LightStatePatch {
            brightness: Some(7.0),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.brightness, 1.0);
        assert!(s.on);
        LightStatePatch {
            on: Some(false),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.gain(), 0.0);
    }

    #[test]
    fn changes_fade_over_their_own_time_or_the_default() {
        let mut s = LightState::default();
        // Old state files have no default fade: 1 s.
        let old: LightState = serde_json::from_str(r#"{"on": true, "fade": 4}"#).unwrap();
        assert_eq!(old.default_fade, 1.0);
        LightStatePatch {
            default_fade: Some(5.0),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.default_fade, 5.0);
        assert_eq!(
            s.fade, 1.0,
            "setting the default changes nothing on the lights"
        );
        LightStatePatch {
            on: Some(false),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.fade, 5.0);
        LightStatePatch {
            brightness: Some(0.3),
            fade: Some(0.2),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.fade, 0.2);
        LightStatePatch {
            default_fade: Some(f32::NAN),
            fade: Some(9999.0),
            on: Some(true),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.default_fade, 5.0);
        assert_eq!(s.fade, MAX_FADE);
    }

    #[test]
    fn the_last_pick_stays_on() {
        let mut s = LightState {
            mode: Some("home".into()),
            ..Default::default()
        };
        // Brightness and on/off leave the mode running.
        LightStatePatch {
            on: Some(true),
            brightness: Some(0.4),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.mode.as_deref(), Some("home"));
        LightStatePatch {
            scene_id: Some("party".into()),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(
            (s.scene_id.as_deref(), s.mode.as_deref()),
            (Some("party"), None)
        );
        LightStatePatch {
            mode: Some(Some("home".into())),
            ..Default::default()
        }
        .apply(&mut s);
        assert_eq!(s.mode.as_deref(), Some("home"));
        // No mode: the scene showing now stays.
        let p: LightStatePatch = serde_json::from_str(r#"{"mode": null}"#).unwrap();
        p.apply(&mut s);
        assert_eq!(
            (s.scene_id.as_deref(), s.mode.as_deref()),
            (Some("party"), None)
        );
    }

    #[test]
    fn a_pick_for_the_house_reaches_every_space() {
        let mut s = LightState {
            scene_id: Some("day".into()),
            mode: Some("home".into()),
            ..Default::default()
        };
        let patch = |v: &str| serde_json::from_str::<LightStatePatch>(v).unwrap();
        patch(r#"{"spaces": {"garage": {"scene_id": "work", "brightness": 0.5}, "attic": {"mode": "night"}}}"#)
            .apply(&mut s);
        // Dimming, on/off and stopping the house's mode leave the spaces' own picks alone.
        patch(r#"{"brightness": 0.7, "on": true, "mode": null}"#).apply(&mut s);
        assert_eq!(s.space("garage").scene_id.as_deref(), Some("work"));
        assert_eq!(s.space("attic").mode.as_deref(), Some("night"));
        // The house's brightness is every space's.
        assert_eq!(s.space("garage").brightness, 0.7);
        assert_eq!(s.space("attic").brightness, 0.7);
        patch(r#"{"spaces": {"garage": {"brightness": 0.5}}}"#).apply(&mut s);
        // A mode for the house ends the picks; a space keeps its own brightness.
        patch(r#"{"mode": "home"}"#).apply(&mut s);
        assert!(!s.space("garage").own());
        assert_eq!(s.space("garage").brightness, 0.5);
        assert!(!s.spaces.contains_key("attic"));
        // Manual in one space keeps the scene the house's mode shows there.
        patch(r#"{"spaces": {"garage": {"mode": null}}}"#).apply(&mut s);
        assert_eq!(s.space("garage").scene_id.as_deref(), Some("day"));
        assert_eq!(s.mode.as_deref(), Some("home"));
    }

    #[test]
    fn a_brightness_for_one_part_leaves_the_others_alone() {
        let mut s = LightState::default();
        let patch = |v: &str| serde_json::from_str::<LightStatePatch>(v).unwrap();
        patch(r#"{"spaces": {"garage": {"brightness": 0.2}}}"#).apply(&mut s);
        patch(r#"{"outside": 0.9}"#).apply(&mut s);
        assert_eq!(s.space("garage").brightness, 0.2);
        assert_eq!(s.space("attic").brightness, 0.5);
        assert_eq!(s.outside_level(), 0.9);
        // A slot of the house's mode: where its scene shows, not in a space with its own.
        patch(r#"{"spaces": {"attic": {"scene_id": "work"}}}"#).apply(&mut s);
        s.set_brightness_following(0.3, 2.0);
        assert_eq!(s.space("garage").brightness, 0.3);
        assert_eq!(s.space("attic").brightness, 0.5);
        assert_eq!(s.outside_level(), 0.3);
        // For the whole house: everywhere.
        patch(r#"{"brightness": 0.4}"#).apply(&mut s);
        assert_eq!(s.space("garage").brightness, 0.4);
        assert_eq!(s.space("attic").brightness, 0.4);
        assert_eq!(s.outside_level(), 0.4);
        // Sent together, the space's own wins.
        patch(r#"{"brightness": 0.6, "spaces": {"garage": {"brightness": 0.1}}}"#).apply(&mut s);
        assert_eq!(s.space("garage").brightness, 0.1);
        assert_eq!(s.space("attic").brightness, 0.6);
    }

    #[test]
    fn the_house_brightness_of_an_older_version_goes_into_the_spaces_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(
            &path,
            r#"{"brightness": 0.5, "scene_id": "day", "spaces": {
                "garage": {"brightness": 0.4},
                "attic": {"brightness": 0.8, "scene_id": "work"}}}"#,
        )
        .unwrap();
        let l = load_light(&path);
        assert_eq!(l.space("garage").brightness, 0.2);
        assert_eq!(
            l.space("attic").brightness,
            0.8,
            "the house never dimmed it"
        );
        assert_eq!(l.space("hall").brightness, 0.5);
        save_json(&path, &l).unwrap();
        assert_eq!(load_light(&path), l);
    }

    #[test]
    fn a_mode_paused_by_an_older_version_does_not_come_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(
            &path,
            r#"{"scene_id": "party", "mode": "home", "override_until": 99, "spaces": {
                "garage": {"scene_id": "work", "mode": "day", "override_until": 99},
                "attic": {"scene_id": "work", "mode": "day"}}}"#,
        )
        .unwrap();
        let l = load_light(&path);
        assert_eq!(
            (l.scene_id.as_deref(), l.mode.as_deref()),
            (Some("party"), None)
        );
        assert_eq!(l.space("garage").mode, None);
        assert_eq!(l.space("attic").mode.as_deref(), Some("day"));
        std::fs::write(&path, r#"{"mode": "home", "override_until": null}"#).unwrap();
        assert_eq!(load_light(&path).mode.as_deref(), Some("home"));
    }
}
