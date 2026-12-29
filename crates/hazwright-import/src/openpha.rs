//! Kenexis Open-PHA studies. They are JSON, so nothing has to be guessed about
//! where things are. What Hazwright has no place for is listed in the report, and
//! a field this file has never heard of is listed too.
//!
//! The shape, in brief:
//!
//! ```text
//! Nodes > Deviations > Causes > Consequences --ids--> Safeguards, Pha_Recommendations
//! Risk_Criteria: Likelihoods, Severities (one scale per type), Intersections, Risk_Rankings
//! ```

use std::collections::{BTreeMap, HashMap, HashSet};

use hazwright_core::{
    Column, ColumnType, HazopSetup, Imported, Kind, Level, LopaSetup, Matrix, Named, Record, RiskLevel, Width, clean,
    match_key,
};
use serde_json::Value;

use crate::Outcome;
use crate::build::Builder;
use crate::report::Report;
use crate::tabular::{distinct_names, review};

/// A field's words. Open-PHA writes "null" for a list with nothing picked.
fn text(value: &Value, key: &str) -> String {
    let words = match value.get(key) {
        Some(Value::String(words)) => words.trim().to_owned(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(yes)) => yes.to_string(),
        _ => String::new(),
    };
    if words == "null" { String::new() } else { words }
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value.get(key).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// The ids in a list such as `Safeguard_IDs`. "empty" marks a blank line.
fn ids(value: &Value, key: &str) -> Vec<String> {
    list(value, key).iter().map(|entry| text(entry, "ID")).filter(|id| !id.is_empty() && id != "empty").collect()
}

/// The entries of one of the study's lists, by id.
fn by_id<'a>(study: &'a Value, key: &str) -> HashMap<String, &'a Value> {
    list(study, key).iter().map(|entry| (text(entry, "ID"), entry)).collect()
}

const STUDY: &[&str] = &[
    "Overview",
    "Settings",
    "Team_Members",
    "Sessions",
    "Team_Members_Sessions",
    "Revalidation_History",
    "Nodes",
    "Safeguards",
    "Pha_Recommendations",
    "Pha_Comments",
    "Lopa_Recommendations",
    "Lopa_Comments",
    "Parking_Lot",
    "Drawings",
    "Risk_Criteria",
    "Check_Lists",
    "Check_List_Recommendations",
];
const NODE: &[&str] = &[
    "ID",
    "Node_Description",
    "Intention",
    "Boundary",
    "Design_Conditions",
    "Operating_Conditions",
    "Node_Color",
    "Hazardous_Materials",
    "Equipment_Tags",
    "Location",
    "Node_Comments",
    "Session_IDs",
    "Drawing_IDs",
    "Deviations",
];
const DEVIATION: &[&str] =
    &["ID", "Deviation", "Guide_Word", "Parameter", "Design_Intent", "Deviation_Comments", "Causes"];
const CAUSE: &[&str] = &["ID", "Cause", "Cause_Type", "Enabling_Events", "Cause_Hackable", "Frequency", "Consequences"];
const CONSEQUENCE: &[&str] = &[
    "ID",
    "Consequence",
    "Likelihood_ID_Before_Safeguards",
    "Risk_Rank_ID_Before_Safeguards",
    "Likelihood_ID",
    "Risk_Rank_ID",
    "Lopa_Required",
    "Recommended_Sil",
    "Pha_Recommendation_IDs",
    "Likelihood_ID_After_Recommendations",
    "Risk_Rank_ID_After_Recommendations",
    "Pha_Comment_IDs",
    "Lopa_Recommendation_IDs",
    "Lopa_Comment_IDs",
    "Consequence_Type_ID",
    "Consequence_Severity_ID_Before_Safeguards",
    "Consequence_Severity_ID",
    "Consequence_Severity_ID_After_Recommendations",
    "Lopa_Risk_Rank_ID",
    "Conditional_Modifiers",
    "Safeguard_IDs",
    "Tmel",
    "Mel",
    "Lopa_Ratio",
    "Rrf",
    "Scenario_Hackable",
];
const SAFEGUARD: &[&str] = &[
    "ID",
    "Safeguard",
    "Safeguard_Type",
    "Safeguard_Independent",
    "Safeguard_Auditable",
    "Safeguard_Effective",
    "Safeguard_Hackable",
    "Is_Safeguard",
    "Is_Ipl",
    "Ipl_Tag",
    "Safety_Critical",
    "Selected_Sil",
    "Required_Response_Time",
    "Test_Interval",
    "Safeguard_Library_Id",
    "Pfd",
];

/// Lists any words held under a name this file does not know.
fn unknown(report: &mut Report, entry: &Value, known: &[&str], place: &str) {
    let Some(map) = entry.as_object() else { return };
    for (key, value) in map {
        let empty = matches!(value, Value::Null)
            || value.as_str().is_some_and(|v| v.is_empty() || v == "null")
            || value.as_array().is_some_and(Vec::is_empty);
        if !known.contains(&key.as_str()) && !empty {
            report.warn("The file has fields Hazwright does not know. They are listed in the report.");
            report.leave_out("Fields not recognised", format!("{place}: {key} = {value}"));
        }
    }
}

/// The filled-in words of a list Hazwright has no place for, one line per entry.
fn described(entry: &Value, names: &HashMap<String, String>) -> String {
    let Some(map) = entry.as_object() else { return entry.to_string() };
    map.iter()
        .filter(|(key, _)| *key != "ID")
        .filter_map(|(key, value)| {
            let words = match value {
                Value::String(s) if !s.trim().is_empty() && s != "null" => {
                    names.get(s).cloned().unwrap_or_else(|| s.trim().to_owned())
                }
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                Value::Array(items) => {
                    let inner: Vec<String> =
                        items.iter().map(|item| described(item, names)).filter(|d| !d.is_empty()).collect();
                    inner.join("; ")
                }
                Value::Object(_) => described(value, names),
                _ => String::new(),
            };
            (!words.is_empty()).then(|| format!("{}: {words}", key.replace("__", "-").replace('_', " ")))
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn colour(name: &str) -> String {
    let name = name.trim().to_lowercase();
    let hex = name.len() == 7 && name.starts_with('#') && name[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if hex {
        return name;
    }
    match name.as_str() {
        "maroon" | "dark red" | "darkred" => "#7f1d1d",
        "red" => "#da1e28",
        "orange" => "#ff832b",
        "yellow" => "#f1c21b",
        "green" => "#24a148",
        "lime" => "#8bd35f",
        "blue" => "#4589ff",
        "purple" => "#8a3ffc",
        "white" => "#ffffff",
        _ => "#a8a8a8",
    }
    .to_owned()
}

/// The file's risk matrix in Hazwright's form, and what each of its ids became.
struct Risk {
    matrix: Matrix,
    likelihoods: HashMap<String, String>,
    /// Open-PHA severity id to (category id, level id).
    severities: HashMap<String, (String, String)>,
    /// The file's rank id to its name.
    ranks: HashMap<String, String>,
    /// Severity level id to target events per year.
    targets: BTreeMap<String, f64>,
}

/// Level codes must be one to three characters and all different.
fn codes(source: Vec<String>, letters: bool) -> Vec<String> {
    let fine = source.iter().all(|c| (1..=3).contains(&c.chars().count()))
        && source.iter().map(|c| c.to_lowercase()).collect::<HashSet<_>>().len() == source.len();
    if fine {
        return source;
    }
    (0..source.len())
        .map(|i| if letters { char::from(b'A' + i as u8).to_string() } else { (i + 1).to_string() })
        .collect()
}

fn per_year(words: &str) -> Option<f64> {
    words.trim().parse::<f64>().ok().filter(|n| n.is_finite() && *n > 0.0)
}

fn matrix(study: &Value, report: &mut Report) -> Option<Risk> {
    let criteria = study.get("Risk_Criteria")?;
    let (likes, sevs, rankings) =
        (list(criteria, "Likelihoods"), list(criteria, "Severities"), list(criteria, "Risk_Rankings"));
    if likes.is_empty() || sevs.is_empty() || rankings.is_empty() {
        return None;
    }
    if likes.len() > 10 || rankings.len() > 8 {
        report.warn("The file's risk matrix is larger than Hazwright allows. Ratings are kept as words.");
        return None;
    }

    // Rarest first, as Hazwright keeps them.
    let mut likes: Vec<&Value> = likes.iter().collect();
    if let (Some(first), Some(last)) =
        (per_year(&text(likes[0], "Frequency")), per_year(&text(likes[likes.len() - 1], "Frequency")))
        && first > last
    {
        likes.reverse();
    }

    // One severity scale for each type, such as Safety and Environment.
    let mut types: Vec<(String, Vec<&Value>)> = Vec::new();
    for severity in sevs {
        let kind = text(severity, "Severity_Type");
        match types.iter_mut().find(|(name, _)| *name == kind) {
            Some((_, scale)) => scale.push(severity),
            None => types.push((kind, vec![severity])),
        }
    }
    let levels = types[0].1.len();
    if types.len() > 8 || !(2..=10).contains(&levels) || types.iter().any(|(_, scale)| scale.len() != levels) {
        report.warn("The file's severity scales do not fit Hazwright's matrix. Ratings are kept as words.");
        return None;
    }
    // Mildest first. The target frequency says which end is which; a lower one is worse.
    for (_, scale) in &mut types {
        let first = per_year(&text(scale[0], "RM_Tmel"));
        let last = per_year(&text(scale[levels - 1], "RM_Tmel"));
        if matches!((first, last), (Some(a), Some(b)) if a < b) {
            scale.reverse();
        }
    }

    // Highest first in Open-PHA's Priority. Hazwright wants the lowest first.
    let mut rankings: Vec<&Value> = rankings.iter().collect();
    let priority = |r: &&Value| text(r, "Priority").parse::<i64>().unwrap_or(0);
    rankings.sort_by_key(|r| std::cmp::Reverse(priority(r)));

    let like_codes = codes(likes.iter().map(|l| text(l, "Code")).collect(), true);
    let sev_codes = codes(types[0].1.iter().map(|s| text(s, "Code")).collect(), false);
    let categories: Vec<Named> = types
        .iter()
        .enumerate()
        .map(|(i, (name, _))| Named {
            id: if i == 0 { "people".into() } else { format!("c{}", i + 1) },
            name: if name.is_empty() { "Severity".into() } else { name.clone() },
        })
        .collect();

    let mut severities = HashMap::new();
    let mut levels_out: Vec<Level> = types[0]
        .1
        .iter()
        .enumerate()
        .map(|(i, s)| Level {
            id: format!("s{}", i + 1),
            code: sev_codes[i].clone(),
            name: text(s, "RM_Description"),
            ..Level::default()
        })
        .collect();
    let mut targets = BTreeMap::new();
    for ((_, scale), category) in types.iter().zip(&categories) {
        for (i, severity) in scale.iter().enumerate() {
            severities.insert(text(severity, "ID"), (category.id.clone(), levels_out[i].id.clone()));
            let words = text(severity, "RM_Description");
            if words != levels_out[i].name {
                levels_out[i].by_category.insert(category.id.clone(), words);
            }
            if let Some(target) = per_year(&text(severity, "RM_Tmel")) {
                let held = *targets.entry(levels_out[i].id.clone()).or_insert(target);
                if (held - target).abs() > held * 1e-9 {
                    report.warn(
                        "The file sets different LOPA targets for different consequence types. Hazwright has one \
                         target for each severity: the first type's is used. Check the LOPA targets in Study setup.",
                    );
                }
            }
        }
    }

    let mut likelihoods = HashMap::new();
    let likelihood_levels: Vec<Level> = likes
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let id = format!("l{}", i + 1);
            likelihoods.insert(text(l, "ID"), id.clone());
            Level {
                id,
                code: like_codes[i].clone(),
                name: text(l, "RM_Description"),
                per_year: per_year(&text(l, "Frequency")),
                ..Level::default()
            }
        })
        .collect();

    let mut ranks = HashMap::new();
    let mut rank_ids = HashMap::new();
    let risks: Vec<RiskLevel> = rankings
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let id = format!("r{}", i + 1);
            ranks.insert(text(r, "ID"), text(r, "RM_Description"));
            rank_ids.insert(text(r, "ID"), id.clone());
            let credits = text(r, "Required_Lopa_Credits");
            let action = if credits.is_empty() || credits == "0" {
                String::new()
            } else {
                format!("LOPA credits required: {credits}")
            };
            RiskLevel { id, name: text(r, "RM_Description"), color: colour(&text(r, "Color")), action }
        })
        .collect();

    // The grid. Open-PHA allows each type its own; Hazwright has one.
    let mut grids: HashMap<(String, String, String), String> = HashMap::new();
    for cell in list(criteria, "Intersections") {
        let (Some((category, severity)), Some(likelihood), Some(rank)) = (
            severities.get(&text(cell, "Severity_ID")),
            likelihoods.get(&text(cell, "Likelihood_ID")),
            rank_ids.get(&text(cell, "Risk_Rank_ID")),
        ) else {
            continue;
        };
        grids.insert((category.clone(), likelihood.clone(), severity.clone()), rank.clone());
    }
    let mut blank = 0;
    let mut differ = 0;
    let cells: Vec<Vec<String>> = likelihood_levels
        .iter()
        .map(|l| {
            levels_out
                .iter()
                .map(|s| {
                    let at = |category: &Named| grids.get(&(category.id.clone(), l.id.clone(), s.id.clone()));
                    let first = at(&categories[0]);
                    differ += categories[1..].iter().filter(|c| at(c).is_some() && at(c) != first).count();
                    first.cloned().unwrap_or_else(|| {
                        blank += 1;
                        risks[risks.len() - 1].id.clone()
                    })
                })
                .collect()
        })
        .collect();
    if differ > 0 {
        report.warn(format!(
            "The file's risk grid is different for different consequence types ({differ} cells). Hazwright has one \
             grid, taken from “{}”. Where the file's own rank differs, it is kept beside the cause.",
            categories[0].name
        ));
    }
    if blank > 0 {
        report.warn(format!(
            "{blank} cells of the file's risk grid have no rank. They were given the highest rank: check the matrix."
        ));
    }

    let mut matrix = Matrix {
        severities: levels_out,
        likelihoods: likelihood_levels,
        risks,
        categories,
        cells,
        ..Matrix::default()
    };
    matrix.locked = false;
    if let Err(error) = matrix.check() {
        report.warn(format!("The file's risk matrix was not imported: {error} Ratings are kept as words."));
        return None;
    }
    Some(Risk { matrix, likelihoods, severities, ranks, targets })
}

/// New columns, made only when the file has something to put in them.
#[derive(Default)]
struct Extra(Vec<Column>);

impl Extra {
    fn key(&mut self, id: &str, name: &str) -> String {
        if !self.0.iter().any(|c| c.id == id) {
            let width = Width::Normal;
            self.0.push(Column { id: id.into(), name: name.into(), width, ..Column::default() });
        }
        format!("col.{id}")
    }
}

/// The three rating points of Open-PHA: the endings of its field names, and ours.
const BEFORE: &str = "_Before_Safeguards";
const NOW: &str = "";
const LATER: &str = "_After_Recommendations";

struct Converter<'a> {
    build: Builder,
    report: Report,
    risk: Option<Risk>,
    columns: Extra,
    node_fields: Extra,
    lopa_columns: Extra,
    safeguards: HashMap<String, &'a Value>,
    recommendations: HashMap<String, &'a Value>,
    lopa_recommendations: HashMap<String, &'a Value>,
    comments: HashMap<String, &'a Value>,
    lopa_comments: HashMap<String, &'a Value>,
    drawings: HashMap<String, &'a Value>,
    used: HashSet<String>,
    uses_later: bool,
}

impl<'a> Converter<'a> {
    fn value(&mut self, id: &str, column: &str, name: &str, words: &str) {
        if !words.trim().is_empty() {
            let key = self.columns.key(column, name);
            self.build.value(id, &key, words);
        }
    }

    /// Puts one rating point on a cause.
    fn rate(&mut self, scenario: &str, consequence: &Value, which: &str, stage: &str, place: &str) {
        let like = text(consequence, &format!("Likelihood_ID{which}"));
        let severity = text(consequence, &format!("Consequence_Severity_ID{which}"));
        let recorded = text(consequence, &format!("Risk_Rank_ID{which}"));
        if like.is_empty() && severity.is_empty() && recorded.is_empty() {
            return;
        }
        if which == LATER {
            self.uses_later = true;
        }
        let Some(risk) = &self.risk else {
            // Without a matrix the ids mean nothing to a reader, so say them in words.
            for (words, what) in [(like, "frequency"), (severity, "severity"), (recorded, "risk rank")] {
                if !words.is_empty() {
                    self.report.leave_out("Ratings without a usable risk matrix", format!("{place}: {what} {words}"));
                }
            }
            return;
        };
        let level = risk.likelihoods.get(&like).cloned();
        let rated = risk.severities.get(&severity).cloned();
        if (!like.is_empty() && level.is_none()) || (!severity.is_empty() && rated.is_none()) {
            self.report.warn("Some ratings point at levels the file's matrix does not have. They are listed.");
            self.report.leave_out("Ratings that match no level", format!("{place}: {like} {severity}"));
        }
        // What this matrix will show, to set against what the file recorded.
        let shown = level.as_ref().zip(rated.as_ref()).and_then(|(like, (_, severity))| {
            let row = risk.matrix.likelihoods.iter().position(|l| l.id == *like)?;
            let column = risk.matrix.severities.iter().position(|s| s.id == *severity)?;
            risk.matrix.risks.iter().find(|r| r.id == risk.matrix.cells[row][column]).map(|r| r.name.clone())
        });
        let recorded = risk.ranks.get(&recorded).cloned();
        if let Some(level) = level {
            self.build.get(scenario).values.insert(format!("risk.{stage}.l"), level);
        }
        if let Some((category, level)) = rated {
            self.build.get(scenario).values.insert(format!("risk.{stage}.s.{category}"), level);
        }
        if let Some(recorded) = recorded
            && shown.as_deref() != Some(recorded.as_str())
        {
            let (id, name) = match which {
                BEFORE => ("rank_before", "Risk rank before, in Open-PHA"),
                NOW => ("rank_now", "Risk rank, in Open-PHA"),
                _ => ("rank_later", "Risk rank after recommendations, in Open-PHA"),
            };
            self.report.warn("Some risk ranks in the file differ from the matrix. The file's rank is kept.");
            self.value(scenario, id, name, &recorded);
        }
    }

    fn safeguard(&mut self, scenario: &str, id: &str, place: &str) {
        let Some(&entry) = self.safeguards.get(id) else {
            self.report.warn("Some causes point at safeguards the file does not have.");
            self.report.leave_out("Missing safeguards", format!("{place}: id {id}"));
            return;
        };
        self.used.insert(id.to_owned());
        unknown(&mut self.report, entry, SAFEGUARD, place);
        let name = text(entry, "Safeguard");
        let mut details = Vec::new();
        if text(entry, "Is_Ipl") == "true" {
            details.push("IPL".to_owned());
        }
        for (key, label) in [
            ("Ipl_Tag", "tag"),
            ("Safeguard_Type", "type"),
            ("Pfd", "PFD"),
            ("Selected_Sil", "SIL"),
            ("Test_Interval", "test interval"),
            ("Required_Response_Time", "response time"),
            ("Safety_Critical", "safety critical"),
        ] {
            let words = text(entry, key);
            if !words.is_empty() && words != "false" {
                details.push(format!("{label} {words}"));
            }
        }
        if name.is_empty() {
            if !details.is_empty() {
                self.report.leave_out("Safeguards with no wording", format!("{place}: {}", details.join(", ")));
            }
            return;
        }
        self.build.item(scenario, Kind::Safeguard, &name);
        if !details.is_empty() {
            self.value(scenario, "sg_details", "Safeguard details", &format!("{name}: {}", details.join(", ")));
        }
    }

    fn recommendation(&mut self, scenario: &str, id: &str, lopa: bool, place: &str) {
        let field = if lopa { "Lopa_Recommendation" } else { "Pha_Recommendation" };
        let map = if lopa { &self.lopa_recommendations } else { &self.recommendations };
        let Some(&entry) = map.get(id) else {
            self.report.warn("Some causes point at recommendations the file does not have.");
            self.report.leave_out("Missing recommendations", format!("{place}: id {id}"));
            return;
        };
        self.used.insert(id.to_owned());
        let name = text(entry, field);
        let details: Vec<String> = [
            ("_Priority", "priority"),
            ("_Responsible_Party", "responsible"),
            ("_Status", "status"),
            ("_Comments", ""),
        ]
        .iter()
        .filter_map(|(ending, label)| {
            let words = text(entry, &format!("{field}{ending}"));
            (!words.is_empty()).then(|| format!("{label} {words}").trim().to_owned())
        })
        .collect();
        if name.is_empty() {
            if !details.is_empty() {
                self.report.leave_out("Recommendations with no wording", format!("{place}: {}", details.join(", ")));
            }
            return;
        }
        self.build.item(scenario, Kind::Recommendation, &name);
        if !details.is_empty() {
            self.value(scenario, "rec_details", "Recommendation details", &format!("{name}: {}", details.join(", ")));
        }
    }

    fn lopa(&mut self, scenario: &str, consequence: &Value, cause: &Value, title: &str) {
        let mut sheet = Record::new(Kind::Lopa, None, &clean(title));
        sheet.detail = clean(&text(consequence, "Consequence"));
        let set = |record: &mut Record, key: &str, words: &str| {
            if !words.trim().is_empty() {
                record.values.insert(key.to_owned(), clean(words));
            }
        };
        set(&mut sheet, "lopa.from", scenario);
        set(&mut sheet, "lopa.event", &text(cause, "Cause"));
        let frequency = text(cause, "Frequency");
        if per_year(&frequency).is_some() {
            set(&mut sheet, "lopa.frequency", &frequency);
        } else if !frequency.is_empty() {
            let key = self.lopa_columns.key("frequency_written", "Event frequency, as written");
            set(&mut sheet, &key, &frequency);
        }
        let severity = ["Consequence_Severity_ID", "Consequence_Severity_ID_Before_Safeguards"]
            .iter()
            .find_map(|key| self.risk.as_ref()?.severities.get(&text(consequence, key)).cloned());
        if let Some((_, level)) = severity {
            set(&mut sheet, "lopa.severity", &level);
        }
        for (key, id, name) in [("Tmel", "tmel", "TMEL in Open-PHA"), ("Mel", "mel", "MEL in Open-PHA")] {
            let words = text(consequence, key);
            if !words.is_empty() && words != "0" {
                let key = self.lopa_columns.key(id, name);
                set(&mut sheet, &key, &words);
            }
        }
        let sheet = self.build.add(sheet);

        for id in ids(consequence, "Safeguard_IDs") {
            let Some(&entry) = self.safeguards.get(&id) else { continue };
            if text(entry, "Is_Ipl") != "true" || text(entry, "Safeguard").is_empty() {
                continue;
            }
            let mut layer = Record::new(Kind::Layer, Some(&sheet), &clean(&text(entry, "Safeguard")));
            let pfd = text(entry, "Pfd");
            if per_year(&pfd).is_some_and(|n| n <= 1.0) {
                set(&mut layer, "lopa.pfd", &pfd);
            } else if !pfd.is_empty() {
                self.report.warn("Some PFDs are written as words. They are in the safeguard details, not the sum.");
            }
            for (key, check) in [
                ("Safeguard_Independent", "independent"),
                ("Safeguard_Auditable", "auditable"),
                ("Safeguard_Effective", "effective"),
            ] {
                if text(entry, key) == "true" {
                    set(&mut layer, &format!("lopa.check.{check}"), "yes");
                }
            }
            self.build.add(layer);
        }

        let modifiers = list(consequence, "Conditional_Modifiers")
            .iter()
            .map(|m| (text(m, "CM_Description"), text(m, "CM_Probability")));
        let enabling = list(cause, "Enabling_Events")
            .iter()
            .map(|e| (text(e, "EE_Description"), text(e, "EE_Probability")))
            .map(|(name, chance)| (if name.is_empty() { name } else { format!("Enabling event: {name}") }, chance));
        let rows: Vec<(String, String)> = modifiers.chain(enabling).collect();
        for (mut name, chance) in rows {
            if name.is_empty() && chance.is_empty() {
                continue;
            }
            let number = per_year(&chance).filter(|n| *n <= 1.0);
            if number.is_none() && !chance.is_empty() {
                name = format!("{name} (chance as written: {chance})");
                self.report.warn("Some modifier chances are written as words. Check the LOPA sheets.");
            }
            let mut row = Record::new(Kind::Modifier, Some(&sheet), &clean(&name));
            if number.is_some() {
                set(&mut row, "lopa.chance", &chance);
            }
            self.build.add(row);
        }
        for id in ids(consequence, "Lopa_Comment_IDs") {
            if let Some(&entry) = self.lopa_comments.get(&id) {
                self.used.insert(id);
                let key = self.lopa_columns.key("comments", "Comments");
                self.build.value(&sheet, &key, &text(entry, "Lopa_Comment"));
            }
        }
    }

    fn node(&mut self, node: &Value) {
        let name = text(node, "Node_Description");
        let name = if name.is_empty() { format!("Node {}", self.build.records.len() + 1) } else { name };
        // Two nodes may share a name in Open-PHA. They stay two nodes.
        let mut record = Record::new(Kind::Node, None, &clean(&name));
        record.detail = clean(&text(node, "Intention"));
        let id = self.build.add(record);
        unknown(&mut self.report, node, NODE, &name);
        for (key, column, label) in [
            ("Boundary", "boundary", "Boundary"),
            ("Design_Conditions", "design", "Design conditions"),
            ("Operating_Conditions", "operating", "Operating conditions"),
            ("Hazardous_Materials", "materials", "Hazardous materials"),
            ("Equipment_Tags", "tags", "Equipment tags"),
            ("Location", "location", "Location"),
            ("Node_Comments", "node_comments", "Node comments"),
        ] {
            let words = text(node, key);
            if !words.is_empty() {
                let key = self.node_fields.key(&format!("node_{column}"), label);
                self.build.value(&id, &key, &words);
            }
        }
        let drawings: Vec<String> = ids(node, "Drawing_IDs")
            .iter()
            .filter_map(|d| self.drawings.get(d))
            .map(|d| [text(d, "Drawing"), text(d, "Revision")].join(" ").trim().to_owned())
            .filter(|d| !d.is_empty())
            .collect();
        if !drawings.is_empty() {
            let key = self.node_fields.key("node_drawings", "Drawings");
            self.build.value(&id, &key, &drawings.join(", "));
        }
        for deviation in list(node, "Deviations") {
            self.deviation(&id, &name, deviation);
        }
    }

    fn deviation(&mut self, node: &str, node_name: &str, deviation: &Value) {
        let mut name = text(deviation, "Deviation");
        if name.is_empty() {
            name = format!("{} {}", text(deviation, "Guide_Word"), text(deviation, "Parameter")).trim().to_owned();
        }
        let named = match_key(&name);
        let notes: Vec<String> = [
            ("Guide_Word", "Guide word"),
            ("Parameter", "Parameter"),
            ("Design_Intent", "Design intent"),
            ("Deviation_Comments", ""),
        ]
        .iter()
        .filter_map(|(key, label)| {
            let words = text(deviation, key);
            // A guide word or parameter already in the deviation's name is not said twice.
            let said = matches!(*key, "Guide_Word" | "Parameter") && named.contains(&match_key(&words));
            (!words.is_empty() && !said).then(|| if label.is_empty() { words } else { format!("{label}: {words}") })
        })
        .collect();
        let causes: Vec<&Value> = list(deviation, "Causes").iter().filter(|c| has_words(c)).collect();
        if name.is_empty() && causes.is_empty() && notes.is_empty() {
            return; // the blank line Open-PHA keeps at the end of a list
        }
        let place = format!("{node_name} / {name}");
        unknown(&mut self.report, deviation, DEVIATION, &place);
        let name = if name.is_empty() { "Not stated".to_owned() } else { name };
        let id = self.build.add(Record::new(Kind::Deviation, Some(node), &clean(&name)));

        let mut first = None;
        for cause in causes {
            unknown(&mut self.report, cause, CAUSE, &place);
            let mut consequences: Vec<&Value> = list(cause, "Consequences").iter().filter(|c| has_words(c)).collect();
            let none = Value::Null;
            if consequences.is_empty() {
                consequences.push(&none);
            }
            for consequence in consequences {
                let scenario = self.build.cause(&id, &text(cause, "Cause"), &text(consequence, "Consequence"));
                first.get_or_insert_with(|| scenario.clone());
                unknown(&mut self.report, consequence, CONSEQUENCE, &place);
                self.consequence(&scenario, cause, consequence, &format!("{node_name}: {name}"), &place);
            }
        }
        if !notes.is_empty() {
            // Hazwright has no box on a deviation, so these go on its first cause.
            let scenario = first.unwrap_or_else(|| self.build.cause(&id, "", ""));
            self.value(&scenario, "dev_notes", "Deviation notes", &notes.join("; "));
        }
    }

    fn consequence(&mut self, scenario: &str, cause: &Value, consequence: &Value, title: &str, place: &str) {
        self.rate(scenario, consequence, BEFORE, "before", place);
        self.rate(scenario, consequence, NOW, "after", place);
        self.rate(scenario, consequence, LATER, "recs", place);
        for id in ids(consequence, "Safeguard_IDs") {
            self.safeguard(scenario, &id, place);
        }
        for id in ids(consequence, "Pha_Recommendation_IDs") {
            self.recommendation(scenario, &id, false, place);
        }
        for id in ids(consequence, "Lopa_Recommendation_IDs") {
            self.recommendation(scenario, &id, true, place);
        }
        for id in ids(consequence, "Pha_Comment_IDs") {
            if let Some(&entry) = self.comments.get(&id) {
                self.used.insert(id);
                self.value(scenario, "comments", "Comments", &text(entry, "Pha_Comment"));
            }
        }
        self.value(scenario, "cause_type", "Cause type", &text(cause, "Cause_Type"));
        self.value(scenario, "consequence_type", "Consequence type", &text(consequence, "Consequence_Type_ID"));
        self.value(scenario, "sil", "Recommended SIL", &text(consequence, "Recommended_Sil"));

        let modifiers =
            list(consequence, "Conditional_Modifiers").iter().any(|m| !text(m, "CM_Description").is_empty());
        if text(consequence, "Lopa_Required") == "true" || modifiers {
            self.lopa(scenario, consequence, cause, title);
        } else {
            // No LOPA sheet: what would have gone on it stays on the cause.
            self.value(scenario, "frequency", "Cause frequency", &text(cause, "Frequency"));
            let tmel = text(consequence, "Tmel");
            self.value(scenario, "tmel", "TMEL in Open-PHA", &tmel);
            for event in list(cause, "Enabling_Events") {
                let (name, chance) = (text(event, "EE_Description"), text(event, "EE_Probability"));
                if !name.is_empty() || !chance.is_empty() {
                    let words = format!("{name} {chance}");
                    self.value(scenario, "enabling", "Enabling events", words.trim());
                }
            }
        }
    }

    /// The parts of the study Hazwright does not keep, written out in full.
    fn rest(&mut self, study: &Value) {
        let people: HashMap<String, String> =
            list(study, "Team_Members").iter().map(|m| (text(m, "ID"), text(m, "Name"))).collect();
        let sessions: HashMap<String, String> =
            list(study, "Sessions").iter().map(|s| (text(s, "ID"), text(s, "Session"))).collect();
        let mut names = people;
        names.extend(sessions);
        names.retain(|_, name| !name.is_empty());
        if let Some(overview) = study.get("Overview") {
            let line = described(overview, &names);
            if !line.is_empty() {
                self.report.leave_out("Study details", line);
            }
        }
        for (key, title) in [
            ("Team_Members", "Team members"),
            ("Sessions", "Sessions"),
            ("Team_Members_Sessions", "Attendance"),
            ("Revalidation_History", "Revalidation history"),
            ("Parking_Lot", "Parking lot"),
            ("Drawings", "Drawings"),
            ("Check_Lists", "Checklists"),
            ("Check_List_Recommendations", "Checklist recommendations"),
        ] {
            for entry in list(study, key) {
                let line = described(entry, &names);
                // Open-PHA keeps a blank line in every list.
                if !line.replace("ID: empty", "").is_empty() {
                    self.report.leave_out(title, line);
                }
            }
        }
        for (key, title) in [
            ("Safeguards", "Safeguards no cause uses"),
            ("Pha_Recommendations", "Recommendations no cause uses"),
            ("Lopa_Recommendations", "LOPA recommendations no cause uses"),
            ("Pha_Comments", "Comments no cause uses"),
            ("Lopa_Comments", "LOPA comments no sheet uses"),
        ] {
            for entry in list(study, key) {
                // Anything written counts, even with no wording for the entry itself.
                if !self.used.contains(&text(entry, "ID")) && has_words(entry) {
                    self.report.leave_out(title, described(entry, &names));
                }
            }
        }
        unknown(&mut self.report, study, STUDY, "Study");
    }
}

/// Whether a cause or consequence holds anything, or is a blank line.
fn has_words(entry: &Value) -> bool {
    let Some(map) = entry.as_object() else { return false };
    map.iter().any(|(key, value)| {
        if key == "ID" {
            return false;
        }
        match value {
            // Open-PHA fills a blank consequence with these.
            Value::String(s) => {
                !(s.trim().is_empty()
                    || s == "null"
                    || (key == "Lopa_Required" && s == "false")
                    || (key == "Mel" && s == "0"))
            }
            Value::Array(items) => items.iter().any(has_words),
            Value::Number(_) | Value::Bool(true) => true,
            _ => false,
        }
    })
}

pub fn convert(
    study: &Value,
    base_matrix: &Matrix,
    base_hazop: &HazopSetup,
    base_lopa: &LopaSetup,
    review_column: bool,
) -> Outcome {
    let mut report = Report::default();
    let risk = matrix(study, &mut report);
    if risk.is_none() {
        report.warn("The file's risk matrix was not used. The study has the matrix chosen for it.");
    }
    let mut converter = Converter {
        build: Builder::default(),
        report,
        risk,
        columns: Extra::default(),
        node_fields: Extra::default(),
        lopa_columns: Extra::default(),
        safeguards: by_id(study, "Safeguards"),
        recommendations: by_id(study, "Pha_Recommendations"),
        lopa_recommendations: by_id(study, "Lopa_Recommendations"),
        comments: by_id(study, "Pha_Comments"),
        lopa_comments: by_id(study, "Lopa_Comments"),
        drawings: by_id(study, "Drawings"),
        used: HashSet::new(),
        uses_later: false,
    };
    for node in list(study, "Nodes") {
        if has_words(node) {
            converter.node(node);
        }
    }
    converter.rest(study);

    let Converter { build, mut report, risk, columns, node_fields, lopa_columns, uses_later, .. } = converter;
    let records = build.records;

    let targets = risk.as_ref().map(|r| r.targets.clone()).unwrap_or_default();
    let matrix = risk.map(|risk| {
        let mut matrix = risk.matrix;
        // The study's own rating points and way of drawing, the file's scales.
        matrix.stages = base_matrix.stages.clone();
        matrix.stages.truncate(2);
        for (id, name) in
            [("before", "Before safeguards"), ("after", "After safeguards")].iter().skip(matrix.stages.len())
        {
            matrix.stages.push(Named { id: (*id).into(), name: (*name).into() });
        }
        matrix.stages[0].id = "before".into();
        matrix.stages[1].id = "after".into();
        if uses_later {
            matrix.stages.push(Named { id: "recs".into(), name: "After recommendations".into() });
        }
        matrix.severity_on_rows = base_matrix.severity_on_rows;
        matrix
    });

    let mut hazop = base_hazop.clone();
    hazop.columns.retain(|c| c.kind != ColumnType::Risk);
    let taken: HashSet<String> = hazop.columns.iter().map(|c| c.id.clone()).collect();
    hazop.columns.extend(columns.0.into_iter().filter(|c| !taken.contains(&c.id)));
    if review_column {
        hazop.columns.push(review(&hazop.columns));
    }
    distinct_names(&mut hazop.columns);
    for field in node_fields.0 {
        if !hazop.node_fields.iter().any(|f| f.id == field.id || match_key(&f.name) == match_key(&field.name)) {
            hazop.node_fields.push(field);
        }
    }

    report.counts = crate::count(&records);
    let lopa = (report.counts.lopa > 0).then(|| {
        let check = |id: &str, name: &str| Named { id: id.into(), name: name.into() };
        let mut columns = base_lopa.columns.clone();
        columns.extend(lopa_columns.0);
        distinct_names(&mut columns);
        report.warn("Check each LOPA sheet's sum against Open-PHA's: Hazwright counts a layer by its own rules.");
        LopaSetup {
            checks: vec![
                check("independent", "Independent"),
                check("auditable", "Auditable"),
                check("effective", "Effective"),
            ],
            require_checks: true,
            targets,
            columns,
            ..base_lopa.clone()
        }
    });
    let imported = Imported { matrix, hazop: Some(hazop), lopa, records };
    Outcome { imported, report }
}
