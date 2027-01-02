//! Tauri commands for atomic file exports, setup files, P&ID binary assets,
//! OS secret vault access, and validated HTTPS/loopback AI & CMMS requests.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::secrets::SecretVault;
use crate::{Answer, Current, PickedFiles, is_network_path};

const LARGEST_SETUP: u64 = 15_000_000;
const LARGEST_BINARY_FILE: u64 = 100 * 1024 * 1024;
const LARGEST_AI_RESPONSE: usize = 10 * 1024 * 1024;
const AI_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

const FILE_IN_USE_HINT: &str = "Could not overwrite the file because it is open in another program (such as Word, Excel, or Acrobat). Close it and try again.";

fn is_file_in_use(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied || matches!(error.raw_os_error(), Some(5 | 32))
}

fn format_write_error(prefix: &str, error: &std::io::Error) -> String {
    if is_file_in_use(error) { FILE_IN_USE_HINT.to_owned() } else { format!("{prefix}: {error}") }
}

/// Writes bytes atomically via a sibling `.part` temp file and rename.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temp =
        path.with_file_name(format!("{name}.{}.{}.part", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let result = std::fs::write(&temp, bytes).and_then(|()| std::fs::rename(&temp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

fn request_path(request: &tauri::ipc::Request) -> Option<PathBuf> {
    let raw = request.headers().get("path")?.to_str().ok().filter(|s| !s.is_empty())?;
    Some(PathBuf::from(percent_encoding::percent_decode_str(raw).decode_utf8_lossy().into_owned()))
}

fn save_raw_checked(
    request: &tauri::ipc::Request,
    allowed_exts: &[&str],
    bad_body: &str,
    missing_path: &str,
    bad_ext: &str,
    what: &str,
) -> Answer<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(bad_body.into());
    };
    let path = request_path(request).ok_or(missing_path)?;
    if !path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| allowed_exts.iter().any(|ok| ext.eq_ignore_ascii_case(ok)))
    {
        return Err(bad_ext.into());
    }
    write_atomic(&path, bytes).map_err(|error| {
        if is_file_in_use(&error) {
            FILE_IN_USE_HINT.to_owned()
        } else {
            format!(
                "The {what} could not be written. If it is open in another program, close it and try again. ({error})"
            )
        }
    })
}

#[tauri::command]
pub fn save_bytes(request: tauri::ipc::Request) -> Answer<()> {
    save_raw_checked(
        &request,
        &["pdf", "xlsx", "docx", "svg", "csv", "html", "md", "hazcheck", "hazmethod"],
        "The file could not be read.",
        "Choose a file name first.",
        "Give the file a name ending in .pdf, .xlsx, .docx, .svg, .csv, .html, .md, .hazcheck, or .hazmethod.",
        "file",
    )
}

#[tauri::command]
pub fn save_pdf(request: tauri::ipc::Request) -> Answer<()> {
    save_raw_checked(
        &request,
        &["pdf"],
        "The report could not be read.",
        "Give the report a name ending in .pdf.",
        "Give the report a name ending in .pdf.",
        "PDF",
    )
}

#[tauri::command]
pub fn save_setup(current: State<Current>, path: PathBuf) -> Answer<()> {
    let text = current.with(|study| study.setup_file())?;
    write_atomic(&path, text.as_bytes())
        .map_err(|error| format_write_error("The setup file could not be written", &error))
}

#[tauri::command]
pub fn read_setup(path: PathBuf) -> Answer<String> {
    let file = std::fs::File::open(path).map_err(|error| format!("The setup file could not be read: {error}"))?;
    let cap = file.metadata().map(|m| m.len().min(LARGEST_SETUP + 1) as usize).unwrap_or(0);
    let mut bytes = Vec::with_capacity(cap);
    file.take(LARGEST_SETUP + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("The setup file could not be read: {error}"))?;
    if bytes.len() as u64 > LARGEST_SETUP {
        return Err("The setup file is too large (over 15 MB).".into());
    }
    String::from_utf8(bytes).map_err(|error| format!("The setup file could not be read: {error}"))
}

#[tauri::command]
pub async fn read_binary_file(picked: State<'_, PickedFiles>, path: PathBuf) -> Answer<tauri::ipc::Response> {
    let raw = path.to_string_lossy();
    if is_network_path(&raw) && !picked.contains(&raw) {
        return Err(
            "Network and remote PDF paths cannot be opened automatically. Pick the file on this computer instead."
                .into(),
        );
    }
    tauri::async_runtime::spawn_blocking(move || {
        if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")) {
            return Err("Only .pdf files can be opened here.".into());
        }
        let file = std::fs::File::open(&path).map_err(|error| format!("The PDF file could not be read: {error}"))?;
        let len = file.metadata().map_err(|error| format!("The PDF file could not be read: {error}"))?.len();
        if len > LARGEST_BINARY_FILE {
            return Err("The PDF file is too large (over 100 MB).".into());
        }
        let mut bytes = Vec::with_capacity(len as usize);
        file.take(LARGEST_BINARY_FILE + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("The PDF file could not be read: {error}"))?;
        if bytes.len() as u64 > LARGEST_BINARY_FILE {
            return Err("The PDF file is too large (over 100 MB).".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|error| format!("The PDF file could not be read: {error}"))?
}

#[tauri::command]
pub fn save_pid_asset(app: AppHandle, current: State<Current>, id: String, name: String, bytes: Vec<u8>) -> Answer<()> {
    current.mutate(app, |study| study.save_pid_asset(&id, &name, &bytes))
}

#[tauri::command]
pub fn load_pid_asset(current: State<Current>, id: String) -> Answer<Option<Vec<u8>>> {
    current.with(|study| study.load_pid_asset(&id)).map(|asset| asset.map(|(_name, bytes)| bytes))
}

#[tauri::command]
pub fn delete_pid_asset(app: AppHandle, current: State<Current>, id: String) -> Answer<()> {
    current.mutate(app, |study| study.delete_pid_asset(&id))
}

#[tauri::command]
pub fn secret_get(app: AppHandle, vault: State<SecretVault>, key: String) -> Answer<Option<String>> {
    vault.get(&app, &key)
}

#[tauri::command]
pub fn secret_set(app: AppHandle, vault: State<SecretVault>, key: String, value: String) -> Answer<()> {
    vault.set(&app, &key, value)
}

#[tauri::command]
pub fn secret_delete(app: AppHandle, vault: State<SecretVault>, key: String) -> Answer<()> {
    vault.delete(&app, &key)
}

#[derive(Deserialize)]
pub struct AiHttpRequest {
    url: String,
    method: String,
    headers: BTreeMap<String, String>,
    body: String,
}

#[derive(Serialize)]
pub struct AiHttpResponse {
    status: u16,
    ok: bool,
    body: String,
}

fn validate_request_url(raw: &str) -> Answer<reqwest::Url> {
    let parsed = reqwest::Url::parse(raw.trim())
        .map_err(|_| "Requests must use a valid https:// URL (or http://localhost).".to_string())?;
    if parsed.host_str().is_none() {
        return Err("Requests must include a valid host name.".into());
    }
    match parsed.scheme() {
        "https" => Ok(parsed),
        "http" => {
            let is_loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
            if is_loopback {
                Ok(parsed)
            } else {
                Err(
                    "An online address must start with https://. Only an address on this computer, such as http://localhost, may use http://."
                        .into(),
                )
            }
        }
        _ => Err("Requests must use https:// (or http://localhost for local services).".into()),
    }
}

fn ai_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            let policy = reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 10 {
                    attempt.error("The address sends on to too many others")
                } else if validate_request_url(attempt.url().as_str()).is_err() {
                    attempt.error("The address sends on to one that is not safe, so it was stopped")
                } else {
                    attempt.follow()
                }
            });
            reqwest::Client::builder()
                .timeout(AI_REQUEST_TIMEOUT)
                .redirect(policy)
                .build()
                .map_err(|error| format!("The connection could not be started: {error}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[tauri::command]
pub async fn ai_request(request: AiHttpRequest) -> Answer<AiHttpResponse> {
    let url = validate_request_url(&request.url)?;
    let method = match request.method.trim() {
        m if m.eq_ignore_ascii_case("POST") => reqwest::Method::POST,
        m if m.eq_ignore_ascii_case("PUT") => reqwest::Method::PUT,
        m if m.eq_ignore_ascii_case("PATCH") => reqwest::Method::PATCH,
        _ => return Err("Requests must use POST, PUT, or PATCH.".into()),
    };

    let mut header_map = reqwest::header::HeaderMap::with_capacity(request.headers.len());
    for (name, value) in &request.headers {
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| "The header name has a character that cannot be used.".to_string())?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|_| "The key or header value has a character that cannot be used.".to_string())?;
        header_map.insert(header_name, header_value);
    }

    let mut response = ai_client()?
        .request(method, url)
        .headers(header_map)
        .body(request.body)
        .send()
        .await
        .map_err(|error| format!("The request could not be sent: {error}"))?;

    let status = response.status().as_u16();
    let ok = response.status().is_success();
    if response.content_length().is_some_and(|len| len > LARGEST_AI_RESPONSE as u64) {
        return Err("The answer is too large (over 10 MB).".into());
    }

    let cap = response.content_length().map_or(0, |len| len as usize);
    let mut bytes = Vec::with_capacity(cap);
    while let Some(chunk) = response.chunk().await.map_err(|error| format!("The answer could not be read: {error}"))? {
        if bytes.len().saturating_add(chunk.len()) > LARGEST_AI_RESPONSE {
            return Err("The answer is too large (over 10 MB).".into());
        }
        bytes.extend_from_slice(&chunk);
    }

    Ok(AiHttpResponse { status, ok, body: String::from_utf8_lossy(&bytes).into_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_url_enforces_https_except_loopback() {
        for allowed in [
            "https://api.anthropic.com/v1/messages",
            "HTTPS://api.openai.com/v1/chat/completions",
            "https://sap.example.com/sap/opu/odata/sap/API",
            "http://localhost:11434/api/chat",
            "HTTP://LOCALHOST:8080/v1",
            "http://127.0.0.1:8080/v1/messages",
            "http://[::1]:11434/api/chat",
        ] {
            assert!(validate_request_url(allowed).is_ok(), "expected URL to be allowed: {allowed}");
        }

        for rejected in [
            "http://example.com/v1/messages",
            "http://sap.internal.corp/odata",
            "http://localhost.evil.com/v1",
            "http://127.0.0.2:8080/v1",
            "http://192.168.1.10:11434/api/chat",
            "ftp://example.com/file",
            "file:///etc/passwd",
            "not a url",
            "",
        ] {
            assert!(validate_request_url(rejected).is_err(), "expected URL to be rejected: {rejected}");
        }
    }

    #[test]
    fn formats_file_in_use_write_errors_with_clear_hint() {
        for err in [
            std::io::Error::new(std::io::ErrorKind::PermissionDenied, "access denied"),
            std::io::Error::from_raw_os_error(5),
            std::io::Error::from_raw_os_error(32),
        ] {
            assert!(is_file_in_use(&err));
            assert_eq!(format_write_error("The setup file could not be written", &err), FILE_IN_USE_HINT);
        }
        let other = std::io::Error::new(std::io::ErrorKind::NotFound, "missing");
        assert!(!is_file_in_use(&other));
        assert!(
            format_write_error("The setup file could not be written", &other)
                .starts_with("The setup file could not be written:")
        );
    }
}
