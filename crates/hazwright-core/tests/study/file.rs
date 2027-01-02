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
    study
        .apply(Action::AddNode {
            name: name.into(),
            intent: String::new(),
            deviations: vec![],
            values: Default::default(),
        })
        .unwrap();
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
    // C7: exporting over an existing separate copy replaces it atomically, while refusing self.path.
    add_node(&mut study, "Discharge drum");
    study.save_copy(&copy).unwrap();
    let updated_records = Study::open(&copy).unwrap().load().unwrap().records;
    assert_eq!(updated_records.iter().filter(|r| r.kind != Kind::Setup).count(), 2);
    assert!(matches!(study.save_copy(&path), Err(Error::AlreadyExists)));
    let canonical_alias = path.parent().unwrap().join(".").join("original.hazw");
    assert!(matches!(study.save_copy(&canonical_alias), Err(Error::AlreadyExists)));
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

#[test]
fn pid_assets_live_outside_undo_history_and_copy_on_export() {
    let (_folder, path) = place("pid.hazw");
    let mut study = Study::create(&path, "P&ID Study").unwrap();
    let pdf_a = b"%PDF-1.7 fake drawing A content".to_vec();
    let pdf_b = b"%PDF-1.7 fake drawing B content".to_vec();

    assert!(matches!(study.save_pid_asset("  ", "empty.pdf", &pdf_a), Err(Error::Rule(_))));
    study.save_pid_asset("pid-1", "P&ID-101.pdf", &pdf_a).unwrap();
    study.save_pid_asset("pid-2", "P&ID-102.pdf", &pdf_b).unwrap();

    assert_eq!(study.load_pid_asset("pid-1").unwrap(), Some(("P&ID-101.pdf".into(), pdf_a.clone())));
    assert_eq!(study.load_pid_asset("missing").unwrap(), None);
    assert_eq!(
        study.list_pid_assets().unwrap(),
        vec![("pid-1".into(), "P&ID-101.pdf".into()), ("pid-2".into(), "P&ID-102.pdf".into())]
    );

    // Reference both assets in setup:pid so save_copy / encrypt_copy retain them.
    let pid_json = r#"{"version":1,"documents":[{"id":"d1","name":"P&ID-101.pdf","assetId":"pid-1","pageCount":1},{"id":"d2","name":"P&ID-102.pdf","assetId":"pid-2","pageCount":1}],"markups":[],"bookmarks":[],"quickLinks":[],"pins":[],"defaultPinMode":"cause","layers":{"nodes":true,"flow":true,"tags":true,"notes":true}}"#;
    study.apply(Action::SetSection { section: "pid".into(), json: pid_json.into() }).unwrap();

    // Undo/redo must not affect pid_asset or store PDF blobs in history.
    add_node(&mut study, "Reactor R-101");
    study.undo().unwrap();
    assert_eq!(study.load_pid_asset("pid-1").unwrap(), Some(("P&ID-101.pdf".into(), pdf_a.clone())));
    study.redo().unwrap();

    // save_copy and encrypt_copy both carry referenced pid_asset rows into the exported study.
    let copy = path.with_file_name("exported.hazw");
    study.save_copy(&copy).unwrap();
    let copy_study = Study::open(&copy).unwrap();
    assert_eq!(copy_study.load_pid_asset("pid-1").unwrap(), Some(("P&ID-101.pdf".into(), pdf_a.clone())));
    assert_eq!(copy_study.list_pid_assets().unwrap().len(), 2);

    let enc_copy = path.with_file_name("exported-enc.hazw");
    study.encrypt_copy(&enc_copy, "pid-export-key").unwrap();
    let enc_study = Study::open_with_key(&enc_copy, Some("pid-export-key")).unwrap();
    assert_eq!(enc_study.load_pid_asset("pid-2").unwrap(), Some(("P&ID-102.pdf".into(), pdf_b)));

    study.delete_pid_asset("pid-1").unwrap();
    assert_eq!(study.load_pid_asset("pid-1").unwrap(), None);
    assert_eq!(study.list_pid_assets().unwrap(), vec![("pid-2".into(), "P&ID-102.pdf".into())]);
}

#[test]
fn orphaned_pid_assets_stay_in_live_study_for_undo_but_are_pruned_on_export() {
    let (_folder, path) = place("pid-prune.hazw");
    let mut study = Study::create(&path, "P&ID Prune Study").unwrap();
    let kept_pdf = b"%PDF-1.7 KEPT-DRAWING-UNIQUE-MARKER".to_vec();
    let removed_pdf = b"%PDF-1.7 CONFIDENTIAL-REMOVED-DRAWING-MARKER".to_vec();

    study.save_pid_asset("pid-keep", "Kept.pdf", &kept_pdf).unwrap();
    study.save_pid_asset("pid-removed", "Removed.pdf", &removed_pdf).unwrap();

    let both_docs = r#"{"version":1,"documents":[{"id":"d1","name":"Kept.pdf","assetId":"pid-keep","pageCount":1},{"id":"d2","name":"Removed.pdf","assetId":"pid-removed","pageCount":1}],"markups":[],"bookmarks":[],"quickLinks":[],"pins":[],"defaultPinMode":"cause","layers":{"nodes":true,"flow":true,"tags":true,"notes":true}}"#;
    study.apply(Action::SetSection { section: "pid".into(), json: both_docs.into() }).unwrap();

    // Remove the second drawing from setup:pid without deleting the pid_asset row (so Undo works).
    let only_kept = r#"{"version":1,"documents":[{"id":"d1","name":"Kept.pdf","assetId":"pid-keep","pageCount":1}],"markups":[],"bookmarks":[],"quickLinks":[],"pins":[],"defaultPinMode":"cause","layers":{"nodes":true,"flow":true,"tags":true,"notes":true}}"#;
    study.apply(Action::SetSection { section: "pid".into(), json: only_kept.into() }).unwrap();

    // Live study still holds the orphaned asset for Undo.
    assert_eq!(study.load_pid_asset("pid-removed").unwrap(), Some(("Removed.pdf".into(), removed_pdf.clone())));

    // Exported copy (plain and encrypted) must include ONLY referenced assets and scrub removed bytes.
    let copy = path.with_file_name("exported-pruned.hazw");
    study.save_copy(&copy).unwrap();
    let raw_copy = std::fs::read(&copy).unwrap();
    assert!(
        !raw_copy
            .windows(b"CONFIDENTIAL-REMOVED-DRAWING-MARKER".len())
            .any(|w| w == b"CONFIDENTIAL-REMOVED-DRAWING-MARKER"),
        "removed PDF bytes leaked into exported copy"
    );
    let copy_study = Study::open(&copy).unwrap();
    assert_eq!(copy_study.list_pid_assets().unwrap(), vec![("pid-keep".into(), "Kept.pdf".into())]);
    assert_eq!(copy_study.load_pid_asset("pid-removed").unwrap(), None);

    let enc_copy = path.with_file_name("exported-pruned-enc.hazw");
    study.encrypt_copy(&enc_copy, "prune-secret-key").unwrap();
    let enc_study = Study::open_with_key(&enc_copy, Some("prune-secret-key")).unwrap();
    assert_eq!(enc_study.list_pid_assets().unwrap(), vec![("pid-keep".into(), "Kept.pdf".into())]);
    assert_eq!(enc_study.load_pid_asset("pid-removed").unwrap(), None);
}

#[test]
fn open_readonly_preserves_exact_bytes_and_opens_read_only_files() {
    let (folder, path) = place("baseline.hazw");
    let mut study = Study::create(&path, "Signed Baseline").unwrap();
    add_node(&mut study, "Baseline Node V-101");
    drop(study);

    let before_bytes = std::fs::read(&path).unwrap();
    let records = Study::open_readonly(&path, None).unwrap();
    assert_eq!(records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Baseline Node V-101");
    assert_eq!(std::fs::read(&path).unwrap(), before_bytes, "open_readonly must never alter file bytes");

    // Mark file read-only (chmod 444): Study::open refuses, Study::open_readonly succeeds.
    let mut perms = std::fs::metadata(&path).unwrap().permissions();
    perms.set_readonly(true);
    std::fs::set_permissions(&path, perms).unwrap();

    assert!(matches!(Study::open(&path), Err(Error::ReadOnly)));
    let ro_records = Study::open_readonly(&path, None).unwrap();
    assert_eq!(ro_records, records);
    assert_eq!(std::fs::read(&path).unwrap(), before_bytes);

    // Encrypted baseline also opens read-only without changing bytes.
    let enc_path = folder.path().join("baseline-enc.hazw");
    let mut enc = Study::create_encrypted(&enc_path, "Encrypted Baseline", "base-key").unwrap();
    add_node(&mut enc, "Secret Vessel V-202");
    drop(enc);
    let enc_before = std::fs::read(&enc_path).unwrap();
    assert!(matches!(Study::open_readonly(&enc_path, None), Err(Error::PassphraseRequired)));
    assert!(matches!(Study::open_readonly(&enc_path, Some("wrong")), Err(Error::WrongPassphrase)));
    let enc_records = Study::open_readonly(&enc_path, Some("base-key")).unwrap();
    assert_eq!(enc_records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Secret Vessel V-202");
    assert_eq!(std::fs::read(&enc_path).unwrap(), enc_before);
}

#[test]
fn corrupted_record_text_is_rejected_as_damaged_on_open() {
    let (_folder, path) = place("tampered.hazw");
    let mut study = Study::create(&path, "Integrity Study").unwrap();
    add_node(&mut study, "Original Vessel V-101");
    drop(study);

    // Tamper with the record text directly in SQLite without updating record_crc.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE record SET text = 'Tampered Vessel V-999' WHERE kind = 'node'", []).unwrap();
    drop(db);

    assert!(matches!(Study::open(&path), Err(Error::Damaged)));
    assert!(matches!(Study::open_readonly(&path, None), Err(Error::Damaged)));

    // Backward compatibility: a legacy file with empty record_crc opens cleanly and backfills CRCs.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("DELETE FROM record_crc", []).unwrap();
    drop(db);

    let legacy = Study::open(&path).unwrap();
    assert_eq!(
        legacy.load().unwrap().records.iter().find(|r| r.kind == Kind::Node).unwrap().text,
        "Tampered Vessel V-999"
    );
    drop(legacy);

    // Once backfilled, deleting a row from record_crc or record is rejected as damaged.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("DELETE FROM record_crc WHERE id IN (SELECT id FROM record WHERE kind = 'node')", []).unwrap();
    drop(db);
    assert!(matches!(Study::open(&path), Err(Error::Damaged)));
}

#[test]
fn v2_study_upgrades_to_v4_with_crcs_and_v5_is_rejected() {
    let (_folder, path) = place("legacy-v2.hazw");
    let mut study = Study::create(&path, "V2 Upgrade Study").unwrap();
    add_node(&mut study, "Legacy Vessel V-100");
    drop(study);

    // Simulate a legacy v2 file without record_crc rows.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("DELETE FROM record_crc; PRAGMA user_version = 2;").unwrap();
    drop(db);

    // Opening upgrades cleanly to v4 and backfills per-record CRCs.
    let upgraded = Study::open(&path).unwrap();
    assert_eq!(
        upgraded.load().unwrap().records.iter().find(|r| r.kind == Kind::Node).unwrap().text,
        "Legacy Vessel V-100"
    );
    drop(upgraded);

    let db = rusqlite::Connection::open(&path).unwrap();
    let version: i32 = db.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
    let crc_count: i64 = db.query_row("SELECT count(*) FROM record_crc", [], |row| row.get(0)).unwrap();
    let rec_count: i64 = db.query_row("SELECT count(*) FROM record", [], |row| row.get(0)).unwrap();
    assert_eq!(version, 4);
    assert_eq!(crc_count, rec_count);

    // A future v5 file is rejected cleanly as TooNew.
    db.pragma_update(None, "user_version", 5).unwrap();
    drop(db);
    assert!(matches!(Study::open(&path), Err(Error::TooNew)));
    assert!(matches!(Study::open_readonly(&path, None), Err(Error::TooNew)));
}

#[test]
fn recover_damaged_copy_salvages_crc_damaged_study_without_touching_original() {
    let (_folder, path) = place("damaged-crc.hazw");
    let mut study = Study::create(&path, "Recoverable Plant").unwrap();
    add_node(&mut study, "Compressor K-301");
    let pdf = b"%PDF-1.7 embedded drawing".to_vec();
    study.save_pid_asset("pid-1", "P&ID-301.pdf", &pdf).unwrap();
    drop(study);

    // Simulate an older v2 build modifying a row without updating record_crc.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE record SET text = 'Compressor K-301 (edited in v2)' WHERE kind = 'node'", []).unwrap();
    drop(db);

    let damaged_bytes = std::fs::read(&path).unwrap();
    assert!(matches!(Study::open(&path), Err(Error::Damaged)));

    // Refuses overwriting the source file itself.
    assert!(matches!(Study::recover_damaged_copy(&path, &path, None), Err(Error::AlreadyExists)));

    // Recover into a brand-new v3 copy.
    let recovered_path = path.with_file_name("recovered.hazw");
    Study::recover_damaged_copy(&path, &recovered_path, None).unwrap();

    // Original file bytes are completely untouched.
    assert_eq!(std::fs::read(&path).unwrap(), damaged_bytes);

    // Recovered copy opens cleanly as v3 with valid CRCs, intact records, and intact pid_assets.
    let recovered = Study::open(&recovered_path).unwrap();
    let opened = recovered.load().unwrap();
    assert_eq!(opened.title, "Recoverable Plant");
    assert_eq!(opened.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Compressor K-301 (edited in v2)");
    assert_eq!(recovered.load_pid_asset("pid-1").unwrap(), Some(("P&ID-301.pdf".into(), pdf)));
}

#[test]
fn clear_history_removes_undo_redo_without_touching_records_or_crcs() {
    let (_folder, path) = place("fresh-study.hazw");
    let mut study = Study::create(&path, "Fresh Plant").unwrap();
    add_node(&mut study, "Node 1");
    add_node(&mut study, "Node 2");
    study.undo().unwrap();
    let before = study.load().unwrap();
    assert_eq!(before.undo.as_deref(), Some("add node"));
    assert_eq!(before.redo.as_deref(), Some("add node"));

    study.clear_history().unwrap();
    let after = study.load().unwrap();
    assert_eq!(after.undo, None);
    assert_eq!(after.redo, None);
    assert_eq!(after.records.iter().filter(|r| r.kind == Kind::Node).count(), 1);
    assert_eq!(after.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Node 1");
    drop(study);

    // Reopening verifies per-record CRCs and persists empty undo/redo history.
    let mut reopened = Study::open(&path).unwrap();
    let loaded = reopened.load().unwrap();
    assert_eq!(loaded.undo, None);
    assert_eq!(loaded.redo, None);
    assert_eq!(loaded.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Node 1");

    // Subsequent edits still record undo history normally.
    add_node(&mut reopened, "Node 2");
    assert_eq!(reopened.load().unwrap().undo.as_deref(), Some("add node"));
}
