import bold from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-SemiBold.woff?inline';
import italic from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-Italic.woff?inline';
import regular from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-Regular.woff?inline';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, test } from 'vitest';
import { toEntries, type Entry } from '../study/model';
import { blocksOf, parseCustomTable, pidImageKey } from './report-content';
import { paginate, wrap, type Item, type Sheet } from './report-pages';
import { makeReport } from './report-pdf';
import { EMPTY, fill, wordsFor, type ReportSetup, type Section, type SectionKind } from '../study/report';

let next = 0;
const entry = (kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id: `${kind}${next++}`,
  kind,
  parent: null,
  item: null,
  position: next,
  text: '',
  detail: '',
  values: {},
  ...more,
});
const section = (kind: SectionKind, more: Partial<Section> = {}): Section => ({
  id: kind,
  kind,
  title: kind,
  text: '',
  on: true,
  newPage: false,
  ...more,
});
const columns = ['cause', 'consequence', 'safeguards', 'recommendations'].map((id) => ({
  id,
  name: id,
  type: 'text',
  choices: [],
  width: 'normal',
  hidden: false,
  builtin: true,
}));
const matrix = {
  severities: [{ id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null }],
  likelihoods: [{ id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 }],
  risks: [{ id: 'high', name: 'High', color: '#fed7aa', action: 'Act' }],
  categories: [{ id: 'people', name: 'People' }],
  stages: [{ id: 'before', name: 'Before safeguards' }],
  cells: [['high']],
  severityOnRows: false,
  locked: false,
};

function study(report: Partial<ReportSetup>, details: Record<string, string> = {}, causes = 1, leftOut = false) {
  const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
  const node = entry('node', { text: 'Drum V-101', detail: 'Hold liquid' });
  const deviation = entry('deviation', { parent: node.id, text: 'High level' });
  const empty = entry('deviation', { parent: node.id, text: 'Low level' });
  const guard = entry('safeguard', { text: 'LSHH-103 trip' });
  const rows = Array.from({ length: causes }, (_, i) => {
    const cause = entry('scenario', {
      parent: deviation.id,
      text: `Valve ${i} shuts`,
      detail: 'Drum overfills',
      values: { 'risk.before.l': 'l1', 'risk.before.s.people': 's1' },
    });
    return [cause, entry('link', { parent: cause.id, item: guard.id })];
  }).flat();
  return toEntries([
    setting('setup:report', { ...EMPTY, sections: [section('hazop')], ...report }),
    setting('setup:report-details', leftOut ? { ...details, [`node:${node.id}`]: 'out' } : details),
    setting('setup:matrix', matrix),
    setting('setup:hazop', { columns, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
    node,
    deviation,
    empty,
    guard,
    ...rows,
  ]);
}

const texts = (value: unknown) => JSON.stringify(value);
const sheet: Sheet = {
  width: 792,
  height: 612,
  margins: { top: 50, bottom: 50, left: 40, right: 40 },
  accent: '#0f6cbd',
  header: 'Header',
  footer: 'Footer',
  pageNumbers: true,
};
const measure = (text: string, size: number) => text.length * size * 0.5;
const words = (items: Item[]) => items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));

describe('what goes into the report', () => {
  test('causes are numbered, rated and share their safeguards', () => {
    const made = texts(blocksOf(study({}, {}, 2), 'Study', 'today'));
    expect(made).toContain('1.1.2');
    expect(made).toContain('1A High');
    expect(made).toContain('S1  LSHH-103 trip');
    expect(made).toContain('Low level (no causes recorded)');
  });

  test('a section that is off, a column left out and a node left out are not there', () => {
    const off = study({ sections: [section('hazop', { on: false })] });
    expect(blocksOf(off, 'Study', 'today')).toEqual([]);
    const made = texts(blocksOf(study({ leftOutColumns: ['consequence'] }), 'Study', 'today'));
    expect(made).not.toContain('Drum overfills');
    expect(texts(blocksOf(study({}, {}, 1, true), 'Study', 'today'))).not.toContain('Drum V-101');
  });

  test('the cover and the sign-off table use the study details and the one team list', () => {
    const entries = study({ sections: [section('cover'), section('signoff')] });
    const put = (id: string, value: unknown) => entries.set(id, entry('setup', { id, detail: JSON.stringify(value) }));
    put('setup:project', { client: 'Example Energy', facility: 'Unit 4' });
    put('setup:prep', { teamRoster: [{ name: 'Ann Lee', discipline: 'Facilitator' }, { name: 'Bo Ray', role: 'Operator', discipline: 'Operations' }] });
    const made = blocksOf(entries, 'Study', 'today'), cover = texts(made.filter((b) => b.type === 'cover')), signoff = texts(made.filter((b) => b.type === 'table'));
    expect(cover).toContain('["Client","Example Energy"],["Facility","Unit 4"]');
    expect(cover).toContain('["Facilitator","Ann Lee"],["Team","Bo Ray, Operator"]');
    expect(signoff).toMatch(/Ann Lee.*Facilitator.*Bo Ray, Operator/);
  });

  test('the sign-off table prints the decisions, with room to sign, and says when the study changed after one', () => {
    const entries = study({ sections: [section('signoff', { on: false, auto: true })] });
    const put = (people: unknown) => entries.set('setup:signoff', entry('setup', { id: 'setup:signoff', detail: JSON.stringify({ people }) }));
    put([
      { id: 'a', name: 'Ann Lee', role: 'Facilitator', decision: 'approvedWithComments', date: '2027-01-02', comment: 'Close R1 first', approvedStudy: 'older' },
      { id: 'b', name: 'Bo Ray', role: 'Operator', decision: 'notYet' },
    ]);
    const table = blocksOf(entries, 'Study', 'today').find((b) => b.type === 'table')!;
    expect(table.head).toEqual(['Name', 'Role', 'Decision', 'Signature', 'Date']);
    expect(table.rows.map((r) => r.cells.map((c) => c.runs.map((run) => run.text).join(' ')))).toEqual([
      ['Ann Lee', 'Facilitator', 'Approved with comments Changed since this was approved. Close R1 first', '', '2027-01-02'],
      ['Bo Ray', 'Operator', '', '', ''],
    ]);
  });

  test('an empty scope section prints the scope from Prep, and words typed in it win', () => {
    const made = (text: string) => {
      const entries = study({ sections: [section('text', { title: 'Scope and objectives', text, auto: true })] });
      entries.set('setup:prep', entry('setup', { id: 'setup:prep', detail: JSON.stringify({ scope: 'Unit 4 only' }) }));
      return texts(blocksOf(entries, 'Study', 'today'));
    };
    expect(made('')).toContain('Unit 4 only');
    expect(made('The amine unit')).toContain('The amine unit');
    expect(made('The amine unit')).not.toContain('Unit 4 only');
  });

  test('the registers list each safeguard once, with every cause that uses it', () => {
    const made = texts(blocksOf(study({ sections: [section('safeguards')] }, {}, 3), 'Study', 'today'));
    expect(made).toContain('1.1.1, 1.1.2, 1.1.3');
    expect(made.match(/LSHH-103/g)).toHaveLength(1);
  });

  test('a LOPA sheet shows its layers, its sum and whether it meets the target', () => {
    const entries = study({ sections: [section('lopa')] });
    expect(blocksOf(entries, 'Study', 'today')).toEqual([]); // no sheets, no section
    const sheet = entry('lopa', {
      text: 'Overfill',
      values: { 'lopa.event': 'Valve sticks', 'lopa.frequency': '0.1', 'lopa.severity': 's1' },
    });
    const layer = entry('layer', { parent: sheet.id, text: 'High level trip', values: { 'lopa.pfd': '0.01' } });
    entries.set(sheet.id, sheet).set(layer.id, layer);
    const lopaSetup = {
      events: [],
      layers: [],
      modifiers: [],
      checks: [],
      requireChecks: false,
      showModifiers: false,
      names: { modifiers: 'Modifiers', layers: 'Protection layers' },
      targets: { s1: 0.0001 },
      columns: [],
    };
    entries.set('setup:lopa', entry('setup', { id: 'setup:lopa', detail: JSON.stringify(lopaSetup) }));
    const made = texts(blocksOf(entries, 'Study', 'today'));
    expect(made).toContain('LOPA 1: Overfill');
    expect(made).toContain('High level trip');
    expect(made).toMatch(/\b0\.01\b/);
    expect(made).toContain('1 × 10⁻⁴ /yr');
    expect(made).not.toMatch(/\d\.\d\dE[-+]\d\d/);
    expect(made).toContain('10× more risk reduction needed');

    // A team that works in risk reduction factors reads 100 and "1 in 1,000 years".
    entries.set(
      'setup:lopa',
      entry('setup', { id: 'setup:lopa', detail: JSON.stringify({ ...lopaSetup, numbers: 'factor' }) }),
    );
    const factors = texts(blocksOf(entries, 'Study', 'today'));
    expect(factors).toContain('Risk reduction factor');
    expect(factors).toContain('1 in 1,000 years');
  });

  test('empty text sections are left out, and words are filled in', () => {
    const report = { sections: [section('text'), section('text', { id: 'b', title: 'For {{client}}', text: 'x' })] };
    const made = blocksOf(study(report, { client: 'Acme' }), 'Study', 'today');
    expect(made.filter((b) => b.type === 'heading')).toEqual([{ type: 'heading', level: 1, text: 'For Acme' }]);
  });

  test('a blank title is the study’s name, and unknown words are left alone', () => {
    const known = wordsFor({}, 'Plant 3', '2026-12-29');
    expect(fill('{{title}} {{ Date }} {{client}}| {{nothing}}', known)).toBe('Plant 3 2026-12-29 | {{nothing}}');
  });

  test('includes named Checklists, Bowties, and What-If/DHA Methodologies in blocksOf (B3) and avoids OSHA Compliant label (L1)', async () => {
    const { BOWTIES_ID } = await import('../worksheets/bowtie');
    const { CHECKLISTS_ID } = await import('../checklists/checklists');
    const { METHODOLOGIES_ID, standardMethodology } = await import('../worksheets/methodologies');
    const { SESSIONS_ID, EMPTY_SESSION_LOG, startSession, stampNodeInActiveSession } = await import('../study/session-log');

    const entries = study({});
    const firstNode = [...entries.values()].find((e) => e.kind === 'node')!;
    let sess = startSession(EMPTY_SESSION_LOG, {
      id: 's1',
      label: 'Day 1 Morning',
      date: '2026-12-29',
      startTime: '08:00',
      attendees: [
        { id: 'a1', name: 'Carlos', role: 'Ops', discipline: 'Operations', qualifications: '10 yrs' },
        { id: 'a2', name: 'Priya', role: 'Eng', discipline: 'Engineering', qualifications: 'PE' },
      ],
    });
    sess = stampNodeInActiveSession(sess, firstNode.id);
    entries.set(SESSIONS_ID, entry('setup', { id: SESSIONS_ID, detail: JSON.stringify(sess) }));

    entries.set(CHECKLISTS_ID, entry('setup', {
      id: CHECKLISTS_ID,
      detail: JSON.stringify({
        checklists: [{
          id: 'cl-1',
          title: 'Facility Siting Checklist',
          standard: 'API RP 752',
          description: 'Control building blast review',
          sections: ['Siting'],
          questions: [{
            id: 'q1', section: 'Siting', prompt: 'Is the control room outside blast zone?',
            type: 'yes-no-na', answer: 'yes', status: 'compliant', evidence: 'Blast study 2026', notes: '', priority: 'low',
          }],
        }],
      }),
    }));

    entries.set(BOWTIES_ID, entry('setup', {
      id: BOWTIES_ID,
      detail: JSON.stringify({
        diagrams: [{
          id: 'bt-1',
          name: 'Propane Sphere BLEVE Bowtie',
          hazard: { title: 'Pressurized Propane Inventory', description: '500 bbl sphere' },
          topEvent: { title: 'Loss of Containment', description: 'Shell failure' },
          threats: [{
            id: 't1', title: 'External pool fire', frequency: '0.01 /yr',
            barriers: [{ id: 'b1', title: 'Firewater deluge system', barrierType: 'active', effectiveness: 'effective', owner: 'Fire Chief', degradationFactors: [] }],
          }],
          consequences: [{
            id: 'c1', title: 'BLEVE fireball', severity: 'Catastrophic', riskColor: '#dc2626',
            barriers: [{ id: 'b2', title: 'Emergency evacuation plan', barrierType: 'procedural', effectiveness: 'effective', owner: 'EHS', degradationFactors: [] }],
          }],
        }],
      }),
    }));

    const whatIfSchema = standardMethodology('what-if');
    entries.set(METHODOLOGIES_ID, entry('setup', {
      id: METHODOLOGIES_ID,
      detail: JSON.stringify({
        studyMode: 'what-if',
        assessments: [{
          id: 'asmt-wi',
          title: 'Sulfur Recovery What-If Review',
          schema: whatIfSchema,
          createdAt: '2026-12-29',
          updatedAt: '2026-12-29',
          groups: [{
            id: 'g1',
            name: 'Acid Gas Feed',
            description: '',
            rows: [{
              id: 'r1',
              cells: { question: 'What if the blower trips?', consequence: 'H2S backup to amine unit', controls: 'Auto-divert to flare', action: 'Verify flare interlock' },
              riskValues: {},
            }],
          }],
        }],
      }),
    }));

    const made = texts(blocksOf(entries, 'Study', '2026-12-29'));
    expect(made).toContain('Facility Siting Checklist (API RP 752)');
    expect(made).toContain('Propane Sphere BLEVE Bowtie');
    expect(made).toContain('Firewater deluge system');
    expect(made).toContain('Sulfur Recovery What-If Review');
    expect(made).toContain('What if the blower trips?');
    // L1: attendance matrix uses "Required disciplines present" rather than "Compliant"
    expect(made).toContain('Required disciplines present');
    expect(made).not.toContain('Nodes Compliant');
  });
});

describe('pages', () => {
  test('long words are cut, and line breaks kept', () => {
    expect(wrap('one two\nthree', 100, 10, 'regular', measure)).toEqual(['one two', 'three']);
    expect(wrap('abcdefgh', 20, 10, 'regular', measure)).toEqual(['abcd', 'efgh']);
  });

  test('a long table turns over, repeats its column titles and stays inside the page', () => {
    const rows = Array.from({ length: 90 }, (_, i) => ({ cells: [{ runs: [{ text: `row ${i}` }] }] }));
    const pages = paginate([{ type: 'table', widths: [1], head: ['Titles'], rows }], sheet, measure);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(words(page.items)).toContain('Titles');
      for (const item of page.items) if (item.kind === 'rect') expect(item.y + item.h).toBeLessThanOrEqual(562.01);
    }
    const all = pages.flatMap((p) => words(p.items));
    for (let i = 0; i < 90; i++) expect(all).toContain(`row ${i}`);
    expect(all).toContain(`Page 1 of ${pages.length}`);
  });

  test('a row taller than a page is cut between lines and nothing is lost', () => {
    const text = Array.from({ length: 200 }, (_, i) => `line${i}`).join('\n');
    const pages = paginate([{ type: 'table', widths: [1], rows: [{ cells: [{ runs: [{ text }] }] }] }], sheet, measure);
    expect(pages.length).toBeGreaterThan(3);
    const all = pages.flatMap((p) => words(p.items));
    expect(all.filter((w) => w.startsWith('line'))).toHaveLength(200);
  });

  test('headings and column titles are never left at the foot of a page without the first row', () => {
    const tall = (n: number) => ({ runs: [{ text: Array.from({ length: n }, (_, i) => `part${i}`).join('\n') }] });
    const single = [{ cells: [tall(12), { runs: [{ text: 'x' }] }] }];
    const merged = [{ group: 2, cells: [{ ...tall(12), span: 2 }, { runs: [{ text: 'x' }] }] }, { sub: true, cells: [{ runs: [], cont: true }, { runs: [{ text: 'y' }] }] }];
    for (const rows of [single, merged]) for (let filler = 20; filler < 40; filler++) {
      const pages = paginate([
        { type: 'text', text: Array.from({ length: filler }, () => 'filler').join('\n') },
        { type: 'heading', level: 2, text: 'The node' }, { type: 'heading', level: 3, text: 'Its rows' },
        { type: 'table', widths: [0.5, 0.5], head: ['Titles', 'Other'], rows },
      ], sheet, measure);
      const pagesWith = (w: string) => pages.flatMap((p, i) => (words(p.items).includes(w) ? [i] : []));
      expect(pagesWith('Titles'), `after ${filler} lines`).toEqual(pagesWith('part0'));
      expect(pagesWith('The node')).toEqual(pagesWith('part0'));
      expect(pagesWith('Its rows')).toEqual(pagesWith('part0'));
    }
  });

  test('the contents page gives the page each heading is on', () => {
    const pages = paginate(
      [
        { type: 'contents', title: 'Contents' },
        { type: 'heading', level: 1, text: 'First' },
        { type: 'page' },
        { type: 'heading', level: 1, text: 'Second' },
      ],
      sheet,
      measure,
    );
    expect(pages).toHaveLength(3);
    expect(words(pages[0]!.items).slice(0, 5)).toEqual(['Contents', 'First', '2', 'Second', '3']);
  });
});

describe('the PDF', () => {
  const font = (url: string) => Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const fonts = { regular: font(regular), bold: font(bold), italic: font(italic) };

  test('is a real PDF on the chosen paper, whatever letters were typed', async () => {
    const entries = study(
      { paper: 'a4', sections: [section('cover'), section('contents'), section('matrix'), section('hazop')] },
      { client: 'Ω ≥ 漢 ☂ Ltd' },
      40,
    );
    const { bytes, pages } = await makeReport(entries, 'Study', '2026-12-29', fonts);
    const read = await PDFDocument.load(bytes);
    expect(read.getPageCount()).toBe(pages);
    expect(pages).toBeGreaterThan(3);
    expect(Math.round(read.getPage(0).getWidth())).toBe(842); // landscape A4
    expect(read.getTitle()).toBe('Study');
  });

  test('multi-consequence causes merge No./Cause/cause-side cells, number a/b only when >1, skip blanks, and repeat cause after PDF page break', () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const cols = [
      { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'tag', name: 'Tag', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    ];
    const node = entry('node', { text: 'Pump P-101', position: 0 });
    const dev = entry('deviation', { parent: node.id, text: 'High pressure', position: 0 });
    const blankC = entry('cause', { parent: dev.id, text: '   ', position: 0 });
    const blankS = entry('scenario', { parent: blankC.id, detail: '', position: 0 });
    const c1 = entry('cause', { parent: dev.id, text: 'Pump seal fails', position: 1, values: { 'col.tag': 'P-101' } });
    const s1a = entry('scenario', { parent: c1.id, detail: 'Flammable release', position: 0 });
    const s1b = entry('scenario', { parent: c1.id, detail: 'Pool fire on deck', position: 1 });
    const s1c = entry('scenario', { parent: c1.id, detail: 'Toxic vapor cloud', position: 2 });
    const c2 = entry('cause', { parent: dev.id, text: 'Discharge blocked', position: 2, values: { 'col.tag': 'XV-101' } });
    const s2 = entry('scenario', { parent: c2.id, detail: 'Pipe overpressure', position: 0 });
    const sg = entry('safeguard', { text: 'PSV-101' });
    const entries = toEntries([
      setting('setup:report', { ...EMPTY, sections: [section('summary'), section('hazop'), section('safeguards')] }),
      setting('setup:matrix', matrix),
      setting('setup:hazop', { columns: cols, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
      node, dev, blankC, blankS, c1, s1a, s1b, s1c, c2, s2, sg,
      entry('link', { parent: s1b.id, item: sg.id }),
    ]);

    const blocks = blocksOf(entries, 'Study', 'today');
    const allText = texts(blocks);
    expect(allText).toContain('2 causes, 4 consequences');
    expect(allText).toContain('1.1.1b'); // safeguard register lists lettered ref

    const hazopTable = blocks.find((b) => b.type === 'table' && b.head?.[0] === 'No.')!;
    if (hazopTable.type !== 'table') throw new Error('Expected HAZOP table');
    const dataRows = hazopTable.rows.filter((r) => !r.band);
    expect(dataRows).toHaveLength(4); // blank cause skipped

    // Cause 1: 3 sub-rows, No. + Cause + Tag merged (span=3 on row 0, cont=true on rows 1..2)
    expect(dataRows[0]!.group).toBe(3);
    expect(dataRows[0]!.cells[0]!.span).toBe(3);
    expect(dataRows[0]!.cells[0]!.runs[0]?.text).toBe('1.1.1');
    expect(dataRows[0]!.cells[1]!.span).toBe(3);
    expect(dataRows[0]!.cells[1]!.runs[0]?.text).toBe('Pump seal fails');
    expect(dataRows[0]!.cells[2]!.span).toBe(3);
    expect(dataRows[0]!.cells[2]!.runs[0]?.text).toBe('P-101');
    expect(dataRows[0]!.cells[3]!.runs[0]?.text).toBe('a. Flammable release');

    expect(dataRows[1]!.sub).toBe(true);
    expect(dataRows[1]!.cells[0]!.cont).toBe(true);
    expect(dataRows[1]!.cells[1]!.cont).toBe(true);
    expect(dataRows[1]!.cells[2]!.cont).toBe(true);
    expect(dataRows[1]!.cells[3]!.runs[0]?.text).toBe('b. Pool fire on deck');
    expect(dataRows[2]!.cells[3]!.runs[0]?.text).toBe('c. Toxic vapor cloud');

    // Cause 2: 1 consequence -> no span, no letter prefix
    expect(dataRows[3]!.group).toBeUndefined();
    expect(dataRows[3]!.cells[0]!.span).toBeUndefined();
    expect(dataRows[3]!.cells[0]!.runs[0]?.text).toBe('1.1.2');
    expect(dataRows[3]!.cells[3]!.runs[0]?.text).toBe('Pipe overpressure');

    // Single-page PDF pagination: cause wording is drawn ONCE (not repeated on sub-rows).
    const onePage = paginate([hazopTable], sheet, measure);
    expect(onePage).toHaveLength(1);
    const p1Words = words(onePage[0]!.items);
    expect(p1Words.filter((w) => w === 'Pump seal fails')).toHaveLength(1);
    expect(p1Words.filter((w) => w === 'P-101')).toHaveLength(1);

    // Forced page break mid-cause: short page fits header + band + 2 sub-rows, so 3rd sub-row spills to page 2.
    // Cause wording MUST repeat on page 2!
    const shortSheet: Sheet = { ...sheet, height: 175 };
    const multiPages = paginate([hazopTable], shortSheet, measure);
    expect(multiPages.length).toBeGreaterThanOrEqual(2);
    const page1Text = words(multiPages[0]!.items).join(' ');
    const page2Text = words(multiPages[1]!.items).join(' ');
    expect(page1Text).toContain('Pump seal fails');
    expect(page1Text).toContain('a. Flammable release');
    expect(page2Text).toContain('Pump seal fails'); // repeated after page break!
    expect(page2Text).toContain('P-101'); // cause-side col repeated after page break!
    expect(page2Text).toContain('c. Toxic vapor cloud');
  });

  test('appendix sections follow user section order and can be switched off (#21)', () => {
    const entries = study({
      sections: [
        section('parkinglot', { title: 'Parking Lot First', on: true, newPage: false }),
        section('hazop', { title: 'HAZOP Worksheets', on: true, newPage: true }),
        section('sce', { title: 'SCE Register', on: false, newPage: true }),
      ],
    });
    entries.set(
      'setup:sessions',
      entry('setup', {
        id: 'setup:sessions',
        detail: JSON.stringify({
          activeSessionId: null,
          sessions: [],
          parkingLot: [
            {
              id: 'p1',
              category: 'question',
              title: 'Confirm PSV set pressure',
              detail: '',
              owner: 'Ops',
              resolved: false,
              createdAt: '2026-12-29T00:00:00Z',
            },
          ],
        }),
      }),
    );

    const blocks = blocksOf(entries, 'Study', 'today');
    const h1s = blocks
      .filter((b): b is Extract<typeof b, { type: 'heading' }> => b.type === 'heading' && b.level === 1)
      .map((b) => b.text);
    expect(h1s).toEqual(['Parking Lot First', 'HAZOP Worksheets']);
    expect(texts(blocks)).not.toContain('Safety-Critical Equipment');
  });

  test('parseCustomTable parses pipe and tab tables and skips markdown dividers (Gate 3 A19)', () => {
    const piped = parseCustomTable('| Param | Value |\n|---|---|\n| MAWP | 150 psig |\n| Temp | 250 F |');
    expect(piped.head).toEqual(['Param', 'Value']);
    expect(piped.rows).toHaveLength(2);
    expect(piped.rows[0]!.cells[0]!.runs[0]!.text).toBe('MAWP');

    const tabbed = parseCustomTable('Tag\tService\nP-101\tFeed Pump');
    expect(tabbed.head).toEqual(['Tag', 'Service']);
    expect(tabbed.rows).toHaveLength(1);
    expect(tabbed.rows[0]!.cells[1]!.runs[0]!.text).toBe('Feed Pump');
  });

  test('produces mixed Portrait and Landscape PDF pages and embeds highlighted P&ID PNG (Gate 3 A19/A20)', async () => {
    const pngBytes = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0),
    );
    const entries = study({
      paper: 'letter',
      landscape: true,
      sections: [
        section('text', { id: 'p-sec', title: 'Portrait Intro', text: 'Centered text block', orientation: 'portrait', align: 'center' }),
        section('table', { id: 't-sec', title: 'Basis Table', text: 'Item | Value\nDesign P | 150 psig', orientation: 'portrait', newPage: false }),
        section('pid', { id: 'pid-sec', title: 'Highlighted P&ID', text: 'Unit 100 drawing', orientation: 'landscape', newPage: true, pidDocId: 'doc-1', pidPage: 1 }),
      ],
    });
    const node = [...entries.values()].find((e) => e.kind === 'node')!;
    entries.set(
      'setup:pid',
      entry('setup', {
        id: 'setup:pid',
        detail: JSON.stringify({
          version: 1,
          documents: [{ id: 'doc-1', name: 'PID-100.pdf', pageCount: 1, drawingNumbers: { 1: 'D-100-PID-001' } }],
          markups: [{ id: 'm1', docId: 'doc-1', page: 1, kind: 'node-highlight', nodeId: node.id, color: '#2563eb', points: [{ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.2 }], layer: 'nodes', visible: true }],
          bookmarks: [],
          quickLinks: [],
          pins: [],
          defaultPinMode: 'cause',
          layers: { nodes: true, flow: true, tags: true, notes: true },
        }),
      }),
    );

    const caption = blocksOf(entries, 'Mixed PDF', '2026-12-30').find((b) => b.type === 'image');
    expect(caption).toMatchObject({ caption: expect.stringMatching(/^D-100-PID-001  \|  PID-100\.pdf/) });
    const { bytes, pages } = await makeReport(entries, 'Mixed PDF', '2026-12-30', fonts, {
      [pidImageKey('doc-1', 1)]: { png: pngBytes, width: 1200, height: 800 },
    });
    expect(pages).toBe(2);
    const pdf = await PDFDocument.load(bytes);
    const p0 = pdf.getPage(0).getSize();
    const p1 = pdf.getPage(1).getSize();
    // Page 0: Portrait Letter (612 x 792)
    expect(Math.round(p0.width)).toBe(612);
    expect(Math.round(p0.height)).toBe(792);
    // Page 1: Landscape Letter (792 x 612) with embedded P&ID image
    expect(Math.round(p1.width)).toBe(792);
    expect(Math.round(p1.height)).toBe(612);
  });

  test('LOPA report blocks block Target met while a tag independence warning is open, keep math untouched, and restore Target met with justification audit trail', () => {
    const entries = study({ sections: [section('summary'), section('lopa')] });
    const sheet = entry('lopa', {
      text: 'Tank Overpressure',
      values: { 'lopa.event': 'Control valve fails open', 'lopa.frequency': '0.1', 'lopa.severity': 's1' },
    });
    const lay1 = entry('layer', {
      parent: sheet.id,
      text: 'Primary credit for PSV-101',
      values: { 'lopa.pfd': '0.01' },
    });
    const lay2 = entry('layer', {
      parent: sheet.id,
      text: 'Backup relief PSV-101',
      values: { 'lopa.pfd': '0.01' },
    });
    entries.set(sheet.id, sheet).set(lay1.id, lay1).set(lay2.id, lay2);
    entries.set(
      'setup:lopa',
      entry('setup', {
        id: 'setup:lopa',
        detail: JSON.stringify({
          events: [],
          layers: [],
          modifiers: [],
          checks: [],
          requireChecks: false,
          showModifiers: false,
          names: { modifiers: 'Modifiers', layers: 'Protection layers' },
          targets: { s1: 0.0001 },
          columns: [],
        }),
      }),
    );
    const openReport = texts(blocksOf(entries, 'Study', 'today'));
    expect(openReport).not.toContain('Target met.');
    expect(openReport).toContain('Check independence');
    expect(openReport).toContain('1 × 10⁻⁵ /yr');
    expect(openReport).toContain('0 of 1');
    expect(openReport).toContain('double-counted');
    expect(openReport).toContain('PSV-101');

    // Recording an independence justification resolves the warning, restores Target met, and preserves the audit trail
    entries.set(lay2.id, {
      ...lay2,
      values: { ...lay2.values, 'lopa.independentNote': 'Separate relief valve PSV-101B on independent nozzle' },
    });
    const justifiedReport = texts(blocksOf(entries, 'Study', 'today'));
    expect(justifiedReport).toContain('Target met.');
    expect(justifiedReport).toContain('1 × 10⁻⁵ /yr');
    expect(justifiedReport).toContain('1 of 1');
    expect(justifiedReport).toContain('Separate relief valve PSV-101B on independent nozzle');
  });

  test('recommendations register includes Owner, Due, and Status columns when filled and when blank, and fits portrait PDF', async () => {
    const entries = study({
      paper: 'letter',
      landscape: false,
      sections: [section('recommendations')],
    });
    const scenario = [...entries.values()].find((e) => e.kind === 'scenario')!;
    const recFilled = entry('recommendation', {
      text: 'Add low-flow trip on P-101 (FSL-101)',
      values: { owner: 'Ops Lead', dueDate: '2026-06-30', status: 'In Progress' },
    });
    const recBlank = entry('recommendation', {
      text: 'Verify dry-run protection on tanker pump',
      values: {},
    });
    entries
      .set(recFilled.id, recFilled)
      .set(recBlank.id, recBlank)
      .set('link-r1', entry('link', { id: 'link-r1', parent: scenario.id, item: recFilled.id }))
      .set('link-r2', entry('link', { id: 'link-r2', parent: scenario.id, item: recBlank.id }));

    const blocks = blocksOf(entries, 'Study', '2026-12-30');
    const table = blocks.find((b) => b.type === 'table');
    expect(table?.type).toBe('table');
    if (table?.type !== 'table') throw new Error('expected recommendations table');

    expect(table.head).toEqual(['No.', 'Recommendation', 'For scenarios', 'Highest risk', 'Owner', 'Due', 'Status']);
    expect(table.widths.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    expect(table.rows).toHaveLength(2);
    const cellText = (rowIdx: number, colIdx: number) =>
      table.rows[rowIdx]!.cells[colIdx]!.runs.map((r) => r.text).join(' ');
    expect(cellText(0, 4)).toBe('Ops Lead');
    expect(cellText(0, 5)).toBe('2026-06-30');
    expect(cellText(0, 6)).toBe('In Progress');
    expect(cellText(1, 4)).toBe('');
    expect(cellText(1, 5)).toBe('');
    expect(cellText(1, 6)).toBe('Open');

    // Also confirm it renders cleanly onto a portrait Letter PDF without error.
    const { bytes, pages } = await makeReport(entries, 'Study', '2026-12-30', fonts);
    expect(pages).toBe(1);
    const pdf = await PDFDocument.load(bytes);
    expect(Math.round(pdf.getPage(0).getSize().width)).toBe(612);
  });
});
