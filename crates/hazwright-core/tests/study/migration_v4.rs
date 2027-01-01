//! Upgrading v3 study files to v4 (causes with sub-row consequences):
//! backup-first safety, cause.group collapse, cause-side value transfer,
//! read-only & damaged-copy paths, encryption, and real-study regression.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use hazwright_core::{Column, ColumnType, HazopSetup, Kind, Record, Study, Width};
use rusqlite::{Connection, params};

/// Builds a genuine FILE_VERSION 3 study on disk with legacy scenarios directly under deviations,
/// custom columns on both sides of Consequence, `cause.group` rows, links, a LOPA sheet, and undo history.
fn build_v3_study(path: &Path, passphrase: Option<&str>) {
    let study = match passphrase {
        Some(key) => Study::create_encrypted(path, "Legacy v3 Study", key).unwrap(),
        None => Study::create(path, "Legacy v3 Study").unwrap(),
    };
    drop(study);

    let db = Connection::open(path).unwrap();
    if let Some(key) = passphrase {
        db.execute_batch(&format!("PRAGMA key = '{}';", key.replace('\'', "''"))).unwrap();
    }

    // Configure HAZOP setup with one cause-side custom column (`ref`, left of Consequence)
    // and one scenario-side custom column (`note`, right of Consequence).
    let mut hazop = HazopSetup::default();
    hazop.columns.insert(
        1,
        Column {
            id: "ref".into(),
            name: "Cause Ref".into(),
            kind: ColumnType::Text,
            width: Width::Narrow,
            ..Column::default()
        },
    );
    hazop.columns.push(Column {
        id: "note".into(),
        name: "Notes".into(),
        kind: ColumnType::Text,
        width: Width::Normal,
        ..Column::default()
    });
    let hazop_json = serde_json::to_string(&hazop).unwrap();

    db.execute("UPDATE record SET detail = ?1 WHERE id = 'setup:hazop'", [&hazop_json]).unwrap();

    let insert = |id: &str,
                  kind: &str,
                  parent: Option<&str>,
                  item: Option<&str>,
                  position: i64,
                  text: &str,
                  detail: &str,
                  extra: &str| {
        db.execute(
            "INSERT INTO record (id, kind, parent, item, position, text, detail, extra_values) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, kind, parent, item, position, text, detail, extra],
        )
        .unwrap();
    };

    insert("n1", "node", None, None, 0, "Drum V-101", "Separate gas and liquid", "{}");
    insert("d1", "deviation", Some("n1"), None, 0, "High level", "", "{}");
    insert("d2", "deviation", Some("n1"), None, 1, "Low level", "", "{}");

    // Deviation 1:
    // - s1 & s2 share cause.group = "grp-1" (consecutive)
    // - s3 is standalone
    // - s4 also shares cause.group = "grp-1" (non-consecutive) with extra cause-side value
    insert(
        "s1",
        "scenario",
        Some("d1"),
        None,
        0,
        "LT-101 reads low",
        "Drum overfills",
        r#"{"cause.group":"grp-1","col.ref":"C-1","col.note":"First note","risk.before.l":"l4","risk.before.s.people":"s4"}"#,
    );
    insert(
        "s2",
        "scenario",
        Some("d1"),
        None,
        1,
        "Stale old wording",
        "Relief valve lifts",
        r#"{"cause.group":"grp-1","col.ref":"C-1-ignored","col.note":"Second note","risk.before.l":"l3"}"#,
    );
    insert(
        "s3",
        "scenario",
        Some("d1"),
        None,
        2,
        "Valve LV-101 fails closed",
        "No liquid outlet",
        r#"{"col.ref":"C-2","risk.before.l":"l2"}"#,
    );
    insert(
        "s4",
        "scenario",
        Some("d1"),
        None,
        3,
        "Another stale copy",
        "Liquid carry-over",
        r#"{"cause.group":"grp-1","col.note":"Third note"}"#,
    );

    // Deviation 2: uses the same group name "grp-1" — must NOT merge across deviations.
    insert(
        "s5",
        "scenario",
        Some("d2"),
        None,
        0,
        "Drain left open",
        "Gas blowby",
        r#"{"cause.group":"grp-1","col.ref":"C-3"}"#,
    );

    // Safeguard & recommendation + links on scenarios.
    insert("sg1", "safeguard", None, None, 0, "LAH-102 alarm", "", "{}");
    insert("rec1", "recommendation", None, None, 0, "Add LSHH trip", "", "{}");
    insert("lnk1", "link", Some("s1"), Some("sg1"), 0, "", "", "{}");
    insert("lnk2", "link", Some("s2"), Some("sg1"), 0, "", "", "{}");
    insert("lnk3", "link", Some("s1"), Some("rec1"), 1, "", "", "{}");

    // LOPA sheet pointing at scenario s2.
    insert(
        "lopa1",
        "lopa",
        None,
        None,
        0,
        "Drum V-101: High level",
        "Relief valve lifts",
        r#"{"lopa.from":"s2","lopa.event":"LT-101 reads low","lopa.severity":"s3"}"#,
    );

    // Legacy undo history row — must be cleared on v4 upgrade.
    db.execute("INSERT INTO history (label, changes, undone) VALUES ('old edit', '[]', 0)", []).unwrap();

    // Clear record_crc so v3 file is accepted without needing manual CRC recomputation,
    // and set user_version = 3.
    db.execute_batch("DELETE FROM record_crc; PRAGMA user_version = 3;").unwrap();
    db.close().unwrap();
}

fn verify_v4_invariants(records: &[Record]) {
    let by_id: HashMap<&str, &Record> = records.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut scenarios_per_cause: HashMap<&str, usize> = HashMap::new();
    for r in records {
        assert!(!r.values.contains_key("cause.group"), "cause.group must be dropped on {}", r.id);
        match r.kind {
            Kind::Cause => {
                let p = r.parent.as_deref().and_then(|id| by_id.get(id));
                assert_eq!(p.map(|p| p.kind), Some(Kind::Deviation), "cause {} must sit under deviation", r.id);
            }
            Kind::Scenario => {
                let p = r.parent.as_deref().and_then(|id| by_id.get(id));
                assert_eq!(p.map(|p| p.kind), Some(Kind::Cause), "scenario {} must sit under cause", r.id);
                assert_eq!(r.text, "", "migrated scenario {} must have empty text", r.id);
                *scenarios_per_cause.entry(r.parent.as_deref().unwrap()).or_insert(0) += 1;
            }
            Kind::Link => {
                let p = r.parent.as_deref().and_then(|id| by_id.get(id));
                assert_eq!(p.map(|p| p.kind), Some(Kind::Scenario), "link {} must stay under scenario", r.id);
            }
            _ => {}
        }
    }
    for r in records.iter().filter(|r| r.kind == Kind::Cause) {
        assert!(
            scenarios_per_cause.get(r.id.as_str()).copied().unwrap_or(0) >= 1,
            "every cause must have >= 1 scenario ({})",
            r.id
        );
    }
}

#[test]
fn v3_study_upgrades_to_v4_with_backup_collapse_and_preserved_ids() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plant.hazw");
    build_v3_study(&path, None);

    let study = Study::open(&path).unwrap();
    let opened = study.load().unwrap();

    // Backup file was written BEFORE upgrade and remains a genuine v3 file.
    let backup = folder.path().join("plant.v3-backup.hazw");
    assert!(backup.is_file(), "expected pre-upgrade backup at {}", backup.display());
    let notice = opened.notice.as_deref().expect("upgrade should set a notice");
    assert!(notice.contains("plant.v3-backup.hazw"), "notice should name backup: {notice}");

    {
        let bdb = Connection::open(&backup).unwrap();
        let bver: i32 = bdb.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        assert_eq!(bver, 3, "backup must remain v3");
        let cause_count: i64 =
            bdb.query_row("SELECT count(*) FROM record WHERE kind = 'cause'", [], |r| r.get(0)).unwrap();
        assert_eq!(cause_count, 0, "backup must still have v3 schema");
        let hist_count: i64 = bdb.query_row("SELECT count(*) FROM history", [], |r| r.get(0)).unwrap();
        assert_eq!(hist_count, 1, "backup preserves original history");
    }

    // Undo history cleared on the upgraded v4 study.
    assert_eq!(opened.undo, None);
    assert_eq!(opened.redo, None);

    // Verify invariants & exact counts.
    verify_v4_invariants(&opened.records);
    let causes: Vec<&Record> = opened.records.iter().filter(|r| r.kind == Kind::Cause).collect();
    let scenarios: Vec<&Record> = opened.records.iter().filter(|r| r.kind == Kind::Scenario).collect();
    assert_eq!(causes.len(), 3, "d1 has 2 causes (grp-1 collapsed + s3), d2 has 1 cause");
    assert_eq!(scenarios.len(), 5, "all 5 scenarios preserved");

    // Scenario IDs are preserved verbatim.
    let sc_map: HashMap<&str, &Record> = scenarios.iter().map(|s| (s.id.as_str(), *s)).collect();
    for id in ["s1", "s2", "s3", "s4", "s5"] {
        assert!(sc_map.contains_key(id), "missing scenario id {id}");
    }

    // s1, s2, s4 share one cause under d1 with first row's wording & cause-side col.ref = "C-1".
    let c_grp_id = sc_map["s1"].parent.as_deref().unwrap();
    assert_eq!(sc_map["s2"].parent.as_deref(), Some(c_grp_id));
    assert_eq!(sc_map["s4"].parent.as_deref(), Some(c_grp_id));
    assert_ne!(sc_map["s3"].parent.as_deref(), Some(c_grp_id));
    assert_ne!(sc_map["s5"].parent.as_deref(), Some(c_grp_id), "groups never merge across deviations");

    let c_grp = causes.iter().find(|c| c.id == c_grp_id).unwrap();
    assert_eq!(c_grp.text, "LT-101 reads low", "first row's wording kept");
    assert_eq!(c_grp.values.get("col.ref").map(String::as_str), Some("C-1"));
    assert!(!c_grp.values.contains_key("col.note"), "right-side column stays on scenario");
    assert!(!c_grp.values.contains_key("risk.before.l"), "ratings stay on scenario");

    // Sub-row positions and scenario-side values/ratings/details.
    assert_eq!((sc_map["s1"].position, sc_map["s2"].position, sc_map["s4"].position), (0, 1, 2));
    assert_eq!(sc_map["s1"].detail, "Drum overfills");
    assert_eq!(sc_map["s1"].values.get("col.note").map(String::as_str), Some("First note"));
    assert_eq!(sc_map["s1"].values.get("risk.before.l").map(String::as_str), Some("l4"));
    assert_eq!(sc_map["s1"].values.get("risk.before.s.people").map(String::as_str), Some("s4"));
    assert!(!sc_map["s1"].values.contains_key("col.ref"));
    assert_eq!(sc_map["s2"].detail, "Relief valve lifts");
    assert_eq!(sc_map["s2"].values.get("col.note").map(String::as_str), Some("Second note"));
    assert_eq!(sc_map["s2"].values.get("risk.before.l").map(String::as_str), Some("l3"));
    assert_eq!(sc_map["s4"].detail, "Liquid carry-over");

    // Links and LOPA stay intact pointing at scenario IDs.
    let links: Vec<&Record> = opened.records.iter().filter(|r| r.kind == Kind::Link).collect();
    assert_eq!(links.len(), 3);
    assert!(links.iter().any(|l| l.parent.as_deref() == Some("s1") && l.item.as_deref() == Some("sg1")));
    assert!(links.iter().any(|l| l.parent.as_deref() == Some("s2") && l.item.as_deref() == Some("sg1")));
    assert!(links.iter().any(|l| l.parent.as_deref() == Some("s1") && l.item.as_deref() == Some("rec1")));
    let lopa = opened.records.iter().find(|r| r.id == "lopa1").unwrap();
    assert_eq!(lopa.values.get("lopa.from").map(String::as_str), Some("s2"));

    // Reopening the upgraded v4 file creates no second backup and sets no notice.
    drop(study);
    let reopened = Study::open(&path).unwrap();
    assert_eq!(reopened.load().unwrap().notice, None);
    assert!(!folder.path().join("plant.v3-backup-2.hazw").exists());
    drop(reopened);

    let db = Connection::open(&path).unwrap();
    let ver: i32 = db.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
    assert_eq!(ver, 4);
}

#[test]
fn encrypted_v3_study_upgrades_with_encrypted_backup() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("secret.hazw");
    build_v3_study(&path, Some("hunter2"));

    let study = Study::open_with_key(&path, Some("hunter2")).unwrap();
    let opened = study.load().unwrap();
    assert!(opened.encrypted);
    assert!(opened.notice.as_deref().unwrap().contains("secret.v3-backup.hazw"));
    verify_v4_invariants(&opened.records);
    assert_eq!(opened.records.iter().filter(|r| r.kind == Kind::Scenario).count(), 5);
    assert_eq!(opened.records.iter().filter(|r| r.kind == Kind::Cause).count(), 3);
    drop(study);

    let backup = folder.path().join("secret.v3-backup.hazw");
    assert!(hazwright_core::is_encrypted(&backup).unwrap());
    // Reading the encrypted v3 backup read-only returns v4 records in-memory without touching it.
    let ro = Study::open_readonly(&backup, Some("hunter2")).unwrap();
    verify_v4_invariants(&ro);
    assert_eq!(ro.iter().filter(|r| r.kind == Kind::Scenario).count(), 5);
}

#[test]
fn open_readonly_converts_v3_in_memory_without_touching_disk() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("ro.hazw");
    build_v3_study(&path, None);
    let before_bytes = std::fs::read(&path).unwrap();

    let records = Study::open_readonly(&path, None).unwrap();
    verify_v4_invariants(&records);
    assert_eq!(records.iter().filter(|r| r.kind == Kind::Cause).count(), 3);
    assert_eq!(records.iter().filter(|r| r.kind == Kind::Scenario).count(), 5);

    // Strictly read-only: zero bytes changed, no backup file written.
    assert_eq!(std::fs::read(&path).unwrap(), before_bytes);
    assert!(!folder.path().join("ro.v3-backup.hazw").exists());
}

#[test]
fn recover_damaged_copy_upgrades_v3_to_valid_v4() {
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path().join("damaged_v3.hazw");
    let target = folder.path().join("recovered_v4.hazw");
    build_v3_study(&source, None);

    // Poison record_crc so normal Study::open rejects it as Damaged.
    {
        let db = Connection::open(&source).unwrap();
        db.execute("INSERT INTO record_crc (id, crc) VALUES ('s1', 999999)", []).unwrap();
    }
    assert!(Study::open(&source).is_err());

    Study::recover_damaged_copy(&source, &target, None).unwrap();

    let recovered = Study::open(&target).unwrap();
    let opened = recovered.load().unwrap();
    assert_eq!(opened.notice, None, "recovered copy is already v4");
    verify_v4_invariants(&opened.records);
    assert_eq!(opened.records.iter().filter(|r| r.kind == Kind::Cause).count(), 3);
    assert_eq!(opened.records.iter().filter(|r| r.kind == Kind::Scenario).count(), 5);
}

#[test]
fn real_2022_combined_v3_study_upgrades_with_all_839_scenarios_intact() {
    // Generated outside the repo from /home/antigravity/phapro-samples/2022.ECOLAB.Combined.PHA.FINAL.pha.
    // Skips cleanly when absent (e.g. CI without customer sample files).
    let sample_v3 = Path::new(
        "/home/antigravity/.gemini/jetski/brain/3b7ceb3e9df94e070bfadb26131617e9/scratch/combined_2022_v3.hazw",
    );
    if !sample_v3.is_file() {
        return;
    }

    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("combined_2022.hazw");
    std::fs::copy(sample_v3, &path).unwrap();

    // Snapshot v3 ground truth before upgrade.
    let (v3_scenarios, v3_links, v3_sgs, v3_recs, v3_nodes, v3_devs) = {
        let db = Connection::open(&path).unwrap();
        let ver: i32 = db.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(ver, 3);
        let mut stmt =
            db.prepare("SELECT id, parent, text, detail, extra_values FROM record WHERE kind = 'scenario'").unwrap();
        type V3Scenario = (Option<String>, String, String, BTreeMap<String, String>);
        let scenarios: HashMap<String, V3Scenario> = stmt
            .query_map([], |row| {
                let extra: String = row.get(4)?;
                let vals: BTreeMap<String, String> = serde_json::from_str(&extra).unwrap_or_default();
                Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?, vals)))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let count = |k: &str| -> usize {
            db.query_row("SELECT count(*) FROM record WHERE kind = ?1", [k], |r| r.get::<_, i64>(0)).unwrap() as usize
        };
        (scenarios, count("link"), count("safeguard"), count("recommendation"), count("node"), count("deviation"))
    };

    assert_eq!(v3_scenarios.len(), 839);
    assert_eq!(v3_nodes, 22);
    assert_eq!(v3_devs, 552);
    assert_eq!(v3_links, 595);

    // Upgrade via Study::open.
    let study = Study::open(&path).unwrap();
    let opened = study.load().unwrap();

    // Backup exists and is still v3.
    let backup = folder.path().join("combined_2022.v3-backup.hazw");
    assert!(backup.is_file());
    assert!(opened.notice.as_deref().unwrap().contains("combined_2022.v3-backup.hazw"));
    assert_eq!(opened.undo, None);

    verify_v4_invariants(&opened.records);

    let of = |k: Kind| opened.records.iter().filter(|r| r.kind == k).collect::<Vec<_>>();
    let causes = of(Kind::Cause);
    let scenarios = of(Kind::Scenario);
    assert_eq!(scenarios.len(), 839);
    assert_eq!(causes.len(), 839, "v3 import had no cause.group so each scenario becomes one cause");
    assert_eq!(of(Kind::Node).len(), v3_nodes);
    assert_eq!(of(Kind::Deviation).len(), v3_devs);
    assert_eq!(of(Kind::Link).len(), v3_links);
    assert_eq!(of(Kind::Safeguard).len(), v3_sgs);
    assert_eq!(of(Kind::Recommendation).len(), v3_recs);

    let cause_by_id: HashMap<&str, &Record> = causes.iter().map(|c| (c.id.as_str(), *c)).collect();
    let mut rated_count = 0usize;
    let mut seen_ids = HashSet::new();
    for sc in &scenarios {
        assert!(seen_ids.insert(sc.id.as_str()));
        let (orig_dev, orig_cause_text, orig_detail, orig_vals) = &v3_scenarios[&sc.id];
        let cause = cause_by_id[sc.parent.as_deref().unwrap()];
        assert_eq!(&cause.parent, orig_dev, "deviation preserved for {}", sc.id);
        assert_eq!(&cause.text, orig_cause_text, "cause wording preserved for {}", sc.id);
        assert_eq!(&sc.detail, orig_detail, "consequence wording preserved for {}", sc.id);
        // Every risk.* rating key is preserved verbatim on the scenario.
        for (k, v) in orig_vals {
            if k.starts_with("risk.") {
                assert_eq!(sc.values.get(k), Some(v), "rating {k} lost on {}", sc.id);
            }
        }
        if sc.values.keys().any(|k| k.starts_with("risk.")) {
            rated_count += 1;
        }
    }
    assert!(rated_count >= 190, "expected ~197 rated scenarios, got {rated_count}");

    drop(study);
    // Clean read-only reopen verifies all per-record CRCs and v4 header.
    let ro = Study::open_readonly(&path, None).unwrap();
    assert_eq!(ro.iter().filter(|r| r.kind == Kind::Scenario).count(), 839);
}
