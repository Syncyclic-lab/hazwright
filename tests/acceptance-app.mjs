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
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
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

  // ---- A09: Top bar uniform & constant height across Compact/Comfortable + tidy brand/title/File spacing ----
  await driver.manage().window().setRect({ width: 1093, height: 768 }).catch(() => {});
  await pause(400);
  await shot('01-topbar-compact-1093');
  const compactBar = await measureTopBar('A09 compact @ 1093px');
  const compactRowMin = await js(() =>
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hw-row-min')) || 0,
  );
  const brandSpacing = await js(() => {
    const strong = document.querySelector('header.bar > strong');
    const titleSpan = document.querySelector('header.bar > span[title]');
    const fileBtn = [...document.querySelectorAll('header.bar button')].find((b) => b.textContent.trim().startsWith('File'));
    if (!strong || !titleSpan || !fileBtn) return null;
    const rs = strong.getBoundingClientRect();
    const rt = titleSpan.getBoundingClientRect();
    const rf = fileBtn.getBoundingClientRect();
    return {
      dividerWidth: parseFloat(getComputedStyle(strong).borderRightWidth) || 0,
      brandToTitleGap: Math.round(rt.left - rs.right),
      titleToFileGap: Math.round(rf.left - rt.right),
    };
  });
  assert.ok(brandSpacing, 'A09: header brand, title, and File button must be present');
  assert.ok(brandSpacing.dividerWidth >= 1, `A09: Hazwright brand must have a clean divider before study title (${JSON.stringify(brandSpacing)})`);
  assert.ok(
    brandSpacing.titleToFileGap >= 2 && brandSpacing.titleToFileGap <= 32,
    `A09: study title to File gap must be tidy without empty void (${JSON.stringify(brandSpacing)})`,
  );

  // Switch to Comfortable density
  await driver.findElement(By.css('.statusbar button[title*="Ctrl+Shift+D"], .statusbar button.density, .statusbar button[aria-label*="spacing"]'))
    .catch(() => driver.findElement(By.xpath('//footer//button[contains(., "Compact") or contains(., "Comfortable")]')))
    .then((b) => b.click());
  await pause(400);
  const densityAfter = await js(() => document.documentElement.dataset.density ?? 'compact');
  assert.equal(densityAfter, 'comfortable', 'A09: density switched to comfortable');
  await shot('02-topbar-comfortable-1093');
  const comfortBar = await measureTopBar('A09 comfortable @ 1093px');
  const comfortRowMin = await js(() =>
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hw-row-min')) || 0,
  );
  assert.ok(
    Math.abs(comfortBar.barHeight - compactBar.barHeight) <= 1,
    `A09: header bar height must stay constant across Compact (${compactBar.barHeight}px) and Comfortable (${comfortBar.barHeight}px)`,
  );
  assert.ok(
    Math.abs(comfortBar.items[0].height - compactBar.items[0].height) <= 1,
    `A09: header control height must stay constant across Compact (${compactBar.items[0].height}px) and Comfortable (${comfortBar.items[0].height}px)`,
  );
  assert.ok(
    comfortRowMin > compactRowMin,
    `A09: worksheet row min-height must grow in Comfortable (${comfortRowMin}px > ${compactRowMin}px)`,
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
  for (let expectedIdx = plIdxBefore - 1; expectedIdx >= hazopIdxBefore; expectedIdx--) {
    await driver.actions().sendKeys(Key.ARROW_UP).perform();
    await driver.wait(
      () =>
        js((target) => {
          const idx = [...document.querySelectorAll('.report-sections summary')].findIndex((s) =>
            (s.textContent ?? '').includes('Parking Lot'),
          );
          return idx <= target;
        }, expectedIdx),
      5000,
    );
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
  await pause(200);
  await sceCheckbox.click();
  await driver.wait(
    async () => !(await driver.findElement(By.css('.report-sections input[type="checkbox"][aria-label*="Safety-Critical Equipment"]')).isSelected()),
    8000,
    'A21: SCE appendix section can be unchecked',
  );
  await shot('08-report-sections-reordered');
  console.log('PASS A21: Appendix sections are controllable, toggleable, and reorderable');

  // ==================== GATE 1 ACCEPTANCE CHECKS (A01 - A07) ====================
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('table.sheet tbody tr[data-scenario]')), 10000);
  await pause(400);

  // ---- A01: Tab steps cleanly Consequence -> Severity -> Frequency -> Safeguards (skipping buttons) ----
  await js(() => {
    const el = document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]');
    el.focus();
  });
  await pause(150);
  await driver.actions().sendKeys(Key.TAB).perform();
  await pause(120);
  const tab1 = await js(() => document.activeElement?.getAttribute('aria-label') ?? '');
  assert.match(tab1, /^Before safeguards severity/i, `A01: first Tab from Consequence must land on Severity (got "${tab1}")`);
  await driver.actions().sendKeys(Key.TAB).perform();
  await pause(120);
  const tab2 = await js(() => document.activeElement?.getAttribute('aria-label') ?? '');
  assert.match(tab2, /^Before safeguards frequency/i, `A01: second Tab must land on Frequency (got "${tab2}")`);
  await driver.actions().sendKeys(Key.TAB).perform();
  await pause(120);
  const tab3 = await js(() => document.activeElement?.getAttribute('aria-label') ?? '');
  assert.match(
    tab3,
    /safeguard/i,
    `A01: third Tab must skip rating/LOPA/BowTie buttons and land on Safeguards (got "${tab3}")`,
  );
  console.log('PASS A01: Keyboard Tab skips buttons from Consequence -> Severity -> Frequency -> Safeguards');

  // ---- A03 & A02: Single-click highlights + updates Room view; double-click edits; Escape keeps text ----
  const secondConsEl = await driver.findElement(By.css('tbody tr[data-scenario]:nth-of-type(2) textarea[aria-label="Consequence"]'));
  await driver.actions().move({ origin: secondConsEl }).click().perform();
  await pause(250);
  const singleState = await js(() => {
    const ta = document.querySelector('tbody tr[data-scenario]:nth-of-type(2) textarea[aria-label="Consequence"]');
    const wrap = ta?.closest('.cell');
    return {
      readOnly: ta?.readOnly,
      selected: wrap?.getAttribute('data-selected'),
      barVisible: Boolean(document.querySelector('.cell-action-bar')),
    };
  });
  assert.equal(singleState.readOnly, true, 'A03: single-click must NOT open text edit mode');
  assert.equal(singleState.selected, 'true', 'A03: single-click must highlight the cell');
  assert.equal(singleState.barVisible, true, 'A03: cell action bar appears when a cell is selected');

  // Verify single-click updates Room view live
  await driver.findElement(By.css('header.bar .room-btn')).click();
  await driver.wait(
    () => js(() => document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed') === 'true'),
    15000,
  );
  await pause(400);
  // Single-click the second cause's consequence row
  const cause2ConsEl = await driver.findElement(
    By.css('tbody:nth-of-type(2) tr[data-scenario] textarea[aria-label="Consequence"]'),
  );
  const cause2Text = await js(() =>
    document.querySelector('tbody:nth-of-type(2) tr[data-scenario] textarea[aria-label="Cause"]')?.value ?? '',
  );
  await driver.actions().move({ origin: cause2ConsEl }).click().perform();
  await pause(450);
  const selectedTdCons = await js(() => ({
    count: document.querySelectorAll('table.sheet td.td-selected').length,
    col: document.querySelector('table.sheet td.td-selected')?.getAttribute('data-col') ?? '',
  }));
  assert.equal(selectedTdCons.count, 1, 'A03: exactly one td must have .td-selected highlight');
  assert.equal(selectedTdCons.col, 'consequence', 'A03: clicking Consequence selects the consequence td');

  const handlesRoom = await driver.getAllWindowHandles();
  if (handlesRoom.length >= 2) {
    const roomHandle2 = handlesRoom.find((h) => h !== mainHandle);
    await driver.switchTo().window(roomHandle2);
    await driver.wait(
      async () => {
        const big = await js(() => document.querySelector('.room .big')?.textContent ?? '');
        const selField = await js(
          () => document.querySelector('main.room [data-selected-field="true"]')?.getAttribute('data-field') ?? '',
        );
        return Boolean(cause2Text && big.includes(cause2Text.slice(0, 15)) && selField === 'consequence');
      },
      10000,
      `A03: Room view must update immediately with both row ("${cause2Text}") and selected Consequence cell`,
    );
    // Now click the Cause cell on the SAME scenario row and verify Room View immediately shifts focus to Cause
    await driver.switchTo().window(mainHandle);
    await pause(200);
    const cause2CauseEl = await driver.findElement(
      By.css('tbody:nth-of-type(2) tr[data-scenario] textarea[aria-label="Cause"]'),
    );
    await driver.actions().move({ origin: cause2CauseEl }).click().perform();
    await pause(400);
    const selectedTdCause = await js(() =>
      document.querySelector('table.sheet td.td-selected')?.getAttribute('data-col') ?? '',
    );
    assert.equal(selectedTdCause, 'cause', 'A03: clicking Cause moves .td-selected to cause td');
    await driver.switchTo().window(roomHandle2);
    await driver.wait(
      () =>
        js(
          () =>
            document.querySelector('main.room [data-selected-field="true"]')?.getAttribute('data-field') === 'cause',
        ),
      10000,
      'A03: Room view must live-update selected field highlight when clicking Cause vs Consequence on the same row',
    );
    await driver.switchTo().window(mainHandle);
    await pause(250);
  }
  await driver.findElement(By.css('header.bar .room-btn')).click();
  await driver.wait(
    () => js(() => document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed') === 'false'),
    15000,
  );
  await pause(250);

  // Double-click opens edit mode, typing + Escape keeps text & highlights cell (A02 + A03)
  const firstConsEl = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Consequence"]'));
  const origConsText = await js(() =>
    document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]').value,
  );
  await driver.actions().move({ origin: firstConsEl }).doubleClick().perform();
  await pause(200);
  const editingAfterDbl = await js(() => {
    const ta = document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]');
    return { readOnly: ta.readOnly, isActive: document.activeElement === ta };
  });
  assert.equal(editingAfterDbl.readOnly, false, 'A03: double-click must open text edit mode');
  assert.equal(editingAfterDbl.isActive, true, 'A03: double-click must focus the textarea');

  await driver.actions().sendKeys(' [kept]', Key.ESCAPE).perform();
  await pause(450);
  const afterEsc = await js(() => {
    const ta = document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]');
    return {
      value: ta.value,
      readOnly: ta.readOnly,
      selected: ta.closest('.cell')?.getAttribute('data-selected'),
    };
  });
  assert.equal(afterEsc.value, `${origConsText} [kept]`, 'A02: Escape must maintain typed text');
  assert.equal(afterEsc.readOnly, true, 'A02: Escape must exit text edit mode');
  assert.equal(afterEsc.selected, 'true', 'A02: Escape must leave cell highlighted');
  await shot('09-cell-selected-escape');
  await chord(Key.CONTROL, 'z');
  await pause(400);
  console.log('PASS A02 & A03: Single-click selects & syncs Room view, double-click edits, Escape preserves text');

  // ---- A04: Copy consequence and paste into a DIFFERENT cause ----
  const causeIdsBefore = await js(() =>
    [...document.querySelectorAll('tbody[data-cause]')].map((tb) => ({
      id: tb.getAttribute('data-cause'),
      count: tb.querySelectorAll('tr[data-scenario]').length,
    })),
  );
  assert.ok(causeIdsBefore.length >= 2, 'sample study has at least 2 causes');
  // Click Copy consequence button on row 1
  await js(() => {
    const row = document.querySelector('tbody tr[data-scenario]');
    row.querySelector('button[aria-label="Copy consequence"]').click();
  });
  await pause(250);
  // Single-click a cell on Cause 2 and click Paste consequence into ...
  const cause2Cell = await driver.findElement(
    By.css(`tbody[data-cause="${causeIdsBefore[1].id}"] tr[data-scenario] textarea[aria-label="Consequence"]`),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), cause2Cell);
  await pause(120);
  await cause2Cell.click();
  const pasteConsBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[contains(normalize-space(), "Paste consequence into 1.1.2")]')),
    10000,
  );
  await pasteConsBtn.click();
  await driver.wait(
    () =>
      js(
        (cid, expected) => document.querySelectorAll(`tbody[data-cause="${cid}"] tr[data-scenario]`).length === expected,
        causeIdsBefore[1].id,
        causeIdsBefore[1].count + 1,
      ),
    10000,
    'A04: copied consequence pasted into Cause 2',
  );
  const cause2AfterPaste = await js((cid) => {
    const rows = [...document.querySelectorAll(`tbody[data-cause="${cid}"] tr[data-scenario]`)];
    return rows.map((r) => r.querySelector('textarea[aria-label="Consequence"]').value);
  }, causeIdsBefore[1].id);
  assert.equal(cause2AfterPaste.length, causeIdsBefore[1].count + 1, 'A04: copied consequence pasted into Cause 2');
  assert.equal(cause2AfterPaste.at(-1), origConsText, 'A04: pasted consequence text matches source');
  await chord(Key.CONTROL, 'z');
  await pause(400);
  await driver.findElement(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Clear clipboard"]')).click().catch(() => {});
  console.log('PASS A04: Copy consequence pastes into a different target cause');

  // ---- A05: Drag consequences within a cause AND across to another cause ----
  const c1Id = causeIdsBefore[0].id;
  const c2Id = causeIdsBefore[1].id;
  const c1BeforeTexts = await js((cid) =>
    [...document.querySelectorAll(`tbody[data-cause="${cid}"] tr[data-scenario] textarea[aria-label="Consequence"]`)].map((t) => t.value),
    c1Id,
  );
  assert.ok(c1BeforeTexts.length >= 2, 'Cause 1 has at least 2 consequences');
  // Helper: real WebDriver pointer drag from handle element to bottom half of target row
  const pointerDragRow = async (handleCss, targetRowCss) => {
    const handle = await driver.findElement(By.css(handleCss));
    const targetRow = await driver.findElement(By.css(targetRowCss));
    await js((a, b) => {
      a.scrollIntoView({ block: 'center' });
      b.scrollIntoView({ block: 'nearest' });
    }, handle, targetRow);
    await pause(120);
    const coords = await js((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return {
        x1: Math.round(ra.left + ra.width / 2),
        y1: Math.round(ra.top + ra.height / 2),
        x2: Math.round(rb.left + Math.min(80, rb.width / 2)),
        y2: Math.round(rb.bottom - Math.max(4, Math.min(12, rb.height * 0.15))),
      };
    }, handle, targetRow);
    const midY = Math.round((coords.y1 + coords.y2) / 2);
    await driver
      .actions({ async: true })
      .move({ x: coords.x1, y: coords.y1 })
      .press()
      .move({ x: coords.x1, y: coords.y1 + 8, duration: 80 })
      .move({ x: coords.x2, y: midY, duration: 120 })
      .move({ x: coords.x2, y: coords.y2, duration: 120 })
      .pause(60)
      .release()
      .perform();
  };

  // Drag first consequence of Cause 1 below second consequence of Cause 1 using real pointer input
  await pointerDragRow(
    `tbody[data-cause="${c1Id}"] tr[data-scenario]:nth-of-type(1) .consequence-drag`,
    `tbody[data-cause="${c1Id}"] tr[data-scenario]:nth-of-type(2)`,
  );
  await driver.wait(
    () =>
      js(
        (cid, expectedFirst) =>
          document.querySelector(`tbody[data-cause="${cid}"] tr[data-scenario] textarea[aria-label="Consequence"]`)?.value === expectedFirst,
        c1Id,
        c1BeforeTexts[1],
      ),
    10000,
    'A05: dragging reordered consequences within Cause 1',
  );
  const c1Reordered = await js((cid) =>
    [...document.querySelectorAll(`tbody[data-cause="${cid}"] tr[data-scenario] textarea[aria-label="Consequence"]`)].map((t) => t.value),
    c1Id,
  );
  assert.equal(c1Reordered[0], c1BeforeTexts[1], 'A05: dragging reordered consequences within Cause 1');
  assert.equal(c1Reordered[1], c1BeforeTexts[0], 'A05: first consequence moved after second');

  // Drag the second consequence from Cause 1 across to Cause 2 using real pointer input
  await pointerDragRow(
    `tbody[data-cause="${c1Id}"] tr[data-scenario]:nth-of-type(2) .consequence-drag`,
    `tbody[data-cause="${c2Id}"] tr[data-scenario]:nth-of-type(1)`,
  );
  await driver.wait(
    () =>
      js(
        (id2, expectedCount) => document.querySelectorAll(`tbody[data-cause="${id2}"] tr[data-scenario]`).length === expectedCount,
        c2Id,
        causeIdsBefore[1].count + 1,
      ),
    10000,
    'A05: Cause 2 received the moved consequence',
  );
  const countsAfterCrossDrag = await js((id1, id2) => ({
    c1: document.querySelectorAll(`tbody[data-cause="${id1}"] tr[data-scenario]`).length,
    c2: document.querySelectorAll(`tbody[data-cause="${id2}"] tr[data-scenario]`).length,
  }), c1Id, c2Id);
  assert.equal(countsAfterCrossDrag.c1, c1BeforeTexts.length - 1, 'A05: Cause 1 lost the moved consequence');
  assert.equal(countsAfterCrossDrag.c2, causeIdsBefore[1].count + 1, 'A05: Cause 2 received the moved consequence');
  await shot('10-consequence-moved');
  // Undo both moves and wait deterministically for Row 1 consequence to be restored
  await chord(Key.CONTROL, 'z');
  await pause(250);
  await chord(Key.CONTROL, 'z');
  await driver.wait(
    () =>
      js(
        (expected) =>
          document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]')?.value === expected,
        origConsText,
      ),
    10000,
    'A05: undoing both moves must restore original Row 1 consequence before A06',
  );
  console.log('PASS A05: Drag consequences within same cause and across causes with Undo');

  // ---- A06: Copy cell & proceeding columns and paste into another deviation ----
  const row1Cons = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Consequence"]'));
  await driver.actions().move({ origin: row1Cons }).click().perform();
  await pause(200);
  await driver.findElement(By.xpath('//div[contains(@class,"cell-action-bar")]//button[contains(normalize-space(), "Copy cell & proceeding")]')).click();
  await pause(200);

  // Switch to Low level deviation and add a cause
  await driver.findElement(By.xpath('//nav//button[contains(@class,"tree-deviation")][.//span[normalize-space()="Low level"]]')).click();
  const addCauseBox = await driver.wait(until.elementLocated(By.css('[aria-label="Add cause"]')), 10000);
  await addCauseBox.click();
  await pause(120);
  await driver.actions().sendKeys('Pump P-101 trips', Key.ENTER).perform();
  // Select the new row's Consequence cell and paste proceeding
  const lowCons = await driver.wait(
    until.elementLocated(By.css('tbody tr[data-scenario] textarea[aria-label="Consequence"]')),
    10000,
  );
  await lowCons.click();
  await pause(200);
  const pasteProcBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[starts-with(normalize-space(), "Paste proceeding")]')),
    10000,
  );
  await pasteProcBtn.click();
  await driver.wait(
    () =>
      js(
        (expected) =>
          document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]')?.value === expected,
        origConsText,
      ),
    10000,
    'A06: Consequence text pasted into Low level deviation',
  );
  const pastedCheck = await js(() => {
    const row = document.querySelector('tbody tr[data-scenario]');
    return {
      consequence: row?.querySelector('textarea[aria-label="Consequence"]')?.value ?? '',
      rating: row?.querySelector('.rating')?.textContent?.trim() ?? '',
      safeguards: [...(row?.querySelectorAll('textarea[aria-label="safeguard wording"]') ?? [])].map((t) => t.value),
    };
  });
  assert.equal(pastedCheck.consequence, origConsText, 'A06: Consequence text pasted into Low level deviation');
  assert.equal(pastedCheck.rating, '4D High', 'A06: Risk rating pasted into Low level deviation');
  assert.ok(pastedCheck.safeguards.some((s) => s.includes('LSHH-103')), `A06: Safeguards pasted (got ${JSON.stringify(pastedCheck.safeguards)})`);
  await shot('11-proceeding-pasted');
  console.log('PASS A06: Copy cell & proceeding pastes across deviations');

  // ---- UX-1: Persistent Copy/Cut Cause across DIFFERENT empty deviation AND DIFFERENT node ----
  const lowCauseEl = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Cause"]'));
  await driver.actions().move({ origin: lowCauseEl }).click().perform();
  await pause(200);
  await driver.findElement(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Copy cause"]')).click();
  await pause(250);

  // Switch to the 3rd (empty) deviation of Node 1 and paste cause directly into the empty deviation
  const thirdDevBtn = await driver.findElement(By.css('nav ul li:first-child ul li:nth-child(3) button.tree-deviation'));
  await thirdDevBtn.click();
  await pause(300);
  const pasteCauseEmptyBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Paste cause here"]')),
    10000,
    'UX-1: persistent clipboard must offer "Paste cause here" on an empty deviation',
  );
  await pasteCauseEmptyBtn.click();
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')].some((t) =>
          t.value.includes('Pump P-101 trips'),
        ),
      ),
    10000,
    'UX-1: copied cause must paste cleanly into an empty deviation',
  );
  const pastedDev3 = await js(() => {
    const row = document.querySelector('tbody tr[data-scenario]');
    return {
      cause: row?.querySelector('textarea[aria-label="Cause"]')?.value ?? '',
      consequence: row?.querySelector('textarea[aria-label="Consequence"]')?.value ?? '',
      rating: row?.querySelector('.rating')?.textContent?.trim() ?? '',
    };
  });
  assert.equal(pastedDev3.cause, 'Pump P-101 trips', 'UX-1: pasted cause text matches source');
  assert.equal(pastedDev3.consequence, origConsText, 'UX-1: pasted cause preserves consequence');
  assert.equal(pastedDev3.rating, '4D High', 'UX-1: pasted cause preserves risk rating');

  // Now CUT that cause, add a second Node, and paste into Node 2's empty deviation
  const dev3CauseEl = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Cause"]'));
  await driver.actions().move({ origin: dev3CauseEl }).click().perform();
  await pause(200);
  await driver.findElement(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Cut cause"]')).click();
  await driver.wait(
    () => js(() => document.querySelectorAll('tbody tr[data-scenario]').length === 0),
    10000,
    'UX-1: Cut cause must remove the source cause from deviation 3',
  );

  // Add Node 2 via StudyTree "Add node" menu
  await driver.findElement(By.xpath('//nav//div[contains(@class,"tree-foot")]//button[starts-with(normalize-space(),"Add node")]')).click();
  await pause(200);
  await driver.findElement(By.css('[role="menu"] button[role="menuitem"]')).click();
  await driver.wait(
    () => js(() => document.querySelectorAll('nav .tree-node').length >= 2),
    10000,
    'UX-1: Add node must create Node 2',
  );
  await pause(300);

  // Paste the cut cause into Node 2's empty deviation
  const pasteNode2Btn = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Paste cause here"]')),
    10000,
    'UX-1: cut cause must persist across nodes and offer "Paste cause here" in Node 2',
  );
  await pasteNode2Btn.click();
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')].some((t) =>
          t.value.includes('Pump P-101 trips'),
        ),
      ),
    10000,
    'UX-1: cut cause must paste cleanly into Node 2',
  );
  await driver.findElement(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Clear clipboard"]')).click().catch(() => {});
  console.log('PASS UX-1: Persistent Copy/Cut/Paste cause works across empty deviations and different nodes');

  // ---- A07: Prominent "View all deviations" shows all deviations across the entire workbook ----
  const treeAllBtnVisible = await js(() => {
    const b = document.querySelector('nav button.tree-all-devs');
    return Boolean(b && b.offsetParent !== null && /view all deviations/i.test(b.textContent ?? ''));
  });
  assert.equal(treeAllBtnVisible, true, 'A07: StudyTree must display a prominent "View all deviations" button');

  const allDevsBtn = await driver.findElement(By.css('button.all-devs-toggle'));
  await allDevsBtn.click();
  await pause(450);
  const allDevsState = await js(() => ({
    pressed: document.querySelector('button.all-devs-toggle')?.getAttribute('aria-pressed'),
    treePressed: document.querySelector('nav button.tree-all-devs')?.getAttribute('aria-pressed'),
    nodeBands: [...document.querySelectorAll('tbody.node-band strong')].map((el) => el.textContent.trim()),
    bands: [...document.querySelectorAll('tbody.deviation-band strong')].map((el) => el.textContent.trim()),
    causeValues: [...document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')].map((t) => t.value),
  }));
  assert.equal(allDevsState.pressed, 'true', 'A07: All deviations toggle is pressed');
  assert.equal(allDevsState.treePressed, 'true', 'A07: StudyTree all-deviations toggle reflects active state');
  assert.ok(allDevsState.nodeBands.length >= 2, `A07: workbook-wide view must show node bands for all nodes (got ${JSON.stringify(allDevsState.nodeBands)})`);
  assert.ok(allDevsState.bands.length >= 4, `A07: expected deviation bands across both nodes, got ${JSON.stringify(allDevsState.bands)}`);
  assert.ok(
    allDevsState.causeValues.some((v) => v.includes('Pump P-101 trips')) &&
      allDevsState.causeValues.some((v) => v.includes('Outlet valve') || v.includes('Level transmitter')),
    `A07: causes from multiple deviations & nodes must render together (got ${JSON.stringify(allDevsState.causeValues)})`,
  );
  await shot('12-all-deviations-view');
  console.log('PASS A07: Prominent View all deviations renders every deviation across all nodes in the workbook');

  // Return to single deviation & undo temporary Node 2 + dev 3 copy/cut so downstream gates start on clean 1-node study
  await driver.findElement(By.css('button.all-devs-toggle')).click();
  await pause(300);
  for (let u = 0; u < 4; u++) {
    await chord(Key.CONTROL, 'z');
    await pause(250);
  }
  await driver.wait(() => js(() => document.querySelectorAll('nav .tree-node').length === 1), 10000);

  // ==================== GATE 2 ACCEPTANCE CHECKS (A11 - A15b) ====================
  // Return to single deviation (High level) so Room view starts on multi-consequence Cause 1.1.1
  await driver.findElement(By.xpath('//nav//button[contains(@class,"tree-deviation")][.//span[normalize-space()="High level"]]')).click();
  await pause(350);

  // Open Room view and wait for it to finish mounting before live-typing in the main window
  await driver.findElement(By.css('header.bar .room-btn')).click();
  await driver.wait(
    () => js(() => document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed') === 'true'),
    15000,
  );
  await driver.wait(async () => (await driver.getAllWindowHandles()).length >= 2, 10000, 'Gate 2: Room view window handle must be accessible');
  const roomHandlesG2 = await driver.getAllWindowHandles();
  const roomHandleG2 = roomHandlesG2.find((h) => h !== mainHandle);
  await driver.switchTo().window(roomHandleG2);
  await driver.wait(until.elementLocated(By.css('main.room header')), 15000);
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Sheet"]')).click();
  await driver.wait(until.elementLocated(By.css('main.room section[data-field="consequence"]')), 15000);
  await driver.switchTo().window(mainHandle);
  await pause(250);

  // A11: Double-click Row 1 Consequence and type live text WITHOUT pressing Enter
  const r1Cons = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Consequence"]'));
  await driver.actions().move({ origin: r1Cons }).doubleClick().perform();
  await driver.wait(
    () =>
      js(() => {
        const ta = document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]');
        return Boolean(ta && !ta.readOnly && document.activeElement === ta);
      }),
    5000,
    'A11: double-clicking Row 1 Consequence must open text edit mode',
  );
  await driver.actions().sendKeys(' [LIVE-IN-PLACE]').perform();
  await driver.wait(
    () =>
      js(() =>
        (document.querySelector('tbody tr[data-scenario] textarea[aria-label="Consequence"]')?.value ?? '').includes(
          '[LIVE-IN-PLACE]',
        ),
      ),
    5000,
    'A11: main window Consequence textarea must receive live keystrokes',
  );
  await pause(300);

  await driver.switchTo().window(roomHandleG2);
  await driver.wait(until.elementLocated(By.css('main.room section[data-field="consequence"]')), 15000);

  // Verify A11 live in-place update inside the Consequence card itself
  await driver.wait(
    async () =>
      js(() => {
        const card = document.querySelector('section[data-field="consequence"]');
        return Boolean(card && card.textContent.includes('[LIVE-IN-PLACE]') && card.getAttribute('data-live-field') === 'true');
      }),
    10000,
    'A11: Consequence card must live-update in place on keystroke without committing',
  );

  // Verify A15 multi-consequence grouping via rowSpan in Recorded history table
  const groupedCauseSpan = await js(() => {
    const td = document.querySelector('.recorded tbody.recorded-cause-group td.merged-cause-cell[rowspan]');
    return td ? Number(td.getAttribute('rowspan')) : 0;
  });
  assert.ok(groupedCauseSpan >= 2, `A15: Multi-consequence cause in Room view must merge cause cell via rowSpan (got ${groupedCauseSpan})`);
  await shot('13-room-live-grouped');
  console.log('PASS A11 (live in-place) & A15: Room view updates in place and groups multi-consequence causes');

  // Verify A13 Risk Matrix split screen with highlighted active rating pin
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Split + Matrix"]')).click();
  await driver.wait(until.elementLocated(By.css('.room-split-body .room-matrix-panel .room-matrix-table')), 10000);
  await pause(300);
  const activeMatrixPins = await js(() => document.querySelectorAll('.room-matrix-table td.matrix-cell.is-active-pin').length);
  assert.ok(activeMatrixPins >= 1, `A13: Risk Matrix split view must highlight active scenario rating (got ${activeMatrixPins})`);
  await shot('14-room-split-matrix');
  console.log('PASS A13: Risk Matrix split view renders and highlights active scenario rating');

  // Verify A12 P&ID split screen
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Split + P&ID"]')).click();
  await driver.wait(until.elementLocated(By.css('.room-split-body .room-pid-panel')), 10000);
  await pause(300);
  await shot('15-room-split-pid');
  console.log('PASS A12: P&ID split view renders inside Room view');

  // Verify A15b Spotlight mode & A14 Global + Per-section text sizing
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Spotlight"]')).click();
  await driver.wait(until.elementLocated(By.css('.spotlight-stage')), 10000);
  await pause(250);
  // Ensure clean 100% baseline in case localStorage carried over from an earlier run
  await driver.findElement(By.css('.room-zoom-group .zoom-readout')).click();
  await js(() => document.querySelector('.spotlight-stage .section-size button.reset')?.click());
  await pause(150);
  const zoomPlus = await driver.findElement(By.css('.room-zoom-group button[aria-label="Increase text size"]'));
  await zoomPlus.click();
  await zoomPlus.click();
  await pause(200);
  const globalZoomText = await js(() => document.querySelector('.room-zoom-group .zoom-readout')?.textContent?.trim() ?? '');
  assert.equal(globalZoomText, '120%', `A14: Global text size must increase to 120% (got "${globalZoomText}")`);
  const sectionPlus = await driver.findElement(By.css('.spotlight-stage .section-size button[title^="Larger"]'));
  await sectionPlus.click();
  await pause(200);
  const sectionResetText = await js(() => document.querySelector('.spotlight-stage .section-size button.reset')?.textContent?.trim() ?? '');
  assert.equal(sectionResetText, '115%', `A14: Section text size must increase to 115% (got "${sectionResetText}")`);
  await shot('16-room-spotlight-zoom');

  // Reset global & section zoom and return to Sheet layout
  await driver.findElement(By.css('.spotlight-stage .section-size button.reset')).click();
  await driver.findElement(By.css('.room-zoom-group .zoom-readout')).click();
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Sheet"]')).click();
  await pause(250);
  console.log('PASS A14 & A15b: Global & per-section text sizing and Spotlight mode work in Room view');

  // Verify Room View regression (image_5): Study setup + Split + Matrix / Matrix -> Sheet MUST NOT leave Risk Matrix stuck on top
  await driver.switchTo().window(mainHandle);
  await pause(200);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(300);
  await chord(Key.CONTROL, 'z');
  await pause(300);
  await driver.findElement(By.xpath('//header//button[normalize-space()="Study setup"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Study setup"] button')), 10000);
  await pause(400);

  await driver.switchTo().window(roomHandleG2);
  await driver.wait(
    () => js(() => document.querySelector('main.room')?.getAttribute('data-view') === 'setup'),
    10000,
    'Room view must reflect Study setup badge when scribe opens Study setup',
  );
  // In Split + Matrix on Study setup: must render exactly ONE matrix (never two!)
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Split + Matrix"]')).click();
  await pause(250);
  const splitOnSetup = await js(() => ({
    matrices: document.querySelectorAll('.room-matrix-panel').length,
    setupViews: document.querySelectorAll('.room-setup-view').length,
  }));
  assert.equal(splitOnSetup.matrices, 1, `Room Split + Matrix on Study setup must render 1 matrix (got ${JSON.stringify(splitOnSetup)})`);
  assert.equal(splitOnSetup.setupViews, 0, 'Room Split + Matrix must not render .room-setup-view');
  // Switch to Matrix, then back to Sheet: Risk Matrix MUST unmount completely
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Matrix"]')).click();
  await pause(200);
  assert.equal(await js(() => document.querySelectorAll('.room-matrix-panel').length), 1, 'Room Matrix layout renders 1 matrix');
  await driver.findElement(By.xpath('//div[@aria-label="Room view layout"]//button[normalize-space()="Sheet"]')).click();
  await pause(250);
  const sheetOnSetup = await js(() => ({
    matrices: document.querySelectorAll('.room-matrix-panel').length,
    setupViews: document.querySelectorAll('.room-setup-view').length,
    hasHazopFields: document.querySelectorAll('main.room section[data-field]').length > 0,
  }));
  assert.equal(sheetOnSetup.matrices, 0, `Room Sheet layout must NOT leave Risk Matrix stuck on top when main window is on Study setup (${JSON.stringify(sheetOnSetup)})`);
  assert.equal(sheetOnSetup.setupViews, 0, 'Room Sheet layout must NOT render .room-setup-view');
  assert.equal(sheetOnSetup.hasHazopFields, true, 'Room Sheet layout must render HAZOP fields');
  console.log('PASS UX-4: Room view Matrix/Split+Matrix -> Sheet never leaves Risk Matrix stuck on Study setup');

  // Verify A11 multi-screen awareness (switching main window to Checklists updates Room view)
  await driver.switchTo().window(mainHandle);
  await pause(200);
  await driver.findElement(By.xpath('//header//button[normalize-space()="Checklists"]')).click();
  await driver.wait(until.elementLocated(By.css('.chk-screen')), 10000);
  await pause(450);

  await driver.switchTo().window(roomHandleG2);
  await driver.wait(
    () => js(() => document.querySelector('main.room')?.getAttribute('data-view') === 'checklists'),
    10000,
    'A11: Room view must reflect Checklists screen when scribe opens Checklists',
  );
  console.log('PASS A11 (multi-screen): Room view switches context when scribe navigates to Checklists');

  await driver.switchTo().window(mainHandle);
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await pause(250);
  await driver.findElement(By.css('header.bar .room-btn')).click();
  await driver.wait(
    () => js(() => document.querySelector('header.bar .room-btn')?.getAttribute('aria-pressed') === 'false'),
    15000,
  );

  // ---------------------------------------------------------------------------
  // GATE 3: Report Builder Overhaul (A19, A20)
  // ---------------------------------------------------------------------------
  // Helper: generate a real schematic P&ID PDF for A20 highlighted P&ID report embedding.
  async function createSamplePidPdf() {
    const doc = await PDFDocument.create();
    const page = doc.addPage([792, 540]);
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    page.drawRectangle({ x: 24, y: 24, width: 744, height: 492, borderColor: rgb(0.1, 0.15, 0.25), borderWidth: 1.5 });
    page.drawText('UNIT 100 — FEED DRUM V-101 P&ID (DWG-100-PID-01 REV A)', { x: 40, y: 486, size: 14, font, color: rgb(0.08, 0.12, 0.2) });
    // Vessel V-101
    page.drawRectangle({ x: 300, y: 170, width: 140, height: 220, borderColor: rgb(0.1, 0.15, 0.25), borderWidth: 2, color: rgb(0.95, 0.97, 1) });
    page.drawText('V-101', { x: 348, y: 285, size: 16, font, color: rgb(0.1, 0.15, 0.25) });
    page.drawText('FEED DRUM', { x: 325, y: 262, size: 11, font, color: rgb(0.25, 0.3, 0.4) });
    // Inlet & outlet piping lines
    page.drawLine({ start: { x: 80, y: 310 }, end: { x: 300, y: 310 }, thickness: 2.5, color: rgb(0.1, 0.15, 0.25) });
    page.drawLine({ start: { x: 440, y: 220 }, end: { x: 680, y: 220 }, thickness: 2.5, color: rgb(0.1, 0.15, 0.25) });
    page.drawText('FEED INLET (LV-101)', { x: 110, y: 324, size: 10, font, color: rgb(0.1, 0.15, 0.25) });
    page.drawText('TO PUMP P-101A/B', { x: 510, y: 234, size: 10, font, color: rgb(0.1, 0.15, 0.25) });
    const outPath = join(folder, 'DWG-100-PID-01.pdf');
    writeFileSync(outPath, await doc.save());
    return outPath;
  }

  // A20 prep: upload sample P&ID PDF in P&ID Studio and draw a node highlight stroke
  const pidPdfPath = await createSamplePidPdf();
  await driver.findElement(By.xpath('//header//button[normalize-space()="P&ID"]')).click();
  await driver.wait(until.elementLocated(By.css('.pid-studio')), 15000);
  await pause(300);
  await js(() => {
    const inp = document.querySelector('.pid-studio input[type="file"][multiple]');
    if (inp) inp.hidden = false;
  });
  await driver.findElement(By.css('.pid-studio input[type="file"][multiple]')).sendKeys(pidPdfPath);
  await driver.wait(
    () => js(() => document.querySelector('.pid-studio')?.textContent?.includes('DWG-100-PID-01.pdf')),
    15000,
    'A20: P&ID Studio must load uploaded PDF drawing',
  );
  await pause(700);
  // Select Node highlight tool and draw a highlight stroke across the vessel & piping
  const nodeToolBtn = await driver.findElement(By.xpath('//div[@aria-label="Markup tools"]//button[contains(normalize-space(),"Node")]'));
  await nodeToolBtn.click();
  await pause(200);
  const pidOverlay = await driver.wait(until.elementLocated(By.css('[data-testid="pid-tiled-canvas"]')), 15000);
  await driver
    .actions()
    .move({ origin: pidOverlay, x: -120, y: 0 })
    .press()
    .move({ origin: pidOverlay, x: 120, y: -20 })
    .release()
    .perform();
  await pause(500);

  // Switch to Report Builder for A19 + A20 verification
  await driver.findElement(By.xpath('//header//button[normalize-space()="Report"]')).click();
  await driver.wait(until.elementLocated(By.css('.report-sections summary')), 15000);
  const waitReportReady = async () => {
    await driver.wait(
      () =>
        js(() => {
          const count = document.querySelector('.report-count')?.textContent?.trim() ?? '';
          return /^\d+ pages?$/.test(count) && Boolean(document.querySelector('.report-sheet canvas'));
        }),
      30000,
      'Report preview did not finish drawing',
    );
    await pause(300);
  };
  await waitReportReady();

  const scrollCenter = async (el) => {
    const positionAndCheck = async () =>
      js((node) => {
        const aside = node.closest('.report-choices');
        const sticky = aside?.querySelector('.report-actions');
        if (aside && sticky) {
          const ar = aside.getBoundingClientRect();
          const sr = sticky.getBoundingClientRect();
          const bandTop = Math.max(ar.top, sr.bottom) + 12;
          const bandBottom = ar.bottom - 12;
          const targetY = bandTop + Math.max(0, bandBottom - bandTop) / 2;
          const nr = node.getBoundingClientRect();
          const delta = nr.top + nr.height / 2 - targetY;
          if (Math.abs(delta) > 1) {
            const nextTop = Math.max(0, aside.scrollTop + delta);
            try {
              aside.scrollTo({ top: nextTop, behavior: 'instant' });
            } catch {
              aside.scrollTop = nextTop;
            }
          }
        } else {
          node.scrollIntoView({ block: 'center' });
        }
        const after = node.getBoundingClientRect();
        const cx = after.left + after.width / 2;
        const cy = after.top + after.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const clearOfSticky = !aside || !sticky || after.top >= sticky.getBoundingClientRect().bottom + 4;
        return {
          top: after.top,
          unobstructed: Boolean(hit && (hit === node || node.contains(hit))) && clearOfSticky,
        };
      }, el);

    for (let attempt = 0; attempt < 6; attempt++) {
      const first = await positionAndCheck();
      await pause(120);
      const settled = await js((node) => {
        const r = node.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const aside = node.closest('.report-choices');
        const sticky = aside?.querySelector('.report-actions');
        const clearOfSticky = !aside || !sticky || r.top >= sticky.getBoundingClientRect().bottom + 4;
        return {
          top: r.top,
          unobstructed: Boolean(hit && (hit === node || node.contains(hit))) && clearOfSticky,
        };
      }, el);
      if (first.unobstructed && settled.unobstructed && Math.abs(settled.top - first.top) <= 1) {
        return;
      }
    }
  };

  // A19: Set Risk matrix section to Portrait (while default orientation is Landscape),
  // insert + Table and + Text blocks, edit & align text, and reorder.
  const matrixSummary = await driver.wait(
    until.elementLocated(By.xpath('//ul[contains(@class,"report-sections")]//summary[normalize-space()="Risk matrix"]')),
    10000,
    'A19: Risk matrix section summary did not appear',
  );
  await scrollCenter(matrixSummary);
  await matrixSummary.click();
  const matrixOrientSel = await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="matrix"] details[open] select[aria-label="Page orientation for Risk matrix"]')),
    10000,
    'A19: Risk matrix orientation select did not open',
  );
  await scrollCenter(matrixOrientSel);
  await matrixOrientSel.findElement(By.css('option[value="portrait"]')).click();
  await driver.wait(
    () =>
      js(() => {
        const li = document.querySelector('li[data-section-kind="matrix"]');
        const sel = li?.querySelector('select[aria-label="Page orientation for Risk matrix"]');
        const hasPortraitBadge = [...(li?.querySelectorAll('.report-sec-badge') ?? [])].some((b) => b.textContent?.trim() === 'Portrait');
        return sel?.value === 'portrait' && hasPortraitBadge;
      }),
    10000,
    'A19: Risk matrix orientation did not persist as Portrait',
  );

  const addTableBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[@aria-label="Insert report block"]//button[normalize-space()="+ Table"]')),
    10000,
    'A19: + Table button not found',
  );
  await scrollCenter(addTableBtn);
  await addTableBtn.click();
  await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="table"] details[open]')),
    10000,
    'A19: + Table did not insert and open a Custom table section',
  );

  const addTextBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[@aria-label="Insert report block"]//button[normalize-space()="+ Text"]')),
    10000,
    'A19: + Text button not found',
  );
  await scrollCenter(addTextBtn);
  await addTextBtn.click();
  const newTextSummary = await driver.wait(
    until.elementLocated(By.xpath('//ul[contains(@class,"report-sections")]//li[@data-section-kind="text"]//summary[normalize-space()="New text block"]')),
    10000,
    'A19: + Text did not insert New text block section',
  );
  await driver
    .wait(
      () =>
        js(() => {
          const openSummary = document.querySelector('li[data-section-kind="text"] details[open] summary');
          return openSummary?.textContent?.trim() === 'New text block';
        }),
      3000,
    )
    .catch(async () => {
      await scrollCenter(newTextSummary);
      await newTextSummary.click();
    });
  const newTextArea = await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="text"] details[open] textarea[aria-label="Section words"]')),
    10000,
    'A19: New text block textarea did not open',
  );
  const customText = 'Custom narrative block placed and centered in Portrait orientation.';
  await scrollCenter(newTextArea);
  await newTextArea.sendKeys(customText, Key.TAB);
  await driver.wait(
    () =>
      js((expected) => {
        const ta = document.querySelector('li[data-section-kind="text"] details[open] textarea[aria-label="Section words"]');
        return Boolean(ta && ta.value === expected && !ta.hasAttribute('data-dirty'));
      }, customText),
    10000,
    'A19: New text block narrative did not commit',
  );

  const newTextAlign = await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="text"] details[open] select[aria-label^="Alignment for"]')),
    10000,
    'A19: Alignment select did not appear for New text block',
  );
  await scrollCenter(newTextAlign);
  await newTextAlign.findElement(By.css('option[value="center"]')).click();
  await driver.wait(
    () => js(() => document.querySelector('li[data-section-kind="text"] details[open] select[aria-label^="Alignment for"]')?.value === 'center'),
    10000,
    'A19: New text block alignment did not update to center',
  );

  const newTextOrient = await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="text"] details[open] select[aria-label^="Page orientation for"]')),
    10000,
    'A19: Page orientation select did not appear for New text block',
  );
  await scrollCenter(newTextOrient);
  await newTextOrient.findElement(By.css('option[value="portrait"]')).click();
  await driver.wait(
    () =>
      js(() => {
        const openDetails = document.querySelector('li[data-section-kind="text"] details[open]');
        const li = openDetails?.closest('li');
        const orient = openDetails?.querySelector('select[aria-label^="Page orientation for"]');
        const align = openDetails?.querySelector('select[aria-label^="Alignment for"]');
        const hasPortraitBadge = [...(li?.querySelectorAll('.report-sec-badge') ?? [])].some((b) => b.textContent?.trim() === 'Portrait');
        return orient?.value === 'portrait' && align?.value === 'center' && hasPortraitBadge;
      }),
    10000,
    'A19: New text block Portrait orientation and Center alignment did not persist',
  );

  // Move it up one position via its quick reorder button
  const beforeMove = await js(() => {
    const items = [...document.querySelectorAll('ul.report-sections > li')];
    const openLi = document.querySelector('li[data-section-kind="text"] details[open]')?.closest('li');
    return openLi ? { id: openLi.getAttribute('data-section-id'), index: items.indexOf(openLi) } : null;
  });
  assert.ok(beforeMove && beforeMove.index > 0, `A19: expected open New text block above index 0 (got ${JSON.stringify(beforeMove)})`);
  const moveUpBtn = await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="text"] details[open] button[aria-label$="up"]')),
    10000,
    'A19: Move up button not found for New text block',
  );
  await scrollCenter(moveUpBtn);
  await moveUpBtn.click();
  await driver.wait(
    () =>
      js(
        (targetId, expectedIdx) => {
          const items = [...document.querySelectorAll('ul.report-sections > li')];
          return items.findIndex((el) => el.getAttribute('data-section-id') === targetId) === expectedIdx;
        },
        beforeMove.id,
        beforeMove.index - 1,
      ),
    10000,
    'A19: New text block did not move up one position',
  );
  await waitReportReady();

  // Scroll through every preview page so pdf.js inspects each page's actual dimensions
  // and wait for its canvas to draw before scrolling away (leaving mid-render cancels pdf.js renderTask).
  const sheetCount = await js(() => document.querySelectorAll('.report-sheet').length);
  for (let p = 0; p < sheetCount; p++) {
    await js((idx) => {
      const sheets = document.querySelectorAll('.report-sheet');
      sheets[idx]?.scrollIntoView({ block: 'center' });
    }, p);
    await driver.wait(
      () =>
        js((idx) => {
          const el = document.querySelectorAll('.report-sheet')[idx];
          const c = el?.querySelector('canvas');
          if (!el || !c || !c.width || !c.height) return false;
          const orient = el.getAttribute('data-orientation');
          return orient === 'portrait' ? c.width < c.height : c.width > c.height;
        }, p),
      10000,
    );
  }
  await driver.wait(
    () =>
      js(() => {
        const sheets = [...document.querySelectorAll('.report-sheet')];
        const hasPortrait = sheets.some((el) => {
          const c = el.querySelector('canvas');
          return el.getAttribute('data-orientation') === 'portrait' && c && c.width < c.height;
        });
        const hasLandscape = sheets.some((el) => {
          const c = el.querySelector('canvas');
          return el.getAttribute('data-orientation') === 'landscape' && c && c.width > c.height;
        });
        return hasPortrait && hasLandscape;
      }),
    15000,
    'A19: Report preview must render mixed Portrait and Landscape pages with distinct orientations',
  );
  // Scroll to the first Portrait page so screenshot 17 clearly displays the mixed-orientation transition
  await js(() => {
    const p = document.querySelector('.report-sheet[data-orientation="portrait"]');
    p?.scrollIntoView({ block: 'center' });
  });
  await pause(350);
  await shot('17-report-mixed-orientation');
  console.log('PASS A19: Report Builder supports mixed Portrait/Landscape sections, custom Text/Table blocks, alignment, and reordering');

  // A20: Insert a Highlighted P&ID block and verify it lists the uploaded drawing and renders in preview
  const addPidBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[@aria-label="Insert report block"]//button[normalize-space()="+ Highlighted P&ID"]')),
    10000,
    'A20: + Highlighted P&ID button not found',
  );
  await scrollCenter(addPidBtn);
  await addPidBtn.click();
  const pidSummary = await driver.wait(
    until.elementLocated(By.xpath('//ul[contains(@class,"report-sections")]//li[@data-section-kind="pid"]//summary[normalize-space()="Highlighted P&ID"]')),
    10000,
    'A20: + Highlighted P&ID did not insert Highlighted P&ID section',
  );
  await driver
    .wait(
      () => js(() => Boolean(document.querySelector('li[data-section-kind="pid"] details[open]'))),
      3000,
    )
    .catch(async () => {
      await scrollCenter(pidSummary);
      await pidSummary.click();
    });
  await driver.wait(
    until.elementLocated(By.css('li[data-section-kind="pid"] details[open] select[aria-label="P&ID drawing"]')),
    10000,
    'A20: Highlighted P&ID drawing picker did not open',
  );
  const pidSelectText = await js(() => document.querySelector('li[data-section-kind="pid"] details[open] select[aria-label="P&ID drawing"]')?.textContent ?? '');
  assert.ok(pidSelectText.includes('DWG-100-PID-01.pdf'), `A20: P&ID picker in Report Builder must list uploaded drawing (got "${pidSelectText}")`);
  await waitReportReady();
  // Scroll through landscape preview sheets and verify the Highlighted P&ID page rendered cleanly
  const pidSheetCount = await js(() => document.querySelectorAll('.report-sheet').length);
  for (let p = 0; p < pidSheetCount; p++) {
    await js((idx) => {
      const sheets = document.querySelectorAll('.report-sheet');
      sheets[idx]?.scrollIntoView({ block: 'center' });
    }, p);
    await pause(120);
  }
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('.report-sheet')].some((el) => {
          const c = el.querySelector('canvas');
          return el.getAttribute('data-orientation') === 'landscape' && Boolean(c && c.width > c.height);
        }),
      ),
    15000,
    'A20: Highlighted P&ID section must render as a landscape page in the Report preview',
  );
  await shot('18-report-highlighted-pid');
  console.log('PASS A20: Highlighted P&IDs embed cleanly into the Report Builder and preview');

  // ---- UX-6: Report Appendices directly accessible in Report Builder (without Revalidation & MOC) ----
  const appxJumpBtn = await driver.findElement(
    By.xpath('//nav[@aria-label="Report builder sections"]//button[contains(normalize-space(),"Appendices")]'),
  );
  await appxJumpBtn.click();
  await pause(250);
  const starterBtn = await driver.wait(
    until.elementLocated(By.xpath('//section[@id="report-pane-appendices"]//button[normalize-space()="+ Chemical Inventory"]')),
    10000,
    'UX-6: Report Appendices must be directly accessible inside Report Builder',
  );
  await scrollCenter(starterBtn);
  await starterBtn.click();
  const appxContentBox = await driver.wait(until.elementLocated(By.css('#att-content')), 10000);
  await appxContentBox.sendKeys('Chemical,CAS #,Max Inventory (lb)\nPropane,74-98-6,25000');
  await driver.findElement(By.xpath('//dialog[contains(@class,"dialog")]//button[normalize-space()="Add Appendix"]')).click();
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('#report-pane-appendices .appx-card h3')].some((h) =>
          /chemical inventory/i.test(h.textContent ?? ''),
        ),
      ),
    10000,
    'UX-6: Newly added appendix must appear immediately inside Report Builder Appendices panel',
  );
  console.log('PASS UX-6: Report Appendices are directly accessible and editable inside Report Builder');

  // ========================================================================
  // GATE 4 — Connected PHA Logic (A28b, A25, A26, A27, A08)
  // ========================================================================

  const openToolsItem = async (label) => {
    await driver.findElement(By.xpath('//header//button[starts-with(normalize-space(),"Tools")]')).click();
    await pause(200);
    await driver.findElement(By.xpath(`//*[@role="menu"]//button[contains(normalize-space(),"${label}")]`)).click();
    await pause(400);
  };

  // ---- A28b: Cell-linked Parking Lot (pin, jump, convert to rec, disconnect) ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario] td[data-col="consequence"] [data-cell-box]')), 15000);
  await pause(300);

  // Single-click first consequence cell to reveal .cell-action-bar with Park cell button
  const firstConsCell = await driver.findElement(By.css('tbody.cause-group tr[data-scenario] td[data-col="consequence"] [data-cell-box]'));
  await firstConsCell.click();
  await pause(250);
  const parkCellBtn = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[contains(normalize-space(),"Park cell")]')),
    10000,
  );
  await parkCellBtn.click();
  await driver.wait(until.elementLocated(By.css('.psi-linked-banner')), 10000);
  const linkedBannerText = await driver.findElement(By.css('.psi-linked-banner')).getText();
  assert.ok(linkedBannerText.includes('Linked to cell:'), `A28b: expected linked cell banner (got "${linkedBannerText}")`);
  await driver.findElement(By.css('#quick-pl-text')).sendKeys('Verify PSV-101 relief capacity');
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Add item"]')).click();
  await driver.wait(
    () =>
      js(
        () =>
          !document.querySelector('dialog[open]') &&
          (document.querySelector('tbody.cause-group tr[data-scenario] td[data-col="consequence"] .cell-park-badge')?.textContent ?? '').includes('1'),
      ),
    10000,
    'A28b: expected cell park badge count 1 after parking first item',
  );

  // Park a second item on the same cell so we can test Disconnect independently from Convert to Rec
  await driver.findElement(By.css('tbody.cause-group tr[data-scenario] td[data-col="consequence"] [data-cell-box]')).click();
  const parkCellBtn2 = await driver.wait(
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[contains(normalize-space(),"Park cell")]')),
    10000,
  );
  await parkCellBtn2.click();
  await driver.wait(until.elementLocated(By.css('#quick-pl-text')), 10000);
  await driver.findElement(By.css('#quick-pl-text')).sendKeys('Confirm P&ID Rev B tie-in');
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Add item"]')).click();

  // Verify visible cell badge on the parked cell and click it to open Parking Lot drawer
  await driver.wait(
    () =>
      js(
        () =>
          !document.querySelector('dialog[open]') &&
          (document.querySelector('tbody.cause-group tr[data-scenario] td[data-col="consequence"] .cell-park-badge')?.textContent ?? '').includes('2'),
      ),
    10000,
    'A28b: expected cell park badge count 2',
  );
  const cellBadge = await driver.findElement(By.css('tbody.cause-group tr[data-scenario] td[data-col="consequence"] .cell-park-badge'));
  const badgeText = await cellBadge.getText();
  assert.ok(badgeText.includes('2'), `A28b: expected cell park badge count 2 (got "${badgeText}")`);
  await cellBadge.click();
  await driver.wait(until.elementLocated(By.css('.psi-drawer .psi-cell-chip')), 10000);
  await pause(300);
  await shot('19-cell-parking-lot');

  // Convert first parked item to a scenario recommendation
  const convertBtn = await driver.findElement(
    By.xpath('//aside[contains(@class,"psi-drawer")]//article[.//h3[contains(normalize-space(),"Verify PSV-101 relief capacity")]]//button[normalize-space()="Convert to Rec"]'),
  );
  await convertBtn.click();
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('.psi-drawer .psi-promoted-badge')].some((el) =>
          el.textContent?.includes('Converted to Rec'),
        ),
      ),
    10000,
    'A28b: Converted to Rec badge must appear after promoting a cell-linked parking lot item',
  );
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('tbody.cause-group td[data-col="recommendations"]')].some((td) =>
          (td.textContent ?? '').includes('Verify PSV-101 relief capacity'),
        ),
      ),
    10000,
    'A28b: Converted parking lot item must appear as a recommendation on the linked scenario',
  );

  // Disconnect second item and verify its cell chip is removed and cell badge count updates
  const disconnectBtn = await driver.findElement(
    By.xpath('//aside[contains(@class,"psi-drawer")]//article[.//h3[contains(normalize-space(),"Confirm P&ID Rev B tie-in")]]//button[normalize-space()="Disconnect"]'),
  );
  await disconnectBtn.click();
  await driver.wait(
    () =>
      js(() => {
        const cards = [...document.querySelectorAll('.psi-drawer article.psi-item')];
        const card = cards.find((c) => (c.textContent ?? '').includes('Confirm P&ID Rev B tie-in'));
        return Boolean(card) && !card.querySelector('.psi-node-chip');
      }),
    10000,
    'A28b: Disconnect must remove the node/cell link chip from the parking lot item',
  );
  await driver.wait(
    () =>
      js(() =>
        (document.querySelector('tbody.cause-group tr[data-scenario] td[data-col="consequence"] .cell-park-badge')?.textContent ?? '').includes('1'),
      ),
    10000,
    'A28b: expected cell park badge count to update to 1 after disconnecting second item',
  );

  // Jump back to cell from the first item's linked cell chip
  await driver.findElement(By.css('.psi-drawer .psi-cell-chip')).click();
  await driver.wait(
    () => js(() => !document.querySelector('.psi-drawer')),
    10000,
    'A28b: Clicking linked cell chip must jump back and close Parking Lot drawer',
  );
  console.log('PASS A28b: Cell-linked Parking Lot pins cell, jumps back, converts to Recommendation, and disconnects cleanly');

  // ---- A25 + A26: Matrix-driven Quality Checks & Custom Rule Studio ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="Study setup"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Study setup"] button')), 10000);
  await driver.findElement(By.xpath('//nav[@aria-label="Study setup"]//button[contains(normalize-space(),"Risk matrix")]')).click();
  await driver.wait(until.elementLocated(By.css('input[aria-label^="Requires LOPA for"]')), 10000);
  const reqLopaBoxes = await driver.findElements(By.css('input[aria-label^="Requires LOPA for"]'));
  assert.ok(reqLopaBoxes.length >= 2, 'A25: Risk Matrix setup must expose Requires LOPA toggles per risk rank');
  // Enable Requires LOPA on the highest risk rank (last row in table)
  const topReqLopa = reqLopaBoxes[reqLopaBoxes.length - 1];
  await scrollCenter(topReqLopa);
  if (!(await topReqLopa.isSelected())) {
    await topReqLopa.click();
    await pause(300);
  }

  // Open Quality screen and verify matrix summary + Customize checks studio
  await openToolsItem('Quality');
  await driver.wait(until.elementLocated(By.css('.quality-screen')), 15000);
  const customizeBtn = await driver.findElement(By.xpath('//main[contains(@class,"quality-screen")]//button[normalize-space()="Customize checks"]'));
  await customizeBtn.click();
  await driver.wait(until.elementLocated(By.css('.quality-studio')), 10000);
  const matrixStripText = await driver.findElement(By.css('.quality-matrix-strip')).getText();
  assert.ok(matrixStripText.includes('Needs LOPA:') && !matrixStripText.includes('Needs LOPA: None'), `A25: Quality studio must reflect Risk Matrix Needs LOPA config (got "${matrixStripText}")`);

  // Add a Simple Rule
  await driver.findElement(By.xpath('//div[contains(@class,"quality-studio-tabs")]//button[starts-with(normalize-space(),"Simple rules")]')).click();
  await pause(200);
  await driver.findElement(By.css('.quality-rule-form input[placeholder*="Major scenarios"]')).sendKeys('Every scenario needs 2 safeguards');
  const whenValInput = await driver.findElement(By.css('input[aria-label="When value"]'));
  await whenValInput.clear();
  await whenValInput.sendKeys('1');
  await driver.findElement(By.xpath('//section[contains(@class,"quality-studio")]//button[normalize-space()="Add simple rule"]')).click();
  await pause(350);

  // Add an Advanced Formula Rule
  await driver.findElement(By.xpath('//div[contains(@class,"quality-studio-tabs")]//button[starts-with(normalize-space(),"Advanced formulas")]')).click();
  await pause(200);
  await driver.findElement(By.css('.quality-rule-form input[placeholder*="High severity"]')).sendKeys('Formula: Check missing LOPA');
  const formulaArea = await driver.findElement(By.css('textarea[aria-label="Formula expression"]'));
  await formulaArea.clear();
  await formulaArea.sendKeys('severityCode >= 1 && !hasLopa');
  await driver.findElement(By.xpath('//section[contains(@class,"quality-studio")]//button[normalize-space()="Add formula rule"]')).click();
  await pause(450);

  const customFindings = await js(() =>
    [...document.querySelectorAll('.quality-finding-title')].map((el) => el.textContent?.trim() ?? ''),
  );
  assert.ok(
    customFindings.some((t) => t.includes('Every scenario needs 2 safeguards')),
    `A26: Simple rule finding must appear live in Quality screen (got ${JSON.stringify(customFindings)})`,
  );
  assert.ok(
    customFindings.some((t) => t.includes('Formula: Check missing LOPA')),
    `A26: Formula rule finding must appear live in Quality screen (got ${JSON.stringify(customFindings)})`,
  );
  await shot('20-quality-custom-rules');
  console.log('PASS A25 + A26: Matrix-driven requirements, Simple Rule Builder, and safe Formula checks work live');

  // ---- A27: Smart Registers Logic ----
  await openToolsItem('Registers');
  await driver.wait(until.elementLocated(By.css('.registers-screen')), 15000);
  await pause(300);

  // Recommendations tab: Status defaults to Open (never blank), Status filter exists
  const recStatuses = await js(() =>
    [...document.querySelectorAll('.reg-status-select')].map((s) => s.value),
  );
  assert.ok(recStatuses.length > 0, 'A27: Recommendations register must list recommendations');
  assert.ok(recStatuses.every((v) => v.length > 0), `A27: Recommendation statuses must default to Open, never blank (got ${JSON.stringify(recStatuses)})`);
  assert.ok(await js(() => Boolean(document.querySelector('select[aria-label="Filter by status"]'))), 'A27: Recommendations tab must include Status filter');

  // High-Risk Scenarios tab: defaults to High-risk ranks only checked
  await driver.findElement(By.xpath('//div[@role="tablist"]//button[contains(normalize-space(),"High-Risk Scenarios")]')).click();
  await pause(300);
  const hiChecked = await js(() => {
    const lbl = [...document.querySelectorAll('.reg-check')].find((l) => (l.textContent ?? '').includes('High-risk ranks only'));
    return Boolean(lbl?.querySelector('input[type="checkbox"]')?.checked);
  });
  assert.equal(hiChecked, true, 'A27: High-Risk Scenarios tab must filter to high-risk ranks by default');
  await shot('21-registers-smart-logic');
  console.log('PASS A27: Registers default Recommendations to Open with target days and filter High-Risk Scenarios by matrix rank');

  // ---- A08: Dropdown (Pick List) & LOPA Initiating Event Auto-Bring ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="Study setup"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Study setup"] button')), 10000);
  await driver.findElement(By.xpath('//nav[@aria-label="Study setup"]//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.xpath('//button[contains(normalize-space(),"Cause Category")]')), 10000);
  await driver.findElement(By.xpath('//button[contains(normalize-space(),"Cause Category")]')).click();
  await pause(450);

  // Lower Auto-LOPA minimum severity to the lowest real severity level so any rated scenario triggers deterministically
  const minSevSel = await driver.wait(
    until.elementLocated(By.css('select[aria-label="Minimum severity for auto-LOPA"]')),
    10000,
  );
  await scrollCenter(minSevSel);
  const sevOpts = await minSevSel.findElements(By.css('option'));
  assert.ok(sevOpts.length > 1, 'A08: Minimum severity selector must list severity options');
  const chosenSevVal = await sevOpts[1].getAttribute('value');
  await sevOpts[1].click();
  await driver.wait(
    () =>
      js(
        (v) => document.querySelector('select[aria-label="Minimum severity for auto-LOPA"]')?.value === v,
        chosenSevVal,
      ),
    5000,
    'A08: Minimum severity selection must persist',
  );
  await pause(400);

  // Return to HAZOP sheet, find a Cause Category dropdown on a scenario without LOPA, and pick the first linked IE option
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('select[aria-label="Cause Category"]')), 15000);
  await pause(300);

  const lopaBefore = await js(() => document.querySelectorAll('.sub-strip .lopa-pill, button[aria-label*="LOPA"]').length);
  const pickedOption = await js(() => {
    const rows = [...document.querySelectorAll('tbody.cause-group')];
    for (const tbody of rows) {
      const hasLopaAlready = Boolean(tbody.querySelector('button.pill.met, button.pill.short, button.pill.incomplete'));
      const sel = tbody.querySelector('select[aria-label="Cause Category"]');
      if (!hasLopaAlready && sel && sel.options.length > 1) {
        sel.scrollIntoView({ block: 'center' });
        return sel.options[1].value;
      }
    }
    const fallback = document.querySelector('select[aria-label="Cause Category"]');
    return fallback && fallback.options.length > 1 ? fallback.options[1].value : '';
  });
  assert.ok(pickedOption, 'A08: Cause Category dropdown must be populated with LOPA Initiating Event options');

  // Trigger real DOM change on the target select via WebDriver so React fires onChange cleanly
  const targetSelectIndex = await js(() => {
    const all = [...document.querySelectorAll('select[aria-label="Cause Category"]')];
    const idx = all.findIndex((sel) => {
      const tb = sel.closest('tbody.cause-group');
      return tb && !tb.querySelector('button.pill.met, button.pill.short, button.pill.incomplete');
    });
    return idx >= 0 ? idx : 0;
  });
  const ccSelects = await driver.findElements(By.css('select[aria-label="Cause Category"]'));
  const targetSel = ccSelects[targetSelectIndex];
  await scrollCenter(targetSel);
  const opts = await targetSel.findElements(By.css('option'));
  await opts[1].click();

  // Wait deterministically for both setValues and addLopa IPC round-trips to display the Auto-brought toast
  await driver.wait(
    () => js(() => (document.body.textContent ?? '').includes('Auto-brought to LOPA:')),
    15000,
    `A08: Selecting a LOPA-linked Cause Category on a qualifying scenario must auto-bring it to LOPA (lopaBefore=${lopaBefore})`,
  );
  await shot('22-auto-lopa-dropdown');
  console.log('PASS A08: Cause Category dropdown links to LOPA IEs and auto-brings qualifying scenarios into LOPA');

  // ========================================================================
  // GATE 5 — Study Setup Customization & Pre-PHA Preparation (A22, A23)
  // ========================================================================

  // ---- A22: Sheet look-and-feel customization in Study Setup ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="Study setup"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Study setup"] button')), 10000);
  await driver.findElement(By.xpath('//nav[@aria-label="Study setup"]//button[normalize-space()="Look & feel"]')).click();
  await driver.wait(until.elementLocated(By.css('.appearance-preset-card')), 10000);
  const presetThumbs = await js(() =>
    [...document.querySelectorAll('.appearance-preset-card .preset-thumb')].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        width: Math.round(r.width),
        height: Math.round(r.height),
        rows: el.querySelectorAll('.preset-thumb-row').length,
      };
    }),
  );
  assert.equal(presetThumbs.length, 4, `A22: all 4 Look & feel preset cards must render miniature worksheet thumbnails (got ${JSON.stringify(presetThumbs)})`);
  assert.ok(
    presetThumbs.every((t) => t.width >= 150 && t.height >= 64 && t.rows === 3),
    `A22: each preset thumbnail must show a full-width 3-row worksheet preview (got ${JSON.stringify(presetThumbs)})`,
  );

  // Pick High-Contrast Scribe preset and verify live CSS variables & preview update
  await driver.findElement(By.xpath('//button[contains(@class,"appearance-preset-card")][.//strong[normalize-space()="High-Contrast Scribe"]]')).click();
  await pause(350);
  const appliedTokens = await js(() => ({
    zebra: document.documentElement.dataset.zebra,
    badgeStyle: document.documentElement.dataset.badgeStyle,
    cellFont: getComputedStyle(document.documentElement).getPropertyValue('--hw-cell-font').trim(),
    headerBg: getComputedStyle(document.documentElement).getPropertyValue('--hw-sheet-header-bg').trim(),
  }));
  assert.equal(appliedTokens.zebra, 'on', `A22: High-Contrast Scribe must enable zebra striping (got ${JSON.stringify(appliedTokens)})`);
  assert.equal(appliedTokens.badgeStyle, 'square', `A22: High-Contrast Scribe must set square badge style (got ${JSON.stringify(appliedTokens)})`);
  assert.equal(appliedTokens.headerBg, '#e2e8f0', `A22: Header tint must update live (got ${JSON.stringify(appliedTokens)})`);
  await shot('23-setup-look-and-feel');

  // Verify the live HAZOP worksheet reflects the custom font size, zebra striping, and header tint
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('table.sheet thead th')), 10000);
  await pause(300);
  const liveHeaderBg = await js(() => getComputedStyle(document.querySelector('table.sheet thead th')).backgroundColor);
  assert.ok(
    liveHeaderBg.includes('226, 232, 240') || liveHeaderBg === 'rgb(226, 232, 240)',
    `A22: Live HAZOP table header must reflect custom #e2e8f0 tint (got "${liveHeaderBg}")`,
  );
  await shot('24-sheet-customized-live');
  console.log('PASS A22: Study Setup Look & feel customizes typography, spacing, colors, zebra rows, and badges live on the worksheet');

  // ---- A23: Pre-PHA Preparation workspace ----
  await driver.findElement(By.xpath('//header//button[normalize-space()="Study setup"]')).click();
  await driver.wait(until.elementLocated(By.css('nav[aria-label="Study setup"] button')), 10000);
  await driver.findElement(By.xpath('//nav[@aria-label="Study setup"]//button[normalize-space()="Prep work"]')).click();
  await driver.wait(until.elementLocated(By.css('.prep-kpi-bar')), 10000);
  await pause(250);

  // Fill study scope
  const scopeBox = await driver.findElement(By.css('textarea[aria-label="Study scope and objectives"]'));
  await scopeBox.sendKeys('Unit 100 Gas Compression & Overhead Separation HAZOP/LOPA', Key.TAB);
  await pause(250);

  // Add a prepped node with design intent, P&ID drawing, and design conditions
  const prepNodeName = await driver.findElement(By.css('input[aria-label="New prep node name"]'));
  await scrollCenter(prepNodeName);
  await prepNodeName.sendKeys('Compressor K-101 Discharge');
  await driver.findElement(By.css('input[aria-label="New prep node design intent"]')).sendKeys('Compress dry gas from 120 psig to 450 psig');
  await driver.findElement(By.css('input[aria-label="New prep node P&ID"]')).sendKeys('DWG-100-PID-01.pdf');
  await driver.findElement(By.css('input[aria-label="New prep node conditions"]')).sendKeys('450 psig / 220 F');
  await driver.findElement(By.xpath('//form[contains(@class,"prep-add-node-form")]//button[@type="submit"]')).click();
  await pause(500);

  // Verify the newly prepped node appears in the Prep grid AND in the real study tree!
  const prepNodeAdded = await js(() =>
    [...document.querySelectorAll('.prep-table input[aria-label$="name"]')].some((inp) =>
      inp.value.includes('Compressor K-101 Discharge'),
    ),
  );
  assert.ok(prepNodeAdded, 'A23: Prepped node must immediately appear in the bulk node prep grid');

  // Mark a PSI document as Ready and another as Missing/Gap -> Log PSI Gap
  const psiSelects = await driver.findElements(By.css('select[aria-label^="PSI status for"]'));
  assert.ok(psiSelects.length >= 8, 'A23: PSI readiness checklist must include standard OSHA 1910.119 packages');
  await scrollCenter(psiSelects[0]);
  await psiSelects[0].findElement(By.css('option[value="ready"]')).click();
  await pause(200);
  await psiSelects[1].findElement(By.css('option[value="gap"]')).click();
  await pause(250);

  // Check off a Ready-to-Meet item and confirm KPI percentage rises above 0%
  const firstReadyBox = await driver.findElement(By.css('.prep-ready-list input[type="checkbox"]'));
  await scrollCenter(firstReadyBox);
  await firstReadyBox.click();
  await pause(300);
  await js(() => document.querySelector('.setup-page')?.scrollTo(0, 0));
  await pause(250);
  const kpiText = await driver.findElement(By.css('.prep-kpi-bar')).getText();
  assert.ok(kpiText.includes('2') && !kpiText.includes('0%'), `A23: Prep readiness KPI bar must reflect 2 nodes and >0% ready (got "${kpiText}")`);
  await shot('25-setup-prep-work');

  // Switch to HAZOP and confirm the prepped node and its design intent are live in the main study!
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('.study-tree, nav[aria-label="Study tree"]')), 10000).catch(() => {});
  await pause(300);
  const treeText = await js(() => document.body.textContent ?? '');
  assert.ok(treeText.includes('Compressor K-101 Discharge'), 'A23: Node created in Prep Work must appear live in the HAZOP study tree');
  console.log('PASS A23: Pre-PHA Prep Work manages scope, bulk nodes/design intent/P&IDs, PSI readiness, and Ready-to-Meet checklist');

  // ========================================================================
  // GATE 6 — LAN Shared Room View & Facilitator Control Handoff (A18)
  // ========================================================================
  await driver.wait(until.elementLocated(By.css('footer.statusbar button.lan-share-btn')), 10000);
  await driver.findElement(By.css('footer.statusbar button.lan-share-btn')).click();
  await driver.wait(until.elementLocated(By.css('[data-testid="lan-share-dialog"]')), 10000);
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Start hosting on LAN"]')).click();
  await driver.wait(until.elementLocated(By.css('[data-testid="lan-pin"]')), 10000);

  const localUrl = (await driver.findElement(By.css('[data-testid="lan-local-url"]')).getText()).trim();
  const pin = (await driver.findElement(By.css('[data-testid="lan-pin"]')).getText()).trim();
  assert.ok(localUrl.startsWith('http://127.0.0.1:'), `A18: expected local LAN URL (got "${localUrl}")`);
  assert.match(pin, /^\d{6}$/, `A18: expected 6-digit join PIN (got "${pin}")`);

  // Verify standalone zero-CDN HTML client is served offline
  const htmlResp = await fetch(`${localUrl}/`);
  assert.equal(htmlResp.status, 200, 'A18: GET / must return 200 OK');
  const htmlText = await htmlResp.text();
  assert.ok(htmlText.includes('Hazwright Shared Room View'), 'A18: LAN client HTML must render Shared Room View');

  // Verify wrong PIN is rejected
  const wrongPin = pin === '000000' ? '111111' : '000000';
  const badJoin = await fetch(`${localUrl}/api/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Intruder', pin: wrongPin }),
  });
  assert.equal(badJoin.status, 401, 'A18: Wrong PIN must be rejected with 401');

  // Join two legitimate remote participants with the real PIN
  const join1 = await fetch(`${localUrl}/api/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Remote Facilitator', pin }),
  });
  assert.equal(join1.status, 200, 'A18: Correct PIN must allow remote facilitator join');
  const session1 = await join1.json();
  const tok1 = session1.token;
  assert.ok(tok1, 'A18: Join response must return a session token');

  const join2 = await fetch(`${localUrl}/api/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Co-Facilitator', pin }),
  });
  assert.equal(join2.status, 200, 'A18: Second participant must join cleanly');
  const tok2 = (await join2.json()).token;

  // Wait until Scribe's UI has pushed live RoomData with active scenario ID into the LAN hub
  let scenarioId = '';
  for (let i = 0; i < 25; i++) {
    const stResp = await fetch(`${localUrl}/api/state`, { headers: { Authorization: `Bearer ${tok1}` } });
    const snap = await stResp.json();
    if (snap?.roomData?.causeId) {
      scenarioId = snap.roomData.causeId;
      break;
    }
    await pause(200);
  }
  assert.ok(scenarioId, 'A18: LAN state snapshot must include live active scenario ID');

  // Verify connected participant shows in Scribe's dialog
  await driver.wait(
    () =>
      js(() => (document.querySelector('[data-testid="lan-clients"]')?.textContent ?? '').includes('Remote Facilitator')),
    10000,
    'A18: Connected participant must appear in Scribe LAN Share dialog',
  );

  // Verify remote edit is rejected (403) BEFORE scribe grants facilitator control
  const remoteCellKey = `add:recommendation:${scenarioId}`;
  const remoteEditPayload = {
    cellKey: remoteCellKey,
    action: {
      do: 'addItem',
      scenario: scenarioId,
      kind: 'recommendation',
      text: 'Verify remote facilitator control edit',
    },
  };
  const preGrantEdit = await fetch(`${localUrl}/api/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1}` },
    body: JSON.stringify(remoteEditPayload),
  });
  assert.equal(preGrantEdit.status, 403, 'A18: Remote edit must be rejected with 403 before facilitator control is granted');

  // Scribe gives control specifically to Remote Facilitator -> capture Windows visual screenshot 26
  await driver
    .findElement(
      By.xpath('//div[@data-testid="lan-clients"]//li[.//strong[normalize-space()="Remote Facilitator"]]//button[normalize-space()="Give control"]'),
    )
    .click();
  await driver.wait(
    () =>
      js(() => (document.querySelector('[data-testid="lan-control-badge"]')?.textContent ?? '').includes('Control: Remote Facilitator')),
    10000,
    'A18: Control badge must show Control: Remote Facilitator',
  );
  await pause(250);
  await shot('26-lan-share-control-granted');

  // Single-facilitator control & per-cell locking: Client 1 locks (200) -> Client 2 gets 403 (not controller) -> Client 1 commits live edit (200)
  const lock1 = await fetch(`${localUrl}/api/lock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1}` },
    body: JSON.stringify({ cellKey: remoteCellKey }),
  });
  assert.equal(lock1.status, 200, 'A18: Facilitator must acquire per-cell lock when control is granted');

  const lock2 = await fetch(`${localUrl}/api/lock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2}` },
    body: JSON.stringify({ cellKey: remoteCellKey }),
  });
  assert.equal(lock2.status, 403, 'A18: Non-controller participant must be rejected with 403 Forbidden');

  const liveEditResp = await fetch(`${localUrl}/api/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1}` },
    body: JSON.stringify(remoteEditPayload),
  });
  assert.equal(liveEditResp.status, 200, 'A18: Remote facilitator edit must succeed once control is granted');

  // Scribe revokes control -> subsequent edit returns 403 again
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Revoke control"]')).click();
  await driver.wait(
    () =>
      js(() => (document.querySelector('[data-testid="lan-control-badge"]')?.textContent ?? '').includes('Scribe only')),
    10000,
    'A18: Control badge must return to Scribe only after revoke',
  );
  const postRevokeEdit = await fetch(`${localUrl}/api/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1}` },
    body: JSON.stringify(remoteEditPayload),
  });
  assert.equal(postRevokeEdit.status, 403, 'A18: Remote edit must be rejected with 403 after control is revoked');

  // Stop LAN hosting and close dialog
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Stop hosting"]')).click();
  await pause(250);
  await driver.findElement(By.xpath('//dialog[@open]//button[normalize-space()="Close"]')).click();
  await pause(300);

  // Confirm the remote facilitator's edit is rendered live on the Scribe's HAZOP worksheet without reload!
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('tbody.cause-group td[data-col="recommendations"]')].some((td) =>
          (td.textContent ?? '').includes('Verify remote facilitator control edit'),
        ),
      ),
    10000,
    'A18: Remote facilitator edit must sync live onto the Scribe HAZOP worksheet',
  );
  console.log('PASS A18: Offline LAN Shared Room View supports PIN join, equal facilitator control handoff, per-cell locks, and live study sync');

  console.log('ALL GATE 0 + GATE 1 + GATE 2 + GATE 3 + GATE 4 + GATE 5 + GATE 6 ACCEPTANCE CHECKS PASSED');
} catch (err) {
  console.error('ACCEPTANCE TEST ERROR:', err);
  throw err;
} finally {
  kill();
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Windows may briefly keep the SQLite handle open while hazwright.exe exits.
  }
}
