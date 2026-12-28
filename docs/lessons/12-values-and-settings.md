# 12. Room for a team's own choices

**Goal.** Let a study hold more than the program's fixed columns: a team's own risk
matrix now, and their own worksheet columns and LOPA rules later.

**Files.** `model.rs`, `study.rs`, `actions.rs` changed. `setup.rs`, `matrix.rs`,
`ui/src/risk.ts` and `tests/matrix.rs` are new.

## Two small additions that carry everything

1. **Values on any entry.** `Record::values` is a list of name and text, such as
   `risk.before.l` = `l3`. A new kind of information no longer needs a new column in
   the file. `Action::SetValues` changes only the names you give it.
2. **Settings are records too.** A record of kind `Setup`, with the id
   `setup:matrix`, holds the matrix as JSON. Because it is a record like any other,
   a change to it is saved at once, can be undone, and is inside the study file
   when you send it to someone. Nothing new had to be written for any of that.

To add settings for another part of the program, follow the three steps at the top
of `setup.rs`.

## Changing the file without losing old studies

The `record` table gained a column, so `FILE_VERSION` went from 1 to 2.
`Study::upgrade` adds the column to an old study the first time it is opened, in one
transaction, so a power cut leaves the old file or the new one and never half of
each. An older Hazwright refuses a version 2 study with "made with a newer version".

## Send edits, not whole documents

The screen never sends a matrix. It sends one change, such as "set this cell to
High" (`MatrixEdit`). Rust applies it to the matrix as it is at that moment, checks
the result with `Matrix::check`, and only then saves. Two quick changes can't
overwrite each other, and a broken matrix can't reach the file.

**Ratings store ids.** A cause remembers "likelihood `l3`", not "Possible". Rename
the level, reorder it or recolour it, and every rating follows.

**Run it.**

```
cargo test -p hazwright-core --test matrix
npm test
```

**You should see** every test pass, including one that builds a version 1 study and
opens it.
