//! The team's own risk matrix, the ratings that use it, and older study files.

use hazwright_core::{
    Action, Axis, Error, Kind, LevelField, List, Matrix, MatrixEdit, Record, RiskField, Study, Template, Values,
};

fn study() -> (tempfile::TempDir, std::path::PathBuf, Study) {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("risk.hazw");
    let study = Study::create(&path, "Risk").unwrap();
    (folder, path, study)
}

fn edit(study: &mut Study, edit: MatrixEdit) -> Result<Matrix, Error> {
    study.apply(Action::Matrix { edit })?;
    study.matrix()
}

fn a_cause(study: &mut Study) -> Record {
    study
        .apply(Action::AddNode {
            name: "V-101".into(),
            intent: "".into(),
            deviations: vec!["High level".into()],
            values: Default::default(),
        })
        .unwrap();
    let deviation = study.load().unwrap().records.into_iter().find(|r| r.kind == Kind::Deviation).unwrap().id;
    let added = study
        .apply(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation,
            after: None,
            cause: "Valve shuts".into(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        })
        .unwrap();
    added.changes[0].after.clone().unwrap()
}

fn values(pairs: &[(&str, &str)]) -> Values {
    pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn reload(study: &Study, id: &str) -> Record {
    study.load().unwrap().records.into_iter().find(|r| r.id == id).unwrap()
}

#[test]
fn a_new_study_can_rate_risk_without_any_setting_up() {
    let (_folder, _path, study) = study();
    let matrix = study.matrix().unwrap();
    assert_eq!(matrix, Matrix::default());
    matrix.check().unwrap();
    assert_eq!(study.load().unwrap().undo, None, "the starting settings cannot be undone away");
}

#[test]
fn every_template_keeps_the_rules() {
    for template in [Template::Three, Template::Four, Template::Five] {
        Matrix::template(template).check().unwrap();
    }
}

#[test]
fn the_grid_follows_the_levels_that_are_added_and_removed() {
    let (_folder, _path, mut study) = study();
    let matrix = edit(&mut study, MatrixEdit::AddLevel { axis: Axis::Severity }).unwrap();
    assert_eq!((matrix.severities.len(), matrix.severities[5].code.as_str()), (6, "6"));
    assert!(matrix.cells.iter().all(|row| row.len() == 6 && row[5] == row[4]));

    let matrix = edit(&mut study, MatrixEdit::AddLevel { axis: Axis::Likelihood }).unwrap();
    assert_eq!((matrix.cells.len(), matrix.likelihoods[5].code.as_str()), (6, "F"));

    let first = matrix.likelihoods[0].id.clone();
    let matrix = edit(&mut study, MatrixEdit::RemoveLevel { axis: Axis::Likelihood, id: first }).unwrap();
    assert_eq!(matrix.cells.len(), 5);
    study.undo().unwrap();
    assert_eq!(study.matrix().unwrap().cells.len(), 6);
}

#[test]
fn removing_a_rank_gives_its_cells_to_the_rank_below() {
    let (_folder, _path, mut study) = study();
    let matrix = edit(&mut study, MatrixEdit::RemoveRisk { id: "extreme".into() }).unwrap();
    assert_eq!(matrix.cells[4][4], "high");
    let matrix = edit(&mut study, MatrixEdit::RemoveRisk { id: "low".into() }).unwrap();
    assert_eq!(matrix.cells[0][0], "medium");
}

#[test]
fn a_change_that_breaks_a_rule_is_refused_and_leaves_the_matrix_alone() {
    let (_folder, _path, mut study) = study();
    let before = study.matrix().unwrap();
    let set = |id: &str, field, value: &str| MatrixEdit::SetLevel {
        axis: Axis::Severity,
        id: id.into(),
        field,
        value: value.into(),
    };
    for bad in [
        set("s1", LevelField::Code, "2"),
        set("s1", LevelField::Code, ""),
        set("s1", LevelField::PerYear, "often"),
        MatrixEdit::SetRisk { id: "low".into(), field: RiskField::Color, value: "green".into() },
        MatrixEdit::RemoveName { list: List::Stages, id: "nothing".into() },
    ] {
        assert!(edit(&mut study, bad.clone()).is_err(), "{bad:?} was accepted");
    }
    assert_eq!(study.matrix().unwrap(), before);
    assert_eq!(study.load().unwrap().undo, None);
}

#[test]
fn a_locked_matrix_refuses_every_change_but_unlocking() {
    let (_folder, _path, mut study) = study();
    edit(&mut study, MatrixEdit::SetLocked { locked: true }).unwrap();
    assert!(matches!(edit(&mut study, MatrixEdit::AddRisk), Err(Error::MatrixLocked)));
    edit(&mut study, MatrixEdit::SetLocked { locked: false }).unwrap();
    edit(&mut study, MatrixEdit::AddRisk).unwrap();
}

#[test]
fn a_rating_is_kept_with_its_cause_and_can_be_undone() {
    let (_folder, path, mut study) = study();
    let cause = a_cause(&mut study);
    let rate =
        |study: &mut Study, pairs| study.apply(Action::SetValues { id: cause.id.clone(), values: values(pairs) });
    rate(&mut study, &[("risk.before.l", "l3")]).unwrap();
    rate(&mut study, &[("risk.before.s.people", "s4")]).unwrap();
    assert_eq!(study.load().unwrap().undo.as_deref(), Some("rate risk"));
    assert_eq!(reload(&study, &cause.id).values, values(&[("risk.before.l", "l3"), ("risk.before.s.people", "s4")]));

    // A copy of the cause carries its ratings.
    let copied = study.apply(Action::CopyScenario { id: cause.id.clone() }).unwrap();
    assert!(copied.changes.iter().any(|c| c.before.is_none() && c.after.as_ref().unwrap().values.len() == 2));
    study.undo().unwrap();

    // An empty value removes the name.
    rate(&mut study, &[("risk.before.l", "")]).unwrap();
    assert_eq!(reload(&study, &cause.id).values.len(), 1);
    study.undo().unwrap();
    drop(study);
    assert_eq!(reload(&Study::open(&path).unwrap(), &cause.id).values.len(), 2);
}

#[test]
fn a_setup_record_cannot_be_typed_over_or_deleted() {
    let (_folder, _path, mut study) = study();
    let id = "setup:matrix".to_string();
    assert!(study.apply(Action::Delete { id: id.clone() }).is_err());
    assert!(study.apply(Action::SetValues { id, values: values(&[("x", "y")]) }).is_err());
}

#[test]
fn a_matrix_can_be_saved_to_a_file_and_used_in_another_study() {
    let (folder, path, mut first) = study();
    let file = folder.path().join("company.hazmatrix");
    edit(&mut first, MatrixEdit::UseTemplate { template: Template::Three }).unwrap();
    edit(&mut first, MatrixEdit::SetLocked { locked: true }).unwrap();
    first.export_matrix(&file).unwrap();
    first.export_matrix(&file).unwrap(); // saving over a matrix file is fine
    assert!(matches!(first.export_matrix(&path), Err(Error::AlreadyExists)), "a study must never be written over");

    let mut second = Study::create(&folder.path().join("second.hazw"), "Two").unwrap();
    second.import_matrix(&file).unwrap();
    assert_eq!(second.matrix().unwrap(), Matrix::template(Template::Three));
    second.undo().unwrap();
    assert_eq!(second.matrix().unwrap(), Matrix::default());

    for other in ["{}", "not json", r#"{"hazwrightRiskMatrix":1,"matrix":{"cells":[]}}"#] {
        let bad = folder.path().join("bad.hazmatrix");
        std::fs::write(&bad, other).unwrap();
        assert!(second.import_matrix(&bad).is_err(), "{other} was accepted");
    }
}

/// A study made before this version has no extra column and no settings.
#[test]
fn a_study_from_the_first_version_opens_and_gains_the_new_parts() {
    let (_folder, path, mut study) = study();
    let cause = a_cause(&mut study);
    drop(study);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(
        "DELETE FROM record WHERE kind = 'setup';
         DROP TABLE IF EXISTS record_crc;
         ALTER TABLE record DROP COLUMN extra_values;
         UPDATE history SET changes = replace(changes, ',\"values\":{}', '');
         PRAGMA user_version = 1;",
    )
    .unwrap();
    drop(db);

    let study = Study::open(&path).unwrap();
    assert_eq!(study.matrix().unwrap(), Matrix::default());
    let loaded = study.load().unwrap();
    let scenario = reload(&study, &cause.id);
    let parent_cause = reload(&study, scenario.parent.as_deref().unwrap());
    assert_eq!(parent_cause.kind, Kind::Cause);
    assert_eq!(parent_cause.text, "Valve shuts");
    assert_eq!(scenario.values, Values::new());
    // Pre-v4 undo history is cleared on upgrade so legacy steps cannot corrupt the v4 tree.
    assert_eq!(loaded.undo, None);
    assert_eq!(loaded.redo, None);
}
