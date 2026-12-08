mod model;
mod output;
mod render;

use axum::{routing::get, Json, Router};
use model::{Project, PIXELS_PER_UNIVERSE};
use render::{Generator, RainbowWave};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();

    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "examples/demo-project.json".into());
    let project: Project = serde_json::from_str(&std::fs::read_to_string(&path)?)?;
    tracing::info!(
        "loaded '{}' with {} fixtures on {} nodes",
        project.name,
        project.fixtures.len(),
        project.nodes.len()
    );
    let project = Arc::new(project);

    // HTTP API (the browser UI will be served from here too).
    let api_project = project.clone();
    let app = Router::new()
        .route("/api/health", get(|| async { "ok" }))
        .route(
            "/api/project",
            get(move || {
                let p = api_project.clone();
                async move { Json((*p).clone()) }
            }),
        );
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
    tracing::info!("API on http://localhost:8080");
    tokio::spawn(async move { axum::serve(listener, app).await });

    run_output(project).await
}

/// Frame loop: sample the generator at every pixel, pack universes, send Art-Net.
async fn run_output(project: Arc<Project>) -> anyhow::Result<()> {
    let mut sender = output::ArtNetSender::bind().await?;
    let generator = RainbowWave { speed: 0.1, scale: 1.0 };
    let nodes: HashMap<_, _> = project.nodes.iter().map(|n| (n.id.clone(), n)).collect();
    let positions: Vec<_> = project.fixtures.iter().map(|f| f.pixel_positions()).collect();

    let start = Instant::now();
    let mut ticker = tokio::time::interval(Duration::from_secs_f64(1.0 / project.fps as f64));
    loop {
        ticker.tick().await;
        let t = start.elapsed().as_secs_f32();
        // (node ip, universe) -> 512-byte buffer
        let mut buffers: HashMap<(IpAddr, u16), Vec<u8>> = HashMap::new();
        for (fixture, pos) in project.fixtures.iter().zip(&positions) {
            let Some(node) = nodes.get(&fixture.patch.node) else { continue };
            let output = fixture.patch.output.saturating_sub(1);
            for (i, p) in pos.iter().enumerate() {
                let pixel = fixture.patch.start_pixel + i as u32;
                let uni_in_output = (pixel / PIXELS_PER_UNIVERSE) as u16;
                if uni_in_output >= node.universes_per_output {
                    break; // past what this output carries
                }
                let universe =
                    node.first_universe + output * node.universes_per_output + uni_in_output;
                let ch = ((pixel % PIXELS_PER_UNIVERSE) * 3) as usize;
                let rgb = generator.sample(p[0] / project.stage.width, p[1] / project.stage.height, t);
                let buf = buffers.entry((node.ip, universe)).or_insert_with(|| vec![0; 512]);
                buf[ch..ch + 3].copy_from_slice(&rgb);
            }
        }
        let mut frames: HashMap<IpAddr, Vec<(u16, Vec<u8>)>> = HashMap::new();
        for ((ip, u), data) in buffers {
            frames.entry(ip).or_default().push((u, data));
        }
        if let Err(e) = sender.send_frame(&frames).await {
            tracing::warn!("send failed: {e}");
        }
    }
}
