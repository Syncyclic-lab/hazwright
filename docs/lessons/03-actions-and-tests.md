# 3. What a person can do, and proof that it works

**Goal.** Every editing action, with tests.

**Files.** `src/actions.rs`, `tests/`, `examples/sample.rs`.

## One list of actions
`Action` is an enum, one variant per thing a person does. The screen sends it as JSON:

```json
{ "do": "addScenario", "deviation": "…", "after": null, "cause": "Pump stops" }
```

`Study::apply` runs one action as one undo step. To add a feature, add a variant, a
label for the Undo button, and a match arm.

## The fiddly parts
- `insert` and `renumber` keep order as 0, 1, 2…, so "insert below" is simple.
- `delete` removes children first, then removes a safeguard only if nothing else
  links to it.
- `edit_item` handles "change everywhere" and "change only here", and merges two
  entries when the new wording already exists.

## The tests are the promises
- `one_hundred_mixed_actions_undo_and_redo_exactly` mixes 100 actions, undoes them
  all, reopens the file, and redoes them all.
- `killing_the_program_loses_nothing_saved` starts a second copy of the test program,
  kills it mid-write 20 times, and checks that every confirmed save is there. This
  proves safety against a crashed *program*. A real power cut can only be tested on
  real hardware.
- `an_edit_in_a_ten_thousand_row_study_takes_under_50_ms` guards speed.

**Run it.** `cargo test -p hazwright-core`

**You should see** every test pass. `cargo run -p hazwright-core --example sample --
sample.hazw` writes a made-up study to try later.
