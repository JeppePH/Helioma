//! HTTP API for the clips on this PC (see [`crate::clips`]).
//!
//! Adding one: `POST /api/media` with its name, shape and frame rate, then its frames in as many
//! requests as it takes (`/api/media/{id}/frames?at=<first frame>`), then `/api/media/{id}/done`.

use crate::app::Shared;
use crate::clips::{self, NewClip};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use std::sync::Arc;

pub fn router() -> Router<Arc<Shared>> {
    Router::new()
        .route("/api/media", get(list).post(begin))
        .route("/api/media/{id}", put(rename).delete(remove))
        .route("/api/media/{id}/frames", post(frames))
        .route("/api/media/{id}/done", post(done))
        .route("/api/media/{id}/poster", get(poster))
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
}

fn err(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

/// Run work that reads or writes files away from the threads that answer requests.
async fn on_disk<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .unwrap_or_else(|e| Err(e.to_string()))
}

fn answer<T: serde::Serialize>(r: Result<T, String>) -> Response {
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, e),
    }
}

async fn list(State(s): State<Arc<Shared>>) -> Response {
    Json(clips::list(&s.data_dir)).into_response()
}

async fn begin(State(s): State<Arc<Shared>>, Json(new): Json<NewClip>) -> Response {
    let dir = s.data_dir.clone();
    answer(
        on_disk(move || clips::begin(&dir, new))
            .await
            .map(|id| serde_json::json!({ "id": id })),
    )
}

#[derive(Deserialize)]
struct At {
    at: usize,
}

async fn frames(Path(id): Path<String>, Query(q): Query<At>, body: axum::body::Bytes) -> Response {
    answer(
        on_disk(move || clips::add_frames(&id, q.at, &body))
            .await
            .map(|n| serde_json::json!({ "frames": n })),
    )
}

async fn done(Path(id): Path<String>) -> Response {
    answer(on_disk(move || clips::finish(&id)).await)
}

#[derive(Deserialize)]
struct Name {
    name: String,
}

async fn rename(Path(id): Path<String>, Json(n): Json<Name>) -> Response {
    answer(on_disk(move || clips::rename(&id, &n.name)).await)
}

async fn remove(Path(id): Path<String>) -> Response {
    match on_disk(move || clips::remove(&id)).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, e),
    }
}

/// A frame from the middle of the clip as a JPEG, for the pictures in the clip list.
async fn poster(Path(id): Path<String>) -> Response {
    let Some(clip) = clips::get(&id) else {
        return err(StatusCode::NOT_FOUND, "no such clip");
    };
    match on_disk(move || clip.jpeg(clip.frames / 2).map_err(|e| e.to_string())).await {
        Ok(jpeg) => (
            [
                (header::CONTENT_TYPE, "image/jpeg"),
                // A clip never changes; another one gets another id.
                (
                    header::CACHE_CONTROL,
                    "private, max-age=31536000, immutable",
                ),
            ],
            jpeg,
        )
            .into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
