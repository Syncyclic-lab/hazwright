//! V2/v2.2 setup sections (`project`, `pid`, `checklists`, `bowties`, `methodologies`,
//! `revalidation`, `sessions`, `attachments`, `signoff`):
//! seeding, `Action::SetSection`, undo/redo, validation, and `.hazsetup` exclusion.

use hazwright_core::{Action, Error, Kind, Study};
use serde_json::Value;

fn new_study() -> (tempfile::TempDir, Study) {
    let folder = tempfile::tempdir().unwrap();
    let study = Study::create(&folder.path().join("v2.hazw"), "V2 Study").unwrap();
    (folder, study)
}

fn section_json(study: &Study, section: &str) -> Value {
    let id = format!("setup:{section}");
    let records = study.load().unwrap().records;
    let record = records.iter().find(|r| r.id == id && r.kind == Kind::Setup).unwrap();
    serde_json::from_str(&record.detail).unwrap()
}

#[test]
fn new_study_seeds_all_v2_and_v22_sections_with_expected_defaults() {
    let (_folder, study) = new_study();
    assert_eq!(study.load().unwrap().undo, None);

    assert_eq!(section_json(&study, "project"), serde_json::json!({}));
    assert_eq!(
        section_json(&study, "pid"),
        serde_json::json!({
            "version": 1,
            "documents": [],
            "markups": [],
            "bookmarks": [],
            "quickLinks": [],
            "pins": [],
            "defaultPinMode": "cause",
            "layers": {
                "nodes": true,
                "flow": true,
                "tags": true,
                "notes": true
            }
        })
    );
    assert_eq!(section_json(&study, "checklists"), serde_json::json!({ "checklists": [] }));
    assert_eq!(section_json(&study, "bowties"), serde_json::json!({ "diagrams": [] }));
    assert_eq!(section_json(&study, "methodologies"), serde_json::json!({ "assessments": [] }));
    assert_eq!(
        section_json(&study, "revalidation"),
        serde_json::json!({
            "meta": {
                "baselineLabel": "",
                "baselineDate": "",
                "revalidationDate": "",
                "nextDueDate": "",
                "facilitator": "",
                "methodology": "HAZOP Revalidation",
                "regulatoryBasis": "OSHA 29 CFR 1910.119(e)(6)",
                "notes": ""
            },
            "mocs": []
        })
    );
    assert_eq!(
        section_json(&study, "sessions"),
        serde_json::json!({ "activeSessionId": null, "sessions": [], "parkingLot": [] })
    );
    assert_eq!(section_json(&study, "attachments"), serde_json::json!({ "attachments": [] }));
    assert_eq!(section_json(&study, "signoff"), serde_json::json!({}));
}

#[test]
fn upgraded_study_missing_v2_sections_receives_defaults_on_open() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("legacy.hazw");
    drop(Study::create(&path, "Legacy").unwrap());
    let db = rusqlite::Connection::open(&path).unwrap();
    for section in [
        "project",
        "pid",
        "checklists",
        "bowties",
        "methodologies",
        "revalidation",
        "sessions",
        "attachments",
        "signoff",
    ] {
        db.execute("DELETE FROM record WHERE id = ?1", [format!("setup:{section}")]).unwrap();
    }
    db.execute_batch("DROP TABLE IF EXISTS record_crc;").unwrap();
    drop(db);

    let study = Study::open(&path).unwrap();
    assert_eq!(section_json(&study, "project"), serde_json::json!({}));
    assert_eq!(section_json(&study, "pid")["version"], 1);
    assert_eq!(section_json(&study, "checklists"), serde_json::json!({ "checklists": [] }));
    assert_eq!(section_json(&study, "bowties"), serde_json::json!({ "diagrams": [] }));
    assert_eq!(section_json(&study, "methodologies"), serde_json::json!({ "assessments": [] }));
    assert_eq!(section_json(&study, "revalidation")["mocs"], serde_json::json!([]));
    assert_eq!(section_json(&study, "sessions")["sessions"], serde_json::json!([]));
    assert_eq!(section_json(&study, "attachments"), serde_json::json!({ "attachments": [] }));
    assert_eq!(section_json(&study, "signoff"), serde_json::json!({}));
}

#[test]
fn set_section_persists_all_v2_and_v22_sections_with_labels_and_undo_redo() {
    let (_folder, mut study) = new_study();

    let cases = [
        ("project", "edit project", r#"{"projectName":"Refinery Unit 4","studyMode":"hazop-lopa"}"#),
        (
            "pid",
            "edit P&ID",
            r#"{"version":1,"documents":[{"id":"d1","name":"PID-101.pdf"}],"markups":[],"bookmarks":[],"quickLinks":[],"pins":[],"defaultPinMode":"consequence","layers":{"nodes":true,"flow":false,"tags":true,"notes":true}}"#,
        ),
        ("checklists", "edit checklists", r#"{"checklists":[{"id":"c1","title":"Human Factors"}]}"#),
        ("bowties", "edit bowties", r#"{"diagrams":[{"id":"b1","name":"Overpressure"}]}"#),
        ("methodologies", "edit risk assessment", r#"{"assessments":[{"id":"a1","title":"Pump FMEA"}]}"#),
        (
            "revalidation",
            "edit revalidation",
            r#"{"meta":{"baselineLabel":"2021 PHA"},"mocs":[{"id":"moc1","mocNumber":"MOC-2024-01"}]}"#,
        ),
        (
            "sessions",
            "edit sessions",
            r#"{"activeSessionId":"s1","sessions":[{"id":"s1","label":"Day 1"}],"parkingLot":[]}"#,
        ),
        (
            "attachments",
            "edit attachments",
            r#"{"attachments":[{"id":"att1","title":"Relief Basis","includeInReport":true}]}"#,
        ),
        ("signoff", "edit sign-off", r#"{"people":[{"id":"p1","name":"Ann Lee","decision":"approved"}]}"#),
    ];

    for (section, expected_label, payload) in cases {
        let before = section_json(&study, section);
        let action: Action = serde_json::from_str(&format!(
            r#"{{"do":"setSection","section":{},"json":{}}}"#,
            serde_json::to_string(section).unwrap(),
            serde_json::to_string(payload).unwrap(),
        ))
        .unwrap();

        let patch = study.apply(action).unwrap();
        assert_eq!(patch.undo.as_deref(), Some(expected_label));
        assert_eq!(section_json(&study, section), serde_json::from_str::<Value>(payload).unwrap());

        let undone = study.undo().unwrap();
        assert_eq!(undone.redo.as_deref(), Some(expected_label));
        assert_eq!(section_json(&study, section), before);

        let redone = study.redo().unwrap();
        assert_eq!(redone.undo.as_deref(), Some(expected_label));
        assert_eq!(section_json(&study, section), serde_json::from_str::<Value>(payload).unwrap());
    }
}

#[test]
fn set_section_rejects_unknown_section_invalid_json_non_object_and_oversize() {
    let (_folder, mut study) = new_study();

    // Unknown or non-v2 sections must be rejected.
    for bad_section in ["matrix", "governance", "hazop", "unknown", ""] {
        let err = study.apply(Action::SetSection { section: bad_section.into(), json: "{}".into() }).unwrap_err();
        assert!(matches!(err, Error::Rule(_)), "expected Rule error for section {bad_section:?}, got {err:?}");
    }

    // Invalid JSON syntax must be rejected.
    let err =
        study.apply(Action::SetSection { section: "project".into(), json: "{not valid json".into() }).unwrap_err();
    assert!(matches!(err, Error::Rule(_)));

    // Valid JSON that is not an object must be rejected.
    for non_object in ["[]", "\"hello\"", "42", "true", "null"] {
        let err = study.apply(Action::SetSection { section: "bowties".into(), json: non_object.into() }).unwrap_err();
        assert!(matches!(err, Error::Rule(_)), "expected Rule error for non-object {non_object}");
    }

    // Oversize payloads: > 4 MB for non-pid, > 16 MB for pid.
    let over_4mb = format!(r#"{{"pad":"{}"}}"#, "a".repeat(4_000_000));
    let err = study.apply(Action::SetSection { section: "checklists".into(), json: over_4mb.clone() }).unwrap_err();
    assert!(matches!(err, Error::Rule(_)));

    // Same >4 MB payload is allowed for `pid` (up to 16 MB).
    study.apply(Action::SetSection { section: "pid".into(), json: over_4mb }).unwrap();

    // >16 MB payload is rejected for `pid`.
    let over_16mb = format!(r#"{{"pad":"{}"}}"#, "a".repeat(16_000_000));
    let err = study.apply(Action::SetSection { section: "pid".into(), json: over_16mb }).unwrap_err();
    assert!(matches!(err, Error::Rule(_)));
}

#[test]
fn setup_file_excludes_all_v2_and_v22_sections() {
    let (_folder, mut study) = new_study();

    study
        .apply(Action::SetSection { section: "project".into(), json: r#"{"projectName":"Secret Plant"}"#.into() })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "pid".into(),
            json: r#"{"version":1,"documents":[{"id":"p1","name":"SecretPID.pdf"}]}"#.into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "checklists".into(),
            json: r#"{"checklists":[{"id":"c1","title":"Secret Checklist"}]}"#.into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "bowties".into(),
            json: r#"{"diagrams":[{"id":"b1","name":"Secret Bowtie"}]}"#.into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "methodologies".into(),
            json: r#"{"assessments":[{"id":"m1","title":"Secret FMEA"}]}"#.into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "revalidation".into(),
            json: r#"{"meta":{"baselineLabel":"Secret Revalidation"},"mocs":[]}"#.into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "sessions".into(),
            json: r#"{"activeSessionId":null,"sessions":[{"id":"s1","label":"Secret Session"}],"parkingLot":[]}"#
                .into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "attachments".into(),
            json: r#"{"attachments":[{"id":"a1","title":"Secret Attachment"}]}"#.into(),
        })
        .unwrap();
    study
        .apply(Action::SetSection {
            section: "signoff".into(),
            json: r#"{"people":[{"id":"p1","name":"Secret Signer"}]}"#.into(),
        })
        .unwrap();

    let setup_text = study.setup_file().unwrap();
    let parsed: Value = serde_json::from_str(&setup_text).unwrap();
    let sections = parsed["sections"].as_object().unwrap();

    for excluded in [
        "project",
        "pid",
        "checklists",
        "bowties",
        "methodologies",
        "revalidation",
        "sessions",
        "attachments",
        "signoff",
    ] {
        assert!(!sections.contains_key(excluded), "setup_file leaked section {excluded}");
    }
    assert!(!setup_text.contains("Secret Plant"));
    assert!(!setup_text.contains("SecretPID"));
    assert!(!setup_text.contains("Secret Checklist"));
    assert!(!setup_text.contains("Secret Bowtie"));
    assert!(!setup_text.contains("Secret FMEA"));
    assert!(!setup_text.contains("Secret Revalidation"));
    assert!(!setup_text.contains("Secret Session"));
    assert!(!setup_text.contains("Secret Attachment"));
    assert!(!setup_text.contains("Secret Signer"));

    // Standard setup sections are still present.
    assert!(sections.contains_key("matrix"));
    assert!(sections.contains_key("hazop"));
    assert!(sections.contains_key("lopa"));
    assert!(sections.contains_key("report"));
}
