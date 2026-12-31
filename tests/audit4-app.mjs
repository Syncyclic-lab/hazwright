// Audit-4 Solo HAZOP usability regression suite (Linux tauri-driver + Windows WebView2).
// Verifies Cards 6, 7, and all five Card 8 snags at 1366x768 using real clicks and keys.
//
// Usage:
//   xvfb-run -a -s "-screen 0 1400x900x24" node tests/audit4-app.mjs [path-to-hazwright]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { Builder, By, Key, until } from 'selenium-webdriver';

const windows = process.platform === 'win32';
const exe = resolve(process.argv[2] ?? (windows ? 'target/release/hazwright.exe' : 'target/release/hazwright'));
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-audit4-'));
const study = join(folder, 'solo.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', study]);

const driverProcess = windows
  ? spawn(process.env.NATIVE_DRIVER ?? 'msedgedriver.exe', ['--port=4444'], { stdio: 'ignore' })
  : spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (ms = 350) => driver.sleep(ms);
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
  await driver.manage().window().setRect({ width: 1366, height: 768, x: 0, y: 0 }).catch(() => {});
  await driver.wait(until.elementLocated(By.css('header.bar')), 30000);
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 30000);
};

const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};

const js = (fn, ...args) => driver.executeScript(fn, ...args);
const clickBtn = async (text) => {
  const el = await driver.wait(
    until.elementLocated(By.xpath(`//button[normalize-space()="${text}"]`)),
    15000,
  );
  await js((e) => e.scrollIntoView({ block: 'center' }), el);
  await el.click();
  await pause();
};

const makeLandscapePdf = async (outPath) => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1100, 850]);
  page.drawRectangle({ x: 30, y: 30, width: 1040, height: 790, borderColor: rgb(0.1, 0.2, 0.3), borderWidth: 3 });
  page.drawRectangle({ x: 700, y: 40, width: 350, height: 90, borderColor: rgb(0.1, 0.2, 0.3), borderWidth: 2 });
  writeFileSync(outPath, await doc.save());
};

try {
  await sleep(1000);
  await start();

  // -------------------------------------------------------------------------
  // Card 7a & Card 8 (2/5, 3/5): Study setup ranks clipping, Add category focus, tab scroll reset
  // -------------------------------------------------------------------------
  await clickBtn('Study setup');
  await driver.wait(until.elementLocated(By.css('.matrix table.list')), 15000);
  await pause(300);

  // Card 7a: Rank names ("Low", "Medium", "High", "Extreme") fit inside their inputs at 1366px.
  const rankCheck = await js(() => {
    const table = document.querySelector('.matrix table.list');
    const card = table.closest('.card');
    const cardRect = card.getBoundingClientRect();
    const inputs = [...table.querySelectorAll('input[aria-label="Rank name"]')];
    return inputs.map((inp) => {
      const r = inp.getBoundingClientRect();
      return {
        value: inp.value,
        scrollWidth: inp.scrollWidth,
        clientWidth: inp.clientWidth,
        insideCard: r.right <= cardRect.right + 1,
      };
    });
  });
  assert.ok(rankCheck.length >= 4, `expected >= 4 risk ranks, got ${rankCheck.length}`);
  for (const r of rankCheck) {
    assert.ok(
      r.scrollWidth <= r.clientWidth + 2,
      `Card 7a: Rank "${r.value}" clipped (scrollWidth=${r.scrollWidth} > clientWidth=${r.clientWidth})`,
    );
    assert.ok(r.insideCard, `Card 7a: Rank "${r.value}" extends outside card`);
  }
  await js(() => document.querySelector('.matrix table.list')?.scrollIntoView({ block: 'center' }));
  await pause(200);
  await shot('card7a-ranks');

  // Card 8 (3/5): Clicking "Add category" puts cursor in the new category name input.
  const catSummary = await driver.findElement(By.xpath('//summary[contains(., "Consequence categories")]'));
  await js((e) => e.scrollIntoView({ block: 'center' }), catSummary);
  await catSummary.click();
  await pause(250);
  await clickBtn('Add category');
  await pause(300);
  const focusedCat = await js(() => ({
    tag: document.activeElement?.tagName,
    aria: document.activeElement?.getAttribute('aria-label'),
  }));
  assert.equal(focusedCat.tag, 'INPUT', 'Card 8.3: Add category must focus an input');
  assert.equal(focusedCat.aria, 'Consequence categories: name', 'Card 8.3: cursor must be in the new category name');
  await driver.switchTo().activeElement().sendKeys('Environment', Key.ENTER);
  await pause(400);

  // Card 8 (2/5): Scroll down on Risk matrix tab, then switch to HAZOP tab -> scrollTop resets to 0.
  await js(() => {
    const main = document.querySelector('main.setup-page');
    main.scrollTop = 500;
  });
  await pause(150);
  const scrolledBefore = await js(() => document.querySelector('main.setup-page').scrollTop);
  assert.ok(scrolledBefore > 0, 'setup page should be scrolled before switching tabs');
  const hazopTabBtn = await driver.findElement(By.xpath('//nav[@aria-label="Study setup"]//button[normalize-space()="HAZOP"]'));
  await hazopTabBtn.click();
  await pause(250);
  const scrolledAfter = await js(() => document.querySelector('main.setup-page').scrollTop);
  assert.equal(scrolledAfter, 0, 'Card 8.2: switching Study setup tabs must reset scroll to top');
  console.log('PASS Card 7a, Card 8.2, Card 8.3');

  // -------------------------------------------------------------------------
  // Card 7c: Multi-category rating boxes (People + Environment + Freq) do not clip at 1366x768
  // -------------------------------------------------------------------------
  await clickBtn('HAZOP');
  await driver.wait(until.elementLocated(By.css('.rating-set.several')), 15000);
  await pause(300);

  const firstRate = await driver.findElement(By.css('tbody.cause-group tr[data-scenario] td.rate'));
  const rateInputs = await firstRate.findElements(By.css('input.choice-box.level-entry'));
  assert.equal(rateInputs.length, 3, 'expected People, Environment, and Freq boxes');
  for (const [idx, val] of [
    [0, '5'],
    [1, '3'],
    [2, 'C'],
  ]) {
    const box = (await firstRate.findElements(By.css('input.choice-box.level-entry')))[idx];
    await box.click();
    await pause(100);
    await driver.actions().keyDown(Key.CONTROL).sendKeys('a').keyUp(Key.CONTROL).sendKeys(val, Key.ENTER).perform();
    await pause(250);
  }
  await pause(300);

  const ratingMetrics = await js(() => {
    const cell = document.querySelector('tbody.cause-group tr[data-scenario] td.rate');
    const captions = [...cell.querySelectorAll('.level-box > .caption')].map((el) => ({
      text: el.textContent?.trim(),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    const inputs = [...cell.querySelectorAll('input.choice-box.level-entry')].map((el) => ({
      value: el.value,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    const recHead = [...document.querySelectorAll('table thead th')].find((th) =>
      th.textContent?.trim().startsWith('Recommendations'),
    );
    const recRight = recHead ? recHead.getBoundingClientRect().right : 9999;
    return { captions, inputs, recRight, vw: window.innerWidth };
  });
  assert.deepEqual(
    ratingMetrics.inputs.map((i) => i.value),
    ['5 Catastrophic', '3 Serious', 'C Possible'],
    `Card 7c: expected 5 Catastrophic / 3 Serious / C Possible, got ${JSON.stringify(ratingMetrics.inputs)}`,
  );
  for (const cap of ratingMetrics.captions) {
    assert.ok(
      cap.scrollWidth <= cap.clientWidth + 2,
      `Card 7c: Rating caption "${cap.text}" clipped (scrollWidth=${cap.scrollWidth} > clientWidth=${cap.clientWidth})`,
    );
  }
  for (const inp of ratingMetrics.inputs) {
    assert.ok(
      inp.scrollWidth <= inp.clientWidth + 2,
      `Card 7c: Rating box "${inp.value}" clipped (scrollWidth=${inp.scrollWidth} > clientWidth=${inp.clientWidth})`,
    );
  }
  assert.ok(
    ratingMetrics.recRight <= ratingMetrics.vw + 2,
    `Card 7c/A29: Recommendations column header overflows 1366px viewport (${ratingMetrics.recRight} > ${ratingMetrics.vw})`,
  );
  await shot('card7c-ratings');
  console.log('PASS Card 7c');

  // -------------------------------------------------------------------------
  // Card 7b & Card 8 (4/5): Parking lot Owner box fits inside drawer & Escape closes it
  // -------------------------------------------------------------------------
  const parkingBtn = await driver.findElement(By.xpath('//button[contains(., "Parking lot")]'));
  await parkingBtn.click();
  await driver.wait(until.elementLocated(By.css('.psi-drawer')), 10000);
  await pause(300);

  const drawerMetrics = await js(() => {
    const drawer = document.querySelector('.psi-drawer');
    const owner = drawer.querySelector('input[placeholder="Owner"]');
    const add = [...drawer.querySelectorAll('button[type="submit"]')][0];
    const dr = drawer.getBoundingClientRect();
    const or = owner.getBoundingClientRect();
    const ar = add.getBoundingClientRect();
    return {
      drawerRight: dr.right,
      ownerRight: or.right,
      ownerWidth: or.width,
      addRight: ar.right,
    };
  });
  assert.ok(drawerMetrics.ownerWidth >= 70, `Card 7b: Owner input too narrow (${drawerMetrics.ownerWidth}px)`);
  assert.ok(
    drawerMetrics.ownerRight <= drawerMetrics.drawerRight + 1,
    `Card 7b: Owner box runs off drawer (${drawerMetrics.ownerRight} > ${drawerMetrics.drawerRight})`,
  );
  assert.ok(
    drawerMetrics.addRight <= drawerMetrics.drawerRight + 1,
    `Card 7b: Add button runs off drawer (${drawerMetrics.addRight} > ${drawerMetrics.drawerRight})`,
  );
  await shot('card7b-drawer');

  // Card 8.4: Blur focus out of input (click header area) and press real Escape -> drawer closes.
  await js(() => document.activeElement?.blur());
  await pause(150);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await pause(300);
  const drawerStillOpen = await js(() => Boolean(document.querySelector('.psi-drawer')));
  assert.equal(drawerStillOpen, false, 'Card 8.4: pressing Escape must close the parking lot panel');
  console.log('PASS Card 7b & Card 8.4');

  // -------------------------------------------------------------------------
  // Card 7d: SCE register category pill never overlaps ISA Loop column
  // -------------------------------------------------------------------------
  // Add an equipment-only safeguard so V-101 shows up as "Rotating/Fixed Equipment".
  const addSg = await driver.findElement(By.css('tbody.cause-group tr[data-scenario] [aria-label="Add safeguard"]'));
  await addSg.click();
  await addSg.sendKeys('Vessel V-101 full-vacuum rating', Key.ENTER);
  await pause(400);

  const toolsBtn = await driver.findElement(By.xpath('//header//button[contains(., "Tools")]'));
  await toolsBtn.click();
  await pause(200);
  const regItem = await driver.findElement(By.xpath('//*[@role="menuitem"][contains(., "Registers")]'));
  await regItem.click();
  await pause(300);
  const sceTab = await driver.wait(
    until.elementLocated(By.xpath('//button[contains(., "Safety-Critical Equipment")]')),
    15000,
  );
  await sceTab.click();
  await driver.wait(until.elementLocated(By.css('.sce-table tbody tr.sce-row')), 15000);
  await pause(300);

  const sceMetrics = await js(() => {
    const rows = [...document.querySelectorAll('.sce-table tbody tr.sce-row')];
    return rows.map((tr) => {
      const cat = tr.querySelector('.sce-category');
      const loop = tr.querySelector('.sce-loop');
      const cr = cat.getBoundingClientRect();
      const lr = loop.getBoundingClientRect();
      return {
        category: cat.textContent?.trim(),
        loop: loop.textContent?.trim(),
        catRight: cr.right,
        loopLeft: lr.left,
      };
    });
  });
  const eqRow = sceMetrics.find((r) => r.category === 'Rotating/Fixed Equipment');
  assert.ok(eqRow, `Card 7d: expected Rotating/Fixed Equipment row in SCE register, got ${JSON.stringify(sceMetrics)}`);
  assert.ok(
    eqRow.catRight <= eqRow.loopLeft + 1,
    `Card 7d: Category pill "${eqRow.category}" overlaps ISA Loop (${eqRow.catRight} > ${eqRow.loopLeft})`,
  );
  await shot('card7d-sce');
  console.log('PASS Card 7d');

  // -------------------------------------------------------------------------
  // Card 6: P&ID opens whole page in view, Fit fits whole page, Node Highlight doesn't move top
  // -------------------------------------------------------------------------
  const pdfPath = join(folder, 'PID-100.pdf');
  await makeLandscapePdf(pdfPath);
  await clickBtn('P&ID');
  await driver.wait(until.elementLocated(By.css('.pid-studio')), 15000);
  await pause(300);

  // Feed the PDF via the file input inside P&ID Studio (or fallback input)
  // Check if a hidden file input exists; if Tauri uses native dialog, inject via Pdf upload helper or input[type=file].
  const hasFileInput = await js(() => Boolean(document.querySelector('.pid-studio input[type="file"]')));
  if (hasFileInput) {
    await js(() => {
      const inp = document.querySelector('.pid-studio input[type="file"]');
      if (inp) inp.hidden = false;
    });
    const input = await driver.findElement(By.css('.pid-studio input[type="file"]'));
    await input.sendKeys(pdfPath);
  } else {
    // Load the PDF directly into the study via Tauri save_pid_asset + setSection so we test the real viewer opening a saved drawing!
    const pdfBytes = [...(await import('node:fs')).readFileSync(pdfPath)];
    await js(
      async (bytes) => {
        const { invoke } = window.__TAURI_INTERNALS__;
        await invoke('save_pid_asset', { id: 'pid-test-1', name: 'PID-100.pdf', bytes });
        const pidJson = JSON.stringify({
          version: 1,
          documents: [{ id: 'doc-1', name: 'PID-100.pdf', pageCount: 1, assetId: 'pid-test-1', sizeBytes: bytes.length }],
          markups: [],
          bookmarks: [],
          quickLinks: [],
          pins: [],
          defaultPinMode: 'cause',
          layers: { nodes: true, flow: true, tags: true, notes: true },
        });
        await invoke('apply', { action: { do: 'setSection', section: 'pid', json: pidJson } });
      },
      pdfBytes,
    );
    // Navigate away and back to P&ID so PidStudioScreen mounts fresh with the saved PDF!
    await clickBtn('HAZOP');
    await pause(300);
    await clickBtn('P&ID');
  }
  await driver.wait(until.elementLocated(By.css('[data-testid="pid-tiled-canvas"]')), 15000);
  // Wait for PDF page size to load and initial fit to settle
  await driver.wait(
    async () =>
      js(() => {
        const host = document.querySelector('[data-testid="pid-tiled-canvas"]');
        if (!host) return false;
        const bottom = Number(host.getAttribute('data-page-bottom'));
        const left = Number(host.getAttribute('data-page-left'));
        return bottom > 0 && bottom <= host.clientHeight + 2 && left >= -2;
      }),
    15000,
    'Card 6: P&ID drawing did not open fitted with bottom and left edges in view',
  );
  await pause(300);
  await shot('card6-pid-open');

  const topBefore = await js(() => Math.round(document.querySelector('[data-testid="pid-tiled-canvas"]').getBoundingClientRect().top));
  await clickBtn('Node Highlight');
  await pause(250);
  const afterHighlight = await js(() => ({
    top: Math.round(document.querySelector('[data-testid="pid-tiled-canvas"]').getBoundingClientRect().top),
    paletteFloating: Boolean(document.querySelector('.pid-palette-floating')),
  }));
  assert.equal(afterHighlight.paletteFloating, true, 'Card 6: highlight color palette must float inside canvas pane');
  assert.equal(
    afterHighlight.top,
    topBefore,
    `Card 6: picking Node Highlight moved drawing top from ${topBefore}px to ${afterHighlight.top}px`,
  );
  await shot('card6-pid-highlight');

  // Zoom in twice, then click Fit -> whole page fits again!
  const zoomInBtn = await driver.findElement(By.css('button[aria-label="Zoom in"]'));
  await zoomInBtn.click();
  await pause(150);
  await zoomInBtn.click();
  await pause(150);
  await clickBtn('Fit');
  await pause(250);
  const fitAfter = await js(() => {
    const host = document.querySelector('[data-testid="pid-tiled-canvas"]');
    return {
      left: Number(host.getAttribute('data-page-left')),
      right: Number(host.getAttribute('data-page-right')),
      top: Number(host.getAttribute('data-page-top')),
      bottom: Number(host.getAttribute('data-page-bottom')),
      w: host.clientWidth,
      h: host.clientHeight,
    };
  });
  assert.ok(fitAfter.left >= -2 && fitAfter.right <= fitAfter.w + 2, `Card 6: Fit left/right out of bounds ${JSON.stringify(fitAfter)}`);
  assert.ok(fitAfter.top >= -2 && fitAfter.bottom <= fitAfter.h + 2, `Card 6: Fit top/bottom out of bounds ${JSON.stringify(fitAfter)}`);
  console.log('PASS Card 6');

  // -------------------------------------------------------------------------
  // Card 8 (5/5): Undo displays "Undid: …" in the status banner
  // -------------------------------------------------------------------------
  await clickBtn('HAZOP');
  await driver.wait(until.elementLocated(By.css('tbody.cause-group tr[data-scenario]')), 15000);
  await clickBtn('Undo');
  await pause(350);
  const undoNote = await js(() => document.querySelector('.message.info[role="status"]')?.textContent?.trim() ?? '');
  assert.match(undoNote, /^Undid: /, `Card 8.5: expected "Undid: ..." banner after Undo, got "${undoNote}"`);
  await shot('card8-undo-notice');
  console.log(`PASS Card 8.5 (${undoNote})`);

  // -------------------------------------------------------------------------
  // Card 8 (1/5): Crash recovery notice clears after pressing Enter to keep text
  // -------------------------------------------------------------------------
  const addCauseBox = await driver.findElement(By.css('[aria-label="Add cause"]'));
  await addCauseBox.click();
  await pause(150);
  await addCauseBox.sendKeys('Mid-sentence crash test');
  // Wait for draft save debounce (matching tests/app.mjs)
  await pause(800);

  // Force-kill the app mid-edit (before driver.quit so shutdown doesn't flush) and reopen
  kill();
  await driver.quit().catch(() => {});
  driver = undefined;
  await sleep(windows ? 1500 : 1000);
  await start();
  await pause(450);

  const recoveredText = await js(() => document.querySelector('.message.info[role="status"]')?.textContent?.trim() ?? '');
  assert.match(recoveredText, /Recovered what you were typing/, `Card 8.1: expected recovery notice after crash, got "${recoveredText}"`);

  // Press Enter to keep the recovered text -> notice must disappear!
  await driver.switchTo().activeElement().sendKeys(Key.ENTER);
  await pause(450);
  const afterKeepText = await js(() => document.querySelector('.message.info[role="status"]')?.textContent?.trim() ?? '');
  assert.ok(
    !afterKeepText.includes('Recovered what you were typing'),
    `Card 8.1: recovery notice stayed after pressing Enter to keep text: "${afterKeepText}"`,
  );
  console.log('PASS Card 8.1');

  console.log('Audit-4 E2E test passed (Cards 6, 7, and 8)');
} catch (error) {
  await shot('audit4-failed').catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  if (driver) await driver.quit().catch(() => {});
  kill();
  driverProcess.kill();
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Windows may briefly keep the SQLite handle open while hazwright.exe exits.
  }
}
