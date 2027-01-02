//! Optional SQLCipher encryption at rest: encrypted studies hide all plaintext on disk,
//! require a passphrase to open, support edits/undo/redo/reopen and encrypted copies,
//! while unencrypted studies remain 100% backward-compatible.

use std::path::PathBuf;

use hazwright_core::{Action, Error, Kind, Study, is_encrypted};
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
fn encrypted_study_hides_plaintext_on_disk() {
    let (_folder, path) = place("itar.hazw");
    let mut study = Study::create_encrypted(&path, "ITAR-SECRET-VALVE-99 Study", "alpha'beta\"gamma-42!").unwrap();
    add_node(&mut study, "ITAR-SECRET-VALVE-99");
    study.save_draft(Some("ITAR-SECRET-VALVE-99 draft")).unwrap();
    assert!(study.load().unwrap().encrypted);
    drop(study);

    assert!(is_encrypted(&path).unwrap());

    let raw = std::fs::read(&path).unwrap();
    assert!(!raw.windows(15).any(|w| w == b"SQLite format 3"), "encrypted file leaked SQLite header");
    assert!(
        !raw.windows(b"ITAR-SECRET-VALVE-99".len()).any(|w| w == b"ITAR-SECRET-VALVE-99"),
        "encrypted file leaked plaintext record text"
    );

    // Empty passphrase is rejected with Error::Rule.
    let (_folder2, path2) = place("empty-key.hazw");
    assert!(matches!(Study::create_encrypted(&path2, "Test", ""), Err(Error::Rule(_))));
    assert!(!path2.exists());
}

#[test]
fn encrypted_study_requires_passphrase_and_rejects_wrong_key() {
    let (_folder, path) = place("locked.hazw");
    let mut study = Study::create_encrypted(&path, "Locked Plant", "correct horse battery staple").unwrap();
    add_node(&mut study, "Separator V-101");
    drop(study);

    assert!(matches!(Study::open(&path), Err(Error::PassphraseRequired)));
    assert!(matches!(Study::open_with_key(&path, None), Err(Error::PassphraseRequired)));
    assert!(matches!(Study::open_with_key(&path, Some("")), Err(Error::PassphraseRequired)));
    assert!(matches!(Study::open_with_key(&path, Some("wrong passphrase")), Err(Error::WrongPassphrase)));

    let reopened = Study::open_with_key(&path, Some("correct horse battery staple")).unwrap();
    let opened = reopened.load().unwrap();
    assert!(opened.encrypted);
    assert_eq!(opened.title, "Locked Plant");
    assert_eq!(opened.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Separator V-101");
}

#[test]
fn encrypted_study_supports_edits_undo_redo_and_reopen() {
    let (_folder, path) = place("workflow.hazw");
    let key = "s3cr3t'with'quotes";
    let mut study = Study::create_encrypted(&path, "Encrypted HAZOP", key).unwrap();
    add_node(&mut study, "Feed Drum D-201");
    add_node(&mut study, "Compressor K-202");

    // Undo and redo work normally on encrypted studies.
    study.undo().unwrap();
    let after_undo = study.load().unwrap();
    assert_eq!(after_undo.records.iter().filter(|r| r.kind == Kind::Node).count(), 1);
    assert!(after_undo.redo.is_some());

    study.redo().unwrap();
    let after_redo = study.load().unwrap();
    assert_eq!(after_redo.records.iter().filter(|r| r.kind == Kind::Node).count(), 2);

    // save_copy on an encrypted study keeps the copy encrypted with the same key.
    let copy_path = path.with_file_name("encrypted-copy.hazw");
    study.save_copy(&copy_path).unwrap();
    assert!(is_encrypted(&copy_path).unwrap());
    assert!(matches!(Study::open(&copy_path), Err(Error::PassphraseRequired)));
    let copy_opened = Study::open_with_key(&copy_path, Some(key)).unwrap().load().unwrap();
    assert!(copy_opened.encrypted);
    assert_eq!(copy_opened.undo, None);
    assert_eq!(copy_opened.records.iter().filter(|r| r.kind == Kind::Node).count(), 2);

    drop(study);

    // Reopen and verify all edits persisted.
    let reopened = Study::open_with_key(&path, Some(key)).unwrap().load().unwrap();
    assert!(reopened.encrypted);
    assert_eq!(reopened.records.iter().filter(|r| r.kind == Kind::Node).count(), 2);
}

#[test]
fn encrypt_copy_turns_plaintext_study_into_encrypted_study_without_history() {
    let (_folder, path) = place("plain.hazw");
    let mut study = Study::create(&path, "Plain Study").unwrap();
    assert!(!study.load().unwrap().encrypted);
    add_node(&mut study, "Temporary Deleted Node");
    study.undo().unwrap();
    add_node(&mut study, "ITAR-SECRET-VALVE-99");
    study.save_draft(Some("uncommitted draft text")).unwrap();

    let encrypted_path = path.with_file_name("delivered-encrypted.hazw");
    study.encrypt_copy(&encrypted_path, "delivery-key-2026").unwrap();

    // Original stays unencrypted and untouched; copy is encrypted with no plaintext leakage.
    assert!(!is_encrypted(&path).unwrap());
    assert!(is_encrypted(&encrypted_path).unwrap());

    let raw = std::fs::read(&encrypted_path).unwrap();
    assert!(!raw.windows(15).any(|w| w == b"SQLite format 3"));
    assert!(!raw.windows(b"ITAR-SECRET-VALVE-99".len()).any(|w| w == b"ITAR-SECRET-VALVE-99"));
    assert!(!raw.windows(b"Temporary Deleted Node".len()).any(|w| w == b"Temporary Deleted Node"));

    // Encrypted copy opens with the passphrase, has current records, and has no undo history or draft.
    let opened = Study::open_with_key(&encrypted_path, Some("delivery-key-2026")).unwrap().load().unwrap();
    assert!(opened.encrypted);
    assert_eq!(opened.title, "Plain Study");
    assert_eq!(opened.undo, None);
    assert_eq!(opened.redo, None);
    assert_eq!(opened.draft, None);
    let nodes: Vec<_> = opened.records.iter().filter(|r| r.kind == Kind::Node).collect();
    assert_eq!(nodes.len(), 1);
    assert_eq!(nodes[0].text, "ITAR-SECRET-VALVE-99");
}

#[test]
fn unencrypted_study_remains_fully_compatible() {
    let (_folder, path) = place("standard.hazw");
    let mut study = Study::create(&path, "Standard HAZOP").unwrap();
    add_node(&mut study, "Pump P-101");
    drop(study);

    assert!(!is_encrypted(&path).unwrap());
    let raw = std::fs::read(&path).unwrap();
    assert!(raw.starts_with(b"SQLite format 3\0"));

    let opened_via_open = Study::open(&path).unwrap().load().unwrap();
    assert!(!opened_via_open.encrypted);
    assert_eq!(opened_via_open.title, "Standard HAZOP");

    let opened_via_key = Study::open_with_key(&path, None).unwrap().load().unwrap();
    assert!(!opened_via_key.encrypted);
    assert_eq!(opened_via_key.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Pump P-101");
}

#[test]
fn encrypted_backup_restore_sets_aside_stale_wal_and_opens_cleanly() {
    let (folder, path) = place("encrypted-backup.hazw");
    let key = "backup'secret-key-2026";
    let mut study = Study::create_encrypted(&path, "Encrypted Plant", key).unwrap();
    add_node(&mut study, "Node A (in backup)");
    study.tidy().unwrap();

    // Take a backup copy of the tidied encrypted study file.
    let backup = folder.path().join("backup.hazw");
    std::fs::copy(&path, &backup).unwrap();

    // Advance the study and checkpoint (`tidy`) so its on-disk stamp diverges from `backup.hazw`.
    add_node(&mut study, "Node B (checkpointed after backup)");
    study.tidy().unwrap();

    // Make another save that stays in the `-wal` side file (no tidy), then snapshot the `-wal`
    // to simulate a crash before checkpointing.
    add_node(&mut study, "Node C (only in crashed wal)");
    let wal = folder.path().join("encrypted-backup.hazw-wal");
    assert!(std::fs::metadata(&wal).unwrap().len() > 0);
    let crashed_wal = folder.path().join("crashed.wal");
    std::fs::copy(&wal, &crashed_wal).unwrap();
    drop(study);

    // Restore the older backup over the study while the stale `-wal` from the crash is beside it.
    std::fs::copy(&backup, &path).unwrap();
    std::fs::copy(&crashed_wal, &wal).unwrap();

    // Wrong passphrase must fail without destroying or setting aside the `-wal`.
    assert!(matches!(Study::open_with_key(&path, Some("wrong-passphrase")), Err(Error::WrongPassphrase)));
    assert!(wal.exists(), "wrong passphrase must not move the -wal file");

    // Opening with the right passphrase detects the mismatched encrypted `-wal`, sets it aside,
    // and opens the restored backup cleanly without corruption.
    let reopened = Study::open_with_key(&path, Some(key)).unwrap();
    let opened = reopened.load().unwrap();
    assert!(opened.encrypted);
    assert!(
        opened.notice.as_deref().is_some_and(|n| n.contains("set-aside")),
        "expected set-aside notice: {:?}",
        opened.notice
    );
    let nodes: Vec<_> = opened.records.iter().filter(|r| r.kind == Kind::Node).map(|r| r.text.as_str()).collect();
    assert_eq!(nodes, ["Node A (in backup)"]);
    let set_aside_count = std::fs::read_dir(folder.path())
        .unwrap()
        .filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().contains("set-aside"))
        .count();
    assert_eq!(set_aside_count, 1);
}

#[test]
fn encrypted_crc_damaged_study_recovers_into_valid_encrypted_copy() {
    let (_folder, path) = place("enc-damaged.hazw");
    let key = "recover-enc-key-2026";
    let mut study = Study::create_encrypted(&path, "Encrypted Plant", key).unwrap();
    add_node(&mut study, "Reactor R-500");
    let pdf = b"%PDF-1.7 secret drawing".to_vec();
    study.save_pid_asset("pid-enc", "Secret.pdf", &pdf).unwrap();
    drop(study);

    // Tamper with record text inside the encrypted DB without updating record_crc.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(&format!("PRAGMA key = '{key}';")).unwrap();
    db.execute("UPDATE record SET text = 'Reactor R-500 (v2 edit)' WHERE kind = 'node'", []).unwrap();
    drop(db);

    let damaged_bytes = std::fs::read(&path).unwrap();
    assert!(matches!(Study::open_with_key(&path, Some(key)), Err(Error::Damaged)));

    let target = path.with_file_name("enc-recovered.hazw");
    assert!(matches!(Study::recover_damaged_copy(&path, &target, None), Err(Error::PassphraseRequired)));
    assert!(matches!(Study::recover_damaged_copy(&path, &target, Some("wrong")), Err(Error::WrongPassphrase)));
    assert!(!target.exists());

    Study::recover_damaged_copy(&path, &target, Some(key)).unwrap();

    // Original encrypted file is untouched; recovered copy stays encrypted and opens cleanly.
    assert_eq!(std::fs::read(&path).unwrap(), damaged_bytes);
    assert!(is_encrypted(&target).unwrap());
    let recovered = Study::open_with_key(&target, Some(key)).unwrap();
    let opened = recovered.load().unwrap();
    assert!(opened.encrypted);
    assert_eq!(opened.title, "Encrypted Plant");
    assert_eq!(opened.records.iter().find(|r| r.kind == Kind::Node).unwrap().text, "Reactor R-500 (v2 edit)");
    assert_eq!(recovered.load_pid_asset("pid-enc").unwrap(), Some(("Secret.pdf".into(), pdf)));
}
