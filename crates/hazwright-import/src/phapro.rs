//! Best-effort forced converter for PHA-Pro files (`.phapro`, `.pha`, `.mdb`, `.accdb`, `.phax`).
//!
//! PHA-Pro has used several storage containers across versions:
//! 1. Microsoft Jet 3 / Jet 4 / ACE databases (`.phapro`, `.pha`, `.mdb`, `.accdb`)
//! 2. XML or ZIP-wrapped XML archives (`.phapro`, `.phax`, `.xml`)
//! 3. SQLite 3 databases (newer `.phapro`, `.pha`)
//!
//! Everything is read with strict bounds checks so corrupt or truncated files never panic.
//! Nothing is dropped silently: unmapped tables, unlinked records, and extra fields are
//! written into the import report alongside clear warnings to review against the original.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::Path;

use hazwright_core::{
    Column, HazopSetup, Imported, Kind, LopaSetup, Matrix, Named, Record, Width, clean, match_key,
};
use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader as XmlReader;

use crate::Outcome;
use crate::build::Builder;
use crate::read::{Source, Table};
use crate::report::Report;
use crate::tabular::{distinct_names, matching_level, review};

// ---- safety bounds ----

const MAX_JET_PAGES: usize = 50_000;
const MAX_JET_TABLES: usize = 512;
const MAX_JET_COLS: usize = 256;
const MAX_JET_REAL_IDX: usize = 1_024;
const MAX_JET_ROWS_PER_TABLE: usize = 100_000;
const MAX_TDEF_CHAIN: usize = 64;
const MAX_MEMO_BYTES: usize = 1_048_576;
const MAX_MEMO_CHAIN: usize = 256;

const MAX_ZIP_ENTRIES: usize = 256;
const MAX_ZIP_UNPACKED_BYTES: u64 = 50_000_000;

const MAX_XML_DEPTH: usize = 64;
const MAX_XML_ELEMENTS: usize = 500_000;

const MAX_SQLITE_TABLES: usize = 256;
const MAX_SQLITE_ROWS_PER_TABLE: usize = 100_000;
const MAX_SQLITE_TOTAL_CELLS: usize = 2_000_000;

// ---- public types ----

/// What was extracted from a PHA-Pro file before converting to Hazwright records.
#[derive(Debug, Clone)]
pub struct PhaProData {
    pub format: &'static str,
    pub payload: PhaProPayload,
    pub warnings: Vec<String>,
    pub notes: Vec<String>,
    pub left_out: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
pub enum PhaProPayload {
    /// Structured hierarchical or relational PHA-Pro study.
    Structured(Box<PhaProStudy>),
    /// Flat worksheet table(s) to route through Hazwright's interactive tabular importer.
    Tables { tables: Vec<Table>, document: bool },
}

/// Intermediate representation of a PHA-Pro study extracted from Jet, SQLite, or XML.
#[derive(Debug, Clone, Default)]
pub struct PhaProStudy {
    pub nodes: Vec<PhaNode>,
    pub lopa_sheets: Vec<PhaLopa>,
}

#[derive(Debug, Clone, Default)]
pub struct PhaNode {
    pub name: String,
    pub intent: String,
    pub fields: Vec<(String, String)>,
    pub deviations: Vec<PhaDeviation>,
}

#[derive(Debug, Clone, Default)]
pub struct PhaDeviation {
    pub name: String,
    pub notes: Vec<String>,
    pub scenarios: Vec<PhaScenario>,
}

#[derive(Debug, Clone, Default)]
pub struct PhaScenario {
    pub cause: String,
    pub consequence: String,
    pub safeguards: Vec<PhaItem>,
    pub recommendations: Vec<PhaItem>,
    pub severity_before: String,
    pub likelihood_before: String,
    pub risk_before: String,
    pub severity_after: String,
    pub likelihood_after: String,
    pub risk_after: String,
    pub extra: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct PhaItem {
    pub text: String,
    pub details: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct PhaLopa {
    pub title: String,
    pub consequence: String,
    pub event: String,
    pub frequency: String,
    pub layers: Vec<(String, String)>,
    pub modifiers: Vec<(String, String)>,
    pub extra: Vec<(String, String)>,
}

/// A raw database or XML table before schema classification.
#[derive(Debug, Clone, Default)]
struct RawTable {
    name: String,
    columns: Vec<String>,
    rows: Vec<Vec<String>>,
}

// ---- format detection helpers ----

/// True if `bytes` carries a Microsoft Jet or ACE database header signature.
pub(crate) fn is_jet_header(bytes: &[u8]) -> bool {
    bytes.len() >= 19
        && (bytes[4..].starts_with(b"Standard Jet DB") || bytes[4..].starts_with(b"Standard ACE DB"))
}

/// True if `text` looks like PHA-Pro XML (and NOT HTML or Excel XML Spreadsheet).
pub(crate) fn looks_like_phapro_xml(text: &str) -> bool {
    let head: String = text.chars().take(4096).collect();
    let lower = head.to_lowercase();
    if lower.contains("urn:schemas-microsoft-com:office:spreadsheet") {
        return false;
    }
    if ["<!doctype html", "<html", "<head", "<body", "<meta"].iter().any(|t| lower.contains(t)) {
        return false;
    }
    [
        "<phapro",
        "<pha_pro",
        "<phastudy",
        "<pha ",
        "<pha>",
        "<hazop",
        "<node",
        "<deviation",
        "<cause",
        "<consequence",
        "<safeguard",
        "<recommendation",
        "<worksheet",
        "<dataroot",
        "<study",
    ]
    .iter()
    .any(|tag| lower.contains(tag))
}

// ============================================================================
// 1. PURE-RUST MICROSOFT JET 3 / JET 4 / ACE PAGE READER
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JetVersion {
    Jet3,
    Jet4,
    Ace(u8),
    Unknown(u8),
}

impl JetVersion {
    fn page_size(self) -> usize {
        match self {
            JetVersion::Jet3 => 2048,
            JetVersion::Jet4 | JetVersion::Ace(_) | JetVersion::Unknown(_) => 4096,
        }
    }

    fn is_jet3(self) -> bool {
        matches!(self, JetVersion::Jet3)
    }

    fn label(self) -> &'static str {
        match self {
            JetVersion::Jet3 => "PHA-Pro (Jet 3 database)",
            JetVersion::Jet4 => "PHA-Pro (Jet 4 database)",
            JetVersion::Ace(_) => "PHA-Pro (ACE database)",
            JetVersion::Unknown(_) => "PHA-Pro (Jet/ACE database)",
        }
    }
}

#[derive(Debug, Clone)]
struct JetColumn {
    name: String,
    col_type: u8,
    col_num: u16,
    var_col_num: u16,
    row_col_num: u16,
    is_fixed: bool,
    fixed_offset: u16,
    col_size: u16,
}

#[derive(Debug, Clone)]
struct JetTableDef {
    table_type: u8,
    columns: Vec<JetColumn>,
}

fn read_u16_le(slice: &[u8], offset: usize) -> Option<u16> {
    let bytes: [u8; 2] = slice.get(offset..offset.checked_add(2)?)?.try_into().ok()?;
    Some(u16::from_le_bytes(bytes))
}

fn read_i16_le(slice: &[u8], offset: usize) -> Option<i16> {
    let bytes: [u8; 2] = slice.get(offset..offset.checked_add(2)?)?.try_into().ok()?;
    Some(i16::from_le_bytes(bytes))
}

fn read_u32_le(slice: &[u8], offset: usize) -> Option<u32> {
    let bytes: [u8; 4] = slice.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

fn read_i32_le(slice: &[u8], offset: usize) -> Option<i32> {
    let bytes: [u8; 4] = slice.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
    Some(i32::from_le_bytes(bytes))
}

fn read_i64_le(slice: &[u8], offset: usize) -> Option<i64> {
    let bytes: [u8; 8] = slice.get(offset..offset.checked_add(8)?)?.try_into().ok()?;
    Some(i64::from_le_bytes(bytes))
}

fn read_f32_le(slice: &[u8], offset: usize) -> Option<f32> {
    let bytes: [u8; 4] = slice.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
    Some(f32::from_le_bytes(bytes))
}

fn read_f64_le(slice: &[u8], offset: usize) -> Option<f64> {
    let bytes: [u8; 8] = slice.get(offset..offset.checked_add(8)?)?.try_into().ok()?;
    Some(f64::from_le_bytes(bytes))
}

fn parse_jet_version(bytes: &[u8]) -> Result<JetVersion, String> {
    if bytes.len() < 24 {
        return Err("That PHA-Pro database file is truncated and too small to read.".into());
    }
    let is_ace = bytes[4..].starts_with(b"Standard ACE DB");
    let is_jet = bytes[4..].starts_with(b"Standard Jet DB");
    if !is_ace && !is_jet {
        return Err("That file does not have a valid Microsoft Jet or ACE database header.".into());
    }
    let ver = bytes[20];
    Ok(match (is_ace, ver) {
        (false, 0x00) => JetVersion::Jet3,
        (false, 0x01) => JetVersion::Jet4,
        (true, v) if (0x02..=0x06).contains(&v) => JetVersion::Ace(v),
        (false, v) if (0x02..=0x06).contains(&v) => JetVersion::Ace(v),
        (_, v) => JetVersion::Unknown(v),
    })
}

fn page_slice(bytes: &[u8], page_size: usize, page_num: usize) -> Option<&[u8]> {
    let start = page_num.checked_mul(page_size)?;
    let end = start.checked_add(page_size)?;
    bytes.get(start..end)
}

/// Collects a TDEF page and any continuation TDEF pages (with cycle guard).
fn collect_tdef_bytes(bytes: &[u8], page_size: usize, start_page: usize) -> Option<Vec<u8>> {
    let first = page_slice(bytes, page_size, start_page)?;
    if first.first().copied() != Some(0x02) {
        return None;
    }
    let mut out = first.to_vec();
    let mut next_page = read_u32_le(first, 4)? as usize;
    let mut visited = HashSet::new();
    visited.insert(start_page);
    while next_page != 0 && visited.len() < MAX_TDEF_CHAIN {
        if !visited.insert(next_page) {
            break;
        }
        let Some(cont) = page_slice(bytes, page_size, next_page) else { break };
        if cont.first().copied() != Some(0x02) {
            break;
        }
        if let Some(body) = cont.get(8..) {
            out.extend_from_slice(body);
        }
        next_page = read_u32_le(cont, 4).unwrap_or(0) as usize;
    }
    Some(out)
}

fn parse_tdef(tdef: &[u8], is_jet3: bool) -> Option<JetTableDef> {
    if is_jet3 {
        let table_type = *tdef.get(20)?;
        let num_cols = read_u16_le(tdef, 25)? as usize;
        let num_real_idx = read_u32_le(tdef, 31)? as usize;
        if num_cols == 0 || num_cols > MAX_JET_COLS || num_real_idx > MAX_JET_REAL_IDX {
            return None;
        }
        let mut cursor = 43usize.checked_add(num_real_idx.checked_mul(8)?)?;
        let mut columns = Vec::with_capacity(num_cols);
        for _ in 0..num_cols {
            let entry = tdef.get(cursor..cursor.checked_add(18)?)?;
            let col_type = entry[0];
            let col_num = entry[1] as u16;
            let var_col_num = read_u16_le(entry, 2)?;
            let row_col_num = read_u16_le(entry, 4)?;
            let flags = entry[13];
            let fixed_offset = read_u16_le(entry, 14)?;
            let col_size = read_u16_le(entry, 16)?;
            columns.push(JetColumn {
                name: String::new(),
                col_type,
                col_num,
                var_col_num,
                row_col_num,
                is_fixed: (flags & 0x01) != 0,
                fixed_offset,
                col_size,
            });
            cursor = cursor.checked_add(18)?;
        }
        for (idx, col) in columns.iter_mut().enumerate() {
            let name_len = *tdef.get(cursor)? as usize;
            cursor = cursor.checked_add(1)?;
            let name_bytes = tdef.get(cursor..cursor.checked_add(name_len)?)?;
            cursor = cursor.checked_add(name_len)?;
            let decoded = encoding_rs::WINDOWS_1252.decode(name_bytes).0;
            let trimmed = decoded.trim_matches('\0').trim();
            col.name = if trimmed.is_empty() { format!("Column_{}", idx + 1) } else { trimmed.to_owned() };
        }
        columns.sort_by_key(|c| (c.row_col_num, c.col_num));
        Some(JetTableDef { table_type, columns })
    } else {
        // Jet 4 / ACE
        let table_type = *tdef.get(40)?;
        let num_cols = read_u16_le(tdef, 45)? as usize;
        let num_real_idx = read_u32_le(tdef, 51)? as usize;
        if num_cols == 0 || num_cols > MAX_JET_COLS || num_real_idx > MAX_JET_REAL_IDX {
            return None;
        }
        let mut cursor = 63usize.checked_add(num_real_idx.checked_mul(12)?)?;
        let mut columns = Vec::with_capacity(num_cols);
        for _ in 0..num_cols {
            let entry = tdef.get(cursor..cursor.checked_add(25)?)?;
            let col_type = entry[0];
            let col_num = read_u16_le(entry, 5)?;
            let var_col_num = read_u16_le(entry, 7)?;
            let row_col_num = read_u16_le(entry, 9)?;
            let flags = entry[15];
            let fixed_offset = read_u16_le(entry, 21)?;
            let col_size = read_u16_le(entry, 23)?;
            columns.push(JetColumn {
                name: String::new(),
                col_type,
                col_num,
                var_col_num,
                row_col_num,
                is_fixed: (flags & 0x01) != 0,
                fixed_offset,
                col_size,
            });
            cursor = cursor.checked_add(25)?;
        }
        for (idx, col) in columns.iter_mut().enumerate() {
            let name_len = read_u16_le(tdef, cursor)? as usize;
            cursor = cursor.checked_add(2)?;
            let name_bytes = tdef.get(cursor..cursor.checked_add(name_len)?)?;
            cursor = cursor.checked_add(name_len)?;
            let decoded = decode_utf16le(name_bytes);
            let trimmed = decoded.trim_matches('\0').trim();
            col.name = if trimmed.is_empty() { format!("Column_{}", idx + 1) } else { trimmed.to_owned() };
        }
        columns.sort_by_key(|c| (c.row_col_num, c.col_num));
        Some(JetTableDef { table_type, columns })
    }
}

/// Extracts active (non-deleted, non-overflow) row byte slices from a `0x01` data page.
fn parse_data_page_rows(page: &[u8], is_jet3: bool) -> Vec<&[u8]> {
    let (count_off, table_off, mask) = if is_jet3 { (8usize, 10usize, 0x07FFu16) } else { (12, 14, 0x0FFF) };
    let Some(num_rows) = read_u16_le(page, count_off).map(usize::from) else {
        return Vec::new();
    };
    let header_end = table_off.saturating_add(num_rows.saturating_mul(2));
    if header_end > page.len() {
        return Vec::new();
    }
    let mut rows = Vec::new();
    let mut prev_end = page.len();
    for i in 0..num_rows {
        let Some(ptr) = read_u16_le(page, table_off + i * 2) else { break };
        let offset = (ptr & mask) as usize;
        let deleted = (ptr & 0x4000) != 0;
        let overflow = (ptr & 0x8000) != 0;
        if offset < header_end || offset > prev_end {
            continue;
        }
        if !deleted
            && !overflow
            && offset < prev_end
            && let Some(slice) = page.get(offset..prev_end)
        {
            rows.push(slice);
        }
        prev_end = offset;
    }
    rows
}

/// Looks up a single row by index on a data page (used for LVAL memo pointers).
fn data_page_row_at(page: &[u8], row_idx: usize, is_jet3: bool) -> Option<&[u8]> {
    let (count_off, table_off, mask) = if is_jet3 { (8usize, 10usize, 0x07FFu16) } else { (12, 14, 0x0FFF) };
    let num_rows = read_u16_le(page, count_off)? as usize;
    if row_idx >= num_rows {
        return None;
    }
    let header_end = table_off.checked_add(num_rows.checked_mul(2)?)?;
    if header_end > page.len() {
        return None;
    }
    let ptr = read_u16_le(page, table_off + row_idx * 2)?;
    if (ptr & 0x4000) != 0 || (ptr & 0x8000) != 0 {
        return None;
    }
    let start = (ptr & mask) as usize;
    let end = if row_idx == 0 {
        page.len()
    } else {
        let prev_ptr = read_u16_le(page, table_off + (row_idx - 1) * 2)?;
        (prev_ptr & mask) as usize
    };
    if start < header_end || start >= end || end > page.len() {
        return None;
    }
    page.get(start..end)
}

fn decode_utf16le(data: &[u8]) -> String {
    let units: Vec<u16> = data.as_chunks::<2>().0.iter().map(|&c| u16::from_le_bytes(c)).collect();
    String::from_utf16_lossy(&units)
}

/// Decodes Jet 4 compressed Unicode (`0xFF 0xFE` prefix), plain UTF-16LE, or Jet 3 Windows-1252.
fn decode_jet_text(data: &[u8], is_jet3: bool) -> String {
    if data.is_empty() {
        return String::new();
    }
    let raw = if is_jet3 {
        encoding_rs::WINDOWS_1252.decode(data).0.into_owned()
    } else if data.starts_with(&[0xFF, 0xFE]) {
        let mut out = String::with_capacity(data.len());
        let mut compressed = true;
        let mut i = 2;
        while i < data.len() {
            if compressed {
                let b = data[i];
                if b == 0x00 {
                    compressed = false;
                    i += 1;
                } else {
                    out.push(char::from(b));
                    i += 1;
                }
            } else if i + 1 < data.len() {
                if data[i] == 0x00 && data[i + 1] == 0x00 {
                    compressed = true;
                    i += 2;
                } else {
                    let u = u16::from_le_bytes([data[i], data[i + 1]]);
                    if let Some(c) = char::from_u32(u as u32) {
                        out.push(c);
                    }
                    i += 2;
                }
            } else {
                break;
            }
        }
        out
    } else if data.len() >= 2 && data.len().is_multiple_of(2) {
        decode_utf16le(data)
    } else {
        encoding_rs::WINDOWS_1252.decode(data).0.into_owned()
    };
    raw.trim_matches('\0').trim().to_owned()
}

/// Decodes a Jet Memo (`0x0C`) field: inline, single-page LVAL, or multi-page LVAL chain.
fn decode_jet_memo(data: &[u8], all_bytes: &[u8], page_size: usize, is_jet3: bool) -> String {
    if data.len() < 12 {
        return String::new();
    }
    let Some(header) = read_u32_le(data, 0) else { return String::new() };
    let memo_len = (header & 0x3FFF_FFFF) as usize;
    let is_inline = (header & 0x8000_0000) != 0;
    let is_single_lval = (header & 0x4000_0000) != 0;

    if is_inline {
        let end = 12usize.saturating_add(memo_len.min(MAX_MEMO_BYTES)).min(data.len());
        return data.get(12..end).map(|s| decode_jet_text(s, is_jet3)).unwrap_or_default();
    }

    let row_idx = data[4] as usize;
    let page_num = u32::from_le_bytes([data[5], data[6], data[7], 0]) as usize;

    if is_single_lval {
        let Some(page) = page_slice(all_bytes, page_size, page_num) else {
            return String::new();
        };
        let Some(lval_row) = data_page_row_at(page, row_idx, is_jet3) else {
            return String::new();
        };
        let end = memo_len.min(MAX_MEMO_BYTES).min(lval_row.len());
        return decode_jet_text(&lval_row[..end], is_jet3);
    }

    // Multi-page LVAL chain
    let mut assembled = Vec::new();
    let mut cur_page = page_num;
    let mut cur_row = row_idx;
    let mut visited = HashSet::new();
    let limit = memo_len.min(MAX_MEMO_BYTES);
    while cur_page != 0 && assembled.len() < limit && visited.len() < MAX_MEMO_CHAIN {
        if !visited.insert((cur_page, cur_row)) {
            break;
        }
        let Some(page) = page_slice(all_bytes, page_size, cur_page) else { break };
        let Some(chunk) = data_page_row_at(page, cur_row, is_jet3) else { break };
        if chunk.len() < 4 {
            break;
        }
        let next_row = chunk[0] as usize;
        let next_page = u32::from_le_bytes([chunk[1], chunk[2], chunk[3], 0]) as usize;
        let remaining = limit.saturating_sub(assembled.len());
        let body = &chunk[4..];
        assembled.extend_from_slice(&body[..body.len().min(remaining)]);
        cur_page = next_page;
        cur_row = next_row;
    }
    decode_jet_text(&assembled, is_jet3)
}

fn decode_row(
    row: &[u8],
    def: &JetTableDef,
    all_bytes: &[u8],
    page_size: usize,
    is_jet3: bool,
) -> Option<Vec<String>> {
    let (num_cols_in_row, fixed_base) = if is_jet3 {
        (*row.first()? as usize, 1usize)
    } else {
        (read_u16_le(row, 0)? as usize, 2usize)
    };
    if num_cols_in_row == 0 || num_cols_in_row > MAX_JET_COLS {
        return None;
    }
    let null_mask_len = num_cols_in_row.div_ceil(8);
    if row.len() < fixed_base.checked_add(null_mask_len)? {
        return None;
    }
    let eod = row.len() - null_mask_len;
    let null_mask = &row[eod..];

    // Parse variable-length column offset table sitting immediately before `null_mask`.
    let var_offsets: Vec<usize> = if is_jet3 {
        let mut offsets = Vec::new();
        if eod > fixed_base {
            let num_var = row[eod - 1] as usize;
            let jump_count = (row.len().saturating_sub(1)) / 256;
            let table_end = eod.saturating_sub(1).saturating_sub(jump_count);
            if num_var <= MAX_JET_COLS && table_end > num_var {
                let jumps = &row[table_end..eod - 1];
                let mut page_add = 0usize;
                let mut jump_idx = 0usize;
                for v in 0..=num_var {
                    let pos = table_end.checked_sub(1 + v)?;
                    let low = row[pos] as usize;
                    while jump_idx < jumps.len() && v >= jumps[jumps.len() - 1 - jump_idx] as usize {
                        page_add += 256;
                        jump_idx += 1;
                    }
                    offsets.push(low + page_add);
                }
            }
        }
        offsets
    } else {
        let mut offsets = Vec::new();
        if eod >= fixed_base + 2
            && let Some(num_var) = read_u16_le(row, eod - 2).map(usize::from)
            && num_var <= MAX_JET_COLS
        {
            let needed = (num_var + 1).saturating_mul(2);
            if eod - 2 >= needed {
                for v in 0..=num_var {
                    let off_pos = eod - 2 - (v + 1) * 2;
                    if let Some(off) = read_u16_le(row, off_pos) {
                        offsets.push(off as usize);
                    }
                }
            }
        }
        offsets
    };

    let mut out = Vec::with_capacity(def.columns.len());
    for col in &def.columns {
        let c = col.col_num as usize;
        let bit_set = if c / 8 < null_mask.len() { (null_mask[c / 8] & (1 << (c % 8))) != 0 } else { false };
        if col.col_type == 0x01 {
            out.push(if bit_set { "true".into() } else { "false".into() });
            continue;
        }
        if !bit_set {
            out.push(String::new());
            continue;
        }
        let field_bytes: Option<&[u8]> = if col.is_fixed {
            let start = fixed_base.checked_add(col.fixed_offset as usize)?;
            let end = start.checked_add(col.col_size as usize)?;
            row.get(start..end)
        } else {
            let v = col.var_col_num as usize;
            let start = *var_offsets.get(v)?;
            let end = *var_offsets.get(v + 1)?;
            if start <= end && end <= eod { row.get(start..end) } else { None }
        };
        let Some(slice) = field_bytes else {
            out.push(String::new());
            continue;
        };
        let value = match col.col_type {
            0x02 => slice.first().map(|b| b.to_string()).unwrap_or_default(),
            0x03 => read_i16_le(slice, 0).map(|n| n.to_string()).unwrap_or_default(),
            0x04 => read_i32_le(slice, 0).map(|n| n.to_string()).unwrap_or_default(),
            0x05 => read_i64_le(slice, 0)
                .map(|n| format!("{}.{:04}", n / 10_000, (n % 10_000).abs()))
                .unwrap_or_default(),
            0x06 => read_f32_le(slice, 0).filter(|n| n.is_finite()).map(|n| n.to_string()).unwrap_or_default(),
            0x07 | 0x08 => read_f64_le(slice, 0).filter(|n| n.is_finite()).map(|n| n.to_string()).unwrap_or_default(),
            0x0A => decode_jet_text(slice, is_jet3),
            0x0C => decode_jet_memo(slice, all_bytes, page_size, is_jet3),
            0x0F if slice.len() == 16 => {
                let mut hex = String::with_capacity(32);
                for b in slice {
                    use std::fmt::Write;
                    let _ = write!(hex, "{b:02x}");
                }
                hex
            }
            _ => String::new(),
        };
        out.push(value);
    }
    Some(out)
}

/// Reads a Microsoft Jet 3 / Jet 4 / ACE `.phapro`/`.pha`/`.mdb`/`.accdb` file.
pub(crate) fn read_jet(bytes: &[u8], stem: &str) -> Result<Source, String> {
    let version = parse_jet_version(bytes)?;
    let page_size = version.page_size();
    let is_jet3 = version.is_jet3();
    let format = version.label();

    let mut warnings = Vec::new();
    let mut notes = Vec::new();
    if let JetVersion::Unknown(v) = version {
        warnings.push(format!(
            "This file uses an uncommon Jet/ACE format version (0x{v:02x}). Forced conversion was attempted; \
             check every imported row carefully against the original."
        ));
    }

    let num_pages = (bytes.len() / page_size).min(MAX_JET_PAGES);
    if bytes.len() < page_size {
        return Err(
            "That PHA-Pro database file is truncated (smaller than a single database page) and cannot be read.".into(),
        );
    }

    // 1. Scan all pages for TDEF definitions (`0x02`) and Data pages (`0x01`).
    let mut tdefs: BTreeMap<usize, JetTableDef> = BTreeMap::new();
    let mut data_pages: HashMap<usize, Vec<usize>> = HashMap::new();
    for p in 1..num_pages {
        let Some(page) = page_slice(bytes, page_size, p) else { break };
        match page.first().copied() {
            Some(0x02) if tdefs.len() < MAX_JET_TABLES => {
                if let Some(tdef_bytes) = collect_tdef_bytes(bytes, page_size, p)
                    && let Some(def) = parse_tdef(&tdef_bytes, is_jet3)
                {
                    tdefs.insert(p, def);
                }
            }
            Some(0x01) => {
                if let Some(owner) = read_u32_le(page, 4) {
                    data_pages.entry(owner as usize).or_default().push(p);
                }
            }
            _ => {}
        }
    }

    // 2. Read `MSysObjects` (always TDEF page 2) to resolve table names.
    let mut catalog_names: HashMap<usize, (String, i32)> = HashMap::new();
    if let Some(msys) = tdefs.get(&2) {
        let id_col = msys.columns.iter().position(|c| c.name.eq_ignore_ascii_case("Id"));
        let name_col = msys.columns.iter().position(|c| c.name.eq_ignore_ascii_case("Name"));
        let type_col = msys.columns.iter().position(|c| c.name.eq_ignore_ascii_case("Type"));
        if let (Some(id_i), Some(name_i)) = (id_col, name_col) {
            for &dp in data_pages.get(&2).map(Vec::as_slice).unwrap_or(&[]) {
                let Some(page) = page_slice(bytes, page_size, dp) else { continue };
                for row_bytes in parse_data_page_rows(page, is_jet3) {
                    if let Some(vals) = decode_row(row_bytes, msys, bytes, page_size, is_jet3)
                        && let Ok(id) = vals.get(id_i).map(String::as_str).unwrap_or("").parse::<i64>()
                        && id > 0
                    {
                        let name = vals.get(name_i).cloned().unwrap_or_default();
                        let obj_type = type_col
                            .and_then(|ti| vals.get(ti))
                            .and_then(|s| s.parse::<i32>().ok())
                            .unwrap_or(1);
                        if !name.is_empty() {
                            catalog_names.insert(id as usize, (name, obj_type));
                        }
                    }
                }
            }
        }
    }

    // 3. Extract all user tables & their rows.
    let mut raw_tables: Vec<RawTable> = Vec::new();
    for (&page_num, def) in &tdefs {
        if page_num == 2 || def.table_type == 0x53 {
            continue;
        }
        let name = match catalog_names.get(&page_num) {
            Some((n, obj_type)) => {
                if n.starts_with("MSys") || n.starts_with("~TMP") || *obj_type != 1 {
                    continue;
                }
                n.clone()
            }
            None => format!("Table_{page_num}"),
        };
        let mut rows = Vec::new();
        for &dp in data_pages.get(&page_num).map(Vec::as_slice).unwrap_or(&[]) {
            let Some(page) = page_slice(bytes, page_size, dp) else { continue };
            for row_bytes in parse_data_page_rows(page, is_jet3) {
                if rows.len() >= MAX_JET_ROWS_PER_TABLE {
                    warnings.push(format!(
                        "Table “{name}” exceeded {MAX_JET_ROWS_PER_TABLE} rows and was truncated for safety."
                    ));
                    break;
                }
                if let Some(decoded) = decode_row(row_bytes, def, bytes, page_size, is_jet3)
                    && decoded.iter().any(|c| !c.trim().is_empty())
                {
                    rows.push(decoded);
                }
            }
        }
        notes.push(format!("Jet table “{name}” (page {page_num}): {} columns, {} rows", def.columns.len(), rows.len()));
        raw_tables.push(RawTable {
            name,
            columns: def.columns.iter().map(|c| c.name.clone()).collect(),
            rows,
        });
    }

    let has_rows = raw_tables.iter().any(|t| !t.rows.is_empty());
    if has_rows {
        warnings.push(
            "This PHA-Pro database was converted directly by Hazwright. Review all imported nodes, deviations, \
             causes, consequences, safeguards, and recommendations against the original file."
                .into(),
        );
        return Ok(build_from_raw_tables(raw_tables, format, stem, warnings, notes));
    }

    // 4. Structured text/table fallback for uncommon Jet versions or unrecognized schemas.
    let recovered = recover_jet_text_fallback(bytes, page_size, num_pages, stem);
    if !recovered.nodes.is_empty() {
        warnings.push(
            "Could not parse structured Jet tables from this PHA-Pro file; Hazwright ran forced text recovery \
             grouped by data page. Every recovered string is included below and in the import report—review \
             carefully against the original file."
                .into(),
        );
        let mut left_out = Vec::new();
        for node in &recovered.nodes {
            for dev in &node.deviations {
                for sc in &dev.scenarios {
                    left_out.push((format!("Recovered text ({})", node.name), sc.cause.clone()));
                }
            }
        }
        return Ok(Source::PhaPro(Box::new(PhaProData {
            format,
            payload: PhaProPayload::Structured(Box::new(recovered)),
            warnings,
            notes,
            left_out,
        })));
    }

    Err(
        "This PHA-Pro database contained no readable tables or text (it may be empty, encrypted, or damaged). \
         If it is password-protected, remove the password or export worksheets to Excel/CSV."
            .into(),
    )
}

/// Scans data pages (or raw pages) for readable UTF-16LE / Jet-compressed / UTF-8 strings.
fn recover_jet_text_fallback(bytes: &[u8], page_size: usize, num_pages: usize, stem: &str) -> PhaProStudy {
    let mut grouped: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut seen: HashSet<String> = HashSet::new();

    for p in 1..num_pages.min(4096) {
        let Some(page) = page_slice(bytes, page_size, p) else { break };
        let group_name = if page.first().copied() == Some(0x01) {
            let owner = read_u32_le(page, 4).unwrap_or(0);
            format!("{stem} — Table page {owner}")
        } else {
            format!("{stem} — Page {p}")
        };
        let strings = extract_printable_strings(page);
        for s in strings {
            if seen.insert(s.clone()) {
                grouped.entry(group_name.clone()).or_default().push(s);
            }
        }
    }

    let mut study = PhaProStudy::default();
    for (group_name, strings) in grouped {
        if strings.is_empty() {
            continue;
        }
        let scenarios: Vec<PhaScenario> = strings
            .into_iter()
            .take(500)
            .map(|text| PhaScenario { cause: text, ..PhaScenario::default() })
            .collect();
        study.nodes.push(PhaNode {
            name: group_name,
            deviations: vec![PhaDeviation {
                name: "Recovered text (review required)".into(),
                scenarios,
                ..PhaDeviation::default()
            }],
            ..PhaNode::default()
        });
    }
    study
}

fn extract_printable_strings(page: &[u8]) -> Vec<String> {
    let mut found = Vec::new();
    // 1. UTF-16LE runs (ASCII chars interleaved with 0x00 bytes)
    let mut i = 0;
    while i + 1 < page.len() {
        if is_printable_ascii(page[i]) && page[i + 1] == 0x00 {
            let start = i;
            let mut s = String::new();
            while i + 1 < page.len() && is_printable_ascii(page[i]) && page[i + 1] == 0x00 {
                s.push(char::from(page[i]));
                i += 2;
            }
            let trimmed = clean(&s);
            if trimmed.len() >= 4 && trimmed.chars().any(char::is_alphabetic) && !trimmed.starts_with("MSys") {
                found.push(trimmed);
            }
            if i == start {
                i += 2;
            }
        } else {
            i += 1;
        }
    }
    // 2. Contiguous ASCII / UTF-8 runs (e.g. Jet compressed `0xFF 0xFE` text or Jet 3 text)
    let mut j = 0;
    while j < page.len() {
        if is_printable_ascii(page[j]) {
            let mut s = String::new();
            while j < page.len() && is_printable_ascii(page[j]) {
                s.push(char::from(page[j]));
                j += 1;
            }
            let trimmed = clean(&s);
            if trimmed.len() >= 6
                && trimmed.chars().any(char::is_alphabetic)
                && !trimmed.starts_with("MSys")
                && !trimmed.starts_with("Standard Jet")
                && !trimmed.starts_with("Standard ACE")
            {
                found.push(trimmed);
            }
        } else {
            j += 1;
        }
    }
    found
}

fn is_printable_ascii(b: u8) -> bool {
    (0x20..=0x7E).contains(&b)
}

// ============================================================================
// 2. SQLITE-BACKED .PHAPRO / .PHA READER
// ============================================================================

/// Reads a SQLite 3 database, rejecting Hazwright's own `.hazw` studies with the original message.
pub(crate) fn read_sqlite(path: &Path, stem: &str) -> Result<Source, String> {
    if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("hazw")) {
        return Err("That is already a Hazwright study. Open it, then use Save a copy to start the update.".into());
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(path, flags)
        .map_err(|_| "That SQLite database file is damaged or could not be read.".to_owned())?;

    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map_err(|_| "That SQLite database file is damaged or could not be read.".to_owned())?;
    let table_names: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|_| "That SQLite database file is damaged or could not be read.".to_owned())?
        .filter_map(Result::ok)
        .take(MAX_SQLITE_TABLES)
        .collect();

    // Preserve the exact error message for Hazwright's own study files.
    let has_table = |target: &str| table_names.iter().any(|n| n.eq_ignore_ascii_case(target));
    if has_table("info") && has_table("record") && has_table("history") {
        return Err("That is already a Hazwright study. Open it, then use Save a copy to start the update.".into());
    }
    if table_names.is_empty() {
        return Err("That SQLite database contains no tables to import.".into());
    }

    let mut raw_tables = Vec::new();
    let mut warnings = Vec::new();
    let mut notes = Vec::new();
    let mut total_cells = 0usize;

    for table_name in table_names {
        let escaped = table_name.replace('"', "\"\"");
        let pragma_sql = format!("PRAGMA table_info(\"{escaped}\")");
        let Ok(mut col_stmt) = conn.prepare(&pragma_sql) else { continue };
        let columns: Vec<String> = col_stmt
            .query_map([], |row| row.get::<_, String>(1))
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .collect();
        if columns.is_empty() {
            continue;
        }
        let select_sql = format!("SELECT * FROM \"{escaped}\" LIMIT {}", MAX_SQLITE_ROWS_PER_TABLE + 1);
        let Ok(mut row_stmt) = conn.prepare(&select_sql) else { continue };
        let Ok(mut query_rows) = row_stmt.query([]) else { continue };
        let mut rows = Vec::new();
        while let Ok(Some(row)) = query_rows.next() {
            if rows.len() >= MAX_SQLITE_ROWS_PER_TABLE {
                warnings.push(format!(
                    "Table “{table_name}” exceeded {MAX_SQLITE_ROWS_PER_TABLE} rows and was truncated for safety."
                ));
                break;
            }
            total_cells = total_cells.saturating_add(columns.len());
            if total_cells > MAX_SQLITE_TOTAL_CELLS {
                warnings.push("The SQLite database reached the safety cell limit and was partially read.".into());
                break;
            }
            let mut vals = Vec::with_capacity(columns.len());
            for i in 0..columns.len() {
                let text = match row.get_ref(i) {
                    Ok(rusqlite::types::ValueRef::Null) => String::new(),
                    Ok(rusqlite::types::ValueRef::Integer(n)) => n.to_string(),
                    Ok(rusqlite::types::ValueRef::Real(n)) => {
                        if n.is_finite() {
                            n.to_string()
                        } else {
                            String::new()
                        }
                    }
                    Ok(rusqlite::types::ValueRef::Text(b)) => String::from_utf8_lossy(b).trim().to_owned(),
                    Ok(rusqlite::types::ValueRef::Blob(b)) => match std::str::from_utf8(b) {
                        Ok(s) => s.trim().to_owned(),
                        Err(_) => format!("<binary {} bytes>", b.len()),
                    },
                    Err(_) => String::new(),
                };
                vals.push(text);
            }
            if vals.iter().any(|v| !v.trim().is_empty()) {
                rows.push(vals);
            }
        }
        notes.push(format!("SQLite table “{table_name}”: {} columns, {} rows", columns.len(), rows.len()));
        raw_tables.push(RawTable { name: table_name, columns, rows });
    }

    if !raw_tables.iter().any(|t| !t.rows.is_empty()) {
        return Err("That SQLite database has no readable data rows to import.".into());
    }
    warnings.push(
        "This SQLite-backed PHA-Pro file was converted directly by Hazwright. Review all imported records against \
         the original."
            .into(),
    );
    Ok(build_from_raw_tables(raw_tables, "PHA-Pro (SQLite database)", stem, warnings, notes))
}

// ============================================================================
// 3. XML & ZIP-WRAPPED PHA-PRO (.PHAPRO / .PHAX / .XML) READER
// ============================================================================

#[derive(Debug, Default)]
struct XmlNode {
    name: String,
    attrs: Vec<(String, String)>,
    text: String,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn attr(&self, candidates: &[&str]) -> Option<String> {
        for wanted in candidates {
            if let Some((_, val)) = self.attrs.iter().find(|(k, _)| k.eq_ignore_ascii_case(wanted)) {
                let v = val.trim();
                if !v.is_empty() {
                    return Some(v.to_owned());
                }
            }
        }
        None
    }

    fn child_text(&self, candidates: &[&str]) -> Option<String> {
        for wanted in candidates {
            if let Some(child) = self.children.iter().find(|c| c.name.eq_ignore_ascii_case(wanted)) {
                let v = child.text.trim();
                if !v.is_empty() {
                    return Some(v.to_owned());
                }
            }
        }
        None
    }

    fn field(&self, candidates: &[&str]) -> String {
        self.attr(candidates).or_else(|| self.child_text(candidates)).unwrap_or_default()
    }

    fn is_leaf(&self) -> bool {
        self.children.is_empty()
    }

    fn summary(&self) -> String {
        let mut parts = Vec::new();
        for (k, v) in &self.attrs {
            if !v.trim().is_empty() {
                parts.push(format!("{k}: {}", v.trim()));
            }
        }
        if !self.text.trim().is_empty() {
            parts.push(self.text.trim().to_owned());
        }
        for child in &self.children {
            let sub = child.summary();
            if !sub.is_empty() {
                parts.push(format!("{}: {sub}", child.name));
            }
        }
        parts.join(", ")
    }
}

fn parse_xml_tree(xml: &str) -> Result<XmlNode, String> {
    let mut reader = XmlReader::from_str(xml);
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut root: Option<XmlNode> = None;
    let mut elements = 0usize;

    let read_attrs = |tag: &BytesStart| -> Vec<(String, String)> {
        tag.attributes()
            .flatten()
            .filter_map(|a| {
                let key = a.key.local_name().as_ref().to_owned();
                let val = quick_xml::escape::unescape(&a.value).ok()?.into_owned();
                Some((key, val))
            })
            .collect()
    };

    loop {
        let event = reader.read_event().map_err(|e| format!("The PHA-Pro XML file is damaged: {e}"))?;
        match event {
            Event::Start(tag) => {
                elements += 1;
                if elements > MAX_XML_ELEMENTS {
                    return Err("The PHA-Pro XML file has too many elements to import safely.".into());
                }
                if stack.len() >= MAX_XML_DEPTH {
                    return Err("The PHA-Pro XML file is nested too deeply to import safely.".into());
                }
                let node = XmlNode {
                    name: tag.local_name().as_ref().to_owned(),
                    attrs: read_attrs(&tag),
                    text: String::new(),
                    children: Vec::new(),
                };
                stack.push(node);
            }
            Event::Empty(tag) => {
                elements += 1;
                if elements > MAX_XML_ELEMENTS {
                    return Err("The PHA-Pro XML file has too many elements to import safely.".into());
                }
                let node = XmlNode {
                    name: tag.local_name().as_ref().to_owned(),
                    attrs: read_attrs(&tag),
                    text: String::new(),
                    children: Vec::new(),
                };
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else {
                    root = Some(node);
                }
            }
            Event::Text(words) => {
                if let Some(cur) = stack.last_mut() {
                    cur.text.push_str(&words);
                }
            }
            Event::CData(words) => {
                if let Some(cur) = stack.last_mut() {
                    cur.text.push_str(&words);
                }
            }
            Event::GeneralRef(entity) => {
                if let Some(cur) = stack.last_mut() {
                    if let Ok(Some(c)) = entity.resolve_char_ref() {
                        cur.text.push(c);
                    } else if let Some(word) = quick_xml::escape::resolve_predefined_entity(&entity) {
                        cur.text.push_str(word);
                    }
                }
            }
            Event::End(_) => {
                if let Some(done) = stack.pop() {
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(done);
                    } else {
                        root = Some(done);
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    root.ok_or_else(|| "The PHA-Pro XML file has no root element.".to_owned())
}

/// Reads a plain PHA-Pro XML file (`.phapro`, `.phax`, `.xml`).
pub(crate) fn read_xml(text: &str, stem: &str) -> Result<Source, String> {
    let root = parse_xml_tree(text)?;
    let data = convert_xml_tree(&root, "PHA-Pro XML", stem)?;
    Ok(Source::PhaPro(Box::new(data)))
}

/// Reads a ZIP-wrapped PHA-Pro archive (`.phax`, `.phapro`, `.zip`) with strict unpacked caps.
pub(crate) fn read_zip(bytes: Vec<u8>, stem: &str) -> Result<Source, String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "That archive is damaged and cannot be read.".to_owned())?;
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "That archive contains too many files ({}, limit {MAX_ZIP_ENTRIES}) to import safely.",
            archive.len()
        ));
    }

    let mut names: Vec<String> = archive.file_names().flatten().map(|name| name.into_owned()).collect();
    names.sort();

    let mut total_unpacked = 0u64;
    let mut xml_docs: Vec<(String, String)> = Vec::new();
    let mut jet_entry: Option<(String, Vec<u8>)> = None;
    let mut skipped_entries: Vec<String> = Vec::new();

    for name in names {
        if name.ends_with('/') {
            continue;
        }
        let Ok(entry) = archive.by_name(&name) else { continue };
        let remaining = MAX_ZIP_UNPACKED_BYTES.saturating_sub(total_unpacked);
        let mut buf = Vec::new();
        entry
            .take(remaining.saturating_add(1))
            .read_to_end(&mut buf)
            .map_err(|_| "That archive is damaged and could not be unpacked.".to_owned())?;
        total_unpacked = total_unpacked.saturating_add(buf.len() as u64);
        if total_unpacked > MAX_ZIP_UNPACKED_BYTES {
            return Err("That archive unpacks to more than 50 MB, which is too large to import safely.".into());
        }

        if is_jet_header(&buf) {
            jet_entry = Some((name, buf));
            break;
        }
        let lower_name = name.to_lowercase();
        if lower_name.ends_with(".xml") || lower_name.ends_with(".phax") || lower_name.ends_with(".pha") {
            let decoded = String::from_utf8_lossy(&buf).into_owned();
            if looks_like_phapro_xml(decoded.trim_start()) {
                xml_docs.push((name, decoded));
            } else {
                skipped_entries.push(name);
            }
        } else {
            skipped_entries.push(name);
        }
    }

    if let Some((entry_name, jet_bytes)) = jet_entry {
        let mut source = read_jet(&jet_bytes, stem)?;
        if let Source::PhaPro(ref mut data) = source {
            data.format = "PHA-Pro archive (embedded Jet database)";
            data.notes.push(format!("Unpacked Jet database entry: {entry_name}"));
        }
        return Ok(source);
    }

    if xml_docs.is_empty() {
        return Err("That file is a zip archive, not a workbook, document, or PHA-Pro archive.".into());
    }

    let mut combined = PhaProStudy::default();
    let mut warnings = Vec::new();
    let mut notes = Vec::new();
    let mut left_out = Vec::new();
    let mut flat_tables: Vec<Table> = Vec::new();

    for (entry_name, xml_text) in xml_docs {
        let root = parse_xml_tree(&xml_text)?;
        let part = convert_xml_tree(&root, "PHA-Pro archive (XML)", stem)?;
        notes.push(format!("Read archive entry: {entry_name}"));
        warnings.extend(part.warnings);
        notes.extend(part.notes);
        left_out.extend(part.left_out);
        match part.payload {
            PhaProPayload::Structured(study) => {
                combined.nodes.extend(study.nodes);
                combined.lopa_sheets.extend(study.lopa_sheets);
            }
            PhaProPayload::Tables { tables, .. } => flat_tables.extend(tables),
        }
    }
    for skipped in skipped_entries {
        left_out.push(("Archive entries not imported".into(), skipped));
    }

    let payload = if !combined.nodes.is_empty() || !combined.lopa_sheets.is_empty() {
        PhaProPayload::Structured(Box::new(combined))
    } else if !flat_tables.is_empty() {
        PhaProPayload::Tables { tables: flat_tables, document: false }
    } else {
        return Err("The PHA-Pro archive contained XML, but no PHA nodes, deviations, or causes were found.".into());
    };

    Ok(Source::PhaPro(Box::new(PhaProData {
        format: "PHA-Pro archive",
        payload,
        warnings,
        notes,
        left_out,
    })))
}

fn convert_xml_tree(root: &XmlNode, format: &'static str, stem: &str) -> Result<PhaProData, String> {
    let mut warnings = Vec::new();
    let mut notes = Vec::new();
    let mut left_out = Vec::new();

    // Check if this is an Access / dataroot table-style XML export.
    if root.name.eq_ignore_ascii_case("dataroot") || root.name.eq_ignore_ascii_case("tables") {
        let raw_tables = xml_to_raw_tables(root);
        if !raw_tables.is_empty()
            && let Source::PhaPro(data) = build_from_raw_tables(raw_tables, format, stem, warnings, notes)
        {
            return Ok(*data);
        }
        return Err("The XML file contained no readable table rows.".into());
    }

    // Collect library Safeguards / Recommendations if present at top level.
    let mut sg_lib: HashMap<String, PhaItem> = HashMap::new();
    let mut rec_lib: HashMap<String, PhaItem> = HashMap::new();
    collect_xml_libraries(root, &mut sg_lib, &mut rec_lib);

    let mut study = PhaProStudy::default();
    let mut flat_rows: Vec<Vec<String>> = Vec::new();
    let mut flat_headers: Vec<String> = Vec::new();

    walk_xml_study(root, &sg_lib, &rec_lib, &mut study, &mut flat_headers, &mut flat_rows, &mut left_out, stem);

    if !study.nodes.is_empty() {
        notes.push(format!("Parsed PHA-Pro XML root <{}> with {} node(s).", root.name, study.nodes.len()));
        return Ok(PhaProData {
            format,
            payload: PhaProPayload::Structured(Box::new(study)),
            warnings,
            notes,
            left_out,
        });
    }

    if !flat_rows.is_empty() {
        let mut rows = Vec::with_capacity(flat_rows.len() + 1);
        if !flat_headers.is_empty() {
            rows.push(flat_headers);
        }
        rows.extend(flat_rows);
        warnings.push("Converted PHA-Pro XML worksheet rows. Review column mappings before creating the study.".into());
        return Ok(PhaProData {
            format,
            payload: PhaProPayload::Tables {
                tables: vec![Table { name: stem.to_owned(), rows }],
                document: false,
            },
            warnings,
            notes,
            left_out,
        });
    }

    Err("The XML file did not contain recognizable PHA-Pro nodes, deviations, causes, or worksheet rows.".into())
}

fn xml_to_raw_tables(root: &XmlNode) -> Vec<RawTable> {
    let mut by_name: BTreeMap<String, (Vec<String>, Vec<Vec<String>>)> = BTreeMap::new();
    for row_el in &root.children {
        let table_name = row_el.name.clone();
        let entry = by_name.entry(table_name).or_default();
        let mut row_map: HashMap<String, String> = HashMap::new();
        for (k, v) in &row_el.attrs {
            row_map.insert(k.clone(), v.clone());
            if !entry.0.iter().any(|c| c == k) {
                entry.0.push(k.clone());
            }
        }
        for child in &row_el.children {
            if child.is_leaf() {
                let k = child.name.clone();
                let v = child.text.trim().to_owned();
                row_map.insert(k.clone(), v);
                if !entry.0.iter().any(|c| c == &k) {
                    entry.0.push(k);
                }
            }
        }
        if !row_map.is_empty() {
            let row = entry.0.iter().map(|c| row_map.get(c).cloned().unwrap_or_default()).collect();
            entry.1.push(row);
        }
    }
    by_name
        .into_iter()
        .map(|(name, (columns, mut rows))| {
            let width = columns.len();
            for row in &mut rows {
                row.resize(width, String::new());
            }
            RawTable { name, columns, rows }
        })
        .collect()
}

fn collect_xml_libraries(
    el: &XmlNode,
    sg_lib: &mut HashMap<String, PhaItem>,
    rec_lib: &mut HashMap<String, PhaItem>,
) {
    let lower = el.name.to_lowercase();
    if matches!(lower.as_str(), "safeguards" | "safeguardlibrary" | "existing_safeguards") {
        for child in &el.children {
            let id = child.field(&["ID", "SafeguardID", "id", "key"]);
            if !id.is_empty() {
                sg_lib.insert(id, xml_to_item(child, true));
            }
        }
    } else if matches!(lower.as_str(), "recommendations" | "recommendationlibrary" | "actions") {
        for child in &el.children {
            let id = child.field(&["ID", "RecommendationID", "RecID", "id", "key"]);
            if !id.is_empty() {
                rec_lib.insert(id, xml_to_item(child, false));
            }
        }
    } else {
        for child in &el.children {
            if !matches!(child.name.to_lowercase().as_str(), "node" | "nodes" | "deviation" | "cause" | "consequence") {
                collect_xml_libraries(child, sg_lib, rec_lib);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn walk_xml_study(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
    study: &mut PhaProStudy,
    flat_headers: &mut Vec<String>,
    flat_rows: &mut Vec<Vec<String>>,
    left_out: &mut Vec<(String, String)>,
    stem: &str,
) {
    let lower = el.name.to_lowercase();
    match lower.as_str() {
        "node" | "studynode" | "processnode" => {
            study.nodes.push(parse_xml_node(el, sg_lib, rec_lib));
        }
        "deviation" | "nodedeviation" => {
            let dev = parse_xml_deviation(el, sg_lib, rec_lib);
            let node = ensure_xml_node(study, stem);
            node.deviations.push(dev);
        }
        "cause" | "scenario" => {
            let scenarios = parse_xml_cause(el, sg_lib, rec_lib);
            let node = ensure_xml_node(study, stem);
            let dev = ensure_xml_deviation(node, "Not stated");
            dev.scenarios.extend(scenarios);
        }
        "worksheet" | "hazopworksheet" | "phaworksheet" => {
            // Check if worksheet has <Node>/<Deviation>/<Cause> children or flat <Row> children.
            let has_structured = el.children.iter().any(|c| {
                matches!(
                    c.name.to_lowercase().as_str(),
                    "node" | "nodes" | "deviation" | "deviations" | "cause" | "causes"
                )
            });
            if has_structured {
                for child in &el.children {
                    walk_xml_study(child, sg_lib, rec_lib, study, flat_headers, flat_rows, left_out, stem);
                }
            } else {
                for row_el in &el.children {
                    if matches!(row_el.name.to_lowercase().as_str(), "row" | "entry" | "item" | "record") {
                        let mut map = HashMap::new();
                        for (k, v) in &row_el.attrs {
                            map.insert(k.clone(), v.clone());
                            if !flat_headers.iter().any(|h| h == k) {
                                flat_headers.push(k.clone());
                            }
                        }
                        for cell in &row_el.children {
                            let k = cell.name.clone();
                            let v = cell.text.trim().to_owned();
                            map.insert(k.clone(), v);
                            if !flat_headers.iter().any(|h| h == &k) {
                                flat_headers.push(k);
                            }
                        }
                        if !map.is_empty() {
                            let row = flat_headers.iter().map(|h| map.get(h).cloned().unwrap_or_default()).collect();
                            flat_rows.push(row);
                        }
                    }
                }
            }
        }
        "safeguards" | "safeguardlibrary" | "recommendations" | "recommendationlibrary" => {
            // Already indexed into libraries.
        }
        "phapro" | "pha_pro" | "phastudy" | "pha" | "hazop" | "study" | "project" | "nodes" | "deviations"
        | "worksheets" => {
            for child in &el.children {
                walk_xml_study(child, sg_lib, rec_lib, study, flat_headers, flat_rows, left_out, stem);
            }
        }
        _ => {
            let summary = el.summary();
            if !summary.is_empty() {
                left_out.push((format!("XML section <{}>", el.name), summary));
            }
        }
    }
}

fn ensure_xml_node<'a>(study: &'a mut PhaProStudy, name: &str) -> &'a mut PhaNode {
    if study.nodes.is_empty() {
        study.nodes.push(PhaNode { name: name.to_owned(), ..PhaNode::default() });
    }
    study.nodes.last_mut().expect("non-empty")
}

fn ensure_xml_deviation<'a>(node: &'a mut PhaNode, name: &str) -> &'a mut PhaDeviation {
    if node.deviations.is_empty() {
        node.deviations.push(PhaDeviation { name: name.to_owned(), ..PhaDeviation::default() });
    }
    node.deviations.last_mut().expect("non-empty")
}

fn parse_xml_node(el: &XmlNode, sg_lib: &HashMap<String, PhaItem>, rec_lib: &HashMap<String, PhaItem>) -> PhaNode {
    let mut name = el.field(&["Name", "Description", "NodeName", "NodeDescription", "Title", "Number"]);
    if name.is_empty() && el.children.is_empty() {
        name = el.text.trim().to_owned();
    }
    let intent = el.field(&["Intent", "Intention", "DesignIntent", "Design_Intent"]);
    let mut fields = Vec::new();
    for (label, keys) in [
        ("Boundary", &["Boundary", "Boundaries"][..]),
        ("Design conditions", &["DesignConditions", "Design_Conditions"][..]),
        ("Operating conditions", &["OperatingConditions", "Operating_Conditions"][..]),
        ("Drawings", &["Drawings", "Drawing", "PID", "P_ID"][..]),
        ("Node comments", &["Comments", "Notes", "NodeComments"][..]),
    ] {
        let v = el.field(keys);
        if !v.is_empty() {
            fields.push((label.to_owned(), v));
        }
    }

    let mut deviations = Vec::new();
    let mut direct_causes = Vec::new();
    for child in &el.children {
        match child.name.to_lowercase().as_str() {
            "deviation" | "nodedeviation" => deviations.push(parse_xml_deviation(child, sg_lib, rec_lib)),
            "deviations" => {
                for grand in &child.children {
                    if matches!(grand.name.to_lowercase().as_str(), "deviation" | "nodedeviation") {
                        deviations.push(parse_xml_deviation(grand, sg_lib, rec_lib));
                    }
                }
            }
            "cause" | "scenario" => direct_causes.extend(parse_xml_cause(child, sg_lib, rec_lib)),
            _ => {}
        }
    }
    if !direct_causes.is_empty() {
        deviations.push(PhaDeviation { name: "Not stated".into(), scenarios: direct_causes, ..PhaDeviation::default() });
    }
    PhaNode { name, intent, fields, deviations }
}

fn parse_xml_deviation(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
) -> PhaDeviation {
    let mut name = el.field(&["Name", "Deviation", "Description", "Title"]);
    let gw = el.field(&["GuideWord", "Guide_Word", "Guideword"]);
    let param = el.field(&["Parameter", "ProcessParameter"]);
    if name.is_empty() && (!gw.is_empty() || !param.is_empty()) {
        name = format!("{gw} {param}").trim().to_owned();
    }
    if name.is_empty() && el.children.is_empty() {
        name = el.text.trim().to_owned();
    }
    let mut notes = Vec::new();
    let comment = el.field(&["Comments", "Notes", "DesignIntent"]);
    if !comment.is_empty() {
        notes.push(comment);
    }

    let mut scenarios = Vec::new();
    for child in &el.children {
        match child.name.to_lowercase().as_str() {
            "cause" | "scenario" | "initiatingevent" => scenarios.extend(parse_xml_cause(child, sg_lib, rec_lib)),
            "causes" | "scenarios" => {
                for grand in &child.children {
                    scenarios.extend(parse_xml_cause(grand, sg_lib, rec_lib));
                }
            }
            "consequence" => scenarios.push(parse_xml_consequence("", child, sg_lib, rec_lib)),
            _ => {}
        }
    }
    PhaDeviation { name, notes, scenarios }
}

fn parse_xml_cause(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
) -> Vec<PhaScenario> {
    let mut cause_text = el.field(&["Description", "Cause", "Name", "Text", "Title"]);
    if cause_text.is_empty() && el.children.is_empty() {
        cause_text = el.text.trim().to_owned();
    }
    let freq = el.field(&["Frequency", "Freq", "InitiatingFrequency"]);

    let mut consequence_els: Vec<&XmlNode> = Vec::new();
    let mut cause_sgs: Vec<PhaItem> = Vec::new();
    let mut cause_recs: Vec<PhaItem> = Vec::new();

    for child in &el.children {
        match child.name.to_lowercase().as_str() {
            "consequence" | "effect" => consequence_els.push(child),
            "consequences" | "effects" => {
                for grand in &child.children {
                    consequence_els.push(grand);
                }
            }
            "safeguard" | "control" | "ipl" => push_xml_item(child, true, sg_lib, &mut cause_sgs),
            "safeguards" | "controls" | "ipls" => {
                for grand in &child.children {
                    push_xml_item(grand, true, sg_lib, &mut cause_sgs);
                }
            }
            "recommendation" | "action" | "actionitem" => push_xml_item(child, false, rec_lib, &mut cause_recs),
            "recommendations" | "actions" | "actionitems" => {
                for grand in &child.children {
                    push_xml_item(grand, false, rec_lib, &mut cause_recs);
                }
            }
            _ => {}
        }
    }

    if consequence_els.is_empty() {
        let mut sc = PhaScenario {
            cause: cause_text,
            consequence: el.field(&["Consequence", "Effect"]),
            safeguards: cause_sgs,
            recommendations: cause_recs,
            severity_before: el.field(&["InitialSeverity", "SeverityBefore", "UnmitigatedSeverity", "S_Before"]),
            likelihood_before: el.field(&["InitialLikelihood", "LikelihoodBefore", "UnmitigatedLikelihood", "L_Before"]),
            risk_before: el.field(&["InitialRisk", "RiskBefore", "UnmitigatedRisk", "RR_Before"]),
            severity_after: el.field(&["Severity", "ResidualSeverity", "MitigatedSeverity", "S"]),
            likelihood_after: el.field(&["Likelihood", "ResidualLikelihood", "MitigatedLikelihood", "L"]),
            risk_after: el.field(&["Risk", "RiskRank", "ResidualRisk", "MitigatedRisk", "RR"]),
            extra: Vec::new(),
        };
        if !freq.is_empty() {
            sc.extra.push(("Cause frequency".into(), freq));
        }
        return vec![sc];
    }

    consequence_els
        .into_iter()
        .map(|cons_el| {
            let mut sc = parse_xml_consequence(&cause_text, cons_el, sg_lib, rec_lib);
            for sg in &cause_sgs {
                sc.safeguards.push(sg.clone());
            }
            for rec in &cause_recs {
                sc.recommendations.push(rec.clone());
            }
            if !freq.is_empty() {
                sc.extra.push(("Cause frequency".into(), freq.clone()));
            }
            sc
        })
        .collect()
}

fn parse_xml_consequence(
    cause_text: &str,
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
) -> PhaScenario {
    let mut cons_text = el.field(&["Description", "Consequence", "Name", "Text", "Title"]);
    if cons_text.is_empty() && el.children.is_empty() {
        cons_text = el.text.trim().to_owned();
    }
    let mut safeguards = Vec::new();
    let mut recommendations = Vec::new();
    for child in &el.children {
        match child.name.to_lowercase().as_str() {
            "safeguard" | "control" | "ipl" => push_xml_item(child, true, sg_lib, &mut safeguards),
            "safeguards" | "controls" | "ipls" => {
                for grand in &child.children {
                    push_xml_item(grand, true, sg_lib, &mut safeguards);
                }
            }
            "recommendation" | "action" | "actionitem" => push_xml_item(child, false, rec_lib, &mut recommendations),
            "recommendations" | "actions" | "actionitems" => {
                for grand in &child.children {
                    push_xml_item(grand, false, rec_lib, &mut recommendations);
                }
            }
            _ => {}
        }
    }
    let mut extra = Vec::new();
    let category = el.field(&["Category", "ConsequenceType", "Type"]);
    if !category.is_empty() {
        extra.push(("Consequence category".into(), category));
    }
    let comment = el.field(&["Comments", "Notes"]);
    if !comment.is_empty() {
        extra.push(("Comments".into(), comment));
    }
    PhaScenario {
        cause: cause_text.to_owned(),
        consequence: cons_text,
        safeguards,
        recommendations,
        severity_before: el.field(&["InitialSeverity", "SeverityBefore", "UnmitigatedSeverity", "S_Before"]),
        likelihood_before: el.field(&["InitialLikelihood", "LikelihoodBefore", "UnmitigatedLikelihood", "L_Before"]),
        risk_before: el.field(&["InitialRisk", "RiskBefore", "UnmitigatedRisk", "RR_Before"]),
        severity_after: el.field(&["Severity", "ResidualSeverity", "MitigatedSeverity", "S"]),
        likelihood_after: el.field(&["Likelihood", "ResidualLikelihood", "MitigatedLikelihood", "L"]),
        risk_after: el.field(&["Risk", "RiskRank", "ResidualRisk", "MitigatedRisk", "RR"]),
        extra,
    }
}

fn push_xml_item(el: &XmlNode, is_sg: bool, lib: &HashMap<String, PhaItem>, out: &mut Vec<PhaItem>) {
    let ref_id = el.field(&["IDRef", "RefID", "SafeguardID", "RecommendationID", "RecID"]);
    if !ref_id.is_empty()
        && let Some(item) = lib.get(&ref_id)
    {
        out.push(item.clone());
        return;
    }
    let item = xml_to_item(el, is_sg);
    if !item.text.is_empty() {
        out.push(item);
    }
}

fn xml_to_item(el: &XmlNode, is_sg: bool) -> PhaItem {
    let mut text = if is_sg {
        el.field(&["Description", "Safeguard", "Name", "Text", "Title"])
    } else {
        el.field(&["Description", "Recommendation", "Action", "Name", "Text", "Title"])
    };
    if text.is_empty() && !el.text.trim().is_empty() {
        text = el.text.trim().to_owned();
    }
    let mut details = Vec::new();
    let pairs: &[(&str, &[&str])] = if is_sg {
        &[
            ("type", &["Type", "SafeguardType"]),
            ("IPL", &["IsIPL", "IPL"]),
            ("PFD", &["PFD", "Pfd"]),
            ("tag", &["Tag", "EquipmentTag"]),
        ]
    } else {
        &[
            ("responsible", &["Responsible", "Owner", "AssignedTo", "ResponsibleParty"]),
            ("priority", &["Priority"]),
            ("status", &["Status"]),
            ("due", &["DueDate", "TargetDate"]),
        ]
    };
    for (label, keys) in pairs {
        let v = el.field(keys);
        if !v.is_empty() && !v.eq_ignore_ascii_case("false") {
            details.push(format!("{label}: {v}"));
        }
    }
    PhaItem { text, details }
}

// ============================================================================
// 4. RELATIONAL & FLAT PHA-PRO TABLE MAPPER (SHARED BY JET, SQLITE, XML)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum TableRole {
    Nodes,
    Deviations,
    Causes,
    Consequences,
    Safeguards,
    Recommendations,
    Lopa,
    LopaLayers,
    JoinTable,
    RiskLookup,
    Worksheet,
    Other,
}

fn normalize_name(name: &str) -> String {
    let mut s: String = name.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect();
    for prefix in ["tbl", "pha", "hazop", "pro"] {
        if let Some(rest) = s.strip_prefix(prefix)
            && !rest.is_empty()
        {
            s = rest.to_owned();
            break;
        }
    }
    s
}

fn classify_table(table: &RawTable) -> TableRole {
    let norm = normalize_name(&table.name);
    match norm.as_str() {
        "node" | "nodes" | "studynode" | "studynodes" | "processnode" | "processnodes" => TableRole::Nodes,
        "deviation" | "deviations" | "nodedeviation" | "nodedeviations" => TableRole::Deviations,
        "cause" | "causes" | "initiatingevent" | "initiatingevents" | "possiblecause" | "possiblecauses" => {
            TableRole::Causes
        }
        "consequence" | "consequences" | "effect" | "effects" | "scenario" | "scenarios" => TableRole::Consequences,
        "safeguard" | "safeguards" | "existingsafeguard" | "existingsafeguards" | "control" | "controls" | "ipl"
        | "ipls" => TableRole::Safeguards,
        "recommendation" | "recommendations" | "action" | "actions" | "actionitem" | "actionitems" => {
            TableRole::Recommendations
        }
        "lopa" | "lopascenario" | "lopascenarios" | "lopasheet" | "lopasheets" => TableRole::Lopa,
        "lopalayer" | "lopalayers" | "protectionlayer" | "protectionlayers" => TableRole::LopaLayers,
        "causesafeguards" | "consequencesafeguards" | "causerecommendations" | "consequencerecommendations"
        | "causeconsequences" | "scenariosafeguards" | "scenariorecommendations" => TableRole::JoinTable,
        "riskmatrix" | "severities" | "severity" | "likelihoods" | "likelihood" | "riskranks" | "riskrankings" => {
            TableRole::RiskLookup
        }
        "worksheet" | "worksheets" | "study" => TableRole::Worksheet,
        _ => TableRole::Other,
    }
}

fn find_col(columns: &[String], candidates: &[&str]) -> Option<usize> {
    let norm_cols: Vec<String> = columns.iter().map(|c| normalize_name(c)).collect();
    for wanted in candidates {
        let w = wanted.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect::<String>();
        if let Some(pos) = norm_cols.iter().position(|c| c == &w) {
            return Some(pos);
        }
    }
    None
}

fn cell(row: &[String], col: Option<usize>) -> String {
    col.and_then(|i| row.get(i)).map(|s| s.trim().to_owned()).unwrap_or_default()
}

fn build_from_raw_tables(
    raw_tables: Vec<RawTable>,
    format: &'static str,
    stem: &str,
    mut warnings: Vec<String>,
    notes: Vec<String>,
) -> Source {
    let mut by_role: HashMap<TableRole, Vec<RawTable>> = HashMap::new();
    for table in raw_tables {
        let role = classify_table(&table);
        by_role.entry(role).or_default().push(table);
    }

    let has_relational = by_role.contains_key(&TableRole::Causes)
        || by_role.contains_key(&TableRole::Consequences)
        || (by_role.contains_key(&TableRole::Nodes) && by_role.contains_key(&TableRole::Deviations));

    if has_relational {
        let (study, left_out) = assemble_relational_study(&by_role, stem, &mut warnings);
        return Source::PhaPro(Box::new(PhaProData {
            format,
            payload: PhaProPayload::Structured(Box::new(study)),
            warnings,
            notes,
            left_out,
        }));
    }

    // Check if any worksheet or other table looks like a flat HAZOP worksheet.
    let mut candidate_tables: Vec<Table> = Vec::new();
    for role in [TableRole::Worksheet, TableRole::Other, TableRole::Nodes, TableRole::Deviations] {
        if let Some(list) = by_role.get(&role) {
            for rt in list {
                if rt.rows.is_empty() {
                    continue;
                }
                let mut rows = Vec::with_capacity(rt.rows.len() + 1);
                rows.push(rt.columns.clone());
                rows.extend(rt.rows.clone());
                candidate_tables.push(Table { name: rt.name.clone(), rows });
            }
        }
    }
    let plans = crate::tabular::plan(&candidate_tables, false);
    if plans.iter().any(|p| p.include) {
        let mut left_out = Vec::new();
        for role in [TableRole::RiskLookup, TableRole::Safeguards, TableRole::Recommendations, TableRole::Lopa] {
            if let Some(list) = by_role.get(&role) {
                for rt in list {
                    record_table_left_out(rt, &mut left_out);
                }
            }
        }
        return Source::PhaPro(Box::new(PhaProData {
            format,
            payload: PhaProPayload::Tables { tables: candidate_tables, document: false },
            warnings,
            notes,
            left_out,
        }));
    }

    // Fallback: unrecognized schema with non-empty tables — turn each table into reviewable records.
    warnings.push(
        "The database schema did not match standard PHA-Pro table names. Every table row has been preserved as \
         a reviewable entry and listed in the import report."
            .into(),
    );
    let mut study = PhaProStudy::default();
    let mut left_out = Vec::new();
    for list in by_role.values() {
        for rt in list {
            if rt.rows.is_empty() {
                continue;
            }
            record_table_left_out(rt, &mut left_out);
            let mut scenarios = Vec::new();
            for row in &rt.rows {
                let pairs: Vec<(String, String)> = rt
                    .columns
                    .iter()
                    .zip(row.iter())
                    .filter(|(_, v)| !v.trim().is_empty())
                    .map(|(k, v)| (k.clone(), v.trim().to_owned()))
                    .collect();
                if pairs.is_empty() {
                    continue;
                }
                let cause = pairs.first().map(|(_, v)| v.clone()).unwrap_or_default();
                let consequence = pairs.get(1).map(|(_, v)| v.clone()).unwrap_or_default();
                let extra = if pairs.len() > 2 { pairs[2..].to_vec() } else { Vec::new() };
                scenarios.push(PhaScenario { cause, consequence, extra, ..PhaScenario::default() });
            }
            if !scenarios.is_empty() {
                study.nodes.push(PhaNode {
                    name: format!("Table: {}", rt.name),
                    deviations: vec![PhaDeviation {
                        name: "Recovered table rows (review required)".into(),
                        scenarios,
                        ..PhaDeviation::default()
                    }],
                    ..PhaNode::default()
                });
            }
        }
    }
    Source::PhaPro(Box::new(PhaProData {
        format,
        payload: PhaProPayload::Structured(Box::new(study)),
        warnings,
        notes,
        left_out,
    }))
}

fn record_table_left_out(rt: &RawTable, left_out: &mut Vec<(String, String)>) {
    let title = format!("Table “{}”", rt.name);
    for (idx, row) in rt.rows.iter().enumerate() {
        let line: Vec<String> = rt
            .columns
            .iter()
            .zip(row.iter())
            .filter(|(_, v)| !v.trim().is_empty())
            .map(|(k, v)| format!("{k}: {}", v.trim()))
            .collect();
        if !line.is_empty() {
            left_out.push((title.clone(), format!("row {}: {}", idx + 1, line.join(", "))));
        }
    }
}

fn assemble_relational_study(
    by_role: &HashMap<TableRole, Vec<RawTable>>,
    stem: &str,
    warnings: &mut Vec<String>,
) -> (PhaProStudy, Vec<(String, String)>) {
    let mut left_out = Vec::new();

    // 1. Collect lookup tables (RiskMatrix / Severities / Likelihoods) into report & ID map.
    let mut rating_names: HashMap<String, String> = HashMap::new();
    if let Some(lookups) = by_role.get(&TableRole::RiskLookup) {
        for rt in lookups {
            record_table_left_out(rt, &mut left_out);
            let id_col = find_col(&rt.columns, &["id", "code", "levelid", "rankid", "severityid", "likelihoodid"]);
            let name_col = find_col(&rt.columns, &["code", "name", "description", "label", "rank"]);
            if let (Some(ic), Some(nc)) = (id_col, name_col) {
                for row in &rt.rows {
                    let id = cell(row, Some(ic));
                    let val = cell(row, Some(nc));
                    if !id.is_empty() && !val.is_empty() {
                        rating_names.insert(id, val);
                    }
                }
            }
        }
    }

    // 2. Index Safeguards and Recommendations by parent ID (and by own ID for join tables).
    let mut sg_by_parent: HashMap<String, Vec<PhaItem>> = HashMap::new();
    let mut sg_by_id: HashMap<String, PhaItem> = HashMap::new();
    let mut sg_used: HashSet<String> = HashSet::new();
    if let Some(tables) = by_role.get(&TableRole::Safeguards) {
        for rt in tables {
            let id_col = find_col(&rt.columns, &["safeguardid", "id", "key"]);
            let parent_col = find_col(
                &rt.columns,
                &["consequenceid", "causeid", "scenarioid", "parentid", "deviationid", "nodeid"],
            );
            let text_col = find_col(&rt.columns, &["safeguard", "description", "safeguarddescription", "name", "text"]);
            let type_col = find_col(&rt.columns, &["type", "safeguardtype"]);
            let ipl_col = find_col(&rt.columns, &["isipl", "ipl"]);
            let pfd_col = find_col(&rt.columns, &["pfd"]);
            let tag_col = find_col(&rt.columns, &["tag", "ipltag", "equipmenttag"]);
            for row in &rt.rows {
                let text = cell(row, text_col);
                if text.is_empty() {
                    continue;
                }
                let mut details = Vec::new();
                for (label, col) in [("type", type_col), ("IPL", ipl_col), ("PFD", pfd_col), ("tag", tag_col)] {
                    let v = cell(row, col);
                    if !v.is_empty() && !v.eq_ignore_ascii_case("false") && v != "0" {
                        details.push(format!("{label}: {v}"));
                    }
                }
                let item = PhaItem { text, details };
                let id = cell(row, id_col);
                if !id.is_empty() {
                    sg_by_id.insert(id, item.clone());
                }
                let parent = cell(row, parent_col);
                if !parent.is_empty() {
                    sg_by_parent.entry(parent).or_default().push(item);
                }
            }
        }
    }

    let mut rec_by_parent: HashMap<String, Vec<PhaItem>> = HashMap::new();
    let mut rec_by_id: HashMap<String, PhaItem> = HashMap::new();
    let mut rec_used: HashSet<String> = HashSet::new();
    if let Some(tables) = by_role.get(&TableRole::Recommendations) {
        for rt in tables {
            let id_col = find_col(&rt.columns, &["recommendationid", "recid", "actionid", "id", "key"]);
            let parent_col = find_col(
                &rt.columns,
                &["consequenceid", "causeid", "scenarioid", "parentid", "deviationid", "nodeid"],
            );
            let text_col = find_col(
                &rt.columns,
                &["recommendation", "description", "recommendationdescription", "action", "name", "text"],
            );
            let resp_col = find_col(&rt.columns, &["responsible", "owner", "assignedto", "responsibleparty"]);
            let prio_col = find_col(&rt.columns, &["priority"]);
            let status_col = find_col(&rt.columns, &["status"]);
            let due_col = find_col(&rt.columns, &["duedate", "targetdate"]);
            for row in &rt.rows {
                let text = cell(row, text_col);
                if text.is_empty() {
                    continue;
                }
                let mut details = Vec::new();
                for (label, col) in
                    [("responsible", resp_col), ("priority", prio_col), ("status", status_col), ("due", due_col)]
                {
                    let v = cell(row, col);
                    if !v.is_empty() {
                        details.push(format!("{label}: {v}"));
                    }
                }
                let item = PhaItem { text, details };
                let id = cell(row, id_col);
                if !id.is_empty() {
                    rec_by_id.insert(id, item.clone());
                }
                let parent = cell(row, parent_col);
                if !parent.is_empty() {
                    rec_by_parent.entry(parent).or_default().push(item);
                }
            }
        }
    }

    // Apply optional join tables (e.g. CauseSafeguards, ConsequenceRecommendations).
    if let Some(joins) = by_role.get(&TableRole::JoinTable) {
        for rt in joins {
            let parent_col = find_col(&rt.columns, &["consequenceid", "causeid", "scenarioid"]);
            let sg_col = find_col(&rt.columns, &["safeguardid"]);
            let rec_col = find_col(&rt.columns, &["recommendationid", "recid", "actionid"]);
            for row in &rt.rows {
                let parent = cell(row, parent_col);
                if parent.is_empty() {
                    continue;
                }
                if let Some(item) = sg_by_id.get(&cell(row, sg_col)) {
                    sg_by_parent.entry(parent.clone()).or_default().push(item.clone());
                }
                if let Some(item) = rec_by_id.get(&cell(row, rec_col)) {
                    rec_by_parent.entry(parent.clone()).or_default().push(item.clone());
                }
            }
        }
    }

    // 3. Collect Consequences keyed by CauseID (or DeviationID).
    #[derive(Clone)]
    struct RawCons {
        parent_id: String,
        scenario: PhaScenario,
    }
    let mut cons_by_parent: HashMap<String, Vec<RawCons>> = HashMap::new();
    let mut all_cons: Vec<RawCons> = Vec::new();
    if let Some(tables) = by_role.get(&TableRole::Consequences) {
        for rt in tables {
            let id_col = find_col(&rt.columns, &["consequenceid", "scenarioid", "id", "key"]);
            let parent_col = find_col(&rt.columns, &["causeid", "parentid", "deviationid", "nodeid"]);
            let text_col = find_col(&rt.columns, &["consequence", "description", "consequencedescription", "effect", "name", "text"]);
            let cause_inline_col = find_col(&rt.columns, &["cause", "causedescription"]);
            let sb_col = find_col(&rt.columns, &["initialseverity", "severitybefore", "unmitigatedseverity", "sbefore"]);
            let lb_col = find_col(&rt.columns, &["initiallikelihood", "likelihoodbefore", "unmitigatedlikelihood", "lbefore"]);
            let rb_col = find_col(&rt.columns, &["initialrisk", "riskbefore", "unmitigatedrisk", "rrbefore"]);
            let sa_col = find_col(&rt.columns, &["severity", "residualseverity", "mitigatedseverity", "s", "sev"]);
            let la_col = find_col(&rt.columns, &["likelihood", "residuallikelihood", "mitigatedlikelihood", "l", "freq"]);
            let ra_col = find_col(&rt.columns, &["risk", "riskrank", "residualrisk", "mitigatedrisk", "rr"]);
            let cat_col = find_col(&rt.columns, &["category", "consequencetype", "type"]);

            let resolve = |raw: String| rating_names.get(&raw).cloned().unwrap_or(raw);
            for row in &rt.rows {
                let id = cell(row, id_col);
                let parent_id = cell(row, parent_col);
                let cons_text = cell(row, text_col);
                let inline_cause = cell(row, cause_inline_col);
                if cons_text.is_empty() && inline_cause.is_empty() {
                    continue;
                }
                let mut safeguards = Vec::new();
                if let Some(sgs) = sg_by_parent.get(&id) {
                    sg_used.insert(id.clone());
                    safeguards.extend(sgs.iter().cloned());
                }
                let mut recommendations = Vec::new();
                if let Some(recs) = rec_by_parent.get(&id) {
                    rec_used.insert(id.clone());
                    recommendations.extend(recs.iter().cloned());
                }
                let mut extra = Vec::new();
                let cat = cell(row, cat_col);
                if !cat.is_empty() {
                    extra.push(("Consequence category".into(), cat));
                }
                let sc = PhaScenario {
                    cause: inline_cause,
                    consequence: cons_text,
                    safeguards,
                    recommendations,
                    severity_before: resolve(cell(row, sb_col)),
                    likelihood_before: resolve(cell(row, lb_col)),
                    risk_before: resolve(cell(row, rb_col)),
                    severity_after: resolve(cell(row, sa_col)),
                    likelihood_after: resolve(cell(row, la_col)),
                    risk_after: resolve(cell(row, ra_col)),
                    extra,
                };
                let rc = RawCons { parent_id: parent_id.clone(), scenario: sc };
                if !parent_id.is_empty() {
                    cons_by_parent.entry(parent_id).or_default().push(rc.clone());
                }
                all_cons.push(rc);
            }
        }
    }

    // 4. Collect Causes keyed by DeviationID (or NodeID).
    #[derive(Clone)]
    struct RawCause {
        parent_id: String,
        scenarios: Vec<PhaScenario>,
    }
    let mut causes_by_parent: HashMap<String, Vec<RawCause>> = HashMap::new();
    let mut all_causes: Vec<RawCause> = Vec::new();
    let mut used_cons_parents: HashSet<String> = HashSet::new();
    if let Some(tables) = by_role.get(&TableRole::Causes) {
        for rt in tables {
            let id_col = find_col(&rt.columns, &["causeid", "id", "key"]);
            let parent_col = find_col(&rt.columns, &["deviationid", "devid", "parentid", "nodeid"]);
            let text_col = find_col(&rt.columns, &["cause", "description", "causedescription", "name", "text"]);
            let cons_col = find_col(&rt.columns, &["consequence", "consequencedescription", "effect"]);
            let freq_col = find_col(&rt.columns, &["frequency", "freq"]);
            let sa_col = find_col(&rt.columns, &["severity", "s", "sev"]);
            let la_col = find_col(&rt.columns, &["likelihood", "l"]);
            let ra_col = find_col(&rt.columns, &["risk", "riskrank", "rr"]);

            for row in &rt.rows {
                let id = cell(row, id_col);
                let parent_id = cell(row, parent_col);
                let cause_text = cell(row, text_col);
                let inline_cons = cell(row, cons_col);
                let freq = cell(row, freq_col);
                if cause_text.is_empty() && inline_cons.is_empty() {
                    continue;
                }
                let mut cause_sgs = Vec::new();
                if let Some(sgs) = sg_by_parent.get(&id) {
                    sg_used.insert(id.clone());
                    cause_sgs.extend(sgs.iter().cloned());
                }
                let mut cause_recs = Vec::new();
                if let Some(recs) = rec_by_parent.get(&id) {
                    rec_used.insert(id.clone());
                    cause_recs.extend(recs.iter().cloned());
                }

                let scenarios: Vec<PhaScenario> = if let Some(linked) = cons_by_parent.get(&id) {
                    used_cons_parents.insert(id.clone());
                    linked
                        .iter()
                        .map(|rc| {
                            let mut sc = rc.scenario.clone();
                            if sc.cause.is_empty() {
                                sc.cause.clone_from(&cause_text);
                            }
                            sc.safeguards.extend(cause_sgs.iter().cloned());
                            sc.recommendations.extend(cause_recs.iter().cloned());
                            if !freq.is_empty() {
                                sc.extra.push(("Cause frequency".into(), freq.clone()));
                            }
                            sc
                        })
                        .collect()
                } else {
                    let mut extra = Vec::new();
                    if !freq.is_empty() {
                        extra.push(("Cause frequency".into(), freq));
                    }
                    vec![PhaScenario {
                        cause: cause_text,
                        consequence: inline_cons,
                        safeguards: cause_sgs,
                        recommendations: cause_recs,
                        severity_after: cell(row, sa_col),
                        likelihood_after: cell(row, la_col),
                        risk_after: cell(row, ra_col),
                        extra,
                        ..PhaScenario::default()
                    }]
                };
                let rc = RawCause { parent_id: parent_id.clone(), scenarios };
                if !parent_id.is_empty() {
                    causes_by_parent.entry(parent_id).or_default().push(rc.clone());
                }
                all_causes.push(rc);
            }
        }
    }

    // 5. Collect Deviations keyed by NodeID.
    #[derive(Clone)]
    struct RawDev {
        parent_id: String,
        dev: PhaDeviation,
    }
    let mut devs_by_node: HashMap<String, Vec<RawDev>> = HashMap::new();
    let mut all_devs: Vec<RawDev> = Vec::new();
    let mut used_cause_parents: HashSet<String> = HashSet::new();
    if let Some(tables) = by_role.get(&TableRole::Deviations) {
        for rt in tables {
            let id_col = find_col(&rt.columns, &["deviationid", "devid", "id", "key"]);
            let parent_col = find_col(&rt.columns, &["nodeid", "parentid"]);
            let name_col = find_col(&rt.columns, &["deviation", "deviationname", "description", "name"]);
            let gw_col = find_col(&rt.columns, &["guideword", "gw"]);
            let param_col = find_col(&rt.columns, &["parameter", "param"]);
            let notes_col = find_col(&rt.columns, &["comments", "notes", "designintent"]);

            for row in &rt.rows {
                let id = cell(row, id_col);
                let parent_id = cell(row, parent_col);
                let mut name = cell(row, name_col);
                if name.is_empty() {
                    let gw = cell(row, gw_col);
                    let param = cell(row, param_col);
                    name = format!("{gw} {param}").trim().to_owned();
                }
                let mut notes = Vec::new();
                let n = cell(row, notes_col);
                if !n.is_empty() {
                    notes.push(n);
                }
                let mut scenarios = Vec::new();
                if let Some(linked) = causes_by_parent.get(&id) {
                    used_cause_parents.insert(id.clone());
                    for c in linked {
                        scenarios.extend(c.scenarios.iter().cloned());
                    }
                } else if let Some(linked_cons) = cons_by_parent.get(&id) {
                    used_cons_parents.insert(id.clone());
                    for rc in linked_cons {
                        scenarios.push(rc.scenario.clone());
                    }
                }
                if name.is_empty() && scenarios.is_empty() {
                    continue;
                }
                let rd = RawDev { parent_id: parent_id.clone(), dev: PhaDeviation { name, notes, scenarios } };
                if !parent_id.is_empty() {
                    devs_by_node.entry(parent_id).or_default().push(rd.clone());
                }
                all_devs.push(rd);
            }
        }
    }

    // 6. Build Nodes.
    let mut study = PhaProStudy::default();
    let mut used_dev_parents: HashSet<String> = HashSet::new();
    if let Some(tables) = by_role.get(&TableRole::Nodes) {
        for rt in tables {
            let id_col = find_col(&rt.columns, &["nodeid", "id", "key"]);
            let name_col = find_col(&rt.columns, &["nodename", "node", "description", "nodedescription", "name", "title"]);
            let intent_col = find_col(&rt.columns, &["designintent", "intent", "intention"]);
            let used_cols: HashSet<usize> = [id_col, name_col, intent_col].into_iter().flatten().collect();

            for row in &rt.rows {
                let id = cell(row, id_col);
                let name = cell(row, name_col);
                let intent = cell(row, intent_col);
                let mut fields = Vec::new();
                for (i, col_name) in rt.columns.iter().enumerate() {
                    if !used_cols.contains(&i) {
                        let v = cell(row, Some(i));
                        if !v.is_empty() {
                            fields.push((col_name.clone(), v));
                        }
                    }
                }
                let mut deviations = Vec::new();
                if let Some(linked) = devs_by_node.get(&id) {
                    used_dev_parents.insert(id.clone());
                    for rd in linked {
                        deviations.push(rd.dev.clone());
                    }
                } else if let Some(linked_causes) = causes_by_parent.get(&id) {
                    used_cause_parents.insert(id.clone());
                    let scenarios: Vec<PhaScenario> =
                        linked_causes.iter().flat_map(|c| c.scenarios.iter().cloned()).collect();
                    if !scenarios.is_empty() {
                        deviations.push(PhaDeviation { name: "Not stated".into(), scenarios, ..PhaDeviation::default() });
                    }
                }
                if name.is_empty() && deviations.is_empty() {
                    continue;
                }
                study.nodes.push(PhaNode {
                    name: if name.is_empty() { format!("Node {}", study.nodes.len() + 1) } else { name },
                    intent,
                    fields,
                    deviations,
                });
            }
        }
    }

    // Attach any unlinked deviations, causes, or consequences so nothing is silently dropped.
    let orphan_devs: Vec<PhaDeviation> = all_devs
        .into_iter()
        .filter(|rd| rd.parent_id.is_empty() || !used_dev_parents.contains(&rd.parent_id))
        .map(|rd| rd.dev)
        .collect();
    let orphan_causes: Vec<PhaScenario> = all_causes
        .into_iter()
        .filter(|rc| rc.parent_id.is_empty() || !used_cause_parents.contains(&rc.parent_id))
        .flat_map(|rc| rc.scenarios)
        .collect();
    let orphan_cons: Vec<PhaScenario> = all_cons
        .into_iter()
        .filter(|rc| rc.parent_id.is_empty() || !used_cons_parents.contains(&rc.parent_id))
        .map(|rc| rc.scenario)
        .collect();

    if !orphan_devs.is_empty() || !orphan_causes.is_empty() || !orphan_cons.is_empty() {
        let mut node = PhaNode {
            name: if study.nodes.is_empty() { stem.to_owned() } else { "Unlinked PHA-Pro items".into() },
            deviations: orphan_devs,
            ..PhaNode::default()
        };
        let mut loose = orphan_causes;
        loose.extend(orphan_cons);
        if !loose.is_empty() {
            node.deviations.push(PhaDeviation {
                name: "Not stated".into(),
                scenarios: loose,
                ..PhaDeviation::default()
            });
        }
        study.nodes.push(node);
    }

    // Record any unused safeguards or recommendations in `left_out`.
    for (parent_id, items) in &sg_by_parent {
        if !sg_used.contains(parent_id) {
            for item in items {
                left_out.push(("Safeguards not linked to a cause".into(), item.text.clone()));
            }
        }
    }
    for (parent_id, items) in &rec_by_parent {
        if !rec_used.contains(parent_id) {
            for item in items {
                left_out.push(("Recommendations not linked to a cause".into(), item.text.clone()));
            }
        }
    }

    // 7. Optional LOPA tables.
    if let Some(lopa_tables) = by_role.get(&TableRole::Lopa) {
        let mut layers_by_lopa: HashMap<String, Vec<(String, String)>> = HashMap::new();
        if let Some(layer_tables) = by_role.get(&TableRole::LopaLayers) {
            for rt in layer_tables {
                let parent_col = find_col(&rt.columns, &["lopaid", "parentid", "scenarioid"]);
                let name_col = find_col(&rt.columns, &["layer", "safeguard", "ipl", "description", "name"]);
                let pfd_col = find_col(&rt.columns, &["pfd", "probability"]);
                for row in &rt.rows {
                    let parent = cell(row, parent_col);
                    let name = cell(row, name_col);
                    if !parent.is_empty() && !name.is_empty() {
                        layers_by_lopa.entry(parent).or_default().push((name, cell(row, pfd_col)));
                    }
                }
            }
        }
        for rt in lopa_tables {
            let id_col = find_col(&rt.columns, &["lopaid", "id"]);
            let title_col = find_col(&rt.columns, &["title", "name", "scenario", "description"]);
            let cons_col = find_col(&rt.columns, &["consequence", "effect"]);
            let event_col = find_col(&rt.columns, &["initiatingevent", "event", "cause"]);
            let freq_col = find_col(&rt.columns, &["frequency", "freq", "ief"]);
            for row in &rt.rows {
                let id = cell(row, id_col);
                let title = cell(row, title_col);
                let consequence = cell(row, cons_col);
                let event = cell(row, event_col);
                if title.is_empty() && consequence.is_empty() && event.is_empty() {
                    continue;
                }
                study.lopa_sheets.push(PhaLopa {
                    title: if title.is_empty() { format!("LOPA {}", study.lopa_sheets.len() + 1) } else { title },
                    consequence,
                    event,
                    frequency: cell(row, freq_col),
                    layers: layers_by_lopa.remove(&id).unwrap_or_default(),
                    modifiers: Vec::new(),
                    extra: Vec::new(),
                });
            }
        }
    }

    // 8. Record any remaining unmapped tables in `left_out` so nothing is silently dropped.
    for role in [TableRole::Other, TableRole::Worksheet] {
        if let Some(list) = by_role.get(&role) {
            for rt in list {
                if !rt.rows.is_empty() {
                    warnings.push(
                        "Some tables in the PHA-Pro file were not mapped into the worksheet and are listed in the \
                         import report."
                            .into(),
                    );
                    record_table_left_out(rt, &mut left_out);
                }
            }
        }
    }

    (study, left_out)
}

// ============================================================================
// 5. FALLBACK FOR UNKNOWN / CORRUPT .PHAPRO / .PHA / .MDB / .ACCDB / .PHAX
// ============================================================================

/// Called when a file has a PHA-Pro extension but failed magic-byte detection (e.g. corrupt/truncated).
pub(crate) fn read_unknown_phapro(bytes: &[u8], ext: &str, stem: &str) -> Result<Source, String> {
    if bytes.len() < 32 {
        return Err(format!(
            "That .{ext} file is truncated or damaged ({} bytes) and could not be read.",
            bytes.len()
        ));
    }
    let strings = extract_printable_strings(bytes);
    if strings.is_empty() {
        return Err(format!(
            "That .{ext} file is not a recognized Jet, SQLite, XML, or ZIP PHA-Pro format, and no readable text \
             could be recovered. Export the worksheets to Excel or CSV from PHA-Pro and import that copy."
        ));
    }
    let scenarios: Vec<PhaScenario> = strings
        .iter()
        .take(500)
        .map(|s| PhaScenario { cause: s.clone(), ..PhaScenario::default() })
        .collect();
    let study = PhaProStudy {
        nodes: vec![PhaNode {
            name: format!("{stem} (recovered)"),
            deviations: vec![PhaDeviation {
                name: "Recovered text (review required)".into(),
                scenarios,
                ..PhaDeviation::default()
            }],
            ..PhaNode::default()
        }],
        lopa_sheets: Vec::new(),
    };
    let left_out = strings.into_iter().map(|s| ("Recovered raw text".into(), s)).collect();
    Ok(Source::PhaPro(Box::new(PhaProData {
        format: "PHA-Pro (forced text recovery)",
        payload: PhaProPayload::Structured(Box::new(study)),
        warnings: vec![format!(
            "This .{ext} file did not match a standard Jet, SQLite, or XML PHA-Pro header. Hazwright extracted \
             readable text as a best-effort fallback—verify every entry against the original file."
        )],
        notes: vec!["Forced text recovery ran on an unrecognized PHA-Pro binary container.".into()],
        left_out,
    })))
}

// ============================================================================
// 6. CONVERT STRUCTURED PHA-PRO STUDY -> HAZWRIGHT OUTCOME
// ============================================================================

#[derive(Default)]
struct ExtraCols(Vec<Column>);

impl ExtraCols {
    fn key(&mut self, id: &str, name: &str) -> String {
        if !self.0.iter().any(|c| c.id == id) {
            self.0.push(Column { id: id.into(), name: name.into(), width: Width::Normal, ..Column::default() });
        }
        format!("col.{id}")
    }

    fn by_name(&mut self, name: &str) -> String {
        let norm = match_key(name);
        if let Some(existing) = self.0.iter().find(|c| match_key(&c.name) == norm) {
            return format!("col.{}", existing.id);
        }
        let id = format!("phapro_{}", self.0.len() + 1);
        self.0.push(Column { id: id.clone(), name: clean(name), width: Width::Normal, ..Column::default() });
        format!("col.{id}")
    }
}

pub(crate) fn convert_structured(
    study: &PhaProStudy,
    data: &PhaProData,
    matrix: &Matrix,
    base_hazop: &HazopSetup,
    base_lopa: &LopaSetup,
    review_column: bool,
) -> Outcome {
    let mut build = Builder::default();
    let mut report = Report::default();
    let mut columns = ExtraCols::default();
    let mut node_fields = ExtraCols::default();

    for warning in &data.warnings {
        report.warn(warning.clone());
    }
    report.notes.extend(data.notes.iter().cloned());
    for (title, line) in &data.left_out {
        report.leave_out(title, line.clone());
    }

    let before_stage = if matrix.stages.len() > 1 { matrix.stages.first().map(|s| s.id.as_str()) } else { None };
    let after_stage = matrix.stages.get(1).or(matrix.stages.first()).map(|s| s.id.as_str());
    let first_cat = matrix.categories.first().map(|c| c.id.as_str());

    for (ni, node) in study.nodes.iter().enumerate() {
        let node_name = if node.name.trim().is_empty() { format!("Node {}", ni + 1) } else { node.name.clone() };
        let mut node_rec = Record::new(Kind::Node, None, &clean(&node_name));
        node_rec.detail = clean(&node.intent);
        let node_id = build.add(node_rec);

        for (label, value) in &node.fields {
            if !value.trim().is_empty() {
                let key = node_fields.by_name(label);
                build.value(&node_id, &key, value);
            }
        }

        for dev in &node.deviations {
            let dev_name = if dev.name.trim().is_empty() { "Not stated" } else { &dev.name };
            let dev_id = build.add(Record::new(Kind::Deviation, Some(&node_id), &clean(dev_name)));
            let mut first_scenario = None;

            for sc in &dev.scenarios {
                let sc_id = build.cause(&dev_id, &sc.cause, &sc.consequence);
                first_scenario.get_or_insert_with(|| sc_id.clone());

                for sg in &sc.safeguards {
                    if !sg.text.trim().is_empty() {
                        build.item(&sc_id, Kind::Safeguard, &sg.text);
                        if !sg.details.is_empty() {
                            let key = columns.key("sg_details", "Safeguard details");
                            build.value(&sc_id, &key, &format!("{}: {}", sg.text, sg.details.join(", ")));
                        }
                    }
                }
                for rec in &sc.recommendations {
                    if !rec.text.trim().is_empty() {
                        build.item(&sc_id, Kind::Recommendation, &rec.text);
                        if !rec.details.is_empty() {
                            let key = columns.key("rec_details", "Recommendation details");
                            build.value(&sc_id, &key, &format!("{}: {}", rec.text, rec.details.join(", ")));
                        }
                    }
                }

                // Risk ratings: match against matrix when exact, otherwise preserve as text column.
                for (value, is_sev, stage_id, fallback_label) in [
                    (&sc.severity_before, true, before_stage, "Severity before, in PHA-Pro"),
                    (&sc.likelihood_before, false, before_stage, "Likelihood before, in PHA-Pro"),
                    (&sc.severity_after, true, after_stage, "Severity, in PHA-Pro"),
                    (&sc.likelihood_after, false, after_stage, "Likelihood, in PHA-Pro"),
                ] {
                    if value.trim().is_empty() {
                        continue;
                    }
                    let levels = if is_sev { &matrix.severities } else { &matrix.likelihoods };
                    let matched = matching_level(value, levels);
                    let target_key = match (stage_id, is_sev, first_cat) {
                        (Some(st), true, Some(cat)) => Some(format!("risk.{st}.s.{cat}")),
                        (Some(st), false, _) => Some(format!("risk.{st}.l")),
                        _ => None,
                    };
                    match (target_key, matched) {
                        (Some(k), Some(lvl)) => {
                            build.get(&sc_id).values.insert(k, lvl);
                        }
                        _ => {
                            let key = columns.by_name(fallback_label);
                            build.value(&sc_id, &key, value);
                        }
                    }
                }
                if !sc.risk_before.trim().is_empty() {
                    let key = columns.key("risk_before_phapro", "Risk rank before, in PHA-Pro");
                    build.value(&sc_id, &key, &sc.risk_before);
                }
                if !sc.risk_after.trim().is_empty() {
                    let key = columns.key("risk_after_phapro", "Risk rank, in PHA-Pro");
                    build.value(&sc_id, &key, &sc.risk_after);
                }

                for (heading, value) in &sc.extra {
                    if !value.trim().is_empty() {
                        let key = columns.by_name(heading);
                        build.value(&sc_id, &key, value);
                    }
                }
            }

            if !dev.notes.is_empty() {
                let target = first_scenario.unwrap_or_else(|| build.cause(&dev_id, "", ""));
                let key = columns.key("dev_notes", "Deviation notes");
                build.value(&target, &key, &dev.notes.join("; "));
            }
        }
    }

    // LOPA sheets (if any).
    for lopa in &study.lopa_sheets {
        let mut sheet = Record::new(Kind::Lopa, None, &clean(&lopa.title));
        sheet.detail = clean(&lopa.consequence);
        if !lopa.event.trim().is_empty() {
            sheet.values.insert("lopa.event".into(), clean(&lopa.event));
        }
        if !lopa.frequency.trim().is_empty() {
            sheet.values.insert("lopa.frequency".into(), clean(&lopa.frequency));
        }
        let sheet_id = build.add(sheet);
        for (layer_name, pfd) in &lopa.layers {
            let mut layer = Record::new(Kind::Layer, Some(&sheet_id), &clean(layer_name));
            if !pfd.trim().is_empty() {
                layer.values.insert("lopa.pfd".into(), clean(pfd));
            }
            build.add(layer);
        }
        for (mod_name, chance) in &lopa.modifiers {
            let mut m = Record::new(Kind::Modifier, Some(&sheet_id), &clean(mod_name));
            if !chance.trim().is_empty() {
                m.values.insert("lopa.chance".into(), clean(chance));
            }
            build.add(m);
        }
    }

    let records = build.records;
    let mut hazop = base_hazop.clone();
    let taken: HashSet<String> = hazop.columns.iter().map(|c| c.id.clone()).collect();
    hazop.columns.extend(columns.0.into_iter().filter(|c| !taken.contains(&c.id)));
    if review_column {
        hazop.columns.push(review(&hazop.columns));
    }
    distinct_names(&mut hazop.columns);
    for field in node_fields.0 {
        if !hazop.node_fields.iter().any(|f| f.id == field.id || match_key(&f.name) == match_key(&field.name)) {
            hazop.node_fields.push(field);
        }
    }

    report.counts = crate::count(&records);
    let lopa = (report.counts.lopa > 0).then(|| {
        let check = |id: &str, name: &str| Named { id: id.into(), name: name.into() };
        LopaSetup {
            checks: vec![
                check("independent", "Independent"),
                check("auditable", "Auditable"),
                check("effective", "Effective"),
            ],
            ..base_lopa.clone()
        }
    });

    let imported = Imported { matrix: None, hazop: Some(hazop), lopa, records };
    Outcome { imported, report }
}
