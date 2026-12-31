//! Helioma desktop app.
//!
//! The engine is a separate process (decision 0001): it renders and sends Art-Net 24/7 whether or
//! not a window is open. This app is the face of it:
//! - a window that shows the UI, served by the engine on http://127.0.0.1:8080;
//! - a tray icon (closing the window only hides it) with the engine's state;
//! - a watchdog that starts the engine if it is not running and restarts it if it stops answering;
//! - start at login (off by default, a tray option) so lights come back after a reboot;
//! - native Open and Save dialogs for the UI's File menu (the engine reads and writes the file).
//!
//! Options: `--hidden` starts in the tray (used at login); `--dev` shows the Vite dev server on
//! :5173 and leaves the engine to dev.ps1; `--url URL` shows another address.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

const ENGINE_URL: &str = "http://127.0.0.1:8080";
const DEV_URL: &str = "http://localhost:5173";
/// How often the watchdog asks the engine for its health.
const CHECK_EVERY: Duration = Duration::from_secs(3);
/// Failed checks in a row before the engine is (re)started: about 9 s.
const FAILS_BEFORE_RESTART: u32 = 3;
/// Time a freshly started engine gets before the watchdog judges it.
const START_GRACE: Duration = Duration::from_secs(15);

struct Opts {
    hidden: bool,
    dev: bool,
    url: String,
}

fn parse_args() -> Opts {
    let mut o = Opts {
        hidden: false,
        dev: false,
        url: ENGINE_URL.into(),
    };
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--hidden" => o.hidden = true,
            "--dev" => {
                o.dev = true;
                o.url = DEV_URL.into();
            }
            "--url" => {
                if let Some(u) = args.next() {
                    o.url = u;
                }
            }
            _ => {}
        }
    }
    o
}

/// The engine process this app started, and what the tray shows.
struct Engine {
    child: Mutex<Option<Child>>,
    /// Start and watch the engine (off with --dev: dev.ps1 does that).
    supervise: bool,
    exe: Option<PathBuf>,
    ui_dir: Option<PathBuf>,
    log_dir: PathBuf,
    restarts: Mutex<u32>,
    started_at: Mutex<Option<Instant>>,
    quitting: AtomicBool,
}

impl Engine {
    /// `after_failure`: the last one crashed or stopped answering, which the new one reports.
    fn spawn(&self, after_failure: bool) -> Result<(), String> {
        let exe = self
            .exe
            .as_ref()
            .ok_or("the engine (helioma-engine.exe) was not found next to the app")?;
        std::fs::create_dir_all(&self.log_dir).map_err(|e| e.to_string())?;
        // The engine writes its own log, a file per day (`engine-YYYY-MM-DD.log`, 14 days kept).
        // Its console output only holds what comes before that starts, or a crash; keep the
        // previous run's too, for when something went wrong.
        let console = self.log_dir.join("engine.console.log");
        let _ = std::fs::rename(&console, self.log_dir.join("engine.console.previous.log"));
        let out = std::fs::File::create(&console).map_err(|e| e.to_string())?;
        let err = out.try_clone().map_err(|e| e.to_string())?;
        let mut cmd = Command::new(exe);
        cmd.arg("--log-dir").arg(&self.log_dir);
        if let Some(ui) = &self.ui_dir {
            cmd.arg("--ui").arg(ui);
        }
        if after_failure {
            // engine/src/issues.rs reads this.
            cmd.env("HELIOMA_RESTARTED", "1");
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::from(out))
            .stderr(Stdio::from(err));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // No console window, and not tied to this app: the engine keeps running when it closes.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
            cmd.creation_flags(
                CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
            );
        }
        let child = match cmd.spawn() {
            Ok(c) => c,
            // Breaking away from a job is not always allowed; try again without it.
            #[cfg(windows)]
            Err(e) => {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000 | 0x0000_0200);
                cmd.spawn().map_err(|e2| format!("{e}; {e2}"))?
            }
            #[cfg(not(windows))]
            Err(e) => return Err(e.to_string()),
        };
        *self.child.lock().unwrap() = Some(child);
        *self.started_at.lock().unwrap() = Some(Instant::now());
        Ok(())
    }

    /// Stop the engine: the one this app started, a leftover copy of the same .exe, and an
    /// engine holding port 8080 (which the new one needs). Never other engines on the PC, such
    /// as a soak test run from a source checkout: those keep running.
    fn kill(&self) {
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let exe = self.exe.as_deref().map(plain_path).unwrap_or_default();
            let _ = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    &stop_script(&exe, 8080),
                ])
                .creation_flags(0x0800_0000)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }

    /// The engine this app started has stopped (crashed or was ended).
    fn exited(&self) -> bool {
        self.child
            .lock()
            .unwrap()
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(Some(_))))
    }

    fn in_grace(&self) -> bool {
        self.started_at
            .lock()
            .unwrap()
            .is_some_and(|t| t.elapsed() < START_GRACE)
    }
}

/// PowerShell that stops engines run from `exe` and the engine listening on `port`, and no others.
#[cfg_attr(not(windows), allow(dead_code))]
fn stop_script(exe: &str, port: u16) -> String {
    let exe = exe.replace('\'', "''");
    format!(
        "$e = Get-Process helioma-engine -ErrorAction SilentlyContinue; \
         $e | Where-Object {{ $_.Path -and $_.Path -ieq '{exe}' }} | Stop-Process -Force -ErrorAction SilentlyContinue; \
         $p = Get-NetTCPConnection -LocalPort {port} -State Listen -ErrorAction SilentlyContinue | \
         Select-Object -ExpandProperty OwningProcess; \
         $e | Where-Object {{ $p -contains $_.Id }} | Stop-Process -Force -ErrorAction SilentlyContinue"
    )
}

/// A full path as Windows shows it for a running process: resolved, without the `\\?\` prefix.
#[cfg_attr(not(windows), allow(dead_code))]
fn plain_path(p: &Path) -> String {
    let full = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = full.display().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

/// What /api/health says, in a line for the tray.
fn health() -> Result<String, String> {
    let r = ureq::get(&format!("{ENGINE_URL}/api/health"))
        .timeout(Duration::from_secs(2))
        .call()
        .map_err(|e| e.to_string())?;
    let text = r.into_string().map_err(|e| e.to_string())?;
    let num = |key: &str| -> Option<f64> {
        let at = text.find(&format!("\"{key}\":"))? + key.len() + 3;
        let rest = &text[at..];
        let end = rest.find([',', '}']).unwrap_or(rest.len());
        rest[..end].trim().parse().ok()
    };
    Ok(match (num("fps"), num("pixels")) {
        (Some(fps), Some(px)) => format!("Engine running · {fps:.0} fps · {px:.0} px"),
        _ => "Engine running".into(),
    })
}

fn engine_exe() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("HELIOMA_ENGINE") {
        return Some(PathBuf::from(p));
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let name = if cfg!(windows) {
        "helioma-engine.exe"
    } else {
        "helioma-engine"
    };
    // Installed: next to the app. From a source checkout: the workspace's build.
    [
        dir.join(name),
        dir.join("../../../target/release").join(name),
        dir.join("../../../target/debug").join(name),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

fn data_dir() -> PathBuf {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".config")))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Helioma")
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn open_folder(path: &Path) {
    let _ = std::fs::create_dir_all(path);
    #[cfg(windows)]
    let _ = Command::new("explorer").arg(path).spawn();
    #[cfg(not(windows))]
    let _ = Command::new("xdg-open").arg(path).spawn();
}

/// Open a web link (such as a node's own page) in the PC's default browser. Only http and https:
/// anything else could start a program.
fn open_link(url: &url::Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    #[cfg(windows)]
    let r = Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url.as_str()])
        .spawn();
    #[cfg(not(windows))]
    let r = Command::new("xdg-open").arg(url.as_str()).spawn();
    if let Err(e) = r {
        eprintln!("could not open {url}: {e}");
    }
}

fn main() {
    let opts = parse_args();
    let target_url: url::Url = opts.url.parse().expect("--url must be a full address");
    let hidden = opts.hidden;

    tauri::Builder::default()
        // A second start (e.g. the Start menu while it sits in the tray) shows this window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show(app)
        }))
        // Native Open and Save dialogs for the UI's File menu (sessions).
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .setup(move |app| {
            let handle = app.handle().clone();
            let ui_dir = app
                .path()
                .resource_dir()
                .ok()
                .map(|d| d.join("ui"))
                .filter(|d| d.join("index.html").is_file());
            let engine = Arc::new(Engine {
                child: Mutex::new(None),
                supervise: !opts.dev,
                exe: engine_exe(),
                ui_dir,
                log_dir: data_dir().join("logs"),
                restarts: Mutex::new(0),
                started_at: Mutex::new(None),
                quitting: AtomicBool::new(false),
            });
            app.manage(engine.clone());

            // Start at login is off until switched on in the tray menu (Jay: Helioma is started by hand).

            let window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Helioma")
                    .inner_size(1500.0, 950.0)
                    .min_inner_size(1000.0, 650.0)
                    .visible(!hidden)
                    // Files dropped on the window go to the page (add a picture or video).
                    .disable_drag_drop_handler()
                    // Without this the window ignores links that open a new page.
                    .on_new_window(|url, _| {
                        open_link(&url);
                        NewWindowResponse::Deny
                    })
                    .build()?;

            // Tray.
            let status =
                MenuItem::with_id(app, "status", "Engine: checking…", false, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open Helioma", true, None::<&str>)?;
            let restart =
                MenuItem::with_id(app, "restart", "Restart engine", !opts.dev, None::<&str>)?;
            let logs = MenuItem::with_id(app, "logs", "Open log folder", true, None::<&str>)?;
            let autostart = CheckMenuItem::with_id(
                app,
                "autostart",
                "Start at login",
                true,
                app.autolaunch().is_enabled().unwrap_or(false),
                None::<&str>,
            )?;
            let quit = MenuItem::with_id(
                app,
                "quit",
                "Close Helioma (lights keep running)",
                true,
                None::<&str>,
            )?;
            let stop = MenuItem::with_id(
                app,
                "stop",
                "Stop engine and close",
                !opts.dev,
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(
                app,
                &[
                    &open, &status, &sep, &restart, &logs, &autostart, &sep2, &quit, &stop,
                ],
            )?;
            let autostart_item = autostart.clone();
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().ok_or("no app icon")?)
                .tooltip("Helioma")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, e| {
                    let engine = app.state::<Arc<Engine>>();
                    match e.id.as_ref() {
                        "open" => show(app),
                        "restart" => {
                            engine.kill();
                            if let Err(err) = engine.spawn(false) {
                                eprintln!("engine: {err}");
                            }
                        }
                        "logs" => open_folder(&engine.log_dir),
                        "autostart" => {
                            let al = app.autolaunch();
                            let on = al.is_enabled().unwrap_or(false);
                            let _ = if on { al.disable() } else { al.enable() };
                            let _ = autostart_item.set_checked(al.is_enabled().unwrap_or(!on));
                        }
                        "quit" => {
                            engine.quitting.store(true, Ordering::SeqCst);
                            app.exit(0);
                        }
                        "stop" => {
                            engine.quitting.store(true, Ordering::SeqCst);
                            engine.kill();
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show(tray.app_handle());
                    }
                })
                .build(app)?;

            // Watchdog: keep the engine up, keep the tray line current, and open the editor once
            // the engine answers.
            std::thread::spawn(move || {
                let mut fails = 0u32;
                let mut shown = false;
                loop {
                    let engine = handle.state::<Arc<Engine>>().inner().clone();
                    if engine.quitting.load(Ordering::SeqCst) {
                        return;
                    }
                    // In --dev the page comes from Vite, which may be up before the engine.
                    let page_ready = if opts.dev {
                        ureq::get(DEV_URL)
                            .timeout(Duration::from_secs(2))
                            .call()
                            .is_ok()
                    } else {
                        false
                    };
                    match health() {
                        Ok(line) => {
                            fails = 0;
                            let _ = status.set_text(line);
                            if !shown {
                                shown = window.navigate(target_url.clone()).is_ok();
                            }
                        }
                        Err(_) => {
                            fails += 1;
                            if opts.dev && page_ready && !shown {
                                shown = window.navigate(target_url.clone()).is_ok();
                            }
                            let restarts = *engine.restarts.lock().unwrap();
                            if !engine.supervise {
                                let _ =
                                    status.set_text("Engine not answering (started by dev.cmd)");
                            } else if engine.exe.is_none() {
                                let _ = status.set_text("Engine not found: reinstall Helioma");
                            } else if (fails >= FAILS_BEFORE_RESTART && !engine.in_grace())
                                || engine.exited()
                            {
                                let _ = status.set_text("Engine not answering: restarting it");
                                engine.kill();
                                match engine.spawn(true) {
                                    Ok(()) => *engine.restarts.lock().unwrap() += 1,
                                    Err(e) => {
                                        let _ =
                                            status.set_text(format!("Engine could not start: {e}"));
                                    }
                                }
                                fails = 0;
                            } else if restarts > 0 {
                                let _ = status
                                    .set_text(format!("Engine starting… (restarted {restarts}×)"));
                            } else {
                                let _ = status.set_text("Engine starting…");
                            }
                            // Nothing is listening yet on a fresh start: no need to wait 9 s.
                            let fresh = fails == 1
                                && restarts == 0
                                && engine.supervise
                                && engine.exe.is_some();
                            if fresh && engine.child.lock().unwrap().is_none() {
                                if let Err(e) = engine.spawn(false) {
                                    let _ = status.set_text(format!("Engine could not start: {e}"));
                                }
                            }
                        }
                    }
                    std::thread::sleep(CHECK_EVERY);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window hides it; the tray icon and the engine keep running.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let quitting = window
                    .app_handle()
                    .try_state::<Arc<Engine>>()
                    .is_some_and(|e| e.quitting.load(Ordering::SeqCst));
                if !quitting {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Helioma");
}
