//! A crash can leave recent saves in the `-wal` side file beside a study. SQLite pours
//! them into whatever file has that name, even a backup someone has just put back, and
//! that ruins it. So we have to tell whether a side file still belongs to its study.
//!
//! Every write puts a new `stamp` in the study. It also lists, under `tidied`, the stamps
//! that the study file may be holding on its own. If the file's stamp is in neither
//! place, the side file was made from a different file.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::config::DbConfig;
use rusqlite::{Connection, ErrorCode, OpenFlags, OptionalExtension};

use crate::error::{Error, Result};
use crate::study::APPLICATION_ID;

/// Stamps a write. Call it inside the write's own transaction, so both happen or neither.
/// `in_file` is what the study file itself may be holding.
pub(crate) fn mark(db: &Connection, in_file: &[String]) -> Result<()> {
    let mut put = db.prepare_cached("INSERT OR REPLACE INTO info VALUES (?1, ?2)")?;
    let mut buf = [0u8; uuid::fmt::Hyphenated::LENGTH];
    let stamp: &str = uuid::Uuid::new_v4().hyphenated().encode_lower(&mut buf);
    put.execute(["stamp", stamp])?;
    if in_file.len() == 1 {
        put.execute(["tidied", in_file[0].as_str()])?;
    } else {
        put.execute(["tidied", &in_file.join(" ")])?;
    }
    Ok(())
}

/// The newest stamp a connection can see. Empty for a study made before stamps.
pub(crate) fn stamp(db: &Connection) -> rusqlite::Result<String> {
    value(db, "stamp")
}

fn value(db: &Connection, key: &str) -> rusqlite::Result<String> {
    let mut stmt = db.prepare_cached("SELECT value FROM info WHERE key = ?1")?;
    Ok(stmt.query_row([key], |row| row.get(0)).optional()?.unwrap_or_default())
}

#[derive(Default)]
pub(crate) struct Checked {
    /// The stamp in the study file itself, when there was a side file to compare it with.
    pub file_stamp: Option<String>,
    /// What to tell the person, if a side file had to be moved out of the way.
    pub notice: Option<String>,
}

/// Looks at a study before it is opened. Neither the study nor its side file is changed,
/// except that a side file which is not this study's own is renamed. It is never deleted.
pub(crate) fn check(path: &Path, key: Option<&str>) -> Result<Checked> {
    let side = side_file(path);
    if std::fs::metadata(&side).map_or(true, |found| found.len() == 0) {
        return Ok(Checked::default());
    }
    // If the file cannot be read on its own we cannot tell, so SQLite does its usual
    // recovery. That is what puts right a study that a crash left half written.
    let Some(file_stamp) = stamp_in_file_alone(path, key) else {
        return Ok(Checked::default());
    };
    if belongs(path, &file_stamp, key)? {
        return Ok(Checked { file_stamp: Some(file_stamp), notice: None });
    }
    let kept = beside(&side, &format!(".set-aside-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
    std::fs::rename(&side, &kept)?;
    let kept = kept.file_name().unwrap_or_default().to_string_lossy().into_owned();
    Ok(Checked {
        file_stamp: None,
        notice: Some(format!(
            "The recent saves left beside this study were made from a different version of it, \
             as happens when a backup is put back after a crash. The study was opened as it is. \
             Those saves were not added. They are kept in the file {kept}."
        )),
    })
}

pub(crate) fn side_file(path: &Path) -> PathBuf {
    beside(path, "-wal")
}

fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

/// Builds a SQLite `file:` URI with `immutable=1` that works on both Unix and Windows paths.
fn sqlite_file_uri(path: &Path) -> Option<String> {
    let raw = path.to_str()?;
    let normalized = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!("//{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        raw.to_owned()
    }
    .replace('\\', "/");
    let escaped = normalized.replace('%', "%25").replace('?', "%3F").replace('#', "%23");
    if escaped.starts_with('/') {
        Some(format!("file:{escaped}?immutable=1"))
    } else {
        Some(format!("file:///{escaped}?immutable=1"))
    }
}

/// Reads the study file as if there were no side file.
fn stamp_in_file_alone(path: &Path, key: Option<&str>) -> Option<String> {
    // "immutable" tells SQLite to read the file as it is and look for nothing beside it.
    let uri = sqlite_file_uri(path)?;
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI;
    let db = Connection::open_with_flags(uri, flags).ok()?;
    if let Some(passphrase) = key {
        crate::study::apply_key_raw(&db, passphrase).ok()?;
    }
    let id: i32 = db.pragma_query_value(None, "application_id", |row| row.get(0)).ok()?;
    if id != APPLICATION_ID {
        return None;
    }
    stamp(&db).ok()
}

/// Reads the study and side file together, and asks whether they fit.
fn belongs(path: &Path, file_stamp: &str, key: Option<&str>) -> Result<bool> {
    let read = || -> rusqlite::Result<bool> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        // Closing must not fold the side file into the study: we have not decided yet.
        db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        db.busy_timeout(Duration::from_millis(500))?;
        if let Some(passphrase) = key {
            crate::study::apply_key_raw(&db, passphrase)?;
        }
        db.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
        Ok(stamp(&db)? == file_stamp
            || value(&db, "tidied")?.split(' ').filter(|held| !held.is_empty()).any(|held| held == file_stamp))
    };
    use ErrorCode::*;
    read().or_else(|error| match error.sqlite_error_code() {
        // These say nothing about whether the two fit, so stop and report them.
        Some(DatabaseBusy | DatabaseLocked | SystemIoFailure | CannotOpen | DiskFull | PermissionDenied | ReadOnly) => {
            Err(Error::from(error))
        }
        // Anything else means that together they do not make a sound study.
        _ => Ok(false),
    })
}

#[cfg(test)]
mod tests {
    use super::sqlite_file_uri;
    use std::path::Path;

    #[test]
    fn sqlite_uri_handles_unix_and_windows_paths() {
        assert_eq!(
            sqlite_file_uri(Path::new("/tmp/a%b?c#d.hazw")).as_deref(),
            Some("file:/tmp/a%25b%3Fc%23d.hazw?immutable=1")
        );
        assert_eq!(
            sqlite_file_uri(Path::new(r"C:\Users\me\study.hazw")).as_deref(),
            Some("file:///C:/Users/me/study.hazw?immutable=1")
        );
        assert_eq!(
            sqlite_file_uri(Path::new(r"\\?\C:\Users\me\study.hazw")).as_deref(),
            Some("file:///C:/Users/me/study.hazw?immutable=1")
        );
        assert_eq!(
            sqlite_file_uri(Path::new(r"\\?\UNC\server\share\study.hazw")).as_deref(),
            Some("file://server/share/study.hazw?immutable=1")
        );
    }
}
