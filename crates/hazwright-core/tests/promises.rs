//! The charter's two hard promises: nothing saved is lost, and large studies stay quick.
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use hazwright_core::{Action, Kind, Study};

/// Both promises lean hard on the disk, and tests normally run side by side. Run that
/// way, the kill test's saves slow the timed ones and the speed test fails for no fault
/// of the program. Each holds this while it works, so they take turns.
static DISK: Mutex<()> = Mutex::new(());

fn disk_to_myself() -> MutexGuard<'static, ()> {
    DISK.lock().unwrap_or_else(PoisonError::into_inner) // one test failing must not fail the other
}

fn new_study(path: &Path) -> (Study, String) {
    let mut study = Study::create(path, "Test").unwrap();
    study.apply(Action::AddNode { name: "Drum".into(), intent: "".into(), deviations: vec!["High".into()] }).unwrap();
    let deviation = study.load().unwrap().records.into_iter().find(|r| r.kind == Kind::Deviation).unwrap().id;
    (study, deviation)
}

fn node_of(study: &Study) -> String {
    study.load().unwrap().records.into_iter().find(|r| r.kind == Kind::Node).unwrap().id
}

/// Not a test by itself. `killing_the_program_loses_nothing_saved` runs it as a
/// separate program, so that it can be killed in the middle of its work.
#[test]
fn crash_child() {
    let Ok(path) = std::env::var("HAZWRIGHT_CRASH_FILE") else { return };
    let mut study = Study::open(Path::new(&path)).unwrap();
    let records = study.load().unwrap().records;
    let deviation = records.iter().find(|r| r.kind == Kind::Deviation).unwrap().id.clone();
    let start = records.iter().filter(|r| r.kind == Kind::Scenario).count();
    for number in start..1_000_000 {
        study
            .apply(Action::AddScenario { deviation: deviation.clone(), after: None, cause: format!("cause {number}") })
            .unwrap();
        println!("\nsaved {number}");
        study.tidy().unwrap();
    }
}

#[test]
fn killing_the_program_loses_nothing_saved() {
    let _turn = disk_to_myself();
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("crash.hazw");
    drop(new_study(&path));
    for round in 0..20 {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["crash_child", "--exact", "--nocapture"])
            .env("HAZWRIGHT_CRASH_FILE", &path)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok);
        let last: usize = lines
            .by_ref()
            .filter_map(|line| line.strip_prefix("saved ")?.parse().ok())
            .nth(3 + round % 5)
            .expect("the child stopped early");
        std::thread::sleep(Duration::from_micros(300 * round as u64)); // stop at a different moment each time
        child.kill().unwrap();
        child.wait().unwrap();

        let records = Study::open(&path).unwrap().load().unwrap().records;
        let causes: Vec<_> = records.iter().filter(|r| r.kind == Kind::Scenario).collect();
        assert!(causes.len() > last, "round {round}: {} causes, but {last} was saved", causes.len());
        assert!(causes.iter().enumerate().all(|(n, r)| r.text == format!("cause {n}")));
    }
}

/// Not a test by itself either. It saves as the program does, then sits idle until killed.
#[test]
fn saved_then_idle_child() {
    let Ok(path) = std::env::var("HAZWRIGHT_IDLE_FILE") else { return };
    let mut study = Study::open(Path::new(&path)).unwrap();
    let records = study.load().unwrap().records;
    let deviation = records.iter().find(|r| r.kind == Kind::Deviation).unwrap().id.clone();
    for number in 0..200 {
        let action =
            Action::AddScenario { deviation: deviation.clone(), after: None, cause: format!("cause {number}") };
        study.apply(action).unwrap();
        study.tidy().unwrap(); // the program does this after every save
    }
    println!("\nidle");
    std::thread::sleep(Duration::from_secs(60));
}

/// A crash leaves files beside the study. They must never be mixed into a backup
/// that someone then puts back under the same name.
#[test]
fn a_backup_put_back_after_a_crash_is_what_opens() {
    let _turn = disk_to_myself();
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plant.hazw");
    let backup = folder.path().join("backup.hazw");
    drop(new_study(&path));
    std::fs::copy(&path, &backup).unwrap();
    let before = Study::open(&backup).unwrap().load().unwrap().records;

    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["saved_then_idle_child", "--exact", "--nocapture"])
        .env("HAZWRIGHT_IDLE_FILE", &path)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok);
    lines.find(|line| line == "idle").expect("the child stopped early");
    child.kill().unwrap();
    child.wait().unwrap();

    // The crashed study is complete on its own, so sending just that file loses nothing.
    let alone = folder.path().join("alone.hazw");
    std::fs::copy(&path, &alone).unwrap();
    assert_eq!(Study::open(&alone).unwrap().load().unwrap().records.len(), before.len() + 200);

    std::fs::copy(&backup, &path).unwrap();
    let restored = Study::open(&path).unwrap().load().unwrap().records;
    assert_eq!(restored, before);
}

#[test]
fn an_edit_in_a_ten_thousand_row_study_takes_under_50_ms() {
    let _turn = disk_to_myself();
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("large.hazw");
    let (study, _) = new_study(&path);
    drop(study);
    // Fill the file directly, because 10,000 separate saves would make the test slow.
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
         INSERT INTO record (id, kind, parent, item, position, text, detail) SELECT 'd' || i, 'deviation', (SELECT id FROM record WHERE kind = 'node'), NULL, i + 1, 'Deviation ' || i, '' FROM n WHERE i < 1000
         UNION ALL SELECT 's' || i, 'scenario', 'd' || (i / 10), NULL, i % 10, 'Cause ' || i, 'Consequence ' || i FROM n
         UNION ALL SELECT 'g' || i, 'safeguard', NULL, NULL, 0, 'Safeguard ' || i, '' FROM n WHERE i < 3000
         UNION ALL SELECT 'l' || i, 'link', 's' || i, 'g' || (i % 3000), 0, '', '' FROM n;",
    )
    .unwrap();
    drop(db);

    let mut study = Study::open(&path).unwrap();
    let mut times: Vec<Duration> = (0..20)
        .map(|i| {
            let action = Action::AddItem { scenario: format!("s{i}"), kind: Kind::Safeguard, text: format!("New {i}") };
            let start = Instant::now();
            study.apply(action).unwrap();
            start.elapsed()
        })
        .collect();
    times.sort();
    println!("median {:?}, slowest {:?}", times[10], times[19]);
    let start = Instant::now();
    study.apply(Action::AddDeviation { node: node_of(&study), name: "one more".into() }).unwrap();
    study.tidy().unwrap();
    println!("a save and its tidy-up together {:?}", start.elapsed());
    assert!(times[10] < Duration::from_millis(50), "median save took {:?}", times[10]);
}
