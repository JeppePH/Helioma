//! The running engine: shared state, the frame loop and the discovery task.

use crate::discovery::{Discovery, POLL_INTERVAL};
use crate::fade::{LevelRamp, SceneFade};
use crate::health::{FrameStats, Health, NetworkHealth, NodeHealth, WindowSummary};
use crate::model::Project;
use crate::net;
use crate::output::OutputFrame;
use crate::render::{Look, PixelCtx, Rgb, Scene};
use crate::schedule::{active_slot, sun_today, ScheduleStatus};
use crate::state::{self, LightState, Settings};
use helioma_artnet as artnet;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

/// How often the output is copied to the preview, in updates a second.
const PREVIEW_RATE: u32 = 10;
/// How often eased signals are stepped and the shown scene rebuilt while they move.
const GLIDE_STEP: Duration = Duration::from_millis(100);
/// How long the lights take to go into and out of the day simulator.
const SIM_BLEND: Duration = Duration::from_millis(800);

/// What the lights show, per fixture, for the UI's map.
#[derive(Default)]
pub struct Preview {
    pub ids: Vec<String>,
    pub counts: Vec<u32>,
    pub rgb: Vec<u8>,
}

impl Preview {
    pub(crate) fn update(&mut self, frame: &OutputFrame) {
        if self.ids != frame.fixture_ids || self.counts != frame.preview_counts {
            self.ids.clone_from(&frame.fixture_ids);
            self.counts.clone_from(&frame.preview_counts);
        }
        self.rgb.clone_from(&frame.preview); // reuses the buffer when the size is unchanged
    }

    /// Binary form: u32 fixture count, then per fixture u8 id length, id, u32 pixel count;
    /// then all RGB bytes. Little-endian.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + self.ids.len() * 24 + self.rgb.len());
        out.extend_from_slice(&(self.ids.len() as u32).to_le_bytes());
        for (id, n) in self.ids.iter().zip(&self.counts) {
            let b = &id.as_bytes()[..id.len().min(255)];
            out.push(b.len() as u8);
            out.extend_from_slice(b);
            out.extend_from_slice(&n.to_le_bytes());
        }
        out.extend_from_slice(&self.rgb);
        out
    }
}

/// After a (re)start the output fades in from black over this long.
pub const FADE_IN: Duration = Duration::from_millis(1500);

/// The Art-Net socket currently in use. Replaced when the network card changes.
#[derive(Clone)]
pub struct NetState {
    pub socket: Arc<UdpSocket>,
    pub interface: Option<Ipv4Addr>,
    pub local: SocketAddr,
    pub warning: Option<String>,
}

pub struct Shared {
    pub data_dir: PathBuf,
    pub project_path: PathBuf,
    /// The project the lights show. Equals `saved` unless live-edit changes are pending.
    pub project: watch::Sender<Arc<Project>>,
    /// The project as last saved to disk.
    pub saved: Mutex<Arc<Project>>,
    /// When the project file was last copied to the backups folder.
    pub last_backup: Mutex<Option<std::time::Instant>>,
    /// Why the project file could not be loaded at start, until the next Save.
    pub project_error: Mutex<Option<String>>,
    /// Light one fixture or every fixture on one node in white until the given time, everything
    /// else dark; or mark one whole node output in white while everything else keeps playing.
    pub identify: watch::Sender<Option<(IdentifyTarget, Instant)>>,
    pub light: watch::Sender<LightState>,
    /// What Scenes, Mapping or Modes shows on the strips when asked to, on top of Live's choice (memory
    /// only; see [`crate::editor`]).
    pub editor: watch::Sender<Option<crate::editor::Preview>>,
    /// The scene open in Scenes drawn for the canvas only, not on the strips (see [`crate::draft`]).
    pub draft: Mutex<crate::draft::Canvas>,
    pub settings: Mutex<Settings>,
    pub net: watch::Sender<NetState>,
    pub discovery: Mutex<Discovery>,
    /// Wakes the discovery task to send ArtPoll at once ("Scan now").
    pub poll_now: tokio::sync::Notify,
    pub health: Mutex<Option<Health>>,
    pub preview: Mutex<Preview>,
    /// The scene the frame loop renders right now, with signal links applied. The map's content
    /// image is drawn from this, so the canvas and the strips always show the same.
    pub shown: Mutex<Arc<Scene>>,
    /// Spaces showing scenes of their own: each box (`x, y, w, h`, cm) and its scene, for the
    /// map's content image.
    pub shown_spaces: Mutex<Vec<([f32; 4], Arc<Scene>)>>,
    /// Signals as the lights see them (eased; see [`crate::signals::Glide`]).
    pub smooth: Mutex<crate::signals::Signals>,
    pub schedule: Mutex<crate::schedule::ScheduleStatus>,
    /// Live numbers from weather, the sun and sensors.
    pub signals: watch::Sender<crate::signals::Signals>,
    pub inputs: Mutex<crate::weather::InputsStatus>,
    /// Newer and earlier releases on GitHub, and what an install is doing.
    pub update: Mutex<crate::update::Status>,
    /// Wakes the update task to check GitHub at once.
    pub update_now: tokio::sync::Notify,
    /// The day simulator, when someone is using it (memory only, never saved).
    pub sim: Mutex<Option<crate::sim::Sim>>,
    /// True while the day simulator drives the lights (see `sim::on_lights`).
    pub sim_on: std::sync::atomic::AtomicBool,
    pub started: Instant,
    /// Art-Net port used for binding and polling; 6454 except in tests.
    pub artnet_port: u16,
}

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdentifyTarget {
    Fixtures(Vec<String>),
    Node(String),
    /// One output of a node: every pixel it can carry, wired to a fixture or not.
    Output {
        node: String,
        output: u16,
    },
    /// The LEDs under a line drawn on the map, whichever strips they are on.
    Line(crate::output::TestLine),
}

pub struct Options {
    pub data_dir: PathBuf,
    /// Project file given on the command line; overrides (and replaces) the saved one.
    pub project_path: Option<PathBuf>,
    pub artnet_port: u16,
}

impl Shared {
    /// Load settings, state and project from disk and bind the Art-Net socket.
    pub fn load(opts: Options) -> anyhow::Result<Arc<Self>> {
        let settings_path = opts.data_dir.join("settings.json");
        let mut settings: Settings = state::load_or_default(&settings_path);
        if let Some(p) = opts.project_path {
            let p = std::path::absolute(&p).unwrap_or(p);
            if settings.project_path.as_ref() != Some(&p) {
                settings.project_path = Some(p);
                state::save_json(&settings_path, &settings)?;
            }
        }
        let project_path = settings
            .project_path
            .clone()
            .unwrap_or_else(|| opts.data_dir.join("project.json"));
        // A broken project file must not stop the engine (it would never come back after a reboot).
        // Start empty, show the error, and keep the file untouched until the next Save backs it up.
        let (project, project_error) = match load_project(&project_path) {
            Ok(p) => (p, None),
            Err(e) => {
                tracing::error!("{e:#}; starting with an empty project");
                (Project::empty(), Some(format!("{e:#}")))
            }
        };
        tracing::info!(
            "project '{}' from {}: {} fixtures on {} nodes",
            project.name,
            project_path.display(),
            project.fixtures.len(),
            project.nodes.len()
        );
        let light: LightState = state::load_light(&opts.data_dir.join("state.json"));
        tracing::info!(
            "restored state: on={} brightness={:.2}",
            light.on,
            light.brightness
        );

        crate::clips::load(&opts.data_dir);
        let net = bind_net(settings.interface, opts.artnet_port)?;
        let project = Arc::new(project);
        Ok(Arc::new(Self {
            data_dir: opts.data_dir,
            project_path,
            saved: Mutex::new(project.clone()),
            last_backup: Mutex::new(None),
            project_error: Mutex::new(project_error),
            identify: watch::Sender::new(None),
            project: watch::Sender::new(project),
            light: watch::Sender::new(light),
            editor: watch::Sender::new(None),
            draft: Mutex::default(),
            settings: Mutex::new(settings),
            net: watch::Sender::new(net),
            discovery: Mutex::new(Discovery::default()),
            poll_now: tokio::sync::Notify::new(),
            health: Mutex::new(None),
            preview: Mutex::new(Preview::default()),
            shown: Mutex::new(Arc::new(Scene::default())),
            shown_spaces: Mutex::new(Vec::new()),
            smooth: Mutex::new(Default::default()),
            schedule: Mutex::new(Default::default()),
            signals: watch::Sender::new(Default::default()),
            inputs: Mutex::new(Default::default()),
            update: Mutex::new(Default::default()),
            update_now: tokio::sync::Notify::new(),
            sim: Mutex::new(None),
            sim_on: std::sync::atomic::AtomicBool::new(false),
            started: Instant::now(),
            artnet_port: opts.artnet_port,
        }))
    }

    pub fn save_light(&self) -> std::io::Result<()> {
        let s = self.light.borrow().clone();
        state::save_json(&self.data_dir.join("state.json"), &s)
    }

    /// Put a scene (or a mode's scene for now) on the lights because an editor page asked for
    /// it, or renew the one there. None: it was turned off, so Live's choice comes back.
    pub fn set_editor(
        &self,
        req: Option<crate::editor::PreviewRequest>,
    ) -> Result<Option<crate::editor::Preview>, String> {
        let Some(req) = req else {
            self.editor.send_if_modified(|e| e.take().is_some());
            return Ok(None);
        };
        let project = self.project.borrow().clone();
        req.check(&project)?;
        let scene_id = match &req.mode {
            Some(m) => mode_scene_now(&project, &self.signals.borrow(), m),
            None => req.scene_id.clone(),
        };
        let next = crate::editor::Preview {
            space: req.space.clone(),
            scene_id,
            mode: req.mode.clone(),
            from: if req.mode.is_some() {
                "modes"
            } else {
                "scenes"
            },
            until: Instant::now() + crate::editor::TTL,
        };
        let mut kept = true;
        self.editor.send_if_modified(|e| {
            let same = e.as_ref().is_some_and(|p| {
                p.space == next.space
                    && p.mode == next.mode
                    && (p.mode.is_some() || p.scene_id == next.scene_id)
                    && p.live(Instant::now())
            });
            // A renewal only moves the end time: the frame loop has nothing to redo.
            match e {
                Some(p) if same => {
                    p.until = next.until;
                    false
                }
                _ if req.renew => {
                    kept = false;
                    false
                }
                _ => {
                    *e = Some(next.clone());
                    true
                }
            }
        });
        Ok(kept.then(|| self.editor.borrow().clone()).flatten())
    }

    /// Change what the lights do (from the UI, Home Assistant or any API client) and save it.
    pub fn change_light(&self, patch: crate::state::LightStatePatch) -> Result<LightState, String> {
        let project = self.project.borrow().clone();
        patch.check(&project)?;
        // Live and Home Assistant always win over what an editor page plays.
        let ended = self.editor.send_if_modified(|e| match e {
            Some(p) if crate::editor::overrules(&patch, p) => {
                *e = None;
                true
            }
            _ => false,
        });
        if ended {
            tracing::info!("a change from Live ended the editor's preview");
        }
        self.light.send_modify(|l| patch.apply(l));
        if let Err(e) = self.save_light() {
            tracing::error!("saving state: {e}");
            return Err(format!("state changed but not saved: {e}"));
        }
        Ok(self.light.borrow().clone())
    }

    pub fn save_settings(&self) -> std::io::Result<()> {
        let s = self.settings.lock().unwrap().clone();
        state::save_json(&self.data_dir.join("settings.json"), &s)
    }

    /// Validate `project` and send it to the lights. With `save`, also write it to disk
    /// (Save); without, it is a live-edit change that Revert can undo.
    pub fn apply_project(&self, project: Project, save: bool) -> Result<(), ProjectError> {
        self.apply_project_with(project, save, true)
    }

    /// Like `apply_project`. `backup`: copy the old file to the backups first (a Save). Without
    /// it (scenes and modes saving on their own) a copy is still made every 30 minutes.
    pub fn apply_project_with(
        &self,
        project: Project,
        save: bool,
        backup: bool,
    ) -> Result<(), ProjectError> {
        project.validate().map_err(ProjectError::Invalid)?;
        // Projects reach here migrated (files) or from the UI, which works in today's units, so
        // an older version number must not make the next start migrate them again.
        let mut project = project;
        project.version = crate::model::PROJECT_VERSION;
        let project = Arc::new(project);
        if save {
            if self.project_error.lock().unwrap().is_some() && self.project_path.exists() {
                // Keep the file that failed to load instead of overwriting it.
                let bad = self.project_path.with_extension("json.bad");
                std::fs::copy(&self.project_path, &bad).map_err(ProjectError::Save)?;
                tracing::warn!("kept the unreadable project as {}", bad.display());
            }
            let due = {
                let last = self.last_backup.lock().unwrap();
                backup || last.is_none_or(|t| t.elapsed() > Duration::from_secs(30 * 60))
            };
            if due {
                match state::backup(&self.project_path, &self.data_dir.join("backups"), 20) {
                    Ok(_) => *self.last_backup.lock().unwrap() = Some(std::time::Instant::now()),
                    Err(e) => tracing::warn!("project backup: {e}"),
                }
            }
            state::save_json(&self.project_path, &*project).map_err(ProjectError::Save)?;
            *self.project_error.lock().unwrap() = None;
            *self.saved.lock().unwrap() = project.clone();
        }
        self.project.send_replace(project.clone());
        // A removed zone's light goes with it, so a new zone with the same id starts off.
        let gone = self.light.send_if_modified(|l| {
            let before = l.zones.len();
            l.zones
                .retain(|id, _| project.zones.iter().any(|z| &z.id == id));
            l.zones.len() != before
        });
        if gone {
            if let Err(e) = self.save_light() {
                tracing::error!("saving state: {e}");
            }
        }
        Ok(())
    }

    /// Drop live-edit changes: the lights go back to the saved project.
    pub fn revert_project(&self) {
        let saved = self.saved.lock().unwrap().clone();
        self.project.send_replace(saved);
    }

    /// Switch the Art-Net socket to another network card (None: all cards) and remember it.
    pub fn set_interface(&self, interface: Option<Ipv4Addr>) -> anyhow::Result<()> {
        let net = bind_net(interface, self.artnet_port)?;
        self.settings.lock().unwrap().interface = interface;
        self.save_settings()?;
        // Nodes found on the old card would linger as "No reply"; start the list afresh.
        self.discovery.lock().unwrap().clear();
        self.net.send_replace(net);
        Ok(())
    }
}

/// The session as the File menu shows it.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SessionInfo {
    /// The session file, if it has been saved to or opened from one.
    pub path: Option<PathBuf>,
    /// Its name (file name without extension), or "Untitled".
    pub name: String,
    /// Changed since it was last saved to or opened from a file (map, scenes, modes, inputs,
    /// floor plan; what the lights show now does not count).
    pub changed: bool,
    pub recent: Vec<RecentSession>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RecentSession {
    pub path: PathBuf,
    pub name: String,
    /// The file is still there.
    pub exists: bool,
}

impl Shared {
    /// The files of the project's floor plan picture (`space` None) or a space's.
    fn floorplan_files(&self, space: Option<&str>) -> (PathBuf, PathBuf) {
        let stem = match space {
            None => "floorplan".to_string(),
            Some(id) => format!("floorplan-space-{}", crate::ha::zone_slug(id)),
        };
        (
            self.data_dir.join(format!("{stem}.bin")),
            self.data_dir.join(format!("{stem}.type")),
        )
    }

    /// The floor plan picture of the project (`space` None) or a space: (MIME type, bytes).
    pub fn floorplan(&self, space: Option<&str>) -> Option<(String, Vec<u8>)> {
        let (bin, kind) = self.floorplan_files(space);
        let bytes = std::fs::read(bin).ok()?;
        let kind = std::fs::read_to_string(kind).unwrap_or_default();
        Some((kind.trim().to_string(), bytes))
    }

    /// Replace the floor plan picture of the project (`space` None) or a space (None: remove it).
    pub fn set_floorplan(
        &self,
        space: Option<&str>,
        picture: Option<(&str, &[u8])>,
    ) -> std::io::Result<()> {
        let (bin, kind) = self.floorplan_files(space);
        match picture {
            Some((k, bytes)) => {
                std::fs::create_dir_all(&self.data_dir)?;
                std::fs::write(&bin, bytes)?;
                std::fs::write(&kind, k)
            }
            None => {
                for f in [bin, kind] {
                    match std::fs::remove_file(f) {
                        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
                        _ => {}
                    }
                }
                Ok(())
            }
        }
    }

    /// Fingerprint of the saved project and the floor plan picture (by size and time, so it is
    /// cheap to ask often).
    fn session_digest_now(&self) -> String {
        let project = self.saved.lock().unwrap().clone();
        let meta_of = |space: Option<&str>| {
            let (bin, kind) = self.floorplan_files(space);
            std::fs::metadata(&bin).ok().map(|m| {
                let t = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_nanos());
                let k = std::fs::read_to_string(&kind).unwrap_or_default();
                format!("{}:{}:{t}", k.trim(), m.len())
            })
        };
        let mut meta = meta_of(None);
        // Spaces' pictures count too (only spaces with a placed plan, so an older file's
        // fingerprint stays the same).
        for sp in project.spaces.iter().filter(|s| s.floorplan.is_some()) {
            if let Some(m) = meta_of(Some(&sp.id)) {
                let all = meta.get_or_insert_with(String::new);
                all.push_str(&format!("|{}={m}", sp.id));
            }
        }
        crate::session::digest(&project, meta.as_deref().map(|m| ("meta", m.as_bytes())))
    }

    pub fn session_info(&self) -> SessionInfo {
        let st = self.settings.lock().unwrap().clone();
        let changed = st.session_digest.as_deref() != Some(&self.session_digest_now());
        SessionInfo {
            name: st
                .session_path
                .as_deref()
                .map(crate::session::display_name)
                .unwrap_or_else(|| "Untitled".into()),
            path: st.session_path,
            changed,
            recent: st
                .recent_sessions
                .iter()
                .map(|p| RecentSession {
                    path: p.clone(),
                    name: crate::session::display_name(p),
                    exists: p.is_file(),
                })
                .collect(),
        }
    }

    /// The whole session as a file: the saved project (not unsaved map changes), what the lights
    /// do, and the floor plan picture. No settings, so no passwords.
    pub fn session_file(&self) -> crate::session::SessionFile {
        let project = (**self.saved.lock().unwrap()).clone();
        let space_floorplans = project
            .spaces
            .iter()
            .filter(|sp| sp.floorplan.is_some())
            .filter_map(|sp| {
                let (k, b) = self.floorplan(Some(&sp.id))?;
                Some((sp.id.clone(), crate::session::Picture::new(&k, &b)))
            })
            .collect();
        crate::session::SessionFile {
            format: crate::session::FORMAT.into(),
            version: crate::session::VERSION,
            saved_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            project,
            light: Some(self.light.borrow().clone()),
            floorplan_image: self
                .floorplan(None)
                .map(|(k, b)| crate::session::Picture::new(&k, &b)),
            space_floorplans,
        }
    }

    /// File > Save (`path` None: the current session file) and Save As (`path` given).
    pub fn save_session(&self, path: Option<PathBuf>) -> Result<SessionInfo, String> {
        let path = match path {
            Some(p) => crate::session::with_extension(std::path::absolute(&p).unwrap_or(p)),
            None => self
                .settings
                .lock()
                .unwrap()
                .session_path
                .clone()
                .ok_or("the session has no file yet: use Save as")?,
        };
        let file = self.session_file();
        state::save_json(&path, &file)
            .map_err(|e| format!("could not write {}: {e}", path.display()))?;
        tracing::info!("session saved to {}", path.display());
        self.remember_session(Some(&path))?;
        Ok(self.session_info())
    }

    /// File > Open: read a session (or plain project) file and make it the running one.
    pub fn open_session(&self, path: PathBuf) -> Result<SessionInfo, String> {
        let path = std::path::absolute(&path).unwrap_or(path);
        let text = std::fs::read_to_string(&path)
            .map_err(|e| format!("could not read {}: {e}", path.display()))?;
        self.load_session(&text, Some(&path))
    }

    /// Make the session in `text` the running one: the current project goes to the backups,
    /// then the project, floor plan and light state are replaced. `path`: the file it came from
    /// (None for an uploaded copy: it then has no file until Save as).
    pub fn load_session(&self, text: &str, path: Option<&Path>) -> Result<SessionInfo, String> {
        let loaded = crate::session::parse(text)?;
        self.replace_session(loaded, path)?;
        match path {
            Some(p) => tracing::info!("session opened from {}", p.display()),
            None => tracing::info!("session loaded from an uploaded file"),
        }
        Ok(self.session_info())
    }

    /// File > New session: an empty project with no file. `keep_map`: keep the nodes, strips,
    /// zones, stage, floor plan, location and power (a new show on the same lights); scenes,
    /// modes, inputs and follows start empty. The current project goes to the backups first.
    pub fn new_session(&self, keep_map: bool) -> Result<SessionInfo, String> {
        let mut project = Project::empty();
        let mut floorplan = Some(None);
        if keep_map {
            let old = self.saved.lock().unwrap().clone();
            project.stage = old.stage.clone();
            project.nodes = old.nodes.clone();
            project.fixtures = old.fixtures.clone();
            project.zones = old.zones.clone();
            project.spaces = old.spaces.clone();
            project.fps = old.fps;
            project.site = old.site;
            project.place = old.place.clone();
            project.timezone = old.timezone.clone();
            project.power = old.power.clone();
            project.floorplan = old.floorplan;
            floorplan = None; // keep the picture
        }
        // Nothing on the lights either: no scene, no mode, no free look left over from before.
        let current = self.light.borrow().clone();
        let light = LightState {
            on: current.on,
            brightness: current.brightness,
            default_fade: current.default_fade,
            scene: crate::render::Scene::default(),
            scene_id: None,
            mode: None,
            ..current
        };
        self.replace_session(
            crate::session::Loaded {
                project,
                light: Some(light),
                space_floorplans: floorplan.as_ref().map(|_| Default::default()),
                floorplan,
            },
            None,
        )?;
        tracing::info!("new session (map kept: {keep_map})");
        Ok(self.session_info())
    }

    /// Make `loaded` the running session; see `load_session`.
    fn replace_session(
        &self,
        loaded: crate::session::Loaded,
        path: Option<&Path>,
    ) -> Result<(), String> {
        let project = loaded.project;
        match self.apply_project(project.clone(), true) {
            Ok(()) => {}
            Err(ProjectError::Invalid(errors)) => {
                return Err(format!("the session cannot run: {}", errors.join("; ")))
            }
            Err(ProjectError::Save(e)) => return Err(format!("not opened: {e}")),
        }
        if let Some(pic) = loaded.floorplan {
            if let Err(e) =
                self.set_floorplan(None, pic.as_ref().map(|(k, b)| (k.as_str(), &b[..])))
            {
                tracing::warn!("session floor plan: {e}");
            }
        }
        if let Some(pics) = loaded.space_floorplans {
            for sp in &project.spaces {
                let pic = pics.get(&sp.id).map(|(k, b)| (k.as_str(), &b[..]));
                if let Err(e) = self.set_floorplan(Some(&sp.id), pic) {
                    tracing::warn!("session floor plan of {}: {e}", sp.name);
                }
            }
        }
        let current = self.light.borrow().clone();
        let light = crate::session::fit_light(loaded.light.unwrap_or(current), &project);
        self.light.send_replace(LightState { fade: 1.0, ..light });
        if let Err(e) = self.save_light() {
            tracing::error!("saving state: {e}");
        }
        self.remember_session(path)
    }

    /// The session now matches `path` (None: no file).
    fn remember_session(&self, path: Option<&Path>) -> Result<(), String> {
        let digest = self.session_digest_now();
        {
            let mut st = self.settings.lock().unwrap();
            st.session_path = path.map(Path::to_path_buf);
            if let Some(p) = path {
                crate::session::push_recent(&mut st.recent_sessions, p);
            }
            st.session_digest = Some(digest);
        }
        self.save_settings()
            .map_err(|e| format!("could not save settings: {e}"))
    }

    /// Take a file off the recent list.
    pub fn forget_recent(&self, path: &Path) -> Result<SessionInfo, String> {
        self.settings
            .lock()
            .unwrap()
            .recent_sessions
            .retain(|p| p != path);
        self.save_settings()
            .map_err(|e| format!("could not save settings: {e}"))?;
        Ok(self.session_info())
    }
}

#[derive(Debug)]
pub enum ProjectError {
    Invalid(Vec<String>),
    Save(std::io::Error),
}

/// A project file's text as this engine runs it: parsed, and brought up to the current version.
/// A file from a newer engine is refused.
pub fn parse_project(text: &str) -> Result<Project, String> {
    let mut p: Project = serde_json::from_str(text).map_err(|e| format!("not valid: {e}"))?;
    if p.version > crate::model::PROJECT_VERSION {
        return Err(format!(
            "version {} is newer than this engine ({})",
            p.version,
            crate::model::PROJECT_VERSION
        ));
    }
    crate::signals::migrate_project(&mut p);
    Ok(p)
}

fn load_project(path: &std::path::Path) -> anyhow::Result<Project> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let p = parse_project(&text)
                .map_err(|e| anyhow::anyhow!("project {}: {e}", path.display()))?;
            // Keep running with what can be sent; the problems show up as patch warnings.
            if let Err(errors) = p.validate() {
                for e in errors {
                    tracing::warn!("project: {e}");
                }
            }
            Ok(p)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            tracing::warn!("no project at {}; starting empty", path.display());
            Ok(Project::empty())
        }
        Err(e) => Err(e.into()),
    }
}

fn bind_net(interface: Option<Ipv4Addr>, port: u16) -> anyhow::Result<NetState> {
    let b = net::bind(interface, port)?;
    match &b.warning {
        Some(w) => tracing::warn!("{w}"),
        None => tracing::info!("Art-Net socket on {}", b.local),
    }
    Ok(NetState {
        socket: Arc::new(b.socket),
        interface,
        local: b.local,
        warning: b.warning,
    })
}

/// Frame loop: render the current scene at every pixel, send all universes, keep health stats.
pub async fn run_output(shared: Arc<Shared>) {
    let mut project_rx = shared.project.subscribe();
    let mut identify_rx = shared.identify.subscribe();
    let mut identify: Option<(IdentifyTarget, Instant)> = None;
    let mut id_mask: Option<Vec<bool>> = None;
    let mut id_mask_stale = false;
    let mut frame_no = 0u32;
    let mut project = project_rx.borrow_and_update().clone();
    let mut light_rx = shared.light.subscribe();
    let mut editor_rx = shared.editor.subscribe();
    let mut editor_key: Option<(Option<String>, Option<String>)> = None;
    let mut signals_rx = shared.signals.subscribe();
    // The scene on the lights (with bindings applied), and the one it is fading from.
    // Signals as the lights see them: eased towards each new reading (weather, sensors).
    let mut glide = crate::signals::Glide::default();
    glide.set_links(crate::signals::glide_links(
        &project,
        Some(&light_rx.borrow().scene),
    ));
    glide.step(&signals_rx.borrow_and_update(), 0.0);
    let mut gliding = false;
    let mut last_glide = Instant::now();
    let mut shown: Arc<Scene> = Arc::new(shown_scene(
        &light_rx.borrow_and_update(),
        &project,
        &glide.smooth,
    ));
    *shared.shown.lock().unwrap() = shown.clone();
    let mut house_look = Look::space(shown.clone());
    shared.smooth.lock().unwrap().clone_from(&glide.smooth);
    // Spaces with scenes of their own (in the project's order), each one's level, and the
    // house's on/off as 0..1 (it turns off every space).
    let mut space_shows: Vec<(String, Option<SpaceShow>)> = Vec::new();
    step_spaces(
        &mut space_shows,
        &light_rx.borrow(),
        &project,
        &glide.smooth,
        &house_look,
        0.0,
        Instant::now(),
    );
    publish_spaces(&shared, &project, &space_shows);
    let mut space_levels: std::collections::HashMap<String, LevelRamp> = project
        .spaces
        .iter()
        .map(|sp| {
            let l = light_rx.borrow().space(&sp.id).level();
            (sp.id.clone(), LevelRamp::new(l, Instant::now()))
        })
        .collect();
    let mut power = LevelRamp::new(if light_rx.borrow().on { 1.0 } else { 0.0 }, Instant::now());
    // Light output per space, and one more for strips in none.
    let mut space_gains: Vec<f32> = vec![1.0; project.spaces.len() + 1];
    // Brightness factor from bindings (perceived), eased so sensor jumps don't flicker.
    let mut bound_level = 1.0f32;
    let mut fading: Option<SceneFade> = None;
    // Of the strips outside every space, faded (perceived level; 0 when off).
    let mut level = LevelRamp::new(light_rx.borrow().outside_level(), Instant::now());
    // Each zone's own light over the scene, in the project's order.
    let mut zone_shows: Vec<ZoneShow> = Vec::new();
    step_zones(
        &mut zone_shows,
        &light_rx.borrow(),
        &project,
        &glide.smooth,
        0.0,
        Instant::now(),
    );
    let mut shown_id: Option<String> = light_rx.borrow().scene_id.clone();
    let mut frame = OutputFrame::new(&project);
    log_warnings(&frame);
    let mut period = period_of(&project);
    let mut ticker = new_ticker(period);
    let mut stats = FrameStats::new(period);
    let mut window_start = Instant::now();
    let mut last_tick: Option<Instant> = None;
    let mut late_total = 0u64;
    let mut errors_total = 0u64;
    let start = Instant::now();
    let restarted = std::env::var_os(crate::issues::RESTARTED_ENV)
        .map(|_| chrono::Local::now().format("%H:%M").to_string());
    let mut issues = crate::issues::Tracker::new(restarted, start);
    // 0: real time on the lights, 1: the day simulator; in between while blending.
    let mut sim_mix = 0.0f32;
    let mut sim_last: Option<Arc<crate::sim::SimLights>> = None;

    loop {
        ticker.tick().await;
        let now = Instant::now();

        let project_changed = project_rx.has_changed().unwrap_or(false);
        let mut signals_changed = signals_rx.has_changed().unwrap_or(false);
        // Step the glide at most 10 times a second; the scene is rebuilt only then.
        if (signals_changed || gliding) && last_glide.elapsed() >= GLIDE_STEP {
            let dt = last_glide.elapsed().as_secs_f64().min(1.0);
            last_glide = now;
            gliding = glide.step(&signals_rx.borrow_and_update(), dt);
            shared.smooth.lock().unwrap().clone_from(&glide.smooth);
            signals_changed = true;
        } else {
            signals_changed = false;
        }
        let editor_changed = editor_rx.has_changed().unwrap_or(false);
        if project_changed
            || light_rx.has_changed().unwrap_or(false)
            || signals_changed
            || editor_changed
        {
            let next_project = if project_changed {
                project_rx.borrow().clone()
            } else {
                project.clone()
            };
            // Live's choice, with what an editor page plays in its place.
            let editor = editor_rx.borrow_and_update().clone();
            let mut light = crate::editor::with_preview(
                &light_rx.borrow_and_update(),
                editor.as_ref(),
                &next_project,
            );
            let key = editor.as_ref().map(|p| {
                let (a, b) = p.key();
                (a.map(String::from), b.map(String::from))
            });
            if key != editor_key {
                // Into, between and out of previews: a short crossfade.
                light.fade = crate::editor::FADE;
                for sp in light.spaces.values_mut() {
                    sp.fade = crate::editor::FADE;
                }
                editor_key = key;
            }
            // Links with their own smoothing time: start new ones at the current value.
            let links = crate::signals::glide_links(&next_project, Some(&light.scene));
            let mut sorted = links.clone();
            sorted.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
            sorted.dedup();
            if sorted != glide.links() {
                glide.set_links(links);
                gliding |= glide.step(&signals_rx.borrow(), 0.0);
            }
            let mut next = shown_scene(&light, &next_project, &glide.smooth);
            // Only the same scene carries on; another one starts as it is set.
            let same_scene = light.scene_id == shown_id;
            if same_scene {
                crate::render::keep_motion(&mut next, &shown);
            }
            if next != *shown {
                // Patterns carry on from where they are, at their new speed and direction.
                let from = same_scene.then_some(&*shown);
                crate::render::carry_motion(&mut next, from, start.elapsed().as_secs_f64());
                // Edits of the scene on the lights apply at once; another scene crossfades in.
                let other_scene = !same_scene || light.scene_id.is_none();
                let prev = std::mem::replace(&mut shown, Arc::new(next));
                *shared.shown.lock().unwrap() = shown.clone();
                house_look = Look::space(shown.clone());
                if other_scene {
                    fading = (light.fade > 0.0).then(|| {
                        SceneFade::start(fading.take(), Look::space(prev), light.fade, now)
                    });
                }
            }
            step_spaces(
                &mut space_shows,
                &light,
                &next_project,
                &glide.smooth,
                &house_look,
                start.elapsed().as_secs_f64(),
                now,
            );
            publish_spaces(&shared, &next_project, &space_shows);
            for sp in &next_project.spaces {
                let l = light.space(&sp.id);
                space_levels
                    .entry(sp.id.clone())
                    .or_insert_with(|| LevelRamp::new(l.level(), now))
                    .set(l.level(), l.fade, now);
            }
            power.set(if light.on { 1.0 } else { 0.0 }, light.fade, now);
            shown_id.clone_from(&light.scene_id);
            level.set(light.outside_level(), light.fade, now);
            step_zones(
                &mut zone_shows,
                &light,
                &next_project,
                &glide.smooth,
                start.elapsed().as_secs_f64(),
                now,
            );
        }
        if project_changed {
            project = project_rx.borrow_and_update().clone();
            let counters = std::mem::take(&mut frame.counters);
            let old_ids: Vec<String> = frame.nodes.iter().map(|n| n.id.clone()).collect();
            frame = OutputFrame::new(&project);
            // Keep per-node counters across project changes.
            for (i, n) in frame.nodes.iter().enumerate() {
                if let Some(j) = old_ids.iter().position(|id| *id == n.id) {
                    frame.counters[i] = counters[j].clone();
                }
            }
            log_warnings(&frame);
            space_gains = vec![1.0; project.spaces.len() + 1];
            id_mask_stale = true;
            if period_of(&project) != period {
                period = period_of(&project);
                ticker = new_ticker(period);
                stats = FrameStats::new(period);
            }
        }

        let socket = shared.net.borrow().socket.clone();
        // Recompute which fixtures to light only when the target or the project changes.
        if identify_rx.has_changed().unwrap_or(false) || id_mask_stale {
            identify = identify_rx.borrow_and_update().clone();
            id_mask = identify.as_ref().map(|(t, _)| identify_mask(&project, t));
            id_mask_stale = false;
        }
        let identify_now = match (&identify, &id_mask) {
            (Some((_, until)), Some(mask)) if now < *until => Some(mask.as_slice()),
            _ => None,
        };
        frame.light_output(match (&identify, identify_now) {
            (Some((IdentifyTarget::Output { node, output }, _)), Some(_)) => {
                Some((node.as_str(), *output))
            }
            _ => None,
        });
        frame.light_line(match (&identify, identify_now) {
            (Some((IdentifyTarget::Line(line), _)), Some(_)) => Some(*line),
            _ => None,
        });
        let fade = (start.elapsed().as_secs_f32() / FADE_IN.as_secs_f32()).min(1.0);
        let target = crate::signals::brightness_factor(
            &project.bindings,
            &glide.smooth,
            chrono::Utc::now().timestamp(),
        );
        bound_level += (target - bound_level) * (period.as_secs_f32() / 1.5).min(1.0);
        let bound_gain = state::brightness_curve(bound_level);
        let gain = state::brightness_curve(level.at(now)) * fade * bound_gain;
        let base = state::brightness_curve(power.at(now)) * fade * bound_gain;
        for (i, g) in space_gains.iter_mut().enumerate() {
            *g = match project.spaces.get(i) {
                Some(sp) => space_levels
                    .get(&sp.id)
                    .map_or(base, |r| base * state::brightness_curve(r.at(now))),
                None => gain,
            };
        }
        // Zones are lit by themselves: no house or space brightness, and no dimming by signals.
        let zone_layers: Vec<Option<ZoneLayer>> =
            zone_shows.iter().map(|z| z.layer(fade, now)).collect();
        let over = |c: Rgb, covers: &[crate::zones::Cover], g: &PixelCtx, l: &PixelCtx, t: f64| {
            zones_over(c, &zone_layers, covers, g, l, t)
        };
        let t = start.elapsed().as_secs_f64();
        // The day simulator drives the lights while it runs (the map always shows what is sent);
        // going in and out of it blends over SIM_BLEND.
        let sim = crate::sim::on_lights(&shared);
        let target_mix = if sim.is_some() { 1.0 } else { 0.0 };
        let step = period.as_secs_f32() / SIM_BLEND.as_secs_f32();
        sim_mix = if sim_mix < target_mix {
            (sim_mix + step).min(1.0)
        } else {
            (sim_mix - step).max(0.0)
        };
        if let Some(lights) = &sim {
            sim_last = Some(lights.clone());
        } else if sim_mix == 0.0 {
            sim_last = None;
        }
        if fading.as_ref().is_some_and(|f| f.done(now)) || sim_mix >= 1.0 {
            fading = None;
        }
        let drawn = Drawn {
            house: &house_look,
            house_fade: fading.as_ref(),
            shows: &space_shows,
            gains: &space_gains,
            now,
        };
        match &sim_last {
            Some(lights) if sim_mix >= 1.0 => {
                frame.render_layers(
                    |si, g, l, t| lights.sample(si, g, l, t),
                    over,
                    t,
                    1.0,
                    identify_now,
                );
            }
            Some(lights) => {
                let k = crate::fade::ease(sim_mix);
                frame.render_layers(
                    |si, g, l, t| {
                        let a = drawn.sample(si, g, l, t);
                        let b = lights.sample(si, g, l, t);
                        std::array::from_fn(|i| a[i] * (1.0 - k) + b[i] * k)
                    },
                    over,
                    t,
                    1.0,
                    identify_now,
                );
            }
            None => {
                frame.render_layers(
                    |si, g, l, t| drawn.sample(si, g, l, t),
                    over,
                    t,
                    1.0,
                    identify_now,
                );
            }
        }
        frame_no = frame_no.wrapping_add(1);
        if frame_no.is_multiple_of((project.fps / PREVIEW_RATE).max(1)) {
            shared.preview.lock().unwrap().update(&frame);
        }
        let report = frame.send(&socket);
        stats.record(
            last_tick.map(|t| now - t),
            now.elapsed(),
            report.packets,
            report.errors,
        );
        last_tick = Some(now);

        if window_start.elapsed() >= Duration::from_secs(1) {
            let w = stats.take(window_start.elapsed());
            window_start = Instant::now();
            late_total += w.late_frames as u64;
            errors_total += w.errors;
            publish_health(
                &shared,
                &project,
                &frame,
                w,
                late_total,
                errors_total,
                &mut issues,
            );
        }
    }
}

/// A space drawn with a scene of its own, or fading back to the house's.
struct SpaceShow {
    /// Its own look (drawn in its box), or the house's while fading back to it.
    look: Look,
    /// Showing a scene of its own (not the house's). Every look is drawn in the space's box, so
    /// this is kept apart from `Look::local`.
    own: bool,
    scene_id: Option<String>,
    fading: Option<SceneFade>,
}

/// Bring each space's look up to date with the light state: a space that gets a scene of its
/// own fades into it from what it showed, one that goes back to the house fades back.
fn step_spaces(
    shows: &mut Vec<(String, Option<SpaceShow>)>,
    light: &LightState,
    project: &Project,
    signals: &crate::signals::Signals,
    house: &Look,
    t: f64,
    now: Instant,
) {
    let unix = chrono::Utc::now().timestamp();
    let mut old: std::collections::HashMap<String, Option<SpaceShow>> = shows.drain(..).collect();
    for sp in &project.spaces {
        let prev = old.remove(&sp.id).flatten();
        let sl = light.space(&sp.id);
        let next = space_scene_at(light, project, sp, signals, unix);
        let show = match (next, prev) {
            // Its own scene, changed or not.
            (Some(mut scene), Some(mut sh)) if sh.own => {
                let same_scene = sl.scene_id == sh.scene_id;
                if same_scene {
                    crate::render::keep_motion(&mut scene, &sh.look.scene);
                }
                if scene != *sh.look.scene {
                    let from = same_scene.then_some(&*sh.look.scene);
                    crate::render::carry_motion(&mut scene, from, t);
                    let prev = std::mem::replace(&mut sh.look, Look::space(Arc::new(scene)));
                    if sl.scene_id != sh.scene_id {
                        sh.fading = (sl.fade > 0.0)
                            .then(|| SceneFade::start(sh.fading.take(), prev, sl.fade, now));
                    }
                }
                sh.scene_id = sl.scene_id.clone();
                Some(sh)
            }
            // A scene of its own, coming from the house's.
            (Some(mut scene), prev) => {
                let from = (sl.scene_id == light.scene_id).then_some(&*house.scene);
                crate::render::carry_motion(&mut scene, from, t);
                let running = prev.and_then(|p| p.fading);
                Some(SpaceShow {
                    look: Look::space(Arc::new(scene)),
                    own: true,
                    scene_id: sl.scene_id.clone(),
                    fading: (sl.fade > 0.0)
                        .then(|| SceneFade::start(running, house.clone(), sl.fade, now)),
                })
            }
            // Back to the house's scene.
            (None, Some(mut sh)) => {
                let prev = std::mem::replace(&mut sh.look, house.clone());
                if std::mem::replace(&mut sh.own, false) {
                    sh.fading = (sl.fade > 0.0)
                        .then(|| SceneFade::start(sh.fading.take(), prev, sl.fade, now));
                }
                sh.scene_id = None;
                sh.fading
                    .as_ref()
                    .is_some_and(|f| !f.done(now))
                    .then_some(sh)
            }
            (None, None) => None,
        };
        shows.push((sp.id.clone(), show));
    }
}

/// A zone's own light while it is on, or fading in or out.
struct ZoneShow {
    id: String,
    look: Look,
    /// The scene it shows; None: plain white.
    scene_id: Option<String>,
    /// From one light to another while the zone is on.
    fading: Option<SceneFade>,
    /// How much of the zone's light shows over the scene, 0..1.
    mix: LevelRamp,
    /// Perceived brightness.
    level: LevelRamp,
    blend: crate::render::Blend,
}

/// A zone's light this frame.
struct ZoneLayer<'a> {
    show: &'a ZoneShow,
    mix: f32,
    gain: f32,
    now: Instant,
}

impl ZoneShow {
    /// None: the zone is off.
    fn layer(&self, fade_in: f32, now: Instant) -> Option<ZoneLayer<'_>> {
        let mix = self.mix.at(now);
        (mix > 0.0).then(|| ZoneLayer {
            show: self,
            mix,
            gain: state::brightness_curve(self.level.at(now)) * fade_in,
            now,
        })
    }
}

impl ZoneLayer<'_> {
    fn sample(&self, g: &PixelCtx, l: &PixelCtx, t: f64) -> Rgb {
        let sh = self.show;
        let c = match &sh.fading {
            Some(f) if !f.done(self.now) => f.sampler(&sh.look, self.now)(g, l, t),
            _ => sh.look.sample(g, l, t),
        };
        c.map(|v| v * self.gain)
    }
}

/// Lay the zones that cover a pixel over the scene's colour `c`, the bottom one first.
fn zones_over(
    mut c: Rgb,
    layers: &[Option<ZoneLayer>],
    covers: &[crate::zones::Cover],
    g: &PixelCtx,
    l: &PixelCtx,
    t: f64,
) -> Rgb {
    for cover in covers {
        if let Some(Some(z)) = layers.get(cover.zone as usize) {
            c = z
                .show
                .blend
                .apply(c, z.sample(g, l, t), z.mix * cover.amount);
        }
    }
    c
}

/// Bring each zone's light up to date with the light state.
fn step_zones(
    shows: &mut Vec<ZoneShow>,
    light: &LightState,
    project: &Project,
    signals: &crate::signals::Signals,
    t: f64,
    now: Instant,
) {
    let unix = chrono::Utc::now().timestamp();
    let mut old: Vec<ZoneShow> = std::mem::take(shows);
    for z in &project.zones {
        let zl = light.zone(&z.id);
        let prev = old
            .iter()
            .position(|s| s.id == z.id)
            .map(|i| old.swap_remove(i));
        let mut scene = zone_scene_at(&zl, project, z, signals, unix);
        let on = if zl.on { 1.0 } else { 0.0 };
        let show = match prev {
            // Showing already: changes fade.
            Some(mut sh) if sh.mix.at(now) > 0.0 => {
                let same = sh.scene_id == zl.scene_id && zl.scene_id.is_some();
                if same {
                    crate::render::keep_motion(&mut scene, &sh.look.scene);
                }
                if scene != *sh.look.scene {
                    let from = same.then_some(&*sh.look.scene);
                    crate::render::carry_motion(&mut scene, from, t);
                    let prev = std::mem::replace(&mut sh.look, Look::space(Arc::new(scene)));
                    if !same {
                        sh.fading = (zl.fade > 0.0)
                            .then(|| SceneFade::start(sh.fading.take(), prev, zl.fade, now));
                    }
                }
                sh.level.set(zl.brightness, zl.fade, now);
                sh.mix.set(on, zl.fade, now);
                sh.scene_id = zl.scene_id;
                sh.blend = zl.blend;
                sh
            }
            // Off until now, or new: only the light as a whole fades in.
            prev => {
                crate::render::carry_motion(&mut scene, None, t);
                let mut mix = match prev {
                    Some(sh) => sh.mix,
                    None => LevelRamp::new(on, now),
                };
                mix.set(on, zl.fade, now);
                ZoneShow {
                    id: z.id.clone(),
                    look: Look::space(Arc::new(scene)),
                    scene_id: zl.scene_id,
                    fading: None,
                    mix,
                    level: LevelRamp::new(zl.brightness, now),
                    blend: zl.blend,
                }
            }
        };
        shows.push(show);
    }
}

/// What a zone lights with: its scene with signal links applied, or plain white.
fn zone_scene_at(
    zl: &crate::state::ZoneLight,
    project: &Project,
    zone: &crate::model::Zone,
    signals: &crate::signals::Signals,
    now: i64,
) -> Scene {
    let id = zl.scene_id.as_deref();
    let Some(saved) = id.and_then(|id| project.scene(id)) else {
        let mut white = Scene::warm_white();
        for l in &mut white.layers {
            l.generator = crate::generators::Generator::Kelvin { kelvin: zl.kelvin };
        }
        return white;
    };
    let space = zone
        .space
        .as_deref()
        .and_then(|id| project.spaces.iter().find(|s| s.id == id));
    let north = project.north_of(space);
    look_scene(&saved.scene, id, project, signals, now, north)
}

/// Tell the map which spaces show scenes of their own.
fn publish_spaces(shared: &Shared, project: &Project, shows: &[(String, Option<SpaceShow>)]) {
    let own = project
        .spaces
        .iter()
        .zip(shows)
        .filter_map(|(sp, (_, sh))| {
            let sh = sh.as_ref().filter(|sh| sh.own)?;
            Some(([sp.x, sp.y, sp.w, sp.h], sh.look.scene.clone()))
        })
        .collect();
    *shared.shown_spaces.lock().unwrap() = own;
}

/// What the frame loop draws this frame: the house's look (with its fade) and the spaces'.
struct Drawn<'a> {
    house: &'a Look,
    house_fade: Option<&'a SceneFade>,
    shows: &'a [(String, Option<SpaceShow>)],
    gains: &'a [f32],
    now: Instant,
}

impl Drawn<'_> {
    /// Colour of a pixel in space `si` (see `OutputFrame::pixel_places`), gains included.
    fn sample(&self, si: usize, g: &PixelCtx, l: &PixelCtx, t: f64) -> Rgb {
        let k = self.gains.get(si).copied().unwrap_or(1.0);
        let c = match self.shows.get(si).and_then(|s| s.1.as_ref()) {
            Some(sh) => match &sh.fading {
                Some(f) if !f.done(self.now) => f.sampler(&sh.look, self.now)(g, l, t),
                _ => sh.look.sample(g, l, t),
            },
            None => match self.house_fade {
                Some(f) => f.sampler(self.house, self.now)(g, l, t),
                None => self.house.sample(g, l, t),
            },
        };
        [c[0] * k, c[1] * k, c[2] * k]
    }
}

/// Per fixture (in project order): light it while identifying?
fn identify_mask(project: &Project, target: &IdentifyTarget) -> Vec<bool> {
    project
        .fixtures
        .iter()
        .map(|f| match target {
            IdentifyTarget::Fixtures(ids) => ids.contains(&f.id),
            IdentifyTarget::Node(id) => f.patch.node == *id,
            IdentifyTarget::Output { node, output } => {
                f.patch.node == *node && f.patch.output == *output
            }
            // Lit LED by LED (see `OutputFrame::light_line`).
            IdentifyTarget::Line(_) => false,
        })
        .collect()
}

fn period_of(p: &Project) -> Duration {
    Duration::from_secs_f64(1.0 / p.fps.clamp(1, 200) as f64)
}

fn new_ticker(period: Duration) -> tokio::time::Interval {
    let mut t = tokio::time::interval(period);
    // After a stall, carry on at the normal rate instead of bursting to catch up.
    t.set_missed_tick_behavior(MissedTickBehavior::Skip);
    t
}

fn log_warnings(frame: &OutputFrame) {
    for w in &frame.warnings {
        tracing::warn!("patch: {w}");
    }
    tracing::info!(
        "output: {} pixels in {} universes",
        frame.pixel_count(),
        frame.slots.len()
    );
}

fn publish_health(
    shared: &Shared,
    project: &Project,
    frame: &OutputFrame,
    window: WindowSummary,
    late_total: u64,
    errors_total: u64,
    issues: &mut crate::issues::Tracker,
) {
    let now = Instant::now();
    let net = shared.net.borrow().clone();
    let nodes: Vec<NodeHealth> = {
        let d = shared.discovery.lock().unwrap();
        project
            .nodes
            .iter()
            .zip(&frame.nodes)
            .zip(&frame.counters)
            .enumerate()
            .map(|(i, ((n, target), c))| {
                let seen = d.last_seen(n.ip).map(|t| now.saturating_duration_since(t));
                NodeHealth {
                    id: n.id.clone(),
                    name: n.name.clone(),
                    ip: n.ip,
                    sync: n.sync,
                    universes: frame.slots_of(target).len(),
                    packets: c.packets,
                    errors: c.errors,
                    last_error: c.last_error.clone(),
                    online: seen.map(|s| s < crate::discovery::ONLINE_TIMEOUT),
                    seconds_since_reply: seen.map(|s| s.as_secs_f32()),
                    amps: frame.node_amps.get(i).copied().unwrap_or(0.0),
                    watts: frame.node_amps.get(i).copied().unwrap_or(0.0) * n.volts.max(0.0),
                    power_limited: frame.node_limited.get(i).copied().unwrap_or(false),
                }
            })
            .collect()
    };
    let mut health = Health {
        version: env!("CARGO_PKG_VERSION"),
        uptime_s: shared.started.elapsed().as_secs(),
        fps_target: project.fps,
        window,
        late_frames_total: late_total,
        send_errors_total: errors_total,
        memory_mb: crate::health::memory_mb(),
        pixels: frame.pixel_count(),
        universes: frame.slots.len(),
        nodes,
        project_error: shared.project_error.lock().unwrap().clone(),
        project_path: shared.project_path.display().to_string(),
        network: NetworkHealth {
            interface: net.interface,
            local: net.local.to_string(),
            poll_broadcast: net::poll_broadcast(net.interface),
            warning: net.warning.clone(),
        },
        issues: vec![],
    };
    let inputs = shared.inputs.lock().unwrap().clone();
    // Clips that are missing or can't be read, in what the lights show now.
    let mut warnings = frame.warnings.clone();
    let house = shared.shown.lock().unwrap().clone();
    let own = shared.shown_spaces.lock().unwrap().clone();
    for scene in std::iter::once(&house).chain(own.iter().map(|(_, s)| s)) {
        for p in crate::media::problems(scene) {
            if !warnings.contains(&p) {
                warnings.push(p);
            }
        }
    }
    health.issues = issues.update(&health, &inputs, &warnings, now);
    *shared.health.lock().unwrap() = Some(health);
}

/// Sends ArtPoll every few seconds (broadcast on the chosen card, plus unicast to every project node)
/// and collects the replies.
/// The scene to show: the light state's scene with the project's layer bindings applied.
pub fn shown_scene(
    light: &LightState,
    project: &Project,
    signals: &crate::signals::Signals,
) -> Scene {
    shown_scene_at(light, project, signals, chrono::Utc::now().timestamp())
}

/// [`shown_scene`] at Unix time `now` (the day simulator passes its own time).
pub fn shown_scene_at(
    light: &LightState,
    project: &Project,
    signals: &crate::signals::Signals,
    now: i64,
) -> Scene {
    let base = light.resolve(project);
    look_scene(
        base,
        light.scene_id.as_deref(),
        project,
        signals,
        now,
        project.north,
    )
}

/// A space's own scene at Unix time `now`, with signal links applied and the space's north.
/// None: the space follows the house (or its scene is missing).
pub fn space_scene_at(
    light: &LightState,
    project: &Project,
    space: &crate::model::Space,
    signals: &crate::signals::Signals,
    now: i64,
) -> Option<Scene> {
    let id = light.spaces.get(&space.id)?.scene_id.as_deref()?;
    let base = &project.scene(id)?.scene;
    Some(look_scene(
        base,
        Some(id),
        project,
        signals,
        now,
        project.north_of(Some(space)),
    ))
}

/// `base` as the lights show it: signal links applied (palette colours too), Sky and Noise turned to `north`.
fn look_scene(
    base: &Scene,
    scene_id: Option<&str>,
    project: &Project,
    signals: &crate::signals::Signals,
    now: i64,
    north: f32,
) -> Scene {
    let bound = crate::signals::bound_scene(base, scene_id, &project.bindings, signals, now);
    let scene = bound.as_ref().unwrap_or(base);
    let mut out = crate::signals::followed_scene(scene, signals, now)
        .or(bound)
        .unwrap_or_else(|| base.clone());
    live_sky(&mut out, north, signals, now);
    for l in &mut out.layers {
        l.generator
            .follow_colors(|name| crate::signals::fresh(signals, name, now));
        match &mut l.generator {
            crate::generators::Generator::Noise(n) => n.north = north,
            crate::generators::Generator::Media(m) => m.attach(),
            _ => {}
        }
    }
    out
}

/// Sky layers follow the real sun and the plan's north.
pub fn live_sky(scene: &mut Scene, north: f32, signals: &crate::signals::Signals, now: i64) {
    use crate::generators::Generator;
    if !scene
        .layers
        .iter()
        .any(|l| matches!(l.generator, Generator::Sky(_)))
    {
        return;
    }
    let get = |name| crate::signals::fresh(signals, name, now);
    let (e, a) = (get("sun.elevation"), get("sun.azimuth"));
    for l in &mut scene.layers {
        if let Generator::Sky(s) = &mut l.generator {
            s.live(e, a, north);
        }
    }
}

/// Scheduler: once a second (and whenever the state or project changes), end an expired manual
/// hold and, when a mode runs, show the scene of its current slot. Spaces with modes of their
/// own run the same way.
pub async fn run_scheduler(shared: Arc<Shared>) {
    let mut light_rx = shared.light.subscribe();
    let mut project_rx = shared.project.subscribe();
    let mut applied = Applied::default();
    loop {
        let tz = crate::schedule::site_tz(&shared.project.borrow());
        match tz {
            Some(tz) => schedule_tick(&shared, chrono::Utc::now().with_timezone(&tz), &mut applied),
            None => schedule_tick(&shared, chrono::Local::now(), &mut applied),
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
            _ = light_rx.changed() => {}
            _ = project_rx.changed() => {}
        }
        light_rx.mark_unchanged();
        project_rx.mark_unchanged();
    }
}

/// The slot each mode applied last (mode id, slot, start), for the house (key None) and each
/// space with a mode of its own (key: space id). A slot's brightness is set once when it starts
/// and can then be changed by hand.
pub type Applied =
    std::collections::BTreeMap<Option<String>, (String, usize, chrono::NaiveDateTime)>;

/// What a mode wants to change on its light when a slot starts.
struct SlotChange {
    scene: String,
    fade: f32,
    brightness: Option<f32>,
}

/// One scheduler step at local time `now`.
pub fn schedule_tick<Tz: chrono::TimeZone>(
    shared: &Shared,
    now: chrono::DateTime<Tz>,
    applied: &mut Applied,
) {
    let project = shared.project.borrow().clone();
    let light = shared.light.borrow().clone();
    let tz = now.timezone();
    let local = now.naive_local();
    let signals = shared.signals.borrow().clone();
    let mut st = ScheduleStatus {
        now: local.format("%Y-%m-%d %H:%M:%S").to_string(),
        sun: project.site.map(|s| sun_today(s, local.date(), &tz)),
        ..Default::default()
    };
    let mut changed = false;
    // The house.
    let mut house_applied = applied.remove(&None);
    let change = mode_step(
        &project,
        &light,
        &signals,
        &now,
        &mut house_applied,
        &mut st,
    );
    if let Some(a) = house_applied {
        applied.insert(None, a);
    }
    if let Some(c) = change {
        shared.light.send_modify(|l| {
            l.scene_id = Some(c.scene.clone());
            l.fade = c.fade;
            if let Some(b) = c.brightness {
                l.set_brightness_following(b, c.fade);
            }
        });
        changed = true;
    }
    // Spaces with modes of their own.
    applied.retain(|k, _| {
        k.as_ref().is_none_or(|id| {
            light
                .spaces
                .get(id)
                .is_some_and(|s| s.mode.is_some() && project.spaces.iter().any(|p| &p.id == id))
        })
    });
    for sp in &project.spaces {
        let sl = light.space(&sp.id);
        if sl.mode.is_none() {
            continue;
        }
        let as_light = sl.as_light(&light);
        let key = Some(sp.id.clone());
        let mut sp_applied = applied.remove(&key);
        let mut sst = ScheduleStatus::default();
        let change = mode_step(
            &project,
            &as_light,
            &signals,
            &now,
            &mut sp_applied,
            &mut sst,
        );
        if let Some(a) = sp_applied {
            applied.insert(key, a);
        }
        if let Some(c) = change {
            shared.light.send_modify(|l| {
                let s = l.spaces.entry(sp.id.clone()).or_default();
                s.scene_id = Some(c.scene.clone());
                s.fade = c.fade;
                if let Some(b) = c.brightness {
                    s.brightness = b;
                }
            });
            changed = true;
        }
        st.spaces.insert(sp.id.clone(), sst);
    }
    if changed {
        if let Err(e) = shared.save_light() {
            tracing::error!("saving state: {e}");
        }
    }
    // An editor's preview ends when the UI stops renewing it; a mode preview follows its slots.
    let inst = Instant::now();
    shared.editor.send_if_modified(|e| match e {
        Some(p) if !p.live(inst) => {
            tracing::info!("the editor's preview ended; back to Live's choice");
            *e = None;
            true
        }
        Some(p) => match p.mode.clone() {
            Some(m) => {
                let sc = mode_scene_at(&project, &signals, &m, &now);
                let moved = sc != p.scene_id;
                p.scene_id = sc;
                moved
            }
            None => false,
        },
        None => false,
    });
    st.editor = shared.editor.borrow().clone();
    *shared.schedule.lock().unwrap() = st;
}

/// The scene mode `id` shows now (its slot for the site's local time), as the scheduler would.
pub fn mode_scene_now(
    project: &Project,
    signals: &crate::signals::Signals,
    id: &str,
) -> Option<String> {
    match crate::schedule::site_tz(project) {
        Some(tz) => mode_scene_at(project, signals, id, &chrono::Utc::now().with_timezone(&tz)),
        None => mode_scene_at(project, signals, id, &chrono::Local::now()),
    }
}

/// [`mode_scene_now`] at `now`.
pub fn mode_scene_at<Tz: chrono::TimeZone>(
    project: &Project,
    signals: &crate::signals::Signals,
    id: &str,
    now: &chrono::DateTime<Tz>,
) -> Option<String> {
    let mode = project.modes.iter().find(|m| m.id == id)?;
    let a = active_slot(mode, project.site, now.naive_local(), &now.timezone())?;
    let slot = &mode.slots[a.slot];
    let (scene, _) = slot.scene_now(signals, now.timestamp());
    [scene, slot.scene.as_str()]
        .into_iter()
        .find(|s| project.scene(s).is_some())
        .map(String::from)
}

/// Run one light's mode at `now`: fill in `st` (mode, slot) and say what to change when a
/// new slot starts or the shown scene is not the slot's. `applied` is this light's last slot.
fn mode_step<Tz: chrono::TimeZone>(
    project: &Project,
    light: &LightState,
    signals: &crate::signals::Signals,
    now: &chrono::DateTime<Tz>,
    applied: &mut Option<(String, usize, chrono::NaiveDateTime)>,
    st: &mut ScheduleStatus,
) -> Option<SlotChange> {
    let tz = now.timezone();
    let local = now.naive_local();
    st.mode = light.mode.clone();
    let mode = light
        .mode
        .as_deref()
        .and_then(|id| project.modes.iter().find(|m| m.id == id));
    let (Some(_), Some(mode)) = (light.mode.as_deref(), mode) else {
        if let Some(id) = light.mode.as_deref() {
            st.problem = Some(format!("mode '{id}' is not in the project"));
        } else {
            *applied = None;
        }
        return None;
    };
    let needs_site = mode
        .slots
        .iter()
        .any(|s| matches!(s.start, crate::schedule::Start::Sun { .. }));
    if needs_site && project.site.is_none() {
        st.problem = Some("set the location to use sun times".into());
    }
    let Some(a) = active_slot(mode, project.site, local, &tz) else {
        st.problem
            .get_or_insert_with(|| format!("mode {} has no slots", mode.name));
        return None;
    };
    let slot = &mode.slots[a.slot];
    let (scene_now, instead) = slot.scene_now(signals, now.timestamp());
    let scene_now = if project.scene(scene_now).is_some() {
        scene_now.to_string()
    } else {
        slot.scene.clone()
    };
    st.slot = Some(a.slot);
    st.scene = Some(scene_now.clone());
    st.instead = instead;
    st.since = Some(a.since.format("%Y-%m-%d %H:%M").to_string());
    st.next_slot = a.next.map(|(i, _)| i);
    st.next_at = a.next.map(|(_, t)| t.format("%Y-%m-%d %H:%M").to_string());
    let key = (mode.id.clone(), a.slot, a.since);
    let new_slot = applied.as_ref() != Some(&key);
    let wrong_scene = light.scene_id.as_deref() != Some(scene_now.as_str());
    if !(new_slot || wrong_scene) || project.scene(&scene_now).is_none() {
        return None;
    }
    tracing::info!(
        "mode {}: slot {} shows scene {}",
        mode.name,
        a.slot + 1,
        slot.scene
    );
    *applied = Some(key);
    Some(SlotChange {
        scene: scene_now,
        fade: slot.fade.clamp(0.0, 600.0),
        brightness: new_slot
            .then_some(slot.brightness)
            .flatten()
            .map(|b| b.clamp(0.0, 1.0)),
    })
}

pub async fn run_discovery(shared: Arc<Shared>) {
    let mut net_rx = shared.net.subscribe();
    let mut socket = net_rx.borrow_and_update().socket.clone();
    let mut poll = tokio::time::interval(POLL_INTERVAL);
    poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let poll_packet = artnet::art_poll();
    let mut buf = vec![0u8; 1500];
    loop {
        tokio::select! {
            _ = poll.tick() => {
                let interface = shared.net.borrow().interface;
                let mut targets: Vec<SocketAddr> = net::poll_broadcasts(interface)
                    .into_iter()
                    .map(|b| SocketAddr::new(b.into(), shared.artnet_port))
                    .collect();
                let project = shared.project.borrow().clone();
                for n in &project.nodes {
                    let a = SocketAddr::new(n.ip, n.port);
                    if !targets.contains(&a) {
                        targets.push(a);
                    }
                }
                for t in targets {
                    if let Err(e) = socket.try_send_to(&poll_packet, t) {
                        tracing::debug!("ArtPoll to {t} failed: {e}");
                    }
                }
            }
            r = socket.recv_from(&mut buf) => match r {
                Ok((len, _from)) => {
                    if let Some(reply) = artnet::parse_poll_reply(&buf[..len]) {
                        shared.discovery.lock().unwrap().handle(reply, Instant::now());
                    }
                }
                Err(e) => {
                    // Windows reports ICMP "port unreachable" from an earlier send as a recv error.
                    tracing::debug!("Art-Net receive: {e}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            },
            _ = shared.poll_now.notified() => {
                poll.reset_immediately();
            }
            changed = net_rx.changed() => {
                if changed.is_err() {
                    return;
                }
                socket = net_rx.borrow_and_update().socket.clone();
                poll.reset_immediately();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Space;
    use crate::schedule::SavedScene;
    use std::time::Duration;

    #[test]
    fn a_zone_replaces_adds_or_multiplies_and_gives_the_scene_back() {
        use crate::render::Blend;
        use crate::zones::Cover;
        let mut project = Project::empty();
        project.zones = vec![crate::model::Zone {
            id: "desk".into(),
            name: "Desk".into(),
            color: "#fff".into(),
            space: None,
            area: None,
            soft_edge: 0.0,
        }];
        let signals = crate::signals::Signals::default();
        let mut light = LightState::default();
        let mut shows = Vec::new();
        let t0 = Instant::now();
        let px = PixelCtx::default();
        let scene = [0.0, 0.0, 0.5];
        let near = |a: Rgb, b: Rgb| {
            assert!((0..3).all(|k| (a[k] - b[k]).abs() < 1e-5), "{a:?} {b:?}");
        };
        let show = |shows: &[ZoneShow], amount: f32, now: Instant| {
            let layers: Vec<_> = shows.iter().map(|z| z.layer(1.0, now)).collect();
            let covers = [Cover { zone: 0, amount }];
            zones_over(scene, &layers, &covers, &px, &px, 0.0)
        };
        step_zones(&mut shows, &light, &project, &signals, 0.0, t0);
        near(show(&shows, 1.0, t0), scene);

        // On over a second: white instead of the scene, half of each at a half covered pixel.
        let zone = |on, blend| crate::state::ZoneLight {
            on,
            blend,
            ..Default::default()
        };
        light.zones.insert("desk".into(), zone(true, Blend::Normal));
        step_zones(&mut shows, &light, &project, &signals, 0.0, t0);
        near(show(&shows, 1.0, t0), scene);
        let t1 = t0 + Duration::from_secs(2);
        let white = crate::render::kelvin_to_rgb(crate::state::ZONE_KELVIN);
        near(show(&shows, 1.0, t1), white);
        let half = show(&shows, 0.5, t1);
        assert!((half[0] - white[0] / 2.0).abs() < 1e-6);

        light.zones.insert("desk".into(), zone(true, Blend::Add));
        step_zones(&mut shows, &light, &project, &signals, 0.0, t1);
        near(show(&shows, 1.0, t1), [white[0], white[1], white[2] + 0.5]);
        light
            .zones
            .insert("desk".into(), zone(true, Blend::Multiply));
        step_zones(&mut shows, &light, &project, &signals, 0.0, t1);
        near(show(&shows, 1.0, t1), [0.0, 0.0, white[2] * 0.5]);

        light
            .zones
            .insert("desk".into(), zone(false, Blend::Normal));
        step_zones(&mut shows, &light, &project, &signals, 0.0, t1);
        let t2 = t1 + Duration::from_secs(2);
        near(show(&shows, 1.0, t2), scene);
    }

    #[test]
    fn a_space_back_on_the_house_follows_later_house_scene_changes() {
        let mut project = Project::empty();
        project.spaces = vec![Space {
            id: "sp".into(),
            name: "Hovedhus".into(),
            color: "#fff".into(),
            x: 0.0,
            y: 0.0,
            w: 100.0,
            h: 100.0,
            north: None,
            floorplan: None,
        }];
        project.scenes = vec![SavedScene {
            id: "own".into(),
            name: "Own".into(),
            scene: Scene::warm_white(),
        }];
        let signals = crate::signals::Signals::default();
        let mut light = LightState::default();
        light.spaces.insert(
            "sp".into(),
            crate::state::SpaceLight {
                scene_id: Some("own".into()),
                fade: 1.0,
                ..Default::default()
            },
        );
        let sky = Look::space(Arc::new(Scene::default()));
        let mut shows = Vec::new();
        let t0 = Instant::now();
        step_spaces(&mut shows, &light, &project, &signals, &sky, 0.0, t0);
        assert!(shows[0].1.as_ref().is_some_and(|s| s.own));

        // Back to the house, fading over a second.
        light.spaces.get_mut("sp").unwrap().scene_id = None;
        step_spaces(&mut shows, &light, &project, &signals, &sky, 0.0, t0);
        assert!(shows[0].1.as_ref().is_some_and(|s| !s.own));
        // Steps during the fade must not start it again, so it ends.
        let mid = t0 + Duration::from_millis(500);
        step_spaces(&mut shows, &light, &project, &signals, &sky, 0.5, mid);
        let after = t0 + Duration::from_millis(1100);
        step_spaces(&mut shows, &light, &project, &signals, &sky, 1.1, after);
        assert!(
            shows[0].1.is_none(),
            "the space draws the house's look again"
        );
    }
}
