//! How one study's HAZOP is laid out: the columns, the extra boxes on a node,
//! the kinds of node with their usual deviations, and the words deviations are made of.
//! People change all of it on the HAZOP tab of Study setup.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::columns::{Column, ColumnType, Width, check_columns, drop_values};
use crate::error::{Error, Result};
use crate::history::Step;
use crate::model::{clean, match_key};
use crate::setup;

/// The name of the HAZOP setup record.
pub const NAME: &str = "hazop";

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

/// One change to the setup. The screen sends the part that changed, never the whole
/// setup, so two quick changes to different parts cannot overwrite each other.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum HazopEdit {
    Columns {
        columns: Vec<Column>,
    },
    NodeFields {
        fields: Vec<Column>,
    },
    NodeTypes {
        types: Vec<NodeType>,
    },
    Words {
        guidewords: Vec<String>,
        parameters: Vec<String>,
    },
    /// Takes a setup from somewhere else, such as a file saved from another study.
    Replace {
        setup: Box<HazopSetup>,
    },
}

pub(crate) fn apply(step: &mut Step, edit: HazopEdit) -> Result<()> {
    let old: HazopSetup = setup::read(step, NAME)?;
    let mut new = old.clone();
    match edit {
        HazopEdit::Columns { columns } => new.columns = columns,
        HazopEdit::NodeFields { fields } => new.node_fields = fields,
        HazopEdit::NodeTypes { types } => new.node_types = types,
        HazopEdit::Words { guidewords, parameters } => {
            new.guidewords = guidewords;
            new.parameters = parameters;
        }
        HazopEdit::Replace { setup } => new = *setup,
    }
    check_setup(&mut new)?;
    drop_values(step, "scenario", &old.columns, &new.columns)?;
    drop_values(step, "node", &old.node_fields, &new.node_fields)?;
    setup::write(step, NAME, &new)
}

/// Tidies a setup a person has edited, and refuses one that would not work.
pub fn check_setup(setup: &mut HazopSetup) -> Result<()> {
    check_columns(&mut setup.columns, &BUILTIN_COLUMNS)?;
    check_columns(&mut setup.node_fields, &[])?;
    if setup.columns.iter().any(|c| c.id == "cause" && c.hidden) {
        return Err(Error::Rule("The Cause column has to stay on screen."));
    }
    // A value is stored under its column's id, so the two lists must not share one.
    if setup.node_fields.iter().any(|field| setup.columns.iter().any(|column| column.id == field.id)) {
        return Err(Error::Rule("A node box and a column are the same. Remove one."));
    }
    if setup.node_fields.iter().any(|field| field.kind == ColumnType::Risk) {
        return Err(Error::Rule("A node box cannot be a risk rating."));
    }
    let mut names = HashSet::new();
    let mut ids = HashSet::new();
    for node_type in &mut setup.node_types {
        node_type.id = clean(&node_type.id);
        node_type.name = clean(&node_type.name);
        if node_type.id.is_empty() || !ids.insert(node_type.id.clone()) {
            return Err(Error::Rule("Give every node type its own id."));
        }
        if node_type.name.is_empty() || !names.insert(match_key(&node_type.name)) {
            return Err(Error::Rule("Give every node type its own name."));
        }
        tidy_words(&mut node_type.deviations);
    }
    if setup.node_types.is_empty() {
        return Err(Error::Rule("Keep at least one node type."));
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
