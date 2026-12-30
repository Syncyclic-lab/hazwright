// Drives the real program through an import: choose a file, check, create.
// It types into the file boxes with xdotool, so this test runs on Linux only.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder, By, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-import-'));
const sample = (name) => resolve('crates/hazwright-import/tests/fixtures', name);

const driverProcess = spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const find = (xpath) => driver.wait(until.elementLocated(By.xpath(xpath)), 20000);
const click = async (xpath) => (await find(xpath)).click();
const button = (name) => `//button[normalize-space()="${name}"]`;
const words = () => driver.executeScript(() => document.body.innerText);
const values = () => driver.executeScript(() => [...document.querySelectorAll('tbody textarea')].map((t) => t.value));
const xdotool = (...args) => execFileSync('xdotool', args);
/** Types a path into the file box that has just opened, and accepts it. */
const answer = async (path) => {
  await driver.sleep(1500);
  // With no window manager under xvfb, the box has to be given the keyboard.
  xdotool('search', '--sync', '--onlyvisible', '--name', '^(Open|Save) File$', 'windowfocus', '--sync');
  xdotool('key', 'ctrl+l', 'ctrl+a');
  xdotool('type', '--delay', '5', path);
  await driver.sleep(500);
  xdotool('key', 'Return');
  await driver.sleep(500);
};

/** Picks the file and the standard templates, and waits for what was understood. */
const choose = async (file) => {
  await click(button('Choose a file…'));
  await answer(file);
  await click('//input[@type="radio" and @value="equipment"]');
  await click('//input[@type="radio" and @value="harm"]');
  await click('//input[@type="radio" and @value="factor"]'); // how to write LOPA numbers
  await click(button('Continue'));
  await find('//h2[normalize-space()="What will come in"]');
};

try {
  await new Promise((r) => setTimeout(r, 1000));
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities({ browserName: 'wry', 'tauri:options': { application: exe } })
    .build();
  await driver.manage().window().setRect({ width: 1360, height: 860 });

  // An Excel export, from the start screen.
  const study = join(folder, 'Unit 1 update.hazw');
  await find(button('Import an existing PHA…'));
  await click(button('Import an existing PHA…'));
  await shot('1-choose');
  await choose(sample('worksheet.xlsx'));
  await driver.wait(async () => /2 nodes, 3 deviations, 4 causes, 4 consequences, 6 safeguards, 2 recommendations/.test(await words()), 10000);
  assert.match(await words(), /2 nodes, 3 deviations, 4 causes, 4 consequences, 6 safeguards, 2 recommendations/);
  assert.match(await words(), /match(es)? no level of the matrix/);
  await shot('2-check');

  // The rating that matched nothing is given a level by hand.
  const level = await find('//select[@aria-label="Level for Severity Very bad"]');
  await level.findElement(By.xpath('option[starts-with(normalize-space(), "5 ")]')).click();
  await driver.wait(async () => !/match(es)? no level/.test(await words()), 10000);
  await driver.executeScript(() => document.querySelector('.ratings').scrollIntoView());
  await shot('3-ratings-and-preview');

  await click(button('Create study'));
  await answer(study);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
  await driver.sleep(500);
  assert.ok((await values()).includes('Pump P-101 stops'));
  assert.match(await words(), /Imported 4 causes, 4 consequences/);
  assert.match(await words(), /Possible Causes/i, 'the headings are the file’s own');
  assert.ok(existsSync(study));
  const report = readFileSync(join(folder, 'Unit 1 update import report.txt'), 'utf8');
  assert.match(report, /NOT in the study/);
  await shot('4-study');

  // An Open-PHA study, from inside a study.
  const second = join(folder, 'Reactor update.hazw');
  await click('//summary[normalize-space()="File"] | //button[starts-with(normalize-space(), "File")]');
  await click('//*[normalize-space(text())="Import an existing PHA"]');
  await choose(sample('made-up.opha'));
  await driver.wait(async () => /1 LOPA sheet/.test(await words()), 10000);
  assert.match(await words(), /1 LOPA sheet/);
  await shot('5-open-pha');
  await click(button('Create study'));
  await answer(second);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
  await driver.sleep(500);
  assert.ok((await values()).includes('Cooling fails'));
  await shot('6-open-pha-study');

  console.log('Import app test passed.');
} catch (error) {
  await shot('failed').catch(() => {});
  console.error((await words().catch(() => '')).slice(0, 2000));
  throw error;
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  rmSync(folder, { recursive: true, force: true });
}
