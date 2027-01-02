//! What people do in a meeting, and undoing all of it.
use hazwright_core::{Action, Error, Field, Kind, Record, Study};
use tempfile::TempDir;

struct Bench {
    study: Study,
    _folder: TempDir,
}

impl Bench {
    /// A study with one node, one deviation and `causes` as its scenarios.
    fn new(causes: &[&str]) -> Bench {
        let folder = tempfile::tempdir().unwrap();
        let study = Study::create(&folder.path().join("t.hazw"), "Test").unwrap();
        let mut bench = Bench { study, _folder: folder };
        bench.run(Action::AddNode {
            name: "Drum".into(),
            intent: "Hold liquid".into(),
            deviations: vec!["High level".into()],
            values: Default::default(),
        });
        for cause in causes {
            let deviation = bench.id("High level");
            bench.run(Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation,
                after: None,
                cause: (*cause).into(),
                consequence: None,
                values: Default::default(),
                items: Vec::new(),
                cause_values: Default::default(),
                more: Vec::new(),
            });
        }
        bench
    }
    fn run(&mut self, action: Action) {
        self.study.apply(action).unwrap();
    }
    /// What the team has entered: everything but the settings every study starts with.
    fn all(&self) -> Vec<Record> {
        self.study.load().unwrap().records.into_iter().filter(|r| r.kind != Kind::Setup).collect()
    }
    fn of(&self, kind: Kind) -> Vec<Record> {
        self.all().into_iter().filter(|r| r.kind == kind).collect()
    }
    fn texts(&self, kind: Kind) -> Vec<String> {
        self.of(kind).into_iter().map(|r| r.text).collect()
    }
    fn id(&self, text: &str) -> String {
        self.all().into_iter().find(|r| r.text == text).unwrap().id
    }
    fn scenario(&self, cause: &str) -> String {
        let cause_id = self.id(cause);
        self.of(Kind::Scenario).into_iter().find(|r| r.parent.as_deref() == Some(&cause_id)).unwrap().id
    }
    fn guard(&mut self, cause: &str, text: &str) {
        let scenario = self.scenario(cause);
        self.run(Action::AddItem { scenario, kind: Kind::Safeguard, text: text.into(), values: Default::default() });
    }
    /// The safeguards shown against one cause's first consequence.
    fn guards(&self, cause: &str) -> Vec<String> {
        let (all, scenario) = (self.all(), self.scenario(cause));
        all.iter()
            .filter(|r| r.parent.as_ref() == Some(&scenario))
            .map(|link| all.iter().find(|r| Some(&r.id) == link.item.as_ref()).unwrap().text.clone())
            .collect()
    }
    fn first_link(&self, cause: &str) -> String {
        let scenario = self.scenario(cause);
        self.of(Kind::Link).into_iter().find(|r| r.parent.as_ref() == Some(&scenario)).unwrap().id
    }
    /// Same content, whatever order the file returns it in.
    fn sorted(&self) -> Vec<Record> {
        let mut all = self.all();
        all.sort_by(|a, b| a.id.cmp(&b.id));
        all
    }
}

#[test]
fn a_new_cause_goes_below_the_current_one() {
    let mut b = Bench::new(&["A", "C"]);
    let (deviation, after) = (b.id("High level"), Some(b.id("A")));
    b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation,
        after,
        cause: "B".into(),
        consequence: None,
        values: Default::default(),
        items: Vec::new(),
        cause_values: Default::default(),
        more: Vec::new(),
    });
    assert_eq!(b.texts(Kind::Cause), ["A", "B", "C"]);
}

#[test]
fn moving_past_the_end_stops_at_the_end() {
    let mut b = Bench::new(&["A", "B", "C"]);
    let id = b.id("A");
    b.run(Action::Move { id, by: 99 });
    assert_eq!(b.texts(Kind::Cause), ["B", "C", "A"]);
}

#[test]
fn the_same_safeguard_is_stored_once() {
    let mut b = Bench::new(&["A", "B"]);
    b.guard("A", "High level trip");
    b.guard("B", "  high  LEVEL trip "); // case and spaces do not matter
    b.guard("B", "High level trip"); // adding it twice does nothing
    assert_eq!(b.of(Kind::Safeguard).len(), 1);
    assert_eq!(b.guards("B"), ["High level trip"]);
}

#[test]
fn a_safeguard_and_a_recommendation_may_share_wording() {
    let mut b = Bench::new(&["A"]);
    b.guard("A", "Add alarm");
    let scenario = b.scenario("A");
    b.run(Action::AddItem {
        scenario,
        kind: Kind::Recommendation,
        text: "Add alarm".into(),
        values: Default::default(),
    });
    assert_eq!((b.of(Kind::Safeguard).len(), b.of(Kind::Recommendation).len()), (1, 1));
}

#[test]
fn rewording_everywhere_or_only_here() {
    let mut b = Bench::new(&["A", "B"]);
    b.guard("A", "Alarm");
    b.guard("B", "Alarm");
    let link = b.first_link("A");
    b.run(Action::EditItem { link: link.clone(), text: "LAH-102 alarm".into(), everywhere: true });
    assert_eq!(b.guards("B"), ["LAH-102 alarm"]);
    b.run(Action::EditItem { link, text: "LAH-999 alarm".into(), everywhere: false });
    assert_eq!((b.guards("A"), b.guards("B")), (vec!["LAH-999 alarm".into()], vec!["LAH-102 alarm".into()]));
}

#[test]
fn changing_only_capitals_never_makes_a_second_entry() {
    let mut bench = Bench::new(&["one", "two"]);
    bench.guard("one", "lshh-103 trip");
    bench.guard("two", "lshh-103 trip");
    let link = bench.first_link("one");
    bench.run(Action::EditItem { link, text: "LSHH-103 trip".into(), everywhere: false });
    assert_eq!(bench.texts(Kind::Safeguard), ["LSHH-103 trip"]);
    assert_eq!(bench.guards("two"), ["LSHH-103 trip"]);
}

/// Each change in a step is found by its record, not by searching the whole list.
#[test]
fn deleting_a_node_with_forty_thousand_rows_is_quick() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("big.hazw");
    drop(Study::create(&path, "Big").unwrap());
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "DELETE FROM record_crc;
             INSERT INTO record (id, kind, parent, item, position, text, detail) VALUES ('n', 'node', NULL, NULL, 0, 'Node', '');
             INSERT INTO record (id, kind, parent, item, position, text, detail) VALUES ('d', 'deviation', 'n', NULL, 0, 'High', '');
             INSERT INTO record (id, kind, parent, item, position, text, detail) VALUES ('c0', 'cause', 'd', NULL, 0, 'Cause 0', '');
             WITH RECURSIVE i(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM i WHERE i < 39999)
             INSERT INTO record (id, kind, parent, item, position, text, detail) SELECT 's' || i, 'scenario', 'c0', NULL, i, '', 'Consequence ' || i FROM i;",
        )
        .unwrap();
    let mut study = Study::open(&path).unwrap();
    let start = std::time::Instant::now();
    study.apply(Action::Delete { id: "n".into() }).unwrap();
    let took = start.elapsed();
    assert!(study.load().unwrap().records.iter().all(|record| record.kind == Kind::Setup));
    #[cfg(debug_assertions)]
    let limit_secs = 10;
    #[cfg(not(debug_assertions))]
    let limit_secs = 4;
    assert!(took.as_secs() < limit_secs, "deleting took {took:?}");
}

#[test]
fn rewording_into_an_existing_safeguard_merges_them() {
    let mut b = Bench::new(&["A", "B"]);
    b.guard("A", "Alarm");
    b.guard("A", "Trip");
    b.guard("B", "Alarm");
    let link = b.first_link("B");
    b.run(Action::EditItem { link, text: "trip".into(), everywhere: true });
    assert_eq!(b.texts(Kind::Safeguard), ["Trip"]);
    assert_eq!((b.guards("A"), b.guards("B")), (vec!["Trip".to_string()], vec!["Trip".to_string()]));
}

#[test]
fn deleting_keeps_safeguards_that_others_still_use() {
    let mut b = Bench::new(&["A", "B"]);
    b.guard("A", "Shared");
    b.guard("B", "Shared");
    b.guard("A", "Only A");
    let id = b.id("A");
    b.run(Action::Delete { id });
    assert_eq!(b.texts(Kind::Safeguard), ["Shared"]);
    let id = b.id("Drum");
    b.run(Action::Delete { id });
    assert_eq!(b.all(), []);
}

#[test]
fn a_copied_scenario_shares_safeguards_but_not_ids() {
    let mut b = Bench::new(&["A", "B"]);
    b.guard("A", "Trip");
    let id = b.scenario("A");
    b.run(Action::CopyScenario { id });
    assert_eq!(b.texts(Kind::Cause), ["A", "B"]);
    assert_eq!(b.of(Kind::Scenario).len(), 3);
    assert_eq!((b.of(Kind::Link).len(), b.of(Kind::Safeguard).len()), (2, 1));
}

#[test]
fn an_edit_that_changes_nothing_leaves_no_undo_step() {
    let mut b = Bench::new(&["A"]);
    let id = b.id("A");
    b.run(Action::SetText { id, field: Field::Text, value: " A ".into() });
    assert_eq!(b.study.load().unwrap().undo.as_deref(), Some("add cause"));
}

#[test]
fn a_failed_action_changes_nothing() {
    let mut b = Bench::new(&["A"]);
    let before = b.sorted();
    let wrong =
        Action::AddItem { scenario: b.id("Drum"), kind: Kind::Safeguard, text: "x".into(), values: Default::default() };
    assert!(matches!(b.study.apply(wrong), Err(Error::WrongKind)));
    assert!(matches!(b.study.apply(Action::Delete { id: "gone".into() }), Err(Error::MissingRecord)));
    assert_eq!(b.sorted(), before);
}

#[test]
fn a_new_action_after_undo_clears_redo() {
    let mut b = Bench::new(&["A"]);
    assert_eq!(b.study.undo().unwrap().redo.as_deref(), Some("add cause"));
    let deviation = b.id("High level");
    b.run(Action::AddScenario {
        cause_id: None,
        scenario_id: None,
        deviation,
        after: None,
        cause: "B".into(),
        consequence: None,
        values: Default::default(),
        items: Vec::new(),
        cause_values: Default::default(),
        more: Vec::new(),
    });
    assert_eq!(b.study.redo().unwrap().changes, []);
    assert_eq!(b.texts(Kind::Cause), ["B"]);
}

/// The charter's test: 100 mixed actions undo and redo to an identical study,
/// with the file closed and reopened in between.
#[test]
fn one_hundred_mixed_actions_undo_and_redo_exactly() {
    let mut b = Bench::new(&["A", "B", "C"]);
    let start = b.sorted();
    let mut done = 0;
    let mut turn = 0;
    while done < 100 {
        turn += 1;
        let scenarios = b.of(Kind::Scenario);
        let links = b.of(Kind::Link);
        let id = scenarios[turn * 7 % scenarios.len()].id.clone();
        let link = links.get(turn * 5 % links.len().max(1)).map(|l| l.id.clone());
        let action = match (turn % 9, link) {
            (0, _) if scenarios.len() > 3 => Action::Delete { id },
            (1, _) => Action::Move { id, by: if turn % 2 == 0 { 1 } else { -1 } },
            (2, _) => Action::CopyScenario { id },
            (3, _) => Action::SetText { id, field: Field::Detail, value: format!("Effect {turn}") },
            (4, Some(link)) => Action::EditItem { link, text: format!("Guard {}", turn % 6), everywhere: true },
            (5, Some(link)) => Action::EditItem { link, text: format!("Guard {}", turn % 4), everywhere: false },
            (6, _) => Action::AddNode {
                name: format!("N{turn}"),
                intent: "".into(),
                deviations: vec!["x".into()],
                values: Default::default(),
            },
            (n, _) => Action::AddItem {
                scenario: id,
                kind: if n == 7 { Kind::Safeguard } else { Kind::Recommendation },
                text: format!("Guard {}", turn % 5),
                values: Default::default(),
            },
        };
        if !b.study.apply(action).unwrap().changes.is_empty() {
            done += 1;
        }
    }
    let end = b.sorted();
    for _ in 0..100 {
        b.study.undo().unwrap();
    }
    assert_eq!(b.sorted(), start);

    let path = b.study.path().to_owned();
    let Bench { study, _folder } = b;
    drop(study);
    let mut b = Bench { study: Study::open(&path).unwrap(), _folder };
    for _ in 0..100 {
        b.study.redo().unwrap();
    }
    assert_eq!(b.sorted(), end);
}
