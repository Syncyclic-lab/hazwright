//! Tauri commands for the native Room View projector window and LAN Shared Room View hub.

use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::Answer;
use crate::lan_room::{LanRoomHub, LanStatus};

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

#[tauri::command]
pub fn lan_room_start(app: AppHandle, hub: State<LanRoomHub>) -> Answer<LanStatus> {
    hub.start(app)
}

#[tauri::command]
pub fn lan_room_stop(app: AppHandle, hub: State<LanRoomHub>) -> LanStatus {
    hub.stop(Some(&app))
}

#[tauri::command]
pub fn lan_room_status(hub: State<LanRoomHub>) -> LanStatus {
    hub.status()
}

#[tauri::command]
pub fn lan_room_set_control(app: AppHandle, hub: State<LanRoomHub>, client_id: Option<String>) -> LanStatus {
    hub.set_control_client(client_id, Some(&app))
}

#[tauri::command]
pub fn lan_room_kick_client(app: AppHandle, hub: State<LanRoomHub>, client_id: String) -> LanStatus {
    hub.kick_client(&client_id, Some(&app))
}

#[tauri::command]
pub fn lan_room_set_scribe_cell(app: AppHandle, hub: State<LanRoomHub>, cell: Option<String>) -> LanStatus {
    hub.set_scribe_cell(cell, Some(&app))
}

#[tauri::command]
pub fn lan_room_push_data(hub: State<LanRoomHub>, data: serde_json::Value) {
    hub.push_room_data(data);
}

#[tauri::command]
pub fn lan_room_push_history(hub: State<LanRoomHub>, history: serde_json::Value) {
    hub.push_room_history(history);
}

#[tauri::command]
pub fn lan_room_push_pid_image(hub: State<LanRoomHub>, name: Option<String>, data_url: Option<String>) {
    hub.push_pid_image(name, data_url);
}
