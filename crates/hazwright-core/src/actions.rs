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

/// On a recommendation that belongs to the study (`study`) or to a node (`node`), whether or
/// not a cause also links to it. Without it, a recommendation goes with its last link.
const LEVEL_KEY: &str = "rec.level";
/// Where such a recommendation belongs: its level, and the node and deviation it is about.
const PLACE_KEYS: [&str; 3] = [LEVEL_KEY, "rec.node", "rec.deviation"];

fn forget_place(values: &mut Values) {
    for key in PLACE_KEYS {
        values.remove(key);
    }
}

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
    /// The id the item had before a cut deleted it. Used only if this creates the item. See `AddScenario`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The id of the scenario's link to it, which a note parked on that cell points at.
    #[serde(default, rename = "linkId", skip_serializing_if = "Option::is_none")]
    pub link_id: Option<String>,
}

/// One more consequence (scenario) created together with a new cause by `AddScenario`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ConsequenceSpec {
    pub consequence: Option<String>,
    pub values: Values,
    pub items: Vec<ScenarioItem>,
    /// The id this scenario had before it was cut. See `AddScenario`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// Everything a person can do to a study. The screen sends one of these as JSON,
/// for example `{"do":"addScenario","deviation":"...","cause":"Pump stops"}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Action {
    /// Adds a node with a deviation for each name given. `values` go on the node, such as its type.
    AddNode {
        name: String,
        intent: String,
        deviations: Vec<String>,
        #[serde(default)]
        values: Values,
    },
    AddDeviation {
        node: String,
        name: String,
    },
    /// Adds a new cause, with its first consequence (scenario), below the cause
    /// `after` (or below the cause of the scenario `after`), or last when `after` is empty.
    /// `consequence`, `values` and `items` go on the first scenario, `causeValues` on
    /// the cause, and each entry of `more` becomes one more scenario of the same cause,
    /// in order. All of it is one step. The new scenario is always `changes[0]` of the
    /// patch; the new cause record (kind `cause`) is in the same patch.
    /// `causeId`, `scenarioId`, the `id` of each `more` and the ids in `items` are the ids a cut cause had.
    /// Each is reused only when nothing in the study has it, so LOPA sheets, pins and other
    /// links to it work again. Otherwise the record gets a new id.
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
        #[serde(default, rename = "causeValues")]
        cause_values: Values,
        #[serde(default)]
        more: Vec<ConsequenceSpec>,
        #[serde(default, rename = "causeId", skip_serializing_if = "Option::is_none")]
        cause_id: Option<String>,
        #[serde(default, rename = "scenarioId", skip_serializing_if = "Option::is_none")]
        scenario_id: Option<String>,
    },
    /// Adds a consequence (scenario) to an existing cause, below the scenario `after`,
    /// or last. It starts unrated: ratings are never copied.
    AddConsequence {
        cause: String,
        #[serde(default)]
        after: Option<String>,
        #[serde(default)]
        consequence: Option<String>,
        #[serde(default)]
        values: Values,
        #[serde(default)]
        items: Vec<ScenarioItem>,
    },
    /// Copies a scenario (one consequence) below itself, within its cause.
    /// Safeguards stay shared, not duplicated.
    CopyScenario {
        id: String,
    },
    /// Copies a scenario (one consequence) into `targetCause`, after `after` or at the end.
    /// Safeguards and recommendations stay shared, not duplicated.
    CopyScenarioTo {
        id: String,
        #[serde(rename = "targetCause")]
        target_cause: String,
        #[serde(default)]
        after: Option<String>,
    },
    /// Copies a cause below itself, with all its scenarios and their links.
    CopyCause {
        id: String,
    },
    /// Moves every scenario of the causes `from` under the cause `into` (appended in
    /// order) and deletes the emptied causes. All causes must share one deviation.
    MergeCauses {
        into: String,
        from: Vec<String>,
    },
    /// Changes a node, deviation, cause or scenario. The cause wording of a scenario
    /// (`field: text`) is kept on its cause, so it is changed there.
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
    /// `values` (status, owner, due date) go on a new item only; a reused one keeps its own.
    AddItem {
        scenario: String,
        kind: Kind,
        text: String,
        #[serde(default)]
        values: Values,
    },
    /// Adds a recommendation that hangs on no cause: on the whole study, or on a node when
    /// `values` name one (see `PLACE_KEYS`). One with the same wording is reused and keeps its
    /// own status, owner and due date. `id` is used for a new one when it is well formed and free.
    AddRecommendation {
        text: String,
        #[serde(default)]
        values: Values,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    /// Rewords the item behind a link, in every scenario or only in this one. `link` may also
    /// be the item itself, which rewords it everywhere: one with no cause has no link.
    EditItem {
        link: String,
        text: String,
        everywhere: bool,
    },
    /// Deletes a record and everything beneath it. A recommendation can be named only when no
    /// cause links to it.
    Delete {
        id: String,
    },
    /// Moves a record up (-1) or down (1) among its neighbours.
    Move {
        id: String,
        by: i64,
    },
    /// Moves a consequence (scenario) to `position` under `targetCause` (same cause or another cause).
    MoveConsequence {
        id: String,
        #[serde(rename = "targetCause")]
        target_cause: String,
        position: usize,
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
        return "several changes".into();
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
            Action::AddConsequence { .. } => "add consequence",
            Action::CopyScenario { .. } => "copy consequence",
            Action::CopyScenarioTo { .. } => "paste consequence",
            Action::CopyCause { .. } => "copy cause",
            Action::MergeCauses { .. } => "merge causes",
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
            Action::Governance { .. } => "change sessions or parking lot",
            Action::SetSection { section, .. } => match section.as_str() {
                "project" => "edit project",
                "pid" => "edit P&ID",
                "checklists" => "edit checklists",
                "bowties" => "edit bowties",
                "methodologies" => "edit risk assessment",
                "revalidation" => "edit revalidation",
                "sessions" => "edit sessions",
                "attachments" => "edit attachments",
                "quality" => "edit quality checks",
                "appearance" => "edit worksheet appearance",
                "prep" => "edit pre-PHA prep work",
                "signoff" => "edit sign-off",
                "baseline" => "change last study",
                _ => "edit study",
            },
            Action::UseSetup { .. } => "load setup file",
            Action::AddItem { kind: Kind::Safeguard, .. } => "add safeguard",
            Action::AddItem { .. } => "add recommendation",
            Action::AddRecommendation { .. } => "add recommendation",
            Action::EditItem { everywhere: true, .. } => "reword everywhere",
            Action::EditItem { .. } => "reword here",
            Action::Delete { .. } => "delete",
            Action::Move { .. } => "move",
            Action::MoveConsequence { .. } => "move consequence",
            Action::Batch { .. } => "several changes",
        }
    }
}

impl Study {
    pub fn apply(&mut self, action: Action) -> Result<Patch> {
        match action {
            Action::Batch { label, actions } => {
                if actions.len() > MAX_BATCH_ACTIONS {
                    return Err(Error::Rule("That is too many changes at once. Make at most 2,000."));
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
        Action::AddNode { name, intent, deviations, values } => {
            let mut node = Record::new(Kind::Node, None, &clean(&name));
            node.detail = clean(&intent);
            node.values = cleaned_values(values);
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
        Action::AddScenario {
            deviation,
            after,
            cause,
            consequence,
            values,
            items,
            cause_values,
            more,
            cause_id,
            scenario_id,
        } => {
            expect_kind(step, &deviation, Kind::Deviation)?;
            let mut cause_record = Record::new(Kind::Cause, Some(&deviation), &clean(&cause));
            cause_record.values = cleaned_values(cause_values);
            if let Some(id) = reusable_id(step, cause_id, None)? {
                cause_record.id = id;
            }
            let cause_id = cause_record.id.clone();
            // The first consequence goes in first, so `changes[0]` is still the new scenario.
            add_consequence(step, &cause_id, None, consequence, values, items, scenario_id)?;
            let after = cause_after(step, after.as_deref())?;
            insert_new(step, cause_record, after.as_deref())?;
            for spec in more {
                add_consequence(step, &cause_id, None, spec.consequence, spec.values, spec.items, spec.id)?;
            }
            Ok(())
        }
        Action::AddConsequence { cause, after, consequence, values, items } => {
            expect_kind(step, &cause, Kind::Cause)?;
            add_consequence(step, &cause, after.as_deref(), consequence, values, items, None)?;
            Ok(())
        }
        Action::CopyScenario { id } => {
            let source = expect(step, &id, Kind::Scenario)?;
            let copy = Record { id: Record::new(Kind::Scenario, None, "").id, ..source };
            let copy_id = copy.id.clone();
            insert_new(step, copy, Some(&id))?;
            copy_links(step, &id, &copy_id)
        }
        Action::CopyScenarioTo { id, target_cause, after } => {
            let source = expect(step, &id, Kind::Scenario)?;
            expect_kind(step, &target_cause, Kind::Cause)?;
            let copy = Record { id: Record::new(Kind::Scenario, None, "").id, parent: Some(target_cause), ..source };
            let copy_id = copy.id.clone();
            insert_new(step, copy, after.as_deref())?;
            copy_links(step, &id, &copy_id)
        }
        Action::CopyCause { id } => {
            let source = expect(step, &id, Kind::Cause)?;
            let copy = Record { id: Record::new(Kind::Cause, None, "").id, ..source };
            let copy_id = copy.id.clone();
            insert_new(step, copy, Some(&id))?;
            for scenario in step.list("parent", &id)? {
                let scenario_id = scenario.id.clone();
                let new_id = Record::new(Kind::Scenario, None, "").id;
                step.insert_new(Record { id: new_id.clone(), parent: Some(copy_id.clone()), ..scenario })?;
                copy_links(step, &scenario_id, &new_id)?;
            }
            Ok(())
        }
        Action::MergeCauses { into, from } => merge_causes(step, &into, from),
        Action::SetText { id, field, value } => {
            let mut before = step.get(&id)?;
            if before.kind.is_item() || matches!(before.kind, Kind::Link | Kind::Setup) {
                return Err(Error::WrongKind); // use EditItem, which handles sharing
            }
            // A scenario's cause wording lives once, on its cause.
            if before.kind == Kind::Scenario
                && field == Field::Text
                && let Some(parent) = before.parent.as_deref()
                && step.kind_of(parent)? == Kind::Cause
            {
                before = step.get(parent)?;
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
        Action::AddItem { scenario, kind, text, values } => {
            expect_kind(step, &scenario, Kind::Scenario)?;
            if !kind.is_item() {
                return Err(Error::WrongKind);
            }
            let cleaned = clean(&text);
            if cleaned.is_empty() {
                return Ok(());
            }
            let item = find_or_add_item(step, kind, &cleaned, values, None)?;
            if step.is_linked(&scenario, &item)? {
                return Ok(());
            }
            let mut link = Record::new(Kind::Link, Some(&scenario), "");
            link.item = Some(item);
            insert_new(step, link, None)
        }
        Action::AddRecommendation { text, values, id } => add_recommendation(step, &clean(&text), values, id),
        Action::EditItem { link, text, everywhere } => edit_item(step, &link, &text, everywhere),
        Action::Delete { id } => {
            let kind = step.kind_of(&id)?;
            if kind == Kind::Recommendation && !step.has_item_links(&id)? {
                return step.remove(&id); // on the study or a node, with no cause
            }
            if kind == Kind::Setup || kind.is_item() {
                return Err(Error::WrongKind); // items go when their last link goes
            }
            // A cause always keeps at least one consequence: removing its last one removes it.
            if kind == Kind::Scenario
                && let Some(parent) = step.get(&id)?.parent
                && step.kind_of(&parent)? == Kind::Cause
                && step.list("parent", &parent)?.len() <= 1
            {
                return delete(step, &parent);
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
        Action::MoveConsequence { id, target_cause, position } => move_consequence(step, &id, &target_cause, position),
        Action::Batch { .. } => Err(Error::Rule("A batch cannot contain another batch.")),
    }
}

fn move_consequence(step: &mut Step, id: &str, target_cause: &str, position: usize) -> Result<()> {
    let source = expect(step, id, Kind::Scenario)?;
    expect_kind(step, target_cause, Kind::Cause)?;
    let old_cause = source.parent.clone().ok_or(Error::MissingRecord)?;

    if old_cause == target_cause {
        let mut group = step.list("parent", target_cause)?;
        let from = group.iter().position(|r| r.id == id).ok_or(Error::MissingRecord)?;
        let moved = group.remove(from);
        let to = position.min(group.len());
        group.insert(to, moved);
        return renumber_existing(step, group);
    }

    // Reparent to the target cause at the requested index.
    let mut target_group = step.list("parent", target_cause)?;
    let moved = Record { parent: Some(target_cause.to_owned()), position: -1, ..source.clone() };
    step.replace(source, moved.clone())?;
    let to = position.min(target_group.len());
    target_group.insert(to, moved);
    renumber_existing(step, target_group)?;

    // Keep the old cause consistent: renumber remaining consequences, or keep one blank consequence
    // so a written cause never violates the at-least-one-consequence invariant.
    let remaining = step.list("parent", &old_cause)?;
    if remaining.is_empty() {
        let blank = Record::new(Kind::Scenario, Some(&old_cause), "");
        step.insert_new(blank)?;
    } else {
        renumber_existing(step, remaining)?;
    }
    Ok(())
}

fn cleaned_values(values: Values) -> Values {
    values
        .into_iter()
        .filter_map(|(key, value)| {
            let cleaned = clean(&value);
            (!cleaned.is_empty()).then_some((key, cleaned))
        })
        .collect()
}

/// Where a new cause goes: after the cause `after`, or after the cause of the scenario `after`.
/// An id that no longer exists puts it last, as before.
fn cause_after(step: &Step, after: Option<&str>) -> Result<Option<String>> {
    let Some(after) = after else { return Ok(None) };
    let record = match step.get(after) {
        Ok(record) => record,
        Err(Error::MissingRecord) => return Ok(None),
        Err(error) => return Err(error),
    };
    if record.kind == Kind::Scenario
        && let Some(parent) = record.parent
        && step.kind_of(&parent)? == Kind::Cause
    {
        return Ok(Some(parent));
    }
    Ok(Some(record.id))
}

/// The id a cut record had, when it has the shape `Record::new` makes and no record of any kind uses it now.
/// `cause` is the cause being added, which may not be saved yet, so its id is compared by name.
fn reusable_id(step: &Step, original: Option<String>, cause: Option<&str>) -> Result<Option<String>> {
    let Some(id) = original else { return Ok(None) };
    let well_formed =
        uuid::Uuid::parse_str(&id).is_ok_and(|uuid| uuid.get_version_num() == 4 && uuid.to_string() == id);
    if !well_formed || cause == Some(id.as_str()) {
        return Ok(None);
    }
    match step.kind_of(&id) {
        Err(Error::MissingRecord) => Ok(Some(id)),
        Ok(_) => Ok(None),
        Err(error) => Err(error),
    }
}

/// Adds one consequence (scenario) under `cause` with its safeguards and recommendations.
fn add_consequence(
    step: &mut Step,
    cause: &str,
    after: Option<&str>,
    consequence: Option<String>,
    values: Values,
    items: Vec<ScenarioItem>,
    original_id: Option<String>,
) -> Result<String> {
    let mut scenario = Record::new(Kind::Scenario, Some(cause), "");
    if let Some(id) = reusable_id(step, original_id, Some(cause))? {
        scenario.id = id;
    }
    if let Some(detail) = consequence {
        scenario.detail = clean(&detail);
    }
    scenario.values = cleaned_values(values);
    let scenario_id = scenario.id.clone();
    insert_new(step, scenario, after)?;
    link_items(step, cause, &scenario_id, items)?;
    Ok(scenario_id)
}

fn link_items(step: &mut Step, cause: &str, scenario_id: &str, items: Vec<ScenarioItem>) -> Result<()> {
    for item_spec in items {
        if !item_spec.kind.is_item() {
            return Err(Error::WrongKind);
        }
        let cleaned = clean(&item_spec.text);
        if cleaned.is_empty() {
            continue;
        }
        let original_id = reusable_id(step, item_spec.id, Some(cause))?;
        let item_id = find_or_add_item(step, item_spec.kind, &cleaned, item_spec.values, original_id)?;
        if !step.is_linked(scenario_id, &item_id)? {
            let mut link = Record::new(Kind::Link, Some(scenario_id), "");
            link.item = Some(item_id);
            if let Some(id) = reusable_id(step, item_spec.link_id, Some(cause))? {
                link.id = id;
            }
            insert_new(step, link, None)?;
        }
    }
    Ok(())
}

/// Gives the scenario `to` a link to every item the scenario `from` links to.
fn copy_links(step: &mut Step, from: &str, to: &str) -> Result<()> {
    for link in step.list("parent", from)? {
        let new_id = Record::new(Kind::Link, None, "").id;
        step.insert_new(Record { id: new_id, parent: Some(to.to_owned()), ..link })?;
    }
    Ok(())
}

/// Moves the scenarios of `from` under `into`, in order, and deletes the emptied causes.
/// Cause-side values `into` lacks are taken from the merged causes, so nothing typed is lost.
fn merge_causes(step: &mut Step, into: &str, from: Vec<String>) -> Result<()> {
    let target = expect(step, into, Kind::Cause)?;
    let mut merged = target.clone();
    let mut seen = std::collections::HashSet::from([into.to_owned()]);
    let mut next = step.next_position("parent", into)?;
    let mut changed = false;
    for id in from {
        if !seen.insert(id.clone()) {
            continue;
        }
        let source = expect(step, &id, Kind::Cause)?;
        if source.parent != target.parent {
            return Err(Error::Rule("Only causes of the same deviation can be merged."));
        }
        for (key, value) in &source.values {
            merged.values.entry(key.clone()).or_insert_with(|| value.clone());
        }
        for scenario in step.list("parent", &id)? {
            let before = scenario.clone();
            step.replace(before, Record { parent: Some(into.to_owned()), position: next, ..scenario })?;
            next += 1;
        }
        step.remove(&id)?;
        changed = true;
    }
    if !changed {
        return Ok(());
    }
    step.replace(target.clone(), merged)?;
    if let Some(deviation) = target.parent.as_deref() {
        let group = step.list("parent", deviation)?;
        renumber_existing(step, group)?;
    }
    Ok(())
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
        remove_if_unused(step, &item)?;
    }
    Ok(())
}

/// An item goes with its last link, unless it was also put on the study or on a node.
fn remove_if_unused(step: &mut Step, item: &str) -> Result<()> {
    if step.has_item_links(item)? {
        return Ok(());
    }
    match step.get(item) {
        Ok(record) if record.values.contains_key(LEVEL_KEY) => Ok(()),
        Ok(_) => step.remove(item),
        Err(Error::MissingRecord) => Ok(()), // the link led nowhere
        Err(error) => Err(error),
    }
}

/// Puts a recommendation on the study, or on the node named in `values`.
fn add_recommendation(step: &mut Step, cleaned: &str, values: Values, original_id: Option<String>) -> Result<()> {
    if cleaned.is_empty() {
        return Ok(());
    }
    let (mut place, others): (Values, Values) =
        cleaned_values(values).into_iter().partition(|(key, _)| PLACE_KEYS.contains(&key.as_str()));
    place.entry(LEVEL_KEY.into()).or_insert_with(|| "study".into());
    let position = step.next_position("kind", Kind::Recommendation.as_str())?;
    let existed = find_item(step, Kind::Recommendation, cleaned)?.is_some();
    let original_id = reusable_id(step, original_id, None)?;
    let id = find_or_add_item(step, Kind::Recommendation, cleaned, others, original_id)?;
    let before = step.get(&id)?;
    let mut item = before.clone();
    if !existed {
        item.position = position; // after the others, which is how the register numbers it
    }
    if !item.values.contains_key(LEVEL_KEY) {
        item.values.extend(place);
    }
    step.replace(before, item)
}

fn find_item(step: &Step, kind: Kind, cleaned: &str) -> Result<Option<String>> {
    let key = if cleaned.is_ascii() { cleaned.to_ascii_lowercase() } else { cleaned.to_lowercase() };
    step.find_item_id(kind.as_str(), cleaned, &key)
}

/// `values` and `original_id` (already checked to be free) go on a new item only. An item that
/// already exists keeps its own, so pasting an old copy never undoes its status, owner or due date.
fn find_or_add_item(
    step: &mut Step,
    kind: Kind,
    cleaned: &str,
    values: Values,
    original_id: Option<String>,
) -> Result<String> {
    if let Some(id) = find_item(step, kind, cleaned)? {
        return Ok(id);
    }
    let mut item = Record::new(kind, None, cleaned);
    if let Some(id) = original_id {
        item.id = id;
    }
    if kind == Kind::Recommendation {
        item.values.insert("status".into(), "Open".into());
    }
    item.values.extend(cleaned_values(values));
    forget_place(&mut item.values); // a copied or pasted one belongs to its cause
    let id = item.id.clone();
    step.insert_new(item)?;
    Ok(id)
}

fn edit_item(step: &mut Step, link_id: &str, text: &str, everywhere: bool) -> Result<()> {
    let named = step.get(link_id)?;
    let itself = named.kind == Kind::Recommendation;
    if !itself && named.kind != Kind::Link {
        return Err(Error::WrongKind);
    }
    let everywhere = everywhere || itself;
    let old_id = if itself { named.id.clone() } else { named.item.clone().ok_or(Error::MissingRecord)? };
    let old = step.get(&old_id)?;
    let cleaned = clean(text);
    if cleaned.is_empty() {
        if itself {
            return Ok(()); // it is deleted with `Delete`, never by clearing its words
        }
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
    let links = if everywhere { step.list("item", &old_id)? } else { vec![named] };
    let new_id = match match_id {
        Some(id) => id,
        None => {
            let mut item = Record::new(old.kind, None, &cleaned);
            item.values = old.values.clone();
            forget_place(&mut item.values); // the old one stays where it was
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
    // Reworded from one cause only, an item that is also on the study or a node stays there.
    if !step.has_item_links(&old_id)? && (everywhere || !old.values.contains_key(LEVEL_KEY)) {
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
