use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, params};
use serde::Serialize;

use crate::error::{Error, Result};
use crate::leftover;
use crate::model::{Kind, Record};
use crate::setup;

/// Written into every study file so we can recognise our own ("HAZW" in ASCII).
pub(crate) const APPLICATION_ID: i32 = 0x4841_5A57;
/// Raise this when the tables below change, and add a step that upgrades old files.
pub(crate) const FILE_VERSION: i32 = 2;

pub(crate) const TABLES: &str = "
    CREATE TABLE info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE record (
        id       TEXT PRIMARY KEY,
        kind     TEXT NOT NULL,
        parent   TEXT,
        item     TEXT,
        position INTEGER NOT NULL,
        text     TEXT NOT NULL,
        detail   TEXT NOT NULL,
        extra_values TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX record_parent ON record (parent);
    CREATE INDEX record_item   ON record (item);
    CREATE INDEX record_kind   ON record (kind);
    CREATE TABLE history (
        step    INTEGER PRIMARY KEY AUTOINCREMENT,
        at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        label   TEXT NOT NULL,
        changes TEXT NOT NULL,
        undone  INTEGER NOT NULL DEFAULT 0
    );
";

/// Standard 16-byte header at the start of every unencrypted SQLite 3 database.
const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

/// Returns `true` when `path` is a SQLCipher-encrypted study file (at least one 4096-byte page,
/// page-aligned, and not starting with the plaintext `"SQLite format 3\0"` header).
pub fn is_encrypted(path: &Path) -> Result<bool> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => Error::NotFound,
        _ => Error::File(error),
    })?;
    let len = file.metadata()?.len();
    if len < 4096 || len % 4096 != 0 {
        return Ok(false);
    }
    let mut header = [0u8; 16];
    file.read_exact(&mut header)?;
    Ok(&header != SQLITE_HEADER)
}

fn validate_passphrase(passphrase: &str) -> Result<()> {
    if passphrase.is_empty() {
        return Err(Error::Rule("Enter a passphrase to encrypt this study."));
    }
    if passphrase.contains('\0') {
        return Err(Error::Rule("Passphrases cannot contain NUL characters."));
    }
    Ok(())
}

fn sql_string(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn apply_key(db: &Connection, passphrase: &str) -> Result<()> {
    db.execute_batch(&format!("PRAGMA key = {};", sql_string(passphrase)))?;
    Ok(())
}

/// An open study. While it is open, no other program can change the file.
pub struct Study {
    pub(crate) db: Connection,
    pub(crate) path: PathBuf,
    /// The passphrase used to unlock this study, if it is encrypted at rest.
    pub(crate) passphrase: Option<String>,
    /// The stamps the study file itself may be holding (see `leftover`).
    pub(crate) in_file: RefCell<Vec<String>>,
    /// Something to tell the person about how this study was opened.
    pub(crate) notice: RefCell<Option<String>>,
}

/// Everything a screen needs when a study is first opened.
#[derive(Debug, Serialize)]
pub struct Opened {
    pub path: String,
    pub title: String,
    pub records: Vec<Record>,
    pub undo: Option<String>,
    pub redo: Option<String>,
    /// Text that was being typed when the program last stopped.
    pub draft: Option<String>,
    /// Something the person should know about how the file was opened.
    pub notice: Option<String>,
    /// True when the study file is encrypted at rest with SQLCipher.
    pub encrypted: bool,
}

impl Study {
    pub fn create(path: &Path, title: &str) -> Result<Study> {
        Study::create_inner(path, title, None)
    }

    /// Creates a new study encrypted at rest with SQLCipher using `passphrase`.
    pub fn create_encrypted(path: &Path, title: &str, passphrase: &str) -> Result<Study> {
        validate_passphrase(passphrase)?;
        Study::create_inner(path, title, Some(passphrase))
    }

    fn create_inner(path: &Path, title: &str, passphrase: Option<&str>) -> Result<Study> {
        // `create_new` fails if the file exists, so we can never wipe someone's study.
        std::fs::File::create_new(path).map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => Error::AlreadyExists,
            _ => Error::File(error),
        })?;
        let made = (|| {
            let study = Study::connect(path, passphrase, false)?;
            study.use_write_ahead_log()?;
            study.db.execute_batch(&format!(
                "BEGIN; {TABLES}
                 PRAGMA application_id = {APPLICATION_ID};
                 PRAGMA user_version = {FILE_VERSION};
                 COMMIT;"
            ))?;
            study.write(|| {
                study.set_info("title", title)?;
                setup::seed(&study.db)
            })?;
            let _ = study.tidy();
            Ok(study)
        })();
        if made.is_err() {
            let _ = std::fs::remove_file(path);
            let _ = std::fs::remove_file(leftover::side_file(path));
        }
        made
    }

    pub fn open(path: &Path) -> Result<Study> {
        Study::open_with_key(path, None)
    }

    /// Opens a study, unlocking it with `passphrase` when encrypted at rest.
    /// Unencrypted studies open identically when `passphrase` is `None`.
    pub fn open_with_key(path: &Path, passphrase: Option<&str>) -> Result<Study> {
        if !path.is_file() {
            return Err(Error::NotFound);
        }
        if std::fs::metadata(path)?.permissions().readonly() {
            return Err(Error::ReadOnly);
        }
        let encrypted = is_encrypted(path)?;
        let key = passphrase.filter(|text| !text.is_empty());
        if encrypted {
            let Some(secret) = key else {
                return Err(Error::PassphraseRequired);
            };
            if secret.contains('\0') {
                return Err(Error::WrongPassphrase);
            }
        }
        // This has to come first: opening the study would already use the side file.
        let checked = leftover::check(path, encrypted)?;
        let study = Study::connect(path, if encrypted { key } else { None }, encrypted)?;
        let number = |name: &str| study.db.pragma_query_value(None, name, |row| row.get::<_, i32>(0));
        if number("application_id")? != APPLICATION_ID {
            return Err(Error::NotAStudy);
        }
        let version = number("user_version")?;
        if version > FILE_VERSION {
            return Err(Error::TooNew);
        }
        // Only now that we know the file is ours may we change how it is written.
        study.use_write_ahead_log()?;
        // Take the lock now, so a second window is refused at once and not mid-meeting.
        study.db.execute_batch("BEGIN IMMEDIATE; COMMIT;")?;
        // Reads every page, so damage is reported now and not halfway through a meeting.
        let health: String = study.db.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        if health != "ok" {
            return Err(Error::Damaged);
        }
        let stamp = leftover::stamp(&study.db)?;
        study.in_file.borrow_mut().push(checked.file_stamp.unwrap_or_else(|| stamp.clone()));
        study.upgrade(version)?; // also gives a study from before stamps its first one
        // If the program crashed last time, this brings the study file up to date.
        let _ = study.tidy();
        *study.notice.borrow_mut() = checked.notice;
        Ok(study)
    }

    /// Brings a study made by an earlier version of Hazwright up to date, and adds
    /// the settings of any part of the program that it has not met yet.
    pub(crate) fn upgrade(&self, from: i32) -> Result<()> {
        self.write(|| {
            if from < 2 {
                self.db.execute_batch(
                    "ALTER TABLE record ADD COLUMN extra_values TEXT NOT NULL DEFAULT '{}';
                     PRAGMA user_version = 2;",
                )?;
            }
            // One transaction, so a power cut leaves either the old file or the new one.
            setup::seed(&self.db)
        })
    }

    fn connect(path: &Path, passphrase: Option<&str>, verify_key: bool) -> Result<Study> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(Duration::from_millis(500))?;
        if let Some(key) = passphrase {
            apply_key(&db, key)?;
            if verify_key {
                let verify = db.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0));
                if let Err(error) = verify {
                    return Err(match error.sqlite_error_code() {
                        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => Error::InUse,
                        _ => Error::WrongPassphrase,
                    });
                }
            }
        }
        // EXCLUSIVE keeps the lock until the study is closed.
        db.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
        // FULL waits until the disk confirms each save, so a power cut cannot undo it.
        db.pragma_update(None, "synchronous", "FULL")?;
        // Only `tidy` moves saves into the study file, so we always know what it holds.
        db.pragma_update_and_check(None, "wal_autocheckpoint", 0, |_| Ok(()))?;
        let mut study = Study::around(db, path);
        study.passphrase = passphrase.map(str::to_owned);
        Ok(study)
    }

    pub(crate) fn around(db: Connection, path: &Path) -> Study {
        Study {
            db,
            path: path.to_owned(),
            passphrase: None,
            in_file: RefCell::default(),
            notice: RefCell::default(),
        }
    }

    /// SQLite would empty a long side file by itself, but that is turned off (see
    /// `connect`), so do it here in case nobody has called `tidy` for a while.
    pub(crate) fn tidy_if_long(&self) {
        let long = std::fs::metadata(leftover::side_file(&self.path)).is_ok_and(|side| side.len() > 4_000_000);
        if long {
            let _ = self.tidy(); // the save that follows is safe either way
        }
    }

    /// Every write outside `step` goes through here, so that it is stamped.
    pub(crate) fn write(&self, work: impl FnOnce() -> Result<()>) -> Result<()> {
        self.tidy_if_long();
        let transaction = self.db.unchecked_transaction()?;
        work()?;
        leftover::mark(&self.db, &self.in_file.borrow())?;
        Ok(transaction.commit()?)
    }

    /// With a write-ahead log a save is added to the end of a side file (`-wal`) and
    /// needs one wait for the disk, where SQLite's default needs several. On Windows
    /// those waits are most of the cost of saving. Closing the study folds the side
    /// file back into the study and removes it.
    fn use_write_ahead_log(&self) -> Result<()> {
        self.db.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))?;
        Ok(())
    }

    /// Moves recent saves from the `-wal` side file into the study itself and empties it.
    ///
    /// Call it after each save. A side file left full by a crash belongs to the study as it
    /// was then. If someone put a backup back under the same name, SQLite would pour the
    /// old side file into the backup and ruin it. An empty side file has nothing to pour.
    /// A save is already safe on disk before this runs, so a failure here loses nothing.
    pub fn tidy(&self) -> Result<()> {
        let stamp = leftover::stamp(&self.db)?;
        let moved = self.db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get::<_, i32>(0));
        let mut in_file = self.in_file.borrow_mut();
        // If it stopped partway, the file may hold either the old saves or the new.
        if matches!(moved, Ok(0)) {
            in_file.clear();
        }
        in_file.push(stamp);
        moved?;
        Ok(())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load(&self) -> Result<Opened> {
        let mut query = self.db.prepare("SELECT * FROM record ORDER BY position")?;
        let records = query.query_map([], read_record)?.collect::<rusqlite::Result<_>>()?;
        Ok(Opened {
            path: self.path.display().to_string(),
            title: self.info("title")?.unwrap_or_default(),
            records,
            undo: self.undo_label()?,
            redo: self.redo_label()?,
            draft: self.info("draft")?,
            notice: self.notice.borrow().clone(),
            encrypted: self.passphrase.is_some(),
        })
    }

    /// Keeps half-typed text safe. The text is opaque here: only the screen reads it.
    pub fn save_draft(&self, draft: Option<&str>) -> Result<()> {
        self.write(|| match draft {
            Some(text) => self.set_info("draft", text),
            None => {
                self.db.execute("DELETE FROM info WHERE key = 'draft'", [])?;
                Ok(())
            }
        })
    }

    /// Writes a second file that is safe to send to someone: the study as it is now,
    /// without the undo history (which holds deleted and earlier wording) or any
    /// half-typed text. If this study is encrypted, the copy stays encrypted with the
    /// same passphrase.
    pub fn save_copy(&self, target: &Path) -> Result<()> {
        self.export_copy(target, self.passphrase.as_deref())
    }

    /// Writes a clean, history-free encrypted copy of this study using `passphrase`.
    /// Works on both unencrypted and already-encrypted studies.
    pub fn encrypt_copy(&self, target: &Path, passphrase: &str) -> Result<()> {
        validate_passphrase(passphrase)?;
        self.export_copy(target, Some(passphrase))
    }

    fn export_copy(&self, target: &Path, passphrase: Option<&str>) -> Result<()> {
        if target.exists() {
            return Err(Error::AlreadyExists);
        }
        // Build it under a working name, so a failure never leaves a file that looks
        // finished but still holds the history.
        let name = target.file_name().unwrap_or_default().to_string_lossy();
        let working = target.with_file_name(format!("{name}.{}.part", uuid::Uuid::new_v4()));
        let made = (|| -> Result<()> {
            if let Some(key) = passphrase {
                // `self.db` was opened without `SQLITE_OPEN_CREATE`, so create the empty
                // destination file first before `ATTACH DATABASE` opens it.
                std::fs::File::create_new(&working)?;
                let working_str = working.to_string_lossy();
                self.db.execute_batch(&format!(
                    "ATTACH DATABASE {} AS export_db KEY {};",
                    sql_string(&working_str),
                    sql_string(key),
                ))?;
                let exported = self
                    .db
                    .query_row("SELECT sqlcipher_export('export_db')", [], |_| Ok(()))
                    .map_err(Error::from);
                let _ = self.db.execute_batch("DETACH DATABASE export_db;");
                exported?;
                remove_history(&working, Some(key))?;
            } else {
                self.db.execute("VACUUM INTO ?1", [working.to_string_lossy()])?;
                remove_history(&working, None)?;
            }
            std::fs::rename(&working, target)?;
            Ok(())
        })();
        if made.is_err() {
            let _ = std::fs::remove_file(&working);
            let _ = std::fs::remove_file(leftover::side_file(&working));
        }
        made
    }

    fn info(&self, key: &str) -> Result<Option<String>> {
        Ok(self.db.query_row("SELECT value FROM info WHERE key = ?1", [key], |row| row.get(0)).optional()?)
    }

    pub(crate) fn set_info(&self, key: &str, value: &str) -> Result<()> {
        self.db.execute("INSERT OR REPLACE INTO info VALUES (?1, ?2)", params![key, value])?;
        Ok(())
    }
}

/// Empties the history of a study file that nothing else has open. The final `VACUUM`
/// rewrites the file, so the old words are not left behind in unused space.
fn remove_history(path: &Path, passphrase: Option<&str>) -> Result<()> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    if let Some(key) = passphrase {
        apply_key(&db, key)?;
        // `sqlcipher_export` does not copy `application_id`; ensure headers match.
        db.execute_batch(&format!(
            "PRAGMA application_id = {APPLICATION_ID};
             PRAGMA user_version = {FILE_VERSION};"
        ))?;
    }
    db.execute_batch("DELETE FROM history; DELETE FROM info WHERE key = 'draft';")?;
    // The copy is a different file from the study, so it must not share its stamp.
    leftover::mark(&db, &[])?;
    db.execute_batch("VACUUM;")?;
    db.close().map_err(|(_, error)| error)?;
    Ok(())
}

/// Turns one table row into a `Record`.
pub(crate) fn read_record(row: &Row) -> rusqlite::Result<Record> {
    let kind: String = row.get("kind")?;
    Ok(Record {
        id: row.get("id")?,
        kind: Kind::parse(&kind).ok_or_else(|| {
            rusqlite::Error::FromSqlConversionFailure(1, rusqlite::types::Type::Text, "unknown kind".into())
        })?,
        parent: row.get("parent")?,
        item: row.get("item")?,
        position: row.get("position")?,
        text: row.get("text")?,
        detail: row.get("detail")?,
        values: serde_json::from_str(&row.get::<_, String>("extra_values")?).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
        })?,
    })
}
