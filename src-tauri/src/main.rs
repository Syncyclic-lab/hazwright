// Without this line, Windows would open a black console window beside the program.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The thin layer between the screen and the study file.
//! Each `#[tauri::command]` below is something the screen can call by name.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use hazwright_core::{Action, Error, Opened, Patch, Record, Study};
use hazwright_import::{Plan, Preview};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

/// The study that is open now, if any.
struct Current(Mutex<Option<Study>>);

/// The screen receives errors as plain sentences.
type Answer<T> = Result<T, String>;

impl Current {
    fn lock(&self) -> MutexGuard<'_, Option<Study>> {
        // If another command crashed while holding the lock, the file itself is still sound.
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn with<T>(&self, work: impl FnOnce(&mut Study) -> hazwright_core::Result<T>) -> Answer<T> {
        let mut current = self.lock();
        let study = current.as_mut().ok_or("Open a study first.")?;
        work(study).map_err(|error| error.to_string())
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

/// Opens the file the program was started with, such as by double-clicking a study.
/// After a screen reload it returns the study that is already open.
#[tauri::command]
fn start(current: State<Current>) -> Answer<Option<Opened>> {
    if current.lock().is_some() {
        return current.with(|study| study.load()).map(Some);
    }
    match std::env::args_os().nth(1) {
        // A full path, so the start screen can find this study again later.
        Some(path) => {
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
        None => Ok(None),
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

/// The text of a setup file for one standard HAZOP and one standard LOPA template.
#[tauri::command]
fn standard_setup(hazop: String, lopa: String) -> Answer<String> {
    hazwright_core::standard_setup(&hazop, &lopa).map_err(|error| error.to_string())
}

/// Which of these files cannot be found now, such as one on a memory stick that was
/// taken out. It is `async` so that a slow network drive does not freeze the window.
#[tauri::command]
async fn missing_files(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|path| !Path::new(path).is_file()).collect()
}

/// Largest setup file read from disk (15 MB accommodates base64 logo and letterhead).
const LARGEST_SETUP: u64 = 15_000_000;

fn normalize_path(path: &Path) -> String {
    let resolved =
        std::fs::canonicalize(path).or_else(|_| std::path::absolute(path)).unwrap_or_else(|_| path.to_path_buf());
    let text = resolved.to_string_lossy().replace('\\', "/");
    let text = text.strip_prefix("//?/").unwrap_or(&text).to_owned();
    if cfg!(windows) { text.to_lowercase() } else { text }
}

fn same_path(a: &Path, b: &Path) -> bool {
    normalize_path(a) == normalize_path(b)
}

/// Writes bytes atomically via a sibling `.part` temp file and rename.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let seq = NEXT.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_file_name(format!("{name}.{}.{seq}.part", std::process::id()));
    let result = std::fs::write(&temp, bytes).and_then(|()| std::fs::rename(&temp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

fn request_path(request: &tauri::ipc::Request) -> Option<PathBuf> {
    let raw = request.headers().get("path").and_then(|value| value.to_str().ok())?;
    if raw.is_empty() {
        return None;
    }
    Some(PathBuf::from(percent_encoding::percent_decode_str(raw).decode_utf8_lossy().into_owned()))
}

#[tauri::command]
fn open_study(current: State<Current>, path: PathBuf, passphrase: Option<String>) -> Answer<Opened> {
    if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
        return current.with(|study| study.load());
    }
    current.switch(|| Study::open_with_key(&path, passphrase.as_deref()))
}

/// Reads all records from a `.hazw` study file without replacing the currently open study.
/// Used by the 5-Year Revalidation Diff engine to compare against any prior `.hazw`.
#[tauri::command]
fn read_study_records(
    current: State<Current>,
    path: String,
    passphrase: Option<String>,
) -> Answer<Vec<Record>> {
    let path = PathBuf::from(path);
    if current.lock().as_ref().is_some_and(|study| same_path(study.path(), &path)) {
        return current.with(|study| study.load()).map(|opened| opened.records);
    }
    let key = passphrase.as_deref().filter(|secret| !secret.is_empty());
    let study = match key {
        Some(secret) => Study::open_with_key(&path, Some(secret)),
        None => Study::open(&path),
    }
    .map_err(|error| error.to_string())?;
    let opened = study.load().map_err(|error| error.to_string())?;
    Ok(opened.records)
}

/// Opens a native file dialog filtered to `.hazw` files so Revalidation Diff can pick a baseline study.
#[tauri::command]
async fn pick_hazw_file(app: AppHandle) -> Answer<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter("Hazwright study", &["hazw"])
            .blocking_pick_file();
        match picked {
            Some(file_path) => {
                let path = file_path
                    .into_path()
                    .map_err(|error| format!("The selected file could not be opened: {error}"))?;
                Ok(Some(path.display().to_string()))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|error| format!("The file picker could not finish: {error}"))?
}

/// Tidies the side file (see `Study::tidy`) after the screen has its answer,
/// so saving feels no slower.
fn tidy_later(app: AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let current = app.state::<Current>();
        // The save is already on disk. If tidying fails, the next save tries again.
        let _ = current.with(|study| study.tidy());
    });
}

#[tauri::command]
fn apply(app: AppHandle, current: State<Current>, action: Action) -> Answer<Patch> {
    let answer = current.with(|study| study.apply(action));
    tidy_later(app);
    answer
}

#[tauri::command]
fn undo(app: AppHandle, current: State<Current>) -> Answer<Patch> {
    let answer = current.with(|study| study.undo());
    tidy_later(app);
    answer
}

#[tauri::command]
fn redo(app: AppHandle, current: State<Current>) -> Answer<Patch> {
    let answer = current.with(|study| study.redo());
    tidy_later(app);
    answer
}

#[tauri::command]
fn save_draft(app: AppHandle, current: State<Current>, draft: Option<String>) -> Answer<()> {
    let answer = current.with(|study| study.save_draft(draft.as_deref()));
    tidy_later(app);
    answer
}

#[tauri::command]
fn save_copy(current: State<Current>, path: PathBuf) -> Answer<()> {
    current.with(|study| study.save_copy(&path))
}

#[tauri::command]
fn encrypt_copy(current: State<Current>, path: PathBuf, passphrase: String) -> Answer<()> {
    current.with(|study| study.encrypt_copy(&path, &passphrase))
}

/// Writes binary or text export output atomically.
/// The screen hands raw bytes over with the destination path percent-encoded in the `path` header.
#[tauri::command]
fn save_bytes(request: tauri::ipc::Request) -> Answer<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The file could not be read.".into());
    };
    let path = request_path(&request).ok_or("Choose a file name first.")?;
    let allowed = path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| {
        ["pdf", "xlsx", "docx", "svg", "csv", "html", "md", "hazcheck", "hazmethod"]
            .iter()
            .any(|ok| ext.eq_ignore_ascii_case(ok))
    });
    if !allowed {
        return Err(
            "Give the file a name ending in .pdf, .xlsx, .docx, .svg, .csv, .html, .md, .hazcheck, or .hazmethod."
                .into(),
        );
    }
    write_atomic(&path, bytes).map_err(|error| {
        format!("The file could not be written. If it is open in another program, close it and try again. ({error})")
    })
}

/// Writes the finished report. The screen builds the PDF and hands its bytes over as
/// they are, with the file name in a header, so that a long report is not turned into
/// text on the way. Only `.pdf` names are written to.
#[tauri::command]
fn save_pdf(request: tauri::ipc::Request) -> Answer<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The report could not be read.".into());
    };
    let path = request_path(&request).ok_or("Give the report a name ending in .pdf.")?;
    if !path.extension().is_some_and(|end| end.eq_ignore_ascii_case("pdf")) {
        return Err("Give the report a name ending in .pdf.".into());
    }
    write_atomic(&path, bytes).map_err(|error| {
        format!("The PDF could not be written. If it is open in another program, close it and try again. ({error})")
    })
}

/// Writes this study's settings to a file that can be loaded into another study.
#[tauri::command]
fn save_setup(current: State<Current>, path: PathBuf) -> Answer<()> {
    let text = current.with(|study| study.setup_file())?;
    write_atomic(&path, text.as_bytes()).map_err(|error| format!("The setup file could not be written: {error}"))
}

/// Reads a setup file. The study checks it when the screen sends it back as an action,
/// so loading one can be undone like any other change.
#[tauri::command]
fn read_setup(path: PathBuf) -> Answer<String> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|error| format!("The setup file could not be read: {error}"))?;
    let mut bytes = Vec::new();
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
    let answer = current.with(|study| study.import_matrix(&path));
    tidy_later(app);
    answer
}

/// Reads another program's file and says what study it would make. Nothing is written.
/// `async`, as are the commands below, so that a big file does not freeze the window.
#[tauri::command]
async fn import_preview(source: PathBuf, plan: Option<Plan>, setup: Option<String>) -> Answer<Preview> {
    tauri::async_runtime::spawn_blocking(move || hazwright_import::preview(&source, plan, setup.as_deref()))
        .await
        .map_err(|error| format!("The import could not finish: {error}"))?
}

/// Makes a new study from another program's file and opens it.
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

/// Gives the window Windows 11's "Mica" backdrop: a faint tint of the desktop behind
/// the bars and side list. It answers `false` where that is not available, and the
/// screen then keeps its solid colours.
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

/// Opens the projector window, on the second screen when there is one.
/// It is `async` because creating a window inside an ordinary command freezes on Windows.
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
    let other = room
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .find(|screen| main.as_ref().is_some_and(|main| main.position() != screen.position()));
    if let Some(screen) = other {
        // Failing to move is harmless: the person can still drag the window.
        let _ = room.set_position(*screen.position());
        let _ = room.maximize();
    }
    Ok(())
}

/// Largest PDF file read from disk for P&ID Studio (100 MB).
const LARGEST_BINARY_FILE: u64 = 100 * 1024 * 1024;
/// Largest response body accepted from an AI provider (10 MB).
const LARGEST_AI_RESPONSE: usize = 10 * 1024 * 1024;
/// Request timeout for AI provider calls (local Ollama models can take up to 2 minutes).
const AI_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

/// Reads a `.pdf` file from disk and streams its raw bytes to `pdfjs-dist`.
#[tauri::command]
async fn read_binary_file(path: PathBuf) -> Answer<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")) {
            return Err("Only .pdf files can be opened here.".into());
        }
        let file =
            std::fs::File::open(&path).map_err(|error| format!("The PDF file could not be read: {error}"))?;
        let metadata =
            file.metadata().map_err(|error| format!("The PDF file could not be read: {error}"))?;
        if metadata.len() > LARGEST_BINARY_FILE {
            return Err("The PDF file is too large (over 100 MB).".into());
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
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

/// Proxies an HTTP POST, PUT, or PATCH request to a user-configured AI provider (local Ollama,
/// LM Studio, Anthropic, OpenAI, or Gemini) or BYOK CMMS connector (SAP OData, Maximo, Jira,
/// Webhooks) to bypass WebView CORS. Never logs headers or API keys.
#[tauri::command]
async fn ai_request(request: AiHttpRequest) -> Answer<AiHttpResponse> {
    let url = request.url.trim();
    let lower_url = url.to_ascii_lowercase();
    if !lower_url.starts_with("http://") && !lower_url.starts_with("https://") {
        return Err("AI requests must use an http:// or https:// URL.".into());
    }
    let method = match request.method.trim().to_ascii_uppercase().as_str() {
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "PATCH" => reqwest::Method::PATCH,
        _ => return Err("Requests must use POST, PUT, or PATCH.".into()),
    };

    let client = reqwest::Client::builder()
        .timeout(AI_REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("The AI client could not be created: {error}"))?;

    let mut header_map = reqwest::header::HeaderMap::new();
    for (name, value) in &request.headers {
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| "One of the AI request header names is invalid.".to_string())?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|_| "One of the AI request header values is invalid.".to_string())?;
        header_map.insert(header_name, header_value);
    }

    let mut response = client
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

    let mut bytes = Vec::new();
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

    Ok(AiHttpResponse {
        status,
        ok,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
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
            // Closing the main window ends the program, so the projector window goes too.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
            // The status bar says whether the projector window is open.
            if window.label() == "room" && matches!(event, tauri::WindowEvent::Destroyed) {
                let _ = window.app_handle().emit("room-closed", ());
            }
        })
        .run(tauri::generate_context!())
        .expect("Hazwright could not start");
}
