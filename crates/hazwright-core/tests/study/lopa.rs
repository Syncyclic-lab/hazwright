//! LOPA sheets: what carries over from HAZOP, what the settings refuse, and that it all undoes.

use hazwright_core::{Action, Kind, Library, Looks, LopaEdit, LopaSetup, Numbers, Record, RowField, Study, Values};

fn study() -> (tempfile::TempDir, Study) {
    let folder = tempfile::tempdir().unwrap();
    let study = Study::create(&folder.path().join("test.hazw"), "Test").unwrap();
    (folder, study)
}

fn all(study: &Study, kind: Kind) -> Vec<Record> {
    study.load().unwrap().records.into_iter().filter(|r| r.kind == kind).collect()
}

fn settings(study: &Study) -> LopaSetup {
    let record = all(study, Kind::Setup).into_iter().find(|r| r.id == "setup:lopa").unwrap();
    serde_json::from_str(&record.detail).unwrap()
}

fn values(list: &[(&str, &str)]) -> Values {
    list.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

/// One node with one cause, rated at two severities, relying on two safeguards.
fn cause(study: &mut Study) -> String {
    let add = Action::AddNode {
        name: "Drum".into(),
        intent: "".into(),
        deviations: vec!["High level".into()],
        values: Default::default(),
    };
    study.apply(add).unwrap();
    let deviation = all(study, Kind::Deviation)[0].id.clone();
    study
        .apply(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation,
            after: None,
            cause: "Valve sticks".into(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        })
        .unwrap();
    let id = all(study, Kind::Scenario)[0].id.clone();
    study
        .apply(Action::SetText { id: id.clone(), field: hazwright_core::Field::Detail, value: "Overfill".into() })
        .unwrap();
    let rating =
        values(&[("risk.before.s.people", "s4"), ("risk.before.s.assets", "s2"), ("risk.after.s.people", "s5")]);
    study.apply(Action::SetValues { id: id.clone(), values: rating }).unwrap();
    for text in ["Relief valve or rupture disc", "High level trip"] {
        study
            .apply(Action::AddItem {
                scenario: id.clone(),
                kind: Kind::Safeguard,
                text: text.into(),
                values: Default::default(),
            })
            .unwrap();
    }
    id
}

#[test]
fn a_sheet_started_from_a_cause_carries_the_words_over() {
    let (_folder, mut study) = study();
    let from = cause(&mut study);
    study.apply(Action::AddLopa { from: Some(from.clone()) }).unwrap();

    let sheet = all(&study, Kind::Lopa).remove(0);
    assert_eq!((sheet.text.as_str(), sheet.detail.as_str()), ("Drum: High level", "Overfill"));
    assert_eq!(sheet.values["lopa.event"], "Valve sticks");
    assert_eq!(sheet.values["lopa.from"], from);
    // The worst severity rated before safeguards.
    assert_eq!(sheet.values["lopa.severity"], "s4");

    let mut layers = all(&study, Kind::Layer);
    layers.sort_by_key(|l| l.position);
    assert_eq!(layers.len(), 2);
    // A usual layer brings its usual PFD. Nothing is ticked for anyone.
    assert_eq!(layers[0].values["lopa.pfd"], "0.01");
    assert!(!layers[1].values.contains_key("lopa.pfd"));
    assert!(layers.iter().all(|l| l.values.keys().all(|key| !key.starts_with("lopa.check."))));

    // One undo takes away the whole sheet, layers and all.
    study.undo().unwrap();
    assert!(all(&study, Kind::Lopa).is_empty() && all(&study, Kind::Layer).is_empty());
}

#[test]
fn a_sheet_can_be_copied_and_deleted_with_its_rows() {
    let (_folder, mut study) = study();
    study.apply(Action::AddLopa { from: None }).unwrap();
    let id = all(&study, Kind::Lopa)[0].id.clone();
    for (kind, name) in [(Kind::Modifier, "Ignition"), (Kind::Layer, "Alarm"), (Kind::Layer, "Trip")] {
        let row = Action::AddLopaRow { lopa: id.clone(), kind, name: name.into(), values: Values::new() };
        study.apply(row).unwrap();
    }
    study.apply(Action::CopyLopa { id: id.clone() }).unwrap();
    assert_eq!(all(&study, Kind::Layer).len(), 4);
    assert_eq!(all(&study, Kind::Modifier).len(), 2);

    study.apply(Action::Delete { id }).unwrap();
    assert_eq!(all(&study, Kind::Lopa).len(), 1);
    assert_eq!(all(&study, Kind::Layer).len(), 2);
}

#[test]
fn the_settings_refuse_numbers_that_make_no_sense() {
    let (_folder, mut study) = study();
    let set = |value: &str| Action::Lopa {
        edit: LopaEdit::SetRow { list: Library::Layers, id: "p1".into(), field: RowField::Value, value: value.into() },
    };
    for wrong in ["2", "0", "-0.1", "often"] {
        assert!(study.apply(set(wrong)).is_err(), "{wrong}");
    }
    study.apply(set("1/50")).unwrap();
    assert_eq!(settings(&study).layers[0].value, Some(0.02));
    study.apply(set("")).unwrap();
    assert_eq!(settings(&study).layers[0].value, None);

    let target =
        |value: &str| Action::Lopa { edit: LopaEdit::SetTarget { severity: "s5".into(), value: value.into() } };
    study.apply(target("1e-6")).unwrap();
    assert_eq!(settings(&study).targets["s5"], 1e-6);
    study.apply(target("")).unwrap();
    assert!(settings(&study).targets.is_empty());
}

#[test]
fn removing_a_box_or_a_check_removes_what_was_put_in_it() {
    let (_folder, mut study) = study();
    study.apply(Action::AddLopa { from: None }).unwrap();
    let sheet = all(&study, Kind::Lopa)[0].id.clone();
    let row =
        Action::AddLopaRow { lopa: sheet.clone(), kind: Kind::Layer, name: "Alarm".into(), values: Values::new() };
    study.apply(row).unwrap();
    let layer = all(&study, Kind::Layer)[0].id.clone();

    let columns = serde_json::from_str(r#"[{"id":"owner","name":"Owner","type":"text"}]"#).unwrap();
    study.apply(Action::Lopa { edit: LopaEdit::SetColumns { columns } }).unwrap();
    study.apply(Action::SetValues { id: sheet, values: values(&[("col.owner", "Sam")]) }).unwrap();
    study.apply(Action::SetValues { id: layer, values: values(&[("lopa.check.specific", "yes")]) }).unwrap();

    study.apply(Action::Lopa { edit: LopaEdit::SetColumns { columns: Vec::new() } }).unwrap();
    study.apply(Action::Lopa { edit: LopaEdit::RemoveCheck { id: "specific".into() } }).unwrap();
    assert!(!all(&study, Kind::Lopa)[0].values.contains_key("col.owner"));
    assert!(all(&study, Kind::Layer)[0].values.is_empty());

    // Undo brings back both the box and what was in it.
    study.undo().unwrap();
    study.undo().unwrap();
    assert_eq!(all(&study, Kind::Lopa)[0].values["col.owner"], "Sam");
    assert_eq!(all(&study, Kind::Layer)[0].values["lopa.check.specific"], "yes");
}

#[test]
fn the_screen_and_the_program_agree_on_the_wording_of_a_change() {
    let json = r#"{"do":"lopa","edit":{"change":"setRequireChecks","on":false}}"#;
    let action: Action = serde_json::from_str(json).unwrap();
    assert_eq!(action, Action::Lopa { edit: LopaEdit::SetRequireChecks { on: false } });
    let json = r#"{"do":"lopa","edit":{"change":"setNumbers","numbers":"factor"}}"#;
    let action: Action = serde_json::from_str(json).unwrap();
    assert_eq!(action, Action::Lopa { edit: LopaEdit::SetNumbers { numbers: Numbers::Factor } });
    let json = r#"{"do":"lopa","edit":{"change":"setLooks","looks":"exponent"}}"#;
    let action: Action = serde_json::from_str(json).unwrap();
    assert_eq!(action, Action::Lopa { edit: LopaEdit::SetLooks { looks: Looks::Exponent } });
    let json = r#"{"do":"addLopaRow","lopa":"x","kind":"layer","name":"Trip","values":{}}"#;
    serde_json::from_str::<Action>(json).unwrap();
}

#[test]
fn a_setup_file_carries_the_lopa_rules_to_another_study() {
    let (_folder, mut first) = study();
    first.apply(Action::Lopa { edit: LopaEdit::SetRequireChecks { on: false } }).unwrap();
    first.apply(Action::Lopa { edit: LopaEdit::SetNumbers { numbers: Numbers::Factor } }).unwrap();
    first.apply(Action::Lopa { edit: LopaEdit::SetTarget { severity: "s5".into(), value: "1e-6".into() } }).unwrap();
    let json = first.setup_file().unwrap();

    let (_folder, mut second) = study();
    second.apply(Action::UseSetup { json: json.clone() }).unwrap();
    assert_eq!(settings(&second), settings(&first));

    // A file with a number that makes no sense changes nothing at all.
    let (_folder, mut third) = study();
    let wrong = json.replace("1e-6", "-1");
    assert_ne!(wrong, json);
    assert!(third.apply(Action::UseSetup { json: wrong }).is_err());
    assert_eq!(settings(&third), LopaSetup::default());
}

#[test]
fn the_way_numbers_are_written_is_a_setting_that_undoes() {
    let (_folder, mut study) = study();
    assert_eq!(settings(&study).numbers, Numbers::Probability);
    let edit = |edit| Action::Lopa { edit };
    study.apply(edit(LopaEdit::SetNumbers { numbers: Numbers::Factor })).unwrap();
    assert_eq!(settings(&study).numbers, Numbers::Factor);

    // The screen sends the inverse of a typed factor, and the study holds the PFD.
    let row = settings(&study).layers[0].id.clone();
    let value = |value: &str| {
        edit(LopaEdit::SetRow { list: Library::Layers, id: row.clone(), field: RowField::Value, value: value.into() })
    };
    study.apply(value("1/100")).unwrap();
    assert_eq!(settings(&study).layers[0].value, Some(0.01));
    let refused = study.apply(value("1/0.5")).unwrap_err().to_string();
    assert!(refused.contains("reduction factor of 1 or more"), "{refused}");

    study.undo().unwrap();
    study.undo().unwrap();
    assert_eq!(settings(&study).numbers, Numbers::Probability);
}
