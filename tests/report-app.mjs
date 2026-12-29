// Drives the report builder in the real program: templates in, a PDF and a study
// file out. Runs like tests/app.mjs: node tests/report-app.mjs
//
// A test cannot click inside Windows' own "Save as" box, so it stands in for that
// one box and answers with a file name. Everything else is the real program.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument, rgb } from 'pdf-lib';
import { Builder, By, Key, until } from 'selenium-webdriver';

const exe = resolve(process.argv[2] ?? 'target/release/hazwright');
const shots = process.env.SHOTS ?? '';
const folder = mkdtempSync(join(tmpdir(), 'hazwright-'));
const study = join(folder, 'test.hazw');
execFileSync('cargo', ['run', '-q', '-p', 'hazwright-core', '--example', 'sample', '--', study]);

/** A company's Word template: a title, two headings, a header and margins. */
function wordTemplate() {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const p = (text, style) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = [
    p('Hazard Study Report', 'Title'),
    p('Prepared for {{client}} by Northfield Safety'),
    p('1. Introduction', 'Heading1'),
    p('This report records the hazard study of {{title}}, revision {{revision}}.'),
    p('2. HAZOP worksheets', 'Heading1'),
    p('3. Recommendations', 'Heading1'),
    p('Each action needs an owner and a date.'),
  ].join('');
  const style = (id, name, color = '') =>
    `<w:style w:styleId="${id}"><w:name w:val="${name}"/>${color ? `<w:rPr><w:color w:val="${color}"/></w:rPr>` : ''}</w:style>`;
  const file = join(folder, 'Company template.docx');
  writeFileSync(
    file,
    zipSync({
      'word/document.xml': strToU8(
        `<w:document ${W} ${R}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="h"/>` +
          '<w:pgSz w:w="15840" w:h="12240"/><w:pgMar w:top="1134" w:bottom="1134" w:left="850" w:right="850"/>' +
          '</w:sectPr></w:body></w:document>',
      ),
      'word/styles.xml': strToU8(
        `<w:styles ${W}>${style('Title', 'Title')}${style('Heading1', 'heading 1', '7A1F5C')}</w:styles>`,
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<Relationships><Relationship Id="h" Target="header1.xml"/></Relationships>',
      ),
      'word/header1.xml': strToU8(`<w:hdr ${W}>${p('Northfield Safety  |  {{title}}')}</w:hdr>`),
    }),
  );
  return file;
}

/** A company's letterhead: a coloured band above and a line of small print below. */
async function letterhead() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([792, 612]);
  page.drawRectangle({ x: 0, y: 566, width: 792, height: 46, color: rgb(0.05, 0.25, 0.35) });
  page.drawText('NORTHFIELD SAFETY', { x: 40, y: 582, size: 18, color: rgb(1, 1, 1) });
  page.drawText('14 Example Road  |  Confidential', { x: 330, y: 10, size: 8 });
  const file = join(folder, 'Letterhead.pdf');
  writeFileSync(file, await pdf.save());
  return file;
}

const driverProcess = spawn(join(homedir(), '.cargo/bin/tauri-driver'), [], { stdio: 'ignore' });
let driver;

const start = async (file) => {
  driver = await new Builder()
    .usingServer('http://127.0.0.1:4444')
    .withCapabilities({ browserName: 'wry', 'tauri:options': { application: exe, args: [file] } })
    .build();
  await driver.wait(until.elementLocated(By.css('header .views')), 20000);
};
const pause = () => driver.sleep(500);
const shot = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), await driver.takeScreenshot(), 'base64');
};
const click = async (xpath) => {
  const element = await driver.findElement(By.xpath(xpath));
  await driver.executeScript((e) => e.scrollIntoView({ block: 'center' }), element);
  await element.click();
  await pause();
};
const button = (name) => click(`//button[normalize-space()="${name}"]`);
/** Waits until the pages shown are the ones for the latest change, and drawn. */
const drawn = async () => {
  await pause();
  await driver.wait(
    () =>
      driver.executeScript(() => {
        const count = document.querySelector('.report-count')?.textContent ?? '';
        return /^\d+ pages?$/.test(count) && !!document.querySelector('.report-sheet canvas');
      }),
    30000,
    'the pages are drawn',
  );
  await pause();
};
const pages = () => driver.executeScript(() => parseInt(document.querySelector('.report-count').textContent, 10));
const headings = () =>
  driver.executeScript(() => [...document.querySelectorAll('.report-sections summary')].map((s) => s.textContent));
const toSheet = (n) => driver.executeScript((i) => document.querySelectorAll('.report-sheet')[i].scrollIntoView(), n);
/** Answers the program's next "Save as" questions with `path`, without showing the box. */
const answerSaveBox = (path) =>
  driver.executeScript((path) => {
    window.realFetch ??= window.fetch;
    // The screen asks the Rust side through `fetch`; only this one question is caught.
    window.fetch = (url, options) =>
      String(url).includes('plugin%3Adialog%7Csave')
        ? Promise.resolve(
            new Response(JSON.stringify(path), {
              headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
            }),
          )
        : window.realFetch(url, options);
  }, path);
const textOf = (pdf) => execFileSync('pdftotext', ['-layout', pdf, '-']).toString();

try {
  await new Promise((r) => setTimeout(r, 1000));
  await start(study);
  // A LOPA sheet from the sample's cause, so the report has one to show.
  await driver.findElement(By.css('.lopa-pill')).click();
  await driver.wait(until.elementLocated(By.css('nav .lopa-link')), 5000);
  await click('//header//button[normalize-space()="Report"]');
  await drawn();
  const plain = await pages();
  assert.ok(plain >= 5, `a cover, contents and worksheets: ${plain} pages`);
  await shot('report');

  // The cover details are filled in once, and reach every page that names them.
  const client = await driver.findElement(By.css('input[aria-label="Client"]'));
  await driver.executeScript((e) => e.scrollIntoView({ block: 'center' }), client);
  await client.sendKeys('Example Energy', Key.TAB);
  await driver.findElement(By.css('input[aria-label="Revision"]')).sendKeys('B', Key.TAB);
  await drawn();

  // A Word template brings its headings, in its order, around the study's tables.
  await driver.findElement(By.css('input[type="file"][accept*=".docx"]')).sendKeys(wordTemplate());
  await driver.wait(until.elementLocated(By.css('.report-notes')), 10000);
  await drawn();
  const order = await headings();
  assert.deepEqual(order.slice(0, 5), [
    'Hazard Study Report',
    'Contents',
    'Introduction',
    'HAZOP worksheets',
    'Recommendations',
  ]);
  await driver.executeScript(() => document.querySelector('.report-choices').scrollTo(0, 0));
  await shot('report-word');

  // A PDF letterhead goes under every page.
  await driver.findElement(By.css('input[type="file"][accept*=".docx"]')).sendKeys(await letterhead());
  await driver.wait(
    () => driver.executeScript(() => document.querySelector('.report-attached').textContent.includes('Letterhead.pdf')),
    10000,
  );
  await drawn();
  await toSheet(3);
  await drawn();
  await shot('report-letterhead');

  // The whole report, before anything is left out of it.
  const full = join(folder, 'full.pdf');
  await answerSaveBox(full);
  await button('Export PDF');
  await driver.wait(() => existsSync(full), 30000, 'the PDF is written');
  await pause();
  for (const words of ['Drum overfills', 'LOPA 1:', 'LSHH-103 trip', 'Risk matrix']) {
    assert.ok(textOf(full).includes(words), `the PDF says "${words}"`);
  }
  if (shots) copyFileSync(full, join(shots, 'Sample report.pdf'));

  // Choosing what the worksheet prints.
  await click('//summary[normalize-space()="HAZOP worksheets"]');
  await click('//fieldset[legend="Columns"]//label[normalize-space()="Consequence"]/input');
  await drawn();
  await shot('report-columns');

  // Export PDF writes the report where the save box says.
  const pdf = join(folder, 'report.pdf');
  await answerSaveBox(pdf);
  await button('Export PDF');
  await driver.wait(() => existsSync(pdf), 30000, 'the PDF is written');
  await pause();
  const printed = textOf(pdf);
  for (const words of [
    'Hazard Study Report',
    'Prepared for Example Energy',
    'revision B',
    'HAZOP worksheets',
    'LSHH-103 trip',
    'Northfield Safety',
    'NORTHFIELD SAFETY',
  ]) {
    assert.ok(printed.includes(words), `the PDF says "${words}"`);
  }
  // The LOPA sheet states the consequence too, so the worksheet's copy is one of two.
  const times = (text) => text.split('Drum overfills').length - 1;
  assert.ok(times(printed) < times(textOf(full)), 'the column left out is not printed');
  if (shots) execFileSync('pdftoppm', ['-r', '60', '-png', pdf, join(shots, 'pdf')]);

  // Export study file writes one file that opens with the same report.
  const copy = join(folder, 'export.hazw');
  await answerSaveBox(copy);
  await button('Export study file');
  await driver.wait(() => existsSync(copy), 10000, 'the study is exported');
  await driver.quit();
  await start(copy);
  await click('//header//button[normalize-space()="Report"]');
  await drawn();
  assert.deepEqual(await headings(), order);
  assert.equal(await driver.findElement(By.css('input[aria-label="Client"]')).getAttribute('value'), 'Example Energy');
  assert.ok(readFileSync(copy).includes('Letterhead.pdf'), 'the letterhead travels inside the study');
  console.log('Report test passed');
} finally {
  await driver?.quit().catch(() => {});
  driverProcess.kill();
  rmSync(folder, { recursive: true, force: true });
}
