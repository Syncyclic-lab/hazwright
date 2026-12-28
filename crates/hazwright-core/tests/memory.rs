//! The in-memory study that the phone test build uses.
#![cfg(feature = "memory")]

use hazwright_core::{Action, Error, Study};

#[test]
fn a_study_survives_being_turned_into_bytes_and_back() {
    let mut study = Study::in_memory("Trial").unwrap();
    study
        .apply(Action::AddNode { name: "V-101".into(), intent: "".into(), deviations: vec!["No flow".into()] })
        .unwrap();

    let mut back = Study::from_bytes(&study.to_bytes().unwrap()).unwrap();

    assert_eq!(back.load().unwrap().title, "Trial");
    assert_eq!(back.load().unwrap().records, study.load().unwrap().records);
    // Undo still works, and the restored copy can still grow.
    back.undo().unwrap();
    assert!(back.load().unwrap().records.is_empty());
    back.redo().unwrap();
    assert_eq!(back.load().unwrap().records.len(), 2);
}

#[test]
fn other_bytes_are_refused() {
    assert!(matches!(Study::from_bytes(b"not a study at all"), Err(Error::NotAStudy | Error::Database(_))));
}
