//! Will the lights come back after a power cut? Helioma is an app the user starts (not a
//! service), so after a reboot it needs Windows to sign in by itself (auto-logon) and the desktop
//! app to start at login. This reads both from the registry, so System can say what is missing.
use serde::Serialize;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Startup {
    /// False on other systems than Windows: nothing could be checked.
    pub checked: bool,
    /// Windows signs in by itself after a restart (`AutoAdminLogon` = 1 under Winlogon).
    pub auto_logon: Option<bool>,
    /// The user Windows signs in as, when auto-logon is on.
    pub auto_logon_user: Option<String>,
    /// The Windows user the engine runs as.
    pub this_user: Option<String>,
    /// The Helioma desktop app is set to start at login (tray: Start at login) and not switched
    /// off in Task Manager > Startup apps.
    pub start_at_login: Option<bool>,
    /// Start at login can be switched here (an installed Helioma on Windows).
    pub can_set: bool,
}

impl Startup {
    /// True when both are on and auto-logon signs in as this user.
    pub fn ready(&self) -> bool {
        let same_user = match (&self.auto_logon_user, &self.this_user) {
            (Some(a), Some(b)) => user_name(a).eq_ignore_ascii_case(user_name(b)),
            _ => true,
        };
        self.auto_logon == Some(true) && self.start_at_login == Some(true) && same_user
    }
}

/// `DOMAIN\name` or `name@domain` → `name`.
fn user_name(u: &str) -> &str {
    let u = u.rsplit('\\').next().unwrap_or(u);
    u.split('@').next().unwrap_or(u)
}

/// Name the desktop app registers under (its product name, see `desktop/tauri.conf.json`).
#[cfg(windows)]
const APP_NAME: &str = "Helioma";

/// Whether a value in `StartupApproved\Run` leaves the entry enabled: the first byte is even
/// (2 or 6) when enabled, odd (3 or 7) when switched off in Task Manager. No value: enabled.
pub fn approved(value: Option<&[u8]>) -> bool {
    match value.and_then(|v| v.first()) {
        Some(b) => b & 1 == 0,
        None => true,
    }
}

pub fn check() -> Startup {
    #[cfg(windows)]
    {
        let mut s = win::check();
        s.can_set = crate::update::install_dir().is_some();
        s
    }
    #[cfg(not(windows))]
    {
        Startup::default()
    }
}

/// The command Windows runs at login: the desktop app, started in the tray. The same as the
/// tray's Start at login writes (tauri-plugin-autostart), so the two stay in step.
pub fn login_command(app: &std::path::Path) -> String {
    format!("\"{}\" --hidden", app.display())
}

/// Switch start at login on or off for this Windows user. Only for an installed Helioma.
pub fn set_start_at_login(on: bool) -> Result<(), String> {
    let dir = crate::update::install_dir()
        .ok_or("this Helioma runs from source (dev.cmd); install it to start it at login")?;
    let app = crate::update::desktop_exe(&dir).ok_or("the Helioma app was not found")?;
    #[cfg(windows)]
    {
        win::set(on, &login_command(&dir.join(app)))
    }
    #[cfg(not(windows))]
    {
        let _ = (on, app);
        Err("start at login is only for Windows".into())
    }
}

#[cfg(windows)]
mod win {
    use super::{approved, Startup, APP_NAME};
    use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY, HKEY_CURRENT_USER,
        HKEY_LOCAL_MACHINE, REG_BINARY, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_EXPAND_SZ,
        RRF_RT_REG_SZ,
    };

    /// What Task Manager writes for an enabled startup entry.
    const ENABLED: [u8; 12] = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

    pub fn set(on: bool, command: &str) -> Result<(), String> {
        let (run, approved, name) = (wide(RUN), wide(APPROVED), wide(APP_NAME));
        if on {
            let cmd = wide(command);
            // SAFETY: NUL-terminated strings; the data length is the string's in bytes.
            let r = unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    run.as_ptr(),
                    name.as_ptr(),
                    REG_SZ,
                    cmd.as_ptr().cast(),
                    (cmd.len() * 2) as u32,
                )
            };
            if r != ERROR_SUCCESS {
                return Err(format!("could not write the startup entry (error {r})"));
            }
            // Also undo "Disabled" in Task Manager > Startup apps, as the tray does.
            // SAFETY: as above, with a 12-byte buffer.
            unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    approved.as_ptr(),
                    name.as_ptr(),
                    REG_BINARY,
                    ENABLED.as_ptr().cast(),
                    ENABLED.len() as u32,
                )
            };
        } else {
            // SAFETY: NUL-terminated strings.
            let r = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, run.as_ptr(), name.as_ptr()) };
            if r != ERROR_SUCCESS && r != ERROR_FILE_NOT_FOUND {
                return Err(format!("could not remove the startup entry (error {r})"));
            }
        }
        Ok(())
    }

    const WINLOGON: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon";
    const RUN: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read(root: HKEY, key: &str, name: &str, flags: u32) -> Option<Vec<u8>> {
        let (key, name) = (wide(key), wide(name));
        let mut len: u32 = 0;
        // SAFETY: valid NUL-terminated strings; first call only asks for the size.
        let r = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name.as_ptr(),
                flags,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut len,
            )
        };
        if r != ERROR_SUCCESS {
            return None;
        }
        let mut buf = vec![0u8; len as usize];
        // SAFETY: `buf` holds `len` bytes, as the first call asked for.
        let r = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name.as_ptr(),
                flags,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut len,
            )
        };
        if r != ERROR_SUCCESS {
            return None;
        }
        buf.truncate(len as usize);
        Some(buf)
    }

    fn string(root: HKEY, key: &str, name: &str) -> Option<String> {
        let b = read(root, key, name, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ)?;
        let w: Vec<u16> = b
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .take_while(|&c| c != 0)
            .collect();
        Some(String::from_utf16_lossy(&w))
    }

    pub fn check() -> Startup {
        let auto = string(HKEY_LOCAL_MACHINE, WINLOGON, "AutoAdminLogon");
        let auto_logon = Some(auto.as_deref().map(str::trim) == Some("1"));
        let auto_logon_user = string(HKEY_LOCAL_MACHINE, WINLOGON, "DefaultUserName")
            .filter(|u| !u.trim().is_empty())
            .map(
                |u| match string(HKEY_LOCAL_MACHINE, WINLOGON, "DefaultDomainName") {
                    Some(d) if !d.trim().is_empty() && !u.contains('\\') && !u.contains('@') => {
                        format!("{d}\\{u}")
                    }
                    _ => u,
                },
            );
        let registered = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
            .into_iter()
            .any(|root| string(root, RUN, APP_NAME).is_some());
        let enabled = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
            .into_iter()
            .all(|root| approved(read(root, APPROVED, APP_NAME, RRF_RT_REG_BINARY).as_deref()));
        Startup {
            checked: true,
            auto_logon,
            auto_logon_user,
            this_user: std::env::var("USERNAME").ok(),
            start_at_login: Some(registered && enabled),
            can_set: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_command_starts_in_the_tray() {
        let p = std::path::Path::new(r"C:\Users\Lights\AppData\Local\Helioma\helioma-desktop.exe");
        assert_eq!(
            login_command(p),
            r#""C:\Users\Lights\AppData\Local\Helioma\helioma-desktop.exe" --hidden"#
        );
    }

    #[test]
    fn task_manager_switch() {
        assert!(approved(None));
        assert!(approved(Some(&[2, 0, 0, 0])));
        assert!(approved(Some(&[6, 0])));
        assert!(!approved(Some(&[3, 0, 0, 0])));
        assert!(!approved(Some(&[7])));
    }

    #[test]
    fn ready_needs_both_and_the_same_user() {
        let mut s = Startup {
            checked: true,
            auto_logon: Some(true),
            auto_logon_user: Some("SERVER\\Lights".into()),
            this_user: Some("lights".into()),
            start_at_login: Some(true),
            can_set: true,
        };
        assert!(s.ready());
        s.auto_logon_user = Some("someone@example.com".into());
        assert!(!s.ready());
        s.auto_logon_user = None;
        assert!(s.ready());
        s.start_at_login = Some(false);
        assert!(!s.ready());
        s.start_at_login = Some(true);
        s.auto_logon = Some(false);
        assert!(!s.ready());
        assert!(!Startup::default().ready());
    }
}
