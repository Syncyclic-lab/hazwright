// Stress tests for the real program, driven by keyboard.
// Linux goes through tauri-driver. On Windows that could not start the program on GitHub's
// machines, so there the test build opens a debugging port and Microsoft's Edge driver
// attaches to it.
//   node tests/stress-app.mjs [path to hazwright] [check names...]
// Lines starting with RESULT are observations. See tests/STRESS.md.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Builder, By, Key, until } from 'selenium-webdriver';

const windows = process.platform === 'win32';
const exe = resolve(process.argv[2] ?? (windows ? 'target/release/hazwright.exe' : 'target/release/hazwright'));
const only = process.argv.slice(3);
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-stress-'));
const sample = join(folder, 'sample.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', sample]);

const driverProcess = windows
  ? spawn(process.env.NATIVE_DRIVER ?? 'msedgedriver.exe', ['--port=4444'], { stdio: 'ignore' })
  : spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kill = () => {
  try {
    if (windows) execFileSync('taskkill', ['/F', '/IM', 'hazwright.exe'], { stdio: 'ignore' });
    else execFileSync('pkill', ['-9', '-x', 'hazwright']);
  } catch {
    // it had already closed
  }
};
const stop = async () => {
  kill();
  await driver?.quit().catch(() => {});
  driver = undefined;
  await sleep(500);
};
/** Starts the program with a remote debugging port and waits until it answers. */
const launch = async (study) => {
  spawn(exe, [study], { stdio: 'ignore' }); // built with tests/windows-debug-port.json
  for (let waited = 0; waited < 60000; waited += 50) {
    const pages = await fetch('http://127.0.0.1:9222/json/list')
      .then((r) => r.json())
      .catch(() => []);
    if (pages.some((p) => p.type === 'page')) return;
    await sleep(50);
  }
  throw new Error('the program did not open its debugging port');
};
const start = async (study, selector = 'tbody textarea') => {
  const began = Date.now();
  if (windows) await launch(study);
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities(
      windows
        ? { browserName: 'webview2', 'ms:edgeOptions': { debuggerAddress: '127.0.0.1:9222' } }
        : { browserName: 'wry', 'tauri:options': { application: exe, args: [study] } },
    )
    .build();
  await driver.wait(until.elementLocated(By.css(selector)), 120000, undefined, 20);
  await driver.manage().setTimeouts({ script: 120000 });
  return Date.now() - began;
};
const js = (fn, ...args) => driver.executeScript(fn, ...args);
const type = (...keys) =>
  driver
    .actions()
    .sendKeys(...keys)
    .perform();
const chord = (modifier, key) => driver.actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const focusLabel = (label) => js((l) => document.querySelector(`[aria-label="${l}"]`).focus(), label);
const values = (label) => js((l) => [...document.querySelectorAll(`[aria-label="${l}"]`)].map((t) => t.value), label);
const banner = () => js(() => document.querySelector('.cds--inline-notification')?.textContent ?? '');
const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const fresh = (name) => {
  const path = join(folder, `${name}.hazw`);
  copyFileSync(sample, path);
  return path;
};
const read = (path, sql) => {
  const db = new DatabaseSync(path);
  const rows = db.prepare(sql).all();
  db.close();
  return rows;
};
const report = (text) => console.log(`RESULT ${text}`);

/** A study with `rows` causes, `causes` to a deviation, 10 deviations to a node, one safeguard each. */
const large = (name, rows, causes) => {
  const path = join(folder, `${name}.hazw`);
  copyFileSync(sample, path);
  const deviations = Math.ceil(rows / causes);
  const nodes = Math.ceil(deviations / 10);
  const shared = Math.max(1, Math.floor((rows * 3) / 10));
  const max = Math.max(rows, deviations, shared);
  const db = new DatabaseSync(path);
  db.exec(`DELETE FROM record; DELETE FROM history;
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${max - 1})
    INSERT INTO record (id, kind, parent, item, position, text, detail)
    SELECT 'n' || i, 'node', NULL, NULL, i, 'Node ' || i, 'Design intent' FROM n WHERE i < ${nodes}
    UNION ALL SELECT 'd' || i, 'deviation', 'n' || (i / 10), NULL, i % 10, 'Deviation ' || i, '' FROM n WHERE i < ${deviations}
    UNION ALL SELECT 's' || i, 'scenario', 'd' || (i / ${causes}), NULL, i % ${causes}, 'Cause ' || i || ' transmitter reads low', 'Drum overfills ' || i FROM n WHERE i < ${rows}
    UNION ALL SELECT 'g' || i, 'safeguard', NULL, NULL, 0, 'LSHH-' || i || ' trip closes inlet valve', '' FROM n WHERE i < ${shared}
    UNION ALL SELECT 'l' || i, 'link', 's' || i, 'g' || (i % ${shared}), 0, '', '' FROM n WHERE i < ${rows};`);
  db.close();
  return path;
};

/** Runs an action inside the page and returns how long until the screen has been redrawn. */
const timed = (body, ...args) =>
  driver.executeAsyncScript(
    `const done = arguments[arguments.length - 1];
     const began = performance.now();
     (${body})(...[...arguments].slice(0, -1));
     requestAnimationFrame(() => setTimeout(() => done(Math.round(performance.now() - began)), 0));`,
    ...args,
  );

const checks = {
  async undoOfTypedText() {
    const path = fresh('undo');
    await start(path);
    const before = (await values('Cause'))[0];
    let shown = [];
    for (let round = 1; round <= 5; round++) {
      await js(() => {
        const box = document.querySelector('[aria-label="Cause"]');
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
      await type(` v${round}`, Key.ENTER);
      await sleep(700);
      const typed = (await values('Cause'))[0];
      await chord(Key.CONTROL, 'z');
      await sleep(700);
      const after = (await values('Cause'))[0];
      shown.push(after === typed ? 'screen still shows the undone text' : 'screen reverted');
      if (after === typed) await shot('stale-after-undo');
      await chord(Key.CONTROL, 'y');
      await sleep(700);
    }
    report(`undo of an edited cause, 5 tries: ${shown.join(', ')}`);
    // The same from the Undo button, then move on as a scribe would.
    await focusLabel('Cause');
    await type(' extra', Key.ENTER);
    await sleep(700);
    await driver.findElement(By.xpath('//button[normalize-space()="Undo"]')).click();
    await sleep(700);
    await focusLabel('Add cause');
    await sleep(300);
    await focusLabel('Design intent');
    await sleep(700);
    await stop();
    const saved = read(path, "SELECT text FROM record WHERE kind = 'scenario'")[0].text;
    const expected = `${before} v1 v2 v3 v4 v5`;
    report(
      `after the Undo button and moving on, the file ${saved === expected ? 'holds the undone wording' : `holds "${saved}"`}`,
    );
  },

  async commandBox() {
    const path = fresh('commands');
    await start(path);
    const version = await js(() => navigator.userAgent.match(/(Edg|Chrome|Version)\/[\d.]+/g)?.join(' ') ?? '');
    const alive = () => js(() => Boolean(document.querySelector('.app tbody textarea')));
    const steps = [];
    for (const [what, keys] of [
      ['open', null],
      ['arrow down', Key.ARROW_DOWN],
      ['type a letter', 'g'],
      ['close with Escape', Key.ESCAPE],
    ]) {
      if (keys) await type(keys);
      else await chord(Key.CONTROL, 'k');
      await sleep(500);
      const ok = await alive();
      steps.push(`${what}: ${ok ? 'fine' : 'SCREEN WENT BLANK'}`);
      if (!ok) {
        await shot('command-box-blank');
        break;
      }
    }
    report(`command box (${version}): ${steps.join(', ')}`);
    await stop();
  },

  async failedSave() {
    const path = fresh('failsave');
    const db = new DatabaseSync(path);
    db.exec(`CREATE TRIGGER stress_fail BEFORE INSERT ON record WHEN NEW.text LIKE 'FAILSAVE%'
             BEGIN SELECT RAISE(ABORT, 'disk full (imitated)'); END;`);
    db.close();
    await start(path);
    await focusLabel('Add cause');
    await type('FAILSAVE a long cause the scribe just typed', Key.ENTER);
    await sleep(1000);
    const notice = () => js(() => document.querySelector('.unsaved')?.textContent ?? '');
    const kept = (await notice()).includes('FAILSAVE a long cause the scribe just typed');
    report(
      `failed save of a new cause: the words are ${kept ? 'still on screen, marked not saved' : 'GONE from the screen'}`,
    );
    await shot('failed-save');
    await focusLabel('Design intent');
    await type(' ok', Key.ENTER);
    await sleep(1000);
    report(`after the next good save the notice is ${(await notice()) ? 'still there' : 'gone'}`);
    await stop();
    const stored = read(path, "SELECT COUNT(*) AS n FROM record WHERE text LIKE 'FAILSAVE%'")[0].n;
    report(`after that failed save the file holds ${stored} copies of the cause (0 expected)`);
  },

  async steadyTypingThenCrash() {
    const path = fresh('steady');
    await start(path);
    await focusLabel('Add cause');
    const words = 'typing steadily without any pause at all for five seconds';
    const actions = driver.actions();
    for (const letter of words) actions.sendKeys(letter).pause(80);
    await actions.perform();
    await stop(); // killed straight after the last key
    const draft = read(path, "SELECT value FROM info WHERE key = 'draft'")[0]?.value;
    const kept = draft ? JSON.parse(draft).text : '';
    report(`crash after ${words.length} characters typed without a pause: ${kept.length} characters recovered`);
  },

  async fastScribe() {
    for (const [name, rows] of [
      ['a small study', 0],
      ['10,000 causes', 10000],
    ]) {
      const path = rows ? large('fast', rows, 10) : fresh('fast');
      await start(path);
      await focusLabel('Add cause');
      // Cause, Enter, then straight on to the consequence, at about 100 words a minute.
      const actions = driver.actions();
      for (const key of ['Pump trips', Key.ENTER, 'Level rises', Key.ENTER].flatMap((k) =>
        k.length > 1 ? [...k] : [k],
      ))
        actions.sendKeys(key).pause(120);
      await actions.perform();
      await sleep(1500);
      const causes = await values('Cause');
      const consequences = await values('Consequence');
      const right = causes.at(-1) === 'Pump trips' && consequences.at(-1) === 'Level rises';
      report(
        `fast typing in ${name}: ${right ? 'text landed correctly' : `cause="${causes.at(-1)}" consequence="${consequences.at(-1)}"`}`,
      );
      await stop();
    }
  },

  async enterWhileComposing() {
    const path = fresh('ime');
    await start(path);
    await focusLabel('Add cause');
    await type('composing');
    await js(() =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }),
      ),
    );
    await sleep(700);
    const saved = (await values('Cause')).includes('composing');
    report(`Enter that only confirms an input-method word (Japanese, Chinese) saves the cell: ${saved}`);
    await stop();
  },

  async largeStudies() {
    for (const [name, rows, causes] of [
      ['200 causes', 200, 5],
      ['2,000 causes', 2000, 5],
      ['10,000 causes', 10000, 10],
      ['one deviation of 100 causes', 100, 100],
      ['one deviation of 500 causes', 500, 500],
    ]) {
      const path = large(`big-${rows}-${causes}`, rows, causes);
      const opened = await start(path);
      const typing = [];
      for (let i = 0; i < 10; i++) {
        typing.push(
          await timed(() => {
            document.querySelector('tbody textarea').focus();
            document.execCommand('insertText', false, 'a');
          }),
        );
      }
      const leave = await timed(() => document.activeElement.blur());
      const switching = await timed(() => {
        const buttons = [...document.querySelectorAll('nav button')];
        buttons.at(-1).click();
      });
      const palette = await timed(() =>
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })),
      );
      const commands = await js(() => document.querySelectorAll('.commands li').length);
      const search = await timed(() => document.execCommand('insertText', false, 'g'));
      typing.sort((a, b) => a - b);
      report(
        `screen, ${name}: open ${opened} ms, keystroke median ${typing[5]} ms (slowest ${typing[9]}), ` +
          `leave cell ${leave} ms, switch deviation ${switching} ms, Ctrl+K ${palette} ms (${commands} commands), ` +
          `first letter in Ctrl+K ${search} ms`,
      );
      await shot(`large-${rows}-${causes}`);
      await stop();
    }
  },

  async soak() {
    const path = fresh('soak');
    await start(path);
    await focusLabel('Add cause');
    const began = Date.now();
    let entries = 0;
    for (let i = 0; i < 150; i++) {
      await type(`Soak cause ${i}`, Key.ENTER);
      await driver.wait(
        async () => (await js(() => document.activeElement.getAttribute('aria-label'))) === 'Consequence',
        10000,
        undefined,
        20,
      );
      await type(`Soak consequence ${i}`, Key.ENTER);
      await type('LS', Key.ARROW_DOWN, Key.ENTER);
      await focusLabel('Add cause');
      entries++;
    }
    await sleep(2000);
    const message = await banner();
    await stop();
    const n = read(path, "SELECT COUNT(*) AS n FROM record WHERE text LIKE 'Soak cause%'")[0].n;
    const d = read(path, "SELECT COUNT(*) AS n FROM record WHERE detail LIKE 'Soak consequence%'")[0].n;
    report(
      `keyboard soak: ${entries} causes typed in ${Math.round((Date.now() - began) / 1000)} s, ` +
        `${n} causes and ${d} consequences in the file, message "${message}"`,
    );
  },
};

try {
  await sleep(1000);
  for (const [name, check] of Object.entries(checks)) {
    if (only.length && !only.includes(name)) continue;
    console.log(`--- ${name}`);
    try {
      await check();
    } catch (error) {
      report(`${name} could not finish: ${error.message.split('\n')[0]}`);
      process.exitCode = 1;
      await stop();
    }
  }
} finally {
  await stop();
  driverProcess.kill();
}
