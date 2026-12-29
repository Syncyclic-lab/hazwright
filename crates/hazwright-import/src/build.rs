//! Puts records together into a tree, the same way the program's own actions do:
//! one record for each distinct safeguard and recommendation, linked to each cause
//! that relies on it.

use std::collections::{HashMap, HashSet};

use hazwright_core::{Kind, Record, clean, match_key};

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
        if let Some(id) = self.nodes.get(&match_key(name)) {
            return id.clone();
        }
        let id = self.add(Record::new(Kind::Node, None, &clean(name)));
        self.nodes.insert(match_key(name), id.clone());
        id
    }

    pub fn deviation(&mut self, node: &str, name: &str) -> String {
        let key = (node.to_owned(), match_key(name));
        if let Some(id) = self.deviations.get(&key) {
            return id.clone();
        }
        let id = self.add(Record::new(Kind::Deviation, Some(node), &clean(name)));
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
        if clean(text).is_empty() {
            return None;
        }
        let key = (kind.as_str(), match_key(text));
        let item = match self.items.get(&key) {
            Some(id) => id.clone(),
            None => {
                let id = self.add(Record::new(kind, None, &clean(text)));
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
        match self.get(id).values.get_mut(key) {
            None => {
                self.get(id).values.insert(key.to_owned(), value);
            }
            Some(there) => {
                if !there.split("; ").any(|part| part == value) {
                    there.push_str("; ");
                    there.push_str(&value);
                }
            }
        }
    }
}
