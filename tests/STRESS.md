# Stress tests

These try to break Hazwright. They are separate from the normal tests because they are
slow. Lines that start with `RESULT` are the findings. A check reports what it saw, and
only fails when a study is left in a state that should be impossible.

## The study file (`crates/hazwright-core/tests/stress.rs`)

```
cargo test --release -p hazwright-core --test stress -- --ignored --nocapture --test-threads=1
```

| Test                                                    | What it does                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| `large_*`, `one_huge_*`                                 | Builds studies of 2,000 to 50,000 causes and times each kind of change |
| `what_tidying_after_each_save_costs`                    | Times each save and the tidy-up that follows it                        |
| `a_long_meeting_of_5000_entries`                        | 5,000 saves one after another, then undoes and redoes all of them      |
| `random_actions_never_break_the_study`                  | 60,000 random actions, checking the study's rules after each           |
| `killed_300_times_during_every_kind_of_change`          | Kills the program mid-save and checks the file                         |
| `a_backup_restored_after_200_crashes`                   | Crashes it while saving, then puts a backup back under the same name   |
| `damaged_files_are_refused_and_never_crash_the_program` | Cuts, zeroes and flips bits in 1,000 copies                            |
| `a_read_only_study`                                     | Opens a file marked read-only                                          |
| `saving_when_the_disk_is_full`                          | Only runs when a file size limit imitates a full disk (below)          |
| `what_a_saved_copy_carries`                             | Looks for deleted wording inside a saved copy                          |
| `changing_capitals_in_one_place_only`                   | Looks for duplicate library entries                                    |

To imitate a full disk on Linux, build the tests first, then run the test program under a limit:

```
cargo test --release -p hazwright-core --test stress --no-run    # prints the program's path
(trap '' XFSZ; ulimit -f 600; HAZWRIGHT_DISK_LIMIT=1 <that path> saving_when_the_disk_is_full --exact --ignored --nocapture)
```

## The real program (`tests/stress-app.mjs`)

It drives the built program by keyboard, as `tests/app.mjs` does.

```
npm run tauri build -- --no-bundle
node tests/stress-app.mjs                      # every check
node tests/stress-app.mjs target/release/hazwright failedSave   # one check
```

On Linux, put `xvfb-run -a` in front to run it without a screen.

| Check                   | What it does                                                              |
| ----------------------- | ------------------------------------------------------------------------- |
| `undoOfTypedText`       | Edits a cause and undoes it, five times                                   |
| `commandBox`            | Opens Ctrl+K, moves, types and closes, watching for a blank screen        |
| `failedSave`            | Makes one save fail (a database rule stands in for a full disk)           |
| `steadyTypingThenCrash` | Types without pausing, then kills the program                             |
| `fastScribe`            | Types cause and consequence without waiting for the screen                |
| `enterWhileComposing`   | Sends the Enter that only confirms a Japanese or Chinese word (simulated) |
| `largeStudies`          | Times opening, typing and moving around in large studies                  |
| `soak`                  | 150 causes with consequences and safeguards by keyboard                   |

GitHub runs both on Windows with `.github/workflows/stress.yml`.
