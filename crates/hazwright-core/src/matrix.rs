//! The team's own risk matrix: how bad, how often, and what each combination means.
//!
//! Every company draws this differently, so nothing is fixed: the number of
//! levels, their codes and wording, the colours, the kinds of consequence and
//! when a cause is rated can all be changed.
//!
//! A rating on a cause stores the *ids* of the levels, never their wording, so
//! renaming or reordering levels keeps every rating. In `Record::values`:
//!
//! | name                          | value                                      |
//! |-------------------------------|--------------------------------------------|
//! | `risk.<stage>.l`              | id of a frequency level                    |
//!
//! The screen says "frequency". The code says "likelihood", the older name, which
//! study files already hold.
//! | `risk.<stage>.s.<category>`   | id of a severity level, for that category  |

use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::actions::Action;
use crate::error::{Error, Result};
use crate::history::{Patch, Step};
use crate::model::clean;
use crate::setup;
use crate::study::Study;

/// The name of the matrix's setup record.
pub const NAME: &str = "matrix";

/// One step on the severity or likelihood scale.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Level {
    /// Never shown and never used again, so an old rating cannot attach to a new level.
    pub id: String,
    /// The short mark people type, such as `4` or `C`.
    pub code: String,
    pub name: String,
    pub description: String,
    /// Severity only: what this level means for one category, by category id.
    pub by_category: BTreeMap<String, String>,
    /// Likelihood only: events per year, for LOPA.
    pub per_year: Option<f64>,
}

/// What a cell of the grid means, such as "High".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RiskLevel {
    pub id: String,
    pub name: String,
    /// `#rrggbb`
    pub color: String,
    /// What the company requires when a cause lands here.
    pub action: String,
    /// Structured requirement: scenarios at this rank require a recommendation (or LOPA).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires_recommendation: Option<bool>,
    /// Structured requirement: scenarios at this rank require a LOPA assessment.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires_lopa: Option<bool>,
    /// Structured requirement: recommendations at this rank require an owner and due date.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires_owner_due_date: Option<bool>,
    /// Risk-based target closure window (in days) used for recommendation due-date guidance.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggested_due_days: Option<u32>,
}

/// A category of consequence, or a point at which risk is rated.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Named {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Matrix {
    /// Mildest first.
    pub severities: Vec<Level>,
    /// Rarest first.
    pub likelihoods: Vec<Level>,
    /// Lowest first.
    pub risks: Vec<RiskLevel>,
    /// Such as People and Environment.
    pub categories: Vec<Named>,
    /// Such as "Before safeguards" and "After safeguards".
    pub stages: Vec<Named>,
    /// `cells[likelihood][severity]` is the id of a risk level.
    pub cells: Vec<Vec<String>>,
    /// How the grid is drawn: some companies put severity down the side.
    pub severity_on_rows: bool,
    /// Stops changes by accident, for example during a session.
    pub locked: bool,
    /// What the levels mean is still our example wording, not the company's own criteria.
    /// A matrix from before this was kept says nothing, which means no.
    #[serde(default)]
    pub examples: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    Severity,
    Likelihood,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "name", rename_all = "camelCase")]
pub enum LevelField {
    Code,
    Name,
    Description,
    PerYear,
    Category { id: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RiskField {
    Name,
    Color,
    Action,
    RequiresRecommendation,
    RequiresLopa,
    RequiresOwnerDueDate,
    SuggestedDueDays,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum List {
    Categories,
    Stages,
}

/// Starting points, written by us. A company adjusts one to match its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Template {
    #[serde(rename = "3x3")]
    Three,
    #[serde(rename = "4x4")]
    Four,
    #[serde(rename = "5x5")]
    Five,
}

/// One change to the matrix. The screen sends these, never a whole matrix, so a
/// change is always made to the matrix as it is now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum MatrixEdit {
    SetLevel {
        axis: Axis,
        id: String,
        field: LevelField,
        value: String,
    },
    /// Adds a level at the severe or frequent end.
    AddLevel {
        axis: Axis,
    },
    RemoveLevel {
        axis: Axis,
        id: String,
    },
    SetCell {
        likelihood: String,
        severity: String,
        risk: String,
    },
    AddRisk,
    SetRisk {
        id: String,
        field: RiskField,
        value: String,
    },
    RemoveRisk {
        id: String,
    },
    AddName {
        list: List,
    },
    SetName {
        list: List,
        id: String,
        name: String,
    },
    RemoveName {
        list: List,
        id: String,
    },
    SetSeverityOnRows {
        on_rows: bool,
    },
    SetLocked {
        locked: bool,
    },
    /// Turned off when the team has made the example definitions its own.
    SetExamples {
        on: bool,
    },
    UseTemplate {
        template: Template,
    },
    /// Takes a matrix from somewhere else, such as a file saved from another study.
    Replace {
        matrix: Box<Matrix>,
    },
}

const LEVELS: std::ops::RangeInclusive<usize> = 2..=10;

/// A matrix on its own in a file, to use again in another study. The first name
/// marks the file as ours, so that some other file is never read as a matrix.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatrixFile {
    hazwright_risk_matrix: u32,
    matrix: Matrix,
}

/// No real matrix comes near this, and it stops a huge file being read whole.
const LARGEST_FILE: u64 = 1_000_000;

fn read_file(path: &Path) -> Result<Matrix> {
    let mut text = String::new();
    std::fs::File::open(path)?.take(LARGEST_FILE).read_to_string(&mut text).map_err(|_| Error::NotAMatrix)?;
    let file: MatrixFile = serde_json::from_str(&text).map_err(|_| Error::NotAMatrix)?;
    if file.hazwright_risk_matrix != 1 {
        return Err(Error::NotAMatrix);
    }
    Ok(file.matrix)
}

impl Study {
    /// Writes the study's matrix to a file. Only an older matrix file may be
    /// written over, so picking a study by mistake cannot destroy it.
    pub fn export_matrix(&self, path: &Path) -> Result<()> {
        if path.exists() && read_file(path).is_err() {
            return Err(Error::AlreadyExists);
        }
        let file = MatrixFile { hazwright_risk_matrix: 1, matrix: self.matrix()? };
        let bytes = serde_json::to_string_pretty(&file)?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let working = path.with_file_name(format!("{name}.{}.part", uuid::Uuid::new_v4()));
        let written = std::fs::write(&working, bytes).and_then(|()| std::fs::rename(&working, path));
        if written.is_err() {
            let _ = std::fs::remove_file(&working);
        }
        written?;
        Ok(())
    }

    /// Takes the matrix from a file, as one step that Undo can take back.
    pub fn import_matrix(&mut self, path: &Path) -> Result<Patch> {
        let mut matrix = read_file(path)?;
        matrix.locked = false;
        self.apply(Action::Matrix { edit: MatrixEdit::Replace { matrix: Box::new(matrix) } })
    }
}

pub(crate) fn apply(step: &mut Step, edit: MatrixEdit) -> Result<()> {
    let mut matrix: Matrix = setup::read(step, NAME)?;
    if matrix.locked && !matches!(edit, MatrixEdit::SetLocked { .. }) {
        return Err(Error::MatrixLocked);
    }
    let removed = match &edit {
        MatrixEdit::RemoveName { list, id } => Some((*list, id.clone())),
        _ => None,
    };
    matrix.change(edit)?;
    matrix.check()?;
    if let Some((list, id)) = removed {
        drop_name_values(step, list, &id)?;
    }
    setup::write(step, NAME, &matrix)
}

fn drop_name_values(step: &mut Step, list: List, id: &str) -> Result<()> {
    let prefix = match list {
        List::Stages => format!("risk.{id}."),
        List::Categories => String::new(),
    };
    let suffix = match list {
        List::Stages => String::new(),
        List::Categories => format!(".s.{id}"),
    };
    let keep = |key: &str| match list {
        List::Stages => !key.starts_with(&prefix),
        List::Categories => !(key.starts_with("risk.") && key.ends_with(&suffix)),
    };
    for scenario in step.list("kind", "scenario")? {
        if !scenario.values.keys().all(|k| keep(k)) {
            let before = scenario.clone();
            let mut values = scenario.values;
            values.retain(|key, _| keep(key));
            step.replace(before, crate::model::Record { values, ..scenario })?;
        }
    }
    Ok(())
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..16].to_owned()
}

fn index<T>(list: &[T], id: &str, id_of: impl Fn(&T) -> &str) -> Result<usize> {
    list.iter().position(|entry| id_of(entry) == id).ok_or(Error::MissingRecord)
}

impl Matrix {
    fn change(&mut self, edit: MatrixEdit) -> Result<()> {
        match edit {
            MatrixEdit::SetLevel { axis, id, field, value } => {
                let levels = self.levels(axis);
                let at = index(levels, &id, |l| &l.id)?;
                let level = &mut levels[at];
                let value = clean(&value);
                match field {
                    LevelField::Code => level.code = value,
                    LevelField::Name => level.name = value,
                    LevelField::Description => level.description = value,
                    LevelField::PerYear => level.per_year = per_year(&value)?,
                    LevelField::Category { id } if value.is_empty() => {
                        level.by_category.remove(&id);
                    }
                    LevelField::Category { id } => {
                        level.by_category.insert(id, value);
                    }
                }
            }
            MatrixEdit::AddLevel { axis } => {
                let count = self.levels(axis).len();
                let code = free_code(self.levels(axis), axis);
                self.levels(axis).push(Level { id: new_id(), code, name: "New level".into(), ..Level::default() });
                // The new line of cells starts as a copy of its neighbour.
                match axis {
                    Axis::Likelihood => self.cells.push(self.cells[count - 1].clone()),
                    Axis::Severity => self.cells.iter_mut().for_each(|row| row.push(row[count - 1].clone())),
                }
            }
            MatrixEdit::RemoveLevel { axis, id } => {
                let at = index(self.levels(axis), &id, |l| &l.id)?;
                self.levels(axis).remove(at);
                match axis {
                    Axis::Likelihood => drop(self.cells.remove(at)),
                    Axis::Severity => self.cells.iter_mut().for_each(|row| drop(row.remove(at))),
                }
            }
            MatrixEdit::SetCell { likelihood, severity, risk } => {
                let row = index(&self.likelihoods, &likelihood, |l| &l.id)?;
                let column = index(&self.severities, &severity, |l| &l.id)?;
                index(&self.risks, &risk, |r| &r.id)?;
                self.cells[row][column] = risk;
            }
            MatrixEdit::AddRisk => {
                let risk =
                    RiskLevel { id: new_id(), name: "New rank".into(), color: "#a8a8a8".into(), ..Default::default() };
                self.risks.push(risk);
            }
            MatrixEdit::SetRisk { id, field, value } => {
                let at = index(&self.risks, &id, |r| &r.id)?;
                let risk = &mut self.risks[at];
                let parse_bool = |v: &str| matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes");
                match field {
                    RiskField::Name => risk.name = clean(&value),
                    RiskField::Color => risk.color = value.to_lowercase(),
                    RiskField::Action => risk.action = clean(&value),
                    RiskField::RequiresRecommendation => risk.requires_recommendation = Some(parse_bool(&value)),
                    RiskField::RequiresLopa => risk.requires_lopa = Some(parse_bool(&value)),
                    RiskField::RequiresOwnerDueDate => risk.requires_owner_due_date = Some(parse_bool(&value)),
                    RiskField::SuggestedDueDays => {
                        let trimmed = value.trim();
                        risk.suggested_due_days = if trimmed.is_empty() {
                            None
                        } else {
                            match trimmed.parse::<u32>() {
                                Ok(days) if (1..=3650).contains(&days) => Some(days),
                                _ => return Err(Error::Rule("Target due days must be a whole number from 1 to 3650.")),
                            }
                        };
                    }
                }
            }
            MatrixEdit::RemoveRisk { id } => {
                let at = index(&self.risks, &id, |r| &r.id)?;
                self.risks.remove(at);
                // Its cells take the rank below it, or the one above if it was the lowest.
                if let Some(instead) = self.risks.get(at.saturating_sub(1)).map(|r| r.id.clone()) {
                    self.cells
                        .iter_mut()
                        .flatten()
                        .filter(|cell| **cell == id)
                        .for_each(|cell| cell.clone_from(&instead));
                }
            }
            MatrixEdit::AddName { list } => {
                let name = match list {
                    List::Categories => "New category",
                    List::Stages => "New rating",
                };
                self.named(list).push(Named { id: new_id(), name: name.into() });
            }
            MatrixEdit::SetName { list, id, name } => {
                let names = self.named(list);
                let at = index(names, &id, |n| &n.id)?;
                names[at].name = clean(&name);
            }
            MatrixEdit::RemoveName { list, id } => {
                let names = self.named(list);
                let at = index(names, &id, |n| &n.id)?;
                names.remove(at);
            }
            MatrixEdit::SetSeverityOnRows { on_rows } => self.severity_on_rows = on_rows,
            MatrixEdit::SetLocked { locked } => self.locked = locked,
            MatrixEdit::SetExamples { on } => self.examples = on,
            MatrixEdit::UseTemplate { template } => {
                // A template changes the scales and colours. The team's own categories,
                // ratings and way of drawing the grid stay.
                let new = Matrix::template_for(template, &self.categories);
                self.examples = new.examples;
                self.severities = new.severities;
                self.likelihoods = new.likelihoods;
                self.risks = new.risks;
                self.cells = new.cells;
            }
            MatrixEdit::Replace { matrix } => *self = *matrix,
        }
        Ok(())
    }

    fn levels(&mut self, axis: Axis) -> &mut Vec<Level> {
        match axis {
            Axis::Severity => &mut self.severities,
            Axis::Likelihood => &mut self.likelihoods,
        }
    }

    fn named(&mut self, list: List) -> &mut Vec<Named> {
        match list {
            List::Categories => &mut self.categories,
            List::Stages => &mut self.stages,
        }
    }

    /// The rules every matrix keeps, whether it was edited here or read from a file.
    pub fn check(&self) -> Result<()> {
        let rule = |ok: bool, sentence| if ok { Ok(()) } else { Err(Error::Rule(sentence)) };
        rule(LEVELS.contains(&self.severities.len()), "A matrix needs 2 to 10 severity levels.")?;
        rule(LEVELS.contains(&self.likelihoods.len()), "A matrix needs 2 to 10 frequency levels.")?;
        rule((2..=8).contains(&self.risks.len()), "A matrix needs 2 to 8 risk ranks.")?;
        rule((1..=8).contains(&self.categories.len()), "A matrix needs 1 to 8 consequence categories.")?;
        rule((1..=4).contains(&self.stages.len()), "Risk can be rated at 1 to 4 points.")?;
        for levels in [&self.severities, &self.likelihoods] {
            rule(levels.iter().all(|l| (1..=3).contains(&l.code.chars().count())), "A code is 1 to 3 characters.")?;
            rule(unique(levels.iter().map(|l| l.code.to_lowercase())), "Each level needs its own code.")?;
            rule(unique(levels.iter().map(|l| l.id.clone())), "Two levels share an id.")?;
        }
        rule(unique(self.risks.iter().map(|r| r.id.clone())), "Two risk ranks share an id.")?;
        rule(unique(self.categories.iter().map(|n| n.id.clone())), "Two categories share an id.")?;
        rule(unique(self.stages.iter().map(|n| n.id.clone())), "Two ratings share an id.")?;
        rule(self.risks.iter().all(|r| is_color(&r.color)), "A colour is written like #24a148.")?;
        let shaped = self.cells.len() == self.likelihoods.len()
            && self.cells.iter().all(|row| row.len() == self.severities.len());
        rule(shaped, "The grid does not match the number of levels.")?;
        let known = self.cells.iter().flatten().all(|cell| self.risks.iter().any(|r| r.id == *cell));
        rule(known, "A cell of the grid has no risk rank.")
    }

    pub fn template(template: Template) -> Matrix {
        // One severity per cause to begin with. A team adds Environment or Assets in setup.
        Matrix::template_for(template, &[Named { id: "people".into(), name: "People".into() }])
    }

    /// A template for a team that already has its own consequence categories. A category we
    /// have an example for, such as Environment, gets one. Any other starts without words.
    fn template_for(template: Template, categories: &[Named]) -> Matrix {
        // Codes, names, and an example of each level for people, the environment and assets.
        let severities: &[(&str, &str, [&str; 3])] = match template {
            Template::Three => &[
                (
                    "1",
                    "Minor",
                    [
                        "First aid or medical treatment",
                        "Small spill, cleaned up on site",
                        "Small repair, little lost production",
                    ],
                ),
                (
                    "2",
                    "Serious",
                    [
                        "Lost-time injury or permanent disability",
                        "Release that must be reported, or a short effect off site",
                        "Major repair, production lost for weeks",
                    ],
                ),
                (
                    "3",
                    "Catastrophic",
                    [
                        "One or more fatalities",
                        "Lasting damage off site",
                        "Loss of the unit, production lost for months",
                    ],
                ),
            ],
            Template::Four => &[
                (
                    "1",
                    "Minor",
                    [
                        "First aid or medical treatment",
                        "Small spill, cleaned up on site",
                        "Small repair, little lost production",
                    ],
                ),
                (
                    "2",
                    "Serious",
                    [
                        "Lost-time injury, full recovery",
                        "Release that must be reported, or a short effect off site",
                        "Major repair, production lost for weeks",
                    ],
                ),
                (
                    "3",
                    "Major",
                    [
                        "One fatality or permanent disability",
                        "Damage off site that takes months to recover",
                        "Large equipment loss, production lost for months",
                    ],
                ),
                (
                    "4",
                    "Catastrophic",
                    ["More than one fatality", "Widespread or lasting damage off site", "Loss of the unit or the site"],
                ),
            ],
            Template::Five => &[
                (
                    "1",
                    "Minor",
                    ["First aid", "Small spill, cleaned up the same day", "Small repair, no lost production"],
                ),
                (
                    "2",
                    "Moderate",
                    [
                        "Medical treatment or restricted work",
                        "Spill kept on site that needs a planned clean-up",
                        "Repair within days, little lost production",
                    ],
                ),
                (
                    "3",
                    "Serious",
                    [
                        "Lost-time injury, full recovery",
                        "Release that must be reported, or a short effect off site",
                        "Major repair, production lost for weeks",
                    ],
                ),
                (
                    "4",
                    "Major",
                    [
                        "One fatality or permanent disability",
                        "Damage off site that takes months to recover",
                        "Large equipment loss, production lost for months",
                    ],
                ),
                (
                    "5",
                    "Catastrophic",
                    ["More than one fatality", "Widespread or lasting damage off site", "Loss of the unit or the site"],
                ),
            ],
        };
        // Codes, names, an example in words, and events per year.
        const REMOTE: &str = "Not expected, even across many plants like this one";
        const UNLIKELY: &str = "Has happened in the industry, not expected at this plant";
        let likelihoods: &[(&str, &str, &str, f64)] = match template {
            Template::Three => &[
                ("A", "Unlikely", UNLIKELY, 0.001),
                ("B", "Possible", "Could happen once or twice in the life of the plant", 0.05),
                ("C", "Likely", "Expected about every year", 1.0),
            ],
            Template::Four => &[
                ("A", "Remote", REMOTE, 0.0001),
                ("B", "Unlikely", UNLIKELY, 0.001),
                ("C", "Possible", "Could happen once or twice in the life of the plant", 0.05),
                ("D", "Likely", "Expected about every year", 1.0),
            ],
            Template::Five => &[
                ("A", "Remote", REMOTE, 0.0001),
                ("B", "Unlikely", UNLIKELY, 0.001),
                ("C", "Possible", "Could happen once in the life of a few plants like this one", 0.01),
                ("D", "Likely", "Expected a few times in the life of the plant", 0.1),
                ("E", "Frequent", "Expected about every year", 1.0),
            ],
        };
        let risk =
            |id: &str, name: &str, color: &str, action: &str, req_rec: bool, req_owner: bool, days: Option<u32>| {
                RiskLevel {
                    id: id.into(),
                    name: name.into(),
                    color: color.into(),
                    action: action.into(),
                    requires_recommendation: Some(req_rec),
                    requires_lopa: Some(false),
                    requires_owner_due_date: Some(req_owner),
                    suggested_due_days: days,
                }
            };
        let mut risks = vec![
            risk("low", "Low", "#dbeafe", "No further action needed.", false, false, None),
            risk("medium", "Medium", "#fef3c7", "Reduce if it is practical to do so.", false, false, Some(180)),
            risk("high", "High", "#fed7aa", "Action required, with an owner and a date.", true, true, Some(90)),
        ];
        if template != Template::Three {
            risks.push(risk(
                "extreme",
                "Extreme",
                "#fecdd3",
                "Action required before operation continues.",
                true,
                true,
                Some(30),
            ));
        }
        // How severity and likelihood steps add up to a rank, from the mildest corner.
        let ranks: &[usize] = match template {
            Template::Three => &[0, 0, 1, 2, 2],
            Template::Four => &[0, 0, 1, 1, 2, 3, 3],
            Template::Five => &[0, 0, 0, 1, 1, 2, 2, 3, 3],
        };
        let cells = (0..likelihoods.len())
            .map(|l| (0..severities.len()).map(|s| risks[ranks[l + s]].id.clone()).collect())
            .collect();
        let named = |id: &str, name: &str| Named { id: id.into(), name: name.into() };
        Matrix {
            severities: severities
                .iter()
                .enumerate()
                .map(|(i, (code, name, examples))| Level {
                    id: format!("s{}", i + 1),
                    code: (*code).into(),
                    name: (*name).into(),
                    by_category: categories
                        .iter()
                        .filter_map(|c| Some((c.id.clone(), examples[example_for(&c.name)?].to_owned())))
                        .collect(),
                    ..Level::default()
                })
                .collect(),
            likelihoods: likelihoods
                .iter()
                .enumerate()
                .map(|(i, (code, name, example, per_year))| Level {
                    id: format!("l{}", i + 1),
                    code: (*code).into(),
                    name: (*name).into(),
                    description: (*example).into(),
                    per_year: Some(*per_year),
                    ..Level::default()
                })
                .collect(),
            risks,
            categories: categories.to_vec(),
            stages: vec![named("before", "Before safeguards"), named("after", "After safeguards")],
            cells,
            severity_on_rows: false,
            locked: false,
            examples: true,
        }
    }
}

/// The 5x5 matrix, so that a new study can rate risk without any setting up.
impl Default for Matrix {
    fn default() -> Matrix {
        Matrix::template(Template::Five)
    }
}

/// Which example a category gets: 0 for people, 1 for the environment, 2 for assets.
fn example_for(category: &str) -> Option<usize> {
    const WORDS: [(usize, &[&str]); 3] = [
        (1, &["environment"]),
        (2, &["asset", "equipment", "property", "production", "financ", "economic"]),
        (0, &["people", "person", "safety", "health", "employee", "public", "worker"]),
    ];
    let name = category.to_lowercase();
    WORDS.iter().find(|(_, words)| words.iter().any(|word| name.contains(word))).map(|(at, _)| *at)
}

/// The first code not already taken: 1, 2, 3... for severity and A, B, C... for likelihood.
fn free_code(levels: &[Level], axis: Axis) -> String {
    let taken = |code: &str| levels.iter().any(|l| l.code.eq_ignore_ascii_case(code));
    let mut codes: Box<dyn Iterator<Item = String>> = match axis {
        Axis::Severity => Box::new((1..100).map(|n| n.to_string())),
        Axis::Likelihood => Box::new(('A'..='Z').map(String::from)),
    };
    codes.find(|code| !taken(code)).unwrap_or_default()
}

fn per_year(text: &str) -> Result<Option<f64>> {
    if text.is_empty() {
        return Ok(None);
    }
    match text.parse::<f64>() {
        Ok(number) if number.is_finite() && number > 0.0 => Ok(Some(number)),
        _ => Err(Error::Rule("Type a number of events per year, such as 0.001 or 1e-3.")),
    }
}

fn unique(mut values: impl Iterator<Item = String>) -> bool {
    let mut seen = HashSet::new();
    values.all(|value| seen.insert(value))
}

fn is_color(text: &str) -> bool {
    text.len() == 7 && text.starts_with('#') && text[1..].chars().all(|c| c.is_ascii_hexdigit())
}
