//! The standard templates: common published ways of running a HAZOP and a LOPA,
//! ready to start a study from. A study takes one of each.
//!
//! Each pair is turned into the text of a setup file, so a standard template goes
//! through the same checks as a team's own.
//!
//! The words and numbers follow published practice, written here by us. They are
//! starting points, not copies of any standard: check them against your company's
//! rules.

use serde_json::Map;

use crate::columns::{Choice, Column, ColumnType, Width};
use crate::error::{Error, Result};
use crate::hazop::{self, HazopSetup, NodeType};
use crate::lopa::{self, LibraryRow, LopaSetup};
use crate::matrix::Named;
use crate::template;

/// The text of a setup file for one HAZOP template and one LOPA template.
pub fn standard_setup(hazop: &str, lopa: &str) -> Result<String> {
    const UNKNOWN: Error = Error::Rule("There is no standard template of that name.");
    let hazop = match hazop {
        "equipment" => equipment(),
        "guideword" => guideword(),
        "procedure" => procedure(),
        "blank" => blank_hazop(),
        _ => return Err(UNKNOWN),
    };
    let lopa = match lopa {
        "harm" => LopaSetup::default(),
        "release" => release(),
        "sil" => sil(),
        "blank" => blank_lopa(),
        _ => return Err(UNKNOWN),
    };
    let mut sections = Map::new();
    sections.insert(hazop::NAME.into(), serde_json::to_value(hazop)?);
    sections.insert(lopa::NAME.into(), serde_json::to_value(lopa)?);
    template::file_text(sections)
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|word| (*word).to_owned()).collect()
}

fn node_type(id: &str, name: &str, deviations: &[&str]) -> NodeType {
    NodeType { id: id.into(), name: name.into(), deviations: words(deviations) }
}

fn text_box(id: &str, name: &str, width: Width) -> Column {
    Column { id: id.into(), name: name.into(), width, ..Column::default() }
}

/// The four built-in columns, under the names a method gives them.
fn columns(cause: &str, consequence: &str, safeguards: &str, recommendations: &str) -> Vec<Column> {
    vec![
        Column::builtin("cause", cause, Width::Normal),
        Column::builtin("consequence", consequence, Width::Normal),
        Column::builtin("safeguards", safeguards, Width::Wide),
        Column::builtin("recommendations", recommendations, Width::Normal),
    ]
}

/// Parameter by parameter, with a ready list of deviations for each kind of
/// equipment (the approach in CCPS, Guidelines for Hazard Evaluation Procedures).
fn equipment() -> HazopSetup {
    let mut setup = HazopSetup {
        node_fields: vec![text_box("drawing", "P&ID", Width::Narrow)],
        ..HazopSetup::default()
    };
    setup.node_types.extend([
        node_type(
            "exchanger",
            "Heat exchanger",
            &[
                "No flow",
                "Less flow",
                "High temperature",
                "Low temperature",
                "High pressure",
                "Tube leak or rupture",
                "Fouling",
            ],
        ),
        node_type(
            "reactor",
            "Reactor",
            &[
                "High temperature",
                "Low temperature",
                "High pressure",
                "High level",
                "Low level",
                "More reaction",
                "Less reaction",
                "Wrong reaction",
                "No mixing",
                "Wrong material or contamination",
                "Loss of containment",
            ],
        ),
        node_type(
            "column",
            "Distillation column",
            &[
                "High pressure",
                "Low pressure",
                "High temperature",
                "Low temperature",
                "High level",
                "Low level",
                "No reflux",
                "Loss of containment",
            ],
        ),
    ]);
    setup
}

/// Guideword by guideword, as IEC 61882 sets it out: the basic guidewords, the ones
/// for time and order, and a worksheet that also records comments and who acts.
fn guideword() -> HazopSetup {
    let mut columns = columns("Possible causes", "Consequences", "Safeguards", "Actions required");
    columns.push(text_box("action-owner", "Action allocated to", Width::Narrow));
    columns.push(text_box("comments", "Comments", Width::Normal));
    HazopSetup {
        columns,
        node_fields: vec![text_box("drawing", "Drawing number", Width::Narrow)],
        node_types: vec![
            node_type(
                "process",
                "Process section",
                &[
                    "No flow",
                    "More flow",
                    "Less flow",
                    "Reverse flow",
                    "As well as material",
                    "Part of material",
                    "Other than material",
                    "More pressure",
                    "Less pressure",
                    "More temperature",
                    "Less temperature",
                ],
            ),
            node_type(
                "sequence",
                "Batch or sequence step",
                &[
                    "No action",
                    "Early action",
                    "Late action",
                    "Before action",
                    "After action",
                    "Part of action",
                    "Other than action",
                ],
            ),
        ],
        guidewords: words(&[
            "No",
            "More",
            "Less",
            "As well as",
            "Part of",
            "Reverse",
            "Other than",
            "Early",
            "Late",
            "Before",
            "After",
        ]),
        parameters: words(&["Material", "Flow", "Pressure", "Temperature", "Action", "Source", "Destination", "Time"]),
    }
}

/// For start-up, shutdown and batch procedures: one node for each step. Most steps
/// get two guidewords (not done, done wrong), and a critical step gets seven.
fn procedure() -> HazopSetup {
    HazopSetup {
        columns: columns("Possible causes", "Consequences", "Safeguards", "Recommendations"),
        node_fields: vec![text_box("procedure", "Procedure number", Width::Narrow)],
        node_types: vec![
            node_type("step", "Step (two guidewords)", &["Step not done", "Step done wrong"]),
            node_type(
                "critical",
                "Critical step (seven guidewords)",
                &[
                    "Step skipped",
                    "Step only partly done",
                    "More than intended",
                    "Less than intended",
                    "Step done out of order",
                    "Extra action taken",
                    "Wrong action taken",
                ],
            ),
        ],
        guidewords: words(&["No", "More", "Less", "Part of", "As well as", "Other than", "Out of order"]),
        parameters: words(&["Step"]),
    }
}

/// Only what Hazwright needs to work. The team adds the rest.
fn blank_hazop() -> HazopSetup {
    HazopSetup {
        columns: columns("Cause", "Consequence", "Safeguards", "Recommendations"),
        node_fields: Vec::new(),
        node_types: vec![node_type("general", "General", &[])],
        guidewords: Vec::new(),
        parameters: Vec::new(),
    }
}

fn row(id: &str, name: &str, value: f64) -> LibraryRow {
    LibraryRow { id: id.into(), name: name.into(), value: Some(value) }
}

/// The target is how often the material may get out, so what happens afterwards
/// (ignition, who is there, a dike) takes no part. Enabling conditions still do.
fn release() -> LopaSetup {
    let mut setup = LopaSetup::default();
    setup.layers.retain(|layer| layer.name != "Dike or bund");
    setup.modifiers = vec![row("m1", "Fraction of time the hazard is present", 1.0)];
    setup.names.modifiers = "Enabling conditions".into();
    setup
}

/// Working out the SIL a safety instrumented function needs, with the layers that
/// IEC 61511-3 lists ahead of it. No safety function is in the list of layers,
/// because that is what the sheet is sizing.
fn sil() -> LopaSetup {
    let choice = |id: &str, name: &str| Choice { id: id.into(), name: name.into() };
    LopaSetup {
        layers: vec![
            row("p1", "General process design", 0.1),
            row("p2", "Control system (BPCS) action", 0.1),
            row("p3", "Alarm with operator action", 0.1),
            row("p4", "Restricted access (additional mitigation)", 0.1),
            row("p5", "Relief valve or rupture disc", 0.01),
            row("p6", "Dike or bund", 0.01),
        ],
        columns: vec![
            text_box("sif", "Safety function (SIF) tag", Width::Normal),
            Column {
                kind: ColumnType::List,
                choices: vec![
                    choice("none", "Not needed"),
                    choice("sil1", "SIL 1"),
                    choice("sil2", "SIL 2"),
                    choice("sil3", "SIL 3"),
                ],
                ..text_box("sil", "SIL chosen", Width::Narrow)
            },
        ],
        ..LopaSetup::default()
    }
}

fn blank_lopa() -> LopaSetup {
    LopaSetup {
        events: Vec::new(),
        layers: Vec::new(),
        modifiers: Vec::new(),
        checks: Vec::<Named>::new(),
        require_checks: false,
        ..LopaSetup::default()
    }
}
