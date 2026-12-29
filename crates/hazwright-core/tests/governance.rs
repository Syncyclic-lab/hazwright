//! Workshop governance: parking lot, team, sessions, drawings, checklists, and template exclusion.

use hazwright_core::{
    Action, ChecklistStatus, GovernanceData, GovernanceEdit, Kind, ParkingCategory, ParkingStatus, Study,
};

fn new_study() -> (tempfile::TempDir, Study) {
    let folder = tempfile::tempdir().unwrap();
    let study = Study::create(&folder.path().join("gov.hazw"), "Governance").unwrap();
    (folder, study)
}

fn governance(study: &Study) -> GovernanceData {
    let records = study.load().unwrap().records;
    let record = records.iter().find(|r| r.id == "setup:governance").unwrap();
    serde_json::from_str(&record.detail).unwrap()
}

fn send_json(study: &mut Study, json: &str) {
    let action: Action = serde_json::from_str(json).unwrap();
    study.apply(action).unwrap();
}

#[test]
fn new_study_seeds_three_osha_checklists_and_excludes_governance_from_setup_file() {
    let (_folder, mut study) = new_study();
    let data = governance(&study);
    assert_eq!(data.checklists.len(), 3);
    assert_eq!(data.checklists[0].id, "human-factors");
    assert_eq!(data.checklists[0].questions.len(), 6);
    assert_eq!(data.checklists[1].id, "facility-siting");
    assert_eq!(data.checklists[1].questions.len(), 6);
    assert_eq!(data.checklists[2].id, "previous-incidents");
    assert_eq!(data.checklists[2].questions.len(), 5);
    assert!(data.parking_lot.is_empty());
    assert!(data.members.is_empty());
    assert!(data.sessions.is_empty());
    assert!(data.drawings.is_empty());
    assert_eq!(study.load().unwrap().undo, None);

    // Add study-specific governance data and verify it never leaks into `.hazsetup`.
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"addMember","member":{"id":"m1","name":"Secret Engineer","role":"Lead","discipline":"","company":"","email":""}}}"#,
    );
    let setup = study.setup_file().unwrap();
    assert!(!setup.contains("governance"));
    assert!(!setup.contains("Secret Engineer"));
}

#[test]
fn upgraded_study_without_governance_record_receives_default_on_open() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("old.hazw");
    drop(Study::create(&path, "Old").unwrap());
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("DELETE FROM record WHERE id = 'setup:governance'", []).unwrap();
    drop(db);

    let study = Study::open(&path).unwrap();
    assert_eq!(governance(&study).checklists.len(), 3);
}

#[test]
fn governance_edits_match_ts_json_contract_patch_clearing_and_cascades() {
    let (_folder, mut study) = new_study();

    // Parking lot: add, update with explicit null clear, markPromoted, remove, undo.
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"addParkingItem","item":{"id":"p1","text":"Check PSV size","category":"data-needed","nodeId":"n1","deviationId":"d1","owner":"Alex","status":"open","resolution":"","createdAt":"2026-12-28"}}}"#,
    );
    let item = &governance(&study).parking_lot[0];
    assert_eq!(item.category, ParkingCategory::DataNeeded);
    assert_eq!(item.node_id.as_deref(), Some("n1"));

    // Duplicate ID is ignored safely.
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"addParkingItem","item":{"id":"p1","text":"Duplicate","category":"question"}}}"#,
    );
    assert_eq!(governance(&study).parking_lot.len(), 1);

    // Omitting `nodeId` preserves it; passing `null` clears `deviationId`.
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"updateParkingItem","id":"p1","patch":{"deviationId":null,"owner":"Sam"}}}"#,
    );
    let item = &governance(&study).parking_lot[0];
    assert_eq!(item.node_id.as_deref(), Some("n1"));
    assert_eq!(item.deviation_id, None);
    assert_eq!(item.owner, "Sam");

    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"markPromoted","id":"p1","promotedItemId":"rec-1","resolution":"Track in action list"}}"#,
    );
    let item = &governance(&study).parking_lot[0];
    assert_eq!(item.status, ParkingStatus::Promoted);
    assert_eq!(item.promoted_item_id.as_deref(), Some("rec-1"));
    assert_eq!(item.resolution, "Track in action list");

    // Team & sessions: unknown member attendance ignored, attendee deduping, cascading removal.
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"addMember","member":{"id":"m1","name":"Lee"}}}"#,
    );
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"addSession","session":{"id":"s1","date":"2026-12-28","label":"Day 1","attendeeIds":["m1","m1",""]}}}"#,
    );
    assert_eq!(governance(&study).sessions[0].attendee_ids, ["m1"]);

    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"setAttendance","sessionId":"s1","memberId":"ghost","present":true}}"#,
    );
    assert_eq!(governance(&study).sessions[0].attendee_ids, ["m1"]);

    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"removeMember","id":"m1"}}"#,
    );
    assert!(governance(&study).members.is_empty());
    assert!(governance(&study).sessions[0].attendee_ids.is_empty());

    // Undo restores member and attendance atomically.
    study.undo().unwrap();
    assert_eq!(governance(&study).members.len(), 1);
    assert_eq!(governance(&study).sessions[0].attendee_ids, ["m1"]);

    // Drawings & checklists.
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"addDrawing","drawing":{"id":"dw1","number":"PID-100","title":"Feed","revision":"B","nodeIds":["n1","n1"]}}}"#,
    );
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"setDrawingNode","drawingId":"dw1","nodeId":"n2","linked":true}}"#,
    );
    assert_eq!(governance(&study).drawings[0].node_ids, ["n1", "n2"]);

    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"updateChecklistQuestion","checklistId":"human-factors","questionId":"hf-1","patch":{"status":"no","notes":"Label faded","recommendationText":"Relabel valves"}}}"#,
    );
    let q = &governance(&study).checklists[0].questions[0];
    assert_eq!(q.status, ChecklistStatus::No);
    assert_eq!(q.recommendation_text.as_deref(), Some("Relabel valves"));

    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"updateChecklistQuestion","checklistId":"human-factors","questionId":"hf-1","patch":{"recommendationText":null}}}"#,
    );
    assert_eq!(governance(&study).checklists[0].questions[0].recommendation_text, None);

    // Unknown IDs never fail or panic.
    study
        .apply(Action::Governance {
            edit: GovernanceEdit::RemoveParkingItem { id: "missing".into() },
        })
        .unwrap();
    study
        .apply(Action::Governance {
            edit: GovernanceEdit::RemoveChecklistQuestion {
                checklist_id: "missing".into(),
                question_id: "hf-1".into(),
            },
        })
        .unwrap();
    study
        .apply(Action::Governance {
            edit: GovernanceEdit::SetDrawingNode {
                drawing_id: "missing".into(),
                node_id: "n1".into(),
                linked: true,
            },
        })
        .unwrap();

    assert!(study.load().unwrap().records.iter().any(|r| r.id == "setup:governance" && r.kind == Kind::Setup));
}

#[test]
fn replace_normalizes_empty_ids_and_duplicates() {
    let (_folder, mut study) = new_study();
    send_json(
        &mut study,
        r#"{"do":"governance","edit":{"change":"replace","data":{"parkingLot":[{"id":"","text":"First"},{"id":"x","text":"One"},{"id":"x","text":"Two"}],"members":[],"sessions":[],"drawings":[],"checklists":[]}}}"#,
    );
    let data = governance(&study);
    assert_eq!(data.parking_lot.len(), 2);
    assert!(!data.parking_lot[0].id.is_empty());
    assert_eq!(data.parking_lot[1].text, "One");
    assert!(data.checklists.is_empty());
}
