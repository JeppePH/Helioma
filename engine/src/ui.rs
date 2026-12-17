//! Serving the built UI (`ui/dist`, or `ui` next to the installed exe) to the desktop window and
//! any browser on the network.
//!
//! The page itself (`index.html`, and the app routes that fall back to it) is sent with
//! `Cache-Control: no-cache`, so the window asks every time and picks up a new version right after
//! an update. Without it the WebView kept an old `index.html` from its cache and showed the old
//! screens on top of a new engine. The files under `/assets/` carry a hash of their content in
//! their name, so they never change and may be kept for good.
use axum::{
    extract::Request,
    http::{header, HeaderValue},
    middleware::Next,
    response::Response,
    Router,
};
use std::path::Path;

/// `Cache-Control` for a path of the UI.
pub fn cache_control(path: &str) -> &'static str {
    if path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

async fn set_cache_control(req: Request, next: Next) -> Response {
    let value = cache_control(req.uri().path());
    let mut res = next.run(req).await;
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    res
}

/// The UI in `dir`, with unknown paths answered by `index.html` (the app's own routes).
pub fn router(dir: &Path) -> Router {
    let index = dir.join("index.html");
    Router::new()
        .fallback_service(
            tower_http::services::ServeDir::new(dir)
                .fallback(tower_http::services::ServeFile::new(index)),
        )
        .layer(axum::middleware::from_fn(set_cache_control))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tower::ServiceExt;

    #[test]
    fn page_is_always_checked_and_hashed_assets_are_kept() {
        assert_eq!(cache_control("/"), "no-cache");
        assert_eq!(cache_control("/index.html"), "no-cache");
        assert_eq!(cache_control("/live"), "no-cache");
        assert_eq!(
            cache_control("/assets/index-DUUag6De.js"),
            "public, max-age=31536000, immutable"
        );
    }

    #[tokio::test]
    async fn served_page_says_no_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<html></html>").unwrap();
        std::fs::write(dir.join("assets/app-abc.js"), "1").unwrap();
        let get = |uri: &str| {
            Request::builder()
                .uri(uri)
                .body(axum::body::Body::empty())
                .unwrap()
        };
        for (uri, want) in [
            ("/", "no-cache"),
            ("/some/route", "no-cache"),
            ("/assets/app-abc.js", "public, max-age=31536000, immutable"),
        ] {
            let res = router(&dir).oneshot(get(uri)).await.unwrap();
            assert_eq!(res.status(), 200, "{uri}");
            assert_eq!(res.headers()[header::CACHE_CONTROL], want, "{uri}");
        }
    }
}
