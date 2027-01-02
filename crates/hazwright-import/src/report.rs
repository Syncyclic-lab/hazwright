//! What the person is told about an import: the counts, the warnings, and every
//! word that did not get a place in the study.

use std::fmt::Write;

use serde::Serialize;

/// "1 cause", "2 causes".
pub fn number(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

/// "2 causes, 3 consequences", the way every count of causes is said.
pub fn causes_and_consequences(causes: usize, consequences: usize) -> String {
    format!("{}, {}", number(causes, "cause"), number(consequences, "consequence"))
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Counts {
    pub nodes: usize,
    pub deviations: usize,
    pub causes: usize,
    /// Scenarios: one for each consequence of a cause.
    pub consequences: usize,
    pub safeguards: usize,
    pub recommendations: usize,
    pub lopa: usize,
    pub checklists: usize,
    /// Questions in all the checklists together.
    pub questions: usize,
}

/// A group of words that are in the file but not in the study.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LeftOut {
    pub title: String,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub counts: Counts,
    pub warnings: Vec<String>,
    pub left_out: Vec<LeftOut>,
    /// How columns were matched and values converted. For the written report.
    pub notes: Vec<String>,
}

impl Report {
    pub fn warn(&mut self, text: impl Into<String>) {
        let text = text.into();
        if !self.warnings.contains(&text) {
            self.warnings.push(text);
        }
    }

    /// Says once that list numbers were taken off safeguards or recommendations.
    pub fn note_numbers(&mut self) {
        let note = "Entry numbers such as “1.” were taken off the words.";
        if !self.notes.iter().any(|there| there == note) {
            self.notes.push(note.to_owned());
        }
    }

    pub fn leave_out(&mut self, title: &str, line: impl Into<String>) {
        match self.left_out.iter_mut().find(|group| group.title == title) {
            Some(group) => group.lines.push(line.into()),
            None => self.left_out.push(LeftOut { title: title.to_owned(), lines: vec![line.into()] }),
        }
    }

    /// The report as a text file for Notepad, with Windows line ends.
    pub fn as_text(&self, source: &str, format: &str) -> String {
        let mut text = String::from("\u{feff}");
        let c = &self.counts;
        let _ = writeln!(text, "Hazwright import report\n\nFrom: {source}\nRead as: {format}\n");
        let _ = writeln!(
            text,
            "Imported: {} nodes, {} deviations, {}, {} safeguards, {} recommendations, {} LOPA sheets.",
            c.nodes,
            c.deviations,
            causes_and_consequences(c.causes, c.consequences),
            c.safeguards,
            c.recommendations,
            c.lopa
        );
        if c.checklists > 0 {
            let _ = writeln!(
                text,
                "Checklists: {} with {}. Each answer in the file is shown as last time's, beside a blank new one.",
                number(c.checklists, "checklist"),
                number(c.questions, "question")
            );
        }
        let _ = writeln!(text, "Check the study against the original before relying on it.");
        for (title, lines) in [("Warnings", &self.warnings), ("How the file was read", &self.notes)] {
            if !lines.is_empty() {
                let _ = writeln!(text, "\n== {title} ==");
                for line in lines {
                    let _ = writeln!(text, "- {line}");
                }
            }
        }
        if !self.left_out.is_empty() {
            let _ = writeln!(text, "\n== In the file but NOT in the study ==");
            for group in &self.left_out {
                let _ = writeln!(text, "\n{}", group.title);
                for line in &group.lines {
                    let _ = writeln!(text, "  {}", line.replace('\n', " / "));
                }
            }
        }
        text.replace('\n', "\r\n")
    }
}
