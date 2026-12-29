//! Workbooks, through the `calamine` library.

use std::io::Cursor;

use calamine::{Data, Dimensions, Ods, Reader, SheetVisible, Xls, Xlsb, Xlsx};

use super::{Source, Table};

pub enum Format {
    Xlsx,
    Xlsb,
    Xls,
    Ods,
}

/// A sheet with more cells than this is almost always formatting that runs to the
/// bottom of the sheet, and would fill the memory of an ordinary laptop.
const LARGEST_SHEET: usize = 2_000_000;

pub fn read(bytes: Vec<u8>, format: Format) -> Result<Source, String> {
    let damaged = |error: &dyn std::fmt::Display| format!("The workbook could not be read: {error}");
    let mut notes = extras(&bytes);
    let data = Cursor::new(bytes);
    let tables = match format {
        Format::Xlsx => {
            let mut book = Xlsx::new(data).map_err(|e| damaged(&e))?;
            let names = book.sheet_names();
            let mut merged = Vec::new();
            for name in &names {
                merged.push(book.merge_cells_by_sheet_name(name).unwrap_or_default());
            }
            sheets(&mut book, &merged, &mut notes)?
        }
        Format::Xls => {
            let mut book = Xls::new(data).map_err(|e| damaged(&e))?;
            let merged: Vec<_> = book
                .sheet_names()
                .iter()
                .map(|name| book.merge_cells_by_sheet_name(name).unwrap_or_default())
                .collect();
            sheets(&mut book, &merged, &mut notes)?
        }
        Format::Xlsb => sheets(&mut Xlsb::new(data).map_err(|e| damaged(&e))?, &[], &mut notes)?,
        Format::Ods => sheets(&mut Ods::new(data).map_err(|e| damaged(&e))?, &[], &mut notes)?,
    };
    Ok(Source::Tables { format: "Excel workbook", tables, document: false, notes })
}

/// What a workbook can hold besides cells. It is not imported, so say so.
fn extras(bytes: &[u8]) -> Vec<String> {
    let Ok(archive) = zip::ZipArchive::new(Cursor::new(bytes)) else { return Vec::new() };
    let has = |start: &str| archive.file_names().flatten().any(|name| name.starts_with(start));
    let mut notes = Vec::new();
    if has("xl/comments") || has("xl/threadedComments") {
        notes.push("The workbook has cell comments. They are not imported: open the file and check them.".into());
    }
    if has("xl/drawings/drawing") {
        notes.push("The workbook has pictures or text boxes. They are not imported.".into());
    }
    notes
}

fn sheets<R>(book: &mut R, merged: &[Vec<Dimensions>], notes: &mut Vec<String>) -> Result<Vec<Table>, String>
where
    R: Reader<Cursor<Vec<u8>>>,
    R::Error: std::fmt::Display,
{
    let mut tables = Vec::new();
    for (i, sheet) in book.sheets_metadata().to_vec().into_iter().enumerate() {
        let range = match book.worksheet_range(&sheet.name) {
            Ok(range) => range,
            Err(error) => {
                notes.push(format!("Sheet “{}” could not be read ({error}).", sheet.name));
                continue;
            }
        };
        let (Some(start), Some(end)) = (range.start(), range.end()) else { continue };
        let (height, width) = (end.0 as usize + 1, end.1 as usize + 1);
        if height.saturating_mul(width) > LARGEST_SHEET {
            return Err(format!(
                "Sheet “{}” reaches row {height}, column {width}, which is too large. Delete the empty rows and \
                 columns below and beside the data, save, and try again.",
                sheet.name
            ));
        }
        // Rows and columns are counted from the top left of the sheet, as Excel shows them.
        let mut rows = vec![vec![String::new(); width]; height];
        for (row, column, value) in range.used_cells() {
            rows[row + start.0 as usize][column + start.1 as usize] = words(value);
        }
        // A cell merged downwards belongs to every row it spans, such as a node's name.
        // Merges across are left alone: their words would only be repeated sideways.
        for area in merged.get(i).map(Vec::as_slice).unwrap_or_default() {
            let (row, column) = (area.start.0 as usize, area.start.1 as usize);
            if let Some(value) = rows.get(row).and_then(|r| r.get(column)).cloned() {
                for r in rows.iter_mut().take(area.end.0 as usize + 1).skip(row + 1) {
                    if let Some(cell) = r.get_mut(column) {
                        cell.clone_from(&value);
                    }
                }
            }
        }
        let hidden = if sheet.visible == SheetVisible::Visible { "" } else { " (hidden sheet)" };
        tables.push(Table { name: format!("{}{hidden}", sheet.name), rows });
    }
    Ok(tables)
}

/// What a cell shows. Numbers keep no trailing ".0" and dates read as dates.
fn words(value: &Data) -> String {
    match value {
        Data::Empty => String::new(),
        Data::String(text) => text.clone(),
        Data::DateTime(when) if when.is_datetime() => {
            let (year, month, day, hour, minute, _, _) = when.to_ymd_hms_milli();
            match (hour, minute) {
                (0, 0) => format!("{year:04}-{month:02}-{day:02}"),
                _ => format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}"),
            }
        }
        Data::DateTime(span) => span.as_f64().to_string(),
        other => other.to_string(),
    }
}
