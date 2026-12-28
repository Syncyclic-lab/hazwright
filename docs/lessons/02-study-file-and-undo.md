# 2. Save every change at once, and undo it

**Goal.** One file per study that survives a crash, with unlimited undo.

**Files.** `src/study.rs`, `src/history.rs`.

## Why SQLite
The study is a SQLite database. It either finishes a change completely or not at all,
even if the power fails, and it is built into the program (`bundled`).

Three settings in `Study::connect` matter:
- `synchronous = FULL`: wait until the disk confirms each save.
- `journal_mode = WAL` (write-ahead log): a save is appended to a `-wal` side file and
  needs one wait for the disk. SQLite's default needs several, and on Windows that
  missed our 50 ms target. Closing the study removes the side file. It is set only after
  the file is confirmed to be ours.
- `locking_mode = EXCLUSIVE`: two windows cannot write the same study. `open` takes
  the lock immediately so the second window is told at once.
- `application_id` and `user_version` mark our files and their format version, so we
  refuse other files and newer versions without touching them.

`create` uses `File::create_new`, which fails if the file exists. That one line is why
"New study" can never wipe an old one.

## Undo is just the record before and after
`Step` wraps a database transaction. Every `put` or `remove` notes a `Change`:
the record as it was, and as it is now. `finish` saves that list in the `history`
table in the same transaction as the change itself, so they can never disagree.

Undo reads the newest step, swaps `before` and `after`, and writes the result. Redo
writes it the other way round. Because history is in the file, undo still works after
closing the program. A new action throws away anything undone, as editors do.

`Patch` returns only what changed, so the screen stays quick in a large study.

## Half-typed text
`save_draft` stores what is being typed. It is removed as soon as it becomes a real
change. `save_copy` uses SQLite's `VACUUM INTO` to write a complete second file.

**Run it.** `cargo build`
