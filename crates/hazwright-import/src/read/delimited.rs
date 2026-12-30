//! Plain text: comma, semicolon or tab separated.

use encoding_rs::{UTF_8, UTF_16BE, UTF_16LE, WINDOWS_1252};

use super::{Source, Table};

pub struct Decoded {
    pub text: String,
    /// Said when the file was not in a modern character set.
    pub guessed: bool,
}

/// Turns bytes into text. Excel writes CSV in the old Windows character set unless
/// "CSV UTF-8" is chosen, so that is the fallback.
pub fn decode(bytes: &[u8]) -> Decoded {
    let marked = [(UTF_8, &[0xEF, 0xBB, 0xBF][..]), (UTF_16LE, &[0xFF, 0xFE][..]), (UTF_16BE, &[0xFE, 0xFF][..])];
    for (encoding, mark) in marked {
        if let Some(rest) = bytes.strip_prefix(mark) {
            return Decoded { text: encoding.decode_without_bom_handling(rest).0.into_owned(), guessed: false };
        }
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Decoded { text: text.to_owned(), guessed: false },
        Err(_) => Decoded { text: WINDOWS_1252.decode(bytes).0.into_owned(), guessed: true },
    }
}

pub fn read(decoded: Decoded, stem: &str) -> Result<Source, String> {
    let text = &decoded.text;
    // Inspect only the first 20 records from a bounded prefix instead of parsing the whole file 4 times.
    let mut sample_end = text.len().min(256 * 1024);
    while !text.is_char_boundary(sample_end) {
        sample_end -= 1;
    }
    let sample = &text[..sample_end];
    // The separator is whichever makes the most columns in the first lines.
    let columns = |d: u8| {
        csv::ReaderBuilder::new()
            .delimiter(d)
            .has_headers(false)
            .flexible(true)
            .from_reader(sample.as_bytes())
            .records()
            .take(20)
            .filter_map(Result::ok)
            .map(|record| record.len())
            .sum::<usize>()
    };
    // A tie goes to the tab, then the semicolon.
    let delimiter = (*b",;\t").into_iter().max_by_key(|&d| columns(d)).unwrap_or(b',');
    let rows = parse(text, delimiter)?;
    let notes = if decoded.guessed {
        vec!["The file is not UTF-8, so it was read as a Windows text file. Check accents and symbols.".into()]
    } else {
        Vec::new()
    };
    let table = Table { name: stem.to_owned(), rows };
    Ok(Source::Tables { format: "text table", tables: vec![table], document: false, notes, hazwright: false })
}

fn parse(text: &str, delimiter: u8) -> Result<Vec<Vec<String>>, String> {
    csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes())
        .records()
        .map(|record| {
            record
                .map(|record| record.iter().map(str::to_owned).collect())
                .map_err(|error| format!("The file could not be read as a table: {error}"))
        })
        .collect()
}
