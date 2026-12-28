//! How one study's HAZOP is laid out: the columns, the extra boxes on a node,
//! the kinds of node with their usual deviations, and the words deviations are made of.
//! People change all of it on the HAZOP tab of Study setup.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::columns::{Column, ColumnType, Width, check_columns};
use crate::error::{Error, Result};
use crate::model::{clean, match_key};

/// The built-in worksheet columns. Each one has its own kind of box.
pub const BUILTIN_COLUMNS: [&str; 4] = ["cause", "consequence", "safeguards", "recommendations"];

/// A kind of equipment or step, with the deviations a new node of that kind starts with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeType {
    pub id: String,
    pub name: String,
    pub deviations: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct HazopSetup {
    pub columns: Vec<Column>,
    /// Extra boxes beside a node's name, such as a drawing number.
    pub node_fields: Vec<Column>,
    pub node_types: Vec<NodeType>,
    /// Offered when adding a deviation: "More" with "Flow" makes "More flow".
    pub guidewords: Vec<String>,
    pub parameters: Vec<String>,
}

impl Default for HazopSetup {
    /// What a new study starts with. Everything here can be changed.
    fn default() -> HazopSetup {
        let words = |list: &[&str]| list.iter().map(|word| (*word).to_owned()).collect::<Vec<_>>();
        let kind = |id: &str, name: &str, deviations: &[&str]| NodeType {
            id: id.to_owned(),
            name: name.to_owned(),
            deviations: words(deviations),
        };
        HazopSetup {
            columns: vec![
                Column::builtin("cause", "Cause", Width::Normal),
                Column::builtin("consequence", "Consequence", Width::Normal),
                Column::builtin("safeguards", "Safeguards", Width::Wide),
                Column::builtin("recommendations", "Recommendations", Width::Normal),
            ],
            node_fields: Vec::new(),
            node_types: vec![
                kind(
                    "general",
                    "General",
                    &[
                        "No flow",
                        "More flow",
                        "Less flow",
                        "Reverse flow",
                        "High pressure",
                        "Low pressure",
                        "High temperature",
                        "Low temperature",
                        "High level",
                        "Low level",
                        "Wrong material or contamination",
                        "Loss of containment",
                    ],
                ),
                kind(
                    "vessel",
                    "Vessel or tank",
                    &[
                        "High level",
                        "Low level",
                        "High pressure",
                        "Low pressure",
                        "High temperature",
                        "Low temperature",
                        "Wrong material or contamination",
                        "Loss of containment",
                    ],
                ),
                kind(
                    "line",
                    "Line or pipe",
                    &[
                        "No flow",
                        "More flow",
                        "Less flow",
                        "Reverse flow",
                        "Wrong material or contamination",
                        "Leak or rupture",
                    ],
                ),
                kind(
                    "pump",
                    "Pump or compressor",
                    &["No flow", "Less flow", "Reverse flow", "High pressure", "High temperature", "Leak or rupture"],
                ),
            ],
            guidewords: words(&["No", "More", "Less", "Reverse", "High", "Low", "As well as", "Part of", "Other than"]),
            parameters: words(&[
                "Flow",
                "Pressure",
                "Temperature",
                "Level",
                "Composition",
                "Reaction",
                "Mixing",
                "Time",
            ]),
        }
    }
}

/// Tidies a setup a person has edited, and refuses one that would not work.
pub fn check_setup(setup: &mut HazopSetup) -> Result<()> {
    check_columns(&mut setup.columns, &BUILTIN_COLUMNS)?;
    check_columns(&mut setup.node_fields, &[])?;
    if setup.columns.iter().any(|c| c.id == "cause" && c.hidden) {
        return Err(Error::Setup("The Cause column has to stay on screen."));
    }
    // A value is stored under its column's id, so the two lists must not share one.
    if setup.node_fields.iter().any(|field| setup.columns.iter().any(|column| column.id == field.id)) {
        return Err(Error::Setup("A node box and a column are the same. Remove one."));
    }
    if setup.node_fields.iter().any(|field| field.kind == ColumnType::Risk) {
        return Err(Error::Setup("A node box cannot be a risk rating."));
    }
    let mut names = HashSet::new();
    for node_type in &mut setup.node_types {
        node_type.name = clean(&node_type.name);
        if node_type.name.is_empty() || !names.insert(match_key(&node_type.name)) {
            return Err(Error::Setup("Give every node type its own name."));
        }
        tidy_words(&mut node_type.deviations);
    }
    if setup.node_types.is_empty() {
        return Err(Error::Setup("Keep at least one node type."));
    }
    tidy_words(&mut setup.guidewords);
    tidy_words(&mut setup.parameters);
    Ok(())
}

/// Drops empty lines and repeats, keeping the first of each.
fn tidy_words(words: &mut Vec<String>) {
    let mut seen = HashSet::new();
    *words =
        words.iter().map(|word| clean(word)).filter(|word| !word.is_empty() && seen.insert(match_key(word))).collect();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_starting_setup_is_one_that_passes() {
        let mut setup = HazopSetup::default();
        check_setup(&mut setup).unwrap();
        assert_eq!(setup, HazopSetup::default());
    }

    #[test]
    fn lists_are_tidied() {
        let mut setup = HazopSetup { guidewords: vec![" No ".into(), "".into(), "no".into()], ..Default::default() };
        check_setup(&mut setup).unwrap();
        assert_eq!(setup.guidewords, ["No"]);
    }

    #[test]
    fn the_cause_column_stays() {
        let mut setup = HazopSetup::default();
        setup.columns[0].hidden = true;
        assert!(check_setup(&mut setup).is_err());
    }
}
