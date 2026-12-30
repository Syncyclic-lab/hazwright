// Task 7 real-browser LAN Guest E2E test (H2 draft/cursor preservation, H3 live typing & screen switching).
// Launches the real Hazwright desktop app + a real headless Chromium browser via Playwright.
//
// Usage:
//   node tests/lan-guest.mjs [path-to-hazwright]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { Builder, By, Key, until } from 'selenium-webdriver';

const windows = process.platform === 'win32';
const exe = resolve(process.argv[2] ?? (windows ? 'target/release/hazwright.exe' : 'target/release/hazwright'));
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-lan-guest-'));
const study = join(folder, 'wide.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'wide', '--', study]);

const driverProcess = windows
  ? spawn(process.env.NATIVE_DRIVER ?? 'msedgedriver.exe', ['--port=4444'], { stdio: 'ignore' })
  : spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;
let browser;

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

const js = (fn, ...args) => driver.executeScript(fn, ...args);

try {
  await start();
  await pause(300);

  // Select row 1 consequence cell so RoomData points at row 1
  const row1ConsBox = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] [data-cell-box]'),
  );
  await row1ConsBox.click();
  await pause(200);

  // Start LAN Share in the desktop app
  await driver.findElement(By.css('footer.statusbar button.lan-share-btn')).click();
  await driver.wait(until.elementLocated(By.css('[data-testid="lan-share-dialog"]')), 10000);
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Start hosting on LAN"]')).click();
  await driver.wait(until.elementLocated(By.css('[data-testid="lan-pin"]')), 10000);

  const localUrl = (await driver.findElement(By.css('[data-testid="lan-local-url"]')).getText()).trim();
  const pin = (await driver.findElement(By.css('[data-testid="lan-pin"]')).getText()).trim();
  assert.ok(localUrl.startsWith('http://127.0.0.1:'), `Expected local URL, got "${localUrl}"`);
  assert.match(pin, /^\d{6}$/, `Expected 6-digit PIN, got "${pin}"`);

  // Launch a real headless Chromium guest browser and join via the LAN client HTML page
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(localUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#join-name', 'Chromium Guest');
  await page.fill('#join-pin', pin);
  await page.click('#join-form button[type="submit"]');
  await page.waitForSelector('#room-view:not(.hidden)', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#conn-pill')?.textContent?.trim() === 'Live', null, {
    timeout: 15000,
  });

  // Before control is granted, guest sees "View only" and has no Add safeguard input
  const initialRole = await page.textContent('#role-pill');
  assert.equal(initialRole?.trim(), 'View only', `Guest must start in View only mode (got "${initialRole}")`);
  assert.equal(await page.locator('input[placeholder="Add safeguard…"]').count(), 0, 'View-only guest must not see Add safeguard input');

  // Scribe gives control to Chromium Guest and closes LAN dialog
  await driver.wait(
    () => js(() => (document.querySelector('[data-testid="lan-clients"]')?.textContent ?? '').includes('Chromium Guest')),
    10000,
    'Chromium Guest must appear in Scribe LAN Share dialog',
  );
  await driver
    .findElement(
      By.xpath('//div[@data-testid="lan-clients"]//li[.//strong[normalize-space()="Chromium Guest"]]//button[normalize-space()="Give control"]'),
    )
    .click();
  await driver.wait(
    () => js(() => (document.querySelector('[data-testid="lan-control-badge"]')?.textContent ?? '').includes('Control: Chromium Guest')),
    10000,
  );
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Close"]')).click();
  await pause(250);

  // Guest immediately sees Control active and the Add safeguard input via SSE
  await page.waitForFunction(() => document.querySelector('#role-pill')?.textContent?.trim() === 'Control active', null, {
    timeout: 10000,
  });
  const sgInput = page.locator('input[placeholder="Add safeguard…"]');
  await sgInput.waitFor({ state: 'visible', timeout: 10000 });

  // ---- Task 7 (H2): Guest draft, focus, and cursor position survive Scribe edits & SSE updates ----
  await sgInput.click();
  await page.keyboard.type('PSV-401 relief');
  // Move cursor 7 characters left so it sits right after "PSV-401" (index 7)
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('ArrowLeft');
  }
  const beforeScribe = await page.evaluate(() => {
    const el = document.activeElement;
    return {
      placeholder: el?.getAttribute('placeholder') ?? '',
      value: el instanceof HTMLInputElement ? el.value : '',
      start: el instanceof HTMLInputElement ? el.selectionStart : -1,
    };
  });
  assert.equal(beforeScribe.placeholder, 'Add safeguard…');
  assert.equal(beforeScribe.value, 'PSV-401 relief');
  assert.equal(beforeScribe.start, 7);

  // Scribe edits Cause 1 on the desktop sheet and commits via Tab -> triggers multiple SSE broadcasts!
  const cause1Box = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="cause"] [data-cell-box]'),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), cause1Box);
  await pause(120);
  await driver.actions().doubleClick(cause1Box).perform();
  await pause(150);
  const cause1Ta = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="cause"] textarea'),
  );
  await cause1Ta.sendKeys(' SCRIBE_PING', Key.TAB);
  await pause(450);

  // Confirm guest received Scribe's update AND kept its draft text, focus, and cursor position!
  await page.waitForFunction(() => (document.body.textContent ?? '').includes('SCRIBE_PING'), null, { timeout: 10000 });
  const afterScribe = await page.evaluate(() => {
    const el = document.activeElement;
    return {
      placeholder: el?.getAttribute('placeholder') ?? '',
      value: el instanceof HTMLInputElement ? el.value : '',
      start: el instanceof HTMLInputElement ? el.selectionStart : -1,
    };
  });
  assert.equal(afterScribe.placeholder, 'Add safeguard…', 'H2: Add safeguard input must keep focus after SSE update');
  assert.equal(afterScribe.value, 'PSV-401 relief', 'H2: Half-typed safeguard draft must NOT be erased by SSE update');
  assert.equal(afterScribe.start, 7, `H2: Cursor position must stay at index 7 after SSE update (got ${afterScribe.start})`);

  // Guest submits the safeguard -> clears input on 200 OK and appears live on Scribe's worksheet!
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    () => (document.querySelector('input[placeholder="Add safeguard…"]')?.value ?? 'x') === '',
    null,
    { timeout: 10000 },
  );
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('tbody.cause-group td[data-col="safeguards"]')].some((td) =>
          (td.textContent ?? '').includes('PSV-401 relief'),
        ),
      ),
    10000,
    'H2: Submitted guest safeguard must appear live on the Scribe worksheet',
  );
  console.log('PASS Task 7 (H2): Guest draft text, focus, and cursor survived Scribe SSE updates and committed cleanly');

  // ---- Task 7 (H3): Live keystrokes appear on guest browser BEFORE Scribe leaves the cell ----
  const cons1Box = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] [data-cell-box]'),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), cons1Box);
  await pause(120);
  await driver.actions().doubleClick(cons1Box).perform();
  await pause(150);
  const cons1Ta = await driver.findElement(
    By.css('tbody.cause-group:nth-of-type(1) tr[data-scenario]:nth-of-type(1) td[data-col="consequence"] textarea'),
  );
  await cons1Ta.sendKeys(' LIVE_KEYSTROKE_VISIBLE');

  // Wait for Chromium guest to render the unsaved live keystrokes while Scribe is STILL in the cell!
  await page.waitForFunction(() => (document.body.textContent ?? '').includes('LIVE_KEYSTROKE_VISIBLE'), null, {
    timeout: 10000,
  });
  // Also confirm "Being edited by Scribe" badge shows on that card
  const hasScribeLockLabel = await page.evaluate(() => (document.body.textContent ?? '').includes('Being edited by Scribe'));
  assert.ok(hasScribeLockLabel, 'Task 6/7: Guest must see "Being edited by Scribe" while Scribe is actively editing the cell');

  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, '01-lan-guest-live-typing.png') });
  }
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(200);
  console.log('PASS Task 7 (H3 live typing): Guest browser rendered live Scribe keystrokes and scribe lock indicator');

  // ---- Task 7 (H3): Switching Scribe to Checklists updates guest browser to Checklists view ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="Checklists"]')).click();
  await page.waitForFunction(() => (document.body.textContent ?? '').includes('Checklist —'), null, {
    timeout: 10000,
  });
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, '02-lan-guest-checklists.png') });
  }
  console.log('PASS Task 7 (H3 screen switching): Guest browser switched cleanly to Checklists view');

  console.log('ALL TASK 7 REAL-BROWSER LAN GUEST CHECKS PASSED');
} catch (err) {
  console.error('LAN GUEST E2E ERROR:', err);
  throw err;
} finally {
  await browser?.close().catch(() => {});
  kill();
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Windows may briefly keep SQLite handle open while exiting.
  }
}
