//! A setup file: everything a team has chosen for one study, without any of the
//! study's words. Save it once, then load it into each new study.
//!
//! It is plain JSON, one entry for each part of the program:
//! `{"hazwright":"setup","sections":{"matrix":{...},"hazop":{...},"report":{...}}}`.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::actions::Action;
use crate::error::{Error, Result};
use crate::governance;
use crate::hazop::{self, HazopEdit};
use crate::history::Step;
use crate::leftover;
use crate::lopa::{self, LopaEdit};
use crate::matrix::{self, MatrixEdit};
use crate::report::{self, ReportEdit};
use crate::setup;
use crate::study::Study;

#[derive(Serialize, Deserialize)]
struct SetupFile {
    hazwright: String,
    sections: Map<String, Value>,
}

/// The text of a setup file holding these sections.
pub(crate) fn file_text(sections: Map<String, Value>) -> Result<String> {
    Ok(serde_json::to_string_pretty(&SetupFile { hazwright: "setup".into(), sections })?)
}

const NOT_A_SETUP: Error = Error::Rule("That file is not a Hazwright setup file.");

impl Study {
    /// The text of a setup file holding this study's settings.
    pub fn setup_file(&self) -> Result<String> {
        let mut sections = Map::new();
        let mut query = self.db.prepare_cached("SELECT text, detail FROM record WHERE kind = 'setup' ORDER BY text")?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        for row in rows {
            let (name, json) = row?;
            // Cover details, workshop governance, and study-specific v2/v2.2 sections (excluding
            // reusable quality check definitions and worksheet appearance) belong to this study, not to the next one.
            if name == report::DETAILS
                || name == governance::NAME
                || (setup::is_v2_section(&name) && name != "quality" && name != "appearance")
            {
                continue;
            }
            sections.insert(name, serde_json::from_str(&json)?);
        }
        file_text(sections)
    }

    /// A new study that starts from the text of a setup file. The setup is how the study
    /// begins, not a change made to it, so Undo does not take it away. If the setup is
    /// no good, no study is left behind.
    pub fn create_with_setup(path: &Path, title: &str, setup: &str) -> Result<Study> {
        let study = Study::create(path, title)?;
        apply_initial_setup(study, path, setup)
    }

    /// A new encrypted study that starts from the text of a setup file.
    pub fn create_encrypted_with_setup(path: &Path, title: &str, setup: &str, passphrase: &str) -> Result<Study> {
        let study = Study::create_encrypted(path, title, passphrase)?;
        apply_initial_setup(study, path, setup)
    }
}

fn apply_initial_setup(mut study: Study, path: &Path, setup: &str) -> Result<Study> {
    let loaded = study.apply(Action::UseSetup { json: setup.into() }).and_then(|_| {
        study.write(|| {
            study.db.prepare_cached("DELETE FROM history")?.execute([])?;
            Ok(())
        })
    });
    if let Err(error) = loaded {
        drop(study); // close the file before removing it
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(leftover::side_file(path));
        return Err(error);
    }
    let _ = study.tidy();
    Ok(study)
}

/// Loads each part through that part's own edit, so a file is checked by the same
/// rules as a change made on screen. A part this version does not know is skipped.
pub(crate) fn apply(step: &mut Step, json: &str) -> Result<()> {
    let file: SetupFile = serde_json::from_str(json).map_err(|_| NOT_A_SETUP)?;
    if file.hazwright != "setup" {
        return Err(NOT_A_SETUP);
    }
    // A report layout names its logo and letterhead, so they are gathered first.
    let mut pictures = std::collections::BTreeMap::new();
    for (name, value) in &file.sections {
        if name.starts_with(report::PICTURE) {
            let picture = serde_json::from_value(value.clone()).map_err(|_| NOT_A_SETUP)?;
            pictures.insert(format!("setup:{name}"), picture);
        }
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
            report::NAME => {
                let setup = serde_json::from_value(value).map_err(|_| NOT_A_SETUP)?;
                report::apply(step, ReportEdit::Replace { setup, pictures: pictures.clone() })?;
            }
            "quality" => {
                let serialized = serde_json::to_string(&value).map_err(|_| NOT_A_SETUP)?;
                setup::write_section(step, "quality", &serialized)?;
            }
            "appearance" => {
                let serialized = serde_json::to_string(&value).map_err(|_| NOT_A_SETUP)?;
                setup::write_section(step, "appearance", &serialized)?;
            }
            _ => {}
        }
    }
    Ok(())
}
