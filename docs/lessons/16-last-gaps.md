# Lesson 16: close the last gaps

Lesson 10 fixed the four worst findings. This one fixes what was left.

## 1. A long deviation took minutes to open

Each text box measured itself (`scrollHeight`) to grow with its words. Every measurement
makes the browser lay the page out again, so 500 boxes meant 500 layouts of an ever
longer page. One line of CSS does the same job without any script:

```css
field-sizing: content;
```

`ui/src/fit.ts` keeps the old way only for browsers that lack it.

## 2. A backup put back after a crash, part two

Lesson 10 empties the `-wal` side file after each save. A crash *during* a save still
leaves it full, and SQLite would pour it into any file of the same name. So we need to
tell whether a side file belongs to its study (`crates/hazwright-core/src/leftover.rs`):

- every write stores a new random `stamp` in the study;
- it also stores `tidied`, the stamps the study file itself may be holding.

On opening, read the stamp from the study file alone (SQLite calls this `immutable`), then
from the study and side file together, changing neither. If the file's stamp is neither
the newest one nor in `tidied`, the file has been swapped, and the side file is renamed.
It is never deleted.

This relies on knowing when the study file changes, so SQLite's own habit of emptying the
side file is turned off (`wal_autocheckpoint = 0`). Only `tidy` does it.

One case cannot be told apart, and does no harm: a backup that is byte for byte what the
file held just before the crash. It gets the last saves back, undamaged.

## 3. Smaller things

- **Damage is reported when a study opens** (`PRAGMA quick_check`), not halfway through a
  meeting. It cannot see a changed letter inside a sentence, so keep backups.
- **Messages say what to do** (`error.rs`): full disk, read-only and damaged files.
- **Changing only capitals** corrects the one library entry. It used to make a second one.
- **Deleting a big node** took time with the square of its size: each change searched the
  list of changes. A `HashMap` finds it at once.
- **Japanese and Chinese input**: the Enter that picks a word no longer also saves the box
  (`event.nativeEvent.isComposing`).

## Check it

```
cargo test --workspace   # leftover side files, messages, capitals, the big delete
npm test                 # the screen logic
npm run test:app         # the real program, on Linux (lesson 7)
```
