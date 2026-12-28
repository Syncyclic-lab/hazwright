//! A setup file: everything a team has chosen for one study, without any of the
//! study's words. Save it once, then load it into each new study.
//!
//! It is plain JSON, one entry for each part of the program:
//! `{"hazwright":"setup","sections":{"matrix":{...},"hazop":{...}}}`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{Error, Result};
use crate::hazop::{self, HazopEdit};
use crate::history::Step;
use crate::lopa::{self, LopaEdit};
use crate::matrix::{self, MatrixEdit};
use crate::study::Study;

#[derive(Serialize, Deserialize)]
struct SetupFile {
    hazwright: String,
    sections: Map<String, Value>,
}

const NOT_A_SETUP: Error = Error::Rule("That file is not a Hazwright setup file.");

impl Study {
    /// The text of a setup file holding this study's settings.
    pub fn setup_file(&self) -> Result<String> {
        let mut sections = Map::new();
        let mut query = self.db.prepare("SELECT text, detail FROM record WHERE kind = 'setup' ORDER BY text")?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        for row in rows {
            let (name, json) = row?;
            sections.insert(name, serde_json::from_str(&json)?);
        }
        Ok(serde_json::to_string_pretty(&SetupFile { hazwright: "setup".into(), sections })?)
    }
}

/// Loads each part through that part's own edit, so a file is checked by the same
/// rules as a change made on screen. A part this version does not know is skipped.
pub(crate) fn apply(step: &mut Step, json: &str) -> Result<()> {
    let file: SetupFile = serde_json::from_str(json).map_err(|_| NOT_A_SETUP)?;
    if file.hazwright != "setup" {
        return Err(NOT_A_SETUP);
    }
    for (name, value) in file.sections {
        match name.as_str() {
            matrix::NAME => {
                let matrix = serde_json::from_value(value).map_err(|_| NOT_A_SETUP)?;
                matrix::apply(step, MatrixEdit::Replace { matrix })?;
            }
            hazop::NAME => {
                let setup = serde_json::from_value(value).map_err(|_| NOT_A_SETUP)?;
                hazop::apply(step, HazopEdit::Replace { setup })?;
            }
            lopa::NAME => {
                let setup = serde_json::from_value(value).map_err(|_| NOT_A_SETUP)?;
                lopa::apply(step, LopaEdit::Replace { setup })?;
            }
            _ => {}
        }
    }
    Ok(())
}
