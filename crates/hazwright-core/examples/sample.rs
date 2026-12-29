//! Writes a small made-up study, to try the program with:
//! `cargo run -p hazwright-core --example sample -- sample.hazw`
use hazwright_core::{Action, Field, Kind, Study};

fn main() -> hazwright_core::Result<()> {
    let path = std::env::args().nth(1).unwrap_or_else(|| "sample.hazw".into());
    let mut study = Study::create(path.as_ref(), "Sample gas plant HAZOP")?;
    study.apply(Action::AddNode {
        name: "Suction drum V-101".into(),
        intent: "Remove liquid from gas before compressor K-101".into(),
        deviations: vec!["High level".into(), "Low level".into(), "High pressure".into()],
    })?;
    let deviation = study.load()?.records.into_iter().find(|r| r.text == "High level").unwrap().id;
    let cause = "Level transmitter LT-101 reads low, so valve LV-101 stays closed";
    let added = study.apply(Action::AddScenario {
        deviation,
        after: None,
        cause: cause.into(),
        consequence: None,
        values: Default::default(),
        items: Vec::new(),
    })?;
    let scenario = added.changes[0].id.clone();
    study.apply(Action::SetText {
        id: scenario.clone(),
        field: Field::Detail,
        value: "Drum overfills and liquid carries over to compressor K-101".into(),
    })?;
    for (kind, text) in [
        (Kind::Safeguard, "LAH-102 alarm on a separate transmitter, operator closes inlet"),
        (Kind::Safeguard, "LSHH-103 trip closes inlet valve XV-103"),
        (Kind::Recommendation, "Add an independent layer with a risk reduction of at least 10"),
    ] {
        study.apply(Action::AddItem { scenario: scenario.clone(), kind, text: text.into() })?;
    }
    let rating = [("risk.before.l", "l4"), ("risk.before.s.people", "s4")];
    let values = rating.map(|(name, value)| (name.to_string(), value.to_string())).into();
    study.apply(Action::SetValues { id: scenario, values })?;
    Ok(())
}
