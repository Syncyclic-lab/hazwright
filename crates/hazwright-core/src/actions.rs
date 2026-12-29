use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::governance::{self, GovernanceEdit};
use crate::hazop::{self, HazopEdit};
use crate::history::{Patch, Step};
use crate::lopa::{self, LopaEdit};
use crate::matrix::{self, MatrixEdit};
use crate::model::{Kind, Record, Values, clean, match_key};
use crate::report::{self, ReportEdit};
use crate::setup;
use crate::study::Study;
use crate::template;

/// Maximum number of inner actions allowed in one `Action::Batch`.
const MAX_BATCH_ACTIONS: usize = 2000;
/// Maximum length (in Unicode scalar values) of a batch undo label.
const MAX_BATCH_LABEL_CHARS: usize = 80;

/// Which text column of a record to change. See the table on `Record`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    Text,
    Detail,
}

/// A safeguard or recommendation attached when creating a scenario atomically.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioItem {
    pub kind: Kind,
    pub text: String,
    #[serde(default)]
    pub values: Values,
}

/// Everything a person can do to a study. The screen sends one of these as JSON,
/// for example `{"do":"addScenario","deviation":"...","cause":"Pump stops"}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Action {
    /// Adds a node with a deviation for each name given.
    AddNode {
        name: String,
        intent: String,
        deviations: Vec<String>,
    },
    AddDeviation {
        node: String,
        name: String,
    },
    /// Adds a scenario below `after`, or last when `after` is empty.
    /// Optional `consequence`, `values`, and `items` create the full cause row
    /// and its linked safeguards/recommendations atomically in the same step.
    AddScenario {
        deviation: String,
        #[serde(default)]
        after: Option<String>,
        cause: String,
        #[serde(default)]
        consequence: Option<String>,
        #[serde(default)]
        values: Values,
        #[serde(default)]
        items: Vec<ScenarioItem>,
    },
    /// Copies a scenario below itself. Safeguards stay shared, not duplicated.
    CopyScenario {
        id: String,
    },
    /// Changes a node, deviation or scenario.
    SetText {
        id: String,
        field: Field,
        value: String,
    },
    /// Sets named values on any entry, such as a risk rating. An empty value removes
    /// the name. Names that are not mentioned are left alone, so two quick changes
    /// never overwrite each other.
    SetValues {
        id: String,
        values: Values,
    },
    /// One change to the study's risk matrix.
    Matrix {
        edit: MatrixEdit,
    },
    /// A new LOPA sheet, blank or started from a HAZOP cause.
    AddLopa {
        from: Option<String>,
    },
    CopyLopa {
        id: String,
    },
    /// Adds a protection layer or a conditional modifier to a LOPA sheet.
    AddLopaRow {
        lopa: String,
        kind: Kind,
        name: String,
        values: Values,
    },
    /// One change to how the study does LOPA.
    Lopa {
        edit: LopaEdit,
    },
    /// One change to the layout or cover details of the PDF report.
    Report {
        edit: ReportEdit,
    },
    /// One change to how the HAZOP is laid out.
    Hazop {
        edit: HazopEdit,
    },
    /// One change to workshop governance (parking lot, team, sessions, drawings, checklists).
    Governance {
        edit: GovernanceEdit,
    },
    /// Replaces one of the v2 study sections (`project`, `pid`, `checklists`, `bowties`, `methodologies`).
    SetSection {
        section: String,
        json: String,
    },
    /// Takes every setting from a setup file saved from another study.
    UseSetup {
        json: String,
    },
    /// Adds a safeguard or recommendation, reusing one with the same wording.
    AddItem {
        scenario: String,
        kind: Kind,
        text: String,
    },
    /// Rewords the item behind a link, in every scenario or only in this one.
    EditItem {
        link: String,
        text: String,
        everywhere: bool,
    },
    /// Deletes a record and everything beneath it.
    Delete {
        id: String,
    },
    /// Moves a record up (-1) or down (1) among its neighbours.
    Move {
        id: String,
        by: i64,
    },
    /// Applies multiple actions atomically as one undoable step.
    Batch {
        label: String,
        actions: Vec<Action>,
    },
}

fn batch_label(label: &str) -> String {
    let cleaned = clean(label);
    if cleaned.is_empty() {
        return "batch edit".into();
    }
    cleaned.chars().take(MAX_BATCH_LABEL_CHARS).collect()
}

impl Action {
    /// Shown beside Undo, as in "Undo: delete scenario".
    fn label(&self) -> &'static str {
        match self {
            Action::AddNode { .. } => "add node",
            Action::AddDeviation { .. } => "add deviation",
            Action::AddScenario { .. } => "add cause",
            Action::CopyScenario { .. } => "copy scenario",
            Action::SetText { .. } => "edit text",
            Action::SetValues { values, .. } if values.keys().all(|key| key.starts_with("risk.")) => "rate risk",
            Action::SetValues { .. } => "edit value",
            Action::Matrix { .. } => "change risk matrix",
            Action::AddLopa { .. } => "add LOPA",
            Action::CopyLopa { .. } => "copy LOPA",
            Action::AddLopaRow { kind: Kind::Layer, .. } => "add protection layer",
            Action::AddLopaRow { .. } => "add modifier",
            Action::Lopa { .. } => "change LOPA setup",
            Action::Hazop { .. } => "change HAZOP setup",
            Action::Report { .. } => "change report",
            Action::Governance { .. } => "change governance",
            Action::SetSection { section, .. } => match section.as_str() {
                "project" => "edit project",
                "pid" => "edit P&ID",
                "checklists" => "edit checklists",
                "bowties" => "edit bowties",
                "methodologies" => "edit risk assessment",
                "revalidation" => "edit revalidation",
                "sessions" => "edit sessions",
                "attachments" => "edit attachments",
                _ => "edit section",
            },
            Action::UseSetup { .. } => "load setup file",
            Action::AddItem { kind: Kind::Safeguard, .. } => "add safeguard",
            Action::AddItem { .. } => "add recommendation",
            Action::EditItem { everywhere: true, .. } => "reword everywhere",
            Action::EditItem { .. } => "reword here",
            Action::Delete { .. } => "delete",
            Action::Move { .. } => "move",
            Action::Batch { .. } => "batch edit",
        }
    }
}

impl Study {
    pub fn apply(&mut self, action: Action) -> Result<Patch> {
        match action {
            Action::Batch { label, actions } => {
                if actions.len() > MAX_BATCH_ACTIONS {
                    return Err(Error::Rule("A batch can contain at most 2,000 actions."));
                }
                if actions.iter().any(|inner| matches!(inner, Action::Batch { .. })) {
                    return Err(Error::Rule("A batch cannot contain another batch."));
                }
                let label = batch_label(&label);
                self.step(&label, |step| {
                    for inner in actions {
                        apply_in_step(step, inner)?;
                    }
                    Ok(())
                })
            }
            other => {
                let label = other.label();
                self.step(label, |step| apply_in_step(step, other))
            }
        }
    }
}

fn apply_in_step(step: &mut Step, action: Action) -> Result<()> {
    match action {
        Action::AddNode { name, intent, deviations } => {
            let mut node = Record::new(Kind::Node, None, &clean(&name));
            node.detail = clean(&intent);
            node.position = step.next_position("kind", "node")?;
            let id = node.id.clone();
            step.insert_new(node)?;
            for (position, name) in deviations.iter().enumerate() {
                let mut deviation = Record::new(Kind::Deviation, Some(&id), &clean(name));
                deviation.position = position as i64;
                step.insert_new(deviation)?;
            }
            Ok(())
        }
        Action::AddDeviation { node, name } => {
            expect_kind(step, &node, Kind::Node)?;
            let deviation = Record::new(Kind::Deviation, Some(&node), &clean(&name));
            insert_new(step, deviation, None)
        }
        Action::AddScenario { deviation, after, cause, consequence, values, items } => {
            expect_kind(step, &deviation, Kind::Deviation)?;
            let mut scenario = Record::new(Kind::Scenario, Some(&deviation), &clean(&cause));
            if let Some(detail) = consequence {
                scenario.detail = clean(&detail);
            }
            for (key, value) in values {
                let cleaned = clean(&value);
                if !cleaned.is_empty() {
                    scenario.values.insert(key, cleaned);
                }
            }
            let scenario_id = scenario.id.clone();
            insert_new(step, scenario, after.as_deref())?;
            for item_spec in items {
                if !item_spec.kind.is_item() {
                    return Err(Error::WrongKind);
                }
                let cleaned = clean(&item_spec.text);
                if cleaned.is_empty() {
                    continue;
                }
                let item_id = find_or_add_item(step, item_spec.kind, &cleaned)?;
                if !item_spec.values.is_empty() {
                    let before = step.get(&item_id)?;
                    let mut updated = before.clone();
                    for (key, value) in item_spec.values {
                        let v = clean(&value);
                        if v.is_empty() {
                            updated.values.remove(&key);
                        } else {
                            updated.values.insert(key, v);
                        }
                    }
                    step.replace(before, updated)?;
                }
                if !step.is_linked(&scenario_id, &item_id)? {
                    let mut link = Record::new(Kind::Link, Some(&scenario_id), "");
                    link.item = Some(item_id);
                    insert_new(step, link, None)?;
                }
            }
            Ok(())
        }
        Action::CopyScenario { id } => {
            let source = expect(step, &id, Kind::Scenario)?;
            let copy = Record { id: Record::new(Kind::Scenario, None, "").id, ..source };
            let copy_id = copy.id.clone();
            insert_new(step, copy, Some(&id))?;
            for link in step.list("parent", &id)? {
                let new_id = Record::new(Kind::Link, None, "").id;
                step.insert_new(Record { id: new_id, parent: Some(copy_id.clone()), ..link })?;
            }
            Ok(())
        }
        Action::SetText { id, field, value } => {
            let before = step.get(&id)?;
            if before.kind.is_item() || matches!(before.kind, Kind::Link | Kind::Setup) {
                return Err(Error::WrongKind); // use EditItem, which handles sharing
            }
            let mut record = before.clone();
            match field {
                Field::Text => record.text = clean(&value),
                Field::Detail => record.detail = clean(&value),
            }
            step.replace(before, record)
        }
        Action::SetValues { id, values } => {
            let before = step.get(&id)?;
            if before.kind == Kind::Setup {
                return Err(Error::WrongKind); // settings have their own actions
            }
            let mut record = before.clone();
            for (key, value) in values {
                match clean(&value) {
                    value if value.is_empty() => record.values.remove(&key),
                    value => record.values.insert(key, value),
                };
            }
            step.replace(before, record)
        }
        Action::Matrix { edit } => matrix::apply(step, edit),
        Action::AddLopa { from } => lopa::add_sheet(step, from.as_deref()),
        Action::CopyLopa { id } => lopa::copy_sheet(step, &id),
        Action::AddLopaRow { lopa, kind, name, values } => lopa::add_row(step, &lopa, kind, &name, values),
        Action::Lopa { edit } => lopa::apply(step, edit),
        Action::Hazop { edit } => hazop::apply(step, edit),
        Action::Report { edit } => report::apply(step, edit),
        Action::Governance { edit } => governance::apply(step, edit),
        Action::SetSection { section, json } => setup::write_section(step, &section, &json),
        Action::UseSetup { json } => template::apply(step, &json),
        Action::AddItem { scenario, kind, text } => {
            expect_kind(step, &scenario, Kind::Scenario)?;
            if !kind.is_item() {
                return Err(Error::WrongKind);
            }
            let cleaned = clean(&text);
            if cleaned.is_empty() {
                return Ok(());
            }
            let item = find_or_add_item(step, kind, &cleaned)?;
            if step.is_linked(&scenario, &item)? {
                return Ok(());
            }
            let mut link = Record::new(Kind::Link, Some(&scenario), "");
            link.item = Some(item);
            insert_new(step, link, None)
        }
        Action::EditItem { link, text, everywhere } => edit_item(step, &link, &text, everywhere),
        Action::Delete { id } => {
            let kind = step.kind_of(&id)?;
            if kind == Kind::Setup || kind.is_item() {
                return Err(Error::WrongKind); // items go when their last link goes
            }
            delete(step, &id)
        }
        Action::Move { id, by } => {
            let record = step.get(&id)?;
            let mut group = siblings(step, &record)?;
            let from = group.iter().position(|r| r.id == id).ok_or(Error::MissingRecord)?;
            let to = (from as i64 + by).clamp(0, group.len() as i64 - 1) as usize;
            let moved = group.remove(from);
            group.insert(to, moved);
            renumber_existing(step, group)
        }
        Action::Batch { .. } => Err(Error::Rule("A batch cannot contain another batch.")),
    }
}

fn expect_kind(step: &Step, id: &str, kind: Kind) -> Result<()> {
    if step.kind_of(id)? == kind { Ok(()) } else { Err(Error::WrongKind) }
}

fn expect(step: &Step, id: &str, kind: Kind) -> Result<Record> {
    let record = step.get(id)?;
    if record.kind == kind { Ok(record) } else { Err(Error::WrongKind) }
}

fn siblings(step: &Step, record: &Record) -> Result<Vec<Record>> {
    match &record.parent {
        Some(parent) => step.list("parent", parent),
        None => step.list("kind", record.kind.as_str()),
    }
}

/// Adds a new record below `after`, or last, and keeps the order numbers tidy.
fn insert_new(step: &mut Step, mut record: Record, after: Option<&str>) -> Result<()> {
    if let Some(after_id) = after {
        let mut group = siblings(step, &record)?;
        if let Some(index) = group.iter().position(|r| r.id == after_id) {
            let new_id = record.id.clone();
            group.insert(index + 1, record);
            for (position, mut entry) in group.into_iter().enumerate() {
                let pos = position as i64;
                if entry.id == new_id {
                    entry.position = pos;
                    step.insert_new(entry)?;
                } else if entry.position != pos {
                    let before = entry.clone();
                    entry.position = pos;
                    step.replace(before, entry)?;
                }
            }
            return Ok(());
        }
    }
    record.position = match &record.parent {
        Some(parent) => step.next_position("parent", parent)?,
        None => step.next_position("kind", record.kind.as_str())?,
    };
    step.insert_new(record)
}

fn renumber_existing(step: &mut Step, group: Vec<Record>) -> Result<()> {
    for (position, mut record) in group.into_iter().enumerate() {
        let pos = position as i64;
        if record.position != pos {
            let before = record.clone();
            record.position = pos;
            step.replace(before, record)?;
        }
    }
    Ok(())
}

fn delete(step: &mut Step, id: &str) -> Result<()> {
    for item in step.delete_subtree(id)? {
        if !step.has_item_links(&item)? {
            step.remove(&item)?;
        }
    }
    Ok(())
}

fn find_item(step: &Step, kind: Kind, cleaned: &str) -> Result<Option<String>> {
    let key = if cleaned.is_ascii() { cleaned.to_ascii_lowercase() } else { cleaned.to_lowercase() };
    step.find_item_id(kind.as_str(), cleaned, &key)
}

fn find_or_add_item(step: &mut Step, kind: Kind, cleaned: &str) -> Result<String> {
    if let Some(id) = find_item(step, kind, cleaned)? {
        return Ok(id);
    }
    let item = Record::new(kind, None, cleaned);
    let id = item.id.clone();
    step.insert_new(item)?;
    Ok(id)
}

fn edit_item(step: &mut Step, link_id: &str, text: &str, everywhere: bool) -> Result<()> {
    let link = expect(step, link_id, Kind::Link)?;
    let old_id = link.item.clone().ok_or(Error::MissingRecord)?;
    let old = step.get(&old_id)?;
    let cleaned = clean(text);
    if cleaned.is_empty() {
        return delete(step, link_id); // clearing the text removes it from this scenario only
    }
    if cleaned == old.text {
        return Ok(());
    }
    // Only capitals or spacing differ, so it is the same entry: correct it everywhere.
    if match_key(&cleaned) == match_key(&old.text) {
        return step.replace(old.clone(), Record { text: cleaned, ..old });
    }
    let match_id = find_item(step, old.kind, &cleaned)?.filter(|id| *id != old_id);
    if everywhere && match_id.is_none() {
        return step.replace(old.clone(), Record { text: cleaned, ..old });
    }
    let merging = match_id.is_some();
    // Otherwise point the link, or all links, at a different item.
    let links = if everywhere { step.list("item", &old_id)? } else { vec![link] };
    let new_id = match match_id {
        Some(id) => id,
        None => {
            let mut item = Record::new(old.kind, None, &cleaned);
            item.values = old.values.clone();
            let id = item.id.clone();
            step.insert_new(item)?;
            id
        }
    };
    for link in links {
        let scenario = link.parent.clone().ok_or(Error::MissingRecord)?;
        if step.is_linked(&scenario, &new_id)? {
            step.remove(&link.id)?;
        } else {
            let before = link.clone();
            step.replace(before, Record { item: Some(new_id.clone()), ..link })?;
        }
    }
    if !step.has_item_links(&old_id)? {
        if merging && !old.values.is_empty() {
            let before_target = step.get(&new_id)?;
            let mut target = before_target.clone();
            let mut changed = false;
            for (key, value) in old.values {
                if let std::collections::btree_map::Entry::Vacant(slot) = target.values.entry(key) {
                    slot.insert(value);
                    changed = true;
                }
            }
            if changed {
                step.replace(before_target, target)?;
            }
        }
        return step.remove(&old_id);
    }
    Ok(())
}
