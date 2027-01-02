//! Best-effort converter for PHA-Pro files and exports (`.phapro`, `.pha`, `.mdb`, `.accdb`, `.phax`, `.xml`).
//! Supports Jet 3 / Jet 4 / ACE databases, XML and `.phax` ZIP archives, and SQLite databases,
//! plus detection and integrity checking for native OLE compound `.pha` study files.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::io::{Cursor, Read};
use std::path::Path;

use hazwright_core::{
    HazopSetup, Imported, Kind, LastAnswer, Level, LopaSetup, Matrix, Named, OldChecklist, OldQuestion, Record,
    RiskLevel, clean, match_key,
};
use md5::{Digest, Md5};
use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader as XmlReader;

use crate::Outcome;
use crate::build::{Builder, ExtraColumns, drawing_box, imported_lopa_checks, merge_hazop_extras};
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
const MAX_NATIVE_TABLES: usize = 512;
const MAX_NATIVE_COLS: usize = 256;
const MAX_NATIVE_ROWS: usize = 200_000;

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
    pub matrix: Option<Matrix>,
    pub nodes: Vec<PhaNode>,
    pub lopa_sheets: Vec<PhaLopa>,
    pub checklists: Vec<OldChecklist>,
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
    pub consequence_category: String,
    pub safeguards: Vec<PhaItem>,
    pub recommendations: Vec<PhaItem>,
    pub severity_before: String,
    pub likelihood_before: String,
    pub risk_before: String,
    pub severity_after: String,
    pub likelihood_after: String,
    pub risk_after: String,
    /// Additional `(category, severity, likelihood, risk_rank)` ratings on the same consequence
    /// so multi-category rows keep all category severities and safeguards on one scenario row.
    pub category_ratings: Vec<(String, String, String, String)>,
    /// Groups consequences that belong to the same PHA-Pro cause record.
    pub cause_key: Option<String>,
    pub extra: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct PhaItem {
    pub text: String,
    /// The number the item had in PHA-Pro, when that is known.
    pub number: String,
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

/// True for a native PHA-Pro study: an OLE compound file holding CONTENTS and MD5SUMS.
pub(crate) fn is_native_phapro(bytes: &[u8]) -> bool {
    cfb::CompoundFile::open(Cursor::new(bytes)).is_ok_and(|file| file.exists("/CONTENTS") && file.exists("/MD5SUMS"))
}

/// Extracts `/CONTENTS` and verifies its trailing 16-byte MD5 checksum.
fn extract_verified_contents(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut file = cfb::CompoundFile::open(Cursor::new(bytes))
        .map_err(|_| "That PHA-Pro study file is damaged and could not be opened.".to_owned())?;
    let mut contents = Vec::new();
    file.open_stream("/CONTENTS")
        .map_err(|_| "That PHA-Pro study file is missing its /CONTENTS stream.".to_owned())?
        .take(100_000_000)
        .read_to_end(&mut contents)
        .map_err(|_| "That PHA-Pro study file could not be read.".to_owned())?;
    let Some(at) = contents.len().checked_sub(16) else {
        return Err("This PHA-Pro study file is truncated and cannot be read.".into());
    };
    if Md5::digest(&contents[..at]).as_slice() != &contents[at..] {
        return Err("This PHA-Pro study file appears to be damaged (its checksum does not match). \
                    Export the worksheet to Word, Excel or XML from PHA-Pro and import that copy."
            .into());
    }
    contents.truncate(at);
    Ok(contents)
}

// ---- 0. Native PHA-Pro OLE2 (.pha /CONTENTS) deterministic binary reader ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NativeColType {
    Str,
    F64,
    Ref,
    Int,
    Bool,
}

#[derive(Debug, Clone)]
enum NativeVal {
    Str(String),
    F64(f64),
    Ref(u64),
}

impl NativeVal {
    fn as_str(&self) -> &str {
        match self {
            NativeVal::Str(s) => s.as_str(),
            _ => "",
        }
    }
    fn as_f64(&self) -> Option<f64> {
        match self {
            NativeVal::F64(v) => Some(*v),
            _ => None,
        }
    }
    fn as_ref_id(&self) -> Option<u64> {
        match self {
            NativeVal::Ref(v) => Some(*v),
            _ => None,
        }
    }
}

/// PHA-Pro's heading for a node's drawing numbers; its XML says "Drawings".
const DRAWINGS: &str = "Drawings / References";

struct NativeTable {
    /// Names of the columns the template added; empty for PHA-Pro's own.
    names: Vec<String>,
    rows: Vec<(i64, i64, HashMap<usize, NativeVal>)>,
}

fn builtin_native_col_type(code: u8) -> Option<NativeColType> {
    match code {
        0x3B => Some(NativeColType::F64),
        0xA5 | 0x2B => Some(NativeColType::Ref),
        0x15 | 0x03 | 0x83 | 0xA1 | 0xE5 | 0x4D | 0x7F => Some(NativeColType::Str),
        _ => None,
    }
}

fn dynamic_native_col_type(tbyte: u8) -> Option<NativeColType> {
    match tbyte {
        0x09 | 0xA7 => Some(NativeColType::Str),
        0x5F => Some(NativeColType::F64),
        0x1F | 0xDF => Some(NativeColType::Ref),
        0x3F => Some(NativeColType::Int),
        0xAD => Some(NativeColType::Bool),
        _ => None,
    }
}

fn read_varint16(buf: &[u8], pos: &mut usize) -> Result<u32, String> {
    let lo = u16_le(buf, *pos).ok_or_else(|| "Unexpected end of /CONTENTS stream (varint16)".to_owned())?;
    *pos += 2;
    if (lo & 0x8000) != 0 {
        let hi = u16_le(buf, *pos).ok_or_else(|| "Unexpected end of /CONTENTS stream (varint16 hi)".to_owned())?;
        *pos += 2;
        Ok(((hi as u32) << 15) | ((lo & 0x7FFF) as u32))
    } else {
        Ok(lo as u32)
    }
}

fn read_uleb128(buf: &[u8], pos: &mut usize) -> Result<(u64, usize), String> {
    let mut val = 0u64;
    let mut shift = 0u32;
    let mut nbytes = 0usize;
    loop {
        if nbytes >= 10 {
            return Err("ULEB128 overflow in /CONTENTS stream".into());
        }
        let b = *buf.get(*pos).ok_or_else(|| "Unexpected end of /CONTENTS stream (ULEB128)".to_owned())?;
        *pos += 1;
        val |= ((b & 0x7F) as u64) << shift;
        nbytes += 1;
        if (b & 0x80) == 0 {
            return Ok((val, nbytes));
        }
        shift += 7;
    }
}

fn read_cstr(buf: &[u8], pos: &mut usize) -> Result<String, String> {
    let tail = buf.get(*pos..).ok_or_else(|| "Unexpected end of /CONTENTS stream (cstr)".to_owned())?;
    let rel = tail.iter().position(|&b| b == 0).ok_or_else(|| "Unterminated string in /CONTENTS stream".to_owned())?;
    let s = String::from_utf8_lossy(&tail[..rel]).into_owned();
    *pos += rel + 1;
    Ok(s)
}

/// Strips PHA-Pro rich-text prefix (`\x01\x19`), inline HTML tags, and basic HTML entities.
fn strip_phapro_rich_text(raw: &str) -> String {
    let s = raw.strip_prefix("\x01\x19").unwrap_or(raw);
    let mut plain = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let decoded = plain
        .replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ");
    clean(&decoded)
}

fn parse_native_table0_col_defs(buf: &[u8]) -> Result<HashMap<u64, (NativeColType, String)>, String> {
    let mut pos = 0x33usize;
    while let Some(val) = u32_le(buf, pos) {
        if val == 0 || val > 0x0100_0000 {
            break;
        }
        pos = pos.checked_add(20).ok_or_else(|| "GUID table offset overflow".to_owned())?;
    }
    if buf.get(pos..pos + 2) != Some(&[0, 0]) {
        return Err("Missing Table 0 boundary in /CONTENTS".into());
    }
    pos += 6; // skip 00 00 + 4-byte next_id
    if buf.get(pos..pos + 2) != Some(b"0\0") {
        return Err("Missing Table 0 header in /CONTENTS".into());
    }
    pos += 2;
    let mut col_defs = HashMap::new();
    while let Some(&b) = buf.get(pos) {
        if b == 0 {
            break;
        }
        let (code, _) = read_uleb128(buf, &mut pos)?;
        let tbyte = *buf.get(pos).ok_or_else(|| "Truncated Table 0 column def".to_owned())?;
        pos += 1;
        let name = read_cstr(buf, &mut pos)?;
        let ctype = dynamic_native_col_type(tbyte).unwrap_or(NativeColType::Str);
        col_defs.insert(code, (ctype, name));
    }
    Ok(col_defs)
}

fn find_first_numeric_table(buf: &[u8]) -> Option<usize> {
    let marker = b"\x00\x00EDIT_HISTORY\x00";
    let eh = buf.windows(marker.len()).position(|w| w == marker)?;
    let search = &buf[eh..];
    for i in 0..search.len().saturating_sub(3) {
        if search[i] == 0 && search[i + 1] == 0 {
            let mut j = i + 2;
            while j < search.len() && j < i + 5 && search[j].is_ascii_digit() {
                j += 1;
            }
            if j > i + 2 && search.get(j) == Some(&0) {
                return Some(eh + i);
            }
        }
    }
    None
}

fn parse_native_numeric_tables(buf: &[u8]) -> Result<BTreeMap<String, NativeTable>, String> {
    let mut col_defs = parse_native_table0_col_defs(buf)?;
    let mut pos =
        find_first_numeric_table(buf).ok_or_else(|| "No numeric study tables found after EDIT_HISTORY".to_owned())?;
    let end = buf.len();
    let mut cache7: HashMap<u64, u64> = HashMap::new();
    let mut cache14: HashMap<u64, u64> = HashMap::new();
    let mut row_id_by_14: HashMap<u64, u64> = HashMap::new();
    let mut tables: BTreeMap<String, NativeTable> = BTreeMap::new();

    while pos + 3 <= end && tables.len() < MAX_NATIVE_TABLES {
        if buf[pos] != 0 || buf[pos + 1] != 0 {
            return Err(format!("Unexpected table framing byte in /CONTENTS at offset 0x{pos:x}"));
        }
        pos += 2;
        if pos >= end || buf[pos] == 0 {
            break;
        }
        let table_id = read_cstr(buf, &mut pos)?;

        let mut col_types: Vec<NativeColType> = Vec::new();
        let mut names: Vec<String> = Vec::new();
        while let Some(&b0) = buf.get(pos) {
            if b0 == 0 {
                break;
            }
            if col_types.len() >= MAX_NATIVE_COLS {
                return Err(format!("Table {table_id} exceeds {MAX_NATIVE_COLS} columns"));
            }
            if (b0 & 1) != 0 {
                pos += 1;
                let ctype = builtin_native_col_type(b0)
                    .ok_or_else(|| format!("Unknown built-in column code 0x{b0:02x} in table {table_id}"))?;
                col_types.push(ctype);
                names.push(String::new());
            } else {
                let (code, _) = read_uleb128(buf, &mut pos)?;
                let ctype = if let Some(&(ct, _)) = col_defs.get(&code) {
                    ct
                } else {
                    let tbyte = *buf.get(pos).ok_or_else(|| "Truncated column type byte".to_owned())?;
                    pos += 1;
                    let cname = read_cstr(buf, &mut pos)?;
                    let ct = dynamic_native_col_type(tbyte)
                        .ok_or_else(|| format!("Unknown column type 0x{tbyte:02x} for {cname} in table {table_id}"))?;
                    col_defs.insert(code, (ct, cname));
                    ct
                };
                col_types.push(ctype);
                names.push(col_defs.get(&code).map(|(_, name)| name.clone()).unwrap_or_default());
            }
        }
        if buf.get(pos) != Some(&0) {
            return Err(format!("Unterminated column list in table {table_id}"));
        }
        pos += 1;

        let n_cols = col_types.len();
        let mut row_id: i64 = 0;
        let mut parent_id: i64 = 0;
        let mut prev_refs: Vec<u64> = vec![0; n_cols];
        let mut rows: Vec<(i64, i64, HashMap<usize, NativeVal>)> = Vec::new();
        // Sentinel usize::MAX represents the "parent" field in MTF ordering.
        const PARENT_FIELD: usize = usize::MAX;
        let mut active: HashSet<usize> = HashSet::new();
        let mut order: Vec<usize> = Vec::new();

        while pos + 2 <= end {
            if buf[pos] == 0 && buf[pos + 1] == 0 {
                break;
            }
            if rows.len() >= MAX_NATIVE_ROWS {
                return Err(format!("Table {table_id} exceeds {MAX_NATIVE_ROWS} rows"));
            }
            let hdr = read_varint16(buf, &mut pos)?;
            let has_mask = (hdr & 1) != 0;
            let is_neg = (hdr & 2) != 0;
            let delta = (hdr >> 2) as i64;
            row_id = if is_neg { row_id.wrapping_sub(delta) } else { row_id.wrapping_add(delta) };

            if matches!(table_id.as_str(), "1" | "4" | "13" | "14" | "25") && row_id >= 0 {
                let rid_u = row_id as u64;
                row_id_by_14.insert(rid_u & 0x3FFF, rid_u);
            }

            if rows.is_empty() {
                if !has_mask {
                    return Err(format!("Table {table_id}: first row missing field mask"));
                }
                let (mask_val, _) = read_uleb128(buf, &mut pos)?;
                let mut present_cols = Vec::new();
                let mut absent_cols = Vec::new();
                for c in 0..n_cols {
                    let bit = (c + 1 < 64) && ((mask_val & (1u64 << (c + 1))) != 0);
                    if bit {
                        present_cols.push(c);
                    } else {
                        absent_cols.push(c);
                    }
                }
                active.clear();
                active.insert(PARENT_FIELD);
                active.extend(present_cols.iter().copied());
                order.clear();
                order.extend(present_cols);
                order.push(PARENT_FIELD);
                order.extend(absent_cols);

                let p_raw = read_varint16(buf, &mut pos)? as i64;
                parent_id = p_raw + 1;
                prev_refs.fill(parent_id.max(0) as u64);
            } else {
                if has_mask {
                    let (mask_val, _) = read_uleb128(buf, &mut pos)?;
                    let mut toggled = Vec::new();
                    for (i, &f) in order.iter().enumerate() {
                        if i < 64 && (mask_val & (1u64 << i)) != 0 {
                            if !active.remove(&f) {
                                active.insert(f);
                            }
                            toggled.push(f);
                        }
                    }
                    // Wire order: PARENT_FIELD first, then column indices 0..n_cols.
                    toggled.sort_by_key(|&f| if f == PARENT_FIELD { (0u8, 0usize) } else { (1u8, f) });
                    let mut next_order = Vec::with_capacity(order.len());
                    next_order.extend_from_slice(&toggled);
                    for f in &order {
                        if !toggled.contains(f) {
                            next_order.push(*f);
                        }
                    }
                    order = next_order;
                }
                if active.contains(&PARENT_FIELD) {
                    let p_raw = read_varint16(buf, &mut pos)? as i64;
                    parent_id = parent_id.wrapping_add(p_raw + 1);
                }
            }

            let mut vals: HashMap<usize, NativeVal> = HashMap::new();
            for (c, &ctype) in col_types.iter().enumerate() {
                if !active.contains(&c) {
                    continue;
                }
                match ctype {
                    NativeColType::Str => {
                        let s = read_cstr(buf, &mut pos)?;
                        vals.insert(c, NativeVal::Str(s));
                    }
                    NativeColType::F64 => {
                        let raw =
                            le_bytes::<8>(buf, pos).ok_or_else(|| format!("Truncated f64 in table {table_id}"))?;
                        pos += 8;
                        vals.insert(c, NativeVal::F64(f64::from_le_bytes(raw)));
                    }
                    NativeColType::Ref => {
                        let (v, nbytes) = read_uleb128(buf, &mut pos)?;
                        let shift = (nbytes * 7) as u32;
                        let val = if nbytes == 1 && cache7.contains_key(&v) {
                            cache7[&v]
                        } else if nbytes == 2 && cache14.contains_key(&v) {
                            cache14[&v]
                        } else if nbytes == 2 && row_id_by_14.contains_key(&v) {
                            row_id_by_14[&v]
                        } else if shift < 64 {
                            let mask = (1u64 << shift) - 1;
                            (prev_refs[c] & !mask) | v
                        } else {
                            v
                        };
                        prev_refs[c] = val;
                        cache7.insert(val & 0x7F, val);
                        cache14.insert(val & 0x3FFF, val);
                        vals.insert(c, NativeVal::Ref(val));
                    }
                    NativeColType::Int | NativeColType::Bool => {
                        return Err(format!("Unsupported column type in numeric table {table_id}"));
                    }
                }
            }
            rows.push((row_id, parent_id, vals));
        }

        tables.insert(table_id, NativeTable { names, rows });
    }

    Ok(tables)
}

/// The headings of the severity table's own columns, by column name. The template lists them
/// before the tables: `DD`, twice the column's number, `08`, sometimes a short mark, `02`, and the
/// heading. The list starts at the one for the severity code itself.
fn native_severity_headings(buf: &[u8]) -> HashMap<String, String> {
    const START: &[u8] = b"\xDD\x02\x08S\x00\x02Severity\x00";
    const LONGEST: usize = 600;
    let mut found = HashMap::new();
    let Some(at) = buf.windows(START.len()).position(|w| w == START) else { return found };
    let list = &buf[at + START.len()..buf.len().min(at + START.len() + LONGEST)];
    for i in 0..list.len().saturating_sub(4) {
        if list[i] != 0xDD || list[i + 2] != 0x08 || !list[i + 1].is_multiple_of(2) {
            continue;
        }
        if list[i + 1] == 2 {
            break; // The next table's list.
        }
        let mut pos = i + 3;
        if list[pos] != 2 && read_cstr(list, &mut pos).map_or(true, |mark| mark.chars().count() > 3) {
            continue;
        }
        if list.get(pos) != Some(&2) {
            continue;
        }
        pos += 1;
        if let Ok(heading) = read_cstr(list, &mut pos)
            && !heading.trim().is_empty()
            && !heading.chars().any(char::is_control)
        {
            found.entry((list[i + 1] / 2).to_string()).or_insert_with(|| clean(&heading));
        }
    }
    found
}

/// Which category each description column of the severity table is about. The file does not link
/// the two, so they are matched by their words, surest first, and only when one category fits.
fn native_description_categories(headings: &[String], categories: &[Named]) -> Vec<Option<usize>> {
    let parts: Vec<(String, String)> = categories
        .iter()
        .map(|c| match c.name.split_once(": ") {
            Some((code, words)) => (match_key(code), match_key(words)),
            None => (match_key(&c.name), match_key(&c.name)),
        })
        .collect();
    let starts = |long: &str, short: &str| {
        long.strip_prefix(short).is_some_and(|rest| !rest.starts_with(|c: char| c.is_alphanumeric()))
    };
    let first_word = |code: &str| -> String { code.chars().take_while(|c| c.is_alphanumeric()).collect() };
    let mut found: Vec<Option<usize>> = vec![None; headings.len()];
    for round in 0..3 {
        for h in 0..headings.len() {
            let heading = match_key(&headings[h]);
            if found[h].is_some() || heading.is_empty() {
                continue;
            }
            let fits: Vec<usize> = (0..parts.len())
                .filter(|c| !found.contains(&Some(*c)))
                .filter(|&c| {
                    let (code, words) = &parts[c];
                    match round {
                        0 => *words == heading || *code == heading,
                        1 => starts(words, &heading),
                        _ => {
                            let word = first_word(code);
                            word.len() >= 3 && heading.starts_with(&word)
                        }
                    }
                })
                .collect();
            if let [only] = fits[..] {
                found[h] = Some(only);
            }
        }
    }
    found
}

/// A short name for a level out of its description: the first sentence, when it is short.
/// The code alone would read "5 5" everywhere.
fn native_level_name(code: &str, description: &str) -> String {
    let first = description.split(". ").next().unwrap_or("").trim().trim_end_matches(['.', ' ', '-']);
    if first.is_empty() || first.chars().count() > 40 { code.to_owned() } else { first.to_owned() }
}

fn build_native_matrix(
    tables: &BTreeMap<String, NativeTable>,
    headings: &HashMap<String, String>,
    notes: &mut Vec<String>,
) -> Option<Matrix> {
    let sev_rows = &tables.get("1")?.rows;
    let grid_rows = &tables.get("2")?.rows;
    let like_rows = &tables.get("4")?.rows;
    let cat_rows = &tables.get("13")?.rows;
    let rank_rows = &tables.get("14")?.rows;
    if sev_rows.is_empty()
        || like_rows.is_empty()
        || cat_rows.is_empty()
        || rank_rows.is_empty()
        || grid_rows.is_empty()
    {
        return None;
    }

    // Categories
    let mut categories: Vec<Named> = Vec::with_capacity(cat_rows.len());
    for (i, (_, _, vals)) in cat_rows.iter().enumerate() {
        let code = clean(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
        let desc = strip_phapro_rich_text(vals.get(&1).map(NativeVal::as_str).unwrap_or(""));
        if code.is_empty() {
            continue;
        }
        let name = if desc.is_empty() { code } else { format!("{code}: {desc}") };
        categories.push(Named { id: format!("cat{}", i + 1), name });
    }

    // What each level means, in columns the template numbered from 2.
    let sev_names = &tables.get("1")?.names;
    let described: Vec<(usize, String)> = (0..sev_names.len())
        .filter(|&c| sev_names[c].parse::<u8>().is_ok())
        .filter(|c| sev_rows.iter().any(|(_, _, v)| v.get(c).is_some_and(|v| !v.as_str().trim().is_empty())))
        .map(|c| (c, headings.get(&sev_names[c]).cloned().unwrap_or_default()))
        .collect();
    let about = native_description_categories(
        &described.iter().map(|(_, heading)| heading.clone()).collect::<Vec<_>>(),
        &categories,
    );
    for ((_, heading), category) in described.iter().zip(&about) {
        let heading = if heading.is_empty() { "without a heading" } else { heading.as_str() };
        notes.push(match category {
            Some(c) => format!("Severity descriptions “{heading}” are under the category “{}”.", categories[*c].name),
            None => format!(
                "Severity descriptions “{heading}” match no single category, so they are in each level's general \
                 description."
            ),
        });
    }

    // Severities: sort mildest first (ascending numeric value or code).
    let mut sev_items: Vec<(i64, f64, Level)> = sev_rows
        .iter()
        .filter_map(|(rid, _, vals)| {
            let code = clean(vals.get(&2).map(NativeVal::as_str).unwrap_or(""));
            if code.is_empty() {
                return None;
            }
            let num = vals.get(&0).and_then(NativeVal::as_f64).or_else(|| code.parse().ok()).unwrap_or(0.0);
            let mut level = Level { name: code.clone(), code, ..Level::default() };
            for ((column, heading), category) in described.iter().zip(&about) {
                let words = strip_phapro_rich_text(vals.get(column).map(NativeVal::as_str).unwrap_or(""));
                match category {
                    _ if words.is_empty() => {}
                    Some(c) => {
                        level.by_category.insert(categories[*c].id.clone(), words);
                    }
                    None => {
                        let line = if heading.is_empty() { words } else { format!("{heading}: {words}") };
                        let gap = if level.description.is_empty() { "" } else { "\n" };
                        level.description = format!("{}{gap}{line}", level.description);
                    }
                }
            }
            Some((*rid, num, level))
        })
        .collect();
    sev_items.sort_by(|a, b| a.1.total_cmp(&b.1));
    let mut sev_idx_by_rid: HashMap<i64, usize> = HashMap::new();
    let severities: Vec<Level> = sev_items
        .into_iter()
        .enumerate()
        .map(|(i, (rid, _, level))| {
            sev_idx_by_rid.insert(rid, i);
            Level { id: format!("s{}", i + 1), ..level }
        })
        .collect();

    // Likelihoods: sort rarest first (ascending numeric value or code).
    let mut like_items: Vec<(i64, f64, String, String)> = like_rows
        .iter()
        .filter_map(|(rid, _, vals)| {
            let code = clean(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            if code.is_empty() {
                return None;
            }
            let desc = strip_phapro_rich_text(vals.get(&1).map(NativeVal::as_str).unwrap_or(""));
            let num = code.parse::<f64>().unwrap_or(0.0);
            Some((*rid, num, code, desc))
        })
        .collect();
    like_items.sort_by(|a, b| a.1.total_cmp(&b.1));
    let mut like_idx_by_rid: HashMap<i64, usize> = HashMap::new();
    let likelihoods: Vec<Level> = like_items
        .into_iter()
        .enumerate()
        .map(|(i, (rid, _, code, description))| {
            like_idx_by_rid.insert(rid, i);
            let name = native_level_name(&code, &description);
            Level { id: format!("l{}", i + 1), name, code, description, ..Level::default() }
        })
        .collect();

    // Risk ranks: lowest risk first (reverse of PHA-Pro's A, B, C, D order, or ascending f64 rank if smaller=lower).
    let palette = ["#24a148", "#f1c21b", "#ff832b", "#da1e28", "#8a3ffc", "#0f62fe", "#007d79", "#6929c4"];
    let mut rank_items: Vec<(i64, String, String)> = rank_rows
        .iter()
        .filter_map(|(rid, _, vals)| {
            let code = clean(vals.get(&1).map(NativeVal::as_str).unwrap_or(""));
            if code.is_empty() {
                return None;
            }
            let desc = strip_phapro_rich_text(vals.get(&2).map(NativeVal::as_str).unwrap_or(""));
            Some((*rid, code, desc))
        })
        .collect();
    rank_items.reverse();
    let mut rank_id_by_rid: HashMap<i64, String> = HashMap::new();
    let risks: Vec<RiskLevel> = rank_items
        .into_iter()
        .enumerate()
        .map(|(i, (rid, name, action))| {
            let id = format!("r{}", i + 1);
            rank_id_by_rid.insert(rid, id.clone());
            let color = palette[i.min(palette.len() - 1)].to_owned();
            RiskLevel { id, name, color, action, ..RiskLevel::default() }
        })
        .collect();

    let default_risk = risks.first()?.id.clone();
    let mut cells = vec![vec![default_risk; severities.len()]; likelihoods.len()];
    for (_, sid, vals) in grid_rows {
        let Some(&s_idx) = sev_idx_by_rid.get(sid) else { continue };
        let Some(lid) = vals.get(&0).and_then(NativeVal::as_ref_id).map(|v| v as i64) else { continue };
        let Some(&l_idx) = like_idx_by_rid.get(&lid) else { continue };
        let Some(rr_id) = vals.get(&1).and_then(NativeVal::as_ref_id).map(|v| v as i64) else { continue };
        let Some(risk_id) = rank_id_by_rid.get(&rr_id) else { continue };
        cells[l_idx][s_idx] = risk_id.clone();
    }

    // The file holds one set of ratings for each consequence.
    let stages = vec![Named { id: "after".into(), name: "After safeguards".into() }];
    let matrix = Matrix {
        severities,
        likelihoods,
        risks,
        categories,
        stages,
        cells,
        severity_on_rows: false,
        locked: false,
        examples: false,
    };
    matrix.check().ok().map(|()| matrix)
}

/// PHA-Pro keeps each checklist in three tables: categories, the questions under them,
/// and the answers under those. Returns the checklists with every answer as last time's.
fn native_checklists(
    tables: &BTreeMap<String, NativeTable>,
    left_out: &mut Vec<(String, String)>,
) -> Vec<OldChecklist> {
    let rows = |id: &str| tables.get(id).map_or(&[][..], |t| &t.rows[..]);
    let words = |vals: &HashMap<usize, NativeVal>, col: usize| {
        strip_phapro_rich_text(vals.get(&col).map(NativeVal::as_str).unwrap_or(""))
    };
    // An answer picked from the file's Yes / No list points at a row of table 28.
    let picks: HashMap<u64, String> = rows("28")
        .iter()
        .map(|(rid, _, vals)| (*rid as u64, [words(vals, 1), words(vals, 0)]))
        .filter_map(|(rid, names)| names.into_iter().find(|n| !n.is_empty()).map(|n| (rid, n)))
        .collect();
    let mut found = Vec::new();
    for (title, categories, questions, answers) in
        [("Facility Siting", "26", "27", "34"), ("Human Factors", "39", "40", "41")]
    {
        let mut last: HashMap<i64, LastAnswer> = HashMap::new();
        for (_, question, vals) in rows(answers) {
            let mut cols: Vec<usize> = vals.keys().copied().collect();
            cols.sort_unstable();
            let picked = cols.iter().filter_map(|c| vals[c].as_ref_id()).find_map(|id| picks.get(&id).cloned());
            let mut texts = picked.into_iter().chain(cols.iter().map(|c| words(vals, *c)).filter(|t| !t.is_empty()));
            let Some(answer) = texts.next() else { continue };
            let comment = texts.collect::<Vec<_>>().join("; ");
            // A question answered more than once keeps every answer.
            let kept = last.entry(*question).or_default();
            for (to, text) in [(&mut kept.answer, answer), (&mut kept.comment, comment)] {
                if !to.is_empty() && !text.is_empty() {
                    to.push_str("; ");
                }
                to.push_str(&text);
            }
        }
        let names: HashMap<i64, String> = rows(categories)
            .iter()
            .map(|(rid, _, vals)| (*rid, words(vals, 0)))
            .filter(|(_, name)| !name.is_empty())
            .collect();
        let mut sections: Vec<String> = Vec::new();
        for (rid, _, _) in rows(categories) {
            if let Some(name) = names.get(rid)
                && !sections.contains(name)
            {
                sections.push(name.clone());
            }
        }
        let mut asked = Vec::new();
        for (rid, category, vals) in rows(questions) {
            let (mut prompt, last_time) = (words(vals, 0), last.remove(rid));
            if prompt.is_empty() {
                if last_time.is_none() {
                    continue;
                }
                prompt = "(no wording in the file)".into();
            }
            let section = names.get(category).cloned().unwrap_or_else(|| "General".into());
            if !sections.contains(&section) {
                sections.push(section.clone());
            }
            asked.push(OldQuestion::new(&section, &prompt, last_time));
        }
        for answer in last.into_values() {
            left_out.push((format!("{title} checklist answers without a question"), answer.answer));
        }
        if !asked.is_empty() {
            found.push(OldChecklist::new(title, sections, asked));
        }
    }
    found
}

pub(crate) fn read_native_phapro(bytes: &[u8]) -> Result<Source, String> {
    let body = extract_verified_contents(bytes)?;
    let tables = parse_native_numeric_tables(&body).map_err(|err| {
        format!(
            "This PHA-Pro study file could not be decoded ({err}). In PHA-Pro, export the worksheet to Word, Excel, \
             or XML and import that copy."
        )
    })?;

    let sev_by_id: HashMap<i64, String> = tables
        .get("1")
        .map(|t| {
            t.rows.iter().map(|(rid, _, v)| (*rid, clean(v.get(&2).map(NativeVal::as_str).unwrap_or("")))).collect()
        })
        .unwrap_or_default();
    let like_by_id: HashMap<i64, String> = tables
        .get("4")
        .map(|t| {
            t.rows.iter().map(|(rid, _, v)| (*rid, clean(v.get(&0).map(NativeVal::as_str).unwrap_or("")))).collect()
        })
        .unwrap_or_default();
    let cat_by_id: HashMap<i64, String> = tables
        .get("13")
        .map(|t| {
            t.rows.iter().map(|(rid, _, v)| (*rid, clean(v.get(&0).map(NativeVal::as_str).unwrap_or("")))).collect()
        })
        .unwrap_or_default();
    let rank_by_id: HashMap<i64, String> = tables
        .get("14")
        .map(|t| {
            t.rows.iter().map(|(rid, _, v)| (*rid, clean(v.get(&1).map(NativeVal::as_str).unwrap_or("")))).collect()
        })
        .unwrap_or_default();
    // PHA-Pro numbers recommendations by their place in this list; the file holds no number.
    let rec_by_id: HashMap<i64, (usize, String)> = tables
        .get("25")
        .map(|t| {
            t.rows
                .iter()
                .enumerate()
                .map(|(i, (rid, _, v))| {
                    (*rid, (i + 1, strip_phapro_rich_text(v.get(&0).map(NativeVal::as_str).unwrap_or(""))))
                })
                .collect()
        })
        .unwrap_or_default();
    let draw_by_id: HashMap<i64, String> = tables
        .get("10")
        .map(|t| {
            t.rows.iter().map(|(rid, _, v)| (*rid, clean(v.get(&0).map(NativeVal::as_str).unwrap_or("")))).collect()
        })
        .unwrap_or_default();

    let mut risk_grid: HashMap<(String, String), String> = HashMap::new();
    if let Some(t2) = tables.get("2") {
        for (_, sid, vals) in &t2.rows {
            if let (Some(s_code), Some(lid), Some(rr_id)) = (
                sev_by_id.get(sid),
                vals.get(&0).and_then(NativeVal::as_ref_id).map(|v| v as i64),
                vals.get(&1).and_then(NativeVal::as_ref_id).map(|v| v as i64),
            ) && let (Some(l_code), Some(r_code)) = (like_by_id.get(&lid), rank_by_id.get(&rr_id))
            {
                risk_grid.insert((s_code.clone(), l_code.clone()), r_code.clone());
            }
        }
    }

    let mut node_drawings: HashMap<i64, Vec<String>> = HashMap::new();
    if let Some(t47) = tables.get("47") {
        for (_, nid, vals) in &t47.rows {
            if let Some(did) = vals.get(&0).and_then(NativeVal::as_ref_id).map(|v| v as i64)
                && let Some(num) = draw_by_id.get(&did)
                && !num.is_empty()
            {
                node_drawings.entry(*nid).or_default().push(num.clone());
            }
        }
    }

    let mut conseq_sgs: HashMap<i64, Vec<PhaItem>> = HashMap::new();
    if let Some(t50) = tables.get("50") {
        for (_, cid, vals) in &t50.rows {
            let text = strip_phapro_rich_text(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            if !text.is_empty() {
                conseq_sgs.entry(*cid).or_default().push(PhaItem { text, ..PhaItem::default() });
            }
        }
    }

    let mut conseq_rems: HashMap<i64, Vec<String>> = HashMap::new();
    if let Some(t54) = tables.get("54") {
        for (_, cid, vals) in &t54.rows {
            let text = strip_phapro_rich_text(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            if !text.is_empty() {
                conseq_rems.entry(*cid).or_default().push(text);
            }
        }
    }

    let mut conseq_recs: HashMap<i64, Vec<PhaItem>> = HashMap::new();
    let mut recs_used: HashSet<usize> = HashSet::new();
    if let Some(t53) = tables.get("53") {
        for (_, cid, vals) in &t53.rows {
            if let Some(rec_id) = vals.get(&0).and_then(NativeVal::as_ref_id).map(|v| v as i64)
                && let Some((number, text)) = rec_by_id.get(&rec_id)
                && !text.is_empty()
            {
                recs_used.insert(*number);
                conseq_recs.entry(*cid).or_default().push(PhaItem {
                    text: text.clone(),
                    number: number.to_string(),
                    ..PhaItem::default()
                });
            }
        }
    }

    // (category, severity, likelihood, risk_rank)
    let mut conseq_ratings: HashMap<i64, Vec<(String, String, String, String)>> = HashMap::new();
    if let Some(t52) = tables.get("52") {
        for (_, cid, vals) in &t52.rows {
            let l_code = vals
                .get(&0)
                .and_then(NativeVal::as_ref_id)
                .and_then(|id| like_by_id.get(&(id as i64)))
                .cloned()
                .unwrap_or_default();
            let s_code = vals
                .get(&1)
                .and_then(NativeVal::as_ref_id)
                .and_then(|id| sev_by_id.get(&(id as i64)))
                .cloned()
                .unwrap_or_default();
            let cat_code = vals
                .get(&2)
                .and_then(NativeVal::as_ref_id)
                .and_then(|id| cat_by_id.get(&(id as i64)))
                .cloned()
                .unwrap_or_default();
            let rr = if !s_code.is_empty() && !l_code.is_empty() {
                risk_grid.get(&(s_code.clone(), l_code.clone())).cloned().unwrap_or_default()
            } else {
                String::new()
            };
            conseq_ratings.entry(*cid).or_default().push((cat_code, s_code, l_code, rr));
        }
    }

    let mut cause_conseqs: HashMap<i64, Vec<(i64, String)>> = HashMap::new();
    if let Some(t51) = tables.get("51") {
        for (rid, pid, vals) in &t51.rows {
            let text = strip_phapro_rich_text(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            cause_conseqs.entry(*pid).or_default().push((*rid, text));
        }
    }

    let mut dev_causes: HashMap<i64, Vec<PhaScenario>> = HashMap::new();
    if let Some(t49) = tables.get("49") {
        for (rid, pid, vals) in &t49.rows {
            let cause_text = strip_phapro_rich_text(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            let cause_key = Some(format!("t49:{rid}"));
            let conseqs = cause_conseqs.get(rid).map(Vec::as_slice).unwrap_or(&[]);
            if conseqs.is_empty() {
                dev_causes.entry(*pid).or_default().push(PhaScenario {
                    cause: cause_text,
                    cause_key,
                    ..Default::default()
                });
            } else {
                for (cid, cons_text) in conseqs {
                    let sgs = conseq_sgs.get(cid).cloned().unwrap_or_default();
                    let recs = conseq_recs.get(cid).cloned().unwrap_or_default();
                    let rems = conseq_rems.get(cid).cloned().unwrap_or_default();
                    let ratings = conseq_ratings.get(cid).map(Vec::as_slice).unwrap_or(&[]);
                    let mut extra = Vec::new();
                    if !rems.is_empty() {
                        extra.push(("Remarks".into(), rems.join("; ")));
                    }
                    if ratings.is_empty() {
                        dev_causes.entry(*pid).or_default().push(PhaScenario {
                            cause: cause_text.clone(),
                            consequence: cons_text.clone(),
                            safeguards: sgs,
                            recommendations: recs,
                            cause_key: cause_key.clone(),
                            extra,
                            ..Default::default()
                        });
                    } else {
                        let (cat, sev, like, rr) = &ratings[0];
                        let category_ratings = if ratings.len() > 1 { ratings[1..].to_vec() } else { Vec::new() };
                        dev_causes.entry(*pid).or_default().push(PhaScenario {
                            cause: cause_text.clone(),
                            consequence: cons_text.clone(),
                            consequence_category: cat.clone(),
                            safeguards: sgs,
                            recommendations: recs,
                            severity_after: sev.clone(),
                            likelihood_after: like.clone(),
                            risk_after: rr.clone(),
                            category_ratings,
                            cause_key: cause_key.clone(),
                            extra,
                            ..Default::default()
                        });
                    }
                }
            }
        }
    }

    let mut node_devs: HashMap<i64, Vec<PhaDeviation>> = HashMap::new();
    if let Some(t48) = tables.get("48") {
        for (rid, pid, vals) in &t48.rows {
            let mut name = strip_phapro_rich_text(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            if name.is_empty() {
                let param = strip_phapro_rich_text(vals.get(&1).map(NativeVal::as_str).unwrap_or(""));
                let gw = strip_phapro_rich_text(vals.get(&2).map(NativeVal::as_str).unwrap_or(""));
                name = clean(&format!("{gw} {param}"));
            }
            let scenarios = dev_causes.remove(rid).unwrap_or_default();
            node_devs.entry(*pid).or_default().push(PhaDeviation { name, notes: Vec::new(), scenarios });
        }
    }

    let mut nodes = Vec::new();
    if let Some(t45) = tables.get("45") {
        for (rid, _, vals) in &t45.rows {
            let name = strip_phapro_rich_text(vals.get(&0).map(NativeVal::as_str).unwrap_or(""));
            let comment = strip_phapro_rich_text(vals.get(&1).map(NativeVal::as_str).unwrap_or(""));
            let design = strip_phapro_rich_text(vals.get(&2).map(NativeVal::as_str).unwrap_or(""));
            let mut fields = Vec::new();
            if let Some(drawings) = node_drawings.get(rid)
                && !drawings.is_empty()
            {
                fields.push((DRAWINGS.into(), drawings.join("; ")));
            }
            if !design.is_empty() {
                fields.push(("Design Conditions/Parameters".into(), design));
            }
            if !comment.is_empty() {
                fields.push(("Node comments".into(), comment));
            }
            let deviations = node_devs.remove(rid).unwrap_or_default();
            nodes.push(PhaNode { name, intent: String::new(), fields, deviations });
        }
    }

    if nodes.is_empty() {
        return Err("This PHA-Pro study file contained no study nodes that Hazwright could decode. In PHA-Pro, \
                    export the worksheet to Word, Excel, or XML and import that copy."
            .into());
    }

    let mut warnings = Vec::new();
    let mut left_out = Vec::new();
    let checklists = native_checklists(&tables, &mut left_out);
    let mut recs_unused: Vec<&(usize, String)> =
        rec_by_id.values().filter(|(number, text)| !text.is_empty() && !recs_used.contains(number)).collect();
    recs_unused.sort();
    for (number, text) in recs_unused {
        left_out.push(("Recommendations no consequence uses".into(), format!("{number}. {text}")));
    }
    if let Some(t7) = tables.get("7") {
        for (_, _, vals) in &t7.rows {
            let parts: Vec<String> = [3usize, 0, 4, 1, 2]
                .into_iter()
                .filter_map(|i| vals.get(&i).map(|v| strip_phapro_rich_text(v.as_str())).filter(|s| !s.is_empty()))
                .collect();
            if !parts.is_empty() {
                left_out.push(("Team members".into(), parts.join(" — ")));
            }
        }
    }

    // Report all other non-empty user/study tables (sessions, etc.) in `left_out`
    // so nothing in the `.pha` file is omitted silently.
    const IMPORTED_TABLES: &[&str] = &[
        "1", "2", "4", "10", "13", "14", "25", "26", "27", "34", "39", "40", "41", "45", "47", "48", "49", "50", "51",
        "52", "53", "54",
    ];
    const LOOKUP_TABLES: &[&str] = &["5", "20", "21", "24", "28", "38"];
    let mut unimported_study_tables = 0usize;
    for (tid, table) in &tables {
        let count = table.rows.len();
        if count == 0 || tid == "7" || IMPORTED_TABLES.contains(&tid.as_str()) || LOOKUP_TABLES.contains(&tid.as_str())
        {
            continue;
        }
        unimported_study_tables += 1;
        let (group, desc) = match tid.as_str() {
            "6" | "8" | "9" => ("Sessions / study metadata (not imported)", "Study session / attendance table"),
            _ => ("Other PHA-Pro tables (not imported)", "Unmapped study table"),
        };
        let sample = table
            .rows
            .iter()
            .find_map(|(_, _, vals)| {
                let mut keys: Vec<usize> = vals.keys().copied().collect();
                keys.sort_unstable();
                keys.into_iter()
                    .filter_map(|k| vals.get(&k))
                    .map(|v| strip_phapro_rich_text(v.as_str()))
                    .find(|s| !s.is_empty())
            })
            .map(|s| {
                let clipped: String = s.chars().take(60).collect();
                if s.chars().count() > 60 {
                    format!(" — e.g. \"{clipped}…\"")
                } else {
                    format!(" — e.g. \"{clipped}\"")
                }
            })
            .unwrap_or_default();
        left_out.push((
            group.into(),
            format!("{desc} (table {tid}): {} {}{sample}", count, if count == 1 { "entry" } else { "entries" }),
        ));
    }
    if unimported_study_tables > 0 {
        warnings.push(
            "Some PHA-Pro tables (such as sessions or other non-HAZOP sections) were not imported and are listed in the \
             import report."
                .into(),
        );
    }

    let mut notes =
        vec![format!("Decoded native PHA-Pro /CONTENTS stream ({} tables, checksum verified).", tables.len())];
    let matrix = build_native_matrix(&tables, &native_severity_headings(&body), &mut notes);
    if let Some(ref m) = matrix {
        notes.push(format!(
            "Imported {}×{} risk matrix with {} consequence categories and {} risk ranks.",
            m.severities.len(),
            m.likelihoods.len(),
            m.categories.len(),
            m.risks.len()
        ));
    }

    // Warn explicitly whenever an expected core HAZOP table is missing from the file.
    for (tid, label) in [
        ("48", "Deviations"),
        ("49", "Causes"),
        ("51", "Consequences"),
        ("50", "Safeguards"),
        ("53", "Recommendations"),
        ("52", "Risk Ratings"),
    ] {
        if !tables.contains_key(tid) {
            let msg = format!(
                "Expected PHA-Pro HAZOP table \"{label}\" (table {tid}) was not found in this file; \
                 if this template stores {label} differently, export to Word or Excel from PHA-Pro to verify."
            );
            notes.push(msg.clone());
            warnings.push(msg);
        }
    }

    let study = PhaProStudy { matrix, nodes, lopa_sheets: Vec::new(), checklists };
    Ok(Source::PhaPro(Box::new(PhaProData {
        format: "PHA-Pro study (.pha)",
        payload: PhaProPayload::Structured(Box::new(study)),
        warnings,
        notes,
        left_out,
    })))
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

pub(crate) fn read_jet(bytes: &[u8], stem: &str) -> Result<Source, String> {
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

    Err("Structured Jet/ACE tables could not be read from this PHA-Pro database (it may be empty, encrypted, or \
         damaged). Export the worksheets to Word, Excel, or XML from PHA-Pro and import that copy."
        .into())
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

pub(crate) fn read_zip(bytes: Vec<u8>, stem: &str) -> Result<Source, String> {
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
            let mut source = read_jet(&buf, stem)?;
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
    collect_xml_libraries(root, &mut sg_lib, &mut rec_lib, &mut left_out);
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

fn collect_xml_libraries(
    el: &XmlNode,
    sg_lib: &mut HashMap<String, PhaItem>,
    rec_lib: &mut HashMap<String, PhaItem>,
    left_out: &mut Vec<(String, String)>,
) {
    match el.name.to_ascii_lowercase().as_str() {
        "safeguards" | "safeguardlibrary" | "existing_safeguards" => {
            for c in &el.children {
                let id = c.field(&["ID", "SafeguardID", "id", "key"]);
                if !id.is_empty() {
                    sg_lib.insert(id, xml_to_item(c, true, left_out));
                }
            }
        }
        "recommendations" | "recommendationlibrary" | "actions" => {
            for c in &el.children {
                let id = c.field(&["ID", "RecommendationID", "RecID", "id", "key"]);
                if !id.is_empty() {
                    rec_lib.insert(id, xml_to_item(c, false, left_out));
                }
            }
        }
        _ => {
            for c in &el.children {
                if !matches!(
                    c.name.to_ascii_lowercase().as_str(),
                    "node" | "nodes" | "deviation" | "cause" | "consequence"
                ) {
                    collect_xml_libraries(c, sg_lib, rec_lib, left_out);
                }
            }
        }
    }
}

fn record_unknown_xml_children(el: &XmlNode, known: &[&str], left_out: &mut Vec<(String, String)>) {
    for child in &el.children {
        if !known.iter().any(|k| child.name.eq_ignore_ascii_case(k)) {
            let summary = child.summary();
            if !summary.is_empty() {
                left_out.push((format!("Unrecognized XML element <{}>", child.name), summary));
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
        "node" | "studynode" | "processnode" => study.nodes.push(parse_xml_node(el, sg_lib, rec_lib, left_out)),
        "deviation" | "nodedeviation" => {
            if study.nodes.is_empty() {
                study.nodes.push(PhaNode { name: stem.to_owned(), ..Default::default() });
            }
            study.nodes.last_mut().unwrap().deviations.push(parse_xml_deviation(el, sg_lib, rec_lib, left_out));
        }
        "cause" | "scenario" => {
            if study.nodes.is_empty() {
                study.nodes.push(PhaNode { name: stem.to_owned(), ..Default::default() });
            }
            let node = study.nodes.last_mut().unwrap();
            if node.deviations.is_empty() {
                node.deviations.push(PhaDeviation { name: "Not stated".into(), ..Default::default() });
            }
            node.deviations.last_mut().unwrap().scenarios.extend(parse_xml_cause(el, sg_lib, rec_lib, left_out));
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

fn parse_xml_node(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
    left_out: &mut Vec<(String, String)>,
) -> PhaNode {
    const KNOWN: &[&str] = &[
        "name",
        "description",
        "nodename",
        "nodedescription",
        "title",
        "node",
        "number",
        "intent",
        "intention",
        "designintent",
        "design_intent",
        "boundary",
        "boundaries",
        "designconditions",
        "design_conditions",
        "designconditionsparameters",
        "operatingconditions",
        "operating_conditions",
        "drawings",
        "drawing",
        "drawingreference",
        "pid",
        "p_id",
        "comments",
        "comment",
        "notes",
        "nodecomments",
        "equipmentid",
        "deviation",
        "nodedeviation",
        "deviations",
        "cause",
        "scenario",
    ];
    let name = leaf_or_field(el, &["Name", "Description", "NodeName", "NodeDescription", "Title", "Node", "Number"]);
    let intent = el.field(&["Intent", "Intention", "DesignIntent", "Design_Intent"]);
    let fields = [
        ("Boundary", &["Boundary", "Boundaries"][..]),
        ("Design conditions", &["DesignConditions", "Design_Conditions", "DesignConditionsParameters"]),
        ("Operating conditions", &["OperatingConditions", "Operating_Conditions"]),
        ("Drawings", &["Drawings", "Drawing", "DrawingReference", "PID", "P_ID"]),
        ("Node comments", &["Comments", "Comment", "Notes", "NodeComments"]),
        ("Equipment", &["EquipmentID"]),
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
            "deviation" | "nodedeviation" => deviations.push(parse_xml_deviation(child, sg_lib, rec_lib, left_out)),
            "deviations" => child
                .children
                .iter()
                .filter(|g| matches!(g.name.to_ascii_lowercase().as_str(), "deviation" | "nodedeviation"))
                .for_each(|g| deviations.push(parse_xml_deviation(g, sg_lib, rec_lib, left_out))),
            "cause" | "scenario" => direct_causes.extend(parse_xml_cause(child, sg_lib, rec_lib, left_out)),
            _ => {}
        }
    }
    record_unknown_xml_children(el, KNOWN, left_out);
    if !direct_causes.is_empty() {
        deviations.push(PhaDeviation { name: "Not stated".into(), scenarios: direct_causes, ..Default::default() });
    }
    PhaNode { name, intent, fields, deviations }
}

fn parse_xml_deviation(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
    left_out: &mut Vec<(String, String)>,
) -> PhaDeviation {
    const KNOWN: &[&str] = &[
        "name",
        "deviation",
        "description",
        "title",
        "number",
        "guideword",
        "guide_word",
        "parameter",
        "processparameter",
        "comments",
        "comment",
        "notes",
        "designintent",
        "cause",
        "scenario",
        "initiatingevent",
        "causes",
        "scenarios",
        "consequence",
    ];
    let mut name = el.field(&["Name", "Deviation", "Description", "Title"]);
    let (gw, param) =
        (el.field(&["GuideWord", "Guide_Word", "Guideword"]), el.field(&["Parameter", "ProcessParameter"]));
    if name.is_empty() && (!gw.is_empty() || !param.is_empty()) {
        name = format!("{gw} {param}").trim().to_owned();
    } else if name.is_empty() && el.children.is_empty() {
        name = el.text.trim().to_owned();
    }
    let comment = el.field(&["Comments", "Comment", "Notes", "DesignIntent"]);
    let notes = if comment.is_empty() { Vec::new() } else { vec![comment] };
    let mut scenarios = Vec::new();
    for child in &el.children {
        match child.name.to_ascii_lowercase().as_str() {
            "cause" | "scenario" | "initiatingevent" => {
                scenarios.extend(parse_xml_cause(child, sg_lib, rec_lib, left_out))
            }
            "causes" | "scenarios" => {
                child.children.iter().for_each(|g| scenarios.extend(parse_xml_cause(g, sg_lib, rec_lib, left_out)))
            }
            "consequence" => scenarios.push(parse_xml_consequence("", child, sg_lib, rec_lib, left_out)),
            _ => {}
        }
    }
    record_unknown_xml_children(el, KNOWN, left_out);
    PhaDeviation { name, notes, scenarios }
}

fn collect_xml_items<'a>(
    children: &'a [XmlNode],
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
    left_out: &mut Vec<(String, String)>,
) -> (Vec<&'a XmlNode>, Vec<PhaItem>, Vec<PhaItem>) {
    let (mut cons, mut sgs, mut recs) = (Vec::new(), Vec::new(), Vec::new());
    for child in children {
        match child.name.to_ascii_lowercase().as_str() {
            "consequence" | "effect" => cons.push(child),
            "consequences" | "effects" => cons.extend(child.children.iter()),
            "safeguard" | "control" | "ipl" => push_xml_item(child, true, sg_lib, &mut sgs, left_out),
            "safeguards" | "controls" | "ipls" => {
                child.children.iter().for_each(|g| push_xml_item(g, true, sg_lib, &mut sgs, left_out))
            }
            "recommendation" | "hazoprecommendation" | "action" | "actionitem" => {
                push_xml_item(child, false, rec_lib, &mut recs, left_out)
            }
            "recommendations" | "actions" | "actionitems" => {
                child.children.iter().for_each(|g| push_xml_item(g, false, rec_lib, &mut recs, left_out))
            }
            _ => {}
        }
    }
    (cons, sgs, recs)
}

fn xml_scenario_with_risks(
    el: &XmlNode,
    cause: String,
    consequence: String,
    left_out: &mut Vec<(String, String)>,
) -> PhaScenario {
    const RISK_KNOWN: &[&str] = &["severity", "likelihood", "riskranking"];
    let nested = |group: &str, key: &str| {
        el.children.iter().find(|c| c.name.eq_ignore_ascii_case(group)).map(|g| g.field(&[key])).unwrap_or_default()
    };
    let mut sc = PhaScenario {
        cause,
        consequence,
        severity_before: el.field(&["InitialSeverity", "SeverityBefore", "UnmitigatedSeverity", "S_Before"]),
        likelihood_before: el.field(&["InitialLikelihood", "LikelihoodBefore", "UnmitigatedLikelihood", "L_Before"]),
        risk_before: el.field(&["InitialRisk", "RiskBefore", "UnmitigatedRisk", "RR_Before"]),
        severity_after: el.field(&["Severity", "ResidualSeverity", "MitigatedSeverity", "S"]),
        likelihood_after: el.field(&["Likelihood", "ResidualLikelihood", "MitigatedLikelihood", "L"]),
        risk_after: el.field(&["Risk", "RiskRank", "ResidualRisk", "MitigatedRisk", "RR"]),
        ..Default::default()
    };
    for (slot, group, key) in [
        (&mut sc.severity_before, "BeforeRiskReduction", "Severity"),
        (&mut sc.likelihood_before, "BeforeRiskReduction", "Likelihood"),
        (&mut sc.risk_before, "BeforeRiskReduction", "RiskRanking"),
        (&mut sc.severity_after, "AfterRiskReduction", "Severity"),
        (&mut sc.likelihood_after, "AfterRiskReduction", "Likelihood"),
        (&mut sc.risk_after, "AfterRiskReduction", "RiskRanking"),
    ] {
        if slot.is_empty() {
            *slot = nested(group, key);
        }
    }
    for group in ["BeforeRiskReduction", "AfterRiskReduction"] {
        if let Some(g) = el.children.iter().find(|c| c.name.eq_ignore_ascii_case(group)) {
            record_unknown_xml_children(g, RISK_KNOWN, left_out);
        }
    }
    sc
}

const RISK_FIELD_TAGS: &[&str] = &[
    "initialseverity",
    "severitybefore",
    "unmitigatedseverity",
    "s_before",
    "initiallikelihood",
    "likelihoodbefore",
    "unmitigatedlikelihood",
    "l_before",
    "initialrisk",
    "riskbefore",
    "unmitigatedrisk",
    "rr_before",
    "severity",
    "residualseverity",
    "mitigatedseverity",
    "s",
    "likelihood",
    "residuallikelihood",
    "mitigatedlikelihood",
    "l",
    "risk",
    "riskrank",
    "residualrisk",
    "mitigatedrisk",
    "rr",
    "beforeriskreduction",
    "afterriskreduction",
];

const ITEM_CONTAINER_TAGS: &[&str] = &[
    "consequence",
    "effect",
    "consequences",
    "effects",
    "safeguard",
    "control",
    "ipl",
    "safeguards",
    "controls",
    "ipls",
    "recommendation",
    "hazoprecommendation",
    "action",
    "actionitem",
    "recommendations",
    "actions",
    "actionitems",
];

fn parse_xml_cause(
    el: &XmlNode,
    sg_lib: &HashMap<String, PhaItem>,
    rec_lib: &HashMap<String, PhaItem>,
    left_out: &mut Vec<(String, String)>,
) -> Vec<PhaScenario> {
    let cause_text = leaf_or_field(el, &["Description", "Cause", "Name", "Text", "Title"]);
    let freq = el.field(&["Frequency", "Freq", "InitiatingFrequency"]);
    let cause_cat = el.field(&["CauseCategory"]);
    let lopa_flag = el.field(&["IsThereLOPAScenario"]);
    let (consequence_els, cause_sgs, cause_recs) = collect_xml_items(&el.children, sg_lib, rec_lib, left_out);

    let known: Vec<&str> = [
        "description",
        "cause",
        "name",
        "text",
        "title",
        "number",
        "frequency",
        "freq",
        "initiatingfrequency",
        "causecategory",
        "istherelopascenario",
        "consequencecategory",
    ]
    .into_iter()
    .chain(ITEM_CONTAINER_TAGS.iter().copied())
    .chain(RISK_FIELD_TAGS.iter().copied())
    .collect();
    record_unknown_xml_children(el, &known, left_out);

    if consequence_els.is_empty() {
        let mut sc = xml_scenario_with_risks(el, cause_text, el.field(&["Consequence", "Effect"]), left_out);
        sc.consequence_category = el.field(&["ConsequenceCategory"]);
        (sc.safeguards, sc.recommendations) = (cause_sgs, cause_recs);
        if !freq.is_empty() {
            sc.extra.push(("Cause frequency".into(), freq));
        }
        if !cause_cat.is_empty() {
            sc.extra.push(("Cause category".into(), cause_cat));
        }
        if !lopa_flag.is_empty() && !lopa_flag.eq_ignore_ascii_case("false") && lopa_flag != "0" {
            sc.extra.push(("LOPA scenario".into(), lopa_flag));
        }
        return vec![sc];
    }
    let cause_key = {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT_XML_CAUSE: AtomicU64 = AtomicU64::new(1);
        Some(format!("xml:{}", NEXT_XML_CAUSE.fetch_add(1, Ordering::Relaxed)))
    };
    consequence_els
        .into_iter()
        .map(|cons_el| {
            let mut sc = parse_xml_consequence(&cause_text, cons_el, sg_lib, rec_lib, left_out);
            sc.cause_key.clone_from(&cause_key);
            sc.safeguards.extend(cause_sgs.iter().cloned());
            sc.recommendations.extend(cause_recs.iter().cloned());
            if !freq.is_empty() {
                sc.extra.push(("Cause frequency".into(), freq.clone()));
            }
            if !cause_cat.is_empty() {
                sc.extra.push(("Cause category".into(), cause_cat.clone()));
            }
            if !lopa_flag.is_empty() && !lopa_flag.eq_ignore_ascii_case("false") && lopa_flag != "0" {
                sc.extra.push(("LOPA scenario".into(), lopa_flag.clone()));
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
    left_out: &mut Vec<(String, String)>,
) -> PhaScenario {
    let cons_text = leaf_or_field(el, &["Description", "Consequence", "Name", "Text", "Title"]);
    let (_, safeguards, recommendations) = collect_xml_items(&el.children, sg_lib, rec_lib, left_out);
    let mut sc = xml_scenario_with_risks(el, cause_text.to_owned(), cons_text, left_out);
    (sc.safeguards, sc.recommendations) = (safeguards, recommendations);
    sc.consequence_category = el.field(&["ConsequenceCategory", "Category", "ConsequenceType", "Type"]);
    let comments = el.field(&["Comments", "Comment", "Notes"]);
    if !comments.is_empty() {
        sc.extra.push(("Comments".into(), comments));
    }
    let known: Vec<&str> = [
        "description",
        "consequence",
        "name",
        "text",
        "title",
        "number",
        "consequencecategory",
        "category",
        "consequencetype",
        "type",
        "comments",
        "comment",
        "notes",
    ]
    .into_iter()
    .chain(ITEM_CONTAINER_TAGS.iter().copied())
    .chain(RISK_FIELD_TAGS.iter().copied())
    .collect();
    record_unknown_xml_children(el, &known, left_out);
    sc
}

fn push_xml_item(
    el: &XmlNode,
    is_sg: bool,
    lib: &HashMap<String, PhaItem>,
    out: &mut Vec<PhaItem>,
    left_out: &mut Vec<(String, String)>,
) {
    let ref_id = el.field(&["IDRef", "RefID", "SafeguardID", "RecommendationID", "RecID"]);
    if !ref_id.is_empty()
        && let Some(item) = lib.get(&ref_id)
    {
        out.push(item.clone());
        return;
    }
    let item = xml_to_item(el, is_sg, left_out);
    if !item.text.is_empty() {
        out.push(item);
    }
}

fn xml_to_item(el: &XmlNode, is_sg: bool, left_out: &mut Vec<(String, String)>) -> PhaItem {
    let keys: &[&str] = if is_sg {
        &["Description", "Safeguard", "Name", "Text", "Title"]
    } else {
        &["Description", "Recommendation", "Recommendations", "Action", "Name", "Text", "Title"]
    };
    let mut text = el.field(keys);
    if text.is_empty() && !el.text.trim().is_empty() {
        text = el.text.trim().to_owned();
    }
    let pairs: &[(&str, &[&str])] = if is_sg {
        &[
            ("category", &["SafeguardCategory", "Category"]),
            ("type", &["Type", "SafeguardType"]),
            ("IPL", &["IsIPL", "IPL"]),
            ("PFD", &["PFD", "Pfd"]),
            ("tag", &["Tag", "EquipmentTag"]),
        ]
    } else {
        &[
            ("responsible", &["Responsible", "Responsibility", "Owner", "AssignedTo", "ResponsibleParty"]),
            ("priority", &["Priority", "RecommendationPriority"]),
            ("status", &["Status", "RecommendationStatus"]),
            ("category", &["RecommendationCategory", "Category"]),
            ("percent complete", &["PercentComplete"]),
            ("actions taken", &["ActionsTaken"]),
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
    let mut known: Vec<&str> =
        vec!["id", "key", "number", "idref", "refid", "safeguardid", "recommendationid", "recid"];
    known.extend(keys.iter().copied());
    for (_, k) in pairs {
        known.extend(k.iter().copied());
    }
    record_unknown_xml_children(el, &known, left_out);
    PhaItem { text, details, ..PhaItem::default() }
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
            let item = PhaItem { text, details, ..PhaItem::default() };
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
                consequence_category: cat,
                safeguards: take_items(&sg_by_parent, &mut sg_used, &id),
                recommendations: take_items(&rec_by_parent, &mut rec_used, &id),
                severity_before: resolve(cell(row, sb)),
                likelihood_before: resolve(cell(row, lb)),
                risk_before: resolve(cell(row, rb)),
                severity_after: resolve(cell(row, sa)),
                likelihood_after: resolve(cell(row, la)),
                risk_after: resolve(cell(row, ra)),
                category_ratings: Vec::new(),
                cause_key: None,
                extra: Vec::new(),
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
        for (ri, row) in rt.rows.iter().enumerate() {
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
            let cause_key = Some(format!("rel:{id}:{ri}"));
            let (cause_sgs, cause_recs) =
                (take_items(&sg_by_parent, &mut sg_used, &id), take_items(&rec_by_parent, &mut rec_used, &id));
            let scenarios = if let Some(linked) = cons_by_parent.get(&id) {
                used_cons_parents.insert(id);
                linked
                    .iter()
                    .map(|base| {
                        let mut sc = base.clone();
                        sc.cause_key.clone_from(&cause_key);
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
                    cause_key,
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

pub(crate) fn read_unknown_phapro(bytes: &[u8], ext: &str) -> Result<Source, String> {
    if bytes.len() < 32 {
        return Err(format!("That .{ext} file is truncated or damaged ({} bytes) and could not be read.", bytes.len()));
    }
    Err(format!(
        "That .{ext} file did not match a readable structured Jet, SQLite, XML, or ZIP PHA-Pro format. \
         Export the worksheets to Word, Excel, or XML from PHA-Pro and import that copy."
    ))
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

    let active_matrix = study.matrix.as_ref().unwrap_or(matrix);
    let before_stage =
        (active_matrix.stages.len() > 1).then(|| active_matrix.stages.first().map(|s| s.id.as_str())).flatten();
    let after_stage = active_matrix.stages.get(1).or(active_matrix.stages.first()).map(|s| s.id.as_str());
    let first_cat = active_matrix.categories.first().map(|c| c.id.as_str());

    for (ni, node) in study.nodes.iter().enumerate() {
        let node_name = if node.name.trim().is_empty() { format!("Node {}", ni + 1) } else { node.name.clone() };
        let mut node_rec = Record::new(Kind::Node, None, &clean(&node_name));
        node_rec.detail = clean(&node.intent);
        let node_id = build.add(node_rec);
        for (label, value) in &node.fields {
            if !value.trim().is_empty() {
                let key = if [DRAWINGS, "Drawings"].contains(&label.as_str()) {
                    let (id, name) = drawing_box(base_hazop);
                    node_fields.key(&id, &name)
                } else {
                    node_fields.by_name("phapro_node", label)
                };
                build.value(&node_id, &key, value);
            }
        }
        for dev in &node.deviations {
            let dev_name = if dev.name.trim().is_empty() { "Not stated" } else { &dev.name };
            let dev_id = build.add(Record::new(Kind::Deviation, Some(&node_id), &clean(dev_name)));
            let mut first_scenario = None;
            let mut last_cause: Option<(Option<String>, String)> = None;
            for sc in &dev.scenarios {
                let reuse_cause = last_cause.as_ref().and_then(|(last_key, cause_id)| {
                    let same = (sc.cause_key.is_some() && sc.cause_key == *last_key)
                        || (sc.cause_key.is_none() && sc.cause.trim().is_empty());
                    same.then(|| cause_id.clone())
                });
                let cause_id = match reuse_cause {
                    Some(id) => id,
                    None => {
                        let id = build.new_cause(&dev_id, &sc.cause);
                        last_cause = Some((sc.cause_key.clone(), id.clone()));
                        id
                    }
                };
                let sc_id = build.consequence(&cause_id, &sc.consequence);
                first_scenario.get_or_insert_with(|| sc_id.clone());
                for (items, kind, id, label) in [
                    (&sc.safeguards, Kind::Safeguard, "sg_details", "Safeguard details"),
                    (&sc.recommendations, Kind::Recommendation, "rec_details", "Recommendation details"),
                ] {
                    for item in items {
                        if !item.text.trim().is_empty() {
                            if let Some(id) = build.item(&sc_id, kind, &item.text)
                                && !item.number.is_empty()
                            {
                                build.previous_number(&id, &item.number);
                            }
                            if !item.details.is_empty() {
                                let key = columns.key(id, label);
                                build.value(&sc_id, &key, &format!("{}: {}", item.text, item.details.join(", ")));
                            }
                        }
                    }
                }
                let match_category = |raw: &str| -> Option<&str> {
                    if raw.trim().is_empty() {
                        return None;
                    }
                    let key = match_key(raw);
                    if key.is_empty() {
                        return None;
                    }
                    active_matrix
                        .categories
                        .iter()
                        .find(|c| {
                            let name = match_key(&c.name);
                            name.strip_prefix(&key).is_some_and(|rest| rest.is_empty() || rest.starts_with(':'))
                        })
                        .map(|c| c.id.as_str())
                };
                let matched_cat = match_category(&sc.consequence_category);
                if !sc.consequence_category.trim().is_empty() && matched_cat.is_none() {
                    let key = columns.by_name("phapro", "Consequence category");
                    build.value(&sc_id, &key, &sc.consequence_category);
                }
                let sev_cat = matched_cat.or(first_cat);
                for (value, is_sev, stage_id, fallback_label) in [
                    (&sc.severity_before, true, before_stage, "Severity before, in PHA-Pro"),
                    (&sc.likelihood_before, false, before_stage, "Likelihood before, in PHA-Pro"),
                    (&sc.severity_after, true, after_stage, "Severity, in PHA-Pro"),
                    (&sc.likelihood_after, false, after_stage, "Likelihood, in PHA-Pro"),
                ] {
                    if value.trim().is_empty() {
                        continue;
                    }
                    let levels = if is_sev { &active_matrix.severities } else { &active_matrix.likelihoods };
                    let target_key = match (stage_id, is_sev, sev_cat) {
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
                for (cat, sev, like, rr) in &sc.category_ratings {
                    let cat_id = match_category(cat);
                    if !cat.trim().is_empty() && cat_id.is_none() {
                        let key = columns.by_name("phapro", "Consequence category");
                        build.value(&sc_id, &key, cat);
                    }
                    if !sev.trim().is_empty() {
                        let target_key = match (after_stage, cat_id) {
                            (Some(st), Some(cid)) => Some(format!("risk.{st}.s.{cid}")),
                            _ => None,
                        };
                        if let (Some(k), Some(lvl)) = (target_key, matching_level(sev, &active_matrix.severities)) {
                            build.get(&sc_id).values.insert(k, lvl);
                        } else {
                            let key = columns.by_name("phapro", "Severity, in PHA-Pro");
                            let fallback = if cat.trim().is_empty() { sev.clone() } else { format!("{cat}: {sev}") };
                            build.value(&sc_id, &key, &fallback);
                        }
                    }
                    if !like.trim().is_empty()
                        && let (Some(st), Some(lvl)) = (after_stage, matching_level(like, &active_matrix.likelihoods))
                    {
                        let l_key = format!("risk.{st}.l");
                        let existing_idx = build
                            .get(&sc_id)
                            .values
                            .get(&l_key)
                            .and_then(|cur| active_matrix.likelihoods.iter().position(|l| l.id == *cur));
                        let new_idx = active_matrix.likelihoods.iter().position(|l| l.id == lvl);
                        if existing_idx.is_none() || new_idx > existing_idx {
                            build.get(&sc_id).values.insert(l_key, lvl);
                        }
                    }
                    if !rr.trim().is_empty() {
                        let key = columns.key("risk_after_phapro", "Risk rank, in PHA-Pro");
                        build.value(&sc_id, &key, rr);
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

    let hazop = merge_hazop_extras(base_hazop, columns.0, node_fields.0, review_column, false);
    build.settle_cause_side(&hazop);
    build.settle_previous_numbers();
    let records = build.records;
    report.counts = crate::count(&records);
    report.counts.checklists = study.checklists.len();
    report.counts.questions = study.checklists.iter().map(|c| c.questions.len()).sum();
    let lopa = (report.counts.lopa > 0).then(|| LopaSetup { checks: imported_lopa_checks(), ..base_lopa.clone() });
    let imported = Imported {
        matrix: study.matrix.clone(),
        hazop: Some(hazop),
        lopa,
        checklists: study.checklists.clone(),
        records,
    };
    Outcome { imported, report }
}
