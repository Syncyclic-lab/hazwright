//! Recommendations that belong to the whole study or to a node, with no cause behind them.
use hazwright_core::{Action, Error, Kind, Record, Study, Values};
use tempfile::TempDir;

struct Bench {
    study: Study,
    folder: TempDir,
}

fn values(pairs: &[(&str, &str)]) -> Values {
    pairs.iter().map(|(key, value)| ((*key).into(), (*value).into())).collect()
}

impl Bench {
    /// One node, one deviation, one cause called "Pump trips".
    fn new() -> Bench {
        let folder = tempfile::tempdir().unwrap();
        let study = Study::create(&folder.path().join("t.hazw"), "Test").unwrap();
        let mut bench = Bench { study, folder };
        bench.run(r#"{"do":"addNode","name":"Drum","intent":"","deviations":["No flow"]}"#);
        let deviation = bench.only(Kind::Deviation).id;
        bench.run(&format!(r#"{{"do":"addScenario","deviation":"{deviation}","cause":"Pump trips"}}"#));
        bench
    }
    /// As the screen sends it, so the names in the JSON are tested too.
    fn run(&mut self, json: &str) {
        self.study.apply(serde_json::from_str::<Action>(json).unwrap()).unwrap();
    }
    fn of(&self, kind: Kind) -> Vec<Record> {
        self.study.load().unwrap().records.into_iter().filter(|r| r.kind == kind).collect()
    }
    fn only(&self, kind: Kind) -> Record {
        let mut all = self.of(kind);
        assert_eq!(all.len(), 1, "{all:?}");
        all.remove(0)
    }
    fn link(&mut self, text: &str) {
        let scenario = self.only(Kind::Scenario).id;
        self.run(&format!(r#"{{"do":"addItem","scenario":"{scenario}","kind":"recommendation","text":"{text}"}}"#));
    }
    fn level(&self) -> Option<String> {
        self.only(Kind::Recommendation).values.get("rec.level").cloned()
    }
}

const ADD: &str =
    r#"{"do":"addRecommendation","text":"Review shift handover","values":{"rec.source":"Checklist: Human Factors"}}"#;

#[test]
fn a_study_level_recommendation_has_no_link_and_can_be_undone() {
    let mut bench = Bench::new();
    bench.run(ADD);
    let item = bench.only(Kind::Recommendation);
    assert_eq!(
        item.values,
        values(&[("rec.level", "study"), ("rec.source", "Checklist: Human Factors"), ("status", "Open")])
    );
    assert!(bench.of(Kind::Link).is_empty());
    bench.study.undo().unwrap();
    assert!(bench.of(Kind::Recommendation).is_empty());
    bench.study.redo().unwrap();
    assert_eq!(bench.only(Kind::Recommendation), item);
}

#[test]
fn it_outlives_a_link_with_the_same_words_and_the_cause_behind_it() {
    let mut bench = Bench::new();
    bench.run(ADD);
    bench.link("review shift handover");
    let link = bench.only(Kind::Link).id;
    bench.run(&format!(r#"{{"do":"delete","id":"{link}"}}"#));
    assert_eq!(bench.level().as_deref(), Some("study"));

    bench.link("Review shift handover");
    let node = bench.only(Kind::Node).id;
    bench.run(&format!(r#"{{"do":"delete","id":"{node}"}}"#));
    assert_eq!(bench.level().as_deref(), Some("study"));
}

#[test]
fn one_a_cause_already_has_is_put_on_the_study_and_keeps_its_owner() {
    let mut bench = Bench::new();
    bench.link("Review shift handover");
    let id = bench.only(Kind::Recommendation).id;
    bench.run(&format!(r#"{{"do":"setValues","id":"{id}","values":{{"owner":"Ops lead","status":"Closed"}}}}"#));
    bench.run(ADD);
    let item = bench.only(Kind::Recommendation);
    assert_eq!((item.id.as_str(), item.values["owner"].as_str()), (id.as_str(), "Ops lead"));
    assert_eq!((item.values["status"].as_str(), item.values["rec.level"].as_str()), ("Closed", "study"));
}

#[test]
fn it_can_be_reworded_and_deleted_by_its_own_id() {
    let mut bench = Bench::new();
    bench.run(ADD);
    let id = bench.only(Kind::Recommendation).id;
    bench.run(&format!(r#"{{"do":"editItem","link":"{id}","text":"Audit shift handover","everywhere":false}}"#));
    assert_eq!(bench.only(Kind::Recommendation).text, "Audit shift handover");
    assert_eq!(bench.only(Kind::Recommendation).id, id);

    bench.link("Audit shift handover");
    let while_linked = bench.study.apply(Action::Delete { id: id.clone() });
    assert!(matches!(while_linked, Err(Error::WrongKind)));
    let link = bench.only(Kind::Link).id;
    bench.run(&format!(r#"{{"do":"delete","id":"{link}"}}"#));
    bench.run(&format!(r#"{{"do":"delete","id":"{id}"}}"#));
    assert!(bench.of(Kind::Recommendation).is_empty());
}

#[test]
fn rewording_it_on_one_cause_leaves_the_study_level_one_alone() {
    let mut bench = Bench::new();
    bench.run(ADD);
    bench.link("Review shift handover");
    let link = bench.only(Kind::Link).id;
    bench.run(&format!(r#"{{"do":"editItem","link":"{link}","text":"Review pump handover","everywhere":false}}"#));
    let mut all = bench.of(Kind::Recommendation);
    all.sort_by(|a, b| a.text.cmp(&b.text));
    let levels: Vec<_> = all.iter().map(|r| (r.text.as_str(), r.values.contains_key("rec.level"))).collect();
    assert_eq!(levels, [("Review pump handover", false), ("Review shift handover", true)]);
}

#[test]
fn a_node_level_one_keeps_its_node_and_a_given_id() {
    let mut bench = Bench::new();
    let node = bench.only(Kind::Node).id;
    let id = "6f6b1f8e-3b0c-4d6a-9a55-0d8f2f1c7a11";
    bench.run(&format!(
        r#"{{"do":"addRecommendation","text":"Label the drum","id":"{id}","values":{{"rec.level":"node","rec.node":"{node}"}}}}"#
    ));
    let item = bench.only(Kind::Recommendation);
    assert_eq!((item.id.as_str(), item.values["rec.node"].as_str()), (id, node.as_str()));
    assert_eq!(item.values["rec.level"], "node");
}

#[test]
fn a_pasted_cause_does_not_put_its_recommendation_on_the_study() {
    let mut bench = Bench::new();
    let deviation = bench.only(Kind::Deviation).id;
    bench.run(&format!(
        r#"{{"do":"addScenario","deviation":"{deviation}","cause":"Valve shut","items":[{{"kind":"recommendation","text":"Lock it open","values":{{"rec.level":"study","owner":"Ops"}}}}]}}"#
    ));
    let item = bench.only(Kind::Recommendation);
    assert_eq!(item.values, values(&[("owner", "Ops"), ("status", "Open")]));
}

#[test]
fn it_is_in_an_exported_copy_and_after_reopening() {
    let mut bench = Bench::new();
    bench.run(ADD);
    let item = bench.only(Kind::Recommendation);
    let copy = bench.folder.path().join("copy.hazw");
    bench.study.save_copy(&copy).unwrap();
    let opened = Study::open(&copy).unwrap().load().unwrap();
    assert!(opened.records.contains(&item));
}
