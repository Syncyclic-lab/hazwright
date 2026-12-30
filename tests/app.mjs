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
const click = (xpath) => driver.findElement(By.xpath(xpath)).click();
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
  await type('Bypass valve BV-101 fails open', Key.ENTER);
  await pause();
  assert.equal(await focused(), 'Consequence', 'the cursor moves to the consequence');
  await type('Drum overfills', Key.ENTER);
  assert.equal(await focused(), 'Before safeguards severity: People');
  await type(Key.ENTER);
  assert.equal(await focused(), 'Before safeguards frequency');
  await type(Key.ENTER);
  assert.equal(await focused(), 'Add safeguard');

  // Reuse an earlier safeguard: two letters, Down, Enter.
  // (The sample study already uses LSHH-103 on both sub-rows of cause 1.1.1, so reuse makes 3.)
  await type('LS', Key.ARROW_DOWN);
  await shot('suggest');
  await type(Key.ENTER);
  await pause();
  assert.equal((await values()).filter((v) => v === 'LSHH-103 trip closes inlet valve XV-103').length, 3);

  // Undo and redo.
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal((await values()).filter((v) => v.startsWith('LSHH-103')).length, 2, 'undo removes the reuse');
  await chord(Key.CONTROL, 'y');
  await pause();
  assert.equal((await values()).filter((v) => v.startsWith('LSHH-103')).length, 3);

  // Clearing a safeguard removes it from that consequence only, without an error.
  await driver.executeScript(() =>
    [...document.querySelectorAll('tbody tr[data-scenario]')].at(-1).querySelector('[aria-label="safeguard wording"]').select(),
  );
  await type(Key.BACK_SPACE, Key.ENTER);
  await pause();
  assert.equal((await values()).filter((v) => v.startsWith('LSHH-103')).length, 2);
  assert.equal((await driver.findElements(By.css('.message'))).length, 0, 'no error');
  await chord(Key.CONTROL, 'z');
  await pause();

  // Escape throws away typing, and it must not come back as a recovery later.
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type('Thrown away', Key.ESCAPE);
  assert.equal(await has('Thrown away'), false);
  // Words that several consequences share offer a choice beside the box. Nothing pops up.
  const shared = () =>
    driver.executeScript(() => {
      const box = [...document.querySelectorAll('[aria-label="safeguard wording"]')].find((t) =>
        t.value.startsWith('LSHH'),
      );
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  const lshh = async () => (await values()).filter((v) => v.startsWith('LSHH')).sort();
  const pressed = () =>
    driver.executeScript(() => document.querySelector('.scope button[aria-pressed="true"]')?.textContent);
  const original = 'LSHH-103 trip closes inlet valve XV-103';
  await shared();
  assert.equal(await pressed(), 'Only this row');
  await shot('shared');
  // A02: Escape keeps the typed text, exits edit mode, and highlights the cell.
  await type(' changed', Key.ESCAPE);
  await pause();
  assert.deepEqual(await lshh(), [original, original, `${original} changed`]);
  assert.equal(
    await driver.executeScript(() => document.querySelector('.cell[data-selected="true"]') !== null),
    true,
    'Escape highlights the cell',
  );
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.deepEqual(await lshh(), [original, original, original]);
  // Left alone, only the row being typed in changes.
  await shared();
  await type(' here', Key.ENTER);
  await pause();
  assert.deepEqual(await lshh(), [original, original, `${original} here`]);
  assert.equal((await driver.findElements(By.css('dialog[open]'))).length, 0, 'no dialog');
  await chord(Key.CONTROL, 'z');
  await pause();
  // Ctrl+E changes every row that uses the words.
  await shared();
  await chord(Key.CONTROL, 'e');
  assert.equal(await pressed(), 'Edit everywhere (3)');
  await shot('shared-everywhere');
  await type(' both', Key.ENTER);
  await pause();
  assert.deepEqual(await lshh(), [`${original} both`, `${original} both`, `${original} both`]);
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.deepEqual(await lshh(), [original, original, original]);
  // So does the button, without losing the cursor.
  await shared();
  await driver.findElement(By.xpath('//div[@class="scope"]/button[starts-with(., "Edit everywhere")]')).click();
  assert.equal(await focused(), 'safeguard wording');
  assert.equal(await pressed(), 'Edit everywhere (3)');
  await type(Key.ESCAPE);

  // The command box finds a deviation by name.
  await chord(Key.CONTROL, 'k');
  await type('go low level', Key.ENTER);
  await pause();
  assert.equal(await has('Bypass valve BV-101 fails open'), false);
  await chord(Key.ALT, Key.PAGE_UP);
  await pause();
  assert.equal(await has('Bypass valve BV-101 fails open'), true);
  await shot('sheet');

  // The tree's filter finds a line by node and deviation words, and Enter goes there.
  const current = () =>
    driver.executeScript(() => document.querySelector('.tree-deviation[aria-current] span').textContent);
  const filter = () => driver.findElement(By.css('input[aria-label="Filter nodes and deviations"]'));
  await filter().sendKeys('drum low level');
  assert.equal((await driver.findElements(By.css('.tree-deviation'))).length, 1);
  await filter().sendKeys(Key.ENTER);
  await pause();
  assert.equal(await current(), 'Low level');
  assert.equal(await focused(), 'Add cause', 'ready to type a cause there');
  assert.equal(await filter().getAttribute('value'), '', 'the filter is cleared');
  // A node closes and opens, and stays as it was left.
  const lines = async () => (await driver.findElements(By.css('.tree-deviation'))).length;
  const toggle = () => driver.findElement(By.css('.tree-toggle'));
  await toggle().click();
  assert.equal(await lines(), 0);
  await toggle().click();
  assert.equal(await lines(), 3);
  await chord(Key.ALT, Key.PAGE_UP);
  await pause();
  assert.equal(await current(), 'High level');

  // The node header folds down to one line, and Enter skips the folded boxes.
  const intent = async () => (await driver.findElements(By.css('[aria-label="Design intent"]'))).length;
  // An earlier run that stopped half way may have left it folded: the choice is kept.
  if (!(await intent())) await driver.findElement(By.css('button[aria-label="Node details"]')).click();
  await driver.findElement(By.css('button[aria-label="Node details"]')).click();
  assert.equal(await intent(), 0);
  const preview = await driver.executeScript(() => document.querySelector('.banner-preview').textContent);
  assert.match(preview, /Design intent: Remove liquid/);
  await driver.findElement(By.css('[aria-label="Node name"]')).sendKeys(Key.ENTER);
  assert.equal(await focused(), 'Deviation');
  await shot('header-folded');
  await driver.findElement(By.css('.banner-preview')).click();
  assert.equal(await intent(), 1);

  // The header stays put while the rows scroll under it.
  const top = await driver.executeScript(() => {
    const scroller = document.querySelector('.sheet-scroll');
    scroller.style.maxHeight = '80px';
    const before = document.querySelector('.node-banner').getBoundingClientRect().top;
    scroller.scrollTop = 9999;
    const after = document.querySelector('.node-banner').getBoundingClientRect().top;
    const moved = scroller.scrollTop;
    scroller.style.maxHeight = '';
    return { before, after, moved };
  });
  assert.ok(top.moved > 0, 'the rows scrolled');
  assert.equal(top.after, top.before);

  // The row being worked on shows its actions. No column is given up to them.
  // (This runs before the Room view opens: with no window manager, the main window
  // would not get the keyboard back, and a window without it has no active row.)
  const rowCount = () => driver.executeScript(() => document.querySelectorAll('tbody tr[data-scenario]').length);
  const rowsBefore = await rowCount();
  const barShown = (at) =>
    driver.executeScript(
      (n) => getComputedStyle(document.querySelectorAll('.row-bar')[n]).display !== 'none',
      at,
    );
  await driver.executeScript(() => document.querySelector('[aria-label="Deviation"]').focus());
  await driver.actions().move({ x: 5, y: 5 }).perform();
  assert.equal(await barShown(0), false);
  await driver.executeScript(() => document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]').focus());
  assert.equal(await barShown(0), true);
  assert.ok(await driver.executeScript(() => document.querySelector('td.row-head').offsetWidth < 70));
  // Nothing the strip covers is a word box.
  const covered = () =>
    driver.executeScript(() => {
      const strip = document.querySelector('.row-strip').getBoundingClientRect();
      return [...document.querySelectorAll('tbody tr[data-scenario]:first-child textarea, tbody tr[data-scenario]:first-child .rating')].filter(
        (box) => {
          const r = box.getBoundingClientRect();
          return r.left < strip.right && r.right > strip.left && r.top < strip.bottom - 1 && r.bottom > strip.top + 1;
        },
      ).length;
    });
  assert.equal(await covered(), 0);
  await shot('row-actions');
  await driver.executeScript(() => document.querySelector('tbody tr[data-scenario] textarea[aria-label="Cause"]').focus());
  await click('//button[@aria-label="Add cause below"]');
  await pause();
  assert.equal(await rowCount(), rowsBefore + 1);
  assert.equal(await focused(), 'Cause');
  // Moving keeps the cursor with the cause.
  await type('Moved cause', Key.TAB);
  await pause();
  const causes = () =>
    driver.executeScript(() =>
      [...document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')].map((t) => t.value),
    );
  assert.equal((await causes())[1], 'Moved cause');
  await driver.executeScript(() => {
    const el = document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')[1];
    el.scrollIntoView({ block: 'center' });
    el.focus();
  });
  await driver.findElement(By.xpath('(//button[@aria-label="Move cause up"])[2]')).click();
  await pause();
  assert.equal((await causes())[0], 'Moved cause');
  await driver.executeScript(() => {
    const el = document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')[0];
    el.scrollIntoView({ block: 'center' });
    el.focus();
  });
  await driver.findElement(By.xpath('(//button[@aria-label="Delete cause"])[1]')).click();
  await pause();
  assert.equal(await rowCount(), rowsBefore);
  // A right click on the row opens the same menu.
  await driver.executeScript(() =>
    document
      .querySelector('tbody tr[data-scenario]')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 })),
  );
  await driver.wait(until.elementLocated(By.css('.menu.context')), 5000);
  await shot('right-click');
  await type(Key.ESCAPE);
  assert.equal((await driver.findElements(By.css('.menu.context'))).length, 0);

  // The Room view follows the worksheet in a second window.
  const main = await driver.getWindowHandle();
  await driver.findElement(By.xpath('//button[normalize-space()="Room view"]')).click();
  await driver.wait(async () => (await driver.getAllWindowHandles()).length === 2, 10000);
  const room = (await driver.getAllWindowHandles()).find((h) => h !== main);
  await driver.switchTo().window(room);
  await driver.wait(until.elementLocated(By.css('.room .big')), 10000);
  await pause();
  assert.match(await driver.findElement(By.css('.room .big')).getText(), /Outlet valve|Level transmitter|Bypass valve/);
  // What was recorded earlier can be looked back on, without moving the worksheet.
  assert.equal((await driver.findElements(By.css('.recorded tbody tr'))).length, 4);
  await shot('room');

  // Light to start with, dark on request.
  const look = () => driver.executeScript(() => document.querySelector('.room').dataset.theme);
  const press = (name) => driver.findElement(By.xpath(`//button[normalize-space()="${name}"]`)).click();
  assert.equal(await look(), 'light');
  await press('Dark');
  await pause();
  assert.equal(await look(), 'dark');
  await shot('room-dark');
  await press('Light');

  // Freeze from the worksheet: the projector holds still while the scribe carries on.
  await driver.switchTo().window(main);
  const projected = async () => {
    await driver.switchTo().window(room);
    await pause();
    const words = await driver.findElement(By.css('.room')).getText();
    await driver.switchTo().window(main);
    return words;
  };
  const freeze = async () => {
    await driver
      .actions()
      .keyDown(Key.CONTROL)
      .keyDown(Key.SHIFT)
      .sendKeys('p')
      .keyUp(Key.SHIFT)
      .keyUp(Key.CONTROL)
      .perform();
    await pause();
  };
  await freeze();
  assert.match(await driver.findElement(By.css('.statusbar')).getText(), /Room view frozen/);
  await addCause();
  await type('Typed while frozen');
  assert.doesNotMatch(await projected(), /Typed while frozen/);
  await shot('frozen-worksheet');
  await type(Key.ESCAPE);
  await addCause();
  await type('Typed after release');
  await freeze();
  assert.match(await projected(), /Typed after release/, 'the projector catches up');
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type(Key.ESCAPE);

  // Rate a cause: the grid opens from a button, and two keys fill it in.
  const ratings = () => driver.executeScript(() => [...document.querySelectorAll('.rating')].map((b) => b.textContent));
  assert.equal((await ratings())[0], '4D High', 'the sample cause is rated');
  await driver.executeScript(() => document.querySelectorAll('.rating')[1].click());
  await driver.wait(until.elementLocated(By.css('.picker')), 5000);
  await type('4');
  await pause();
  await shot('picker');
  await type('b');
  await pause();
  assert.equal((await driver.findElements(By.css('.picker'))).length, 0, 'picker auto-closes after both values');
  assert.equal((await ratings())[1], '4B Medium');

  // The Room view shows the ratings of the cause being discussed.
  await driver.switchTo().window(room);
  assert.match(await driver.findElement(By.css('.room .ratings')).getText(), /4D High[\s\S]*4B Medium/);
  await shot('room-rated');
  await driver.switchTo().window(main);

  // Typing a sentence on the compact rating button must not set a rating (#1);
  // Enter opens the picker, and two code keys rate and auto-close (#6).
  assert.equal((await ratings())[6], 'Rate…', 'the newly added cause is not rated yet');
  await driver.executeScript(() => document.querySelectorAll('.rating')[6].focus());
  await type('Check the trip every year');
  await pause();
  assert.equal((await ratings())[6], 'Rate…', 'stray typing does not set a rating');
  await type(Key.ENTER);
  await driver.wait(until.elementLocated(By.css('.picker')), 5000);
  await type('4');
  await pause();
  assert.equal((await ratings())[6], 'Needs frequency');
  await type('d');
  await pause();
  assert.equal((await driver.findElements(By.css('.picker'))).length, 0, 'picker closes automatically');
  assert.equal((await ratings())[6], '4D High');
  await shot('severity-frequency');
  await chord(Key.CONTROL, 'z');
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal((await ratings())[6], 'Rate…');

  // The team's own matrix: rename a rank and add a level, and the worksheet follows.
  await click('//button[normalize-space()="Study setup"]');
  await driver.wait(until.elementLocated(By.css('.matrix .grid')), 5000);
  await shot('matrix');
  const rank = await driver.findElement(By.css('input[aria-label="Rank name"][value="High"]'));
  await rank.click();
  await chord(Key.CONTROL, 'a');
  await type('Serious', Key.ENTER);
  await pause();
  // Choosing a colour saves it once, when the chooser closes.
  await driver.executeScript(() => {
    const box = document.querySelector('input[type="color"]');
    box.value = '#336699';
    box.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause();
  assert.equal(await driver.executeScript(() => document.querySelector('input[type="color"]').value), '#336699');
  await click('//button[normalize-space()="Add severity level"]');
  await pause();
  assert.equal((await driver.findElements(By.css('.grid tbody tr:first-child td'))).length, 6);
  // Removing a level that causes are rated with asks first.
  await click('//button[@aria-label="Remove severity level Major"]');
  await driver.wait(until.elementLocated(By.xpath('//*[contains(text(),"rated with it")]')), 5000);
  await shot('remove-level');
  await click('//dialog[@open]//button[normalize-space()="Cancel"]');
  await driver.wait(() => driver.executeScript(() => !document.querySelector('dialog[open]')), 5000);
  await shot('matrix-edited');
  await driver.executeScript(() => document.querySelector('.matrix').parentElement.scrollTo(0, 99999));
  await shot('matrix-lower');
  await click('//button[normalize-space()="HAZOP"]');
  await pause();
  assert.equal((await ratings())[0], '4D Serious');
  await chord(Key.CONTROL, 'z');
  await chord(Key.CONTROL, 'z');
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal((await ratings())[0], '4D High', 'matrix changes can be undone');

  // The team's own worksheet: a words column and a pick list, made in Study setup.
  await click('//button[normalize-space()="Study setup"]');
  await click('//nav//button[normalize-space()="HAZOP"]');
  const addColumn = async (name, kind) => {
    await driver.findElement(By.xpath('(//input[@aria-label="New column name"])[1]')).sendKeys(name);
    await click(`(//select[@aria-label="New column type"])[1]/option[normalize-space()="${kind}"]`);
    await click('(//button[normalize-space()="Add column"])[1]');
    await pause();
  };
  await addColumn('Owner', 'Words');
  await addColumn('Status', 'Pick list');
  await driver.findElement(By.css('.column-editor .choices textarea')).click();
  await type('Open', Key.ENTER, 'Done', Key.TAB);
  await pause();
  await shot('hazop-setup');

  // Columns move by dragging the grip, with the arrow keys, or from the grip's menu.
  const columnNames = () =>
    driver.executeScript(() =>
      [...document.querySelector('.column-editor').querySelectorAll('.column-row > input')].map((i) => i.value),
    );
  const grip = (name) => driver.findElement(By.css(`[aria-label="Move ${name}"]`));
  const firstOrder = await columnNames();
  await driver.executeScript(() => document.querySelector('[aria-label="Move Cause"]').scrollIntoView());
  await driver
    .actions()
    .move({ origin: await grip('Owner') })
    .press()
    .move({ origin: await grip('Cause'), y: -12 })
    .release()
    .perform();
  await pause();
  assert.equal((await columnNames())[0], 'Owner', 'dragged to the top');
  assert.equal((await columnNames()).length, firstOrder.length);
  await type(Key.ARROW_DOWN);
  await pause();
  assert.equal((await columnNames())[1], 'Owner', 'the grip keeps the cursor, so an arrow key moves it on');
  await (await grip('Owner')).click();
  await click('//button[@role="menuitem"][normalize-space()="Move up"]');
  await pause();
  assert.equal((await columnNames())[0], 'Owner');
  // Single top-bar Undo works on the setup page too.
  for (let i = 0; i < 3; i++) {
    await click('//header//button[normalize-space()="Undo"]');
    await pause();
  }
  assert.deepEqual(await columnNames(), firstOrder);
  // Node types move the same way. The first one is what "New node" uses.
  const typeNames = () =>
    driver.executeScript(() => [...document.querySelectorAll('[aria-label="Node type name"]')].map((i) => i.value));
  await driver.executeScript(() => {
    const s = [...document.querySelectorAll('summary')].find((el) => el.textContent?.includes('Node types'));
    s?.scrollIntoView({ block: 'center' });
  });
  await click('//summary[contains(., "Node types")]');
  await driver.executeScript(() => document.querySelector('.node-types').scrollIntoView({ block: 'center' }));
  await (await grip('Vessel or tank')).click();
  await shot('node-types');
  await click('//button[@role="menuitem"][normalize-space()="Move up"]');
  await pause();
  assert.equal((await typeNames())[0], 'Vessel or tank');
  await click('//header//button[normalize-space()="Undo"]');
  await pause();
  assert.equal((await typeNames())[0], 'General');
  await driver.executeScript(() => document.querySelector('.setup-page').scrollTo(0, 0));
  await click('//header//button[normalize-space()="HAZOP"]');
  await pause();
  await driver.executeScript(() => document.querySelector('textarea[aria-label="Owner"]').focus());
  await type('Sam', Key.ENTER);
  await pause();
  await click('(//select[@aria-label="Status"])[1]/option[normalize-space()="Open"]');
  await pause();

  // Every row action has a button. A copy brings the team's own words and all sub-rows with it.
  const rows = () => driver.executeScript(() => document.querySelectorAll('tbody tr[data-scenario]').length);
  const before = await rows();
  await click('//button[@aria-label="Actions for cause 1.1.1"]');
  await click('//button[@role="menuitem"][starts-with(normalize-space(), "Copy cause")]');
  await pause();
  assert.equal(await rows(), before + 2);
  assert.equal((await values()).filter((v) => v === 'Sam').length, 2);
  await shot('own-columns');
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal(await rows(), before);

  // Every consequence has a LOPA pill. It starts a sheet once, then opens that sheet.
  const pill = () => driver.executeScript(() => document.querySelector('.lopa-pill').textContent);
  const sheets = () => driver.executeScript(() => document.querySelectorAll('nav .lopa-link').length);
  assert.equal(await pill(), '+ LOPA');
  await driver.findElement(By.css('.lopa-pill')).click();
  await driver.wait(until.elementLocated(By.css('nav .lopa-link')), 5000);
  await pause();
  assert.equal(await sheets(), 1);
  await click('//header//button[normalize-space()="HAZOP"]');
  await pause();
  assert.match(await pill(), /^LOPA: (Met|Gap|Not finished)/);
  await shot('lopa-pill');
  await driver.findElement(By.css('.lopa-pill')).click();
  await pause();
  assert.equal(await sheets(), 1, 'no second sheet');
  await click('//header//button[normalize-space()="HAZOP"]');
  await pause();
  // Pill and actions together stay inside the column that leaves room for them,
  // so they never lie over a rating.
  const overhang = () =>
    driver.executeScript(() => {
      const row = document.querySelector('tbody tr[data-scenario]');
      const bar = row.querySelector('.row-bar');
      bar.style.display = 'flex';
      const by = row.querySelector('.row-strip').getBoundingClientRect().right;
      bar.style.display = '';
      return Math.round(by - [...row.querySelectorAll('td.under-strip')].at(-1).getBoundingClientRect().right);
    });
  assert.ok((await overhang()) <= 0, `the strip hangs over by ${await overhang()} px`);

  // Removing a column takes its words with it, and one Undo brings both back.
  await click('//button[normalize-space()="Study setup"]');
  await click('//nav//button[normalize-space()="HAZOP"]');
  await click('//input[@value="Owner"]/..//button[normalize-space()="Remove"]');
  await click('//button[normalize-space()="Remove column"]');
  await pause();
  await click('//header//button[normalize-space()="HAZOP"]');
  await pause();
  assert.equal(await has('Sam'), false);
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal(await has('Sam'), true, 'the column and its words come back');

  // A node of a chosen type starts with that type's deviations.
  const deviationNames = () =>
    driver.executeScript(() => [...document.querySelectorAll('nav button')].map((b) => b.textContent));
  await click('//nav//button[contains(., "Add node")]');
  await click('//button[@role="menuitem"][normalize-space()="Pump or compressor"]');
  await pause();
  assert.ok((await deviationNames()).includes('Leak or rupture'));
  // A deviation made from a guideword and a parameter.
  await click('//nav//button[normalize-space()="Add deviation"]');
  await click('//label[starts-with(normalize-space(), "Guideword")]//option[normalize-space()="More"]');
  await click('//label[starts-with(normalize-space(), "Parameter")]//option[normalize-space()="Temperature"]');
  await shot('add-deviation');
  await click('//dialog[@open]//button[normalize-space()="Add deviation"]');
  await pause();
  assert.ok((await deviationNames()).includes('More temperature'));
  await chord(Key.CONTROL, 'z');
  await chord(Key.CONTROL, 'z');
  await pause();
  assert.equal(await has('Bypass valve BV-101 fails open'), true, 'back on the first node');

  // The other setup pages, and the command box with its headings and keys.
  await click('//button[normalize-space()="Study setup"]');
  await click('//nav//button[normalize-space()="LOPA"]');
  await shot('setup-lopa');
  await click('//nav//button[normalize-space()="Save or load"]');
  await shot('setup-file');
  await click('//nav//button[normalize-space()="Risk matrix"]');
  await shot('setup-matrix');
  await click('//header//button[normalize-space()="HAZOP"]');
  await pause();
  await chord(Key.CONTROL, 'k');
  const headings = () =>
    driver.executeScript(() => [...document.querySelectorAll('.commands h2')].map((h) => h.textContent));
  assert.deepEqual(await headings(), ['Go to', 'Edit', 'Workshop and projector', 'Study setup', 'File']);
  await shot('commands');
  await type('copy');
  await shot('commands-search');
  await type(Key.ESCAPE);
  await chord(Key.CONTROL, 'l');
  await pause();
  assert.equal(await driver.findElement(By.css('header .views [aria-current]')).getText(), 'LOPA', 'Ctrl+L');
  await click('//header//button[normalize-space()="HAZOP"]');
  await pause();

  // Kill the program while a cell is half typed: the text comes back.
  await driver.executeScript(() => document.querySelector('[aria-label="Add cause"]').focus());
  await type('Half typed wor');
  await driver.sleep(800);
  await crash();
  await start();
  await pause();
  assert.equal(await has('Half typed wor'), true, 'half-typed text is recovered');
  assert.equal(await has('Bypass valve BV-101 fails open'), true, 'saved work is still there');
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
  const baseSteps = db.prepare('SELECT COUNT(*) AS n FROM history').get().n;
  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON record
           WHEN NEW.text LIKE 'FAILSAVE%' AND (SELECT COUNT(*) FROM history) <= ${baseSteps}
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

  // The start screen lists what has been open here, and takes you back in one click.
  const click2 = (xpath) => driver.findElement(By.xpath(xpath)).click();
  const listed = () =>
    driver.executeScript(() => [...document.querySelectorAll('.start .study strong')].map((s) => s.textContent));
  const open = () => driver.executeScript(() => document.querySelector('header.bar span').title.split(/[\\/]/).pop());
  await click2('//header//button[starts-with(normalize-space(), "File")]');
  await click2('//button[@role="menuitem"][normalize-space()="Start screen"]');
  await driver.wait(until.elementLocated(By.css('.start')), 5000);
  assert.equal((await listed())[0], 'failing.hazw', 'the study just closed is at the top');
  assert.ok((await listed()).includes('steady.hazw'));
  await shot('start');

  // A new study starts with sensible defaults preselected so Create study is enabled immediately (#12).
  const create = () => driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Create study"]'));
  const choose = (group, id) => driver.findElement(By.css(`dialog[open] input[name="${group}"][value="${id}"]`)).click();
  await click2('//button[normalize-space()="New study"]');
  await driver.wait(until.elementLocated(By.css('dialog[open] .new-study')), 5000);
  assert.equal(await create().isEnabled(), true, 'defaults are preselected so Create study is enabled on open');
  await driver.findElement(By.css('dialog[open] details.template-fold summary')).click();
  await choose('hazop', 'guideword');
  await choose('lopa', 'blank');
  await choose('numbers', 'factor');
  assert.equal(await create().isEnabled(), true);
  await shot('new-study');
  // The program knows every template the dialog offers.
  const ids = (group) =>
    driver.executeScript((g) => [...document.querySelectorAll(`input[name="${g}"]`)].map((i) => i.value), group);
  const invoke = (command, args) =>
    driver.executeAsyncScript(
      (command, args, done) => window.__TAURI_INTERNALS__.invoke(command, args).then(done, (e) => done(`failed: ${e}`)),
      command,
      args,
    );
  for (const hazop of await ids('hazop'))
    for (const lopa of await ids('lopa'))
      assert.match(await invoke('standard_setup', { hazop, lopa }), /"hazwright": "setup"/, `${hazop} with ${lopa}`);
  await click2('//dialog[@open]//button[normalize-space()="Cancel"]');
  await driver.wait(() => driver.executeScript(() => !document.querySelector('dialog[open]')), 5000);
  await click2('//button[contains(@class, "study")][.//strong[text()="steady.hazw"]]');
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 10000);
  assert.equal(await open(), 'steady.hazw');

  // Dragging a study onto the window opens it. A test cannot drag a real file, so it
  // sends the message Windows would cause.
  await driver.executeScript(
    (path) =>
      window.__TAURI_INTERNALS__.invoke('plugin:event|emit_to', {
        target: { kind: 'AnyLabel', label: 'main' },
        event: 'tauri://drag-drop',
        payload: { paths: [path], position: { x: 10, y: 10 } },
      }),
    study,
  );
  await driver.wait(async () => (await open()) === 'test.hazw', 10000, 'the dropped study opens');
  console.log('App test passed');
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
}
