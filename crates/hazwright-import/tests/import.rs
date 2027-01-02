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
    for heading in ["Possible Causes", "Existing Safeguards", "Review"] {
        assert!(setup.contains(heading), "{heading} is a column");
    }
    // Who is responsible goes with the recommendation, not in a column beside it.
    assert!(!setup.contains("Responsibility"));
    let pump = records.iter().find(|r| r.text == "Add standby pump").unwrap();
    assert_eq!(pump.values["owner"], "A. Example");
    assert_eq!(p.rows[0].recommendation_tracking, ["Owner: A. Example"]);
    let node = records.iter().find(|r| r.kind == Kind::Node).unwrap();
    assert_eq!(node.detail, "Move 20 m3/h of solvent to the reactor");
    let first = records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(first.values["risk.before.l"], "l3");
    assert_eq!(first.values["risk.before.s.people"], "s3");
    assert_eq!(first.values["risk.after.l"], "l2");
    assert!(report.contains("In the file but NOT in the study"));
}

/// Reads a made-up sheet with one row for each list of cells.
fn read_csv(rows: &[&[&str]]) -> Preview {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sheet.csv");
    let quoted = |cell: &&str| format!("\"{cell}\"");
    let lines: Vec<String> = rows.iter().map(|row| row.iter().map(quoted).collect::<Vec<_>>().join(",")).collect();
    std::fs::write(&path, lines.join("\r\n")).unwrap();
    preview(&path, None, None).unwrap()
}

#[test]
fn the_numbers_of_a_list_come_off_and_figures_stay() {
    let p = read_csv(&[
        &["Deviation", "Cause", "Consequence", "Safeguards", "Recommendations"],
        &[
            "No flow",
            "Pump stops",
            "Starves",
            "1. Flow alarm\n2. Operator round",
            "3) Add a trip\n4) 2 operators on shift",
        ],
        &[
            "More flow",
            "Valve opens",
            "Overfills",
            "2 operators\n1.5 bar relief valve",
            "1. Add a trip\nFit 2. stage seal",
        ],
        &["Less flow", "Strainer", "Starves", "1. Flow alarm\n3. Drain", "P-101 standby"],
    ]);
    assert_eq!(p.rows[0].safeguards, ["Flow alarm", "Operator round"]);
    assert_eq!(p.rows[0].recommendations, ["Add a trip", "2 operators on shift"]);
    assert_eq!(p.rows[1].safeguards, ["2 operators", "1.5 bar relief valve"]);
    assert_eq!(p.rows[1].recommendations, ["1. Add a trip", "Fit 2. stage seal"]);
    assert_eq!(p.rows[2].safeguards, ["1. Flow alarm", "3. Drain"]);
    assert_eq!(p.rows[2].recommendations, ["P-101 standby"]);
    assert!(p.report.notes.iter().any(|n| n.contains("taken off the words")));
}

#[test]
fn owner_due_date_and_status_go_to_each_recommendation() {
    let p = read_csv(&[
        &["Deviation", "Cause", "Consequence", "Recommendations", "Resp.", "Due", "Status"],
        &["No flow", "Pump stops", "Starves", "Add a trip\nTest it", "Operations", "15/03/2027", "open"],
        &[
            "More flow",
            "Valve opens",
            "Overfills",
            "Fit a seal\nDrain it",
            "1. Maintenance\n2. Site lead",
            "4/5/2027\n1 Jun 2027",
            "in-progress",
        ],
        &["Less flow", "Strainer", "Starves", "Clean it", "", "next turnaround", "Closed"],
        &["High level", "Trip fails", "Overfills", "Clean it", "Operations", "", "Open"],
        &["Low level", "Leak", "Spill", "", "Nobody", "", ""],
    ]);
    use Role::*;
    let track = [RecommendationOwner, RecommendationDue, RecommendationStatus];
    assert_eq!(p.plan.tables[0].roles[4..], track);
    let both = "Owner: Operations, Due: 2027-03-15, Status: Open";
    assert_eq!(p.rows[0].recommendation_tracking, [both, both]);
    assert_eq!(
        p.rows[1].recommendation_tracking,
        [
            "Owner: Maintenance, Due: 2027-05-04, Status: In Progress",
            "Owner: Site lead, Due: 2027-06-01, Status: In Progress"
        ]
    );
    // Words that are not a day stay in view, and a second answer never goes unsaid.
    assert!(p.rows[2].other.contains(&"Due, as written: next turnaround".to_owned()));
    assert!(p.report.warnings.iter().any(|w| w.starts_with("1 due date could not be read")));
    assert_eq!(p.rows[3].recommendation_tracking, ["Owner: Operations, Status: Closed"]);
    assert!(left_out(&p).contains("Status: Open (kept: Closed)"));
    assert!(left_out(&p).contains("Resp.: Nobody"));
}

#[test]
fn a_date_that_could_be_two_days_is_kept_as_written() {
    let p = read_csv(&[
        &["Deviation", "Cause", "Consequence", "Recommendations", "Due date"],
        &["No flow", "Pump stops", "Starves", "Add a trip", "04/05/2027"],
    ]);
    assert_eq!(p.rows[0].recommendation_tracking, [""]);
    assert!(p.rows[0].other.contains(&"Due date, as written: 04/05/2027".to_owned()));
}

#[test]
fn the_review_column_stands_first_with_an_answer_for_each_consequence() {
    for name in ["worksheet.xlsx", "made-up.opha"] {
        let (records, _, _dir) = made(name);
        let setup = &records.iter().find(|r| r.id == "setup:hazop").unwrap().detail;
        let setup: hazwright_core::HazopSetup = serde_json::from_str(setup).unwrap();
        assert_eq!((setup.columns[0].id.as_str(), setup.columns[0].per_row), ("review", true), "{name}");
        assert!(!setup.is_cause_value("col.review"));
    }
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

/// Minimal stored (uncompressed) zip builder so tests can craft .docx/.xlsx fixtures.
fn store_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &byte in data {
            crc ^= byte as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
            }
        }
        !crc
    }
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let name_bytes = name.as_bytes();
        let len = data.len() as u32;
        let crc = crc32(data);
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // store
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn crafted_spreadsheet_xml_is_safely_refused() {
    let dir = tempfile::tempdir().unwrap();
    let header = r#"<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Bomb"><Table>"#;
    let footer = "</Table></Worksheet></Workbook>";

    // Huge row index + MergeDown that used to allocate 110k rows × 1000 Strings.
    let merge_bomb = format!(
        r#"{header}<Row ss:Index="100000"><Cell ss:Index="1000" ss:MergeDown="10000"><Data>x</Data></Cell></Row>{footer}"#
    );
    let path = dir.path().join("merge-bomb.xml");
    std::fs::write(&path, merge_bomb).unwrap();
    let err = preview(&path, None, None).unwrap_err();
    assert!(err.contains("too many rows or columns"), "{err}");

    // Single cell at column 1000 merged down 5000 rows exceeds the total cell budget (2M).
    let cell_bomb = format!(
        r#"{header}<Row ss:Index="1"><Cell ss:Index="1000" ss:MergeDown="5000"><Data>x</Data></Cell></Row>{footer}"#
    );
    let path = dir.path().join("cell-bomb.xml");
    std::fs::write(&path, cell_bomb).unwrap();
    let err = preview(&path, None, None).unwrap_err();
    assert!(err.contains("too many rows or columns"), "{err}");

    // Row index past MOST_ROWS with data is refused cleanly without allocating rows.
    let row_bomb = format!(r#"{header}<Row ss:Index="500000"><Cell><Data>x</Data></Cell></Row>{footer}"#);
    let path = dir.path().join("row-bomb.xml");
    std::fs::write(&path, row_bomb).unwrap();
    let err = preview(&path, None, None).unwrap_err();
    assert!(err.contains("too many rows or columns"), "{err}");
}

#[test]
fn nested_word_table_does_not_steal_outer_paragraphs() {
    let dir = tempfile::tempdir().unwrap();
    let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Node: Reactor R-101</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Deviation</w:t></w:r></w:p></w:tc>
        <w:tc>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Inner A</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Inner B</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>"#;
    let docx = store_zip(&[("word/document.xml", xml.as_bytes())]);
    let path = dir.path().join("nested.docx");
    std::fs::write(&path, docx).unwrap();

    let source = hazwright_import::read(&path).unwrap();
    let hazwright_import::Source::Tables { tables, .. } = source else { panic!("expected tables") };
    assert_eq!(tables.len(), 2);
    // Inner table must NOT have stolen the outer heading paragraph.
    let inner = tables.iter().find(|t| t.rows.iter().any(|r| r.iter().any(|c| c == "Inner A"))).unwrap();
    assert!(
        !inner.rows.iter().flatten().any(|c| c.contains("Reactor R-101")),
        "inner table stole outer paragraph: {:?}",
        inner.rows
    );
    // Outer table MUST still have the heading paragraph.
    let outer = tables.iter().find(|t| t.rows.iter().any(|r| r.iter().any(|c| c == "Deviation"))).unwrap();
    assert!(
        outer.rows.iter().flatten().any(|c| c.contains("Reactor R-101")),
        "outer table lost its heading paragraph: {:?}",
        outer.rows
    );
}

#[test]
fn nested_numbered_list_word_table_flattens_into_parent_cell() {
    let dir = tempfile::tempdir().unwrap();
    let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Deviations</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Causes</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Effective Safeguards</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>1.</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>No flow</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
        <w:tc>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>1.</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Valve shut</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
        <w:tc>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>1.</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Flow alarm</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>2.</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Operator rounds</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>"#;
    let docx = store_zip(&[("word/document.xml", xml.as_bytes())]);
    let path = dir.path().join("phapro_nested.docx");
    std::fs::write(&path, docx).unwrap();

    let prev = preview(&path, None, None).unwrap();
    assert_eq!(prev.tables.len(), 1);
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].deviation, "No flow");
    assert_eq!(prev.rows[0].cause, "Valve shut");
    assert_eq!(prev.rows[0].safeguards, ["Flow alarm", "Operator rounds"]);
}

#[test]
fn delimiter_detection_works_for_csv_tsv_and_semicolon() {
    let dir = tempfile::tempdir().unwrap();
    let cases = [
        ("comma.csv", "Node,Deviation,Cause\nPump,No flow,Trip\n"),
        ("semi.csv", "Node;Deviation;Cause\nPump;No flow;Trip\n"),
        ("tab.tsv", "Node\tDeviation\tCause\nPump\tNo flow\tTrip\n"),
    ];
    for (name, body) in cases {
        let path = dir.path().join(name);
        std::fs::write(&path, body).unwrap();
        let p = preview(&path, None, None).unwrap();
        assert_eq!(p.rows.len(), 1, "{name}");
        assert_eq!(p.rows[0].node, "Pump", "{name}");
        assert_eq!(p.rows[0].deviation, "No flow", "{name}");
        assert_eq!(p.rows[0].cause, "Trip", "{name}");
    }
}

#[cfg(unix)]
#[test]
fn failed_report_write_does_not_claim_report_exists() {
    let dir = tempfile::tempdir().unwrap();
    let csv = dir.path().join("simple.csv");
    std::fs::write(&csv, "Node,Deviation,Cause,Extra\nPump,No flow,Trip,note\n").unwrap();
    let target = dir.path().join("Study.hazw");
    let report_path = dir.path().join("Study import report.txt");
    // Point at a missing directory so `path.exists()` is false and `fs::write` fails.
    std::os::unix::fs::symlink("/no-such-hazwright-dir/report.txt", &report_path).unwrap();

    let done = create(&csv, None, None, &target, "Study").unwrap();
    let notice = done.opened.notice.unwrap_or_default();
    assert!(!notice.contains("lists what to look at"), "misleading notice: {notice}");
    assert!(notice.contains("could not be written"), "expected failure notice: {notice}");
}

fn build_test_xlsx(sheets: &[(&str, Vec<Vec<&str>>)], include_hazwright_props: bool) -> Vec<u8> {
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    let xml_esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut w = zip::ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let mut write_file = |name: &str, body: &str| {
            w.start_file(name, opts).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        };

        let sheet_overrides: String = (1..=sheets.len())
            .map(|i| {
                format!(
                    r#"<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
                )
            })
            .collect();
        write_file(
            "[Content_Types].xml",
            &format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
{sheet_overrides}
</Types>"#
            ),
        );
        write_file(
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#,
        );
        if include_hazwright_props {
            write_file(
                "docProps/app.xml",
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Hazwright</Application></Properties>"#,
            );
            write_file(
                "docProps/core.xml",
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Hazwright</dc:creator></cp:coreProperties>"#,
            );
        }
        let sheet_elems: String = sheets
            .iter()
            .enumerate()
            .map(|(i, (name, _))| {
                format!(r#"<sheet name="{}" sheetId="{}" r:id="rId{}"/>"#, xml_esc(name), i + 1, i + 1)
            })
            .collect();
        write_file(
            "xl/workbook.xml",
            &format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>{sheet_elems}</sheets></workbook>"#
            ),
        );
        let rel_elems: String = (1..=sheets.len())
            .map(|i| {
                format!(
                    r#"<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>"#
                )
            })
            .collect();
        write_file(
            "xl/_rels/workbook.xml.rels",
            &format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rel_elems}</Relationships>"#
            ),
        );
        for (idx, (_, rows)) in sheets.iter().enumerate() {
            let mut body = String::from(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
            );
            for (r_idx, row) in rows.iter().enumerate() {
                let rn = r_idx + 1;
                body.push_str(&format!(r#"<row r="{rn}">"#));
                for (c_idx, val) in row.iter().enumerate() {
                    if val.is_empty() {
                        continue;
                    }
                    let col = char::from(b'A' + c_idx as u8);
                    body.push_str(&format!(r#"<c r="{col}{rn}" t="inlineStr"><is><t>{}</t></is></c>"#, xml_esc(val)));
                }
                body.push_str("</row>");
            }
            body.push_str("</sheetData></worksheet>");
            write_file(&format!("xl/worksheets/sheet{}.xml", idx + 1), &body);
        }
        w.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn hazwright_excel_export_reimports_cleanly_with_exact_nodes_names_and_ratings() {
    let sheets = vec![
        (
            "Summary",
            vec![
                vec!["Feed Unit HAZOP"],
                vec!["Study details", "Value"],
                vec!["Exported by", "Hazwright"],
                vec!["Nodes", "2"],
            ],
        ),
        (
            "Action Register",
            vec![
                vec!["Ref", "Recommendation", "Linked Cause Refs", "Cause Count", "Nodes"],
                vec!["R1", "Install high-pressure trip", "1.1.1", "1", "Feed pump P-101"],
            ],
        ),
        (
            "HAZOP",
            vec![
                vec![
                    "Node",
                    "Deviation",
                    "Cause Ref",
                    "Cause",
                    "Consequence",
                    "Before safeguards",
                    "Safeguards",
                    "After safeguards",
                    "Recommendations",
                    "LOPA Notes",
                ],
                vec![
                    "1. Feed pump P-101",
                    "1.1 No flow",
                    "1.1.1",
                    "Discharge valve fails closed",
                    "Pump deadhead and seal failure",
                    "4D High",
                    "S1  Low flow alarm FAL-101\nS2  Operator rounds",
                    "4B Medium",
                    "R1  Install high-pressure trip",
                    "LOPA 1: Target met",
                ],
                vec![
                    "2. Reactor R-201",
                    "2.1 High pressure",
                    "2.1.1",
                    "Cooling water loss",
                    "Runaway exotherm",
                    "5D Extreme",
                    "S3  Relief valve PSV-201",
                    "5A Medium",
                    "",
                    "",
                ],
            ],
        ),
        (
            "LOPA",
            vec![
                vec!["Sheet #", "Title", "Linked Cause Ref", "Consequence", "Severity", "Initiating Event"],
                vec!["1", "Pump deadhead", "1.1.1", "Seal failure", "4 Major", "Valve fails closed"],
            ],
        ),
        (
            "Safeguards",
            vec![
                vec!["Ref", "Safeguard", "Cause Count", "Linked Cause Refs", "Nodes"],
                vec!["S1", "Low flow alarm FAL-101", "1", "1.1.1", "Feed pump P-101"],
            ],
        ),
    ];

    let dir = tempfile::tempdir().unwrap();
    // Test both with OOXML Hazwright props AND without them (simulating Excel re-save keeping Summary marker).
    for (label, with_props) in [("with-props", true), ("resaved-excel", false)] {
        let xlsx_path = dir.path().join(format!("hazwright-{label}.xlsx"));
        std::fs::write(&xlsx_path, build_test_xlsx(&sheets, with_props)).unwrap();

        let p = preview(&xlsx_path, None, None).unwrap();
        // Only the HAZOP sheet (index 2) is included; LOPA, Action Register, Safeguards, Summary are skipped.
        assert_eq!(p.plan.tables.iter().map(|t| t.include).collect::<Vec<_>>(), [false, false, true, false, false]);
        assert_eq!(p.report.counts.nodes, 2, "{label}: 2-node study must stay 2 nodes");
        assert_eq!(p.report.counts.deviations, 2, "{label}");
        assert_eq!(p.report.counts.causes, 2, "{label}");

        // List numbers ("1. ", "1.1 ") and item refs ("S1  ", "R1  ") are stripped cleanly.
        assert_eq!(p.rows[0].node, "Feed pump P-101", "{label}");
        assert_eq!(p.rows[0].deviation, "No flow", "{label}");
        assert_eq!(p.rows[0].safeguards, ["Low flow alarm FAL-101", "Operator rounds"], "{label}");
        assert_eq!(p.rows[0].recommendations, ["Install high-pressure trip"], "{label}");
        assert_eq!(p.rows[1].node, "Reactor R-201", "{label}");
        assert_eq!(p.rows[1].deviation, "High pressure", "{label}");

        // Note explains LOPA sheets are not imported from Excel and "Export study file" is the full copy.
        assert!(
            p.report.notes.iter().any(|n| n.contains("LOPA") && n.contains("Export study file")),
            "{label}: missing LOPA / Export study file note: {:?}",
            p.report.notes
        );
        assert!(
            p.report.warnings.iter().any(|w| w.contains("LOPA") && w.contains("Export study file")),
            "{label}: missing LOPA / Export study file warning: {:?}",
            p.report.warnings
        );

        // Full study creation preserves matched matrix ratings (not plain words).
        let target = dir.path().join(format!("roundtrip-{label}.hazw"));
        let done = create(&xlsx_path, None, None, &target, "Roundtrip").unwrap();
        let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
        assert_eq!(scenarios.len(), 2, "{label}");
        assert_eq!(scenarios[0].values.get("risk.before.s.people").map(String::as_str), Some("s4"));
        assert_eq!(scenarios[0].values.get("risk.before.l").map(String::as_str), Some("l4"));
        assert_eq!(scenarios[0].values.get("risk.after.s.people").map(String::as_str), Some("s4"));
        assert_eq!(scenarios[0].values.get("risk.after.l").map(String::as_str), Some("l2"));
        assert_eq!(scenarios[1].values.get("risk.before.s.people").map(String::as_str), Some("s5"));
        assert_eq!(scenarios[1].values.get("risk.before.l").map(String::as_str), Some("l4"));
        assert_eq!(scenarios[1].values.get("risk.after.s.people").map(String::as_str), Some("s5"));
        assert_eq!(scenarios[1].values.get("risk.after.l").map(String::as_str), Some("l1"));

        // Neither "Cause Ref" nor "LOPA Notes" is added as a custom column.
        let setup_json = &done.opened.records.iter().find(|r| r.id == "setup:hazop").unwrap().detail;
        assert!(!setup_json.contains("Cause Ref"), "{label}: Cause Ref must not be a custom column: {setup_json}");
        assert!(!setup_json.contains("LOPA Notes"), "{label}: LOPA Notes must not be a custom column: {setup_json}");
    }
}

type MergedSheet<'a> = (&'a str, Vec<Vec<&'a str>>, Vec<&'a str>);

fn build_test_xlsx_with_merges(sheets: &[MergedSheet<'_>], include_hazwright_props: bool) -> Vec<u8> {
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    let xml_esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut w = zip::ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let mut write_file = |name: &str, body: &str| {
            w.start_file(name, opts).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        };

        let sheet_overrides: String = (1..=sheets.len())
            .map(|i| {
                format!(
                    r#"<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
                )
            })
            .collect();
        write_file(
            "[Content_Types].xml",
            &format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
{sheet_overrides}
</Types>"#
            ),
        );
        write_file(
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#,
        );
        if include_hazwright_props {
            write_file(
                "docProps/app.xml",
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Hazwright</Application></Properties>"#,
            );
            write_file(
                "docProps/core.xml",
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Hazwright</dc:creator></cp:coreProperties>"#,
            );
        }
        let sheet_elems: String = sheets
            .iter()
            .enumerate()
            .map(|(i, (name, _, _))| {
                format!(r#"<sheet name="{}" sheetId="{}" r:id="rId{}"/>"#, xml_esc(name), i + 1, i + 1)
            })
            .collect();
        write_file(
            "xl/workbook.xml",
            &format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>{sheet_elems}</sheets></workbook>"#
            ),
        );
        let rel_elems: String = (1..=sheets.len())
            .map(|i| {
                format!(
                    r#"<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>"#
                )
            })
            .collect();
        write_file(
            "xl/_rels/workbook.xml.rels",
            &format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rel_elems}</Relationships>"#
            ),
        );
        for (idx, (_, rows, merges)) in sheets.iter().enumerate() {
            let mut body = String::from(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
            );
            for (r_idx, row) in rows.iter().enumerate() {
                let rn = r_idx + 1;
                body.push_str(&format!(r#"<row r="{rn}">"#));
                for (c_idx, val) in row.iter().enumerate() {
                    if val.is_empty() {
                        continue;
                    }
                    let col = char::from(b'A' + c_idx as u8);
                    body.push_str(&format!(r#"<c r="{col}{rn}" t="inlineStr"><is><t>{}</t></is></c>"#, xml_esc(val)));
                }
                body.push_str("</row>");
            }
            body.push_str("</sheetData>");
            if !merges.is_empty() {
                body.push_str(&format!(r#"<mergeCells count="{}">"#, merges.len()));
                for m in merges {
                    body.push_str(&format!(r#"<mergeCell ref="{m}"/>"#));
                }
                body.push_str("</mergeCells>");
            }
            body.push_str("</worksheet>");
            write_file(&format!("xl/worksheets/sheet{}.xml", idx + 1), &body);
        }
        w.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn csv_blank_cause_cell_creates_subrows_under_single_cause() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("multi.csv");
    std::fs::write(
        &path,
        "Node,Deviation,Cause,Equipment Tag,Consequence,S,L,Safeguards,Notes\n\
         Feed Pump,No flow,Level transmitter reads low,LT-101,Drum overfills,4,D,High level alarm,First note\n\
         ,,,,Relief valve lifts to flare,3,C,Trip,Second note\n\
         ,,Outlet valve fails closed,XV-102,Pump deadhead,4,C,Low flow alarm,Third note\n",
    )
    .unwrap();

    let p = preview(&path, None, None).unwrap();
    assert_eq!(p.report.counts.causes, 2);
    assert_eq!(p.report.counts.consequences, 3);
    assert_eq!(p.rows.len(), 3);
    assert_eq!(
        (p.rows[0].cause.as_str(), p.rows[0].letter.as_str(), p.rows[0].span, p.rows[0].same_cause),
        ("Level transmitter reads low", "a", 2, false)
    );
    assert_eq!(
        (p.rows[1].cause.as_str(), p.rows[1].letter.as_str(), p.rows[1].span, p.rows[1].same_cause),
        ("Level transmitter reads low", "b", 0, true)
    );
    assert_eq!(
        (p.rows[2].cause.as_str(), p.rows[2].letter.as_str(), p.rows[2].span, p.rows[2].same_cause),
        ("Outlet valve fails closed", "", 1, false)
    );

    let done = create(&path, None, None, &dir.path().join("Multi.hazw"), "Multi").unwrap();
    let report = std::fs::read_to_string(&done.report).unwrap();
    assert!(report.contains("2 causes, 3 consequences"), "report should say N causes, M consequences:\n{report}");
    assert!(
        done.opened.notice.as_deref().unwrap_or("").contains("2 causes, 3 consequences"),
        "notice: {:?}",
        done.opened.notice
    );

    let causes: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(causes.len(), 2);
    assert_eq!(scenarios.len(), 3);
    assert_eq!(causes[0].text, "Level transmitter reads low");
    assert_eq!(causes[1].text, "Outlet valve fails closed");
    // Every scenario has empty text and points at its parent cause.
    assert!(scenarios.iter().all(|s| s.text.is_empty()));
    let c0_scens: Vec<_> = scenarios.iter().filter(|s| s.parent.as_deref() == Some(causes[0].id.as_str())).collect();
    let c1_scens: Vec<_> = scenarios.iter().filter(|s| s.parent.as_deref() == Some(causes[1].id.as_str())).collect();
    assert_eq!(c0_scens.len(), 2);
    assert_eq!(c1_scens.len(), 1);
    assert_eq!(c0_scens[0].detail, "Drum overfills");
    assert_eq!(c0_scens[1].detail, "Relief valve lifts to flare");
    assert_eq!(c1_scens[0].detail, "Pump deadhead");

    // Cause-side column ("Equipment Tag", left of Consequence) sits on Kind::Cause;
    // consequence-side column ("Notes", right of Consequence) and ratings sit on Kind::Scenario.
    let setup: hazwright_core::HazopSetup =
        serde_json::from_str(&done.opened.records.iter().find(|r| r.id == "setup:hazop").unwrap().detail).unwrap();
    let eq_col = setup.columns.iter().find(|c| c.name == "Equipment Tag").unwrap();
    let notes_col = setup.columns.iter().find(|c| c.name == "Notes").unwrap();
    let eq_key = hazwright_core::value_key(&eq_col.id);
    let notes_key = hazwright_core::value_key(&notes_col.id);
    assert_eq!(causes[0].values.get(&eq_key).map(String::as_str), Some("LT-101"));
    assert!(!c0_scens[0].values.contains_key(&eq_key));
    assert!(!c0_scens[1].values.contains_key(&eq_key));
    assert_eq!(c0_scens[0].values.get(&notes_key).map(String::as_str), Some("First note"));
    assert_eq!(c0_scens[1].values.get(&notes_key).map(String::as_str), Some("Second note"));
    assert_eq!(c0_scens[0].values.get("risk.before.s.people").map(String::as_str), Some("s4"));
    assert_eq!(c0_scens[1].values.get("risk.before.s.people").map(String::as_str), Some("s3"));
}

#[test]
fn hazwright_excel_export_round_trips_merged_multi_consequence_causes_without_extra_columns() {
    let dir = tempfile::tempdir().unwrap();
    // Exact layout agreed with export-xlsx.ts: No. + Cause + cause-side col vertically merged;
    // multi-consequence rows prefixed "a. " / "b. "; single-consequence row unprefixed;
    // two causes with identical wording separated by different No. ("1.1.2" vs "1.1.3").
    let sheets = vec![
        ("Summary", vec![vec!["Study details", "Value"], vec!["Exported by", "Hazwright"]], vec![]),
        (
            "HAZOP",
            vec![
                vec![
                    "Node",
                    "Deviation",
                    "No.",
                    "Cause",
                    "Equipment Tag",
                    "Consequence",
                    "Before safeguards",
                    "Safeguards",
                    "After safeguards",
                    "Recommendations",
                    "Notes",
                ],
                vec![
                    "1. Separator V-101",
                    "1.1 High level",
                    "1.1.1",
                    "Level transmitter reads low",
                    "LT-101",
                    "a. Drum overfills",
                    "4D High",
                    "S1  High level alarm\nS2  High level trip",
                    "2C Low",
                    "R1  Verify trip test interval",
                    "Check alarm setpoint",
                ],
                vec![
                    "1. Separator V-101",
                    "1.1 High level",
                    "",
                    "",
                    "",
                    "b. Relief valve lifts to flare",
                    "3C Medium",
                    "S2  High level trip",
                    "2B Low",
                    "",
                    "Flare header sized",
                ],
                vec![
                    "1. Separator V-101",
                    "1.1 High level",
                    "1.1.2",
                    "Outlet valve fails closed",
                    "XV-102",
                    "a. Literal prefix on single consequence",
                    "4C High",
                    "S1  High level alarm",
                    "3C Medium",
                    "",
                    "",
                ],
                vec![
                    "1. Separator V-101",
                    "1.1 High level",
                    "1.1.3",
                    "Outlet valve fails closed",
                    "XV-103",
                    "Second distinct cause with same wording",
                    "3B Low",
                    "",
                    "",
                    "",
                    "",
                ],
            ],
            // Vertical merges for cause 1.1.1 across rows 2 and 3 (C=No., D=Cause, E=Equipment Tag)
            vec!["C2:C3", "D2:D3", "E2:E3"],
        ),
    ];

    let xlsx_path = dir.path().join("hazwright-subrows.xlsx");
    std::fs::write(&xlsx_path, build_test_xlsx_with_merges(&sheets, true)).unwrap();

    let mut plan = preview(&xlsx_path, None, None).unwrap().plan;
    plan.review_column = false;
    let done = create(&xlsx_path, Some(plan), None, &dir.path().join("Roundtrip.hazw"), "Roundtrip").unwrap();

    let causes: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(causes.len(), 3, "expected 3 causes (1.1.1, 1.1.2, 1.1.3)");
    assert_eq!(scenarios.len(), 4, "expected 4 consequences total");
    assert_eq!(causes[0].text, "Level transmitter reads low");
    assert_eq!(causes[1].text, "Outlet valve fails closed");
    assert_eq!(causes[2].text, "Outlet valve fails closed");

    // Multi-consequence cause 1.1.1 has 2 scenarios with "a. "/"b. " stripped cleanly.
    let c0_scens: Vec<_> = scenarios.iter().filter(|s| s.parent.as_deref() == Some(causes[0].id.as_str())).collect();
    assert_eq!(c0_scens.len(), 2);
    assert_eq!(c0_scens[0].detail, "Drum overfills");
    assert_eq!(c0_scens[1].detail, "Relief valve lifts to flare");
    assert_eq!(c0_scens[0].values.get("risk.before.s.people").map(String::as_str), Some("s4"));
    assert_eq!(c0_scens[0].values.get("risk.before.l").map(String::as_str), Some("l4"));
    assert_eq!(c0_scens[1].values.get("risk.before.s.people").map(String::as_str), Some("s3"));
    assert_eq!(c0_scens[1].values.get("risk.before.l").map(String::as_str), Some("l3"));

    // Single-consequence cause 1.1.2 preserves literal "a. ..." text!
    let c1_scens: Vec<_> = scenarios.iter().filter(|s| s.parent.as_deref() == Some(causes[1].id.as_str())).collect();
    assert_eq!(c1_scens.len(), 1);
    assert_eq!(c1_scens[0].detail, "a. Literal prefix on single consequence");

    // No "No.", "Cause Ref", or "LOPA Notes" custom columns added; Equipment Tag is on Cause, Notes on Scenario.
    let setup: hazwright_core::HazopSetup =
        serde_json::from_str(&done.opened.records.iter().find(|r| r.id == "setup:hazop").unwrap().detail).unwrap();
    let names: Vec<&str> = setup.columns.iter().map(|c| c.name.as_str()).collect();
    assert!(!names.iter().any(|n| matches!(*n, "No." | "Cause Ref" | "LOPA Notes")), "unexpected columns: {names:?}");
    let eq_col = setup.columns.iter().find(|c| c.name == "Equipment Tag").unwrap();
    assert_eq!(causes[0].values.get(&hazwright_core::value_key(&eq_col.id)).map(String::as_str), Some("LT-101"));
    assert_eq!(causes[1].values.get(&hazwright_core::value_key(&eq_col.id)).map(String::as_str), Some("XV-102"));
    assert_eq!(causes[2].values.get(&hazwright_core::value_key(&eq_col.id)).map(String::as_str), Some("XV-103"));
}

#[test]
fn word_vmerge_and_blank_cause_cells_emit_multi_consequence_causes() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Node: 1. Feed Drum</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Deviation</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Cause</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Consequence</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Safeguards</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>High level</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Level transmitter sticks low</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Drum overfills</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>LAHH-101</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Liquid carryover to flare</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>KO drum</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Relief valve lifts</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>PSV-101</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>"#;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("merged.docx");
    std::fs::write(&path, store_zip(&[("word/document.xml", xml.as_bytes())])).unwrap();

    let p = preview(&path, None, None).unwrap();
    assert_eq!(p.report.counts.causes, 1);
    assert_eq!(p.report.counts.consequences, 3);
    assert_eq!(p.rows.len(), 3);
    assert_eq!(p.rows[0].letter, "a");
    assert_eq!(p.rows[1].letter, "b");
    assert_eq!(p.rows[2].letter, "c");
    assert_eq!(p.rows[0].span, 3);
    assert!(!p.rows[0].same_cause && p.rows[1].same_cause && p.rows[2].same_cause);
}

#[test]
fn openpha_cause_with_multiple_consequences_emits_one_cause_and_multiple_scenarios() {
    let opha = r#"{
      "Nodes": [{
        "ID": "n1",
        "Node_Description": "Reactor R-1",
        "Deviations": [{
          "ID": "d1",
          "Deviation": "High pressure",
          "Causes": [{
            "ID": "c1",
            "Cause": "Cooling water fails",
            "Consequences": [
              { "ID": "q1", "Consequence": "Relief valve lifts", "Safeguard_IDs": ["s1"] },
              { "ID": "q2", "Consequence": "Vessel rupture", "Safeguard_IDs": ["s2"] }
            ]
          }]
        }]
      }],
      "Safeguards": [
        { "ID": "s1", "Safeguard": "PSV-101" },
        { "ID": "s2", "Safeguard": "SIS-101" }
      ]
    }"#;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("multi.opha");
    std::fs::write(&path, opha).unwrap();

    let p = preview(&path, None, None).unwrap();
    assert_eq!(p.report.counts.causes, 1);
    assert_eq!(p.report.counts.consequences, 2);
    let done = create(&path, None, None, &dir.path().join("Opha.hazw"), "Opha").unwrap();
    let causes: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(causes.len(), 1);
    assert_eq!(scenarios.len(), 2);
    assert_eq!(causes[0].text, "Cooling water fails");
    assert!(scenarios.iter().all(|s| s.text.is_empty() && s.parent.as_deref() == Some(causes[0].id.as_str())));
    assert_eq!(scenarios[0].detail, "Relief valve lifts");
    assert_eq!(scenarios[1].detail, "Vessel rupture");
}

#[test]
fn real_hazwright_excel_export_round_trips_categories_node_fields_empty_deviations_and_subrows() {
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/hazwright-roundtrip.xlsx");
    let plan = hazwright_import::Plan { review_column: false, ..Default::default() };

    let p = preview(&fixture, Some(plan.clone()), None).unwrap();
    assert_eq!(p.report.counts.nodes, 1, "expected 1 node, got {:?}", p.report.counts);
    assert_eq!(p.report.counts.deviations, 2, "expected 2 deviations, got {:?}", p.report.counts);
    assert_eq!(
        p.report.counts.causes, 1,
        "expected 1 cause (empty deviation must not create a cause), got {:?}",
        p.report.counts
    );
    assert_eq!(p.report.counts.consequences, 2, "expected 2 consequences, got {:?}", p.report.counts);

    let dir = tempfile::tempdir().unwrap();
    let done = create(&fixture, Some(plan), None, &dir.path().join("Roundtrip.hazw"), "Roundtrip").unwrap();
    let records = &done.opened.records;

    let matrix: hazwright_core::Matrix =
        records.iter().find(|r| r.id == "setup:matrix").map(|r| serde_json::from_str(&r.detail).unwrap()).unwrap();
    assert_eq!(
        matrix.categories.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        vec!["People", "Environment"],
        "missing Environment category should be added to matrix"
    );
    let people_id = &matrix.categories[0].id;
    let env_id = &matrix.categories[1].id;

    let hazop: hazwright_core::HazopSetup =
        records.iter().find(|r| r.id == "setup:hazop").map(|r| serde_json::from_str(&r.detail).unwrap()).unwrap();
    let pid_field = hazop.node_fields.iter().find(|f| f.name == "P&ID").expect("P&ID should be a node field");
    let cond_field = hazop
        .node_fields
        .iter()
        .find(|f| f.name == "Design Conditions")
        .expect("Design Conditions should be a node field");
    let row_col_names: Vec<&str> = hazop.columns.iter().map(|c| c.name.as_str()).collect();
    assert!(!row_col_names.contains(&"P&ID"), "P&ID leaked into row columns: {row_col_names:?}");
    assert!(
        !row_col_names.contains(&"Design Conditions"),
        "Design Conditions leaked into row columns: {row_col_names:?}"
    );
    assert!(
        !row_col_names.iter().any(|n| n.contains("as written")),
        "unexpected 'as written' fallback column: {row_col_names:?}"
    );

    let nodes: Vec<_> = records.iter().filter(|r| r.kind == Kind::Node).collect();
    assert_eq!(nodes.len(), 1);
    assert_eq!(nodes[0].text, "Truck unloading: transfer hose to V-101 inlet");
    assert_eq!(nodes[0].detail, "Transfer liquid propane from road tanker to V-101 at 150 gpm");
    assert_eq!(nodes[0].values.get(&format!("col.{}", pid_field.id)).map(String::as_str), Some("PID-100 rev C"));
    assert_eq!(
        nodes[0].values.get(&format!("col.{}", cond_field.id)).map(String::as_str),
        Some("250 psig / -20 to 130 F")
    );

    let devs: Vec<_> = records.iter().filter(|r| r.kind == Kind::Deviation).collect();
    assert_eq!(devs.len(), 2);
    let dev_no_flow = devs.iter().find(|d| d.text == "No flow").expect("No flow deviation");
    let dev_less_flow = devs.iter().find(|d| d.text == "Less flow").expect("Less flow deviation");

    let causes: Vec<_> = records.iter().filter(|r| r.kind == Kind::Cause).collect();
    assert_eq!(causes.len(), 1);
    assert_eq!(causes[0].parent.as_deref(), Some(dev_no_flow.id.as_str()));
    assert_eq!(causes[0].text, "XV-101 closes during transfer (instrument air failure)");
    assert!(
        !records.iter().any(|r| r.parent.as_deref() == Some(dev_less_flow.id.as_str())),
        "empty deviation Less flow must have no causes or scenarios"
    );

    let scenarios: Vec<_> = records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(scenarios.len(), 2);
    assert_eq!(scenarios[0].detail, "P-101 deadheads; seal failure releases LPG, flash fire");
    assert_eq!(scenarios[0].values.get(&format!("risk.before.s.{people_id}")).map(String::as_str), Some("s4"));
    assert_eq!(scenarios[0].values.get(&format!("risk.before.s.{env_id}")).map(String::as_str), Some("s2"));
    assert_eq!(scenarios[0].values.get("risk.before.l").map(String::as_str), Some("l3"));
    assert_eq!(scenarios[0].values.get(&format!("risk.after.s.{people_id}")).map(String::as_str), Some("s4"));
    assert_eq!(scenarios[0].values.get(&format!("risk.after.s.{env_id}")).map(String::as_str), Some("s2"));
    assert_eq!(scenarios[0].values.get("risk.after.l").map(String::as_str), Some("l2"));

    assert_eq!(scenarios[1].detail, "Hose over-pressured between P-101 and closed XV-101; hose rupture, pool fire");
    assert_eq!(scenarios[1].values.get(&format!("risk.before.s.{people_id}")).map(String::as_str), Some("s5"));
    assert_eq!(scenarios[1].values.get(&format!("risk.before.s.{env_id}")).map(String::as_str), Some("s3"));
    assert_eq!(scenarios[1].values.get("risk.before.l").map(String::as_str), Some("l2"));
    assert!(!scenarios[1].values.contains_key("risk.after.l"));
}

#[test]
fn hazwright_excel_unknown_rating_code_keeps_text_and_warns_in_report() {
    let sheets = vec![
        (
            "Summary",
            vec![vec!["Custom Matrix Study"], vec!["Study details", "Value"], vec!["Exported by", "Hazwright"]],
        ),
        (
            "HAZOP",
            vec![
                vec![
                    "Node",
                    "Deviation",
                    "No.",
                    "Cause",
                    "Consequence",
                    "Before safeguards",
                    "Safeguards",
                    "After safeguards",
                ],
                vec![
                    "1. Reactor R-101",
                    "1.1 High pressure",
                    "1.1.1",
                    "Cooling fails",
                    "Overpressure",
                    "People: 9Z Extreme\nEnvironment: 2C Medium",
                    "S1  PSV-101",
                    "People: 4B Medium",
                ],
            ],
        ),
    ];
    let dir = tempfile::tempdir().unwrap();
    let xlsx = dir.path().join("unknown-code.xlsx");
    std::fs::write(&xlsx, build_test_xlsx(&sheets, true)).unwrap();

    let p = preview(&xlsx, None, None).unwrap();
    assert!(
        p.report.warnings.iter().any(|w| w.to_lowercase().contains("rating") || w.to_lowercase().contains("matrix")),
        "expected import report warning for unknown rating code, got: {:?}",
        p.report.warnings
    );

    let done = create(&xlsx, None, None, &dir.path().join("Unknown.hazw"), "Unknown").unwrap();
    let hazop: hazwright_core::HazopSetup = done
        .opened
        .records
        .iter()
        .find(|r| r.id == "setup:hazop")
        .map(|r| serde_json::from_str(&r.detail).unwrap())
        .unwrap();
    let kept_col = hazop
        .columns
        .iter()
        .find(|c| c.name == "Risk rank before, as written")
        .expect("unknown rating code should be kept as text");
    let scenario = done.opened.records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(
        scenario.values.get(&format!("col.{}", kept_col.id)).map(String::as_str),
        Some("People: 9Z Extreme Environment: 2C Medium")
    );
    // The valid after-safeguards rating still imported cleanly.
    assert_eq!(scenario.values.get("risk.after.s.people").map(String::as_str), Some("s4"));
    assert_eq!(scenario.values.get("risk.after.l").map(String::as_str), Some("l2"));
}

#[test]
fn hazwright_excel_stricter_or_custom_rank_keeps_text_and_warns_without_setup() {
    let sheets = vec![
        (
            "Summary",
            vec![vec!["Strict Company Matrix Study"], vec!["Study details", "Value"], vec!["Exported by", "Hazwright"]],
        ),
        (
            "HAZOP",
            vec![
                vec![
                    "Node",
                    "Deviation",
                    "No.",
                    "Cause",
                    "Consequence",
                    "Before safeguards",
                    "Safeguards",
                    "After safeguards",
                ],
                vec![
                    "1. Reactor R-101",
                    "1.1 High pressure",
                    "1.1.1",
                    "Cooling fails",
                    "Overpressure",
                    // Default 5x5 matrix ranks 4C as High, not Extreme.
                    "4C Extreme",
                    "S1  PSV-101",
                    "4B Medium",
                ],
                vec![
                    "1. Reactor R-101",
                    "1.1 High pressure",
                    "1.1.2",
                    "Feed valve sticks open",
                    "Runaway reaction",
                    // Custom rank name "Undesirable" not in the default matrix.
                    "People: 4C Undesirable\nEnvironment: 2C Medium",
                    "S2  High pressure trip",
                    // Code-only cell (no rank name) still parses normally.
                    "3B",
                ],
                vec![
                    "1. Reactor R-101",
                    "1.1 High pressure",
                    "1.1.3",
                    "Outlet blocked",
                    "Line overpressure",
                    // Matching rank with different casing/whitespace still parses normally.
                    " 4D  high ",
                    "",
                    "",
                ],
            ],
        ),
    ];
    let dir = tempfile::tempdir().unwrap();
    let xlsx = dir.path().join("stricter-ranks.xlsx");
    std::fs::write(&xlsx, build_test_xlsx(&sheets, true)).unwrap();

    // Without a .hazsetup file (using the default matrix), stricter / custom ranks must NOT
    // be silently downgraded to 4C High; they must be kept as written with a clear warning.
    let p = preview(&xlsx, None, None).unwrap();
    assert!(
        p.report.warnings.iter().any(|w| {
            let lower = w.to_lowercase();
            lower.contains("rank") && lower.contains("differ") && lower.contains(".hazsetup")
        }),
        "expected warning about written rank differing from matrix and choosing .hazsetup, got: {:?}",
        p.report.warnings
    );

    let done = create(&xlsx, None, None, &dir.path().join("Stricter.hazw"), "Stricter").unwrap();
    let hazop: hazwright_core::HazopSetup = done
        .opened
        .records
        .iter()
        .find(|r| r.id == "setup:hazop")
        .map(|r| serde_json::from_str(&r.detail).unwrap())
        .unwrap();
    let kept_col = hazop
        .columns
        .iter()
        .find(|c| c.name == "Risk rank before, as written")
        .expect("mismatched rank cells should be kept in 'Risk rank before, as written'");
    let kept_key = format!("col.{}", kept_col.id);

    let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(scenarios.len(), 3);

    // Row 1: "4C Extreme" kept as written, NOT silently stored as s4/l3 (which default matrix calls High).
    assert_eq!(scenarios[0].values.get(&kept_key).map(String::as_str), Some("4C Extreme"));
    assert!(!scenarios[0].values.contains_key("risk.before.s.people"));
    assert!(!scenarios[0].values.contains_key("risk.before.l"));
    // Row 1's valid after-safeguards rating still imported cleanly.
    assert_eq!(scenarios[0].values.get("risk.after.s.people").map(String::as_str), Some("s4"));
    assert_eq!(scenarios[0].values.get("risk.after.l").map(String::as_str), Some("l2"));

    // Row 2: custom rank "Undesirable" kept as written, NOT silently renamed to High;
    // Environment category is not added from a rejected cell; code-only "3B" after rating parses.
    assert_eq!(
        scenarios[1].values.get(&kept_key).map(String::as_str),
        Some("People: 4C Undesirable Environment: 2C Medium")
    );
    assert!(!scenarios[1].values.contains_key("risk.before.s.people"));
    assert!(!scenarios[1].values.contains_key("risk.before.l"));
    assert_eq!(scenarios[1].values.get("risk.after.s.people").map(String::as_str), Some("s3"));
    assert_eq!(scenarios[1].values.get("risk.after.l").map(String::as_str), Some("l2"));

    // Row 3: matching rank with case/whitespace differences still parses cleanly.
    assert!(!scenarios[2].values.contains_key(&kept_key));
    assert_eq!(scenarios[2].values.get("risk.before.s.people").map(String::as_str), Some("s4"));
    assert_eq!(scenarios[2].values.get("risk.before.l").map(String::as_str), Some("l4"));

    // Rejected multi-category cell must not have mutated the study's matrix categories.
    let matrix: hazwright_core::Matrix = done
        .opened
        .records
        .iter()
        .find(|r| r.id == "setup:matrix")
        .map(|r| serde_json::from_str(&r.detail).unwrap())
        .unwrap();
    assert_eq!(matrix.categories.len(), 1);

    // When the company's matching .hazsetup IS provided (where 4C is Extreme), 4C Extreme imports cleanly.
    let strict_sheets = vec![
        (
            "Summary",
            vec![vec!["Strict Company Matrix Study"], vec!["Study details", "Value"], vec!["Exported by", "Hazwright"]],
        ),
        (
            "HAZOP",
            vec![
                vec!["Node", "Deviation", "No.", "Cause", "Consequence", "Before safeguards"],
                vec!["1. Reactor R-101", "1.1 High pressure", "1.1.1", "Cooling fails", "Overpressure", "4C Extreme"],
            ],
        ),
    ];
    let strict_xlsx = dir.path().join("stricter-only.xlsx");
    std::fs::write(&strict_xlsx, build_test_xlsx(&strict_sheets, true)).unwrap();

    let mut base = Study::create(&dir.path().join("company.hazw"), "company").unwrap();
    base.apply(hazwright_core::Action::Matrix {
        edit: hazwright_core::MatrixEdit::SetCell {
            likelihood: "l3".into(),
            severity: "s4".into(),
            risk: "extreme".into(),
        },
    })
    .unwrap();
    let company_setup = base.setup_file().unwrap();

    let with_setup = preview(&strict_xlsx, None, Some(&company_setup)).unwrap();
    assert!(
        !with_setup.report.warnings.iter().any(|w| w.to_lowercase().contains(".hazsetup")),
        "matching .hazsetup should not warn about rank mismatch: {:?}",
        with_setup.report.warnings
    );
    let done_with_setup =
        create(&strict_xlsx, None, Some(&company_setup), &dir.path().join("WithSetup.hazw"), "WithSetup").unwrap();
    let scen = done_with_setup.opened.records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(scen.values.get("risk.before.s.people").map(String::as_str), Some("s4"));
    assert_eq!(scen.values.get("risk.before.l").map(String::as_str), Some("l3"));
}

#[test]
fn a_rating_point_the_file_never_had_is_not_added() {
    let dir = tempfile::tempdir().unwrap();
    let stages = |name: &str, text: &str| {
        let path = dir.path().join(name);
        std::fs::write(&path, text).unwrap();
        let done = create(&path, None, None, &path.with_extension("hazw"), "Stages").unwrap();
        let detail = done.opened.records.iter().find(|r| r.id == "setup:matrix").unwrap().detail.clone();
        let matrix: hazwright_core::Matrix = serde_json::from_str(&detail).unwrap();
        (matrix.stages.into_iter().map(|s| s.id).collect::<Vec<_>>(), std::fs::read_to_string(done.report).unwrap())
    };
    let row = "Feed drum,High level,Valve sticks,Overflow";
    let (once, report) =
        stages("once.csv", &format!("Node,Deviation,Cause,Consequence,Severity,Likelihood\n{row},3,C\n"));
    assert_eq!(once, ["after"]);
    assert!(report.contains("no “Before safeguards” ratings"), "{report}");
    // A column that is there but blank is one the team meant to fill.
    let heads = "Node,Deviation,Cause,Consequence,Severity before,Likelihood before,Severity,Likelihood";
    assert_eq!(stages("blank.csv", &format!("{heads}\n{row},,,3,C\n")).0, ["before", "after"]);
    // No ratings at all: the template decides.
    assert_eq!(stages("none.csv", &format!("Node,Deviation,Cause,Consequence\n{row}\n")).0, ["before", "after"]);
}
