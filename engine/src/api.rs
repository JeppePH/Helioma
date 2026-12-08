//! HTTP API for the UI. The engine is the single source of truth; every change is saved at once.

use crate::app::Shared;
use crate::model::Node;
use crate::state::LightStatePatch;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::Deserialize;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Instant;

type S = State<Arc<Shared>>;

pub fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/project", get(project))
        .route("/api/state", get(get_state).put(put_state))
        .route("/api/interfaces", get(interfaces))
        .route("/api/settings", get(get_settings).put(put_settings))
        .route("/api/discovery", get(discovery))
        .route("/api/nodes", axum::routing::post(add_node))
        .route("/api/nodes/{id}", patch(update_node))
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
struct NewNode {
    name: String,
    ip: IpAddr,
    #[serde(default = "one")]
    universes_per_output: u16,
    #[serde(default)]
    first_universe: u16,
    #[serde(default)]
    sync: bool,
}

fn one() -> u16 {
    1
}

async fn add_node(State(s): S, Json(n): Json<NewNode>) -> Response {
    if !(1..=4).contains(&n.universes_per_output) {
        return err(
            StatusCode::BAD_REQUEST,
            "universes per output must be 1 to 4",
        );
    }
    let mut result = Ok(String::new());
    s.project.send_if_modified(|p| {
        if p.nodes.iter().any(|x| x.ip == n.ip) {
            result = Err(format!("a node with IP {} is already in the project", n.ip));
            return false;
        }
        let id = (1..)
            .map(|i| format!("node{i}"))
            .find(|id| !p.nodes.iter().any(|x| &x.id == id))
            .unwrap();
        Arc::make_mut(p).nodes.push(Node {
            id: id.clone(),
            name: n.name.clone(),
            ip: n.ip,
            universes_per_output: n.universes_per_output,
            first_universe: n.first_universe,
            sync: n.sync,
            port: helioma_artnet::ARTNET_PORT,
        });
        result = Ok(id);
        true
    });
    match result {
        Ok(_) => saved_project(&s),
        Err(e) => err(StatusCode::CONFLICT, e),
    }
}

#[derive(Deserialize)]
struct NodePatch {
    name: Option<String>,
    sync: Option<bool>,
    universes_per_output: Option<u16>,
    first_universe: Option<u16>,
}

async fn update_node(State(s): S, Path(id): Path<String>, Json(u): Json<NodePatch>) -> Response {
    if let Some(upo) = u.universes_per_output {
        if !(1..=4).contains(&upo) {
            return err(
                StatusCode::BAD_REQUEST,
                "universes per output must be 1 to 4",
            );
        }
    }
    let found = s.project.send_if_modified(|p| {
        let Some(i) = p.nodes.iter().position(|n| n.id == id) else {
            return false;
        };
        let n = &mut Arc::make_mut(p).nodes[i];
        if let Some(v) = u.name {
            n.name = v;
        }
        if let Some(v) = u.sync {
            n.sync = v;
        }
        if let Some(v) = u.universes_per_output {
            n.universes_per_output = v;
        }
        if let Some(v) = u.first_universe {
            n.first_universe = v;
        }
        true
    });
    if !found {
        return err(StatusCode::NOT_FOUND, format!("no node '{id}'"));
    }
    saved_project(&s)
}

fn saved_project(s: &Shared) -> Response {
    if let Err(e) = s.save_project() {
        tracing::error!("saving project: {e}");
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("changed but not saved: {e}"),
        );
    }
    let p = s.project.borrow().clone();
    Json(&*p).into_response()
}
