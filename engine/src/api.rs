//! HTTP API for the UI. The engine is the single source of truth; every change is saved at once.

use crate::app::{ProjectError, Shared};
use crate::model::Project;
use crate::output::OutputFrame;
use crate::state::LightStatePatch;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::net::Ipv4Addr;
use std::sync::Arc;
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
        .route("/api/state", get(get_state).put(put_state))
        .route("/api/interfaces", get(interfaces))
        .route("/api/settings", get(get_settings).put(put_settings))
        .route("/api/discovery", get(discovery))
        .with_state(shared)
}

fn err(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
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
    s.light.send_modify(|l| patch.apply(l));
    if let Err(e) = s.save_light() {
        tracing::error!("saving state: {e}");
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("state changed but not saved: {e}"),
        );
    }
    Json(s.light.borrow().clone()).into_response()
}

async fn interfaces() -> Response {
    Json(crate::net::interfaces()).into_response()
}

async fn get_settings(State(s): S) -> Response {
    Json(s.settings.lock().unwrap().clone()).into_response()
}

#[derive(Deserialize)]
struct SettingsPatch {
    /// Present and null: all cards. Absent: unchanged.
    #[serde(default, with = "double_option")]
    interface: Option<Option<Ipv4Addr>>,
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
    Json(s.settings.lock().unwrap().clone()).into_response()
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
    match s.apply_project(p, q.save) {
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
    fixture: Option<String>,
    #[serde(default = "identify_seconds")]
    seconds: f32,
}

fn identify_seconds() -> f32 {
    10.0
}

async fn identify(State(s): S, Json(i): Json<Identify>) -> Response {
    let until = Instant::now() + std::time::Duration::from_secs_f32(i.seconds.clamp(0.0, 600.0));
    s.identify.send_replace(i.fixture.map(|f| (f, until)));
    StatusCode::NO_CONTENT.into_response()
}
