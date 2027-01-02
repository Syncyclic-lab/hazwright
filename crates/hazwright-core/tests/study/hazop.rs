//! A team building its own HAZOP worksheet.

use hazwright_core::{
    Action, Choice, Column, ColumnType, HazopEdit, HazopSetup, Kind, MatrixEdit, Patch, ProgressBy, ProgressRule,
    Record, Study, standard_setup, value_key,
};

fn study() -> (tempfile::TempDir, Study) {
    let folder = tempfile::tempdir().unwrap();
    let study = Study::create(&folder.path().join("a.hazw"), "A").unwrap();
    (folder, study)
}

fn records(study: &Study, kind: Kind) -> Vec<Record> {
    study.load().unwrap().records.into_iter().filter(|r| r.kind == kind).collect()
}

fn setup(study: &Study) -> HazopSetup {
    let record = records(study, Kind::Setup).into_iter().find(|r| r.id == "setup:hazop").unwrap();
    serde_json::from_str(&record.detail).unwrap()
}

fn columns(study: &mut Study, columns: Vec<Column>) -> hazwright_core::Result<Patch> {
    study.apply(Action::Hazop { edit: HazopEdit::Columns { columns } })
}

fn choice(id: &str, name: &str) -> Choice {
    Choice { id: id.into(), name: name.into(), ..Choice::default() }
}

/// A study with one cause, and an "Owner" and a "Status" column both filled in.
fn filled() -> (tempfile::TempDir, Study, String) {
    let (folder, mut study) = study();
    study
        .apply(Action::AddNode {
            name: "N".into(),
            intent: "".into(),
            deviations: vec!["No flow".into()],
            values: Default::default(),
        })
        .unwrap();
    let deviation = records(&study, Kind::Deviation)[0].id.clone();
    study
        .apply(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation,
            after: None,
            cause: "Pump stops".into(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        })
        .unwrap();
    let cause = records(&study, Kind::Scenario)[0].id.clone();

    let mut all = setup(&study).columns;
    all.push(Column { id: "owner".into(), name: "Owner".into(), ..Column::default() });
    all.push(Column {
        id: "status".into(),
        name: "Status".into(),
        kind: ColumnType::List,
        choices: vec![choice("o", "Open"), choice("d", "Done")],
        ..Column::default()
    });
    columns(&mut study, all).unwrap();
    let values = [(value_key("owner"), "Sam".to_owned()), (value_key("status"), "d".to_owned())];
    study.apply(Action::SetValues { id: cause.clone(), values: values.into() }).unwrap();
    (folder, study, cause)
}

#[test]
fn a_new_study_has_the_four_built_in_columns() {
    let (_folder, study) = study();
    let names: Vec<String> = setup(&study).columns.into_iter().map(|c| c.name).collect();
    assert_eq!(names, ["Cause", "Consequence", "Safeguards", "Recommendations"]);
}

#[test]
fn removing_a_column_removes_its_words_and_undo_brings_both_back() {
    let (_folder, mut study, _cause) = filled();
    let mut kept = setup(&study).columns;
    kept.retain(|c| c.id != "owner");
    columns(&mut study, kept).unwrap();
    let values = records(&study, Kind::Scenario)[0].values.clone();
    assert!(!values.contains_key(&value_key("owner")));
    assert_eq!(values[&value_key("status")], "d");

    study.undo().unwrap();
    assert_eq!(records(&study, Kind::Scenario)[0].values[&value_key("owner")], "Sam");
    assert!(setup(&study).columns.iter().any(|c| c.id == "owner"));
}

#[test]
fn removing_a_choice_clears_the_rows_that_picked_it() {
    let (_folder, mut study, _cause) = filled();
    let mut all = setup(&study).columns;
    all.iter_mut().find(|c| c.id == "status").unwrap().choices.pop();
    columns(&mut study, all).unwrap();
    assert!(!records(&study, Kind::Scenario)[0].values.contains_key(&value_key("status")));
}

#[test]
fn a_change_that_breaks_a_rule_changes_nothing() {
    let (_folder, mut study, _cause) = filled();
    let mut all = setup(&study).columns;
    all.retain(|c| c.id != "cause" && c.id != "owner");
    assert!(columns(&mut study, all).is_err());
    assert_eq!(records(&study, Kind::Scenario)[0].values[&value_key("owner")], "Sam");
}

#[test]
fn a_setup_file_carries_the_layout_to_another_study() {
    let (_folder, from, _cause) = filled();
    let file = from.setup_file().unwrap();
    assert!(!file.contains("Pump stops"), "a setup file holds no study words");

    let (_other, mut to) = study();
    to.apply(Action::UseSetup { json: file }).unwrap();
    assert_eq!(setup(&to), setup(&from));
    assert!(to.apply(Action::UseSetup { json: "{}".into() }).is_err());
    to.undo().unwrap();
    assert_eq!(setup(&to), HazopSetup::default());
}

#[test]
fn a_locked_matrix_refuses_the_whole_setup_file() {
    let (_folder, from, _cause) = filled();
    let file = from.setup_file().unwrap();
    let (_other, mut to) = study();
    to.apply(Action::Matrix { edit: MatrixEdit::SetLocked { locked: true } }).unwrap();
    assert!(to.apply(Action::UseSetup { json: file }).is_err());
    assert_eq!(setup(&to), HazopSetup::default(), "no part is loaded without the rest");
}

#[test]
fn a_new_study_can_start_from_a_setup_file() {
    let (folder, from, _cause) = filled();
    let file = from.setup_file().unwrap();

    let path = folder.path().join("from template.hazw");
    let made = Study::create_with_setup(&path, "From template", &file).unwrap();
    assert_eq!(setup(&made), setup(&from));
    assert_eq!(made.load().unwrap().undo, None, "the template is where the study begins");

    let refused = folder.path().join("refused.hazw");
    assert!(Study::create_with_setup(&refused, "No", "{}").is_err());
    assert!(!refused.exists(), "a bad template leaves no study behind");
}

#[test]
fn every_standard_template_starts_a_study() {
    let folder = tempfile::tempdir().unwrap();
    for hazop in ["equipment", "guideword", "procedure", "blank"] {
        for lopa in ["harm", "release", "sil", "blank"] {
            let file = standard_setup(hazop, lopa).unwrap();
            let path = folder.path().join(format!("{hazop}-{lopa}.hazw"));
            let study = Study::create_with_setup(&path, "T", &file).unwrap();
            // What is saved is what the template says, so every rule accepted it unchanged.
            let chosen: serde_json::Value = serde_json::from_str(&file).unwrap();
            let kept: serde_json::Value = serde_json::from_str(&study.setup_file().unwrap()).unwrap();
            for part in ["hazop", "lopa"] {
                assert_eq!(kept["sections"][part], chosen["sections"][part], "{hazop} {lopa} {part}");
            }
        }
    }
    assert!(standard_setup("equipment", "nothing").is_err());
}

#[test]
fn a_blank_template_starts_empty() {
    let folder = tempfile::tempdir().unwrap();
    let file = standard_setup("blank", "blank").unwrap();
    let study = Study::create_with_setup(&folder.path().join("b.hazw"), "B", &file).unwrap();
    let blank = setup(&study);
    assert!(blank.guidewords.is_empty() && blank.parameters.is_empty());
    assert_eq!(blank.node_types.len(), 1);
    assert!(blank.node_types[0].deviations.is_empty());
}

#[test]
fn the_progress_rule_is_kept_with_the_study_and_undo_takes_it_back() {
    let (folder, mut study, _cause) = filled();
    assert_eq!(setup(&study).progress, ProgressRule::default(), "a new study leaves the choice to the screen");

    let rule = ProgressRule { by: ProgressBy::Column, column: "status".into(), done: vec!["d".into()] };
    study.apply(Action::Hazop { edit: HazopEdit::Progress { rule: rule.clone() } }).unwrap();
    drop(study);
    let mut study = Study::open(&folder.path().join("a.hazw")).unwrap();
    assert_eq!(setup(&study).progress, rule);

    study
        .apply(Action::Hazop {
            edit: HazopEdit::Progress { rule: ProgressRule { by: ProgressBy::Hidden, ..rule.clone() } },
        })
        .unwrap();
    study.undo().unwrap();
    assert_eq!(setup(&study).progress, rule);
    study.undo().unwrap();
    assert_eq!(setup(&study).progress, ProgressRule::default());
}

#[test]
fn a_study_saved_before_the_progress_rule_still_opens() {
    let mut old = serde_json::to_value(HazopSetup::default()).unwrap();
    old.as_object_mut().unwrap().remove("progress");
    let read: HazopSetup = serde_json::from_value(old).unwrap();
    assert_eq!(read, HazopSetup::default());
    // The words the screen sends and reads (ui/src/study/progress.ts).
    let sent = r#"{"change":"progress","rule":{"by":"column","column":"review","done":["valid"]}}"#;
    let edit: HazopEdit = serde_json::from_str(sent).unwrap();
    assert_eq!(serde_json::to_string(&edit).unwrap(), sent);
}

#[test]
fn a_node_keeps_the_type_it_was_made_with() {
    let (_folder, mut study) = study();
    // The screen's words, and an older caller that says nothing about a type.
    for json in [
        r#"{"do":"addNode","name":"P-1","intent":"","deviations":["No flow"],"values":{"node.type":"pump","x":" "}}"#,
        r#"{"do":"addNode","name":"Old","intent":"","deviations":[]}"#,
    ] {
        study.apply(serde_json::from_str(json).unwrap()).unwrap();
    }
    let nodes = records(&study, Kind::Node);
    assert_eq!(nodes[0].values.get("node.type").map(String::as_str), Some("pump"));
    assert_eq!(nodes[0].values.len(), 1, "an empty value is not kept");
    assert!(nodes[1].values.is_empty());

    // Changing the type and adding its deviations is one step to undo.
    let id = nodes[0].id.clone();
    let change = Action::Batch {
        label: "change node type".into(),
        actions: vec![
            Action::SetValues { id: id.clone(), values: [("node.type".to_string(), "line".to_string())].into() },
            Action::AddDeviation { node: id, name: "Leak".into() },
        ],
    };
    study.apply(change).unwrap();
    assert_eq!(records(&study, Kind::Deviation).len(), 2);
    study.undo().unwrap();
    assert_eq!(records(&study, Kind::Deviation).len(), 1);
    assert_eq!(records(&study, Kind::Node)[0].values.get("node.type").map(String::as_str), Some("pump"));
}
