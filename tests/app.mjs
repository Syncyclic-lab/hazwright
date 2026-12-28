// Drives the real program the way a scribe does: keyboard only.
// Runs on Linux (and Windows) through tauri-driver. See docs/lessons/08.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Builder, By, Key, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-'));
const sample = (name) => {
  const file = join(folder, name);
  execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', file]);
  return file;
};
const study = sample('test.hazw');

const driverProcess = spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const start = async (file = study) => {
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities({ browserName: 'wry', 'tauri:options': { application: exe, args: [file] } })
    .build();
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
};
const type = (...keys) =>
  driver
    .actions()
    .sendKeys(...keys)
    .perform();
const chord = (modifier, key) => driver.actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const values = () => driver.executeScript(() => [...document.querySelectorAll('tbody textarea')].map((t) => t.value));
const focused = () => driver.executeScript(() => document.activeElement.getAttribute('aria-label'));
const pause = () => driver.sleep(500);
const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const has = async (text) => (await values()).includes(text);
const addCause = () => driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
/** Ends the program without warning, as a crash would. */
const crash = async () => {
  execFileSync('pkill', ['-9', '-x', 'hazwright']);
  await driver.quit().catch(() => {});
};

try {
  await new Promise((r) => setTimeout(r, 1000));
  await start();

  // A new cause and its consequence, without the mouse.
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type('Outlet valve LV-101 fails closed', Key.ENTER);
  await pause();
  assert.equal(await focused(), 'Consequence', 'the cursor moves to the consequence');
  await type('Drum overfills', Key.ENTER);
  assert.equal(await focused(), 'Add safeguard');

  // Reuse an earlier safeguard: two letters, Down, Enter.
  await type('LS', Key.ARROW_DOWN);
  await shot('suggest');
  await type(Key.ENTER);
  await pause();
  assert.equal((await values()).filter((v) => v === 'LSHH-103 trip closes inlet valve XV-103').length, 2);

  // Undo and redo.
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal((await values()).filter((v) => v.startsWith('LSHH-103')).length, 1, 'undo removes the reuse');
  await chord(Key.CONTROL, 'y');
  await pause();
  assert.equal((await values()).filter((v) => v.startsWith('LSHH-103')).length, 2);

  // Clearing a safeguard removes it from that cause only, without an error.
  await driver.executeScript(() =>
    document.querySelectorAll('tbody tr')[1].querySelector('[aria-label="safeguard wording"]').select(),
  );
  await type(Key.BACK_SPACE, Key.ENTER);
  await pause();
  assert.equal((await values()).filter((v) => v.startsWith('LSHH-103')).length, 1);
  assert.equal((await driver.findElements(By.css('.cds--inline-notification'))).length, 0, 'no error');
  await chord(Key.CONTROL, 'z');
  await pause();

  // Escape throws away typing, and it must not come back as a recovery later.
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type('Thrown away', Key.ESCAPE);
  assert.equal(await has('Thrown away'), false);
  // Shared wording asks first, and Cancel puts the old wording back.
  await driver.executeScript(
    () =>
      document.querySelector('[aria-label="safeguard wording"]:nth-of-type(1)') &&
      [...document.querySelectorAll('[aria-label="safeguard wording"]')]
        .find((t) => t.value.startsWith('LSHH'))
        .focus(),
  );
  await type(' changed', Key.ENTER);
  await pause();
  await shot('reword');
  await type(Key.ESCAPE);
  await pause();
  assert.equal(
    (await values()).some((v) => v.includes('changed')),
    false,
    'cancel restores the wording',
  );

  // The command box finds a deviation by name.
  await chord(Key.CONTROL, 'k');
  await type('go low level', Key.ENTER);
  await pause();
  assert.equal(await has('Outlet valve LV-101 fails closed'), false);
  await chord(Key.ALT, Key.PAGE_UP);
  await pause();
  assert.equal(await has('Outlet valve LV-101 fails closed'), true);
  await shot('sheet');

  // The Room view follows the worksheet in a second window.
  const main = await driver.getWindowHandle();
  await driver.findElement(By.xpath('//button[normalize-space()="Room view"]')).click();
  await driver.wait(async () => (await driver.getAllWindowHandles()).length === 2, 10000);
  const room = (await driver.getAllWindowHandles()).find((h) => h !== main);
  await driver.switchTo().window(room);
  await driver.wait(until.elementLocated(By.css('.room .big')), 10000);
  await pause();
  assert.match(await driver.findElement(By.css('.room .big')).getText(), /Outlet valve|Level transmitter/);
  // What was recorded earlier can be looked back on, without moving the worksheet.
  assert.equal((await driver.findElements(By.css('.recorded tbody tr'))).length, 2);
  await shot('room');
  await driver.switchTo().window(main);

  // Kill the program while a cell is half typed: the text comes back.
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type('Half typed wor');
  await driver.sleep(800);
  await crash();
  await start();
  await pause();
  assert.equal(await has('Half typed wor'), true, 'half-typed text is recovered');
  assert.equal(await has('Outlet valve LV-101 fails closed'), true, 'saved work is still there');
  await shot('recovered');
  await crash();

  // Typing without a single pause is still copied to disk as it goes.
  const steady = sample('steady.hazw');
  await start(steady);
  await addCause();
  const words = 'typed steadily without any pause at all';
  const keys = driver.actions();
  for (const letter of words) keys.sendKeys(letter).pause(80);
  await keys.perform();
  await crash();
  // Nothing is left in the side file, so a backup put in this file's place stays a backup.
  assert.ok(!existsSync(`${steady}-wal`) || statSync(`${steady}-wal`).size === 0, 'the side file is empty');
  await start(steady);
  await pause();
  const kept = (await values()).find((v) => v.startsWith('typed')) ?? '';
  assert.ok(kept.length >= words.length - 8, `only "${kept}" was recovered`);
  await crash();

  // A save that fails keeps the words on screen until it works. A database rule stands
  // in for a full disk: it refuses this cause until one other change has been saved.
  const failing = sample('failing.hazw');
  const db = new DatabaseSync(failing);
  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON record
           WHEN NEW.text LIKE 'FAILSAVE%' AND (SELECT COUNT(*) FROM history) < 7
           BEGIN SELECT RAISE(ABORT, 'disk full (imitated)'); END;`);
  db.close();
  await start(failing);
  const notice = () => driver.executeScript(() => document.querySelector('.unsaved')?.textContent ?? '');
  await addCause();
  await type('FAILSAVE pump trips', Key.ENTER);
  await pause();
  assert.match(await notice(), /FAILSAVE pump trips/, 'the words are still shown');
  await driver.executeScript(() => document.querySelector('[aria-label="Design intent"]').focus());
  await type(' too', Key.ENTER);
  await pause();
  assert.match(await notice(), /FAILSAVE pump trips/, 'a later save does not hide them');
  await shot('not-saved');
  await driver.findElement(By.xpath('//button[normalize-space()="Try again"]')).click();
  await pause();
  assert.equal(await notice(), '', 'the notice goes once it is saved');
  assert.equal((await values()).filter((v) => v === 'FAILSAVE pump trips').length, 1);
  console.log('App test passed');
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
}
