// Exercises the newer v2/v2.2 screens and release-audit fixes (B1, B4, B5, L1)
// in the compiled desktop app through tauri-driver.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder, By, Key, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-new-screens-'));
const sample = (name) => {
  const file = join(folder, name);
  execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', file]);
  return file;
};
const study = sample('new-screens.hazw');

const driverProcess = spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const pause = (ms = 400) => driver.sleep(ms);
const findCss = (css, timeout = 20000) => driver.wait(until.elementLocated(By.css(css)), timeout);
const findXpath = (xpath, timeout = 20000) => driver.wait(until.elementLocated(By.xpath(xpath)), timeout);
const clickXpath = async (xpath) => (await findXpath(xpath)).click();
const type = (...keys) =>
  driver
    .actions()
    .sendKeys(...keys)
    .perform();
const chord = (modifier, key) => driver.actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const chordShift = (modifier, key) =>
  driver
    .actions()
    .keyDown(modifier)
    .keyDown(Key.SHIFT)
    .sendKeys(key)
    .keyUp(Key.SHIFT)
    .keyUp(modifier)
    .perform();
const blurActive = () =>
  driver.executeScript(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

/** Navigates to a screen via Ctrl+K command palette. */
const openViaCommands = async (query, waitCss) => {
  await blurActive();
  await pause(150);
  await chord(Key.CONTROL, 'k');
  await findCss('dialog.commands input, .commands input');
  await type(query, Key.ENTER);
  await findCss(waitCss);
  await pause(300);
};

/** Clears a buffered field, types `text` rapidly, blurs to commit, and asserts exact persistence. */
const rapidTypeAndVerify = async (css, text, label) => {
  const el = await findCss(css);
  await driver.executeScript((node) => {
    node.scrollIntoView({ block: 'center' });
    node.focus();
  }, el);
  await chord(Key.CONTROL, 'a');
  await type(Key.BACK_SPACE);
  await type(text);
  const liveVal = await driver.executeScript((sel) => document.querySelector(sel)?.value ?? '', css);
  assert.equal(liveVal, text, `${label}: live value while typing must match exactly`);
  await blurActive();
  await pause(450);
  const savedVal = await driver.executeScript((sel) => document.querySelector(sel)?.value ?? '', css);
  assert.equal(savedVal, text, `${label}: committed value after blur must match exactly`);
};

/** Inserts "xyz" into the middle of "AAAABBBB" (index 4) and asserts no cursor jump on commit. */
const midWordInsertAndVerify = async (css, label) => {
  const el = await findCss(css);
  await driver.executeScript((node) => {
    node.scrollIntoView({ block: 'center' });
    node.focus();
  }, el);
  await chord(Key.CONTROL, 'a');
  await type(Key.BACK_SPACE);
  await type('AAAABBBB');
  await type(Key.ARROW_LEFT, Key.ARROW_LEFT, Key.ARROW_LEFT, Key.ARROW_LEFT);
  await type('xyz');
  await blurActive();
  await pause(450);
  const savedVal = await driver.executeScript((sel) => document.querySelector(sel)?.value ?? '', css);
  assert.equal(savedVal, 'AAAAxyzBBBB', `${label}: mid-word insertion must not jump cursor`);
};

try {
  await new Promise((r) => setTimeout(r, 1000));
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities({ browserName: 'wry', 'tauri:options': { application: exe, args: [study] } })
    .build();
  await driver.manage().window().setRect({ width: 1360, height: 860 });
  await findCss('tbody textarea');
  await pause(400);

  // =========================================================================
  // 1. B4 (Single-step Undo during active session) & L1 (No overbroad "Compliant" label)
  // =========================================================================
  const nodeCount = () => driver.executeScript(() => document.querySelectorAll('.tree [data-node]').length);
  const initialNodes = await nodeCount();
  assert.ok(initialNodes >= 1, 'sample study has at least one node');

  // Start a workshop session in SessionStampBar
  await (await findCss('.session-start-btn')).click();
  await findCss('.session-popover');
  await clickXpath('//div[contains(@class, "session-popover")]//button[contains(normalize-space(), "Start & Stamp Nodes")]');
  await findCss('.session-pill.active');
  await pause(350);

  // L1: Verify Attendance / Session popover (still open after starting) does NOT label nodes "Compliant"
  await findCss('.session-popover .session-popover-body');
  const popoverText = await driver.executeScript(() => document.querySelector('.session-popover')?.innerText ?? '');
  assert.doesNotMatch(popoverText, /\bcompliant\b/i, 'L1: session attendance popover must not claim OSHA "Compliant"');
  await (await findCss('button[aria-label="Close session popover"]')).click();
  await pause(200);

  // L1: Verify SessionStampBar itself does NOT label nodes "Compliant"
  const barText = await driver.executeScript(() => document.querySelector('.session-stamp-bar')?.innerText ?? '');
  assert.doesNotMatch(barText, /\bcompliant\b/i, 'L1: session stamp bar must not claim OSHA "Compliant"');

  // L1: Verify Daily summary dialog does NOT label nodes "Compliant"
  await clickXpath('//div[contains(@class, "session-stamp-bar")]//button[contains(normalize-space(), "Daily summary")]');
  await findCss('dialog.daily-wrapup-dialog');
  const wrapUpText = await driver.executeScript(() => document.querySelector('dialog.daily-wrapup-dialog')?.innerText ?? '');
  assert.doesNotMatch(wrapUpText, /\bcompliant\b/i, 'L1: daily summary must not claim OSHA "Compliant"');
  await (await findCss('button[aria-label="Close Daily Wrap-Up"]')).click();
  await pause(250);

  // B4: Add a new node during active session, then press Ctrl+Z ONCE
  await clickXpath('//nav//button[contains(., "Add node")]');
  await clickXpath('//button[@role="menuitem"][1]');
  await driver.wait(async () => (await nodeCount()) === initialNodes + 1, 10000);
  await pause(300);
  const undoTitle = await driver.executeScript(
    () => [...document.querySelectorAll('header button')].find((b) => b.textContent?.trim() === 'Undo')?.getAttribute('title') ?? '',
  );
  assert.notEqual(undoTitle, 'edit sessions', 'B4: Undo stack top must not be hijacked by "edit sessions"');
  await blurActive();
  await chord(Key.CONTROL, 'z');
  await driver.wait(async () => (await nodeCount()) === initialNodes, 10000);
  assert.equal(await nodeCount(), initialNodes, 'B4: first Ctrl+Z immediately removes the newly added node');
  await shot('b4-l1-passed');

  // =========================================================================
  // 2. B5 (Unified Parking Lot: Ctrl+Shift+N -> Ctrl+Shift+Q PSI Drawer)
  // =========================================================================
  const parkingTitle = 'Verify PSV-401 relief valve sizing calc';
  await blurActive();
  await pause(150);
  await chordShift(Key.CONTROL, 'n');
  await findCss('#quick-pl-text');
  await (await findCss('#quick-pl-text')).sendKeys(parkingTitle);
  await (await findCss('#quick-pl-owner')).sendKeys('Priya Rao');
  await clickXpath('//dialog[@open]//button[normalize-space()="Add item"]');
  await driver.wait(async () => (await driver.findElements(By.css('#quick-pl-text'))).length === 0, 10000);
  await pause(350);

  // Open unified PSI / Parking Lot Drawer with Ctrl+Shift+Q and assert item is present
  await blurActive();
  await chordShift(Key.CONTROL, 'q');
  await findCss('aside.psi-drawer');
  await pause(300);
  const drawerText = await driver.executeScript(() => document.querySelector('aside.psi-drawer')?.innerText ?? '');
  assert.ok(drawerText.includes(parkingTitle), `B5: PSI Drawer must show item added via Ctrl+Shift+N ("${parkingTitle}")`);
  assert.ok(drawerText.includes('Priya Rao'), 'B5: PSI Drawer must show owner from Quick Parking Lot');
  await shot('b5-passed');
  await (await findCss('button[aria-label="Close Parking Lot Drawer"]')).click();
  await pause(250);

  // =========================================================================
  // 3. B1 (Buffered typing & mid-word insertion across 5 newer screens)
  // =========================================================================

  // 3a. Bowtie screen (via Ctrl+K)
  await openViaCommands('Go to Bowtie', '.bowtie-screen');
  await clickXpath('//div[contains(@class, "bowtie-screen")]//button[contains(normalize-space(), "New blank Bowtie")]');
  await findCss('input.bowtie-title-input');
  await rapidTypeAndVerify('input.bowtie-title-input', 'Boiler start up', 'Bowtie diagram name');
  await midWordInsertAndVerify('input.bowtie-title-input', 'Bowtie diagram name');
  await shot('b1-bowtie');

  // 3b. Methodologies / What-If screen (via Ctrl+K)
  await openViaCommands('Go to Risk Assessments', '.meth-screen');
  await clickXpath('//button[contains(@class, "meth-starter-card") and .//*[contains(normalize-space(), "What-If")]]');
  await findCss('input.meth-group-name');
  if ((await driver.findElements(By.css('textarea.meth-cell-text'))).length === 0) {
    await clickXpath('//div[contains(@class, "meth-group-actions")]//button[starts-with(normalize-space(), "+ Add")]');
  }
  await findCss('textarea.meth-cell-text');
  await rapidTypeAndVerify(
    'textarea.meth-cell-text',
    'What if the cooling water pump stops during the reaction',
    'What-If question cell',
  );
  await midWordInsertAndVerify('input.meth-group-name', 'What-If group name');
  await shot('b1-methodologies');

  // 3c. Checklists screen (via Ctrl+K)
  await openViaCommands('Go to Checklists', '.chk-screen');
  if ((await driver.findElements(By.css('input[id^="ev-"]'))).length === 0) {
    await clickXpath('//div[contains(@class, "chk-screen")]//button[contains(normalize-space(), "Human Factors")]');
  }
  await findCss('input[id^="ev-"]');
  await rapidTypeAndVerify('input[id^="ev-"]', 'P&ID 400 rev 3 verified in field', 'Checklist evidence');
  await midWordInsertAndVerify('input[id^="notes-"]', 'Checklist notes');
  await shot('b1-checklists');

  // 3d. Projects screen (via Tools menu)
  await clickXpath('//header//button[starts-with(normalize-space(), "Tools")]');
  await clickXpath('//button[@role="menuitem"][normalize-space()="Project"]');
  await findCss('.projects-screen #proj-name');
  await rapidTypeAndVerify('#proj-name', 'Boiler start up', 'Project name');
  await midWordInsertAndVerify('#proj-client', 'Project client');
  await shot('b1-projects');

  // 3e. Revalidation screen (via Tools menu)
  await clickXpath('//header//button[starts-with(normalize-space(), "Tools")]');
  await clickXpath('//button[@role="menuitem"][normalize-space()="Revalidation & MOC"]');
  await findCss('.rev-screen #rev-facilitator');
  await rapidTypeAndVerify('#rev-facilitator', 'Priya Rao', 'Revalidation facilitator');
  await midWordInsertAndVerify('#rev-baseline-label', 'Revalidation baseline label');
  await shot('b1-revalidation');

  console.log('New screens & release-audit E2E test passed (B1, B4, B5, L1).');
} catch (error) {
  await shot('failed').catch(() => {});
  const text = await driver?.executeScript(() => document.body.innerText).catch(() => '');
  console.error((text ?? '').slice(0, 2000));
  throw error;
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  rmSync(folder, { recursive: true, force: true });
}
