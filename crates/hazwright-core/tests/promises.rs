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
    study
        .apply(Action::AddNode {
            name: "Drum".into(),
            intent: "".into(),
            deviations: vec!["High".into()],
            values: Default::default(),
        })
        .unwrap();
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
            .apply(Action::AddScenario {
                cause_id: None,
                scenario_id: None,
                deviation: deviation.clone(),
                after: None,
                cause: format!("cause {number}"),
                consequence: None,
                values: Default::default(),
                items: Vec::new(),
                cause_values: Default::default(),
                more: Vec::new(),
            })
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
        let causes: Vec<_> = records.iter().filter(|r| r.kind == Kind::Cause).collect();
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
        let action = Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation: deviation.clone(),
            after: None,
            cause: format!("cause {number}"),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        };
        study.apply(action).unwrap();
        if std::env::var("HAZWRIGHT_UNTIDY").is_err() {
            study.tidy().unwrap(); // the program does this after every save
        }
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
    // Each of the 200 AddScenario calls creates 1 Cause + 1 Scenario = 400 records.
    let alone = folder.path().join("alone.hazw");
    std::fs::copy(&path, &alone).unwrap();
    assert_eq!(Study::open(&alone).unwrap().load().unwrap().records.len(), before.len() + 400);

    std::fs::copy(&backup, &path).unwrap();
    let restored = Study::open(&path).unwrap().load().unwrap().records;
    assert_eq!(restored, before);
}

/// Runs the child until it has saved 200 causes, then kills it. With `untidy`, the kill
/// lands as if in the middle of a save: nothing has been moved out of the side file.
fn crash_after_200_saves(path: &Path, untidy: bool) {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["saved_then_idle_child", "--exact", "--nocapture"]).env("HAZWRIGHT_IDLE_FILE", path);
    if untidy {
        command.env("HAZWRIGHT_UNTIDY", "1");
    }
    let mut child = command.stdout(Stdio::piped()).spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok);
    lines.find(|line| line == "idle").expect("the child stopped early");
    child.kill().unwrap();
    child.wait().unwrap();
}

fn side_file(path: &Path) -> std::path::PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push("-wal");
    name.into()
}

fn set_aside_files(folder: &Path) -> usize {
    let names = std::fs::read_dir(folder).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned());
    names.filter(|name| name.contains("set-aside")).count()
}

#[test]
fn a_crash_in_the_middle_of_a_save_still_recovers_every_save() {
    let _turn = disk_to_myself();
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plant.hazw");
    drop(new_study(&path));
    crash_after_200_saves(&path, true);
    assert!(std::fs::metadata(side_file(&path)).unwrap().len() > 0);

    let opened = Study::open(&path).unwrap().load().unwrap();
    assert_eq!(opened.records.iter().filter(|r| r.kind == Kind::Scenario).count(), 200);
    assert_eq!(opened.notice, None);
    assert_eq!(set_aside_files(folder.path()), 0);
}

#[test]
fn a_backup_put_back_over_a_full_side_file_is_what_opens() {
    let _turn = disk_to_myself();
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plant.hazw");
    let (mut study, deviation) = new_study(&path);
    // Three kinds of file someone might put back: a plain copy of the study, one made
    // with Save a copy, and a copy that someone went on to change on another computer.
    let plain = folder.path().join("plain.hazw");
    drop(study);
    std::fs::copy(&path, &plain).unwrap();
    let current = folder.path().join("current.hazw");
    study = Study::open(&path).unwrap();
    study
        .apply(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation: deviation.clone(),
            after: None,
            cause: "after the plain copy".into(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        })
        .unwrap();
    study.tidy().unwrap();
    let saved = folder.path().join("saved.hazw");
    study.save_copy(&saved).unwrap();
    drop(study);
    std::fs::copy(&path, &current).unwrap();
    let changed = folder.path().join("changed.hazw");
    std::fs::copy(&path, &changed).unwrap();
    let mut elsewhere = Study::open(&changed).unwrap();
    elsewhere
        .apply(Action::AddScenario {
            cause_id: None,
            scenario_id: None,
            deviation,
            after: None,
            cause: "elsewhere".into(),
            consequence: None,
            values: Default::default(),
            items: Vec::new(),
            cause_values: Default::default(),
            more: Vec::new(),
        })
        .unwrap();
    drop(elsewhere);

    for (backup, what) in [(&plain, "a plain copy"), (&saved, "a saved copy"), (&changed, "a changed copy")] {
        let expected = Study::open(backup).unwrap().load().unwrap().records;
        std::fs::copy(&current, &path).unwrap();
        let _ = std::fs::remove_file(side_file(&path));
        crash_after_200_saves(&path, true);

        std::fs::copy(backup, &path).unwrap();
        let before = set_aside_files(folder.path());
        let opened = Study::open(&path).and_then(|study| study.load()).unwrap_or_else(|e| panic!("{what}: {e}"));
        assert_eq!(opened.records, expected, "{what}");
        assert!(opened.notice.is_some(), "{what}: the person is told");
        assert_eq!(set_aside_files(folder.path()), before + 1, "{what}: the leftover is kept, not deleted");
    }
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
        "DELETE FROM record_crc;
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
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
            let action = Action::AddItem {
                scenario: format!("s{i}"),
                kind: Kind::Safeguard,
                text: format!("New {i}"),
                values: Default::default(),
            };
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
