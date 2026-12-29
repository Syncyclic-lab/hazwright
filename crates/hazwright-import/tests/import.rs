//! The importer against made-up exports (see fixtures/make.py). They imitate the
//! layouts PHA programs produce; they are not files from those programs.

use std::path::{Path, PathBuf};

use hazwright_core::{Kind, Record, Study};
use hazwright_import::{Plan, Preview, Role, create, preview};

fn sample(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

fn read(name: &str) -> Preview {
    preview(&sample(name), None, None).unwrap()
}

fn left_out(preview: &Preview) -> String {
    preview
        .report
        .left_out
        .iter()
        .flat_map(|g| [vec![g.title.clone()], g.lines.clone()].concat())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Makes the study and returns its records.
fn made(name: &str) -> (Vec<Record>, String, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let done = create(&sample(name), None, None, &dir.path().join("Update.hazw"), "Update").unwrap();
    let report = std::fs::read_to_string(&done.report).unwrap();
    assert_eq!(done.opened.undo, None, "the import is how the study begins, not a change to it");
    (done.opened.records, report, dir)
}

fn of(records: &[Record], kind: Kind) -> Vec<&str> {
    records.iter().filter(|r| r.kind == kind).map(|r| r.text.as_str()).collect()
}

#[test]
fn a_workbook_keeps_its_layout_and_every_row() {
    let p = read("worksheet.xlsx");
    let c = &p.report.counts;
    assert_eq!((c.nodes, c.deviations, c.causes, c.safeguards, c.recommendations), (2, 3, 4, 6, 2));
    // The list of actions is not a worksheet, and is written out instead.
    assert!(!p.plan.tables[2].include);
    assert!(left_out(&p).contains("Add standby pump | A. Example | Open"));
    assert!(left_out(&p).contains("Example Chemical Co."));
    assert!(p.report.warnings.iter().any(|w| w.contains("cell comments")));
    // Ratings above the matrix's codes are never guessed.
    let odd = p.ratings.iter().find(|r| r.value == "Very bad").unwrap();
    assert_eq!(odd.level, "");
    assert_eq!(p.rows[2].other.iter().find(|o| o.contains("Very bad")).unwrap(), "S before, as written: Very bad");
    assert_eq!(p.rows[0].node, "1. Feed line from tank T-101");
    assert_eq!(p.rows[0].safeguards, ["Low flow alarm FAL-101", "Operator round", "Standby procedure SOP-7"]);
    assert_eq!(p.rows[1].safeguards, ["Locked-open valve list"]);

    let (records, report, _dir) = made("worksheet.xlsx");
    let mut deviations = of(&records, Kind::Deviation);
    deviations.sort();
    assert_eq!(deviations, ["High pressure", "More flow", "No flow"]);
    let setup = &records.iter().find(|r| r.id == "setup:hazop").unwrap().detail;
    for heading in ["Possible Causes", "Existing Safeguards", "Responsibility", "Review"] {
        assert!(setup.contains(heading), "{heading} is a column");
    }
    let node = records.iter().find(|r| r.kind == Kind::Node).unwrap();
    assert_eq!(node.detail, "Move 20 m3/h of solvent to the reactor");
    let first = records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(first.values["risk.before.l"], "l3");
    assert_eq!(first.values["risk.before.s.people"], "s3");
    assert_eq!(first.values["risk.after.l"], "l2");
    assert!(report.contains("In the file but NOT in the study"));
}

#[test]
fn a_person_can_change_what_a_column_means() {
    let mut plan = read("windows.csv").plan;
    assert_eq!(plan.tables[0].roles[5], Role::Keep);
    plan.tables[0].roles[5] = Role::Skip;
    let p = preview(&sample("windows.csv"), Some(plan), None).unwrap();
    assert!(p.rows[0].other.is_empty());
    assert!(left_out(&p).contains("seen on site"), "what is skipped is still written down");
}

#[test]
fn a_chosen_rating_is_used() {
    let mut plan = read("worksheet.xlsx").plan;
    plan.ratings.severity.insert("very bad".into(), "s5".into());
    let p = preview(&sample("worksheet.xlsx"), Some(plan), None).unwrap();
    assert!(p.rows[2].other.iter().any(|o| o == "Before safeguards: 5C"));
}

#[test]
fn word_web_xml_and_old_character_sets_are_read() {
    let word = read("report.docx");
    assert_eq!(word.rows[0].node, "Storage tank T-200");
    assert_eq!(word.rows[0].safeguards, ["Level alarm LAH-200", "Bund"]);
    assert_eq!(word.rows[1].deviation, "Low level");

    let web = read("web-page.xls");
    assert_eq!(web.format, "web page");
    assert_eq!(web.rows[1].deviation, "Low level");
    assert_eq!(web.rows[1].cause, "Blowdown left open");
    assert_eq!(web.rows[0].safeguards, ["Low water cut-out", "Second pump"]);

    let xml = read("xml-sheet.xml");
    assert_eq!(xml.rows[1].node, "Cooler E-1");
    assert_eq!(xml.rows[1].cause, "Strainer blocked");
    assert_eq!(xml.rows[0].safeguards, ["TAH-1 & trip"]);

    let csv = read("windows.csv");
    assert_eq!(csv.rows[0].consequence, "Loss of 50 °C feed");
    assert!(csv.report.warnings.iter().any(|w| w.contains("Windows text")));
}

#[test]
fn an_open_pha_study_brings_its_matrix_and_lopa() {
    let (records, report, _dir) = made("made-up.opha");
    let matrix = &records.iter().find(|r| r.id == "setup:matrix").unwrap().detail;
    assert!(matrix.contains("Environment") && matrix.contains("Severe"));
    let cause = records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(cause.values["risk.before.s.people"], "s3");
    assert_eq!(cause.values["risk.after.s.c2"], "s3", "the severity is filed under its own type");
    assert_eq!(cause.values["risk.after.l"], "l1");
    assert_eq!(of(&records, Kind::Lopa), ["Reactor R-1: High pressure"]);
    assert_eq!(of(&records, Kind::Layer), ["Relief valve PSV-1"]);
    assert_eq!(of(&records, Kind::Modifier), ["Someone nearby", "Enabling event: Exothermic step running"]);
    let layer = records.iter().find(|r| r.kind == Kind::Layer).unwrap();
    assert_eq!(layer.values["lopa.pfd"], "0.01");
    assert_eq!(layer.values["lopa.check.effective"], "yes");
    for kept in ["Nobody uses this one", "A. Example", "A_New_Field", "Example plant"] {
        assert!(report.contains(kept), "{kept} has no place in a study, so the report must hold it");
    }
}

#[test]
fn files_that_cannot_be_read_say_what_to_do() {
    let dir = tempfile::tempdir().unwrap();
    for (name, content, said) in [
        ("locked.opha", "yLurB9aHapJAirkd8NDAalrm5IsM".repeat(20), "encrypted"),
        ("study.phaw", "\u{1}\u{2}binary".into(), "export"),
        ("report.pdf", "%PDF-1.7".into(), "PDF"),
        ("broken.xlsx", "PK\u{3}\u{4}nonsense".into(), "damaged"),
        ("empty.csv", String::new(), "empty"),
    ] {
        let path = dir.path().join(name);
        std::fs::write(&path, content).unwrap();
        let error = preview(&path, None, None).unwrap_err();
        assert!(error.contains(said), "{name}: {error}");
    }
}

#[test]
fn nothing_is_made_from_a_file_with_nothing_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("list.csv");
    std::fs::write(&list, "No,Item\n1,Pump\n").unwrap();
    let target = dir.path().join("Update.hazw");
    assert!(create(&list, None, None, &target, "Update").is_err());
    assert!(!target.exists());
}

#[test]
fn a_template_gives_the_matrix_and_keeps_its_own_columns() {
    let dir = tempfile::tempdir().unwrap();
    let base = Study::create(&dir.path().join("base.hazw"), "base").unwrap();
    let setup = base.setup_file().unwrap().replace("\"Likely\"", "\"Often\"");
    let target = dir.path().join("Update.hazw");
    let done = create(&sample("worksheet.xlsx"), Some(Plan::default()), Some(&setup), &target, "Update").unwrap();
    let matrix = &done.opened.records.iter().find(|r| r.id == "setup:matrix").unwrap().detail;
    assert!(matrix.contains("Often"));
}

#[test]
fn a_large_workbook_stays_quick() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("large.csv");
    let mut text = String::from("Node,Deviation,Cause,Consequence,Safeguards,Recommendations\n");
    for i in 0..5000 {
        text.push_str(&format!(
            "Node {},Deviation {},Cause {i},Harm {i},Guard {},Fix {}\n",
            i / 500,
            i / 20,
            i % 70,
            i % 30
        ));
    }
    std::fs::write(&path, text).unwrap();
    let start = std::time::Instant::now();
    let done = create(&path, None, None, &dir.path().join("Large.hazw"), "Large").unwrap();
    assert_eq!(done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).count(), 5000);
    println!("5000 causes imported in {:?}", start.elapsed());
    assert!(start.elapsed().as_secs() < 30);
}

#[test]
fn a_rank_the_matrix_already_gives_is_not_kept_twice() {
    let dir = tempfile::tempdir().unwrap();
    let import = |rank: &str| {
        let path = dir.path().join("rank.csv");
        let headings =
            "Node,Deviation,Cause,Severity Before Safeguards,Likelihood Before Safeguards,Risk Rank Before Safeguards";
        std::fs::write(&path, format!("{headings}\nPump,No flow,Trip,3,C,{rank}\n")).unwrap();
        preview(&path, None, None).unwrap()
    };
    // A rank the matrix does not give is kept beside the matrix's own.
    let differs = import("Purple");
    assert!(differs.rows[0].other.iter().any(|o| o == "Risk rank before, as written: Purple"));
    assert!(differs.report.warnings.iter().any(|w| w.starts_with("1 risk rank in the file differs")));
    assert!(!differs.rows[0].other.iter().any(|o| o.contains("Before Safeguards before")));
    let said = differs.report.notes.iter().find_map(|n| n.split("this matrix says ").nth(1)).unwrap();
    let agrees = import(said);
    assert!(!agrees.rows[0].other.iter().any(|o| o.contains("as written")), "{:?}", agrees.rows[0].other);
    assert!(!agrees.report.warnings.iter().any(|w| w.contains("risk rank")));
}
