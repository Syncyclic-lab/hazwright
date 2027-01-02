//! How one study's PDF report is laid out: the paper, the sections, the words that
//! go around the worksheets, a logo and a letterhead. The screen draws the report
//! from these choices (`ui/src/reports/report-content.ts`); this file only stores them and
//! keeps them sensible.
//!
//! They are kept in three kinds of setup record:
//!
//! | record                 | what it holds                          | in a setup file |
//! |------------------------|----------------------------------------|-----------------|
//! | `setup:report`         | the layout, which suits any study      | yes             |
//! | `setup:report-details` | client, revision and so on: this study | no              |
//! | `setup:picture:<n>`    | a logo or letterhead the layout uses   | yes             |

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::history::Step;
use crate::model::{Kind, Record, clean};
use crate::setup;

/// The name of the layout's setup record.
pub const NAME: &str = "report";
/// The name of the record with this study's cover details.
pub const DETAILS: &str = "report-details";
/// Every picture's record name starts with this.
pub const PICTURE: &str = "picture:";

/// About 5 MB of file, once written as base64.
const LARGEST_PICTURE: usize = 7_000_000;
const LONGEST_TEXT: usize = 50_000;
const MOST_SECTIONS: usize = 60;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Paper {
    #[default]
    Letter,
    A4,
}

/// What a section of the report shows.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SectionKind {
    Cover,
    Contents,
    /// The team's own words. Repeatable (any number of blocks).
    #[default]
    Text,
    /// Custom editable table block. Repeatable.
    Table,
    /// Highlighted P&ID drawing page(s) from P&ID Studio. Repeatable.
    Pid,
    /// Explicit page break (optionally changing orientation). Repeatable.
    PageBreak,
    Matrix,
    Summary,
    Hazop,
    Lopa,
    Recommendations,
    Safeguards,
    Signoff,
    /// What changed since the last study, which the study file holds as `setup:baseline`.
    Changes,
    Attendance,
    ParkingLot,
    Moc,
    /// Recommendations of the last PHA, and incidents.
    Prior,
    Sce,
    Attachments,
    Checklists,
    Bowties,
    Methodologies,
}

impl SectionKind {
    pub fn is_repeatable(self) -> bool {
        matches!(self, Self::Text | Self::Table | Self::Pid | Self::PageBreak)
    }

    pub fn is_appendix(self) -> bool {
        matches!(
            self,
            Self::Changes
                | Self::Attendance
                | Self::ParkingLot
                | Self::Moc
                | Self::Prior
                | Self::Sce
                | Self::Attachments
                | Self::Checklists
                | Self::Bowties
                | Self::Methodologies
        )
    }
}

/// Per-section page orientation override (A19).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Orientation {
    #[default]
    Inherit,
    Portrait,
    Landscape,
}

/// How much a section prints. Only `SectionKind::Changes` offers the choice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Depth {
    #[default]
    Full,
    /// The counts, without the changes one by one.
    Summary,
}

/// Text alignment for custom text blocks (A19).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TextAlign {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Section {
    pub id: String,
    pub kind: SectionKind,
    pub title: String,
    /// Printed under the title. Line breaks are kept.
    pub text: String,
    pub on: bool,
    /// True while nobody has ticked or unticked the section: the screen then shows and prints it
    /// only once it has something in it. None in a layout saved before this was kept, which
    /// `ui/src/reports/section-state.ts` reads.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto: Option<bool>,
    pub new_page: bool,
    pub orientation: Orientation,
    pub align: TextAlign,
    /// For `SectionKind::Pid`: target P&ID document id (empty = all drawings in study).
    pub pid_doc_id: String,
    /// For `SectionKind::Pid`: 1-based page number (0 = all pages of the chosen drawing).
    pub pid_page: u32,
    pub depth: Depth,
    /// For `SectionKind::Pid`: only the pages that carry marks or pins. Used when `pid_page` is 0.
    pub pid_marked_only: bool,
}

/// The white edge of the page, in millimetres. A letterhead needs a deeper one.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Margins {
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
}

impl Default for Margins {
    fn default() -> Margins {
        Margins { top: 18.0, bottom: 18.0, left: 14.0, right: 14.0 }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportSetup {
    pub paper: Paper,
    pub landscape: bool,
    pub margins: Margins,
    /// `#rrggbb`, for headings and column titles.
    pub accent: String,
    pub header: String,
    pub footer: String,
    pub page_numbers: bool,
    /// List deviations that have no causes, to show they were considered.
    pub empty_deviations: bool,
    pub sections: Vec<Section>,
    /// Worksheet columns the report leaves out. They stay on screen.
    pub left_out_columns: Vec<String>,
    /// The record id of the logo, or empty.
    pub logo: String,
    /// The record id of a PDF drawn under every page, or empty.
    pub letterhead: String,
}

impl Default for ReportSetup {
    fn default() -> ReportSetup {
        let section = |kind, id: &str, title: &str, text: &str, on, new_page| Section {
            id: id.into(),
            kind,
            title: title.into(),
            text: text.into(),
            on,
            auto: Some(true),
            new_page,
            orientation: Orientation::Inherit,
            align: TextAlign::Left,
            pid_doc_id: String::new(),
            pid_page: 0,
            depth: Depth::Full,
            pid_marked_only: false,
        };
        use SectionKind::*;
        ReportSetup {
            paper: Paper::Letter,
            landscape: true,
            margins: Margins::default(),
            accent: "#0f6cbd".into(),
            header: "{{title}}".into(),
            footer: "{{client}}".into(),
            page_numbers: true,
            empty_deviations: true,
            sections: vec![
                section(Cover, "cover", "Process Hazard Analysis Report", "", true, true),
                section(Contents, "contents", "Contents", "", true, true),
                section(Text, "scope", "Scope and objectives", "", true, false),
                section(
                    Text,
                    "method",
                    "Method",
                    "The team reviewed each node of the process with the HAZOP method. For each deviation it \
                     recorded the causes, their consequences, the safeguards in place and any recommendations, \
                     and rated the risk on the matrix below. Scenarios that needed a closer look were analysed \
                     with Layer of Protection Analysis (LOPA).",
                    true,
                    false,
                ),
                section(Matrix, "matrix", "Risk matrix", "", true, false),
                section(Summary, "summary", "Summary", "", true, false),
                section(Hazop, "hazop", "HAZOP worksheets", "", true, true),
                section(Lopa, "lopa", "LOPA", "", true, true),
                section(Recommendations, "recommendations", "Recommendations", "", true, true),
                section(Safeguards, "safeguards", "Safeguards", "", false, false),
                section(Signoff, "signoff", "Team sign-off", "", false, false),
                section(Changes, "changes", "Changes since last study", "", true, true),
                section(Attendance, "attendance", "Team Attendance & Qualification Matrix", "", true, true),
                section(ParkingLot, "parkinglot", "Parking Lot & PSI Gaps", "", true, true),
                section(Moc, "moc", "Management of Change (MOC) Register", "", true, true),
                section(Prior, "prior", "Prior Recommendations and Incidents", "", true, true),
                section(Sce, "sce", "Safety-Critical Equipment (SCE) Register", "", true, true),
                section(Attachments, "attachments", "Attachments & Appendices", "", true, true),
                section(Checklists, "checklists", "Compliance Checklists", "", true, true),
                section(Bowties, "bowties", "Bowtie Analyses", "", true, true),
                section(Methodologies, "methodologies", "Risk Assessments", "", true, true),
            ],
            left_out_columns: Vec::new(),
            logo: String::new(),
            letterhead: String::new(),
        }
    }
}

/// A logo or a letterhead, carried inside the study so it opens the same anywhere.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Picture {
    /// The name of the file it came from, to show on screen.
    pub name: String,
    pub mime: String,
    /// The file's bytes, as base64.
    pub data: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Slot {
    Logo,
    Letterhead,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReportOption {
    Paper,
    Landscape,
    MarginTop,
    MarginBottom,
    MarginLeft,
    MarginRight,
    Accent,
    Header,
    Footer,
    PageNumbers,
    EmptyDeviations,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SectionField {
    Title,
    Text,
    On,
    NewPage,
    Orientation,
    Align,
    PidDocId,
    PidPage,
    Depth,
}

/// One change to the report. As elsewhere, the screen sends what changed and never
/// the whole layout, so two quick changes cannot overwrite each other.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum ReportEdit {
    Set {
        option: ReportOption,
        value: String,
    },
    SetSection {
        id: String,
        field: SectionField,
        value: String,
    },
    /// Adds an empty text section at the end.
    AddSection,
    /// Adds a repeatable custom block (Text, Table, Highlighted P&ID, or PageBreak).
    #[serde(rename_all = "camelCase")]
    AddBlock {
        kind: SectionKind,
        #[serde(default)]
        title: String,
        #[serde(default)]
        after: Option<String>,
        #[serde(default)]
        orientation: Option<Orientation>,
        #[serde(default)]
        pid_doc_id: Option<String>,
        #[serde(default)]
        pid_page: Option<u32>,
    },
    /// Removes a repeatable block (Text, Table, Pid, PageBreak). Built-ins can only be switched off.
    RemoveSection {
        id: String,
    },
    MoveSection {
        id: String,
        to: usize,
    },
    /// Shows or leaves out one worksheet column.
    Column {
        id: String,
        on: bool,
    },
    /// Sets or, with nothing, removes the logo or the letterhead.
    Picture {
        slot: Slot,
        picture: Option<Picture>,
    },
    /// One cover detail of this study, such as the client. Empty removes it.
    Detail {
        key: String,
        value: String,
    },
    /// Takes a whole layout, from a setup file or a Word template. `pictures`
    /// holds those it names, under the ids it uses for them.
    Replace {
        setup: Box<ReportSetup>,
        pictures: BTreeMap<String, Picture>,
    },
}

/// Words that keep their line breaks.
fn tidy_text(text: &str) -> Result<String> {
    if text.len() > LONGEST_TEXT {
        return Err(Error::Rule("That text is too long for one section. Split it into two."));
    }
    Ok(text.replace("\r\n", "\n").trim().to_owned())
}

fn on(value: &str) -> bool {
    value == "true"
}

fn margin(value: &str) -> Result<f64> {
    match value.trim().parse::<f64>() {
        Ok(mm) if (5.0..=80.0).contains(&mm) => Ok(mm),
        _ => Err(Error::Rule("A margin is between 5 and 80 millimetres.")),
    }
}

fn b64_val(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Decodes up to the first 12 bytes of a valid base64 string for magic-byte sniffing.
fn decode_b64_prefix(data: &str) -> Option<Vec<u8>> {
    let bytes = data.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let pad_start = bytes.iter().position(|&b| b == b'=').unwrap_or(bytes.len());
    let pad_len = bytes.len() - pad_start;
    if pad_len > 2 || !bytes[pad_start..].iter().all(|&b| b == b'=') {
        return None;
    }
    if !bytes[..pad_start].iter().all(|&b| b64_val(b).is_some()) {
        return None;
    }
    let mut out = Vec::with_capacity(12);
    for chunk in bytes.as_chunks::<4>().0.iter().take(4) {
        let a = b64_val(chunk[0])?;
        let b = b64_val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = b64_val(chunk[2])?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = b64_val(chunk[3])?;
                out.push((c << 6) | d);
            }
        }
    }
    Some(out)
}

fn check_picture(slot: Slot, picture: &Picture) -> Result<()> {
    let (kinds, wrong): (&[&str], _) = match slot {
        Slot::Logo => (&["image/png", "image/jpeg"], "A logo is a PNG or JPEG picture."),
        Slot::Letterhead => (&["application/pdf"], "A letterhead is a PDF file."),
    };
    if !kinds.contains(&picture.mime.as_str()) {
        return Err(Error::Rule(wrong));
    }
    if picture.data.len() > LARGEST_PICTURE {
        return Err(Error::Rule("That file is too large. Use one under 5 MB."));
    }
    let Some(header) = decode_b64_prefix(&picture.data) else {
        return Err(Error::Rule("That file could not be read."));
    };
    let magic_ok = match picture.mime.as_str() {
        "image/png" => header.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => header.starts_with(b"\xff\xd8\xff"),
        "application/pdf" => header.starts_with(b"%PDF-"),
        _ => false,
    };
    if !magic_ok {
        return Err(Error::Rule(wrong));
    }
    Ok(())
}

impl ReportSetup {
    fn section(&mut self, id: &str) -> Result<&mut Section> {
        self.sections.iter_mut().find(|section| section.id == id).ok_or(Error::MissingRecord)
    }

    /// The rules a whole layout keeps, such as one read from a file.
    fn check(&mut self) -> Result<()> {
        let color = self.accent.len() == 7
            && self.accent.starts_with('#')
            && self.accent[1..].chars().all(|c| c.is_ascii_hexdigit());
        if !color {
            return Err(Error::Rule("A colour is written like #0f6cbd."));
        }
        for mm in [self.margins.top, self.margins.bottom, self.margins.left, self.margins.right] {
            margin(&mm.to_string())?;
        }
        if self.sections.len() > MOST_SECTIONS {
            return Err(Error::Rule("A report can have at most 60 sections."));
        }
        let mut ids = HashSet::new();
        let mut kinds = HashSet::new();
        for section in &mut self.sections {
            section.title = clean(&section.title);
            section.text = tidy_text(&section.text)?;
            section.pid_doc_id = clean(&section.pid_doc_id);
            let again = !section.kind.is_repeatable() && !kinds.insert(section.kind as u8);
            if section.id.is_empty() || !ids.insert(section.id.clone()) || again {
                return Err(Error::Rule("Two sections of the report are the same. Remove one."));
            }
        }
        // A section that is missing comes back switched off, so it can be switched on. Two that
        // were added later stay on: they print only once the study has something to put in them.
        for standard in ReportSetup::default().sections {
            if !standard.kind.is_repeatable() && !kinds.contains(&(standard.kind as u8)) {
                self.sections.push(Section {
                    on: matches!(standard.kind, SectionKind::Changes | SectionKind::Prior),
                    ..standard
                });
            }
        }
        Ok(())
    }

    fn change(&mut self, edit: ReportEdit) -> Result<()> {
        match edit {
            ReportEdit::Set { option, value } => match option {
                ReportOption::Paper => self.paper = if value == "a4" { Paper::A4 } else { Paper::Letter },
                ReportOption::Landscape => self.landscape = on(&value),
                ReportOption::MarginTop => self.margins.top = margin(&value)?,
                ReportOption::MarginBottom => self.margins.bottom = margin(&value)?,
                ReportOption::MarginLeft => self.margins.left = margin(&value)?,
                ReportOption::MarginRight => self.margins.right = margin(&value)?,
                ReportOption::Accent => self.accent = value.to_lowercase(),
                ReportOption::Header => self.header = clean(&value),
                ReportOption::Footer => self.footer = clean(&value),
                ReportOption::PageNumbers => self.page_numbers = on(&value),
                ReportOption::EmptyDeviations => self.empty_deviations = on(&value),
            },
            ReportEdit::SetSection { id, field, value } => {
                let section = self.section(&id)?;
                match field {
                    SectionField::Title => section.title = value,
                    SectionField::Text => section.text = value,
                    SectionField::On => {
                        section.on = on(&value);
                        section.auto = Some(false);
                    }
                    SectionField::NewPage => section.new_page = on(&value),
                    SectionField::Orientation => {
                        section.orientation = match value.trim().to_ascii_lowercase().as_str() {
                            "portrait" => Orientation::Portrait,
                            "landscape" => Orientation::Landscape,
                            _ => Orientation::Inherit,
                        };
                    }
                    SectionField::Align => {
                        section.align = match value.trim().to_ascii_lowercase().as_str() {
                            "center" => TextAlign::Center,
                            "right" => TextAlign::Right,
                            _ => TextAlign::Left,
                        };
                    }
                    SectionField::PidDocId => section.pid_doc_id = clean(&value),
                    SectionField::PidPage => {
                        // A page number, "0" for every page, or "marked".
                        section.pid_marked_only = value.trim() == "marked";
                        let parsed = value.trim().parse::<u32>().unwrap_or(0);
                        section.pid_page = parsed.min(999);
                    }
                    SectionField::Depth => {
                        section.depth = if value.trim() == "summary" { Depth::Summary } else { Depth::Full };
                    }
                }
            }
            ReportEdit::AddSection => self.sections.push(Section {
                id: new_id(),
                kind: SectionKind::Text,
                title: "New section".into(),
                on: true,
                ..Section::default()
            }),
            ReportEdit::AddBlock { kind, title, after, orientation, pid_doc_id, pid_page } => {
                if !kind.is_repeatable() {
                    return Err(Error::Rule("That section can only appear once in a report."));
                }
                let default_title = match kind {
                    SectionKind::Text => "New text block",
                    SectionKind::Table => "Custom table",
                    SectionKind::Pid => "Highlighted P&ID",
                    SectionKind::PageBreak => "Page break",
                    _ => "New section",
                };
                let default_text = match kind {
                    SectionKind::Table => "Column 1 | Column 2\nItem A | Value A",
                    _ => "",
                };
                let default_orientation = match kind {
                    SectionKind::Pid => Orientation::Landscape,
                    _ => Orientation::Inherit,
                };
                let section = Section {
                    id: new_id(),
                    kind,
                    title: if clean(&title).is_empty() { default_title.into() } else { clean(&title) },
                    text: default_text.into(),
                    on: true,
                    auto: None,
                    new_page: matches!(kind, SectionKind::Pid | SectionKind::PageBreak),
                    orientation: orientation.unwrap_or(default_orientation),
                    align: TextAlign::Left,
                    pid_doc_id: clean(pid_doc_id.as_deref().unwrap_or("")),
                    pid_page: pid_page.unwrap_or(0).min(999),
                    depth: Depth::Full,
                    pid_marked_only: false,
                };
                if let Some(after_id) = after.as_deref().filter(|s| !s.is_empty()) {
                    if let Some(pos) = self.sections.iter().position(|s| s.id == after_id) {
                        self.sections.insert(pos + 1, section);
                    } else {
                        self.sections.push(section);
                    }
                } else {
                    self.sections.push(section);
                }
            }
            ReportEdit::RemoveSection { id } => {
                if !self.section(&id)?.kind.is_repeatable() {
                    return Err(Error::Rule("That section can be switched off, but not removed."));
                }
                self.sections.retain(|section| section.id != id);
            }
            ReportEdit::MoveSection { id, to } => {
                let from = self.sections.iter().position(|s| s.id == id).ok_or(Error::MissingRecord)?;
                let section = self.sections.remove(from);
                self.sections.insert(to.min(self.sections.len()), section);
            }
            ReportEdit::Column { id, on } => {
                self.left_out_columns.retain(|column| *column != id);
                if !on {
                    self.left_out_columns.push(id);
                }
            }
            // These reach the records as well, so `apply` deals with them.
            ReportEdit::Picture { .. } | ReportEdit::Detail { .. } | ReportEdit::Replace { .. } => {}
        }
        self.check()
    }
    /// Backfills the appendix sections for older studies saved before they became first-class sections.
    fn ensure_appendix_sections(&mut self) {
        let existing: HashSet<u8> = self.sections.iter().map(|s| s.kind as u8).collect();
        for standard in ReportSetup::default().sections {
            if standard.kind.is_appendix() && !existing.contains(&(standard.kind as u8)) {
                self.sections.push(standard);
            }
        }
    }
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..16].to_owned()
}

fn put_picture(step: &mut Step, slot: Slot, picture: &Picture) -> Result<String> {
    check_picture(slot, picture)?;
    let id = format!("setup:{PICTURE}{}", new_id());
    let name = id.trim_start_matches("setup:").to_owned();
    let mut record = Record::new(Kind::Setup, None, &name);
    record.id.clone_from(&id);
    record.detail = serde_json::to_string(picture)?;
    step.put(record)?;
    Ok(id)
}

/// Removes pictures that the layout no longer uses, in the same step, so that a
/// copy sent to someone never carries a file the screen does not show.
fn drop_unused(step: &mut Step, layout: &ReportSetup) -> Result<()> {
    for record in step.list("kind", Kind::Setup.as_str())? {
        if record.text.starts_with(PICTURE) && record.id != layout.logo && record.id != layout.letterhead {
            step.remove(&record.id)?;
        }
    }
    Ok(())
}

pub(crate) fn apply(step: &mut Step, edit: ReportEdit) -> Result<()> {
    let mut layout: ReportSetup = setup::read(step, NAME)?;
    match edit {
        ReportEdit::Detail { key, value } => {
            let mut details: BTreeMap<String, String> = setup::read(step, DETAILS)?;
            match tidy_text(&value)? {
                value if value.is_empty() => details.remove(&key),
                value => details.insert(key, value),
            };
            return setup::write(step, DETAILS, &details);
        }
        ReportEdit::Picture { slot, picture } => {
            let id = match &picture {
                Some(picture) => put_picture(step, slot, picture)?,
                None => String::new(),
            };
            match slot {
                Slot::Logo => layout.logo = id,
                Slot::Letterhead => layout.letterhead = id,
            }
        }
        ReportEdit::Replace { setup: new, pictures } => {
            let mut new = *new;
            new.check()?;
            for (slot, id) in [(Slot::Logo, &mut new.logo), (Slot::Letterhead, &mut new.letterhead)] {
                let current = match slot {
                    Slot::Logo => layout.logo.as_str(),
                    Slot::Letterhead => layout.letterhead.as_str(),
                };
                *id = match pictures.get(id.as_str()) {
                    Some(picture) => put_picture(step, slot, picture)?,
                    // It may name one this study already holds for this slot. Otherwise there is none.
                    None if !id.is_empty() && *id == current => id.clone(),
                    None => String::new(),
                };
            }
            layout = new;
        }
        other => {
            layout.ensure_appendix_sections();
            layout.change(other)?;
        }
    }
    drop_unused(step, &layout)?;
    setup::write(step, NAME, &layout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_starting_layout_is_one_that_passes() {
        let mut layout = ReportSetup::default();
        layout.check().unwrap();
        assert_eq!(layout, ReportSetup::default());
    }

    #[test]
    fn a_section_someone_ticked_is_no_longer_automatic() {
        let mut layout = ReportSetup::default();
        assert_eq!(layout.section("lopa").unwrap().auto, Some(true));
        let tick =
            |value: &str| ReportEdit::SetSection { id: "lopa".into(), field: SectionField::On, value: value.into() };
        layout.change(tick("false")).unwrap();
        let lopa = layout.section("lopa").unwrap();
        assert_eq!((lopa.on, lopa.auto), (false, Some(false)));
        layout.change(tick("true")).unwrap();
        let lopa = layout.section("lopa").unwrap();
        assert_eq!((lopa.on, lopa.auto), (true, Some(false)));
    }

    #[test]
    fn a_layout_saved_before_automatic_sections_is_kept_as_it_was() {
        let old = r#"{"id":"lopa","kind":"lopa","title":"LOPA","on":true}"#;
        let section: Section = serde_json::from_str(old).unwrap();
        assert_eq!(section.auto, None);
        assert!(!serde_json::to_string(&section).unwrap().contains("auto"));
    }

    #[test]
    fn a_missing_section_comes_back_switched_off() {
        let mut layout = ReportSetup { sections: Vec::new(), ..Default::default() };
        layout.check().unwrap();
        assert!(layout.sections.iter().any(|s| s.kind == SectionKind::Hazop && !s.on));
        assert!(layout.sections.iter().all(|s| !s.kind.is_repeatable()));
    }

    #[test]
    fn a_layout_from_before_the_changes_section_gets_it_switched_on() {
        let mut layout = ReportSetup::default();
        layout.sections.retain(|s| s.kind != SectionKind::Changes);
        layout.check().unwrap();
        assert!(layout.sections.iter().any(|s| s.kind == SectionKind::Changes && s.on));
        let change = |value: &str| ReportEdit::SetSection {
            id: "changes".into(),
            field: SectionField::Depth,
            value: value.into(),
        };
        layout.change(change("summary")).unwrap();
        assert_eq!(layout.section("changes").unwrap().depth, Depth::Summary);
        layout.change(change("full")).unwrap();
        assert_eq!(layout.section("changes").unwrap().depth, Depth::Full);
    }

    #[test]
    fn a_layout_from_before_the_prior_items_section_gets_it_switched_on() {
        let mut layout = ReportSetup::default();
        layout.sections.retain(|s| s.kind != SectionKind::Prior);
        layout.check().unwrap();
        assert!(layout.sections.iter().any(|s| s.kind == SectionKind::Prior && s.on));
    }

    #[test]
    fn a_built_in_section_appears_once() {
        let mut layout = ReportSetup::default();
        let cover = Section { id: "again".into(), ..layout.sections[0].clone() };
        layout.sections.push(cover);
        assert!(layout.check().is_err());
    }

    #[test]
    fn appendix_sections_can_be_reordered_and_toggled_after_legacy_backfill() {
        let mut legacy = ReportSetup::default();
        legacy.sections.retain(|s| !s.kind.is_appendix());
        legacy.ensure_appendix_sections();
        legacy.change(ReportEdit::MoveSection { id: "checklists".into(), to: 0 }).unwrap();
        legacy
            .change(ReportEdit::SetSection { id: "sce".into(), field: SectionField::On, value: "false".into() })
            .unwrap();
        assert_eq!(legacy.sections[0].kind, SectionKind::Checklists);
        assert!(legacy.sections.iter().any(|s| s.kind == SectionKind::Sce && !s.on));
    }

    #[test]
    fn repeatable_blocks_and_per_section_orientation_and_pid_fields_work() {
        let mut layout = ReportSetup::default();
        layout
            .change(ReportEdit::AddBlock {
                kind: SectionKind::Pid,
                title: "Unit 100 P&ID".into(),
                after: Some("summary".into()),
                orientation: Some(Orientation::Landscape),
                pid_doc_id: Some("doc-1".into()),
                pid_page: Some(2),
            })
            .unwrap();
        layout
            .change(ReportEdit::AddBlock {
                kind: SectionKind::Table,
                title: "Design Basis".into(),
                after: None,
                orientation: Some(Orientation::Portrait),
                pid_doc_id: None,
                pid_page: None,
            })
            .unwrap();
        layout
            .change(ReportEdit::AddBlock {
                kind: SectionKind::PageBreak,
                title: String::new(),
                after: None,
                orientation: Some(Orientation::Portrait),
                pid_doc_id: None,
                pid_page: None,
            })
            .unwrap();

        let summary_idx = layout.sections.iter().position(|s| s.id == "summary").unwrap();
        let pid = &layout.sections[summary_idx + 1];
        assert_eq!(pid.kind, SectionKind::Pid);
        assert_eq!(pid.orientation, Orientation::Landscape);
        assert_eq!(pid.pid_doc_id, "doc-1");
        assert_eq!(pid.pid_page, 2);
        assert!(pid.new_page);

        let pid_id = pid.id.clone();
        layout
            .change(ReportEdit::SetSection {
                id: "matrix".into(),
                field: SectionField::Orientation,
                value: "portrait".into(),
            })
            .unwrap();
        layout
            .change(ReportEdit::SetSection { id: "method".into(), field: SectionField::Align, value: "center".into() })
            .unwrap();
        assert_eq!(layout.sections.iter().find(|s| s.id == "matrix").unwrap().orientation, Orientation::Portrait);
        assert_eq!(layout.sections.iter().find(|s| s.id == "method").unwrap().align, TextAlign::Center);

        // Repeatable blocks can be removed; built-in sections cannot.
        layout.change(ReportEdit::RemoveSection { id: pid_id }).unwrap();
        assert!(layout.change(ReportEdit::RemoveSection { id: "matrix".into() }).is_err());
        assert!(
            layout
                .change(ReportEdit::AddBlock {
                    kind: SectionKind::Hazop,
                    title: String::new(),
                    after: None,
                    orientation: None,
                    pid_doc_id: None,
                    pid_page: None,
                })
                .is_err()
        );
    }
}
