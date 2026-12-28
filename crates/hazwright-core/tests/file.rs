//! The study file: created, reopened, refused and copied safely.
use std::path::PathBuf;

use hazwright_core::{Action, Error, Kind, Study};
use tempfile::TempDir;

fn place(name: &str) -> (TempDir, PathBuf) {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join(name);
    (folder, path)
}

fn add_node(study: &mut Study, name: &str) {
    study.apply(Action::AddNode { name: name.into(), intent: String::new(), deviations: vec![] }).unwrap();
}

#[test]
fn a_study_survives_closing_and_reopening() {
    let (_folder, path) = place("Öl & Gas prüfung.hazw"); // non-English names must work
    let mut study = Study::create(&path, "Gas plant").unwrap();
    add_node(&mut study, "Suction drum");
    drop(study);

    let opened = Study::open(&path).unwrap().load().unwrap();
    assert_eq!(opened.title, "Gas plant");
    assert_eq!(opened.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Suction drum");
    assert_eq!(opened.undo.as_deref(), Some("add node"));
}

#[test]
fn a_closed_study_is_one_file_that_can_be_sent_on() {
    let (folder, path) = place("send.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    add_node(&mut study, "Suction drum");
    drop(study);
    let names: Vec<_> = std::fs::read_dir(folder.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, ["send.hazw"]);
}

#[test]
fn creating_never_replaces_an_existing_file() {
    let (_folder, path) = place("notes.hazw");
    std::fs::write(&path, "precious").unwrap();
    assert!(matches!(Study::create(&path, "x"), Err(Error::AlreadyExists)));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "precious");
}

#[test]
fn other_files_are_refused_and_left_alone() {
    let (_folder, path) = place("letter.hazw");
    std::fs::write(&path, "Dear team, this is long enough to look like a real file. ".repeat(40)).unwrap();
    let before = std::fs::read(&path).unwrap();
    assert!(matches!(Study::open(&path), Err(Error::NotAStudy)));
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert!(matches!(Study::open(&path.with_file_name("gone.hazw")), Err(Error::NotFound)));
}

#[test]
fn a_file_from_a_newer_version_is_refused() {
    let (_folder, path) = place("new.hazw");
    drop(Study::create(&path, "x").unwrap());
    rusqlite::Connection::open(&path).unwrap().pragma_update(None, "user_version", 99).unwrap();
    assert!(matches!(Study::open(&path), Err(Error::TooNew)));
}

#[test]
fn a_study_can_only_be_open_once() {
    let (_folder, path) = place("shared.hazw");
    let first = Study::create(&path, "x").unwrap();
    assert!(matches!(Study::open(&path), Err(Error::InUse)));
    drop(first);
    assert!(Study::open(&path).is_ok());
}

#[test]
fn half_typed_text_is_kept_until_it_is_entered() {
    let (_folder, path) = place("draft.hazw");
    let study = Study::create(&path, "x").unwrap();
    study.save_draft(Some("LSHH-103 tri")).unwrap();
    drop(study);

    let mut study = Study::open(&path).unwrap();
    assert_eq!(study.load().unwrap().draft.as_deref(), Some("LSHH-103 tri"));
    add_node(&mut study, "anything");
    assert_eq!(study.load().unwrap().draft, None);
}

#[test]
fn a_copy_opens_while_the_original_stays_open() {
    let (_folder, path) = place("original.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    add_node(&mut study, "Suction drum");
    let copy = path.with_file_name("copy.hazw");
    study.save_copy(&copy).unwrap();
    let records = Study::open(&copy).unwrap().load().unwrap().records;
    assert_eq!(records.iter().filter(|r| r.kind != Kind::Setup).count(), 1);
    assert!(matches!(study.save_copy(&copy), Err(Error::AlreadyExists)));
    assert!(matches!(study.save_copy(&path), Err(Error::AlreadyExists)));
}

#[test]
fn a_saved_copy_leaves_out_the_history() {
    let (folder, path) = place("original.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    add_node(&mut study, "Suction drum");
    add_node(&mut study, "Unpublished first thought");
    let unwanted = study.load().unwrap().records.into_iter().find(|r| r.text.starts_with("Unpublished")).unwrap().id;
    study.apply(Action::Delete { id: unwanted }).unwrap();
    study.save_draft(Some("half typed remark")).unwrap();

    let copy = path.with_file_name("copy.hazw");
    study.save_copy(&copy).unwrap();

    // Not merely hidden: the old wording is nowhere in the bytes of the copy.
    let bytes = std::fs::read(&copy).unwrap();
    let holds = |words: &str| bytes.windows(words.len()).any(|w| w == words.as_bytes());
    assert!(holds("Suction drum"));
    assert!(!holds("Unpublished first thought"), "deleted wording is still in the copy");
    assert!(!holds("half typed remark"), "the half-typed text is still in the copy");
    let opened = Study::open(&copy).unwrap().load().unwrap();
    assert_eq!(opened.records, study.load().unwrap().records);
    assert_eq!((opened.title.as_str(), opened.undo, opened.redo, opened.draft), ("x", None, None, None));
    // The original keeps everything, and no working files are left beside it.
    assert_eq!(study.load().unwrap().undo.as_deref(), Some("delete"));
    let mut names: Vec<_> = std::fs::read_dir(folder.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, ["copy.hazw", "original.hazw", "original.hazw-wal"]);
}

#[test]
fn a_second_window_leaves_the_first_ones_side_file_alone() {
    let (folder, path) = place("shared.hazw");
    let mut first = Study::create(&path, "x").unwrap();
    add_node(&mut first, "not yet tidied");
    assert!(matches!(Study::open(&path), Err(Error::InUse)));
    add_node(&mut first, "still saving");
    assert!(
        !std::fs::read_dir(folder.path()).unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains("set-aside"))
    );
    drop(first);
    let records = Study::open(&path).unwrap().load().unwrap().records;
    assert_eq!(records.iter().filter(|record| record.kind != Kind::Setup).count(), 2);
}

#[test]
fn a_damaged_study_is_refused_in_plain_words() {
    let (_folder, path) = place("damaged.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    for number in 0..50 {
        add_node(&mut study, &format!("node {number} with enough words to fill some pages of the file"));
    }
    drop(study);
    let mut bytes = std::fs::read(&path).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle..middle + 4096].fill(0);
    std::fs::write(&path, &bytes).unwrap();
    let Err(error) = Study::open(&path) else { panic!("a damaged study opened") };
    assert!(matches!(error, Error::Damaged), "{error}");
}

#[test]
fn a_read_only_study_says_so() {
    let (_folder, path) = place("locked.hazw");
    drop(Study::create(&path, "x").unwrap());
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions).unwrap();
    let result = Study::open(&path);
    assert!(matches!(result, Err(Error::ReadOnly)), "{:?}", result.err().map(|e| e.to_string()));
}

#[test]
fn a_side_file_left_by_the_version_before_stamps_is_still_recovered() {
    let (folder, path) = place("old.hazw");
    drop(Study::create(&path, "Old title").unwrap());
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("DELETE FROM info WHERE key IN ('stamp', 'tidied')").unwrap();
    drop(db);
    // A save that only reached the side file, as when the older program was killed.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true).unwrap();
    db.execute("UPDATE info SET value = 'New title' WHERE key = 'title'", []).unwrap();
    drop(db);
    assert!(folder.path().join("old.hazw-wal").metadata().unwrap().len() > 0);

    let opened = Study::open(&path).unwrap().load().unwrap();
    assert_eq!(opened.title, "New title");
    assert_eq!(opened.notice, None);
}

/// The program tidies after every save, but nothing should depend on that to stay small.
#[test]
fn the_side_file_stays_small_even_if_nobody_tidies() {
    let (folder, path) = place("busy.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    for number in 0..300 {
        add_node(&mut study, &format!("node {number}"));
    }
    let size = folder.path().join("busy.hazw-wal").metadata().unwrap().len();
    assert!(size < 6_000_000, "the side file grew to {size} bytes");
}
