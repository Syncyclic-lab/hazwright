// Drives a five-year revalidation in the real program, the way a team does one: import the
// old worksheet, review its rows, load the last study, and report what changed since.
//
// It types into the file boxes with xdotool and reads the PDF with poppler, so Linux only.
// Every name and number in the study is made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { By, Key, until } from 'selenium-webdriver';
import { appTest } from './harness.mjs';

const app = await appTest('revalidation');
const { folder, shot } = app;
const study = join(folder, 'Cooler unit 2026.hazw');
const lastStudy = join(folder, 'Cooler unit 2021.hazw');
let driver;

const WORKSHEET = `Node,Deviation,Cause,Consequence,Safeguards
Feed drum D-100,High level,Level transmitter LT-101 reads low,Drum overfills to the flare header,"LAH-101 high level alarm
PSV-200 relieves to flare"
Feed drum D-100,High level,Outlet valve LV-102 sticks shut,Liquid reaches the compressor,PSV-200 relieves to flare
Feed drum D-100,Low level,Drain valve left open,Gas blows through to the tank,Operator round each shift
Product cooler E-300,High temperature,Cooling water pump P-310 stops,Product too hot for storage,TAH-305 high temperature alarm
Product cooler E-300,High temperature,Fan belt slips,Product leaves the cooler warm,Operator round each shift
`;

const pause = (ms = 300) => app.pause(ms);
const js = (fn, ...args) => driver.executeScript(fn, ...args);
const find = (xpath) => driver.wait(until.elementLocated(By.xpath(xpath)), 20000, xpath);
const click = async (xpath) => {
  const element = await find(xpath);
  await js((e) => e.scrollIntoView({ block: 'center' }), element);
  await element.click();
  await pause();
};
const button = (name) => click(`//button[normalize-space()="${name}"]`);
const pick = async (label, option) => {
  await click(`//select[@aria-label="${label}"]/option[normalize-space()="${option}"]`);
};
const type = (...keys) => driver.actions().sendKeys(...keys).perform();
const ctrl = (key) => driver.actions().keyDown(Key.CONTROL).sendKeys(key).keyUp(Key.CONTROL).perform();
const words = (css = 'body') => js((css) => document.querySelector(css)?.innerText ?? '', css);
const progress = async () => (await words('.tree-progress')).replace('▾', '').trim();
const focused = () => js(() => ({ label: document.activeElement.getAttribute('aria-label'), text: document.activeElement.value }));
/** The worksheet's causes, each with its consequence and its answer in the Review column. */
const rows = () =>
  js(() =>
    [...document.querySelectorAll('tbody tr[data-scenario]')]
      .map((row) => {
        const answer = row.querySelector('select[aria-label="Review"]');
        return {
          cause: row.querySelector('[aria-label="Cause"]')?.value ?? '',
          consequence: row.querySelector('[aria-label="Consequence"]')?.value ?? '',
          review: answer?.value ? answer.selectedOptions[0].textContent : '',
        };
      })
      .filter((row) => row.cause),
  );
const causes = async () => (await rows()).map((row) => row.cause);
const answered = async () => Object.fromEntries((await rows()).filter((r) => r.review).map((r) => [r.cause, r.review]));
/** Ticks the box at the start of this cause's row. */
const tick = async (cause) => {
  const box = await js(
    (cause) =>
      [...document.querySelectorAll('tbody tr[data-scenario]')]
        .find((row) => row.querySelector('[aria-label="Cause"]')?.value === cause)
        .querySelector('input[aria-label^="Select cause"]'),
    cause,
  );
  await js((e) => e.scrollIntoView({ block: 'center' }), box);
  await box.click();
  await pause(100);
};
const openTool = async (name) => {
  await click('//header//button[contains(., "Tools")]');
  await click(`//*[@role="menuitem"][contains(., "${name}")]`);
};
const start = async (file) => {
  driver = await app.open(file);
  await driver.manage().window().setRect({ width: 1360, height: 860 });
};
const reopen = async () => {
  await pause();
  await driver.quit();
  await start(study);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
  await pause();
};

try {
  // -------------------------------------------------------------------------
  // Import the worksheet, with a Review column to work through (Card 5)
  // -------------------------------------------------------------------------
  const worksheet = join(folder, 'Cooler unit worksheet.csv');
  writeFileSync(worksheet, WORKSHEET);
  await start();
  await button('Import an existing PHA…');
  await button('Choose a file…');
  await app.answerFileBox(worksheet);
  await button('Continue');
  const review = await find('//label[contains(., "Add a Review column")]/input');
  assert.equal(await review.isSelected(), true, 'an import offers the Review column');
  await button('Create study');
  await app.answerFileBox(study);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
  await pause();
  assert.equal(await progress(), '0 of 5 reviewed', 'the tree counts the rows to review');
  await shot('1-imported');

  // Hiding the count takes it away, and it stays away when the study is opened again.
  await click('//button[@class="tree-progress"]');
  await click('//dialog[@open]//option[normalize-space()="Hide progress"]');
  await click('//dialog[@open]//button[normalize-space()="Save"]');
  const countShown = async () => /\d+ of \d+ (rows )?(reviewed|done)/.test(await words());
  assert.equal(await progress(), 'Show progress');
  assert.equal(await countShown(), false, 'no count is left anywhere on the screen');
  await pause();
  await driver.quit();

  // The study as it stands now is what the next team will call the last study.
  const now = new DatabaseSync(study);
  now.exec(`VACUUM INTO '${lastStudy}'`);
  now.close();

  await start(study);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 20000);
  await pause();
  assert.equal(await progress(), 'Show progress', 'the count is still hidden after opening the study again');
  assert.equal(await countShown(), false);
  await click('//button[@class="tree-progress"]');
  await click('//dialog[@open]//option[normalize-space()="Rows answered in Review"]');
  await click('//dialog[@open]//button[normalize-space()="Save"]');
  assert.equal(await progress(), '0 of 5 reviewed');
  console.log('PASS Card 5: progress by the Review column, hidden and shown');

  // -------------------------------------------------------------------------
  // Card 1: typed words stay as typed, and a tag goes in only when picked
  // -------------------------------------------------------------------------
  const typed = 'Operator responds to high level alarm';
  await js(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type(typed, Key.TAB);
  await pause();
  assert.ok((await causes()).includes(typed), `the cause stays as typed: ${await causes()}`);

  // The cursor is in the new row's consequence. "PS" is the start of a tag, so the list opens.
  assert.equal((await focused()).label, 'Consequence', 'the cursor moves to the consequence');
  const tags = () => js(() => [...document.querySelectorAll('.tag-suggestions strong')].map((t) => t.textContent));
  await type('Operator opens PS');
  assert.deepEqual(await tags(), ['PSV-200'], 'the tag is suggested');
  await shot('2-tag');
  await type(Key.ARROW_DOWN, Key.TAB);
  const inserted = (await focused()).text;
  assert.equal(inserted, 'Operator opens PSV-200', 'Down then Tab puts the tag in');
  // And with the list open but nothing picked, Tab leaves the words alone.
  await type(' beside PS');
  assert.deepEqual(await tags(), ['PSV-200']);
  await type(Key.TAB);
  await pause();
  const written = (await rows()).find((row) => row.cause === typed).consequence;
  assert.equal(written, 'Operator opens PSV-200 beside PS', 'an open list does not change the words');
  console.log('PASS Card 1: Tab keeps typed words');

  // One row reworded and one taken out, so that there are changes to report.
  const before = 'Liquid reaches the compressor';
  const after = 'Liquid carries over and wrecks the compressor';
  await click('//div[contains(@class, "scope-switch")]//button[normalize-space()="Whole study"]');
  await js((before) => [...document.querySelectorAll('textarea[aria-label="Consequence"]')].find((t) => t.value === before).focus(), before);
  await ctrl('a');
  await type(after, Key.TAB);
  await pause();
  await tick('Fan belt slips');
  await click('//div[contains(@class, "bulk-bar")]//button[normalize-space()="Delete"]');
  await click('//dialog[@open]//button[normalize-space()="Delete"]');
  await shot('3-delete');
  assert.deepEqual(await causes(), [
    'Level transmitter LT-101 reads low',
    'Outlet valve LV-102 sticks shut',
    typed,
    'Drain valve left open',
    'Cooling water pump P-310 stops',
  ]);

  // -------------------------------------------------------------------------
  // Card 6: one answer for many rows, in one step
  // -------------------------------------------------------------------------
  const unchanged = ['Level transmitter LT-101 reads low', 'Drain valve left open', 'Cooling water pump P-310 stops'];
  const allValid = Object.fromEntries(unchanged.map((cause) => [cause, 'Still valid']));
  const setReview = async () => {
    for (const cause of unchanged) await tick(cause);
    assert.match(await words('.bulk-bar'), /3 selected/);
    await pick('Set Review for selected causes', 'Still valid');
  };
  assert.equal(await progress(), '0 of 5 reviewed');
  await setReview();
  assert.deepEqual(await answered(), allValid, 'every ticked row gets the answer, and no other');
  assert.equal(await progress(), '3 of 5 reviewed');
  await shot('4-reviewed');
  await ctrl('z');
  await pause();
  assert.deepEqual(await answered(), {}, 'one Undo takes all three back');
  assert.equal(await progress(), '0 of 5 reviewed');
  await ctrl('y');
  await pause();
  assert.deepEqual(await answered(), allValid, 'and one Redo brings them back');

  const filter = '//button[starts-with(normalize-space(), "Not yet reviewed")]';
  assert.equal(await (await find(filter)).getText(), 'Not yet reviewed (2)');
  await click(filter);
  assert.deepEqual(await causes(), ['Outlet valve LV-102 sticks shut', typed], 'only the rows with no answer are shown');
  await shot('5-not-yet-reviewed');
  await click(filter);
  assert.equal((await causes()).length, 5, 'and then all of them again');
  console.log('PASS Card 6: Set Review on several rows');

  // -------------------------------------------------------------------------
  // Card 9: a change entered on the Prep screen is in the register on the Revalidation screen
  // -------------------------------------------------------------------------
  await button('Prep');
  await click('//summary[contains(., "Historical items to review")]');
  await pick('Prior item type', 'MOC since last PHA');
  await (await find('//input[@aria-label="Prior item reference code"]')).sendKeys('MOC-2024-07');
  await (await find('//input[@aria-label="Prior item summary"]')).sendKeys('New tube bundle in the product cooler', Key.ENTER);
  await pause();
  await openTool('Revalidation');
  await click('//button[@role="tab"][starts-with(normalize-space(), "MOCs")]');
  const register = await words('.rev-table');
  assert.match(register, /MOC-2024-07/);
  assert.match(register, /New tube bundle in the product cooler/);
  await shot('6-moc');
  console.log('PASS Card 9: one list of MOCs');

  // -------------------------------------------------------------------------
  // Card 7: the last study is kept, and what changed since then is in the report
  // -------------------------------------------------------------------------
  await click('//button[@role="tab"][contains(., "Changes since last study")]');
  await button('Load last study');
  await app.answerFileBox(lastStudy);
  await find('//*[contains(., "Comparing with Cooler unit 2021")]');
  await reopen();
  await openTool('Revalidation');
  await find('//*[contains(., "Comparing with Cooler unit 2021")]');
  /** The small cards at the top, such as { 'Causes & Consequences': '1 added, 1 changed, 1 removed' }. */
  const counts = await js(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.rev-kpi')].map((card) => [
        card.querySelector('.rev-kpi-label').textContent,
        card.querySelector('.rev-kpi-value').textContent,
      ]),
    ),
  );
  assert.equal(counts['Causes & Consequences'], '1 added, 1 changed, 1 removed', 'one row new, one changed, one removed');
  await shot('7-last-study');

  const changeLog = join(folder, 'What changed.md');
  await button('Save change log (.md)');
  await app.answerFileBox(changeLog);
  await driver.wait(() => existsSync(changeLog), 10000, 'the change log is where the save box said');
  await pause();
  assert.ok((await words('.rev-screen')).includes(`Saved the change log to ${changeLog}.`));
  const log = readFileSync(changeLog, 'utf8');
  for (const said of [before, after, typed, 'Fan belt slips', 'MOC-2024-07']) {
    assert.ok(log.includes(said), `the change log says "${said}"`);
  }

  await click('//header//button[normalize-space()="Report"]');
  const pdf = join(folder, 'Cooler report.pdf');
  await click('//header[@aria-label="Report exports and status"]//button[starts-with(normalize-space(), "Export")]');
  await click('//button[@role="menuitem" and starts-with(normalize-space(), "PDF")]');
  await app.answerFileBox(pdf);
  await driver.wait(() => existsSync(pdf), 30000, 'the PDF is written');
  await pause();
  await shot('8-report');
  const text = execFileSync('pdftotext', ['-layout', pdf, '-']).toString().replace(/\s+/g, ' ');
  const from = text.indexOf('Changes since last study Compared with Cooler unit 2021 (5 rows).');
  assert.ok(from > 0, 'the PDF has the section, and names the last study');
  const changes = text.slice(from, text.indexOf('Management of Change (MOC) Register', from));
  // Added, removed, changed, unchanged.
  for (const said of [
    'Rows (one for each consequence) 1 1 1 3',
    'Safeguards, counted on each row 0 1 0 5',
    'Node 1: Feed drum D-100 1 0 1 2 0',
    'Node 2: Product cooler E-300 0 1 0 1 0',
    'All nodes 1 1 1 3 0',
    'All nodes 3 0 0 0 2', // still valid, and not marked
    'Changed rows (1)',
    'New rows (1)',
    'Rows removed or no longer applying (1)',
  ]) {
    assert.ok(changes.includes(said), `the PDF says "${said}"`);
  }
  // Before and now stand side by side, so a line of one column is broken up by the other.
  assert.match(changes, /Consequence Liquid reaches the compressor Liquid carries over and wrecks the/);
  assert.match(changes, /1\.1\.3 High level Operator responds to high level alarm Operator opens PSV-200 beside PS/);
  assert.match(changes, /was 2\.1\.2 High temperature Fan belt slips .* Not in this study/);
  assert.match(text.slice(from), /MOC-2024-07 New tube bundle in the product/, 'the MOC is in the report too');
  console.log('PASS Card 7: the last study is kept, and its changes are in the PDF and the change log');

  console.log('Revalidation app test passed.');
} catch (error) {
  await shot('failed').catch(() => {});
  console.error((await words().catch(() => '')).slice(0, 2000));
  throw error;
} finally {
  await app.close();
}
