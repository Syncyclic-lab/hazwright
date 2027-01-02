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

/// The last study, kept inside this one so that a revalidation can always be compared with it.
/// The screen packs it (`ui/src/reports/baseline.ts`) down to what the comparison reads. It has
/// a record of its own, so it is written when it is loaded or removed and at no other time.
const BASELINE: &str = "baseline";

/// V2/v2.2 study sections stored as validated JSON objects in `setup:<section>`.
pub(crate) const V2_SECTIONS: [&str; 13] = [
    "project",
    "pid",
    "checklists",
    "bowties",
    "methodologies",
    "revalidation",
    "sessions",
    "attachments",
    "quality",
    "appearance",
    "prep",
    "signoff",
    BASELINE,
];

const MAX_SECTION_BYTES: usize = 4_000_000;
const MAX_PID_SECTION_BYTES: usize = 16_000_000;
const MAX_BASELINE_BYTES: usize = 16_000_000;

const DEFAULT_PROJECT: &str = "{}";
const DEFAULT_BASELINE: &str = "{}";
/// No list yet: the Sign-off screen then offers the study's team.
const DEFAULT_SIGNOFF: &str = "{}";
const DEFAULT_PID: &str = r#"{"version":1,"documents":[],"markups":[],"bookmarks":[],"quickLinks":[],"pins":[],"defaultPinMode":"cause","layers":{"nodes":true,"flow":true,"tags":true,"notes":true}}"#;
const DEFAULT_CHECKLISTS: &str = r#"{"checklists":[]}"#;
const DEFAULT_BOWTIES: &str = r#"{"diagrams":[]}"#;
const DEFAULT_METHODOLOGIES: &str = r#"{"assessments":[]}"#;
const DEFAULT_REVALIDATION: &str = r#"{"meta":{"baselineLabel":"","baselineDate":"","revalidationDate":"","nextDueDate":"","facilitator":"","methodology":"HAZOP Revalidation","regulatoryBasis":"OSHA 29 CFR 1910.119(e)(6)","notes":""},"mocs":[]}"#;
const DEFAULT_SESSIONS: &str = r#"{"activeSessionId":null,"sessions":[],"parkingLot":[]}"#;
const DEFAULT_ATTACHMENTS: &str = r#"{"attachments":[]}"#;
const DEFAULT_QUALITY: &str = r#"{"disabledBuiltins":[],"rules":[]}"#;
const DEFAULT_APPEARANCE: &str = r##"{"fontFamily":"system","fontSizePx":13,"lineHeight":1.35,"cellPadY":4,"cellPadX":8,"rowMinHeight":28,"headerBg":"#f6f8fb","zebraEnabled":false,"zebraBg":"#f8fafc","borderColor":"#dde4ed","accentColor":"#0f6cbd","badgeStyle":"pill","gridLines":"full"}"##;
const DEFAULT_PREP: &str = r#"{"scope":"","boundaries":"","operatingModes":"","objectives":"","psiChecklist":[],"priorItems":[],"teamRoster":[],"readyChecklist":[]}"#;

pub(crate) fn is_v2_section(name: &str) -> bool {
    V2_SECTIONS.contains(&name)
}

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
    add_if_missing(db, governance::NAME, &GovernanceData::default())?;
    add_raw_if_missing(db, "project", DEFAULT_PROJECT)?;
    add_raw_if_missing(db, "pid", DEFAULT_PID)?;
    add_raw_if_missing(db, "checklists", DEFAULT_CHECKLISTS)?;
    add_raw_if_missing(db, "bowties", DEFAULT_BOWTIES)?;
    add_raw_if_missing(db, "methodologies", DEFAULT_METHODOLOGIES)?;
    add_raw_if_missing(db, "revalidation", DEFAULT_REVALIDATION)?;
    add_raw_if_missing(db, "sessions", DEFAULT_SESSIONS)?;
    add_raw_if_missing(db, "attachments", DEFAULT_ATTACHMENTS)?;
    add_raw_if_missing(db, "quality", DEFAULT_QUALITY)?;
    add_raw_if_missing(db, "appearance", DEFAULT_APPEARANCE)?;
    add_raw_if_missing(db, "prep", DEFAULT_PREP)?;
    add_raw_if_missing(db, "signoff", DEFAULT_SIGNOFF)?;
    add_raw_if_missing(db, BASELINE, DEFAULT_BASELINE)
}

fn add_if_missing<T: Serialize>(db: &Connection, name: &str, settings: &T) -> Result<()> {
    add_raw_if_missing(db, name, &serde_json::to_string(settings)?)
}

fn add_raw_if_missing(db: &Connection, name: &str, json: &str) -> Result<()> {
    let rec_id = id(name);
    let inserted = db
        .prepare_cached("INSERT OR IGNORE INTO record (id, kind, position, text, detail) VALUES (?1, ?2, 0, ?3, ?4)")?
        .execute(params![rec_id, Kind::Setup.as_str(), name, json])?;
    if inserted > 0 {
        let record = Record {
            id: rec_id,
            kind: Kind::Setup,
            parent: None,
            item: None,
            position: 0,
            text: name.to_owned(),
            detail: json.to_owned(),
            values: crate::model::Values::new(),
        };
        crate::study::upsert_record_crc(db, &record)?;
    }
    Ok(())
}

/// The settings of one part, as they are part way through a step.
pub(crate) fn read<T: DeserializeOwned>(step: &Step, name: &str) -> Result<T> {
    Ok(serde_json::from_str(&step.get(&id(name))?.detail)?)
}

/// Saves the settings of one part as part of a step.
pub(crate) fn write<T: Serialize>(step: &mut Step, name: &str, settings: &T) -> Result<()> {
    let before = step.get(&id(name))?;
    let detail = serde_json::to_string(settings)?;
    step.replace(before.clone(), Record { detail, ..before })
}

/// Validates and writes a v2 setup section JSON object as part of a step.
pub(crate) fn write_section(step: &mut Step, section: &str, json: &str) -> Result<()> {
    if !is_v2_section(section) {
        return Err(Error::Rule("Hazwright does not know that part of the setup."));
    }
    let (limit, too_large) = match section {
        "pid" => (MAX_PID_SECTION_BYTES, "The P&ID marks are too large to save (over 16 MB)."),
        BASELINE => (MAX_BASELINE_BYTES, "That last study is too large to keep in this one (over 16 MB)."),
        _ => (MAX_SECTION_BYTES, "That part of the study is too large to save (over 4 MB)."),
    };
    if json.len() > limit {
        return Err(Error::Rule(too_large));
    }
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|_| Error::Rule("That part of the setup could not be read."))?;
    if !value.is_object() {
        return Err(Error::Rule("That part of the setup could not be read."));
    }
    write(step, section, &value)
}

impl Study {
    /// The study's risk matrix, for code that only needs to look at it.
    pub fn matrix(&self) -> Result<Matrix> {
        let mut stmt = self.db.prepare_cached("SELECT detail FROM record WHERE id = ?1")?;
        match stmt.query_row([id(matrix::NAME)], |row| row.get::<_, String>(0)) {
            Ok(json) => Ok(serde_json::from_str(&json)?),
            Err(rusqlite::Error::QueryReturnedNoRows) => Err(Error::MissingRecord),
            Err(error) => Err(error.into()),
        }
    }
}
