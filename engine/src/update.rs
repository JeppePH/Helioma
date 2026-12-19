//! Updates from GitHub releases: look for a newer installer every 6 hours, and on request download
//! one (newer, or an earlier one to go back) and install it. Only for an installed Helioma (the
//! setup .exe put the engine next to `uninstall.exe`); a copy run from source updates with
//! `update.cmd`.
//!
//! Installing hands over to a small script that runs on its own: it closes the desktop app and
//! the engine, runs the installer silently and starts Helioma again. The nodes hold their last
//! frame meanwhile, and the engine restores the light state when it starts.
use crate::app::Shared;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub const REPO: &str = "JeppePH/Helioma";
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
/// Earlier versions offered to go back to.
const KEEP_EARLIER: usize = 5;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Release {
    /// Without the leading "v", e.g. "0.2.0".
    pub version: String,
    pub name: String,
    pub notes: String,
    pub published: Option<String>,
    pub url: String,
    pub installer: String,
    pub size: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub current: String,
    /// Installed with the setup .exe, so it can update itself.
    pub installed: bool,
    /// The newest release, when it is newer than this one.
    pub newer: Option<Release>,
    /// Earlier releases, newest first, to go back to.
    pub earlier: Vec<Release>,
    pub checked: Option<i64>,
    pub error: Option<String>,
    /// What an install is doing now ("Downloading 0.2.0", "Installing 0.2.0").
    pub busy: Option<String>,
}

/// (major, minor, patch) of "v1.2.3", "1.2" or "1.2.3-beta" (the suffix is ignored).
pub fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let s = s.trim().trim_start_matches(['v', 'V']);
    let core = s.split(['-', '+']).next()?;
    let mut it = core.split('.').map(|p| p.parse::<u64>());
    let major = it.next()?.ok()?;
    let minor = it.next().unwrap_or(Ok(0)).ok()?;
    let patch = it.next().unwrap_or(Ok(0)).ok()?;
    Some((major, minor, patch))
}

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The install folder, when this engine was installed by the setup .exe.
pub fn install_dir() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    dir.join("uninstall.exe").is_file().then_some(dir)
}

/// Releases with an installer from the GitHub API answer, newest version first. Drafts and
/// pre-releases are left out.
pub fn parse_releases(v: &serde_json::Value) -> Vec<Release> {
    let mut out: Vec<Release> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| !r["draft"].as_bool().unwrap_or(false))
        .filter(|r| !r["prerelease"].as_bool().unwrap_or(false))
        .filter_map(|r| {
            let tag = r["tag_name"].as_str()?;
            parse_version(tag)?;
            let asset = r["assets"].as_array()?.iter().find(|a| {
                a["name"]
                    .as_str()
                    .is_some_and(|n| n.to_ascii_lowercase().ends_with("-setup.exe"))
            })?;
            Some(Release {
                version: tag.trim_start_matches(['v', 'V']).to_string(),
                name: r["name"].as_str().unwrap_or(tag).to_string(),
                notes: r["body"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(4000)
                    .collect(),
                published: r["published_at"].as_str().map(str::to_string),
                url: r["html_url"].as_str().unwrap_or("").to_string(),
                installer: asset["browser_download_url"].as_str()?.to_string(),
                size: asset["size"].as_u64().unwrap_or(0),
            })
        })
        .collect();
    out.sort_by_key(|r| std::cmp::Reverse(parse_version(&r.version)));
    out
}

/// Splits releases into the newest one when it is newer than `current`, and the earlier ones.
pub fn sort_out(releases: Vec<Release>, current: &str) -> (Option<Release>, Vec<Release>) {
    let cur = parse_version(current);
    let newer = releases
        .first()
        .filter(|r| parse_version(&r.version) > cur)
        .cloned();
    let earlier = releases
        .into_iter()
        .filter(|r| parse_version(&r.version) < cur)
        .take(KEEP_EARLIER)
        .collect();
    (newer, earlier)
}

async fn fetch() -> Result<Vec<Release>, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=20");
    let resp = crate::http::client(Duration::from_secs(20))
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| crate::http::explain("GitHub", &e))?;
    match resp.status().as_u16() {
        200 => {}
        404 => {
            return Err(
                "GitHub says the Helioma repository is not public (404), so releases can't be read"
                    .into(),
            )
        }
        403 | 429 => return Err("GitHub asks to wait (rate limit); trying again later".into()),
        s => return Err(format!("GitHub answered {s}")),
    }
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| crate::http::explain("GitHub", &e))?;
    Ok(parse_releases(&v))
}

pub async fn check(shared: &Shared) {
    let result = fetch().await;
    let mut st = shared.update.lock().unwrap();
    st.current = current_version().into();
    st.installed = install_dir().is_some();
    st.checked = Some(chrono::Utc::now().timestamp());
    match result {
        Ok(releases) => {
            let (newer, earlier) = sort_out(releases, current_version());
            if let Some(n) = &newer {
                tracing::info!("update: Helioma {} is available", n.version);
            }
            st.newer = newer;
            st.earlier = earlier;
            st.error = None;
        }
        Err(e) => {
            tracing::warn!("update check: {e}");
            st.error = Some(e);
        }
    }
}

/// Checks a minute after start, then every 6 hours or when asked.
pub async fn run_update_checks(shared: Arc<Shared>) {
    {
        let mut st = shared.update.lock().unwrap();
        st.current = current_version().into();
        st.installed = install_dir().is_some();
    }
    tokio::select! {
        _ = tokio::time::sleep(Duration::from_secs(60)) => {}
        _ = shared.update_now.notified() => {}
    }
    loop {
        check(&shared).await;
        tokio::select! {
            _ = tokio::time::sleep(CHECK_EVERY) => {}
            _ = shared.update_now.notified() => {}
        }
    }
}

/// Download `version`'s installer and hand over to the install script. Returns when the script
/// is running; it closes this engine a few seconds later.
pub async fn install(shared: Arc<Shared>, version: &str) -> Result<(), String> {
    let dir = install_dir().ok_or(
        "this Helioma runs from source (dev.cmd); update it with update.cmd instead".to_string(),
    )?;
    let release = {
        let st = shared.update.lock().unwrap();
        if st.busy.is_some() {
            return Err("an update is already running".into());
        }
        st.newer
            .iter()
            .chain(&st.earlier)
            .find(|r| r.version == version)
            .cloned()
            .ok_or(format!(
                "no release {version} found; check for updates first"
            ))?
    };
    let set_busy = |s: Option<String>| shared.update.lock().unwrap().busy = s;
    set_busy(Some(format!("Downloading {version}")));
    let result = async {
        let folder = shared.data_dir.join("updates");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let setup = folder.join(format!("Helioma_{}_x64-setup.exe", release.version));
        download(&release, &setup).await?;
        tracing::info!(
            "update: installing Helioma {} from {}",
            release.version,
            setup.display()
        );
        set_busy(Some(format!("Installing {version}")));
        let script = folder.join("install.cmd");
        std::fs::write(
            &script,
            install_script(&dir, &setup, &folder, std::process::id()),
        )
        .map_err(|e| e.to_string())?;
        run_detached(&script)
    }
    .await;
    if result.is_err() {
        set_busy(None);
    }
    result
}

async fn download(release: &Release, to: &Path) -> Result<(), String> {
    if release.size > 0 && std::fs::metadata(to).is_ok_and(|m| m.len() == release.size) {
        return Ok(());
    }
    let resp = crate::http::client(Duration::from_secs(600))
        .get(&release.installer)
        .send()
        .await
        .map_err(|e| crate::http::explain("download", &e))?;
    if !resp.status().is_success() {
        return Err(format!("download answered {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| crate::http::explain("download", &e))?;
    if release.size > 0 && bytes.len() as u64 != release.size {
        return Err(format!(
            "download incomplete: {} of {} bytes",
            bytes.len(),
            release.size
        ));
    }
    if !bytes.starts_with(b"MZ") {
        return Err("the download is not a Windows program".into());
    }
    let part = to.with_extension("part");
    std::fs::write(&part, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&part, to).map_err(|e| e.to_string())
}

/// The desktop app in the install folder: the .exe that is neither the engine nor the uninstaller.
pub(crate) fn desktop_exe(dir: &Path) -> Option<String> {
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .find(|n| {
            let l = n.to_ascii_lowercase();
            l.ends_with(".exe") && !l.starts_with("helioma-engine") && l != "uninstall.exe"
        })
}

/// A Windows batch script that closes Helioma, runs the installer silently and starts it again.
///
/// It stops this engine (`engine_pid`) and any engine run from the install folder, never other
/// engines on the PC: a soak test or a dev copy must keep running through an update.
pub fn install_script(dir: &Path, setup: &Path, log_dir: &Path, engine_pid: u32) -> String {
    let app = desktop_exe(dir).unwrap_or_else(|| "Helioma.exe".into());
    // Single quotes in a PowerShell string are doubled.
    let ps_dir = dir.display().to_string().replace('\'', "''");
    let log = log_dir.join("install.log");
    format!(
        "@echo off\r\n\
         rem Written by the Helioma engine to install an update. Safe to delete.\r\n\
         echo %date% %time% installing {setup} >> \"{log}\"\r\n\
         timeout /t 2 /nobreak >nul\r\n\
         taskkill /im \"{app}\" /f >nul 2>&1\r\n\
         taskkill /pid {engine_pid} /f >nul 2>&1\r\n\
         powershell -NoProfile -Command \"Get-Process helioma-engine -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -like '{ps_dir}\\*' }} | Stop-Process -Force\" >nul 2>&1\r\n\
         timeout /t 2 /nobreak >nul\r\n\
         \"{setup}\" /S\r\n\
         echo %date% %time% installer exit code %errorlevel% >> \"{log}\"\r\n\
         start \"\" \"{dir}\\{app}\"\r\n",
        setup = setup.display(),
        log = log.display(),
        dir = dir.display(),
    )
}

fn run_detached(script: &Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new("cmd");
    cmd.arg("/C")
        .arg(script)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No window, and not ended when the engine that started it is closed.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
        if cmd.spawn().is_ok() {
            return Ok(());
        }
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("start the installer: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn versions() {
        assert_eq!(parse_version("v0.2.0"), Some((0, 2, 0)));
        assert_eq!(parse_version("1.10"), Some((1, 10, 0)));
        assert_eq!(parse_version("v1.2.3-beta.1"), Some((1, 2, 3)));
        assert_eq!(parse_version("latest"), None);
        assert!(parse_version("0.10.0") > parse_version("0.9.9"));
    }

    fn rel(tag: &str, asset: &str) -> serde_json::Value {
        json!({
            "tag_name": tag, "name": format!("Helioma {tag}"), "body": "notes",
            "draft": false, "prerelease": false, "html_url": "https://example.com",
            "published_at": "2026-12-16T12:00:00Z",
            "assets": [{"name": asset, "browser_download_url": format!("https://example.com/{asset}"), "size": 1234}]
        })
    }

    #[test]
    fn releases_newest_first_with_installers_only() {
        let mut draft = rel("v0.5.0", "Helioma_0.5.0_x64-setup.exe");
        draft["draft"] = json!(true);
        let v = json!([
            rel("v0.1.0", "Helioma_0.1.0_x64-setup.exe"),
            rel("v0.3.0", "Helioma_0.3.0_x64-setup.exe"),
            rel("v0.2.0", "source.zip"),
            rel("v0.10.0", "Helioma_0.10.0_x64-setup.exe"),
            draft,
        ]);
        let r = parse_releases(&v);
        let versions: Vec<&str> = r.iter().map(|r| r.version.as_str()).collect();
        assert_eq!(versions, ["0.10.0", "0.3.0", "0.1.0"]);
        assert_eq!(r[0].size, 1234);

        let (newer, earlier) = sort_out(r.clone(), "0.3.0");
        assert_eq!(newer.map(|n| n.version), Some("0.10.0".into()));
        assert_eq!(earlier.len(), 1);
        assert_eq!(earlier[0].version, "0.1.0");
        let (newer, _) = sort_out(r, "0.10.0");
        assert!(newer.is_none());
    }

    #[test]
    fn the_script_closes_installs_and_restarts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("helioma-engine.exe"), "").unwrap();
        std::fs::write(dir.path().join("uninstall.exe"), "").unwrap();
        std::fs::write(dir.path().join("helioma-desktop.exe"), "").unwrap();
        let setup = dir.path().join("Helioma_0.2.0_x64-setup.exe");
        let s = install_script(dir.path(), &setup, dir.path(), 4242);
        assert!(s.contains("taskkill /im \"helioma-desktop.exe\" /f"));
        // Only this engine and engines from the install folder, never every engine on the PC.
        assert!(s.contains("taskkill /pid 4242 /f"));
        assert!(!s.contains("/im helioma-engine.exe"));
        assert!(s.contains(&format!("$_.Path -like '{}\\*'", dir.path().display())));
        assert!(s.contains(&format!("\"{}\" /S", setup.display())));
        assert!(s.contains("start \"\""));
        assert!(s.contains("helioma-desktop.exe\"\r\n"));
    }
}
