use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::leftover;
use crate::model::{Kind, Record, is_clean_ascii, match_key};
use crate::study::{Study, read_record};

/// One record before and after a step. `None` before means it was created,
/// and `None` after means it was deleted. Undo simply swaps the two.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Change {
    pub id: String,
    pub before: Option<Record>,
    pub after: Option<Record>,
}

/// What the screen needs after any action: only the records that changed.
/// Sending the whole study each time would be slow for large studies.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Patch {
    pub changes: Vec<Change>,
    pub undo: Option<String>,
    pub redo: Option<String>,
}

/// One thing the person did, however many records it touches.
/// Nothing reaches the file until `finish`, so a step is saved whole or not at all.
pub(crate) struct Step<'a> {
    db: Transaction<'a>,
    changes: Vec<Change>,
    /// Where each record's change is in `changes`. Searching the list instead made
    /// deleting a large node slower with the square of its size.
    places: HashMap<String, usize>,
}

impl Step<'_> {
    pub fn get(&self, id: &str) -> Result<Record> {
        self.find(id)?.ok_or(Error::MissingRecord)
    }

    pub fn kind_of(&self, id: &str) -> Result<Kind> {
        let mut stmt = self.db.prepare_cached("SELECT kind FROM record WHERE id = ?1")?;
        let mut rows = stmt.query([id])?;
        let row = rows.next()?.ok_or(Error::MissingRecord)?;
        let kind_str = row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?;
        Kind::parse(kind_str).ok_or_else(|| {
            Error::from(rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                "unknown kind".into(),
            ))
        })
    }

    fn find(&self, id: &str) -> Result<Option<Record>> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT id, kind, parent, item, position, text, detail, extra_values FROM record WHERE id = ?1",
            )?
            .query_row([id], read_record)
            .optional()?)
    }

    /// Finds records by one column, in order. `column` is always a fixed name from our code.
    pub fn list(&self, column: &'static str, value: &str) -> Result<Vec<Record>> {
        let sql = match column {
            "parent" => {
                "SELECT id, kind, parent, item, position, text, detail, extra_values FROM record WHERE parent = ?1 ORDER BY position"
            }
            "kind" => {
                "SELECT id, kind, parent, item, position, text, detail, extra_values FROM record WHERE kind = ?1 ORDER BY position"
            }
            "item" => {
                "SELECT id, kind, parent, item, position, text, detail, extra_values FROM record WHERE item = ?1 ORDER BY position"
            }
            _ => unreachable!(),
        };
        let mut query = self.db.prepare_cached(sql)?;
        Ok(query.query_map([value], read_record)?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn next_position(&self, column: &'static str, value: &str) -> Result<i64> {
        let sql = match column {
            "parent" => "SELECT COALESCE(MAX(position) + 1, 0) FROM record WHERE parent = ?1",
            "kind" => "SELECT COALESCE(MAX(position) + 1, 0) FROM record WHERE kind = ?1",
            _ => unreachable!(),
        };
        Ok(self.db.prepare_cached(sql)?.query_row([value], |row| row.get(0))?)
    }

    pub fn is_linked(&self, scenario: &str, item: &str) -> Result<bool> {
        Ok(self
            .db
            .prepare_cached("SELECT 1 FROM record WHERE parent = ?1 AND item = ?2 LIMIT 1")?
            .query_row(params![scenario, item], |_| Ok(()))
            .optional()?
            .is_some())
    }

    pub fn has_item_links(&self, item: &str) -> Result<bool> {
        Ok(self
            .db
            .prepare_cached("SELECT 1 FROM record WHERE item = ?1 LIMIT 1")?
            .query_row([item], |_| Ok(()))
            .optional()?
            .is_some())
    }

    /// Looks up an item id by matching text without loading or deserializing full records.
    /// Uses the `(kind, text COLLATE NOCASE, position)` index first, then scans only rows
    /// with non-ASCII characters or unnormalized whitespace so Unicode/raw-SQL folding still matches.
    pub fn find_item_id(&self, kind: &str, cleaned: &str, key: &str) -> Result<Option<String>> {
        if let Some(id) = self
            .db
            .prepare_cached(
                "SELECT id FROM record WHERE kind IN ('safeguard', 'recommendation') AND kind = ?1 AND text = ?2 COLLATE NOCASE ORDER BY position LIMIT 1",
            )?
            .query_row(params![kind, cleaned], |row| row.get(0))
            .optional()?
        {
            return Ok(Some(id));
        }
        let ascii_query = cleaned.is_ascii();
        let mut query = self.db.prepare_cached("SELECT id, text FROM record WHERE kind = ?1 ORDER BY position")?;
        let mut rows = query.query([kind])?;
        while let Some(row) = rows.next()? {
            let text = row.get_ref(1)?.as_str().map_err(rusqlite::Error::from)?;
            if ascii_query && is_clean_ascii(text) {
                continue;
            }
            if match_key(text) == key {
                return Ok(Some(row.get(0)?));
            }
        }
        Ok(None)
    }

    /// Inserts a record whose id is a new UUID, or one already checked to be unused in `record`.
    pub fn insert_new(&mut self, record: Record) -> Result<()> {
        self.note(record.id.clone(), None, Some(record))
    }

    /// Updates a record whose current state `before` was already read in this step.
    pub fn replace(&mut self, before: Record, after: Record) -> Result<()> {
        if before != after {
            self.note(after.id.clone(), Some(before), Some(after))?;
        }
        Ok(())
    }

    pub fn put(&mut self, record: Record) -> Result<()> {
        let before = self.find(&record.id)?;
        if before.as_ref() != Some(&record) {
            self.note(record.id.clone(), before, Some(record))?;
        }
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<()> {
        if let Some(before) = self.find(id)? {
            self.note(id.to_owned(), Some(before), None)?;
        }
        Ok(())
    }

    /// Deletes `root_id` and every descendant record in two SQL statements (one recursive CTE
    /// read + one recursive CTE delete), returning any referenced item ids to check for cleanup.
    pub fn delete_subtree(&mut self, root_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.db.prepare_cached(
            "WITH RECURSIVE tree(id, kind, parent, item, position, text, detail, extra_values, depth) AS (
                 SELECT id, kind, parent, item, position, text, detail, extra_values, 0
                 FROM record WHERE id = ?1
                 UNION ALL
                 SELECT r.id, r.kind, r.parent, r.item, r.position, r.text, r.detail, r.extra_values, tree.depth + 1
                 FROM record r JOIN tree ON r.parent = tree.id
             )
             SELECT id, kind, parent, item, position, text, detail, extra_values
             FROM tree ORDER BY depth DESC, position ASC",
        )?;
        let mut rows = stmt.query([root_id])?;
        let mut removed = Vec::new();
        let mut items = Vec::new();
        let mut seen_items = HashSet::new();
        while let Some(row) = rows.next()? {
            let record = read_record(row)?;
            if let Some(ref item) = record.item
                && seen_items.insert(item.clone())
            {
                items.push(item.clone());
            }
            removed.push(record);
        }
        drop(rows);
        drop(stmt);
        if removed.is_empty() {
            return Ok(items);
        }
        self.db
            .prepare_cached(
                "WITH RECURSIVE tree(id) AS (
                     SELECT ?1
                     UNION ALL
                     SELECT r.id FROM record r JOIN tree ON r.parent = tree.id
                 )
                 DELETE FROM record WHERE id IN (SELECT id FROM tree)",
            )?
            .execute([root_id])?;
        self.changes.reserve(removed.len());
        self.places.reserve(removed.len());
        for record in removed {
            let id = record.id.clone();
            crate::study::delete_record_crc(&self.db, &id)?;
            self.record_change(id, Some(record), None);
        }
        Ok(items)
    }

    fn note(&mut self, id: String, before: Option<Record>, after: Option<Record>) -> Result<()> {
        write(&self.db, &id, after.as_ref())?;
        self.record_change(id, before, after);
        Ok(())
    }

    fn record_change(&mut self, id: String, before: Option<Record>, after: Option<Record>) {
        // If this step already touched the record, keep its first "before".
        match self.places.get(&id) {
            Some(&place) => self.changes[place].after = after,
            None => {
                self.places.insert(id.clone(), self.changes.len());
                self.changes.push(Change { id, before, after });
            }
        }
    }

    fn finish(mut self, label: &str) -> Result<Vec<Change>> {
        self.changes.retain(|change| change.before != change.after);
        if !self.changes.is_empty() {
            // A new action replaces anything that was undone, as in every editor.
            self.db.prepare_cached("DELETE FROM history WHERE undone = 1")?.execute([])?;
            self.db
                .prepare_cached("INSERT INTO history (label, changes) VALUES (?1, ?2)")?
                .execute(params![label, serde_json::to_string(&self.changes)?])?;
        }
        // The typed text is now part of the study, so the safety copy can go.
        self.db.prepare_cached("DELETE FROM info WHERE key = 'draft'")?.execute([])?;
        self.db.commit()?;
        Ok(self.changes)
    }
}

/// Makes the file hold exactly `record`, or nothing for that id.
fn write(db: &Transaction, id: &str, record: Option<&Record>) -> Result<()> {
    match record {
        Some(r) => {
            let values: Cow<'_, str> =
                if r.values.is_empty() { Cow::Borrowed("{}") } else { Cow::Owned(serde_json::to_string(&r.values)?) };
            db.prepare_cached("INSERT OR REPLACE INTO record VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")?
                .execute(params![r.id, r.kind.as_str(), r.parent, r.item, r.position, r.text, r.detail, values])?;
            crate::study::upsert_record_crc(db, r)?;
        }
        None => {
            db.prepare_cached("DELETE FROM record WHERE id = ?1")?.execute([id])?;
            crate::study::delete_record_crc(db, id)?;
        }
    };
    Ok(())
}

impl Study {
    /// Runs `work` as one undoable step. If it fails, the file is left untouched.
    pub(crate) fn step(&mut self, label: &str, work: impl FnOnce(&mut Step) -> Result<()>) -> Result<Patch> {
        self.tidy_if_long();
        let mut step = Step { db: self.db.transaction()?, changes: Vec::new(), places: HashMap::new() };
        work(&mut step)?;
        leftover::mark(&step.db, &self.in_file.borrow())?;
        let changes = step.finish(label)?;
        self.patch(changes)
    }

    pub fn undo(&mut self) -> Result<Patch> {
        self.replay("SELECT step, changes FROM history WHERE undone = 0 ORDER BY step DESC LIMIT 1", true)
    }

    pub fn redo(&mut self) -> Result<Patch> {
        self.replay("SELECT step, changes FROM history WHERE undone = 1 ORDER BY step ASC LIMIT 1", false)
    }

    fn replay(&mut self, pick: &str, undoing: bool) -> Result<Patch> {
        self.tidy_if_long();
        let db = self.db.transaction()?;
        let found: Option<(i64, String)> =
            db.prepare_cached(pick)?.query_row([], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
        let mut changes = Vec::new();
        if let Some((step, saved)) = found {
            changes = serde_json::from_str::<Vec<Change>>(&saved)?;
            if undoing {
                for change in &mut changes {
                    std::mem::swap(&mut change.before, &mut change.after);
                }
            }
            for change in &changes {
                write(&db, &change.id, change.after.as_ref())?;
            }
            db.prepare_cached("UPDATE history SET undone = ?1 WHERE step = ?2")?.execute(params![undoing, step])?;
        }
        leftover::mark(&db, &self.in_file.borrow())?;
        db.commit()?;
        self.patch(changes)
    }

    fn patch(&self, changes: Vec<Change>) -> Result<Patch> {
        Ok(Patch { changes, undo: self.undo_label()?, redo: self.redo_label()? })
    }

    pub(crate) fn undo_label(&self) -> Result<Option<String>> {
        self.label("SELECT label FROM history WHERE undone = 0 ORDER BY step DESC LIMIT 1")
    }

    pub(crate) fn redo_label(&self) -> Result<Option<String>> {
        self.label("SELECT label FROM history WHERE undone = 1 ORDER BY step ASC LIMIT 1")
    }

    fn label(&self, query: &str) -> Result<Option<String>> {
        Ok(self.db.prepare_cached(query)?.query_row([], |row| row.get(0)).optional()?)
    }
}
