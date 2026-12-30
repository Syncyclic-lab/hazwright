//! Offline LAN Shared Room View server with CSPRNG PIN join, rate limiting,
//! live personalized SSE broadcast, single-facilitator control handoff,
//! per-cell & scribe edit locking, and strict bounds (Tasks 4, 5, 6, 7).
//!
//! Uses Rust's standard library (`std::net`) plus `getrandom` so it stays
//! 100% offline and keeps the scribe's PC as the sole authority writing `.hazw`.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hazwright_core::{Action, Field, Kind, Patch};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::Current;

const CLIENT_HTML: &str = include_str!("lan_room_client.html");
const LOCK_TTL: Duration = Duration::from_secs(30);
const CLIENT_IDLE_TTL: Duration = Duration::from_secs(60);
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
const MAX_FAILS_BEFORE_BLOCK: usize = 6;
const GLOBAL_FAILS_BEFORE_PIN_ROTATE: u32 = 50;
const MAX_HTTP_BODY: usize = 512 * 1024;
const MAX_HEADER_LINE: usize = 8192;
const MAX_HEADERS: usize = 64;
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
    client_id: String,
    name: String,
    expires_at: Instant,
}

struct ClientSession {
    client_id: String,
    name: String,
    connected_at_ms: u64,
    sse_count: usize,
    last_seen: Instant,
}

struct Subscriber {
    client_id: String,
    tx: Sender<String>,
}

struct HubInner {
    running: bool,
    port: Option<u16>,
    lan_ip: Option<String>,
    pin: Option<String>,
    /// At most one connected participant holds control at any time.
    control_client_id: Option<String>,
    /// Cell currently open for editing by the scribe (blocked from remote locks/edits).
    scribe_cell: Option<String>,
    /// Map from bearer token -> ClientSession
    tokens: HashMap<String, ClientSession>,
    /// Active per-cell exclusive locks (auto-expire after LOCK_TTL)
    locks: HashMap<String, LockRecord>,
    /// Latest RoomData JSON pushed by the scribe's UI
    room_data: Value,
    /// Latest Room history JSON pushed by the scribe's UI
    room_history: Value,
    /// Latest rendered highlighted P&ID PNG data URL for the active node
    pid_image_name: Option<String>,
    pid_image_data_url: Option<String>,
    /// Active SSE subscriber channels tagged with their client_id
    subscribers: Vec<Subscriber>,
    /// Per-IP failed join timestamps and lockout deadlines (C5)
    failed_by_ip: HashMap<IpAddr, Vec<Instant>>,
    blocked_until_by_ip: HashMap<IpAddr, Instant>,
    /// Total failed/refused join attempts since last PIN generation (rotates PIN at 50)
    total_failed_pins: u32,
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
        LanStatus {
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
    hub: LanRoomHub,
    token: String,
    bridge: RuntimeBridge,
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

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| format!("Could not read OS random source: {e}"))?;
    Ok(buf)
}

/// Generates an unbiased cryptographically secure 6-digit PIN via OS CSPRNG.
fn generate_pin() -> Result<String, String> {
    const LIMIT: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let raw = u32::from_be_bytes(random_bytes::<4>()?);
        if raw < LIMIT {
            return Ok(format!("{:06}", raw % 1_000_000));
        }
    }
}

/// Generates a 128-bit cryptographically secure session token via OS CSPRNG.
fn generate_token() -> Result<String, String> {
    let bytes = random_bytes::<16>()?;
    let mut hex = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

/// Discovers the machine's primary non-loopback LAN IPv4 address offline.
/// Returns `None` when no network route is available (never falls back to `127.0.0.1`).
fn detect_lan_ipv4() -> Option<String> {
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    // Non-routed RFC 5737 documentation address: OS selects outbound LAN interface without sending packets.
    sock.connect("192.0.2.1:80").ok()?;
    let addr = sock.local_addr().ok()?;
    match addr.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip.to_string()),
        _ => None,
    }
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

/// Verifies that the submitted `cellKey` accurately names the target record and field
/// modified by `action` (C6), preventing a client from editing a locked cell under a bogus key.
fn cell_key_matches_action(cell_key: &str, action: &Action) -> bool {
    let key = cell_key.trim();
    if key.is_empty() {
        return false;
    }
    match action {
        Action::SetText { id, field, .. } => match field {
            Field::Text => key == format!("{id}:text"),
            Field::Detail => key == format!("{id}:detail"),
        },
        Action::SetValues { id, values } => {
            if values.is_empty() {
                return false;
            }
            if let Some(rest) = key.strip_prefix(&format!("{id}:col:")) {
                let expected = format!("col.{rest}");
                values.keys().all(|k| k == &expected)
            } else if let Some(rest) = key.strip_prefix(&format!("{id}:risk:")) {
                let stage = rest.split(':').next().unwrap_or("");
                if stage.is_empty() {
                    return false;
                }
                let prefix = format!("risk.{stage}.");
                values.keys().all(|k| k.starts_with(&prefix))
            } else {
                false
            }
        }
        Action::AddItem { scenario, kind, .. } => match kind {
            Kind::Safeguard => key == format!("add:safeguard:{scenario}") || key == format!("{scenario}:safeguards"),
            Kind::Recommendation => {
                key == format!("add:recommendation:{scenario}") || key == format!("{scenario}:recommendations")
            }
            _ => false,
        },
        Action::EditItem { link, .. } => key.starts_with(&format!("{link}:")),
        Action::AddScenario { deviation, .. } => key == format!("add:cause:{deviation}"),
        Action::AddConsequence { cause, .. } => key == format!("add:consequence:{cause}"),
        _ => false,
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

/// Reads a single HTTP header line capped strictly at `MAX_HEADER_LINE` bytes.
/// Returns `Ok(None)` on EOF, `Err(())` if the line exceeds the cap or I/O fails.
fn read_bounded_line<R: BufRead>(reader: &mut R) -> Result<Option<String>, ()> {
    let mut buf = Vec::new();
    let n = reader.by_ref().take((MAX_HEADER_LINE + 1) as u64).read_until(b'\n', &mut buf).map_err(|_| ())?;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() > MAX_HEADER_LINE || !buf.ends_with(b"\n") {
        return Err(());
    }
    String::from_utf8(buf).map(Some).map_err(|_| ())
}

fn record_global_pin_failure(guard: &mut HubInner) -> bool {
    guard.total_failed_pins = guard.total_failed_pins.saturating_add(1);
    if guard.total_failed_pins >= GLOBAL_FAILS_BEFORE_PIN_ROTATE {
        if let Ok(new_pin) = generate_pin() {
            guard.pin = Some(new_pin);
        }
        guard.total_failed_pins = 0;
        return true;
    }
    false
}

fn handle_connection(mut stream: TcpStream, hub: LanRoomHub, bridge: RuntimeBridge) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let peer_ip = stream.peer_addr().map(|a| a.ip()).unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    let Ok(reader_stream) = stream.try_clone() else { return };
    let mut reader = BufReader::new(reader_stream);

    let Ok(Some(request_line)) = read_bounded_line(&mut reader) else {
        return;
    };
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let full_target = parts[1];
    let path = full_target.split('?').next().unwrap_or(full_target);

    let mut content_length: usize = 0;
    let mut auth_token: Option<String> = None;
    let mut header_count: usize = 0;
    loop {
        let Ok(line_opt) = read_bounded_line(&mut reader) else {
            return;
        };
        let Some(line) = line_opt else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        header_count += 1;
        if header_count > MAX_HEADERS {
            return;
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
            let (status_line, payload, emit_st) = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                let now = Instant::now();
                if !guard.running {
                    ("401 Unauthorized", json!({ "error": "LAN Room View is not active." }), None)
                } else if guard.blocked_until_by_ip.get(&peer_ip).is_some_and(|until| *until > now) {
                    let rotated = record_global_pin_failure(&mut guard);
                    let st = if rotated { Some(guard.status()) } else { None };
                    (
                        "429 Too Many Requests",
                        json!({ "error": "Too many wrong PIN attempts. Wait 60 seconds and try again." }),
                        st,
                    )
                } else if guard.pin.as_deref() != Some(req.pin.trim()) {
                    let rotated = record_global_pin_failure(&mut guard);
                    let blocked = {
                        let list = guard.failed_by_ip.entry(peer_ip).or_default();
                        list.retain(|t| now.duration_since(*t) <= RATE_LIMIT_WINDOW);
                        list.push(now);
                        if list.len() >= MAX_FAILS_BEFORE_BLOCK {
                            list.clear();
                            true
                        } else {
                            false
                        }
                    };
                    if blocked {
                        guard.blocked_until_by_ip.insert(peer_ip, now + RATE_LIMIT_WINDOW);
                    }
                    let st = if rotated { Some(guard.status()) } else { None };
                    if blocked {
                        (
                            "429 Too Many Requests",
                            json!({ "error": "Too many wrong PIN attempts. Wait 60 seconds and try again." }),
                            st,
                        )
                    } else {
                        ("401 Unauthorized", json!({ "error": "Invalid Join PIN." }), st)
                    }
                } else {
                    guard.failed_by_ip.remove(&peer_ip);
                    guard.blocked_until_by_ip.remove(&peer_ip);
                    let Ok(token) = generate_token() else {
                        write_json(
                            &mut stream,
                            "500 Internal Server Error",
                            &json!({ "error": "Random generator failed" }),
                        );
                        return;
                    };
                    let client_id = format!("c-{}", &token[..10]);
                    let clean_name =
                        req.name.unwrap_or_else(|| "Facilitator".into()).trim().chars().take(40).collect::<String>();
                    let name = if clean_name.is_empty() { "Facilitator".into() } else { clean_name };
                    guard.tokens.insert(
                        token.clone(),
                        ClientSession {
                            client_id: client_id.clone(),
                            name: name.clone(),
                            connected_at_ms: now_ms(),
                            sse_count: 0,
                            last_seen: now,
                        },
                    );
                    let snap = guard.snapshot_for(Some(&client_id));
                    let st = guard.status();
                    (
                        "200 OK",
                        json!({
                            "token": token,
                            "clientId": client_id,
                            "name": name,
                            "snapshot": snap,
                        }),
                        Some(st),
                    )
                }
            };
            if let Some(st) = emit_st {
                bridge.emit_status(&st);
            }
            write_json(&mut stream, status_line, &payload);
        }
        ("GET", "/api/state") => {
            let Some(tok) = auth_token else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
                return;
            };
            let snap = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.prune_clients();
                let cid = guard.tokens.get_mut(&tok).map(|s| {
                    s.last_seen = Instant::now();
                    s.client_id.clone()
                });
                cid.map(|id| guard.snapshot_for(Some(&id)))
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
                guard.prune_clients();
                if let Some(sess) = guard.tokens.get_mut(&tok) {
                    sess.sse_count += 1;
                    sess.last_seen = Instant::now();
                    let cid = sess.client_id.clone();
                    let snap = guard.snapshot_for(Some(&cid)).to_string();
                    guard.subscribers.push(Subscriber { client_id: cid, tx });
                    Some(snap)
                } else {
                    None
                }
            };
            let Some(initial_payload) = initial else {
                write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
                return;
            };
            let _sse_guard = SseGuard { hub: hub.clone(), token: tok, bridge: bridge.clone() };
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
            let cell_key = req.cell_key.trim().to_owned();
            if cell_key.is_empty() {
                write_json(&mut stream, "400 Bad Request", &json!({ "error": "Missing cellKey" }));
                return;
            }
            let result: Result<LanStatus, (&str, String)> = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.prune_clients();
                guard.prune_locks();
                let Some(sess) = guard.tokens.get_mut(&tok) else {
                    write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
                    return;
                };
                sess.last_seen = Instant::now();
                let cid = sess.client_id.clone();
                let cname = sess.name.clone();
                if guard.control_client_id.as_deref() != Some(cid.as_str()) {
                    Err(("403 Forbidden", "Facilitator control has not been granted to you by the scribe.".into()))
                } else if guard.scribe_cell.as_deref() == Some(cell_key.as_str()) {
                    Err(("409 Conflict", "Cell is currently being edited by the scribe.".into()))
                } else if let Some(existing) = guard.locks.get(&cell_key)
                    && existing.client_id != cid
                {
                    Err(("409 Conflict", format!("Cell is currently locked by {}.", existing.name)))
                } else {
                    guard.locks.insert(
                        cell_key,
                        LockRecord { client_id: cid, name: cname, expires_at: Instant::now() + LOCK_TTL },
                    );
                    guard.broadcast_state();
                    Ok(guard.status())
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
                guard.prune_clients();
                if let Some(sess) = guard.tokens.get_mut(&tok) {
                    sess.last_seen = Instant::now();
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
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.prune_clients();
                let cid = guard.tokens.get_mut(&tok).map(|s| {
                    s.last_seen = Instant::now();
                    s.client_id.clone()
                });
                match cid {
                    None => Err(("401 Unauthorized", "Invalid session token")),
                    Some(id) if guard.control_client_id.as_deref() != Some(id.as_str()) => {
                        Err(("403 Forbidden", "Facilitator control has not been granted to you by the scribe."))
                    }
                    Some(_) => Ok(()),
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
            let Some(cell_key) = req.cell_key.as_deref().map(str::trim).filter(|k| !k.is_empty()).map(str::to_owned)
            else {
                write_json(
                    &mut stream,
                    "400 Bad Request",
                    &json!({ "error": "cellKey is required for remote edits." }),
                );
                return;
            };
            if !cell_key_matches_action(&cell_key, &req.action) {
                write_json(
                    &mut stream,
                    "400 Bad Request",
                    &json!({ "error": "cellKey does not match the target record and field." }),
                );
                return;
            }
            let check: Result<String, (&str, String)> = {
                let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.prune_clients();
                guard.prune_locks();
                let Some(sess) = guard.tokens.get_mut(&tok) else {
                    write_json(&mut stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
                    return;
                };
                sess.last_seen = Instant::now();
                let cid = sess.client_id.clone();
                if guard.control_client_id.as_deref() != Some(cid.as_str()) {
                    Err(("403 Forbidden", "Facilitator control has not been granted to you by the scribe.".into()))
                } else if !is_allowed_remote_action(&req.action) {
                    Err(("403 Forbidden", "Action not permitted from remote Room View.".into()))
                } else if guard.scribe_cell.as_deref() == Some(cell_key.as_str()) {
                    Err(("409 Conflict", "Cell is currently being edited by the scribe.".into()))
                } else if let Some(lock) = guard.locks.get(&cell_key)
                    && lock.client_id != cid
                {
                    Err(("409 Conflict", format!("Cell is locked by {}.", lock.name)))
                } else {
                    Ok(cid)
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
                        if guard.locks.get(&cell_key).is_some_and(|l| l.client_id == client_id) {
                            guard.locks.remove(&cell_key);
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

        // Kick Alice -> her token is rejected (401), control & locks cleared
        let after_kick = hub.kick_client(&cid1, None);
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
        assert!(hub.status().clients.is_empty(), "idle disconnected client must expire after 60s");

        hub.stop(None);
    }
}
