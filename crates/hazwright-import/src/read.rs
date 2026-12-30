//! Opening a file and finding out what it really is.
//!
//! The name of a file is not trusted: several programs save "Excel" files that are
//! really web pages or XML. The first bytes say what a file is.

mod delimited;
mod excel;
mod markup;
mod word;

use std::io::Read;
use std::path::Path;

use serde_json::Value;

/// One table of words: a worksheet, or a table in a document.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Table {
    /// The sheet's name, or "Table 3".
    pub name: String,
    /// `rows[row][column]`. A cell merged downwards is repeated on each row it covers.
    pub rows: Vec<Vec<String>>,
}

/// What was in the file.
#[derive(Debug)]
pub enum Source {
    /// An Open-PHA study, which is JSON.
    OpenPha(Box<Value>),
    /// A PHA-Pro study (Jet/ACE database, XML/ZIP archive, or SQLite database).
    PhaPro(Box<crate::phapro::PhaProData>),
    /// Anything laid out as tables.
    Tables {
        /// In words, such as "Excel workbook".
        format: &'static str,
        tables: Vec<Table>,
        /// Tables of one document share headings; sheets of a workbook do not.
        document: bool,
        /// Things the person should know about what was not read.
        notes: Vec<String>,
        /// True when container metadata identifies this file as a Hazwright export.
        hazwright: bool,
    },
}

/// A PHA is words. A file far larger than this is something else.
const LARGEST_FILE: u64 = 100_000_000;

pub fn read(path: &Path) -> Result<Source, String> {
    let file = std::fs::File::open(path).map_err(|error| format!("The file could not be read: {error}"))?;
    let cap = file.metadata().map(|m| (m.len().min(LARGEST_FILE + 1)) as usize).unwrap_or(0);
    let mut bytes = Vec::with_capacity(cap);
    file.take(LARGEST_FILE + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("The file could not be read: {error}"))?;
    if bytes.len() as u64 > LARGEST_FILE {
        return Err("That file is over 100 MB, which is too large to import.".into());
    }
    let extension = path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();

    if bytes.is_empty() {
        return Err("That file is empty.".into());
    }
    if crate::phapro::is_jet_header(&bytes) {
        return crate::phapro::read_jet(&bytes, &stem);
    }
    if bytes.starts_with(b"SQLite format 3") {
        return crate::phapro::read_sqlite(path, &stem);
    }
    if bytes.starts_with(b"%PDF") {
        return Err("A PDF cannot be imported reliably. Export from the other program to Excel or Word instead.".into());
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return zipped(bytes, &stem);
    }
    // The container of native PHA-Pro studies, older Office files, and password-protected new ones.
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
        if crate::phapro::is_native_phapro(&bytes) {
            return crate::phapro::read_native_phapro(&bytes);
        }
        return excel::read(bytes, excel::Format::Xls).map_err(|_| {
            "That file is password-protected, or an older Office file that is not a workbook. \
             Remove the password, or save it again as .xlsx or .docx."
                .into()
        });
    }

    let text = delimited::decode(&bytes);
    let start = text.text.trim_start();
    if start.starts_with('{') {
        let value: Value = serde_json::from_str(start)
            .map_err(|error| format!("That file looks like a study, but is damaged: {error}"))?;
        if value.get("Nodes").is_some_and(Value::is_array) {
            return Ok(Source::OpenPha(Box::new(value)));
        }
        return Err("That file is not an Open-PHA study. It has no list of nodes.".into());
    }
    if start.starts_with('<') {
        if crate::phapro::looks_like_phapro_xml(start) {
            return crate::phapro::read_xml(start, &stem);
        }
        return markup::read(start, &stem);
    }
    if extension == "opha" {
        return Err(if looks_encrypted(start) {
            "This Open-PHA file is encrypted. Open it in Open-PHA, turn file encryption off, save it, and import \
             that copy."
                .into()
        } else {
            "That file is not an Open-PHA study that can be read.".into()
        });
    }
    if matches!(extension.as_str(), "csv" | "tsv" | "txt" | "tab") {
        return delimited::read(text, &stem);
    }
    if matches!(extension.as_str(), "phapro" | "pha" | "mdb" | "accdb" | "phax") {
        return crate::phapro::read_unknown_phapro(&bytes, &extension);
    }
    Err(format!(
        "Hazwright cannot read .{extension} files. In the program that made it, export the worksheets to Excel, CSV, \
         Word or HTML, and import that."
    ))
}

/// Scrambled files are one long run of the letters used to write bytes as text.
fn looks_encrypted(text: &str) -> bool {
    let text = text.trim_end();
    text.len() > 200 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=\r\n".contains(&b))
}

fn zipped(bytes: Vec<u8>, stem: &str) -> Result<Source, String> {
    let archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).map_err(|_| "That file is damaged.".to_owned())?;
    let has = |target: &str| archive.file_names().flatten().any(|name| name == target);
    let format = if has("word/document.xml") {
        drop(archive);
        return word::read(bytes);
    } else if has("xl/workbook.xml") {
        excel::Format::Xlsx
    } else if has("xl/workbook.bin") {
        excel::Format::Xlsb
    } else if has("content.xml") {
        excel::Format::Ods
    } else {
        drop(archive);
        return crate::phapro::read_zip(bytes, stem);
    };
    drop(archive);
    excel::read(bytes, format)
}
