// Merge-audit acceptance test: every "Done when" of the 2026-12 merge audit, driven in the
// compiled program through tauri-driver (keyboard first, the way a scribe works).
// Runs on Linux under xvfb: xvfb-run -a -s "-screen 0 1400x900x24" node tests/subrows-app.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strFromU8, unzipSync } from 'fflate';
import { Builder, By, Key, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-subrows-'));
const sample = (name) => {
  const file = join(folder, name);
  execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', file]);
  return file;
};

const driverProcess = spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

// ---------------------------------------------------------------- helpers
const start = async (file, size = { width: 1360, height: 860 }) => {
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities({ browserName: 'wry', 'tauri:options': { application: exe, args: [file] } })
    .build();
  await driver.manage().window().setRect(size);
  await driver.wait(until.elementLocated(By.css('header .views')), 20000);
  await driver.sleep(600);
};
const stop = async () => {
  await driver?.quit().catch(() => {});
  driver = undefined;
};
const pause = (ms = 450) => driver.sleep(ms);
const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const type = (...keys) =>
  driver
    .actions()
    .sendKeys(...keys)
    .perform();
const chord = (modifier, key) => driver.actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const chord2 = (m1, m2, key) => driver.actions().keyDown(m1).keyDown(m2).sendKeys(key).keyUp(m2).keyUp(m1).perform();
const focused = () => driver.executeScript(() => document.activeElement?.getAttribute('aria-label') ?? '');
const focusedTag = () => driver.executeScript(() => document.activeElement?.tagName ?? '');
const find = (xpath, timeout = 10000) => driver.wait(until.elementLocated(By.xpath(xpath)), timeout);
const click = async (xpath) => {
  const el = await find(xpath);
  await driver.executeScript((e) => e.scrollIntoView({ block: 'center' }), el);
  await el.click();
  await pause(300);
};
const button = (name) => `//button[normalize-space()="${name}"]`;
const words = () => driver.executeScript(() => document.body.innerText);
const dialogOpen = async () => (await driver.findElements(By.css('dialog[open]'))).length > 0;
const blur = () =>
  driver.executeScript(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
const invoke = (command, args) =>
  driver.executeAsyncScript(
    (command, args, done) =>
      window.__TAURI_INTERNALS__.invoke(command, args).then(
        (r) => done(JSON.stringify(r ?? null)),
        (e) => done(`failed: ${e}`),
      ),
    command,
    args,
  );
/** Answers the program's next "Save as" questions with `path`, without showing the box. */
const answerSaveBox = (path) =>
  driver.executeScript((path) => {
    window.realFetch ??= window.fetch;
    window.fetch = (url, options) =>
      String(url).includes('plugin%3Adialog%7Csave')
        ? Promise.resolve(
            new Response(JSON.stringify(path), { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } }),
          )
        : window.realFetch(url, options);
  }, path);
const xdotool = (...args) => execFileSync('xdotool', args);
/** Types a path into the native file box that has just opened, and accepts it. */
const answerFileBox = async (path) => {
  await driver.sleep(1500);
  xdotool('search', '--sync', '--onlyvisible', '--name', '^(Open|Save) File$', 'windowfocus', '--sync');
  xdotool('key', 'ctrl+l', 'ctrl+a');
  xdotool('type', '--delay', '5', path);
  await driver.sleep(500);
  xdotool('key', 'Return');
  await driver.sleep(500);
};

// --- study contents, read straight from the file (the truth, not the screen)
const db = (file) => new DatabaseSync(file, { readOnly: true });
const query = (file, sql, ...params) => {
  const d = db(file);
  try {
    return d.prepare(sql).all(...params);
  } finally {
    d.close();
  }
};
/** Reads the live records straight from the open Rust Study (which holds EXCLUSIVE lock). */
const liveRecords = async () => {
  const raw = await invoke('start', {});
  assert.doesNotMatch(raw, /^failed:/, raw);
  return JSON.parse(raw).records;
};
const values = (row) => (row.values ? row.values : JSON.parse(row.extra_values || '{}'));
/** deviation name -> [{cause, consequences:[...]}] in position order, from a closed file. */
const outline = (file) => {
  const d = db(file);
  try {
    const out = {};
    const devs = d.prepare("SELECT id, text FROM record WHERE kind='deviation' ORDER BY parent, position").all();
    for (const dev of devs) {
      const causes = d.prepare("SELECT id, text FROM record WHERE kind='cause' AND parent=? ORDER BY position").all(dev.id);
      const list = causes.map((c) => ({
        cause: c.text,
        consequences: d
          .prepare("SELECT detail FROM record WHERE kind='scenario' AND parent=? ORDER BY position")
          .all(c.id)
          .map((s) => s.detail),
      }));
      if (list.length) out[`${dev.text}#${devs.filter((x) => x.text === dev.text).indexOf(dev)}`] = list;
    }
    return out;
  } finally {
    d.close();
  }
};
const outlineFromRecords = (recs) => {
  const out = {};
  const devs = recs.filter((r) => r.kind === 'deviation').sort((a, b) => (a.parent ?? '').localeCompare(b.parent ?? '') || a.position - b.position);
  for (const dev of devs) {
    const causes = recs.filter((r) => r.kind === 'cause' && r.parent === dev.id).sort((a, b) => a.position - b.position);
    const list = causes.map((c) => ({
      cause: c.text,
      consequences: recs
        .filter((r) => r.kind === 'scenario' && r.parent === c.id)
        .sort((a, b) => a.position - b.position)
        .map((s) => s.detail),
    }));
    if (list.length) out[`${dev.text}#${devs.filter((x) => x.text === dev.text).indexOf(dev)}`] = list;
  }
  return out;
};

// --- worksheet
const subRows = () =>
  driver.executeScript(() =>
    [...document.querySelectorAll('tbody tr[data-scenario]')].map((tr) => ({
      scenario: tr.dataset.scenario,
      cause: tr.dataset.cause,
      ref: tr.dataset.ref ?? '',
      causeBox: tr.querySelector('textarea[aria-label="Cause"]')?.value ?? null,
      rowSpan: tr.querySelector('textarea[aria-label="Cause"]')?.closest('td')?.rowSpan ?? null,
      consequence: tr.querySelector('textarea[aria-label="Consequence"]')?.value ?? null,
      head: tr.querySelector('td.row-head')?.innerText.replace(/\s+/g, ' ').trim() ?? '',
    })),
  );
const rowsOf = async (cause) => (await subRows()).filter((r) => r.cause === cause);
const statusText = () => driver.executeScript(() => document.querySelector('.statusbar')?.innerText ?? '');
const addCauseBox = () => driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
const focusIn = (scenario, label) =>
  driver.executeScript(
    (id, label) => {
      const box = document.querySelector(`tr[data-scenario="${id}"] [aria-label="${label}"]`);
      box.scrollIntoView({ block: 'center' });
      box.focus();
    },
    scenario,
    label,
  );
const goDeviation = async (name) => {
  const filter = await driver.findElement(By.css('input[aria-label="Filter nodes and deviations"]'));
  await filter.sendKeys(name, Key.ENTER);
  await pause();
};
/** Opens the row-actions menu of the sub-row and picks `item`. */
const rowAction = async (scenario, item) => {
  await driver.executeScript(
    (id) =>
      document
        .querySelector(`tr[data-scenario="${id}"]`)
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 })),
    scenario,
  );
  await click(`//*[contains(@class,"menu")]//button[@role="menuitem"][starts-with(normalize-space(), "${item}")]`);
};
const toolsView = async (name) => {
  await click('//header//button[starts-with(normalize-space(), "Tools")]');
  await click(`//button[@role="menuitem"][normalize-space()="${name}"]`);
  await pause(600);
};

// --- ratings (one set per sub-row)
const ratingBox = (scenario, label) => `tr[data-scenario="${scenario}"] [aria-label="${label}"]`;
const ratingValue = (scenario, label) =>
  driver.executeScript(
    (css) => {
      const el = document.querySelector(css);
      if (!el) return null;
      return el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent?.trim() ?? '' : el.value;
    },
    ratingBox(scenario, label),
  );
const noSuchLevel = () =>
  driver.executeScript(() =>
    [...document.querySelectorAll('[role="alert"], .no-such-level, [role="status"]')].some((e) =>
      /No such level/.test(e.textContent ?? ''),
    ),
  );

try {
  await new Promise((r) => setTimeout(r, 1000));

  // =======================================================================
  // 1. A cause with three consequences, typed and rated without the mouse.
  // =======================================================================
  const study = sample('subrows.hazw');
  await start(study);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
  const firstRows = await subRows();
  assert.ok(firstRows.length >= 1, 'the sample study shows its cause');
  assert.ok(
    firstRows.every((r) => r.scenario && r.cause),
    'every worksheet row says which scenario and which cause it is',
  );

  await addCauseBox();
  await type('Pump P-101 trips on overload', Key.ENTER);
  await pause();
  assert.equal(await focused(), 'Consequence', 'Enter moves from the cause to its consequence');
  await type('Loss of flow to K-101', Key.ENTER);
  await pause();
  // The first sub-row is in place; find it.
  const newCause = (await subRows()).find((r) => r.causeBox === 'Pump P-101 trips on overload');
  assert.ok(newCause, 'the new cause is on the sheet');
  const causeId = newCause.cause;
  const firstScenario = newCause.scenario;
  // Rate it from the keyboard: the cursor is now in the first rating box of the row.
  const rateHere = async (severity, frequency) => {
    const where = await focused();
    assert.match(where, /severity|frequency|risk matrix/i, `the cursor is in a rating box, not "${where}"`);
    if (/frequency/i.test(where)) {
      await type(frequency, Key.TAB);
      await type(severity, Key.TAB);
    } else {
      await type(severity, Key.TAB);
      await type(frequency, Key.TAB);
    }
    await pause();
  };
  await rateHere('4', 'D');
  assert.equal(await ratingValue(firstScenario, 'Before safeguards severity: People'), '4 Major');
  assert.equal(await ratingValue(firstScenario, 'Before safeguards frequency'), 'D Likely');

  // Ctrl+Shift+Enter adds a sub-row under the same cause and puts the cursor in it.
  const addSubRow = async (consequence, severity, frequency) => {
    await chord2(Key.CONTROL, Key.SHIFT, Key.ENTER);
    await pause();
    assert.equal(await focused(), 'Consequence', 'Ctrl+Shift+Enter puts the cursor in the new consequence');
    await type(consequence, Key.ENTER);
    await pause();
    await rateHere(severity, frequency);
  };
  await focusIn(firstScenario, 'Consequence');
  await addSubRow('Compressor K-101 surges', '3', 'C');
  await addSubRow('Seal leak at P-101', '2', 'B');
  await shot('1-three-consequences');

  let rows = await rowsOf(causeId);
  assert.equal(rows.length, 3, 'one cause, three sub-rows');
  assert.deepEqual(
    rows.map((r) => r.consequence),
    ['Loss of flow to K-101', 'Compressor K-101 surges', 'Seal leak at P-101'],
  );
  assert.equal(rows.filter((r) => r.causeBox !== null).length, 1, 'the cause is one box, not three copies');
  assert.equal(rows[0].rowSpan, 3, 'the cause cell spans the three sub-rows');
  assert.match(rows[1].ref, /b$/, `sub-rows are lettered (got "${rows[1].ref}")`);
  // New sub-rows start unrated — no rating copied from the row above.
  // (Each was rated above by the keyboard; check the live study holds three different ratings.)
  let recs = await liveRecords();
  const scen = recs
    .filter((r) => r.kind === 'scenario' && r.parent === causeId)
    .sort((a, b) => a.position - b.position);
  assert.equal(scen.length, 3, 'three scenario records under one cause record');
  assert.deepEqual(
    scen.map((s) => s.text),
    ['', '', ''],
    'scenarios never hold the cause wording',
  );
  assert.deepEqual(
    scen.map((s) => values(s)['risk.before.l']),
    ['l4', 'l3', 'l2'],
    'each sub-row holds its own frequency',
  );
  assert.deepEqual(
    scen.map((s) => values(s)['risk.before.s.people']),
    ['s4', 's3', 's2'],
    'each sub-row holds its own severity',
  );
  assert.equal(
    recs.filter((r) => r.kind === 'cause' && r.text === 'Pump P-101 trips on overload').length,
    1,
    'the cause wording is stored once',
  );
  assert.match(await statusText(), /3 causes, 6 consequences/, 'the bottom bar counts causes and consequences');

  // A brand-new sub-row really starts unrated.
  await focusIn(scen[2].id, 'Consequence');
  await chord2(Key.CONTROL, Key.SHIFT, Key.ENTER);
  await pause();
  await type('Unrated on purpose', Key.ENTER);
  await pause();
  recs = await liveRecords();
  let fourth = recs
    .filter((r) => r.kind === 'scenario' && r.parent === causeId)
    .sort((a, b) => a.position - b.position);
  assert.equal(fourth.length, 4);
  assert.equal(
    Object.keys(values(fourth[3])).filter((k) => k.startsWith('risk.')).length,
    0,
    'a new sub-row never copies a rating',
  );
  await type(Key.ESCAPE);
  await blur();
  // Delete one consequence: no question, the others stay, the cause stays.
  await rowAction(fourth[3].id, 'Delete consequence');
  await pause();
  assert.equal(await dialogOpen(), false, 'deleting one consequence does not ask');
  assert.equal((await rowsOf(causeId)).length, 3);

  // =======================================================================
  // 2. Editing a cause changes all its sub-rows, because it exists once.
  // =======================================================================
  const causeBox = await driver.findElement(By.css(`tr[data-cause="${causeId}"] textarea[aria-label="Cause"]`));
  await driver.executeScript((e) => e.focus(), causeBox);
  await chord(Key.CONTROL, 'a');
  await type('Pump P-101 trips on motor overload', Key.ENTER);
  await pause();
  rows = await rowsOf(causeId);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].causeBox, 'Pump P-101 trips on motor overload');
  recs = await liveRecords();
  const cRec = recs.find((r) => r.id === causeId);
  assert.equal(cRec.text, 'Pump P-101 trips on motor overload', 'one record changed');
  assert.equal(
    recs.filter((r) => r.text.startsWith('Pump P-101 trips on overload')).length,
    0,
    'the old wording is nowhere',
  );
  // Deleting the first sub-row never brings old wording back (audit B, step 3).
  await rowAction(rows[0].scenario, 'Delete consequence');
  await pause();
  rows = await rowsOf(causeId);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].causeBox, 'Pump P-101 trips on motor overload', 'the cause wording is unchanged');
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal((await rowsOf(causeId)).length, 3, 'Undo brings the consequence back');

  // =======================================================================
  // 3. "Delete cause" asks, saying how many consequences go with it.
  // =======================================================================
  await rowAction((await rowsOf(causeId))[1].scenario, 'Delete cause');
  await driver.wait(() => dialogOpen(), 5000, 'Delete cause asks first');
  assert.match(await driver.findElement(By.css('dialog[open]')).getText(), /3 consequences/);
  await shot('3-delete-cause-confirm');
  await click('//dialog[@open]//button[normalize-space()="Cancel"]');
  assert.equal((await rowsOf(causeId)).length, 3, 'Cancel keeps all three');
  await rowAction((await rowsOf(causeId))[0].scenario, 'Delete cause');
  await click('//dialog[@open]//button[normalize-space()="Delete cause"]');
  await pause();
  assert.equal((await rowsOf(causeId)).length, 0, 'the cause and its sub-rows are gone');
  recs = await liveRecords();
  assert.equal(recs.filter((r) => r.id === causeId || r.parent === causeId).length, 0);
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal((await rowsOf(causeId)).length, 3, 'one Undo brings the cause and all its sub-rows back');

  // =======================================================================
  // 4. Bulk delete asks, warns about LOPA, and can be undone.
  // =======================================================================
  const before = (await subRows()).length;
  const causesNow = [...new Set((await subRows()).map((r) => r.cause))];
  assert.equal(causesNow.length, 3);
  for (const n of [1, 2, 3]) await click(`//input[@type="checkbox"][@aria-label="Select cause 1.1.${n}"]`);
  await click('//div[contains(@class,"bulk-bar")]//button[normalize-space()="Delete"]');
  await driver.wait(() => dialogOpen(), 5000, 'bulk Delete asks first');
  await shot('4-bulk-delete-confirm');
  assert.match(await driver.findElement(By.css('dialog[open]')).getText(), /3 causes|6 consequences/);
  await click('//dialog[@open]//button[normalize-space()="Delete"]');
  await pause();
  assert.equal((await subRows()).length, 0, 'the selected causes are deleted');
  await click('//button[normalize-space()="Undo"][not(ancestor::header)]');
  await pause();
  assert.equal((await subRows()).length, before, 'the toast Undo brings them all back');

  // =======================================================================
  // 5. Severity / frequency dropdowns: apply on Enter/Tab, exact code or name only.
  // =======================================================================
  const target = (await rowsOf(causeId))[1].scenario;
  const sev = 'Before safeguards severity: People';
  const freq = 'Before safeguards frequency';
  const sevBefore = await ratingValue(target, sev);
  const focusRating = async (label) => {
    await driver.executeScript((css) => {
      const el = document.querySelector(css);
      el.focus();
      el.select?.();
    }, ratingBox(target, label));
  };
  await focusRating(sev);
  await type('Check the trip every year');
  await pause(200);
  assert.equal(
    values((await liveRecords()).find((r) => r.id === target))['risk.before.s.people'],
    's3',
    'typing alone changes nothing in the study',
  );
  await type(Key.ENTER);
  await pause();
  assert.equal(await ratingValue(target, sev), sevBefore, 'a sentence is not a level');
  assert.equal(await noSuchLevel(), true, '"No such level" is said');
  await shot('5-no-such-level');
  assert.equal(
    values((await liveRecords()).find((r) => r.id === target))['risk.before.s.people'],
    's3',
    'the file keeps the old severity',
  );
  // "C" alone is a frequency code: typed into severity it must not apply anywhere.
  await focusRating(sev);
  await type('C', Key.ENTER);
  await pause();
  assert.equal(await ratingValue(target, sev), sevBefore);
  assert.equal(await ratingValue(target, freq), 'C Possible', 'frequency untouched');
  // A whole code applies on Enter; a whole name applies on Tab, either case.
  await focusRating(sev);
  await type('5', Key.ENTER);
  await pause();
  assert.equal(await ratingValue(target, sev), '5 Catastrophic');
  await focusRating(freq);
  await type('unlikely', Key.TAB);
  await pause();
  assert.equal(await ratingValue(target, freq), 'B Unlikely');
  // A partial name ("Unl") is not a level either.
  await focusRating(freq);
  await type('Unl', Key.ENTER);
  await pause();
  assert.equal(await ratingValue(target, freq), 'B Unlikely');
  assert.equal(await noSuchLevel(), true);
  const stored = values((await liveRecords()).find((r) => r.id === target));
  assert.equal(stored['risk.before.s.people'], 's5');
  assert.equal(stored['risk.before.l'], 'l2');

  // =======================================================================
  // 6. Item 5: an empty Ctrl+Enter row is not left behind and is not counted.
  // =======================================================================
  const treeCount = () => driver.executeScript(() => document.querySelector('.tree-name[aria-current] .tree-count')?.textContent ?? '');
  const barCount = async () => (/(\d+) of (\d+) (deviations )?done/.exec(await statusText()) ?? []).slice(1, 3).join('/');
  await goDeviation('drum low level');
  const treeBefore = await treeCount();
  await driver.executeScript(() => document.querySelector('[aria-label="Deviation"]').focus());
  await chord(Key.CONTROL, Key.ENTER);
  await pause();
  await type(Key.ESCAPE);
  await blur();
  await pause();
  assert.equal(await treeCount(), treeBefore, 'the tree does not count the empty row');
  assert.equal(await barCount(), await treeCount(), 'bottom bar and tree agree');
  await shot('6-empty-row-not-counted');

  // =======================================================================
  // 7. Item A: rating a second and third category never overwrites the frequency.
  // =======================================================================
  // Make the matrix like the 2022 one: numbers for both axes, three categories.
  const apply = (action) => invoke('apply', { action });
  for (const n of [1, 2, 3, 4, 5]) {
    const r = await apply({ do: 'matrix', edit: { change: 'setLevel', axis: 'likelihood', id: `l${n}`, field: { name: 'code' }, value: String(n) } });
    assert.doesNotMatch(r, /^failed/, r);
  }
  await apply({ do: 'matrix', edit: { change: 'setName', list: 'categories', id: 'people', name: 'Public safety' } });
  for (const name of ['Employee', 'Environment']) {
    const added = await apply({ do: 'matrix', edit: { change: 'addName', list: 'categories' } });
    assert.doesNotMatch(added, /^failed/, added);
    const matrix = JSON.parse((await liveRecords()).find((r) => r.id === 'setup:matrix').detail);
    const fresh = matrix.categories.at(-1);
    await apply({ do: 'matrix', edit: { change: 'setName', list: 'categories', id: fresh.id, name } });
  }
  const matrix = JSON.parse((await liveRecords()).find((r) => r.id === 'setup:matrix').detail);
  const catId = Object.fromEntries(matrix.categories.map((c) => [c.name, c.id]));
  assert.deepEqual(Object.keys(catId), ['Public safety', 'Employee', 'Environment']);
  await stop();
  await start(study);
  await driver.wait(until.elementLocated(By.css('tbody tr[data-scenario]')), 20000);
  const fresh = (await subRows()).find((r) => r.cause !== causeId && r.cause) ?? (await subRows())[0];
  // Clear the row's rating first so only this sequence counts.
  await apply({
    do: 'setValues',
    id: fresh.scenario,
    values: { 'risk.before.l': '', 'risk.before.s.people': '', [`risk.before.s.${catId.Employee}`]: '', [`risk.before.s.${catId.Environment}`]: '' },
  });
  await stop();
  await start(study);
  await driver.wait(until.elementLocated(By.css('tbody tr[data-scenario]')), 20000);
  await driver.executeScript(
    (id) => document.querySelector(`tr[data-scenario="${id}"] button[aria-label^="Before safeguards:"]`).click(),
    fresh.scenario,
  );
  await driver.wait(until.elementLocated(By.css('.picker')), 5000);
  await type('5');
  await pause(150);
  await type('3');
  await pause(300);
  if (!(await driver.findElements(By.css('.picker'))).length) {
    await driver.executeScript(
      (id) => document.querySelector(`tr[data-scenario="${id}"] button[aria-label^="Before safeguards:"]`).click(),
      fresh.scenario,
    );
    await driver.wait(until.elementLocated(By.css('.picker')), 5000);
  }
  await click('//div[contains(@class,"picker")]//*[@aria-label="Consequence category"]//button[starts-with(normalize-space(), "Employee")]');
  await type('4');
  await pause(300);
  if (!(await driver.findElements(By.css('.picker'))).length) {
    await driver.executeScript(
      (id) => document.querySelector(`tr[data-scenario="${id}"] button[aria-label^="Before safeguards:"]`).click(),
      fresh.scenario,
    );
    await driver.wait(until.elementLocated(By.css('.picker')), 5000);
  }
  await click('//div[contains(@class,"picker")]//*[@aria-label="Consequence category"]//button[starts-with(normalize-space(), "Environment")]');
  await type('2');
  await pause(500);
  await shot('7-item-a');
  const a = values((await liveRecords()).find((r) => r.id === fresh.scenario));
  assert.equal(a['risk.before.l'], 'l3', 'frequency stays 3');
  assert.equal(a['risk.before.s.people'], 's5', 'public safety severity 5');
  assert.equal(a[`risk.before.s.${catId.Employee}`], 's4', 'employee severity 4');
  assert.equal(a[`risk.before.s.${catId.Environment}`], 's2', 'environment severity 2');
  await type(Key.ESCAPE);
  // The matrix window stays inside a 1280 × 800 window.
  await driver.manage().window().setRect({ width: 1280, height: 800 });
  await pause();
  await driver.executeScript(
    (id) => document.querySelector(`tr[data-scenario="${id}"] button[aria-label^="Before safeguards:"]`).click(),
    fresh.scenario,
  );
  await driver.wait(until.elementLocated(By.css('.picker')), 5000);
  const fits = await driver.executeScript(() => {
    const r = document.querySelector('.picker').getBoundingClientRect();
    return { bottom: r.bottom, right: r.right, h: innerHeight, w: innerWidth };
  });
  assert.ok(fits.bottom <= fits.h && fits.right <= fits.w, `matrix window fits: ${JSON.stringify(fits)}`);
  await shot('7-matrix-1280x800');
  await type(Key.ESCAPE);
  await stop();

  // =======================================================================
  // 8. Item 10: Tab on a new node never opens "Node ▾", on laptop-sized windows.
  // =======================================================================
  for (const size of [
    { width: 1366, height: 768 },
    { width: 1280, height: 760 },
  ]) {
    const file = sample(`node-tab-${size.width}.hazw`);
    await start(file, size);
    await click('//nav//button[contains(., "Add node")]');
    await click('//button[@role="menuitem"][1]');
    await pause(600);
    assert.equal(await focused(), 'Node name', 'the new node name has the cursor');
    await type('Booster pump P-201', Key.TAB);
    await pause(200);
    const landed = await focused();
    assert.doesNotMatch(landed ?? '', /^Node$|Node ▾|Node menu/, `Tab went to "${landed}"`);
    await type('Boost pressure');
    await pause(300);
    assert.equal((await driver.findElements(By.css('[role="menu"]'))).length, 0, 'no menu opened');
    const typed = await driver.executeScript(() => document.activeElement?.value ?? '');
    assert.match(typed, /Boost pressure$/, `the words landed in a box (${landed})`);
    await shot(`8-new-node-tab-${size.width}x${size.height}`);
    // The long name is clamped in the header.
    const header = await driver.executeScript(() => {
      const el = document.querySelector('.node-banner');
      return el ? el.getBoundingClientRect().height : 0;
    });
    assert.ok(header < 0.5 * size.height, `the node header is ${header}px tall`);
    await stop();
  }

  // =======================================================================
  // 9. Item C: the drawing register is back, as a Drawings tab in P&ID.
  // =======================================================================
  const drawings = sample('drawings.hazw');
  await start(drawings);
  await click('//header//button[normalize-space()="P&ID"]');
  await click('//*[@role="tab" or self::button][normalize-space()="Drawings"]');
  await driver.wait(until.elementLocated(By.css('.pid-drawings')), 5000);
  await shot('9-drawings-tab');
  await stop();

  // =======================================================================
  // 10. Item D: the recommendation column is not squeezed at 1024 wide.
  // =======================================================================
  const reg = sample('registers.hazw');
  await start(reg, { width: 1024, height: 768 });
  await toolsView('Registers & SCE');
  const rec = await driver.executeScript(() => {
    const cells = [...document.querySelectorAll('.rec-col')];
    return {
      count: cells.length,
      min: Math.min(...cells.map((c) => c.getBoundingClientRect().width)),
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.ok(rec.count >= 1, 'the recommendation column is there');
  assert.ok(rec.min >= 220, `recommendation column is ${rec.min}px wide at 1024`);
  await shot('10-registers-1024');
  await stop();

  // =======================================================================
  // 11. Excel export -> import gives the same causes and sub-rows, no extra columns.
  // =======================================================================
  const round = sample('roundtrip.hazw');
  await start(round);
  await driver.wait(until.elementLocated(By.css('tbody tr[data-scenario]')), 20000);
  const firstCause = (await subRows())[0];
  await focusIn((await rowsOf(firstCause.cause)).at(-1).scenario, 'Consequence');
  await chord2(Key.CONTROL, Key.SHIFT, Key.ENTER);
  await pause();
  await type('Operator exposed during manual drain', Key.ENTER);
  await pause();
  await type(Key.ESCAPE);
  await addCauseBox();
  await type('Third cause with one consequence', Key.ENTER);
  await pause();
  await type('Minor spill', Key.ENTER);
  await pause();
  await type(Key.ESCAPE);
  await blur();
  const expected = outlineFromRecords(await liveRecords());
  const key = Object.keys(expected)[0];
  assert.equal(expected[key][0].consequences.length, 3, 'the sample cause has three consequences now');
  await click('//header//button[normalize-space()="Report"]');
  const xlsx = join(folder, 'roundtrip.xlsx');
  await answerSaveBox(xlsx);
  await click(button('Export Excel (.xlsx)'));
  await driver.wait(() => existsSync(xlsx), 30000, 'the workbook is written');
  await pause(800);
  const zip = unzipSync(readFileSync(xlsx));
  const sheetsXml = Object.keys(zip).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const shared = zip['xl/sharedStrings.xml'] ? strFromU8(zip['xl/sharedStrings.xml']) : '';
  const allText = shared + sheetsXml.map((n) => strFromU8(zip[n])).join('');
  assert.doesNotMatch(allText, /<t>Cause Ref<\/t>/, 'no "Cause Ref" column on HAZOP sheet');
  assert.doesNotMatch(allText, /<t>LOPA Notes<\/t>/, 'no "LOPA Notes" column on HAZOP sheet');
  assert.equal(
    (allText.match(/Level transmitter LT-101 reads low/g) ?? []).length,
    1,
    'the cause is written once, as a merged cell',
  );
  assert.ok(sheetsXml.some((n) => /<mergeCell ref=/.test(strFromU8(zip[n]))), 'the workbook has merged cause cells');
  if (shots) copyFileSync(xlsx, join(shots, 'roundtrip.xlsx'));
  // Import it again, through the screen.
  await click('//header//button[starts-with(normalize-space(), "File")]');
  await click('//*[normalize-space(text())="Import an existing PHA"]');
  await click(button('Choose a file…'));
  await answerFileBox(xlsx);
  await click(button('Continue'));
  await find('//h2[normalize-space()="What will come in"]', 30000);
  await driver.wait(async () => /3 causes, 5 consequences/.test(await words()), 10000, 'the preview counts causes and consequences');
  await shot('11-import-preview');
  const back = join(folder, 'roundtrip-back.hazw');
  await answerSaveBox(back);
  await click(button('Create study'));
  await driver.wait(until.elementLocated(By.css('tbody tr[data-scenario]')), 30000);
  await pause(800);
  const backRecs = await liveRecords();
  const got = outlineFromRecords(backRecs);
  assert.deepEqual(got, expected, 'the same causes and the same sub-rows come back');
  const hazopSetup = JSON.parse(backRecs.find((r) => r.id === 'setup:hazop').detail);
  const names = hazopSetup.columns.map((c) => c.name);
  assert.ok(!names.includes('Cause Ref') && !names.includes('LOPA Notes'), `no helper columns came in: ${names}`);
  await shot('11-reimported');
  await stop();

  // =======================================================================
  // 12. A v3 study (before sub-rows) upgrades: data kept, backup written first.
  // =======================================================================
  const old = join(folder, 'old-v3.hazw');
  copyFileSync(resolve('tests/fixtures/v3-grouped.hazw'), old);
  const v3 = {
    scenarios: query(old, "SELECT id, text, detail, extra_values FROM record WHERE kind='scenario' ORDER BY id"),
    links: query(old, "SELECT id, parent, item FROM record WHERE kind='link' ORDER BY id"),
    lopa: query(old, "SELECT id, extra_values FROM record WHERE kind='lopa'"),
  };
  assert.equal(query(old, 'PRAGMA user_version')[0].user_version, 3, 'the fixture is a v3 file');
  assert.equal(v3.scenarios.length, 5);
  const listing = readdirSync(folder);
  await start(old);
  await driver.wait(until.elementLocated(By.css('tbody tr[data-scenario]')), 20000);
  await pause(800);
  await shot('12-upgraded');
  // The screen agrees while open.
  await goDeviation('drum high level');
  const liveUpgraded = await liveRecords();
  const groupedLive = liveUpgraded.find((r) => r.kind === 'cause' && r.text === 'Outlet valve LV-101 fails closed');
  assert.ok(groupedLive, 'grouped cause exists after upgrade');
  assert.equal((await rowsOf(groupedLive.id)).length, 2, 'the grouped cause shows two sub-rows');
  assert.equal((await rowsOf(groupedLive.id)).filter((r) => r.causeBox !== null).length, 1);
  assert.ok(
    await driver.executeScript(() => [...document.querySelectorAll('.lopa-pill')].some((p) => /^LOPA:/.test(p.textContent ?? ''))),
    'the LOPA pill is still linked to its sub-row',
  );
  await click('//header//button[normalize-space()="LOPA"]');
  await driver.wait(until.elementLocated(By.css('nav .lopa-link')), 5000);
  assert.ok((await driver.findElements(By.css('nav .lopa-link'))).length >= 1, 'the LOPA sheet is still listed');
  await stop();

  const backups = readdirSync(folder).filter((f) => !listing.includes(f) && !/-wal$|-shm$|-journal$/.test(f));
  assert.ok(backups.length >= 1, `a backup was written beside the study: ${readdirSync(folder)}`);
  const backup = join(folder, backups.find((f) => f.endsWith('.hazw')) ?? backups[0]);
  assert.equal(query(backup, 'PRAGMA user_version')[0].user_version, 3, 'the backup is the untouched v3 file');
  assert.equal(query(old, 'PRAGMA user_version')[0].user_version, 4, 'the study is now v4');
  const after = {
    scenarios: query(old, "SELECT id, parent, text, detail, extra_values FROM record WHERE kind='scenario' ORDER BY id"),
    links: query(old, "SELECT id, parent, item FROM record WHERE kind='link' ORDER BY id"),
    lopa: query(old, "SELECT id, extra_values FROM record WHERE kind='lopa'"),
    causes: query(old, "SELECT id, parent, text FROM record WHERE kind='cause' ORDER BY parent, position"),
  };
  assert.deepEqual(
    after.scenarios.map((s) => s.id),
    v3.scenarios.map((s) => s.id),
    'every scenario id is kept',
  );
  assert.deepEqual(after.links, v3.links, 'every safeguard and recommendation link is kept');
  assert.deepEqual(after.lopa, v3.lopa, 'the LOPA sheet still points at its scenario');
  for (const s of v3.scenarios) {
    const n = after.scenarios.find((x) => x.id === s.id);
    const ov = values(s);
    const nv = values(n);
    for (const k of Object.keys(ov).filter((k) => k.startsWith('risk.'))) assert.equal(nv[k], ov[k], `${k} kept`);
    assert.equal(n.detail, s.detail, 'consequence kept');
    assert.equal(n.text, '', 'cause wording moved off the scenario');
    assert.equal(nv['cause.group'], undefined, 'cause.group is retired');
    const parent = after.causes.find((c) => c.id === n.parent);
    assert.ok(parent, 'each scenario sits under a cause');
    assert.equal(parent.text, s.text, 'the cause holds the wording');
  }
  assert.equal(after.causes.length, 4, 'the two grouped rows became one cause; same wording without a group stays two');
  const grouped = after.causes.find((c) => c.text === 'Outlet valve LV-101 fails closed');
  assert.equal(after.scenarios.filter((s) => s.parent === grouped.id).length, 2);
  assert.equal(query(old, "SELECT COUNT(*) AS n FROM history")[0].n, 0, 'undo history is cleared');

  console.log('Sub-rows / merge-audit app test passed');
} catch (error) {
  await shot('failed').catch(() => {});
  console.error(((await words().catch(() => '')) ?? '').slice(0, 2000));
  throw error;
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  if (!process.env.KEEP) rmSync(folder, { recursive: true, force: true });
}
