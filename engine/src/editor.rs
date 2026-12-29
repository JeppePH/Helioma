//! What the editor pages put on the lights when asked to.
//!
//! Live (or Home Assistant) decides what plays: a fixed scene or a mode, for the house and each
//! space. The editors only borrow the lights: "Show on strips" in Scenes and Mapping plays the
//! open scene, so edits show on the real strips (and "Preview" in Modes plays a mode). Turning it
//! off or going to another page gives the lights back to Live's choice. Without it the open scene
//! shows on the canvas only (see [`crate::draft`]). A preview lives in memory only, never in `state.json`, and
//! ends by itself when the UI stops renewing it (closed, crashed, network gone).

use crate::model::Project;
use crate::state::LightState;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

/// A preview ends this long after the UI last renewed it.
pub const TTL: Duration = Duration::from_secs(12);

/// Fade into and out of a preview, in seconds.
pub const FADE: f32 = 0.5;

/// A preview as the UI asks for it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct PreviewRequest {
    /// The space it plays in. None: the house (every space that follows the house).
    pub space: Option<String>,
    /// The scene open in Scenes.
    pub scene_id: Option<String>,
    /// The mode previewed in Modes: its slot for now plays.
    pub mode: Option<String>,
    /// Only keep the same preview going: when Live or Home Assistant took the lights back in the
    /// meantime (or it ran out), nothing starts again.
    #[serde(default)]
    pub renew: bool,
}

/// A preview on the lights.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Preview {
    pub space: Option<String>,
    /// The scene that plays (for a mode, its slot's scene now; None while it has none).
    pub scene_id: Option<String>,
    pub mode: Option<String>,
    /// Which page: "scenes" or "modes".
    pub from: &'static str,
    #[serde(skip)]
    pub until: Instant,
}

impl PreviewRequest {
    /// Check ids against the project.
    pub fn check(&self, project: &Project) -> Result<(), String> {
        if let Some(id) = &self.space {
            if !project.spaces.iter().any(|s| &s.id == id) {
                return Err(format!("space '{id}' is not in the project"));
            }
        }
        match (&self.scene_id, &self.mode) {
            (Some(id), None) if project.scene(id).is_none() => {
                Err(format!("scene '{id}' is not in the library"))
            }
            (None, Some(id)) if !project.modes.iter().any(|m| &m.id == id) => {
                Err(format!("mode '{id}' is not in the project"))
            }
            (Some(_), None) | (None, Some(_)) => Ok(()),
            _ => Err("give a scene_id or a mode".into()),
        }
    }
}

impl Preview {
    /// Still on the lights at `now`?
    pub fn live(&self, now: Instant) -> bool {
        now < self.until
    }

    /// What tells one preview from another on the lights (a renewal keeps it).
    pub fn key(&self) -> (Option<&str>, Option<&str>) {
        (self.space.as_deref(), self.scene_id.as_deref())
    }
}

/// The light state the frame loop draws: Live's choice, with the preview's scene in its place
/// (the house's, or its space's). The target is turned on so the edits show; brightness stays
/// Live's.
pub fn with_preview(
    light: &LightState,
    preview: Option<&Preview>,
    project: &Project,
) -> LightState {
    let mut out = light.clone();
    let Some(p) = preview else { return out };
    let Some(scene) = p
        .scene_id
        .as_deref()
        .filter(|id| project.scene(id).is_some())
    else {
        return out;
    };
    match p.space.as_deref() {
        None => {
            out.scene_id = Some(scene.to_string());
            out.on = true;
            // In every space, also one with a scene or mode of its own.
            for sp in out.spaces.values_mut() {
                sp.scene_id = None;
                sp.mode = None;
                sp.on = true;
            }
        }
        Some(id) if project.spaces.iter().any(|s| s.id == id) => {
            let mut sp = light.space(id);
            sp.scene_id = Some(scene.to_string());
            sp.on = true;
            out.spaces.insert(id.to_string(), sp);
            // The house's off turns every space off: let this one through.
            out.on = true;
            if !light.on {
                for (sid, s) in out.spaces.iter_mut() {
                    if sid != id {
                        s.on = false;
                    }
                }
                for other in &project.spaces {
                    if other.id != id && !out.spaces.contains_key(&other.id) {
                        let mut s = light.space(&other.id);
                        s.on = false;
                        out.spaces.insert(other.id.clone(), s);
                    }
                }
                // Strips in no space stay dark too.
                out.outside = Some(0.0);
            }
        }
        Some(_) => {}
    }
    out
}

/// The light state the day simulator works from: like [`with_preview`], but the open scene also
/// stands in for the target's mode, and off stays off (the simulator shows the lights on anyway).
pub fn for_simulation(
    light: &LightState,
    preview: Option<&Preview>,
    project: &Project,
) -> LightState {
    let mut lit = light.clone();
    lit.on = true;
    let mut out = with_preview(&lit, preview, project);
    out.on = light.on;
    let Some(p) = preview.filter(|p| p.scene_id.is_some()) else {
        return out;
    };
    match p.space.as_deref() {
        None => out.mode = None,
        Some(id) => {
            if let Some(sp) = out.spaces.get_mut(id) {
                sp.mode = None;
            }
        }
    }
    out
}

/// Does this change from Live or Home Assistant take back the lights a preview borrowed?
/// A scene, mode or on/off choice for the same target does: Live always wins.
pub fn overrules(patch: &crate::state::LightStatePatch, preview: &Preview) -> bool {
    let house = patch.scene.is_some()
        || patch.scene_id.is_some()
        || patch.mode.is_some()
        || patch.on.is_some();
    match preview.space.as_deref() {
        None => house,
        Some(id) => {
            house
                || patch
                    .spaces
                    .get(id)
                    .is_some_and(|s| s.scene_id.is_some() || s.mode.is_some() || s.on.is_some())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Space;
    use crate::state::{LightStatePatch, SpacePatch};

    fn project() -> Project {
        let mut p = Project::empty();
        for id in ["warm", "party"] {
            p.scenes.push(crate::schedule::SavedScene {
                id: id.into(),
                name: id.into(),
                scene: crate::render::Scene::warm_white(),
            });
        }
        p.spaces.push(Space {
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
        p
    }

    fn preview(space: Option<&str>, scene: &str) -> Preview {
        Preview {
            space: space.map(String::from),
            scene_id: Some(scene.into()),
            mode: None,
            from: "scenes",
            until: Instant::now() + TTL,
        }
    }

    #[test]
    fn a_preview_borrows_the_lights_and_leaves_lives_choice_alone() {
        let p = project();
        let light = LightState {
            on: false,
            scene_id: Some("warm".into()),
            ..Default::default()
        };
        let shown = with_preview(&light, Some(&preview(None, "party")), &p);
        assert_eq!(shown.scene_id.as_deref(), Some("party"));
        assert!(shown.on);
        assert_eq!(shown.brightness, light.brightness);
        assert_eq!(with_preview(&light, None, &p), light);
        // In a space with a scene of its own too, at the space's brightness.
        let mut own = light.clone();
        own.spaces.insert(
            "garage".into(),
            crate::state::SpaceLight {
                on: false,
                brightness: 0.3,
                scene_id: Some("warm".into()),
                ..Default::default()
            },
        );
        let garage = with_preview(&own, Some(&preview(None, "party")), &p).space("garage");
        assert!(garage.on && !garage.own() && garage.brightness == 0.3);
        // A scene that is gone plays nothing new.
        assert_eq!(
            with_preview(&light, Some(&preview(None, "nope")), &p),
            light
        );
    }

    #[test]
    fn a_space_preview_plays_in_that_space_only() {
        let p = project();
        let light = LightState {
            scene_id: Some("warm".into()),
            ..Default::default()
        };
        let shown = with_preview(&light, Some(&preview(Some("garage"), "party")), &p);
        assert_eq!(shown.scene_id.as_deref(), Some("warm"));
        assert_eq!(shown.space("garage").scene_id.as_deref(), Some("party"));
        assert!(light.spaces.is_empty());
    }

    #[test]
    fn live_and_home_assistant_overrule_a_preview() {
        let house = preview(None, "party");
        let garage = preview(Some("garage"), "party");
        let scene = LightStatePatch {
            scene_id: Some("warm".into()),
            ..Default::default()
        };
        assert!(overrules(&scene, &house));
        assert!(overrules(&scene, &garage));
        let dim = LightStatePatch {
            brightness: Some(0.3),
            ..Default::default()
        };
        assert!(
            !overrules(&dim, &house),
            "brightness is not a choice of what plays"
        );
        let other_space = LightStatePatch {
            spaces: [(
                "attic".to_string(),
                SpacePatch {
                    scene_id: Some(Some("warm".into())),
                    ..Default::default()
                },
            )]
            .into(),
            ..Default::default()
        };
        assert!(!overrules(&other_space, &garage));
        let same_space = LightStatePatch {
            spaces: [(
                "garage".to_string(),
                SpacePatch {
                    mode: Some(None),
                    ..Default::default()
                },
            )]
            .into(),
            ..Default::default()
        };
        assert!(overrules(&same_space, &garage));
    }

    #[test]
    fn requests_are_checked() {
        let p = project();
        let ok = PreviewRequest {
            space: Some("garage".into()),
            scene_id: Some("warm".into()),
            ..Default::default()
        };
        assert!(ok.check(&p).is_ok());
        assert!(PreviewRequest::default().check(&p).is_err());
        let missing = PreviewRequest {
            scene_id: Some("nope".into()),
            ..Default::default()
        };
        assert!(missing.check(&p).is_err());
    }
}
