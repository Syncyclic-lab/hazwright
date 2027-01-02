//! Writes a realistic wide study for end-to-end usability testing:
//! 6 severities, 8 likelihoods, 5 consequence categories, 4 ranks (D, C, B, A) with
//! unset requirements, 2 nodes with 300-character names, custom node fields, and
//! multi-consequence 80-word scenarios (invented content only).
//!
//! Run with: `cargo run -p hazwright-core --example wide -- wide.hazw`
use std::collections::BTreeMap;

use hazwright_core::{
    Action, Column, ColumnType, ConsequenceSpec, HazopEdit, Kind, Level, Matrix, MatrixEdit, Named, RiskLevel,
    ScenarioItem, Study, Values, Width,
};

fn values(pairs: &[(&str, &str)]) -> Values {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

fn wide_matrix() -> Matrix {
    let categories = vec![
        Named { id: "saf_emp".into(), name: "Safety - Employee".into() },
        Named { id: "saf_pub".into(), name: "Safety - Public".into() },
        Named { id: "env".into(), name: "Environmental".into() },
        Named { id: "asset".into(), name: "Asset & Production".into() },
        Named { id: "rep".into(), name: "Reputation & Regulatory".into() },
    ];

    let severities: Vec<Level> = [
        ("s1", "1", "Negligible", "No injury, no off-site impact, negligible equipment effect."),
        ("s2", "2", "Minor", "First-aid injury or minor contained spill inside unit battery limits."),
        ("s3", "3", "Moderate", "Recordable injury, localized unit shutdown, or reportable release."),
        ("s4", "4", "Major", "Permanent disability, major fire or vessel damage, extended outage."),
        ("s5", "5", "Severe", "Single fatality or severe off-site toxic dispersion requiring shelter."),
        ("s6", "6", "Catastrophic", "Multiple fatalities or catastrophic off-site plant event."),
    ]
    .into_iter()
    .map(|(id, code, name, desc)| Level {
        id: id.into(),
        code: code.into(),
        name: name.into(),
        description: desc.into(),
        by_category: BTreeMap::new(),
        per_year: None,
    })
    .collect();

    let likelihoods: Vec<Level> = [
        ("l1", "1", "Virtually Impossible", "Less than once in 100,000 years across industry.", Some(1e-6)),
        ("l2", "2", "Extremely Remote", "Once in 10,000 to 100,000 years across industry.", Some(1e-5)),
        ("l3", "3", "Very Remote", "Once in 1,000 to 10,000 years across industry.", Some(1e-4)),
        ("l4", "4", "Remote", "Once in 100 to 1,000 years across similar facilities.", Some(1e-3)),
        ("l5", "5", "Unlikely", "Once in 10 to 100 years at this facility.", Some(1e-2)),
        ("l6", "6", "Possible", "Once in 1 to 10 years at this facility.", Some(1e-1)),
        ("l7", "7", "Likely", "Expected once per year during normal operations.", Some(1.0)),
        ("l8", "8", "Frequent", "Expected multiple times per year in the unit.", Some(10.0)),
    ]
    .into_iter()
    .map(|(id, code, name, desc, per_year)| Level {
        id: id.into(),
        code: code.into(),
        name: name.into(),
        description: desc.into(),
        by_category: BTreeMap::new(),
        per_year,
    })
    .collect();

    // Ranks D, C, B, A with NO structured requirement fields set (tests H6).
    let risks = vec![
        RiskLevel {
            id: "rd".into(),
            name: "D".into(),
            color: "#d1fae5".into(),
            action: "Acceptable — manage with routine operating discipline and standard procedures.".into(),
            requires_recommendation: None,
            requires_lopa: None,
            requires_owner_due_date: None,
            suggested_due_days: None,
        },
        RiskLevel {
            id: "rc".into(),
            name: "C".into(),
            color: "#fef3c7".into(),
            action: "Tolerable with controls — maintain existing safeguards and review during revalidation.".into(),
            requires_recommendation: None,
            requires_lopa: None,
            requires_owner_due_date: None,
            suggested_due_days: None,
        },
        RiskLevel {
            id: "rb".into(),
            name: "B".into(),
            color: "#fed7aa".into(),
            action: "Undesirable — evaluate additional engineering safeguards or action item to reduce risk.".into(),
            requires_recommendation: None,
            requires_lopa: None,
            requires_owner_due_date: None,
            suggested_due_days: None,
        },
        RiskLevel {
            id: "ra".into(),
            name: "A".into(),
            color: "#fecaca".into(),
            action: "Intolerable — mandatory risk reduction and LOPA verification before continued operation.".into(),
            requires_recommendation: None,
            requires_lopa: None,
            requires_owner_due_date: None,
            suggested_due_days: None,
        },
    ];

    // cells[likelihood][severity] for 8 likelihoods x 6 severities.
    let mut cells = Vec::with_capacity(8);
    for l in 0..8usize {
        let mut row = Vec::with_capacity(6);
        for s in 0..6usize {
            let score = l + s;
            let rank = if score >= 9 || (s >= 4 && l >= 4) {
                "ra"
            } else if score >= 7 || (s >= 3 && l >= 3) {
                "rb"
            } else if score >= 4 {
                "rc"
            } else {
                "rd"
            };
            row.push(rank.to_owned());
        }
        cells.push(row);
    }

    Matrix {
        severities,
        likelihoods,
        risks,
        categories,
        stages: vec![
            Named { id: "before".into(), name: "Before safeguards".into() },
            Named { id: "after".into(), name: "After safeguards".into() },
        ],
        cells,
        severity_on_rows: false,
        locked: false,
        examples: false,
    }
}

fn main() -> hazwright_core::Result<()> {
    let path = std::env::args().nth(1).unwrap_or_else(|| "wide.hazw".into());
    let mut study = Study::create(path.as_ref(), "Wide Unit 400 Fractionation HAZOP")?;

    study.apply(Action::Matrix { edit: MatrixEdit::Replace { matrix: Box::new(wide_matrix()) } })?;

    study.apply(Action::Hazop {
        edit: HazopEdit::NodeFields {
            fields: vec![
                Column {
                    id: "drawing".into(),
                    name: "Drawings / References".into(),
                    kind: ColumnType::Text,
                    width: Width::Normal,
                    ..Column::default()
                },
                Column {
                    id: "conditions".into(),
                    name: "Design Conditions".into(),
                    kind: ColumnType::Text,
                    width: Width::Normal,
                    ..Column::default()
                },
            ],
        },
    })?;

    let node1_name = "Node 1 — Unit 400 Depropanizer Overhead Condenser, Reflux Accumulator Drum V-401, Overhead Vapor Line 400-PG-1042, Reflux Booster Pumps P-401A/B, Pressure Control Loop PIC-401, Level Control Loop LIC-401, and Associated Flare Relief Header Piping from Battery Limit Block Valve XV-400 to Downstream Stripper";
    let node2_name = "Node 2 — Unit 400 Bottoms Reboiler Thermosiphon Circuit E-402A/B, Hot Oil Supply and Return Distribution Headers, Shell-Side Temperature Cascade Controller TIC-402, Bottoms Product Transfer Pumps P-402A/B, Surge Cooling Exchanger E-403, and Product Rundown Piping to Tank Farm Storage Sphere TK-410";
    assert!(node1_name.len() >= 290);
    assert!(node2_name.len() >= 290);

    study.apply(Action::AddNode {
        name: node1_name.into(),
        intent: "Condense overhead propane vapor at 215 psig and 120 F, separate non-condensables in V-401, and return controlled reflux to column T-401.".into(),
        deviations: vec!["High pressure".into(), "High level".into(), "Low flow".into()],
        values: Default::default(),
    })?;

    study.apply(Action::AddNode {
        name: node2_name.into(),
        intent: "Supply controlled thermal duty via hot oil loop to vaporize column bottoms and maintain product specification.".into(),
        deviations: vec!["High temperature".into(), "No flow".into()],
        values: Default::default(),
    })?;

    let records = study.load()?.records;
    let node1_id = records.iter().find(|r| r.kind == Kind::Node && r.text == node1_name).unwrap().id.clone();
    let deviation = records
        .iter()
        .find(|r| r.kind == Kind::Deviation && r.parent.as_deref() == Some(&node1_id))
        .unwrap()
        .id
        .clone();

    study.apply(Action::SetValues {
        id: node1_id,
        values: values(&[
            ("col.drawing", "P&ID-400-012 Rev 4, P&ID-400-013 Rev 2"),
            ("col.conditions", "Design 275 psig / 200 F; Operating 215 psig / 120 F"),
        ]),
    })?;

    let cons_a = "Loss of cooling water flow to overhead condenser E-401 causes uncondensed propane vapor to enter reflux drum V-401 rapidly raising vessel pressure above its normal operating envelope of 215 psig toward the maximum allowable working pressure of 275 psig. If relief paths are restricted or flare backpressure rises, flange gaskets or sight-glass connections could leak flammable hydrocarbon vapor into the elevated pipe rack, creating a potential vapor cloud ignition hazard near fired heater H-401 with serious injury risk to unit operators working nearby.";
    let cons_b = "Continued accumulation of hot uncondensed vapor in reflux drum V-401 drives overhead pressure controller PIC-401 fully open to the plant flare header, lifting secondary thermal relief devices and sending high-rate liquid hydrocarbon entrainment into the knockout drum system. Downstream flare header velocity exceeds design limits, causing excessive flare radiation at grade, potential flaring permit exceedance, forced emergency rate cutback across upstream gas processing trains, and significant economic production losses during recovery and restart operations for the unit shift team.";

    // Cause 1: two 80-word consequences (row a rated B, row b completely unrated).
    study.apply(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: deviation.clone(),
        after: None,
        cause: "Cooling water supply header pressure drops due to main cooling pump trip or header block valve closure"
            .into(),
        consequence: Some(cons_a.into()),
        values: values(&[("risk.before.l", "l4"), ("risk.before.s.saf_emp", "s4"), ("risk.before.s.env", "s3")]),
        items: vec![
            ScenarioItem {
                id: None,
                link_id: None,
                kind: Kind::Safeguard,
                text: "PAH-401 high pressure alarm in central control room prompts operator to cut reboiler duty"
                    .into(),
                values: Values::new(),
            },
            ScenarioItem {
                id: None,
                link_id: None,
                kind: Kind::Safeguard,
                text: "PSV-401A/B dual full-capacity relief valves set at 275 psig discharging to flare header".into(),
                values: Values::new(),
            },
        ],
        cause_values: Values::new(),
        more: vec![ConsequenceSpec {
            id: None,
            consequence: Some(cons_b.into()),
            values: Values::new(),
            items: Vec::new(),
        }],
    })?;

    // Cause 2: one rated consequence (rank B).
    study.apply(Action::AddScenario {
cause_id: None,
scenario_id: None,
        deviation,
        after: None,
        cause: "Overhead pressure control valve PV-401 fails closed due to instrument air regulator failure".into(),
        consequence: Some("Reflux drum V-401 pressure climbs steadily toward relief valve set pressure with potential flange release.".into()),
        values: values(&[
            ("risk.before.l", "l4"),
            ("risk.before.s.saf_emp", "s4"),
        ]),
        items: vec![ScenarioItem { id: None, link_id: None,
            kind: Kind::Safeguard,
            text: "PV-401 configured fail-open on loss of instrument air supply".into(),
            values: Values::new(),
        }],
        cause_values: Values::new(),
        more: Vec::new(),
    })?;

    Ok(())
}
