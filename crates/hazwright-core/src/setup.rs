//! Choices a team makes for one study: its risk matrix, and later its own
//! worksheet columns and LOPA rules.
//!
//! Each part of the program keeps its choices in one record of kind `Setup`,
//! with the id `setup:<name>` and the settings written as JSON in `detail`.
//! Because it is an ordinary record, a change to a setting is saved at once, can
//! be undone, and travels inside the study file, with no extra code.
//!
//! To add a part:
//! 1. give it a settings struct with a `Default`,
//! 2. add one line to `seed`,
//! 3. change it through `read` and `write` from an action of its own.

use rusqlite::{Connection, params};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::error::{Error, Result};
use crate::governance::{self, GovernanceData};
use crate::hazop::{self, HazopSetup};
use crate::history::Step;
use crate::lopa::{self, LopaSetup};
use crate::matrix::{self, Matrix};
use crate::model::{Kind, Record};
use crate::report::{self, ReportSetup};
use crate::study::Study;

fn id(name: &str) -> String {
    format!("setup:{name}")
}

/// Puts the starting settings into a study that does not have them yet.
/// It is not a step in the history, so Undo can never take them away.
pub(crate) fn seed(db: &Connection) -> Result<()> {
    add_if_missing(db, matrix::NAME, &Matrix::default())?;
    add_if_missing(db, hazop::NAME, &HazopSetup::default())?;
    add_if_missing(db, lopa::NAME, &LopaSetup::default())?;
    add_if_missing(db, report::NAME, &ReportSetup::default())?;
    add_if_missing(db, report::DETAILS, &std::collections::BTreeMap::<String, String>::new())?;
    add_if_missing(db, governance::NAME, &GovernanceData::default())
}

fn add_if_missing<T: Serialize>(db: &Connection, name: &str, settings: &T) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO record (id, kind, position, text, detail) VALUES (?1, ?2, 0, ?3, ?4)",
        params![id(name), Kind::Setup.as_str(), name, serde_json::to_string(settings)?],
    )?;
    Ok(())
}

/// The settings of one part, as they are part way through a step.
pub(crate) fn read<T: DeserializeOwned>(step: &Step, name: &str) -> Result<T> {
    Ok(serde_json::from_str(&step.get(&id(name))?.detail)?)
}

/// Saves the settings of one part as part of a step.
pub(crate) fn write<T: Serialize>(step: &mut Step, name: &str, settings: &T) -> Result<()> {
    let record = step.get(&id(name))?;
    step.put(Record { detail: serde_json::to_string(settings)?, ..record })
}

impl Study {
    /// The study's risk matrix, for code that only needs to look at it.
    pub fn matrix(&self) -> Result<Matrix> {
        let found = self
            .db
            .query_row("SELECT detail FROM record WHERE id = ?1", [id(matrix::NAME)], |row| row.get::<_, String>(0));
        match found {
            Ok(json) => Ok(serde_json::from_str(&json)?),
            Err(rusqlite::Error::QueryReturnedNoRows) => Err(Error::MissingRecord),
            Err(error) => Err(error.into()),
        }
    }
}
