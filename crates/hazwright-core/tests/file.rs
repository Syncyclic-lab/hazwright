//! The study file: created, reopened, refused and copied safely.
use std::path::PathBuf;

use hazwright_core::{Action, Error, Study};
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
    assert_eq!(opened.records[0].text, "Suction drum");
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
    assert_eq!(Study::open(&copy).unwrap().load().unwrap().records.len(), 1);
    assert!(matches!(study.save_copy(&copy), Err(Error::AlreadyExists)));
    assert!(matches!(study.save_copy(&path), Err(Error::AlreadyExists)));
}
