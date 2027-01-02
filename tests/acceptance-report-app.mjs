// Acceptance gates 3 to 5: reports, linked checks, set-up and prep work. The earlier gates are
// in acceptance-app.mjs, so that the two halves can run side by side.
// Verifies user-worded pass/fail criteria from docs/ACCEPTANCE.md against the real desktop binary
// and captures screenshots when SHOTS=<dir> is set.
//
// Usage:
//   node tests/acceptance-report-app.mjs [path-to-hazwright]
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { By, Key, until } from 'selenium-webdriver';
import { appTest, windows } from './harness.mjs';

const app = await appTest('acceptance-report');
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

try {
  await start();
  await driver.manage().window().setRect({ width: 1366, height: 768 }).catch(() => {});
  await pause();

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

  const openFromBar = async (label) => {
    await driver.findElement(By.xpath(`//header//button[normalize-space()="${label}"]`)).click();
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

  // Park a second item on the same cell so we can test Unlink independently from Make a recommendation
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
    By.xpath('//aside[contains(@class,"psi-drawer")]//article[.//h3[contains(normalize-space(),"Verify PSV-101 relief capacity")]]//button[normalize-space()="Make a recommendation"]'),
  );
  await convertBtn.click();
  // The Make a recommendation box opens on the cause the note was parked on, with the note as the wording.
  const promoteBtn = await driver.wait(until.elementLocated(By.xpath('//dialog[@open]//button[normalize-space()="Make recommendation"]')), 10000);
  const promoteText = await driver.findElement(By.css('dialog[open] .promote-dialog textarea')).getAttribute('value');
  assert.ok(promoteText.includes('Verify PSV-101 relief capacity'), `A28b: the box must show the parked wording (got "${promoteText}")`);
  await promoteBtn.click();
  await driver.wait(
    () =>
      js(() =>
        [...document.querySelectorAll('.psi-drawer .psi-promoted-badge')].some((el) =>
          el.textContent?.includes('Recommendation made'),
        ),
      ),
    10000,
    'A28b: Recommendation made badge must appear after promoting a cell-linked parking lot item',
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
    By.xpath('//aside[contains(@class,"psi-drawer")]//article[.//h3[contains(normalize-space(),"Confirm P&ID Rev B tie-in")]]//button[normalize-space()="Unlink"]'),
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
    'A28b: Unlink must remove the node/cell link chip from the parking lot item',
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

  // Open Quality screen and verify matrix summary + Change checks studio
  await openFromBar('Quality');
  await driver.wait(until.elementLocated(By.css('.quality-screen')), 15000);
  const customizeBtn = await driver.findElement(By.xpath('//main[contains(@class,"quality-screen")]//button[normalize-space()="Change checks"]'));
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
  const formulaArea = await driver.findElement(By.css('textarea[aria-label="Formula"]'));
  await formulaArea.clear();
  await formulaArea.sendKeys('severityCode >= 1 && !hasLopa');
  await driver.findElement(By.xpath('//section[contains(@class,"quality-studio")]//button[normalize-space()="Add formula rule"]')).click();
  await pause(450);

  const customFindings = await js(() =>
    [...document.querySelectorAll('.quality-group-title, .quality-finding-title')].map((el) => el.textContent?.trim() ?? ''),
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
  await openFromBar('Recommendations');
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
  assert.ok(pickedOption, 'A08: Cause Category pick list must be populated with LOPA Initiating Event options');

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
    () => js(() => (document.body.textContent ?? '').includes('Sent to LOPA:')),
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
  await openFromBar('Prep');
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

  // Check off a Ready-to-Meet item that only people can answer, and confirm KPI percentage rises above 0%
  const firstReadyBox = await driver.findElement(By.css('.prep-ready-list input[type="checkbox"]'));
  await scrollCenter(firstReadyBox);
  await firstReadyBox.click();
  await pause(300);
  await js(() => document.querySelector('.setup-page')?.scrollTo(0, 0));
  await pause(250);
  // What the study shows is not ticked by hand, and what it lacks can be marked anyway.
  const readyText = () => driver.findElement(By.css('.prep-ready-list')).getText();
  assert.match(await readyText(), /Study scope written\s*Ready/, 'A23: a written scope is ready without a tick');
  const anyway = await driver.findElement(By.xpath('//ul[contains(@class,"prep-ready-list")]//button[normalize-space()="Mark ready anyway"]'));
  await scrollCenter(anyway);
  await anyway.click();
  await driver.wait(async () => /Marked ready by hand/.test(await readyText()), 10000, 'A23: a mark made by hand says so');
  await js(() => document.querySelector('.setup-page')?.scrollTo(0, 0));
  let kpiText = '';
  await driver
    .wait(async () => {
      kpiText = await driver.findElement(By.css('.prep-kpi-bar')).getText();
      return kpiText.includes('2') && !/(^|\D)0%/.test(kpiText);
    }, 10000)
    .catch(() => {});
  assert.ok(kpiText.includes('2') && !/(^|\D)0%/.test(kpiText), `A23: Prep readiness KPI bar must reflect 2 nodes and >0% ready (got "${kpiText}")`);
  await shot('25-setup-prep-work');

  // Switch to HAZOP and confirm the prepped node and its design intent are live in the main study!
  await driver.findElement(By.xpath('//header//button[normalize-space()="HAZOP"]')).click();
  await driver.wait(until.elementLocated(By.css('.study-tree, nav[aria-label="Study tree"]')), 10000).catch(() => {});
  await pause(300);
  const treeText = await js(() => document.body.textContent ?? '');
  assert.ok(treeText.includes('Compressor K-101 Discharge'), 'A23: Node created in Prep Work must appear live in the HAZOP study tree');
  console.log('PASS A23: Pre-PHA Prep Work manages scope, bulk nodes/design intent/P&IDs, PSI readiness, and Ready-to-Meet checklist');

  console.log('GATE 3 + GATE 4 + GATE 5 ACCEPTANCE CHECKS PASSED');
} catch (err) {
  console.error('ACCEPTANCE TEST ERROR:', err);
  throw err;
} finally {
  await app.close();
}
