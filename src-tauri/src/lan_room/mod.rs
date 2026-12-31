//! Offline LAN Shared Room View server with CSPRNG PIN join, rate limiting,
//! live personalized SSE broadcast, single-facilitator control handoff,
//! per-cell & scribe edit locking, and strict bounds (Tasks 4, 5, 6, 7).
//!
//! Uses Rust's standard library (`std::net`) plus `getrandom` so it stays
//! 100% offline and keeps the scribe's PC as the sole authority writing `.hazw`.

mod auth;
mod http;
mod server;

use std::collections::HashMap;
use std::net::{IpAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use hazwright_core::{Action, Patch};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::Current;

use self::auth::{detect_lan_ipv4, generate_pin};
use self::http::write_json;
use self::server::handle_connection;

const LOCK_TTL: Duration = Duration::from_secs(30);
const CLIENT_IDLE_TTL: Duration = Duration::from_secs(60);
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
const MAX_FAILS_BEFORE_BLOCK: usize = 6;
const GLOBAL_FAILS_BEFORE_PIN_ROTATE: u32 = 50;
const MAX_CONNECTIONS: usize = 32;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanClientInfo {
    pub client_id: String,
    pub name: String,
    pub connected_at_ms: u64,
    pub has_control: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanCellLock {
    pub cell_key: String,
    pub client_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanStatus {
    pub seq: u64,
    pub running: bool,
    pub port: Option<u16>,
    pub lan_url: Option<String>,
    pub local_url: Option<String>,
    pub pin: Option<String>,
    pub control_granted: bool,
    pub control_client_id: Option<String>,
    pub scribe_cell: Option<String>,
    pub clients: Vec<LanClientInfo>,
    pub locks: Vec<LanCellLock>,
}

struct LockRecord {
    pub client_id: String,
    pub name: String,
    pub expires_at: Instant,
}

struct ClientSession {
    pub client_id: String,
    pub name: String,
    pub connected_at_ms: u64,
    pub sse_count: usize,
    pub last_seen: Instant,
}

struct Subscriber {
    pub client_id: String,
    pub tx: Sender<String>,
}

struct HubInner {
    pub status_seq: u64,
    pub running: bool,
    pub port: Option<u16>,
    pub lan_ip: Option<String>,
    pub pin: Option<String>,
    /// At most one connected participant holds control at any time.
    pub control_client_id: Option<String>,
    /// Cell currently open for editing by the scribe (blocked from remote locks/edits).
    pub scribe_cell: Option<String>,
    /// Map from bearer token -> ClientSession
    pub tokens: HashMap<String, ClientSession>,
    /// Active per-cell exclusive locks (auto-expire after LOCK_TTL)
    pub locks: HashMap<String, LockRecord>,
    /// Latest RoomData JSON pushed by the scribe's UI
    pub room_data: Value,
    /// Latest Room history JSON pushed by the scribe's UI
    pub room_history: Value,
    /// Latest rendered highlighted P&ID PNG data URL for the active node
    pub pid_image_name: Option<String>,
    pub pid_image_data_url: Option<String>,
    /// Active SSE subscriber channels tagged with their client_id
    pub subscribers: Vec<Subscriber>,
    /// Per-IP failed join timestamps and lockout deadlines (C5)
    pub failed_by_ip: HashMap<IpAddr, Vec<Instant>>,
    pub blocked_until_by_ip: HashMap<IpAddr, Instant>,
    /// Total failed/refused join attempts since last PIN generation (rotates PIN at 50)
    pub total_failed_pins: u32,
    /// Stop flag shared with the accept loop
    pub stop_flag: Option<Arc<AtomicBool>>,
}

impl Default for HubInner {
    fn default() -> Self {
        Self {
            status_seq: 0,
            running: false,
            port: None,
            lan_ip: None,
            pin: None,
            control_client_id: None,
            scribe_cell: None,
            tokens: HashMap::new(),
            locks: HashMap::new(),
            room_data: Value::Null,
            room_history: Value::Null,
            pid_image_name: None,
            pid_image_data_url: None,
            subscribers: Vec::new(),
            failed_by_ip: HashMap::new(),
            blocked_until_by_ip: HashMap::new(),
            total_failed_pins: 0,
            stop_flag: None,
        }
    }
}

impl HubInner {
    fn prune_locks(&mut self) {
        let now = Instant::now();
        self.locks.retain(|_, lock| lock.expires_at > now);
    }

    fn prune_clients(&mut self) -> bool {
        let now = Instant::now();
        let before = self.tokens.len();
        self.tokens.retain(|_, sess| sess.sse_count > 0 || now.duration_since(sess.last_seen) <= CLIENT_IDLE_TTL);
        if self.tokens.len() == before {
            return false;
        }
        let active_ids: std::collections::HashSet<&str> = self.tokens.values().map(|c| c.client_id.as_str()).collect();
        if let Some(ref ctrl) = self.control_client_id
            && !active_ids.contains(ctrl.as_str())
        {
            self.control_client_id = None;
        }
        self.locks.retain(|_, lock| active_ids.contains(lock.client_id.as_str()));
        true
    }

    fn controller_name(&self) -> Option<String> {
        let cid = self.control_client_id.as_deref()?;
        self.tokens.values().find(|c| c.client_id == cid).map(|c| c.name.clone())
    }

    fn status(&mut self) -> LanStatus {
        self.prune_clients();
        self.prune_locks();
        let ctrl_id = self.control_client_id.clone();
        let mut clients: Vec<LanClientInfo> = self
            .tokens
            .values()
            .map(|c| LanClientInfo {
                client_id: c.client_id.clone(),
                name: c.name.clone(),
                connected_at_ms: c.connected_at_ms,
                has_control: ctrl_id.as_deref() == Some(c.client_id.as_str()),
            })
            .collect();
        clients.sort_by_key(|c| c.connected_at_ms);
        let locks = self
            .locks
            .iter()
            .map(|(cell_key, l)| LanCellLock {
                cell_key: cell_key.clone(),
                client_id: l.client_id.clone(),
                name: l.name.clone(),
            })
            .collect();
        let lan_url = match (self.running, self.port, &self.lan_ip) {
            (true, Some(p), Some(ip)) => Some(format!("http://{ip}:{p}")),
            _ => None,
        };
        let local_url = match (self.running, self.port) {
            (true, Some(p)) => Some(format!("http://127.0.0.1:{p}")),
            _ => None,
        };
        self.status_seq += 1;
        LanStatus {
            seq: self.status_seq,
            running: self.running,
            port: self.port,
            lan_url,
            local_url,
            pin: self.pin.clone(),
            control_granted: ctrl_id.is_some(),
            control_client_id: ctrl_id,
            scribe_cell: self.scribe_cell.clone(),
            clients,
            locks,
        }
    }

    fn snapshot_for(&mut self, client_id: Option<&str>) -> Value {
        self.prune_clients();
        self.prune_locks();
        let locks: Vec<LanCellLock> = self
            .locks
            .iter()
            .map(|(cell_key, l)| LanCellLock {
                cell_key: cell_key.clone(),
                client_id: l.client_id.clone(),
                name: l.name.clone(),
            })
            .collect();
        let is_controller = match (client_id, self.control_client_id.as_deref()) {
            (Some(cid), Some(ctrl)) => cid == ctrl,
            _ => false,
        };
        json!({
            "controlGranted": is_controller,
            "controllerName": self.controller_name(),
            "scribeCell": self.scribe_cell,
            "roomData": self.room_data,
            "history": self.room_history,
            "pidImageName": self.pid_image_name,
            "pidImageDataUrl": self.pid_image_data_url,
            "locks": locks,
        })
    }

    fn broadcast_state(&mut self) {
        self.prune_clients();
        self.prune_locks();
        let locks: Vec<LanCellLock> = self
            .locks
            .iter()
            .map(|(cell_key, l)| LanCellLock {
                cell_key: cell_key.clone(),
                client_id: l.client_id.clone(),
                name: l.name.clone(),
            })
            .collect();
        let controller_name = self.controller_name();
        let ctrl_id = self.control_client_id.clone();
        let scribe_cell = self.scribe_cell.clone();
        let room_data = self.room_data.clone();
        let room_history = self.room_history.clone();
        let pid_name = self.pid_image_name.clone();
        let pid_url = self.pid_image_data_url.clone();

        self.subscribers.retain(|sub| {
            let is_controller = ctrl_id.as_deref() == Some(sub.client_id.as_str());
            let payload = json!({
                "controlGranted": is_controller,
                "controllerName": controller_name,
                "scribeCell": scribe_cell,
                "roomData": room_data,
                "history": room_history,
                "pidImageName": pid_name,
                "pidImageDataUrl": pid_url,
                "locks": locks,
            })
            .to_string();
            sub.tx.send(payload).is_ok()
        });
    }
}

#[derive(Clone, Default)]
pub struct LanRoomHub {
    inner: Arc<Mutex<HubInner>>,
    active_connections: Arc<AtomicUsize>,
}

struct ConnGuard(Arc<AtomicUsize>);
impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

struct SseGuard {
    pub hub: LanRoomHub,
    pub token: String,
    pub bridge: RuntimeBridge,
}

impl Drop for SseGuard {
    fn drop(&mut self) {
        let status = {
            let mut guard = self.hub.inner.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(sess) = guard.tokens.get_mut(&self.token) {
                sess.sse_count = sess.sse_count.saturating_sub(1);
                sess.last_seen = Instant::now();
            }
            guard.status()
        };
        self.bridge.emit_status(&status);
    }
}

#[derive(Clone)]
enum RuntimeBridge {
    Tauri(AppHandle),
    #[cfg(test)]
    TestOnly,
}

impl RuntimeBridge {
    fn emit_status(&self, status: &LanStatus) {
        match self {
            RuntimeBridge::Tauri(app) => {
                let _ = app.emit("lan-room-status", status);
            }
            #[cfg(test)]
            RuntimeBridge::TestOnly => {}
        }
    }

    fn emit_command(&self, cmd: &Value) {
        match self {
            RuntimeBridge::Tauri(app) => {
                let _ = app.emit("lan-room-command", cmd);
            }
            #[cfg(test)]
            RuntimeBridge::TestOnly => {}
        }
    }

    fn apply_remote_action(&self, action: Action) -> Result<Patch, String> {
        match self {
            RuntimeBridge::Tauri(app) => {
                let current = app.state::<Current>();
                let patch = current.mutate(app.clone(), |study| study.apply(action))?;
                let _ = app.emit("lan-study-patch", &patch);
                Ok(patch)
            }
            #[cfg(test)]
            RuntimeBridge::TestOnly => Err("No live study attached in unit test mode.".into()),
        }
    }
}

impl LanRoomHub {
    pub fn start(&self, app: AppHandle) -> Result<LanStatus, String> {
        self.start_with_bridge(RuntimeBridge::Tauri(app))
    }

    fn start_with_bridge(&self, bridge: RuntimeBridge) -> Result<LanStatus, String> {
        {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if guard.running {
                return Ok(guard.status());
            }
        }
        let pin = generate_pin()?;
        let listener = TcpListener::bind("0.0.0.0:0").map_err(|e| format!("Could not start LAN server: {e}"))?;
        let port = listener.local_addr().map_err(|e| format!("Could not read LAN server port: {e}"))?.port();
        listener.set_nonblocking(false).map_err(|e| format!("Could not configure LAN listener: {e}"))?;

        let stop = Arc::new(AtomicBool::new(false));
        let status = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.running = true;
            guard.port = Some(port);
            guard.lan_ip = detect_lan_ipv4();
            guard.pin = Some(pin);
            guard.control_client_id = None;
            guard.scribe_cell = None;
            guard.tokens.clear();
            guard.locks.clear();
            guard.subscribers.clear();
            guard.failed_by_ip.clear();
            guard.blocked_until_by_ip.clear();
            guard.total_failed_pins = 0;
            guard.stop_flag = Some(Arc::clone(&stop));
            guard.status()
        };
        bridge.emit_status(&status);

        let hub = self.clone();
        let bridge_clone = bridge.clone();
        thread::spawn(move || {
            for incoming in listener.incoming() {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                if let Ok(mut stream) = incoming {
                    let prev = hub.active_connections.fetch_add(1, Ordering::Relaxed);
                    if prev >= MAX_CONNECTIONS {
                        hub.active_connections.fetch_sub(1, Ordering::Relaxed);
                        write_json(&mut stream, "503 Service Unavailable", &json!({ "error": "Too many connections" }));
                        continue;
                    }
                    let guard = ConnGuard(Arc::clone(&hub.active_connections));
                    let hub_req = hub.clone();
                    let bridge_req = bridge_clone.clone();
                    thread::spawn(move || {
                        let _conn_guard = guard;
                        handle_connection(stream, hub_req, bridge_req);
                    });
                }
            }
        });

        Ok(status)
    }

    pub fn stop(&self, app: Option<&AppHandle>) -> LanStatus {
        let (port, stop_flag, status) = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            let port = guard.port;
            let stop_flag = guard.stop_flag.take();
            if let Some(ref flag) = stop_flag {
                flag.store(true, Ordering::Relaxed);
            }
            guard.running = false;
            guard.port = None;
            guard.lan_ip = None;
            guard.pin = None;
            guard.control_client_id = None;
            guard.scribe_cell = None;
            guard.tokens.clear();
            guard.locks.clear();
            guard.subscribers.clear();
            guard.room_data = Value::Null;
            guard.room_history = Value::Null;
            guard.pid_image_name = None;
            guard.pid_image_data_url = None;
            guard.failed_by_ip.clear();
            guard.blocked_until_by_ip.clear();
            guard.total_failed_pins = 0;
            (port, stop_flag, guard.status())
        };
        if let (Some(p), Some(_)) = (port, stop_flag) {
            // Wake the blocking `listener.incoming()` call cleanly.
            let _ = TcpStream::connect_timeout(&([127, 0, 0, 1], p).into(), Duration::from_millis(150));
        }
        if let Some(handle) = app {
            let _ = handle.emit("lan-room-status", &status);
        }
        status
    }

    pub fn status(&self) -> LanStatus {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.status()
    }

    pub fn set_control_client(&self, client_id: Option<String>, app: Option<&AppHandle>) -> LanStatus {
        let status = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.prune_clients();
            let valid = client_id.filter(|cid| guard.tokens.values().any(|s| &s.client_id == cid));
            guard.control_client_id = valid.clone();
            match valid {
                Some(ref cid) => guard.locks.retain(|_, lock| &lock.client_id == cid),
                None => guard.locks.clear(),
            }
            guard.broadcast_state();
            guard.status()
        };
        if let Some(handle) = app {
            let _ = handle.emit("lan-room-status", &status);
        }
        status
    }

    pub fn kick_client(&self, client_id: &str, app: Option<&AppHandle>) -> LanStatus {
        let status = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.tokens.retain(|_, sess| sess.client_id != client_id);
            guard.subscribers.retain(|sub| sub.client_id != client_id);
            guard.locks.retain(|_, lock| lock.client_id != client_id);
            if guard.control_client_id.as_deref() == Some(client_id) {
                guard.control_client_id = None;
            }
            guard.broadcast_state();
            guard.status()
        };
        if let Some(handle) = app {
            let _ = handle.emit("lan-room-status", &status);
        }
        status
    }

    pub fn set_scribe_cell(&self, cell: Option<String>, app: Option<&AppHandle>) -> LanStatus {
        let status = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.scribe_cell = cell.filter(|c| !c.trim().is_empty());
            if guard.running {
                guard.broadcast_state();
            }
            guard.status()
        };
        if let Some(handle) = app {
            let _ = handle.emit("lan-room-status", &status);
        }
        status
    }

    pub fn push_room_data(&self, data: Value) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.room_data = data;
        if guard.running {
            guard.broadcast_state();
        }
    }

    pub fn push_room_history(&self, history: Value) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.room_history = history;
        if guard.running {
            guard.broadcast_state();
        }
    }

    pub fn push_pid_image(&self, name: Option<String>, data_url: Option<String>) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.pid_image_name = name;
        guard.pid_image_data_url = data_url;
        if guard.running {
            guard.broadcast_state();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};

    use super::*;

    fn http_call(port: u16, method: &str, path: &str, token: Option<&str>, body: Option<&str>) -> (u16, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let body_bytes = body.unwrap_or("").as_bytes();
        let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
        if let Some(t) = token {
            req.push_str(&format!("Authorization: Bearer {t}\r\n"));
        }
        if !body_bytes.is_empty() {
            req.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body_bytes.len()));
        }
        req.push_str("\r\n");
        stream.write_all(req.as_bytes()).unwrap();
        if !body_bytes.is_empty() {
            stream.write_all(body_bytes).unwrap();
        }
        let mut raw = String::new();
        let _ = stream.read_to_string(&mut raw);
        let (head, payload) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
        let code: u16 = head.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("0").parse().unwrap_or(0);
        (code, payload.to_owned())
    }

    #[test]
    fn lan_room_stop_clears_cached_study_data() {
        let hub = LanRoomHub::default();
        hub.push_room_data(json!({ "title": "Secret Client Study A" }));
        hub.push_room_history(json!({ "deviations": [{ "id": "d1" }] }));
        let st1 = hub.start_with_bridge(RuntimeBridge::TestOnly).unwrap();
        assert!(st1.running);

        hub.stop(None);

        let st2 = hub.start_with_bridge(RuntimeBridge::TestOnly).unwrap();
        let port = st2.port.unwrap();
        let pin = st2.pin.unwrap();
        let (code, body) =
            http_call(port, "POST", "/api/join", None, Some(&format!(r#"{{"name":"Viewer","pin":"{pin}"}}"#)));
        assert_eq!(code, 200);
        let v: Value = serde_json::from_str(&body).unwrap();
        assert!(v["snapshot"]["roomData"].is_null(), "stop() must clear roomData");
        assert!(v["snapshot"]["history"].is_null(), "stop() must clear history");
        hub.stop(None);
    }

    #[test]
    fn lan_room_rate_limits_rotates_pin_and_bounds_headers() {
        let hub = LanRoomHub::default();
        let st = hub.start_with_bridge(RuntimeBridge::TestOnly).unwrap();
        let port = st.port.unwrap();
        let initial_pin = st.pin.clone().unwrap();
        let wrong_pin = if initial_pin == "000000" { "111111" } else { "000000" };

        // First 5 wrong PINs return 401; 6th wrong PIN returns 429 for 60 seconds.
        for i in 1..=5 {
            let (code, _) = http_call(
                port,
                "POST",
                "/api/join",
                None,
                Some(&format!(r#"{{"name":"Guesser","pin":"{wrong_pin}"}}"#)),
            );
            assert_eq!(code, 401, "attempt {i} should return 401");
        }
        let (code6, _) =
            http_call(port, "POST", "/api/join", None, Some(&format!(r#"{{"name":"Guesser","pin":"{wrong_pin}"}}"#)));
        assert_eq!(code6, 429, "6th wrong PIN must return 429");

        // Remaining 44 refused attempts reach 50 total failures -> PIN rotates automatically!
        for _ in 7..=50 {
            let (code, _) = http_call(
                port,
                "POST",
                "/api/join",
                None,
                Some(&format!(r#"{{"name":"Guesser","pin":"{wrong_pin}"}}"#)),
            );
            assert_eq!(code, 429);
        }
        let rotated_pin = hub.status().pin.unwrap();
        assert_eq!(rotated_pin.len(), 6);
        assert_ne!(rotated_pin, initial_pin, "PIN must rotate after 50 failed/refused attempts");

        // Oversized header line (> 8 KB) closes the connection cleanly without hanging or crashing.
        let mut big_stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let huge_val = "A".repeat(9000);
        let req = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Huge: {huge_val}\r\n\r\n");
        let _ = big_stream.write_all(req.as_bytes());
        let mut resp = String::new();
        let _ = big_stream.read_to_string(&mut resp);
        assert!(resp.is_empty(), "oversized header must close connection without response");

        hub.stop(None);

        // Fresh hub accepts the valid PIN cleanly.
        let fresh = LanRoomHub::default();
        let st_fresh = fresh.start_with_bridge(RuntimeBridge::TestOnly).unwrap();
        let (ok_code, _) = http_call(
            st_fresh.port.unwrap(),
            "POST",
            "/api/join",
            None,
            Some(&format!(r#"{{"name":"Valid","pin":"{}"}}"#, st_fresh.pin.unwrap())),
        );
        assert_eq!(ok_code, 200);
        fresh.stop(None);
    }

    #[test]
    fn lan_guests_cannot_send_values_with_add_item() {
        let mut action = json!({ "do": "addItem", "scenario": "s1", "kind": "recommendation", "text": "Add trip" });
        let allowed = |v: &Value| http::is_allowed_remote_action(&serde_json::from_value(v.clone()).unwrap());
        assert!(allowed(&action));
        action["values"] = json!({ "status": "Closed", "owner": "Guest" });
        assert!(!allowed(&action));
    }

    #[test]
    fn lan_guests_cannot_send_original_ids_with_add_scenario() {
        let base =
            json!({ "do": "addScenario", "deviation": "d1", "cause": "Pump stops", "more": [{ "consequence": "x" }] });
        let allowed = |v: &Value| http::is_allowed_remote_action(&serde_json::from_value(v.clone()).unwrap());
        assert!(allowed(&base));
        let id = json!("0a1b2c3d-0000-4000-8000-000000000001");
        for path in ["causeId", "scenarioId"] {
            let mut action = base.clone();
            action[path] = id.clone();
            assert!(!allowed(&action), "{path}");
        }
        let mut action = base.clone();
        action["more"][0]["id"] = id;
        assert!(!allowed(&action), "id in more");
        for key in ["id", "linkId"] {
            let mut item = json!({ "kind": "safeguard", "text": "PSV-101" });
            let with = |item: &Value| {
                let mut nested = base.clone();
                nested["more"][0]["items"] = json!([item]);
                let mut first = base.clone();
                first["items"] = json!([item]);
                [first, nested, json!({ "do": "addConsequence", "cause": "c1", "items": [item] })]
            };
            assert!(with(&item).iter().all(allowed));
            item[key] = json!("0a1b2c3d-0000-4000-8000-000000000001");
            assert!(!with(&item).iter().any(allowed), "{key} on an item");
        }
    }

    #[test]
    fn lan_room_single_controller_scribe_lock_and_cell_key_validation() {
        let hub = LanRoomHub::default();
        hub.push_room_data(json!({ "title": "Unit 100 HAZOP" }));

        let st = hub.start_with_bridge(RuntimeBridge::TestOnly).unwrap();
        let port = st.port.unwrap();
        let pin = st.pin.unwrap();

        let (code, html) = http_call(port, "GET", "/", None, None);
        assert_eq!(code, 200);
        assert!(html.contains("Hazwright Shared Room View"));

        let (c1, b1) =
            http_call(port, "POST", "/api/join", None, Some(&format!(r#"{{"name":"Alice","pin":"{pin}"}}"#)));
        assert_eq!(c1, 200);
        let v1: Value = serde_json::from_str(&b1).unwrap();
        let tok1 = v1["token"].as_str().unwrap().to_owned();
        let cid1 = v1["clientId"].as_str().unwrap().to_owned();

        let (c2, b2) = http_call(port, "POST", "/api/join", None, Some(&format!(r#"{{"name":"Bob","pin":"{pin}"}}"#)));
        assert_eq!(c2, 200);
        let v2: Value = serde_json::from_str(&b2).unwrap();
        let tok2 = v2["token"].as_str().unwrap().to_owned();

        // Neither client has control initially -> 403
        assert_eq!(http_call(port, "POST", "/api/lock", Some(&tok1), Some(r#"{"cellKey":"s1:detail"}"#)).0, 403);
        assert_eq!(
            http_call(port, "POST", "/api/command", Some(&tok1), Some(r#"{"type":"layout","layout":"matrix"}"#)).0,
            403
        );

        // Give control ONLY to Alice (cid1): Alice can lock; Bob still gets 403!
        let granted = hub.set_control_client(Some(cid1.clone()), None);
        assert_eq!(granted.control_client_id.as_deref(), Some(cid1.as_str()));
        assert_eq!(http_call(port, "POST", "/api/lock", Some(&tok1), Some(r#"{"cellKey":"s1:detail"}"#)).0, 200);
        assert_eq!(http_call(port, "POST", "/api/lock", Some(&tok2), Some(r#"{"cellKey":"s2:detail"}"#)).0, 403);
        assert_eq!(
            http_call(port, "POST", "/api/command", Some(&tok2), Some(r#"{"type":"layout","layout":"matrix"}"#)).0,
            403
        );

        // Scribe editing s3:detail -> Alice attempting to lock or edit s3:detail gets 409 Conflict!
        hub.set_scribe_cell(Some("s3:detail".into()), None);
        assert_eq!(http_call(port, "POST", "/api/lock", Some(&tok1), Some(r#"{"cellKey":"s3:detail"}"#)).0, 409);
        assert_eq!(
            http_call(
                port,
                "POST",
                "/api/edit",
                Some(&tok1),
                Some(r#"{"cellKey":"s3:detail","action":{"do":"setText","id":"s3","field":"detail","value":"Hi"}}"#),
            )
            .0,
            409
        );

        // /api/edit without cellKey -> 400 Bad Request
        assert_eq!(
            http_call(
                port,
                "POST",
                "/api/edit",
                Some(&tok1),
                Some(r#"{"action":{"do":"setText","id":"s1","field":"detail","value":"Hi"}}"#),
            )
            .0,
            400
        );

        // /api/edit with mismatched cellKey -> 400 Bad Request
        assert_eq!(
            http_call(
                port,
                "POST",
                "/api/edit",
                Some(&tok1),
                Some(r#"{"cellKey":"other:detail","action":{"do":"setText","id":"s1","field":"detail","value":"Hi"}}"#),
            )
            .0,
            400
        );

        // Kick Alice -> her token is rejected (401), control & locks cleared, and seq advances monotonically
        let before_kick_seq = hub.status().seq;
        let after_kick = hub.kick_client(&cid1, None);
        assert!(after_kick.seq > before_kick_seq, "LanStatus seq must increase monotonically");
        assert!(!after_kick.control_granted);
        assert!(after_kick.locks.is_empty());
        assert_eq!(http_call(port, "GET", "/api/state", Some(&tok1), None).0, 401);

        // Idle expiry: backdate Bob's last_seen > 60s with sse_count == 0 -> pruned!
        {
            let mut guard = hub.inner.lock().unwrap();
            if let Some(bob) = guard.tokens.get_mut(&tok2) {
                bob.last_seen = Instant::now() - Duration::from_secs(65);
            }
        }
        let after_idle = hub.status();
        assert!(after_idle.seq > after_kick.seq, "subsequent LanStatus seq must increase");
        assert!(after_idle.clients.is_empty(), "idle disconnected client must expire after 60s");

        hub.stop(None);
    }
}
