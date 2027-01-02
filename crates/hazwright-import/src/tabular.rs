//! Tables of words to a study.
//!
//! A HAZOP table reads downwards: a node or deviation is written once and holds
//! until the next one, and a cause with several safeguards often takes several rows
//! with the cause written only on the first. Those two habits are what this file
//! follows. Every row either goes into the study or is listed in the report.

use std::collections::{BTreeMap, HashMap, HashSet};

use hazwright_core::{
    Choice, Column, ColumnType, HazopSetup, Imported, Kind, Matrix, Width, clean, match_key, value_key,
};
use serde::{Deserialize, Serialize};

use crate::Outcome;
use crate::build::{Builder, drawing_box};
use crate::columns::{self, Role};
use crate::read::Table;
use crate::report::Report;

/// What the person has chosen for one table. No roles means "make a guess".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TablePlan {
    pub include: bool,
    /// Which row holds the column headings, counted from 0. None: every row is data.
    pub header_row: Option<usize>,
    pub roles: Vec<Role>,
}

/// Which level of the matrix each written rating means. The key is the rating in
/// small letters. An empty level keeps it as words only.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RatingChoices {
    pub severity: BTreeMap<String, String>,
    pub likelihood: BTreeMap<String, String>,
}

/// One rating found in the file, for the person to check.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RatingValue {
    pub axis: &'static str,
    pub key: String,
    pub value: String,
    pub count: usize,
    /// Empty when it matches no level.
    pub level: String,
}

/// What the screen shows of one table.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableView {
    pub name: String,
    pub headings: Vec<String>,
    /// The first rows of the table as they stand, for choosing the heading row.
    pub top: Vec<Vec<String>>,
    /// The first rows under the headings.
    pub samples: Vec<Vec<String>>,
    pub rows: usize,
}

fn is_hazwright_hazop_sheet(name: &str) -> bool {
    let key = match_key(name);
    key == "hazop" || key == "hazop worksheet"
}

/// Returns `true` when the workbook was exported by Hazwright (either from OOXML
/// container metadata or from an `"Exported by" = "Hazwright"` row on the Summary sheet)
/// and contains a HAZOP worksheet.
pub fn is_hazwright_workbook(tables: &[Table], metadata_flag: bool) -> bool {
    if !tables.iter().any(|t| is_hazwright_hazop_sheet(&t.name)) {
        return false;
    }
    if metadata_flag {
        return true;
    }
    tables.iter().any(|t| {
        let name = match_key(&t.name);
        (name == "summary" || name == "study summary")
            && t.rows.iter().any(|row| {
                row.len() >= 2 && match_key(&row[0]) == "exported by" && match_key(&row[1]).contains("hazwright")
            })
    })
}

/// The first guess at which tables are worksheets and where their headings are.
pub fn plan(tables: &[Table], document: bool) -> Vec<TablePlan> {
    plan_for(tables, document, false, None)
}

/// Like `plan`, but when `hazwright` is `true` selects only the HAZOP worksheet
/// and matches matrix stage headings cleanly.
pub fn plan_for(tables: &[Table], document: bool, hazwright: bool, matrix: Option<&Matrix>) -> Vec<TablePlan> {
    let mut plans: Vec<TablePlan> = Vec::new();
    let mut last: Option<(usize, Vec<Role>)> = None;
    for table in tables {
        if hazwright && !is_hazwright_hazop_sheet(&table.name) {
            plans.push(TablePlan { include: false, header_row: None, roles: Vec::new() });
            continue;
        }
        let found = heading_row(table);
        let plan = match found {
            Some(at) => {
                let roles = guess_roles_for(table, Some(at), matrix, hazwright);
                last = Some((table.rows[at].len(), roles.clone()));
                TablePlan { include: true, header_row: Some(at), roles }
            }
            // A table in a document that carries on from the one before, without headings.
            None => match &last {
                Some((width, roles))
                    if document && table.rows.iter().filter(|r| r.len() == *width).count() > 0 && *width > 1 =>
                {
                    TablePlan {
                        include: table.rows.iter().any(|r| r.len() == *width && filled(r) > 1),
                        header_row: None,
                        roles: roles.clone(),
                    }
                }
                _ => TablePlan { include: false, header_row: None, roles: Vec::new() },
            },
        };
        plans.push(plan);
    }
    plans
}

fn heading_row(table: &Table) -> Option<usize> {
    let mut best: Option<(usize, usize)> = None;
    for (at, row) in table.rows.iter().take(40).enumerate() {
        let (score, worksheet) = columns::score(row);
        if worksheet && score >= 2 && best.is_none_or(|(_, so_far)| score > so_far) {
            best = Some((at, score));
        }
    }
    best.map(|(at, _)| at)
}

fn width(table: &Table) -> usize {
    table.rows.iter().map(Vec::len).max().unwrap_or(0)
}

fn filled(row: &[String]) -> usize {
    row.iter().filter(|cell| !cell.trim().is_empty()).count()
}

fn guess_roles_for(table: &Table, header_row: Option<usize>, matrix: Option<&Matrix>, hazwright: bool) -> Vec<Role> {
    let headings = headings(table, header_row);
    // The row above can hold group headings spread over several columns.
    let mut above = vec![String::new(); headings.len()];
    if let Some(row) = header_row.and_then(|at| at.checked_sub(1)).and_then(|at| table.rows.get(at)) {
        let mut group = String::new();
        for (i, cell) in above.iter_mut().enumerate() {
            if let Some(words) = row.get(i).filter(|w| !w.trim().is_empty()) {
                group.clone_from(words);
            }
            cell.clone_from(&group);
        }
    }
    let mut roles = columns::guess(&headings, &above);
    if hazwright {
        // Its HAZOP sheet never holds these, so an "Owner" there is a column of the team's own.
        roles.iter_mut().filter(|role| columns::is_tracking(**role)).for_each(|role| *role = Role::Keep);
    }
    if let Some(matrix) = matrix {
        for (i, heading) in headings.iter().enumerate() {
            if roles[i] != Role::Keep {
                continue;
            }
            let key = match_key(heading);
            if key.is_empty() {
                continue;
            }
            if matrix.stages.len() > 1 && match_key(&matrix.stages[0].name) == key && !roles.contains(&Role::RiskBefore)
            {
                roles[i] = Role::RiskBefore;
            } else if let Some(after) = matrix.stages.get(1).or(matrix.stages.first())
                && match_key(&after.name) == key
                && !roles.contains(&Role::Risk)
            {
                roles[i] = Role::Risk;
            }
        }
    }
    roles
}

/// Excel's name for a column: A, B, ... Z, AA.
fn letter(mut at: usize) -> String {
    let mut name = String::new();
    loop {
        name.insert(0, char::from(b'A' + (at % 26) as u8));
        if at < 26 {
            return name;
        }
        at = at / 26 - 1;
    }
}

fn headings(table: &Table, header_row: Option<usize>) -> Vec<String> {
    let row = header_row.and_then(|at| table.rows.get(at));
    (0..width(table))
        .map(|i| {
            let words = row.and_then(|r| r.get(i)).map(|w| clean(w)).unwrap_or_default();
            if words.is_empty() { format!("Column {}", letter(i)) } else { words }
        })
        .collect()
}

/// Makes a plan from the screen fit the tables as they were read.
pub fn settle(tables: &[Table], document: bool, plans: Vec<TablePlan>) -> Vec<TablePlan> {
    settle_for(tables, document, plans, false, None)
}

/// Like `settle`, with Hazwright workbook awareness and matrix stage matching.
pub fn settle_for(
    tables: &[Table],
    document: bool,
    mut plans: Vec<TablePlan>,
    hazwright: bool,
    matrix: Option<&Matrix>,
) -> Vec<TablePlan> {
    if plans.len() != tables.len() {
        plans = plan_for(tables, document, hazwright, matrix);
    }
    for (table, plan) in tables.iter().zip(&mut plans) {
        plan.header_row = plan.header_row.filter(|&at| at < table.rows.len());
        if plan.roles.len() != width(table) {
            let mut roles = guess_roles_for(table, plan.header_row, matrix, hazwright);
            // A table that carries on keeps the columns it was given.
            if plan.header_row.is_none() && !plan.roles.is_empty() {
                roles = plan.roles.clone();
                roles.resize(width(table), Role::Keep);
            }
            plan.roles = roles;
        }
    }
    plans
}

pub fn view(tables: &[Table], plans: &[TablePlan]) -> Vec<TableView> {
    tables
        .iter()
        .zip(plans)
        .map(|(table, plan)| {
            let start = plan.header_row.map_or(0, |at| at + 1);
            TableView {
                name: table.name.clone(),
                headings: headings(table, plan.header_row),
                top: table.rows.iter().take(12).cloned().collect(),
                samples: table.rows.iter().skip(start).filter(|r| filled(r) > 0).take(4).cloned().collect(),
                rows: table.rows.iter().skip(start).filter(|r| filled(r) > 0).count(),
            }
        })
        .collect()
}

// ---- headings written as rows, such as "Node: 3 Feed pump" ----

#[derive(Debug, PartialEq)]
enum Banner {
    Node(String),
    Intent(String),
    Deviation(String),
    Guideword(String),
    Parameter(String),
    /// A detail of the node: the id of its box, the heading and the words.
    Field(&'static str, &'static str, String),
    Other,
}

/// Marks a line of drawing numbers until the study's own box for them is known.
const DRAWINGS: &str = "node_drawings";

fn banner_cell(cell: &str, next: Option<&str>) -> Option<(Banner, bool)> {
    let text = clean(cell);
    let lower = text.to_lowercase();
    // "Node 3" or "Node 3 - Feed pump"
    if let Some(rest) = lower.strip_prefix("node ") {
        let rest = rest.trim_start_matches(['#', ' ']);
        if rest.starts_with(|c: char| c.is_ascii_digit()) && !rest.contains(':') {
            return Some((Banner::Node(text), false));
        }
    }
    let (label, value) = match text.split_once(':') {
        Some((label, value)) => (label.trim().to_lowercase(), value.trim().to_owned()),
        None => (lower.clone(), String::new()),
    };
    let field = match label.as_str() {
        "drawings / references" | "drawing references" => Some((DRAWINGS, "Drawings / References")),
        "design conditions/parameters" | "design conditions / parameters" => {
            Some(("node_design", "Design Conditions/Parameters"))
        }
        _ => None,
    };
    if let Some((id, name)) = field {
        // The words stay with their own label, even when there are none.
        let value = value.trim_end_matches([';', ' ']).to_owned();
        return Some((Banner::Field(id, name, value), false));
    }
    let make: fn(String) -> Banner = match label.as_str() {
        "node" | "study node" | "node name" | "node description" | "node no" | "node no." | "node number" => {
            Banner::Node
        }
        "design intent" | "design intention" | "intention" => Banner::Intent,
        "deviation" => Banner::Deviation,
        "guide word" | "guideword" => Banner::Guideword,
        "parameter" => Banner::Parameter,
        // "Node 3: Feed pump" keeps its number.
        other if other.starts_with("node ") && !value.is_empty() => return Some((Banner::Node(text), false)),
        _ => return None,
    };
    if !value.is_empty() {
        return Some((make(value), false));
    }
    // The label in one cell and the words in the next.
    let next = clean(next?);
    (!next.is_empty()).then(|| (make(next), true))
}

/// A row that sets the scene for the rows below it, not a row of the worksheet.
fn banner(row: &[String]) -> Option<Vec<Banner>> {
    let cells: Vec<&str> = row.iter().map(|c| c.trim()).filter(|c| !c.is_empty()).collect();
    let mut found = Vec::new();
    let mut at = 0;
    while at < cells.len() {
        match banner_cell(cells[at], cells.get(at + 1).copied()) {
            Some((what, took_next)) => {
                found.push(what);
                at += if took_next { 2 } else { 1 };
            }
            // Beside a node's name there is often "Drawing: ..." or "Date: ...".
            None if !found.is_empty() && cells[at].contains(':') => {
                found.push(Banner::Other);
                at += 1;
            }
            None => return None,
        }
    }
    (!found.is_empty()).then_some(found)
}

// ---- the rows ----

/// A column of the new study.
struct Wanted {
    /// The id of a built-in column, "risk:<stage>", or a new column's own id.
    id: String,
    name: String,
    longest: usize,
}

#[derive(Default)]
struct Layout {
    columns: Vec<Wanted>,
    /// New columns by heading, so sheets with the same heading share one.
    by_name: HashMap<String, usize>,
    /// Boxes beside a node's name: id and heading.
    node_fields: Vec<(String, String)>,
}

impl Layout {
    fn node_field(&mut self, id: &str, name: &str) {
        if !self.node_fields.iter().any(|(have, _)| have == id) {
            self.node_fields.push((id.to_owned(), name.to_owned()));
        }
    }

    fn node_field_by_name(&mut self, name: &str, base: &HazopSetup) -> String {
        let key = match_key(name);
        if let Some(existing) = base.node_fields.iter().find(|f| match_key(&f.name) == key) {
            self.node_field(&existing.id, &existing.name);
            return existing.id.clone();
        }
        if let Some((id, _)) = self.node_fields.iter().find(|(_, have)| match_key(have) == key) {
            return id.clone();
        }
        let mut n = self.node_fields.len() + 1;
        let id = loop {
            let candidate = format!("node_imp{n}");
            let taken = base.node_fields.iter().any(|f| f.id == candidate)
                || base.columns.iter().any(|c| c.id == candidate)
                || self.node_fields.iter().any(|(id, _)| *id == candidate);
            if !taken {
                break candidate;
            }
            n += 1;
        };
        self.node_fields.push((id.clone(), clean(name)));
        id
    }

    fn builtin(&mut self, id: &str, name: &str) {
        if !self.columns.iter().any(|c| c.id == id) {
            self.columns.push(Wanted { id: id.into(), name: name.into(), longest: 0 });
        }
    }

    fn own(&mut self, name: &str, value: &str) -> String {
        let key = match_key(name);
        let at = *self.by_name.entry(key).or_insert_with(|| {
            let id = format!("imp{}", self.columns.len() + 1);
            self.columns.push(Wanted { id, name: clean(name), longest: 0 });
            self.columns.len() - 1
        });
        let column = &mut self.columns[at];
        column.longest = column.longest.max(value.chars().count());
        column.id.clone()
    }
}

#[derive(Default)]
struct Context {
    node: String,
    intent: String,
    deviation: String,
    guideword: String,
    parameter: String,
    /// The cause that rows without a cause of their own belong to.
    cause: Option<Current>,
    /// Details of the node: box id, heading, words.
    fields: Vec<(String, String, String)>,
}

/// The cause being read, and the consequence the last row went to.
#[derive(Clone)]
struct Current {
    /// The cause record.
    cause: String,
    /// Its wording.
    text: String,
    /// Its number in a Hazwright export, such as "1.1.1".
    reference: String,
    /// The scenario (consequence) the last row went to.
    scenario: String,
    consequence: String,
    /// The "a", "b" a Hazwright export writes before each consequence of a cause.
    letter: Option<String>,
}

impl Context {
    fn set_node(&mut self, name: &str) {
        if match_key(name) != match_key(&self.node) {
            *self = Context { node: clean(name), ..Context::default() };
        }
    }

    fn set_deviation(&mut self, name: &str) {
        if match_key(name) != match_key(&self.deviation) {
            self.deviation = clean(name);
            self.cause = None;
        }
    }

    fn apply(&mut self, banners: Vec<Banner>) {
        for banner in banners {
            match banner {
                Banner::Node(name) => self.set_node(&name),
                Banner::Intent(words) => self.intent = words,
                Banner::Deviation(name) => self.set_deviation(&name),
                Banner::Guideword(word) => {
                    self.guideword = word;
                    let dev = composed(&self.guideword, &self.parameter);
                    self.set_deviation(&dev);
                }
                Banner::Parameter(word) => {
                    self.parameter = word;
                    let dev = composed(&self.guideword, &self.parameter);
                    self.set_deviation(&dev);
                }
                Banner::Field(id, name, words) => {
                    if !words.is_empty() {
                        self.fields.push((id.to_owned(), name.to_owned(), words));
                    }
                }
                Banner::Other => {}
            }
        }
    }
}

/// "More" and "Flow" make "More flow".
fn composed(guideword: &str, parameter: &str) -> String {
    let (guideword, parameter) = (clean(guideword), clean(parameter));
    if guideword.is_empty() || parameter.is_empty() {
        return format!("{guideword}{parameter}");
    }
    let shouted = parameter.chars().filter(|c| c.is_alphabetic()).all(char::is_uppercase);
    let parameter = match parameter.chars().next() {
        Some(first) if !shouted => format!("{}{}", first.to_lowercase(), &parameter[first.len_utf8()..]),
        _ => parameter,
    };
    format!("{guideword} {parameter}")
}

/// The separate entries written in one box, one to a line.
fn entries(text: &str, split: bool) -> Vec<String> {
    let clean_line = |line: &str| {
        let line = line.trim();
        let bare = line.strip_prefix(['•', '·', '▪', '●', '*', '-', '–']).filter(|rest| rest.starts_with(' '));
        clean(bare.unwrap_or(line))
    };
    if split {
        text.lines().map(clean_line).filter(|l| !l.is_empty()).collect()
    } else {
        let one = clean_line(text);
        if one.is_empty() { Vec::new() } else { vec![one] }
    }
}

/// The entries of a safeguard or recommendation box, each with the number it had in the file
/// ("" when it had none).
fn listed(text: &str, split: bool) -> Vec<(String, String)> {
    let lines = entries(text, split);
    let one_box = !split && text.trim().contains('\n');
    match in_order(&lines) {
        Some(numbered) if !one_box => numbered,
        _ => lines.into_iter().map(|line| (String::new(), line)).collect(),
    }
}

/// The entries without the numbers of a list, such as "1. " and "2) ", when every one of them
/// has a number and the numbers run on. Nothing for any other list, so that "2 operators" and
/// "1.5 bar relief valve" keep their figures.
fn in_order(lines: &[String]) -> Option<Vec<(String, String)>> {
    let mut last: Option<usize> = None;
    let mut out = Vec::with_capacity(lines.len());
    for line in lines {
        let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        if !(1..=3).contains(&digits) {
            return None;
        }
        let words = line[digits..].strip_prefix(['.', ')'])?;
        let number: usize = line[..digits].parse().ok()?;
        if !words.starts_with(char::is_whitespace) || last.is_some_and(|before| number != before + 1) {
            return None;
        }
        last = Some(number);
        out.push((number.to_string(), words.trim_start().to_owned()));
    }
    (!out.is_empty()).then_some(out)
}

/// A date written with figures only, as its first and second number and the year.
fn figures(text: &str) -> Option<(u32, u32, u32)> {
    let parts: Vec<u32> =
        text.trim().split(['/', '.', '-']).map(|part| part.trim().parse().ok()).collect::<Option<_>>()?;
    match parts[..] {
        [first, second, year] if first <= 31 && second <= 31 => Some((first, second, full_year(year)?)),
        _ => None,
    }
}

fn full_year(year: u32) -> Option<u32> {
    match year {
        0..=99 => Some(2000 + year),
        1900..=2999 => Some(year),
        _ => None,
    }
}

/// Whether the dates of a column are written day first. Nothing when none of them tells.
fn day_first<'a>(dates: impl Iterator<Item = &'a str>) -> Option<bool> {
    let found: Vec<(u32, u32, u32)> = dates.flat_map(str::lines).filter_map(figures).collect();
    match (found.iter().any(|d| d.0 > 12), found.iter().any(|d| d.1 > 12)) {
        (true, false) => Some(true),
        (false, true) => Some(false),
        _ => None,
    }
}

/// A due date as the study keeps it, 2026-03-15. Nothing when the words are not plainly one day.
fn due_date(text: &str, day_first: Option<bool>) -> Option<String> {
    let iso = |year: u32, month: u32, day: u32| {
        let leap = year.is_multiple_of(4) && !year.is_multiple_of(100) || year.is_multiple_of(400);
        let longest = match month {
            2 => 28 + u32::from(leap),
            4 | 6 | 9 | 11 => 30,
            1..=12 => 31,
            _ => 0,
        };
        (1..=longest).contains(&day).then(|| format!("{year:04}-{month:02}-{day:02}"))
    };
    let text = clean(text);
    if let Some((first, second, year)) = figures(&text) {
        return match day_first {
            _ if first == second => iso(year, first, first),
            Some(true) => iso(year, second, first),
            Some(false) => iso(year, first, second),
            None => None,
        };
    }
    let parts: Vec<&str> = text.split(['-', '/', ' ', ',', '.']).filter(|part| !part.is_empty()).collect();
    let number = |at: usize| parts.get(at).and_then(|part| part.parse::<u32>().ok());
    // 2026-03-15, with or without a time after it.
    if let (Some(year @ 1900..), Some(month), Some(day)) = (number(0), number(1), number(2)) {
        return iso(year, month, day);
    }
    // "15 March 2026" or "Mar 15, 2026".
    let month_of = |word: &str| {
        let word = word.to_lowercase();
        let months = ["january", "february", "march", "april", "may", "june", "july", "august", "september"];
        let rest = ["october", "november", "december"];
        let known =
            |name: &&str| word.len() >= 3 && (name.starts_with(&word) || word == "sept" && **name == *"september");
        months.iter().chain(&rest).position(known).map(|at| at as u32 + 1)
    };
    if parts.len() != 3 {
        return None;
    }
    let year = full_year(number(2)?)?;
    match (month_of(parts[0]), month_of(parts[1])) {
        (Some(month), None) => iso(year, month, number(1)?),
        (None, Some(month)) => iso(year, month, number(0)?),
        _ => None,
    }
}

/// A status in the words the Recommendations screen offers, when it is one of them.
fn status(text: &str) -> String {
    let key = match_key(&text.replace('-', " "));
    let known = ["Open", "In Progress", "Closed", "Deferred"].into_iter().find(|name| match_key(name) == key);
    known.map_or_else(|| clean(text), str::to_owned)
}

/// A line without the entry number some programs write in front, such as "3. ".
fn unnumbered(line: &str) -> Option<&str> {
    let line = line.trim_start();
    let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if !(1..=3).contains(&digits) {
        return None;
    }
    let rest = line[digits..].strip_prefix('.')?;
    rest.starts_with(char::is_whitespace).then(|| rest.trim_start())
}

/// The entries of a numbered box. A line without a number carries on the one above.
fn numbered_entries(text: &str) -> Vec<String> {
    numbered_pairs(text).into_iter().map(|(_, words)| words).collect()
}

/// The same entries, each with its number ("" when it had none).
fn numbered_pairs(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match (unnumbered(line), out.last_mut()) {
            (Some(rest), _) => {
                let number = line.trim_start().split('.').next().unwrap_or("");
                out.push((number.to_owned(), rest.to_owned()));
            }
            (None, Some((_, last))) => {
                last.push(' ');
                last.push_str(line);
            }
            (None, None) => out.push((String::new(), line.to_owned())),
        }
    }
    out.into_iter().map(|(number, one)| (number, clean(&one))).filter(|(_, one)| !one.is_empty()).collect()
}

/// Whether the program that wrote this table numbered its entries.
fn is_numbered(table: &Table, roles: &[Role], start: usize) -> bool {
    let Some(at) = roles.iter().position(|r| *r == Role::Cause) else { return false };
    // Lines about the node, printed again between the rows, are not causes.
    let causes: Vec<&String> = table
        .rows
        .iter()
        .skip(start)
        .filter(|r| banner(r).is_none())
        .filter_map(|r| r.get(at))
        .filter(|c| !c.trim().is_empty())
        .collect();
    !causes.is_empty() && causes.iter().filter(|c| unnumbered(c).is_some()).count() * 5 >= causes.len() * 4
}

/// Strips a leading list number such as `"1. "` or `"12. "` from a Hazwright node name.
fn strip_node_number(text: &str) -> &str {
    unnumbered(text).unwrap_or(text)
}

/// Strips a leading hierarchical number such as `"1.1 "` or `"1.1. "` or `"1. "` from a Hazwright deviation name.
fn strip_deviation_number(text: &str) -> &str {
    let s = text.trim_start();
    let d1 = s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if !(1..=3).contains(&d1) {
        return text;
    }
    let Some(after_dot) = s[d1..].strip_prefix('.') else {
        return text;
    };
    let d2 = after_dot.len() - after_dot.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if (1..=3).contains(&d2) {
        let rest = after_dot[d2..].strip_prefix('.').unwrap_or(&after_dot[d2..]);
        if rest.starts_with(char::is_whitespace) {
            return rest.trim_start();
        }
    }
    if after_dot.starts_with(char::is_whitespace) {
        return after_dot.trim_start();
    }
    text
}

/// Strips a leading Hazwright safeguard/recommendation reference such as `"S1  "` or `"R12  "`.
fn strip_item_ref(text: &str, prefix: char) -> String {
    let s = text.trim_start();
    if let Some(rest) = s.strip_prefix(prefix) {
        let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        if (1..=5).contains(&digits) && rest[digits..].starts_with(char::is_whitespace) {
            return clean(rest[digits..].trim_start());
        }
    }
    clean(text)
}

/// Columns a Hazwright export writes for people to read, which are not columns of
/// the study it came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Helper {
    /// The cause's number ("No.", or "Cause Ref" in older exports): it tells which
    /// rows are sub-rows of one cause, and is worked out again by the study.
    Reference,
    /// Worked out from elsewhere in the study, such as "LOPA Notes".
    Derived,
}

fn helper_column(heading: &str) -> Option<Helper> {
    let key = match_key(heading);
    match key.trim_end_matches(['.', ':', ' ']) {
        "no" | "no." | "ref" | "cause ref" | "cause no" | "cause number" | "number" | "#" => Some(Helper::Reference),
        "lopa notes" | "lopa note" => Some(Helper::Derived),
        _ => None,
    }
}

/// The sub-row letter a Hazwright export writes before each consequence of a cause
/// with more than one: "a. Drum overfills" gives ("a", "Drum overfills"), and a blank
/// consequence written as "a." gives ("a", "").
fn sub_row_letter(words: &str) -> Option<(&str, &str)> {
    let words = words.trim();
    if let Some((letter, rest)) = words.split_once(". ") {
        let fits = (1..=3).contains(&letter.len()) && letter.bytes().all(|b| b.is_ascii_lowercase());
        let rest = rest.trim_start();
        return (fits && !rest.is_empty()).then_some((letter, rest));
    }
    if let Some(letter) = words.strip_suffix('.') {
        let fits = (1..=3).contains(&letter.len()) && letter.bytes().all(|b| b.is_ascii_lowercase());
        return fits.then_some((letter, ""));
    }
    None
}

/// Splits a Hazwright cause/sub-row reference like `"1.1.1a"` into `("1.1.1", Some("a"))`,
/// or `"1.1.1"` into `("1.1.1", None)`.
fn split_hazwright_ref(raw: &str) -> (String, Option<String>) {
    let s = clean(raw);
    let digit_end = s.rfind(|c: char| c.is_ascii_digit()).map(|i| i + 1).unwrap_or(0);
    if digit_end > 0 && digit_end < s.len() {
        let tail = &s[digit_end..];
        if (1..=3).contains(&tail.len()) && tail.bytes().all(|b| b.is_ascii_lowercase()) {
            return (s[..digit_end].to_owned(), Some(tail.to_owned()));
        }
    }
    (s, None)
}

/// The level a written rating plainly means, or nothing. No guessing by position.
pub(crate) fn matching_level(value: &str, levels: &[hazwright_core::Level]) -> Option<String> {
    let find = |word: &str| {
        let word = word.trim().to_lowercase();
        levels
            .iter()
            .find(|l| l.code.to_lowercase() == word)
            .or_else(|| levels.iter().find(|l| l.name.to_lowercase() == word))
    };
    if let Some(level) = find(value) {
        return Some(level.id.clone());
    }
    // "4 - Major" or "Major (4)": every part has to agree.
    let parts: Vec<&str> = value.split(['-', '–', '(', ')', ':', '=']).filter(|p| !p.trim().is_empty()).collect();
    if parts.len() > 1
        && let Some(first) = find(parts[0])
        && parts.iter().all(|p| find(p).is_some_and(|l| l.id == first.id))
    {
        return Some(first.id.clone());
    }
    // "4 Major" or "D Likely" (code + name or name + code separated by whitespace).
    let lower = clean(value).to_lowercase();
    for level in levels {
        let code = level.code.trim().to_lowercase();
        let name = level.name.trim().to_lowercase();
        if !code.is_empty()
            && !name.is_empty()
            && (lower == format!("{code} {name}") || lower == format!("{name} {code}"))
        {
            return Some(level.id.clone());
        }
    }
    None
}

/// Builds a unique slug id for a consequence category added during import.
fn new_category_id(name: &str, existing: &[hazwright_core::Named]) -> String {
    let base: String = name.chars().filter(|c| c.is_ascii_alphanumeric()).flat_map(char::to_lowercase).collect();
    let stem = if base.is_empty() { "cat".to_owned() } else { base };
    if !existing.iter().any(|c| c.id == stem) {
        return stem;
    }
    let mut n = 2;
    loop {
        let candidate = format!("{stem}{n}");
        if !existing.iter().any(|c| c.id == candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Returns the column index range strictly between `Node` and `Deviation` in a Hazwright export,
/// where exported node fields (such as P&ID and Design Conditions) live.
fn hazwright_node_field_range(hazwright: bool, roles: &[Role]) -> Option<std::ops::Range<usize>> {
    if !hazwright {
        return None;
    }
    let node_at = roles.iter().position(|r| *r == Role::Node)?;
    let dev_at = roles.iter().position(|r| *r == Role::Deviation)?;
    (node_at + 1 < dev_at).then_some((node_at + 1)..dev_at)
}

/// Parses a combined Hazwright risk cell such as `"4D High"`, `"4D"`, or
/// `"People: 4D High\nEnvironment: 3D Medium"` into `(record_value_key, level_id)` pairs.
/// When `allow_add_category` is true, missing categories named before `:` are added to `matrix`
/// only after every line's severity+likelihood code and written rank are verified against the matrix.
/// If any line writes a rank name that differs from what `matrix` gives for those codes, returns
/// `None` and records a short explanation in `rank_mismatch` when provided.
fn parse_combined_rating_mut(
    matrix: &mut Matrix,
    text: &str,
    stage_id: &str,
    allow_add_category: bool,
    mut rank_mismatch: Option<&mut Option<String>>,
) -> Option<(Vec<(String, String)>, bool)> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if lines.is_empty() {
        return None;
    }
    let mut parsed_lines: Vec<(Option<String>, String, String)> = Vec::with_capacity(lines.len());
    for line in lines {
        let (cat_name, body) = match line.split_once(':') {
            Some((prefix, rest)) => {
                let name = clean(prefix);
                if name.is_empty() {
                    return None;
                }
                (Some(name), rest.trim())
            }
            None => (None, line),
        };
        let mut parts = body.split_whitespace();
        let code_token = parts.next()?;
        let rank_tail = parts.collect::<Vec<_>>().join(" ");
        let code_lower = code_token.to_lowercase();
        let rank_key = match_key(&rank_tail);

        let mut matched: Option<(usize, usize, &str, &str)> = None;
        for (lik_idx, lik) in matrix.likelihoods.iter().enumerate() {
            for (sev_idx, sev) in matrix.severities.iter().enumerate() {
                let combined = format!("{}{}", sev.code.trim(), lik.code.trim()).to_lowercase();
                if combined != code_lower {
                    continue;
                }
                if matched.is_some() {
                    return None; // ambiguous
                }
                matched = Some((sev_idx, lik_idx, sev.id.as_str(), lik.id.as_str()));
            }
        }
        let (sev_idx, lik_idx, sev_id, lik_id) = matched?;
        if !rank_key.is_empty() {
            let matrix_rank = matrix
                .cells
                .get(lik_idx)
                .and_then(|row| row.get(sev_idx))
                .and_then(|risk_id| matrix.risks.iter().find(|r| r.id == *risk_id))
                .map(|r| r.name.as_str());
            let agrees = matrix_rank.is_some_and(|name| match_key(name) == rank_key);
            if !agrees {
                if let Some(slot) = rank_mismatch.as_deref_mut() {
                    let expected = matrix_rank.unwrap_or("none");
                    *slot = Some(format!("{code_token} written as “{rank_tail}”, this matrix says “{expected}”"));
                }
                return None;
            }
        }
        parsed_lines.push((cat_name, sev_id.to_owned(), lik_id.to_owned()));
    }

    let mut ratings: Vec<(String, String)> = Vec::with_capacity(parsed_lines.len() * 2);
    let mut added_category = false;
    for (cat_name, sev_id, lik_id) in parsed_lines {
        let cat_id = match cat_name {
            Some(prefix) => {
                let prefix_key = match_key(&prefix);
                if let Some(found) = matrix.categories.iter().find(|c| {
                    let name = match_key(&c.name);
                    !prefix_key.is_empty()
                        && (name == prefix_key
                            || name.strip_prefix(&prefix_key).is_some_and(|r| r.is_empty() || r.starts_with(':')))
                }) {
                    found.id.clone()
                } else if allow_add_category {
                    let id = new_category_id(&prefix, &matrix.categories);
                    matrix.categories.push(hazwright_core::Named { id: id.clone(), name: prefix });
                    added_category = true;
                    id
                } else {
                    return None;
                }
            }
            None => matrix.categories.first()?.id.clone(),
        };
        ratings.push((format!("risk.{stage_id}.s.{cat_id}"), sev_id));
        ratings.push((format!("risk.{stage_id}.l"), lik_id));
    }
    (!ratings.is_empty()).then_some((ratings, added_category))
}

#[cfg(test)]
fn parse_combined_rating(matrix: &Matrix, text: &str, stage_id: &str) -> Option<Vec<(String, String)>> {
    let mut copy = matrix.clone();
    parse_combined_rating_mut(&mut copy, text, stage_id, false, None).map(|(ratings, _)| ratings)
}

struct Reader<'a> {
    matrix: Matrix,
    matrix_changed: bool,
    base_setup: &'a HazopSetup,
    choices: &'a RatingChoices,
    split: bool,
    /// True when reading a Hazwright-exported workbook.
    hazwright: bool,
    /// The table being read numbers its entries.
    numbered: bool,
    /// For each column of due dates in the table being read, whether the day comes first.
    day_first: HashMap<usize, Option<bool>>,
    /// Boxes of due dates that could not be read as a day.
    unread_dates: usize,
    build: Builder,
    layout: Layout,
    report: Report,
    ratings: BTreeMap<(&'static str, String), RatingValue>,
    repeated_headings: usize,
    long_causes: usize,
    no_deviation: usize,
    ranks_differ: Vec<String>,
    combined_ranks_differ: Vec<String>,
    unmatched_combined: Vec<String>,
    /// Cause, column heading, the rank written, and whether the matrix says the same.
    ranks: Vec<(String, String, String, bool)>,
    /// Scenarios whose consequence lost a Hazwright sub-row letter, with the words
    /// as written, for putting back on a cause that turns out to have one consequence.
    lettered: Vec<(String, String)>,
}

/// A row's words, sorted by what they are.
#[derive(Default)]
struct Row {
    node: String,
    intent: String,
    /// Node fields exported between Node and Deviation in a Hazwright sheet: (heading, value).
    node_fields: Vec<(String, String)>,
    deviation: String,
    /// True when a Hazwright export explicitly marks this row as `(no causes recorded)`.
    empty_deviation: bool,
    guideword: String,
    parameter: String,
    cause: String,
    consequence: String,
    /// The consequence as written, when a Hazwright sub-row letter was taken off it.
    lettered: Option<(String, String)>, // letter, words as written
    /// The cause's number in a Hazwright export ("No." or "Cause Ref"), without any sub-row letter.
    reference: String,
    /// A sub-row letter attached to the reference, such as "a" from "1.1.1a".
    ref_letter: Option<String>,
    safeguards: Vec<String>,
    /// The number each had in the file ("" when it had none), and its words.
    recommendations: Vec<(String, String)>,
    /// Owner, due date and status: the name it is kept under, its heading, and its lines.
    tracking: Vec<(&'static str, String, Vec<String>)>,
    /// Heading and words, for columns of the team's own.
    own: Vec<(String, String)>,
    /// Name of the value on the cause, and the id of the level.
    rating: Vec<(String, String)>,
    /// The id of the consequence category the severity is for.
    category: Option<String>,
    /// Heading and words of a risk rank, and whether it is the one before safeguards.
    rank: Vec<(String, String, bool)>,
}

impl Reader<'_> {
    /// Where safeguards are rated against, and where without them.
    fn stage_id(&self, before: bool) -> Option<String> {
        let stages = &self.matrix.stages;
        match (before, stages.len()) {
            (_, 0) | (true, 1) => None,
            (true, _) => Some(stages[0].id.clone()),
            (false, 1) => Some(stages[0].id.clone()),
            (false, _) => Some(stages[1].id.clone()),
        }
    }

    fn rate(&mut self, axis: &'static str, value: &str) -> Option<String> {
        let key = match_key(value);
        let (levels, chosen) = match axis {
            "severity" => (&self.matrix.severities, self.choices.severity.get(&key)),
            _ => (&self.matrix.likelihoods, self.choices.likelihood.get(&key)),
        };
        let level = match chosen {
            Some(id) => levels.iter().find(|l| l.id == *id).map(|l| l.id.clone()),
            None => matching_level(value, levels),
        };
        let seen = self.ratings.entry((axis, key.clone())).or_insert_with(|| RatingValue {
            axis,
            key,
            value: clean(value),
            count: 0,
            level: level.clone().unwrap_or_default(),
        });
        seen.count += 1;
        level
    }

    fn sort(&mut self, cells: &[String], headings: &[String], roles: &[Role], place: &str) -> Row {
        let mut row = Row::default();
        let has_deviation = roles.contains(&Role::Deviation);
        let node_field_range = hazwright_node_field_range(self.hazwright, roles);
        let numbered = self.numbered;
        let one = |words: &str| {
            if numbered { numbered_entries(words).join(" ") } else { clean(words) }
        };
        // The category decides where the severity goes, so it is read first.
        if let Some(words) = roles.iter().position(|r| *r == Role::Category).and_then(|at| cells.get(at)) {
            let key = match_key(words);
            row.category = self
                .matrix
                .categories
                .iter()
                .find(|c| {
                    let name = match_key(&c.name);
                    !key.is_empty()
                        && name.strip_prefix(&key).is_some_and(|rest| rest.is_empty() || rest.starts_with(':'))
                })
                .map(|c| c.id.clone());
        }
        for (i, cell) in cells.iter().enumerate() {
            let words = cell.trim();
            if words.is_empty() {
                continue;
            }
            let heading = headings.get(i).map(String::as_str).unwrap_or("Column");
            let role = roles.get(i).copied().unwrap_or_default();
            match role {
                Role::Node => {
                    let name = if self.hazwright { strip_node_number(words) } else { words };
                    row.node = name.into();
                }
                Role::NodeIntent => row.intent = words.into(),
                Role::Deviation => {
                    let text = one(words);
                    row.deviation = if self.hazwright { strip_deviation_number(&text).into() } else { text };
                }
                Role::Guideword if !has_deviation => row.guideword = words.into(),
                Role::Parameter if !has_deviation => row.parameter = words.into(),
                Role::Keep if node_field_range.as_ref().is_some_and(|r| r.contains(&i)) => {
                    row.node_fields.push((heading.into(), clean(words)));
                }
                Role::Keep if self.hazwright && helper_column(heading) == Some(Helper::Reference) => {
                    let (base, letter) = split_hazwright_ref(words);
                    row.reference = base;
                    row.ref_letter = letter;
                }
                // Worked out again from the LOPA sheets: not a column of the study.
                Role::Keep if self.hazwright && helper_column(heading) == Some(Helper::Derived) => {}
                Role::Guideword | Role::Parameter | Role::Keep => row.own.push((heading.into(), words.into())),
                Role::Cause => {
                    if self.hazwright && words.eq_ignore_ascii_case("(no causes recorded)") {
                        row.empty_deviation = true;
                        continue;
                    }
                    if words.contains('\n') {
                        self.long_causes += 1;
                    }
                    row.cause = one(words);
                }
                Role::Consequence => {
                    let text = one(words);
                    if self.hazwright
                        && let Some((letter, rest)) = sub_row_letter(&text)
                    {
                        row.consequence = rest.to_owned();
                        row.lettered = Some((letter.to_owned(), text));
                    } else {
                        row.consequence = text;
                    }
                }
                Role::Safeguards => row.safeguards.extend(self.items(words, 'S').into_iter().map(|(_, s)| s)),
                Role::Recommendations => row.recommendations.extend(self.items(words, 'R')),
                Role::RecommendationOwner | Role::RecommendationDue | Role::RecommendationStatus => {
                    let lines = listed(words, true).into_iter().map(|(_, line)| line);
                    let (key, lines) = match role {
                        Role::RecommendationOwner => ("owner", Some(lines.collect())),
                        Role::RecommendationStatus => ("status", Some(lines.map(|line| status(&line)).collect())),
                        _ => {
                            let order = self.day_first.get(&i).copied().flatten();
                            ("dueDate", lines.map(|line| due_date(&line, order)).collect::<Option<Vec<String>>>())
                        }
                    };
                    match lines {
                        Some(lines) => row.tracking.push((key, heading.into(), lines)),
                        // Not plainly a day, such as "next turnaround": keep the words in view.
                        None => {
                            self.unread_dates += 1;
                            row.own.push((format!("{heading}, as written"), words.into()));
                        }
                    }
                }
                Role::Category => {
                    if row.category.is_none() {
                        row.own.push((heading.into(), words.into()));
                    }
                }
                Role::Skip => {
                    let title = format!("Column “{heading}” (left out by choice)");
                    self.report.leave_out(&title, format!("{place}: {words}"));
                }
                Role::SeverityBefore | Role::Severity | Role::LikelihoodBefore | Role::Likelihood => {
                    let before = matches!(role, Role::SeverityBefore | Role::LikelihoodBefore);
                    let axis =
                        if matches!(role, Role::SeverityBefore | Role::Severity) { "severity" } else { "likelihood" };
                    let level = self.rate(axis, words);
                    let key = self.stage_id(before).and_then(|stage| match axis {
                        "severity" => row
                            .category
                            .clone()
                            .or_else(|| self.matrix.categories.first().map(|c| c.id.clone()))
                            .map(|c| format!("risk.{stage}.s.{c}")),
                        _ => Some(format!("risk.{stage}.l")),
                    });
                    match (key, level) {
                        (Some(key), Some(level)) => row.rating.push((key, level)),
                        // No level means it: keep the words where they can be seen.
                        _ => {
                            let said = !before || heading.to_lowercase().contains("before");
                            let tag = if said { "" } else { " before" };
                            row.own.push((format!("{heading}{tag}, as written"), words.into()));
                        }
                    }
                }
                Role::RiskBefore | Role::Risk => {
                    let before = role == Role::RiskBefore;
                    let mut rank_mismatch = None;
                    if let Some(stage_id) = self.stage_id(before)
                        && let Some((parsed, added_cat)) = parse_combined_rating_mut(
                            &mut self.matrix,
                            words,
                            &stage_id,
                            self.hazwright,
                            Some(&mut rank_mismatch),
                        )
                    {
                        if added_cat {
                            self.matrix_changed = true;
                        }
                        row.rating.extend(parsed);
                        let stage_name =
                            self.matrix.stages.iter().find(|s| s.id == stage_id).map_or(heading, |s| s.name.as_str());
                        self.layout.builtin(&format!("risk:{stage_id}"), stage_name);
                    } else {
                        let name = if before { "Risk rank before, as written" } else { "Risk rank, as written" };
                        row.rank.push((name.into(), words.into(), before));
                        if self.hazwright {
                            if let Some(detail) = rank_mismatch {
                                self.combined_ranks_differ.push(format!("{place} ({heading}): {detail}"));
                            } else {
                                self.unmatched_combined.push(format!("{place} ({heading}): {}", clean(words)));
                            }
                        }
                    }
                }
            }
        }
        row
    }

    /// The safeguards or recommendations of one box, each with its number in the file.
    fn items(&mut self, words: &str, letter: char) -> Vec<(String, String)> {
        if self.hazwright {
            return entries(words, self.split)
                .into_iter()
                .map(|line| (String::new(), strip_item_ref(&line, letter)))
                .collect();
        }
        let list = listed(words, self.split);
        if list.iter().all(|(number, _)| number.is_empty()) {
            return if self.numbered && self.split { numbered_pairs(words) } else { list };
        }
        self.report.note_numbers();
        list
    }

    /// Gives the row's owner, due date and status to its recommendations: line by line when there
    /// is one for each, and otherwise the same to all of them.
    fn track(&mut self, row: &Row, recommendations: &[String], place: &str) {
        for (key, heading, lines) in &row.tracking {
            for (at, id) in recommendations.iter().enumerate() {
                let value = match lines.len() == recommendations.len() {
                    true => lines[at].clone(),
                    false => lines.join("; "),
                };
                let there = self.build.get(id).values.get(*key).cloned().unwrap_or_default();
                if *key == "owner" || there.is_empty() {
                    self.build.value(id, key, &value);
                } else if there != value {
                    let title = "A second due date or status for the same recommendation";
                    self.report.leave_out(title, format!("{place}, {heading}: {value} (kept: {there})"));
                }
            }
        }
    }

    /// Compares a rank written in the file with the one this matrix gives. True only
    /// when both ratings are known and give the same rank.
    fn check_rank(&mut self, row: &Row, written: &str, before: bool, place: &str) -> bool {
        let stages = &self.matrix.stages;
        let Some(stage) = (if before { stages.first() } else { stages.get(1).or(stages.first()) }) else {
            return false;
        };
        let level = |key: String| row.rating.iter().find(|(k, _)| *k == key).map(|(_, id)| id.clone());
        let likelihood = level(format!("risk.{}.l", stage.id));
        let category = row.category.clone().or_else(|| self.matrix.categories.first().map(|c| c.id.clone()));
        let severity = category.and_then(|c| level(format!("risk.{}.s.{c}", stage.id)));
        let (Some(likelihood), Some(severity)) = (likelihood, severity) else { return false };
        let row_at = self.matrix.likelihoods.iter().position(|l| l.id == likelihood);
        let column_at = self.matrix.severities.iter().position(|s| s.id == severity);
        let (Some(l), Some(s)) = (row_at, column_at) else { return false };
        let Some(rank) = self.matrix.risks.iter().find(|r| r.id == self.matrix.cells[l][s]) else { return false };
        let same = match_key(&rank.name) == match_key(written);
        if !same {
            self.ranks_differ.push(format!("{place}: the file says {written}, this matrix says {}", rank.name));
        }
        same
    }

    fn data_row(&mut self, context: &mut Context, row: Row, fallback_node: &str, place: &str) {
        if row.recommendations.is_empty() {
            for (_, heading, lines) in &row.tracking {
                let title = "Owner, due date or status with no recommendation beside it";
                self.report.leave_out(title, format!("{place}, {heading}: {}", lines.join("; ")));
            }
        }
        if !row.node.is_empty() {
            context.set_node(&row.node);
        }
        if !row.intent.is_empty() {
            context.intent.clone_from(&row.intent);
        }
        if !row.deviation.is_empty() {
            context.set_deviation(&row.deviation);
        } else if !row.guideword.is_empty() || !row.parameter.is_empty() {
            if !row.guideword.is_empty() {
                context.guideword.clone_from(&row.guideword);
            }
            if !row.parameter.is_empty() {
                context.parameter.clone_from(&row.parameter);
            }
            let name = composed(&context.guideword, &context.parameter);
            context.set_deviation(&name);
        }
        let has_words = !row.cause.is_empty()
            || !row.consequence.is_empty()
            || !row.safeguards.is_empty()
            || !row.recommendations.is_empty()
            || !row.own.is_empty()
            || !row.rating.is_empty()
            || !row.rank.is_empty();
        if context.node.is_empty() {
            context.node = fallback_node.to_owned();
        }
        let node = self.build.node(&context.node);
        if !context.intent.is_empty() {
            let detail = &mut self.build.get(&node).detail;
            let intent = clean(&context.intent);
            if detail.is_empty() {
                *detail = intent;
            } else if !detail.contains(&intent) {
                *detail = format!("{detail}; {intent}");
            }
        }
        for (id, name, words) in &context.fields {
            let (id, name) =
                if id == DRAWINGS { drawing_box(self.base_setup) } else { (id.to_owned(), name.to_owned()) };
            self.layout.node_field(&id, &name);
            // The same line is printed again at the head of every page.
            let key = format!("col.{id}");
            if !self.build.get(&node).values.get(&key).is_some_and(|there| there.contains(words.as_str())) {
                self.build.value(&node, &key, words);
            }
        }
        for (heading, words) in &row.node_fields {
            let id = self.layout.node_field_by_name(heading, self.base_setup);
            let key = format!("col.{id}");
            if !self.build.get(&node).values.get(&key).is_some_and(|there| there.contains(words.as_str())) {
                self.build.value(&node, &key, words);
            }
        }
        if context.deviation.is_empty() {
            if !has_words || row.empty_deviation {
                return;
            }
            self.no_deviation += 1;
        }
        let name = if context.deviation.is_empty() { "Not stated" } else { &context.deviation };
        let deviation = self.build.deviation(&node, name);
        if !has_words || row.empty_deviation {
            return;
        }

        // Does this row carry on the cause above, or start one? A blank cause box is
        // another row of the cause above; so is the same wording again (a merged cell
        // is read as its words on every row it spans). A Hazwright export numbers its
        // causes, which tells two causes with the same words apart.
        let letter = row.lettered.as_ref().map(|(letter, _)| letter.clone()).or_else(|| row.ref_letter.clone());
        let same_cause = context.cause.as_ref().is_some_and(|current| {
            if row.cause.is_empty() {
                return true;
            }
            if !row.reference.is_empty() && !current.reference.is_empty() {
                return row.reference == current.reference;
            }
            match_key(&row.cause) == match_key(&current.text)
        });
        // And the same consequence: more safeguards for it, or ratings it lacked.
        let same_scenario = same_cause
            && context.cause.as_ref().is_some_and(|current| {
                let same_consequence = match (&letter, &current.letter) {
                    (Some(this), Some(that)) => this == that,
                    _ => row.consequence.is_empty() || row.consequence == current.consequence,
                };
                let values = &self.build.get(&current.scenario).values;
                let same_rating =
                    row.rating.iter().all(|(key, level)| values.get(key).is_none_or(|there| there == level));
                same_consequence && same_rating
            });
        let scenario = match context.cause.as_mut() {
            Some(current) if same_scenario => current.scenario.clone(),
            Some(current) if same_cause => {
                // Another consequence of the cause above.
                let mut consequence = row.consequence.clone();
                if consequence.is_empty() && letter.is_none() {
                    consequence.clone_from(&current.consequence);
                }
                let id = self.build.consequence(&current.cause, &consequence);
                current.scenario.clone_from(&id);
                current.consequence = consequence;
                current.letter.clone_from(&letter);
                if current.reference.is_empty() {
                    current.reference.clone_from(&row.reference);
                }
                id
            }
            _ => {
                let cause = self.build.new_cause(&deviation, &row.cause);
                let id = self.build.consequence(&cause, &row.consequence);
                context.cause = Some(Current {
                    cause,
                    text: row.cause.clone(),
                    reference: row.reference.clone(),
                    scenario: id.clone(),
                    consequence: row.consequence.clone(),
                    letter: letter.clone(),
                });
                id
            }
        };
        if let Some((_, written)) = &row.lettered {
            self.lettered.push((scenario.clone(), written.clone()));
        }
        for (heading, words, before) in &row.rank {
            let confirmed = self.check_rank(&row, words, *before, place);
            self.ranks.push((scenario.clone(), heading.clone(), words.clone(), confirmed));
        }
        for (key, level) in &row.rating {
            self.build.get(&scenario).values.insert(key.clone(), level.clone());
        }
        for text in &row.safeguards {
            self.build.item(&scenario, Kind::Safeguard, text);
        }
        let mut recommendations = Vec::new();
        for (number, text) in &row.recommendations {
            if let Some(id) = self.build.item(&scenario, Kind::Recommendation, text) {
                self.build.previous_number(&id, number);
                recommendations.push(id);
            }
        }
        self.track(&row, &recommendations, place);
        for (heading, words) in &row.own {
            let column = self.layout.own(heading, words);
            self.build.value(&scenario, &format!("col.{column}"), words);
        }
    }
}

/// The rating points these tables have a column for, by id.
pub(crate) fn stages_in(plans: &[TablePlan], matrix: &Matrix) -> Vec<String> {
    let roles: HashSet<Role> = plans.iter().filter(|p| p.include).flat_map(|p| p.roles.iter().copied()).collect();
    let before = [Role::SeverityBefore, Role::LikelihoodBefore, Role::RiskBefore].iter().any(|r| roles.contains(r));
    let after = [Role::Severity, Role::Likelihood, Role::Risk].iter().any(|r| roles.contains(r));
    let (first, second) = (matrix.stages.first(), matrix.stages.get(1).or(matrix.stages.first()));
    [(before, first), (after, second)]
        .into_iter()
        .filter(|(has, _)| *has)
        .filter_map(|(_, s)| Some(s?.id.clone()))
        .collect()
}

pub struct Input<'a> {
    pub tables: &'a [Table],
    pub plans: &'a [TablePlan],
    pub document: bool,
    /// True when the workbook is a Hazwright Excel export.
    pub hazwright: bool,
    /// The file's name, for a node that has no other.
    pub stem: &'a str,
    pub matrix: &'a Matrix,
    pub setup: &'a HazopSetup,
    pub choices: &'a RatingChoices,
    pub split_lines: bool,
    pub review_column: bool,
}

pub fn convert(input: Input) -> (Outcome, Vec<RatingValue>) {
    let mut reader = Reader {
        matrix: input.matrix.clone(),
        matrix_changed: false,
        base_setup: input.setup,
        choices: input.choices,
        split: input.split_lines,
        hazwright: input.hazwright,
        numbered: false,
        day_first: HashMap::new(),
        unread_dates: 0,
        build: Builder::default(),
        layout: Layout::default(),
        report: Report::default(),
        ratings: BTreeMap::new(),
        repeated_headings: 0,
        long_causes: 0,
        no_deviation: 0,
        ranks_differ: Vec::new(),
        combined_ranks_differ: Vec::new(),
        unmatched_combined: Vec::new(),
        ranks: Vec::new(),
        lettered: Vec::new(),
    };
    if input.hazwright {
        let note = "Hazwright Excel export detected: only the HAZOP worksheet is imported. \
                    LOPA sheets are not imported from Excel — use “Export study file” for a full copy.";
        reader.report.notes.push(note.to_owned());
        reader.report.warn(note);
    }
    let mut context = Context::default();
    for (table, plan) in input.tables.iter().zip(input.plans) {
        if !input.document {
            context = Context::default();
        }
        if !plan.include {
            let title = format!("“{}” (not imported)", table.name);
            for (at, row) in table.rows.iter().enumerate() {
                // Headings above a later table still apply to it.
                if input.document
                    && let Some(found) = banner(row)
                {
                    context.apply(found);
                }
                if filled(row) > 0 {
                    let words: Vec<&str> = row.iter().map(String::as_str).filter(|c| !c.trim().is_empty()).collect();
                    reader.report.leave_out(&title, format!("row {}: {}", at + 1, words.join(" | ")));
                }
            }
            continue;
        }
        let headings = headings(table, plan.header_row);
        reader.note_columns(table, &headings, &plan.roles);
        let start = plan.header_row.map_or(0, |at| at + 1);
        reader.numbered = is_numbered(table, &plan.roles, start);
        if reader.numbered {
            reader.report.note_numbers();
        }
        let due_columns = plan.roles.iter().enumerate().filter(|(_, role)| **role == Role::RecommendationDue);
        reader.day_first = due_columns
            .map(|(at, _)| (at, day_first(table.rows.iter().skip(start).filter_map(|r| r.get(at)).map(String::as_str))))
            .collect();
        // Above the headings are titles, and often the node's name.
        for (at, row) in table.rows.iter().enumerate().take(start.saturating_sub(1)) {
            match banner(row) {
                Some(found) => context.apply(found),
                None if filled(row) > 0 => {
                    let words: Vec<&str> = row.iter().map(String::as_str).filter(|c| !c.trim().is_empty()).collect();
                    let title = "Lines above the column headings";
                    reader.report.leave_out(title, format!("{}, row {}: {}", table.name, at + 1, words.join(" | ")));
                }
                None => {}
            }
        }
        let fallback = if input.document || input.tables.len() == 1 { input.stem } else { &table.name };
        let heading_words: Vec<String> = plan
            .header_row
            .and_then(|at| table.rows.get(at))
            .map(|r| r.iter().map(|c| match_key(c)).collect())
            .unwrap_or_default();
        for (at, cells) in table.rows.iter().enumerate().skip(start) {
            if filled(cells) == 0 {
                continue;
            }
            let place = format!("{}, row {}", table.name, at + 1);
            if !heading_words.is_empty() && cells.iter().map(|c| match_key(c)).eq(heading_words.iter().cloned()) {
                reader.repeated_headings += 1;
                continue;
            }
            if let Some(found) = banner(cells) {
                if found.contains(&Banner::Other) {
                    reader.report.leave_out("Other details beside headings", format!("{place}: {}", cells.join(" ")));
                }
                context.apply(found);
                continue;
            }
            let row = reader.sort(cells, &headings, &plan.roles, &place);
            reader.data_row(&mut context, row, fallback, &place);
        }
    }
    reader.finish(input.setup, input.review_column)
}

impl Reader<'_> {
    /// Sets up the columns in the order, and with the headings, of the file.
    fn note_columns(&mut self, table: &Table, headings: &[String], roles: &[Role]) {
        let node_field_range = hazwright_node_field_range(self.hazwright, roles);
        for (i, (heading, role)) in headings.iter().zip(roles).enumerate() {
            let meaning = match role {
                Role::Cause => Some("cause"),
                Role::Consequence => Some("consequence"),
                Role::Safeguards => Some("safeguards"),
                Role::Recommendations => Some("recommendations"),
                _ => None,
            };
            if let Some(id) = meaning {
                self.layout.builtin(id, heading);
            }
            let stage = match role {
                Role::SeverityBefore | Role::LikelihoodBefore if self.matrix.stages.len() > 1 => {
                    self.matrix.stages.first()
                }
                Role::RiskBefore if self.hazwright && self.matrix.stages.len() > 1 => self.matrix.stages.first(),
                Role::Severity | Role::Likelihood => self.matrix.stages.get(1).or(self.matrix.stages.first()),
                Role::Risk if self.hazwright => self.matrix.stages.get(1).or(self.matrix.stages.first()),
                _ => None,
            };
            if let Some(stage) = stage {
                let id = format!("risk:{}", stage.id);
                self.layout.builtin(&id, &stage.name);
            }
            if *role == Role::Keep && node_field_range.as_ref().is_some_and(|r| r.contains(&i)) {
                if !heading.starts_with("Column ") {
                    self.layout.node_field_by_name(heading, self.base_setup);
                }
                self.report.notes.push(format!("{}: column “{heading}” read as nodeField", table.name));
                continue;
            }
            // A column of the team's own keeps its place even if its first rows are empty.
            if *role == Role::Keep
                && !heading.starts_with("Column ")
                && !(self.hazwright && helper_column(heading).is_some())
            {
                self.layout.own(heading, "");
            }
            let became =
                serde_json::to_value(role).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();
            self.report.notes.push(format!("{}: column “{heading}” read as {became}", table.name));
        }
    }

    fn finish(mut self, base: &HazopSetup, review_column: bool) -> (Outcome, Vec<RatingValue>) {
        self.build.settle_previous_numbers();
        let report = &mut self.report;
        if self.repeated_headings > 0 {
            report.notes.push(format!("{} repeated rows of column headings were passed over.", self.repeated_headings));
        }
        if self.long_causes > 0 {
            report.warn(match self.long_causes {
                1 => "1 cause box held several lines. It was kept as one cause: split it if it holds more than one."
                    .to_owned(),
                n => format!(
                    "{n} cause boxes held several lines. Each was kept as one cause: split any that are separate."
                ),
            });
        }
        if self.no_deviation > 0 {
            report.warn(format!(
                "Rows with no deviation are under “Not stated” ({}).",
                crate::report::number(self.no_deviation, "row")
            ));
        }
        if self.unread_dates > 0 {
            report.warn(match self.unread_dates {
                1 => {
                    "1 due date could not be read as one day. It is kept as written, in a column of its own.".to_owned()
                }
                n => format!(
                    "{n} due dates could not be read as one day. They are kept as written, in a column of their own."
                ),
            });
        }
        // A rank the matrix gives by itself need not be kept twice.
        let ranks = std::mem::take(&mut self.ranks);
        let kept: HashSet<&str> =
            ranks.iter().filter(|(_, _, _, confirmed)| !*confirmed).map(|(_, h, _, _)| h.as_str()).collect();
        for (scenario, heading, words, _) in &ranks {
            if kept.contains(heading.as_str()) {
                let column = self.layout.own(heading, words);
                self.build.value(scenario, &format!("col.{column}"), words);
            }
        }
        let report = &mut self.report;
        if !self.ranks_differ.is_empty() {
            report.warn(match self.ranks_differ.len() {
                1 => "1 risk rank in the file differs from this study's matrix. The file's ranks are kept beside it."
                    .to_owned(),
                n => format!(
                    "{n} risk ranks in the file differ from this study's matrix. The file's ranks are kept beside them."
                ),
            });
            report.notes.append(&mut self.ranks_differ);
        }
        if !self.combined_ranks_differ.is_empty() {
            report.warn(match self.combined_ranks_differ.len() {
                1 => "1 rating cell has a written rank that differs from this study's matrix. \
                      It is kept as written so the rank is not changed — choose your own setup file (.hazsetup) \
                      to apply those company ranks."
                    .to_owned(),
                n => format!(
                    "{n} rating cells have written ranks that differ from this study's matrix. \
                     They are kept as written so the ranks are not changed — choose your own setup file (.hazsetup) \
                     to apply those company ranks."
                ),
            });
            report.notes.append(&mut self.combined_ranks_differ);
        }
        if !self.unmatched_combined.is_empty() {
            report.warn(match self.unmatched_combined.len() {
                1 => "1 rating cell had a code not in this study's matrix. It is kept as written.".to_owned(),
                n => format!("{n} rating cells had codes not in this study's matrix. They are kept as written."),
            });
            report.notes.append(&mut self.unmatched_combined);
        }
        let unmatched = self.ratings.values().filter(|r| r.level.is_empty()).count();
        if unmatched > 0 {
            report.warn(match unmatched {
                1 => "1 rating value matches no level of the matrix. It is kept as words, not as a rating.".to_owned(),
                n => format!("{n} rating values match no level of the matrix. They are kept as words, not as ratings."),
            });
        }
        for rating in self.ratings.values() {
            report.notes.push(format!(
                "{} “{}” ({} times): {}",
                rating.axis,
                rating.value,
                rating.count,
                if rating.level.is_empty() { "kept as words".to_owned() } else { format!("level {}", rating.level) }
            ));
        }
        let (mut setup, renamed) = hazop_setup(base, &self.layout, review_column);
        if self.hazwright {
            // The Review column of an earlier import stands before Cause, one answer to a consequence.
            let reviews = |c: &&mut Column| matches!(match_key(&c.name).as_str(), "review" | "update review");
            setup.columns.iter_mut().filter(reviews).for_each(|c| c.per_row = true);
        }
        // A column of the file that is a column of the template keeps the template's id.
        if !renamed.is_empty() {
            for record in &mut self.build.records {
                for (from, to) in &renamed {
                    if let Some(value) = record.values.remove(from) {
                        record.values.insert(to.clone(), value);
                    }
                }
            }
        }
        // Words that lost a sub-row letter get it back when their cause has only one
        // consequence: there the letter was part of the words.
        let mut consequences: HashMap<String, usize> = HashMap::new();
        for record in self.build.records.iter().filter(|r| r.kind == Kind::Scenario) {
            *consequences.entry(record.parent.clone().unwrap_or_default()).or_default() += 1;
        }
        for (scenario, written) in std::mem::take(&mut self.lettered) {
            let cause = self.build.parent_of(&scenario).unwrap_or_default();
            if consequences.get(&cause).copied().unwrap_or_default() <= 1 {
                self.build.get(&scenario).detail = clean(&written);
            }
        }
        self.build.settle_cause_side(&setup);
        let records = self.build.records;
        report.counts = crate::count(&records);
        let matrix = self.matrix_changed.then_some(self.matrix);
        let imported = Imported { matrix, hazop: Some(setup), lopa: None, records, ..Imported::default() };
        (Outcome { imported, report: self.report }, self.ratings.into_values().collect())
    }
}

/// The team's columns (from the standard setup or a template), laid out as the file
/// had them.
/// Also gives the value keys to rename, for a column of the file that turned out to be
/// one of the template's own.
fn hazop_setup(base: &HazopSetup, layout: &Layout, review_column: bool) -> (HazopSetup, Vec<(String, String)>) {
    let mut renamed = Vec::new();
    let mut left: Vec<Column> = base.columns.clone();
    let mut columns: Vec<Column> = Vec::with_capacity(layout.columns.len() + left.len() + 1);
    for wanted in &layout.columns {
        let wanted_key = match_key(&wanted.name);
        let found = left.iter().position(|c| {
            c.id == wanted.id || (c.kind == ColumnType::Text && !c.builtin && match_key(&c.name) == wanted_key)
        });
        let column = match found {
            Some(at) => {
                let mut column = left.remove(at);
                if column.id != wanted.id && !wanted.id.starts_with("risk:") {
                    renamed.push((value_key(&wanted.id), value_key(&column.id)));
                }
                column.hidden = false;
                if column.builtin {
                    column.name.clone_from(&wanted.name);
                }
                column
            }
            None if wanted.id.starts_with("risk:") => Column {
                id: wanted.id.clone(),
                name: wanted.name.clone(),
                kind: ColumnType::Risk,
                width: Width::Narrow,
                ..Column::default()
            },
            None => {
                let width = if wanted.longest <= 12 { Width::Narrow } else { Width::Normal };
                Column { id: wanted.id.clone(), name: wanted.name.clone(), width, ..Column::default() }
            }
        };
        columns.push(column);
    }
    // Built-in columns the file did not have go back where they usually stand.
    let order = hazwright_core::BUILTIN_COLUMNS;
    for (i, id) in order.iter().enumerate() {
        if let Some(at) = left.iter().position(|c| c.id == *id) {
            let after = order[..i].iter().rev().find_map(|before| columns.iter().position(|c| c.id == *before));
            columns.insert(after.map_or(0, |at| at + 1), left.remove(at));
        }
    }
    columns.append(&mut left);
    if review_column {
        columns.insert(0, review(&columns));
    }
    distinct_names(&mut columns);
    let mut node_fields = base.node_fields.clone();
    for (id, name) in &layout.node_fields {
        if !node_fields.iter().any(|f| f.id == *id) {
            node_fields.push(Column { id: id.clone(), name: name.clone(), ..Column::default() });
        }
    }
    (HazopSetup { columns, node_fields, ..base.clone() }, renamed)
}

/// For going through an old study: is each consequence still right? It goes first, so that it
/// stands beside the row number.
pub(crate) fn review(columns: &[Column]) -> Column {
    let taken = columns.iter().any(|c| match_key(&c.name) == "review");
    let choice = |id: &str, name: &str| Choice { id: id.into(), name: name.into(), ..Choice::default() };
    Column {
        id: "review".into(),
        name: if taken { "Update review".into() } else { "Review".into() },
        kind: ColumnType::List,
        choices: vec![
            choice("valid", "Still valid"),
            choice("changed", "Changed"),
            choice("gone", "No longer applies"),
            choice("new", "New"),
        ],
        per_row: true,
        ..Column::default()
    }
}

/// Two columns may not share a name, so a second one is numbered.
pub(crate) fn distinct_names(columns: &mut [Column]) {
    let mut seen: HashSet<String> = HashSet::with_capacity(columns.len());
    for column in columns.iter_mut().filter(|c| c.kind != ColumnType::Risk) {
        let mut name = column.name.clone();
        let mut key = match_key(&name);
        let mut n = 2;
        while !seen.insert(key) {
            name = format!("{} ({n})", column.name);
            key = match_key(&name);
            n += 1;
        }
        column.name = name;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recommendation_numbers(boxes: [&str; 2]) -> Vec<Option<String>> {
        let row = |cells: &[&str]| cells.iter().map(|c| (*c).to_owned()).collect::<Vec<_>>();
        let tables = [Table {
            name: "Table 1".into(),
            rows: vec![
                row(&["Deviations", "Causes", "Consequences", "Recommendations"]),
                row(&["1. No flow", "1. Valve shut", "1. Pump damage", boxes[0]]),
                row(&["1. No flow", "2. Pipe blocked", "1. Pump damage", boxes[1]]),
            ],
        }];
        let (outcome, _) = convert(Input {
            tables: &tables,
            plans: &plan(&tables, true),
            document: true,
            hazwright: false,
            stem: "test",
            matrix: &Matrix::default(),
            setup: &HazopSetup::default(),
            choices: &RatingChoices::default(),
            split_lines: true,
            review_column: false,
        });
        let records = outcome.imported.records;
        let recs = records.iter().filter(|r| r.kind == Kind::Recommendation);
        recs.map(|r| r.values.get("rec.previous_number").cloned()).collect()
    }

    #[test]
    fn recommendation_numbers_are_kept_when_they_run_through_the_study() {
        let numbers = recommendation_numbers(["4. Add a trip\n7. Test the alarm", "4. Add a trip"]);
        assert_eq!(numbers, [Some("4".to_owned()), Some("7".to_owned())]);
        // Each box counts from 1, so "1" says nothing about which one is meant.
        assert_eq!(recommendation_numbers(["1. Add a trip", "1. Test the alarm"]), [None, None]);
    }

    /// The shape of a PHA-Pro Word worksheet, with made-up words.
    #[test]
    fn a_numbered_worksheet_with_categories_keeps_everything() {
        let row = |cells: &[&str]| cells.iter().map(|c| (*c).to_owned()).collect::<Vec<_>>();
        let table = Table {
            name: "Table 1".into(),
            rows: vec![
                row(&["Node: 1. Test pump"]),
                row(&["Drawings / References: D-1;", "Design Conditions/Parameters: cold"]),
                row(&["Deviations", "Causes", "Consequences", "Effective Safeguards", "CAT", "S", "L"]),
                row(&[
                    "1. No flow",
                    "1. Valve shut",
                    "1. Pump damage",
                    "1. Flow alarm\n2. Operator rounds",
                    "ENV",
                    "2",
                    "3",
                ]),
                row(&["Drawings / References: D-1;", "Design Conditions/Parameters: cold"]),
                row(&["1. No flow", "2. Pipe blocked", "1. Pump damage", "1. Flow alarm", "", "", ""]),
            ],
        };
        let categories = vec![
            hazwright_core::Named { id: "pub".into(), name: "SAF".into() },
            hazwright_core::Named { id: "env".into(), name: "ENV: Environment".into() },
        ];
        let matrix = Matrix { categories, ..Matrix::default() };
        let tables = [table];
        let plans = plan(&tables, true);
        let (outcome, _) = convert(Input {
            tables: &tables,
            plans: &plans,
            document: true,
            hazwright: false,
            stem: "test",
            matrix: &matrix,
            setup: &HazopSetup::default(),
            choices: &RatingChoices::default(),
            split_lines: true,
            review_column: false,
        });
        let records = &outcome.imported.records;
        let of = |kind: Kind| records.iter().filter(|r| r.kind == kind).collect::<Vec<_>>();
        let words = |kind: Kind| of(kind).iter().map(|r| r.text.clone()).collect::<Vec<_>>();
        assert_eq!(words(Kind::Deviation), ["No flow"]);
        assert_eq!(words(Kind::Cause), ["Valve shut", "Pipe blocked"]);
        assert_eq!(words(Kind::Scenario), ["", ""]);
        assert_eq!(words(Kind::Safeguard), ["Flow alarm", "Operator rounds"]);
        assert_eq!(of(Kind::Link).len(), 3);
        assert!(of(Kind::Scenario)[0].values.contains_key("risk.after.s.env"));
        let node = of(Kind::Node)[0];
        assert_eq!(node.values.get("col.drawing").map(String::as_str), Some("D-1"));
        assert_eq!(node.values.get("col.node_design").map(String::as_str), Some("cold"));
    }

    /// Repeated RiskRanking columns stay separate as before and after safeguards (E4).
    #[test]
    fn repeated_risk_ranking_columns_stay_separate_before_and_after() {
        let row = |cells: &[&str]| cells.iter().map(|c| (*c).to_owned()).collect::<Vec<_>>();
        let table = Table {
            name: "Sheet1".into(),
            rows: vec![
                row(&["Cause", "Consequence", "RiskRanking", "Safeguards", "RiskRanking"]),
                row(&["Valve fails closed", "Overpressure", "TEST-B", "PSV-101", "TEST-A"]),
            ],
        };
        let matrix = Matrix::default();
        let tables = [table];
        let plans = plan(&tables, false);
        assert_eq!(plans[0].roles, [Role::Cause, Role::Consequence, Role::RiskBefore, Role::Safeguards, Role::Risk]);
        let (outcome, _) = convert(Input {
            tables: &tables,
            plans: &plans,
            document: false,
            hazwright: false,
            stem: "test",
            matrix: &matrix,
            setup: &HazopSetup::default(),
            choices: &RatingChoices::default(),
            split_lines: true,
            review_column: false,
        });
        let scenario = outcome.imported.records.iter().find(|r| r.kind == Kind::Scenario).unwrap();
        let cols = &outcome.imported.hazop.as_ref().unwrap().columns;
        let before_col = cols.iter().find(|c| c.name == "Risk rank before, as written").unwrap();
        let after_col = cols.iter().find(|c| c.name == "Risk rank, as written").unwrap();
        assert_eq!(scenario.values.get(&format!("col.{}", before_col.id)).map(String::as_str), Some("TEST-B"));
        assert_eq!(scenario.values.get(&format!("col.{}", after_col.id)).map(String::as_str), Some("TEST-A"));
    }

    #[test]
    fn matches_word_and_combined_hazwright_ratings() {
        let mut matrix = Matrix::default();
        assert_eq!(matching_level("4 Major", &matrix.severities).as_deref(), Some("s4"));
        assert_eq!(matching_level("D Likely", &matrix.likelihoods).as_deref(), Some("l4"));
        assert_eq!(matching_level("Major 4", &matrix.severities).as_deref(), Some("s4"));

        let single = parse_combined_rating(&matrix, "4D High", "before").unwrap();
        assert!(single.contains(&("risk.before.s.people".into(), "s4".into())));
        assert!(single.contains(&("risk.before.l".into(), "l4".into())));

        matrix.categories.push(hazwright_core::Named { id: "env".into(), name: "Environment".into() });
        let multi = parse_combined_rating(&matrix, "People: 4D High\nEnvironment: 2B Low", "after").unwrap();
        assert!(multi.contains(&("risk.after.s.people".into(), "s4".into())));
        assert!(multi.contains(&("risk.after.s.env".into(), "s2".into())));
        assert!(multi.contains(&("risk.after.l".into(), "l2".into())));

        // Code-only and case/whitespace-varying matching ranks parse cleanly.
        assert!(parse_combined_rating(&matrix, "4C", "before").is_some());
        assert!(parse_combined_rating(&matrix, "4C  high ", "before").is_some());

        // Stricter or custom rank names that disagree with the matrix cell are rejected with a mismatch note.
        let mut mismatch = None;
        assert!(parse_combined_rating_mut(&mut matrix, "4C Extreme", "before", true, Some(&mut mismatch)).is_none());
        assert!(mismatch.as_deref().is_some_and(|m| m.contains("Extreme") && m.contains("High")));

        let mut custom_mismatch = None;
        assert!(
            parse_combined_rating_mut(
                &mut matrix,
                "People: 4C Undesirable",
                "before",
                true,
                Some(&mut custom_mismatch),
            )
            .is_none()
        );
        assert!(custom_mismatch.as_deref().is_some_and(|m| m.contains("Undesirable") && m.contains("High")));
    }
}
