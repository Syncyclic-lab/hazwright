// Drives the real program the way a scribe does: keyboard only.
// Runs on Linux (and Windows) through tauri-driver. See docs/lessons/08.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder, By, Key, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const study = join(mkdtempSync(join(tmpdir(), 'hazwright-')), 'test.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', study]);

const driverProcess = spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const start = async () => {
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities({ browserName: 'wry', 'tauri:options': { application: exe, args: [study] } })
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
  await shot('room');
  await driver.switchTo().window(main);

  // Kill the program while a cell is half typed: the text comes back.
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type('Half typed wor');
  await driver.sleep(800);
  execFileSync('pkill', ['-9', '-x', 'hazwright']);
  await driver.quit().catch(() => {});
  await start();
  await pause();
  assert.equal(await has('Half typed wor'), true, 'half-typed text is recovered');
  assert.equal(await has('Outlet valve LV-101 fails closed'), true, 'saved work is still there');
  await shot('recovered');
  console.log('App test passed');
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
}
