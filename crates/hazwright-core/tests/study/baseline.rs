//! The last study, kept inside the one that revalidates it (`setup:baseline`).

use std::path::Path;

use hazwright_core::{Action, Error, Study};

fn baseline_of(study: &Study) -> String {
    let records = study.load().unwrap().records;
    records.iter().find(|r| r.id == "setup:baseline").unwrap().detail.clone()
}

fn load_last_study(json: &str) -> Action {
    let part = |section: &str, json: &str| Action::SetSection { section: section.into(), json: json.into() };
    Action::Batch {
        label: "load last study".into(),
        actions: vec![
            part("baseline", json),
            part("revalidation", r#"{"meta":{"baselineLabel":"Unit 100 (2021)"},"mocs":[]}"#),
        ],
    }
}

fn packed(rows: usize) -> String {
    let rows: Vec<String> =
        (0..rows).map(|n| format!(r#"["scenario","s{n}",-1,"","Drum FA-300 overfills, case {n}"]"#)).collect();
    format!(r#"{{"label":"Unit 100 (2021)","records":[{}],"version":1}}"#, rows.join(","))
}

#[test]
fn the_last_study_is_there_after_closing_and_reopening() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("revalidation.hazw");
    let mut study = Study::create(&path, "Unit 100").unwrap();
    assert_eq!(baseline_of(&study), "{}");

    let json = packed(3);
    study.apply(load_last_study(&json)).unwrap();
    drop(study);

    let mut study = Study::open(&path).unwrap();
    assert_eq!(baseline_of(&study), json);

    // Loading it is one step, so one Undo takes it away and one Redo brings it back.
    assert_eq!(study.undo().unwrap().redo.as_deref(), Some("load last study"));
    assert_eq!(baseline_of(&study), "{}");
    study.redo().unwrap();
    assert_eq!(baseline_of(&study), json);

    let removed = study.apply(Action::SetSection { section: "baseline".into(), json: "{}".into() }).unwrap();
    assert_eq!(removed.undo.as_deref(), Some("change last study"));
    assert_eq!(baseline_of(&study), "{}");
}

#[test]
fn copies_carry_the_last_study_and_setup_files_do_not() {
    let folder = tempfile::tempdir().unwrap();
    let mut study = Study::create(&folder.path().join("a.hazw"), "Unit 100").unwrap();
    let json = packed(3);
    study.apply(load_last_study(&json)).unwrap();

    let copy = folder.path().join("copy.hazw");
    study.save_copy(&copy).unwrap();
    assert_eq!(baseline_of(&Study::open(&copy).unwrap()), json);

    let locked = folder.path().join("locked.hazw");
    study.encrypt_copy(&locked, "pass phrase").unwrap();
    assert_eq!(baseline_of(&Study::open_with_key(&locked, Some("pass phrase")).unwrap()), json);

    assert!(!study.setup_file().unwrap().contains("FA-300"));
}

/// Typing must not write the last study again: it can be far larger than everything else.
#[test]
fn later_edits_do_not_write_the_last_study_again() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("big.hazw");
    let mut study = Study::create(&path, "Unit 100").unwrap();
    study.apply(load_last_study(&packed(20_000))).unwrap();
    study.tidy().unwrap();
    let side = |path: &Path| std::fs::metadata(path.with_file_name("big.hazw-wal")).map_or(0, |m| m.len());
    assert_eq!(side(&path), 0);

    for n in 0..20 {
        let patch = study
            .apply(Action::AddNode {
                name: format!("Node {n}"),
                intent: String::new(),
                deviations: vec![],
                values: Default::default(),
            })
            .unwrap();
        assert!(patch.changes.iter().all(|change| change.id != "setup:baseline"));
    }
    assert!(side(&path) < 1_000_000, "20 small edits wrote {} bytes", side(&path));
}

#[test]
fn a_study_from_before_this_gets_an_empty_one_and_a_huge_one_is_refused() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("old.hazw");
    drop(Study::create(&path, "Old").unwrap());
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("DELETE FROM record WHERE id = 'setup:baseline'", []).unwrap();
    db.execute("DELETE FROM record_crc WHERE id = 'setup:baseline'", []).unwrap();
    drop(db);

    let mut study = Study::open(&path).unwrap();
    assert_eq!(baseline_of(&study), "{}");

    let pad = |size: usize| format!(r#"{{"pad":"{}"}}"#, "a".repeat(size));
    let set = |json: String| Action::SetSection { section: "baseline".into(), json };
    study.apply(set(pad(5_000_000))).unwrap();
    assert!(matches!(study.apply(set(pad(16_000_000))).unwrap_err(), Error::Rule(_)));
}
