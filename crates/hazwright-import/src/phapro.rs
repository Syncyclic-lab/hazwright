//! Best-effort converter for PHA-Pro files (`.phapro`, `.pha`, `.mdb`, `.accdb`, `.phax`).
//! Supports Jet 3 / Jet 4 / ACE databases, XML and `.phax` ZIP archives, SQLite databases,
//! and bounded printable-text recovery fallbacks.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::io::{Cursor, Read};
use std::path::Path;

use hazwright_core::{HazopSetup, Imported, Kind, LopaSetup, Matrix, Record, clean};
use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader as XmlReader;

use crate::Outcome;
use crate::build::{Builder, ExtraColumns, imported_lopa_checks, merge_hazop_extras};
use crate::read::{Source, Table};
use crate::report::Report;
use crate::tabular::matching_level;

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
    Structured(Box<PhaProStudy>),
    Tables { tables: Vec<Table>, document: bool },
}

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
}

#[derive(Default)]
struct RawTable {
    name: String,
    columns: Vec<String>,
    rows: Vec<Vec<String>>,
}

pub(crate) fn is_jet_header(bytes: &[u8]) -> bool {
    bytes.len() >= 19 && (bytes[4..].starts_with(b"Standard Jet DB") || bytes[4..].starts_with(b"Standard ACE DB"))
}

pub(crate) fn looks_like_phapro_xml(text: &str) -> bool {
    let end = text.char_indices().nth(4096).map_or(text.len(), |(idx, _)| idx);
    let lower = text[..end].to_ascii_lowercase();
    !lower.contains("urn:schemas-microsoft-com:office:spreadsheet")
        && !["<!doctype html", "<html", "<head", "<body", "<meta"].iter().any(|t| lower.contains(t))
        && [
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

// ---- 1. Pure-Rust Jet 3 / Jet 4 / ACE page reader ----

struct JetSpec {
    is_jet3: bool,
    page_size: usize,
    tdef_type: usize,
    tdef_cols: usize,
    tdef_idx: usize,
    tdef_base: usize,
    idx_stride: usize,
    col_stride: usize,
    row_count_off: usize,
    row_table_off: usize,
    ptr_mask: u16,
}

const JET3: JetSpec = JetSpec {
    is_jet3: true,
    page_size: 2048,
    tdef_type: 20,
    tdef_cols: 25,
    tdef_idx: 31,
    tdef_base: 43,
    idx_stride: 8,
    col_stride: 18,
    row_count_off: 8,
    row_table_off: 10,
    ptr_mask: 0x07FF,
};
const JET4: JetSpec = JetSpec {
    is_jet3: false,
    page_size: 4096,
    tdef_type: 40,
    tdef_cols: 45,
    tdef_idx: 51,
    tdef_base: 63,
    idx_stride: 12,
    col_stride: 25,
    row_count_off: 12,
    row_table_off: 14,
    ptr_mask: 0x0FFF,
};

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

struct JetTableDef {
    table_type: u8,
    columns: Vec<JetColumn>,
}

#[inline]
fn le_bytes<const N: usize>(slice: &[u8], off: usize) -> Option<[u8; N]> {
    slice.get(off..off.checked_add(N)?)?.try_into().ok()
}
#[inline]
fn u16_le(slice: &[u8], off: usize) -> Option<u16> {
    le_bytes(slice, off).map(u16::from_le_bytes)
}
#[inline]
fn u32_le(slice: &[u8], off: usize) -> Option<u32> {
    le_bytes(slice, off).map(u32::from_le_bytes)
}
#[inline]
fn page_slice(bytes: &[u8], page_size: usize, page_num: usize) -> Option<&[u8]> {
    let start = page_num.checked_mul(page_size)?;
    bytes.get(start..start.checked_add(page_size)?)
}

fn parse_jet_header(bytes: &[u8]) -> Result<(&'static JetSpec, &'static str, Option<u8>), String> {
    if bytes.len() < 24 {
        return Err("That PHA-Pro database file is truncated and too small to read.".into());
    }
    let is_ace = bytes[4..].starts_with(b"Standard ACE DB");
    if !is_ace && !bytes[4..].starts_with(b"Standard Jet DB") {
        return Err("That file does not have a valid Microsoft Jet or ACE database header.".into());
    }
    Ok(match (is_ace, bytes[20]) {
        (false, 0x00) => (&JET3, "PHA-Pro (Jet 3 database)", None),
        (false, 0x01) => (&JET4, "PHA-Pro (Jet 4 database)", None),
        (_, 0x02..=0x06) => (&JET4, "PHA-Pro (ACE database)", None),
        (_, v) => (&JET4, "PHA-Pro (Jet/ACE database)", Some(v)),
    })
}

fn collect_tdef<'a>(bytes: &'a [u8], spec: &JetSpec, start_page: usize) -> Option<Cow<'a, [u8]>> {
    let first = page_slice(bytes, spec.page_size, start_page).filter(|p| p.first() == Some(&0x02))?;
    let mut next_page = u32_le(first, 4)? as usize;
    if next_page == 0 {
        return Some(Cow::Borrowed(first));
    }
    let mut out = first.to_vec();
    let mut visited = HashSet::from([start_page]);
    while next_page != 0 && visited.len() < MAX_TDEF_CHAIN && visited.insert(next_page) {
        let Some(cont) = page_slice(bytes, spec.page_size, next_page).filter(|p| p.first() == Some(&0x02)) else {
            break;
        };
        if let Some(body) = cont.get(8..) {
            out.extend_from_slice(body);
        }
        next_page = u32_le(cont, 4).unwrap_or(0) as usize;
    }
    Some(Cow::Owned(out))
}

fn parse_tdef(tdef: &[u8], spec: &JetSpec) -> Option<JetTableDef> {
    let table_type = *tdef.get(spec.tdef_type)?;
    let (num_cols, num_real_idx) = (u16_le(tdef, spec.tdef_cols)? as usize, u32_le(tdef, spec.tdef_idx)? as usize);
    if num_cols == 0 || num_cols > MAX_JET_COLS || num_real_idx > MAX_JET_REAL_IDX {
        return None;
    }
    let mut cursor = spec.tdef_base.checked_add(num_real_idx.checked_mul(spec.idx_stride)?)?;
    let mut columns = Vec::with_capacity(num_cols);
    for _ in 0..num_cols {
        let e = tdef.get(cursor..cursor.checked_add(spec.col_stride)?)?;
        let (col_num, var_col_num, row_col_num, flags, fixed_offset, col_size) = if spec.is_jet3 {
            (e[1] as u16, u16_le(e, 2)?, u16_le(e, 4)?, e[13], u16_le(e, 14)?, u16_le(e, 16)?)
        } else {
            (u16_le(e, 5)?, u16_le(e, 7)?, u16_le(e, 9)?, e[15], u16_le(e, 21)?, u16_le(e, 23)?)
        };
        columns.push(JetColumn {
            name: String::new(),
            col_type: e[0],
            col_num,
            var_col_num,
            row_col_num,
            is_fixed: (flags & 0x01) != 0,
            fixed_offset,
            col_size,
        });
        cursor += spec.col_stride;
    }
    for (idx, col) in columns.iter_mut().enumerate() {
        let name_len = if spec.is_jet3 {
            cursor += 1;
            *tdef.get(cursor - 1)? as usize
        } else {
            cursor += 2;
            u16_le(tdef, cursor - 2)? as usize
        };
        let name_bytes = tdef.get(cursor..cursor.checked_add(name_len)?)?;
        cursor += name_len;
        let raw = if spec.is_jet3 {
            encoding_rs::WINDOWS_1252.decode(name_bytes).0.into_owned()
        } else {
            decode_utf16le(name_bytes)
        };
        let trimmed = raw.trim_matches('\0').trim();
        col.name = if trimmed.is_empty() { format!("Column_{}", idx + 1) } else { trimmed.to_owned() };
    }
    columns.sort_by_key(|c| (c.row_col_num, c.col_num));
    Some(JetTableDef { table_type, columns })
}

fn parse_data_page_rows<'a>(page: &'a [u8], spec: &JetSpec) -> Vec<&'a [u8]> {
    let Some(num_rows) = u16_le(page, spec.row_count_off).map(usize::from) else { return Vec::new() };
    let header_end = spec.row_table_off.saturating_add(num_rows.saturating_mul(2));
    if header_end > page.len() {
        return Vec::new();
    }
    let (mut rows, mut prev_end) = (Vec::with_capacity(num_rows), page.len());
    for i in 0..num_rows {
        let Some(ptr) = u16_le(page, spec.row_table_off + i * 2) else { break };
        let offset = (ptr & spec.ptr_mask) as usize;
        if offset < header_end || offset > prev_end {
            continue;
        }
        if (ptr & 0xC000) == 0
            && offset < prev_end
            && let Some(s) = page.get(offset..prev_end)
        {
            rows.push(s);
        }
        prev_end = offset;
    }
    rows
}

fn data_page_row_at<'a>(page: &'a [u8], row_idx: usize, spec: &JetSpec) -> Option<&'a [u8]> {
    let num_rows = u16_le(page, spec.row_count_off)? as usize;
    let header_end = spec.row_table_off.checked_add(num_rows.checked_mul(2)?)?;
    if row_idx >= num_rows || header_end > page.len() {
        return None;
    }
    let ptr = u16_le(page, spec.row_table_off + row_idx * 2)?;
    if (ptr & 0xC000) != 0 {
        return None;
    }
    let start = (ptr & spec.ptr_mask) as usize;
    let end = if row_idx == 0 {
        page.len()
    } else {
        (u16_le(page, spec.row_table_off + (row_idx - 1) * 2)? & spec.ptr_mask) as usize
    };
    (start >= header_end && start < end && end <= page.len()).then(|| &page[start..end])
}

fn decode_utf16le(data: &[u8]) -> String {
    char::decode_utf16(data.as_chunks::<2>().0.iter().map(|&c| u16::from_le_bytes(c)))
        .map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

fn decode_jet_text(data: &[u8], is_jet3: bool) -> String {
    if data.is_empty() {
        return String::new();
    }
    let raw: Cow<'_, str> = if is_jet3 {
        encoding_rs::WINDOWS_1252.decode(data).0
    } else if let Some(mut rest) = data.strip_prefix(&[0xFF, 0xFE]) {
        let (mut out, mut compressed) = (String::with_capacity(rest.len()), true);
        while !rest.is_empty() {
            if compressed {
                if rest[0] == 0 {
                    compressed = false;
                } else {
                    out.push(char::from(rest[0]));
                }
                rest = &rest[1..];
            } else if let [lo, hi, tail @ ..] = rest {
                if *lo == 0 && *hi == 0 {
                    compressed = true;
                } else if let Some(c) = char::from_u32(u16::from_le_bytes([*lo, *hi]) as u32) {
                    out.push(c);
                }
                rest = tail;
            } else {
                break;
            }
        }
        Cow::Owned(out)
    } else if data.len() >= 2 && data.len().is_multiple_of(2) {
        Cow::Owned(decode_utf16le(data))
    } else {
        encoding_rs::WINDOWS_1252.decode(data).0
    };
    raw.trim_matches('\0').trim().to_owned()
}

fn decode_jet_memo(data: &[u8], all_bytes: &[u8], spec: &JetSpec) -> String {
    let Some(header) = (data.len() >= 12).then(|| u32_le(data, 0)).flatten() else { return String::new() };
    let limit = ((header & 0x3FFF_FFFF) as usize).min(MAX_MEMO_BYTES);
    if (header & 0x8000_0000) != 0 {
        return data
            .get(12..12usize.saturating_add(limit).min(data.len()))
            .map(|s| decode_jet_text(s, spec.is_jet3))
            .unwrap_or_default();
    }
    let (mut cur_row, mut cur_page) = (data[4] as usize, u32::from_le_bytes([data[5], data[6], data[7], 0]) as usize);
    if (header & 0x4000_0000) != 0 {
        return page_slice(all_bytes, spec.page_size, cur_page)
            .and_then(|p| data_page_row_at(p, cur_row, spec))
            .map(|r| decode_jet_text(&r[..limit.min(r.len())], spec.is_jet3))
            .unwrap_or_default();
    }
    let (mut assembled, mut visited) = (Vec::new(), HashSet::new());
    while cur_page != 0
        && assembled.len() < limit
        && visited.len() < MAX_MEMO_CHAIN
        && visited.insert((cur_page, cur_row))
    {
        let Some(chunk) =
            page_slice(all_bytes, spec.page_size, cur_page).and_then(|p| data_page_row_at(p, cur_row, spec))
        else {
            break;
        };
        if chunk.len() < 4 {
            break;
        }
        (cur_row, cur_page) = (chunk[0] as usize, u32::from_le_bytes([chunk[1], chunk[2], chunk[3], 0]) as usize);
        let body = &chunk[4..];
        assembled.extend_from_slice(&body[..body.len().min(limit - assembled.len())]);
    }
    decode_jet_text(&assembled, spec.is_jet3)
}

fn decode_row(row: &[u8], def: &JetTableDef, all_bytes: &[u8], spec: &JetSpec) -> Option<Vec<String>> {
    let (num_cols, fixed_base) = if spec.is_jet3 { (*row.first()? as usize, 1) } else { (u16_le(row, 0)? as usize, 2) };
    if num_cols == 0 || num_cols > MAX_JET_COLS {
        return None;
    }
    let eod = row.len().checked_sub(num_cols.div_ceil(8))?;
    if eod < fixed_base {
        return None;
    }
    let null_mask = &row[eod..];
    let mut var_offsets = Vec::new();
    if spec.is_jet3 {
        if eod > fixed_base {
            let num_var = row[eod - 1] as usize;
            let table_end = eod.saturating_sub(1 + row.len().saturating_sub(1) / 256);
            if num_var <= MAX_JET_COLS && table_end > num_var {
                var_offsets.reserve(num_var + 1);
                let (jumps, mut page_add, mut jump_idx) = (&row[table_end..eod - 1], 0usize, 0usize);
                for v in 0..=num_var {
                    let pos = table_end.checked_sub(1 + v)?;
                    while jump_idx < jumps.len() && v >= jumps[jumps.len() - 1 - jump_idx] as usize {
                        page_add += 256;
                        jump_idx += 1;
                    }
                    var_offsets.push(row[pos] as usize + page_add);
                }
            }
        }
    } else if eod >= fixed_base + 2
        && let Some(num_var) = u16_le(row, eod - 2).map(usize::from)
        && num_var <= MAX_JET_COLS
        && eod - 2 >= (num_var + 1) * 2
    {
        var_offsets.extend((0..=num_var).filter_map(|v| u16_le(row, eod - 2 - (v + 1) * 2).map(usize::from)));
    }

    let mut out = Vec::with_capacity(def.columns.len());
    for col in &def.columns {
        let c = col.col_num as usize;
        let bit_set = c / 8 < null_mask.len() && (null_mask[c / 8] & (1 << (c % 8))) != 0;
        if col.col_type == 0x01 {
            out.push(if bit_set { "true".into() } else { "false".into() });
            continue;
        }
        if !bit_set {
            out.push(String::new());
            continue;
        }
        let field_bytes = if col.is_fixed {
            let start = fixed_base.checked_add(col.fixed_offset as usize)?;
            row.get(start..start.checked_add(col.col_size as usize)?)
        } else {
            let (start, end) =
                (*var_offsets.get(col.var_col_num as usize)?, *var_offsets.get(col.var_col_num as usize + 1)?);
            (start <= end && end <= eod).then(|| &row[start..end])
        };
        let Some(s) = field_bytes else {
            out.push(String::new());
            continue;
        };
        out.push(match col.col_type {
            0x02 => s.first().map(u8::to_string).unwrap_or_default(),
            0x03 => le_bytes(s, 0).map(|b| i16::from_le_bytes(b).to_string()).unwrap_or_default(),
            0x04 => le_bytes(s, 0).map(|b| i32::from_le_bytes(b).to_string()).unwrap_or_default(),
            0x05 => le_bytes(s, 0)
                .map(i64::from_le_bytes)
                .map(|n| format!("{}.{:04}", n / 10_000, (n % 10_000).abs()))
                .unwrap_or_default(),
            0x06 => le_bytes(s, 0)
                .map(f32::from_le_bytes)
                .filter(|n| n.is_finite())
                .map(|n| n.to_string())
                .unwrap_or_default(),
            0x07 | 0x08 => le_bytes(s, 0)
                .map(f64::from_le_bytes)
                .filter(|n| n.is_finite())
                .map(|n| n.to_string())
                .unwrap_or_default(),
            0x0A => decode_jet_text(s, spec.is_jet3),
            0x0C => decode_jet_memo(s, all_bytes, spec),
            0x0F if s.len() == 16 => s.iter().fold(String::with_capacity(32), |mut h, b| {
                _ = write!(h, "{b:02x}");
                h
            }),
            _ => String::new(),
        });
    }
    Some(out)
}

pub(crate) fn read_jet(bytes: &[u8], stem: &str, allow_text_recovery: bool) -> Result<Source, String> {
    let (spec, format, unknown_ver) = parse_jet_header(bytes)?;
    if bytes.len() < spec.page_size {
        return Err(
            "That PHA-Pro database file is truncated (smaller than a single database page) and cannot be read.".into(),
        );
    }
    let (mut warnings, mut notes) = (Vec::new(), Vec::new());
    if let Some(v) = unknown_ver {
        warnings.push(format!(
            "This file uses an uncommon Jet/ACE format version (0x{v:02x}). Forced conversion was attempted; \
             check every imported row carefully against the original."
        ));
    }

    let num_pages = (bytes.len() / spec.page_size).min(MAX_JET_PAGES);
    let (mut tdefs, mut data_pages): (BTreeMap<usize, JetTableDef>, HashMap<usize, Vec<usize>>) =
        (BTreeMap::new(), HashMap::new());
    for p in 1..num_pages {
        let Some(page) = page_slice(bytes, spec.page_size, p) else { break };
        match page.first().copied() {
            Some(0x02) if tdefs.len() < MAX_JET_TABLES => {
                if let Some(def) = collect_tdef(bytes, spec, p).and_then(|b| parse_tdef(&b, spec)) {
                    tdefs.insert(p, def);
                }
            }
            Some(0x01) => {
                if let Some(owner) = u32_le(page, 4) {
                    data_pages.entry(owner as usize).or_default().push(p);
                }
            }
            _ => {}
        }
    }

    let mut catalog: HashMap<usize, (String, i32)> = HashMap::new();
    if let Some(msys) = tdefs.get(&2) {
        let col = |n: &str| msys.columns.iter().position(|c| c.name.eq_ignore_ascii_case(n));
        if let (Some(id_i), Some(name_i), type_i) = (col("Id"), col("Name"), col("Type")) {
            for &dp in data_pages.get(&2).map_or(&[][..], Vec::as_slice) {
                let Some(page) = page_slice(bytes, spec.page_size, dp) else { continue };
                for row_bytes in parse_data_page_rows(page, spec) {
                    if let Some(vals) = decode_row(row_bytes, msys, bytes, spec)
                        && let Ok(id) = vals.get(id_i).map_or("", String::as_str).parse::<i64>()
                        && id > 0
                        && let Some(name) = vals.get(name_i).filter(|n| !n.is_empty())
                    {
                        let obj_type = type_i.and_then(|ti| vals.get(ti)?.parse().ok()).unwrap_or(1);
                        catalog.insert(id as usize, (name.clone(), obj_type));
                    }
                }
            }
        }
    }

    let mut raw_tables = Vec::new();
    for (&page_num, def) in &tdefs {
        if page_num == 2 || def.table_type == 0x53 {
            continue;
        }
        let name = match catalog.get(&page_num) {
            Some((n, obj_type)) if n.starts_with("MSys") || n.starts_with("~TMP") || *obj_type != 1 => continue,
            Some((n, _)) => n.clone(),
            None => format!("Table_{page_num}"),
        };
        let mut rows = Vec::new();
        for &dp in data_pages.get(&page_num).map_or(&[][..], Vec::as_slice) {
            let Some(page) = page_slice(bytes, spec.page_size, dp) else { continue };
            for row_bytes in parse_data_page_rows(page, spec) {
                if rows.len() >= MAX_JET_ROWS_PER_TABLE {
                    warnings.push(format!(
                        "Table “{name}” exceeded {MAX_JET_ROWS_PER_TABLE} rows and was truncated for safety."
                    ));
                    break;
                }
                if let Some(decoded) = decode_row(row_bytes, def, bytes, spec)
                    && decoded.iter().any(|c| !c.trim().is_empty())
                {
                    rows.push(decoded);
                }
            }
        }
        notes.push(format!("Jet table “{name}” (page {page_num}): {} columns, {} rows", def.columns.len(), rows.len()));
        raw_tables.push(RawTable { name, columns: def.columns.iter().map(|c| c.name.clone()).collect(), rows });
    }

    if raw_tables.iter().any(|t| !t.rows.is_empty()) {
        warnings.push(
            "This PHA-Pro database was converted directly by Hazwright. Review all imported nodes, deviations, \
             causes, consequences, safeguards, and recommendations against the original file."
                .into(),
        );
        return Ok(build_from_raw_tables(raw_tables, format, stem, warnings, notes));
    }

    if !allow_text_recovery {
        return Err("Structured Jet/ACE tables could not be read from this PHA-Pro file. Loose text recovery is \
             opt-in and disabled by default so causes are not fabricated from raw bytes; enable text recovery \
             explicitly to inspect raw strings, or export worksheets to Excel/CSV from PHA-Pro."
            .into());
    }

    let recovered = recover_jet_text_fallback(bytes, spec.page_size, num_pages, stem);
    if !recovered.nodes.is_empty() {
        warnings.push(
            "Could not parse structured Jet tables from this PHA-Pro file; Hazwright ran forced text recovery \
             grouped by data page. Every recovered string is included below and in the import report—review \
             carefully against the original file."
                .into(),
        );
        let left_out = recovered
            .nodes
            .iter()
            .flat_map(|n| {
                n.deviations.iter().flat_map(move |d| {
                    d.scenarios.iter().map(move |s| (format!("Recovered text ({})", n.name), s.cause.clone()))
                })
            })
            .collect();
        return Ok(Source::PhaPro(Box::new(PhaProData {
            format,
            payload: PhaProPayload::Structured(Box::new(recovered)),
            warnings,
            notes,
            left_out,
        })));
    }
    Err("This PHA-Pro database contained no readable tables or text (it may be empty, encrypted, or damaged). \
         If it is password-protected, remove the password or export worksheets to Excel/CSV."
        .into())
}

fn recover_jet_text_fallback(bytes: &[u8], page_size: usize, num_pages: usize, stem: &str) -> PhaProStudy {
    let (mut grouped, mut seen): (BTreeMap<String, Vec<String>>, HashSet<String>) = (BTreeMap::new(), HashSet::new());
    for p in 1..num_pages.min(4096) {
        let Some(page) = page_slice(bytes, page_size, p) else { break };
        let group = if page.first() == Some(&0x01) {
            format!("{stem} — Table page {}", u32_le(page, 4).unwrap_or(0))
        } else {
            format!("{stem} — Page {p}")
        };
        for s in extract_printable_strings(page) {
            if seen.insert(s.clone()) {
                grouped.entry(group.clone()).or_default().push(s);
            }
        }
    }
    PhaProStudy {
        nodes: grouped
            .into_iter()
            .filter(|(_, strings)| !strings.is_empty())
            .map(|(name, strings)| PhaNode {
                name,
                deviations: vec![PhaDeviation {
                    name: "Recovered text (review required)".into(),
                    scenarios: strings
                        .into_iter()
                        .take(500)
                        .map(|cause| PhaScenario { cause, ..Default::default() })
                        .collect(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .collect(),
        lopa_sheets: Vec::new(),
    }
}

fn extract_printable_strings(page: &[u8]) -> Vec<String> {
    let printable = |b: u8| (0x20..=0x7E).contains(&b);
    let keep = |s: &str, min: usize| {
        s.len() >= min
            && s.bytes().any(|b| b.is_ascii_alphabetic())
            && !["MSys", "Standard Jet", "Standard ACE"].iter().any(|p| s.starts_with(p))
    };
    let (mut found, mut i, mut j) = (Vec::new(), 0, 0);
    while i + 1 < page.len() {
        if printable(page[i]) && page[i + 1] == 0 {
            let mut s = String::new();
            while i + 1 < page.len() && printable(page[i]) && page[i + 1] == 0 {
                s.push(char::from(page[i]));
                i += 2;
            }
            let t = clean(&s);
            if keep(&t, 4) {
                found.push(t);
            }
        } else {
            i += 1;
        }
    }
    while j < page.len() {
        if printable(page[j]) {
            let start = j;
            while j < page.len() && printable(page[j]) {
                j += 1;
            }
            if j - start >= 6
                && let Ok(raw) = std::str::from_utf8(&page[start..j])
            {
                let t = clean(raw);
                if keep(&t, 6) {
                    found.push(t);
                }
            }
        } else {
            j += 1;
        }
    }
    found
}

// ---- 2. SQLite-backed .phapro / .pha reader ----

pub(crate) fn read_sqlite(path: &Path, stem: &str) -> Result<Source, String> {
    const ALREADY_HAZW: &str = "That is already a Hazwright study. Open it, then use Save a copy to start the update.";
    const DAMAGED: &str = "That SQLite database file is damaged or could not be read.";
    if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("hazw")) {
        return Err(ALREADY_HAZW.into());
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(path, flags).map_err(|_| DAMAGED.to_owned())?;
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map_err(|_| DAMAGED.to_owned())?;
    let table_names: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| DAMAGED.to_owned())?
        .filter_map(Result::ok)
        .take(MAX_SQLITE_TABLES)
        .collect();
    if ["info", "record", "history"].iter().all(|t| table_names.iter().any(|n| n.eq_ignore_ascii_case(t))) {
        return Err(ALREADY_HAZW.into());
    }
    if table_names.is_empty() {
        return Err("That SQLite database contains no tables to import.".into());
    }

    let (mut raw_tables, mut warnings, mut notes, mut total_cells) = (Vec::new(), Vec::new(), Vec::new(), 0usize);
    for table_name in table_names {
        let escaped = table_name.replace('"', "\"\"");
        let Ok(mut col_stmt) = conn.prepare(&format!("PRAGMA table_info(\"{escaped}\")")) else { continue };
        let columns: Vec<String> = col_stmt
            .query_map([], |r| r.get::<_, String>(1))
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .collect();
        if columns.is_empty() {
            continue;
        }
        let Ok(mut row_stmt) =
            conn.prepare(&format!("SELECT * FROM \"{escaped}\" LIMIT {}", MAX_SQLITE_ROWS_PER_TABLE + 1))
        else {
            continue;
        };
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
            use rusqlite::types::ValueRef::*;
            let vals: Vec<String> = (0..columns.len())
                .map(|i| match row.get_ref(i) {
                    Ok(Integer(n)) => n.to_string(),
                    Ok(Real(n)) if n.is_finite() => n.to_string(),
                    Ok(Text(b)) => String::from_utf8_lossy(b).trim().to_owned(),
                    Ok(Blob(b)) => std::str::from_utf8(b)
                        .map_or_else(|_| format!("<binary {} bytes>", b.len()), |s| s.trim().to_owned()),
                    _ => String::new(),
                })
                .collect();
            if vals.iter().any(|v| !v.is_empty()) {
                rows.push(vals);
            }
        }
        notes.push(format!("SQLite table “{table_name}”: {} columns, {} rows", columns.len(), rows.len()));
        raw_tables.push(RawTable { name: table_name, columns, rows });
    }

    if !raw_tables.iter().any(|t| !t.rows.is_empty()) {
        return Err("That SQLite database has no readable data rows to import.".into());
    }
    warnings.push("This SQLite-backed PHA-Pro file was converted directly by Hazwright. Review all imported records against the original.".into());
    Ok(build_from_raw_tables(raw_tables, "PHA-Pro (SQLite database)", stem, warnings, notes))
}

// ---- 3. XML & ZIP-wrapped PHA-Pro (.phapro / .phax / .xml) reader ----

#[derive(Default)]
struct XmlNode {
    name: String,
    attrs: Vec<(String, String)>,
    text: String,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn field(&self, candidates: &[&str]) -> String {
        candidates
            .iter()
            .find_map(|w| {
                self.attrs
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(w))
                    .map(|(_, v)| v.trim())
                    .filter(|v| !v.is_empty())
            })
            .or_else(|| {
                candidates.iter().find_map(|w| {
                    self.children
                        .iter()
                        .find(|c| c.name.eq_ignore_ascii_case(w))
                        .map(|c| c.text.trim())
                        .filter(|v| !v.is_empty())
                })
            })
            .unwrap_or_default()
            .to_owned()
    }

    fn summary(&self) -> String {
        let mut parts: Vec<String> = self
            .attrs
            .iter()
            .filter(|(_, v)| !v.trim().is_empty())
            .map(|(k, v)| format!("{k}: {}", v.trim()))
            .collect();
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
    let (mut reader, mut stack, mut root, mut elements) =
        (XmlReader::from_str(xml), Vec::<XmlNode>::new(), None, 0usize);
    let make_node = |tag: &BytesStart| XmlNode {
        name: tag.local_name().as_ref().to_owned(),
        attrs: tag
            .attributes()
            .flatten()
            .filter_map(|a| {
                Some((a.key.local_name().as_ref().to_owned(), quick_xml::escape::unescape(&a.value).ok()?.into_owned()))
            })
            .collect(),
        ..Default::default()
    };
    loop {
        match reader.read_event().map_err(|e| format!("The PHA-Pro XML file is damaged: {e}"))? {
            Event::Start(tag) => {
                elements += 1;
                if elements > MAX_XML_ELEMENTS || stack.len() >= MAX_XML_DEPTH {
                    return Err("The PHA-Pro XML file is too large or deeply nested to import safely.".into());
                }
                stack.push(make_node(&tag));
            }
            Event::Empty(tag) => {
                elements += 1;
                if elements > MAX_XML_ELEMENTS {
                    return Err("The PHA-Pro XML file has too many elements to import safely.".into());
                }
                let node = make_node(&tag);
                match stack.last_mut() {
                    Some(p) => p.children.push(node),
                    None => root = Some(node),
                }
            }
            Event::Text(w) => {
                if let Some(cur) = stack.last_mut() {
                    cur.text.push_str(&w);
                }
            }
            Event::CData(w) => {
                if let Some(cur) = stack.last_mut() {
                    cur.text.push_str(&w);
                }
            }
            Event::GeneralRef(entity) => {
                if let Some(cur) = stack.last_mut() {
                    if let Ok(Some(c)) = entity.resolve_char_ref() {
                        cur.text.push(c);
                    } else if let Some(w) = quick_xml::escape::resolve_predefined_entity(&entity) {
                        cur.text.push_str(w);
                    }
                }
            }
            Event::End(_) => {
                if let Some(done) = stack.pop() {
                    match stack.last_mut() {
                        Some(p) => p.children.push(done),
                        None => root = Some(done),
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    root.ok_or_else(|| "The PHA-Pro XML file has no root element.".to_owned())
}

pub(crate) fn read_xml(text: &str, stem: &str) -> Result<Source, String> {
    Ok(Source::PhaPro(Box::new(convert_xml_tree(&parse_xml_tree(text)?, "PHA-Pro XML", stem)?)))
}

pub(crate) fn read_zip(bytes: Vec<u8>, stem: &str, allow_text_recovery: bool) -> Result<Source, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "That archive is damaged and cannot be read.".to_owned())?;
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "That archive contains too many files ({}, limit {MAX_ZIP_ENTRIES}) to import safely.",
            archive.len()
        ));
    }
    let mut names: Vec<String> = archive.file_names().flatten().map(Cow::into_owned).collect();
    names.sort();

    let (mut total_unpacked, mut xml_docs, mut skipped) = (0u64, Vec::new(), Vec::new());
    for name in names {
        if name.ends_with('/') {
            continue;
        }
        let Ok(entry) = archive.by_name(&name) else { continue };
        let mut buf = Vec::new();
        entry
            .take(MAX_ZIP_UNPACKED_BYTES.saturating_sub(total_unpacked) + 1)
            .read_to_end(&mut buf)
            .map_err(|_| "That archive is damaged and could not be unpacked.".to_owned())?;
        total_unpacked = total_unpacked.saturating_add(buf.len() as u64);
        if total_unpacked > MAX_ZIP_UNPACKED_BYTES {
            return Err("That archive unpacks to more than 50 MB, which is too large to import safely.".into());
        }
        if is_jet_header(&buf) {
            let mut source = read_jet(&buf, stem, allow_text_recovery)?;
            if let Source::PhaPro(ref mut data) = source {
                data.format = "PHA-Pro archive (embedded Jet database)";
                data.notes.push(format!("Unpacked Jet database entry: {name}"));
            }
            return Ok(source);
        }
        let lower = name.to_ascii_lowercase();
        if [".xml", ".phax", ".pha"].iter().any(|ext| lower.ends_with(ext)) {
            let decoded = String::from_utf8_lossy(&buf).into_owned();
            if looks_like_phapro_xml(decoded.trim_start()) {
                xml_docs.push((name, decoded));
                continue;
            }
        }
        skipped.push(name);
    }
    if xml_docs.is_empty() {
        return Err("That file is a zip archive, not a workbook, document, or PHA-Pro archive.".into());
    }

    let (mut combined, mut warnings, mut notes, mut left_out, mut flat_tables) =
        (PhaProStudy::default(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (entry_name, xml_text) in xml_docs {
        let part = convert_xml_tree(&parse_xml_tree(&xml_text)?, "PHA-Pro archive (XML)", stem)?;
        notes.push(format!("Read archive entry: {entry_name}"));
        warnings.extend(part.warnings);
        notes.extend(part.notes);
        left_out.extend(part.left_out);
        match part.payload {
            PhaProPayload::Structured(s) => {
                combined.nodes.extend(s.nodes);
                combined.lopa_sheets.extend(s.lopa_sheets);
            }
            PhaProPayload::Tables { tables, .. } => flat_tables.extend(tables),
        }
    }
    left_out.extend(skipped.into_iter().map(|s| ("Archive entries not imported".into(), s)));

    let payload = if !combined.nodes.is_empty() || !combined.lopa_sheets.is_empty() {
        PhaProPayload::Structured(Box::new(combined))
    } else if !flat_tables.is_empty() {
        PhaProPayload::Tables { tables: flat_tables, document: false }
    } else {
        return Err("The PHA-Pro archive contained XML, but no PHA nodes, deviations, or causes were found.".into());
    };
    Ok(Source::PhaPro(Box::new(PhaProData { format: "PHA-Pro archive", payload, warnings, notes, left_out })))
}

fn convert_xml_tree(root: &XmlNode, format: &'static str, stem: &str) -> Result<PhaProData, String> {
    let (mut warnings, mut notes, mut left_out) = (Vec::new(), Vec::new(), Vec::new());
    if root.name.eq_ignore_ascii_case("dataroot") || root.name.eq_ignore_ascii_case("tables") {
        let raw_tables = xml_to_raw_tables(root);
        if !raw_tables.is_empty()
            && let Source::PhaPro(data) = build_from_raw_tables(raw_tables, format, stem, warnings, notes)
        {
            return Ok(*data);
        }
        return Err("The XML file contained no readable table rows.".into());
    }

    let (mut sg_lib, mut rec_lib) = (HashMap::new(), HashMap::new());
    collect_xml_libraries(root, &mut sg_lib, &mut rec_lib);
    let (mut study, mut flat_headers, mut flat_rows) = (PhaProStudy::default(), Vec::new(), Vec::new());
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
            payload: PhaProPayload::Tables { tables: vec![Table { name: stem.to_owned(), rows }], document: false },
            warnings,
            notes,
            left_out,
        });
    }
    Err("The XML file did not contain recognizable PHA-Pro nodes, deviations, causes, or worksheet rows.".into())
}

fn xml_row_cells(el: &XmlNode, headers: &mut Vec<String>) -> Option<Vec<String>> {
    let mut map = HashMap::new();
    for (k, v) in el
        .attrs
        .iter()
        .map(|(k, v)| (k, v.as_str()))
        .chain(el.children.iter().filter(|c| c.children.is_empty()).map(|c| (&c.name, c.text.trim())))
    {
        map.insert(k.clone(), v.to_owned());
        if !headers.contains(k) {
            headers.push(k.clone());
        }
    }
    (!map.is_empty()).then(|| headers.iter().map(|h| map.remove(h).unwrap_or_default()).collect())
}

fn xml_to_raw_tables(root: &XmlNode) -> Vec<RawTable> {
    let mut by_name: BTreeMap<String, (Vec<String>, Vec<Vec<String>>)> = BTreeMap::new();
    for row_el in &root.children {
        let entry = by_name.entry(row_el.name.clone()).or_default();
        if let Some(row) = xml_row_cells(row_el, &mut entry.0) {
            entry.1.push(row);
        }
    }
    by_name
        .into_iter()
        .map(|(name, (columns, mut rows))| {
            rows.iter_mut().for_each(|r| r.resize(columns.len(), String::new()));
            RawTable { name, columns, rows }
        })
        .collect()
}

fn collect_xml_libraries(el: &XmlNode, sg_lib: &mut HashMap<String, PhaItem>, rec_lib: &mut HashMap<String, PhaItem>) {
    match el.name.to_ascii_lowercase().as_str() {
        "safeguards" | "safeguardlibrary" | "existing_safeguards" => {
            for c in &el.children {
                let id = c.field(&["ID", "SafeguardID", "id", "key"]);
                if !id.is_empty() {
                    sg_lib.insert(id, xml_to_item(c, true));
                }
            }
        }
        "recommendations" | "recommendationlibrary" | "actions" => {
            for c in &el.children {
                let id = c.field(&["ID", "RecommendationID", "RecID", "id", "key"]);
                if !id.is_empty() {
                    rec_lib.insert(id, xml_to_item(c, false));
                }
            }
        }
        _ => {
            for c in &el.children {
                if !matches!(
                    c.name.to_ascii_lowercase().as_str(),
                    "node" | "nodes" | "deviation" | "cause" | "consequence"
                ) {
                    collect_xml_libraries(c, sg_lib, rec_lib);
                }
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
    match el.name.to_ascii_lowercase().as_str() {
        "node" | "studynode" | "processnode" => study.nodes.push(parse_xml_node(el, sg_lib, rec_lib)),
        "deviation" | "nodedeviation" => {
            if study.nodes.is_empty() {
                study.nodes.push(PhaNode { name: stem.to_owned(), ..Default::default() });
            }
            study.nodes.last_mut().unwrap().deviations.push(parse_xml_deviation(el, sg_lib, rec_lib));
        }
        "cause" | "scenario" => {
            if study.nodes.is_empty() {
                study.nodes.push(PhaNode { name: stem.to_owned(), ..Default::default() });
            }
            let node = study.nodes.last_mut().unwrap();
            if node.deviations.is_empty() {
                node.deviations.push(PhaDeviation { name: "Not stated".into(), ..Default::default() });
            }
            node.deviations.last_mut().unwrap().scenarios.extend(parse_xml_cause(el, sg_lib, rec_lib));
        }
        "worksheet" | "hazopworksheet" | "phaworksheet" => {
            if el.children.iter().any(|c| {
                matches!(
                    c.name.to_ascii_lowercase().as_str(),
                    "node" | "nodes" | "deviation" | "deviations" | "cause" | "causes"
                )
            }) {
                for child in &el.children {
                    walk_xml_study(child, sg_lib, rec_lib, study, flat_headers, flat_rows, left_out, stem);
                }
            } else {
                for row_el in &el.children {
                    if matches!(row_el.name.to_ascii_lowercase().as_str(), "row" | "entry" | "item" | "record")
                        && let Some(row) = xml_row_cells(row_el, flat_headers)
                    {
                        flat_rows.push(row);
                    }
                }
            }
        }
        "safeguards" | "safeguardlibrary" | "recommendations" | "recommendationlibrary" => {}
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

fn leaf_or_field(el: &XmlNode, keys: &[&str]) -> String {
    let v = el.field(keys);
    if v.is_empty() && el.children.is_empty() { el.text.trim().to_owned() } else { v }
}

fn parse_xml_node(el: &XmlNode, sg_lib: &HashMap<String, PhaItem>, rec_lib: &HashMap<String, PhaItem>) -> PhaNode {
    let name = leaf_or_field(el, &["Name", "Description", "NodeName", "NodeDescription", "Title", "Number"]);
    let intent = el.field(&["Intent", "Intention", "DesignIntent", "Design_Intent"]);
    let fields = [
        ("Boundary", &["Boundary", "Boundaries"][..]),
        ("Design conditions", &["DesignConditions", "Design_Conditions"]),
        ("Operating conditions", &["OperatingConditions", "Operating_Conditions"]),
        ("Drawings", &["Drawings", "Drawing", "PID", "P_ID"]),
        ("Node comments", &["Comments", "Notes", "NodeComments"]),
    ]
    .into_iter()
    .filter_map(|(label, keys)| {
        let v = el.field(keys);
        (!v.is_empty()).then(|| (label.to_owned(), v))
    })
    .collect();

    let (mut deviations, mut direct_causes) = (Vec::new(), Vec::new());
    for child in &el.children {
        match child.name.to_ascii_lowercase().as_str() {
            "deviation" | "nodedeviation" => deviations.push(parse_xml_deviation(child, sg_lib, rec_lib)),
            "deviations" => child
                .children
                .iter()
                .filter(|g| matches!(g.name.to_ascii_lowercase().as_str(), "deviation" | "nodedeviation"))
                .for_each(|g| deviations.push(parse_xml_deviation(g, sg_lib, rec_lib))),
            "cause" | "scenario" => direct_causes.extend(parse_xml_cause(child, sg_lib, rec_lib)),
            _ => {}
        }
    }
    if !direct_causes.is_empty() {
        deviations.push(PhaDeviation { name: "Not stated".into(), scenarios: direct_causes, ..Default::default() });
    }
    PhaNode { name, intent, fields, deviations }
}

fn parse_xml_deviation(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
) -> PhaDeviation {
    let mut name = el.field(&["Name", "Deviation", "Description", "Title"]);
    let (gw, param) =
        (el.field(&["GuideWord", "Guide_Word", "Guideword"]), el.field(&["Parameter", "ProcessParameter"]));
    if name.is_empty() && (!gw.is_empty() || !param.is_empty()) {
        name = format!("{gw} {param}").trim().to_owned();
    } else if name.is_empty() && el.children.is_empty() {
        name = el.text.trim().to_owned();
    }
    let comment = el.field(&["Comments", "Notes", "DesignIntent"]);
    let notes = if comment.is_empty() { Vec::new() } else { vec![comment] };
    let mut scenarios = Vec::new();
    for child in &el.children {
        match child.name.to_ascii_lowercase().as_str() {
            "cause" | "scenario" | "initiatingevent" => scenarios.extend(parse_xml_cause(child, sg_lib, rec_lib)),
            "causes" | "scenarios" => {
                child.children.iter().for_each(|g| scenarios.extend(parse_xml_cause(g, sg_lib, rec_lib)))
            }
            "consequence" => scenarios.push(parse_xml_consequence("", child, sg_lib, rec_lib)),
            _ => {}
        }
    }
    PhaDeviation { name, notes, scenarios }
}

fn collect_xml_items<'a>(
    children: &'a [XmlNode],
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
) -> (Vec<&'a XmlNode>, Vec<PhaItem>, Vec<PhaItem>) {
    let (mut cons, mut sgs, mut recs) = (Vec::new(), Vec::new(), Vec::new());
    for child in children {
        match child.name.to_ascii_lowercase().as_str() {
            "consequence" | "effect" => cons.push(child),
            "consequences" | "effects" => cons.extend(child.children.iter()),
            "safeguard" | "control" | "ipl" => push_xml_item(child, true, sg_lib, &mut sgs),
            "safeguards" | "controls" | "ipls" => {
                child.children.iter().for_each(|g| push_xml_item(g, true, sg_lib, &mut sgs))
            }
            "recommendation" | "action" | "actionitem" => push_xml_item(child, false, rec_lib, &mut recs),
            "recommendations" | "actions" | "actionitems" => {
                child.children.iter().for_each(|g| push_xml_item(g, false, rec_lib, &mut recs))
            }
            _ => {}
        }
    }
    (cons, sgs, recs)
}

fn xml_scenario_with_risks(el: &XmlNode, cause: String, consequence: String) -> PhaScenario {
    PhaScenario {
        cause,
        consequence,
        severity_before: el.field(&["InitialSeverity", "SeverityBefore", "UnmitigatedSeverity", "S_Before"]),
        likelihood_before: el.field(&["InitialLikelihood", "LikelihoodBefore", "UnmitigatedLikelihood", "L_Before"]),
        risk_before: el.field(&["InitialRisk", "RiskBefore", "UnmitigatedRisk", "RR_Before"]),
        severity_after: el.field(&["Severity", "ResidualSeverity", "MitigatedSeverity", "S"]),
        likelihood_after: el.field(&["Likelihood", "ResidualLikelihood", "MitigatedLikelihood", "L"]),
        risk_after: el.field(&["Risk", "RiskRank", "ResidualRisk", "MitigatedRisk", "RR"]),
        ..Default::default()
    }
}

fn parse_xml_cause(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
) -> Vec<PhaScenario> {
    let cause_text = leaf_or_field(el, &["Description", "Cause", "Name", "Text", "Title"]);
    let freq = el.field(&["Frequency", "Freq", "InitiatingFrequency"]);
    let (consequence_els, cause_sgs, cause_recs) = collect_xml_items(&el.children, sg_lib, rec_lib);
    if consequence_els.is_empty() {
        let mut sc = xml_scenario_with_risks(el, cause_text, el.field(&["Consequence", "Effect"]));
        (sc.safeguards, sc.recommendations) = (cause_sgs, cause_recs);
        if !freq.is_empty() {
            sc.extra.push(("Cause frequency".into(), freq));
        }
        return vec![sc];
    }
    consequence_els
        .into_iter()
        .map(|cons_el| {
            let mut sc = parse_xml_consequence(&cause_text, cons_el, sg_lib, rec_lib);
            sc.safeguards.extend(cause_sgs.iter().cloned());
            sc.recommendations.extend(cause_recs.iter().cloned());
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
    let cons_text = leaf_or_field(el, &["Description", "Consequence", "Name", "Text", "Title"]);
    let (_, safeguards, recommendations) = collect_xml_items(&el.children, sg_lib, rec_lib);
    let mut sc = xml_scenario_with_risks(el, cause_text.to_owned(), cons_text);
    (sc.safeguards, sc.recommendations) = (safeguards, recommendations);
    for (label, keys) in
        [("Consequence category", &["Category", "ConsequenceType", "Type"][..]), ("Comments", &["Comments", "Notes"])]
    {
        let v = el.field(keys);
        if !v.is_empty() {
            sc.extra.push((label.into(), v));
        }
    }
    sc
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
    let keys: &[&str] = if is_sg {
        &["Description", "Safeguard", "Name", "Text", "Title"]
    } else {
        &["Description", "Recommendation", "Action", "Name", "Text", "Title"]
    };
    let mut text = el.field(keys);
    if text.is_empty() && !el.text.trim().is_empty() {
        text = el.text.trim().to_owned();
    }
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
    let details = pairs
        .iter()
        .filter_map(|(label, k)| {
            let v = el.field(k);
            (!v.is_empty() && !v.eq_ignore_ascii_case("false")).then(|| format!("{label}: {v}"))
        })
        .collect();
    PhaItem { text, details }
}

// ---- 4. Relational & flat PHA-Pro table mapper (Jet, SQLite, XML) ----

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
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
    let s: String =
        name.bytes().filter(u8::is_ascii_alphanumeric).map(|b| char::from(b.to_ascii_lowercase())).collect();
    for prefix in ["tbl", "pha", "hazop", "pro"] {
        if let Some(rest) = s.strip_prefix(prefix)
            && !rest.is_empty()
        {
            return rest.to_owned();
        }
    }
    s
}

fn classify_table(table: &RawTable) -> TableRole {
    match normalize_name(&table.name).as_str() {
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
        "causesafeguards"
        | "consequencesafeguards"
        | "causerecommendations"
        | "consequencerecommendations"
        | "causeconsequences"
        | "scenariosafeguards"
        | "scenariorecommendations" => TableRole::JoinTable,
        "riskmatrix" | "severities" | "severity" | "likelihoods" | "likelihood" | "riskranks" | "riskrankings" => {
            TableRole::RiskLookup
        }
        "worksheet" | "worksheets" | "study" => TableRole::Worksheet,
        _ => TableRole::Other,
    }
}

struct ColLookup(Vec<String>);
impl ColLookup {
    fn new(columns: &[String]) -> Self {
        Self(columns.iter().map(|c| normalize_name(c)).collect())
    }
    fn find(&self, candidates: &[&str]) -> Option<usize> {
        candidates.iter().find_map(|w| self.0.iter().position(|c| c == w))
    }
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
        by_role.entry(classify_table(&table)).or_default().push(table);
    }

    if by_role.contains_key(&TableRole::Causes)
        || by_role.contains_key(&TableRole::Consequences)
        || (by_role.contains_key(&TableRole::Nodes) && by_role.contains_key(&TableRole::Deviations))
    {
        let (study, left_out) = assemble_relational_study(&by_role, stem, &mut warnings);
        return Source::PhaPro(Box::new(PhaProData {
            format,
            payload: PhaProPayload::Structured(Box::new(study)),
            warnings,
            notes,
            left_out,
        }));
    }

    let mut candidate_tables = Vec::new();
    for role in [TableRole::Worksheet, TableRole::Other, TableRole::Nodes, TableRole::Deviations] {
        for rt in by_role.get(&role).into_iter().flatten().filter(|rt| !rt.rows.is_empty()) {
            let mut rows = Vec::with_capacity(rt.rows.len() + 1);
            rows.push(rt.columns.clone());
            rows.extend(rt.rows.iter().cloned());
            candidate_tables.push(Table { name: rt.name.clone(), rows });
        }
    }
    if crate::tabular::plan(&candidate_tables, false).iter().any(|p| p.include) {
        let mut left_out = Vec::new();
        for role in [TableRole::RiskLookup, TableRole::Safeguards, TableRole::Recommendations, TableRole::Lopa] {
            by_role.get(&role).into_iter().flatten().for_each(|rt| record_table_left_out(rt, &mut left_out));
        }
        return Source::PhaPro(Box::new(PhaProData {
            format,
            payload: PhaProPayload::Tables { tables: candidate_tables, document: false },
            warnings,
            notes,
            left_out,
        }));
    }

    warnings.push("The database schema did not match standard PHA-Pro table names. Every table row has been preserved as a reviewable entry and listed in the import report.".into());
    let (mut study, mut left_out) = (PhaProStudy::default(), Vec::new());
    for rt in by_role.values().flatten().filter(|rt| !rt.rows.is_empty()) {
        record_table_left_out(rt, &mut left_out);
        let scenarios: Vec<PhaScenario> = rt
            .rows
            .iter()
            .filter_map(|row| {
                let pairs: Vec<(String, String)> = rt
                    .columns
                    .iter()
                    .zip(row)
                    .filter(|(_, v)| !v.trim().is_empty())
                    .map(|(k, v)| (k.clone(), v.trim().to_owned()))
                    .collect();
                (!pairs.is_empty()).then(|| PhaScenario {
                    cause: pairs[0].1.clone(),
                    consequence: pairs.get(1).map(|(_, v)| v.clone()).unwrap_or_default(),
                    extra: if pairs.len() > 2 { pairs[2..].to_vec() } else { Vec::new() },
                    ..Default::default()
                })
            })
            .collect();
        if !scenarios.is_empty() {
            study.nodes.push(PhaNode {
                name: format!("Table: {}", rt.name),
                deviations: vec![PhaDeviation {
                    name: "Recovered table rows (review required)".into(),
                    scenarios,
                    ..Default::default()
                }],
                ..Default::default()
            });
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
            .zip(row)
            .filter(|(_, v)| !v.trim().is_empty())
            .map(|(k, v)| format!("{k}: {}", v.trim()))
            .collect();
        if !line.is_empty() {
            left_out.push((title.clone(), format!("row {}: {}", idx + 1, line.join(", "))));
        }
    }
}

fn index_relational_items(
    tables: Option<&Vec<RawTable>>,
    id_keys: &[&str],
    text_keys: &[&str],
    detail_specs: &[(&str, &[&str])],
    skip_false: bool,
) -> (HashMap<String, Vec<PhaItem>>, HashMap<String, PhaItem>) {
    let (mut by_parent, mut by_id) = (HashMap::new(), HashMap::new());
    const PARENTS: &[&str] = &["consequenceid", "causeid", "scenarioid", "parentid", "deviationid", "nodeid"];
    for rt in tables.into_iter().flatten() {
        let cols = ColLookup::new(&rt.columns);
        let (id_col, parent_col, text_col) = (cols.find(id_keys), cols.find(PARENTS), cols.find(text_keys));
        let detail_cols: Vec<(&str, Option<usize>)> = detail_specs.iter().map(|(l, k)| (*l, cols.find(k))).collect();
        for row in &rt.rows {
            let text = cell(row, text_col);
            if text.is_empty() {
                continue;
            }
            let details = detail_cols
                .iter()
                .filter_map(|&(label, col)| {
                    let v = cell(row, col);
                    (!v.is_empty() && (!skip_false || (!v.eq_ignore_ascii_case("false") && v != "0")))
                        .then(|| format!("{label}: {v}"))
                })
                .collect();
            let item = PhaItem { text, details };
            let id = cell(row, id_col);
            if !id.is_empty() {
                by_id.insert(id, item.clone());
            }
            let parent = cell(row, parent_col);
            if !parent.is_empty() {
                by_parent.entry(parent).or_insert_with(Vec::new).push(item);
            }
        }
    }
    (by_parent, by_id)
}

fn take_items(map: &HashMap<String, Vec<PhaItem>>, used: &mut HashSet<String>, id: &str) -> Vec<PhaItem> {
    map.get(id).cloned().inspect(|_| _ = used.insert(id.to_owned())).unwrap_or_default()
}

fn assemble_relational_study(
    by_role: &HashMap<TableRole, Vec<RawTable>>,
    stem: &str,
    warnings: &mut Vec<String>,
) -> (PhaProStudy, Vec<(String, String)>) {
    let (mut left_out, mut rating_names) = (Vec::new(), HashMap::new());
    for rt in by_role.get(&TableRole::RiskLookup).into_iter().flatten() {
        record_table_left_out(rt, &mut left_out);
        let cols = ColLookup::new(&rt.columns);
        if let (Some(ic), Some(nc)) = (
            cols.find(&["id", "code", "levelid", "rankid", "severityid", "likelihoodid"]),
            cols.find(&["code", "name", "description", "label", "rank"]),
        ) {
            for row in &rt.rows {
                let (id, val) = (cell(row, Some(ic)), cell(row, Some(nc)));
                if !id.is_empty() && !val.is_empty() {
                    rating_names.insert(id, val);
                }
            }
        }
    }

    let (mut sg_by_parent, sg_by_id) = index_relational_items(
        by_role.get(&TableRole::Safeguards),
        &["safeguardid", "id", "key"],
        &["safeguard", "description", "safeguarddescription", "name", "text"],
        &[
            ("type", &["type", "safeguardtype"]),
            ("IPL", &["isipl", "ipl"]),
            ("PFD", &["pfd"]),
            ("tag", &["tag", "ipltag", "equipmenttag"]),
        ],
        true,
    );
    let (mut rec_by_parent, rec_by_id) = index_relational_items(
        by_role.get(&TableRole::Recommendations),
        &["recommendationid", "recid", "actionid", "id", "key"],
        &["recommendation", "description", "recommendationdescription", "action", "name", "text"],
        &[
            ("responsible", &["responsible", "owner", "assignedto", "responsibleparty"]),
            ("priority", &["priority"]),
            ("status", &["status"]),
            ("due", &["duedate", "targetdate"]),
        ],
        false,
    );

    for rt in by_role.get(&TableRole::JoinTable).into_iter().flatten() {
        let cols = ColLookup::new(&rt.columns);
        let (p_col, sg_col, rec_col) = (
            cols.find(&["consequenceid", "causeid", "scenarioid"]),
            cols.find(&["safeguardid"]),
            cols.find(&["recommendationid", "recid", "actionid"]),
        );
        for row in &rt.rows {
            let parent = cell(row, p_col);
            if !parent.is_empty() {
                if let Some(item) = sg_by_id.get(&cell(row, sg_col)) {
                    sg_by_parent.entry(parent.clone()).or_default().push(item.clone());
                }
                if let Some(item) = rec_by_id.get(&cell(row, rec_col)) {
                    rec_by_parent.entry(parent).or_default().push(item.clone());
                }
            }
        }
    }

    let (mut sg_used, mut rec_used) = (HashSet::new(), HashSet::new());
    let mut cons_by_parent: HashMap<String, Vec<PhaScenario>> = HashMap::new();
    let mut all_cons = Vec::new();
    for rt in by_role.get(&TableRole::Consequences).into_iter().flatten() {
        let cols = ColLookup::new(&rt.columns);
        let (id_col, parent_col) = (
            cols.find(&["consequenceid", "scenarioid", "id", "key"]),
            cols.find(&["causeid", "parentid", "deviationid", "nodeid"]),
        );
        let (text_col, cause_col, cat_col) = (
            cols.find(&["consequence", "description", "consequencedescription", "effect", "name", "text"]),
            cols.find(&["cause", "causedescription"]),
            cols.find(&["category", "consequencetype", "type"]),
        );
        let (sb, lb, rb, sa, la, ra) = (
            cols.find(&["initialseverity", "severitybefore", "unmitigatedseverity", "sbefore"]),
            cols.find(&["initiallikelihood", "likelihoodbefore", "unmitigatedlikelihood", "lbefore"]),
            cols.find(&["initialrisk", "riskbefore", "unmitigatedrisk", "rrbefore"]),
            cols.find(&["severity", "residualseverity", "mitigatedseverity", "s", "sev"]),
            cols.find(&["likelihood", "residuallikelihood", "mitigatedlikelihood", "l", "freq"]),
            cols.find(&["risk", "riskrank", "residualrisk", "mitigatedrisk", "rr"]),
        );
        let resolve = |raw: String| rating_names.get(&raw).cloned().unwrap_or(raw);
        for row in &rt.rows {
            let (id, parent_id, cons_text, inline_cause) =
                (cell(row, id_col), cell(row, parent_col), cell(row, text_col), cell(row, cause_col));
            if cons_text.is_empty() && inline_cause.is_empty() {
                continue;
            }
            let cat = cell(row, cat_col);
            let sc = PhaScenario {
                cause: inline_cause,
                consequence: cons_text,
                safeguards: take_items(&sg_by_parent, &mut sg_used, &id),
                recommendations: take_items(&rec_by_parent, &mut rec_used, &id),
                severity_before: resolve(cell(row, sb)),
                likelihood_before: resolve(cell(row, lb)),
                risk_before: resolve(cell(row, rb)),
                severity_after: resolve(cell(row, sa)),
                likelihood_after: resolve(cell(row, la)),
                risk_after: resolve(cell(row, ra)),
                extra: if cat.is_empty() { Vec::new() } else { vec![("Consequence category".into(), cat)] },
            };
            if !parent_id.is_empty() {
                cons_by_parent.entry(parent_id.clone()).or_default().push(sc.clone());
            }
            all_cons.push((parent_id, sc));
        }
    }

    let (mut causes_by_parent, mut all_causes, mut used_cons_parents) =
        (HashMap::<String, Vec<Vec<PhaScenario>>>::new(), Vec::new(), HashSet::new());
    for rt in by_role.get(&TableRole::Causes).into_iter().flatten() {
        let cols = ColLookup::new(&rt.columns);
        let (id_col, parent_col) =
            (cols.find(&["causeid", "id", "key"]), cols.find(&["deviationid", "devid", "parentid", "nodeid"]));
        let (text_col, cons_col, freq_col) = (
            cols.find(&["cause", "description", "causedescription", "name", "text"]),
            cols.find(&["consequence", "consequencedescription", "effect"]),
            cols.find(&["frequency", "freq"]),
        );
        let (sa, la, ra) = (
            cols.find(&["severity", "s", "sev"]),
            cols.find(&["likelihood", "l"]),
            cols.find(&["risk", "riskrank", "rr"]),
        );
        for row in &rt.rows {
            let (id, parent_id, cause_text, inline_cons, freq) = (
                cell(row, id_col),
                cell(row, parent_col),
                cell(row, text_col),
                cell(row, cons_col),
                cell(row, freq_col),
            );
            if cause_text.is_empty() && inline_cons.is_empty() {
                continue;
            }
            let (cause_sgs, cause_recs) =
                (take_items(&sg_by_parent, &mut sg_used, &id), take_items(&rec_by_parent, &mut rec_used, &id));
            let scenarios = if let Some(linked) = cons_by_parent.get(&id) {
                used_cons_parents.insert(id);
                linked
                    .iter()
                    .map(|base| {
                        let mut sc = base.clone();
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
                vec![PhaScenario {
                    cause: cause_text,
                    consequence: inline_cons,
                    safeguards: cause_sgs,
                    recommendations: cause_recs,
                    severity_after: cell(row, sa),
                    likelihood_after: cell(row, la),
                    risk_after: cell(row, ra),
                    extra: if freq.is_empty() { Vec::new() } else { vec![("Cause frequency".into(), freq)] },
                    ..Default::default()
                }]
            };
            if !parent_id.is_empty() {
                causes_by_parent.entry(parent_id.clone()).or_default().push(scenarios.clone());
            }
            all_causes.push((parent_id, scenarios));
        }
    }

    let (mut devs_by_node, mut all_devs, mut used_cause_parents) =
        (HashMap::<String, Vec<PhaDeviation>>::new(), Vec::new(), HashSet::new());
    for rt in by_role.get(&TableRole::Deviations).into_iter().flatten() {
        let cols = ColLookup::new(&rt.columns);
        let (id_col, parent_col, name_col) = (
            cols.find(&["deviationid", "devid", "id", "key"]),
            cols.find(&["nodeid", "parentid"]),
            cols.find(&["deviation", "deviationname", "description", "name"]),
        );
        let (gw_col, param_col, notes_col) = (
            cols.find(&["guideword", "gw"]),
            cols.find(&["parameter", "param"]),
            cols.find(&["comments", "notes", "designintent"]),
        );
        for row in &rt.rows {
            let (id, parent_id, mut name) = (cell(row, id_col), cell(row, parent_col), cell(row, name_col));
            if name.is_empty() {
                name = format!("{} {}", cell(row, gw_col), cell(row, param_col)).trim().to_owned();
            }
            let n = cell(row, notes_col);
            let mut scenarios = Vec::new();
            if let Some(linked) = causes_by_parent.get(&id) {
                used_cause_parents.insert(id);
                scenarios.extend(linked.iter().flatten().cloned());
            } else if let Some(linked_cons) = cons_by_parent.get(&id) {
                used_cons_parents.insert(id);
                scenarios.extend(linked_cons.iter().cloned());
            }
            if name.is_empty() && scenarios.is_empty() {
                continue;
            }
            let dev = PhaDeviation { name, notes: if n.is_empty() { Vec::new() } else { vec![n] }, scenarios };
            if !parent_id.is_empty() {
                devs_by_node.entry(parent_id.clone()).or_default().push(dev.clone());
            }
            all_devs.push((parent_id, dev));
        }
    }

    let (mut study, mut used_dev_parents) = (PhaProStudy::default(), HashSet::new());
    for rt in by_role.get(&TableRole::Nodes).into_iter().flatten() {
        let cols = ColLookup::new(&rt.columns);
        let (id_col, name_col, intent_col) = (
            cols.find(&["nodeid", "id", "key"]),
            cols.find(&["nodename", "node", "description", "nodedescription", "name", "title"]),
            cols.find(&["designintent", "intent", "intention"]),
        );
        let used_cols: HashSet<usize> = [id_col, name_col, intent_col].into_iter().flatten().collect();
        for row in &rt.rows {
            let (id, name, intent) = (cell(row, id_col), cell(row, name_col), cell(row, intent_col));
            let fields = rt
                .columns
                .iter()
                .enumerate()
                .filter(|(i, _)| !used_cols.contains(i))
                .filter_map(|(i, c)| {
                    let v = cell(row, Some(i));
                    (!v.is_empty()).then(|| (c.clone(), v))
                })
                .collect();
            let mut deviations = Vec::new();
            if let Some(linked) = devs_by_node.get(&id) {
                used_dev_parents.insert(id);
                deviations.extend(linked.iter().cloned());
            } else if let Some(linked_causes) = causes_by_parent.get(&id) {
                used_cause_parents.insert(id);
                let scenarios: Vec<PhaScenario> = linked_causes.iter().flatten().cloned().collect();
                if !scenarios.is_empty() {
                    deviations.push(PhaDeviation { name: "Not stated".into(), scenarios, ..Default::default() });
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

    let orphan_devs: Vec<PhaDeviation> =
        all_devs.into_iter().filter(|(p, _)| p.is_empty() || !used_dev_parents.contains(p)).map(|(_, d)| d).collect();
    let mut loose: Vec<PhaScenario> = all_causes
        .into_iter()
        .filter(|(p, _)| p.is_empty() || !used_cause_parents.contains(p))
        .flat_map(|(_, s)| s)
        .collect();
    loose.extend(all_cons.into_iter().filter(|(p, _)| p.is_empty() || !used_cons_parents.contains(p)).map(|(_, s)| s));
    if !orphan_devs.is_empty() || !loose.is_empty() {
        let mut node = PhaNode {
            name: if study.nodes.is_empty() { stem.to_owned() } else { "Unlinked PHA-Pro items".into() },
            deviations: orphan_devs,
            ..Default::default()
        };
        if !loose.is_empty() {
            node.deviations.push(PhaDeviation { name: "Not stated".into(), scenarios: loose, ..Default::default() });
        }
        study.nodes.push(node);
    }

    for (title, map, used) in [
        ("Safeguards not linked to a cause", &sg_by_parent, &sg_used),
        ("Recommendations not linked to a cause", &rec_by_parent, &rec_used),
    ] {
        for (parent_id, items) in map {
            if !used.contains(parent_id) {
                left_out.extend(items.iter().map(|i| (title.into(), i.text.clone())));
            }
        }
    }

    if let Some(lopa_tables) = by_role.get(&TableRole::Lopa) {
        let mut layers_by_lopa: HashMap<String, Vec<(String, String)>> = HashMap::new();
        for rt in by_role.get(&TableRole::LopaLayers).into_iter().flatten() {
            let cols = ColLookup::new(&rt.columns);
            let (p_col, n_col, pfd_col) = (
                cols.find(&["lopaid", "parentid", "scenarioid"]),
                cols.find(&["layer", "safeguard", "ipl", "description", "name"]),
                cols.find(&["pfd", "probability"]),
            );
            for row in &rt.rows {
                let (parent, name) = (cell(row, p_col), cell(row, n_col));
                if !parent.is_empty() && !name.is_empty() {
                    layers_by_lopa.entry(parent).or_default().push((name, cell(row, pfd_col)));
                }
            }
        }
        for rt in lopa_tables {
            let cols = ColLookup::new(&rt.columns);
            let (id_col, title_col, cons_col, event_col, freq_col) = (
                cols.find(&["lopaid", "id"]),
                cols.find(&["title", "name", "scenario", "description"]),
                cols.find(&["consequence", "effect"]),
                cols.find(&["initiatingevent", "event", "cause"]),
                cols.find(&["frequency", "freq", "ief"]),
            );
            for row in &rt.rows {
                let (id, title, consequence, event) =
                    (cell(row, id_col), cell(row, title_col), cell(row, cons_col), cell(row, event_col));
                if !title.is_empty() || !consequence.is_empty() || !event.is_empty() {
                    study.lopa_sheets.push(PhaLopa {
                        title: if title.is_empty() { format!("LOPA {}", study.lopa_sheets.len() + 1) } else { title },
                        consequence,
                        event,
                        frequency: cell(row, freq_col),
                        layers: layers_by_lopa.remove(&id).unwrap_or_default(),
                        modifiers: Vec::new(),
                    });
                }
            }
        }
    }

    for role in [TableRole::Other, TableRole::Worksheet] {
        for rt in by_role.get(&role).into_iter().flatten().filter(|rt| !rt.rows.is_empty()) {
            warnings.push("Some tables in the PHA-Pro file were not mapped into the worksheet and are listed in the import report.".into());
            record_table_left_out(rt, &mut left_out);
        }
    }
    (study, left_out)
}

// ---- 5. Fallback & structured conversion -> Hazwright Outcome ----

pub(crate) fn read_unknown_phapro(
    bytes: &[u8],
    ext: &str,
    stem: &str,
    allow_text_recovery: bool,
) -> Result<Source, String> {
    if bytes.len() < 32 {
        return Err(format!("That .{ext} file is truncated or damaged ({} bytes) and could not be read.", bytes.len()));
    }
    if !allow_text_recovery {
        return Err(format!(
            "That .{ext} file did not match a readable structured Jet, SQLite, XML, or ZIP PHA-Pro format. \
             Loose text recovery is opt-in and disabled by default; enable text recovery explicitly to attempt \
             raw string extraction, or export worksheets to Excel/CSV from PHA-Pro."
        ));
    }
    let strings = extract_printable_strings(bytes);
    if strings.is_empty() {
        return Err(format!(
            "That .{ext} file is not a recognized Jet, SQLite, XML, or ZIP PHA-Pro format, and no readable text \
             could be recovered. Export the worksheets to Excel or CSV from PHA-Pro and import that copy."
        ));
    }
    let study = PhaProStudy {
        nodes: vec![PhaNode {
            name: format!("{stem} (recovered)"),
            deviations: vec![PhaDeviation {
                name: "Recovered text (review required)".into(),
                scenarios: strings
                    .iter()
                    .take(500)
                    .map(|s| PhaScenario { cause: s.clone(), ..Default::default() })
                    .collect(),
                ..Default::default()
            }],
            ..Default::default()
        }],
        lopa_sheets: Vec::new(),
    };
    Ok(Source::PhaPro(Box::new(PhaProData {
        format: "PHA-Pro (forced text recovery)",
        payload: PhaProPayload::Structured(Box::new(study)),
        warnings: vec![format!(
            "This .{ext} file did not match a standard Jet, SQLite, or XML PHA-Pro header. Hazwright extracted \
             readable text as a best-effort fallback—verify every entry against the original file."
        )],
        notes: vec!["Forced text recovery ran on an unrecognized PHA-Pro binary container.".into()],
        left_out: strings.into_iter().map(|s| ("Recovered raw text".into(), s)).collect(),
    })))
}

pub(crate) fn convert_structured(
    study: &PhaProStudy,
    data: &PhaProData,
    matrix: &Matrix,
    base_hazop: &HazopSetup,
    base_lopa: &LopaSetup,
    review_column: bool,
) -> Outcome {
    let (mut build, mut report, mut columns, mut node_fields) =
        (Builder::default(), Report::default(), ExtraColumns::default(), ExtraColumns::default());
    data.warnings.iter().for_each(|w| report.warn(w.clone()));
    report.notes.extend(data.notes.iter().cloned());
    data.left_out.iter().for_each(|(title, line)| report.leave_out(title, line.clone()));

    let before_stage = (matrix.stages.len() > 1).then(|| matrix.stages.first().map(|s| s.id.as_str())).flatten();
    let after_stage = matrix.stages.get(1).or(matrix.stages.first()).map(|s| s.id.as_str());
    let first_cat = matrix.categories.first().map(|c| c.id.as_str());

    for (ni, node) in study.nodes.iter().enumerate() {
        let node_name = if node.name.trim().is_empty() { format!("Node {}", ni + 1) } else { node.name.clone() };
        let mut node_rec = Record::new(Kind::Node, None, &clean(&node_name));
        node_rec.detail = clean(&node.intent);
        let node_id = build.add(node_rec);
        for (label, value) in &node.fields {
            if !value.trim().is_empty() {
                let key = node_fields.by_name("phapro", label);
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
                for (items, kind, id, label) in [
                    (&sc.safeguards, Kind::Safeguard, "sg_details", "Safeguard details"),
                    (&sc.recommendations, Kind::Recommendation, "rec_details", "Recommendation details"),
                ] {
                    for item in items {
                        if !item.text.trim().is_empty() {
                            build.item(&sc_id, kind, &item.text);
                            if !item.details.is_empty() {
                                let key = columns.key(id, label);
                                build.value(&sc_id, &key, &format!("{}: {}", item.text, item.details.join(", ")));
                            }
                        }
                    }
                }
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
                    let target_key = match (stage_id, is_sev, first_cat) {
                        (Some(st), true, Some(cat)) => Some(format!("risk.{st}.s.{cat}")),
                        (Some(st), false, _) => Some(format!("risk.{st}.l")),
                        _ => None,
                    };
                    if let (Some(k), Some(lvl)) = (target_key, matching_level(value, levels)) {
                        build.get(&sc_id).values.insert(k, lvl);
                    } else {
                        let key = columns.by_name("phapro", fallback_label);
                        build.value(&sc_id, &key, value);
                    }
                }
                for (val, id, label) in [
                    (&sc.risk_before, "risk_before_phapro", "Risk rank before, in PHA-Pro"),
                    (&sc.risk_after, "risk_after_phapro", "Risk rank, in PHA-Pro"),
                ] {
                    if !val.trim().is_empty() {
                        let key = columns.key(id, label);
                        build.value(&sc_id, &key, val);
                    }
                }
                for (heading, value) in &sc.extra {
                    if !value.trim().is_empty() {
                        let key = columns.by_name("phapro", heading);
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

    for lopa in &study.lopa_sheets {
        let mut sheet = Record::new(Kind::Lopa, None, &clean(&lopa.title));
        sheet.detail = clean(&lopa.consequence);
        for (k, v) in [("lopa.event", &lopa.event), ("lopa.frequency", &lopa.frequency)] {
            if !v.trim().is_empty() {
                sheet.values.insert(k.into(), clean(v));
            }
        }
        let sheet_id = build.add(sheet);
        for (rows, kind, val_key) in
            [(&lopa.layers, Kind::Layer, "lopa.pfd"), (&lopa.modifiers, Kind::Modifier, "lopa.chance")]
        {
            for (name, num) in rows {
                let mut r = Record::new(kind, Some(&sheet_id), &clean(name));
                if !num.trim().is_empty() {
                    r.values.insert(val_key.into(), clean(num));
                }
                build.add(r);
            }
        }
    }

    let records = build.records;
    let hazop = merge_hazop_extras(base_hazop, columns.0, node_fields.0, review_column, false);
    report.counts = crate::count(&records);
    let lopa = (report.counts.lopa > 0).then(|| LopaSetup { checks: imported_lopa_checks(), ..base_lopa.clone() });
    Outcome { imported: Imported { matrix: None, hazop: Some(hazop), lopa, records }, report }
}
