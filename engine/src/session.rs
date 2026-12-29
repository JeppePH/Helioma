//! Sessions: the whole setup in one file you save, open and move to another PC.
//!
//! A session file (`*.helioma`) holds the project (map, patch, zones, scenes, modes, inputs,
//! bindings, power), the floor plan picture and what the lights were doing (on, brightness, scene,
//! mode). It does not hold this PC's settings: network card, MQTT broker and passwords, remote
//! access. Those stay with the computer, so a session file never carries a secret.
//!
//! The engine keeps running from its working copy in the data folder, which is saved on every
//! change. A session file is written only on File > Save, so the lights never depend on a file on
//! a USB stick or network share, and Helioma starts where it left off even if that file is gone.
//! Opening a session copies it into the working copy (the old one goes to the backups first).

use crate::model::Project;
use crate::state::LightState;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FORMAT: &str = "helioma-session";
pub const VERSION: u32 = 1;
/// File name extension, without the dot.
pub const EXTENSION: &str = "helioma";
/// How many recently used session files the File menu lists.
pub const RECENT_MAX: usize = 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionFile {
    pub format: String,
    pub version: u32,
    /// When it was written (RFC 3339, UTC). Informational.
    #[serde(default)]
    pub saved_at: String,
    pub project: Project,
    /// What the lights were doing. None: the lights keep doing what they do now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<LightState>,
    /// The floor plan picture. None in a session file: the session has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floorplan_image: Option<Picture>,
    /// Floor plan pictures of spaces, by space id.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub space_floorplans: std::collections::BTreeMap<String, Picture>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Picture {
    /// MIME type, e.g. `image/png`.
    #[serde(rename = "type")]
    pub kind: String,
    /// The picture, base64.
    pub data: String,
}

pub const PICTURE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/svg+xml", "image/webp"];

impl Picture {
    pub fn new(kind: &str, bytes: &[u8]) -> Self {
        Self {
            kind: kind.to_string(),
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        }
    }

    pub fn bytes(&self) -> Result<Vec<u8>, String> {
        if !PICTURE_TYPES.contains(&self.kind.as_str()) {
            return Err(format!(
                "the floor plan is {}, not a PNG, JPEG, SVG or WebP picture",
                self.kind
            ));
        }
        base64::engine::general_purpose::STANDARD
            .decode(self.data.trim())
            .map_err(|e| format!("the floor plan picture is damaged: {e}"))
    }
}

/// What was read from a file.
#[derive(Debug, Clone)]
pub struct Loaded {
    pub project: Project,
    pub light: Option<LightState>,
    /// Some(None): a session without a floor plan (remove the current one).
    /// None: a plain project file, which says nothing about the picture (keep the current one).
    pub floorplan: Option<Option<(String, Vec<u8>)>>,
    /// The spaces' floor plan pictures, by space id. None: a plain project file (keep them).
    pub space_floorplans: Option<std::collections::BTreeMap<String, (String, Vec<u8>)>>,
}

/// Read a session file, or a plain project file (`project.json`, a backup, an example).
pub fn parse(text: &str) -> Result<Loaded, String> {
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|e| format!("not a Helioma file: {e}"))?;
    let is_session = value.get("format").and_then(|f| f.as_str()) == Some(FORMAT);
    let mut loaded = if is_session {
        let light_version = value["light"]["version"].as_u64().unwrap_or(0) as u32;
        let mut s: SessionFile =
            serde_json::from_value(value).map_err(|e| format!("not a valid session file: {e}"))?;
        if s.version > VERSION {
            return Err(format!(
                "the session file has version {}, newer than this Helioma ({VERSION}); update Helioma",
                s.version
            ));
        }
        if let Some(l) = &mut s.light {
            l.migrate(light_version);
        }
        let floorplan = match &s.floorplan_image {
            Some(p) => Some((p.kind.clone(), p.bytes()?)),
            None => None,
        };
        let mut spaces = std::collections::BTreeMap::new();
        for (id, p) in &s.space_floorplans {
            spaces.insert(id.clone(), (p.kind.clone(), p.bytes()?));
        }
        Loaded {
            project: s.project,
            light: s.light,
            floorplan: Some(floorplan),
            space_floorplans: Some(spaces),
        }
    } else if value.get("stage").is_some() && value.get("name").is_some() {
        let project: Project =
            serde_json::from_value(value).map_err(|e| format!("not a valid project file: {e}"))?;
        Loaded {
            project,
            light: None,
            floorplan: None,
            space_floorplans: None,
        }
    } else {
        return Err("not a Helioma session or project file".into());
    };
    if loaded.project.version > crate::model::PROJECT_VERSION {
        return Err(format!(
            "the project has version {}, newer than this Helioma ({}); update Helioma",
            loaded.project.version,
            crate::model::PROJECT_VERSION
        ));
    }
    crate::signals::migrate_project(&mut loaded.project);
    Ok(loaded)
}

/// A light state that fits `project`: a scene or mode the project lacks is dropped (the free
/// look shows and scenes change by hand).
pub fn fit_light(mut light: LightState, project: &Project) -> LightState {
    if light
        .scene_id
        .as_deref()
        .is_some_and(|id| project.scene(id).is_none())
    {
        light.scene_id = None;
    }
    if light
        .mode
        .as_deref()
        .is_some_and(|m| !project.modes.iter().any(|x| x.id == m))
    {
        light.mode = None;
    }
    light
        .spaces
        .retain(|id, _| project.spaces.iter().any(|s| &s.id == id));
    light
        .zones
        .retain(|id, _| project.zones.iter().any(|z| &z.id == id));
    for z in light.zones.values_mut() {
        if z.scene_id
            .as_deref()
            .is_some_and(|id| project.scene(id).is_none())
        {
            z.scene_id = None;
        }
    }
    for sp in light.spaces.values_mut() {
        if sp
            .scene_id
            .as_deref()
            .is_some_and(|id| project.scene(id).is_none())
        {
            sp.scene_id = None;
        }
        if sp
            .mode
            .as_deref()
            .is_some_and(|m| !project.modes.iter().any(|x| x.id == m))
        {
            sp.mode = None;
        }
    }
    light
}

/// A short fingerprint of the session's content (project and floor plan), to tell whether it
/// changed since it was last saved to or opened from a file. FNV-1a: stable across builds.
pub fn digest(project: &Project, floorplan: Option<(&str, &[u8])>) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |bytes: &[u8]| {
        for b in bytes {
            h ^= *b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    };
    eat(&serde_json::to_vec(project).unwrap_or_default());
    if let Some((kind, bytes)) = floorplan {
        eat(b"\0floorplan\0");
        eat(kind.as_bytes());
        eat(bytes);
    }
    format!("{h:016x}")
}

/// Add `path` to the front of the recent list (no duplicates, at most `RECENT_MAX`).
pub fn push_recent(list: &mut Vec<PathBuf>, path: &Path) {
    let same = |p: &PathBuf| {
        if cfg!(windows) {
            p.to_string_lossy()
                .eq_ignore_ascii_case(&path.to_string_lossy())
        } else {
            p == path
        }
    };
    list.retain(|p| !same(p));
    list.insert(0, path.to_path_buf());
    list.truncate(RECENT_MAX);
}

/// The name shown for a session file: its file name without the extension.
pub fn display_name(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// Give a path without an extension the session extension.
pub fn with_extension(path: PathBuf) -> PathBuf {
    if path.extension().is_none() {
        path.with_extension(EXTENSION)
    } else {
        path
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_round_trip_with_picture() {
        let mut project = Project::empty();
        project.name = "Living room".into();
        let s = SessionFile {
            format: FORMAT.into(),
            version: VERSION,
            saved_at: "2026-12-09T12:00:00Z".into(),
            project: project.clone(),
            light: Some(LightState::default()),
            floorplan_image: Some(Picture::new("image/png", &[1, 2, 3, 250])),
            space_floorplans: [("first".to_string(), Picture::new("image/jpeg", &[7]))].into(),
        };
        let text = serde_json::to_string(&s).unwrap();
        let l = parse(&text).unwrap();
        assert_eq!(l.project.name, "Living room");
        assert_eq!(
            l.space_floorplans.unwrap()["first"],
            ("image/jpeg".to_string(), vec![7])
        );
        assert_eq!(l.light, Some(LightState::default()));
        assert_eq!(
            l.floorplan,
            Some(Some(("image/png".to_string(), vec![1, 2, 3, 250])))
        );
    }

    #[test]
    fn plain_project_opens_and_keeps_the_picture() {
        let text = serde_json::to_string(&Project::empty()).unwrap();
        let l = parse(&text).unwrap();
        assert!(l.light.is_none());
        assert!(l.floorplan.is_none());
    }

    #[test]
    fn rejects_other_files_and_newer_versions() {
        assert!(parse("{\"hello\": 1}").is_err());
        assert!(parse("not json").is_err());
        let mut v = serde_json::json!({
            "format": FORMAT, "version": VERSION + 1, "project": Project::empty()
        });
        assert!(parse(&v.to_string()).unwrap_err().contains("newer"));
        v["version"] = VERSION.into();
        v["floorplan_image"] = serde_json::json!({"type": "text/html", "data": ""});
        assert!(parse(&v.to_string()).is_err());
    }

    #[test]
    fn light_drops_what_the_project_lacks() {
        let light = LightState {
            scene_id: Some("gone".into()),
            mode: Some("gone".into()),
            ..Default::default()
        };
        let l = fit_light(light, &Project::empty());
        assert_eq!((l.scene_id, l.mode), (None, None));
    }

    #[test]
    fn recent_list_moves_to_front_and_is_capped() {
        let mut list = Vec::new();
        for i in 0..12 {
            push_recent(&mut list, Path::new(&format!("/s/{i}.helioma")));
        }
        push_recent(&mut list, Path::new("/s/5.helioma"));
        assert_eq!(list.len(), RECENT_MAX);
        assert_eq!(list[0], PathBuf::from("/s/5.helioma"));
        assert_eq!(list.iter().filter(|p| p.ends_with("5.helioma")).count(), 1);
    }

    #[test]
    fn digest_sees_project_and_picture_changes() {
        let p = Project::empty();
        let a = digest(&p, None);
        assert_eq!(a, digest(&p, None));
        assert_ne!(a, digest(&p, Some(("image/png", &[1]))));
        let mut q = p.clone();
        q.name = "other".into();
        assert_ne!(a, digest(&q, None));
    }
}
