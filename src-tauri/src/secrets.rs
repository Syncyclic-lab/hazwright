//! OS-backed secret storage for BYOK AI and CMMS credentials.
//!
//! Secrets are stored outside WebView `localStorage` in the application's local
//! data directory. On Windows, the vault payload is encrypted with the current
//! user's Windows DPAPI key (`CryptProtectData`). On Unix, the vault directory
//! and file are restricted to owner-only permissions (`0700` / `0600`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Manager};

const VAULT_FILE: &str = "secrets.vault";
const MAX_KEY_LEN: usize = 256;

#[derive(Default)]
pub struct SecretVault(Mutex<()>);

impl SecretVault {
    pub fn get(&self, app: &AppHandle, key: &str) -> Result<Option<String>, String> {
        let path = vault_path(app)?;
        self.get_at(&path, key)
    }

    pub fn set(&self, app: &AppHandle, key: &str, value: String) -> Result<(), String> {
        let path = vault_path(app)?;
        self.set_at(&path, key, value)
    }

    pub fn delete(&self, app: &AppHandle, key: &str) -> Result<(), String> {
        let path = vault_path(app)?;
        self.delete_at(&path, key)
    }

    fn get_at(&self, path: &Path, key: &str) -> Result<Option<String>, String> {
        let key = validate_key(key)?;
        let _guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let map = read_map(path)?;
        Ok(map.get(key).cloned())
    }

    fn set_at(&self, path: &Path, key: &str, value: String) -> Result<(), String> {
        let key = validate_key(key)?;
        let _guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut map = read_map(path)?;
        map.insert(key.to_owned(), value);
        write_map(path, &map)
    }

    fn delete_at(&self, path: &Path, key: &str) -> Result<(), String> {
        let key = validate_key(key)?;
        let _guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut map = read_map(path)?;
        if map.remove(key).is_some() {
            write_map(path, &map)?;
        }
        Ok(())
    }
}

fn validate_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("Secret key cannot be empty.".into());
    }
    if trimmed.len() > MAX_KEY_LEN {
        return Err("Secret key is too long.".into());
    }
    Ok(trimmed)
}

fn vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Hazwright could not find its own folder on this computer: {error}"))?;
    Ok(dir.join(VAULT_FILE))
}

fn read_map(path: &Path) -> Result<BTreeMap<String, String>, String> {
    let raw = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(format!("The saved keys could not be read: {error}")),
    };
    if raw.is_empty() {
        return Ok(BTreeMap::new());
    }
    let plain = platform::unprotect(&raw)?;
    serde_json::from_slice(&plain).map_err(|error| format!("The saved keys could not be read: {error}"))
}

fn write_map(path: &Path, map: &BTreeMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("The folder for the saved keys could not be made: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
        }
    }
    let plain = serde_json::to_vec(map).map_err(|error| format!("The keys could not be saved: {error}"))?;
    let protected = platform::protect(&plain)?;
    write_restricted_atomic(path, &protected).map_err(|error| format!("The keys could not be saved: {error}"))
}

fn write_restricted_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temp =
        path.with_file_name(format!("{name}.{}.{}.part", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));

    let write_result = (|| -> std::io::Result<()> {
        #[cfg(unix)]
        {
            use std::io::Write;
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))?;
        }
        #[cfg(not(unix))]
        {
            std::fs::write(&temp, bytes)?;
        }
        std::fs::rename(&temp, path)
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    write_result
}

#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    struct CryptIntegerBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;
    const ENTROPY: &[u8] = b"hazwright-secrets-v1";

    #[link(name = "crypt32")]
    unsafe extern "system" {
        fn CryptProtectData(
            p_data_in: *const CryptIntegerBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const CryptIntegerBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *const c_void,
            dw_flags: u32,
            p_data_out: *mut CryptIntegerBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const CryptIntegerBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const CryptIntegerBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *const c_void,
            dw_flags: u32,
            p_data_out: *mut CryptIntegerBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    pub fn protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let len = u32::try_from(plaintext.len()).map_err(|_| "The keys are too long to save.".to_string())?;
        let input = CryptIntegerBlob { cb_data: len, pb_data: plaintext.as_ptr().cast_mut() };
        let entropy = CryptIntegerBlob { cb_data: ENTROPY.len() as u32, pb_data: ENTROPY.as_ptr().cast_mut() };
        let mut output = CryptIntegerBlob { cb_data: 0, pb_data: ptr::null_mut() };

        // SAFETY: All pointers reference valid buffers for the duration of the Win32 call.
        let ok = unsafe {
            CryptProtectData(
                &input,
                ptr::null(),
                &entropy,
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!("Windows could not protect the keys: {}", std::io::Error::last_os_error()));
        }
        let bytes = if output.cb_data > 0 && !output.pb_data.is_null() {
            // SAFETY: DPAPI allocated `output.pb_data` with `output.cb_data` bytes.
            unsafe { std::slice::from_raw_parts(output.pb_data, output.cb_data as usize) }.to_vec()
        } else {
            Vec::new()
        };
        if !output.pb_data.is_null() {
            // SAFETY: DPAPI requires freeing `pb_data` with `LocalFree`.
            unsafe {
                LocalFree(output.pb_data.cast());
            }
        }
        Ok(bytes)
    }

    pub fn unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        let len = u32::try_from(ciphertext.len()).map_err(|_| "The keys are too long to save.".to_string())?;
        let input = CryptIntegerBlob { cb_data: len, pb_data: ciphertext.as_ptr().cast_mut() };
        let entropy = CryptIntegerBlob { cb_data: ENTROPY.len() as u32, pb_data: ENTROPY.as_ptr().cast_mut() };
        let mut output = CryptIntegerBlob { cb_data: 0, pb_data: ptr::null_mut() };

        // SAFETY: All pointers reference valid buffers for the duration of the Win32 call.
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                &entropy,
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!("Windows could not unlock the saved keys: {}", std::io::Error::last_os_error()));
        }
        let bytes = if output.cb_data > 0 && !output.pb_data.is_null() {
            // SAFETY: DPAPI allocated `output.pb_data` with `output.cb_data` bytes.
            unsafe { std::slice::from_raw_parts(output.pb_data, output.cb_data as usize) }.to_vec()
        } else {
            Vec::new()
        };
        if !output.pb_data.is_null() {
            // SAFETY: DPAPI requires freeing `pb_data` with `LocalFree`.
            unsafe {
                LocalFree(output.pb_data.cast());
            }
        }
        Ok(bytes)
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        Ok(plaintext.to_vec())
    }

    pub fn unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        Ok(ciphertext.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_path(label: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "hazwright-secrets-test-{label}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        dir.join(VAULT_FILE)
    }

    #[test]
    fn set_get_overwrite_and_delete_roundtrip() {
        let path = temp_vault_path("roundtrip");
        let vault = SecretVault::default();

        assert_eq!(vault.get_at(&path, "ai.anthropic.key").unwrap(), None);

        vault.set_at(&path, "ai.anthropic.key", "sk-ant-123".into()).unwrap();
        vault.set_at(&path, "cmms.sap.secret", "s3cr3t!".into()).unwrap();
        assert_eq!(vault.get_at(&path, "ai.anthropic.key").unwrap().as_deref(), Some("sk-ant-123"));
        assert_eq!(vault.get_at(&path, "cmms.sap.secret").unwrap().as_deref(), Some("s3cr3t!"));

        vault.set_at(&path, "ai.anthropic.key", "sk-ant-456".into()).unwrap();
        assert_eq!(vault.get_at(&path, "ai.anthropic.key").unwrap().as_deref(), Some("sk-ant-456"));

        vault.delete_at(&path, "ai.anthropic.key").unwrap();
        assert_eq!(vault.get_at(&path, "ai.anthropic.key").unwrap(), None);
        assert_eq!(vault.get_at(&path, "cmms.sap.secret").unwrap().as_deref(), Some("s3cr3t!"));

        // Deleting a missing key is a no-op.
        vault.delete_at(&path, "nonexistent").unwrap();

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn rejects_empty_and_oversized_keys() {
        let path = temp_vault_path("invalid-keys");
        let vault = SecretVault::default();

        assert!(vault.set_at(&path, "", "v".into()).is_err());
        assert!(vault.set_at(&path, "   ", "v".into()).is_err());
        assert!(vault.get_at(&path, "").is_err());
        assert!(vault.delete_at(&path, "  ").is_err());
        assert!(vault.set_at(&path, &"k".repeat(MAX_KEY_LEN + 1), "v".into()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn unix_vault_file_uses_owner_only_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let path = temp_vault_path("perms");
        let vault = SecretVault::default();
        vault.set_at(&path, "cmms.jira.token", "tok-abc".into()).unwrap();

        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let dir_mode = std::fs::metadata(path.parent().unwrap()).unwrap().permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700);

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
