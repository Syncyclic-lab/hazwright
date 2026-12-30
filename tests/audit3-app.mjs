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

  // Task 3 (C3): Holding / pressing arrow keys through a rating column must navigate, NEVER change ratings!
  const snapshotRatings = async () =>
    js(() =>
      [...document.querySelectorAll('tbody.cause-group tr[data-scenario]')].map((tr) =>
        [...tr.querySelectorAll('input.level-entry')].map((inp) => ({
          cell: inp.getAttribute('data-cell'),
          value: inp.value,
        })),
      ),
    );
  const ratingsBefore = await snapshotRatings();
  assert.equal(ratingsBefore.length, 3, 'Task 3: expected 3 rows of ratings');

  // Click row a's consequence cell -> Right (lands on 1st severity box) -> Down -> Down (row 3) -> Tab (2nd box in row 3)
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
  await driver.actions().sendKeys(Key.TAB).perform();
  await pause(250);

  const ratingsAfterArrows = await snapshotRatings();
  assert.deepEqual(
    ratingsAfterArrows,
    ratingsBefore,
    `Task 3 (C3): arrow navigation + Tab must NEVER mutate ratings!\nBefore: ${JSON.stringify(ratingsBefore)}\nAfter:  ${JSON.stringify(ratingsAfterArrows)}`,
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
    activeInfo.cell.endsWith(':s:saf_pub'),
    `Task 3 (C3): after Tab from row 3 first severity box, focus must be on second severity box (:s:saf_pub), got ${JSON.stringify(activeInfo)}`,
  );

  // Verify Up/Down keeps the same box position within the rating cell (frequency stays on frequency)
  const row3Freq = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="risk:before"] input[data-cell$=":l"]'),
  );
  await row3Freq.click();
  await pause(120);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(120);
  await driver.actions().sendKeys(Key.ARROW_UP).perform();
  await pause(150);
  const upCell = await js(() => document.activeElement?.getAttribute('data-cell') ?? '');
  assert.ok(upCell.endsWith(':l'), `Task 3 (C3): ArrowUp from Frequency must stay on Frequency (:l), got "${upCell}"`);
  assert.deepEqual(await snapshotRatings(), ratingsBefore, 'Task 3 (C3): ArrowUp from Frequency must not change ratings');

  // Verify Alt+ArrowDown still opens the rating dropdown list, and Escape closes it cleanly
  await chord(Key.ALT, Key.ARROW_DOWN);
  await pause(150);
  const expanded = await js(() => document.activeElement?.getAttribute('aria-expanded'));
  assert.equal(expanded, 'true', 'Task 3 (C3): Alt+ArrowDown must open the rating level list');
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(120);
  await shot('01-task3-arrow-nav-safe');
  console.log('PASS Task 3 (C3): arrow keys navigate across rating columns without changing any rating');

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
  await pause(400);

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
  await pause(300);
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 10000);
  await pause(250);

  const afterRoundTrip = await getConsInfo(2);
  assert.equal(afterRoundTrip?.value, rowBInitial.value, `Task 1 (C1): consequence must persist after Enter/Tab/LOPA round-trip (got "${afterRoundTrip?.value?.slice(0, 60)}")`);
  assert.equal(afterRoundTrip?.dirty, false, 'Task 1 (C1): cell must not be dirty after round-trip');

  // Second check (C1): type in row 3 consequence, leave it, edit again, then Ctrl+Z twice and Ctrl+Y twice.
  const editCons = async (suffix) => {
    const box = await driver.findElement(By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="consequence"] [data-cell-box]'));
    await js((el) => el.scrollIntoView({ block: 'center' }), box);
    await pause(100);
    await driver.actions().doubleClick(box).perform();
    await pause(150);
    const ta = await driver.findElement(By.css('tbody.cause-group:nth-of-type(2) tr[data-scenario] td[data-col="consequence"] textarea'));
    await ta.sendKeys(suffix, Key.TAB);
    await pause(300);
  };
  await editCons(' EDIT1');
  const val1 = (await getConsInfo(2))?.value;
  assert.ok(val1?.endsWith('EDIT1'), `Task 1: expected EDIT1 saved (got "${val1?.slice(-20)}")`);
  await editCons(' EDIT2');
  const val2 = (await getConsInfo(2))?.value;
  assert.ok(val2?.endsWith('EDIT1 EDIT2'), `Task 1: expected EDIT1 EDIT2 saved (got "${val2?.slice(-20)}")`);

  // Undo twice (blur first by clicking header label so global Ctrl+Z triggers)
  await driver.findElement(By.css('header.bar strong')).click();
  await pause(150);
  await chord(Key.CONTROL, 'z');
  await pause(350);
  assert.equal((await getConsInfo(2))?.value, val1, 'Task 1: 1st Ctrl+Z must show val1');
  await chord(Key.CONTROL, 'z');
  await pause(350);
  assert.equal((await getConsInfo(2))?.value, rowBInitial.value, 'Task 1: 2nd Ctrl+Z must show pasted text');

  // Redo twice
  await chord(Key.CONTROL, 'y');
  await pause(350);
  assert.equal((await getConsInfo(2))?.value, val1, 'Task 1: 1st Ctrl+Y must restore val1');
  await chord(Key.CONTROL, 'y');
  await pause(350);
  assert.equal((await getConsInfo(2))?.value, val2, 'Task 1: 2nd Ctrl+Y must restore val2');

  // Undo the 3 edits (EDIT2, EDIT1, paste) so wide study returns cleanly to original state
  for (let i = 0; i < 3; i++) {
    await chord(Key.CONTROL, 'z');
    await pause(300);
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
  await pause(300);
  const confirmDialogText = await js(() => document.querySelector('dialog[open]')?.textContent ?? '');
  assert.ok(
    confirmDialogText.includes('This changes the cause wording for all 2 consequences.'),
    `Task 2 (C2): pasting new cause wording onto a 2-consequence cause must ask confirmation (got "${confirmDialogText}")`,
  );
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Cancel"]')).click();
  await pause(200);
  await shot('02-task1-task2-verified');
  console.log('PASS Task 1 (C1) & Task 2 (C2): cell sync, Undo/Redo, non-destructive paste, and shared-cause confirm verified');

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
  await pause(250);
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

  // Task 4 (C4): Closing the study (File -> Start screen) must stop LAN Share and invalidate old tokens
  await driver.findElement(By.xpath('//header//button[starts-with(normalize-space(),"File")]')).click();
  await pause(200);
  await driver.findElement(By.xpath('//*[@role="menu"]//button[contains(normalize-space(),"Start screen")]')).click();
  await pause(600);

  let closedBlocked = false;
  try {
    const afterClose = await fetch(`${localUrl}/api/state`, { headers: { Authorization: `Bearer ${guestTok}` } });
    closedBlocked = afterClose.status === 401;
  } catch {
    // Connection refused because LAN HTTP server shut down cleanly on study close
    closedBlocked = true;
  }
  assert.ok(closedBlocked, 'Task 4 (C4): Closing study must stop LAN Share so old guest tokens fail/401');
  console.log('PASS Task 4 (C4): Closing study stops LAN Share and invalidates guest sessions');

  console.log('ALL AUDIT-3 E2E CHECKS PASSED');
} catch (err) {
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
