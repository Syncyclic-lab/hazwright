// Audit-3 real-input E2E regression suite (Windows WebView2 + Linux tauri-driver).
// Uses the realistic `wide` study (6x8 matrix, 5 categories, 4 ranks D/C/B/A, 300-char nodes,
// 80-word multi-consequence rows) and strictly real WebDriver inputs (never dispatchEvent).
//
// Usage:
//   node tests/audit3-app.mjs [path-to-hazwright]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { Builder, By, Key, until } from 'selenium-webdriver';

const windows = process.platform === 'win32';
const exe = resolve(process.argv[2] ?? (windows ? 'target/release/hazwright.exe' : 'target/release/hazwright'));
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-audit3-'));
const study = join(folder, 'wide.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'wide', '--', study]);

const driverProcess = windows
  ? spawn(process.env.NATIVE_DRIVER ?? 'msedgedriver.exe', ['--port=4444'], { stdio: 'ignore' })
  : spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (ms = 300) => driver.sleep(ms);
const kill = () => {
  try {
    if (windows) execFileSync('taskkill', ['/F', '/IM', 'hazwright.exe'], { stdio: 'ignore' });
    else execFileSync('pkill', ['-9', '-x', 'hazwright']);
  } catch {
    // already closed
  }
};

const launchWindows = async (file) => {
  spawn(exe, [file], { stdio: 'ignore' });
  for (let waited = 0; waited < 60000; waited += 100) {
    const pages = await fetch('http://127.0.0.1:9222/json/list')
      .then((r) => r.json())
      .catch(() => []);
    if (pages.some((p) => p.type === 'page')) return;
    await sleep(100);
  }
  throw new Error('Hazwright did not open its WebView2 debugging port on 127.0.0.1:9222');
};

const start = async (file = study) => {
  if (windows) await launchWindows(file);
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities(
      windows
        ? { browserName: 'webview2', 'ms:edgeOptions': { debuggerAddress: '127.0.0.1:9222' } }
        : { browserName: 'wry', 'tauri:options': { application: exe, args: [file] } },
    )
    .build();
  await driver.wait(until.elementLocated(By.css('header.bar')), 30000);
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 30000);
};

const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};

const js = (fn, ...args) => driver.executeScript(fn, ...args);
const chord = (...keys) => {
  const act = driver.actions();
  const mods = keys.slice(0, -1);
  const key = keys[keys.length - 1];
  for (const m of mods) act.keyDown(m);
  act.sendKeys(key);
  for (const m of [...mods].reverse()) act.keyUp(m);
  return act.perform();
};

try {
  await start();
  await pause(300);

  // Task 0: Verify the wide study opens cleanly with 3 consequence rows.
  const rowCount = await js(() => document.querySelectorAll('tbody.cause-group tr[data-scenario]').length);
  assert.equal(rowCount, 3, `Task 0: expected 3 consequence rows in wide study (got ${rowCount})`);
  await shot('00-wide-study-loaded');
  console.log('PASS Task 0: wide study opened with 3 consequence rows');

  // Task 3 (C3) + Task 12 (H8): Compact 5-category summary chips keep rows compact (<160px) and arrow keys NEVER change ratings!
  const snapshotRatings = async () =>
    js(() =>
      [...document.querySelectorAll('tbody.cause-group tr[data-scenario]')].map((tr) =>
        [...tr.querySelectorAll('button[data-compact-risk="true"], input.level-entry')].map((el) => ({
          cell: el.getAttribute('data-cell'),
          value: el instanceof HTMLInputElement ? el.value : (el.textContent ?? '').trim(),
        })),
      ),
    );
  const ratingsBefore = await snapshotRatings();
  assert.equal(ratingsBefore.length, 3, 'Task 3: expected 3 rows of ratings');
  const compactChipCount = await js(() => document.querySelectorAll('button[data-compact-risk="true"]').length);
  assert.ok(compactChipCount >= 6, `Task 12 (H8): expected >=6 compact 5-category chips on wide study (got ${compactChipCount})`);

  // Click row a's consequence cell -> Right (lands on compact Before safeguards chip) -> Down -> Down (row 3) -> Up -> Tab
  const rowAConsCell = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] [data-cell-box]'),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), rowAConsCell);
  await pause(120);
  await rowAConsCell.click();
  await pause(150);
  await driver.actions().sendKeys(Key.ARROW_RIGHT).perform();
  await pause(150);
  await driver.actions().sendKeys(Key.ARROW_DOWN).perform();
  await pause(150);
  await driver.actions().sendKeys(Key.ARROW_DOWN).perform();
  await pause(150);
  await driver.actions().sendKeys(Key.ARROW_UP).perform();
  await pause(150);
  await driver.actions().sendKeys(Key.ARROW_DOWN).perform();
  await pause(150);

  const ratingsAfterArrows = await snapshotRatings();
  assert.deepEqual(
    ratingsAfterArrows,
    ratingsBefore,
    `Task 3 (C3): arrow navigation must NEVER mutate ratings!\nBefore: ${JSON.stringify(ratingsBefore)}\nAfter:  ${JSON.stringify(ratingsAfterArrows)}`,
  );

  const activeInfo = await js(() => {
    const el = document.activeElement;
    const rows = [...document.querySelectorAll('tbody.cause-group tr[data-scenario]')];
    const row = el?.closest('tr[data-scenario]');
    return {
      rowIndex: row ? rows.indexOf(row) : -1,
      cell: el?.getAttribute('data-cell') ?? '',
      tag: el?.tagName ?? '',
    };
  });
  assert.equal(activeInfo.rowIndex, 2, `Task 3 (C3): focus must land in row 3 (index 2), got ${JSON.stringify(activeInfo)}`);
  assert.ok(
    activeInfo.cell.endsWith(':risk:before'),
    `Task 3 (C3): focus must land on row 3 Before safeguards chip (:risk:before), got ${JSON.stringify(activeInfo)}`,
  );

  // Open row 3's 5-category popover via Enter, check all 5 full category labels + Frequency, test Alt+ArrowDown and Escape!
  await driver.actions().sendKeys(Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.css('.risk-categories-popover')), 5000);
  await pause(150);
  const popBoxes = await js(() =>
    [...document.querySelectorAll('.risk-categories-popover .level-box .caption')].map((el) => el.textContent?.trim()),
  );
  assert.equal(popBoxes.length, 6, `Task 12 (H8): category popover must show 5 categories + Frequency (got ${JSON.stringify(popBoxes)})`);
  await shot('01-task12-5cat-popover');

  // Alt+ArrowDown inside popover opens the level list, Escape closes list, second Escape closes popover without changing ratings
  await chord(Key.ALT, Key.ARROW_DOWN);
  await driver.wait(
    () => js(() => document.activeElement?.getAttribute('aria-expanded') === 'true'),
    5000,
    'Task 3 (C3): Alt+ArrowDown must open the rating level list inside category popover',
  );
  const expanded = await js(() => document.activeElement?.getAttribute('aria-expanded'));
  assert.equal(expanded, 'true', 'Task 3 (C3): Alt+ArrowDown must open the rating level list inside category popover');
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(120);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(
    () => js(() => !document.querySelector('.risk-categories-popover')),
    5000,
    'Task 3 (C3): Escape must close category popover',
  );
  assert.deepEqual(await snapshotRatings(), ratingsBefore, 'Task 3 (C3): opening/navigating category popover must not mutate ratings');

  // Task 12 (H8): Switch to an unrated deviation, add a fresh unrated row, and assert height < 160px!
  await driver.findElement(By.xpath('//nav//button[contains(@class,"tree-deviation")][.//span[normalize-space()="High level"]]')).click();
  await driver.wait(
    () =>
      js(
        () =>
          document.querySelectorAll('tbody.cause-group tr[data-scenario]').length === 0 &&
          Boolean(document.querySelector('tbody.add-cause-body textarea[aria-label="Add cause"]')),
      ),
    10000,
    'Task 12 (H8): High level deviation did not load empty worksheet',
  );
  await driver.findElement(By.css('tbody.add-cause-body textarea[aria-label="Add cause"]')).click();
  await pause(120);
  await driver.actions().sendKeys('Level transmitter drift', Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 10000);
  await pause(200);
  const unratedRowHeight = await js(() => {
    const tr = document.querySelector('tbody.cause-group tr[data-scenario]');
    return tr ? Math.round(tr.getBoundingClientRect().height) : 999;
  });
  assert.ok(
    unratedRowHeight < 160,
    `Task 12 (H8): unrated 5-category row must be < 160px tall (got ${unratedRowHeight}px)`,
  );
  await driver.findElement(By.css('header.bar strong')).click();
  await pause(120);
  await chord(Key.CONTROL, 'z');
  await driver.wait(
    () => js(() => document.querySelectorAll('tbody.cause-group tr[data-scenario]').length === 0),
    10000,
    'Task 12 (H8): Ctrl+Z did not undo added unrated row',
  );
  await driver.findElement(By.xpath('//nav//button[contains(@class,"tree-deviation")][.//span[normalize-space()="High pressure"]]')).click();
  await driver.wait(
    () => js(() => document.querySelectorAll('tbody.cause-group tr[data-scenario]').length === 3),
    10000,
    'Task 12 (H8): High pressure deviation did not reload 3 consequence rows',
  );
  await pause(200);
  console.log(`PASS Task 3 (C3) & Task 12 (H8): arrow navigation safe and unrated 5-category row is ${unratedRowHeight}px (<160px)`);

  // Task 1 (C1) + Task 2 (C2): Paste cell & proceeding from unrated row b onto rated row 3 must:
  // (a) display row b's text immediately with no data-dirty (C1), AND
  // (b) NEVER erase row 3's existing ratings (C2)!
  const getConsInfo = async (rowIndex) =>
    js((idx) => {
      const rows = document.querySelectorAll('tbody.cause-group tr[data-scenario]');
      const ta = rows[idx]?.querySelector('td[data-col="consequence"] textarea');
      return ta ? { value: ta.value, dirty: ta.hasAttribute('data-dirty') } : null;
    }, rowIndex);

  const rowBInitial = await getConsInfo(1);
  assert.ok(rowBInitial && rowBInitial.value.includes('Continued accumulation'), 'Task 1: row b consequence must exist');
  const row3Initial = await getConsInfo(2);
  assert.ok(row3Initial, 'Task 1: row 3 consequence must exist');

  // Click row b consequence cell -> Ctrl+Shift+C
  const rowBCell = await driver.findElement(By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(2) td[data-col="consequence"] [data-cell-box]'));
  await js((el) => el.scrollIntoView({ block: 'center' }), rowBCell);
  await pause(120);
  await rowBCell.click();
  await pause(200);
  await chord(Key.CONTROL, Key.SHIFT, 'c');
  await pause(250);

  // Click last row (row 3) consequence cell -> Ctrl+Shift+V
  const lastRowCell = await driver.findElement(By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="consequence"] [data-cell-box]'));
  await js((el) => el.scrollIntoView({ block: 'center' }), lastRowCell);
  await pause(120);
  await lastRowCell.click();
  await pause(200);
  await chord(Key.CONTROL, Key.SHIFT, 'v');
  await driver.wait(
    async () => {
      const info = await getConsInfo(2);
      return info?.value === rowBInitial.value && info?.dirty === false;
    },
    10000,
    `Task 1 (C1): pasted consequence text must show immediately (expected "${rowBInitial.value.slice(0, 60)}")`,
  );

  const afterPaste = await getConsInfo(2);
  assert.equal(afterPaste?.value, rowBInitial.value, `Task 1 (C1): pasted consequence text must show immediately (got "${afterPaste?.value?.slice(0, 60)}")`);
  assert.equal(afterPaste?.dirty, false, 'Task 1 (C1): pasted cell must not remain data-dirty');

  // Task 2 (C2): Row 3's ratings must still be intact after pasting from unrated row b!
  assert.deepEqual(
    (await snapshotRatings())[2],
    ratingsBefore[2],
    'Task 2 (C2): pasting from unrated row b must NOT erase row 3 ratings',
  );

  // Press Enter, Tab, switch to LOPA and back, and confirm text still matches (not overwritten with old text!)
  await driver.actions().sendKeys(Key.ENTER).perform();
  await pause(150);
  await driver.actions().sendKeys(Key.TAB).perform();
  await pause(250);
  await driver.findElement(By.xpath('//header//button[normalize-space()="LOPA"]')).click();
  await driver.wait(() => js(() => !document.querySelector('table.sheet')), 10000, 'Task 1 (C1): did not switch to LOPA view');
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(
    () => js(() => document.querySelectorAll('tbody.cause-group tr[data-scenario]').length === 3),
    10000,
    'Task 1 (C1): HAZOP sheet did not reload 3 consequence rows after LOPA round-trip',
  );

  const afterRoundTrip = await getConsInfo(2);
  assert.equal(afterRoundTrip?.value, rowBInitial.value, `Task 1 (C1): consequence must persist after Enter/Tab/LOPA round-trip (got "${afterRoundTrip?.value?.slice(0, 60)}")`);
  assert.equal(afterRoundTrip?.dirty, false, 'Task 1 (C1): cell must not be dirty after round-trip');

  // Second check (C1): type in row 3 consequence, leave it, edit again, then Ctrl+Z twice and Ctrl+Y twice.
  const editCons = async (suffix, expectedEnding) => {
    const box = await driver.findElement(By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="consequence"] [data-cell-box]'));
    await js((el) => el.scrollIntoView({ block: 'center' }), box);
    await pause(100);
    await driver.actions().doubleClick(box).perform();
    await pause(150);
    const ta = await driver.findElement(By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="consequence"] textarea'));
    await ta.sendKeys(suffix, Key.TAB);
    await driver.wait(
      async () => {
        const info = await getConsInfo(2);
        return Boolean(info && info.value.endsWith(expectedEnding) && info.dirty === false);
      },
      10000,
      `Task 1: expected ${expectedEnding} saved`,
    );
  };
  await editCons(' EDIT1', 'EDIT1');
  const val1 = (await getConsInfo(2))?.value;
  assert.ok(val1?.endsWith('EDIT1'), `Task 1: expected EDIT1 saved (got "${val1?.slice(-20)}")`);
  await editCons(' EDIT2', 'EDIT1 EDIT2');
  const val2 = (await getConsInfo(2))?.value;
  assert.ok(val2?.endsWith('EDIT1 EDIT2'), `Task 1: expected EDIT1 EDIT2 saved (got "${val2?.slice(-20)}")`);

  // Undo twice (blur first by clicking header label so global Ctrl+Z triggers)
  await driver.findElement(By.css('header.bar strong')).click();
  await pause(150);
  await chord(Key.CONTROL, 'z');
  await driver.wait(
    async () => (await getConsInfo(2))?.value === val1,
    10000,
    'Task 1: 1st Ctrl+Z must show val1',
  );
  assert.equal((await getConsInfo(2))?.value, val1, 'Task 1: 1st Ctrl+Z must show val1');
  await chord(Key.CONTROL, 'z');
  await driver.wait(
    async () => (await getConsInfo(2))?.value === rowBInitial.value,
    10000,
    'Task 1: 2nd Ctrl+Z must show pasted text',
  );
  assert.equal((await getConsInfo(2))?.value, rowBInitial.value, 'Task 1: 2nd Ctrl+Z must show pasted text');

  // Redo twice
  await chord(Key.CONTROL, 'y');
  await driver.wait(
    async () => (await getConsInfo(2))?.value === val1,
    10000,
    'Task 1: 1st Ctrl+Y must restore val1',
  );
  assert.equal((await getConsInfo(2))?.value, val1, 'Task 1: 1st Ctrl+Y must restore val1');
  await chord(Key.CONTROL, 'y');
  await driver.wait(
    async () => (await getConsInfo(2))?.value === val2,
    10000,
    'Task 1: 2nd Ctrl+Y must restore val2',
  );
  assert.equal((await getConsInfo(2))?.value, val2, 'Task 1: 2nd Ctrl+Y must restore val2');

  // Undo the 3 edits (EDIT2, EDIT1, paste) so wide study returns cleanly to original state
  for (const expectedAfterUndo of [val1, rowBInitial.value, row3Initial.value]) {
    await chord(Key.CONTROL, 'z');
    await driver.wait(
      async () => (await getConsInfo(2))?.value === expectedAfterUndo,
      10000,
      'Task 1: cleanup Ctrl+Z did not restore expected consequence value',
    );
  }

  // Task 2 (C2): Copying Cause 2's cause cell and pasting onto multi-consequence Cause 1 must prompt confirmation!
  const cause2Cell = await driver.findElement(By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="cause"] [data-cell-box]'));
  await js((el) => el.scrollIntoView({ block: 'center' }), cause2Cell);
  await pause(120);
  await cause2Cell.click();
  await pause(150);
  await chord(Key.CONTROL, Key.SHIFT, 'c');
  await pause(200);
  const cause1Cell = await driver.findElement(By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="cause"] [data-cell-box]'));
  await js((el) => el.scrollIntoView({ block: 'center' }), cause1Cell);
  await pause(120);
  await cause1Cell.click();
  await pause(150);
  await chord(Key.CONTROL, Key.SHIFT, 'v');
  await driver.wait(
    until.elementLocated(By.css('dialog[open]')),
    10000,
    'Task 2 (C2): pasting new cause wording onto a 2-consequence cause must ask confirmation',
  );
  const confirmDialogText = await js(() => document.querySelector('dialog[open]')?.textContent ?? '');
  assert.ok(
    confirmDialogText.includes('This changes the cause wording for all 2 consequences.'),
    `Task 2 (C2): pasting new cause wording onto a 2-consequence cause must ask confirmation (got "${confirmDialogText}")`,
  );
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Cancel"]')).click();
  await driver.wait(
    () => js(() => !document.querySelector('dialog[open]')),
    10000,
    'Task 2 (C2): Cancel did not close confirmation dialog',
  );
  await shot('02-task1-task2-verified');
  console.log('PASS Task 1 (C1) & Task 2 (C2): cell sync, Undo/Redo, non-destructive paste, and shared-cause confirm verified');

  // Task 9 (H5): Editing design conditions in Study setup -> Prep work writes to the real node field shown on HAZOP sheet!
  await driver.findElement(By.xpath('//header//button[normalize-space()="Study setup"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Study setup"] button')), 10000);
  await driver.findElement(By.xpath('//nav[@aria-label="Study setup"]//button[contains(normalize-space(),"Prep work")]')).click();
  await driver.wait(until.elementLocated(By.css('input[aria-label="Node 1 design conditions"]')), 10000);
  const condInput = await driver.findElement(By.css('input[aria-label="Node 1 design conditions"]'));
  await js((el) => el.scrollIntoView({ block: 'center' }), condInput);
  await pause(120);
  await condInput.click();
  await chord(Key.CONTROL, 'a');
  await condInput.sendKeys('230 psig / 135 F (PrepVerified)', Key.TAB);
  await driver.wait(
    () => js(() => document.querySelector('input[aria-label="Node 1 design conditions"]')?.defaultValue === '230 psig / 135 F (PrepVerified)'),
    10000,
    'Task 9 (H5): Prep work conditions edit did not commit',
  );

  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 10000);
  const readNodeBanner = () =>
    js(() => {
      const header = document.querySelector('section.sheet-wrap header, .node-banner, header.node');
      return (header?.textContent ?? '') + ' ' + [...document.querySelectorAll('.node-banner input, .node-banner textarea, header.node input, header.node textarea')].map((el) => el.value).join(' ');
    });
  await driver.wait(
    async () => (await readNodeBanner()).includes('230 psig / 135 F (PrepVerified)'),
    10000,
    'Task 9 (H5): Prep work conditions edit must appear in the real node header on HAZOP sheet',
  );
  const nodeBannerText = await readNodeBanner();
  assert.ok(
    nodeBannerText.includes('230 psig / 135 F (PrepVerified)'),
    `Task 9 (H5): Prep work conditions edit must appear in the real node header on HAZOP sheet (got "${nodeBannerText.slice(0, 260)}")`,
  );
  console.log('PASS Task 9 (H5): Prep work writes directly to the real node field shown on the HAZOP sheet');

  // Task 10 (H6): Quality screen banner asks which ranks need a recommendation; ticking B flags B-rated row with no rec!
  await driver.findElement(By.xpath('//header//button[starts-with(normalize-space(),"Tools")]')).click();
  const qualityMenuItem = await driver.wait(
    until.elementLocated(By.xpath('//*[@role="menu"]//button[contains(normalize-space(),"Quality")]')),
    10000,
  );
  await qualityMenuItem.click();
  await driver.wait(until.elementLocated(By.css('[data-testid="quality-rank-banner"]')), 10000);
  const rankBannerText = await driver.findElement(By.css('[data-testid="quality-rank-banner"]')).getText();
  assert.ok(
    rankBannerText.includes('Tell Hazwright which ranks need a recommendation'),
    `Task 10 (H6): Quality banner title missing (got "${rankBannerText}")`,
  );
  const rankBBox = await driver.findElement(By.css('input[aria-label="Rank B needs a recommendation"]'));
  assert.equal(await rankBBox.isSelected(), false, 'Task 10 (H6): Rank B should not be ticked under default heuristic before saving');
  await rankBBox.click();
  await pause(150);
  await driver.findElement(By.xpath('//section[@data-testid="quality-rank-banner"]//button[normalize-space()="Save rank requirements"]')).click();
  await driver.wait(
    () => js(() => !document.querySelector('[data-testid="quality-rank-banner"]')),
    10000,
    'Task 10 (H6): Rank requirements banner must disappear after saving all ranks',
  );
  const isFlaggedForB = () =>
    js(() => {
      const txt = document.querySelector('.quality-screen')?.textContent ?? '';
      return txt.includes('High-risk cause has no recommendation') || txt.includes('requires a recommendation') || txt.includes('Rank B');
    });
  await driver.wait(
    isFlaggedForB,
    10000,
    'Task 10 (H6): Saving Rank B as requiring a recommendation must flag the B-rated row with no recommendation',
  );
  const flaggedForB = await isFlaggedForB();
  assert.ok(flaggedForB, 'Task 10 (H6): Saving Rank B as requiring a recommendation must flag the B-rated row with no recommendation');
  await shot('04-task10-quality-rank-b-flagged');
  console.log('PASS Task 10 (H6): Quality rank banner saves per-rank requirements and flags B-rated row');

  // Task 11 (H7, M1, M2): Upload a landscape P&ID PDF, open Room View at 1280x720, and verify header <60px, all 8 matrix rows fit, and drawing fits at 100%!
  const pidDoc = await PDFDocument.create();
  const pidPage = pidDoc.addPage([792, 540]);
  const pidFont = await pidDoc.embedFont(StandardFonts.HelveticaBold);
  pidPage.drawRectangle({ x: 24, y: 24, width: 744, height: 492, borderColor: rgb(0.1, 0.15, 0.25), borderWidth: 2 });
  pidPage.drawText('UNIT 400 DEPROPANIZER P&ID — WIDE FIT TEST', { x: 48, y: 486, size: 15, font: pidFont, color: rgb(0.08, 0.12, 0.2) });
  const widePidPath = join(folder, 'DWG-400-PID-01.pdf');
  writeFileSync(widePidPath, await pidDoc.save());

  await driver.findElement(By.xpath('//header//button[normalize-space()="P&ID"]')).click();
  await driver.wait(until.elementLocated(By.css('.pid-studio')), 15000);
  await pause(250);
  await js(() => {
    const inp = document.querySelector('.pid-studio input[type="file"][multiple]');
    if (inp) inp.hidden = false;
  });
  await driver.findElement(By.css('.pid-studio input[type="file"][multiple]')).sendKeys(widePidPath);
  await driver.wait(
    () => js(() => (document.querySelector('.pid-studio')?.textContent ?? '').includes('DWG-400-PID-01.pdf')),
    15000,
    'Task 11: P&ID Studio must load uploaded PDF drawing',
  );
  await pause(400);

  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 10000);
  await pause(250);

  const mainHandle = await driver.getWindowHandle();
  const roomToggleBtn = await driver.findElement(By.xpath('//header//button[normalize-space()="Room view"]'));
  await roomToggleBtn.click();
  let roomHandle = '';
  for (let i = 0; i < 40; i++) {
    const handles = await driver.getAllWindowHandles();
    const found = handles.find((h) => h !== mainHandle);
    if (found) {
      roomHandle = found;
      break;
    }
    await pause(150);
  }
  assert.ok(roomHandle, 'Task 11: Room view window must open');
  await driver.switchTo().window(roomHandle);
  await driver.manage().window().setRect({ width: 1280, height: 720 });
  await driver.wait(until.elementLocated(By.css('.room > header')), 15000);
  await pause(400);

  // M1: Room header height must stay strictly < 60px even with 300-char node name
  const roomHeaderHeight = await js(() => Math.round(document.querySelector('.room > header')?.getBoundingClientRect().height ?? 999));
  assert.ok(roomHeaderHeight < 60, `Task 11 (M1): Room header must be < 60px at 1280x720 (got ${roomHeaderHeight}px)`);

  // H7 (Matrix layout): All 8 rows must fit inside the matrix panel at 1280x720
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Matrix"]')).click();
  await driver.wait(until.elementLocated(By.css('.room-matrix-table tbody tr')), 10000);
  await pause(300);
  const checkMatrixFits = async (label) => {
    const fit = await js(() => {
      const panel = document.querySelector('.room-matrix-panel');
      const rows = [...document.querySelectorAll('.room-matrix-table tbody tr')];
      if (!panel || !rows.length) return { count: 0, fits: false, overflow: 999 };
      const pr = panel.getBoundingClientRect();
      const last = rows[rows.length - 1].getBoundingClientRect();
      return {
        count: rows.length,
        fits: last.bottom <= pr.bottom + 2,
        overflow: Math.round(last.bottom - pr.bottom),
      };
    });
    assert.equal(fit.count, 8, `Task 11 (H7 ${label}): expected 8 matrix rows, got ${fit.count}`);
    assert.ok(fit.fits, `Task 11 (H7 ${label}): all 8 matrix rows must fit inside panel at 1280x720 (overflow=${fit.overflow}px)`);
  };
  await checkMatrixFits('Matrix');
  await shot('05-task11-room-matrix-1280x720');

  // H7 (Split + Matrix layout): All 8 rows must STILL fit inside the split matrix panel at 1280x720
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Split + Matrix"]')).click();
  await driver.wait(until.elementLocated(By.css('.room-matrix-table tbody tr')), 10000);
  await pause(300);
  await checkMatrixFits('Split + Matrix');
  await shot('06-task11-room-split-matrix-1280x720');

  // M2 (P&ID layout): Entire drawing page must fit inside .room-pid-stage at 100% zoom!
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="P&ID"]')).click();
  await driver.wait(
    () =>
      js(() => {
        const c = document.querySelector('.room-pid-canvas-wrap canvas');
        return Boolean(c && c.width > 10 && c.height > 10);
      }),
    15000,
    'Task 11 (M2): P&ID canvas must render in Room view',
  );
  await pause(350);
  const pidFit = await js(() => {
    const stage = document.querySelector('.room-pid-stage');
    const wrap = document.querySelector('.room-pid-canvas-wrap');
    if (!stage || !wrap) return { ok: false, detail: 'missing elements' };
    const sr = stage.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    return {
      ok: wr.width <= sr.width + 2 && wr.height <= sr.height + 2 && wr.top >= sr.top - 2 && wr.bottom <= sr.bottom + 2,
      stage: { w: Math.round(sr.width), h: Math.round(sr.height) },
      wrap: { w: Math.round(wr.width), h: Math.round(wr.height) },
    };
  });
  assert.ok(pidFit.ok, `Task 11 (M2): P&ID drawing page must fit completely inside stage at 100% (${JSON.stringify(pidFit)})`);
  await shot('07-task11-room-pid-fit-1280x720');

  // Reset Room view layout back to Sheet so persisted layout does not affect later runs
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Sheet"]')).click();
  await pause(150);

  // Switch back to main window and toggle Room view closed
  await driver.switchTo().window(mainHandle);
  await driver.findElement(By.xpath('//header//button[normalize-space()="Room view"]')).click();
  await pause(300);
  console.log(`PASS Task 11 (H7, M1, M2): Room header ${roomHeaderHeight}px (<60px), 8-row matrix & 100% P&ID fit at 1280x720`);

  // Task 6 (C6): Two-way cell locking between Scribe & Guest + strict cellKey validation
  await driver.wait(until.elementLocated(By.css('footer.statusbar button.lan-share-btn')), 10000);
  await driver.findElement(By.css('footer.statusbar button.lan-share-btn')).click();
  await driver.wait(until.elementLocated(By.css('[data-testid="lan-share-dialog"]')), 10000);
  const trustBanner = await driver.findElement(By.css('.lan-trust-banner')).getText();
  assert.ok(
    trustBanner.includes('Use on a trusted network. Traffic is not encrypted.'),
    `Task 5 (M7): LAN dialog must display trust notice (got "${trustBanner}")`,
  );
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Start hosting on LAN"]')).click();
  await driver.wait(until.elementLocated(By.css('[data-testid="lan-pin"]')), 10000);
  const localUrl = (await driver.findElement(By.css('[data-testid="lan-local-url"]')).getText()).trim();
  const pin = (await driver.findElement(By.css('[data-testid="lan-pin"]')).getText()).trim();

  const joinResp = await fetch(`${localUrl}/api/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Remote Lead', pin }),
  });
  assert.equal(joinResp.status, 200, 'Task 6: guest join must succeed');
  const { token: guestTok } = await joinResp.json();

  await driver.wait(
    () => js(() => (document.querySelector('[data-testid="lan-clients"]')?.textContent ?? '').includes('Remote Lead')),
    10000,
    'Task 6: Remote Lead must appear in LAN clients list',
  );
  await driver
    .findElement(
      By.xpath('//div[@data-testid="lan-clients"]//li[.//strong[normalize-space()="Remote Lead"]]//button[normalize-space()="Give control"]'),
    )
    .click();
  await driver.wait(
    () => js(() => (document.querySelector('[data-testid="lan-control-badge"]')?.textContent ?? '').includes('Control: Remote Lead')),
    10000,
    'Task 6: Remote Lead must become active controller',
  );
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Close"]')).click();
  await pause(250);

  // Discover row 1 scenario ID from DOM
  const row1ScenarioId = await js(
    () => document.querySelector('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1)')?.getAttribute('data-scenario') ?? '',
  );
  assert.ok(row1ScenarioId, 'Task 6: row 1 scenario ID must be present');
  const consCellKey = `${row1ScenarioId}:detail`;

  // 6a: Guest locks row 1 consequence -> Scribe sees lock indicator and cannot enter edit mode
  const guestLock = await fetch(`${localUrl}/api/lock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestTok}` },
    body: JSON.stringify({ cellKey: consCellKey }),
  });
  assert.equal(guestLock.status, 200, 'Task 6 (C6): guest must acquire lock on row 1 consequence');

  await driver.wait(
    () =>
      js(
        () =>
          document.querySelector(
            'tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] .cell-lan-lock',
          )?.textContent ?? '',
      ).then((txt) => txt.includes('Remote Lead')),
    10000,
    'Task 6 (C6): Scribe worksheet must show lock badge for guest-locked cell',
  );
  await shot('03-task6-guest-lock-on-scribe');

  const lockedConsBox = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] [data-cell-box]'),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), lockedConsBox);
  await pause(120);
  await driver.actions().doubleClick(lockedConsBox).perform();
  await driver.wait(
    () => js(() => (document.body.textContent ?? '').includes('Being edited by Remote Lead')),
    10000,
    'Task 6 (C6): Scribe must be informed who holds the cell lock',
  );
  const blockedState = await js(() => {
    const td = document.querySelector('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"]');
    return {
      focusedTag: document.activeElement?.tagName ?? '',
      isTextareaFocused: document.activeElement === td?.querySelector('textarea'),
      bodyText: document.body.textContent ?? '',
    };
  });
  assert.equal(blockedState.isTextareaFocused, false, 'Task 6 (C6): Scribe double-click on guest-locked cell must NOT enter edit mode');
  assert.ok(
    blockedState.bodyText.includes('Being edited by Remote Lead'),
    'Task 6 (C6): Scribe must be informed who holds the cell lock',
  );

  // Guest releases lock
  const guestUnlock = await fetch(`${localUrl}/api/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestTok}` },
    body: JSON.stringify({ cellKey: consCellKey }),
  });
  assert.equal(guestUnlock.status, 200, 'Task 6 (C6): guest unlock must succeed');
  await driver.wait(
    () =>
      js(
        () =>
          !document.querySelector(
            'tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] .cell-lan-lock',
          ),
      ),
    10000,
    'Task 6 (C6): lock badge must clear after guest unlocks cell',
  );

  // 6b: Scribe starts editing row 1 consequence -> Guest /api/lock & /api/edit must return 409 Conflict!
  await driver.actions().doubleClick(lockedConsBox).perform();
  await pause(300);
  let scribeLockSeen = false;
  for (let i = 0; i < 15; i++) {
    const st = await fetch(`${localUrl}/api/state`, { headers: { Authorization: `Bearer ${guestTok}` } }).then((r) => r.json());
    if (st.scribeCell === consCellKey) {
      scribeLockSeen = true;
      break;
    }
    await pause(150);
  }
  assert.ok(scribeLockSeen, `Task 6 (C6): LAN hub must receive scribeCell=${consCellKey} while Scribe edits`);

  const conflictLock = await fetch(`${localUrl}/api/lock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestTok}` },
    body: JSON.stringify({ cellKey: consCellKey }),
  });
  assert.equal(conflictLock.status, 409, 'Task 6 (C6): Guest /api/lock on scribe-edited cell must return 409 Conflict');

  const conflictEdit = await fetch(`${localUrl}/api/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestTok}` },
    body: JSON.stringify({
      cellKey: consCellKey,
      action: { do: 'setText', id: row1ScenarioId, field: 'detail', value: 'Should be blocked by scribe lock' },
    }),
  });
  assert.equal(conflictEdit.status, 409, 'Task 6 (C6): Guest /api/edit on scribe-edited cell must return 409 Conflict');

  // 6c: Mismatched cellKey must return 400 Bad Request
  const badKeyEdit = await fetch(`${localUrl}/api/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestTok}` },
    body: JSON.stringify({
      cellKey: 'wrong:cell',
      action: { do: 'setText', id: row1ScenarioId, field: 'detail', value: 'Should fail cellKey validation' },
    }),
  });
  assert.equal(badKeyEdit.status, 400, 'Task 6 (C6): Mismatched cellKey must be rejected with 400 Bad Request');

  // Scribe exits cell cleanly
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(200);
  console.log('PASS Task 6 (C6): Two-way Scribe/Guest cell locking and strict cellKey matching verified');

  // Task 13 (M3): Report Builder inserts new block immediately after currently open section, opens it, and scrolls it into view
  await driver.findElement(By.xpath('//header//button[normalize-space()="Report"]')).click();
  await driver.wait(until.elementLocated(By.css('li[data-section-id="matrix"]')), 10000);
  await pause(200);
  await driver.findElement(By.css('li[data-section-id="matrix"] summary')).click();
  await driver.wait(
    until.elementLocated(By.css('li[data-section-id="matrix"] details[open]')),
    10000,
    'Task 13 (M3): Risk matrix section must be open before inserting',
  );
  const matrixIsOpen = await js(() => Boolean(document.querySelector('li[data-section-id="matrix"] details[open]')));
  assert.equal(matrixIsOpen, true, 'Task 13 (M3): Risk matrix section must be open before inserting');
  await driver.findElement(By.xpath('//button[normalize-space()="+ Text"]')).click();
  const readInsertedAfterMatrix = () =>
    js(() => {
      const items = [...document.querySelectorAll('.report-sections li[data-section-id]')];
      const mIdx = items.findIndex((el) => el.getAttribute('data-section-id') === 'matrix');
      const next = mIdx >= 0 ? items[mIdx + 1] : null;
      if (!next) return { ok: false };
      const details = next.querySelector('details');
      const rect = next.getBoundingClientRect();
      return {
        ok: true,
        id: next.getAttribute('data-section-id') ?? '',
        kind: next.getAttribute('data-section-kind') ?? '',
        open: Boolean(details?.hasAttribute('open')),
        visible: rect.top >= -4 && rect.top < window.innerHeight,
        top: Math.round(rect.top),
        vh: window.innerHeight,
      };
    });
  await driver.wait(
    async () => {
      const check = await readInsertedAfterMatrix();
      return check.ok && check.kind === 'text' && check.open && check.visible;
    },
    10000,
    'Task 13 (M3): + Text must insert directly after the open Risk matrix section, auto-open, and scroll into view',
  );
  const insertedCheck = await readInsertedAfterMatrix();
  assert.ok(insertedCheck.ok && insertedCheck.kind === 'text', `Task 13 (M3): inserted text block missing (${JSON.stringify(insertedCheck)})`);
  assert.equal(insertedCheck.open, true, `Task 13 (M3): newly inserted text block must auto-open (${JSON.stringify(insertedCheck)})`);
  assert.equal(insertedCheck.visible, true, `Task 13 (M3): newly inserted text block must be scrolled into view (${JSON.stringify(insertedCheck)})`);
  await shot('08-task13-report-insert-after');
  console.log('PASS Task 13 (M3): Report Builder inserts + Text directly after open Risk matrix, opens it, and scrolls into view');

  // Task 14 (M5) part 1: Author a custom Quality formula rule -> auto-trusted & persisted across study reopen
  const openQuality = async () => {
    const toolsBtn = await driver.wait(
      until.elementLocated(By.xpath('//header[contains(@class,"bar")]//button[starts-with(normalize-space(),"Tools")]')),
      10000,
    );
    await toolsBtn.click();
    const qualityItem = await driver.wait(
      until.elementLocated(By.xpath('//*[@role="menu"]//button[contains(normalize-space(),"Quality")]')),
      10000,
    );
    await qualityItem.click();
    await driver.wait(until.elementLocated(By.css('.quality-screen')), 10000);
    await pause(200);
  };
  await openQuality();
  const customizeBtn = await driver.wait(
    until.elementLocated(By.xpath('//button[normalize-space()="Customize checks"]')),
    10000,
  );
  await customizeBtn.click();
  const advTab = await driver.wait(
    until.elementLocated(By.xpath('//button[@role="tab" and starts-with(normalize-space(),"Advanced formulas")]')),
    10000,
  );
  await advTab.click();
  const fExprInput = await driver.wait(until.elementLocated(By.css('textarea[aria-label="Formula expression"]')), 10000);
  const fNameInput = await driver.wait(until.elementLocated(By.css('input[placeholder*="High severity needs LOPA"]')), 10000);
  await fNameInput.click();
  await fNameInput.sendKeys('Audit3 Formula Check');
  await fExprInput.click();
  await driver.actions().keyDown(Key.CONTROL).sendKeys('a').keyUp(Key.CONTROL).sendKeys(Key.BACK_SPACE).perform();
  await fExprInput.sendKeys('consequence.length > 0');
  await pause(150);
  const addFormulaBtn = await driver.wait(until.elementLocated(By.xpath('//button[normalize-space()="Add formula rule"]')), 10000);
  await addFormulaBtn.click();
  await driver.wait(
    () => js(() => (document.querySelector('.quality-screen')?.textContent ?? '').includes('Audit3 Formula Check')),
    10000,
    'Task 14 (M5): Added custom formula rule must appear and execute immediately',
  );
  const bannerAfterAuthor = await js(() => Boolean(document.querySelector('.quality-trust-banner')));
  assert.equal(bannerAfterAuthor, false, 'Task 14 (M5): Locally authored formula rule must be approved without a trust banner');

  // Task 4 (C4): Closing the study (File -> Start screen) must stop LAN Share and invalidate old tokens
  const goStartScreen = async () => {
    const fileBtn = await driver.wait(
      until.elementLocated(By.xpath('//header[contains(@class,"bar")]//button[starts-with(normalize-space(),"File")]')),
      10000,
    );
    await fileBtn.click();
    const startItem = await driver.wait(
      until.elementLocated(By.xpath('//*[@role="menu"]//button[contains(normalize-space(),"Start screen")]')),
      10000,
    );
    await startItem.click();
    await driver.wait(until.elementLocated(By.css('button.study')), 10000);
    await pause(300);
  };
  await goStartScreen();

  let closedBlocked = false;
  await driver.wait(
    async () => {
      try {
        const afterClose = await fetch(`${localUrl}/api/state`, { headers: { Authorization: `Bearer ${guestTok}` } });
        closedBlocked = afterClose.status === 401;
      } catch {
        // Connection refused because LAN HTTP server shut down cleanly on study close
        closedBlocked = true;
      }
      return closedBlocked;
    },
    10000,
    'Task 4 (C4): Closing study must stop LAN Share so old guest tokens fail/401',
  );
  assert.ok(closedBlocked, 'Task 4 (C4): Closing study must stop LAN Share so old guest tokens fail/401');
  console.log('PASS Task 4 (C4): Closing study stops LAN Share and invalidates guest sessions');

  // Task 14 (M5) part 2: Reopening the study remembers the approved formula fingerprint (no banner)
  await (await driver.wait(until.elementLocated(By.css('button.study')), 10000)).click();
  await driver.wait(until.elementLocated(By.css('table.sheet')), 10000);
  await pause(250);
  await openQuality();
  const bannerAfterReopen = await js(() => Boolean(document.querySelector('.quality-trust-banner')));
  assert.equal(bannerAfterReopen, false, 'Task 14 (M5): Reopening study with previously approved formulas must NOT re-prompt');

  // Task 14 (M5) part 3: Clearing stored approvals (simulating unseen/external study formulas) triggers approval banner, and approving clears it
  await js(() => window.localStorage.removeItem('hazwright:approved-formulas'));
  await goStartScreen();
  await (await driver.wait(until.elementLocated(By.css('button.study')), 10000)).click();
  await driver.wait(until.elementLocated(By.css('table.sheet')), 10000);
  await pause(250);
  await openQuality();
  await driver.wait(until.elementLocated(By.css('.quality-trust-banner')), 10000);
  const approveBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"quality-trust-banner")]//button[normalize-space()="Approve formula checks"]')),
    10000,
  );
  await approveBtn.click();
  await driver.wait(
    () => js(() => !document.querySelector('.quality-trust-banner')),
    10000,
    'Task 14 (M5): Clicking Approve formula checks must dismiss the banner and re-enable formulas',
  );
  const storedAfterApprove = await js(() => window.localStorage.getItem('hazwright:approved-formulas') ?? '');
  assert.ok(storedAfterApprove.includes('f1:'), `Task 14 (M5): Approved formula fingerprint must be saved in localStorage (got "${storedAfterApprove}")`);
  await shot('09-task14-quality-formula-approved');
  console.log('PASS Task 14 (M5): Formula trust approval persists across reopen and re-prompts when unseen');

  console.log('ALL AUDIT-3 E2E CHECKS PASSED');
} catch (err) {
  await shot('99-error').catch(() => {});
  console.error('AUDIT-3 E2E ERROR:', err);
  throw err;
} finally {
  kill();
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Windows may briefly keep SQLite handle open while exiting.
  }
}
