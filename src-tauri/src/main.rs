// Without this line, Windows would open a black console window beside the program.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The thin layer between the screen and the study file.
//! Each `#[tauri::command]` below is something the screen can call by name.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use hazwright_core::{Action, Error, Opened, Patch, Record, Study};
use hazwright_import::{Plan, Preview};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

const LARGEST_SETUP: u64 = 15_000_000;
const LARGEST_BINARY_FILE: u64 = 100 * 1024 * 1024;
const LARGEST_AI_RESPONSE: usize = 10 * 1024 * 1024;
const AI_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

struct Current(Mutex<Option<Study>>);
type Answer<T> = Result<T, String>;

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

/// Writes bytes atomically via a sibling `.part` temp file and rename.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temp = path.with_file_name(format!("{name}.{}.{}.part", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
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
    current: State<Current>,
    path: PathBuf,
    title: String,
    setup: Option<String>,
    passphrase: Option<String>,
) -> Answer<Opened> {
    let key = passphrase.as_deref().filter(|secret| !secret.is_empty());
    current.switch(|| match (&setup, key) {
        (Some(setup), Some(key)) => Study::create_encrypted_with_setup(&path, &title, setup, key),
        (Some(setup), None) => Study::create_with_setup(&path, &title, setup),
        (None, Some(key)) => Study::create_encrypted(&path, &title, key),
        (None, None) => Study::create(&path, &title),
    })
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
fn open_study(current: State<Current>, path: PathBuf, passphrase: Option<String>) -> Answer<Opened> {
    if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
        return current.with(|study| study.load());
    }
    current.switch(|| Study::open_with_key(&path, passphrase.as_deref()))
}

#[tauri::command]
fn read_study_records(current: State<Current>, path: String, passphrase: Option<String>) -> Answer<Vec<Record>> {
    let path = PathBuf::from(path);
    if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
        return current.with(|study| study.load()).map(|opened| opened.records);
    }
    Study::open_with_key(&path, passphrase.as_deref())
        .and_then(|study| study.load())
        .map(|opened| opened.records)
        .map_err(|error| error.to_string())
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
        format!("The {what} could not be written. If it is open in another program, close it and try again. ({error})")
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
    write_atomic(&path, text.as_bytes()).map_err(|error| format!("The setup file could not be written: {error}"))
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

#[tauri::command]
async fn open_room(app: AppHandle) -> Answer<()> {
    if let Some(room) = app.get_webview_window("room") {
        return room.set_focus().map_err(|error| error.to_string());
    }
    let room = WebviewWindowBuilder::new(&app, "room", WebviewUrl::App("index.html#room".into()))
        .title("Hazwright Room view")
        .inner_size(1280.0, 720.0)
        .build()
        .map_err(|error| error.to_string())?;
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
async fn read_binary_file(path: PathBuf) -> Answer<tauri::ipc::Response> {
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

fn ai_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(AI_REQUEST_TIMEOUT)
                .build()
                .map_err(|error| format!("The AI client could not be created: {error}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[tauri::command]
async fn ai_request(request: AiHttpRequest) -> Answer<AiHttpResponse> {
    let url = request.url.trim();
    if !url.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("http://"))
        && !url.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://"))
    {
        return Err("AI requests must use an http:// or https:// URL.".into());
    }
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
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("The AI response could not be read: {error}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > LARGEST_AI_RESPONSE {
            return Err("The AI response is too large (over 10 MB).".into());
        }
        bytes.extend_from_slice(&chunk);
    }

    Ok(AiHttpResponse { status, ok, body: String::from_utf8_lossy(&bytes).into_owned() })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Current(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            start,
            create_study,
            open_study,
            read_study_records,
            pick_hazw_file,
            apply,
            undo,
            redo,
            save_draft,
            save_copy,
            encrypt_copy,
            save_bytes,
            save_pdf,
            save_setup,
            read_setup,
            read_binary_file,
            ai_request,
            export_matrix,
            import_matrix,
            open_room,
            backdrop,
            missing_files,
            standard_setup,
            import_preview,
            import_create
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                match window.label() {
                    "main" => window.app_handle().exit(0),
                    "room" => _ = window.app_handle().emit("room-closed", ()),
                    _ => {}
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Hazwright could not start");
}
