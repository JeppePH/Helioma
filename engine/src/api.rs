//! HTTP API for the UI. The engine is the single source of truth; every change is saved at once.

use crate::app::{IdentifyTarget, ProjectError, Shared};
use crate::model::Project;
use crate::output::OutputFrame;
use crate::state::LightStatePatch;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use helioma_artnet as artnet;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

type S = State<Arc<Shared>>;

pub fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/project", get(project).put(put_project))
        .route("/api/project/status", get(project_status))
        .route("/api/project/saved", get(saved_project))
        .route("/api/project/revert", post(revert_project))
        .route("/api/project/check", post(check_project))
        .route("/api/identify", post(identify))
        .route("/api/preview", get(preview))
        .route("/api/content", post(content))
        .route("/api/schedule", get(schedule))
        .route(
            "/api/simulate",
            get(get_simulate).put(put_simulate).delete(delete_simulate),
        )
        .route("/api/simulate/timeline", get(simulate_timeline))
        .route("/api/simulate/glance", post(simulate_glance))
        .route("/api/geo/search", get(geo_search))
        .route("/api/geo/here", get(geo_here))
        .route("/api/signals", get(signals))
        .route("/api/signals/{name}", axum::routing::put(put_signal))
        .route("/api/node-tools/{ip}/locate", post(node_locate))
        .route("/api/node-tools/{ip}/rename", post(node_rename))
        .route(
            "/api/node-tools/{ip}/speed",
            get(node_speed).put(put_node_speed),
        )
        .route("/api/state", get(get_state).put(put_state))
        .route(
            "/api/editor",
            get(get_editor).put(put_editor).delete(delete_editor),
        )
        .route("/api/interfaces", get(interfaces))
        .route("/api/settings", get(get_settings).put(put_settings))
        .route("/api/system/startup", get(startup).put(put_startup))
        .route("/api/system/update", get(update_status))
        .route("/api/system/update/check", post(update_check))
        .route("/api/system/update/install", post(update_install))
        .route("/api/discovery", get(discovery))
        .route("/api/discovery/scan", post(discovery_scan))
        .route("/api/floorplan", get(get_floorplan).put(put_floorplan))
        // A session file can carry a floor plan picture.
        .route("/api/session/load", post(load_session))
        .layer(axum::extract::DefaultBodyLimit::max(20 * 1024 * 1024))
        .route("/api/backups", get(list_backups))
        .route("/api/session", get(session))
        .route("/api/session/file", get(session_file))
        .route("/api/session/save", post(save_session))
        .route("/api/session/open", post(open_session))
        .route("/api/session/forget", post(forget_session))
        .route("/api/session/new", post(new_session))
        .route("/api/backups/{name}", get(get_backup))
        .merge(crate::media_api::router())
        .with_state(shared)
}

fn err(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

#[derive(Deserialize)]
struct GeoQuery {
    q: String,
}

/// Places by name, for setting the location.
async fn geo_search(Query(g): Query<GeoQuery>) -> Response {
    let q = g.q.trim();
    if q.chars().count() < 2 {
        return Json(Vec::<crate::geo::Place>::new()).into_response();
    }
    match crate::geo::search(q).await {
        Ok(p) => Json(p).into_response(),
        Err(e) => err(StatusCode::BAD_GATEWAY, format!("place search failed: {e}")),
    }
}

/// Roughly where this PC is, from its internet address.
async fn geo_here() -> Response {
    match crate::geo::here().await {
        Ok(p) => Json(p).into_response(),
        Err(e) => err(StatusCode::BAD_GATEWAY, e),
    }
}

async fn health(State(s): S) -> Response {
    match s.health.lock().unwrap().clone() {
        Some(h) => Json(h).into_response(),
        None => err(StatusCode::SERVICE_UNAVAILABLE, "starting"),
    }
}

async fn project(State(s): S) -> Response {
    let p = s.project.borrow().clone();
    Json(&*p).into_response()
}

async fn get_state(State(s): S) -> Response {
    Json(s.light.borrow().clone()).into_response()
}

async fn put_state(State(s): S, Json(patch): Json<LightStatePatch>) -> Response {
    let project = s.project.borrow().clone();
    if let Err(e) = patch.check(&project) {
        return err(StatusCode::BAD_REQUEST, e);
    }
    match s.change_light(patch) {
        Ok(l) => Json(l).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// What the Scenes or Modes page plays now, on top of Live's choice (null: nothing).
async fn get_editor(State(s): S) -> Response {
    Json(s.editor.borrow().clone()).into_response()
}

/// Play a scene (or a mode) while an editor page is open. The UI renews it every few seconds;
/// without a renewal it ends by itself (see `editor::TTL`).
async fn put_editor(State(s): S, Json(req): Json<crate::editor::PreviewRequest>) -> Response {
    match s.set_editor(Some(req)) {
        Ok(p) => Json(p).into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, e),
    }
}

/// The editor page was left: Live's choice plays again.
async fn delete_editor(State(s): S) -> Response {
    let _ = s.set_editor(None);
    StatusCode::NO_CONTENT.into_response()
}

async fn interfaces() -> Response {
    Json(crate::net::interfaces()).into_response()
}

const MASK: &str = "********";

/// Settings for the UI, with the MQTT password masked.
/// Settings for the UI: passwords masked, never sent back.
fn settings_view(s: &Shared) -> serde_json::Value {
    let st = s.settings.lock().unwrap().clone();
    let has_mqtt_password = st
        .mqtt
        .as_ref()
        .and_then(|m| m.password.as_deref())
        .is_some_and(|p| !p.is_empty());
    let has_remote_password = st.remote_password.as_deref().is_some_and(|p| !p.is_empty());
    let mut v = serde_json::json!({
        "interface": st.interface,
        "project_path": st.project_path,
        "mqtt": st.mqtt.as_ref().map(|m| serde_json::json!({
            "host": m.host,
            "port": m.port,
            "username": m.username,
            "home_assistant": m.home_assistant,
        })),
        "remote": st.remote,
        "has_remote_password": has_remote_password,
    });
    if has_mqtt_password {
        v["mqtt"]["password"] = MASK.into();
    }
    v
}

/// Whether the lights come back by themselves after a power cut (auto-logon, start at login).
async fn startup() -> Response {
    let s = tokio::task::spawn_blocking(crate::startup::check)
        .await
        .unwrap_or_default();
    let ready = s.ready();
    let mut v = serde_json::to_value(s).unwrap_or_default();
    v["ready"] = ready.into();
    Json(v).into_response()
}

#[derive(Deserialize)]
struct StartupBody {
    start_at_login: bool,
}

/// Switch start at login (the same entry as the tray's Start at login).
async fn put_startup(Json(b): Json<StartupBody>) -> Response {
    let r =
        tokio::task::spawn_blocking(move || crate::startup::set_start_at_login(b.start_at_login))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
    match r {
        Ok(()) => startup().await,
        Err(e) => err(StatusCode::CONFLICT, e),
    }
}

async fn update_status(State(s): S) -> Response {
    let mut st = s.update.lock().unwrap().clone();
    st.current = crate::update::current_version().into();
    st.installed = crate::update::install_dir().is_some();
    Json(st).into_response()
}

/// Look on GitHub now and answer with what was found.
async fn update_check(State(s): S) -> Response {
    crate::update::check(&s).await;
    update_status(State(s)).await
}

#[derive(Deserialize)]
struct InstallBody {
    version: String,
}

/// Download and install a release (newer, or earlier to go back). Helioma closes and starts
/// again a few seconds after this answers.
async fn update_install(State(s): S, Json(b): Json<InstallBody>) -> Response {
    match crate::update::install(s.clone(), &b.version).await {
        Ok(()) => update_status(State(s)).await,
        Err(e) => err(StatusCode::CONFLICT, e),
    }
}

async fn get_settings(State(s): S) -> Response {
    Json(settings_view(&s)).into_response()
}

#[derive(Deserialize)]
struct SettingsPatch {
    /// Present and null: all cards. Absent: unchanged.
    #[serde(default, with = "double_option")]
    interface: Option<Option<Ipv4Addr>>,
    /// Present and null: no broker. Absent: unchanged. A masked password keeps the old one.
    #[serde(default, with = "double_option")]
    mqtt: Option<Option<crate::state::MqttSettings>>,
    /// Who else on the network may use the UI and API.
    #[serde(default)]
    remote: Option<crate::state::RemoteAccess>,
    /// New password for remote access. Absent: unchanged.
    #[serde(default)]
    remote_password: Option<String>,
}

mod double_option {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Option::<T>::deserialize(d).map(Some)
    }
}

async fn put_settings(State(s): S, Json(p): Json<SettingsPatch>) -> Response {
    if let Some(interface) = p.interface {
        if let Some(ip) = interface {
            if !crate::net::interfaces().iter().any(|i| i.ip == ip) {
                return err(
                    StatusCode::BAD_REQUEST,
                    format!("no network card with address {ip}"),
                );
            }
        }
        if let Err(e) = s.set_interface(interface) {
            return err(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    }
    if let Some(mut mqtt) = p.mqtt {
        {
            let mut st = s.settings.lock().unwrap();
            if let Some(m) = &mut mqtt {
                if m.password.as_deref() == Some(MASK) {
                    m.password = st.mqtt.as_ref().and_then(|o| o.password.clone());
                }
            }
            st.mqtt = mqtt;
        }
        if let Err(e) = s.save_settings() {
            return err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
        }
    }
    if p.remote.is_some() || p.remote_password.is_some() {
        {
            let mut st = s.settings.lock().unwrap();
            if let Some(pw) = p.remote_password {
                st.remote_password = Some(pw).filter(|p| !p.is_empty());
            }
            if let Some(r) = p.remote {
                if r == crate::state::RemoteAccess::Password && st.remote_password.is_none() {
                    return err(StatusCode::BAD_REQUEST, "set a password first".to_string());
                }
                st.remote = r;
            }
        }
        if let Err(e) = s.save_settings() {
            return err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
        }
    }
    Json(settings_view(&s)).into_response()
}

/// Requests from other computers: allowed, asked for the password, or refused, as the settings
/// say. This PC (the desktop window, scripts on the server) is always let in.
pub async fn remote_guard(
    State(s): S,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if peer.ip().is_loopback() {
        return next.run(req).await;
    }
    let (mode, password) = {
        let st = s.settings.lock().unwrap();
        (st.remote, st.remote_password.clone())
    };
    match mode {
        crate::state::RemoteAccess::Open => next.run(req).await,
        crate::state::RemoteAccess::Off => (
            StatusCode::FORBIDDEN,
            "Helioma only accepts this PC. Allow other computers under Settings.",
        )
            .into_response(),
        crate::state::RemoteAccess::Password => {
            let given = req
                .headers()
                .get(axum::http::header::AUTHORIZATION)
                .and_then(|h| h.to_str().ok())
                .and_then(basic_password);
            match (given, password) {
                (Some(g), Some(p)) if same_secret(&g, &p) => next.run(req).await,
                _ => (
                    StatusCode::UNAUTHORIZED,
                    [(
                        axum::http::header::WWW_AUTHENTICATE,
                        "Basic realm=\"Helioma\"",
                    )],
                    "password needed",
                )
                    .into_response(),
            }
        }
    }
}

/// The password of an HTTP basic auth header (`Basic base64(user:password)`).
fn basic_password(header: &str) -> Option<String> {
    let b64 = header.strip_prefix("Basic ")?.trim();
    let raw = base64_decode(b64)?;
    let text = String::from_utf8(raw).ok()?;
    Some(
        text.split_once(':')
            .map(|x| x.1)
            .unwrap_or(&text)
            .to_string(),
    )
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::new();
    let (mut buf, mut bits) = (0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=') {
        let v = T.iter().position(|t| *t == c)? as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// Compare without stopping at the first difference.
fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

#[derive(Deserialize)]
struct PlanQuery {
    /// A space's floor plan (its id). Absent: the project's.
    #[serde(default)]
    space: Option<String>,
}

/// The floor plan picture (PNG, JPEG, SVG or WebP) of the project or a space (`?space=<id>`),
/// stored in the data folder.
async fn get_floorplan(State(s): S, Query(q): Query<PlanQuery>) -> Response {
    match s.floorplan(q.space.as_deref()) {
        Some((kind, bytes)) => (
            [
                (axum::http::header::CONTENT_TYPE, kind),
                (axum::http::header::CACHE_CONTROL, "no-cache".to_string()),
            ],
            bytes,
        )
            .into_response(),
        None => err(StatusCode::NOT_FOUND, "no floor plan".to_string()),
    }
}

async fn put_floorplan(
    State(s): S,
    Query(q): Query<PlanQuery>,
    headers: axum::http::HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let kind = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if !crate::session::PICTURE_TYPES.contains(&kind.as_str()) {
        return err(
            StatusCode::BAD_REQUEST,
            format!("{kind} is not a PNG, JPEG, SVG or WebP picture"),
        );
    }
    match s.set_floorplan(q.space.as_deref(), Some((&kind, &body))) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn session(State(s): S) -> Response {
    Json(s.session_info()).into_response()
}

/// Reading and writing files by path is for this PC only (the desktop app's File menu): another
/// computer must not pick paths on the server. Other computers download and upload instead.
fn from_this_pc(parts: &axum::http::request::Parts) -> bool {
    parts
        .extensions
        .get::<axum::extract::ConnectInfo<SocketAddr>>()
        // No address: called in-process (tests), not over the network.
        .is_none_or(|c| c.0.ip().is_loopback())
}

#[derive(Deserialize)]
struct SessionPathBody {
    #[serde(default)]
    path: Option<std::path::PathBuf>,
}

fn session_result(r: Result<crate::app::SessionInfo, String>) -> Response {
    match r {
        Ok(info) => Json(info).into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, e),
    }
}

/// File > Save (no path: the current file) and Save as (a path).
async fn save_session(
    State(s): S,
    parts: axum::http::request::Parts,
    Json(b): Json<SessionPathBody>,
) -> Response {
    if b.path.is_some() && !from_this_pc(&parts) {
        return err(
            StatusCode::FORBIDDEN,
            "Save as works on the Helioma PC only; download the session file instead",
        );
    }
    let r = tokio::task::spawn_blocking(move || s.save_session(b.path)).await;
    session_result(r.unwrap_or_else(|e| Err(e.to_string())))
}

/// File > Open and Open recent.
async fn open_session(
    State(s): S,
    parts: axum::http::request::Parts,
    Json(b): Json<SessionPathBody>,
) -> Response {
    if !from_this_pc(&parts) {
        return err(
            StatusCode::FORBIDDEN,
            "Open works on the Helioma PC only; load a session file instead",
        );
    }
    let Some(path) = b.path else {
        return err(StatusCode::BAD_REQUEST, "which file?");
    };
    let r = tokio::task::spawn_blocking(move || s.open_session(path)).await;
    session_result(r.unwrap_or_else(|e| Err(e.to_string())))
}

#[derive(Deserialize)]
struct NewSessionBody {
    /// Keep the nodes, strips, zones and floor plan.
    #[serde(default)]
    keep_map: bool,
}

/// File > New session.
async fn new_session(State(s): S, Json(b): Json<NewSessionBody>) -> Response {
    let r = tokio::task::spawn_blocking(move || s.new_session(b.keep_map)).await;
    session_result(r.unwrap_or_else(|e| Err(e.to_string())))
}

/// A session file uploaded from a browser (the body is the file).
async fn load_session(State(s): S, body: String) -> Response {
    let r = tokio::task::spawn_blocking(move || s.load_session(&body, None)).await;
    session_result(r.unwrap_or_else(|e| Err(e.to_string())))
}

/// The session as a file to download.
async fn session_file(State(s): S) -> Response {
    let name = s.session_info().name;
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || " -_.".contains(c) {
                c
            } else {
                '-'
            }
        })
        .collect();
    let text = match serde_json::to_string_pretty(&s.session_file()) {
        Ok(t) => t,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json".to_string(),
            ),
            (
                axum::http::header::CONTENT_DISPOSITION,
                format!(
                    "attachment; filename=\"{safe}.{}\"",
                    crate::session::EXTENSION
                ),
            ),
        ],
        text,
    )
        .into_response()
}

async fn forget_session(State(s): S, Json(b): Json<SessionPathBody>) -> Response {
    let Some(path) = b.path else {
        return err(StatusCode::BAD_REQUEST, "which file?");
    };
    session_result(s.forget_recent(&path))
}

/// Copies of the project made before each Save, newest first.
async fn list_backups(State(s): S) -> Response {
    let dir = s.data_dir.join("backups");
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .map(|r| {
            r.filter_map(|e| e.ok()?.file_name().into_string().ok())
                .filter(|n| n.starts_with("project-") && n.ends_with(".json"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names.reverse();
    Json(names).into_response()
}

async fn get_backup(State(s): S, Path(name): Path<String>) -> Response {
    let ok = name.starts_with("project-")
        && name.ends_with(".json")
        && !name.contains(['/', '\\'])
        && !name.contains("..");
    if !ok {
        return err(StatusCode::BAD_REQUEST, "not a backup name".to_string());
    }
    match std::fs::read_to_string(s.data_dir.join("backups").join(&name)) {
        Ok(text) => match serde_json::from_str::<crate::model::Project>(&text) {
            Ok(mut p) => {
                crate::signals::migrate_project(&mut p);
                Json(p).into_response()
            }
            Err(e) => err(StatusCode::UNPROCESSABLE_ENTITY, e.to_string()),
        },
        Err(e) => err(StatusCode::NOT_FOUND, e.to_string()),
    }
}

/// Send ArtPoll now, starting the list afresh.
async fn discovery_scan(State(s): S) -> Response {
    s.discovery.lock().unwrap().clear();
    s.poll_now.notify_one();
    StatusCode::NO_CONTENT.into_response()
}

async fn discovery(State(s): S) -> Response {
    let project = s.project.borrow().clone();
    let list = s.discovery.lock().unwrap().list(&project, Instant::now());
    Json(list).into_response()
}

#[derive(Deserialize)]
struct SaveQuery {
    /// false: live-edit change, shown on the lights but not written to disk.
    #[serde(default = "yes")]
    save: bool,
    /// false: scenes and modes saving on their own; the old file is backed up at most every 30
    /// minutes instead of on every save.
    #[serde(default = "yes")]
    backup: bool,
}

fn yes() -> bool {
    true
}

#[derive(Serialize)]
struct ProjectStatus {
    /// The lights show changes that are not saved yet (live edit).
    unsaved: bool,
    warnings: Vec<String>,
}

fn status(s: &Shared) -> ProjectStatus {
    let live = s.project.borrow().clone();
    let saved = s.saved.lock().unwrap().clone();
    ProjectStatus {
        unsaved: !Arc::ptr_eq(&live, &saved),
        warnings: OutputFrame::new(&live).warnings,
    }
}

async fn put_project(State(s): S, Query(q): Query<SaveQuery>, Json(p): Json<Project>) -> Response {
    match s.apply_project_with(p, q.save, q.backup) {
        Ok(()) => Json(status(&s)).into_response(),
        Err(ProjectError::Invalid(errors)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": errors.join("; "), "errors": errors })),
        )
            .into_response(),
        Err(ProjectError::Save(e)) => {
            err(StatusCode::INTERNAL_SERVER_ERROR, format!("not saved: {e}"))
        }
    }
}

/// `?scene=` and `&space=`: draw this scene for the canvas instead of what the strips show.
#[derive(Deserialize)]
struct DraftQuery {
    scene: Option<String>,
    space: Option<String>,
}

/// What the lights show now, per fixture (see `Preview::encode`), for the map; or what they
/// would show with the scene open in Scenes, which stays off the strips.
async fn preview(State(s): S, Query(q): Query<DraftQuery>) -> Response {
    let body = match q.scene {
        Some(scene_id) => {
            let of = crate::draft::DraftOf {
                scene_id,
                space: q.space,
            };
            let drawn =
                tokio::task::spawn_blocking(move || s.draft.lock().unwrap().pixels(&s, &of)).await;
            match drawn {
                Ok(b) => b,
                Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e),
            }
        }
        None => s.preview.lock().unwrap().encode(),
    };
    (
        [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
        body,
    )
        .into_response()
}

#[derive(Deserialize)]
struct ContentRequest {
    /// Ignored (older UIs sent their draft).
    #[serde(default)]
    #[allow(dead_code)]
    scene: Option<serde_json::Value>,
    /// Draw the scene open in Scenes, which is not on the strips.
    #[serde(default)]
    draft: Option<crate::draft::DraftOf>,
    #[serde(default = "default_cols")]
    cols: u32,
}

fn default_cols() -> u32 {
    160
}

/// An image of the stage content, drawn under the LEDs on the map: the very scene the frame loop
/// renders (signal links applied), so the canvas never differs from the strips. With `draft`,
/// the scene open in Scenes, drawn the same way.
async fn content(State(s): S, Json(req): Json<ContentRequest>) -> Response {
    let (scene, own) = match &req.draft {
        Some(of) => {
            let l = s.draft.lock().unwrap().scenes(&s, of);
            (l.house, l.boxes)
        }
        None => (
            crate::sim::content_scene(&s),
            crate::sim::content_spaces(&s),
        ),
    };
    let (stage, spaces) = {
        let p = s.project.borrow();
        let spaces: Vec<([f32; 4], Option<std::sync::Arc<crate::render::Scene>>)> = p
            .spaces
            .iter()
            .map(|sp| {
                let b = [sp.x, sp.y, sp.w, sp.h];
                (
                    b,
                    own.iter()
                        .find(|(ob, _)| *ob == b)
                        .map(|(_, sc)| sc.clone()),
                )
            })
            .collect();
        ((p.stage.width, p.stage.height), spaces)
    };
    let t = s.started.elapsed().as_secs_f64();
    let body = tokio::task::spawn_blocking(move || {
        crate::render::content_image_spaces(&scene, &spaces, stage, req.cols, t)
    })
    .await
    .unwrap_or_default();
    (
        [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
        body,
    )
        .into_response()
}

#[derive(Serialize)]
struct SignalsView {
    signals: crate::signals::Signals,
    /// The values the lights use: eased, plus `name~ms` copies for links with their own smoothing.
    smooth: crate::signals::Signals,
    inputs: crate::weather::InputsStatus,
    now: i64,
}

async fn signals(State(s): S) -> Response {
    Json(SignalsView {
        signals: s.signals.borrow().clone(),
        smooth: s.smooth.lock().unwrap().clone(),
        inputs: s.inputs.lock().unwrap().clone(),
        now: chrono::Utc::now().timestamp(),
    })
    .into_response()
}

#[derive(Deserialize)]
struct SignalPush {
    value: f64,
    unit: Option<String>,
}

/// Push a sensor value over HTTP (from a script or a Home Assistant automation).
async fn put_signal(State(s): S, Path(name): Path<String>, Json(p): Json<SignalPush>) -> Response {
    let ok_name = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !ok_name || name.starts_with("weather.") || name.starts_with("sun.") {
        return err(
            StatusCode::BAD_REQUEST,
            "use a name like sensor.living_lux (letters, digits, . _ -; not weather.* or sun.*)",
        );
    }
    if !p.value.is_finite() {
        return err(StatusCode::BAD_REQUEST, "value must be a number");
    }
    crate::weather::set_signal(&s, &name, p.value, "http", p.unit.as_deref());
    StatusCode::NO_CONTENT.into_response()
}

async fn schedule(State(s): S) -> Response {
    Json(s.schedule.lock().unwrap().clone()).into_response()
}

/// The day simulator: what the lights would do at another time (null when not simulating).
async fn get_simulate(State(s): S) -> Response {
    Json(crate::sim::view_now(&s).map(|v| v.0)).into_response()
}

/// Start or change a simulation; sending it again keeps it alive (it ends 10 minutes after the
/// last call). The real lights are not touched.
async fn put_simulate(State(s): S, Json(req): Json<crate::sim::SimRequest>) -> Response {
    match crate::sim::set(&s, req) {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, e),
    }
}

async fn delete_simulate(State(s): S) -> Response {
    crate::sim::stop(&s);
    StatusCode::NO_CONTENT.into_response()
}

#[derive(Deserialize)]
struct TimelineQuery {
    /// "2026-06-21"; default: today at the site.
    date: Option<String>,
    /// Mode to show; default: the simulated mode, else the one the lights run.
    mode: Option<String>,
}

/// Each zone's colour through one day, for the simulator's day at a glance.
async fn simulate_glance(State(s): S, Json(req): Json<crate::sim::GlanceRequest>) -> Response {
    let Ok(date) = chrono::NaiveDate::parse_from_str(&req.date, "%Y-%m-%d") else {
        return err(
            StatusCode::BAD_REQUEST,
            format!("'{}' is not a date", req.date),
        );
    };
    let project = s.project.borrow().clone();
    let light = crate::sim::light_now(&s, &project);
    let real = s.signals.borrow().clone();
    let g = tokio::task::spawn_blocking(move || match crate::schedule::site_tz(&project) {
        Some(tz) => crate::sim::glance(&project, &light, &real, &req, date, &tz),
        None => crate::sim::glance(&project, &light, &real, &req, date, &chrono::Local),
    })
    .await;
    match g {
        Ok(g) => Json(g).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// Sun times and slot bands of one day, for the simulator's scrubber.
async fn simulate_timeline(
    State(s): S,
    axum::extract::Query(q): axum::extract::Query<TimelineQuery>,
) -> Response {
    let project = s.project.borrow().clone();
    let tz = crate::schedule::site_tz(&project);
    let date = match q.date.as_deref() {
        Some(d) => match chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d") {
            Ok(d) => d,
            Err(_) => return err(StatusCode::BAD_REQUEST, format!("'{d}' is not a date")),
        },
        None => match tz {
            Some(tz) => chrono::Utc::now().with_timezone(&tz).date_naive(),
            None => chrono::Local::now().date_naive(),
        },
    };
    let mode = q.mode.or_else(|| {
        let sim_mode = s
            .sim
            .lock()
            .unwrap()
            .as_ref()
            .map(|x| x.request.mode.clone());
        match sim_mode {
            Some(Some(m)) => m,
            _ => s.light.borrow().mode.clone(),
        }
    });
    let t = match tz {
        Some(tz) => crate::sim::timeline(&project, mode.as_deref(), date, &tz),
        None => crate::sim::timeline(&project, mode.as_deref(), date, &chrono::Local),
    };
    Json(t).into_response()
}

async fn project_status(State(s): S) -> Response {
    Json(status(&s)).into_response()
}

async fn saved_project(State(s): S) -> Response {
    let p = s.saved.lock().unwrap().clone();
    Json(&*p).into_response()
}

async fn revert_project(State(s): S) -> Response {
    s.revert_project();
    let p = s.project.borrow().clone();
    Json(&*p).into_response()
}

#[derive(Serialize)]
struct Check {
    errors: Vec<String>,
    warnings: Vec<String>,
}

/// Check a draft without applying it.
async fn check_project(Json(p): Json<Project>) -> Response {
    Json(Check {
        errors: p.validate().err().unwrap_or_default(),
        warnings: OutputFrame::new(&p).warnings,
    })
    .into_response()
}

#[derive(Deserialize)]
struct Identify {
    /// Fixture id to light, or null to stop.
    #[serde(default)]
    fixture: Option<String>,
    /// Or: several fixtures.
    #[serde(default)]
    fixtures: Vec<String>,
    /// Or: light every fixture on this node.
    #[serde(default)]
    node: Option<String>,
    /// With `node`: light only this output (1 to 8), every pixel it carries, wired or not.
    #[serde(default)]
    output: Option<u16>,
    /// Or: the LEDs under a line on the map.
    #[serde(default)]
    line: Option<crate::output::TestLine>,
    #[serde(default = "identify_seconds")]
    seconds: f32,
}

fn identify_seconds() -> f32 {
    10.0
}

async fn identify(State(s): S, Json(i): Json<Identify>) -> Response {
    let until = Instant::now() + Duration::from_secs_f32(i.seconds.clamp(0.0, 600.0));
    let mut fixtures = i.fixtures;
    fixtures.extend(i.fixture);
    let target = match (fixtures.is_empty(), i.node, i.output) {
        (false, _, _) => Some(IdentifyTarget::Fixtures(fixtures)),
        (true, Some(node), Some(output)) => Some(IdentifyTarget::Output { node, output }),
        (true, Some(n), None) => Some(IdentifyTarget::Node(n)),
        (true, None, _) => i.line.map(IdentifyTarget::Line),
    };
    s.identify.send_replace(target.map(|t| (t, until)));
    StatusCode::NO_CONTENT.into_response()
}

/// Send an ArtAddress to a node: its IP's port from the project, else 6454.
fn send_address(s: &Shared, ip: Ipv4Addr, packet: &[u8]) -> Response {
    let port = s
        .project
        .borrow()
        .nodes
        .iter()
        .find(|n| n.ip == IpAddr::V4(ip))
        .map(|n| n.port)
        .unwrap_or(helioma_artnet::ARTNET_PORT);
    let socket = s.net.borrow().socket.clone();
    match socket.try_send_to(packet, SocketAddr::new(ip.into(), port)) {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => err(
            StatusCode::BAD_GATEWAY,
            format!("could not send to {ip}: {e}"),
        ),
    }
}

#[derive(Deserialize)]
struct Locate {
    on: bool,
}

/// Flash the node's own status LED (ArtAddress locate), or set it back to normal.
async fn node_locate(State(s): S, Path(ip): Path<Ipv4Addr>, Json(l): Json<Locate>) -> Response {
    let cmd = if l.on {
        artnet::AC_LED_LOCATE
    } else {
        artnet::AC_LED_NORMAL
    };
    send_address(&s, ip, &artnet::art_address("", "", cmd))
}

#[derive(Deserialize)]
struct Rename {
    short_name: String,
    #[serde(default)]
    long_name: String,
}

/// Rename the node itself (ArtAddress). Universes and other settings are never changed.
async fn node_rename(State(s): S, Path(ip): Path<Ipv4Addr>, Json(r): Json<Rename>) -> Response {
    let short = r.short_name.trim();
    if short.is_empty() || short.len() > 17 || r.long_name.len() > 63 {
        return err(
            StatusCode::BAD_REQUEST,
            "short name must be 1 to 17 characters, long name up to 63",
        );
    }
    send_address(
        &s,
        ip,
        &artnet::art_address(short, r.long_name.trim(), artnet::AC_NONE),
    )
}

/// Only nodes in the project: Helioma does not make web requests to other addresses.
fn project_node(s: &Shared, ip: Ipv4Addr) -> Result<crate::model::Node, Box<Response>> {
    let project = s.project.borrow();
    let node = project.nodes.iter().find(|n| n.ip == IpAddr::V4(ip));
    node.cloned().ok_or_else(|| {
        Box::new(err(
            StatusCode::NOT_FOUND,
            format!("no node at {ip} in the project"),
        ))
    })
}

/// The node's own LED refresh speed, read from the node.
async fn node_speed(State(s): S, Path(ip): Path<Ipv4Addr>) -> Response {
    let node = match project_node(&s, ip) {
        Ok(n) => n,
        Err(r) => return *r,
    };
    match crate::node_web::speed(&node).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(StatusCode::BAD_GATEWAY, e),
    }
}

#[derive(Deserialize)]
struct SetNodeSpeed {
    hz: u16,
}

/// Change the node's own LED refresh speed. It is stored on the node, not in the project.
async fn put_node_speed(
    State(s): S,
    Path(ip): Path<Ipv4Addr>,
    Json(b): Json<SetNodeSpeed>,
) -> Response {
    if !crate::node_web::SPEED_RANGE.contains(&b.hz) {
        return err(StatusCode::BAD_REQUEST, "update speed must be 1 to 250 Hz");
    }
    let node = match project_node(&s, ip) {
        Ok(n) => n,
        Err(r) => return *r,
    };
    match crate::node_web::set_speed(&node, b.hz).await {
        Ok(v) => {
            tracing::info!("node {ip}: update speed set to {} Hz", v.hz);
            Json(v).into_response()
        }
        Err(e) => err(StatusCode::BAD_GATEWAY, e),
    }
}

#[cfg(test)]
mod auth_tests {
    #[test]
    fn basic_auth_password() {
        // "helioma:secret"
        assert_eq!(
            super::basic_password("Basic aGVsaW9tYTpzZWNyZXQ=").as_deref(),
            Some("secret")
        );
        assert!(super::same_secret("abc", "abc") && !super::same_secret("abc", "abd"));
    }
}
