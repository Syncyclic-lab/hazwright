//! Puts records together into a tree, the same way the program's own actions do:
//! one record for each distinct safeguard and recommendation, linked to each cause
//! that relies on it.

use std::collections::{HashMap, HashSet, btree_map::Entry};

use hazwright_core::{Column, ColumnType, HazopSetup, Kind, Named, Record, Width, clean, match_key};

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

    pub fn cause(&mut self, deviation: &str, cause: &str, consequence: &str) -> String {
        let mut record = Record::new(Kind::Scenario, Some(deviation), &clean(cause));
        record.detail = clean(consequence);
        self.add(record)
    }

    /// Links a safeguard or recommendation to a cause. The same wording is one item.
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
        hazop.columns.push(review(&hazop.columns));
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

pub(crate) fn imported_lopa_checks() -> Vec<Named> {
    [("independent", "Independent"), ("auditable", "Auditable"), ("effective", "Effective")]
        .into_iter()
        .map(|(id, name)| Named { id: id.into(), name: name.into() })
        .collect()
}
