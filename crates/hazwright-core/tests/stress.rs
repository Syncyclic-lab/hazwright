//! Stress tests. They are slow, so `cargo test` skips them. Run them with:
//! `cargo test --release -p hazwright-core --test stress -- --ignored --nocapture --test-threads=1`
//!
//! Lines starting with `RESULT` are measurements or observations. A test only fails
//! when the study is left in a state that should be impossible.
use std::collections::{BTreeMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use hazwright_core::{Action, Field, Kind, Patch, Record, Study};

// ---------------------------------------------------------------- helpers

/// A small repeatable random number generator (xorshift), so a failure can be replayed.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

type State = BTreeMap<String, Record>;

fn state(study: &Study) -> State {
    study.load().unwrap().records.into_iter().map(|r| (r.id.clone(), r)).collect()
}

fn apply_patch(state: &mut State, patch: &Patch) {
    for change in &patch.changes {
        match &change.after {
            Some(record) => state.insert(change.id.clone(), record.clone()),
            None => state.remove(&change.id),
        };
    }
}

/// The rules every study must obey. Returns each one that is broken.
fn broken_rules(state: &State) -> Vec<String> {
    let mut broken = Vec::new();
    let mut linked = HashSet::new();
    let mut seen_links = HashSet::new();
    let mut positions = HashSet::new();
    let mut scenarios_under_cause = HashSet::new();
    for r in state.values() {
        let parent = r.parent.as_ref().and_then(|p| state.get(p)).map(|p| p.kind);
        let fits = match r.kind {
            Kind::Node | Kind::Safeguard | Kind::Recommendation => r.parent.is_none(),
            Kind::Deviation => parent == Some(Kind::Node),
            Kind::Cause => parent == Some(Kind::Deviation),
            Kind::Scenario => parent == Some(Kind::Cause),
            Kind::Link => parent == Some(Kind::Scenario),
            Kind::Setup => r.parent.is_none(),
            Kind::Lopa => r.parent.is_none(),
            Kind::Layer | Kind::Modifier => parent == Some(Kind::Lopa),
        };
        if !fits {
            broken.push(format!("{} {} has a missing or wrong parent", r.kind.as_str(), r.id));
        }
        if r.kind == Kind::Scenario
            && let Some(cause_id) = &r.parent
        {
            scenarios_under_cause.insert(cause_id.clone());
        }
        if r.kind == Kind::Link {
            match r.item.as_ref().and_then(|i| state.get(i)) {
                Some(item) if item.kind.is_item() => {
                    linked.insert(item.id.clone());
                }
                _ => broken.push(format!("link {} points at nothing", r.id)),
            }
            if !seen_links.insert((r.parent.clone(), r.item.clone())) {
                broken.push(format!("cause lists the same item twice: link {}", r.id));
            }
        }
        if !r.kind.is_item()
            && r.kind != Kind::Setup
            && !positions.insert((r.kind.as_str(), r.parent.clone(), r.position))
        {
            broken.push(format!("two {}s share a place in the order: {}", r.kind.as_str(), r.id));
        }
    }
    for r in state.values().filter(|r| r.kind == Kind::Cause) {
        if !scenarios_under_cause.contains(&r.id) {
            broken.push(format!("cause {} has no scenarios", r.id));
        }
    }
    for r in state.values().filter(|r| r.kind.is_item()) {
        if !linked.contains(&r.id) {
            broken.push(format!("unused item left behind: {}", r.text));
        }
    }
    broken
}

/// Items of one kind that the screen would treat as the same wording.
fn duplicate_wordings(state: &State) -> usize {
    let mut seen = HashSet::new();
    state.values().filter(|r| r.kind.is_item() && !seen.insert((r.kind.as_str(), r.text.to_lowercase()))).count()
}

/// Writes a study of the given size straight into the file.
/// Each node has 10 deviations, each deviation `causes` causes, and each cause one safeguard.
fn build(path: &Path, rows: usize, causes: usize, nodes: Option<usize>) {
    drop(Study::create(path, "Large").unwrap());
    let deviations = rows.div_ceil(causes);
    let nodes = nodes.unwrap_or(deviations.div_ceil(10));
    let per_node = deviations.div_ceil(nodes);
    let shared = (rows * 3 / 10).max(1);
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(&format!(
        "DELETE FROM record_crc;
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < {max})
         INSERT INTO record (id, kind, parent, item, position, text, detail)
         SELECT 'n' || i, 'node', NULL, NULL, i, 'Node ' || i, 'Design intent ' || i FROM n WHERE i < {nodes}
         UNION ALL SELECT 'd' || i, 'deviation', 'n' || (i / {per_node}), NULL, i % {per_node}, 'Deviation ' || i, '' FROM n WHERE i < {deviations}
         UNION ALL SELECT 'c' || i, 'cause', 'd' || (i / {causes}), NULL, i % {causes}, 'Cause ' || i || ' level transmitter reads low so the valve stays closed', '' FROM n WHERE i < {rows}
         UNION ALL SELECT 's' || i, 'scenario', 'c' || i, NULL, 0, '', 'Drum overfills and liquid carries over ' || i FROM n WHERE i < {rows}
         UNION ALL SELECT 'g' || i, 'safeguard', NULL, NULL, 0, 'LSHH-' || i || ' trip closes inlet valve', '' FROM n WHERE i < {shared}
         UNION ALL SELECT 'l' || i, 'link', 's' || i, 'g' || (i % {shared}), 0, '', '' FROM n WHERE i < {rows};",
        max = rows.max(deviations).max(nodes).max(shared),
    ))
    .unwrap();
}

fn time<T>(work: impl FnOnce() -> T) -> (T, Duration) {
    let start = Instant::now();
    let value = work();
    (value, start.elapsed())
}

fn ms(d: Duration) -> String {
    format!("{:.1} ms", d.as_secs_f64() * 1000.0)
}

fn size_of(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |m| m.len())
}

// ---------------------------------------------------------------- very large studies

fn timings(rows: usize, causes: usize, nodes: Option<usize>, label: &str) {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("large.hazw");
    build(&path, rows, causes, nodes);
    let (study, opened_in) = time(|| Study::open(&path).unwrap());
    let mut study = study;
    let (loaded, load_in) = time(|| study.load().unwrap());
    let (json, json_in) = time(|| serde_json::to_string(&loaded).unwrap());
    println!(
        "RESULT [{label}] records {}, file {} KB, open {}, load {}, to screen as {} KB in {}",
        loaded.records.len(),
        size_of(&path) / 1024,
        ms(opened_in),
        ms(load_in),
        json.len() / 1024,
        ms(json_in)
    );

    let mut run = |name: &str, action: Action| {
        let (patch, took) = time(|| study.apply(action).unwrap());
        println!("RESULT [{label}] {name}: {} ({} records changed)", ms(took), patch.changes.len());
    };
    let text = || "A new wording".to_string();
    run("edit a cause", Action::SetText { id: "s0".into(), field: Field::Text, value: text() });
    run(
        "add a cause at the end",
        Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation: "d0".into(),
            after: None,
            cause: text(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        },
    );
    run(
        "add a cause below the first",
        Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation: "d0".into(),
            after: Some("s0".into()),
            cause: text(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        },
    );
    run(
        "add a new safeguard",
        Action::AddItem { scenario: "s1".into(), kind: Kind::Safeguard, text: text(), values: Default::default() },
    );
    run(
        "reuse a safeguard",
        Action::AddItem {
            scenario: "s2".into(),
            kind: Kind::Safeguard,
            text: "LSHH-5 trip closes inlet valve".into(),
            values: Default::default(),
        },
    );
    run(
        "reword a shared safeguard everywhere",
        Action::EditItem { link: "l3".into(), text: "Reworded".into(), everywhere: true },
    );
    run("delete one cause", Action::Delete { id: "s4".into() });
    run("delete the first node", Action::Delete { id: "n0".into() });
    let (patch, took) = time(|| study.undo().unwrap());
    println!("RESULT [{label}] undo deleting that node: {} ({} records changed)", ms(took), patch.changes.len());
    let (_, took) = time(|| study.redo().unwrap());
    println!("RESULT [{label}] redo deleting that node: {}", ms(took));
    study.undo().unwrap();
    let copy = folder.path().join("copy.hazw");
    let (_, took) = time(|| study.save_copy(&copy).unwrap());
    println!("RESULT [{label}] save a copy: {} ({} KB)", ms(took), size_of(&copy) / 1024);
    assert!(broken_rules(&state(&study)).iter().all(|b| b.starts_with("two ")), "rules broken");
    let (_, took) = time(|| drop(study));
    println!("RESULT [{label}] close: {}", ms(took));
}

#[test]
#[ignore]
fn large_2k() {
    timings(2_000, 5, None, "2,000 causes");
}

#[test]
#[ignore]
fn large_10k() {
    timings(10_000, 10, None, "10,000 causes");
}

#[test]
#[ignore]
fn large_50k() {
    timings(50_000, 10, None, "50,000 causes");
}

#[test]
#[ignore]
fn one_huge_node_10k() {
    timings(10_000, 10, Some(1), "10,000 causes in one node");
}

#[test]
#[ignore]
fn one_huge_deviation_5k() {
    timings(5_000, 5_000, Some(1), "5,000 causes in one deviation");
}

// ---------------------------------------------------------------- a long meeting

#[test]
#[ignore]
fn a_long_meeting_of_5000_entries() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("meeting.hazw");
    let mut study = Study::create(&path, "Meeting").unwrap();
    study
        .apply(Action::AddNode {
            name: "N".into(),
            intent: "".into(),
            deviations: vec!["D".into()],
            values: Default::default(),
        })
        .unwrap();
    let deviation = state(&study).values().find(|r| r.kind == Kind::Deviation).unwrap().id.clone();
    let mut times = Vec::new();
    let mut scenario = String::new();
    for i in 0..5_000 {
        let action = match i % 4 {
            0 => Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation: deviation.clone(),
                after: None,
                cause: format!("Cause {i} pump stops on low suction"),
                consequence: None,
                values: Default::default(),
                items: Vec::new(),
                cause_values: Default::default(),
                more: Vec::new(),
            },
            1 => Action::SetText { id: scenario.clone(), field: Field::Detail, value: format!("Consequence {i}") },
            _ => Action::AddItem {
                scenario: scenario.clone(),
                kind: Kind::Safeguard,
                text: format!("Safeguard {}", i % 300),
                values: Default::default(),
            },
        };
        let (patch, took) = time(|| study.apply(action).unwrap());
        if i % 4 == 0 {
            scenario = patch.changes[0].id.clone();
        }
        times.push(took);
    }
    let first: Duration = times[..500].iter().sum::<Duration>() / 500;
    let last: Duration = times[times.len() - 500..].iter().sum::<Duration>() / 500;
    times.sort();
    println!(
        "RESULT 5,000 saves: median {}, 99th percentile {}, slowest {}, average first 500 {}, last 500 {}",
        ms(times[2500]),
        ms(times[4950]),
        ms(times[4999]),
        ms(first),
        ms(last)
    );
    let wal = path.with_file_name("meeting.hazw-wal");
    println!("RESULT while open: study {} KB, -wal side file {} KB", size_of(&path) / 1024, size_of(&wal) / 1024);
    let finished = state(&study);
    let (undone, took) = time(|| {
        let mut n = 0;
        while !study.undo().unwrap().changes.is_empty() {
            n += 1;
        }
        n
    });
    println!("RESULT undid all {undone} steps in {}; records left: {}", ms(took), state(&study).len());
    while !study.redo().unwrap().changes.is_empty() {}
    assert_eq!(state(&study), finished, "redoing everything must give back the same study");
    drop(study);
    println!("RESULT after closing: study {} KB", size_of(&path) / 1024);
}

/// What the tidy-up after each save costs. The next save has to wait for it.
#[test]
#[ignore]
fn what_tidying_after_each_save_costs() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("large.hazw");
    build(&path, 10_000, 10, None);
    let mut study = Study::open(&path).unwrap();
    let (mut saves, mut tidies, mut copies, mut copy_tidies) = (vec![], vec![], vec![], vec![]);
    for i in 0..200 {
        let action = Action::AddItem {
            scenario: format!("s{i}"),
            kind: Kind::Safeguard,
            text: format!("New {i}"),
            values: Default::default(),
        };
        saves.push(time(|| study.apply(action).unwrap()).1);
        tidies.push(time(|| study.tidy().unwrap()).1);
        copies.push(time(|| study.save_draft(Some("half typed words")).unwrap()).1);
        copy_tidies.push(time(|| study.tidy().unwrap()).1);
    }
    for (name, mut times) in
        [("a save", saves), ("its tidy-up", tidies), ("a safety copy", copies), ("its tidy-up after", copy_tidies)]
    {
        times.sort();
        println!(
            "RESULT {name} in a 10,000 cause study: median {}, 95th percentile {}, slowest {}",
            ms(times[100]),
            ms(times[190]),
            ms(times[199])
        );
    }
}

// ---------------------------------------------------------------- random actions

fn pick(state: &State, rng: &mut Rng, kind: Kind) -> String {
    let ids: Vec<&String> = state.values().filter(|r| r.kind == kind).map(|r| &r.id).collect();
    if ids.is_empty() || rng.below(40) == 0 {
        // Sometimes ask for something that is not there, or is the wrong kind.
        return state.keys().next().cloned().unwrap_or_else(|| "nothing".into());
    }
    ids[rng.below(ids.len())].clone()
}

fn random_action(state: &State, rng: &mut Rng) -> Action {
    const WORDS: [&str; 10] = [
        "LAH-102 alarm",
        "lah-102  ALARM",
        "Operator round",
        "Relief valve PSV-1",
        "",
        "   ",
        "Öl ß İ",
        "trip",
        "Trip",
        "a\tb\nc",
    ];
    let text = WORDS[rng.below(WORDS.len())].to_string();
    let kind = if rng.below(3) == 0 { Kind::Recommendation } else { Kind::Safeguard };
    match rng.below(14) {
        0 => Action::AddNode {
            name: text,
            intent: "".into(),
            deviations: vec!["a".into(), "b".into()],
            values: Default::default(),
        },
        1 => Action::AddDeviation { node: pick(state, rng, Kind::Node), name: text },
        2 | 3 => {
            let after = (rng.below(2) == 0).then(|| pick(state, rng, Kind::Scenario));
            Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation: pick(state, rng, Kind::Deviation),
                after,
                cause: text,
                consequence: None,
                values: Default::default(),
                items: Vec::new(),
                cause_values: Default::default(),
                more: Vec::new(),
            }
        }
        4 => Action::CopyScenario { id: pick(state, rng, Kind::Scenario) },
        5 => Action::SetText { id: pick(state, rng, Kind::Scenario), field: Field::Detail, value: text },
        6..=8 => Action::AddItem { scenario: pick(state, rng, Kind::Scenario), kind, text, values: Default::default() },
        9 | 10 => Action::EditItem { link: pick(state, rng, Kind::Link), text, everywhere: rng.below(2) == 0 },
        11 => {
            let kind = [Kind::Node, Kind::Deviation, Kind::Scenario, Kind::Scenario, Kind::Link][rng.below(5)];
            Action::Delete { id: pick(state, rng, kind) }
        }
        _ => {
            let kind = [Kind::Node, Kind::Deviation, Kind::Scenario, Kind::Link][rng.below(4)];
            Action::Move { id: pick(state, rng, kind), by: if rng.below(2) == 0 { -1 } else { 1 } }
        }
    }
}

#[test]
#[ignore]
fn random_actions_never_break_the_study() {
    let folder = tempfile::tempdir().unwrap();
    let mut found: BTreeMap<String, usize> = BTreeMap::new();
    let (mut done, mut refused, mut worst_duplicates) = (0, 0, 0);
    for seed in 1..=200u64 {
        let path = folder.path().join(format!("{seed}.hazw"));
        let mut study = Study::create(&path, "Random").unwrap();
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut screen = state(&study); // what the screen would hold: loaded once, then patched
        for _ in 0..300 {
            let result = match rng.below(10) {
                0 => study.undo(),
                1 => study.redo(),
                _ => study.apply(random_action(&screen, &mut rng)),
            };
            match result {
                Ok(patch) => {
                    apply_patch(&mut screen, &patch);
                    done += 1;
                }
                Err(_) => refused += 1,
            }
            for rule in broken_rules(&screen) {
                let kind = rule
                    .split(':')
                    .next()
                    .unwrap()
                    .split_whitespace()
                    .filter(|w| w.len() != 36)
                    .collect::<Vec<_>>()
                    .join(" ");
                *found.entry(kind).or_default() += 1;
            }
            worst_duplicates = worst_duplicates.max(duplicate_wordings(&screen));
        }
        assert_eq!(screen, state(&study), "seed {seed}: the screen and the file disagree");
        while !study.undo().unwrap().changes.is_empty() {}
        assert!(
            state(&study).values().all(|r| r.kind == Kind::Setup),
            "seed {seed}: undoing everything must empty the study"
        );
        while !study.redo().unwrap().changes.is_empty() {}
    }
    println!("RESULT random actions: {done} done, {refused} refused with a message");
    println!("RESULT random actions: rules broken {found:?}");
    println!("RESULT random actions: most duplicate wordings in one library {worst_duplicates}");
    assert!(found.is_empty(), "rules broken: {found:?}");
}

/// The shortest way to two library entries with the same wording.
#[test]
#[ignore]
fn changing_capitals_in_one_place_only() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("case.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    study
        .apply(Action::AddNode {
            name: "N".into(),
            intent: "".into(),
            deviations: vec!["D".into()],
            values: Default::default(),
        })
        .unwrap();
    let deviation = state(&study).values().find(|r| r.kind == Kind::Deviation).unwrap().id.clone();
    for cause in ["one", "two"] {
        let patch = study
            .apply(Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation: deviation.clone(),
                after: None,
                cause: cause.into(),
                consequence: None,
                values: Default::default(),
                items: Vec::new(),
                cause_values: Default::default(),
                more: Vec::new(),
            })
            .unwrap();
        study
            .apply(Action::AddItem {
                scenario: patch.changes[0].id.clone(),
                kind: Kind::Safeguard,
                text: "lshh-103 trip".into(),
                values: Default::default(),
            })
            .unwrap();
    }
    let link = state(&study).values().find(|r| r.kind == Kind::Link).unwrap().id.clone();
    study.apply(Action::EditItem { link, text: "LSHH-103 trip".into(), everywhere: false }).unwrap();
    let items: Vec<String> = state(&study).values().filter(|r| r.kind.is_item()).map(|r| r.text.clone()).collect();
    println!("RESULT after changing capitals in one cause only, the library holds {items:?}");
}

// ---------------------------------------------------------------- interrupted saves

/// Runs as a separate program so that it can be killed in the middle of its work.
#[test]
#[ignore]
fn stress_child() {
    let Ok(path) = std::env::var("HAZWRIGHT_STRESS_FILE") else { return };
    let seed: u64 = std::env::var("HAZWRIGHT_STRESS_SEED").unwrap().parse().unwrap();
    let mut study = Study::open(Path::new(&path)).unwrap();
    let mut screen = state(&study);
    let mut rng = Rng(seed | 1);
    let mut out = std::io::stdout();
    loop {
        let result = match rng.below(8) {
            0 => study.undo(),
            _ => study.apply(random_action(&screen, &mut rng)),
        };
        if let Ok(patch) = result {
            apply_patch(&mut screen, &patch);
            writeln!(out, "\nsaved").unwrap();
            study.tidy().unwrap(); // the program does this after every save
        }
    }
}

/// Starts the child, lets it save `saves` times, then kills it without warning.
fn crash(path: &Path, seed: u64, saves: usize, pause: Duration) {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["stress_child", "--exact", "--nocapture", "--ignored"])
        .env("HAZWRIGHT_STRESS_FILE", path)
        .env("HAZWRIGHT_STRESS_SEED", seed.to_string())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok);
    lines.by_ref().filter(|line| line == "saved").nth(saves).expect("the child stopped early");
    std::thread::sleep(pause);
    child.kill().unwrap();
    child.wait().unwrap();
}

fn integrity(path: &Path) -> String {
    let db = rusqlite::Connection::open(path).unwrap();
    db.query_row("PRAGMA integrity_check", [], |row| row.get(0)).unwrap()
}

#[test]
#[ignore]
fn killed_300_times_during_every_kind_of_change() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("crash.hazw");
    drop(Study::create(&path, "Crash").unwrap());
    let mut rng = Rng(77);
    for round in 0..300 {
        crash(&path, round + 1, 3 + rng.below(40), Duration::from_micros(rng.below(8000) as u64));
        let study = Study::open(&path).unwrap_or_else(|e| panic!("round {round}: could not reopen: {e}"));
        let broken = broken_rules(&state(&study));
        assert!(broken.is_empty(), "round {round}: {broken:?}");
        drop(study);
        assert_eq!(integrity(&path), "ok", "round {round}");
    }
    println!("RESULT killed 300 times: every reopen worked, rules held, database check passed");
}

/// Runs as a separate program. Saves at the pace of someone typing: a safety copy
/// every quarter of a second, each tidied away as the program does it.
#[test]
#[ignore]
fn typing_child() {
    let Ok(path) = std::env::var("HAZWRIGHT_TYPING_FILE") else { return };
    let study = Study::open(Path::new(&path)).unwrap();
    for number in 0..u64::MAX {
        study.save_draft(Some(&format!("typing {number}"))).unwrap();
        study.tidy().unwrap();
        println!("\nsaved");
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// The program crashes while someone types, then they put a backup back under the
/// same name. Only a crash in the split second of a save can still harm the backup.
/// This counts how often that happens.
#[test]
#[ignore]
fn a_backup_restored_after_200_crashes() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plant.hazw");
    let backup = folder.path().join("backup.hazw");
    build(&backup, 2_000, 5, None);
    drop(Study::open(&backup).unwrap());
    let expected = state(&Study::open(&backup).unwrap());
    let mut rng = Rng(404);
    let (mut left_full, mut harmed) = (0, 0);
    for _ in 0..200 {
        std::fs::copy(&backup, &path).unwrap();
        let wal = path.with_file_name("plant.hazw-wal");
        let _ = std::fs::remove_file(&wal);
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["typing_child", "--exact", "--nocapture", "--ignored"])
            .env("HAZWRIGHT_TYPING_FILE", &path)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok);
        lines.find(|line| line == "saved").expect("the child stopped early");
        std::thread::sleep(Duration::from_millis(rng.below(1000) as u64));
        child.kill().unwrap();
        child.wait().unwrap();
        if size_of(&wal) > 0 {
            left_full += 1;
        }
        std::fs::copy(&backup, &path).unwrap();
        let intact = Study::open(&path)
            .and_then(|study| study.load())
            .is_ok_and(|opened| opened.records.into_iter().map(|r| (r.id.clone(), r)).collect::<State>() == expected);
        if !intact {
            harmed += 1;
        }
    }
    println!(
        "RESULT 200 crashes while typing: side file left full {left_full} times, restored backup harmed {harmed} times"
    );
}

// ---------------------------------------------------------------- damaged and awkward files

#[test]
#[ignore]
fn damaged_files_are_refused_and_never_crash_the_program() {
    let folder = tempfile::tempdir().unwrap();
    let good = folder.path().join("good.hazw");
    build(&good, 300, 5, None);
    drop(Study::open(&good).unwrap());
    let bytes = std::fs::read(&good).unwrap();
    let expected =
        Study::open(&good).unwrap().load().unwrap().records.into_iter().map(|r| (r.id.clone(), r)).collect::<State>();
    let mut rng = Rng(2026);
    let mut outcomes: BTreeMap<String, usize> = BTreeMap::new();
    for trial in 0..1_000 {
        let mut damaged = bytes.clone();
        let how = match trial % 3 {
            0 => {
                damaged.truncate(rng.below(bytes.len()));
                "cut short"
            }
            1 => {
                for _ in 0..1 + rng.below(8) {
                    let at = rng.below(damaged.len());
                    damaged[at] ^= 1 << rng.below(8);
                }
                "a few bits flipped"
            }
            _ => {
                let at = rng.below(damaged.len());
                let end = (at + 512 + rng.below(4096)).min(damaged.len());
                damaged[at..end].fill(0);
                "a block zeroed"
            }
        };
        let path = folder.path().join(format!("d{trial}.hazw"));
        std::fs::write(&path, &damaged).unwrap();
        let result = std::panic::catch_unwind(|| {
            let mut study = Study::open(&path).map_err(|e| format!("refused: {e}"))?;
            let opened = study.load().map_err(|e| format!("opened, then failed to load: {e}"))?;
            let records: State = opened.records.into_iter().map(|r| (r.id.clone(), r)).collect();
            let saved = study.apply(Action::AddNode {
                name: "x".into(),
                intent: "".into(),
                deviations: vec![],
                values: Default::default(),
            });
            Ok::<_, String>(match (records == expected, saved) {
                (true, Ok(_)) => "opened complete".to_string(),
                (false, Ok(_)) => "OPENED WITH WRONG OR MISSING DATA, no warning".to_string(),
                (same, Err(e)) => {
                    format!("opened ({}), saving failed: {e}", if same { "complete" } else { "wrong data" })
                }
            })
        });
        let outcome = match result {
            Ok(Ok(text)) | Ok(Err(text)) => text,
            Err(_) => "PANIC".to_string(),
        };
        *outcomes.entry(format!("{how}: {outcome}")).or_default() += 1;
        let _ = std::fs::remove_file(&path);
    }
    for (outcome, count) in outcomes {
        println!("RESULT damaged file, {outcome}: {count}");
    }
}

#[test]
#[ignore]
fn a_read_only_study() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("locked.hazw");
    drop(Study::create(&path, "x").unwrap());
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions).unwrap();
    match Study::open(&path) {
        Ok(_) => println!("RESULT read-only study opened (running as an administrator ignores the setting)"),
        Err(error) => println!("RESULT opening a read-only study says: {error}"),
    }
}

/// Run under a file size limit to imitate a full disk. See `tests/STRESS.md`.
#[test]
#[ignore]
fn saving_when_the_disk_is_full() {
    if std::env::var("HAZWRIGHT_DISK_LIMIT").is_err() {
        return;
    }
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("full.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    study
        .apply(Action::AddNode {
            name: "N".into(),
            intent: "".into(),
            deviations: vec!["D".into()],
            values: Default::default(),
        })
        .unwrap();
    let deviation = state(&study).values().find(|r| r.kind == Kind::Deviation).unwrap().id.clone();
    let mut saved = 0;
    let error = loop {
        let cause = format!("{saved} {}", "long wording ".repeat(200));
        match study.apply(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation: deviation.clone(),
            after: None,
            cause,
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        }) {
            Ok(_) => saved += 1,
            Err(error) => break error,
        }
    };
    println!("RESULT full disk after {saved} saves, the message is: {error}");
    drop(study);
    let study = Study::open(&path).unwrap();
    let causes = state(&study).values().filter(|r| r.kind == Kind::Scenario).count();
    println!("RESULT after the full disk the study reopens with {causes} of {saved} causes");
    assert_eq!(causes, saved);
}

/// What a copy sent to a customer still contains.
#[test]
#[ignore]
fn what_a_saved_copy_carries() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("a.hazw");
    let mut study = Study::create(&path, "x").unwrap();
    study
        .apply(Action::AddNode {
            name: "SECRET first draft".into(),
            intent: "".into(),
            deviations: vec![],
            values: Default::default(),
        })
        .unwrap();
    let node = state(&study).values().next().unwrap().id.clone();
    study.apply(Action::Delete { id: node }).unwrap();
    let copy = folder.path().join("b.hazw");
    study.save_copy(&copy).unwrap();
    let found = String::from_utf8_lossy(&std::fs::read(&copy).unwrap()).contains("SECRET first draft");
    println!("RESULT deleted wording is still inside a saved copy: {found}");
}
