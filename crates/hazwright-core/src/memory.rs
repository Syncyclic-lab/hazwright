//! A study held in memory, for places with no disk, such as a web page on a phone.
//! The Windows program never uses this: it is only built with the `memory` feature.
//! Every action, undo and redo works exactly as it does on a file.

use std::path::PathBuf;

use rusqlite::{Connection, MAIN_DB};

use crate::error::{Error, Result};
use crate::setup;
use crate::study::{APPLICATION_ID, FILE_VERSION, Study, TABLES};

impl Study {
    /// A new, empty study that lives only in memory.
    pub fn in_memory(title: &str) -> Result<Study> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(&format!(
            "BEGIN; {TABLES}
             PRAGMA application_id = {APPLICATION_ID};
             PRAGMA user_version = {FILE_VERSION};
             COMMIT;"
        ))?;
        let study = Study { db, path: PathBuf::from("memory.hazw") };
        study.set_info("title", title)?;
        setup::seed(&study.db)?;
        Ok(study)
    }

    /// Brings back a study from the bytes that `to_bytes` returned.
    pub fn from_bytes(bytes: &[u8]) -> Result<Study> {
        let mut db = Connection::open_in_memory()?;
        db.deserialize_read_exact(MAIN_DB, bytes, bytes.len(), false)?;
        let id: i32 = db.pragma_query_value(None, "application_id", |row| row.get(0))?;
        if id != APPLICATION_ID {
            return Err(Error::NotAStudy);
        }
        let version: i32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version > FILE_VERSION {
            return Err(Error::TooNew);
        }
        let study = Study { db, path: PathBuf::from("memory.hazw") };
        study.upgrade(version)?;
        Ok(study)
    }

    /// The whole study, history included, as one block of bytes to keep somewhere.
    pub fn to_bytes(&mut self) -> Result<Vec<u8>> {
        Ok(self.db.serialize(MAIN_DB)?.to_vec())
    }
}
