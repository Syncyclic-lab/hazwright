// Drives the LOPA screen in the real program: from a HAZOP cause to a result.
// Runs like tests/app.mjs: node tests/lopa-app.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder, By, Key, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-'));
const study = join(folder, 'test.hazw');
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
  // This driver will not scroll to reach a list's options, so bring the list into view first.
  await driver.executeScript((element) => element.scrollIntoView({ block: 'center' }), select);
  await select.findElement(By.xpath(`.//option[contains(., "${text}")]`)).click();
  await pause();
};
const box = (label) => driver.findElement(By.css(`main [aria-label="${label}"]`));
const fill = async (element, text) => {
  await element.clear();
  await element.sendKeys(text, Key.TAB);
  await pause();
};
/** Types over what is in a box. (This driver's `clear` does not reach the screen's own copy of the text.) */
const retype = async (element, text) => {
  await driver.executeScript((e) => {
    e.scrollIntoView({ block: 'center' });
    e.focus();
    e.select();
  }, element);
  await element.sendKeys(text, Key.TAB);
  await pause();
};
const answer = () => driver.findElement(By.css('.answer .verdict')).getText();
/** Is the answer still on screen? It is pinned, so it must be, however far the sheet has scrolled. */
const pinned = () =>
  driver.executeScript(() => {
    const top = document.querySelector('.answer .verdict').getBoundingClientRect().top;
    return top >= 0 && top < window.innerHeight / 3;
  });
/** Ticks every check on the last layer in the list. */
const tickLast = async () => {
  const count = await driver.executeScript(
    () => [...document.querySelectorAll('.lopa tbody tr')].at(-1).querySelectorAll('input[type=checkbox]').length,
  );
  assert.equal(count, 4);
  for (let i = 0; i < count; i++) {
    await driver.executeScript(
      (n) =>
        [...document.querySelectorAll('.lopa tbody tr')].at(-1).querySelectorAll('input[type=checkbox]')[n].click(),
      i,
    );
    await pause();
  }
};
const page = () => driver.findElement(By.css('.app')).getText();

try {
  await new Promise((r) => setTimeout(r, 1000));
  await start();
  await click('LOPA');
  await shot('lopa-empty');

  // Start from a cause: its words and safeguards come over, unticked.
  await pick('.lopa-new select', 'High level');
  assert.equal(await answer(), 'Not finished');
  await pick('select.severity', 'Catastrophic');
  const hazopCause = await (await box('What starts it')).getAttribute('value');
  assert.ok(hazopCause.trim().length > 0, 'HAZOP cause text came over');
  await pick('select[aria-label="Use a usual value"]', 'Pump or compressor stops');
  assert.equal(await (await box('What starts it')).getAttribute('value'), hazopCause, 'picking a usual value must keep the HAZOP cause wording');
  assert.equal(await (await box('How often, per year')).getAttribute('value'), '0.1', 'picking a usual value sets frequency to 0.1');
  assert.match(await answer(), /Gap: .* RRF needed/);
  assert.match(await driver.findElement(By.css('.equation')).getText(), /1\.00E-01 \/yr[\s\S]*1\.00E-05 \/yr/);
  const layers = await driver.findElements(By.css('[aria-label="Layer"]'));
  assert.ok(layers.length >= 1, 'the safeguards are listed');
  await shot('lopa-short');

  // A layer earns no credit until it has a PFD and every check is ticked.
  const before = await answer();
  await fill((await driver.findElements(By.css('main [aria-label="PFD"]')))[0], '0.01');
  assert.equal(await answer(), before);
  const ticks = () => driver.findElements(By.css('tbody tr:first-child td.check input'));
  assert.equal((await ticks()).length, 4);
  for (let i = 0; i < 4; i++) {
    await (await ticks())[i].click();
    await pause();
  }
  assert.notEqual(await answer(), before);

  // Add usual layers until the target is met.
  for (const name of ['Relief valve', 'Dike or bund']) {
    await pick('select[aria-label="Add a layer"]', name);
    await tickLast();
  }
  assert.equal(await answer(), 'Target met');
  await shot('lopa-met');
  await driver.executeScript(() => document.querySelector('.lopa').scrollTo(0, 9999));
  assert.ok(await pinned(), 'the answer stays on screen');
  await shot('lopa-bottom');

  // Going back up with the keyboard never leaves the cursor underneath the pinned sum.
  await driver.executeScript(() => document.querySelector('[aria-label="What could happen"]').focus());
  await pause();
  assert.ok(
    await driver.executeScript(
      () =>
        document.activeElement.getBoundingClientRect().top >=
        document.querySelector('.lopa-pinned').getBoundingClientRect().bottom,
    ),
    'the box being typed in is in view',
  );

  // A row's actions are behind a button, and Undo brings a removed layer back.
  const rows = () => driver.findElements(By.css('[aria-label="Layer"]'));
  const count = (await rows()).length;
  await driver.findElement(By.css('[aria-label="Actions for layer 1"]')).click();
  await click('Remove (Undo brings it back)');
  assert.equal((await rows()).length, count - 1);
  await click('Undo');
  assert.equal((await rows()).length, count);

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

  // By reduction factor the same sheet reads upside down, with the same verdict.
  await click('LOPA setup');
  await pick('select[aria-label="How numbers are written"]', 'Reduction factors');
  await shot('lopa-factor-setup');
  await click('LOPA');
  assert.equal(await answer(), 'Target met');
  assert.equal(await (await box('Once in how many years')).getAttribute('value'), '10');
  assert.match(await driver.findElement(By.css('.equation')).getText(), /1 in 10 years[\s\S]*1 in 100,000 years/);
  await driver.executeScript(() => document.querySelector('.lopa').scrollTo(0, 0));
  await shot('lopa-factor-met');
  // A factor typed here is the same layer as a PFD of one over it.
  const factor = async (at) => (await driver.findElements(By.css('main [aria-label="RRF"]')))[at];
  assert.equal(await (await factor(0)).getAttribute('value'), '100');
  await retype(await factor(0), '1');
  // textContent, because this driver's getText leaves out clipped notes.
  assert.match(await driver.executeScript(() => document.querySelector('.equation').textContent), /exactly on target/);
  await retype(await factor(2), '1');
  assert.match(await answer(), /Gap: 100× RRF needed/);
  await driver.executeScript(() => document.querySelector('.lopa').scrollTo(0, 0));
  await shot('lopa-factor-gap');
  await retype(await factor(2), '100');
  await retype(await factor(0), '100');
  await click('LOPA setup');
  await pick('select[aria-label="How numbers are written"]', 'Probabilities');
  await click('LOPA');
  assert.equal(await (await box('How often, per year')).getAttribute('value'), '0.1');
  assert.equal(await (await driver.findElements(By.css('main [aria-label="PFD"]')))[0].getAttribute('value'), '1/100');

  // Everything is still there after closing the program.
  await driver.quit();
  driver = undefined;
  if (process.platform === 'linux') {
    try {
      execFileSync('pkill', ['-9', '-x', 'hazwright']);
    } catch {
      // Already exited cleanly.
    }
  }
  await new Promise((r) => setTimeout(r, 1000));
  await start();
  await click('LOPA');
  assert.equal(await answer(), 'Target met');
  assert.equal(await (await box('Action owner')).getAttribute('value'), 'Sam');

  // On a blank LOPA sheet, picking a usual value fills in both the event name and frequency,
  // and picking another usual value right away updates both name and frequency.
  await click('New LOPA sheet');
  assert.equal(await (await box('What starts it')).getAttribute('value'), '');
  await pick('select[aria-label="Use a usual value"]', 'Pump or compressor stops');
  assert.equal(await (await box('What starts it')).getAttribute('value'), 'Pump or compressor stops');
  assert.equal(await (await box('How often, per year')).getAttribute('value'), '0.1');
  await pick('select[aria-label="Use a usual value"]', 'Control system (BPCS) loop fails');
  assert.equal(await (await box('What starts it')).getAttribute('value'), 'Control system (BPCS) loop fails');
  assert.equal(await (await box('How often, per year')).getAttribute('value'), '0.1');
  await pick('select[aria-label="Use a usual value"]', 'Relief valve opens early');
  assert.equal(await (await box('What starts it')).getAttribute('value'), 'Relief valve opens early');
  assert.equal(await (await box('How often, per year')).getAttribute('value'), '0.01');

  // Double-counted tag blocks "Target met" without changing LOPA math until justified (and Undo/Redo works).
  await pick('select.severity', 'Catastrophic');
  const addTaggedLayer = async (preset, label) => {
    const beforeCount = (await driver.findElements(By.css('main [aria-label="Layer"]'))).length;
    await pick('select[aria-label="Add a layer"]', preset);
    await driver.wait(
      async () => (await driver.findElements(By.css('main [aria-label="Layer"]'))).length === beforeCount + 1,
      5000,
    );
    const nameBoxes = await driver.findElements(By.css('main [aria-label="Layer"]'));
    await retype(nameBoxes.at(-1), label);
    await tickLast();
  };
  await addTaggedLayer('Relief valve', 'Primary relief PSV-101');
  await addTaggedLayer('Dike or bund', 'Backup relief PSV-101');
  // 0.01 * 0.01 * 0.01 = 1.00E-06 /yr <= 1.00E-05 /yr, but PSV-101 is double-counted:
  assert.equal(await answer(), 'Check independence');
  assert.match(await driver.executeScript(() => document.querySelector('.equation').textContent), /1\.00E-06 \/yr/);
  const banner = await driver.findElement(By.css('.tag-independence-banner')).getText();
  assert.match(banner, /PSV-101/);
  assert.match(banner, /double-counted/i);
  const noteInputs = await driver.findElements(By.css('main [aria-label="Why is this independent?"]'));
  assert.ok(noteInputs.length >= 1, 'inline independence justification input appears on flagged layers');
  await retype(noteInputs[0], 'Separate physical PSV-101B body on dedicated nozzle');
  assert.equal(await answer(), 'Target met');
  assert.match(
    await driver.findElement(By.css('.tag-independence-banner')).getText(),
    /Independence justified[\s\S]*Separate physical PSV-101B body on dedicated nozzle/,
  );
  // Undo removes the justification and re-blocks Target met; Redo restores Target met.
  await click('Undo');
  assert.equal(await answer(), 'Check independence');
  await click('Redo');
  assert.equal(await answer(), 'Target met');
  console.log('LOPA app test passed');
} catch (error) {
  await shot('lopa-failed').catch(() => {});
  if (driver) console.log(await page().catch(() => ''));
  throw error;
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  rmSync(folder, { recursive: true, force: true });
}
