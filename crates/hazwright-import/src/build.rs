//! Puts records together into a tree, the same way the program's own actions do:
//! a cause is stored once, each of its consequences is a scenario under it, and
//! there is one record for each distinct safeguard and recommendation, linked to
//! each scenario that relies on it.

use std::collections::{HashMap, HashSet, btree_map::Entry};

use hazwright_core::{Column, ColumnType, HazopSetup, Imported, Kind, Matrix, Named, Record, Width, clean, match_key};

use crate::report::Report;
use crate::tabular::{distinct_names, review};

#[derive(Default)]
pub struct Builder {
    pub records: Vec<Record>,
    places: HashMap<String, usize>,
    /// How many records sit under each parent (nodes under "").
    counts: HashMap<String, i64>,
    nodes: HashMap<String, String>,
    deviations: HashMap<(String, String), String>,
    items: HashMap<(&'static str, String), String>,
    links: HashSet<(String, String)>,
}

impl Builder {
    /// Adds a record after its earlier neighbours and returns its id.
    pub fn add(&mut self, mut record: Record) -> String {
        let group = record.parent.clone().unwrap_or_else(|| record.kind.as_str().to_owned());
        let count = self.counts.entry(group).or_default();
        record.position = *count;
        *count += 1;
        let id = record.id.clone();
        self.places.insert(id.clone(), self.records.len());
        self.records.push(record);
        id
    }

    pub fn get(&mut self, id: &str) -> &mut Record {
        &mut self.records[self.places[id]]
    }

    /// The node of this name, made if it is new.
    pub fn node(&mut self, name: &str) -> String {
        let cleaned = clean(name);
        let key = match_key(&cleaned);
        if let Some(id) = self.nodes.get(&key) {
            return id.clone();
        }
        let id = self.add(Record::new(Kind::Node, None, &cleaned));
        self.nodes.insert(key, id.clone());
        id
    }

    pub fn deviation(&mut self, node: &str, name: &str) -> String {
        let cleaned = clean(name);
        let key = (node.to_owned(), match_key(&cleaned));
        if let Some(id) = self.deviations.get(&key) {
            return id.clone();
        }
        let id = self.add(Record::new(Kind::Deviation, Some(node), &cleaned));
        self.deviations.insert(key, id.clone());
        id
    }

    /// A new cause under a deviation, with its wording stored once. It has no
    /// consequence yet: give it at least one with `consequence`.
    pub fn new_cause(&mut self, deviation: &str, cause: &str) -> String {
        self.add(Record::new(Kind::Cause, Some(deviation), &clean(cause)))
    }

    /// Another consequence of a cause: one scenario, which holds the ratings,
    /// safeguards and recommendations. Its own `text` stays empty.
    pub fn consequence(&mut self, cause: &str, consequence: &str) -> String {
        let mut record = Record::new(Kind::Scenario, Some(cause), "");
        record.detail = clean(consequence);
        self.add(record)
    }

    /// A new cause with its first consequence. Returns the scenario.
    pub fn cause(&mut self, deviation: &str, cause: &str, consequence: &str) -> String {
        let cause = self.new_cause(deviation, cause);
        self.consequence(&cause, consequence)
    }

    /// The record a record sits under.
    pub fn parent_of(&self, id: &str) -> Option<String> {
        self.places.get(id).and_then(|&at| self.records[at].parent.clone())
    }

    /// Values of the columns left of Consequence belong to the cause, not to each of
    /// its consequences, so they are moved up. Sub-rows that say the same thing are
    /// said once; sub-rows that differ are kept side by side, as `value` does.
    pub fn settle_cause_side(&mut self, hazop: &HazopSetup) {
        let keys = hazop.cause_value_keys();
        if keys.is_empty() {
            return;
        }
        let causes: HashSet<String> =
            self.records.iter().filter(|r| r.kind == Kind::Cause).map(|r| r.id.clone()).collect();
        let mut moves: Vec<(String, String, String)> = Vec::new();
        for record in self.records.iter_mut().filter(|r| r.kind == Kind::Scenario) {
            let Some(cause) = record.parent.clone().filter(|p| causes.contains(p)) else { continue };
            for key in &keys {
                if let Some(value) = record.values.remove(key) {
                    moves.push((cause.clone(), key.clone(), value));
                }
            }
        }
        for (cause, key, value) in moves {
            for part in value.split("; ") {
                self.value(&cause, &key, part);
            }
        }
    }

    /// Links a safeguard or recommendation to a scenario. The same wording is one item.
    pub fn item(&mut self, scenario: &str, kind: Kind, text: &str) -> Option<String> {
        let cleaned = clean(text);
        if cleaned.is_empty() {
            return None;
        }
        let key = (kind.as_str(), match_key(&cleaned));
        let item = match self.items.get(&key) {
            Some(id) => id.clone(),
            None => {
                let id = self.add(Record::new(kind, None, &cleaned));
                self.items.insert(key, id.clone());
                id
            }
        };
        if self.links.insert((scenario.to_owned(), item.clone())) {
            let mut link = Record::new(Kind::Link, Some(scenario), "");
            link.item = Some(item.clone());
            self.add(link);
        }
        Some(item)
    }

    /// Keeps the number an item had in the file beside the one it gets here.
    pub fn previous_number(&mut self, item: &str, number: &str) {
        self.value(item, PREVIOUS_NUMBER, number);
    }

    /// Takes the previous numbers off again when one number stands for several items: the file
    /// then started again at 1 in every box, and the numbers would only mislead.
    pub fn settle_previous_numbers(&mut self) {
        let mut seen = HashSet::new();
        let mut repeated = false;
        for record in &self.records {
            let numbers = record.values.get(PREVIOUS_NUMBER).map(String::as_str).unwrap_or("");
            repeated |= numbers.split("; ").filter(|n| !n.is_empty()).any(|n| !seen.insert(n.to_owned()));
        }
        if repeated {
            self.records.iter_mut().for_each(|r| {
                r.values.remove(PREVIOUS_NUMBER);
            });
        }
    }

    /// Sets a named value, adding to what is there if it says something different.
    pub fn value(&mut self, id: &str, key: &str, value: &str) {
        let value = clean(value);
        if value.is_empty() {
            return;
        }
        match self.get(id).values.entry(key.to_owned()) {
            Entry::Vacant(slot) => {
                slot.insert(value);
            }
            Entry::Occupied(mut slot) => {
                let there = slot.get_mut();
                if !there.split("; ").any(|part| part == value) {
                    there.push_str("; ");
                    there.push_str(&value);
                }
            }
        }
    }
}

/// Extra columns collected on demand while importing Open-PHA or PHA-Pro studies.
#[derive(Default)]
pub(crate) struct ExtraColumns(pub Vec<Column>);

impl ExtraColumns {
    pub fn key(&mut self, id: &str, name: &str) -> String {
        if !self.0.iter().any(|c| c.id == id) {
            self.0.push(Column { id: id.into(), name: name.into(), width: Width::Normal, ..Column::default() });
        }
        format!("col.{id}")
    }

    pub fn by_name(&mut self, prefix: &str, name: &str) -> String {
        let norm = match_key(name);
        if let Some(existing) = self.0.iter().find(|c| match_key(&c.name) == norm) {
            return format!("col.{}", existing.id);
        }
        let id = format!("{prefix}_{}", self.0.len() + 1);
        self.0.push(Column { id: id.clone(), name: clean(name), width: Width::Normal, ..Column::default() });
        format!("col.{id}")
    }
}

/// The Recommendations register shows this as "Previous number".
const PREVIOUS_NUMBER: &str = "rec.previous_number";

/// Id and name of the box for a node's drawing numbers: the one the study already has, found
/// as `prepNodeField` in `ui/src/study/node-fields.ts` finds it, so a node never gets a second.
pub(crate) fn drawing_box(base: &HazopSetup) -> (String, String) {
    let is_drawing = |name: &str| {
        let name = name.to_lowercase();
        name.contains("drawing")
            || name.contains("p&id")
            || name.split(|c: char| !c.is_alphanumeric()).any(|word| word == "pid")
    };
    let fields = &base.node_fields;
    let there = fields.iter().find(|f| f.id == "drawing").or_else(|| fields.iter().find(|f| is_drawing(&f.name)));
    match there {
        Some(field) => (field.id.clone(), field.name.clone()),
        // A box and a column may not share an id.
        None if base.columns.iter().any(|c| c.id == "drawing") => ("node_drawings".into(), "P&ID".into()),
        None => ("drawing".into(), "P&ID".into()),
    }
}

pub(crate) fn merge_hazop_extras(
    base: &HazopSetup,
    extra_cols: Vec<Column>,
    extra_node_fields: Vec<Column>,
    review_column: bool,
    strip_risk: bool,
) -> HazopSetup {
    let mut hazop = base.clone();
    if strip_risk {
        hazop.columns.retain(|c| c.kind != ColumnType::Risk);
    }
    let taken: HashSet<String> = hazop.columns.iter().map(|c| c.id.clone()).collect();
    hazop.columns.extend(extra_cols.into_iter().filter(|c| !taken.contains(&c.id)));
    if review_column {
        hazop.columns.insert(0, review(&hazop.columns));
    }
    distinct_names(&mut hazop.columns);
    for field in extra_node_fields {
        let key = match_key(&field.name);
        if !hazop.node_fields.iter().any(|f| f.id == field.id || match_key(&f.name) == key) {
            hazop.node_fields.push(field);
        }
    }
    hazop
}

/// Takes out the rating points the file never used: each would be an empty box to fill on
/// every row of the study. `in_file` are points the file has a column for, filled or not.
/// A file with no ratings at all says nothing about this, so the template's points stay.
pub(crate) fn drop_unrated_stages(imported: &mut Imported, report: &mut Report, base: &Matrix, in_file: &[String]) {
    let mut matrix = imported.matrix.clone().unwrap_or_else(|| base.clone());
    let used = |stage: &Named| {
        let key = format!("risk.{}.", stage.id);
        in_file.contains(&stage.id) || imported.records.iter().any(|r| r.values.keys().any(|k| k.starts_with(&key)))
    };
    let (kept, dropped): (Vec<Named>, Vec<Named>) = matrix.stages.iter().cloned().partition(used);
    if !kept.is_empty() && !dropped.is_empty() {
        for stage in &dropped {
            report.warn(format!(
                "The file has no “{}” ratings, so the study has no column for them. You can add one in Study setup, \
                 under Risk matrix.",
                stage.name
            ));
        }
        matrix.stages = kept;
        if let Some(hazop) = &mut imported.hazop {
            let gone = |c: &Column| dropped.iter().any(|s| c.id == format!("risk:{}", s.id));
            hazop.columns.retain(|c| c.kind != ColumnType::Risk || !gone(c));
        }
        imported.matrix = Some(matrix.clone());
    }
    // The first rating usually stands beside the consequence. One made with the
    // safeguards in mind stands after them, first or not.
    if let (Some(first), Some(hazop)) = (matrix.stages.first(), &mut imported.hazop)
        && first.id == "after"
        && !hazop.columns.iter().any(|c| c.id == "risk:after")
        && let Some(at) = hazop.columns.iter().position(|c| c.id == "safeguards")
    {
        let (id, name) = ("risk:after".into(), first.name.clone());
        let column = Column { id, name, kind: ColumnType::Risk, width: Width::Narrow, ..Column::default() };
        hazop.columns.insert(at + 1, column);
    }
}

pub(crate) fn imported_lopa_checks() -> Vec<Named> {
    [("independent", "Independent"), ("auditable", "Auditable"), ("effective", "Effective")]
        .into_iter()
        .map(|(id, name)| Named { id: id.into(), name: name.into() })
        .collect()
}
