//! Focused regression tests for Wave 2 core changes: Batch, edit_item merge,
//! report magic bytes & cross-slot protection, leftover empty stamp, Study::create cleanup,
//! matrix RemoveName cleanup, and hazop/lopa setup validation.

use std::collections::BTreeMap;

use hazwright_core::{
    Action, Error, HazopEdit, HazopSetup, Kind, LibraryRow, List, LopaEdit, LopaSetup, MatrixEdit, Named, NodeType,
    Picture, ReportEdit, ReportSetup, Slot, Study, Values,
};

fn new_study() -> (tempfile::TempDir, Study) {
    let folder = tempfile::tempdir().unwrap();
    let study = Study::create(&folder.path().join("wave2.hazw"), "Wave 2").unwrap();
    (folder, study)
}

fn setup_node_with_causes(study: &mut Study, causes: &[&str]) -> Vec<String> {
    study
        .apply(Action::AddNode {
            name: "V-101".into(),
            intent: String::new(),
            deviations: vec!["High level".into()],
            values: Default::default(),
        })
        .unwrap();
    let dev = study.load().unwrap().records.into_iter().find(|r| r.kind == Kind::Deviation).unwrap().id;
    let mut ids = Vec::new();
    for cause in causes {
        let patch = study
            .apply(Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation: dev.clone(),
                after: None,
                cause: (*cause).into(),
                consequence: None,
                values: Default::default(),
                items: Vec::new(),
                cause_values: Default::default(),
                more: Vec::new(),
            })
            .unwrap();
        ids.push(patch.changes[0].after.clone().unwrap().id);
    }
    ids
}

#[test]
fn batch_executes_atomically_as_one_undo_step() {
    let (_folder, mut study) = new_study();
    let causes = setup_node_with_causes(&mut study, &["A", "B"]);
    let patch = study
        .apply(Action::Batch {
            label: "  replace   all  ".into(),
            actions: vec![
                Action::SetText { id: causes[0].clone(), field: hazwright_core::Field::Text, value: "A2".into() },
                Action::SetText { id: causes[1].clone(), field: hazwright_core::Field::Text, value: "B2".into() },
            ],
        })
        .unwrap();
    assert_eq!(patch.undo.as_deref(), Some("replace all"));

    let texts = |s: &Study| -> Vec<String> {
        let mut list: Vec<_> = s.load().unwrap().records.into_iter().filter(|r| r.kind == Kind::Cause).collect();
        list.sort_by_key(|r| r.position);
        list.into_iter().map(|r| r.text).collect()
    };
    assert_eq!(texts(&study), ["A2", "B2"]);

    study.undo().unwrap();
    assert_eq!(texts(&study), ["A", "B"]);
    study.redo().unwrap();
    assert_eq!(texts(&study), ["A2", "B2"]);

    // Failing inner action rolls back all earlier actions in the same batch.
    let err = study.apply(Action::Batch {
        label: "broken".into(),
        actions: vec![
            Action::SetText {
                id: causes[0].clone(),
                field: hazwright_core::Field::Text,
                value: "Should rollback".into(),
            },
            Action::Delete { id: "does-not-exist".into() },
        ],
    });
    assert!(matches!(err, Err(Error::MissingRecord)));
    assert_eq!(texts(&study), ["A2", "B2"]);
}

#[test]
fn batch_rejects_nesting_oversized_lists_and_truncates_label() {
    let (_folder, mut study) = new_study();
    let nested = Action::Batch {
        label: "outer".into(),
        actions: vec![Action::Batch { label: "inner".into(), actions: vec![] }],
    };
    assert!(matches!(study.apply(nested), Err(Error::Rule(_))));

    let huge = Action::Batch {
        label: "huge".into(),
        actions: (0..2001).map(|_| Action::Delete { id: "missing".into() }).collect(),
    };
    assert!(matches!(study.apply(huge), Err(Error::Rule(_))));

    let causes = setup_node_with_causes(&mut study, &["A"]);
    let long_label = "x".repeat(150);
    let patch = study
        .apply(Action::Batch {
            label: long_label,
            actions: vec![Action::SetText {
                id: causes[0].clone(),
                field: hazwright_core::Field::Text,
                value: "Updated".into(),
            }],
        })
        .unwrap();
    assert_eq!(patch.undo.unwrap().chars().count(), 80);
}

#[test]
fn edit_item_merge_copies_non_conflicting_values_only_when_old_is_dropped() {
    let (_folder, mut study) = new_study();
    let causes = setup_node_with_causes(&mut study, &["A", "B"]);
    study
        .apply(Action::AddItem {
            scenario: causes[0].clone(),
            kind: Kind::Safeguard,
            text: "Old guard".into(),
            values: Default::default(),
        })
        .unwrap();
    study
        .apply(Action::AddItem {
            scenario: causes[1].clone(),
            kind: Kind::Safeguard,
            text: "Old guard".into(),
            values: Default::default(),
        })
        .unwrap();
    study
        .apply(Action::AddItem {
            scenario: causes[1].clone(),
            kind: Kind::Safeguard,
            text: "New guard".into(),
            values: Default::default(),
        })
        .unwrap();

    let records = study.load().unwrap().records;
    let old_item = records.iter().find(|r| r.text == "Old guard").unwrap().id.clone();
    let new_item = records.iter().find(|r| r.text == "New guard").unwrap().id.clone();
    let link_a =
        records.iter().find(|r| r.kind == Kind::Link && r.parent.as_deref() == Some(&causes[0])).unwrap().id.clone();

    study
        .apply(Action::SetValues {
            id: old_item.clone(),
            values: Values::from([("owner".into(), "Pat".into()), ("note".into(), "from old".into())]),
        })
        .unwrap();
    study
        .apply(Action::SetValues { id: new_item.clone(), values: Values::from([("owner".into(), "Keep".into())]) })
        .unwrap();

    // Single-link reword leaves `old_item` alive on cause B, so target must NOT absorb its metadata.
    study.apply(Action::EditItem { link: link_a.clone(), text: "New guard".into(), everywhere: false }).unwrap();
    let after_partial = study.load().unwrap().records;
    let target_partial = after_partial.iter().find(|r| r.id == new_item).unwrap();
    assert_eq!(target_partial.values.get("owner").map(String::as_str), Some("Keep"));
    assert!(!target_partial.values.contains_key("note"));

    // Everywhere reword from cause B drops `old_item`, merging non-conflicting `note` into `new_item`.
    let link_b_old = after_partial
        .iter()
        .find(|r| {
            r.kind == Kind::Link && r.parent.as_deref() == Some(&causes[1]) && r.item.as_deref() == Some(&old_item)
        })
        .unwrap()
        .id
        .clone();
    study.apply(Action::EditItem { link: link_b_old, text: "New guard".into(), everywhere: true }).unwrap();
    let after_merge = study.load().unwrap().records;
    assert!(!after_merge.iter().any(|r| r.id == old_item));
    let target_merged = after_merge.iter().find(|r| r.id == new_item).unwrap();
    assert_eq!(target_merged.values.get("owner").map(String::as_str), Some("Keep"));
    assert_eq!(target_merged.values.get("note").map(String::as_str), Some("from old"));
}

#[test]
fn report_rejects_bad_magic_bytes_and_cross_slot_reuse() {
    let (_folder, mut study) = new_study();
    let valid_pdf = Picture {
        name: "paper.pdf".into(),
        mime: "application/pdf".into(),
        data: "JVBERi0xLjc=".into(), // %PDF-1.7
    };
    let valid_png = Picture {
        name: "logo.png".into(),
        mime: "image/png".into(),
        data: "iVBORw0KGgo=".into(), // \x89PNG\r\n\x1a\n
    };
    let valid_jpeg = Picture {
        name: "logo.jpg".into(),
        mime: "image/jpeg".into(),
        data: "/9j/4AAQ".into(), // \xff\xd8\xff...
    };
    let spoofed_png = Picture {
        name: "fake.png".into(),
        mime: "image/png".into(),
        data: "JVBERi0xLjc=".into(), // actually PDF bytes
    };
    let bad_padding = Picture {
        name: "bad.pdf".into(),
        mime: "application/pdf".into(),
        data: "JVBERi0xLjc".into(), // length % 4 != 0
    };

    assert!(
        study
            .apply(Action::Report { edit: ReportEdit::Picture { slot: Slot::Logo, picture: Some(spoofed_png) } })
            .is_err()
    );
    assert!(
        study
            .apply(Action::Report { edit: ReportEdit::Picture { slot: Slot::Letterhead, picture: Some(bad_padding) } })
            .is_err()
    );
    study.apply(Action::Report { edit: ReportEdit::Picture { slot: Slot::Logo, picture: Some(valid_jpeg) } }).unwrap();
    study.apply(Action::Report { edit: ReportEdit::Picture { slot: Slot::Logo, picture: Some(valid_png) } }).unwrap();
    study
        .apply(Action::Report { edit: ReportEdit::Picture { slot: Slot::Letterhead, picture: Some(valid_pdf) } })
        .unwrap();

    let records = study.load().unwrap().records;
    let layout: ReportSetup =
        serde_json::from_str(&records.iter().find(|r| r.id == "setup:report").unwrap().detail).unwrap();
    assert!(!layout.logo.is_empty());
    assert!(!layout.letterhead.is_empty());

    // Attempt to swap logo <-> letterhead IDs via Replace without pictures map.
    let swapped =
        Box::new(ReportSetup { logo: layout.letterhead.clone(), letterhead: layout.logo.clone(), ..layout.clone() });
    study.apply(Action::Report { edit: ReportEdit::Replace { setup: swapped, pictures: BTreeMap::new() } }).unwrap();
    let records = study.load().unwrap().records;
    let after: ReportSetup =
        serde_json::from_str(&records.iter().find(|r| r.id == "setup:report").unwrap().detail).unwrap();
    assert_eq!(after.logo, "");
    assert_eq!(after.letterhead, "");
}

#[test]
fn leftover_rejects_stamped_wal_beside_unstamped_backup() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plant.hazw");
    let backup = folder.path().join("old.hazw");

    // Build an old pre-stamp backup with no `stamp` and no `tidied`.
    drop(Study::create(&path, "Old").unwrap());
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("DELETE FROM info WHERE key IN ('stamp', 'tidied')").unwrap();
    drop(db);
    std::fs::copy(&path, &backup).unwrap();

    // Advance the main file with a stamped write left in `-wal` (tidied empty).
    let mut current = Study::open(&path).unwrap();
    current
        .apply(Action::AddNode {
            name: "New".into(),
            intent: String::new(),
            deviations: vec![],
            values: Default::default(),
        })
        .unwrap();
    drop(current);
    // Keep the stamped WAL explicitly by writing via raw sqlite with NO_CKPT_ON_CLOSE.
    let wal_path = folder.path().join("plant.hazw-wal");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true).unwrap();
    db.execute("INSERT OR REPLACE INTO info VALUES ('stamp', 'new-stamp')", []).unwrap();
    db.execute("INSERT OR REPLACE INTO info VALUES ('tidied', '')", []).unwrap();
    drop(db);
    assert!(wal_path.metadata().unwrap().len() > 0);

    // Put the pre-stamp backup back over the stamped WAL: empty file_stamp must NOT match empty tidied.
    std::fs::copy(&backup, &path).unwrap();
    let opened = Study::open(&path).unwrap().load().unwrap();
    assert_eq!(opened.title, "Old");
    assert!(opened.notice.is_some());
}

#[test]
fn study_create_cleans_up_file_when_init_fails() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("broken.hazw");
    // A directory at `<path>-wal` causes SQLite WAL activation to fail after `File::create_new`.
    std::fs::create_dir(folder.path().join("broken.hazw-wal")).unwrap();
    assert!(Study::create(&path, "Broken").is_err());
    assert!(!path.exists(), "Study::create must remove partial file on initialization failure");
}

#[test]
fn matrix_remove_name_cleans_orphaned_ratings_and_undo_restores_them() {
    let (_folder, mut study) = new_study();
    let causes = setup_node_with_causes(&mut study, &["A"]);
    study
        .apply(Action::SetValues {
            id: causes[0].clone(),
            values: Values::from([
                ("risk.before.l".into(), "l1".into()),
                ("risk.before.s.people".into(), "s2".into()),
                ("risk.after.l".into(), "l2".into()),
                ("risk.after.s.people".into(), "s3".into()),
                ("col.custom".into(), "keep".into()),
            ]),
        })
        .unwrap();

    study.apply(Action::Matrix { edit: MatrixEdit::RemoveName { list: List::Stages, id: "after".into() } }).unwrap();
    let rec = study.load().unwrap().records.into_iter().find(|r| r.id == causes[0]).unwrap();
    assert!(!rec.values.contains_key("risk.after.l"));
    assert!(!rec.values.contains_key("risk.after.s.people"));
    assert_eq!(rec.values.get("risk.before.l").map(String::as_str), Some("l1"));
    assert_eq!(rec.values.get("col.custom").map(String::as_str), Some("keep"));

    study.undo().unwrap();
    let rec = study.load().unwrap().records.into_iter().find(|r| r.id == causes[0]).unwrap();
    assert_eq!(rec.values.get("risk.after.l").map(String::as_str), Some("l2"));
}

#[test]
fn hazop_and_lopa_check_reject_invalid_ids_names_and_check_counts() {
    let (_folder, mut study) = new_study();

    let bad_hazop = HazopSetup {
        node_types: vec![
            NodeType { id: "dup".into(), name: "One".into(), deviations: vec![] },
            NodeType { id: "dup".into(), name: "Two".into(), deviations: vec![] },
        ],
        ..Default::default()
    };
    assert!(study.apply(Action::Hazop { edit: HazopEdit::Replace { setup: Box::new(bad_hazop) } }).is_err());

    let bad_lopa_name = LopaSetup {
        events: vec![LibraryRow { id: "e1".into(), name: "  ".into(), value: Some(0.1) }],
        ..Default::default()
    };
    assert!(study.apply(Action::Lopa { edit: LopaEdit::Replace { setup: Box::new(bad_lopa_name) } }).is_err());

    let too_many_checks = LopaSetup {
        checks: (0..9).map(|i| Named { id: format!("c{i}"), name: format!("Check {i}") }).collect(),
        ..Default::default()
    };
    assert!(study.apply(Action::Lopa { edit: LopaEdit::Replace { setup: Box::new(too_many_checks) } }).is_err());
}

#[test]
fn batch_of_add_scenario_pastes_fifty_causes_in_one_undo_step_and_rolls_back_on_error() {
    let (_folder, mut study) = new_study();
    study
        .apply(Action::AddNode {
            name: "Reactor R-101".into(),
            intent: "React feed".into(),
            deviations: vec!["High pressure".into()],
            values: Default::default(),
        })
        .unwrap();
    let dev_id = study.load().unwrap().records.into_iter().find(|r| r.kind == Kind::Deviation).unwrap().id;

    // 1. Backward-compatible minimal JSON still deserializes cleanly.
    let minimal: Action = serde_json::from_value(serde_json::json!({
        "do": "addScenario",
        "deviation": dev_id,
        "cause": "Minimal legacy cause"
    }))
    .unwrap();
    study.apply(minimal).unwrap();
    study.undo().unwrap();

    // 2. Paste 50 full causes with consequences, risk values, shared safeguards, and recommendations in ONE Batch.
    let actions: Vec<serde_json::Value> = (0..50)
        .map(|i| {
            serde_json::json!({
                "do": "addScenario",
                "deviation": dev_id,
                "after": null,
                "cause": format!("Pasted cause {i}"),
                "consequence": format!("Consequence {i}"),
                "values": { "risk.before.l": "l3", "risk.before.s.people": "s4" },
                "items": [
                    { "kind": "safeguard", "text": "Shared PSV-101" },
                    { "kind": "recommendation", "text": format!("Action {i}"), "values": { "rec.owner": "Ops" } }
                ]
            })
        })
        .collect();
    let batch: Action = serde_json::from_value(serde_json::json!({
        "do": "batch",
        "label": "paste 50 causes",
        "actions": actions
    }))
    .unwrap();

    let patch = study.apply(batch).unwrap();
    assert_eq!(patch.undo.as_deref(), Some("paste 50 causes"));

    let loaded = study.load().unwrap();
    let causes: Vec<_> = loaded.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<_> = loaded.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    let safeguards: Vec<_> = loaded.records.iter().filter(|r| r.kind == Kind::Safeguard).collect();
    let recs: Vec<_> = loaded.records.iter().filter(|r| r.kind == Kind::Recommendation).collect();
    assert_eq!(causes.len(), 50);
    assert_eq!(scenarios.len(), 50);
    let first_scenario = scenarios.iter().find(|s| s.parent.as_deref() == Some(causes[0].id.as_str())).unwrap();
    assert_eq!(causes[0].text, "Pasted cause 0");
    assert_eq!(first_scenario.detail, "Consequence 0");
    assert_eq!(first_scenario.values.get("risk.before.l").map(String::as_str), Some("l3"));
    assert_eq!(safeguards.len(), 1, "shared safeguard must be deduplicated across pasted rows");
    assert_eq!(recs.len(), 50);
    assert_eq!(recs[0].values.get("rec.owner").map(String::as_str), Some("Ops"));

    // ONE undo removes all 50 causes, links, safeguards, and recommendations.
    study.undo().unwrap();
    let after_undo = study.load().unwrap();
    assert_eq!(after_undo.records.iter().filter(|r| r.kind == Kind::Cause).count(), 0);
    assert_eq!(after_undo.records.iter().filter(|r| r.kind == Kind::Scenario).count(), 0);
    assert_eq!(after_undo.records.iter().filter(|r| r.kind == Kind::Safeguard).count(), 0);
    assert_eq!(after_undo.records.iter().filter(|r| r.kind == Kind::Recommendation).count(), 0);

    // ONE redo restores all 50 causes.
    study.redo().unwrap();
    assert_eq!(study.load().unwrap().records.iter().filter(|r| r.kind == Kind::Scenario).count(), 50);

    // 3. Failure partway through rolls back the entire batch atomically.
    let bad_batch: Action = serde_json::from_value(serde_json::json!({
        "do": "batch",
        "label": "bad paste",
        "actions": [
            { "do": "addScenario", "deviation": dev_id, "cause": "Should roll back" },
            { "do": "addScenario", "deviation": dev_id, "cause": "Invalid item", "items": [{ "kind": "node", "text": "Bad" }] }
        ]
    }))
    .unwrap();
    assert!(matches!(study.apply(bad_batch), Err(Error::WrongKind)));
    assert_eq!(study.load().unwrap().records.iter().filter(|r| r.kind == Kind::Scenario).count(), 50);
}
