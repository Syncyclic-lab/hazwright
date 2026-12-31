//! Tauri commands for the native Room View projector window.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::Answer;

#[tauri::command]
pub fn backdrop(window: tauri::WebviewWindow) -> bool {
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
pub async fn open_room(app: AppHandle) -> Answer<()> {
    if let Some(room) = app.get_webview_window("room") {
        return room.set_focus().map_err(|error| error.to_string());
    }
    spawn_room_window(&app)
}

#[tauri::command]
pub async fn toggle_room(app: AppHandle) -> Answer<bool> {
    if let Some(room) = app.get_webview_window("room") {
        room.close().map_err(|error| error.to_string())?;
        return Ok(false);
    }
    spawn_room_window(&app)?;
    Ok(true)
}

#[tauri::command]
pub async fn set_room_fullscreen(app: AppHandle, fullscreen: bool) -> Answer<bool> {
    let Some(room) = app.get_webview_window("room") else {
        return Ok(false);
    };
    room.set_fullscreen(fullscreen).map_err(|error| error.to_string())?;
    room.is_fullscreen().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn get_room_fullscreen(app: AppHandle) -> Answer<bool> {
    let Some(room) = app.get_webview_window("room") else {
        return Ok(false);
    };
    room.is_fullscreen().map_err(|error| error.to_string())
}
