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
fn uncommon_jet_version_refuses_loose_text_by_default_and_recovers_on_opt_in() {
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

    // Default refuses loose text recovery with a clear diagnostic message.
    let err = preview(&path, None, None).unwrap_err();
    assert!(err.contains("opt-in") && err.contains("text recovery"), "unexpected error: {err}");

    // Explicit opt-in recovers the loose text with warnings.
    let opt_in = hazwright_import::Plan { allow_text_recovery: true, ..Default::default() };
    let prev = preview(&path, Some(opt_in.clone()), None).unwrap();
    assert!(prev.rows.iter().any(|r| r.cause.contains("Loss of cooling water to condenser E-201")));
    assert!(prev.report.warnings.iter().any(|w| w.contains("uncommon Jet/ACE") || w.contains("forced text recovery")));

    let target = dir.path().join("Future.hazw");
    let created = create(&path, Some(opt_in), None, &target, "Future").unwrap();
    let report = std::fs::read_to_string(&created.report).unwrap();
    assert!(report.contains("Loss of cooling water to condenser E-201"));

    // Unrecognized binary `.phapro` with printable text also refuses by default and recovers on opt-in.
    let mut unknown = vec![0u8; 256];
    let msg = b"High pressure in separator V-900";
    unknown[64..64 + msg.len()].copy_from_slice(msg);
    let unknown_path = dir.path().join("mystery.phapro");
    std::fs::write(&unknown_path, unknown).unwrap();

    let err = preview(&unknown_path, None, None).unwrap_err();
    assert!(err.contains("opt-in") && err.contains("text recovery"), "unexpected error: {err}");

    let opt_in = hazwright_import::Plan { allow_text_recovery: true, ..Default::default() };
    let prev = preview(&unknown_path, Some(opt_in), None).unwrap();
    assert!(prev.rows.iter().any(|r| r.cause.contains("High pressure in separator V-900")));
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
