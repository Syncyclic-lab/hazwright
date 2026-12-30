// Without this line, Windows would open a black console window beside the program.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The thin layer between the screen and the study file.
//! Study lifecycle & edit commands live here; file/asset/secret/AI commands live
//! in `commands_io`, and Room View / LAN Shared Room commands live in `commands_room`.

mod commands_io;
mod commands_room;
mod lan_room;
mod secrets;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use hazwright_core::{Action, Error, Opened, Patch, Record, Study};
use hazwright_import::{Plan, Preview};
use lan_room::LanRoomHub;
use secrets::SecretVault;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

pub(crate) struct Current(Mutex<Option<Study>>);
#[derive(Default)]
pub(crate) struct PickedFiles(Mutex<HashSet<String>>);
pub(crate) type Answer<T> = Result<T, String>;

impl PickedFiles {
    fn record(&self, path: &str) {
        let mut guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(picked_key(path));
    }

    pub(crate) fn contains(&self, path: &str) -> bool {
        let guard = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.contains(&picked_key(path))
    }
}

fn picked_key(raw: &str) -> String {
    if cfg!(windows) { raw.to_lowercase() } else { raw.to_owned() }
}

pub(crate) fn is_network_path(raw: &str) -> bool {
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

    pub(crate) fn with<T>(&self, work: impl FnOnce(&mut Study) -> hazwright_core::Result<T>) -> Answer<T> {
        let mut current = self.lock();
        let study = current.as_mut().ok_or("Open a study first.")?;
        work(study).map_err(|error| error.to_string())
    }

    pub(crate) fn mutate<T>(
        &self,
        app: AppHandle,
        work: impl FnOnce(&mut Study) -> hazwright_core::Result<T>,
    ) -> Answer<T> {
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
            commands_io::save_bytes,
            commands_io::save_pdf,
            commands_io::save_setup,
            commands_io::read_setup,
            commands_io::read_binary_file,
            commands_io::save_pid_asset,
            commands_io::load_pid_asset,
            commands_io::delete_pid_asset,
            commands_io::secret_get,
            commands_io::secret_set,
            commands_io::secret_delete,
            commands_io::ai_request,
            export_matrix,
            import_matrix,
            commands_room::open_room,
            commands_room::toggle_room,
            commands_room::set_room_fullscreen,
            commands_room::get_room_fullscreen,
            commands_room::lan_room_start,
            commands_room::lan_room_stop,
            commands_room::lan_room_status,
            commands_room::lan_room_set_control,
            commands_room::lan_room_kick_client,
            commands_room::lan_room_set_scribe_cell,
            commands_room::lan_room_push_data,
            commands_room::lan_room_push_history,
            commands_room::lan_room_push_pid_image,
            commands_room::backdrop,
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
}
