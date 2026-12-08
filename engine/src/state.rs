//! State that must survive a restart, saved to disk on every change.
//!
//! - `state.json`: what the lights are doing (on/off, brightness, pattern). Later: mode, scene, overrides.
//! - `settings.json`: engine settings (network card, project file).

use crate::render::Pattern;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LightState {
    pub on: bool,
    /// Master brightness, 0..1.
    pub brightness: f32,
    pub pattern: Pattern,
}

impl Default for LightState {
    fn default() -> Self {
        Self {
            on: true,
            brightness: 0.5,
            pattern: Pattern::default(),
        }
    }
}

impl LightState {
    pub fn gain(&self) -> f32 {
        if self.on {
            self.brightness.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }
}

/// A partial update from the API: only the fields that are set change.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LightStatePatch {
    pub on: Option<bool>,
    pub brightness: Option<f32>,
    pub pattern: Option<Pattern>,
}

impl LightStatePatch {
    pub fn apply(self, s: &mut LightState) {
        if let Some(on) = self.on {
            s.on = on;
        }
        if let Some(b) = self.brightness {
            s.brightness = if b.is_finite() {
                b.clamp(0.0, 1.0)
            } else {
                s.brightness
            };
        }
        if let Some(p) = self.pattern {
            s.pattern = p;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_atomic_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        assert_eq!(load_or_default::<LightState>(&path), LightState::default());
        let s = LightState {
            on: false,
            brightness: 0.2,
            pattern: Pattern::Solid {
                color: [1.0, 0.0, 0.0],
            },
        };
        save_json(&path, &s).unwrap();
        assert_eq!(load_or_default::<LightState>(&path), s);
        assert!(!path.with_extension("json.tmp").exists());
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
}
