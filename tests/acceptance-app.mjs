// Cross-platform (Windows WebView2 + Linux tauri-driver) Acceptance Gate E2E suite.
// Verifies user-worded pass/fail criteria from docs/ACCEPTANCE.md against the real desktop binary
// and captures screenshots when SHOTS=<dir> is set.
//
// Usage:
//   node tests/acceptance-app.mjs [path-to-hazwright]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder, By, Key, until } from 'selenium-webdriver';

const windows = process.platform === 'win32';
const exe = resolve(process.argv[2] ?? (windows ? 'target/release/hazwright.exe' : 'target/release/hazwright'));
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-acceptance-'));
const study = join(folder, 'acceptance.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', study]);

const driverProcess = windows
  ? spawn(process.env.NATIVE_DRIVER ?? 'msedgedriver.exe', ['--port=4444'], { stdio: 'ignore' })
  : spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (ms = 400) => driver.sleep(ms);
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
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 30000);
};

const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};

const js = (fn, ...args) => driver.executeScript(fn, ...args);
const chord = (mod, key) => driver.actions().keyDown(mod).sendKeys(key).keyUp(mod).perform();

async function measureTopBar(label) {
  const metrics = await js(() => {
    const bar = document.querySelector('header.bar');
    const barRect = bar.getBoundingClientRect();
    const controls = [...bar.querySelectorAll('button')].filter((el) => el.offsetParent !== null);
    const items = controls.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        text: el.textContent.trim(),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
        height: Math.round(r.height),
        width: Math.round(r.width),
      };
    });
    return { innerWidth: window.innerWidth, barHeight: Math.round(barRect.height), items };
  });

  const heights = metrics.items.map((i) => i.height);
  const tops = metrics.items.map((i) => i.top);
  const minH = Math.min(...heights);
  const maxH = Math.max(...heights);
  const minTop = Math.min(...tops);
  const maxTop = Math.max(...tops);
  const maxRight = Math.max(...metrics.items.map((i) => i.right));

  assert.ok(
    maxH - minH <= 2,
    `${label}: top bar button heights must be uniform (spread ${minH}..${maxH}px): ${JSON.stringify(metrics.items)}`,
  );
  assert.ok(
    maxTop - minTop <= 6,
    `${label}: top bar buttons must stay on one row at ${metrics.innerWidth}px (tops ${minTop}..${maxTop}px): ${JSON.stringify(metrics.items)}`,
  );
  assert.ok(
    maxRight <= metrics.innerWidth + 2,
    `${label}: top bar must not overflow viewport right (${maxRight} > ${metrics.innerWidth})`,
  );
  return metrics;
}

try {
  await sleep(1000);
  await start();

  // ---- A24: Checklists directly accessible in top-level navigation ----
  const navLabels = await js(() => [...document.querySelectorAll('header.bar .views button')].map((b) => b.textContent.trim()));
  assert.ok(navLabels.includes('Checklists'), `A24: Checklists must be in top nav bar, got: ${navLabels.join(', ')}`);
  await driver.findElement(By.xpath('//header//button[normalize-space()="Checklists"]')).click();
  await driver.wait(until.elementLocated(By.css('.chk-screen')), 10000);
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('table.sheet')), 10000);
  console.log('PASS A24: Checklists is directly accessible in top navigation');

  // ---- A09: Top bar uniform height & single-row at 1093x768 (1366x768 @ 125% scaling) ----
  await driver.manage().window().setRect({ width: 1093, height: 768 }).catch(() => {});
  await pause(400);
  await shot('01-topbar-compact-1093');
  const compactBar = await measureTopBar('A09 compact @ 1093px');

  // Switch to Comfortable density
  await driver.findElement(By.css('.statusbar button[title*="Ctrl+Shift+D"], .statusbar button.density, .statusbar button[aria-label*="spacing"]'))
    .catch(() => driver.findElement(By.xpath('//footer//button[contains(., "Compact") or contains(., "Comfortable")]')))
    .then((b) => b.click());
  await pause(400);
  const densityAfter = await js(() => document.documentElement.dataset.density ?? 'compact');
  assert.equal(densityAfter, 'comfortable', 'A09: density switched to comfortable');
  await shot('02-topbar-comfortable-1093');
  const comfortBar = await measureTopBar('A09 comfortable @ 1093px');
  assert.ok(
    comfortBar.items[0].height > compactBar.items[0].height,
    `A09: comfortable height (${comfortBar.items[0].height}) should grow uniformly over compact (${compactBar.items[0].height})`,
  );

  // Switch back to Compact and capture 1366x768 sheet check (A29)
  await driver.findElement(By.xpath('//footer//button[contains(., "Compact") or contains(., "Comfortable")]')).click();
  await pause(300);
  await driver.manage().window().setRect({ width: 1366, height: 768 }).catch(() => {});
  await pause(400);
  await shot('03-sheet-compact-1366');
  const recVisible = await js(() => {
    const th = [...document.querySelectorAll('table.sheet th')].find((el) => /recommend/i.test(el.textContent));
    if (!th) return false;
    const r = th.getBoundingClientRect();
    return r.left < window.innerWidth && r.right <= window.innerWidth + 2 && r.width >= 90;
  });
  assert.ok(recVisible, 'A29: Recommendations column header must fit completely inside 1366x768 viewport');
  console.log('PASS A09 & A29: Top bar uniform in compact & comfortable, 1366px sheet legible');

  // ---- A10: Keys popover has zero overflow and closes on click-away & Escape ----
  await driver.findElement(By.css('header.bar .keys-trigger')).click();
  await driver.wait(until.elementLocated(By.css('.keys-popover')), 5000);
  await pause(200);
  await shot('04-keys-popover');
  const keysOverflow = await js(() => {
    const pop = document.querySelector('.keys-popover');
    const popR = pop.getBoundingClientRect();
    const dds = [...pop.querySelectorAll('dd')];
    const bad = [];
    for (const dd of dds) {
      const r = dd.getBoundingClientRect();
      if (dd.scrollWidth > dd.clientWidth + 1 || r.right > popR.right + 1) {
        bad.push({ text: dd.textContent, scrollW: dd.scrollWidth, clientW: dd.clientWidth, right: r.right, popRight: popR.right });
      }
    }
    return bad;
  });
  assert.deepEqual(keysOverflow, [], `A10: Keys popover must not overflow: ${JSON.stringify(keysOverflow)}`);

  // Click away closes Keys popover
  await driver.findElement(By.css('header.bar > strong')).click();
  await pause(250);
  assert.equal((await driver.findElements(By.css('.keys-popover'))).length, 0, 'A10: clicking outside must close Keys popover');

  // Re-open and Escape closes Keys popover
  await driver.findElement(By.css('header.bar .keys-trigger')).click();
  await driver.wait(until.elementLocated(By.css('.keys-popover')), 5000);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(250);
  assert.equal((await driver.findElements(By.css('.keys-popover'))).length, 0, 'A10: Escape must close Keys popover');
  console.log('PASS A10: Keys popover has zero overflow and closes on click-away & Escape');

  // ---- A16 & A17: Room view toggle open/close & native fullscreen ----
  const mainHandle = await driver.getWindowHandle();
  const roomBtn = await driver.findElement(By.xpath('//header//button[normalize-space()="Room view"]'));
  await roomBtn.click();

  // Wait for the Room view window to open and handshake back to main (aria-pressed="true" + statusbar)
  await driver.wait(
    async () => {
      const state = await js(() => ({
        pressed: document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed'),
        status: document.querySelector('.statusbar')?.textContent ?? '',
        err: document.querySelector('.message.error')?.textContent ?? '',
      }));
      if (state.err) throw new Error(`Room view error banner: ${state.err}`);
      return state.pressed === 'true' && /Room view (open|live|frozen)/i.test(state.status);
    },
    15000,
    'A16: Room view window opened and connected',
  );

  const handlesWhenOpen = await driver.getAllWindowHandles();
  if (handlesWhenOpen.length >= 2) {
    const roomHandle = handlesWhenOpen.find((h) => h !== mainHandle);
    await driver.switchTo().window(roomHandle);
    await driver.wait(until.elementLocated(By.css('.room header')), 15000);

    // Check Full screen button exists & toggles (A17)
    const fsBtn = await driver.findElement(By.xpath('//main[contains(@class,"room")]//button[contains(., "Full screen")]'));
    await fsBtn.click();
    await pause(500);
    await shot('05-room-fullscreen');
    if (windows) {
      const fsPressed = await js(() =>
        document.querySelector('main.room button[title="F11"]')?.getAttribute('aria-pressed'),
      );
      assert.equal(fsPressed, 'true', 'A17: Room view enters true native fullscreen on Windows');
      await driver.findElement(By.css('main.room button[title="F11"]')).click();
      await pause(400);
      const fsAfter = await js(() =>
        document.querySelector('main.room button[title="F11"]')?.getAttribute('aria-pressed'),
      );
      assert.equal(fsAfter, 'false', 'A17: Room view exits fullscreen cleanly on Windows');
    }
    await driver.switchTo().window(mainHandle);
    await pause(300);
  } else if (windows) {
    // msedgedriver in debuggerAddress mode may only enumerate the main WebView2 handle;
    // verify native Windows OS fullscreen directly via the Tauri room commands.
    const entered = await driver.executeAsyncScript((done) => {
      window.__TAURI_INTERNALS__.invoke('set_room_fullscreen', { fullscreen: true }).then(done, (e) => done(`ERR:${e}`));
    });
    assert.equal(entered, true, `A17: Windows Room view must enter native fullscreen (got ${entered})`);
    const queried = await driver.executeAsyncScript((done) => {
      window.__TAURI_INTERNALS__.invoke('get_room_fullscreen').then(done, (e) => done(`ERR:${e}`));
    });
    assert.equal(queried, true, `A17: get_room_fullscreen must report true (got ${queried})`);
    const exited = await driver.executeAsyncScript((done) => {
      window.__TAURI_INTERNALS__.invoke('set_room_fullscreen', { fullscreen: false }).then(done, (e) => done(`ERR:${e}`));
    });
    assert.equal(exited, false, `A17: Windows Room view must exit native fullscreen cleanly (got ${exited})`);
  } else {
    assert.fail('A16: Expected 2 window handles on Linux when Room view is open');
  }

  // Click Room view button a second time to close it (A16)
  const pressedWhileOpen = await js(() => document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed'));
  assert.equal(pressedWhileOpen, 'true', 'A16: Room view button indicates open state');
  await driver.findElement(By.css('header.bar .room-btn')).click();
  await driver.wait(
    async () => {
      const state = await js(() => ({
        pressed: document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed'),
        status: document.querySelector('.statusbar')?.textContent ?? '',
      }));
      const handles = await driver.getAllWindowHandles();
      return state.pressed === 'false' && /Room view closed/i.test(state.status) && handles.length === 1;
    },
    15000,
    'A16: Clicking Room view again must close it',
  );
  console.log('PASS A16 & A17: Room view toggles open/closed and supports fullscreen');

  // ---- A28a: Quick Parking Lot preserves Category & Deviation ----
  await driver.actions().keyDown(Key.CONTROL).keyDown(Key.SHIFT).sendKeys('n').keyUp(Key.SHIFT).keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('#quick-pl-text')), 10000);
  await driver.findElement(By.css('#quick-pl-text')).sendKeys('Confirm PSV-101 relief capacity');
  const chosenCat = await js(() => document.querySelector('#quick-pl-cat')?.value);
  assert.equal(chosenCat, 'question', 'A28a: default category in Quick Parking Lot is question');
  const chosenDevName = await js(() => {
    const sel = document.querySelector('#quick-pl-dev');
    return sel?.selectedOptions?.[0]?.textContent?.trim() ?? '';
  });
  assert.ok(chosenDevName && chosenDevName !== 'Any deviation', `A28a: active deviation is selected (got "${chosenDevName}")`);
  await shot('06-quick-parking-dialog');
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Add item"]')).click();
  await pause(400);

  // Open Parking Lot / PSI Drawer and verify saved category + deviation
  await driver.actions().keyDown(Key.CONTROL).keyDown(Key.SHIFT).sendKeys('q').keyUp(Key.SHIFT).keyUp(Key.CONTROL).perform();
  await driver.wait(until.elementLocated(By.css('.psi-drawer .psi-item')), 10000);
  await pause(200);
  await shot('07-parking-drawer-saved');
  const savedItem = await js(() => {
    const card = document.querySelector('.psi-drawer .psi-item');
    return {
      badge: card?.querySelector('.psi-badge')?.textContent?.trim() ?? '',
      loc: card?.querySelector('.psi-node-chip')?.textContent?.trim() ?? '',
      title: card?.querySelector('.psi-item-title')?.textContent?.trim() ?? '',
    };
  });
  assert.equal(savedItem.title, 'Confirm PSV-101 relief capacity');
  assert.equal(savedItem.badge, 'Question', `A28a: category must remain Question, not Off-Topic (got "${savedItem.badge}")`);
  assert.ok(
    savedItem.loc.includes(chosenDevName),
    `A28a: saved parking lot item must retain deviation "${chosenDevName}" (got "${savedItem.loc}")`,
  );
  await driver.findElement(By.css('.psi-drawer button[aria-label="Close Parking Lot Drawer"]')).click();
  await pause(200);
  console.log('PASS A28a: Quick Parking Lot preserves Question category and deviation');

  // ---- A21: Report Builder appendix sections are in the section list, toggleable & reorderable ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="Report"]')).click();
  await driver.wait(until.elementLocated(By.css('.report-sections summary')), 15000);
  await driver.wait(
    () => js(() => /^\d+ pages?$/.test(document.querySelector('.report-count')?.textContent ?? '')),
    30000,
  );
  const initialHeadings = await js(() => [...document.querySelectorAll('.report-sections summary')].map((s) => s.textContent.trim()));
  for (const required of ['Parking Lot & PSI Gaps', 'Compliance Checklists', 'Safety-Critical Equipment (SCE) Register']) {
    assert.ok(initialHeadings.includes(required), `A21: "${required}" must appear in Report Builder sections list`);
  }

  // Move "Parking Lot & PSI Gaps" to the very top using its drag handle Move to top / ArrowUp keyboard action
  await js(() => {
    const items = [...document.querySelectorAll('.report-sections > li')];
    const pl = items.find((li) => li.querySelector('summary')?.textContent?.includes('Parking Lot'));
    const grip = pl?.querySelector('button');
    grip?.scrollIntoView({ block: 'center' });
    grip?.focus();
  });
  // Press ArrowUp enough times to move Parking Lot above HAZOP worksheets
  const hazopIdxBefore = initialHeadings.findIndex((h) => h === 'HAZOP worksheets');
  const plIdxBefore = initialHeadings.findIndex((h) => h.includes('Parking Lot'));
  assert.ok(plIdxBefore > hazopIdxBefore, 'initially Parking Lot is after HAZOP worksheets');
  for (let i = 0; i <= plIdxBefore - hazopIdxBefore; i++) {
    await driver.actions().sendKeys(Key.ARROW_UP).perform();
    await pause(80);
  }
  await pause(500);
  await driver.wait(
    () => js(() => /^\d+ pages?$/.test(document.querySelector('.report-count')?.textContent ?? '')),
    30000,
  );
  const reorderedHeadings = await js(() => [...document.querySelectorAll('.report-sections summary')].map((s) => s.textContent.trim()));
  const hazopIdxAfter = reorderedHeadings.findIndex((h) => h === 'HAZOP worksheets');
  const plIdxAfter = reorderedHeadings.findIndex((h) => h.includes('Parking Lot'));
  assert.ok(
    plIdxAfter < hazopIdxAfter,
    `A21: Parking Lot (${plIdxAfter}) must be movable above HAZOP worksheets (${hazopIdxAfter})`,
  );

  // Toggle SCE section off
  const sceCheckbox = await driver.findElement(
    By.css('.report-sections input[type="checkbox"][aria-label*="Safety-Critical Equipment"]'),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), sceCheckbox);
  await sceCheckbox.click();
  await pause(400);
  assert.equal(await sceCheckbox.isSelected(), false, 'A21: SCE appendix section can be unchecked');
  await shot('08-report-sections-reordered');
  console.log('PASS A21: Appendix sections are controllable, toggleable, and reorderable');

  console.log('ALL GATE 0 ACCEPTANCE CHECKS PASSED');
} finally {
  kill();
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  rmSync(folder, { recursive: true, force: true });
}
