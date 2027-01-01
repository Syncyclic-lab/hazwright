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
        "whatif_checklist" | "whatif-checklist" => whatif_checklist(),
        "dha" => dha(),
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
    let mut setup =
        HazopSetup { node_fields: vec![text_box("drawing", "P&ID", Width::Narrow)], ..HazopSetup::default() };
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
        auto_lopa: Default::default(),
        progress: Default::default(),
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
        auto_lopa: Default::default(),
        progress: Default::default(),
    }
}

/// Combined What-If brainstorming and structured checklist categories across process
/// upsets, equipment, instrumentation, human factors, utilities, and emergency response.
fn whatif_checklist() -> HazopSetup {
    let mut cols = columns("Possible causes", "Consequences", "Existing safeguards", "Recommendations");
    cols.push(text_box("checklist-ref", "Checklist reference", Width::Narrow));
    HazopSetup {
        columns: cols,
        node_fields: vec![text_box("area", "Process area / drawing", Width::Narrow)],
        node_types: vec![
            node_type(
                "process-upsets",
                "Process Upsets / What-If",
                &[
                    "What if feed flow stops or reverses?",
                    "What if temperature or pressure exceeds design limits?",
                    "What if wrong raw material or off-spec feed is charged?",
                    "What if runaway reaction or unintended mixing occurs?",
                    "What if startup, shutdown, or changeover step is out of sequence?",
                ],
            ),
            node_type(
                "equipment-failure",
                "Equipment / Mechanical Failure",
                &[
                    "What if pump, compressor, or agitator fails or trips?",
                    "What if vessel, piping, or heat exchanger tube leaks or ruptures?",
                    "What if seal, gasket, hose, or expansion joint fails?",
                    "What if corrosion, erosion, or fatigue degrades mechanical integrity?",
                    "What if pressure relief valve or rupture disc fails to open or lifts early?",
                ],
            ),
            node_type(
                "instrumentation-controls",
                "Instrumentation & Controls",
                &[
                    "What if control valve fails open, fails closed, or sticks?",
                    "What if primary sensor or transmitter drifts, freezes, or reads falsely?",
                    "What if DCS/PLC controller fails or loses communications?",
                    "What if critical alarm is missed, bypassed, or flooded?",
                    "What if safety interlock or ESD fails on demand?",
                ],
            ),
            node_type(
                "human-factors",
                "Human Factors / Operating Procedures",
                &[
                    "What if operator opens or closes the wrong valve?",
                    "What if procedure is skipped, outdated, or ambiguous?",
                    "What if maintenance isolation (LOTO) or line-breaking is incomplete?",
                    "What if shift handover misses an abnormal condition or bypass?",
                    "What if ergonomics, labeling, or access impedes emergency response?",
                ],
            ),
            node_type(
                "utilities-containment",
                "Utilities / Loss of Containment",
                &[
                    "What if electrical power fails or dips?",
                    "What if instrument air or inert nitrogen supply is lost?",
                    "What if cooling water, steam, or refrigeration fails?",
                    "What if secondary containment, drain, or vent system overflows or plugs?",
                    "What if hazardous release reaches occupied buildings or drains?",
                ],
            ),
            node_type(
                "fire-explosion-emergency",
                "Fire / Explosion / Emergency Response",
                &[
                    "What if flammable vapor or combustible dust encounters an ignition source?",
                    "What if fire detection, deluge, or sprinkler system fails to actuate?",
                    "What if emergency isolation valve or depressuring fails during fire?",
                    "What if egress routes, eyewash/shower, or muster points are obstructed?",
                    "What if external fire, severe weather, or adjacent unit event impacts the area?",
                ],
            ),
        ],
        guidewords: words(&["What if", "Checklist", "Failure", "Loss of", "High", "Low", "Wrong", "External"]),
        parameters: words(&[
            "Process",
            "Equipment",
            "Controls",
            "Human Factors",
            "Utilities",
            "Containment",
            "Fire & Explosion",
            "Emergency Response",
        ]),
        auto_lopa: Default::default(),
        progress: Default::default(),
    }
}

/// NFPA 652 / NFPA 660 Dust Hazard Analysis (DHA) covering the dust explosion pentagon
/// (combustible dust, dispersion, oxidant, confinement, ignition source) and key dust-handling units.
fn dha() -> HazopSetup {
    let mut cols = columns(
        "Dust hazard / initiating cause",
        "Deflagration / fire consequence",
        "Existing safeguards (venting, suppression, isolation)",
        "Recommendations",
    );
    cols.push(text_box("dust-data", "Dust material / Kst / MIE", Width::Normal));
    cols.push(text_box("ignition-housekeeping", "Ignition & housekeeping controls", Width::Normal));
    HazopSetup {
        columns: cols,
        node_fields: vec![
            text_box("drawing", "Equipment / P&ID", Width::Narrow),
            text_box("dust-class", "Dust class / Kst / MIE", Width::Narrow),
        ],
        node_types: vec![
            node_type(
                "fugitive-dust",
                "Combustible Dust Accumulation / Fugitive Dust",
                &[
                    "Layer accumulation exceeds threshold (1/32 in / 0.8 mm) on floors or overhead surfaces",
                    "Fugitive dust leak from seals, transfer points, or worn ductwork",
                    "Dust cloud dispersion during upset, compressed-air blowdown, or primary deflagration",
                    "Secondary dust explosion propagation through building or mezzanine",
                    "Hidden dust accumulation in rafters, cable trays, or false ceilings",
                ],
            ),
            node_type(
                "ignition-sources",
                "Ignition Sources — Electrostatic / Mechanical Spark / Hot Surface / Smoldering",
                &[
                    "Electrostatic discharge from ungrounded conductive parts or insulating liners/FIBCs",
                    "Mechanical spark or friction heat from tramp metal, misaligned belt, or bearing failure",
                    "Hot surface ignition above minimum ignition temperature (MIT / layer MIT)",
                    "Smoldering nest or self-heating material entering process equipment",
                    "Hot work (welding, cutting, grinding) without permit or dust-free clearance",
                ],
            ),
            node_type(
                "dust-collector",
                "Dust Collector / Baghouse Deflagration",
                &[
                    "Explosible dust cloud inside dirty-air plenum during normal operation or pulse-jet cleaning",
                    "Burning ember or spark drawn into baghouse inlet duct",
                    "Deflagration vent undersized, obstructed, or discharging to occupied area",
                    "Chemical suppression or flameless venting unavailable or bypassed",
                    "Filter media rupture causing dust carryover to clean-air side or recirculated air",
                ],
            ),
            node_type(
                "silo-elevator",
                "Silo / Hopper / Bin / Bucket Elevator Explosion",
                &[
                    "Explosible dust cloud formed during pneumatic filling, discharge, or bridging collapse",
                    "Bucket elevator belt slip, misalignment, or hot bearing igniting dust cloud",
                    "Self-heating or smoldering in long-term bulk storage silo",
                    "Missing or inadequate explosion venting on silo roof or elevator leg/head",
                    "Uncontrolled dust cloud during bin cleanout, rapping, or maintenance",
                ],
            ),
            node_type(
                "propagation-isolation",
                "Deflagration Propagation & Isolation",
                &[
                    "Flame and pressure front propagating upstream or downstream via interconnected ductwork",
                    "Missing or improperly sized passive isolation (flap valve, rotary airlock, choke)",
                    "Active isolation (fast-acting valve or chemical barrier) not tested or failed on demand",
                    "Rotary airlock clearance worn beyond NFPA flame-front quenching limits",
                    "Deflagration propagation through dust-handling chutes, screw conveyors, or pneumatic lines",
                ],
            ),
            node_type(
                "housekeeping-cleaning",
                "Housekeeping & Cleaning Failure",
                &[
                    "Use of compressed air blowdown or dry sweeping creating suspended dust clouds",
                    "Use of non-rated (non-Class II / non-conductive) vacuum cleaner for combustible dust",
                    "Missed scheduled cleaning frequency or uninspected overhead horizontal surfaces",
                    "Spill or upset material left uncollected around bagging, grinding, or transfer stations",
                    "Inadequate housekeeping documentation or verification after maintenance",
                ],
            ),
            node_type(
                "bonding-grounding",
                "Bonding / Grounding & Electrical Area Classification",
                &[
                    "Missing or broken bonding/grounding strap on flexible hoses, drums, or portable hoppers",
                    "Unverified ground resistance (>10 ohms for metal or >10^6 ohms for static dissipative)",
                    "Non-classified electrical equipment installed in Class II Division 1/2 (Zone 20/21/22) area",
                    "Improper FIBC (Type A/B used instead of Type C grounded or Type D) in explosible atmosphere",
                    "Missing or damaged dust-tight enclosure gaskets on motors, junction boxes, or lighting",
                ],
            ),
        ],
        guidewords: words(&[
            "Fuel (Dust)",
            "Dispersion (Cloud)",
            "Oxidant",
            "Confinement",
            "Ignition Source",
            "Propagation",
            "Housekeeping",
            "Isolation",
        ]),
        parameters: words(&[
            "Combustible Dust",
            "Electrostatic",
            "Mechanical Spark",
            "Hot Surface",
            "Smoldering",
            "Venting & Suppression",
            "Isolation",
            "Area Classification",
        ]),
        auto_lopa: Default::default(),
        progress: Default::default(),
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
        auto_lopa: Default::default(),
        progress: Default::default(),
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
    let choice = |id: &str, name: &str| Choice { id: id.into(), name: name.into(), ..Choice::default() };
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Study;

    #[test]
    fn whatif_checklist_and_dha_templates_create_valid_studies() {
        let folder = tempfile::tempdir().unwrap();
        for hazop in ["whatif_checklist", "whatif-checklist", "dha"] {
            for lopa in ["harm", "blank"] {
                let file = standard_setup(hazop, lopa).unwrap();
                let path = folder.path().join(format!("{hazop}-{lopa}.hazw"));
                let study = Study::create_with_setup(&path, "T", &file).unwrap();
                let chosen: serde_json::Value = serde_json::from_str(&file).unwrap();
                let kept: serde_json::Value = serde_json::from_str(&study.setup_file().unwrap()).unwrap();
                assert_eq!(kept["sections"]["hazop"], chosen["sections"]["hazop"]);
                assert_eq!(kept["sections"]["lopa"], chosen["sections"]["lopa"]);
            }
        }
    }

    #[test]
    fn whatif_checklist_contains_expected_categories_and_prompts() {
        let setup = whatif_checklist();
        let ids: Vec<&str> = setup.node_types.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "process-upsets",
                "equipment-failure",
                "instrumentation-controls",
                "human-factors",
                "utilities-containment",
                "fire-explosion-emergency",
            ]
        );
        for nt in &setup.node_types {
            assert!(!nt.deviations.is_empty(), "category {} should have starter prompts", nt.id);
        }
        assert!(!setup.guidewords.is_empty());
        assert!(!setup.parameters.is_empty());
    }

    #[test]
    fn dha_contains_nfpa_652_660_categories_and_pentagon_guidewords() {
        let setup = dha();
        let ids: Vec<&str> = setup.node_types.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "fugitive-dust",
                "ignition-sources",
                "dust-collector",
                "silo-elevator",
                "propagation-isolation",
                "housekeeping-cleaning",
                "bonding-grounding",
            ]
        );
        for nt in &setup.node_types {
            assert!(!nt.deviations.is_empty(), "DHA category {} should have deviations", nt.id);
        }
        assert!(setup.guidewords.iter().any(|g| g.contains("Fuel")));
        assert!(setup.guidewords.iter().any(|g| g.contains("Ignition")));
        assert!(setup.columns.iter().any(|c| c.id == "dust-data"));
        assert!(setup.columns.iter().any(|c| c.id == "ignition-housekeeping"));
    }
}
