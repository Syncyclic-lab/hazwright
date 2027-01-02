//! A cause is typed once; each of its consequences is a scenario under it.
//! Every action on causes and consequences, with Undo and Redo of each.
use std::collections::BTreeMap;

use hazwright_core::{
    Action, Column, ColumnType, ConsequenceSpec, Error, Field, HazopEdit, HazopSetup, Kind, Patch, Record,
    ScenarioItem, Study, Values, Width, value_key,
};
use tempfile::TempDir;

struct Bench {
    study: Study,
    _folder: TempDir,
}

fn values(pairs: &[(&str, &str)]) -> Values {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

fn add(deviation: &str, after: Option<String>, cause: &str) -> Action {
    Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: deviation.into(),
        after,
        cause: cause.into(),
        consequence: None,
        values: Values::new(),
        items: Vec::new(),
        cause_values: Values::new(),
        more: Vec::new(),
    }
}

impl Bench {
    fn new() -> Bench {
        let folder = tempfile::tempdir().unwrap();
        let study = Study::create(&folder.path().join("t.hazw"), "Test").unwrap();
        let mut bench = Bench { study, _folder: folder };
        bench.run(Action::AddNode {
            name: "Drum".into(),
            intent: "Hold liquid".into(),
            deviations: vec!["High level".into(), "Low level".into()],
            values: Default::default(),
        });
        bench
    }
    fn run(&mut self, action: Action) -> Patch {
        self.study.apply(action).unwrap()
    }
    fn all(&self) -> Vec<Record> {
        self.study.load().unwrap().records.into_iter().filter(|r| r.kind != Kind::Setup).collect()
    }
    fn of(&self, kind: Kind) -> Vec<Record> {
        self.all().into_iter().filter(|r| r.kind == kind).collect()
    }
    fn get(&self, id: &str) -> Record {
        self.all().into_iter().find(|r| r.id == id).unwrap()
    }
    fn deviation(&self, name: &str) -> String {
        self.of(Kind::Deviation).into_iter().find(|r| r.text == name).unwrap().id
    }
    fn children(&self, parent: &str) -> Vec<Record> {
        let mut list: Vec<_> = self.all().into_iter().filter(|r| r.parent.as_deref() == Some(parent)).collect();
        list.sort_by_key(|r| r.position);
        list
    }
    /// Cause wordings of a deviation, in order.
    fn causes(&self, deviation: &str) -> Vec<String> {
        self.children(deviation).into_iter().map(|r| r.text).collect()
    }
    /// Consequences of a cause, in order.
    fn consequences(&self, cause: &str) -> Vec<String> {
        self.children(cause).into_iter().map(|r| r.detail).collect()
    }
    fn cause_id(&self, text: &str) -> String {
        self.of(Kind::Cause).into_iter().find(|r| r.text == text).unwrap().id
    }
    fn scenario_id(&self, consequence: &str) -> String {
        self.of(Kind::Scenario).into_iter().find(|r| r.detail == consequence).unwrap().id
    }
    /// Adds a cause with the given consequences; returns (cause id, scenario ids).
    fn cause(&mut self, deviation: &str, cause: &str, consequences: &[&str]) -> (String, Vec<String>) {
        let more = consequences[1..]
            .iter()
            .map(|c| ConsequenceSpec { consequence: Some((*c).into()), ..Default::default() })
            .collect();
        let patch = self.run(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation: deviation.into(),
            after: None,
            cause: cause.into(),
            consequence: Some(consequences[0].into()),
            values: Values::new(),
            items: Vec::new(),
            cause_values: Values::new(),
            more,
        });
        let first = patch.changes[0].after.clone().unwrap();
        let cause_id = first.parent.clone().unwrap();
        let ids = self.children(&cause_id).into_iter().map(|r| r.id).collect();
        (cause_id, ids)
    }
    fn guard(&mut self, scenario: &str, text: &str) {
        self.run(Action::AddItem {
            scenario: scenario.into(),
            kind: Kind::Safeguard,
            text: text.into(),
            values: Default::default(),
        });
    }
    fn guards(&self, scenario: &str) -> Vec<String> {
        let all = self.all();
        self.children(scenario)
            .iter()
            .map(|link| all.iter().find(|r| Some(&r.id) == link.item.as_ref()).unwrap().text.clone())
            .collect()
    }
    fn sorted(&self) -> Vec<Record> {
        let mut all = self.all();
        all.sort_by(|a, b| a.id.cmp(&b.id));
        all
    }
    /// The study's shape is sound: every cause sits under a deviation and has at least
    /// one scenario, every scenario sits under a cause and keeps no cause wording.
    fn check(&self) {
        check_records(&self.all());
    }
    /// Undo then Redo of the last step gives back exactly the states before and after it.
    fn undo_redo(&mut self, before: &[Record]) {
        let after = self.sorted();
        self.study.undo().unwrap();
        assert_eq!(self.sorted(), before, "undo must restore the study exactly");
        self.check();
        self.study.redo().unwrap();
        assert_eq!(self.sorted(), after, "redo must replay the step exactly");
        self.check();
    }
}

fn check_records(records: &[Record]) {
    let by_id: BTreeMap<_, _> = records.iter().map(|r| (r.id.as_str(), r)).collect();
    let parent_kind = |r: &Record| r.parent.as_deref().and_then(|p| by_id.get(p)).map(|p| p.kind);
    for r in records {
        match r.kind {
            Kind::Cause => {
                assert_eq!(parent_kind(r), Some(Kind::Deviation), "cause {} must sit under a deviation", r.id);
                let n = records.iter().filter(|s| s.parent.as_deref() == Some(&r.id)).count();
                assert!(n >= 1, "cause {:?} has no consequence", r.text);
                assert!(
                    records.iter().filter(|s| s.parent.as_deref() == Some(&r.id)).all(|s| s.kind == Kind::Scenario),
                    "only scenarios sit under a cause"
                );
            }
            Kind::Scenario => {
                assert_eq!(parent_kind(r), Some(Kind::Cause), "scenario {} must sit under a cause", r.id);
                assert_eq!(r.text, "", "a scenario keeps no cause wording");
            }
            Kind::Link => assert_eq!(parent_kind(r), Some(Kind::Scenario), "links stay on the scenario"),
            _ => {}
        }
    }
}

#[test]
fn adding_a_cause_stores_it_once_with_its_first_consequence() {
    let mut b = Bench::new();
    let deviation = b.deviation("High level");
    let before = b.sorted();
    let patch = b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: deviation.clone(),
        after: None,
        cause: "  Level transmitter   reads low ".into(),
        consequence: Some("Drum overfills".into()),
        values: values(&[("risk.before.l", "l4"), ("col.note", "  ")]),
        items: vec![ScenarioItem {
            id: None,
            link_id: None,
            kind: Kind::Safeguard,
            text: "High level alarm".into(),
            values: Values::new(),
        }],
        cause_values: values(&[("col.ref", "C-1"), ("col.empty", "")]),
        more: Vec::new(),
    });
    // The new scenario is still the first change, and the cause is in the same patch.
    let scenario = patch.changes[0].after.clone().unwrap();
    assert_eq!(scenario.kind, Kind::Scenario);
    let cause = patch.changes.iter().filter_map(|c| c.after.clone()).find(|r| r.kind == Kind::Cause).unwrap();
    assert_eq!(scenario.parent.as_deref(), Some(cause.id.as_str()));
    assert_eq!(cause.parent.as_deref(), Some(deviation.as_str()));
    assert_eq!(cause.text, "Level transmitter reads low");
    assert_eq!(cause.values, values(&[("col.ref", "C-1")]));
    assert_eq!((scenario.text.as_str(), scenario.detail.as_str()), ("", "Drum overfills"));
    assert_eq!(scenario.values, values(&[("risk.before.l", "l4")]));
    assert_eq!(b.guards(&scenario.id), ["High level alarm"]);
    assert_eq!(b.study.load().unwrap().undo.as_deref(), Some("add cause"));
    b.check();
    b.undo_redo(&before);
}

#[test]
fn more_consequences_come_with_the_new_cause_in_one_step() {
    let mut b = Bench::new();
    let deviation = b.deviation("High level");
    let before = b.sorted();
    let patch = b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: deviation.clone(),
        after: None,
        cause: "LT reads low".into(),
        consequence: Some("Drum overfills".into()),
        values: values(&[("risk.before.l", "l4")]),
        items: Vec::new(),
        cause_values: Values::new(),
        more: vec![
            ConsequenceSpec {
                id: None,
                consequence: Some("Relief valve lifts".into()),
                values: values(&[("risk.before.l", "l3")]),
                items: vec![ScenarioItem {
                    id: None,
                    link_id: None,
                    kind: Kind::Safeguard,
                    text: "Trip".into(),
                    values: Values::new(),
                }],
            },
            ConsequenceSpec { consequence: Some("Carry-over".into()), ..Default::default() },
        ],
    });
    let cause = b.cause_id("LT reads low");
    assert_eq!(patch.changes[0].after.as_ref().unwrap().parent.as_deref(), Some(cause.as_str()));
    assert_eq!(b.consequences(&cause), ["Drum overfills", "Relief valve lifts", "Carry-over"]);
    assert_eq!(b.of(Kind::Cause).len(), 1);
    assert_eq!(b.guards(&b.scenario_id("Relief valve lifts")), ["Trip"]);
    assert_eq!(b.get(&b.scenario_id("Relief valve lifts")).values, values(&[("risk.before.l", "l3")]));
    b.check();
    // One undo removes the cause and all three consequences.
    b.undo_redo(&before);
}

#[test]
fn a_new_cause_goes_below_the_cause_or_the_scenario_given() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (a, a_scenarios) = b.cause(&d, "A", &["a1", "a2"]);
    b.cause(&d, "C", &["c1"]);
    // After a scenario: below that scenario's cause, not inside it.
    b.run(add(&d, Some(a_scenarios[1].clone()), "B"));
    assert_eq!(b.causes(&d), ["A", "B", "C"]);
    assert_eq!(b.consequences(&a), ["a1", "a2"]);
    // After a cause id.
    let c = b.cause_id("C");
    b.run(add(&d, Some(c), "D"));
    assert_eq!(b.causes(&d), ["A", "B", "C", "D"]);
    // An id that is gone puts it last.
    b.run(add(&d, Some("gone".into()), "E"));
    assert_eq!(b.causes(&d), ["A", "B", "C", "D", "E"]);
    let positions: Vec<i64> = b.children(&d).iter().map(|r| r.position).collect();
    assert_eq!(positions, [0, 1, 2, 3, 4]);
    b.check();
}

#[test]
fn adding_a_consequence_starts_unrated_and_goes_where_asked() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "LT reads low", &["first", "last"]);
    b.run(Action::SetValues { id: ids[0].clone(), values: values(&[("risk.before.l", "l4")]) });
    b.guard(&ids[0], "Alarm");
    let before = b.sorted();
    let patch = b.run(Action::AddConsequence {
        cause: cause.clone(),
        after: Some(ids[0].clone()),
        consequence: Some(" middle ".into()),
        values: Values::new(),
        items: Vec::new(),
    });
    let new = patch.changes[0].after.clone().unwrap();
    assert_eq!(new.kind, Kind::Scenario);
    assert_eq!(b.consequences(&cause), ["first", "middle", "last"]);
    assert!(new.values.is_empty(), "a new consequence is never rated by copying");
    assert!(b.guards(&new.id).is_empty());
    assert_eq!(b.study.load().unwrap().undo.as_deref(), Some("add consequence"));
    b.check();
    b.undo_redo(&before);
    // Without `after` it goes last, and values/items given explicitly are applied.
    b.run(Action::AddConsequence {
        cause: cause.clone(),
        after: None,
        consequence: Some("pasted".into()),
        values: values(&[("risk.before.l", "l2")]),
        items: vec![ScenarioItem {
            id: None,
            link_id: None,
            kind: Kind::Recommendation,
            text: "Add trip".into(),
            values: Values::new(),
        }],
    });
    assert_eq!(b.consequences(&cause).last().unwrap(), "pasted");
    let pasted = b.scenario_id("pasted");
    assert_eq!(b.get(&pasted).values, values(&[("risk.before.l", "l2")]));
    assert_eq!(b.guards(&pasted), ["Add trip"]);
}

#[test]
fn consequences_only_go_under_a_cause() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (_, ids) = b.cause(&d, "A", &["a1"]);
    let before = b.sorted();
    let under = |cause: String| Action::AddConsequence {
        cause,
        after: None,
        consequence: None,
        values: Values::new(),
        items: Vec::new(),
    };
    assert!(matches!(b.study.apply(under(d.clone())), Err(Error::WrongKind)));
    assert!(matches!(b.study.apply(under(ids[0].clone())), Err(Error::WrongKind)));
    assert!(matches!(b.study.apply(under("gone".into())), Err(Error::MissingRecord)));
    // Safeguards go on a consequence, never on the cause.
    let cause = b.cause_id("A");
    let wrong =
        Action::AddItem { scenario: cause, kind: Kind::Safeguard, text: "x".into(), values: Default::default() };
    assert!(matches!(b.study.apply(wrong), Err(Error::WrongKind)));
    assert_eq!(b.sorted(), before);
}

#[test]
fn editing_a_cause_changes_it_for_every_consequence_at_once() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "Old wording", &["a", "b", "c"]);
    let before = b.sorted();
    b.run(Action::SetText { id: cause.clone(), field: Field::Text, value: "New wording".into() });
    assert_eq!(b.of(Kind::Cause).len(), 1);
    assert_eq!(b.get(&cause).text, "New wording");
    b.check();
    b.undo_redo(&before);
    // The cause wording asked for through a scenario is changed on its cause.
    let before = b.sorted();
    b.run(Action::SetText { id: ids[2].clone(), field: Field::Text, value: "Via scenario".into() });
    assert_eq!(b.get(&cause).text, "Via scenario");
    assert!(ids.iter().all(|id| b.get(id).text.is_empty()));
    b.check();
    b.undo_redo(&before);
    // A consequence is edited on its own scenario.
    let before = b.sorted();
    b.run(Action::SetText { id: ids[1].clone(), field: Field::Detail, value: "Changed b".into() });
    assert_eq!(b.consequences(&cause), ["a", "Changed b", "c"]);
    b.undo_redo(&before);
    // Values work on both records.
    let before = b.sorted();
    b.run(Action::SetValues { id: cause.clone(), values: values(&[("col.ref", "C1")]) });
    assert_eq!(b.get(&cause).values, values(&[("col.ref", "C1")]));
    b.undo_redo(&before);
}

#[test]
fn deleting_the_first_consequence_never_brings_back_old_cause_wording() {
    // Audit item B: edit the cause, delete the first consequence; the new wording stays.
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "Old", &["a", "b"]);
    b.run(Action::SetText { id: cause.clone(), field: Field::Text, value: "New".into() });
    b.run(Action::Delete { id: ids[0].clone() });
    assert_eq!(b.causes(&d), ["New"]);
    assert_eq!(b.consequences(&cause), ["b"]);
    b.check();
}

#[test]
fn copying_a_consequence_stays_within_its_cause() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "A", &["a1", "a2"]);
    b.run(Action::SetValues { id: ids[0].clone(), values: values(&[("risk.before.l", "l4")]) });
    b.guard(&ids[0], "Trip");
    let before = b.sorted();
    b.run(Action::CopyScenario { id: ids[0].clone() });
    assert_eq!(b.consequences(&cause), ["a1", "a1", "a2"]);
    let copy = &b.children(&cause)[1];
    assert_ne!(copy.id, ids[0]);
    assert_eq!(copy.values, values(&[("risk.before.l", "l4")]), "a copy the user asked for keeps ratings");
    assert_eq!(b.guards(&copy.id), ["Trip"]);
    assert_eq!((b.of(Kind::Link).len(), b.of(Kind::Safeguard).len()), (2, 1));
    assert_eq!(b.of(Kind::Cause).len(), 1);
    b.check();
    b.undo_redo(&before);
}

#[test]
fn copying_a_cause_takes_all_its_consequences_and_links() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "A", &["a1", "a2", "a3"]);
    b.cause(&d, "B", &["b1"]);
    b.run(Action::SetValues { id: cause.clone(), values: values(&[("col.ref", "R1")]) });
    b.guard(&ids[0], "Trip");
    b.guard(&ids[2], "Alarm");
    b.guard(&ids[2], "Trip");
    let before = b.sorted();
    b.run(Action::CopyCause { id: cause.clone() });
    assert_eq!(b.causes(&d), ["A", "A", "B"]);
    let copy = b.children(&d)[1].clone();
    assert_ne!(copy.id, cause);
    assert_eq!(copy.values, values(&[("col.ref", "R1")]));
    assert_eq!(b.consequences(&copy.id), ["a1", "a2", "a3"]);
    let copied: Vec<_> = b.children(&copy.id);
    assert!(copied.iter().all(|s| !ids.contains(&s.id)));
    assert_eq!(b.guards(&copied[0].id), ["Trip"]);
    assert_eq!(b.guards(&copied[2].id), ["Alarm", "Trip"]);
    assert_eq!(b.of(Kind::Safeguard).len(), 2, "items stay shared");
    assert_eq!(b.of(Kind::Link).len(), 6);
    assert_eq!(b.study.load().unwrap().undo.as_deref(), Some("copy cause"));
    b.check();
    b.undo_redo(&before);
    assert!(matches!(b.study.apply(Action::CopyCause { id: ids[0].clone() }), Err(Error::WrongKind)));
}

#[test]
fn deleting_the_last_consequence_deletes_the_cause() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "A", &["a1", "a2"]);
    b.guard(&ids[0], "Only a1");
    b.guard(&ids[1], "Only a2");
    let before = b.sorted();
    b.run(Action::Delete { id: ids[0].clone() });
    assert_eq!(b.consequences(&cause), ["a2"]);
    assert_eq!(b.of(Kind::Safeguard).iter().map(|r| r.text.clone()).collect::<Vec<_>>(), ["Only a2"]);
    b.check();
    b.undo_redo(&before);
    let before = b.sorted();
    b.run(Action::Delete { id: ids[1].clone() });
    assert!(b.of(Kind::Cause).is_empty(), "a cause never stays without a consequence");
    assert!(b.of(Kind::Scenario).is_empty());
    assert!(b.of(Kind::Safeguard).is_empty() && b.of(Kind::Link).is_empty());
    b.check();
    b.undo_redo(&before);
}

#[test]
fn deleting_a_cause_takes_its_consequences_and_keeps_shared_safeguards() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "A", &["a1", "a2", "a3"]);
    let (_, other) = b.cause(&d, "B", &["b1"]);
    b.guard(&ids[0], "Shared");
    b.guard(&other[0], "Shared");
    b.guard(&ids[2], "Only A");
    let before = b.sorted();
    b.run(Action::Delete { id: cause.clone() });
    assert_eq!(b.causes(&d), ["B"]);
    assert_eq!(b.of(Kind::Scenario).len(), 1);
    assert_eq!(b.of(Kind::Safeguard).iter().map(|r| r.text.clone()).collect::<Vec<_>>(), ["Shared"]);
    b.check();
    b.undo_redo(&before);
    // Deleting the node takes everything beneath it, causes included.
    let node = b.of(Kind::Node)[0].id.clone();
    b.run(Action::Delete { id: node });
    assert!(b.all().is_empty());
}

#[test]
fn moving_a_cause_carries_its_consequences() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (a, a_ids) = b.cause(&d, "A", &["a1", "a2"]);
    b.cause(&d, "B", &["b1"]);
    b.cause(&d, "C", &["c1", "c2", "c3"]);
    let before = b.sorted();
    b.run(Action::Move { id: a.clone(), by: 1 });
    assert_eq!(b.causes(&d), ["B", "A", "C"]);
    assert_eq!(b.children(&a).into_iter().map(|r| r.id).collect::<Vec<_>>(), a_ids);
    b.check();
    b.undo_redo(&before);
    b.run(Action::Move { id: a.clone(), by: 99 });
    assert_eq!(b.causes(&d), ["B", "C", "A"]);
    b.run(Action::Move { id: a.clone(), by: -99 });
    assert_eq!(b.causes(&d), ["A", "B", "C"]);
}

#[test]
fn moving_a_consequence_stays_within_its_cause() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (c, ids) = b.cause(&d, "C", &["c1", "c2", "c3"]);
    b.cause(&d, "D", &["d1"]);
    let before = b.sorted();
    b.run(Action::Move { id: ids[0].clone(), by: 1 });
    assert_eq!(b.consequences(&c), ["c2", "c1", "c3"]);
    b.check();
    b.undo_redo(&before);
    b.run(Action::Move { id: ids[0].clone(), by: 50 });
    assert_eq!(b.consequences(&c), ["c2", "c3", "c1"]);
    assert_eq!(b.causes(&d), ["C", "D"], "moving a consequence never moves causes");
    b.check();
}

#[test]
fn merging_causes_is_one_undo_step() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (a, a_ids) = b.cause(&d, "Pump stops", &["a1"]);
    let (x, x_ids) = b.cause(&d, "Other", &["x1"]);
    let (p, p_ids) = b.cause(&d, "pump stops", &["p1", "p2"]);
    let (q, q_ids) = b.cause(&d, "Pump  stops", &["q1"]);
    b.run(Action::SetValues { id: a.clone(), values: values(&[("col.ref", "A-ref")]) });
    b.run(Action::SetValues { id: p.clone(), values: values(&[("col.ref", "P-ref"), ("col.tag", "T1")]) });
    b.guard(&p_ids[1], "Trip");
    b.run(Action::SetValues { id: p_ids[0].clone(), values: values(&[("risk.before.l", "l3")]) });
    let before = b.sorted();
    let patch = b.run(Action::MergeCauses { into: a.clone(), from: vec![p.clone(), q.clone(), p.clone(), a.clone()] });
    assert!(!patch.changes.is_empty());
    assert_eq!(b.causes(&d), ["Pump stops", "Other"]);
    let merged: Vec<String> = b.children(&a).into_iter().map(|r| r.id).collect();
    assert_eq!(merged, [a_ids[0].clone(), p_ids[0].clone(), p_ids[1].clone(), q_ids[0].clone()]);
    assert_eq!(b.consequences(&a), ["a1", "p1", "p2", "q1"]);
    assert_eq!(b.children(&a).iter().map(|r| r.position).collect::<Vec<_>>(), [0, 1, 2, 3]);
    assert_eq!(b.get(&a).values, values(&[("col.ref", "A-ref"), ("col.tag", "T1")]), "kept, gaps filled");
    assert_eq!(b.guards(&p_ids[1]), ["Trip"], "links stay with their scenario");
    assert_eq!(b.get(&p_ids[0]).values, values(&[("risk.before.l", "l3")]), "ratings stay with their scenario");
    assert_eq!(b.children(&d).iter().map(|r| r.position).collect::<Vec<_>>(), [0, 1]);
    assert_eq!(b.get(&x).text, "Other");
    assert_eq!(x_ids.len(), 1);
    assert_eq!(b.study.load().unwrap().undo.as_deref(), Some("merge causes"));
    b.check();
    // One Undo brings back all four causes exactly.
    b.undo_redo(&before);
}

#[test]
fn merging_refuses_what_does_not_fit_and_changes_nothing() {
    let mut b = Bench::new();
    let high = b.deviation("High level");
    let low = b.deviation("Low level");
    let (a, a_ids) = b.cause(&high, "A", &["a1"]);
    let (other, _) = b.cause(&low, "A", &["l1"]);
    let before = b.sorted();
    let merge = |into: &str, from: &[&str]| Action::MergeCauses {
        into: into.into(),
        from: from.iter().map(|s| (*s).to_owned()).collect(),
    };
    assert!(matches!(b.study.apply(merge(&a, &[&other])), Err(Error::Rule(_))));
    assert!(matches!(b.study.apply(merge(&a, &[&a_ids[0]])), Err(Error::WrongKind)));
    assert!(matches!(b.study.apply(merge(&a_ids[0], &[&a])), Err(Error::WrongKind)));
    assert!(matches!(b.study.apply(merge(&a, &["gone"])), Err(Error::MissingRecord)));
    assert_eq!(b.sorted(), before);
    // Nothing to merge leaves no undo step.
    let undo = b.study.load().unwrap().undo;
    assert!(b.study.apply(merge(&a, &[])).unwrap().changes.is_empty());
    assert!(b.study.apply(merge(&a, &[&a])).unwrap().changes.is_empty());
    assert_eq!(b.study.load().unwrap().undo, undo);
}

#[test]
fn a_lopa_sheet_from_a_consequence_reads_the_cause_wording_from_its_cause() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (_, ids) = b.cause(&d, "LT reads low", &["Drum overfills", "Relief lifts"]);
    b.guard(&ids[1], "PSV-101");
    let before = b.sorted();
    b.run(Action::AddLopa { from: Some(ids[1].clone()) });
    let sheet = b.of(Kind::Lopa).pop().unwrap();
    assert_eq!(sheet.values["lopa.from"], ids[1]);
    assert_eq!(sheet.values["lopa.event"], "LT reads low");
    assert_eq!(sheet.detail, "Relief lifts");
    assert_eq!(sheet.text, "Drum: High level");
    assert_eq!(b.children(&sheet.id).iter().map(|r| r.text.clone()).collect::<Vec<_>>(), ["PSV-101"]);
    b.undo_redo(&before);
    let cause = b.cause_id("LT reads low");
    assert!(matches!(b.study.apply(Action::AddLopa { from: Some(cause) }), Err(Error::WrongKind)));
}

#[test]
fn the_screen_sends_these_exact_json_shapes() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let parse = |json: serde_json::Value| -> Action { serde_json::from_value(json).unwrap() };
    let patch = b.run(parse(serde_json::json!({
        "do": "addScenario", "deviation": d, "cause": "Pump trips", "consequence": "No flow",
        "values": {"risk.before.l": "l2"}, "causeValues": {"col.ref": "R"},
        "items": [{"kind": "safeguard", "text": "Standby pump"}],
        "more": [{"consequence": "Overheats", "values": {"risk.before.l": "l1"}, "items": [{"kind": "recommendation", "text": "Add TAH"}]}, {}]
    })));
    let first = patch.changes[0].after.clone().unwrap();
    let cause = first.parent.clone().unwrap();
    assert_eq!(b.get(&cause).values, values(&[("col.ref", "R")]));
    assert_eq!(b.consequences(&cause), ["No flow", "Overheats", ""]);
    b.run(parse(serde_json::json!({"do": "addConsequence", "cause": cause, "after": first.id, "consequence": "Late"})));
    assert_eq!(b.consequences(&cause), ["No flow", "Late", "Overheats", ""]);
    b.run(parse(serde_json::json!({"do": "copyCause", "id": cause})));
    let copy = b.children(&d)[1].id.clone();
    b.run(parse(serde_json::json!({"do": "mergeCauses", "into": cause, "from": [copy]})));
    assert_eq!(b.consequences(&cause).len(), 8);
    // The minimal old shape still works, as paste and import send it.
    b.run(parse(serde_json::json!({"do": "addScenario", "deviation": d, "cause": "Old shape"})));
    assert_eq!(b.causes(&d), ["Pump trips", "Old shape"]);
    b.check();
    // And actions serialise back to the same tags.
    let json = serde_json::to_value(Action::MergeCauses { into: "a".into(), from: vec!["b".into()] }).unwrap();
    assert_eq!(json, serde_json::json!({"do": "mergeCauses", "into": "a", "from": ["b"]}));
    let json = serde_json::to_value(add("d", None, "c")).unwrap();
    assert_eq!(json["causeValues"], serde_json::json!({}));
}

#[test]
fn a_column_moved_across_consequence_takes_its_values_along() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let mut setup = HazopSetup::default();
    let own = |id: &str, kind: ColumnType| Column {
        id: id.into(),
        name: id.to_uppercase(),
        kind,
        width: Width::Normal,
        ..Column::default()
    };
    // `tag` sits right of Consequence (per consequence), `ref` left of it (on the cause).
    setup.columns.insert(1, own("ref", ColumnType::Text));
    setup.columns.push(own("tag", ColumnType::Text));
    b.run(Action::Hazop { edit: HazopEdit::Replace { setup: Box::new(setup.clone()) } });
    assert_eq!(setup.cause_side_columns(), ["ref"]);
    assert!(setup.is_cause_value("col.ref") && !setup.is_cause_value("col.tag") && !setup.is_cause_value("risk.x"));
    let (cause, ids) = b.cause(&d, "A", &["a1", "a2", "a3"]);
    b.run(Action::SetValues { id: cause.clone(), values: values(&[("col.ref", "R-1")]) });
    b.run(Action::SetValues { id: ids[0].clone(), values: values(&[("col.tag", "T1")]) });
    b.run(Action::SetValues { id: ids[1].clone(), values: values(&[("col.tag", "t1")]) });
    b.run(Action::SetValues { id: ids[2].clone(), values: values(&[("col.tag", "T2")]) });
    // Swap sides: `tag` moves before Consequence, `ref` after it.
    let mut moved = setup.clone();
    let tag = moved.columns.pop().unwrap();
    let reference = moved.columns.remove(1);
    moved.columns.insert(1, tag);
    moved.columns.push(reference);
    let before = b.sorted();
    b.run(Action::Hazop { edit: HazopEdit::Columns { columns: moved.columns.clone() } });
    assert_eq!(b.get(&cause).values, values(&[("col.tag", "T1; T2")]));
    for id in &ids {
        assert_eq!(b.get(id).values, values(&[("col.ref", "R-1")]));
    }
    b.undo_redo(&before);
    assert_eq!(value_key("ref"), "col.ref");
}

#[test]
fn a_column_answered_for_each_consequence_keeps_its_answers_left_of_cause() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let mut setup = HazopSetup::default();
    setup.columns.push(Column { id: "review".into(), name: "Review".into(), ..Column::default() });
    b.run(Action::Hazop { edit: HazopEdit::Replace { setup: Box::new(setup.clone()) } });
    let (cause, ids) = b.cause(&d, "A", &["a1", "a2"]);
    b.run(Action::SetValues { id: ids[0].clone(), values: values(&[("col.review", "valid")]) });
    b.run(Action::SetValues { id: ids[1].clone(), values: values(&[("col.review", "gone")]) });
    let mut columns = setup.columns.clone();
    let review = Column { per_row: true, ..columns.pop().unwrap() };
    columns.insert(0, review);
    b.run(Action::Hazop { edit: HazopEdit::Columns { columns } });
    assert!(b.get(&cause).values.is_empty());
    assert_eq!(b.get(&ids[0]).values, values(&[("col.review", "valid")]));
    assert_eq!(b.get(&ids[1]).values, values(&[("col.review", "gone")]));
}

/// Random mixes of every cause and consequence action, each undone and redone,
/// never break the shape of the study.
#[test]
fn random_cause_actions_keep_every_cause_with_a_consequence() {
    let mut b = Bench::new();
    let devs = [b.deviation("High level"), b.deviation("Low level")];
    let mut seed: u64 = 0x5eed_cafe;
    let mut next = move |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    let start = b.sorted();
    let mut steps = 0;
    for turn in 0..300 {
        let causes = b.of(Kind::Cause);
        let scenarios = b.of(Kind::Scenario);
        let pick_cause = |i: usize| causes[i % causes.len()].id.clone();
        let pick_scenario = |i: usize| scenarios[i % scenarios.len()].id.clone();
        let roll = next(12);
        let r = next(1000);
        let action = if causes.is_empty() || roll == 0 {
            let dev = devs[r % 2].clone();
            Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation: dev,
                after: None,
                cause: format!("Cause {turn}"),
                consequence: Some(format!("c{turn}")),
                values: Values::new(),
                items: Vec::new(),
                cause_values: Values::new(),
                more: (0..r % 3)
                    .map(|i| ConsequenceSpec { consequence: Some(format!("m{i}")), ..Default::default() })
                    .collect(),
            }
        } else {
            match roll {
                1 => Action::AddConsequence {
                    cause: pick_cause(r),
                    after: (r % 2 == 0).then(|| pick_scenario(r)),
                    consequence: Some(format!("k{turn}")),
                    values: Values::new(),
                    items: Vec::new(),
                },
                2 => Action::CopyScenario { id: pick_scenario(r) },
                3 => Action::CopyCause { id: pick_cause(r) },
                4 => Action::Delete { id: pick_scenario(r) },
                5 if causes.len() > 3 => Action::Delete { id: pick_cause(r) },
                6 => Action::Move { id: pick_cause(r), by: if r % 2 == 0 { 1 } else { -2 } },
                7 => Action::Move { id: pick_scenario(r), by: if r % 2 == 0 { 1 } else { -1 } },
                8 => {
                    let into = causes[r % causes.len()].clone();
                    let from = causes
                        .iter()
                        .filter(|c| c.parent == into.parent && c.id != into.id)
                        .take(1 + r % 2)
                        .map(|c| c.id.clone())
                        .collect();
                    Action::MergeCauses { into: into.id, from }
                }
                9 => Action::SetText { id: pick_cause(r), field: Field::Text, value: format!("Reworded {turn}") },
                10 => Action::AddItem {
                    scenario: pick_scenario(r),
                    kind: Kind::Safeguard,
                    text: format!("G{}", r % 5),
                    values: Default::default(),
                },
                _ => Action::SetValues { id: pick_scenario(r), values: values(&[("risk.before.l", "l2")]) },
            }
        };
        let before = b.sorted();
        let patch = b.study.apply(action.clone()).unwrap_or_else(|e| panic!("{action:?} failed: {e}"));
        b.check();
        if !patch.changes.is_empty() {
            steps += 1;
            if turn % 5 == 0 {
                b.undo_redo(&before);
            }
        }
    }
    let end = b.sorted();
    for _ in 0..steps {
        b.study.undo().unwrap();
    }
    assert_eq!(b.sorted(), start);
    for _ in 0..steps {
        b.study.redo().unwrap();
    }
    assert_eq!(b.sorted(), end);
    b.check();
}

#[test]
fn move_consequence_reorders_and_moves_between_causes_with_undo() {
    let mut b = Bench::new();
    let high = b.deviation("High level");
    let p1 = b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: high.clone(),
        after: None,
        cause: "Cause A".into(),
        consequence: Some("Cons A1".into()),
        values: values(&[("risk.before.l", "l3")]),
        items: vec![ScenarioItem {
            id: None,
            link_id: None,
            kind: Kind::Safeguard,
            text: "PSV-1".into(),
            values: Values::new(),
        }],
        cause_values: Values::new(),
        more: vec![ConsequenceSpec {
            id: None,
            consequence: Some("Cons A2".into()),
            values: Values::new(),
            items: Vec::new(),
        }],
    });
    let cause_a =
        p1.changes.iter().find_map(|c| c.after.as_ref().filter(|r| r.kind == Kind::Cause)).unwrap().id.clone();
    let p2 = b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: high,
        after: Some(cause_a.clone()),
        cause: "Cause B".into(),
        consequence: Some("Cons B1".into()),
        values: Values::new(),
        items: Vec::new(),
        cause_values: Values::new(),
        more: Vec::new(),
    });
    let cause_b =
        p2.changes.iter().find_map(|c| c.after.as_ref().filter(|r| r.kind == Kind::Cause)).unwrap().id.clone();
    let a_kids = b.children(&cause_a);
    let a1 = a_kids[0].id.clone();
    let a2 = a_kids[1].id.clone();

    // 1. Reorder within same cause: move A2 to index 0
    let snap1 = b.sorted();
    b.run(Action::MoveConsequence { id: a2.clone(), target_cause: cause_a.clone(), position: 0 });
    assert_eq!(b.children(&cause_a).iter().map(|r| r.detail.as_str()).collect::<Vec<_>>(), vec!["Cons A2", "Cons A1"]);
    b.undo_redo(&snap1);

    // 2. Move A1 across to Cause B at index 0 (preserving its rating and safeguard link)
    let snap2 = b.sorted();
    b.run(Action::MoveConsequence { id: a1.clone(), target_cause: cause_b.clone(), position: 0 });
    assert_eq!(b.children(&cause_a).iter().map(|r| r.detail.as_str()).collect::<Vec<_>>(), vec!["Cons A2"]);
    assert_eq!(b.children(&cause_b).iter().map(|r| r.detail.as_str()).collect::<Vec<_>>(), vec!["Cons A1", "Cons B1"]);
    assert_eq!(b.get(&a1).values.get("risk.before.l").map(String::as_str), Some("l3"));
    assert_eq!(b.children(&a1).len(), 1);
    b.check();
    b.undo_redo(&snap2);

    // 3. Move last remaining consequence A2 out of Cause A -> Cause A retains a blank placeholder consequence
    let snap3 = b.sorted();
    b.run(Action::MoveConsequence { id: a2.clone(), target_cause: cause_b.clone(), position: 99 });
    assert_eq!(b.children(&cause_a).len(), 1);
    assert_eq!(b.children(&cause_a)[0].detail, "");
    assert_eq!(
        b.children(&cause_b).iter().map(|r| r.detail.as_str()).collect::<Vec<_>>(),
        vec!["Cons A1", "Cons B1", "Cons A2"]
    );
    b.check();
    b.undo_redo(&snap3);
}

#[test]
fn copy_scenario_to_copies_into_another_cause_and_deviation() {
    let mut b = Bench::new();
    let high = b.deviation("High level");
    let low = b.deviation("Low level");
    let p1 = b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: high,
        after: None,
        cause: "Valve fails open".into(),
        consequence: Some("Drum overfills".into()),
        values: values(&[("risk.before.l", "l4")]),
        items: vec![ScenarioItem {
            id: None,
            link_id: None,
            kind: Kind::Safeguard,
            text: "LSHH-101".into(),
            values: Values::new(),
        }],
        cause_values: Values::new(),
        more: Vec::new(),
    });
    let s1 = p1.changes[0].after.as_ref().unwrap().id.clone();
    let p2 = b.run(add(&low, None, "Drain left open"));
    let target_cause =
        p2.changes.iter().find_map(|c| c.after.as_ref().filter(|r| r.kind == Kind::Cause)).unwrap().id.clone();

    let before = b.sorted();
    let copied = b.run(Action::CopyScenarioTo { id: s1, target_cause: target_cause.clone(), after: None });
    let new_s =
        copied.changes.iter().find_map(|c| c.after.as_ref().filter(|r| r.kind == Kind::Scenario)).unwrap().id.clone();
    assert_eq!(b.children(&target_cause).len(), 2);
    assert_eq!(b.get(&new_s).detail, "Drum overfills");
    assert_eq!(b.get(&new_s).values.get("risk.before.l").map(String::as_str), Some("l4"));
    assert_eq!(b.children(&new_s).len(), 1);
    b.check();
    b.undo_redo(&before);
}

fn recommendation(b: &Bench, text: &str) -> Record {
    b.of(Kind::Recommendation).into_iter().find(|r| r.text == text).unwrap()
}

/// A cause as the clipboard sends it, with one recommendation and its captured values.
fn paste_with_recommendation(deviation: &str, cause: &str, captured: Values) -> Action {
    Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation: deviation.into(),
        after: None,
        cause: cause.into(),
        consequence: None,
        values: Values::new(),
        items: vec![ScenarioItem {
            id: None,
            link_id: None,
            kind: Kind::Recommendation,
            text: "Add trip".into(),
            values: captured,
        }],
        cause_values: Values::new(),
        more: Vec::new(),
    }
}

#[test]
fn pasting_a_cause_keeps_the_tracking_of_a_recommendation_that_exists() {
    let mut b = Bench::new();
    let deviation = b.deviation("High level");
    let captured = values(&[("status", "In progress"), ("owner", "Ann"), ("due", "2027-01-31")]);
    b.run(paste_with_recommendation(&deviation, "Pump stops", captured.clone()));
    assert_eq!(recommendation(&b, "Add trip").values, captured, "a new item takes the captured values");

    let closed = values(&[("status", "Closed"), ("owner", "Bob"), ("due", "2027-02-28")]);
    let id = recommendation(&b, "Add trip").id;
    b.run(Action::SetValues { id, values: closed.clone() });
    b.run(paste_with_recommendation(&deviation, "Pump stops again", captured));
    assert_eq!(b.of(Kind::Recommendation).len(), 1);
    assert_eq!(recommendation(&b, "Add trip").values, closed, "an existing item keeps its own values");
}

#[test]
fn add_item_uses_values_only_for_a_new_item() {
    let mut b = Bench::new();
    let deviation = b.deviation("High level");
    let (_, ids) = b.cause(&deviation, "Pump stops", &["Overfills", "Overheats"]);
    let add_item = |scenario: &str, pairs: &[(&str, &str)]| Action::AddItem {
        scenario: scenario.into(),
        kind: Kind::Recommendation,
        text: "Add trip".into(),
        values: values(pairs),
    };
    let own = [("status", "Closed"), ("owner", "Ann")];
    b.run(add_item(&ids[0], &own));
    assert_eq!(recommendation(&b, "Add trip").values, values(&own));

    b.run(add_item(&ids[1], &[("status", "Open"), ("owner", "Bob"), ("due", "2027-01-31")]));
    assert_eq!(b.guards(&ids[1]), ["Add trip"]);
    assert_eq!(recommendation(&b, "Add trip").values, values(&own));

    // Older callers send no values: a new recommendation still starts as Open.
    let json = serde_json::json!({"do": "addItem", "scenario": ids[0], "kind": "recommendation", "text": "Add alarm"});
    b.run(serde_json::from_value(json).unwrap());
    assert_eq!(recommendation(&b, "Add alarm").values, values(&[("status", "Open")]));
}

/// Pastes a cut cause the way the screen sends it, asking for the original ids back.
fn paste_cut(b: &mut Bench, deviation: &str, cause: &str, scenarios: &[&str]) -> (String, Vec<String>) {
    let more: Vec<_> = scenarios[1..].iter().map(|id| serde_json::json!({ "consequence": "more", "id": id })).collect();
    let patch = b.run(
        serde_json::from_value(serde_json::json!({
            "do": "addScenario", "deviation": deviation, "after": null, "cause": "Pump stops",
            "consequence": "first", "causeId": cause, "scenarioId": scenarios[0], "more": more,
        }))
        .unwrap(),
    );
    let first = patch.changes[0].after.clone().unwrap();
    assert_eq!((first.kind, first.detail.as_str()), (Kind::Scenario, "first"), "the new scenario is changes[0]");
    let cause_id = first.parent.unwrap();
    let ids = b.children(&cause_id).into_iter().map(|r| r.id).collect();
    b.check();
    (cause_id, ids)
}

#[test]
fn cut_then_paste_keeps_the_ids_so_a_lopa_sheet_is_linked_again() {
    let mut b = Bench::new();
    let (high, low) = (b.deviation("High level"), b.deviation("Low level"));
    let (cause, ids) = b.cause(&high, "Pump stops", &["first", "more"]);
    b.run(Action::AddLopa { from: Some(ids[1].clone()) });
    let whole = b.sorted();
    b.run(Action::Delete { id: cause.clone() });
    let cut = b.sorted();
    assert_eq!(b.of(Kind::Lopa)[0].values["lopa.from"], ids[1], "a cut leaves the link on the sheet");

    let ids_ref: Vec<&str> = ids.iter().map(String::as_str).collect();
    assert_eq!(paste_cut(&mut b, &low, &cause, &ids_ref), (cause.clone(), ids.clone()));
    assert_eq!(b.get(&cause).parent.as_deref(), Some(low.as_str()));
    let from = b.of(Kind::Lopa)[0].values["lopa.from"].clone();
    assert_eq!(b.get(&from).kind, Kind::Scenario);
    b.undo_redo(&cut);
    let pasted = b.sorted();

    // A second paste is a copy with ids of its own.
    let (copy, copy_ids) = paste_cut(&mut b, &low, &cause, &ids_ref);
    assert_ne!(copy, cause);
    assert!(copy_ids.iter().all(|id| !ids.contains(id)));
    b.undo_redo(&pasted);

    // Undo all the way back to before the cut, then forward again.
    for expected in [&pasted, &cut, &whole] {
        b.study.undo().unwrap();
        assert_eq!(&b.sorted(), expected);
    }
    b.study.redo().unwrap();
    b.study.redo().unwrap();
    assert_eq!(b.sorted(), pasted);

    // After Undo of the cut the ids are in use again, so a paste is a copy.
    b.study.undo().unwrap();
    b.study.undo().unwrap();
    let (copy, copy_ids) = paste_cut(&mut b, &low, &cause, &ids_ref);
    assert!(copy != cause && copy_ids.iter().all(|id| !ids.contains(id)));
    assert_eq!(b.get(&cause).parent.as_deref(), Some(high.as_str()), "the original is untouched");
}

#[test]
fn an_original_id_is_not_reused_when_it_is_taken_or_malformed() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let free = |n: u32| format!("0a1b2c3d-0000-4000-8000-{n:012}");
    b.run(Action::AddLopa { from: None });
    let sheet = b.of(Kind::Lopa)[0].id.clone();
    let node = b.of(Kind::Node)[0].id.clone();
    let before = b.sorted();

    // Taken by a record of any other kind, settings included.
    let (cause, ids) = paste_cut(&mut b, &d, &sheet, &[&node, "setup:lopa", &free(1)]);
    assert!(cause != sheet && ids[0] != node && ids[1] != "setup:lopa");
    assert_eq!(ids[2], free(1), "each id is judged on its own");
    b.undo_redo(&before);
    b.study.undo().unwrap();

    // Not the shape the app itself makes.
    let (upper, braces, version) =
        (free(2).replace('a', "A"), format!("{{{}}}", free(3)), free(4).replace("-4000-", "-1000-"));
    let plain = free(5).replace('-', "");
    let bad = ["", "s1", &upper, &braces, &version, &plain];
    let (cause, ids) = paste_cut(&mut b, &d, "c1:text", &bad);
    assert!(cause != "c1:text" && ids.iter().all(|id| !bad.contains(&id.as_str())));
    b.study.undo().unwrap();

    // The same id asked for twice is given once.
    let same = free(6);
    let (cause, ids) = paste_cut(&mut b, &d, &same, &[&same, &same]);
    assert_eq!(cause, same);
    assert!(ids[0] != ids[1] && !ids.contains(&same));
    b.undo_redo(&before);
}

#[test]
fn cut_then_paste_gives_deleted_items_and_links_their_ids_back() {
    let mut b = Bench::new();
    let d = b.deviation("High level");
    let (cause, ids) = b.cause(&d, "Pump stops", &["first"]);
    let (_, other) = b.cause(&d, "Other", &["other"]);
    b.guard(&ids[0], "PSV-101");
    b.guard(&ids[0], "Shared alarm");
    b.guard(&other[0], "Shared alarm");
    b.run(Action::AddLopa { from: Some(ids[0].clone()) });
    let links = b.children(&ids[0]);
    let paste = |links: &[Record], psv: &str, link: &str| -> Action {
        serde_json::from_value(serde_json::json!({
            "do": "addScenario", "deviation": d, "cause": "Pump stops", "consequence": "first",
            "causeId": cause, "scenarioId": ids[0],
            "items": [
                { "kind": "safeguard", "text": "PSV-101", "id": psv, "linkId": link },
                { "kind": "safeguard", "text": "Shared alarm", "id": "0a1b2c3d-0000-4000-8000-000000000001", "linkId": links[1].id },
            ],
        }))
        .unwrap()
    };
    let (psv, alarm) = (links[0].item.clone().unwrap(), links[1].item.clone().unwrap());
    b.run(Action::Delete { id: cause.clone() });
    assert!(b.all().iter().all(|r| r.id != psv), "its last link went, so the item went");
    let cut = b.sorted();

    b.run(paste(&links, &psv, &links[0].id));
    assert_eq!(b.children(&ids[0]), links, "same links to the same items");
    assert_eq!(b.get(&psv).text, "PSV-101");
    assert_eq!(b.get(&alarm).text, "Shared alarm", "an item found by its wording keeps its own id");
    assert_eq!(b.of(Kind::Safeguard).len(), 2);
    let sheet = b.of(Kind::Lopa)[0].id.clone();
    assert_eq!(b.children(&sheet)[0].values["lopa.from"], psv);
    b.undo_redo(&cut);

    // A second paste is a copy: the items are shared, the links are new.
    let pasted = b.sorted();
    let patch = b.run(paste(&links, &psv, &links[0].id));
    let copy = patch.changes[0].id.clone();
    assert_eq!(b.guards(&copy), ["PSV-101", "Shared alarm"]);
    assert!(b.children(&copy).iter().all(|l| links.iter().all(|old| old.id != l.id)));
    b.undo_redo(&pasted);
    b.study.undo().unwrap();
    b.study.undo().unwrap();

    // Malformed, or the id of the cause that is being pasted with it: a new id instead.
    for bad in ["setup:lopa", "s1", cause.as_str()] {
        b.run(paste(&links, bad, bad));
        assert_eq!(b.guards(&ids[0]), ["PSV-101", "Shared alarm"]);
        assert_eq!(b.get(&cause).kind, Kind::Cause);
        b.check();
        b.study.undo().unwrap();
        assert_eq!(b.sorted(), cut);
    }
}
