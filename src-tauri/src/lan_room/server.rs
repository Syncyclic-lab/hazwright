//! Per-connection HTTP + SSE router for the LAN Shared Room View server.

use std::io::{BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpStream};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::auth::{generate_pin, generate_token, now_ms};
use super::http::{
    EditBody, JoinBody, LockBody, MAX_HEADERS, MAX_HTTP_BODY, cell_key_matches_action, is_allowed_remote_action,
    parse_query_token, read_bounded_line, write_json, write_response,
};
use super::{
    ClientSession, GLOBAL_FAILS_BEFORE_PIN_ROTATE, HubInner, LOCK_TTL, LanRoomHub, LanStatus, LockRecord,
    MAX_FAILS_BEFORE_BLOCK, RATE_LIMIT_WINDOW, RuntimeBridge, SseGuard, Subscriber,
};

const CLIENT_HTML: &str = include_str!("../lan_room_client.html");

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

pub(super) fn handle_connection(mut stream: TcpStream, hub: LanRoomHub, bridge: RuntimeBridge) {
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
        ("POST", "/api/join") => handle_join(&mut stream, &hub, &bridge, peer_ip, &body_bytes),
        ("GET", "/api/state") => handle_state(&mut stream, &hub, auth_token),
        ("GET", "/events") => handle_events(&mut stream, hub, bridge, auth_token),
        ("POST", "/api/lock") => handle_lock(&mut stream, &hub, &bridge, auth_token, &body_bytes),
        ("POST", "/api/unlock") => handle_unlock(&mut stream, &hub, &bridge, auth_token, &body_bytes),
        ("POST", "/api/command") => handle_command(&mut stream, &hub, &bridge, auth_token, &body_bytes),
        ("POST", "/api/edit") => handle_edit(&mut stream, &hub, &bridge, auth_token, &body_bytes),
        _ => write_json(&mut stream, "404 Not Found", &json!({ "error": "Not found" })),
    }
}

fn handle_join(stream: &mut TcpStream, hub: &LanRoomHub, bridge: &RuntimeBridge, peer_ip: IpAddr, body_bytes: &[u8]) {
    let Ok(req) = serde_json::from_slice::<JoinBody>(body_bytes) else {
        write_json(stream, "400 Bad Request", &json!({ "error": "Invalid join payload" }));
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
                write_json(stream, "500 Internal Server Error", &json!({ "error": "Random generator failed" }));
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
    write_json(stream, status_line, &payload);
}

fn handle_state(stream: &mut TcpStream, hub: &LanRoomHub, auth_token: Option<String>) {
    let Some(tok) = auth_token else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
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
        Some(s) => write_json(stream, "200 OK", &s),
        None => write_json(stream, "401 Unauthorized", &json!({ "error": "Invalid session token" })),
    }
}

fn handle_events(stream: &mut TcpStream, hub: LanRoomHub, bridge: RuntimeBridge, auth_token: Option<String>) {
    let Some(tok) = auth_token else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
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
        write_json(stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
        return;
    };
    let _sse_guard = SseGuard { hub, token: tok, bridge };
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

fn handle_lock(
    stream: &mut TcpStream,
    hub: &LanRoomHub,
    bridge: &RuntimeBridge,
    auth_token: Option<String>,
    body_bytes: &[u8],
) {
    let Some(tok) = auth_token else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
        return;
    };
    let Ok(req) = serde_json::from_slice::<LockBody>(body_bytes) else {
        write_json(stream, "400 Bad Request", &json!({ "error": "Invalid lock request" }));
        return;
    };
    let cell_key = req.cell_key.trim().to_owned();
    if cell_key.is_empty() {
        write_json(stream, "400 Bad Request", &json!({ "error": "Missing cellKey" }));
        return;
    }
    let result: Result<LanStatus, (&str, String)> = {
        let mut guard = hub.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.prune_clients();
        guard.prune_locks();
        let Some(sess) = guard.tokens.get_mut(&tok) else {
            write_json(stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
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
            guard
                .locks
                .insert(cell_key, LockRecord { client_id: cid, name: cname, expires_at: Instant::now() + LOCK_TTL });
            guard.broadcast_state();
            Ok(guard.status())
        }
    };
    match result {
        Ok(st) => {
            bridge.emit_status(&st);
            write_json(stream, "200 OK", &json!({ "ok": true }));
        }
        Err((code, msg)) => write_json(stream, code, &json!({ "error": msg })),
    }
}

fn handle_unlock(
    stream: &mut TcpStream,
    hub: &LanRoomHub,
    bridge: &RuntimeBridge,
    auth_token: Option<String>,
    body_bytes: &[u8],
) {
    let Some(tok) = auth_token else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
        return;
    };
    let Ok(req) = serde_json::from_slice::<LockBody>(body_bytes) else {
        write_json(stream, "400 Bad Request", &json!({ "error": "Invalid unlock request" }));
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
        write_json(stream, "200 OK", &json!({ "ok": true }));
    } else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
    }
}

fn handle_command(
    stream: &mut TcpStream,
    hub: &LanRoomHub,
    bridge: &RuntimeBridge,
    auth_token: Option<String>,
    body_bytes: &[u8],
) {
    let Some(tok) = auth_token else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
        return;
    };
    let Ok(cmd) = serde_json::from_slice::<Value>(body_bytes) else {
        write_json(stream, "400 Bad Request", &json!({ "error": "Invalid command payload" }));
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
            write_json(stream, "200 OK", &json!({ "ok": true }));
        }
        Err((code, msg)) => write_json(stream, code, &json!({ "error": msg })),
    }
}

fn handle_edit(
    stream: &mut TcpStream,
    hub: &LanRoomHub,
    bridge: &RuntimeBridge,
    auth_token: Option<String>,
    body_bytes: &[u8],
) {
    let Some(tok) = auth_token else {
        write_json(stream, "401 Unauthorized", &json!({ "error": "Missing token" }));
        return;
    };
    let Ok(req) = serde_json::from_slice::<EditBody>(body_bytes) else {
        write_json(stream, "400 Bad Request", &json!({ "error": "Invalid edit payload" }));
        return;
    };
    let Some(cell_key) = req.cell_key.as_deref().map(str::trim).filter(|k| !k.is_empty()).map(str::to_owned) else {
        write_json(stream, "400 Bad Request", &json!({ "error": "cellKey is required for remote edits." }));
        return;
    };
    if !cell_key_matches_action(&cell_key, &req.action) {
        write_json(
            stream,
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
            write_json(stream, "401 Unauthorized", &json!({ "error": "Invalid session token" }));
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
            write_json(stream, code, &json!({ "error": msg }));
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
            write_json(stream, "200 OK", &json!({ "ok": true, "patch": patch }));
        }
        Err(err) => {
            write_json(stream, "422 Unprocessable Entity", &json!({ "error": err }));
        }
    }
}
