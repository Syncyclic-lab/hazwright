//! Offline LAN Shared Room View server with PIN join, live SSE broadcast,
//! facilitator control handoff, and per-cell edit locking (Gate 6 A18).
//!
//! Uses only Rust's standard library (`std::net`) so it stays 100% offline,
//! adds zero external crate dependencies, and keeps the scribe's PC as the
//! sole authority writing to the `.hazw` study file.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hazwright_core::{Action, Patch};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::Current;

const CLIENT_HTML: &str = include_str!("lan_room_client.html");
const LOCK_TTL: Duration = Duration::from_secs(30);
const MAX_HTTP_BODY: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanClientInfo {
    pub client_id: String,
    pub name: String,
    pub connected_at_ms: u64,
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
    pub running: bool,
    pub port: Option<u16>,
    pub lan_url: Option<String>,
    pub local_url: Option<String>,
    pub pin: Option<String>,
    pub control_granted: bool,
    pub clients: Vec<LanClientInfo>,
    pub locks: Vec<LanCellLock>,
}

struct LockRecord {
    client_id: String,
    name: String,
    expires_at: Instant,
}

struct ClientSession {
    client_id: String,
    name: String,
    connected_at_ms: u64,
}

struct HubInner {
    running: bool,
    port: Option<u16>,
    lan_ip: Option<String>,
    pin: Option<String>,
    control_granted: bool,
    /// Map from bearer token -> ClientSession
    tokens: HashMap<String, ClientSession>,
    /// Active per-cell exclusive locks (auto-expire after LOCK_TTL)
    locks: HashMap<String, LockRecord>,
    /// Latest RoomData JSON pushed by the scribe's UI
    room_data: Value,
    /// Latest Room history JSON pushed by the scribe's UI
    room_history: Value,
    /// Active SSE subscriber channels
    subscribers: Vec<Sender<String>>,
    /// Stop flag shared with the accept loop
    stop_flag: Option<Arc<AtomicBool>>,
}

impl Default for HubInner {
    fn default() -> Self {
        Self {
            running: false,
            port: None,
            lan_ip: None,
            pin: None,
            control_granted: false,
            tokens: HashMap::new(),
            locks: HashMap::new(),
            room_data: Value::Null,
            room_history: Value::Null,
            subscribers: Vec::new(),
            stop_flag: None,
        }
    }
}

impl HubInner {
    fn prune_locks(&mut self) {
        let now = Instant::now();
        self.locks.retain(|_, lock| lock.expires_at > now);
    }

    fn status(&mut self) -> LanStatus {
        self.prune_locks();
        let clients = self
            .tokens
            .values()
            .map(|c| LanClientInfo {
                client_id: c.client_id.clone(),
                name: c.name.clone(),
                connected_at_ms: c.connected_at_ms,
            })
            .collect();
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
        LanStatus {
            running: self.running,
            port: self.port,
            lan_url,
            local_url,
            pin: self.pin.clone(),
            control_granted: self.control_granted,
            clients,
            locks,
        }
    }

    fn snapshot_json(&mut self) -> Value {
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
        json!({
            "controlGranted": self.control_granted,
            "roomData": self.room_data,
            "history": self.room_history,
            "locks": locks,
        })
    }

    fn broadcast_state(&mut self) {
        let payload = self.snapshot_json().to_string();
        self.subscribers.retain(|tx| tx.send(payload.clone()).is_ok());
    }
}

#[derive(Clone, Default)]
pub struct LanRoomHub {
    inner: Arc<Mutex<HubInner>>,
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

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn next_entropy() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as u64;
    let s = SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id() as u64;
    // SplitMix64 avalanche for unpredictable PIN/token bits without extra crates
    let mut x = t ^ (s.wrapping_mul(0x9E37_79B9_7F4A_7C15)) ^ (pid << 17);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

fn generate_pin() -> String {
    format!("{:06}", next_entropy() % 1_000_000)
}

fn generate_token() -> String {
    format!("{:016x}{:016x}", next_entropy(), next_entropy())
}

/// Discovers the machine's primary non-loopback LAN IPv4 address offline.
fn detect_lan_ipv4() -> String {
    if let Ok(sock) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) {
        // Non-routed RFC 5737 documentation address: OS selects outbound LAN interface without sending packets.
        if sock.connect("192.0.2.1:80").is_ok()
            && let Ok(addr) = sock.local_addr()
            && let IpAddr::V4(ip) = addr.ip()
            && !ip.is_loopback()
        {
            return ip.to_string();
        }
    }
    "127.0.0.1".to_owned()
}

fn is_allowed_remote_action(action: &Action) -> bool {
    matches!(
        action,
        Action::SetText { .. }
            | Action::SetValues { .. }
            | Action::AddItem { .. }
            | Action::EditItem { .. }
            | Action::AddScenario { .. }
            | Action::AddConsequence { .. }
    )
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
        let listener = TcpListener::bind("0.0.0.0:0").map_err(|e| format!("Could not start LAN server: {e}"))?;
        let port = listener.local_addr().map_err(|e| format!("Could not read LAN server port: {e}"))?.port();
        listener.set_nonblocking(false).map_err(|e| format!("Could not configure LAN listener: {e}"))?;

        let stop = Arc::new(AtomicBool::new(false));
        let status = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.running = true;
            guard.port = Some(port);
            guard.lan_ip = Some(detect_lan_ipv4());
            guard.pin = Some(generate_pin());
            guard.control_granted = false;
            guard.tokens.clear();
            guard.locks.clear();
            guard.subscribers.clear();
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
                if let Ok(stream) = incoming {
                    let hub_req = hub.clone();
                    let bridge_req = bridge_clone.clone();
                    thread::spawn(move || handle_connection(stream, hub_req, bridge_req));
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
            guard.pin = None;
            guard.control_granted = false;
            guard.tokens.clear();
            guard.locks.clear();
            guard.subscribers.clear();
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

    pub fn set_control_granted(&self, granted: bool, app: Option<&AppHandle>) -> LanStatus {
        let status = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.control_granted = granted;
            if !granted {
                guard.locks.clear();
            }
            guard.broadcast_state();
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
}

#[derive(Deserialize)]
struct JoinBody {
    name: Option<String>,
    pin: String,
}

#[derive(Deserialize)]
struct LockBody {
    #[serde(rename = "cellKey")]
    cell_key: String,
}

#[derive(Deserialize)]
struct EditBody {
    #[serde(rename = "cellKey")]
    cell_key: Option<String>,
    action: Action,
}

fn write_response(stream: &mut TcpStream, status_line: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn write_json(stream: &mut TcpStream, status_line: &str, val: &Value) {
    let bytes = val.to_string().into_bytes();
    write_response(stream, status_line, "application/json; charset=utf-8", &bytes);
}

fn parse_query_token(path_and_query: &str) -> Option<String> {
    let (_, query) = path_and_query.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == "token"
        {
            return Some(percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned());
        }
    }
    None
}

fn handle_connection(mut stream: TcpStream, hub: LanRoomHub, bridge: RuntimeBridge) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(reader_stream) = stream.try_clone() else { return };
    let mut reader = BufReader::new(reader_stream);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let full_target = parts[1];
    let path = full_target.split('?').next().unwrap_or(full_target);

    let mut content_length: usize = 0;
    let mut auth_token: Option<String> = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            let lower = name.trim().to_ascii_lowercase();
            let v = value.trim();
            if lower == "content-length" {
                content_length = v.parse().unwrap_or(0);
            } else if lower == "authorization"
                && let Some(tok) = v.strip_prefix("Bearer ")
            {
                auth_token = Some(tok.trim().to_owned());
            }
        }
    }
    if auth_token.is_none() {
        auth_token = parse_query_token(full_target);
    }

    if content_length > MAX_HTTP_BODY {
        write_json(&mut stream, "413 Payload Too Large", &json!({ "error": "Request body too large" }));
        return;
    }

    let mut body_bytes = vec![0u8; content_length];
    if content_length > 0 && reader.read_exact(&mut body_bytes).is_err() {
        return;
    }

    match (method, path) {
        ("GET", "/") | ("GET", "/index.html") => {
            write_response(&mut stream, "200 OK", "text/html; charset=utf-8", CLIENT_HTML.as_bytes());
        }
        ("POST", "/api/join") => {
            let Ok(req) = serde_json::from_slice::<JoinBody>(&body_bytes) else {
                write_json(&mut stream, "400 Bad Request", &json!({ "error": "Invalid join payload" }));
                return;
            };
            let (resp, status_opt) = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !guard.running || guard.pin.as_deref() != Some(req.pin.trim()) {
                    (None, None)
                } else {
                    let token = generate_token();
                    let client_id = format!("c-{}", &token[..10]);
                    let clean_name =
                        req.name.unwrap_or_else(|| "Facilitator".into()).trim().chars().take(40).collect::<String>();
                    let name = if clean_name.is_empty() { "Facilitator".into() } else { clean_name };
                    guard.tokens.insert(
                        token.clone(),
                        ClientSession { client_id: client_id.clone(), name: name.clone(), connected_at_ms: now_ms() },
                    );
                    let snap = guard.snapshot_json();
                    let st = guard.status();
                    (
                        Some(json!({
                            "token": token,
                            "clientId": client_id,
                            "name": name,
                            "snapshot": snap,
                        })),
                        Some(st),
                    )
                }
            };
            if let Some(st) = status_opt {
                bridge.emit_status(&st);
            }
            match resp {
                Some(payload) => write_json(&mut stream, "200 OK", &payload),
                None => write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid Join PIN." })),
            }
        }
        ("GET", "/api/state") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let snap = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !guard.tokens.contains_key(&tok) { None } else { Some(guard.snapshot_json()) }
            };
            match snap {
                Some(s) => write_json(&mut stream, "200 OK", &s),
                None => write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" })),
            }
        }
        ("GET", "/events") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let (tx, rx) = mpsc::channel::<String>();
            let initial = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !guard.tokens.contains_key(&tok) {
                    None
                } else {
                    let snap = guard.snapshot_json().to_string();
                    guard.subscribers.push(tx);
                    Some(snap)
                }
            };
            let Some(initial_payload) = initial else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
                return;
            };
            let _ = stream.set_read_timeout(None);
            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
            let hdr = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n";
            if stream.write_all(hdr.as_bytes()).is_err() {
                return;
            }
            if stream.write_all(format!("event: state\ndata: {initial_payload}\n\n").as_bytes()).is_err() {
                return;
            }
            let _ = stream.flush();
            loop {
                match rx.recv_timeout(Duration::from_secs(15)) {
                    Ok(payload) => {
                        if stream.write_all(format!("event: state\ndata: {payload}\n\n").as_bytes()).is_err() {
                            break;
                        }
                        let _ = stream.flush();
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if stream.write_all(b": keepalive\n\n").is_err() {
                            break;
                        }
                        let _ = stream.flush();
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        }
        ("POST", "/api/lock") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let Ok(req) = serde_json::from_slice::<LockBody>(&body_bytes) else {
                write_json(&mut stream, "400 Bad Request", &json!({ "error": "Invalid lock request" }));
                return;
            };
            let result: Result<LanStatus, (&str, String)> = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.prune_locks();
                let Some(sess) = guard.tokens.get(&tok) else {
                    write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
                    return;
                };
                if !guard.control_granted {
                    Err(("403 Forbidden", "Facilitator control has not been granted by the scribe.".into()))
                } else {
                    let cid = sess.client_id.clone();
                    let cname = sess.name.clone();
                    if let Some(existing) = guard.locks.get(&req.cell_key)
                        && existing.client_id != cid
                    {
                        Err(("409 Conflict", format!("Cell is currently locked by {}.", existing.name)))
                    } else {
                        guard.locks.insert(
                            req.cell_key,
                            LockRecord { client_id: cid, name: cname, expires_at: Instant::now() + LOCK_TTL },
                        );
                        guard.broadcast_state();
                        Ok(guard.status())
                    }
                }
            };
            match result {
                Ok(st) => {
                    bridge.emit_status(&st);
                    write_json(&mut stream, "200 OK", &json!({ "ok": true }));
                }
                Err((code, msg)) => write_json(&mut stream, code, &json!({ "error": msg })),
            }
        }
        ("POST", "/api/unlock") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let Ok(req) = serde_json::from_slice::<LockBody>(&body_bytes) else {
                write_json(&mut stream, "400 Bad Request", &json!({ "error": "Invalid unlock request" }));
                return;
            };
            let status_opt = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(sess) = guard.tokens.get(&tok) {
                    let cid = sess.client_id.clone();
                    if guard.locks.get(&req.cell_key).is_some_and(|l| l.client_id == cid) {
                        guard.locks.remove(&req.cell_key);
                        guard.broadcast_state();
                    }
                    Some(guard.status())
                } else {
                    None
                }
            };
            if let Some(st) = status_opt {
                bridge.emit_status(&st);
                write_json(&mut stream, "200 OK", &json!({ "ok": true }));
            } else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
            }
        }
        ("POST", "/api/command") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let Ok(cmd) = serde_json::from_slice::<Value>(&body_bytes) else {
                write_json(&mut stream, "400 Bad Request", &json!({ "error": "Invalid command payload" }));
                return;
            };
            let allowed = {
                let guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !guard.tokens.contains_key(&tok) {
                    Err(("401 Unauthorized", "Invalid session token"))
                } else if !guard.control_granted {
                    Err(("403 Forbidden", "Facilitator control has not been granted by the scribe."))
                } else {
                    Ok(())
                }
            };
            match allowed {
                Ok(()) => {
                    bridge.emit_command(&cmd);
                    write_json(&mut stream, "200 OK", &json!({ "ok": true }));
                }
                Err((code, msg)) => write_json(&mut stream, code, &json!({ "error": msg })),
            }
        }
        ("POST", "/api/edit") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let Ok(req) = serde_json::from_slice::<EditBody>(&body_bytes) else {
                write_json(&mut stream, "400 Bad Request", &json!({ "error": "Invalid edit payload" }));
                return;
            };
            let check: Result<String, (&str, String)> = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.prune_locks();
                let Some(sess) = guard.tokens.get(&tok) else {
                    write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
                    return;
                };
                if !guard.control_granted {
                    Err(("403 Forbidden", "Facilitator control has not been granted by the scribe.".into()))
                } else if !is_allowed_remote_action(&req.action) {
                    Err(("403 Forbidden", "Action not permitted from remote Room View.".into()))
                } else if let Some(ref key) = req.cell_key
                    && let Some(lock) = guard.locks.get(key)
                    && lock.client_id != sess.client_id
                {
                    Err(("409 Conflict", format!("Cell is locked by {}.", lock.name)))
                } else {
                    Ok(sess.client_id.clone())
                }
            };
            let client_id = match check {
                Ok(cid) => cid,
                Err((code, msg)) => {
                    write_json(&mut stream, code, &json!({ "error": msg }));
                    return;
                }
            };
            match bridge.apply_remote_action(req.action) {
                Ok(patch) => {
                    let st = {
                        let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                        if let Some(ref key) = req.cell_key
                            && guard.locks.get(key).is_some_and(|l| l.client_id == client_id)
                        {
                            guard.locks.remove(key);
                        }
                        guard.broadcast_state();
                        guard.status()
                    };
                    bridge.emit_status(&st);
                    write_json(&mut stream, "200 OK", &json!({ "ok": true, "patch": patch }));
                }
                Err(err) => {
                    write_json(&mut stream, "422 Unprocessable Entity", &json!({ "error": err }));
                }
            }
        }
        _ => write_json(&mut stream, "404 Not Found", &json!({ "error": "Not found" })),
    }
}

#[cfg(test)]
mod tests {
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
        stream.read_to_string(&mut raw).unwrap();
        let (head, payload) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
        let code: u16 = head.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("0").parse().unwrap_or(0);
        (code, payload.to_owned())
    }

    #[test]
    fn lan_room_pin_auth_control_handoff_and_cell_locks_work() {
        let hub = LanRoomHub::default();
        hub.push_room_data(json!({ "title": "Unit 100 HAZOP", "cause": "LV-101 fails closed" }));

        let st = hub.start_with_bridge(RuntimeBridge::TestOnly).unwrap();
        assert!(st.running);
        let port = st.port.unwrap();
        let pin = st.pin.unwrap();
        assert_eq!(pin.len(), 6);

        // Standalone HTML client served at /
        let (code, html) = http_call(port, "GET", "/", None, None);
        assert_eq!(code, 200);
        assert!(html.contains("Hazwright Shared Room View"));

        // Wrong PIN rejected
        let (code, _) = http_call(port, "POST", "/api/join", None, Some(r#"{"name":"Bob","pin":"999999"}"#));
        assert_eq!(code, 401);

        // Correct PIN joins two clients
        let (code, body) =
            http_call(port, "POST", "/api/join", None, Some(&format!(r#"{{"name":"Facilitator","pin":"{pin}"}}"#)));
        assert_eq!(code, 200);
        let v1: Value = serde_json::from_str(&body).unwrap();
        let tok1 = v1["token"].as_str().unwrap().to_owned();
        assert_eq!(v1["snapshot"]["roomData"]["title"], "Unit 100 HAZOP");

        let (code2, body2) =
            http_call(port, "POST", "/api/join", None, Some(&format!(r#"{{"name":"Co-Lead","pin":"{pin}"}}"#)));
        assert_eq!(code2, 200);
        let tok2 = serde_json::from_str::<Value>(&body2).unwrap()["token"].as_str().unwrap().to_owned();

        // Commands & locks rejected before scribe grants facilitator control
        let (code, _) = http_call(port, "POST", "/api/lock", Some(&tok1), Some(r#"{"cellKey":"s1:detail"}"#));
        assert_eq!(code, 403);
        let (code, _) =
            http_call(port, "POST", "/api/command", Some(&tok1), Some(r#"{"type":"layout","layout":"matrix"}"#));
        assert_eq!(code, 403);

        // Scribe grants control -> client 1 locks s1:detail -> client 2 gets 409 Conflict!
        let granted = hub.set_control_granted(true, None);
        assert!(granted.control_granted);
        let (code, _) = http_call(port, "POST", "/api/lock", Some(&tok1), Some(r#"{"cellKey":"s1:detail"}"#));
        assert_eq!(code, 200);
        let (code, _) = http_call(port, "POST", "/api/lock", Some(&tok2), Some(r#"{"cellKey":"s1:detail"}"#));
        assert_eq!(code, 409);

        // Scribe revokes control -> locks cleared and commands rejected again
        let revoked = hub.set_control_granted(false, None);
        assert!(!revoked.control_granted);
        assert!(revoked.locks.is_empty());
        let (code, _) =
            http_call(port, "POST", "/api/command", Some(&tok1), Some(r#"{"type":"layout","layout":"sheet"}"#));
        assert_eq!(code, 403);

        // Clean shutdown
        let stopped = hub.stop(None);
        assert!(!stopped.running);
    }
}
