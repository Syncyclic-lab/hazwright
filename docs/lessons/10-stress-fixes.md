# Lesson 10: try to break it, then fix what broke

The stress tests (`tests/STRESS.md`) found four ways to lose or leak words. Each fix
has a test that failed before the fix.

## 1. A save that fails must not eat the words

The box was emptied, and the safety copy deleted, before the save was attempted.

- `ui/src/Cell.tsx` no longer deletes the safety copy. The study file already deletes it
  in the same step that saves the words (`Step::finish`), so it now goes only on success.
- `ui/src/App.tsx` catches a failed save and lists the words as **Not saved** until
  they are saved or discarded. A later good save does not clear the list.

## 2. A backup must not be mixed with a crash's leftovers

While a study is open, saves go to a side file, `plant.hazw-wal`. After a crash that file
stays behind. SQLite matches it to the study **by name only**, so a backup copied to
`plant.hazw` received the old saves and was ruined.

`Study::tidy` (`crates/hazwright-core/src/study.rs`) moves the saves into the study and
empties the side file. The desktop shell calls it after every save, once the screen
already has its answer, so typing does not wait for it. A crash in the split second of a
save can still leave a full side file. Delete it before restoring a backup if you are
unsure.

## 3. The safety copy must not wait for a pause

It was written 250 ms after the last key, and every key restarted the clock. Someone
typing steadily was never saved. `latestEvery` in `ui/src/saving.ts` starts the clock at
the first key and lets later keys change only *what* is written. Compare the two:

```
restart the clock on each key:  key key key key key ...           nothing written
start it once:                  key key key | write | key key | write
```

## 4. A copy for a customer must not carry the history

**Save a copy** used to copy the whole file, undo history included. It now writes the
copy under a working name, empties its history, rewrites it with `VACUUM` so the old
words are not left in unused space, and only then gives it its real name.

## Check it

```
npm test                      # the screen logic, including saving.test.ts
cargo test --workspace        # the study file, including the copy and the backup
npm run test:app              # the real program, on Linux (lesson 7)
```
