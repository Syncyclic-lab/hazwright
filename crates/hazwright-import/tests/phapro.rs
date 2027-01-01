//! Tests for forced conversion of PHA-Pro files:
//! - Synthetic Jet 4 (`.phapro`) and Jet 3 (`.mdb`) binary databases (including LVAL memos)
//! - Uncommon Jet/ACE version fallback text recovery
//! - PHA-Pro XML & ZIP-wrapped `.phax` archives (including zip entry cap)
//! - SQLite-backed `.phapro` databases (and preserving Hazwright `.hazw` rejection)
//! - Corrupt, truncated, and adversarial `.phapro` inputs (zero panics)

use hazwright_core::{Kind, Record, Study};
use hazwright_import::{create, preview};

// ============================================================================
// Synthetic Jet 4 / Jet 3 Binary Builder Helpers
// ============================================================================

#[derive(Clone, Copy)]
enum ColSpec<'a> {
    Int(&'a str),
    Long(&'a str),
    Text(&'a str),
    Memo(&'a str),
}

impl<'a> ColSpec<'a> {
    fn name(self) -> &'a str {
        match self {
            ColSpec::Int(n) | ColSpec::Long(n) | ColSpec::Text(n) | ColSpec::Memo(n) => n,
        }
    }

    fn type_code(self) -> u8 {
        match self {
            ColSpec::Int(_) => 0x03,
            ColSpec::Long(_) => 0x04,
            ColSpec::Text(_) => 0x0A,
            ColSpec::Memo(_) => 0x0C,
        }
    }

    fn is_fixed(self) -> bool {
        matches!(self, ColSpec::Int(_) | ColSpec::Long(_))
    }

    fn size(self) -> u16 {
        match self {
            ColSpec::Int(_) => 2,
            ColSpec::Long(_) => 4,
            ColSpec::Text(_) => 255,
            ColSpec::Memo(_) => 0,
        }
    }
}

enum Val<'a> {
    Int(i16),
    Long(i32),
    CompressedText(&'a str),
    Utf16Text(&'a str),
    Win1252Text(&'a str),
    InlineMemo(&'a str),
    LvalMemo { row_idx: u8, page_num: u32, byte_len: u32 },
}

fn encode_utf16le(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn encode_jet4_compressed(s: &str) -> Vec<u8> {
    let mut out = vec![0xFF, 0xFE];
    out.extend_from_slice(s.as_bytes());
    out
}

fn build_jet4_tdef_page(table_type: u8, cols: &[ColSpec<'_>]) -> Vec<u8> {
    let mut page = vec![0u8; 4096];
    page[0] = 0x02; // TDEF
    page[1] = 0x01;
    page[40] = table_type;
    let num_var = cols.iter().filter(|c| !c.is_fixed()).count() as u16;
    page[41..43].copy_from_slice(&(cols.len() as u16).to_le_bytes());
    page[43..45].copy_from_slice(&num_var.to_le_bytes());
    page[45..47].copy_from_slice(&(cols.len() as u16).to_le_bytes());
    // num_idx = 0, num_real_idx = 0

    let mut cursor = 63usize;
    let mut fixed_offset = 0u16;
    let mut var_idx = 0u16;
    for (idx, col) in cols.iter().enumerate() {
        page[cursor] = col.type_code();
        page[cursor + 5..cursor + 7].copy_from_slice(&(idx as u16).to_le_bytes());
        let vnum = if col.is_fixed() {
            0
        } else {
            let v = var_idx;
            var_idx += 1;
            v
        };
        page[cursor + 7..cursor + 9].copy_from_slice(&vnum.to_le_bytes());
        page[cursor + 9..cursor + 11].copy_from_slice(&(idx as u16).to_le_bytes());
        page[cursor + 15] = if col.is_fixed() { 0x01 } else { 0x00 };
        let foff = if col.is_fixed() {
            let f = fixed_offset;
            fixed_offset += col.size();
            f
        } else {
            0
        };
        page[cursor + 21..cursor + 23].copy_from_slice(&foff.to_le_bytes());
        page[cursor + 23..cursor + 25].copy_from_slice(&col.size().to_le_bytes());
        cursor += 25;
    }
    for col in cols {
        let utf16 = encode_utf16le(col.name());
        page[cursor..cursor + 2].copy_from_slice(&(utf16.len() as u16).to_le_bytes());
        cursor += 2;
        page[cursor..cursor + utf16.len()].copy_from_slice(&utf16);
        cursor += utf16.len();
    }
    page
}

fn build_jet4_row(cols: &[ColSpec<'_>], values: &[Val<'_>]) -> Vec<u8> {
    let mut row = Vec::new();
    row.extend_from_slice(&(cols.len() as u16).to_le_bytes());
    // Fixed columns first
    for (col, val) in cols.iter().zip(values.iter()) {
        if col.is_fixed() {
            match val {
                Val::Int(n) => row.extend_from_slice(&n.to_le_bytes()),
                Val::Long(n) => row.extend_from_slice(&n.to_le_bytes()),
                _ => panic!("expected fixed value"),
            }
        }
    }
    // Variable columns
    let mut var_offsets: Vec<u16> = Vec::new();
    for (col, val) in cols.iter().zip(values.iter()) {
        if !col.is_fixed() {
            var_offsets.push(row.len() as u16);
            match val {
                Val::CompressedText(s) => row.extend_from_slice(&encode_jet4_compressed(s)),
                Val::Utf16Text(s) => row.extend_from_slice(&encode_utf16le(s)),
                Val::InlineMemo(s) => {
                    let body = encode_jet4_compressed(s);
                    let hdr = 0x8000_0000u32 | (body.len() as u32);
                    row.extend_from_slice(&hdr.to_le_bytes());
                    row.extend_from_slice(&[0u8; 8]);
                    row.extend_from_slice(&body);
                }
                Val::LvalMemo { row_idx, page_num, byte_len } => {
                    let hdr = 0x4000_0000u32 | byte_len;
                    row.extend_from_slice(&hdr.to_le_bytes());
                    let pg = page_num.to_le_bytes();
                    row.extend_from_slice(&[*row_idx, pg[0], pg[1], pg[2]]);
                    row.extend_from_slice(&[0u8; 4]);
                }
                _ => panic!("expected var value"),
            }
        }
    }
    let num_var = var_offsets.len() as u16;
    var_offsets.push(row.len() as u16);
    // Write var_offsets in reverse order, then num_var
    for off in var_offsets.into_iter().rev() {
        row.extend_from_slice(&off.to_le_bytes());
    }
    row.extend_from_slice(&num_var.to_le_bytes());
    // Null bitmap: all bits set (non-null)
    let mask_len = cols.len().div_ceil(8);
    row.extend(std::iter::repeat_n(0xFFu8, mask_len));
    row
}

fn build_jet4_data_page(owner_tdef_page: u32, rows: &[Vec<u8>]) -> Vec<u8> {
    let mut page = vec![0u8; 4096];
    page[0] = 0x01; // Data page
    page[1] = 0x01;
    page[4..8].copy_from_slice(&owner_tdef_page.to_le_bytes());
    page[12..14].copy_from_slice(&(rows.len() as u16).to_le_bytes());
    let mut end = 4096usize;
    for (i, r) in rows.iter().enumerate() {
        end -= r.len();
        page[end..end + r.len()].copy_from_slice(r);
        page[14 + i * 2..16 + i * 2].copy_from_slice(&(end as u16).to_le_bytes());
    }
    page
}

fn build_jet3_tdef_page(table_type: u8, cols: &[ColSpec<'_>]) -> Vec<u8> {
    let mut page = vec![0u8; 2048];
    page[0] = 0x02;
    page[1] = 0x01;
    page[20] = table_type;
    let num_var = cols.iter().filter(|c| !c.is_fixed()).count() as u16;
    page[21..23].copy_from_slice(&(cols.len() as u16).to_le_bytes());
    page[23..25].copy_from_slice(&num_var.to_le_bytes());
    page[25..27].copy_from_slice(&(cols.len() as u16).to_le_bytes());
    let mut cursor = 43usize;
    let mut fixed_offset = 0u16;
    let mut var_idx = 0u16;
    for (idx, col) in cols.iter().enumerate() {
        page[cursor] = col.type_code();
        page[cursor + 1] = idx as u8;
        let vnum = if col.is_fixed() {
            0
        } else {
            let v = var_idx;
            var_idx += 1;
            v
        };
        page[cursor + 2..cursor + 4].copy_from_slice(&vnum.to_le_bytes());
        page[cursor + 4..cursor + 6].copy_from_slice(&(idx as u16).to_le_bytes());
        page[cursor + 13] = if col.is_fixed() { 0x01 } else { 0x00 };
        let foff = if col.is_fixed() {
            let f = fixed_offset;
            fixed_offset += col.size();
            f
        } else {
            0
        };
        page[cursor + 14..cursor + 16].copy_from_slice(&foff.to_le_bytes());
        page[cursor + 16..cursor + 18].copy_from_slice(&col.size().to_le_bytes());
        cursor += 18;
    }
    for col in cols {
        let name = col.name().as_bytes();
        page[cursor] = name.len() as u8;
        cursor += 1;
        page[cursor..cursor + name.len()].copy_from_slice(name);
        cursor += name.len();
    }
    page
}

fn build_jet3_row(cols: &[ColSpec<'_>], values: &[Val<'_>]) -> Vec<u8> {
    let mut row = Vec::new();
    row.push(cols.len() as u8);
    for (col, val) in cols.iter().zip(values.iter()) {
        if col.is_fixed() {
            match val {
                Val::Int(n) => row.extend_from_slice(&n.to_le_bytes()),
                Val::Long(n) => row.extend_from_slice(&n.to_le_bytes()),
                _ => panic!("expected fixed"),
            }
        }
    }
    let mut var_offsets: Vec<u8> = Vec::new();
    for (col, val) in cols.iter().zip(values.iter()) {
        if !col.is_fixed() {
            var_offsets.push(row.len() as u8);
            match val {
                Val::Win1252Text(s) => row.extend_from_slice(s.as_bytes()),
                _ => panic!("expected win1252"),
            }
        }
    }
    let num_var = var_offsets.len() as u8;
    var_offsets.push(row.len() as u8);
    for off in var_offsets.into_iter().rev() {
        row.push(off);
    }
    row.push(num_var);
    let mask_len = cols.len().div_ceil(8);
    row.extend(std::iter::repeat_n(0xFFu8, mask_len));
    row
}

fn build_jet3_data_page(owner_tdef_page: u32, rows: &[Vec<u8>]) -> Vec<u8> {
    let mut page = vec![0u8; 2048];
    page[0] = 0x01;
    page[1] = 0x01;
    page[4..8].copy_from_slice(&owner_tdef_page.to_le_bytes());
    page[8..10].copy_from_slice(&(rows.len() as u16).to_le_bytes());
    let mut end = 2048usize;
    for (i, r) in rows.iter().enumerate() {
        end -= r.len();
        page[end..end + r.len()].copy_from_slice(r);
        page[10 + i * 2..12 + i * 2].copy_from_slice(&(end as u16).to_le_bytes());
    }
    page
}

/// Minimal stored (uncompressed) zip builder for `.phax` archive tests.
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
        out.extend_from_slice(&0u16.to_le_bytes());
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

fn of(records: &[Record], kind: Kind) -> Vec<&str> {
    records.iter().filter(|r| r.kind == kind).map(|r| r.text.as_str()).collect()
}

// ============================================================================
// Tests
// ============================================================================

#[test]
fn jet4_phapro_relational_database_converts_all_tables_and_lval_memos() {
    // Page layout:
    // 0: DB header (Jet 4)
    // 1: Unused
    // 2: TDEF MSysObjects
    // 3: Data MSysObjects
    // 4: TDEF Nodes,           5: Data Nodes
    // 6: TDEF Deviations,      7: Data Deviations
    // 8: TDEF Causes,          9: Data Causes
    // 10: TDEF Consequences,  11: Data Consequences (uses LVAL memo on page 18!)
    // 12: TDEF Safeguards,    13: Data Safeguards
    // 14: TDEF Recommendations, 15: Data Recommendations
    // 16: TDEF TeamMembers,   17: Data TeamMembers (unmapped -> import report)
    // 18: LVAL Data page for long Consequence memo
    let mut pages: Vec<Vec<u8>> = (0..19).map(|_| vec![0u8; 4096]).collect();

    // Page 0: Jet 4 header
    pages[0][0..4].copy_from_slice(&[0x00, 0x01, 0x00, 0x00]);
    pages[0][4..20].copy_from_slice(b"Standard Jet DB\0");
    pages[0][20] = 0x01; // Jet 4

    // Page 2 & 3: MSysObjects
    let msys_cols = [ColSpec::Long("Id"), ColSpec::Int("Type"), ColSpec::Text("Name")];
    pages[2] = build_jet4_tdef_page(0x53, &msys_cols);
    pages[3] = build_jet4_data_page(
        2,
        &[
            build_jet4_row(&msys_cols, &[Val::Long(4), Val::Int(1), Val::CompressedText("Nodes")]),
            build_jet4_row(&msys_cols, &[Val::Long(6), Val::Int(1), Val::CompressedText("Deviations")]),
            build_jet4_row(&msys_cols, &[Val::Long(8), Val::Int(1), Val::CompressedText("Causes")]),
            build_jet4_row(&msys_cols, &[Val::Long(10), Val::Int(1), Val::CompressedText("Consequences")]),
            build_jet4_row(&msys_cols, &[Val::Long(12), Val::Int(1), Val::CompressedText("Safeguards")]),
            build_jet4_row(&msys_cols, &[Val::Long(14), Val::Int(1), Val::CompressedText("Recommendations")]),
            build_jet4_row(&msys_cols, &[Val::Long(16), Val::Int(1), Val::CompressedText("TeamMembers")]),
        ],
    );

    // Page 4 & 5: Nodes
    let node_cols = [ColSpec::Long("NodeID"), ColSpec::Text("NodeName"), ColSpec::Text("DesignIntent")];
    pages[4] = build_jet4_tdef_page(0x4E, &node_cols);
    pages[5] = build_jet4_data_page(
        4,
        &[build_jet4_row(
            &node_cols,
            &[Val::Long(1), Val::CompressedText("Node 1: Feed Reactor R-101"), Val::Utf16Text("React feed at 60 C")],
        )],
    );

    // Page 6 & 7: Deviations
    let dev_cols = [ColSpec::Long("DeviationID"), ColSpec::Long("NodeID"), ColSpec::Text("Deviation")];
    pages[6] = build_jet4_tdef_page(0x4E, &dev_cols);
    pages[7] = build_jet4_data_page(
        6,
        &[build_jet4_row(&dev_cols, &[Val::Long(10), Val::Long(1), Val::CompressedText("High pressure")])],
    );

    // Page 8 & 9: Causes
    let cause_cols = [ColSpec::Long("CauseID"), ColSpec::Long("DeviationID"), ColSpec::Memo("Cause")];
    pages[8] = build_jet4_tdef_page(0x4E, &cause_cols);
    pages[9] = build_jet4_data_page(
        8,
        &[build_jet4_row(
            &cause_cols,
            &[Val::Long(100), Val::Long(10), Val::InlineMemo("Blocked outlet valve XV-101")],
        )],
    );

    // Page 18: LVAL page holding consequence memo text
    let lval_text = encode_jet4_compressed("Reactor overpressure and flange release");
    pages[18] = build_jet4_data_page(0x4C56_414C, std::slice::from_ref(&lval_text));

    // Page 10 & 11: Consequences (using single-page LVAL memo pointer to page 18 row 0)
    let cons_cols = [
        ColSpec::Long("ConsequenceID"),
        ColSpec::Long("CauseID"),
        ColSpec::Memo("Consequence"),
        ColSpec::Text("Severity"),
        ColSpec::Text("Likelihood"),
    ];
    pages[10] = build_jet4_tdef_page(0x4E, &cons_cols);
    pages[11] = build_jet4_data_page(
        10,
        &[build_jet4_row(
            &cons_cols,
            &[
                Val::Long(1000),
                Val::Long(100),
                Val::LvalMemo { row_idx: 0, page_num: 18, byte_len: lval_text.len() as u32 },
                Val::CompressedText("4"),
                Val::CompressedText("B"),
            ],
        )],
    );

    // Page 12 & 13: Safeguards
    let sg_cols = [ColSpec::Long("SafeguardID"), ColSpec::Long("ConsequenceID"), ColSpec::Text("Safeguard")];
    pages[12] = build_jet4_tdef_page(0x4E, &sg_cols);
    pages[13] = build_jet4_data_page(
        12,
        &[
            build_jet4_row(&sg_cols, &[Val::Long(1), Val::Long(1000), Val::CompressedText("Relief valve PSV-101")]),
            build_jet4_row(&sg_cols, &[Val::Long(2), Val::Long(1000), Val::Utf16Text("High pressure trip PAH-101")]),
        ],
    );

    // Page 14 & 15: Recommendations
    let rec_cols = [
        ColSpec::Long("RecommendationID"),
        ColSpec::Long("ConsequenceID"),
        ColSpec::Text("Recommendation"),
        ColSpec::Text("Responsible"),
    ];
    pages[14] = build_jet4_tdef_page(0x4E, &rec_cols);
    pages[15] = build_jet4_data_page(
        14,
        &[build_jet4_row(
            &rec_cols,
            &[
                Val::Long(1),
                Val::Long(1000),
                Val::CompressedText("Verify PSV-101 sizing for blocked outlet"),
                Val::CompressedText("Process Eng"),
            ],
        )],
    );

    // Page 16 & 17: Unmapped table TeamMembers (must appear in import report!)
    let team_cols = [ColSpec::Long("MemberID"), ColSpec::Text("FullName")];
    pages[16] = build_jet4_tdef_page(0x4E, &team_cols);
    pages[17] = build_jet4_data_page(
        16,
        &[build_jet4_row(&team_cols, &[Val::Long(1), Val::CompressedText("Jane Facilitator")])],
    );

    let db_bytes: Vec<u8> = pages.into_iter().flatten().collect();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("reactor.phapro");
    std::fs::write(&path, db_bytes).unwrap();

    let prev = preview(&path, None, None).unwrap();
    assert_eq!(prev.format, "PHA-Pro (Jet 4 database)");
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].node, "Node 1: Feed Reactor R-101");
    assert_eq!(prev.rows[0].deviation, "High pressure");
    assert_eq!(prev.rows[0].cause, "Blocked outlet valve XV-101");
    assert_eq!(prev.rows[0].consequence, "Reactor overpressure and flange release");
    assert_eq!(prev.rows[0].safeguards, ["Relief valve PSV-101", "High pressure trip PAH-101"]);
    assert_eq!(prev.rows[0].recommendations, ["Verify PSV-101 sizing for blocked outlet"]);

    let target = dir.path().join("Reactor.hazw");
    let created = create(&path, None, None, &target, "Reactor").unwrap();
    let report = std::fs::read_to_string(&created.report).unwrap();
    assert!(report.contains("Jane Facilitator"), "unmapped table must be in report:\n{report}");
    assert!(report.contains("Review all imported nodes"), "warning must be in report:\n{report}");
    assert_eq!(of(&created.opened.records, Kind::Safeguard).len(), 2);
    assert_eq!(of(&created.opened.records, Kind::Recommendation).len(), 1);
}

#[test]
fn jet3_flat_worksheet_table_imports_via_tabular_pipeline() {
    let mut pages: Vec<Vec<u8>> = (0..6).map(|_| vec![0u8; 2048]).collect();
    pages[0][0..4].copy_from_slice(&[0x00, 0x01, 0x00, 0x00]);
    pages[0][4..20].copy_from_slice(b"Standard Jet DB\0");
    pages[0][20] = 0x00; // Jet 3

    let msys_cols = [ColSpec::Long("Id"), ColSpec::Int("Type"), ColSpec::Text("Name")];
    pages[2] = build_jet3_tdef_page(0x53, &msys_cols);
    pages[3] = build_jet3_data_page(
        2,
        &[build_jet3_row(&msys_cols, &[Val::Long(4), Val::Int(1), Val::Win1252Text("Worksheet")])],
    );

    let ws_cols = [
        ColSpec::Text("Node"),
        ColSpec::Text("Deviation"),
        ColSpec::Text("Cause"),
        ColSpec::Text("Consequence"),
        ColSpec::Text("Safeguards"),
    ];
    pages[4] = build_jet3_tdef_page(0x4E, &ws_cols);
    pages[5] = build_jet3_data_page(
        4,
        &[build_jet3_row(
            &ws_cols,
            &[
                Val::Win1252Text("Pump P-10"),
                Val::Win1252Text("No flow"),
                Val::Win1252Text("Pump trips"),
                Val::Win1252Text("Dry run and seal leak"),
                Val::Win1252Text("Low flow alarm FAL-10"),
            ],
        )],
    );

    let db_bytes: Vec<u8> = pages.into_iter().flatten().collect();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.mdb");
    std::fs::write(&path, db_bytes).unwrap();

    let prev = preview(&path, None, None).unwrap();
    assert_eq!(prev.format, "PHA-Pro (Jet 3 database)");
    assert_eq!(prev.tables.len(), 1);
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].node, "Pump P-10");
    assert_eq!(prev.rows[0].deviation, "No flow");
    assert_eq!(prev.rows[0].cause, "Pump trips");
    assert_eq!(prev.rows[0].consequence, "Dry run and seal leak");
    assert_eq!(prev.rows[0].safeguards, ["Low flow alarm FAL-10"]);
}

#[test]
fn unreadable_jet_and_unknown_phapro_refuse_without_text_scraping() {
    let mut pages = vec![vec![0u8; 4096]; 3];
    pages[0][0..4].copy_from_slice(&[0x00, 0x01, 0x00, 0x00]);
    pages[0][4..20].copy_from_slice(b"Standard ACE DB\0");
    pages[0][20] = 0x09; // Uncommon future ACE version

    // Data page with no valid TDEF anywhere, but readable UTF-16LE strings inside.
    pages[2][0] = 0x01;
    pages[2][4..8].copy_from_slice(&42u32.to_le_bytes());
    let sample = encode_utf16le("Loss of cooling water to condenser E-201");
    pages[2][100..100 + sample.len()].copy_from_slice(&sample);

    let db_bytes: Vec<u8> = pages.into_iter().flatten().collect();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("future.accdb");
    std::fs::write(&path, db_bytes).unwrap();

    let err = preview(&path, None, None).unwrap_err();
    assert!(err.contains("Export the worksheets"), "unexpected error: {err}");

    // Unrecognized binary `.phapro` with printable text is also refused cleanly.
    let mut unknown = vec![0u8; 256];
    let msg = b"High pressure in separator V-900";
    unknown[64..64 + msg.len()].copy_from_slice(msg);
    let unknown_path = dir.path().join("mystery.phapro");
    std::fs::write(&unknown_path, unknown).unwrap();

    let err = preview(&unknown_path, None, None).unwrap_err();
    assert!(err.contains("Export the worksheets"), "unexpected error: {err}");
}

#[test]
fn native_phapro_ole_file_is_detected_before_excel_and_verified() {
    use md5::{Digest, Md5};
    use std::io::{Cursor, Write};

    let build_ole = |body: &[u8], corrupt_md5: bool| -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut comp = cfb::CompoundFile::create(&mut cursor).unwrap();
            let mut digest = Md5::digest(body).to_vec();
            if corrupt_md5 {
                digest[0] ^= 0xFF;
            }
            let mut contents = comp.create_stream("/CONTENTS").unwrap();
            contents.write_all(body).unwrap();
            contents.write_all(&digest).unwrap();
            let mut md5sums = comp.create_stream("/MD5SUMS").unwrap();
            md5sums.write_all(&1u32.to_le_bytes()).unwrap();
        }
        cursor.into_inner()
    };

    let dir = tempfile::tempdir().unwrap();

    let unparseable_path = dir.path().join("study.pha");
    std::fs::write(&unparseable_path, build_ole(b"PHA-Pro study stream payload", false)).unwrap();
    let err = preview(&unparseable_path, None, None).unwrap_err();
    assert!(
        err.contains("PHA-Pro study file") && !err.contains("password-protected"),
        "expected native PHA-Pro error, got: {err}"
    );

    let damaged_path = dir.path().join("damaged.pha");
    std::fs::write(&damaged_path, build_ole(b"PHA-Pro study stream payload", true)).unwrap();
    let err = preview(&damaged_path, None, None).unwrap_err();
    assert!(err.contains("damaged") && err.contains("checksum"), "expected checksum damage error, got: {err}");
}

#[test]
fn native_phapro_binary_study_decodes_matrix_and_worksheet_deterministically() {
    use md5::{Digest, Md5};
    use std::io::{Cursor, Write};

    fn push_varint16(out: &mut Vec<u8>, val: u32) {
        if val < 0x8000 {
            out.extend_from_slice(&(val as u16).to_le_bytes());
        } else {
            let lo = (val & 0x7FFF) as u16 | 0x8000;
            let hi = (val >> 15) as u16;
            out.extend_from_slice(&lo.to_le_bytes());
            out.extend_from_slice(&hi.to_le_bytes());
        }
    }

    fn push_uleb(out: &mut Vec<u8>, mut val: u64) {
        loop {
            let mut b = (val & 0x7F) as u8;
            val >>= 7;
            if val != 0 {
                b |= 0x80;
            }
            out.push(b);
            if val == 0 {
                break;
            }
        }
    }

    fn push_ref_full(out: &mut Vec<u8>, val: u64) {
        // Force 3-byte ULEB128 so it bypasses cache7/cache14 and sets exact 21-bit ID.
        out.push(((val & 0x7F) as u8) | 0x80);
        out.push((((val >> 7) & 0x7F) as u8) | 0x80);
        out.push(((val >> 14) & 0x7F) as u8);
    }

    fn push_cstr(out: &mut Vec<u8>, s: &str) {
        out.extend_from_slice(s.as_bytes());
        out.push(0);
    }

    fn push_row0_hdr(out: &mut Vec<u8>, row_id: u32, col_mask: u64, parent_id: u32) {
        push_varint16(out, (row_id << 2) | 1);
        push_uleb(out, col_mask);
        push_varint16(out, parent_id - 1);
    }

    fn push_next_row_same_mask(out: &mut Vec<u8>, delta_id: u32, delta_parent: Option<u32>) {
        push_varint16(out, delta_id << 2);
        if let Some(dp) = delta_parent {
            push_varint16(out, dp - 1);
        }
    }

    // Build a sanitized synthetic /CONTENTS stream following the exact PHA-Pro binary spec.
    let mut body = vec![0u8; 0x33];
    // Table 0 boundary: 00 00 + 4B next_id + "0\0" + empty col defs (00)
    body.extend_from_slice(&[0, 0, 0, 0, 0, 0, b'0', 0, 0]);
    // EDIT_HISTORY marker
    body.extend_from_slice(b"\x00\x00EDIT_HISTORY\x00\x00");

    // Table 1: Severities (cols: 0=f64 num [0x3b], 1=str [0x03], 2=str code [0x15])
    body.extend_from_slice(b"\x00\x001\x00\x3b\x03\x15\x00");
    // Row 0: id=100, parent=1, cols 0 and 2 present -> mask = (1<<1)|(1<<3) = 0b1010
    push_row0_hdr(&mut body, 100, 0b1010, 1);
    body.extend_from_slice(&2.0f64.to_le_bytes());
    push_cstr(&mut body, "2");
    // Row 1: id=101, parent=2 (same mask -> parent active, delta_parent=1)
    push_next_row_same_mask(&mut body, 1, Some(1));
    body.extend_from_slice(&1.0f64.to_le_bytes());
    push_cstr(&mut body, "1");

    // Table 4: Likelihoods (cols: 0=str code [0x15], 1=str desc [0x03])
    body.extend_from_slice(b"\x00\x004\x00\x15\x03\x00");
    push_row0_hdr(&mut body, 200, 0b110, 1);
    push_cstr(&mut body, "2");
    push_cstr(&mut body, "\x01\x19<b>Frequent &gt;1/yr</b>");
    push_next_row_same_mask(&mut body, 1, Some(1));
    push_cstr(&mut body, "1");
    push_cstr(&mut body, "Rare");

    // Table 13: Consequence Categories (cols: 0=str code [0x15], 1=str desc [0x03])
    body.extend_from_slice(b"\x00\x0013\x00\x15\x03\x00");
    push_row0_hdr(&mut body, 300, 0b110, 1);
    push_cstr(&mut body, "SAF");
    push_cstr(&mut body, "Safety");
    push_next_row_same_mask(&mut body, 1, Some(1));
    push_cstr(&mut body, "ENV");
    push_cstr(&mut body, "Environment");

    // Table 14: Risk Rankings (cols: 0=f64 [0x3b], 1=str code [0x15], 2=str desc [0x03])
    body.extend_from_slice(b"\x00\x0014\x00\x3b\x15\x03\x00");
    push_row0_hdr(&mut body, 400, 0b1100, 1);
    push_cstr(&mut body, "High");
    push_cstr(&mut body, "\x01\x19<b>Immediate action</b>");
    push_next_row_same_mask(&mut body, 1, Some(1));
    push_cstr(&mut body, "Low");
    push_cstr(&mut body, "Acceptable");

    // Table 2: Risk Matrix Grid (2x2) (cols: 0=ref like [0xa5], 1=ref rank [0x2b])
    body.extend_from_slice(b"\x00\x002\x00\xa5\x2b\x00");
    // (S=2 [100], L=2 [200]) -> High [400]
    push_row0_hdr(&mut body, 500, 0b110, 100);
    push_ref_full(&mut body, 200);
    push_ref_full(&mut body, 400);
    // (S=1 [101], L=1 [201]) -> Low [401]
    push_next_row_same_mask(&mut body, 1, Some(1));
    push_ref_full(&mut body, 201);
    push_ref_full(&mut body, 401);

    // Table 10: Drawings (cols: 0=str num [0x15])
    body.extend_from_slice(b"\x00\x0010\x00\x15\x00");
    push_row0_hdr(&mut body, 600, 0b10, 1);
    push_cstr(&mut body, "PID-100");

    // Table 25: Recommendations Library (cols: 0=str [0x15])
    body.extend_from_slice(b"\x00\x0025\x00\x15\x00");
    push_row0_hdr(&mut body, 700, 0b10, 1);
    push_cstr(&mut body, "Install flow switch");

    // Table 45: Nodes (cols: 0=name [0x15], 1=comment [0x83], 2=design [0x03])
    body.extend_from_slice(b"\x00\x0045\x00\x15\x83\x03\x00");
    push_row0_hdr(&mut body, 800, 0b1110, 1);
    push_cstr(&mut body, "Node 1: Transfer Pump");
    push_cstr(&mut body, "Previous incident note");
    push_cstr(&mut body, "Ambient, 50 psig");

    // Table 47: Node Drawings (parent=800, col 0=ref drawing [0xa5])
    body.extend_from_slice(b"\x00\x0047\x00\xa5\x00");
    push_row0_hdr(&mut body, 850, 0b10, 800);
    push_ref_full(&mut body, 600);

    // Table 48: Deviations (parent=800, cols: 0=dev [0x15])
    body.extend_from_slice(b"\x00\x0048\x00\x15\x00");
    push_row0_hdr(&mut body, 900, 0b10, 800);
    push_cstr(&mut body, "No Flow");

    // Table 49: Causes (parent=900, cols: 0=cause [0x15])
    body.extend_from_slice(b"\x00\x0049\x00\x15\x00");
    push_row0_hdr(&mut body, 1000, 0b10, 900);
    push_cstr(&mut body, "Outlet valve closed");

    // Table 51: Consequences (parent=1000, cols: 0=consequence [0x15])
    body.extend_from_slice(b"\x00\x0051\x00\x15\x00");
    push_row0_hdr(&mut body, 1100, 0b10, 1000);
    push_cstr(&mut body, "Seal leak to sump");

    // Table 50: Safeguards (parent=1100, cols: 0=safeguard [0x15])
    body.extend_from_slice(b"\x00\x0050\x00\x15\x00");
    push_row0_hdr(&mut body, 1200, 0b10, 1100);
    push_cstr(&mut body, "High pressure trip");

    // Table 53: RecLinks (parent=1100, cols: 0=ref rec [0xa5])
    body.extend_from_slice(b"\x00\x0053\x00\xa5\x00");
    push_row0_hdr(&mut body, 1300, 0b10, 1100);
    push_ref_full(&mut body, 700);

    // Table 54: Remarks (parent=1100, cols: 0=remark [0x15])
    body.extend_from_slice(b"\x00\x0054\x00\x15\x00");
    push_row0_hdr(&mut body, 1400, 0b10, 1100);
    push_cstr(&mut body, "Verify PSV sizing");

    // Table 52: RiskRatings (parent=1100, cols: 0=like [0xa5], 1=sev [0x2b], 2=cat [0xa5])
    body.extend_from_slice(b"\x00\x0052\x00\xa5\x2b\xa5\x00");
    push_row0_hdr(&mut body, 1500, 0b1110, 1100);
    push_ref_full(&mut body, 200); // L=2
    push_ref_full(&mut body, 100); // S=2
    push_ref_full(&mut body, 301); // ENV

    // Table 7: TeamMembers (cols: 0=last [0x15], 1=company [0x03], 2=exp [0x83], 3=first [0xa1], 4=title [0x4d])
    body.extend_from_slice(b"\x00\x007\x00\x15\x03\x83\xa1\x4d\x00");
    push_row0_hdr(&mut body, 1600, 0b10010, 1);
    push_cstr(&mut body, "Smith");
    push_cstr(&mut body, "Alex");

    // EOF terminator 00 00 00
    body.extend_from_slice(&[0, 0, 0]);

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut comp = cfb::CompoundFile::create(&mut cursor).unwrap();
        let digest = Md5::digest(&body);
        let mut contents = comp.create_stream("/CONTENTS").unwrap();
        contents.write_all(&body).unwrap();
        contents.write_all(&digest).unwrap();
        let mut md5sums = comp.create_stream("/MD5SUMS").unwrap();
        md5sums.write_all(&1u32.to_le_bytes()).unwrap();
    }
    let dir = tempfile::tempdir().unwrap();
    let pha_path = dir.path().join("synthetic.pha");
    std::fs::write(&pha_path, cursor.into_inner()).unwrap();

    let prev = preview(&pha_path, None, None).unwrap();
    assert_eq!(prev.format, "PHA-Pro study (.pha)");
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].node, "Node 1: Transfer Pump");
    assert_eq!(prev.rows[0].deviation, "No Flow");
    assert_eq!(prev.rows[0].cause, "Outlet valve closed");
    assert_eq!(prev.rows[0].consequence, "Seal leak to sump");
    assert_eq!(prev.rows[0].safeguards, ["High pressure trip"]);
    assert_eq!(prev.rows[0].recommendations, ["Install flow switch"]);
    assert!(
        prev.report.left_out.iter().any(|g| g.title == "Team members" && g.lines.iter().any(|l| l.contains("Alex"))),
        "team members must be recorded in left_out: {:?}",
        prev.report.left_out
    );

    let target = dir.path().join("Synthetic.hazw");
    let created = create(&pha_path, None, None, &target, "Synthetic").unwrap();
    let node = created.opened.records.iter().find(|r| r.kind == Kind::Node).unwrap();
    assert!(node.values.values().any(|v| v == "PID-100"), "drawing missing: {:?}", node.values);
    assert!(node.values.values().any(|v| v == "Ambient, 50 psig"), "design missing: {:?}", node.values);
    assert!(node.values.values().any(|v| v == "Previous incident note"), "comment missing: {:?}", node.values);

    let scenario = created.opened.records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(scenario.values.get("risk.after.s.cat2").map(String::as_str), Some("s2"));
    assert_eq!(scenario.values.get("risk.after.l").map(String::as_str), Some("l2"));
    assert!(scenario.values.values().any(|v| v == "Verify PSV sizing"), "remark missing: {:?}", scenario.values);

    let matrix_rec = created.opened.records.iter().find(|r| r.id == "setup:matrix").unwrap();
    let matrix: hazwright_core::Matrix = serde_json::from_str(&matrix_rec.detail).unwrap();
    assert_eq!(matrix.severities.len(), 2);
    assert_eq!(matrix.likelihoods.len(), 2);
    assert_eq!(matrix.categories.len(), 2);
    assert_eq!(matrix.risks.len(), 2);
    assert_eq!(matrix.cells[1][1], "r2"); // (L=2, S=2) -> High (r2)
    assert_eq!(matrix.cells[0][0], "r1"); // (L=1, S=1) -> Low (r1)
}

#[test]
fn native_phapro_multi_category_consequence_stays_on_one_row_with_all_safeguards() {
    use md5::{Digest, Md5};
    use std::io::{Cursor, Write};

    fn push_varint16(out: &mut Vec<u8>, val: u32) {
        out.extend_from_slice(&(val as u16).to_le_bytes());
    }
    fn push_uleb(out: &mut Vec<u8>, mut val: u64) {
        loop {
            let mut b = (val & 0x7F) as u8;
            val >>= 7;
            if val != 0 {
                b |= 0x80;
            }
            out.push(b);
            if val == 0 {
                break;
            }
        }
    }
    fn push_ref_full(out: &mut Vec<u8>, val: u64) {
        out.push(((val & 0x7F) as u8) | 0x80);
        out.push((((val >> 7) & 0x7F) as u8) | 0x80);
        out.push(((val >> 14) & 0x7F) as u8);
    }
    fn push_cstr(out: &mut Vec<u8>, s: &str) {
        out.extend_from_slice(s.as_bytes());
        out.push(0);
    }
    fn push_row0_hdr(out: &mut Vec<u8>, row_id: u32, col_mask: u64, parent_id: u32) {
        push_varint16(out, (row_id << 2) | 1);
        push_uleb(out, col_mask);
        push_varint16(out, parent_id - 1);
    }

    let mut body = vec![0u8; 0x33];
    body.extend_from_slice(&[0, 0, 0, 0, 0, 0, b'0', 0, 0]);
    body.extend_from_slice(b"\x00\x00EDIT_HISTORY\x00\x00");

    // Table 1: Severities (100 -> "2", 101 -> "1")
    body.extend_from_slice(b"\x00\x001\x00\x3b\x03\x15\x00");
    push_row0_hdr(&mut body, 100, 0b1010, 1);
    body.extend_from_slice(&2.0f64.to_le_bytes());
    push_cstr(&mut body, "2");
    push_varint16(&mut body, 1 << 2);
    push_varint16(&mut body, 0);
    body.extend_from_slice(&1.0f64.to_le_bytes());
    push_cstr(&mut body, "1");

    // Table 4: Likelihoods (200 -> "2", 201 -> "1")
    body.extend_from_slice(b"\x00\x004\x00\x15\x03\x00");
    push_row0_hdr(&mut body, 200, 0b110, 1);
    push_cstr(&mut body, "2");
    push_cstr(&mut body, "Frequent");
    push_varint16(&mut body, 1 << 2);
    push_varint16(&mut body, 0);
    push_cstr(&mut body, "1");
    push_cstr(&mut body, "Rare");

    // Table 13: Categories (300 -> "SAF - PUB", 301 -> "ENV")
    body.extend_from_slice(b"\x00\x0013\x00\x15\x03\x00");
    push_row0_hdr(&mut body, 300, 0b110, 1);
    push_cstr(&mut body, "SAF - PUB");
    push_cstr(&mut body, "Safety Public");
    push_varint16(&mut body, 1 << 2);
    push_varint16(&mut body, 0);
    push_cstr(&mut body, "ENV");
    push_cstr(&mut body, "Environment");

    // Table 14: Risk Rankings (400 -> "High", 401 -> "Low")
    body.extend_from_slice(b"\x00\x0014\x00\x3b\x15\x03\x00");
    push_row0_hdr(&mut body, 400, 0b1100, 1);
    push_cstr(&mut body, "High");
    push_cstr(&mut body, "Action");
    push_varint16(&mut body, 1 << 2);
    push_varint16(&mut body, 0);
    push_cstr(&mut body, "Low");
    push_cstr(&mut body, "Acceptable");

    // Table 2: Risk Grid
    body.extend_from_slice(b"\x00\x002\x00\xa5\x2b\x00");
    push_row0_hdr(&mut body, 500, 0b110, 100);
    push_ref_full(&mut body, 200);
    push_ref_full(&mut body, 400);
    push_varint16(&mut body, 1 << 2);
    push_varint16(&mut body, 0);
    push_ref_full(&mut body, 201);
    push_ref_full(&mut body, 401);

    // Table 25: Recommendations Library
    body.extend_from_slice(b"\x00\x0025\x00\x15\x00");
    push_row0_hdr(&mut body, 700, 0b10, 1);
    push_cstr(&mut body, "Install secondary containment");

    // Table 45: Nodes
    body.extend_from_slice(b"\x00\x0045\x00\x15\x00");
    push_row0_hdr(&mut body, 800, 0b10, 1);
    push_cstr(&mut body, "Node 1: Acid Storage Tank");

    // Table 48: Deviations (parent=800)
    body.extend_from_slice(b"\x00\x0048\x00\x15\x00");
    push_row0_hdr(&mut body, 900, 0b10, 800);
    push_cstr(&mut body, "High Level");

    // Table 49: Causes (parent=900)
    body.extend_from_slice(b"\x00\x0049\x00\x15\x00");
    push_row0_hdr(&mut body, 1000, 0b10, 900);
    push_cstr(&mut body, "Level transmitter fails low");

    // Table 51: Consequences (parent=1000)
    body.extend_from_slice(b"\x00\x0051\x00\x15\x00");
    push_row0_hdr(&mut body, 1100, 0b10, 1000);
    push_cstr(&mut body, "Tank overflow causing toxic release and spill");

    // Table 50: Safeguards (two safeguards both under consequence 1100)
    body.extend_from_slice(b"\x00\x0050\x00\x15\x00");
    push_row0_hdr(&mut body, 1200, 0b10, 1100);
    push_cstr(&mut body, "High level alarm LAH-101");
    // Toggle PARENT_FIELD off (order=[0, PARENT_FIELD] -> bit 1 = 0b10) so parent stays 1100.
    push_varint16(&mut body, (1 << 2) | 1);
    push_uleb(&mut body, 0b10);
    push_cstr(&mut body, "Independent high-high level trip LSHH-102");

    // Table 53: RecLinks (parent=1100)
    body.extend_from_slice(b"\x00\x0053\x00\xa5\x00");
    push_row0_hdr(&mut body, 1300, 0b10, 1100);
    push_ref_full(&mut body, 700);

    // Table 52: RiskRatings — TWO categories rated for the SAME consequence 1100!
    body.extend_from_slice(b"\x00\x0052\x00\xa5\x2b\xa5\x00");
    // Row 0: SAF - PUB (300), S=2 (100), L=2 (200) -> High
    push_row0_hdr(&mut body, 1500, 0b1110, 1100);
    push_ref_full(&mut body, 200);
    push_ref_full(&mut body, 100);
    push_ref_full(&mut body, 300);
    // Row 1: ENV (301), S=1 (101), L=1 (201) -> Low (toggle PARENT_FIELD off: order=[0,1,2,PARENT] -> bit 3 = 0b1000)
    push_varint16(&mut body, (1 << 2) | 1);
    push_uleb(&mut body, 0b1000);
    push_ref_full(&mut body, 201);
    push_ref_full(&mut body, 101);
    push_ref_full(&mut body, 301);

    body.extend_from_slice(&[0, 0, 0]);

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut comp = cfb::CompoundFile::create(&mut cursor).unwrap();
        let digest = Md5::digest(&body);
        let mut contents = comp.create_stream("/CONTENTS").unwrap();
        contents.write_all(&body).unwrap();
        contents.write_all(&digest).unwrap();
        let mut md5sums = comp.create_stream("/MD5SUMS").unwrap();
        md5sums.write_all(&1u32.to_le_bytes()).unwrap();
    }
    let dir = tempfile::tempdir().unwrap();
    let pha_path = dir.path().join("multi-cat.pha");
    std::fs::write(&pha_path, cursor.into_inner()).unwrap();

    let prev = preview(&pha_path, None, None).unwrap();
    assert_eq!(prev.rows.len(), 1, "multi-category consequence must stay on ONE row, got {}", prev.rows.len());
    assert_eq!(prev.rows[0].safeguards, ["High level alarm LAH-101", "Independent high-high level trip LSHH-102"]);
    assert_eq!(prev.rows[0].recommendations, ["Install secondary containment"]);

    let target = dir.path().join("MultiCat.hazw");
    let created = create(&pha_path, None, None, &target, "MultiCat").unwrap();
    let scenarios: Vec<_> = created.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(scenarios.len(), 1, "expected exactly 1 scenario record");
    let sc = scenarios[0];
    assert_eq!(sc.values.get("risk.after.s.cat1").map(String::as_str), Some("s2"), "SAF severity missing");
    assert_eq!(sc.values.get("risk.after.s.cat2").map(String::as_str), Some("s1"), "ENV severity missing");
    assert_eq!(sc.values.get("risk.after.l").map(String::as_str), Some("l2"), "conservative likelihood expected");
    assert_eq!(of(&created.opened.records, Kind::Safeguard).len(), 2);
    assert_eq!(of(&created.opened.records, Kind::Recommendation).len(), 1);
}

/// Builds a made-up native `.pha` file table by table, as the reader expects it.
#[derive(Default)]
struct Native {
    body: Vec<u8>,
}

/// What a made-up cell holds.
enum Cell<'a> {
    Words(&'a str),
    Row(u64),
}

impl Native {
    fn new() -> Native {
        let mut body = vec![0u8; 0x33];
        body.extend_from_slice(&[0, 0, 0, 0, 0, 0, b'0', 0, 0]);
        body.extend_from_slice(b"\x00\x00EDIT_HISTORY\x00\x00");
        Native { body }
    }

    fn short(&mut self, value: u32) {
        assert!(value < 0x8000, "made-up ids stay small");
        self.body.extend_from_slice(&(value as u16).to_le_bytes());
    }

    /// One table. Every row fills every column; rows are (id, parent, cells), both rising.
    fn table(mut self, id: &str, columns: &[u8], rows: &[(u32, u32, &[Cell<'_>])]) -> Native {
        self.body.extend_from_slice(&[0, 0]);
        self.body.extend_from_slice(id.as_bytes());
        self.body.push(0);
        self.body.extend_from_slice(columns);
        self.body.push(0);
        // A row under the same parent as the row before does not repeat it. Its mask then
        // turns the parent off, and that moves the parent to the front of the order.
        let (mut before, mut parent_on, mut parent_at) = ((0, 0), true, 0);
        for (at, (row, parent, cells)) in rows.iter().enumerate() {
            if at == 0 {
                parent_at = cells.len();
                self.short((row << 2) | 1);
                self.body.push(((1u32 << (cells.len() + 1)) - 2) as u8);
            } else if (*parent != before.1) == parent_on {
                self.short((row - before.0) << 2);
            } else {
                self.short(((row - before.0) << 2) | 1);
                self.body.push(1 << parent_at);
                (parent_on, parent_at) = (!parent_on, 0);
            }
            if parent_on {
                self.short(parent - before.1 - 1);
            }
            before = (*row, *parent);
            for cell in *cells {
                match cell {
                    Cell::Words(words) => {
                        self.body.extend_from_slice(words.as_bytes());
                        self.body.push(0);
                    }
                    Cell::Row(id) => self.body.extend_from_slice(&[
                        (id & 0x7F) as u8 | 0x80,
                        ((id >> 7) & 0x7F) as u8 | 0x80,
                        ((id >> 14) & 0x7F) as u8,
                    ]),
                }
            }
        }
        self
    }

    fn save(mut self, dir: &std::path::Path) -> std::path::PathBuf {
        use md5::{Digest, Md5};
        use std::io::Write;
        self.body.extend_from_slice(&[0, 0, 0]);
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut comp = cfb::CompoundFile::create(&mut cursor).unwrap();
            let mut contents = comp.create_stream("/CONTENTS").unwrap();
            contents.write_all(&self.body).unwrap();
            contents.write_all(&Md5::digest(&self.body)).unwrap();
            comp.create_stream("/MD5SUMS").unwrap().write_all(&1u32.to_le_bytes()).unwrap();
        }
        let path = dir.join("made-up.pha");
        std::fs::write(&path, cursor.into_inner()).unwrap();
        path
    }
}

const WORDS: u8 = 0x15;
const LINK: u8 = 0xa5;

/// The HAZOP part every made-up file needs: one node, deviation, cause and consequence.
fn with_one_row(native: Native) -> Native {
    native
        .table("45", &[WORDS], &[(800, 1, &[Cell::Words("Node 1: Reactor")])])
        .table("48", &[WORDS], &[(900, 800, &[Cell::Words("High Temp")])])
        .table("49", &[WORDS], &[(1000, 900, &[Cell::Words("Cooling failure")])])
        .table("51", &[WORDS], &[(1100, 1000, &[Cell::Words("Runaway reaction")])])
}

#[test]
fn native_phapro_checklists_come_in_with_last_times_answers() {
    let dir = tempfile::tempdir().unwrap();
    let native = Native::new()
        .table("28", &[WORDS, 0x03], &[(50, 1, &[Cell::Words("N"), Cell::Words("No")])])
        .table(
            "26",
            &[WORDS],
            &[(100, 1, &[Cell::Words("Control room")]), (101, 1, &[Cell::Words("Temporary buildings")])],
        )
        .table(
            "27",
            &[WORDS],
            &[
                (200, 100, &[Cell::Words("\u{1}\u{19}<b>Is the control room upwind?</b>")]),
                (201, 100, &[Cell::Words("Is there a second way out?")]),
                (202, 101, &[Cell::Words("Are trailers outside the blast zone?")]),
            ],
        )
        // The second question was never answered; the third was answered twice.
        .table(
            "34",
            &[WORDS],
            &[
                (300, 200, &[Cell::Words("Yes, seen on site.")]),
                (301, 202, &[Cell::Words("No trailers.")]),
                (302, 202, &[Cell::Words("One expected next year.")]),
            ],
        )
        .table("39", &[WORDS], &[(400, 1, &[Cell::Words("Labels")])])
        .table("40", &[WORDS], &[(500, 400, &[Cell::Words("Are valves labelled?")])])
        // Another template: an answer picked from the Yes / No list, with a comment.
        .table("41", &[LINK, 0x03], &[(600, 500, &[Cell::Row(50), Cell::Words("HV-9 has no tag")])]);
    let path = with_one_row(native).save(dir.path());

    let prev = preview(&path, None, None).unwrap();
    assert_eq!((prev.report.counts.checklists, prev.report.counts.questions), (2, 4));
    assert!(!prev.report.left_out.iter().any(|g| g.title.contains("hecklist")), "{:?}", prev.report.left_out);

    let created = create(&path, None, None, &dir.path().join("Lists.hazw"), "Lists").unwrap();
    assert!(created.opened.notice.as_ref().unwrap().contains("4 checklist questions"));
    let report = std::fs::read_to_string(&created.report).unwrap();
    assert!(report.contains("2 checklists with 4 questions"), "{report}");

    let record = created.opened.records.iter().find(|r| r.id == "setup:checklists").unwrap();
    let data: serde_json::Value = serde_json::from_str(&record.detail).unwrap();
    let lists = data["checklists"].as_array().unwrap();
    assert_eq!(lists[0]["title"], "Facility Siting");
    assert_eq!(lists[0]["sections"], serde_json::json!(["Control room", "Temporary buildings"]));
    assert_eq!(lists[1]["title"], "Human Factors");
    let questions = lists[0]["questions"].as_array().unwrap();
    assert_eq!(questions.len(), 3);
    assert_eq!(questions[0]["prompt"], "Is the control room upwind?");
    assert_eq!(questions[0]["section"], "Control room");
    assert_eq!(questions[0]["type"], "yes-no-na");
    assert_eq!(questions[0]["lastTime"], serde_json::json!({ "answer": "Yes, seen on site.", "comment": "" }));
    assert!(questions[0].get("answer").is_none(), "the new answer starts blank");
    assert!(questions[1].get("lastTime").is_none());
    assert_eq!(questions[2]["lastTime"]["answer"], "No trailers.; One expected next year.");
    let picked = serde_json::json!({ "answer": "No", "comment": "HV-9 has no tag" });
    assert_eq!(lists[1]["questions"][0]["lastTime"], picked);
}

/// The matrix tables: two severities, two frequencies, two categories, two ranks.
fn with_matrix(native: Native) -> Native {
    native
        .table(
            "1",
            &[0x03, WORDS, WORDS],
            &[
                (10, 1, &[Cell::Words(""), Cell::Words(""), Cell::Words("1")]),
                (11, 1, &[Cell::Words(""), Cell::Words(""), Cell::Words("2")]),
            ],
        )
        .table(
            "4",
            &[WORDS, 0x03],
            &[(20, 1, &[Cell::Words("1"), Cell::Words("Rare")]), (21, 1, &[Cell::Words("2"), Cell::Words("Yearly")])],
        )
        .table(
            "13",
            &[WORDS, 0x03],
            &[
                (30, 1, &[Cell::Words("SAF"), Cell::Words("Safety")]),
                (31, 1, &[Cell::Words("ENV"), Cell::Words("Environment")]),
            ],
        )
        .table(
            "14",
            &[0x03, WORDS, 0x03],
            &[
                (40, 1, &[Cell::Words(""), Cell::Words("High"), Cell::Words("Act")]),
                (41, 1, &[Cell::Words(""), Cell::Words("Low"), Cell::Words("Accept")]),
            ],
        )
        .table("2", &[LINK, 0x2b], &[(50, 11, &[Cell::Row(21), Cell::Row(40)])])
}

#[test]
fn a_study_rated_once_gets_one_rating_column() {
    let dir = tempfile::tempdir().unwrap();
    let rating: &[(u32, u32, &[Cell<'_>])] = &[(1500, 1100, &[Cell::Row(21), Cell::Row(11), Cell::Row(30)])];
    let path = with_one_row(with_matrix(Native::new())).table("52", &[LINK, 0x2b, LINK], rating).save(dir.path());
    let created = create(&path, None, None, &dir.path().join("Once.hazw"), "Once").unwrap();
    let records = &created.opened.records;
    let setting = |id: &str| records.iter().find(|r| r.id == id).unwrap().detail.clone();
    let matrix: hazwright_core::Matrix = serde_json::from_str(&setting("setup:matrix")).unwrap();
    assert_eq!(matrix.stages.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["after"]);
    let hazop: hazwright_core::HazopSetup = serde_json::from_str(&setting("setup:hazop")).unwrap();
    let columns: Vec<&str> = hazop.columns.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(columns[..5], ["cause", "consequence", "safeguards", "risk:after", "recommendations"]);
    let scenario = records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert_eq!(scenario.values["risk.after.s.cat1"], "s2");
}

#[test]
fn severity_descriptions_go_to_the_category_they_are_about() {
    let dir = tempfile::tempdir().unwrap();
    let mut native = Native::new();
    // The template's list of headings comes before the tables.
    let at = native.body.len() - b"\x00\x00EDIT_HISTORY\x00\x00".len();
    let list = b"\xDD\x02\x08S\x00\x02Severity\x00\x01\xDD\x04\x08S\x00\x02Safety\x00\x01\
        \xDD\x06\x08\x02Environmental harm\x00\x01\xDD\x08\x08\x02Mystery\x00\x01\xDD\x02\x08L\x00\x02Likelihood\x00";
    native.body.splice(at..at, list.iter().copied());
    // Columns named 2, 3 and 4, which the template added: an even code, text, the name.
    let columns = [&[0x03u8, 0x15, 0x15][..], b"\x04\x092\x00", b"\x06\x093\x00", b"\x08\x094\x00"].concat();
    let level = |code, safety, business, mystery| ["", "", code, safety, business, mystery].map(Cell::Words);
    let native = with_matrix(native).table(
        "1",
        &columns,
        &[
            (10, 1, &level("1", "First aid", "Small spill", "Small")),
            (11, 1, &level("2", "Lost time", "Large spill", "Large")),
        ],
    );
    let path = with_one_row(native).save(dir.path());
    let created = create(&path, None, None, &dir.path().join("Words.hazw"), "Words").unwrap();
    let setting = created.opened.records.iter().find(|r| r.id == "setup:matrix").unwrap();
    let matrix: hazwright_core::Matrix = serde_json::from_str(&setting.detail).unwrap();
    assert_eq!(matrix.severities[1].by_category["cat1"], "Lost time");
    assert_eq!(matrix.severities[0].by_category["cat2"], "Small spill", "matched by the code ENV");
    assert_eq!(matrix.severities[0].description, "Mystery: Small", "no category fits, so nothing is guessed");
    assert_eq!(matrix.likelihoods[0].name, "Rare");
    let notes = std::fs::read_to_string(&created.report).unwrap();
    assert!(notes.contains("“Environmental harm” are under the category “ENV"), "{notes}");
}

#[test]
fn drawing_numbers_go_in_the_pid_box_the_study_has() {
    let dir = tempfile::tempdir().unwrap();
    let path = with_one_row(Native::new().table(
        "10",
        &[WORDS],
        &[(60, 1, &[Cell::Words("FA-300")]), (61, 1, &[Cell::Words("FA-301")])],
    ))
    .table("47", &[LINK], &[(810, 800, &[Cell::Row(60)]), (811, 800, &[Cell::Row(61)])])
    .save(dir.path());
    let standard = hazwright_core::standard_setup("equipment", "harm").unwrap();
    for (at, setup) in [None, Some(standard.as_str())].into_iter().enumerate() {
        let created = create(&path, None, setup, &dir.path().join(format!("Box{at}.hazw")), "Box").unwrap();
        let records = &created.opened.records;
        let node = records.iter().find(|r| r.kind == Kind::Node).unwrap();
        assert_eq!(node.values["col.drawing"], "FA-300; FA-301");
        let setting = &records.iter().find(|r| r.id == "setup:hazop").unwrap().detail;
        let hazop: hazwright_core::HazopSetup = serde_json::from_str(setting).unwrap();
        let boxes = hazop.node_fields.iter().filter(|f| f.name.contains("P&ID") || f.name.contains("rawing"));
        assert_eq!(boxes.count(), 1, "one box for drawings: {:?}", hazop.node_fields);
    }
}

#[test]
fn recommendations_keep_the_number_they_had() {
    let dir = tempfile::tempdir().unwrap();
    let native = with_one_row(Native::new())
        .table(
            "25",
            &[WORDS],
            &[
                (70, 1, &[Cell::Words("Add a low flow trip")]),
                (71, 1, &[Cell::Words("Repaint the line")]),
                (72, 1, &[Cell::Words("Test PSV-200 yearly")]),
            ],
        )
        .table("53", &[LINK], &[(1300, 1100, &[Cell::Row(72)]), (1301, 1100, &[Cell::Row(70)])]);
    let path = native.save(dir.path());
    let created = create(&path, None, None, &dir.path().join("Numbers.hazw"), "Numbers").unwrap();
    let recs: Vec<(&str, &str)> = created
        .opened
        .records
        .iter()
        .filter(|r| r.kind == Kind::Recommendation)
        .map(|r| (r.text.as_str(), r.values["rec.previous_number"].as_str()))
        .collect();
    assert_eq!(recs, [("Test PSV-200 yearly", "3"), ("Add a low flow trip", "1")]);
    let report = std::fs::read_to_string(&created.report).unwrap();
    assert!(report.contains("2. Repaint the line"), "one that nothing uses is listed, not dropped: {report}");
}

#[test]
fn native_phapro_reports_tables_left_out_and_missing_core_tables() {
    let dir = tempfile::tempdir().unwrap();
    // A sessions table, and no Safeguards (50), Recommendations (53) or Risk Ratings (52).
    let sessions: &[(u32, u32, &[Cell<'_>])] = &[(200, 1, &[Cell::Words("Kick-off meeting")])];
    let path = with_one_row(Native::new().table("8", &[WORDS], sessions)).save(dir.path());

    let prev = preview(&path, None, None).unwrap();
    let group = prev.report.left_out.iter().find(|g| g.title == "Sessions / study metadata (not imported)").unwrap();
    assert!(group.lines[0].contains("1 entry"), "{:?}", group.lines);

    for missing_table in ["Safeguards", "Recommendations", "Risk Ratings"] {
        assert!(
            prev.report.notes.iter().any(|n| n.contains(missing_table)),
            "expected missing table note for {missing_table}: {:?}",
            prev.report.notes
        );
        assert!(
            prev.report.warnings.iter().any(|w| w.contains(missing_table)),
            "expected missing table warning for {missing_table}: {:?}",
            prev.report.warnings
        );
    }
}

#[test]
fn phapro_study_xml_profile_imports_all_fields_categories_and_records_unknowns() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Study>
  <Node>
    <Number>1</Number>
    <Node>Feed Pump P-101</Node>
    <DesignConditionsParameters>100 psig, 65 F</DesignConditionsParameters>
    <EquipmentID>P-101A/B</EquipmentID>
    <DrawingReference>P&amp;ID-101</DrawingReference>
    <Comment>Reviewed during 2022 revalidation</Comment>
    <Session>Day 1 AM</Session>
    <Deviation>
      <Number>1</Number>
      <Deviation>No Flow</Deviation>
      <Comment>Check pump deadhead</Comment>
      <Cause>
        <Number>1</Number>
        <Cause>Discharge valve closed</Cause>
        <CauseCategory>Human Error</CauseCategory>
          <Consequence>
            <Number>1</Number>
            <Consequence>Seal leak and environmental spill</Consequence>
            <ConsequenceCategory>ENV</ConsequenceCategory>
            <BeforeRiskReduction>
              <Severity>4</Severity>
              <Likelihood>C</Likelihood>
              <RiskRanking>High</RiskRanking>
            </BeforeRiskReduction>
            <AfterRiskReduction>
              <Severity>3</Severity>
              <Likelihood>B</Likelihood>
              <RiskRanking>Medium</RiskRanking>
            </AfterRiskReduction>
            <Safeguard>
              <Safeguard>Low flow trip FSL-101</Safeguard>
              <SafeguardCategory>Instrumented</SafeguardCategory>
            </Safeguard>
            <HAZOPRecommendation>
              <Recommendations>Install car seal on discharge valve</Recommendations>
              <Responsibility>Operations</Responsibility>
              <RecommendationPriority>High</RecommendationPriority>
              <RecommendationStatus>Open</RecommendationStatus>
            </HAZOPRecommendation>
            <UnmappedCustomTag>Keep me in report</UnmappedCustomTag>
          </Consequence>
        </Cause>
      </Deviation>
    </Node>
  </Study>"#;

    let dir = tempfile::tempdir().unwrap();
    let base = Study::create(&dir.path().join("base.hazw"), "base").unwrap();
    let mut setup_val: serde_json::Value = serde_json::from_str(&base.setup_file().unwrap()).unwrap();
    setup_val["sections"]["matrix"]["categories"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({"id": "env", "name": "ENV: Environment"}));
    let setup = serde_json::to_string(&setup_val).unwrap();
    let xml_path = dir.path().join("study_profile.xml");
    std::fs::write(&xml_path, xml).unwrap();

    let prev = preview(&xml_path, None, Some(&setup)).unwrap();
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].node, "Feed Pump P-101");
    assert_eq!(prev.rows[0].deviation, "No Flow");
    assert_eq!(prev.rows[0].cause, "Discharge valve closed");
    assert_eq!(prev.rows[0].consequence, "Seal leak and environmental spill");
    assert_eq!(prev.rows[0].safeguards, ["Low flow trip FSL-101"]);
    assert_eq!(prev.rows[0].recommendations, ["Install car seal on discharge valve"]);
    assert!(
        prev.rows[0].other.iter().any(|o| o.contains("Human Error")),
        "CauseCategory missing: {:?}",
        prev.rows[0].other
    );
    assert!(
        prev.rows[0].other.iter().any(|o| o.contains("Instrumented")),
        "SafeguardCategory missing: {:?}",
        prev.rows[0].other
    );
    assert!(
        prev.rows[0].other.iter().any(|o| o.contains("Operations") && o.contains("High") && o.contains("Open")),
        "HAZOPRecommendation details missing: {:?}",
        prev.rows[0].other
    );
    assert!(
        prev.report
            .left_out
            .iter()
            .any(|g| g.title.contains("Session") && g.lines.iter().any(|l| l.contains("Day 1 AM"))),
        "unrecognized <Session> must be in left_out: {:?}",
        prev.report.left_out
    );
    assert!(
        prev.report
            .left_out
            .iter()
            .any(|g| g.title.contains("UnmappedCustomTag") && g.lines.iter().any(|l| l.contains("Keep me in report"))),
        "unrecognized <UnmappedCustomTag> must be in left_out: {:?}",
        prev.report.left_out
    );

    let target = dir.path().join("StudyProfile.hazw");
    let created = create(&xml_path, None, Some(&setup), &target, "StudyProfile").unwrap();
    let node = created.opened.records.iter().find(|r| r.kind == Kind::Node).unwrap();
    assert!(node.values.values().any(|v| v == "100 psig, 65 F"), "DesignConditionsParameters missing");
    assert!(node.values.values().any(|v| v == "P-101A/B"), "EquipmentID missing");
    assert!(node.values.values().any(|v| v == "P&ID-101"), "DrawingReference missing");
    assert!(node.values.values().any(|v| v == "Reviewed during 2022 revalidation"), "Comment missing");

    let scenario = created.opened.records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
    assert!(
        scenario.values.contains_key("risk.before.s.env"),
        "BeforeRiskReduction severity should route to env category: {:?}",
        scenario.values
    );
    assert!(
        scenario.values.contains_key("risk.after.s.env"),
        "AfterRiskReduction severity should route to env category: {:?}",
        scenario.values
    );
    assert!(scenario.values.contains_key("risk.before.l"), "BeforeRiskReduction likelihood missing");
    assert!(scenario.values.contains_key("risk.after.l"), "AfterRiskReduction likelihood missing");
}

#[test]
fn phapro_xml_and_zipped_phax_archives_convert_cleanly() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<PHAPro>
  <StudyInfo Title="Solvent Recovery HAZOP" Site="Plant B" />
  <Safeguards>
    <Safeguard ID="SG1" Description="Relief valve PSV-200" IsIPL="true" PFD="0.01" />
  </Safeguards>
  <Nodes>
    <Node Name="Column C-200" Intent="Separate solvent overhead">
      <Deviation GuideWord="High" Parameter="Temperature">
        <Cause Description="Reboiler control valve fails open">
          <Consequence Description="Column overtemperature and relief" Severity="3" Likelihood="C">
            <Safeguard IDRef="SG1" />
            <Safeguard>High temperature alarm TAH-200</Safeguard>
            <Recommendation Responsible="Controls" Priority="High">Add independent high-temp trip</Recommendation>
          </Consequence>
        </Cause>
      </Deviation>
    </Node>
  </Nodes>
</PHAPro>"#;

    let dir = tempfile::tempdir().unwrap();
    let xml_path = dir.path().join("solvent.phax");
    std::fs::write(&xml_path, xml).unwrap();

    let prev = preview(&xml_path, None, None).unwrap();
    assert_eq!(prev.format, "PHA-Pro XML");
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].node, "Column C-200");
    assert_eq!(prev.rows[0].deviation, "High Temperature");
    assert_eq!(prev.rows[0].cause, "Reboiler control valve fails open");
    assert_eq!(prev.rows[0].consequence, "Column overtemperature and relief");
    assert_eq!(prev.rows[0].safeguards, ["Relief valve PSV-200", "High temperature alarm TAH-200"]);
    assert_eq!(prev.rows[0].recommendations, ["Add independent high-temp trip"]);

    let target = dir.path().join("Solvent.hazw");
    let created = create(&xml_path, None, None, &target, "Solvent").unwrap();
    let report = std::fs::read_to_string(&created.report).unwrap();
    assert!(report.contains("Solvent Recovery HAZOP"), "StudyInfo should be preserved in report:\n{report}");

    // Now wrap the same XML inside a ZIP `.phax` archive alongside an extra binary entry.
    let zip_bytes = store_zip(&[("study/pha.xml", xml.as_bytes()), ("attachments/diagram.bin", b"\x00\x01\x02")]);
    let phax_path = dir.path().join("packaged.phax");
    std::fs::write(&phax_path, zip_bytes).unwrap();

    let zprev = preview(&phax_path, None, None).unwrap();
    assert_eq!(zprev.format, "PHA-Pro archive");
    assert_eq!(zprev.rows.len(), 1);
    assert_eq!(zprev.rows[0].node, "Column C-200");
    assert!(
        zprev.report.left_out.iter().any(|g| g.lines.iter().any(|l| l.contains("diagram.bin"))),
        "unread zip entries must be listed in left_out"
    );

    // Oversized ZIP entry count (>256) is refused safely.
    let many_names: Vec<String> = (0..260).map(|i| format!("f{i}.xml")).collect();
    let many_entries: Vec<(&str, &[u8])> = many_names.iter().map(|n| (n.as_str(), b"<PHAPro/>".as_slice())).collect();
    let bomb_path = dir.path().join("many.phax");
    std::fs::write(&bomb_path, store_zip(&many_entries)).unwrap();
    let err = preview(&bomb_path, None, None).unwrap_err();
    assert!(err.contains("too many files"), "{err}");
}

#[test]
fn sqlite_backed_phapro_converts_and_hazwright_study_still_rejected() {
    let dir = tempfile::tempdir().unwrap();

    // 1. A real Hazwright `.hazw` SQLite study must still return the original message.
    let hazw_path = dir.path().join("existing.hazw");
    let _study = Study::create(&hazw_path, "Existing").unwrap();
    let err = preview(&hazw_path, None, None).unwrap_err();
    assert!(err.contains("already a Hazwright study"), "{err}");

    // 2. A SQLite-backed `.phapro` file with PHA tables converts cleanly.
    let pha_path = dir.path().join("modern.phapro");
    let conn = rusqlite::Connection::open(&pha_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE Nodes (NodeID INTEGER PRIMARY KEY, NodeName TEXT, DesignIntent TEXT);
         CREATE TABLE Deviations (DeviationID INTEGER PRIMARY KEY, NodeID INTEGER, Deviation TEXT);
         CREATE TABLE Causes (CauseID INTEGER PRIMARY KEY, DeviationID INTEGER, Cause TEXT);
         CREATE TABLE Consequences (ConsequenceID INTEGER PRIMARY KEY, CauseID INTEGER, Consequence TEXT);
         CREATE TABLE Safeguards (SafeguardID INTEGER PRIMARY KEY, ConsequenceID INTEGER, Safeguard TEXT);
         CREATE TABLE Recommendations (RecommendationID INTEGER PRIMARY KEY, ConsequenceID INTEGER, Recommendation TEXT);
         CREATE TABLE Sessions (SessionID INTEGER PRIMARY KEY, Date TEXT);
         INSERT INTO Nodes VALUES (1, 'Tank T-300', 'Store solvent at ambient pressure');
         INSERT INTO Deviations VALUES (1, 1, 'High level');
         INSERT INTO Causes VALUES (1, 1, 'Level transmitter LT-300 reads low');
         INSERT INTO Consequences VALUES (1, 1, 'Tank overfill to bund');
         INSERT INTO Safeguards VALUES (1, 1, 'Independent high level switch LSHH-300');
         INSERT INTO Recommendations VALUES (1, 1, 'Test LSHH-300 annually');
         INSERT INTO Sessions VALUES (1, '2026-05-01');",
    )
    .unwrap();
    drop(conn);

    let prev = preview(&pha_path, None, None).unwrap();
    assert_eq!(prev.format, "PHA-Pro (SQLite database)");
    assert_eq!(prev.rows.len(), 1);
    assert_eq!(prev.rows[0].node, "Tank T-300");
    assert_eq!(prev.rows[0].deviation, "High level");
    assert_eq!(prev.rows[0].cause, "Level transmitter LT-300 reads low");
    assert_eq!(prev.rows[0].consequence, "Tank overfill to bund");
    assert_eq!(prev.rows[0].safeguards, ["Independent high level switch LSHH-300"]);
    assert_eq!(prev.rows[0].recommendations, ["Test LSHH-300 annually"]);

    let target = dir.path().join("Modern.hazw");
    let created = create(&pha_path, None, None, &target, "Modern").unwrap();
    let report = std::fs::read_to_string(&created.report).unwrap();
    assert!(report.contains("2026-05-01"), "unmapped Sessions table must be in report:\n{report}");
}

#[test]
fn corrupt_and_truncated_phapro_files_never_panic() {
    let dir = tempfile::tempdir().unwrap();

    // 1. Truncated Jet header (only 24 bytes)
    let mut trunc_jet = vec![0u8; 24];
    trunc_jet[4..20].copy_from_slice(b"Standard Jet DB\0");
    trunc_jet[20] = 0x01;

    // 2. Corrupt Jet 4 with cyclic TDEF next_page, huge num_cols, and bad row pointers
    let mut corrupt_jet = vec![0u8; 4096 * 4];
    corrupt_jet[4..20].copy_from_slice(b"Standard Jet DB\0");
    corrupt_jet[20] = 0x01;
    // Page 2: TDEF pointing to itself (cycle) with num_cols = 0xFFFF
    corrupt_jet[4096 * 2] = 0x02;
    corrupt_jet[4096 * 2 + 4..4096 * 2 + 8].copy_from_slice(&2u32.to_le_bytes());
    corrupt_jet[4096 * 2 + 45..4096 * 2 + 47].copy_from_slice(&0xFFFFu16.to_le_bytes());
    // Page 3: Data page with garbage row count & out-of-bounds row pointers
    corrupt_jet[4096 * 3] = 0x01;
    corrupt_jet[4096 * 3 + 4..4096 * 3 + 8].copy_from_slice(&2u32.to_le_bytes());
    corrupt_jet[4096 * 3 + 12..4096 * 3 + 14].copy_from_slice(&0x00FFu16.to_le_bytes());
    corrupt_jet[4096 * 3 + 14..4096 * 3 + 16].copy_from_slice(&0x0FFFu16.to_le_bytes());

    // 3. Truncated SQLite header
    let trunc_sqlite = b"SQLite format 3\0not-a-real-db".to_vec();

    // 4. Malformed XML
    let bad_xml = b"<PHAPro><Node Name=\"unclosed\"><Cause>broken".to_vec();

    // 5. Short binary garbage with `.phapro` extension
    let short_bin = vec![0xDE, 0xAD, 0xBE, 0xEF];

    for (name, bytes) in [
        ("trunc.phapro", trunc_jet),
        ("corrupt.phapro", corrupt_jet),
        ("bad_sqlite.pha", trunc_sqlite),
        ("bad_xml.phax", bad_xml),
        ("short.phapro", short_bin),
    ] {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        let res = preview(&path, None, None);
        assert!(res.is_err(), "{name} should return clean Err instead of panicking");
    }
}

#[test]
fn phapro_xml_cause_with_multiple_consequences_emits_one_cause_and_multiple_scenarios() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<PHAPro>
  <Node Name="Pump P-101">
    <Deviation Name="No flow">
      <Cause Description="Discharge valve fails closed">
        <Consequence Description="Pump deadhead">
          <Safeguard>Low flow alarm</Safeguard>
          <Severity>4</Severity>
          <Likelihood>C</Likelihood>
        </Consequence>
        <Consequence Description="Mechanical seal leak">
          <Safeguard>Seal flush monitor</Safeguard>
          <Severity>3</Severity>
          <Likelihood>B</Likelihood>
        </Consequence>
      </Cause>
    </Deviation>
  </Node>
</PHAPro>"#;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("multi.phax");
    std::fs::write(&path, xml).unwrap();

    let p = preview(&path, None, None).unwrap();
    assert_eq!(p.report.counts.causes, 1);
    assert_eq!(p.report.counts.consequences, 2);
    assert_eq!(p.rows.len(), 2);
    assert_eq!((p.rows[0].letter.as_str(), p.rows[0].span, p.rows[0].same_cause), ("a", 2, false));
    assert_eq!((p.rows[1].letter.as_str(), p.rows[1].span, p.rows[1].same_cause), ("b", 0, true));

    let done = create(&path, None, None, &dir.path().join("XmlMulti.hazw"), "XmlMulti").unwrap();
    let causes: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(causes.len(), 1);
    assert_eq!(scenarios.len(), 2);
    assert_eq!(causes[0].text, "Discharge valve fails closed");
    assert!(scenarios.iter().all(|s| s.text.is_empty() && s.parent.as_deref() == Some(causes[0].id.as_str())));
    assert_eq!(scenarios[0].detail, "Pump deadhead");
    assert_eq!(scenarios[1].detail, "Mechanical seal leak");
}

#[test]
fn phapro_sqlite_relational_cause_with_multiple_consequences_groups_under_one_cause() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("multi.pha");
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE Nodes (NodeID INTEGER PRIMARY KEY, NodeName TEXT);
         CREATE TABLE Deviations (DeviationID INTEGER PRIMARY KEY, NodeID INTEGER, Deviation TEXT);
         CREATE TABLE Causes (CauseID INTEGER PRIMARY KEY, DeviationID INTEGER, Description TEXT);
         CREATE TABLE Consequences (ConsequenceID INTEGER PRIMARY KEY, CauseID INTEGER, Description TEXT, Severity TEXT, Likelihood TEXT);
         CREATE TABLE Safeguards (SafeguardID INTEGER PRIMARY KEY, ConsequenceID INTEGER, Description TEXT);
         INSERT INTO Nodes VALUES (1, 'Separator V-101');
         INSERT INTO Deviations VALUES (10, 1, 'High level');
         INSERT INTO Causes VALUES (100, 10, 'LT-101 reads low');
         INSERT INTO Consequences VALUES (1000, 100, 'Drum overfills', '4', 'D');
         INSERT INTO Consequences VALUES (1001, 100, 'Flare relief lifts', '3', 'C');
         INSERT INTO Safeguards VALUES (2000, 1000, 'LAHH-101');
         INSERT INTO Safeguards VALUES (2001, 1001, 'PSV-101');",
    )
    .unwrap();
    drop(conn);

    let p = preview(&db_path, None, None).unwrap();
    assert_eq!(p.report.counts.causes, 1);
    assert_eq!(p.report.counts.consequences, 2);

    let done = create(&db_path, None, None, &dir.path().join("RelMulti.hazw"), "RelMulti").unwrap();
    let causes: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<_> = done.opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(causes.len(), 1);
    assert_eq!(scenarios.len(), 2);
    assert_eq!(causes[0].text, "LT-101 reads low");
    assert!(scenarios.iter().all(|s| s.text.is_empty() && s.parent.as_deref() == Some(causes[0].id.as_str())));
    assert_eq!(scenarios[0].detail, "Drum overfills");
    assert_eq!(scenarios[1].detail, "Flare relief lifts");
}

#[test]
fn real_customer_phapro_samples_regression_when_present() {
    let samples_dir = std::path::Path::new("/home/antigravity/phapro-samples");
    if !samples_dir.is_dir() {
        return;
    }

    let check_tree = |records: &[Record], label: &str| {
        let cause_ids: std::collections::HashSet<&str> =
            records.iter().filter(|r| r.kind == Kind::Cause).map(|r| r.id.as_str()).collect();
        let mut children_per_cause: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
        for s in records.iter().filter(|r| r.kind == Kind::Scenario) {
            assert!(s.text.is_empty(), "{label}: scenario.text must be empty, got {:?}", s.text);
            let parent = s.parent.as_deref().unwrap_or("");
            assert!(cause_ids.contains(parent), "{label}: scenario parent {parent:?} is not a Kind::Cause");
            *children_per_cause.entry(parent).or_default() += 1;
        }
        for cid in &cause_ids {
            assert!(children_per_cause.get(cid).copied().unwrap_or(0) >= 1, "{label}: cause {cid} has 0 consequences");
        }
        children_per_cause.values().filter(|&&n| n > 1).count()
    };

    // 1. Combined .pha: 22 nodes / 552 devs / 779 causes / 839 consequence rows / 579 sg links / 16 rec links / 197 rated.
    let combined = samples_dir.join("2022.ECOLAB.Combined.PHA.FINAL.pha");
    if combined.is_file() {
        let dir = tempfile::tempdir().unwrap();
        let done = create(&combined, None, None, &dir.path().join("Combined.hazw"), "Combined").unwrap();
        let recs = &done.opened.records;
        let nodes = recs.iter().filter(|r| r.kind == Kind::Node).count();
        let devs = recs.iter().filter(|r| r.kind == Kind::Deviation).count();
        let causes = recs.iter().filter(|r| r.kind == Kind::Cause).count();
        let scenarios = recs.iter().filter(|r| r.kind == Kind::Scenario).count();
        let by_id: std::collections::HashMap<&str, &Record> = recs.iter().map(|r| (r.id.as_str(), r)).collect();
        let sg_links = recs
            .iter()
            .filter(|r| {
                r.kind == Kind::Link
                    && r.item.as_deref().and_then(|id| by_id.get(id)).is_some_and(|i| i.kind == Kind::Safeguard)
            })
            .count();
        let rec_links = recs
            .iter()
            .filter(|r| {
                r.kind == Kind::Link
                    && r.item.as_deref().and_then(|id| by_id.get(id)).is_some_and(|i| i.kind == Kind::Recommendation)
            })
            .count();
        let rated =
            recs.iter().filter(|r| r.kind == Kind::Scenario && r.values.keys().any(|k| k.starts_with("risk."))).count();
        let multi = check_tree(recs, "Combined.pha");
        assert_eq!(nodes, 22, "Combined.pha nodes");
        assert_eq!(devs, 552, "Combined.pha deviations");
        assert_eq!(causes, 779, "Combined.pha causes");
        assert_eq!(scenarios, 839, "Combined.pha consequences");
        assert_eq!(sg_links, 579, "Combined.pha safeguard links");
        assert_eq!(rec_links, 16, "Combined.pha recommendation links");
        assert_eq!(rated, 197, "Combined.pha rated scenarios");
        assert_eq!(multi, 53, "Combined.pha multi-consequence causes (60 extra rows)");
    }

    // 2. Addendum .pha: 4 nodes / 85 devs / 135 causes / 154 consequence rows.
    let addendum = samples_dir.join("2022.ECOLAB.Addendum PHA.pha");
    if addendum.is_file() {
        let dir = tempfile::tempdir().unwrap();
        let done = create(&addendum, None, None, &dir.path().join("Addendum.hazw"), "Addendum").unwrap();
        let recs = &done.opened.records;
        let nodes = recs.iter().filter(|r| r.kind == Kind::Node).count();
        let devs = recs.iter().filter(|r| r.kind == Kind::Deviation).count();
        let causes = recs.iter().filter(|r| r.kind == Kind::Cause).count();
        let scenarios = recs.iter().filter(|r| r.kind == Kind::Scenario).count();
        let multi = check_tree(recs, "Addendum.pha");
        assert_eq!(nodes, 4, "Addendum.pha nodes");
        assert_eq!(devs, 85, "Addendum.pha deviations");
        assert_eq!(causes, 135, "Addendum.pha causes");
        assert_eq!(scenarios, 154, "Addendum.pha consequences");
        assert_eq!(multi, 18, "Addendum.pha multi-consequence causes");
    }

    // 3. Word customer samples: HAZOP Study Worksheet.docx & NALCO.Blending.HAZOP Study Worksheet.docx.
    for filename in ["HAZOP Study Worksheet.docx", "NALCO.Blending.HAZOP Study Worksheet.docx"] {
        let path = samples_dir.join(filename);
        if path.is_file() {
            let dir = tempfile::tempdir().unwrap();
            let done = create(&path, None, None, &dir.path().join("Word.hazw"), "Word").unwrap();
            let recs = &done.opened.records;
            let causes = recs.iter().filter(|r| r.kind == Kind::Cause).count();
            let scenarios = recs.iter().filter(|r| r.kind == Kind::Scenario).count();
            let multi = check_tree(recs, filename);
            assert!(causes > 0 && scenarios >= causes, "{filename}: causes={causes}, scenarios={scenarios}");
            assert!(
                multi > 0,
                "{filename}: expected multi-consequence causes (causes={causes}, scenarios={scenarios})"
            );
        }
    }
}
