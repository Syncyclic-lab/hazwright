//! Columns that people define for themselves. A worksheet has some built-in columns,
//! such as Cause, and any number of the person's own. HAZOP and LOPA both use this.
//!
//! A column only *describes* a box. What is typed into it is stored on the record it
//! belongs to, in `record.fields[column.id]`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::history::Step;
use crate::model::{Record, clean, match_key};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColumnType {
    /// Any words.
    #[default]
    Text,
    /// One of the column's choices. The record stores the choice's id.
    List,
    /// Where a rating point of the risk matrix sits on the sheet. Its name and its
    /// values belong to the matrix, so it is never typed into here.
    Risk,
}

/// How much of the sheet's width a column takes, compared with the others.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Width {
    Narrow,
    #[default]
    Normal,
    Wide,
}

/// One entry of a pick list. The id never changes, so rewording a choice
/// rewords it on every row that picked it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    pub id: String,
    pub name: String,
    /// Optional link to a LOPA initiating event id (`LopaSetup.events[].id`) for auto-bring to LOPA.
    #[serde(rename = "lopaIeId", skip_serializing_if = "Option::is_none")]
    pub lopa_ie_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Column {
    /// Permanent and never shown, so a column can be renamed without losing its values.
    pub id: String,
    pub name: String,
    #[serde(rename = "type", default)]
    pub kind: ColumnType,
    #[serde(default)]
    pub choices: Vec<Choice>,
    #[serde(default)]
    pub width: Width,
    #[serde(default)]
    pub hidden: bool,
    /// Built-in columns can be renamed, moved and hidden, but never removed.
    #[serde(default)]
    pub builtin: bool,
    /// Answered for each consequence wherever the column stands. Without it, a column
    /// placed before Consequence is answered once for the cause.
    #[serde(rename = "perRow", default, skip_serializing_if = "std::ops::Not::not")]
    pub per_row: bool,
}

impl Column {
    pub fn builtin(id: &str, name: &str, width: Width) -> Column {
        Column { id: id.to_owned(), name: name.to_owned(), width, builtin: true, ..Column::default() }
    }
}

/// Tidies a list of columns a person has edited, and refuses one that makes no sense.
/// `builtins` names the columns that must still be there.
pub fn check_columns(columns: &mut [Column], builtins: &[&str]) -> Result<()> {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for column in columns.iter_mut() {
        column.name = clean(&column.name);
        // The matrix names and checks its own columns.
        if column.kind != ColumnType::Risk {
            if column.name.is_empty() {
                return Err(Error::Rule("Give every column a name."));
            }
            if !names.insert(match_key(&column.name)) {
                return Err(Error::Rule("Two columns have the same name. Rename one."));
            }
        }
        if column.id.is_empty() || !ids.insert(column.id.clone()) {
            return Err(Error::Rule("Two columns are the same column. Remove one."));
        }
        column.builtin = builtins.contains(&column.id.as_str());
        check_choices(column)?;
    }
    if builtins.iter().any(|builtin| !ids.contains(*builtin)) {
        return Err(Error::Rule("A built-in column is missing. Hide it instead of removing it."));
    }
    Ok(())
}

fn check_choices(column: &mut Column) -> Result<()> {
    if column.kind != ColumnType::List {
        column.choices.clear();
        return Ok(());
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for choice in &mut column.choices {
        choice.name = clean(&choice.name);
        if choice.name.is_empty() {
            return Err(Error::Rule("A pick list has an empty choice. Fill it in or remove it."));
        }
        if !names.insert(match_key(&choice.name)) || choice.id.is_empty() || !ids.insert(choice.id.clone()) {
            return Err(Error::Rule("A pick list has the same choice twice. Remove one."));
        }
    }
    Ok(())
}

/// Whether a value typed earlier still has somewhere to show under the new columns.
/// It does not when its column was removed or changed type, or its choice was removed.
pub fn keeps_value(old: &[Column], new: &[Column], column: &str, value: &str) -> bool {
    // Values that belong to someone else (another section, say) are not ours to drop.
    let Some(was) = old.iter().find(|c| c.id == column) else { return true };
    let Some(now) = new.iter().find(|c| c.id == column) else { return false };
    was.kind == now.kind && (now.kind != ColumnType::List || now.choices.iter().any(|choice| choice.id == value))
}

/// Where a column's value is kept in `Record::values`.
pub fn value_key(column: &str) -> String {
    format!("col.{column}")
}

fn needs_drop(old: &[Column], new: &[Column]) -> bool {
    old.iter().any(|was| match new.iter().find(|now| now.id == was.id) {
        None => true,
        Some(now) => {
            was.kind != now.kind
                || (now.kind == ColumnType::List
                    && was.choices.iter().any(|choice| !now.choices.iter().any(|c| c.id == choice.id)))
        }
    })
}

/// Removes what was typed under columns that no longer have a place for it, from
/// every record of `kind`. It is part of the same step as the change to the
/// columns, so Undo brings both back, and a copy sent to someone never carries
/// words that the screen no longer shows.
pub(crate) fn drop_values(step: &mut Step, kind: &str, old: &[Column], new: &[Column]) -> Result<()> {
    if !needs_drop(old, new) {
        return Ok(());
    }
    let keep = |key: &String, value: &String| {
        key.strip_prefix("col.").is_none_or(|column| keeps_value(old, new, column, value))
    };
    for record in step.list("kind", kind)? {
        if !record.values.iter().all(|(k, v)| keep(k, v)) {
            let before = record.clone();
            let mut values = record.values;
            values.retain(|k, v| keep(k, v));
            step.replace(before, Record { values, ..record })?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn own(id: &str, name: &str, kind: ColumnType) -> Column {
        Column { id: id.into(), name: name.into(), kind, ..Column::default() }
    }

    fn list(id: &str, choices: &[(&str, &str)]) -> Column {
        let choices = choices
            .iter()
            .map(|(id, name)| Choice { id: (*id).into(), name: (*name).into(), ..Choice::default() })
            .collect();
        Column { choices, ..own(id, id, ColumnType::List) }
    }

    #[test]
    fn names_are_tidied_and_must_differ() {
        let mut columns = [own("a", "  Action   owner ", ColumnType::Text)];
        check_columns(&mut columns, &[]).unwrap();
        assert_eq!(columns[0].name, "Action owner");
        let mut twice = [own("a", "Owner", ColumnType::Text), own("b", "owner", ColumnType::Text)];
        assert!(check_columns(&mut twice, &[]).is_err());
        let mut nameless = [own("a", " ", ColumnType::Text)];
        assert!(check_columns(&mut nameless, &[]).is_err());
    }

    #[test]
    fn a_built_in_column_cannot_be_removed() {
        let mut columns = [own("a", "Owner", ColumnType::Text)];
        assert!(check_columns(&mut columns, &["cause"]).is_err());
    }

    #[test]
    fn a_value_is_dropped_only_when_it_has_nowhere_to_show() {
        let old = [own("a", "Owner", ColumnType::Text), list("b", &[("1", "Open"), ("2", "Done")])];
        let new = [list("b", &[("1", "Still open")])];
        assert!(!keeps_value(&old, &new, "a", "Sam"), "its column was removed");
        assert!(keeps_value(&old, &new, "b", "1"), "a reworded choice keeps its rows");
        assert!(!keeps_value(&old, &new, "b", "2"), "its choice was removed");
        assert!(keeps_value(&old, &new, "other", "x"), "not one of these columns");
    }
}
