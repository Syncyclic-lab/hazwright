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
    AddScenario {
        deviation: String,
        after: Option<String>,
        cause: String,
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
            node.position = next_position(&step.list("kind", "node")?);
            let id = node.id.clone();
            step.put(node)?;
            for (position, name) in deviations.iter().enumerate() {
                let mut deviation = Record::new(Kind::Deviation, Some(&id), &clean(name));
                deviation.position = position as i64;
                step.put(deviation)?;
            }
            Ok(())
        }
        Action::AddDeviation { node, name } => {
            expect(step, &node, Kind::Node)?;
            let deviation = Record::new(Kind::Deviation, Some(&node), &clean(&name));
            insert(step, deviation, None)
        }
        Action::AddScenario { deviation, after, cause } => {
            expect(step, &deviation, Kind::Deviation)?;
            let scenario = Record::new(Kind::Scenario, Some(&deviation), &clean(&cause));
            insert(step, scenario, after.as_deref())
        }
        Action::CopyScenario { id } => {
            let source = expect(step, &id, Kind::Scenario)?;
            let copy = Record { id: Record::new(Kind::Scenario, None, "").id, ..source };
            let copy_id = copy.id.clone();
            insert(step, copy, Some(&id))?;
            for link in step.list("parent", &id)? {
                let new_id = Record::new(Kind::Link, None, "").id;
                step.put(Record { id: new_id, parent: Some(copy_id.clone()), ..link })?;
            }
            Ok(())
        }
        Action::SetText { id, field, value } => {
            let mut record = step.get(&id)?;
            if record.kind.is_item() || matches!(record.kind, Kind::Link | Kind::Setup) {
                return Err(Error::WrongKind); // use EditItem, which handles sharing
            }
            match field {
                Field::Text => record.text = clean(&value),
                Field::Detail => record.detail = clean(&value),
            }
            step.put(record)
        }
        Action::SetValues { id, values } => {
            let mut record = step.get(&id)?;
            if record.kind == Kind::Setup {
                return Err(Error::WrongKind); // settings have their own actions
            }
            for (key, value) in values {
                match clean(&value) {
                    value if value.is_empty() => record.values.remove(&key),
                    value => record.values.insert(key, value),
                };
            }
            step.put(record)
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
            expect(step, &scenario, Kind::Scenario)?;
            if !kind.is_item() {
                return Err(Error::WrongKind);
            }
            if clean(&text).is_empty() {
                return Ok(());
            }
            let item = find_or_add_item(step, kind, &text)?;
            if is_linked(step, &scenario, &item)? {
                return Ok(());
            }
            let mut link = Record::new(Kind::Link, Some(&scenario), "");
            link.item = Some(item);
            insert(step, link, None)
        }
        Action::EditItem { link, text, everywhere } => edit_item(step, &link, &text, everywhere),
        Action::Delete { id } => {
            let kind = step.get(&id)?.kind;
            if kind == Kind::Setup {
                return Err(Error::WrongKind);
            }
            if kind.is_item() {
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
            renumber(step, group)
        }
        Action::Batch { .. } => Err(Error::Rule("A batch cannot contain another batch.")),
    }
}

fn expect(step: &Step, id: &str, kind: Kind) -> Result<Record> {
    let record = step.get(id)?;
    if record.kind == kind { Ok(record) } else { Err(Error::WrongKind) }
}

fn next_position(group: &[Record]) -> i64 {
    group.last().map_or(0, |last| last.position + 1)
}

fn siblings(step: &Step, record: &Record) -> Result<Vec<Record>> {
    match &record.parent {
        Some(parent) => step.list("parent", parent),
        None => step.list("kind", record.kind.as_str()),
    }
}

/// Adds a record below `after`, or last, and keeps the order numbers tidy.
fn insert(step: &mut Step, mut record: Record, after: Option<&str>) -> Result<()> {
    let mut group = siblings(step, &record)?;
    match after.and_then(|id| group.iter().position(|r| r.id == id)) {
        Some(index) => {
            group.insert(index + 1, record);
            renumber(step, group)
        }
        None => {
            record.position = next_position(&group);
            step.put(record)
        }
    }
}

fn renumber(step: &mut Step, group: Vec<Record>) -> Result<()> {
    for (position, mut record) in group.into_iter().enumerate() {
        record.position = position as i64;
        step.put(record)?; // unchanged records are skipped by `put`
    }
    Ok(())
}

fn delete(step: &mut Step, id: &str) -> Result<()> {
    for child in step.list("parent", id)? {
        delete(step, &child.id)?;
    }
    let item = step.get(id)?.item;
    step.remove(id)?;
    if let Some(item) = item {
        drop_if_unused(step, &item)?;
    }
    Ok(())
}

fn drop_if_unused(step: &mut Step, item: &str) -> Result<()> {
    if step.list("item", item)?.is_empty() { step.remove(item) } else { Ok(()) }
}

fn find_item(step: &Step, kind: Kind, text: &str) -> Result<Option<String>> {
    let cleaned = clean(text);
    let key = cleaned.to_lowercase();
    step.find_item_id(kind.as_str(), &cleaned, &key)
}

fn find_or_add_item(step: &mut Step, kind: Kind, text: &str) -> Result<String> {
    if let Some(id) = find_item(step, kind, text)? {
        return Ok(id);
    }
    let item = Record::new(kind, None, &clean(text));
    let id = item.id.clone();
    step.put(item)?;
    Ok(id)
}

fn is_linked(step: &Step, scenario: &str, item: &str) -> Result<bool> {
    Ok(step.list("parent", scenario)?.iter().any(|link| link.item.as_deref() == Some(item)))
}

fn edit_item(step: &mut Step, link_id: &str, text: &str, everywhere: bool) -> Result<()> {
    let link = expect(step, link_id, Kind::Link)?;
    let old_id = link.item.clone().ok_or(Error::MissingRecord)?;
    let old = step.get(&old_id)?;
    if clean(text).is_empty() {
        return delete(step, link_id); // clearing the text removes it from this scenario only
    }
    if clean(text) == old.text {
        return Ok(());
    }
    // Only capitals or spacing differ, so it is the same entry: correct it everywhere.
    if match_key(text) == match_key(&old.text) {
        return step.put(Record { text: clean(text), ..old });
    }
    let match_id = find_item(step, old.kind, text)?.filter(|id| *id != old_id);
    if everywhere && match_id.is_none() {
        return step.put(Record { text: clean(text), ..old });
    }
    let merging = match_id.is_some();
    // Otherwise point the link, or all links, at a different item.
    let links = if everywhere { step.list("item", &old_id)? } else { vec![link] };
    let new_id = match match_id {
        Some(id) => id,
        None => {
            // The new wording is the same thing for this scenario, so it keeps its values.
            let mut item = Record::new(old.kind, None, &clean(text));
            item.values = old.values.clone();
            let id = item.id.clone();
            step.put(item)?;
            id
        }
    };
    for link in links {
        let scenario = link.parent.clone().ok_or(Error::MissingRecord)?;
        if is_linked(step, &scenario, &new_id)? {
            step.remove(&link.id)?; // the scenario already has it
        } else {
            step.put(Record { item: Some(new_id.clone()), ..link })?;
        }
    }
    if step.list("item", &old_id)?.is_empty() {
        if merging && !old.values.is_empty() {
            // Preserve non-conflicting metadata when merging an item that is being removed.
            let mut target = step.get(&new_id)?;
            let mut changed = false;
            for (key, value) in old.values {
                if let std::collections::btree_map::Entry::Vacant(slot) = target.values.entry(key) {
                    slot.insert(value);
                    changed = true;
                }
            }
            if changed {
                step.put(target)?;
            }
        }
        return step.remove(&old_id);
    }
    Ok(())
}
