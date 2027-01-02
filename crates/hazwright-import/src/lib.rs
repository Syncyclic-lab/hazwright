//! Bringing in a PHA made with another program, so that an update starts from what
//! is already known instead of from a blank sheet (docs/lessons/29-import.md).
//!
//! Read the modules in this order:
//! 1. `read`    - what kind of file it is, and its words
//! 2. `columns` - guessing what each column of a table holds
//! 3. `tabular` - tables to a study
//! 4. `openpha` - Open-PHA studies to a study
//! 5. `build`   - putting records together
//! 6. `report`  - what the person is told, including what was left out
//!
//! Two rules hold everywhere. Nothing is guessed silently: every guess is shown and
//! can be changed. Nothing is dropped silently: words that get no place in the study
//! are written to the import report.

mod build;
mod columns;
mod openpha;
mod phapro;
mod read;
mod report;
mod tabular;

use std::path::{Path, PathBuf};

use hazwright_core::{Imported, Kind, Matrix, Opened, Record, Study};
use serde::{Deserialize, Serialize};

pub use columns::Role;
pub use read::{Source, Table, read};
pub use report::{Counts, LeftOut, Report, causes_and_consequences};
pub use tabular::{RatingChoices, RatingValue, TablePlan, TableView};

/// The person's choices. The default asks for everything to be guessed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    pub tables: Vec<TablePlan>,
    pub ratings: RatingChoices,
    /// Each line in a safeguard or recommendation box is an entry of its own.
    pub split_lines: bool,
    /// Adds a "Review" column for going through the old study.
    pub review_column: bool,
}

impl Default for Plan {
    fn default() -> Plan {
        Plan { tables: Vec::new(), ratings: RatingChoices::default(), split_lines: true, review_column: true }
    }
}

/// A study ready to be made, and what to tell the person about it.
pub struct Outcome {
    pub imported: Imported,
    pub report: Report,
}

/// One consequence of a cause as it will appear, for the person to check. A cause
/// with several consequences gives several rows, with the same cause.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct PreviewRow {
    pub node: String,
    pub deviation: String,
    pub cause: String,
    pub consequence: String,
    /// "a", "b", … when the cause has more than one consequence, else "".
    pub letter: String,
    /// On a cause's first row, how many rows it spans (its consequences shown);
    /// 0 on the rows after, like a table cell's rowspan.
    pub span: usize,
    /// True when this row is another consequence of the cause on the row before.
    #[serde(rename = "sameCause")]
    pub same_cause: bool,
    pub safeguards: Vec<String>,
    pub recommendations: Vec<String>,
    /// For each recommendation, its owner, due date and status in words, or "".
    #[serde(rename = "recommendationTracking")]
    pub recommendation_tracking: Vec<String>,
    /// Ratings and the team's own columns, as "heading: words". Columns that
    /// belong to the cause are shown on each of its rows.
    pub other: Vec<String>,
}

/// "a", "b", … "z", "aa", "ab" for the sub-rows of a cause with more than one
/// consequence; nothing for a cause with one (as the worksheet numbers them).
pub fn consequence_letter(index: usize, count: usize) -> String {
    if count <= 1 {
        return String::new();
    }
    let mut n = index as i64;
    let mut out = String::new();
    loop {
        out.insert(0, char::from(b'a' + (n % 26) as u8));
        n = n / 26 - 1;
        if n < 0 {
            return out;
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LevelChoice {
    pub id: String,
    pub label: String,
}

/// Everything the import screen shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// Such as "Excel workbook".
    pub format: String,
    /// The choices as they stand, to send back with any change.
    pub plan: Plan,
    /// Empty for an Open-PHA study, which needs no matching.
    pub tables: Vec<TableView>,
    pub ratings: Vec<RatingValue>,
    pub severities: Vec<LevelChoice>,
    pub likelihoods: Vec<LevelChoice>,
    pub rows: Vec<PreviewRow>,
    pub report: Report,
}

/// The most causes shown before the study is made.
const PREVIEW_ROWS: usize = 100;

struct Converted {
    format: &'static str,
    plan: Plan,
    tables: Vec<TableView>,
    ratings: Vec<RatingValue>,
    outcome: Outcome,
    matrix: Matrix,
}

/// Reads the file and works out the study it would make, with these choices.
fn convert(path: &Path, plan: Option<Plan>, setup: Option<&str>) -> Result<Converted, String> {
    let (matrix, hazop, lopa) = Study::settings_of(setup).map_err(|error| error.to_string())?;
    let mut plan = plan.unwrap_or_default();
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let converted = match read(path)? {
        Source::OpenPha(study) => {
            let mut outcome = openpha::convert(&study, &matrix, &hazop, &lopa, plan.review_column);
            build::drop_unrated_stages(&mut outcome.imported, &mut outcome.report, &matrix, &[]);
            let matrix = outcome.imported.matrix.clone().unwrap_or(matrix);
            Converted { format: "Open-PHA study", plan, tables: Vec::new(), ratings: Vec::new(), outcome, matrix }
        }
        Source::PhaPro(data) => match &data.payload {
            phapro::PhaProPayload::Structured(study) => {
                let mut outcome = phapro::convert_structured(study, &data, &matrix, &hazop, &lopa, plan.review_column);
                build::drop_unrated_stages(&mut outcome.imported, &mut outcome.report, &matrix, &[]);
                let matrix = outcome.imported.matrix.clone().unwrap_or(matrix);
                Converted { format: data.format, plan, tables: Vec::new(), ratings: Vec::new(), outcome, matrix }
            }
            phapro::PhaProPayload::Tables { tables, document } => {
                plan.tables = tabular::settle(tables, *document, plan.tables);
                let (mut outcome, ratings) = tabular::convert(tabular::Input {
                    tables,
                    plans: &plan.tables,
                    document: *document,
                    hazwright: false,
                    stem: &stem,
                    matrix: &matrix,
                    setup: &hazop,
                    choices: &plan.ratings,
                    split_lines: plan.split_lines,
                    review_column: plan.review_column,
                });
                let in_file = tabular::stages_in(&plan.tables, &matrix);
                build::drop_unrated_stages(&mut outcome.imported, &mut outcome.report, &matrix, &in_file);
                let matrix = outcome.imported.matrix.clone().unwrap_or(matrix);
                for warning in &data.warnings {
                    outcome.report.warn(warning.clone());
                }
                outcome.report.notes.extend(data.notes.iter().cloned());
                for (title, line) in &data.left_out {
                    outcome.report.leave_out(title, line.clone());
                }
                let views = tabular::view(tables, &plan.tables);
                Converted { format: data.format, plan, tables: views, ratings, outcome, matrix }
            }
        },
        Source::Tables { format, tables, document, notes, hazwright } => {
            let hazwright = tabular::is_hazwright_workbook(&tables, hazwright);
            plan.tables = tabular::settle_for(&tables, document, plan.tables, hazwright, Some(&matrix));
            let (mut outcome, ratings) = tabular::convert(tabular::Input {
                tables: &tables,
                plans: &plan.tables,
                document,
                hazwright,
                stem: &stem,
                matrix: &matrix,
                setup: &hazop,
                choices: &plan.ratings,
                split_lines: plan.split_lines,
                review_column: plan.review_column,
            });
            if !hazwright {
                let in_file = tabular::stages_in(&plan.tables, &matrix);
                build::drop_unrated_stages(&mut outcome.imported, &mut outcome.report, &matrix, &in_file);
            }
            for note in notes {
                outcome.report.warn(note);
            }
            let matrix = outcome.imported.matrix.clone().unwrap_or(matrix);
            let views = tabular::view(&tables, &plan.tables);
            Converted { format, plan, tables: views, ratings, outcome, matrix }
        }
    };
    Ok(converted)
}

pub fn preview(path: &Path, plan: Option<Plan>, setup: Option<&str>) -> Result<Preview, String> {
    let done = convert(path, plan, setup)?;
    let choices = |levels: &[hazwright_core::Level]| {
        levels.iter().map(|l| LevelChoice { id: l.id.clone(), label: format!("{} {}", l.code, l.name) }).collect()
    };
    let rows = rows(&done.outcome.imported, &done.matrix);
    Ok(Preview {
        format: done.format.to_owned(),
        plan: done.plan,
        tables: done.tables,
        ratings: done.ratings,
        severities: choices(&done.matrix.severities),
        likelihoods: choices(&done.matrix.likelihoods),
        rows,
        report: done.outcome.report,
    })
}

/// What `create` made.
pub struct Created {
    pub study: Study,
    pub opened: Opened,
    /// Where the import report was written.
    pub report: PathBuf,
}

/// Makes the study and writes the import report beside it. The file being imported
/// is only read.
pub fn create(
    source: &Path,
    plan: Option<Plan>,
    setup: Option<&str>,
    target: &Path,
    title: &str,
) -> Result<Created, String> {
    let done = convert(source, plan, setup)?;
    let mut report = done.outcome.report;
    if report.counts.causes == 0 && report.counts.deviations == 0 {
        return Err("Nothing to import: no table is chosen, or none has causes in it.".into());
    }
    let study = Study::create_imported(target, title, setup, &done.outcome.imported).map_err(|e| e.to_string())?;
    let name = source.file_name().unwrap_or_default().to_string_lossy();
    let path = free_name(target);
    let wrote_report = match std::fs::write(&path, report.as_text(&name, done.format)) {
        Ok(()) => true,
        Err(error) => {
            // The study is whole without it, so keep the study and say what happened.
            report.warn(format!("The import report could not be written: {error}"));
            false
        }
    };
    let mut opened = study.load().map_err(|error| error.to_string())?;
    let c = &report.counts;
    let mut notice = format!(
        "Imported {} under {} in {}. Check them against the original.",
        report::causes_and_consequences(c.causes, c.consequences),
        report::number(c.deviations, "deviation"),
        report::number(c.nodes, "node")
    );
    if c.questions > 0 {
        notice.push_str(&format!(" {} came in too.", report::number(c.questions, "checklist question")));
    }
    if wrote_report && (!report.left_out.is_empty() || !report.warnings.is_empty()) {
        let report_name = path.file_name().unwrap_or_default().to_string_lossy();
        notice.push_str(&format!(" “{report_name}”, beside the study, lists what to look at."));
    } else if !wrote_report {
        notice.push_str(" The import report could not be written beside the study.");
    }
    opened.notice = Some(notice);
    Ok(Created { study, opened, report: path })
}

/// "Study import report.txt" beside the study, numbered if there is one already.
fn free_name(study: &Path) -> PathBuf {
    let stem = study.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let mut path = study.with_file_name(format!("{stem} import report.txt"));
    let mut n = 2;
    while path.exists() {
        path = study.with_file_name(format!("{stem} import report ({n}).txt"));
        n += 1;
    }
    path
}

pub(crate) fn count(records: &[Record]) -> Counts {
    let of = |kind: Kind| records.iter().filter(|r| r.kind == kind).count();
    Counts {
        nodes: of(Kind::Node),
        deviations: of(Kind::Deviation),
        causes: of(Kind::Cause),
        consequences: of(Kind::Scenario),
        safeguards: of(Kind::Safeguard),
        recommendations: of(Kind::Recommendation),
        lopa: of(Kind::Lopa),
        ..Counts::default()
    }
}

/// The first consequences in study order, each with its cause and everything that
/// hangs from it.
fn rows(imported: &Imported, matrix: &Matrix) -> Vec<PreviewRow> {
    use std::collections::HashMap;
    let mut children: HashMap<&str, Vec<&Record>> = HashMap::new();
    let mut by_id: HashMap<&str, &Record> = HashMap::new();
    let mut nodes = Vec::new();
    for record in &imported.records {
        by_id.insert(&record.id, record);
        match &record.parent {
            Some(parent) => children.entry(parent).or_default().push(record),
            None if record.kind == Kind::Node => nodes.push(record),
            None => {}
        }
    }
    let columns: &[hazwright_core::Column] = imported.hazop.as_ref().map_or(&[], |h| &h.columns);
    let under = |id: &str| children.get(id).cloned().unwrap_or_default();
    let shown = |record: &Record, row: &mut PreviewRow| {
        for column in columns {
            if let Some(value) = record.values.get(&hazwright_core::value_key(&column.id)) {
                let shown = match column.kind {
                    hazwright_core::ColumnType::List => column
                        .choices
                        .iter()
                        .find(|choice| choice.id == *value)
                        .map_or(value.as_str(), |choice| choice.name.as_str()),
                    _ => value.as_str(),
                };
                row.other.push(format!("{}: {shown}", column.name));
            }
        }
    };
    let mut rows = Vec::new();
    for node in nodes {
        for deviation in under(&node.id) {
            for cause in under(&deviation.id) {
                // A scenario straight under a deviation is an older shape: its own cause.
                let scenarios = match cause.kind {
                    Kind::Cause => under(&cause.id).into_iter().filter(|s| s.kind == Kind::Scenario).collect(),
                    Kind::Scenario => vec![cause],
                    _ => continue,
                };
                let count = scenarios.len();
                let room = PREVIEW_ROWS - rows.len();
                let span = count.min(room);
                for (at, scenario) in scenarios.into_iter().take(room).enumerate() {
                    let mut row = PreviewRow {
                        node: node.text.clone(),
                        deviation: deviation.text.clone(),
                        cause: cause.text.clone(),
                        consequence: scenario.detail.clone(),
                        letter: consequence_letter(at, count),
                        span: if at == 0 { span } else { 0 },
                        same_cause: at > 0,
                        ..PreviewRow::default()
                    };
                    for link in under(&scenario.id) {
                        let Some(item) = link.item.as_deref().and_then(|id| by_id.get(id)) else { continue };
                        match item.kind {
                            Kind::Safeguard => row.safeguards.push(item.text.clone()),
                            _ => {
                                let said = |key: &str, name: &str| {
                                    item.values.get(key).map(|value| format!("{name}: {value}"))
                                };
                                let parts = [said("owner", "Owner"), said("dueDate", "Due"), said("status", "Status")];
                                row.recommendations.push(item.text.clone());
                                row.recommendation_tracking
                                    .push(parts.into_iter().flatten().collect::<Vec<_>>().join(", "));
                            }
                        }
                    }
                    for stage in &matrix.stages {
                        let code = |levels: &[hazwright_core::Level], key: String| {
                            scenario
                                .values
                                .get(&key)
                                .and_then(|id| levels.iter().find(|l| l.id == *id))
                                .map(|l| l.code.clone())
                        };
                        let severity = matrix
                            .categories
                            .iter()
                            .find_map(|c| code(&matrix.severities, format!("risk.{}.s.{}", stage.id, c.id)));
                        let likelihood = code(&matrix.likelihoods, format!("risk.{}.l", stage.id));
                        if severity.is_some() || likelihood.is_some() {
                            let part = |v: Option<String>| v.unwrap_or_else(|| "?".into());
                            row.other.push(format!("{}: {}{}", stage.name, part(severity), part(likelihood)));
                        }
                    }
                    if cause.kind == Kind::Cause {
                        shown(cause, &mut row);
                    }
                    shown(scenario, &mut row);
                    rows.push(row);
                }
                if rows.len() == PREVIEW_ROWS {
                    return rows;
                }
            }
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use hazwright_core::{Choice, Column, ColumnType, HazopSetup};

    #[test]
    fn preview_rows_show_list_choice_names_not_ids() {
        let matrix = Matrix::default();
        let column = Column {
            id: "review".into(),
            name: "Review".into(),
            kind: ColumnType::List,
            choices: vec![
                Choice { id: "valid".into(), name: "Still valid".into(), ..Choice::default() },
                Choice { id: "changed".into(), name: "Changed".into(), ..Choice::default() },
            ],
            ..Column::default()
        };
        let node = Record::new(Kind::Node, None, "Node 1");
        let dev = Record::new(Kind::Deviation, Some(&node.id), "No flow");
        let mut scenario = Record::new(Kind::Scenario, Some(&dev.id), "Pump trips");
        scenario.values.insert(hazwright_core::value_key("review"), "valid".into());

        let mut scenario_unknown = Record::new(Kind::Scenario, Some(&dev.id), "Valve shuts");
        scenario_unknown.values.insert(hazwright_core::value_key("review"), "legacy".into());

        let imported = Imported {
            records: vec![node, dev, scenario, scenario_unknown],
            hazop: Some(HazopSetup { columns: vec![column], ..HazopSetup::default() }),
            ..Imported::default()
        };

        let preview_rows = rows(&imported, &matrix);
        assert_eq!(preview_rows[0].other, ["Review: Still valid"]);
        assert_eq!(preview_rows[1].other, ["Review: legacy"]);
    }
}
