// Without this line, Windows would open a black console window beside the program.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The thin layer between the screen and the study file.
//! Each `#[tauri::command]` below is something the screen can call by name.

mod lan_room;
mod secrets;

use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use hazwright_core::{Action, Error, Opened, Patch, Record, Study};
use hazwright_import::{Plan, Preview};
use lan_room::{LanRoomHub, LanStatus};
use secrets::SecretVault;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

const LARGEST_SETUP: u64 = 15_000_000;
const LARGEST_BINARY_FILE: u64 = 100 * 1024 * 1024;
const LARGEST_AI_RESPONSE: usize = 10 * 1024 * 1024;
const AI_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

struct Current(Mutex<Option<Study>>);
#[derive(Default)]
struct PickedFiles(Mutex<HashSet<String>>);
type Answer<T> = Result<T, String>;

impl PickedFiles {
    fn record(&self, path: &str) {
        let mut guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(picked_key(path));
    }

    fn contains(&self, path: &str) -> bool {
        let guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.contains(&picked_key(path))
    }
}

fn picked_key(raw: &str) -> String {
    if cfg!(windows) { raw.to_lowercase() } else { raw.to_owned() }
}

fn is_network_path(raw: &str) -> bool {
    let lower = raw.trim_start().to_ascii_lowercase();
    if lower.starts_with("smb://")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ftp://")
        || lower.starts_with("file://")
    {
        return true;
    }
    let normalized = lower.replace('/', "\\");
    normalized.starts_with("\\\\") || normalized.starts_with("\\\\?\\unc\\") || normalized.starts_with("\\??\\unc\\")
}

impl Current {
    fn lock(&self) -> MutexGuard<'_, Option<Study>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn with<T>(&self, work: impl FnOnce(&mut Study) -> hazwright_core::Result<T>) -> Answer<T> {
        let mut current = self.lock();
        let study = current.as_mut().ok_or("Open a study first.")?;
        work(study).map_err(|error| error.to_string())
    }

    fn mutate<T>(&self, app: AppHandle, work: impl FnOnce(&mut Study) -> hazwright_core::Result<T>) -> Answer<T> {
        let answer = self.with(work);
        tauri::async_runtime::spawn_blocking(move || {
            let _ = app.state::<Current>().with(|study| study.tidy());
        });
        answer
    }

    /// Switches to another study. If it cannot be opened, the current one stays open.
    fn switch(&self, open: impl FnOnce() -> hazwright_core::Result<Study>) -> Answer<Opened> {
        let mut current = self.lock();
        let study = open().map_err(|error| error.to_string())?;
        let opened = study.load().map_err(|error| error.to_string())?;
        *current = Some(study);
        Ok(opened)
    }
}

fn normalize_path(path: &Path) -> String {
    let resolved =
        std::fs::canonicalize(path).or_else(|_| std::path::absolute(path)).unwrap_or_else(|_| path.to_path_buf());
    let text = resolved.to_string_lossy().replace('\\', "/");
    let text = text.strip_prefix("//?/").unwrap_or(&text);
    if cfg!(windows) { text.to_lowercase() } else { text.to_owned() }
}

fn same_path(a: &Path, b: &Path) -> bool {
    normalize_path(a) == normalize_path(b)
}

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

#[tauri::command]
fn start(current: State<Current>) -> Answer<Option<Opened>> {
    if current.lock().is_some() {
        return current.with(|study| study.load()).map(Some);
    }
    let Some(path) = std::env::args_os().nth(1) else { return Ok(None) };
    let path = std::path::absolute(&path).unwrap_or_else(|_| path.into());
    let mut lock = current.lock();
    match Study::open(&path) {
        Ok(study) => {
            let opened = study.load().map_err(|error| error.to_string())?;
            *lock = Some(study);
            Ok(Some(opened))
        }
        Err(Error::PassphraseRequired) => Err(format!("PassphraseRequired:{}", path.display())),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn create_study(
    app: AppHandle,
    current: State<Current>,
    hub: State<LanRoomHub>,
    path: PathBuf,
    title: String,
    setup: Option<String>,
    passphrase: Option<String>,
) -> Answer<Opened> {
    let switching = !current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path));
    let key = passphrase.as_deref().filter(|secret| !secret.is_empty());
    let opened = current.switch(|| match (&setup, key) {
        (Some(setup), Some(key)) => Study::create_encrypted_with_setup(&path, &title, setup, key),
        (Some(setup), None) => Study::create_with_setup(&path, &title, setup),
        (None, Some(key)) => Study::create_encrypted(&path, &title, key),
        (None, None) => Study::create(&path, &title),
    })?;
    if switching {
        hub.stop(Some(&app));
    }
    Ok(opened)
}

#[tauri::command]
fn standard_setup(hazop: String, lopa: String) -> Answer<String> {
    hazwright_core::standard_setup(&hazop, &lopa).map_err(|error| error.to_string())
}

#[tauri::command]
async fn missing_files(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|path| !Path::new(path).is_file()).collect()
}

#[tauri::command]
fn open_study(
    app: AppHandle,
    current: State<Current>,
    hub: State<LanRoomHub>,
    path: PathBuf,
    passphrase: Option<String>,
) -> Answer<Opened> {
    if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
        return current.with(|study| study.load());
    }
    let opened = current.switch(|| Study::open_with_key(&path, passphrase.as_deref()))?;
    hub.stop(Some(&app));
    Ok(opened)
}

#[tauri::command]
fn read_study_records(current: State<Current>, path: String, passphrase: Option<String>) -> Answer<Vec<Record>> {
    let path = PathBuf::from(path);
    if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
        return current.with(|study| study.load()).map(|opened| opened.records);
    }
    Study::open_readonly(&path, passphrase.as_deref()).map_err(|error| error.to_string())
}

#[tauri::command]
fn recover_damaged_copy(source: String, target: String, passphrase: Option<String>) -> Answer<()> {
    let source_path = PathBuf::from(source);
    let target_path = PathBuf::from(target);
    if same_path(&source_path, &target_path) {
        return Err("Choose a different file name so the original file is not overwritten.".into());
    }
    Study::recover_damaged_copy(&source_path, &target_path, passphrase.as_deref()).map_err(|error| error.to_string())
}

#[tauri::command]
async fn pick_hazw_file(app: AppHandle) -> Answer<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        match app.dialog().file().add_filter("Hazwright study", &["hazw"]).blocking_pick_file() {
            Some(file_path) => file_path
                .into_path()
                .map(|path| Some(path.display().to_string()))
                .map_err(|error| format!("The selected file could not be opened: {error}")),
            None => Ok(None),
        }
    })
    .await
    .map_err(|error| format!("The file picker could not finish: {error}"))?
}

#[tauri::command]
async fn pick_pdf_files(app: AppHandle) -> Answer<Option<Vec<String>>> {
    tauri::async_runtime::spawn_blocking(move || {
        match app.dialog().file().add_filter("PDF drawings", &["pdf"]).blocking_pick_files() {
            Some(file_paths) => {
                let mut paths = Vec::with_capacity(file_paths.len());
                let picked = app.state::<PickedFiles>();
                for file_path in file_paths {
                    let path = file_path
                        .into_path()
                        .map_err(|error| format!("The selected file could not be opened: {error}"))?;
                    let text = path.display().to_string();
                    picked.record(&text);
                    paths.push(text);
                }
                Ok(Some(paths))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|error| format!("The file picker could not finish: {error}"))?
}

#[tauri::command]
fn apply(app: AppHandle, current: State<Current>, action: Action) -> Answer<Patch> {
    current.mutate(app, |study| study.apply(action))
}

#[tauri::command]
fn undo(app: AppHandle, current: State<Current>) -> Answer<Patch> {
    current.mutate(app, |study| study.undo())
}

#[tauri::command]
fn redo(app: AppHandle, current: State<Current>) -> Answer<Patch> {
    current.mutate(app, |study| study.redo())
}

#[tauri::command]
fn clear_history(app: AppHandle, current: State<Current>) -> Answer<Opened> {
    current.mutate(app, |study| {
        study.clear_history()?;
        study.load()
    })
}

#[tauri::command]
fn save_draft(app: AppHandle, current: State<Current>, draft: Option<String>) -> Answer<()> {
    current.mutate(app, |study| study.save_draft(draft.as_deref()))
}

#[tauri::command]
fn save_copy(current: State<Current>, path: PathBuf) -> Answer<()> {
    current.with(|study| study.save_copy(&path))
}

#[tauri::command]
fn encrypt_copy(current: State<Current>, path: PathBuf, passphrase: String) -> Answer<()> {
    current.with(|study| study.encrypt_copy(&path, &passphrase))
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
fn save_bytes(request: tauri::ipc::Request) -> Answer<()> {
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
fn save_pdf(request: tauri::ipc::Request) -> Answer<()> {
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
fn save_setup(current: State<Current>, path: PathBuf) -> Answer<()> {
    let text = current.with(|study| study.setup_file())?;
    write_atomic(&path, text.as_bytes())
        .map_err(|error| format_write_error("The setup file could not be written", &error))
}

#[tauri::command]
fn read_setup(path: PathBuf) -> Answer<String> {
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
fn export_matrix(current: State<Current>, path: PathBuf) -> Answer<()> {
    current.with(|study| study.export_matrix(&path))
}

#[tauri::command]
fn import_matrix(app: AppHandle, current: State<Current>, path: PathBuf) -> Answer<Patch> {
    current.mutate(app, |study| study.import_matrix(&path))
}

#[tauri::command]
async fn import_preview(source: PathBuf, plan: Option<Plan>, setup: Option<String>) -> Answer<Preview> {
    tauri::async_runtime::spawn_blocking(move || hazwright_import::preview(&source, plan, setup.as_deref()))
        .await
        .map_err(|error| format!("The import could not finish: {error}"))?
}

#[tauri::command]
async fn import_create(
    app: AppHandle,
    source: PathBuf,
    plan: Option<Plan>,
    setup: Option<String>,
    path: PathBuf,
    title: String,
) -> Answer<Opened> {
    tauri::async_runtime::spawn_blocking(move || {
        let current = app.state::<Current>();
        if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
            return Err("Close this study before replacing it, or choose another file name.".into());
        }
        let made = hazwright_import::create(&source, plan, setup.as_deref(), &path, &title)?;
        *current.lock() = Some(made.study);
        app.state::<LanRoomHub>().stop(Some(&app));
        Ok(made.opened)
    })
    .await
    .map_err(|error| format!("The import could not finish: {error}"))?
}

#[tauri::command]
fn backdrop(window: tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        window_vibrancy::apply_mica(&window, Some(false)).is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        false
    }
}

fn spawn_room_window(app: &AppHandle) -> Answer<()> {
    let mut builder = WebviewWindowBuilder::new(app, "room", WebviewUrl::App("index.html#room".into()))
        .title("Hazwright Room view")
        .inner_size(1280.0, 720.0)
        .browser_accelerator_keys(false);
    if let Some(args) = app.config().app.windows.first().and_then(|w| w.additional_browser_args.as_deref()) {
        builder = builder.additional_browser_args(args);
    }
    let room = builder.build().map_err(|error| error.to_string())?;
    let main = app.get_webview_window("main").and_then(|window| window.current_monitor().ok().flatten());
    if let Some(screen) = room
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .find(|screen| main.as_ref().is_some_and(|main| main.position() != screen.position()))
    {
        let _ = room.set_position(*screen.position());
        let _ = room.maximize();
    }
    Ok(())
}

#[tauri::command]
async fn open_room(app: AppHandle) -> Answer<()> {
    if let Some(room) = app.get_webview_window("room") {
        return room.set_focus().map_err(|error| error.to_string());
    }
    spawn_room_window(&app)
}

#[tauri::command]
async fn toggle_room(app: AppHandle) -> Answer<bool> {
    if let Some(room) = app.get_webview_window("room") {
        room.close().map_err(|error| error.to_string())?;
        return Ok(false);
    }
    spawn_room_window(&app)?;
    Ok(true)
}

#[tauri::command]
async fn set_room_fullscreen(app: AppHandle, fullscreen: bool) -> Answer<bool> {
    let Some(room) = app.get_webview_window("room") else {
        return Ok(false);
    };
    room.set_fullscreen(fullscreen).map_err(|error| error.to_string())?;
    room.is_fullscreen().map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_room_fullscreen(app: AppHandle) -> Answer<bool> {
    let Some(room) = app.get_webview_window("room") else {
        return Ok(false);
    };
    room.is_fullscreen().map_err(|error| error.to_string())
}

#[tauri::command]
async fn read_binary_file(picked: State<'_, PickedFiles>, path: PathBuf) -> Answer<tauri::ipc::Response> {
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
fn save_pid_asset(app: AppHandle, current: State<Current>, id: String, name: String, bytes: Vec<u8>) -> Answer<()> {
    current.mutate(app, |study| study.save_pid_asset(&id, &name, &bytes))
}

#[tauri::command]
fn load_pid_asset(current: State<Current>, id: String) -> Answer<Option<Vec<u8>>> {
    current.with(|study| study.load_pid_asset(&id)).map(|asset| asset.map(|(_name, bytes)| bytes))
}

#[tauri::command]
fn delete_pid_asset(app: AppHandle, current: State<Current>, id: String) -> Answer<()> {
    current.mutate(app, |study| study.delete_pid_asset(&id))
}

#[tauri::command]
fn secret_get(app: AppHandle, vault: State<SecretVault>, key: String) -> Answer<Option<String>> {
    vault.get(&app, &key)
}

#[tauri::command]
fn secret_set(app: AppHandle, vault: State<SecretVault>, key: String, value: String) -> Answer<()> {
    vault.set(&app, &key, value)
}

#[tauri::command]
fn secret_delete(app: AppHandle, vault: State<SecretVault>, key: String) -> Answer<()> {
    vault.delete(&app, &key)
}

#[derive(Deserialize)]
struct AiHttpRequest {
    url: String,
    method: String,
    headers: BTreeMap<String, String>,
    body: String,
}

#[derive(Serialize)]
struct AiHttpResponse {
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
                    "Unencrypted http:// requests are only allowed for localhost, 127.0.0.1, or [::1]. Use https:// for remote servers."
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
                    attempt.error("Too many redirects")
                } else if validate_request_url(attempt.url().as_str()).is_err() {
                    attempt.error("Redirect to an unencrypted or disallowed URL was blocked")
                } else {
                    attempt.follow()
                }
            });
            reqwest::Client::builder()
                .timeout(AI_REQUEST_TIMEOUT)
                .redirect(policy)
                .build()
                .map_err(|error| format!("The AI client could not be created: {error}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[tauri::command]
async fn ai_request(request: AiHttpRequest) -> Answer<AiHttpResponse> {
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
            .map_err(|_| "One of the AI request header names is invalid.".to_string())?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|_| "One of the AI request header values is invalid.".to_string())?;
        header_map.insert(header_name, header_value);
    }

    let mut response = ai_client()?
        .request(method, url)
        .headers(header_map)
        .body(request.body)
        .send()
        .await
        .map_err(|error| format!("The AI request failed: {error}"))?;

    let status = response.status().as_u16();
    let ok = response.status().is_success();
    if response.content_length().is_some_and(|len| len > LARGEST_AI_RESPONSE as u64) {
        return Err("The AI response is too large (over 10 MB).".into());
    }

    let cap = response.content_length().map_or(0, |len| len as usize);
    let mut bytes = Vec::with_capacity(cap);
    while let Some(chunk) =
        response.chunk().await.map_err(|error| format!("The AI response could not be read: {error}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > LARGEST_AI_RESPONSE {
            return Err("The AI response is too large (over 10 MB).".into());
        }
        bytes.extend_from_slice(&chunk);
    }

    Ok(AiHttpResponse { status, ok, body: String::from_utf8_lossy(&bytes).into_owned() })
}

#[cfg(target_os = "windows")]
fn disable_browser_accelerator_keys(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;
    let _ = window.with_webview(|wv| unsafe {
        if let Ok(core) = wv.controller().CoreWebView2()
            && let Ok(settings) = core.Settings()
            && let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>()
        {
            let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
        }
    });
}

#[tauri::command]
fn lan_room_start(app: AppHandle, hub: State<LanRoomHub>) -> Answer<LanStatus> {
    hub.start(app)
}

#[tauri::command]
fn lan_room_stop(app: AppHandle, hub: State<LanRoomHub>) -> LanStatus {
    hub.stop(Some(&app))
}

#[tauri::command]
fn lan_room_status(hub: State<LanRoomHub>) -> LanStatus {
    hub.status()
}

#[tauri::command]
fn lan_room_set_control(app: AppHandle, hub: State<LanRoomHub>, client_id: Option<String>) -> LanStatus {
    hub.set_control_client(client_id, Some(&app))
}

#[tauri::command]
fn lan_room_kick_client(app: AppHandle, hub: State<LanRoomHub>, client_id: String) -> LanStatus {
    hub.kick_client(&client_id, Some(&app))
}

#[tauri::command]
fn lan_room_set_scribe_cell(app: AppHandle, hub: State<LanRoomHub>, cell: Option<String>) -> LanStatus {
    hub.set_scribe_cell(cell, Some(&app))
}

#[tauri::command]
fn lan_room_push_data(hub: State<LanRoomHub>, data: serde_json::Value) {
    hub.push_room_data(data);
}

#[tauri::command]
fn lan_room_push_history(hub: State<LanRoomHub>, history: serde_json::Value) {
    hub.push_room_history(history);
}

#[tauri::command]
fn lan_room_push_pid_image(hub: State<LanRoomHub>, name: Option<String>, data_url: Option<String>) {
    hub.push_pid_image(name, data_url);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Current(Mutex::new(None)))
        .manage(PickedFiles::default())
        .manage(SecretVault::default())
        .manage(LanRoomHub::default())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                disable_browser_accelerator_keys(&window);
            }
            #[cfg(not(target_os = "windows"))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start,
            create_study,
            open_study,
            read_study_records,
            recover_damaged_copy,
            pick_hazw_file,
            pick_pdf_files,
            apply,
            undo,
            redo,
            clear_history,
            save_draft,
            save_copy,
            encrypt_copy,
            save_bytes,
            save_pdf,
            save_setup,
            read_setup,
            read_binary_file,
            save_pid_asset,
            load_pid_asset,
            delete_pid_asset,
            secret_get,
            secret_set,
            secret_delete,
            ai_request,
            export_matrix,
            import_matrix,
            open_room,
            toggle_room,
            set_room_fullscreen,
            get_room_fullscreen,
            lan_room_start,
            lan_room_stop,
            lan_room_status,
            lan_room_set_control,
            lan_room_kick_client,
            lan_room_set_scribe_cell,
            lan_room_push_data,
            lan_room_push_history,
            lan_room_push_pid_image,
            backdrop,
            missing_files,
            standard_setup,
            import_preview,
            import_create
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                match window.label() {
                    "main" => {
                        window.app_handle().state::<LanRoomHub>().stop(None);
                        window.app_handle().exit(0);
                    }
                    "room" => _ = window.app_handle().emit("room-closed", ()),
                    _ => {}
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Hazwright could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_network_and_unc_paths() {
        for blocked in [
            r"\\evil-server\share\pid.pdf",
            r"\\?\UNC\evil-server\share\pid.pdf",
            r"\??\UNC\evil-server\share\pid.pdf",
            r"\/server\share\a.pdf",
            r"/\server\share\a.pdf",
            "//?/UNC/evil-server/share/pid.pdf",
            "/??/UNC/evil-server/share/pid.pdf",
            "//evil-server/share/pid.pdf",
            "smb://fileserver/drawings/pid.pdf",
            "SMB://fileserver/drawings/pid.pdf",
            "ftp://fileserver/drawings/pid.pdf",
            "http://example.com/pid.pdf",
            "https://example.com/pid.pdf",
            "file://server/share/pid.pdf",
            "  \\\\server\\share\\pid.pdf",
            "  \\/server\\share\\a.pdf",
            "  /\\server\\share\\a.pdf",
        ] {
            assert!(is_network_path(blocked), "expected network path to be detected: {blocked}");
        }

        for local in [
            r"C:\Drawings\unit-100.pdf",
            r"D:\PHA\P&ID\sheet1.pdf",
            "/home/engineer/drawings/unit-100.pdf",
            "drawings/unit-100.pdf",
        ] {
            assert!(!is_network_path(local), "expected local path to be allowed: {local}");
        }
    }

    #[test]
    fn picked_files_tracks_explicitly_chosen_paths() {
        let picked = PickedFiles::default();
        let unc = r"\\plant-nas\pha\pid-01.pdf";
        assert!(!picked.contains(unc));
        picked.record(unc);
        assert!(picked.contains(unc));
        assert!(!picked.contains(r"\\plant-nas\pha\pid-02.pdf"));
    }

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
