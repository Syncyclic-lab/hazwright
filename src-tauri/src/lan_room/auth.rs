//! Cryptographically secure PIN/token generation and offline LAN IP discovery.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| format!("Could not read OS random source: {e}"))?;
    Ok(buf)
}

/// Generates an unbiased cryptographically secure 6-digit PIN via OS CSPRNG.
pub(super) fn generate_pin() -> Result<String, String> {
    const LIMIT: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let raw = u32::from_be_bytes(random_bytes::<4>()?);
        if raw < LIMIT {
            return Ok(format!("{:06}", raw % 1_000_000));
        }
    }
}

/// Generates a 128-bit cryptographically secure session token via OS CSPRNG.
pub(super) fn generate_token() -> Result<String, String> {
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
pub(super) fn detect_lan_ipv4() -> Option<String> {
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    // Non-routed RFC 5737 documentation address: OS selects outbound LAN interface without sending packets.
    sock.connect("192.0.2.1:80").ok()?;
    let addr = sock.local_addr().ok()?;
    match addr.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip.to_string()),
        _ => None,
    }
}
