//! Secrets in settings.json (MQTT password, remote UI password). On Windows they are encrypted
//! with DPAPI for the current user, so the file alone does not give them away; elsewhere they
//! are stored as they are.

const PREFIX: &str = "dpapi:";

/// The stored form of `plain`.
pub fn protect(plain: &str) -> String {
    #[cfg(windows)]
    {
        if let Some(bytes) = dpapi::protect(plain.as_bytes()) {
            return format!("{PREFIX}{}", hex(&bytes));
        }
    }
    plain.to_string()
}

/// The plain text of a stored secret. Text without the DPAPI prefix is taken as plain (older
/// settings files); a value that cannot be decrypted (another user or PC) gives None.
pub fn unprotect(stored: &str) -> Option<String> {
    let Some(h) = stored.strip_prefix(PREFIX) else {
        return Some(stored.to_string());
    };
    #[cfg(windows)]
    {
        let bytes = unhex(h)?;
        return dpapi::unprotect(&bytes).and_then(|b| String::from_utf8(b).ok());
    }
    #[cfg(not(windows))]
    {
        let _ = h;
        None
    }
}

#[allow(dead_code)]
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[allow(dead_code)]
fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok())
        .collect()
}

#[cfg(windows)]
mod dpapi {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    fn run(data: &[u8], encrypt: bool) -> Option<Vec<u8>> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut out = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        // SAFETY: input points at `data` for the call; out is filled by Windows and freed below.
        let ok = unsafe {
            if encrypt {
                CryptProtectData(
                    &input,
                    std::ptr::null(),
                    std::ptr::null(),
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )
            } else {
                CryptUnprotectData(
                    &input,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )
            }
        };
        if ok == 0 || out.pbData.is_null() {
            return None;
        }
        // SAFETY: Windows returned cbData bytes at pbData, allocated with LocalAlloc.
        let v = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
        unsafe { LocalFree(out.pbData as _) };
        Some(v)
    }

    pub fn protect(data: &[u8]) -> Option<Vec<u8>> {
        run(data, true)
    }

    pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
        run(data, false)
    }
}

/// Serde helper for `Option<String>` secrets: protected on disk, plain in memory.
pub mod field {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(v: &Option<String>, s: S) -> Result<S::Ok, S::Error> {
        match v {
            Some(p) => s.serialize_some(&super::protect(p)),
            None => s.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
        let v = Option::<String>::deserialize(d)?;
        Ok(v.and_then(|s| {
            let plain = super::unprotect(&s);
            if plain.is_none() {
                tracing::warn!("a saved password could not be decrypted; enter it again");
            }
            plain
        }))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn plain_round_trip_and_old_files() {
        let stored = super::protect("hunter2");
        assert_eq!(super::unprotect(&stored).as_deref(), Some("hunter2"));
        assert_eq!(super::unprotect("plain").as_deref(), Some("plain"));
        assert_eq!(
            super::unhex(&super::hex(&[0, 255, 16])),
            Some(vec![0, 255, 16])
        );
    }
}
