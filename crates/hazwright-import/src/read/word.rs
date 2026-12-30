//! Word documents. A .docx is a zip holding XML; only the body text is read.

use std::io::{Cursor, Read};

use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;

use super::{Source, Table};

/// The most a document may unpack to. A small zip can otherwise unpack to gigabytes.
const LARGEST_XML: u64 = 100_000_000;

pub fn read(bytes: Vec<u8>) -> Result<Source, String> {
    let damaged = || "The Word document could not be read.".to_owned();
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| damaged())?;
    let mut notes = Vec::new();
    if archive.file_names().flatten().any(|name| name == "word/comments.xml") {
        notes.push("The document has comments. They are not imported.".to_owned());
    }
    notes.push("Page headers, footers, footnotes, pictures and list numbers are not read from Word files.".into());
    let mut xml_bytes = Vec::new();
    archive
        .by_name("word/document.xml")
        .map_err(|_| damaged())?
        .take(LARGEST_XML + 1)
        .read_to_end(&mut xml_bytes)
        .map_err(|_| damaged())?;
    if xml_bytes.len() as u64 > LARGEST_XML {
        return Err("The Word document unpacks to more than 100 MB, which is too large to import safely.".into());
    }
    let xml = String::from_utf8(xml_bytes).map_err(|_| damaged())?;
    if xml.contains("<w:ins ") || xml.contains("<w:del ") {
        notes.push(
            "The document has tracked changes. They were read as if accepted: added words in, deleted words out."
                .into(),
        );
    }
    let tables = tables(&xml).map_err(|_| damaged())?;
    Ok(Source::Tables { format: "Word document", tables, document: true, notes, hazwright: false })
}

#[derive(Default)]
struct Building {
    rows: Vec<Vec<String>>,
    row: Vec<String>,
    cell: Vec<String>,
    /// How many columns the current cell covers, and whether it continues the one above.
    span: usize,
    continues: bool,
}

/// Walks the body once. Paragraphs between tables are kept as one-cell rows at the
/// top of the next table, because that is where "Node: ..." headings usually are.
fn tables(xml: &str) -> Result<Vec<Table>, quick_xml::Error> {
    let mut reader = Reader::from_str(xml);
    let mut done: Vec<Table> = Vec::new();
    let mut open: Vec<Building> = Vec::new();
    let mut before: Vec<Vec<String>> = Vec::new();
    let mut paragraph = String::new();
    let mut in_text = false;
    loop {
        match reader.read_event()? {
            Event::Start(tag) => match tag.local_name().as_ref() {
                // A text box is stored twice, the second time for old programs.
                "Fallback" => {
                    reader.read_to_end(tag.name())?;
                }
                "tbl" => open.push(Building::default()),
                "tc" => {
                    if let Some(table) = open.last_mut() {
                        table.span = 1;
                        table.continues = false;
                    }
                }
                "t" => in_text = true,
                _ => property(&tag, open.last_mut()),
            },
            Event::Empty(tag) => match tag.local_name().as_ref() {
                "tab" => paragraph.push(' '),
                "br" | "cr" => paragraph.push('\n'),
                "noBreakHyphen" => paragraph.push('-'),
                _ => property(&tag, open.last_mut()),
            },
            Event::Text(text) if in_text => paragraph.push_str(&text),
            Event::GeneralRef(entity) if in_text => {
                if let Some(c) = entity.resolve_char_ref()? {
                    paragraph.push(c);
                } else if let Some(word) = quick_xml::escape::resolve_predefined_entity(&entity) {
                    paragraph.push_str(word);
                }
            }
            Event::End(tag) => match tag.local_name().as_ref() {
                "t" => in_text = false,
                "p" => {
                    let text = std::mem::take(&mut paragraph);
                    if !text.trim().is_empty() {
                        match open.last_mut() {
                            Some(table) => table.cell.push(text),
                            None => before.push(vec![text]),
                        }
                    }
                }
                "tc" => {
                    if let Some(table) = open.last_mut() {
                        let text = std::mem::take(&mut table.cell).join("\n");
                        let column = table.row.len();
                        let above = table.rows.last().and_then(|row| row.get(column)).cloned();
                        table.row.push(if table.continues && text.is_empty() {
                            above.unwrap_or_default()
                        } else {
                            text
                        });
                        for _ in 1..table.span {
                            table.row.push(String::new());
                        }
                    }
                }
                "tr" => {
                    if let Some(table) = open.last_mut() {
                        let row = std::mem::take(&mut table.row);
                        table.rows.push(row);
                    }
                }
                "tbl" => {
                    if let Some(table) = open.pop() {
                        if let Some(parent) = open.last_mut()
                            && is_numbered_list_table(&table.rows)
                        {
                            for row in table.rows {
                                if row.len() == 2 {
                                    let (num, text) = (row[0].trim(), row[1].trim());
                                    if !num.is_empty() || !text.is_empty() {
                                        parent.cell.push(format!("{num} {text}").trim().to_owned());
                                    }
                                }
                            }
                        } else {
                            let mut rows = if open.is_empty() { std::mem::take(&mut before) } else { Vec::new() };
                            rows.extend(table.rows);
                            done.push(Table { name: format!("Table {}", done.len() + 1), rows });
                        }
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    if !before.is_empty() {
        done.push(Table { name: "Text after the last table".into(), rows: before });
    }
    Ok(done)
}

/// A nested 2-column table where every non-empty row is a numbered list item
/// such as `["1.", "Pump trips"]` (used by PHA-Pro Word exports).
fn is_numbered_list_table(rows: &[Vec<String>]) -> bool {
    let mut any = false;
    for row in rows {
        if row.iter().all(|c| c.trim().is_empty()) {
            continue;
        }
        if row.len() != 2 {
            return false;
        }
        let Some(digits) = row[0].trim().strip_suffix('.') else { return false };
        if !(1..=3).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        any = true;
    }
    any
}

/// Notes how a cell is merged.
fn property(tag: &BytesStart, table: Option<&mut Building>) {
    let Some(table) = table else { return };
    let value =
        || tag.attributes().flatten().find(|a| a.key.local_name().as_ref() == "val").map(|a| a.value.into_owned());
    match tag.local_name().as_ref() {
        "gridSpan" => table.span = value().and_then(|v| v.parse().ok()).unwrap_or(1).clamp(1, 100),
        "vMerge" => table.continues = value().is_none_or(|v| v != "restart"),
        "gridBefore" => {
            let skipped: usize = value().and_then(|v| v.parse().ok()).unwrap_or(0).min(100);
            table.row.extend(std::iter::repeat_with(String::new).take(skipped));
        }
        _ => {}
    }
}
