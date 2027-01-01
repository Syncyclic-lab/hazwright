//! The report layout is kept in the study file and travels with it.

use std::collections::BTreeMap;

use hazwright_core::{Action, Picture, ReportEdit, ReportOption, ReportSetup, SectionKind, Slot, Study};

fn new_study(folder: &std::path::Path, name: &str) -> Study {
    Study::create(&folder.join(name), "Study").unwrap()
}

fn layout(study: &Study) -> ReportSetup {
    let records = study.load().unwrap().records;
    let record = records.iter().find(|r| r.id == "setup:report").unwrap();
    serde_json::from_str(&record.detail).unwrap()
}

fn pictures(study: &Study) -> usize {
    study.load().unwrap().records.iter().filter(|r| r.text.starts_with("picture:")).count()
}

fn report(study: &mut Study, edit: ReportEdit) {
    study.apply(Action::Report { edit }).unwrap();
}

fn letterhead() -> Option<Picture> {
    Some(Picture { name: "paper.pdf".into(), mime: "application/pdf".into(), data: "JVBERi0xLjc=".into() })
}

#[test]
fn a_letterhead_that_is_replaced_or_removed_leaves_the_file() {
    let folder = tempfile::tempdir().unwrap();
    let mut study = new_study(folder.path(), "a.hazw");
    report(&mut study, ReportEdit::Picture { slot: Slot::Letterhead, picture: letterhead() });
    report(&mut study, ReportEdit::Picture { slot: Slot::Letterhead, picture: letterhead() });
    assert_eq!(pictures(&study), 1);
    report(&mut study, ReportEdit::Picture { slot: Slot::Letterhead, picture: None });
    assert_eq!(pictures(&study), 0);
    study.undo().unwrap();
    assert_eq!(pictures(&study), 1);
    assert!(layout(&study).letterhead.starts_with("setup:picture:"));
}

#[test]
fn a_logo_must_be_a_picture() {
    let folder = tempfile::tempdir().unwrap();
    let mut study = new_study(folder.path(), "a.hazw");
    let edit = ReportEdit::Picture { slot: Slot::Logo, picture: letterhead() };
    assert!(study.apply(Action::Report { edit }).is_err());
    assert_eq!(pictures(&study), 0);
}

#[test]
fn a_setup_file_carries_the_layout_and_letterhead_but_not_the_client() {
    let folder = tempfile::tempdir().unwrap();
    let mut first = new_study(folder.path(), "a.hazw");
    report(&mut first, ReportEdit::Picture { slot: Slot::Letterhead, picture: letterhead() });
    report(&mut first, ReportEdit::Set { option: ReportOption::Accent, value: "#AA0000".into() });
    report(&mut first, ReportEdit::Detail { key: "client".into(), value: "Secret Client Co".into() });
    let file = first.setup_file().unwrap();
    assert!(!file.contains("Secret Client Co"));

    let second = Study::create_with_setup(&folder.path().join("b.hazw"), "Next", &file).unwrap();
    assert_eq!(layout(&second).accent, "#aa0000");
    assert_eq!(pictures(&second), 1);
    let held = layout(&second).letterhead;
    assert!(second.load().unwrap().records.iter().any(|r| r.id == held));
}

#[test]
fn an_exported_study_keeps_its_report() {
    let folder = tempfile::tempdir().unwrap();
    let mut study = new_study(folder.path(), "a.hazw");
    report(&mut study, ReportEdit::AddSection);
    report(&mut study, ReportEdit::Detail { key: "client".into(), value: "Acme".into() });
    study.save_copy(&folder.path().join("sent.hazw")).unwrap();
    let copy = Study::open(&folder.path().join("sent.hazw")).unwrap();
    assert_eq!(layout(&copy), layout(&study));
    let records = copy.load().unwrap().records;
    let details = &records.iter().find(|r| r.id == "setup:report-details").unwrap().detail;
    assert!(details.contains("Acme"));
}

#[test]
fn a_replaced_layout_cannot_point_at_a_picture_that_is_not_there() {
    let folder = tempfile::tempdir().unwrap();
    let mut study = new_study(folder.path(), "a.hazw");
    let setup = Box::new(ReportSetup { logo: "setup:picture:nowhere".into(), sections: vec![], ..Default::default() });
    report(&mut study, ReportEdit::Replace { setup, pictures: BTreeMap::new() });
    assert_eq!(layout(&study).logo, "");
    assert!(layout(&study).sections.iter().any(|s| s.kind == SectionKind::Hazop));
}
