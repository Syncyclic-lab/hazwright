use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, params};
use serde::Serialize;

use crate::error::{Error, Result};
use crate::hazop::HazopSetup;
use crate::leftover;
use crate::model::{Kind, Record, Values, clean};
use crate::setup;

/// Written into every study file so we can recognise our own ("HAZW" in ASCII).
pub(crate) const APPLICATION_ID: i32 = 0x4841_5A57;
/// Raise this when the tables below change, and add a step that upgrades old files.
pub(crate) const FILE_VERSION: i32 = 4;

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
    CREATE INDEX record_parent ON record (parent, position);
    CREATE INDEX record_item   ON record (item);
    CREATE INDEX record_kind   ON record (kind, position);
    CREATE INDEX record_lookup ON record (kind, text COLLATE NOCASE, position)
        WHERE kind IN ('safeguard', 'recommendation');
    CREATE TABLE history (
        step    INTEGER PRIMARY KEY AUTOINCREMENT,
        at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        label   TEXT NOT NULL,
        changes TEXT NOT NULL,
        undone  INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS pid_asset (
        id    TEXT PRIMARY KEY,
        name  TEXT NOT NULL,
        bytes BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS record_crc (
        id  TEXT PRIMARY KEY,
        crc INTEGER NOT NULL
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
    if len < 4096 || !len.is_multiple_of(4096) {
        return Ok(false);
    }
    let mut header = [0u8; 16];
    file.read_exact(&mut header)?;
    Ok(&header != SQLITE_HEADER)
}

fn validate_passphrase(passphrase: &str) -> Result<()> {
    if passphrase.is_empty() {
        return Err(Error::Rule("Enter a password to protect this study."));
    }
    if passphrase.contains('\0') {
        return Err(Error::Rule("That password has a character that cannot be used."));
    }
    Ok(())
}

fn sql_string(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub(crate) fn apply_key_raw(db: &Connection, passphrase: &str) -> rusqlite::Result<()> {
    db.execute_batch(&format!("PRAGMA key = {};", sql_string(passphrase)))
}

fn apply_key(db: &Connection, passphrase: &str) -> Result<()> {
    apply_key_raw(db, passphrase)?;
    Ok(())
}

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

struct Crc32(u32);

impl Crc32 {
    fn new() -> Self {
        Self(0xFFFF_FFFF)
    }

    fn update(&mut self, bytes: &[u8]) {
        for &b in bytes {
            let idx = ((self.0 ^ b as u32) & 0xFF) as usize;
            self.0 = (self.0 >> 8) ^ CRC32_TABLE[idx];
        }
    }

    fn update_str(&mut self, text: &str) {
        self.update(&(text.len() as u32).to_le_bytes());
        self.update(text.as_bytes());
    }

    fn update_opt_str(&mut self, text: Option<&str>) {
        match text {
            Some(s) => {
                self.update(&[1]);
                self.update_str(s);
            }
            None => self.update(&[0]),
        }
    }

    fn finish(self) -> u32 {
        !self.0
    }
}

/// Computes a canonical IEEE CRC32 checksum over all persisted fields of `record`.
pub(crate) fn record_crc(record: &Record) -> i64 {
    let mut crc = Crc32::new();
    crc.update_str(&record.id);
    crc.update_str(record.kind.as_str());
    crc.update_opt_str(record.parent.as_deref());
    crc.update_opt_str(record.item.as_deref());
    crc.update(&record.position.to_le_bytes());
    crc.update_str(&record.text);
    crc.update_str(&record.detail);
    crc.update(&(record.values.len() as u32).to_le_bytes());
    for (k, v) in &record.values {
        crc.update_str(k);
        crc.update_str(v);
    }
    crc.finish() as i64
}

pub(crate) fn upsert_record_crc(db: &Connection, record: &Record) -> Result<()> {
    let crc = record_crc(record);
    db.prepare_cached("INSERT OR REPLACE INTO record_crc (id, crc) VALUES (?1, ?2)")?
        .execute(params![record.id, crc])?;
    Ok(())
}

pub(crate) fn delete_record_crc(db: &Connection, id: &str) -> Result<()> {
    db.prepare_cached("DELETE FROM record_crc WHERE id = ?1")?.execute([id])?;
    Ok(())
}

/// Verifies stored per-record CRCs if the `record_crc` table exists and is populated.
/// Older files without `record_crc` rows remain backward-compatible and pass without error.
fn verify_record_crcs(db: &Connection, version: i32) -> Result<()> {
    let has_table: bool = db
        .query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'record_crc' LIMIT 1", [], |_| Ok(true))
        .optional()?
        .unwrap_or(false);
    if !has_table {
        return Ok(());
    }
    let crc_count: i64 = db.query_row("SELECT count(*) FROM record_crc", [], |row| row.get(0))?;
    if crc_count == 0 {
        return Ok(());
    }
    let record_count: i64 = db.query_row("SELECT count(*) FROM record", [], |row| row.get(0))?;
    if crc_count != record_count {
        return Err(Error::Damaged);
    }
    let sql = if version < 2 {
        "SELECT r.id, r.kind, r.parent, r.item, r.position, r.text, r.detail, '{}', c.crc \
         FROM record r LEFT JOIN record_crc c ON c.id = r.id"
    } else {
        "SELECT r.id, r.kind, r.parent, r.item, r.position, r.text, r.detail, r.extra_values, c.crc \
         FROM record r LEFT JOIN record_crc c ON c.id = r.id"
    };
    let mut stmt = db.prepare(sql)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let record = read_record(row)?;
        let stored: Option<i64> = row.get(8)?;
        let Some(stored) = stored else {
            return Err(Error::Damaged);
        };
        if stored != record_crc(&record) {
            return Err(Error::Damaged);
        }
    }
    Ok(())
}

fn backfill_record_crcs(db: &Connection) -> Result<()> {
    let mut query = db.prepare("SELECT id, kind, parent, item, position, text, detail, extra_values FROM record")?;
    let records: Vec<Record> = query.query_map([], read_record)?.collect::<rusqlite::Result<_>>()?;
    drop(query);
    for record in &records {
        upsert_record_crc(db, record)?;
    }
    Ok(())
}

fn is_same_file(first: &Path, second: &Path) -> bool {
    if first == second {
        return true;
    }
    match (std::fs::canonicalize(first), std::fs::canonicalize(second)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// An open study. While it is open, no other program can change the file.
pub struct Study {
    pub(crate) db: Connection,
    pub(crate) path: PathBuf,
    pub(crate) wal_path: PathBuf,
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
        let active_key = if encrypted { key } else { None };
        // This has to come first: opening the study would already use the side file.
        let checked = leftover::check(path, active_key)?;
        let study = Study::connect(path, active_key, encrypted)?;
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
        verify_record_crcs(&study.db, version)?;
        let stamp = leftover::stamp(&study.db)?;
        study.in_file.borrow_mut().push(checked.file_stamp.unwrap_or(stamp));
        let backup = if version < FILE_VERSION {
            // Checkpoint any WAL frames into the main file before saving the pre-upgrade backup.
            let _ = study.tidy();
            Some(study.write_upgrade_backup(version)?)
        } else {
            None
        };
        study.upgrade(version)?; // also gives a study from before stamps its first one
        // If the program crashed last time, this brings the study file up to date.
        let _ = study.tidy();
        let mut notices = Vec::new();
        if let Some(notice) = checked.notice {
            notices.push(notice);
        }
        if let Some(backup_path) = backup {
            let name = backup_path.file_name().unwrap_or_default().to_string_lossy();
            notices.push(format!(
                "This study was upgraded to the new format (causes with sub-row consequences). A backup of the original file was saved as \"{name}\"."
            ));
        }
        *study.notice.borrow_mut() = (!notices.is_empty()).then(|| notices.join(" "));
        Ok(study)
    }

    /// Reads all records from a study file strictly read-only without running migrations,
    /// modifying WAL state, writing stamps, or altering any bytes on disk.
    pub fn open_readonly(path: &Path, key: Option<&str>) -> Result<Vec<Record>> {
        if !path.is_file() {
            return Err(Error::NotFound);
        }
        let encrypted = is_encrypted(path)?;
        let key = key.filter(|text| !text.is_empty());
        if encrypted {
            let Some(secret) = key else {
                return Err(Error::PassphraseRequired);
            };
            if secret.contains('\0') {
                return Err(Error::WrongPassphrase);
            }
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let db = Connection::open_with_flags(path, flags)?;
        db.busy_timeout(Duration::from_millis(500))?;
        if encrypted && let Some(secret) = key {
            apply_key(&db, secret)?;
        }
        db.execute_batch("PRAGMA query_only = ON;")?;
        if encrypted {
            let verify = db.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0));
            if let Err(error) = verify {
                return Err(match error.sqlite_error_code() {
                    Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => Error::InUse,
                    _ => Error::WrongPassphrase,
                });
            }
        }
        let number = |name: &str| db.pragma_query_value(None, name, |row| row.get::<_, i32>(0));
        if number("application_id")? != APPLICATION_ID {
            return Err(Error::NotAStudy);
        }
        let version = number("user_version")?;
        if version > FILE_VERSION {
            return Err(Error::TooNew);
        }
        verify_record_crcs(&db, version)?;
        let sql = if version < 2 {
            "SELECT id, kind, parent, item, position, text, detail, '{}' FROM record"
        } else {
            "SELECT id, kind, parent, item, position, text, detail, extra_values FROM record"
        };
        let mut stmt = db.prepare(sql)?;
        let records: Vec<Record> = stmt.query_map([], read_record)?.collect::<rusqlite::Result<_>>()?;
        let mut records = if version < 4 { migrate_records_to_v4(records) } else { records };
        records.sort_by_key(|r| r.position);
        Ok(records)
    }

    /// Recovers all readable records, setup, and embedded P&ID assets from a damaged study file
    /// into a brand-new valid v4 study at `target`, without ever modifying `source`.
    ///
    /// Opens `source` read-only without CRC rejection, copies all intact records and P&ID assets,
    /// converts legacy v<=3 scenarios to v4 causes+scenarios if needed, recalculates fresh
    /// per-record CRCs, and verifies that `target` opens cleanly.
    pub fn recover_damaged_copy(source: &Path, target: &Path, key: Option<&str>) -> Result<()> {
        if is_same_file(source, target) {
            return Err(Error::AlreadyExists);
        }
        if !source.is_file() {
            return Err(Error::NotFound);
        }
        let encrypted = is_encrypted(source)?;
        let key = key.filter(|text| !text.is_empty());
        if encrypted {
            let Some(secret) = key else {
                return Err(Error::PassphraseRequired);
            };
            if secret.contains('\0') {
                return Err(Error::WrongPassphrase);
            }
        }
        let active_key = if encrypted { key } else { None };

        // Read everything intact from `source` strictly read-only, skipping CRC rejection.
        let (title, records, pid_assets) = {
            let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let db = Connection::open_with_flags(source, flags)?;
            db.busy_timeout(Duration::from_millis(500))?;
            if let Some(secret) = active_key {
                apply_key(&db, secret)?;
            }
            db.execute_batch("PRAGMA query_only = ON;")?;
            if encrypted {
                let verify = db.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0));
                if let Err(error) = verify {
                    return Err(match error.sqlite_error_code() {
                        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => Error::InUse,
                        _ => Error::WrongPassphrase,
                    });
                }
            }
            let number = |name: &str| db.pragma_query_value(None, name, |row| row.get::<_, i32>(0));
            if number("application_id")? != APPLICATION_ID {
                return Err(Error::NotAStudy);
            }
            let version = number("user_version")?;
            if version > FILE_VERSION {
                return Err(Error::TooNew);
            }
            let title: String = db
                .query_row("SELECT value FROM info WHERE key = 'title'", [], |row| row.get(0))
                .optional()?
                .unwrap_or_default();

            let sql = if version < 2 {
                "SELECT id, kind, parent, item, position, text, detail, '{}' FROM record"
            } else {
                "SELECT id, kind, parent, item, position, text, detail, extra_values FROM record"
            };
            let mut stmt = db.prepare(sql)?;
            let mut rows = stmt.query([])?;
            let mut records = Vec::new();
            while let Some(row) = rows.next()? {
                if let Ok(record) = read_record(row) {
                    records.push(record);
                }
            }
            drop(rows);
            drop(stmt);
            let records = if version < 4 { migrate_records_to_v4(records) } else { records };

            let has_pid_assets: bool = db
                .query_row(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pid_asset' LIMIT 1",
                    [],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            let mut pid_assets: Vec<(String, String, Vec<u8>)> = Vec::new();
            if has_pid_assets {
                let mut asset_stmt = db.prepare("SELECT id, name, bytes FROM pid_asset")?;
                let mut asset_rows = asset_stmt.query([])?;
                while let Some(row) = asset_rows.next()? {
                    if let (Ok(id), Ok(name), Ok(bytes)) = (row.get(0), row.get(1), row.get(2)) {
                        pid_assets.push((id, name, bytes));
                    }
                }
            }
            (title, records, pid_assets)
        };

        // Write a brand-new v4 study atomically to a sibling temp file, then rename into `target`.
        let name = target.file_name().unwrap_or_default().to_string_lossy();
        let working = target.with_file_name(format!("{name}.{}.part", uuid::Uuid::new_v4()));
        let made = (|| -> Result<()> {
            std::fs::File::create_new(&working)?;
            let dest = Connection::open_with_flags(
                &working,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
            )?;
            dest.busy_timeout(Duration::from_millis(500))?;
            if let Some(secret) = active_key {
                apply_key(&dest, secret)?;
            }
            dest.execute_batch(&format!(
                "BEGIN; {TABLES}
                 PRAGMA application_id = {APPLICATION_ID};
                 PRAGMA user_version = {FILE_VERSION};
                 COMMIT;"
            ))?;
            let tx = dest.unchecked_transaction()?;
            dest.prepare_cached("INSERT OR REPLACE INTO info VALUES ('title', ?1)")?.execute([&title])?;
            for record in &records {
                let extra =
                    if record.values.is_empty() { "{}".to_owned() } else { serde_json::to_string(&record.values)? };
                dest.prepare_cached(
                    "INSERT OR REPLACE INTO record (id, kind, parent, item, position, text, detail, extra_values) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )?
                .execute(params![
                    record.id,
                    record.kind.as_str(),
                    record.parent,
                    record.item,
                    record.position,
                    record.text,
                    record.detail,
                    extra,
                ])?;
                upsert_record_crc(&dest, record)?;
            }
            setup::seed(&dest)?;
            for (id, asset_name, bytes) in &pid_assets {
                dest.prepare_cached("INSERT OR REPLACE INTO pid_asset (id, name, bytes) VALUES (?1, ?2, ?3)")?
                    .execute(params![id, asset_name, bytes])?;
            }
            leftover::mark(&dest, &[])?;
            tx.commit()?;
            dest.execute_batch("VACUUM;")?;
            dest.close().map_err(|(_, error)| error)?;

            std::fs::rename(&working, target)?;
            let _ = std::fs::remove_file(leftover::side_file(target));
            let mut shm = target.as_os_str().to_owned();
            shm.push("-shm");
            let _ = std::fs::remove_file(shm);
            Ok(())
        })();
        if made.is_err() {
            let _ = std::fs::remove_file(&working);
            let _ = std::fs::remove_file(leftover::side_file(&working));
            return made;
        }

        // Verify the recovered copy opens cleanly with valid v4 header and per-record CRCs.
        Study::open_readonly(target, active_key)?;
        Ok(())
    }

    /// Saves a byte-for-byte backup of the study file beside it before upgrading from `from_version`.
    fn write_upgrade_backup(&self, from_version: i32) -> Result<PathBuf> {
        let backup = upgrade_backup_path(&self.path, from_version);
        let name = backup.file_name().unwrap_or_default().to_string_lossy();
        let working = backup.with_file_name(format!("{name}.{}.part", uuid::Uuid::new_v4()));
        // Temporarily release the exclusive lock so copying the file succeeds on Windows too.
        self.db.execute_batch("PRAGMA locking_mode = NORMAL; BEGIN IMMEDIATE; COMMIT;")?;
        let copied = (|| -> Result<()> {
            std::fs::copy(&self.path, &working)?;
            std::fs::rename(&working, &backup)?;
            Ok(())
        })();
        let relock = self.db.execute_batch("PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE; COMMIT;");
        if copied.is_err() {
            let _ = std::fs::remove_file(&working);
        }
        copied?;
        relock?;
        Ok(backup)
    }

    /// Brings a study made by an earlier version of Hazwright up to date, and adds
    /// the settings of any part of the program that it has not met yet.
    pub(crate) fn upgrade(&self, from: i32) -> Result<()> {
        self.write(|| {
            if from < 2 {
                self.db.execute_batch("ALTER TABLE record ADD COLUMN extra_values TEXT NOT NULL DEFAULT '{}';")?;
            }
            self.db.execute_batch(
                "CREATE INDEX IF NOT EXISTS record_lookup ON record (kind, text COLLATE NOCASE, position)
                     WHERE kind IN ('safeguard', 'recommendation');
                 CREATE TABLE IF NOT EXISTS pid_asset (
                     id    TEXT PRIMARY KEY,
                     name  TEXT NOT NULL,
                     bytes BLOB NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS record_crc (
                     id  TEXT PRIMARY KEY,
                     crc INTEGER NOT NULL
                 );",
            )?;
            // One transaction, so a power cut leaves either the old file or the new one.
            setup::seed(&self.db)?;
            if from < 4 {
                migrate_db_to_v4(&self.db)?;
                self.db.execute_batch("DELETE FROM history; DELETE FROM record_crc;")?;
            }
            let crc_count: i64 = self.db.query_row("SELECT count(*) FROM record_crc", [], |row| row.get(0))?;
            if crc_count == 0 {
                backfill_record_crcs(&self.db)?;
            }
            if from < FILE_VERSION {
                self.db.execute_batch(&format!("PRAGMA user_version = {FILE_VERSION};"))?;
            }
            Ok(())
        })
    }

    fn connect(path: &Path, passphrase: Option<&str>, verify_key: bool) -> Result<Study> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(Duration::from_millis(500))?;
        if let Some(key) = passphrase {
            if verify_key {
                // If the passphrase is wrong, closing must not touch or remove any `-wal` side file.
                db.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
            }
            apply_key(&db, key)?;
            if verify_key {
                let verify = db.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0));
                if let Err(error) = verify {
                    return Err(match error.sqlite_error_code() {
                        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => Error::InUse,
                        _ => Error::WrongPassphrase,
                    });
                }
                db.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, false)?;
            }
        }
        // EXCLUSIVE keeps the lock until closed; FULL waits for disk confirmation on every save;
        // wal_autocheckpoint=0 reserves checkpointing for `tidy`; temp_store=MEMORY and 16 MB cache keep B-trees hot.
        db.execute_batch(
            "PRAGMA locking_mode = EXCLUSIVE;
             PRAGMA synchronous = FULL;
             PRAGMA wal_autocheckpoint = 0;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -16000;",
        )?;
        let mut study = Study::around(db, path);
        study.passphrase = passphrase.map(str::to_owned);
        Ok(study)
    }

    pub(crate) fn around(db: Connection, path: &Path) -> Study {
        Study {
            db,
            path: path.to_owned(),
            wal_path: leftover::side_file(path),
            passphrase: None,
            in_file: RefCell::default(),
            notice: RefCell::default(),
        }
    }

    /// SQLite would empty a long side file by itself, but that is turned off (see
    /// `connect`), so do it here in case nobody has called `tidy` for a while.
    pub(crate) fn tidy_if_long(&self) {
        if std::fs::metadata(&self.wal_path).is_ok_and(|side| side.len() > 4_000_000) {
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
    /// needs one wait for the disk, where SQLite's default needs several.
    fn use_write_ahead_log(&self) -> Result<()> {
        self.db.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))?;
        Ok(())
    }

    /// Moves recent saves from the `-wal` side file into the study itself and empties it.
    pub fn tidy(&self) -> Result<()> {
        let stamp = leftover::stamp(&self.db)?;
        let moved =
            self.db.prepare_cached("PRAGMA wal_checkpoint(TRUNCATE)")?.query_row([], |row| row.get::<_, i32>(0));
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
        let count =
            self.db.prepare_cached("SELECT count(*) FROM record")?.query_row([], |row| row.get::<_, i64>(0))? as usize;
        let mut query = self
            .db
            .prepare_cached("SELECT id, kind, parent, item, position, text, detail, extra_values FROM record")?;
        let mut rows = query.query([])?;
        let mut records = Vec::with_capacity(count);
        while let Some(row) = rows.next()? {
            records.push(read_record(row)?);
        }
        records.sort_by_key(|r| r.position);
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

    /// Clears all undo/redo history rows without altering records, drafts, or CRCs.
    pub fn clear_history(&mut self) -> Result<()> {
        self.write(|| {
            self.db.execute("DELETE FROM history", [])?;
            Ok(())
        })
    }

    /// Keeps half-typed text safe. The text is opaque here: only the screen reads it.
    pub fn save_draft(&self, draft: Option<&str>) -> Result<()> {
        self.write(|| match draft {
            Some(text) => self.set_info("draft", text),
            None => {
                self.db.prepare_cached("DELETE FROM info WHERE key = 'draft'")?.execute([])?;
                Ok(())
            }
        })
    }

    /// Stores a P&ID PDF (or drawing binary) inside the study file outside undo history.
    pub fn save_pid_asset(&mut self, id: &str, name: &str, bytes: &[u8]) -> Result<()> {
        if id.trim().is_empty() {
            return Err(Error::Rule("That drawing could not be kept in the study."));
        }
        self.write(|| {
            self.db
                .prepare_cached("INSERT OR REPLACE INTO pid_asset (id, name, bytes) VALUES (?1, ?2, ?3)")?
                .execute(params![id, name, bytes])?;
            Ok(())
        })
    }

    /// Loads a stored P&ID asset's `(name, bytes)` by id, if present.
    pub fn load_pid_asset(&self, id: &str) -> Result<Option<(String, Vec<u8>)>> {
        Ok(self
            .db
            .prepare_cached("SELECT name, bytes FROM pid_asset WHERE id = ?1")?
            .query_row([id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?)
    }

    /// Removes a stored P&ID asset by id.
    pub fn delete_pid_asset(&mut self, id: &str) -> Result<()> {
        self.write(|| {
            self.db.prepare_cached("DELETE FROM pid_asset WHERE id = ?1")?.execute([id])?;
            Ok(())
        })
    }

    /// Lists all stored P&ID assets as `(id, name)` pairs.
    pub fn list_pid_assets(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self.db.prepare_cached("SELECT id, name FROM pid_asset ORDER BY id")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Writes a second file that is safe to send to someone: the study as it is now,
    /// without the undo history or any half-typed text. Replaces an existing target file
    /// atomically via a temp file, while strictly refusing to overwrite the open study.
    pub fn save_copy(&self, target: &Path) -> Result<()> {
        self.export_copy(target, self.passphrase.as_deref())
    }

    /// Writes a clean, history-free encrypted copy of this study using `passphrase`.
    pub fn encrypt_copy(&self, target: &Path, passphrase: &str) -> Result<()> {
        validate_passphrase(passphrase)?;
        self.export_copy(target, Some(passphrase))
    }

    fn export_copy(&self, target: &Path, passphrase: Option<&str>) -> Result<()> {
        if is_same_file(&self.path, target) {
            return Err(Error::AlreadyExists);
        }
        let name = target.file_name().unwrap_or_default().to_string_lossy();
        let working = target.with_file_name(format!("{name}.{}.part", uuid::Uuid::new_v4()));
        let made = (|| -> Result<()> {
            if let Some(key) = passphrase {
                std::fs::File::create_new(&working)?;
                let working_str = working.to_string_lossy();
                self.db.execute_batch(&format!(
                    "ATTACH DATABASE {} AS export_db KEY {};",
                    sql_string(&working_str),
                    sql_string(key),
                ))?;
                let exported =
                    self.db.query_row("SELECT sqlcipher_export('export_db')", [], |_| Ok(())).map_err(Error::from);
                let _ = self.db.execute_batch("DETACH DATABASE export_db;");
                exported?;
                remove_history(&working, Some(key))?;
            } else {
                self.db.execute("VACUUM INTO ?1", [working.to_string_lossy()])?;
                remove_history(&working, None)?;
            }
            std::fs::rename(&working, target)?;
            let _ = std::fs::remove_file(leftover::side_file(target));
            let mut shm = target.as_os_str().to_owned();
            shm.push("-shm");
            let _ = std::fs::remove_file(shm);
            Ok(())
        })();
        if made.is_err() {
            let _ = std::fs::remove_file(&working);
            let _ = std::fs::remove_file(leftover::side_file(&working));
        }
        made.map_err(map_export_error)
    }

    fn info(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .db
            .prepare_cached("SELECT value FROM info WHERE key = ?1")?
            .query_row([key], |row| row.get(0))
            .optional()?)
    }

    pub(crate) fn set_info(&self, key: &str, value: &str) -> Result<()> {
        self.db.prepare_cached("INSERT OR REPLACE INTO info VALUES (?1, ?2)")?.execute(params![key, value])?;
        Ok(())
    }
}

/// Deletes any `pid_asset` rows not referenced by an `assetId` in `setup:pid`'s `documents` array.
/// Called only on exported copies so the live study retains removed PDFs for Undo.
fn prune_unreferenced_pid_assets(db: &Connection) -> Result<()> {
    let has_table: bool = db
        .query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pid_asset' LIMIT 1", [], |_| Ok(true))
        .optional()?
        .unwrap_or(false);
    if !has_table {
        return Ok(());
    }
    let detail: Option<String> =
        db.query_row("SELECT detail FROM record WHERE id = 'setup:pid'", [], |row| row.get(0)).optional()?;
    let mut referenced = std::collections::HashSet::new();
    if let Some(json) = detail
        && let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&json)
        && let Some(docs) = parsed.get("documents").and_then(|v| v.as_array())
    {
        for doc in docs {
            if let Some(asset_id) = doc.get("assetId").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                referenced.insert(asset_id.to_owned());
            }
        }
    }
    let ids: Vec<String> = {
        let mut stmt = db.prepare("SELECT id FROM pid_asset")?;
        stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?
    };
    for id in ids {
        if !referenced.contains(&id) {
            db.execute("DELETE FROM pid_asset WHERE id = ?1", [&id])?;
        }
    }
    Ok(())
}

/// Empties the history and unreferenced P&ID assets of an exported study file that nothing else
/// has open. The final `VACUUM` rewrites the file, so removed words and PDFs are not left behind
/// in unused space.
fn remove_history(path: &Path, passphrase: Option<&str>) -> Result<()> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    if let Some(key) = passphrase {
        apply_key(&db, key)?;
        db.execute_batch(&format!(
            "PRAGMA application_id = {APPLICATION_ID};
             PRAGMA user_version = {FILE_VERSION};"
        ))?;
    }
    db.execute_batch("DELETE FROM history; DELETE FROM info WHERE key = 'draft';")?;
    prune_unreferenced_pid_assets(&db)?;
    leftover::mark(&db, &[])?;
    db.execute_batch("VACUUM;")?;
    db.close().map_err(|(_, error)| error)?;
    Ok(())
}

/// Chooses a non-existent sibling path for a pre-upgrade backup, e.g.
/// `study.hazw` (v3) -> `study.v3-backup.hazw` (or `study.v3-backup-2.hazw` if taken).
fn upgrade_backup_path(path: &Path, from_version: i32) -> PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let ext = path.extension().map(|e| e.to_string_lossy());
    let candidate = |suffix: &str| match &ext {
        Some(e) if !e.is_empty() => path.with_file_name(format!("{stem}.v{from_version}-backup{suffix}.{e}")),
        _ => path.with_file_name(format!("{stem}.v{from_version}-backup{suffix}")),
    };
    let first = candidate("");
    if !first.exists() {
        return first;
    }
    for n in 2.. {
        let next = candidate(&format!("-{n}"));
        if !next.exists() {
            return next;
        }
    }
    unreachable!()
}

/// Converts v<=3 records (scenarios sitting directly under deviations, with optional
/// `cause.group` grouping) into the v4 tree (`deviation > cause > scenario`).
///
/// - For each deviation, walks its legacy scenarios in position order.
/// - Scenarios sharing the same non-empty `cause.group` value collapse into one `Kind::Cause`
///   record, keeping the first row's cause wording and filling any missing cause-side values.
/// - Every other scenario gets its own `Kind::Cause` record.
/// - Cause wording moves from `scenario.text` to `cause.text`; `scenario.text` becomes `""`.
/// - Cause-side custom column values (columns placed left of `consequence` in `setup:hazop`)
///   move from the scenario to the cause; ratings and right-side values stay on the scenario.
/// - `cause.group` is dropped.
/// - Scenario IDs are preserved verbatim so links, LOPA (`lopa.from`), P&ID pins, and bowties
///   stay valid without repointing.
/// - Idempotent: already-v4 scenarios whose parent is a `Kind::Cause` are left intact.
pub(crate) fn migrate_records_to_v4(records: Vec<Record>) -> Vec<Record> {
    let existing_causes: HashSet<String> =
        records.iter().filter(|r| r.kind == Kind::Cause).map(|r| r.id.clone()).collect();
    let has_legacy = records.iter().any(|r| {
        (r.kind == Kind::Scenario && !r.parent.as_deref().is_some_and(|p| existing_causes.contains(p)))
            || r.values.contains_key("cause.group")
    });
    if !has_legacy {
        return records;
    }

    let hazop_setup: HazopSetup = records
        .iter()
        .find(|r| r.kind == Kind::Setup && (r.id == "setup:hazop" || r.text == "hazop"))
        .and_then(|r| serde_json::from_str(&r.detail).ok())
        .unwrap_or_default();
    let cause_keys = hazop_setup.cause_value_keys();

    let mut next_cause_pos_by_parent: HashMap<Option<String>, i64> = HashMap::new();
    for r in &records {
        if r.kind == Kind::Cause {
            let entry = next_cause_pos_by_parent.entry(r.parent.clone()).or_insert(0);
            *entry = (*entry).max(r.position + 1);
        }
    }

    let mut kept = Vec::with_capacity(records.len());
    let mut legacy_by_parent: BTreeMap<Option<String>, Vec<Record>> = BTreeMap::new();
    for mut record in records {
        if record.kind == Kind::Scenario && !record.parent.as_deref().is_some_and(|p| existing_causes.contains(p)) {
            legacy_by_parent.entry(record.parent.clone()).or_default().push(record);
        } else {
            record.values.remove("cause.group");
            kept.push(record);
        }
    }

    for (parent_opt, mut scenarios) in legacy_by_parent {
        scenarios.sort_by(|a, b| a.position.cmp(&b.position).then_with(|| a.id.cmp(&b.id)));
        let mut next_cause_pos = next_cause_pos_by_parent.get(&parent_opt).copied().unwrap_or(0);
        let mut group_to_cause_idx: HashMap<String, usize> = HashMap::new();
        let mut causes: Vec<(Record, Vec<Record>)> = Vec::new();

        for mut sc in scenarios {
            let group = sc.values.remove("cause.group").map(|v| clean(&v)).filter(|v| !v.is_empty());
            let mut cause_vals = Values::new();
            sc.values.retain(|k, v| {
                if cause_keys.contains(k) {
                    cause_vals.insert(k.clone(), v.clone());
                    false
                } else {
                    true
                }
            });
            let cause_text = std::mem::take(&mut sc.text);

            if let Some(idx) = group.as_deref().and_then(|g| group_to_cause_idx.get(g).copied()) {
                for (k, v) in cause_vals {
                    causes[idx].0.values.entry(k).or_insert(v);
                }
                sc.parent = Some(causes[idx].0.id.clone());
                sc.position = causes[idx].1.len() as i64;
                causes[idx].1.push(sc);
            } else {
                let mut cause = Record::new(Kind::Cause, parent_opt.as_deref(), &cause_text);
                cause.position = next_cause_pos;
                next_cause_pos += 1;
                cause.values = cause_vals;
                sc.parent = Some(cause.id.clone());
                sc.position = 0;
                let idx = causes.len();
                if let Some(g) = group {
                    group_to_cause_idx.insert(g, idx);
                }
                causes.push((cause, vec![sc]));
            }
        }

        for (cause, scs) in causes {
            kept.push(cause);
            kept.extend(scs);
        }
    }

    kept
}

/// Applies `migrate_records_to_v4` to the `record` table inside an active transaction.
fn migrate_db_to_v4(db: &Connection) -> Result<()> {
    let records: Vec<Record> = {
        let mut query =
            db.prepare("SELECT id, kind, parent, item, position, text, detail, extra_values FROM record")?;
        query.query_map([], read_record)?.collect::<rusqlite::Result<_>>()?
    };
    let migrated = migrate_records_to_v4(records);
    db.execute("DELETE FROM record", [])?;
    let mut insert = db.prepare_cached(
        "INSERT INTO record (id, kind, parent, item, position, text, detail, extra_values) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )?;
    for record in &migrated {
        let extra = if record.values.is_empty() { "{}".to_owned() } else { serde_json::to_string(&record.values)? };
        insert.execute(params![
            record.id,
            record.kind.as_str(),
            record.parent,
            record.item,
            record.position,
            record.text,
            record.detail,
            extra,
        ])?;
    }
    Ok(())
}

/// Turns one table row (`SELECT id, kind, parent, item, position, text, detail, extra_values`) into a `Record`.
pub(crate) fn read_record(row: &Row) -> rusqlite::Result<Record> {
    let kind_str = row.get_ref(1)?.as_str()?;
    let kind = Kind::parse(kind_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(1, rusqlite::types::Type::Text, "unknown kind".into())
    })?;
    let raw_values = row.get_ref(7)?.as_str()?;
    let values = if raw_values.is_empty() || raw_values == "{}" {
        crate::model::Values::new()
    } else {
        serde_json::from_str(raw_values).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(error))
        })?
    };
    Ok(Record {
        id: row.get(0)?,
        kind,
        parent: row.get(2)?,
        item: row.get(3)?,
        position: row.get(4)?,
        text: row.get(5)?,
        detail: row.get(6)?,
        values,
    })
}

const FILE_IN_USE_HINT: &str = "Could not overwrite the file because it is open in another program (such as Word, Excel, or Acrobat). Close it and try again.";

fn is_file_in_use(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied || matches!(error.raw_os_error(), Some(5 | 32))
}

fn map_export_error(error: Error) -> Error {
    match error {
        Error::File(ref io_err) if is_file_in_use(io_err) => Error::Rule(FILE_IN_USE_HINT),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_permission_denied_and_windows_sharing_errors_to_clear_hint() {
        for err in [
            std::io::Error::new(std::io::ErrorKind::PermissionDenied, "access denied"),
            std::io::Error::from_raw_os_error(5),
            std::io::Error::from_raw_os_error(32),
        ] {
            let mapped = map_export_error(Error::File(err));
            assert_eq!(mapped.to_string(), FILE_IN_USE_HINT);
        }
        let other = map_export_error(Error::File(std::io::Error::new(std::io::ErrorKind::NotFound, "missing")));
        assert!(matches!(other, Error::File(_)));
    }
}
