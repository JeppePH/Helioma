//! The running engine: shared state, the frame loop and the discovery task.

use crate::discovery::{Discovery, POLL_INTERVAL};
use crate::health::{FrameStats, Health, NetworkHealth, NodeHealth, WindowSummary};
use crate::model::Project;
use crate::net;
use crate::output::OutputFrame;
use crate::state::{self, LightState, Settings};
use helioma_artnet as artnet;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

/// Copy the output to the preview every this many frames (10 fps at 40 fps).
const PREVIEW_EVERY: u32 = 4;

/// What the lights show, per fixture, for the UI's map.
#[derive(Default)]
pub struct Preview {
    pub ids: Vec<String>,
    pub counts: Vec<u32>,
    pub rgb: Vec<u8>,
}

impl Preview {
    fn update(&mut self, frame: &OutputFrame) {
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
    /// Why the project file could not be loaded at start, until the next Save.
    pub project_error: Mutex<Option<String>>,
    /// Light one fixture or every fixture on one node in white until the given time; everything
    /// else dark.
    pub identify: watch::Sender<Option<(IdentifyTarget, Instant)>>,
    pub light: watch::Sender<LightState>,
    pub settings: Mutex<Settings>,
    pub net: watch::Sender<NetState>,
    pub discovery: Mutex<Discovery>,
    pub health: Mutex<Option<Health>>,
    pub preview: Mutex<Preview>,
    pub started: Instant,
    /// Art-Net port used for binding and polling; 6454 except in tests.
    pub artnet_port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdentifyTarget {
    Fixture(String),
    Node(String),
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
        let light: LightState = state::load_or_default(&opts.data_dir.join("state.json"));
        tracing::info!(
            "restored state: on={} brightness={:.2}",
            light.on,
            light.brightness
        );

        let net = bind_net(settings.interface, opts.artnet_port)?;
        let project = Arc::new(project);
        Ok(Arc::new(Self {
            data_dir: opts.data_dir,
            project_path,
            saved: Mutex::new(project.clone()),
            project_error: Mutex::new(project_error),
            identify: watch::Sender::new(None),
            project: watch::Sender::new(project),
            light: watch::Sender::new(light),
            settings: Mutex::new(settings),
            net: watch::Sender::new(net),
            discovery: Mutex::new(Discovery::default()),
            health: Mutex::new(None),
            preview: Mutex::new(Preview::default()),
            started: Instant::now(),
            artnet_port: opts.artnet_port,
        }))
    }

    pub fn save_light(&self) -> std::io::Result<()> {
        let s = self.light.borrow().clone();
        state::save_json(&self.data_dir.join("state.json"), &s)
    }

    pub fn save_settings(&self) -> std::io::Result<()> {
        let s = self.settings.lock().unwrap().clone();
        state::save_json(&self.data_dir.join("settings.json"), &s)
    }

    /// Validate `project` and send it to the lights. With `save`, also write it to disk
    /// (Save); without, it is a live-edit change that Revert can undo.
    pub fn apply_project(&self, project: Project, save: bool) -> Result<(), ProjectError> {
        project.validate().map_err(ProjectError::Invalid)?;
        let project = Arc::new(project);
        if save {
            if self.project_error.lock().unwrap().is_some() && self.project_path.exists() {
                // Keep the file that failed to load instead of overwriting it.
                let bad = self.project_path.with_extension("json.bad");
                std::fs::copy(&self.project_path, &bad).map_err(ProjectError::Save)?;
                tracing::warn!("kept the unreadable project as {}", bad.display());
            }
            state::save_json(&self.project_path, &*project).map_err(ProjectError::Save)?;
            *self.project_error.lock().unwrap() = None;
            *self.saved.lock().unwrap() = project.clone();
        }
        self.project.send_replace(project);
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
        self.net.send_replace(net);
        Ok(())
    }
}

#[derive(Debug)]
pub enum ProjectError {
    Invalid(Vec<String>),
    Save(std::io::Error),
}

fn load_project(path: &std::path::Path) -> anyhow::Result<Project> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let p: Project = serde_json::from_str(&text)
                .map_err(|e| anyhow::anyhow!("project {} is not valid: {e}", path.display()))?;
            if p.version > crate::model::PROJECT_VERSION {
                anyhow::bail!(
                    "project {} has version {}, newer than this engine ({})",
                    path.display(),
                    p.version,
                    crate::model::PROJECT_VERSION
                );
            }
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

    loop {
        ticker.tick().await;
        let now = Instant::now();

        if project_rx.has_changed().unwrap_or(false) {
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
        let fade = (start.elapsed().as_secs_f32() / FADE_IN.as_secs_f32()).min(1.0);
        {
            // Hold the state only while rendering; cloning the scene would allocate every frame.
            let light = shared.light.borrow();
            frame.render(
                &light.scene,
                start.elapsed().as_secs_f32(),
                light.gain() * fade,
                identify_now,
            );
        }
        frame_no = frame_no.wrapping_add(1);
        if frame_no.is_multiple_of(PREVIEW_EVERY) {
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
            publish_health(&shared, &project, &frame, w, late_total, errors_total);
        }
    }
}

/// Per fixture (in project order): light it while identifying?
fn identify_mask(project: &Project, target: &IdentifyTarget) -> Vec<bool> {
    project
        .fixtures
        .iter()
        .map(|f| match target {
            IdentifyTarget::Fixture(id) => f.id == *id,
            IdentifyTarget::Node(id) => f.patch.node == *id,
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
) {
    let now = Instant::now();
    let net = shared.net.borrow().clone();
    let nodes = {
        let d = shared.discovery.lock().unwrap();
        project
            .nodes
            .iter()
            .zip(&frame.nodes)
            .zip(&frame.counters)
            .map(|((n, target), c)| {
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
                }
            })
            .collect()
    };
    let mut warnings = frame.warnings.clone();
    if let Some(w) = &net.warning {
        warnings.push(w.clone());
    }
    let health = Health {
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
        warnings,
    };
    *shared.health.lock().unwrap() = Some(health);
}

/// Sends ArtPoll every few seconds (broadcast on the chosen card, plus unicast to every project node)
/// and collects the replies.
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
                let bcast = SocketAddr::new(net::poll_broadcast(interface).into(), shared.artnet_port);
                let mut targets = vec![bcast];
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
