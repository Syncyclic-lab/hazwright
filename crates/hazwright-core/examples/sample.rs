//! Writes a small made-up study, to try the program with:
//! `cargo run -p hazwright-core --example sample -- sample.hazw`
use hazwright_core::{Action, ConsequenceSpec, Kind, ScenarioItem, Study, Values};

fn values(pairs: &[(&str, &str)]) -> Values {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

fn main() -> hazwright_core::Result<()> {
    let path = std::env::args().nth(1).unwrap_or_else(|| "sample.hazw".into());
    let mut study = Study::create(path.as_ref(), "Sample gas plant HAZOP")?;
    study.apply(Action::AddNode {
        name: "Suction drum V-101".into(),
        intent: "Remove liquid from gas before compressor K-101".into(),
        deviations: vec!["High level".into(), "Low level".into(), "High pressure".into()],
        values: Default::default(),
    })?;
    let deviation = study.load()?.records.into_iter().find(|r| r.text == "High level").unwrap().id;
    let alarm = "LAH-102 alarm on a separate transmitter, operator closes inlet";
    let trip = "LSHH-103 trip closes inlet valve XV-103";

    // Cause 1: two consequences under one cause.
    study.apply(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: deviation.clone(),
        after: None,
        cause: "Level transmitter LT-101 reads low, so valve LV-101 stays closed".into(),
        consequence: Some("Drum overfills and liquid carries over to compressor K-101".into()),
        values: values(&[("risk.before.l", "l4"), ("risk.before.s.people", "s4")]),
        items: vec![
            ScenarioItem { id: None, link_id: None, kind: Kind::Safeguard, text: alarm.into(), values: Values::new() },
            ScenarioItem { id: None, link_id: None, kind: Kind::Safeguard, text: trip.into(), values: Values::new() },
            ScenarioItem {
                id: None,
                link_id: None,
                kind: Kind::Recommendation,
                text: "Add an independent layer with a risk reduction of at least 10".into(),
                values: Values::new(),
            },
        ],
        cause_values: Values::new(),
        more: vec![ConsequenceSpec {
            id: None,
            consequence: Some("Relief valve PSV-101 lifts to flare".into()),
            values: values(&[("risk.before.l", "l3"), ("risk.before.s.people", "s3")]),
            items: vec![ScenarioItem {
                id: None,
                link_id: None,
                kind: Kind::Safeguard,
                text: trip.into(),
                values: Values::new(),
            }],
        }],
    })?;

    // Cause 2: a single-consequence cause.
    study.apply(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation,
        after: None,
        cause: "Outlet valve LV-101 fails closed".into(),
        consequence: Some("Drum overfills if feed continues".into()),
        values: values(&[("risk.before.l", "l3"), ("risk.before.s.people", "s4")]),
        items: vec![ScenarioItem {
            id: None,
            link_id: None,
            kind: Kind::Safeguard,
            text: alarm.into(),
            values: Values::new(),
        }],
        cause_values: Values::new(),
        more: Vec::new(),
    })?;
    Ok(())
}
