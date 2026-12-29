// Drives the LOPA screen in the real program: from a HAZOP cause to a result.
// Runs like tests/app.mjs: node tests/lopa-app.mjs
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
  await driver.wait(until.elementLocated(By.css('header .views')), 20000);
};
const pause = () => driver.sleep(500);
const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const button = (name) => driver.findElement(By.xpath(`//button[normalize-space()="${name}"]`));
const click = async (name) => {
  await button(name).click();
  await pause();
};
const pick = async (selector, text) => {
  const select = await driver.findElement(By.css(selector));
  await select.findElement(By.xpath(`.//option[contains(., "${text}")]`)).click();
  await pause();
};
const box = (label) => driver.findElement(By.css(`main [aria-label="${label}"]`));
const fill = async (element, text) => {
  await element.clear();
  await element.sendKeys(text, Key.TAB);
  await pause();
};
const answer = () => driver.findElement(By.css('.answer strong')).getText();
const page = () => driver.findElement(By.css('.app')).getText();

try {
  await new Promise((r) => setTimeout(r, 1000));
  await start();
  await click('LOPA');
  await shot('lopa-empty');

  // Start from a cause: its words and safeguards come over, unticked.
  await pick('.lopa-new select', 'High level');
  assert.equal(await answer(), 'Not finished');
  await pick('.fields select:not(.usual)', 'Catastrophic');
  await fill(await box('How often, per year'), '0.1');
  assert.match(await answer(), /Short/);
  const layers = await driver.findElements(By.css('[aria-label="Layer"]'));
  assert.ok(layers.length >= 1, 'the safeguards are listed');
  await shot('lopa-short');

  // A layer earns no credit until it has a PFD and every check is ticked.
  const before = await answer();
  await fill((await driver.findElements(By.css('main [aria-label="PFD"]')))[0], '0.01');
  assert.equal(await answer(), before);
  const ticks = await driver.findElements(By.css('tbody tr.uncounted:first-child .checks input'));
  assert.equal(ticks.length, 4);
  for (let i = 0; i < 4; i++) {
    await (await driver.findElements(By.css('.checks input')))[i].click();
    await pause();
  }
  assert.notEqual(await answer(), before);

  // Add usual layers until the target is met.
  for (const name of ['Relief valve', 'Dike or bund']) {
    await pick('select[aria-label="Add a layer"]', name);
    const all = await driver.findElements(By.css('.checks'));
    const inputs = await all[all.length - 1].findElements(By.css('input'));
    for (let i = 0; i < inputs.length; i++) {
      await driver.executeScript(
        (n) => [...document.querySelectorAll('.checks')].at(-1).querySelectorAll('input')[n].click(),
        i,
      );
      await pause();
    }
  }
  await driver.executeScript(() => document.querySelector('.lopa').scrollTo(0, 0));
  assert.equal(await answer(), 'Meets the target');
  await shot('lopa-met');
  await driver.executeScript(() => document.querySelector('.lopa').scrollTo(0, 9999));
  await shot('lopa-bottom');

  // The team's own box, set up once, shows on the sheet.
  await click('LOPA setup');
  await driver.findElement(By.xpath('//summary[contains(., "Our own boxes on every sheet")]')).click();
  await pause();
  await shot('lopa-setup');
  const name = await driver.findElement(By.css('[aria-label="New column name"]'));
  await name.sendKeys('Action owner', Key.ENTER);
  await pause();
  await click('LOPA');
  await fill(await box('Action owner'), 'Sam');

  // Everything is still there after closing the program.
  await driver.quit();
  execFileSync('pkill', ['-9', '-x', 'hazwright']);
} catch (error) {
  if (!String(error.message).includes('pkill')) {
    await shot('lopa-failed');
    if (driver) console.log(await page().catch(() => ''));
    throw error;
  }
}
try {
  await new Promise((r) => setTimeout(r, 1000));
  await start();
  await click('LOPA');
  assert.equal(await answer(), 'Meets the target');
  assert.equal(await (await box('Action owner')).getAttribute('value'), 'Sam');
  console.log('LOPA app test passed');
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
}
