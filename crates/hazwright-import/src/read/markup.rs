//! Files that start with "<": saved web pages (the HTML reports of PHA programs) and
//! Excel's older "XML Spreadsheet". Both are often given the extension .xls.

use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;
use scraper::{ElementRef, Html, Node};

use super::{Source, Table};

pub fn read(text: &str, stem: &str) -> Result<Source, String> {
    let head: String = text.chars().take(2000).collect();
    if head.contains("urn:schemas-microsoft-com:office:spreadsheet")
        && head.contains("Workbook")
        && !head.contains("<html")
    {
        let tables = spreadsheet_xml(text).map_err(|_| "The XML spreadsheet could not be read.".to_owned())?;
        return Ok(Source::Tables { format: "Excel XML spreadsheet", tables, document: false, notes: Vec::new() });
    }
    let lower = head.to_lowercase();
    if !["<!doctype html", "<html", "<table", "<head", "<body", "<meta"].iter().any(|tag| lower.contains(tag)) {
        return Err(
            "That is an XML file Hazwright does not know. Export the worksheets to Excel or Word instead.".into()
        );
    }
    let tables = web_page(text, stem);
    let notes = vec!["Pictures in the web page are not imported.".into()];
    Ok(Source::Tables { format: "web page", tables, document: true, notes })
}

// ---- web pages ----

#[derive(Default)]
struct Page {
    tables: Vec<Table>,
    /// Lines of text since the last table.
    before: Vec<String>,
    line: String,
}

impl Page {
    fn end_line(&mut self) {
        let line = std::mem::take(&mut self.line);
        if !line.trim().is_empty() {
            self.before.push(line.trim().to_owned());
        }
    }

    fn walk(&mut self, element: ElementRef) {
        for child in element.children() {
            match child.value() {
                Node::Text(text) => self.line.push_str(&spaced(text)),
                Node::Element(tag) => {
                    let Some(child) = ElementRef::wrap(child) else { continue };
                    match tag.name() {
                        "script" | "style" | "head" => {}
                        "table" => self.table(child),
                        "br" => self.end_line(),
                        "p" | "div" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                            self.end_line();
                            self.walk(child);
                            self.end_line();
                        }
                        _ => self.walk(child),
                    }
                }
                _ => {}
            }
        }
    }

    fn table(&mut self, element: ElementRef) {
        self.end_line();
        let mut rows: Vec<Vec<String>> = std::mem::take(&mut self.before).into_iter().map(|line| vec![line]).collect();
        let mut nested = Vec::new();
        // Cells spanning rows: (column, rows still to cover, words).
        let mut hanging: Vec<(usize, usize, String)> = Vec::new();
        for row in rows_of(element) {
            let mut cells: Vec<String> = Vec::new();
            let fill = |cells: &mut Vec<String>, hanging: &mut Vec<(usize, usize, String)>| {
                while let Some(span) = hanging.iter_mut().find(|h| h.0 == cells.len() && h.1 > 0) {
                    span.1 -= 1;
                    cells.push(span.2.clone());
                }
            };
            for cell in row.children().filter_map(ElementRef::wrap) {
                if !matches!(cell.value().name(), "td" | "th") {
                    continue;
                }
                fill(&mut cells, &mut hanging);
                let number = |name: &str| cell.value().attr(name).and_then(|v| v.parse::<usize>().ok()).unwrap_or(1);
                let mut text = String::new();
                cell_text(cell, &mut text, &mut nested);
                let text = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
                let (across, down) = (number("colspan").clamp(1, 100), number("rowspan").clamp(1, 10_000));
                if down > 1 {
                    hanging.push((cells.len(), down - 1, text.clone()));
                }
                cells.push(text);
                cells.extend(std::iter::repeat_with(String::new).take(across - 1));
            }
            fill(&mut cells, &mut hanging);
            hanging.retain(|h| h.1 > 0);
            rows.push(cells);
        }
        let name = format!("Table {}", self.tables.len() + 1);
        self.tables.push(Table { name, rows });
        // A table inside a cell is a table of its own.
        for inner in nested {
            self.table(inner);
        }
    }
}

/// The rows of this table, not of any table inside it.
fn rows_of(table: ElementRef<'_>) -> Vec<ElementRef<'_>> {
    let mut rows = Vec::new();
    for child in table.children().filter_map(ElementRef::wrap) {
        match child.value().name() {
            "tr" => rows.push(child),
            "thead" | "tbody" | "tfoot" => {
                rows.extend(child.children().filter_map(ElementRef::wrap).filter(|r| r.value().name() == "tr"))
            }
            _ => {}
        }
    }
    rows
}

fn cell_text<'a>(element: ElementRef<'a>, out: &mut String, nested: &mut Vec<ElementRef<'a>>) {
    for child in element.children() {
        match child.value() {
            Node::Text(text) => out.push_str(&spaced(text)),
            Node::Element(tag) => {
                let Some(child) = ElementRef::wrap(child) else { continue };
                match tag.name() {
                    "table" => nested.push(child),
                    "script" | "style" => {}
                    "br" => out.push('\n'),
                    "p" | "div" | "li" => {
                        out.push('\n');
                        cell_text(child, out, nested);
                        out.push('\n');
                    }
                    _ => cell_text(child, out, nested),
                }
            }
            _ => {}
        }
    }
}

/// A line break in the page's source is only a space, as a browser shows it.
fn spaced(text: &str) -> String {
    text.replace(['\r', '\n', '\t', '\u{a0}'], " ")
}

fn web_page(text: &str, stem: &str) -> Vec<Table> {
    let html = Html::parse_document(text);
    let mut page = Page::default();
    page.walk(html.root_element());
    page.end_line();
    if !page.before.is_empty() {
        let rows = page.before.into_iter().map(|line| vec![line]).collect();
        let name = if page.tables.is_empty() { stem.to_owned() } else { "Text after the last table".to_owned() };
        page.tables.push(Table { name, rows });
    }
    page.tables
}

// ---- Excel's XML spreadsheet ----

fn attribute(tag: &BytesStart, name: &str) -> Option<String> {
    tag.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == name)
        .and_then(|a| quick_xml::escape::unescape(&a.value).ok().map(|value| value.into_owned()))
}

fn spreadsheet_xml(text: &str) -> Result<Vec<Table>, quick_xml::Error> {
    const MOST: usize = 100_000;
    let mut reader = Reader::from_str(text);
    let mut tables: Vec<Table> = Vec::new();
    let mut merged_down: Vec<(usize, usize, usize, String)> = Vec::new();
    let (mut row, mut column) = (0usize, 0usize);
    let mut cell = String::new();
    let (mut across, mut down) = (0usize, 0usize);
    let mut in_data = false;
    let place = |table: &mut Table, row: usize, column: usize, words: &str| {
        if table.rows.len() <= row {
            table.rows.resize(row + 1, Vec::new());
        }
        if table.rows[row].len() <= column {
            table.rows[row].resize(column + 1, String::new());
        }
        table.rows[row][column] = words.to_owned();
    };
    loop {
        let event = reader.read_event()?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(tag) | Event::Empty(tag) => match tag.local_name().as_ref() {
                "Worksheet" => {
                    let name = attribute(&tag, "Name").unwrap_or_else(|| format!("Sheet {}", tables.len() + 1));
                    tables.push(Table { name, rows: Vec::new() });
                    merged_down.clear();
                    row = 0;
                }
                "Row" => {
                    if let Some(index) = attribute(&tag, "Index").and_then(|v| v.parse::<usize>().ok()) {
                        row = index.saturating_sub(1).min(MOST);
                    }
                    column = 0;
                    if empty {
                        row += 1;
                    }
                }
                "Cell" => {
                    if let Some(index) = attribute(&tag, "Index").and_then(|v| v.parse::<usize>().ok()) {
                        column = index.saturating_sub(1).min(1000);
                    }
                    across = attribute(&tag, "MergeAcross").and_then(|v| v.parse().ok()).unwrap_or(0).min(100);
                    down = attribute(&tag, "MergeDown").and_then(|v| v.parse().ok()).unwrap_or(0).min(10_000);
                    cell.clear();
                    if empty {
                        column += 1 + across;
                    }
                }
                "Data" if !empty => in_data = true,
                _ => {}
            },
            Event::Text(words) if in_data => cell.push_str(&words),
            Event::CData(words) if in_data => cell.push_str(&words),
            Event::GeneralRef(entity) if in_data => {
                if let Some(c) = entity.resolve_char_ref()? {
                    cell.push(c);
                } else if let Some(word) = quick_xml::escape::resolve_predefined_entity(&entity) {
                    cell.push_str(word);
                }
            }
            Event::End(tag) => match tag.local_name().as_ref() {
                "Data" => in_data = false,
                "Cell" => {
                    // Skip past places still covered by a cell merged down from above.
                    while merged_down.iter().any(|m| m.0 == column && row >= m.1 && row <= m.2) {
                        column += 1;
                    }
                    if let Some(table) = tables.last_mut() {
                        place(table, row, column, &cell);
                        for below in 1..=down {
                            place(table, row + below, column, &cell);
                        }
                    }
                    if down > 0 {
                        merged_down.push((column, row + 1, row + down, cell.clone()));
                    }
                    column += 1 + across;
                    cell.clear();
                }
                "Row" => row += 1,
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(tables)
}
