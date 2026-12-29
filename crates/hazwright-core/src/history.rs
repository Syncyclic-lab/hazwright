use std::collections::HashMap;

use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::leftover;
use crate::model::Record;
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

    fn find(&self, id: &str) -> Result<Option<Record>> {
        Ok(self.db.prepare_cached("SELECT * FROM record WHERE id = ?1")?.query_row([id], read_record).optional()?)
    }

    /// Finds records by one column, in order. `column` is always a fixed name from our code.
    pub fn list(&self, column: &'static str, value: &str) -> Result<Vec<Record>> {
        let sql = format!("SELECT * FROM record WHERE {column} = ?1 ORDER BY position");
        let mut query = self.db.prepare_cached(&sql)?;
        Ok(query.query_map([value], read_record)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Looks up an item id by matching text without loading or deserializing full records.
    /// Uses SQLite ASCII case-insensitive equality first, then falls back to exact `match_key`
    /// comparison on `(id, text)` only so Unicode folding and extra whitespace still match.
    pub fn find_item_id(&self, kind: &str, cleaned: &str, key: &str) -> Result<Option<String>> {
        if let Some(id) = self
            .db
            .prepare_cached("SELECT id FROM record WHERE kind = ?1 AND text = ?2 COLLATE NOCASE ORDER BY position LIMIT 1")?
            .query_row(params![kind, cleaned], |row| row.get(0))
            .optional()?
        {
            return Ok(Some(id));
        }
        let mut query = self.db.prepare_cached("SELECT id, text FROM record WHERE kind = ?1 ORDER BY position")?;
        let mut rows = query.query([kind])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let text: String = row.get(1)?;
            if crate::model::match_key(&text) == key {
                return Ok(Some(id));
            }
        }
        Ok(None)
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

    fn note(&mut self, id: String, before: Option<Record>, after: Option<Record>) -> Result<()> {
        write(&self.db, &id, after.as_ref())?;
        // If this step already touched the record, keep its first "before".
        match self.places.get(&id) {
            Some(&place) => self.changes[place].after = after,
            None => {
                self.places.insert(id.clone(), self.changes.len());
                self.changes.push(Change { id, before, after });
            }
        }
        Ok(())
    }

    fn finish(mut self, label: &str) -> Result<Vec<Change>> {
        self.changes.retain(|change| change.before != change.after);
        if !self.changes.is_empty() {
            // A new action replaces anything that was undone, as in every editor.
            self.db.execute("DELETE FROM history WHERE undone = 1", [])?;
            self.db.execute(
                "INSERT INTO history (label, changes) VALUES (?1, ?2)",
                params![label, serde_json::to_string(&self.changes)?],
            )?;
        }
        // The typed text is now part of the study, so the safety copy can go.
        self.db.execute("DELETE FROM info WHERE key = 'draft'", [])?;
        self.db.commit()?;
        Ok(self.changes)
    }
}

/// Makes the file hold exactly `record`, or nothing for that id.
fn write(db: &Transaction, id: &str, record: Option<&Record>) -> Result<()> {
    match record {
        Some(r) => {
            let values = serde_json::to_string(&r.values)?;
            db.prepare_cached("INSERT OR REPLACE INTO record VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")?
                .execute(params![r.id, r.kind.as_str(), r.parent, r.item, r.position, r.text, r.detail, values])?
        }
        None => db.prepare_cached("DELETE FROM record WHERE id = ?1")?.execute([id])?,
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
        let found: Option<(i64, String)> = db.query_row(pick, [], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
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
            db.execute("UPDATE history SET undone = ?1 WHERE step = ?2", params![undoing, step])?;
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
        Ok(self.db.query_row(query, [], |row| row.get(0)).optional()?)
    }
}
