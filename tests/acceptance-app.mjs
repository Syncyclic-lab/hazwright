// Acceptance gates 0 to 2: the bar, the worksheet and the Room view. The later gates are in
// acceptance-report-app.mjs, so that the two halves can run side by side.
// Verifies user-worded pass/fail criteria from docs/ACCEPTANCE.md against the real desktop binary
// and captures screenshots when SHOTS=<dir> is set.
//
// Usage:
//   node tests/acceptance-app.mjs [path-to-hazwright]
import assert from 'node:assert/strict';
import { By, Key, until } from 'selenium-webdriver';
import { appTest, windows } from './harness.mjs';

const app = await appTest('acceptance');
const { folder, shot } = app;
const study = app.sample('acceptance.hazw');
let driver;

const pause = (ms = 400) => app.pause(ms);

const start = async (file = study) => {
  driver = await app.open(file);
  await driver.wait(until.elementLocated(By.css('header.bar')), 30000);
  await driver.wait(until.elementLocated(By.css('tbody textarea')), 30000);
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

  // ---- A10: The key list, in the Commands box, has zero overflow and closes on click-away & Escape ----
  const openKeys = async () => {
    await driver.findElement(By.xpath('//header//button[normalize-space()="Commands"]')).click();
    await driver.wait(until.elementLocated(By.css('.commands .keys-trigger')), 5000).click();
  };
  await openKeys();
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

  // Click away closes the key list
  await driver.actions().move({ x: 5, y: 300 }).click().perform();
  await pause(250);
  assert.equal((await driver.findElements(By.css('.keys-popover'))).length, 0, 'A10: clicking outside must close Keys popover');

  // Re-open and Escape closes Keys popover
  await openKeys();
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

  // Toggle SCE section off. With nothing in it, it starts unticked and is ticked by hand first.
  const sceCheckbox = await driver.findElement(
    By.css('.report-sections input[type="checkbox"][aria-label*="Safety-Critical Equipment"]'),
  );
  await js((el) => el.scrollIntoView({ block: 'center' }), sceCheckbox);
  await pause(200);
  if (!(await sceCheckbox.isSelected())) {
    assert.match(
      await js((el) => el.closest('li').textContent, sceCheckbox),
      /Empty/,
      'A21: only a section with nothing in it starts unticked',
    );
    await sceCheckbox.click();
    await driver.wait(() => sceCheckbox.isSelected(), 8000, 'A21: an empty section can be ticked by hand');
  }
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

  /** Opens the ⋯ menu inside `place` and picks `item`. */
  const rowMenu = async (place, item) => {
    const more = await driver.findElement(By.css(`${place} .row-more`));
    await js((el) => el.scrollIntoView({ block: 'center' }), more);
    await more.click();
    await driver.findElement(By.xpath(`//*[contains(@class,"menu context")]//button[@role="menuitem"][starts-with(normalize-space(), "${item}")]`)).click();
  };

  // ---- A04: Copy consequence and paste into a DIFFERENT cause ----
  const causeIdsBefore = await js(() =>
    [...document.querySelectorAll('tbody[data-cause]')].map((tb) => ({
      id: tb.getAttribute('data-cause'),
      count: tb.querySelectorAll('tr[data-scenario]').length,
    })),
  );
  assert.ok(causeIdsBefore.length >= 2, 'sample study has at least 2 causes');
  // "Copy consequence" in the ⋯ menu of row 1
  await rowMenu('tbody tr[data-scenario] .row-strip', 'Copy consequence');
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

  // ---- A06: Copy a cell with the rest of its row and paste into another deviation ----
  const row1Cons = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Consequence"]'));
  await js((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 100 })), row1Cons);
  await pause(200);
  await driver.findElement(By.xpath('//*[contains(@class,"menu context")]//button[@role="menuitem"][starts-with(normalize-space(), "Copy this cell and the rest of the row")]')).click();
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
    until.elementLocated(By.xpath('//div[contains(@class,"cell-action-bar")]//button[normalize-space()="Paste cells from Consequence on"]')),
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
  console.log('PASS A06: Copying a cell with the rest of its row pastes across deviations');

  // ---- UX-1: Persistent Copy/Cut Cause across DIFFERENT empty deviation AND DIFFERENT node ----
  const lowCauseEl = await driver.findElement(By.css('tbody tr[data-scenario] textarea[aria-label="Cause"]'));
  await driver.actions().move({ origin: lowCauseEl }).click().perform();
  await pause(200);
  await rowMenu('tbody tr[data-scenario] .row-head', 'Copy cause');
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
  await rowMenu('tbody tr[data-scenario] .row-head', 'Cut cause');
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

  // ---- A07: "Whole study" shows all deviations across the entire workbook ----
  const scopes = await js(() => [...document.querySelectorAll('.node-banner .scope-switch button')].map((b) => b.textContent));
  assert.deepEqual(scopes, ['This deviation', 'This node', 'Whole study'], 'A07: the sheet header has one switch for what is shown');
  const showScope = (name) =>
    driver.findElement(By.xpath(`//div[contains(@class,"scope-switch")]//button[normalize-space()="${name}"]`)).click();

  await showScope('Whole study');
  await pause(450);
  const allDevsState = await js(() => ({
    pressed: [...document.querySelectorAll('.scope-switch [aria-pressed="true"]')].map((b) => b.textContent),
    heading: document.querySelector('.node-banner h2')?.textContent,
    nodeBands: [...document.querySelectorAll('tbody.node-band strong')].map((el) => el.textContent.trim()),
    bands: [...document.querySelectorAll('tbody.deviation-band strong')].map((el) => el.textContent.trim()),
    causeValues: [...document.querySelectorAll('tbody tr[data-scenario] textarea[aria-label="Cause"]')].map((t) => t.value),
  }));
  assert.deepEqual(allDevsState.pressed, ['Whole study'], 'A07: only Whole study is pressed');
  assert.equal(allDevsState.heading, 'Whole study', 'A07: the header says what is on the sheet');
  assert.ok(allDevsState.nodeBands.length >= 2, `A07: workbook-wide view must show node bands for all nodes (got ${JSON.stringify(allDevsState.nodeBands)})`);
  assert.ok(allDevsState.bands.length >= 4, `A07: expected deviation bands across both nodes, got ${JSON.stringify(allDevsState.bands)}`);
  assert.ok(
    allDevsState.causeValues.some((v) => v.includes('Pump P-101 trips')) &&
      allDevsState.causeValues.some((v) => v.includes('Outlet valve') || v.includes('Level transmitter')),
    `A07: causes from multiple deviations & nodes must render together (got ${JSON.stringify(allDevsState.causeValues)})`,
  );
  await shot('12-all-deviations-view');
  // Choosing a deviation in the tree goes to it and stays in this view.
  await driver.findElement(By.css('nav .tree-list > li:first-child ul li:nth-child(2) button.tree-deviation')).click();
  await pause(300);
  const wentTo = await js(() => ({
    pressed: document.querySelector('.scope-switch [aria-pressed="true"]')?.textContent,
    here: [...document.querySelectorAll('tbody.deviation-band[data-here]')].map((el) => el.dataset.deviationBand),
    tree: document.querySelector('.tree-deviation[aria-current] span')?.textContent,
    band: document.querySelector('tbody.deviation-band[data-here] strong')?.textContent.trim(),
  }));
  assert.equal(wentTo.pressed, 'Whole study', 'A07: the tree keeps the view');
  assert.equal(wentTo.here.length, 1, 'A07: one deviation is marked as the one being looked at');
  assert.ok(wentTo.band.endsWith(wentTo.tree), `A07: the sheet and the tree agree (${wentTo.band}, ${wentTo.tree})`);
  console.log('PASS A07: Whole study renders every deviation across all nodes in the workbook');

  // Return to single deviation & undo temporary Node 2 + dev 3 copy/cut so downstream gates start on clean 1-node study
  await showScope('This deviation');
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
  // The controls inside the panels show while the mouse moves.
  await driver.actions().move({ origin: await driver.findElement(By.css('.spotlight-stage')) }).perform();
  await driver.wait(() => js(() => !document.querySelector('.room').classList.contains('is-quiet')), 5000);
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

  console.log('GATE 0 + GATE 1 + GATE 2 ACCEPTANCE CHECKS PASSED');
} catch (err) {
  console.error('ACCEPTANCE TEST ERROR:', err);
  throw err;
} finally {
  await app.close();
}
