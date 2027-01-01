//! Starting a study from work done somewhere else.
//!
//! The `hazwright-import` crate reads another program's file and hands the result
//! to this file as an `Imported`: ordinary records, and the settings they need.
//! This file knows nothing about Excel or Word. It only makes the study, checking
//! the settings by the same rules as a change made on screen.

use std::path::Path;

use serde::Serialize;

use crate::actions::Action;
use crate::error::{Error, Result};
use crate::hazop::{self, HazopEdit, HazopSetup};
use crate::leftover;
use crate::lopa::{self, LopaEdit, LopaSetup};
use crate::matrix::{self, Matrix, MatrixEdit};
use crate::model::{Kind, Record, clean};
use crate::study::Study;

/// A checklist from the old study. Its questions come in unanswered, so that the team
/// answers each one again with the old answer beside it. The shape matches
/// `CustomChecklist` in `ui/src/checklists/checklists.ts`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct OldChecklist {
    pub id: String,
    pub title: String,
    pub standard: String,
    pub description: String,
    pub sections: Vec<String>,
    pub questions: Vec<OldQuestion>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OldQuestion {
    pub id: String,
    pub section: String,
    pub prompt: String,
    /// How it is answered, such as "yes-no-na".
    #[serde(rename = "type")]
    pub kind: String,
    /// What was answered last time, if anything was.
    #[serde(rename = "lastTime", skip_serializing_if = "Option::is_none")]
    pub last_time: Option<LastAnswer>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LastAnswer {
    pub answer: String,
    pub comment: String,
}

impl OldChecklist {
    pub fn new(title: &str, sections: Vec<String>, questions: Vec<OldQuestion>) -> OldChecklist {
        let id = uuid::Uuid::new_v4().to_string();
        OldChecklist { id, title: title.to_owned(), sections, questions, ..OldChecklist::default() }
    }
}

impl OldQuestion {
    /// A question answered Yes, No or N/A.
    pub fn new(section: &str, prompt: &str, last_time: Option<LastAnswer>) -> OldQuestion {
        OldQuestion {
            id: uuid::Uuid::new_v4().to_string(),
            section: section.to_owned(),
            prompt: prompt.to_owned(),
            kind: "yes-no-na".to_owned(),
            last_time,
        }
    }
}

/// Everything a new study is filled with. Settings left as `None` stay as the
/// study would have them anyway: the standard ones, or those of the template.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Imported {
    pub matrix: Option<Matrix>,
    pub hazop: Option<HazopSetup>,
    pub lopa: Option<LopaSetup>,
    pub checklists: Vec<OldChecklist>,
    /// A record's `parent` and `item` point at other records in this list.
    pub records: Vec<Record>,
}

impl Study {
    /// A new study holding `imported`, starting from a setup file's text if given.
    /// It is all saved or none of it: after a failure there is no file left behind.
    /// The import is how the study begins, so Undo does not take it away.
    pub fn create_imported(path: &Path, title: &str, setup: Option<&str>, imported: &Imported) -> Result<Study> {
        let mut study = match setup {
            Some(setup) => Study::create_with_setup(path, title, setup)?,
            None => Study::create(path, title)?,
        };
        if let Err(error) = study.fill(imported) {
            drop(study); // close the file before removing it
            let _ = std::fs::remove_file(path);
            let _ = std::fs::remove_file(leftover::side_file(path));
            return Err(error);
        }
        let _ = study.tidy();
        Ok(study)
    }

    fn fill(&mut self, imported: &Imported) -> Result<()> {
        // Settings first: changing columns later would sweep away the values just put in.
        if let Some(matrix) = imported.matrix.clone() {
            self.apply(Action::Matrix { edit: MatrixEdit::Replace { matrix: Box::new(matrix) } })?;
        }
        if let Some(setup) = imported.hazop.clone() {
            self.apply(Action::Hazop { edit: HazopEdit::Replace { setup: Box::new(setup) } })?;
        }
        if let Some(setup) = imported.lopa.clone() {
            self.apply(Action::Lopa { edit: LopaEdit::Replace { setup: Box::new(setup) } })?;
        }
        if !imported.checklists.is_empty() {
            let json = serde_json::json!({ "checklists": imported.checklists }).to_string();
            self.apply(Action::SetSection { section: "checklists".into(), json })?;
        }
        self.write(|| {
            let mut put =
                self.db.prepare_cached("INSERT OR REPLACE INTO record VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")?;
            for record in &imported.records {
                if record.kind == Kind::Setup {
                    return Err(Error::WrongKind); // settings only come in above
                }
                let text = clean(&record.text);
                let detail = clean(&record.detail);
                let values: crate::model::Values = record
                    .values
                    .iter()
                    .map(|(key, value)| (key.clone(), clean(value)))
                    .filter(|(_, value)| !value.is_empty())
                    .collect();
                let values_json = if values.is_empty() { "{}".to_owned() } else { serde_json::to_string(&values)? };
                put.execute(rusqlite::params![
                    record.id,
                    record.kind.as_str(),
                    record.parent,
                    record.item,
                    record.position,
                    text,
                    detail,
                    values_json
                ])?;
                let stored = Record {
                    id: record.id.clone(),
                    kind: record.kind,
                    parent: record.parent.clone(),
                    item: record.item.clone(),
                    position: record.position,
                    text,
                    detail,
                    values,
                };
                crate::study::upsert_record_crc(&self.db, &stored)?;
            }
            self.db.prepare_cached("DELETE FROM history")?.execute([])?;
            Ok(())
        })
    }

    /// The study's settings, for an importer that has to fit its data to them.
    pub fn settings_of(setup: Option<&str>) -> Result<(Matrix, HazopSetup, LopaSetup)> {
        let mut settings = (Matrix::default(), HazopSetup::default(), LopaSetup::default());
        let Some(setup) = setup else { return Ok(settings) };
        let file: serde_json::Value =
            serde_json::from_str(setup).map_err(|_| Error::Rule("That file is not a Hazwright setup file."))?;
        let section = |name: &str| file.get("sections").and_then(|sections| sections.get(name)).cloned();
        if let Some(value) = section(matrix::NAME) {
            settings.0 = serde_json::from_value(value)?;
            settings.0.check()?;
        }
        if let Some(value) = section(hazop::NAME) {
            settings.1 = serde_json::from_value(value)?;
        }
        if let Some(value) = section(lopa::NAME) {
            settings.2 = serde_json::from_value(value)?;
        }
        Ok(settings)
    }
}
