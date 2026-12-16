use helioma_engine::{api, app, state};
use std::path::PathBuf;

const USAGE: &str = "usage: helioma-engine [PROJECT.json] [--data-dir DIR] [--http ADDR:PORT] [--ui DIR] [--log-dir DIR]

  PROJECT.json   project to load; remembered for the next start
  --data-dir     where state.json and settings.json live (default: %APPDATA%\\Helioma)
  --http         address of the HTTP API (default: 0.0.0.0:8080)
  --ui           built UI to serve on the same address (default: `ui` next to the exe, or ui/dist in a checkout)
  --log-dir      write the log to a file per day in DIR, newest 14 days kept (default: stdout)";

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut project_path = None;
    let mut data_dir = state::default_data_dir();
    let mut http = "0.0.0.0:8080".to_string();
    // Installed: `ui` next to the exe. From a source checkout (target/debug): the built ui/dist.
    let mut ui_dir = std::env::current_exe().ok().and_then(|e| {
        let dir = e.parent()?.to_path_buf();
        [dir.join("ui"), dir.join("../../ui/dist")]
            .into_iter()
            .find(|d| d.join("index.html").is_file())
    });
    let mut log_dir: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--data-dir" => {
                data_dir = PathBuf::from(args.next().ok_or_else(|| anyhow::anyhow!(USAGE))?)
            }
            "--http" => http = args.next().ok_or_else(|| anyhow::anyhow!(USAGE))?,
            "--ui" => {
                ui_dir = Some(PathBuf::from(
                    args.next().ok_or_else(|| anyhow::anyhow!(USAGE))?,
                ))
            }
            "--log-dir" => {
                log_dir = Some(PathBuf::from(
                    args.next().ok_or_else(|| anyhow::anyhow!(USAGE))?,
                ))
            }
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(());
            }
            _ if a.starts_with("--") => anyhow::bail!("unknown option {a}\n{USAGE}"),
            _ => project_path = Some(PathBuf::from(a)),
        }
    }
    init_log(log_dir.as_deref());
    tracing::info!(
        "Helioma engine {} starting; data folder {}",
        env!("CARGO_PKG_VERSION"),
        data_dir.display()
    );

    let shared = app::Shared::load(app::Options {
        data_dir,
        project_path,
        artnet_port: helioma_artnet::ARTNET_PORT,
    })?;

    let listener = tokio::net::TcpListener::bind(&http).await?;
    tracing::info!("API on http://{http}");
    let mut router = api::router(shared.clone());
    // The desktop app's window (and any browser on the network) loads the UI from here.
    if let Some(dir) = ui_dir.filter(|d| d.join("index.html").is_file()) {
        tracing::info!("serving the UI from {}", dir.display());
        let index = dir.join("index.html");
        router = router.fallback_service(
            tower_http::services::ServeDir::new(&dir)
                .fallback(tower_http::services::ServeFile::new(index)),
        );
    }
    let router = router.layer(axum::middleware::from_fn_with_state(
        shared.clone(),
        api::remote_guard,
    ));
    tokio::spawn(async move {
        let service = router.into_make_service_with_connect_info::<std::net::SocketAddr>();
        if let Err(e) = axum::serve(listener, service).await {
            tracing::error!("API stopped: {e}");
        }
    });
    tokio::spawn(app::run_discovery(shared.clone()));
    tokio::spawn(app::run_scheduler(shared.clone()));
    tokio::spawn(helioma_engine::sim::run_simulation(shared.clone()));
    tokio::spawn(helioma_engine::weather::run_weather(shared.clone()));
    tokio::spawn(helioma_engine::weather::run_sun(shared.clone()));
    tokio::spawn(helioma_engine::mqtt::run_mqtt(shared.clone()));
    tokio::spawn(helioma_engine::update::run_update_checks(shared.clone()));
    app::run_output(shared).await;
    Ok(())
}

/// Log to a file per day in `dir` (the desktop app), or to stdout (a terminal or `dev.cmd`).
/// Panics are logged too, so a crash's cause is in the day file.
fn init_log(dir: Option<&std::path::Path>) {
    use std::io::IsTerminal;
    let file = dir.and_then(|d| match helioma_engine::logfile::DailyLog::open(d) {
        Ok(log) => Some(log),
        Err(e) => {
            eprintln!(
                "can't write the log in {}: {e}; logging to stdout",
                d.display()
            );
            None
        }
    });
    match file {
        Some(log) => tracing_subscriber::fmt()
            .with_ansi(false)
            .with_writer(log)
            .init(),
        // No colour codes when stdout goes to a file (dev.ps1).
        None => tracing_subscriber::fmt()
            .with_ansi(std::io::stdout().is_terminal())
            .init(),
    }
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!("panic: {info}");
        default_hook(info);
    }));
}
