//! Bounded HTTP parsing, JSON/HTML response helpers, and remote edit validation.

use std::io::{BufRead, Read, Write};
use std::net::TcpStream;

use hazwright_core::{Action, Field, Kind, ScenarioItem};
use serde::Deserialize;
use serde_json::Value;

pub(super) const MAX_HTTP_BODY: usize = 512 * 1024;
pub(super) const MAX_HEADER_LINE: usize = 8192;
pub(super) const MAX_HEADERS: usize = 64;

#[derive(Deserialize)]
pub(super) struct JoinBody {
    pub name: Option<String>,
    pub pin: String,
}

#[derive(Deserialize)]
pub(super) struct LockBody {
    #[serde(rename = "cellKey")]
    pub cell_key: String,
}

#[derive(Deserialize)]
pub(super) struct EditBody {
    #[serde(rename = "cellKey")]
    pub cell_key: Option<String>,
    pub action: Action,
}

pub(super) fn is_allowed_remote_action(action: &Action) -> bool {
    // `values` would let a guest set a status, owner or due date. Only the scribe's paste sends them.
    if matches!(action, Action::AddItem { values, .. } if !values.is_empty()) {
        return false;
    }
    // Original ids decide which LOPA sheets and pins a new row belongs to. Only the scribe's paste sends them.
    let item_ids = |items: &[ScenarioItem]| items.iter().any(|item| item.id.is_some() || item.link_id.is_some());
    let sends_ids = match action {
        Action::AddScenario { cause_id, scenario_id, items, more, .. } => {
            cause_id.is_some()
                || scenario_id.is_some()
                || item_ids(items)
                || more.iter().any(|spec| spec.id.is_some() || item_ids(&spec.items))
        }
        Action::AddConsequence { items, .. } => item_ids(items),
        _ => false,
    };
    if sends_ids {
        return false;
    }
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
pub(super) fn cell_key_matches_action(cell_key: &str, action: &Action) -> bool {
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

pub(super) fn write_response(stream: &mut TcpStream, status_line: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

pub(super) fn write_json(stream: &mut TcpStream, status_line: &str, val: &Value) {
    let bytes = val.to_string().into_bytes();
    write_response(stream, status_line, "application/json; charset=utf-8", &bytes);
}

pub(super) fn parse_query_token(path_and_query: &str) -> Option<String> {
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
pub(super) fn read_bounded_line<R: BufRead>(reader: &mut R) -> Result<Option<String>, ()> {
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
