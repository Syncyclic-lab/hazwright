//! How one study's PDF report is laid out: the paper, the sections, the words that
//! go around the worksheets, a logo and a letterhead. The screen draws the report
//! from these choices (`ui/src/report-content.ts`); this file only stores them and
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
    /// The team's own words. There can be any number of these; the rest appear once.
    #[default]
    Text,
    Matrix,
    Summary,
    Hazop,
    Lopa,
    Recommendations,
    Safeguards,
    Signoff,
    Attendance,
    ParkingLot,
    Moc,
    Sce,
    Attachments,
    Checklists,
    Bowties,
    Methodologies,
}

impl SectionKind {
    pub fn is_appendix(self) -> bool {
        matches!(
            self,
            Self::Attendance
                | Self::ParkingLot
                | Self::Moc
                | Self::Sce
                | Self::Attachments
                | Self::Checklists
                | Self::Bowties
                | Self::Methodologies
        )
    }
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
    pub new_page: bool,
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
            new_page,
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
                section(Attendance, "attendance", "Team Attendance & Qualification Matrix", "", true, true),
                section(ParkingLot, "parkinglot", "Parking Lot & PSI Gaps", "", true, true),
                section(Moc, "moc", "Management of Change (MOC) Register", "", true, true),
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
    /// Removes a text section. The others can only be switched off.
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
            let again = section.kind != SectionKind::Text && !kinds.insert(section.kind as u8);
            if section.id.is_empty() || !ids.insert(section.id.clone()) || again {
                return Err(Error::Rule("Two sections of the report are the same. Remove one."));
            }
        }
        // A section that is missing comes back switched off, so it can be switched on.
        for standard in ReportSetup::default().sections {
            if standard.kind != SectionKind::Text && !kinds.contains(&(standard.kind as u8)) {
                self.sections.push(Section { on: false, ..standard });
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
                    SectionField::On => section.on = on(&value),
                    SectionField::NewPage => section.new_page = on(&value),
                }
            }
            ReportEdit::AddSection => self.sections.push(Section {
                id: new_id(),
                kind: SectionKind::Text,
                title: "New section".into(),
                on: true,
                ..Section::default()
            }),
            ReportEdit::RemoveSection { id } => {
                if self.section(&id)?.kind != SectionKind::Text {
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
    /// Backfills the 8 appendix sections for older studies saved before they became first-class sections.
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
    fn a_missing_section_comes_back_switched_off() {
        let mut layout = ReportSetup { sections: Vec::new(), ..Default::default() };
        layout.check().unwrap();
        assert!(layout.sections.iter().any(|s| s.kind == SectionKind::Hazop && !s.on));
        assert!(layout.sections.iter().all(|s| s.kind != SectionKind::Text));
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
}
