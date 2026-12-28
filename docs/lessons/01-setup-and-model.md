# 1. Set up, and describe a study

**Goal.** A Rust workspace, and the shapes of the data.

**Files.** `Cargo.toml`, `rustfmt.toml`, `crates/hazwright-core/` (`Cargo.toml`, `src/lib.rs`,
`src/model.rs`, `src/error.rs`).

## Why the program is split in two
The *core* crate knows about studies and nothing about screens. It can be tested in
seconds, and the screen can be replaced without risking anyone's data. A *workspace*
lets several crates share one `target` folder.

## One kind of row for everything
A study is a tree: node, deviation, scenario, then links to safeguards and
recommendations. Rather than six tables, each entry is a `Record` with a `kind`.
The table in `model.rs` says what `text` and `detail` mean for each kind. One shape
means saving, deleting and undoing are each written once.

## Ideas worth noticing
- **Permanent ids.** Every record gets a random UUID. Names can repeat freely.
- **Shared wording.** A safeguard is stored once; scenarios hold *links* to it.
  Correct it once and every use follows.
- **`clean` and `match_key`.** "High  level trip " and "high level trip" count as the
  same wording.
- **Errors are sentences.** `Error` messages are shown to the scribe, so each says
  what happened. `From<rusqlite::Error>` turns database codes into those sentences.

**Run it.** `cargo build`

**You should see** `Finished`. Some "never used" warnings are expected until lesson 3.
