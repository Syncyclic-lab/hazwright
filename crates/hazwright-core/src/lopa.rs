//! LOPA (Layer of Protection Analysis): how one study does it, and the sheets themselves.
//!
//! A sheet is a record of kind `Lopa`. Its protection layers are records of kind
//! `Layer` under it, and its conditional modifiers records of kind `Modifier`.
//! In `Record`:
//!
//! | kind     | text         | detail      | values                                      |
//! |----------|--------------|-------------|---------------------------------------------|
//! | lopa     | sheet title  | consequence | `lopa.event`, `lopa.frequency`,             |
//! |          |              |             | `lopa.severity` (a severity id), `lopa.from`|
//! | layer    | layer name   | not used    | `lopa.pfd`, `lopa.check.<id>`, `lopa.from`  |
//! | modifier | what it is   | not used    | `lopa.chance`                               |
//!
//! A check holds `yes` or `no`. One with nothing stored has not been answered: a study from
//! before `no` was kept may mean either, and neither gives the layer credit.
//!
//! The arithmetic is in `ui/src/study/lopa.ts`. This file only stores, and keeps the
//! team's settings (`setup:lopa`) sensible.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::columns::{Column, ColumnType, check_columns, drop_values};
use crate::error::{Error, Result};
use crate::history::Step;
use crate::matrix::{self, Matrix, Named};
use crate::model::{Kind, Record, Values, clean, match_key};
use crate::setup;

/// The name of the LOPA setup record.
pub const NAME: &str = "lopa";

/// A starting value a team can pick: an initiating event and its frequency per year,
/// a protection layer and its PFD, or a modifier and its chance.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LibraryRow {
    pub id: String,
    pub name: String,
    pub value: Option<f64>,
}

/// What this team calls the parts of the sheet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LopaNames {
    pub modifiers: String,
    pub layers: String,
}

impl Default for LopaNames {
    fn default() -> LopaNames {
        LopaNames { modifiers: "Conditional modifiers".into(), layers: "Protection layers".into() }
    }
}

/// How the team writes its numbers. The sheets hold the same probabilities either
/// way (frequencies per year and PFDs), so the two can never give different answers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Numbers {
    /// Events per year and PFDs. Lower is better.
    #[default]
    Probability,
    /// "1 in N years" and risk reduction factors (1 / PFD). Higher is better.
    Factor,
}

/// What small numbers look like on screen and in reports. What was typed is kept as typed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Looks {
    /// 0.0001
    Plain,
    /// 1 × 10⁻⁴
    #[default]
    Power,
    /// 1E-4
    Exponent,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LopaSetup {
    pub events: Vec<LibraryRow>,
    pub layers: Vec<LibraryRow>,
    pub modifiers: Vec<LibraryRow>,
    /// Questions a layer must pass before it gets any credit.
    pub checks: Vec<Named>,
    pub require_checks: bool,
    pub show_modifiers: bool,
    pub numbers: Numbers,
    pub looks: Looks,
    pub names: LopaNames,
    /// The highest acceptable events per year, by severity id. A severity with
    /// nothing here gets a default from its place on the scale.
    pub targets: BTreeMap<String, f64>,
    /// The team's own extra boxes on a sheet.
    pub columns: Vec<Column>,
}

impl Default for LopaSetup {
    /// Example values in common use. A team should replace them with its company's own.
    fn default() -> LopaSetup {
        let rows = |prefix: &str, list: &[(&str, f64)]| {
            list.iter()
                .enumerate()
                .map(|(i, (name, value))| LibraryRow {
                    id: format!("{prefix}{}", i + 1),
                    name: (*name).to_owned(),
                    value: Some(*value),
                })
                .collect()
        };
        let check = |id: &str, name: &str| Named { id: id.into(), name: name.into() };
        LopaSetup {
            events: rows(
                "e",
                &[
                    ("Control system (BPCS) loop fails", 0.1),
                    ("Pump or compressor stops", 0.1),
                    ("Operator makes an error in a routine task", 0.1),
                    ("Cooling water, power or instrument air is lost", 0.1),
                    ("Pump seal fails", 0.1),
                    ("Relief valve opens early", 0.01),
                    ("Outside impact", 0.01),
                ],
            ),
            layers: rows(
                "p",
                &[
                    ("Control system (BPCS) action", 0.1),
                    ("Operator responds to an alarm", 0.1),
                    ("Safety instrumented function, SIL 1", 0.1),
                    ("Safety instrumented function, SIL 2", 0.01),
                    ("Relief valve or rupture disc", 0.01),
                    ("Dike or bund", 0.01),
                ],
            ),
            modifiers: rows(
                "m",
                &[("Chance of ignition", 1.0), ("Chance a person is there", 1.0), ("Chance of a fatality", 1.0)],
            ),
            checks: vec![
                check("independent", "Independent"),
                check("specific", "Specific"),
                check("dependable", "Dependable"),
                check("auditable", "Auditable"),
            ],
            require_checks: true,
            show_modifiers: true,
            numbers: Numbers::default(),
            looks: Looks::default(),
            names: LopaNames::default(),
            targets: BTreeMap::new(),
            columns: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Library {
    Events,
    Layers,
    Modifiers,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RowField {
    Name,
    Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Modifiers,
    Layers,
}

/// One change to the settings. As with the matrix, the screen sends the change and
/// never the whole settings, so two quick changes cannot overwrite each other.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum LopaEdit {
    AddRow {
        list: Library,
    },
    SetRow {
        list: Library,
        id: String,
        field: RowField,
        value: String,
    },
    RemoveRow {
        list: Library,
        id: String,
    },
    AddCheck,
    SetCheck {
        id: String,
        name: String,
    },
    RemoveCheck {
        id: String,
    },
    SetRequireChecks {
        on: bool,
    },
    SetShowModifiers {
        on: bool,
    },
    SetNumbers {
        numbers: Numbers,
    },
    SetLooks {
        looks: Looks,
    },
    SetName {
        part: Part,
        name: String,
    },
    /// An empty value goes back to the default.
    SetTarget {
        severity: String,
        value: String,
    },
    SetColumns {
        columns: Vec<Column>,
    },
    /// Takes every setting from a setup file saved from another study.
    Replace {
        setup: Box<LopaSetup>,
    },
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..16].to_owned()
}

/// Reads "0.01", "1e-2" or "1/100". Empty means "no value".
fn number(text: &str, most: f64, message: &'static str) -> Result<Option<f64>> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    let value = match text.split_once('/') {
        Some((top, bottom)) => {
            top.trim().parse::<f64>().ok().zip(bottom.trim().parse::<f64>().ok()).map(|(t, b)| t / b)
        }
        None => text.parse().ok(),
    };
    match value {
        Some(value) if value.is_finite() && value > 0.0 && value <= most => Ok(Some(value)),
        _ => Err(Error::Rule(message)),
    }
}

const FREQUENCY: &str = "Type a number of events per year above zero, such as 0.1 or 1e-5.";
const CHANCE: &str = "Type a number above 0 and no more than 1, such as 0.1 or 1/100.";
// The same two rules, for a team that types the inverse (the screen sends "1/N").
const YEARS: &str = "Type the years between events, a number above zero, such as 10 or 100000.";
const FACTOR: &str = "Type a reduction factor of 1 or more, such as 10 or 100.";

fn named(name: &str) -> Result<String> {
    match clean(name) {
        name if name.is_empty() => Err(Error::Rule("Give it a name.")),
        name => Ok(name),
    }
}

impl LopaSetup {
    fn library(&mut self, list: Library) -> &mut Vec<LibraryRow> {
        match list {
            Library::Events => &mut self.events,
            Library::Layers => &mut self.layers,
            Library::Modifiers => &mut self.modifiers,
        }
    }

    /// The rules a whole set of settings keeps, such as one read from a file.
    fn check(&mut self) -> Result<()> {
        let fine = |value: f64, most: f64| value.is_finite() && value > 0.0 && value <= most;
        let check_rows = |list: &mut [LibraryRow], most: f64, message: &'static str| -> Result<()> {
            let mut ids = HashSet::new();
            for row in list {
                row.id = clean(&row.id);
                row.name = named(&row.name)?;
                if row.id.is_empty() || !ids.insert(row.id.clone()) {
                    return Err(Error::Rule("Two usual values are the same row. Remove one."));
                }
                if row.value.is_some_and(|v| !fine(v, most)) {
                    return Err(Error::Rule(message));
                }
            }
            Ok(())
        };
        check_rows(&mut self.events, f64::MAX, FREQUENCY)?;
        check_rows(&mut self.layers, 1.0, CHANCE)?;
        check_rows(&mut self.modifiers, 1.0, CHANCE)?;
        if !self.targets.values().all(|v| fine(*v, f64::MAX)) {
            return Err(Error::Rule(FREQUENCY));
        }
        if self.checks.len() > 8 {
            return Err(Error::Rule("A layer can have at most 8 checks."));
        }
        let mut check_ids = HashSet::new();
        let mut check_names = HashSet::new();
        for check in &mut self.checks {
            check.id = clean(&check.id);
            check.name = named(&check.name)?;
            if check.id.is_empty() || !check_ids.insert(check.id.clone()) {
                return Err(Error::Rule("Two checks are the same. Remove one."));
            }
            if !check_names.insert(match_key(&check.name)) {
                return Err(Error::Rule("Two checks have the same name. Rename one."));
            }
        }
        check_columns(&mut self.columns, &[])?;
        if self.columns.iter().any(|c| c.kind == ColumnType::Risk) {
            return Err(Error::Rule("A LOPA box holds words or a pick list."));
        }
        Ok(())
    }

    fn change(&mut self, edit: LopaEdit) -> Result<()> {
        let (frequency, chance) = match self.numbers {
            Numbers::Probability => (FREQUENCY, CHANCE),
            Numbers::Factor => (YEARS, FACTOR),
        };
        match edit {
            LopaEdit::AddRow { list } => {
                let name = match list {
                    Library::Events => "New initiating event",
                    Library::Layers => "New layer",
                    Library::Modifiers => "New modifier",
                };
                self.library(list).push(LibraryRow { id: new_id(), name: name.into(), value: None });
            }
            LopaEdit::SetRow { list, id, field, value } => {
                let row = self.library(list).iter_mut().find(|row| row.id == id).ok_or(Error::MissingRecord)?;
                match field {
                    RowField::Name => row.name = named(&value)?,
                    RowField::Value if list == Library::Events => row.value = number(&value, f64::MAX, frequency)?,
                    RowField::Value => row.value = number(&value, 1.0, chance)?,
                }
            }
            LopaEdit::RemoveRow { list, id } => self.library(list).retain(|row| row.id != id),
            LopaEdit::AddCheck => {
                if self.checks.len() >= 8 {
                    return Err(Error::Rule("A layer can have at most 8 checks."));
                }
                let taken: HashSet<_> = self.checks.iter().map(|c| match_key(&c.name)).collect();
                let name = (1..)
                    .map(|n| format!("New check {n}"))
                    .find(|name| !taken.contains(&match_key(name)))
                    .unwrap_or_default();
                self.checks.push(Named { id: new_id(), name });
            }
            LopaEdit::SetCheck { id, name } => {
                let name = named(&name)?;
                if self.checks.iter().any(|c| c.id != id && match_key(&c.name) == match_key(&name)) {
                    return Err(Error::Rule("Two checks have the same name. Rename one."));
                }
                self.checks.iter_mut().find(|c| c.id == id).ok_or(Error::MissingRecord)?.name = name;
            }
            LopaEdit::RemoveCheck { id } => self.checks.retain(|c| c.id != id),
            LopaEdit::SetRequireChecks { on } => self.require_checks = on,
            LopaEdit::SetShowModifiers { on } => self.show_modifiers = on,
            LopaEdit::SetNumbers { numbers } => self.numbers = numbers,
            LopaEdit::SetLooks { looks } => self.looks = looks,
            LopaEdit::SetName { part, name } => {
                let name = named(&name)?;
                match part {
                    Part::Modifiers => self.names.modifiers = name,
                    Part::Layers => self.names.layers = name,
                }
            }
            LopaEdit::SetTarget { severity, value } => match number(&value, f64::MAX, frequency)? {
                Some(value) => {
                    self.targets.insert(severity, value);
                }
                None => {
                    self.targets.remove(&severity);
                }
            },
            LopaEdit::SetColumns { mut columns } => {
                check_columns(&mut columns, &[])?;
                if columns.iter().any(|c| c.kind == ColumnType::Risk) {
                    return Err(Error::Rule("A LOPA box holds words or a pick list."));
                }
                self.columns = columns;
            }
            LopaEdit::Replace { setup } => {
                *self = *setup;
                self.check()?;
            }
        }
        Ok(())
    }
}

pub(crate) fn apply(step: &mut Step, edit: LopaEdit) -> Result<()> {
    let mut settings: LopaSetup = setup::read(step, NAME)?;
    let old_columns = settings.columns.clone();
    let removed_check = match &edit {
        LopaEdit::RemoveCheck { id } => Some(format!("lopa.check.{id}")),
        _ => None,
    };
    settings.change(edit)?;
    // What was typed into a box that no longer exists goes with it, in the same
    // step, so that a copy sent to a customer never carries hidden leftovers.
    drop_values(step, Kind::Lopa.as_str(), &old_columns, &settings.columns)?;
    if let Some(key) = removed_check {
        for layer in step.list("kind", Kind::Layer.as_str())? {
            if layer.values.contains_key(&key) {
                let before = layer.clone();
                let mut values = layer.values;
                values.remove(&key);
                step.replace(before, Record { values, ..layer })?;
            }
        }
    }
    setup::write(step, NAME, &settings)
}

fn set(values: &mut Values, key: &str, value: &str) {
    let value = clean(value);
    if !value.is_empty() {
        values.insert(key.to_owned(), value);
    }
}

/// The most severe level a scenario was rated at, before safeguards, in any category.
fn severity_of(matrix: &Matrix, scenario: &Record) -> Option<String> {
    let prefix = format!("risk.{}.s.", matrix.stages.first()?.id);
    scenario
        .values
        .iter()
        .filter(|(key, _)| key.starts_with(&prefix))
        .filter_map(|(_, id)| matrix.severities.iter().position(|level| level.id == *id))
        .max()
        .map(|at| matrix.severities[at].id.clone())
}

/// A new sheet. Started from a HAZOP scenario (one cause and one consequence) it
/// carries over what the team already wrote: the cause, the consequence, its
/// severity and its safeguards. The sheet keeps pointing at the scenario.
pub(crate) fn add_sheet(step: &mut Step, from: Option<&str>) -> Result<()> {
    let mut sheet = Record::new(Kind::Lopa, None, "New LOPA");
    sheet.position = step.next_position("kind", Kind::Lopa.as_str())?;
    let Some(from) = from else { return step.insert_new(sheet) };

    let scenario = step.get(from)?;
    if scenario.kind != Kind::Scenario {
        return Err(Error::WrongKind);
    }
    let parent = step.get(scenario.parent.as_deref().ok_or(Error::MissingRecord)?)?;
    // The cause wording is stored once on the cause; a study from before causes kept it on the scenario.
    let (cause_text, deviation) = if parent.kind == Kind::Cause {
        let deviation = step.get(parent.parent.as_deref().ok_or(Error::MissingRecord)?)?;
        (parent.text, deviation)
    } else {
        (scenario.text.clone(), parent)
    };
    let node = step.get(deviation.parent.as_deref().ok_or(Error::MissingRecord)?)?;
    sheet.text = clean(&format!("{}: {}", node.text, deviation.text));
    sheet.detail = scenario.detail.clone();
    set(&mut sheet.values, "lopa.from", &scenario.id);
    set(&mut sheet.values, "lopa.event", &cause_text);
    if let Some(severity) = severity_of(&setup::read(step, matrix::NAME)?, &scenario) {
        set(&mut sheet.values, "lopa.severity", &severity);
    }
    let id = sheet.id.clone();
    step.insert_new(sheet)?;

    let settings: LopaSetup = setup::read(step, NAME)?;
    let mut position = 0;
    for link in step.list("parent", from)? {
        let Some(item) = link.item else { continue };
        let item = step.get(&item)?;
        if item.kind != Kind::Safeguard {
            continue;
        }
        let mut layer = Record::new(Kind::Layer, Some(&id), &item.text);
        layer.position = position;
        position += 1;
        set(&mut layer.values, "lopa.from", &item.id);
        let item_key = match_key(&item.text);
        let known = settings.layers.iter().find(|row| match_key(&row.name) == item_key);
        if let Some(pfd) = known.and_then(|row| row.value) {
            set(&mut layer.values, "lopa.pfd", &pfd.to_string());
        }
        step.insert_new(layer)?;
    }
    Ok(())
}

/// A second sheet like the first, placed after all the others.
pub(crate) fn copy_sheet(step: &mut Step, id: &str) -> Result<()> {
    let source = step.get(id)?;
    if source.kind != Kind::Lopa {
        return Err(Error::WrongKind);
    }
    let copy = Record {
        id: Record::new(Kind::Lopa, None, "").id,
        position: step.next_position("kind", Kind::Lopa.as_str())?,
        text: clean(&format!("{} (copy)", source.text)),
        ..source
    };
    let copy_id = copy.id.clone();
    step.insert_new(copy)?;
    for row in step.list("parent", id)? {
        let new_id = Record::new(Kind::Layer, None, "").id;
        step.insert_new(Record { id: new_id, parent: Some(copy_id.clone()), ..row })?;
    }
    Ok(())
}

/// Adds a protection layer or a conditional modifier at the end of a sheet.
pub(crate) fn add_row(step: &mut Step, sheet: &str, kind: Kind, name: &str, values: Values) -> Result<()> {
    if step.kind_of(sheet)? != Kind::Lopa || !matches!(kind, Kind::Layer | Kind::Modifier) {
        return Err(Error::WrongKind);
    }
    let mut row = Record::new(kind, Some(sheet), &clean(name));
    row.position = step.next_position("parent", sheet)?;
    for (key, value) in values {
        set(&mut row.values, &key, &value);
    }
    step.insert_new(row)
}
