import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { makeDocx } from './export-docx';
import { toEntries, type Entry } from './model';
import { EMPTY, type ReportSetup, type Section, type SectionKind } from './report';
import { fromWord, type ReadXml } from './report-import';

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
  title: kind.charAt(0).toUpperCase() + kind.slice(1),
  text: '',
  on: true,
  newPage: false,
  ...more,
});

function parseXmlStrict(name: string, bytes: Uint8Array): Document {
  const xml = strFromU8(bytes);
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (level, msg) => {
      errors.push(`${name} [${level}]: ${msg}`);
    },
  }).parseFromString(xml, 'application/xml') as unknown as Document;
  expect(errors, `XML parse errors in ${name}:\n${xml.slice(0, 600)}`).toEqual([]);
  return doc;
}

const readXmlForImport: ReadXml = (xml) =>
  new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document;

function realisticStudy(
  numbers: 'probability' | 'factor' = 'probability',
  reportOverrides: Partial<ReportSetup> = {},
) {
  next = 0;
  const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });

  const matrix = {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: 'Minor harm', byCategory: { people: 'First aid' }, perYear: null },
      { id: 's4', code: '4', name: 'Major', description: 'Severe harm', byCategory: { people: 'Fatality' }, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
      { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
    ],
    risks: [
      { id: 'low', name: 'Low', color: '#dcfce7', action: 'Accept' },
      { id: 'high', name: 'High', color: '#dc2626', action: 'Immediate action' },
    ],
    categories: [{ id: 'people', name: 'People' }],
    stages: [
      { id: 'before', name: 'Before safeguards' },
      { id: 'after', name: 'After safeguards' },
    ],
    cells: [
      ['low', 'low'],
      ['low', 'high'],
    ],
    severityOnRows: false,
    locked: false,
  };

  const columns = [
    { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'risk:before', name: 'Before safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
    { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'risk:after', name: 'After safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
    { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
  ];

  const node = entry('node', {
    text: 'Reactor R-101 <Exothermic> & "Feed"',
    detail: 'Maintain temperature < 120 °C\x00\x0B\x0C',
  });
  const dev = entry('deviation', { parent: node.id, text: 'High temperature' });
  const guard = entry('safeguard', { text: 'TSHH-101 trip & quench 🔥' });
  const rec = entry('recommendation', { text: 'Audit TSHH-101 > quarterly "critical"\x07' });
  const cause = entry('scenario', {
    parent: dev.id,
    text: 'Cooling water pump fails\x01',
    detail: 'Thermal runaway & relief event',
    values: {
      'risk.before.l': 'l3',
      'risk.before.s.people': 's4',
      'risk.after.l': 'l1',
      'risk.after.s.people': 's4',
    },
  });

  const lopa = entry('lopa', {
    text: 'R-101 Runaway',
    detail: 'Vessel overpressure',
    values: {
      'lopa.from': cause.id,
      'lopa.event': 'Cooling water loss',
      'lopa.frequency': '0.1',
      'lopa.severity': 's4',
    },
  });
  const layer = entry('layer', {
    parent: lopa.id,
    text: 'TSHH-101 quench',
    values: { 'lopa.pfd': '0.01' },
  });

  const lopaSetup = {
    events: [],
    layers: [],
    modifiers: [],
    checks: [],
    requireChecks: false,
    showModifiers: false,
    numbers,
    names: { modifiers: 'Modifiers', layers: 'Protection layers' },
    targets: { s4: 0.0001 },
    columns: [],
  };

  const report: ReportSetup = {
    ...EMPTY,
    paper: 'a4',
    landscape: true,
    margins: { top: 20, bottom: 20, left: 15, right: 15 },
    accent: '#b91c1c',
    header: '{{client}} — HAZOP & LOPA',
    footer: 'Confidential',
    pageNumbers: true,
    sections: [
      section('cover', { title: 'Hazard Study Report', text: 'Prepared for {{client}}' }),
      section('contents', { title: 'Table of Contents' }),
      section('summary', { title: 'Executive Summary', newPage: true }),
      section('matrix', { title: 'Risk Ranking Matrix' }),
      section('hazop', { title: 'HAZOP Worksheets', newPage: true }),
      section('lopa', { title: 'LOPA Sheets', newPage: true }),
      section('recommendations', { title: 'Recommendations' }),
      section('safeguards', { title: 'Safeguards' }),
      section('signoff', { title: 'Sign-off' }),
    ],
    ...reportOverrides,
  };

  return toEntries([
    setting('setup:report', report),
    setting('setup:report-details', {
      title: 'Reactor Safety Review <A&B>',
      subtitle: 'Unit 200',
      client: 'Acme "Chem" Ltd',
      facilitator: 'Dr. Lee',
      team: 'Dr. Lee\nS. Patel',
    }),
    setting('setup:matrix', matrix),
    setting('setup:hazop', { columns, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
    setting('setup:lopa', lopaSetup),
    node,
    dev,
    guard,
    rec,
    cause,
    entry('link', { parent: cause.id, item: guard.id }),
    entry('link', { parent: cause.id, item: rec.id }),
    lopa,
    layer,
  ]);
}

describe('makeDocx (.docx)', () => {
  test('produces valid OOXML Word package with strict XML, relationships, tables, styling, and header/footer', () => {
    const bytes = makeDocx(realisticStudy('probability'), 'Fallback', '2026-12-29');
    const files = unzipSync(bytes);

    const required = [
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'word/_rels/document.xml.rels',
      'word/styles.xml',
      'word/document.xml',
      'word/header1.xml',
      'word/footer1.xml',
    ];
    for (const part of required) expect(files[part], `missing ${part}`).toBeDefined();

    const docs = new Map<string, Document>();
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) {
        docs.set(path, parseXmlStrict(path, data));
      }
    }

    // Verify document.xml.rels targets all exist inside word/.
    const docRels = docs.get('word/_rels/document.xml.rels')!;
    for (const rel of Array.from(docRels.getElementsByTagName('Relationship'))) {
      const target = rel.getAttribute('Target') ?? '';
      expect(files[`word/${target}`], `missing rel target word/${target}`).toBeDefined();
    }

    const docXml = strFromU8(files['word/document.xml']!);
    const stylesXml = strFromU8(files['word/styles.xml']!);
    const headerXml = strFromU8(files['word/header1.xml']!);
    const footerXml = strFromU8(files['word/footer1.xml']!);

    // Accent color, page geometry (A4 landscape = 16838 x 11906 twips), header/footer, repeating headers, cantSplit.
    expect(stylesXml).toContain('B91C1C');
    expect(docXml).toContain('w:w="16838" w:h="11906" w:orient="landscape"');
    expect(docXml).toContain('<w:tblHeader/>');
    expect(docXml).toContain('<w:cantSplit/>');
    expect(docXml).toContain('<w:titlePg/>');
    expect(docXml).toContain('DC2626'); // High risk fill
    expect(headerXml).toContain('Acme &quot;Chem&quot; Ltd — HAZOP &amp; LOPA');
    expect(footerXml).toContain('Confidential');
    expect(footerXml).toContain('PAGE');
    expect(footerXml).toContain('NUMPAGES');

    // Escaping, unicode/emoji survival, control char stripping.
    expect(docXml).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F]/);
    expect(docXml).toContain('Reactor Safety Review &lt;A&amp;B&gt;');
    expect(docXml).toContain('TSHH-101 trip &amp; quench 🔥');
    expect(docXml).toContain('1.1.1');
    expect(docXml).toContain('1.00E-02');
    expect(docXml).toContain('10× more risk reduction needed');

    // Round-trip through Hazwright's own Word template importer.
    const imported = fromWord(bytes, EMPTY, readXmlForImport);
    expect(imported.setup.paper).toBe('a4');
    expect(imported.setup.landscape).toBe(true);
    expect(imported.setup.accent).toBe('#b91c1c');
    expect(imported.setup.pageNumbers).toBe(true);
    expect(imported.setup.header).toContain('Acme "Chem" Ltd');
    expect(imported.setup.footer).toContain('Confidential');
    expect(imported.setup.sections.some((s) => s.kind === 'hazop')).toBe(true);
    expect(imported.setup.sections.some((s) => s.kind === 'lopa')).toBe(true);
  });

  test('supports portrait Letter layout and LOPA factor mode', () => {
    const bytes = makeDocx(
      realisticStudy('factor', {
        paper: 'letter',
        landscape: false,
        header: '',
        footer: '',
        pageNumbers: false,
      }),
      'Portrait Study',
      '2026-12-29',
    );
    const files = unzipSync(bytes);
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) parseXmlStrict(path, data);
    }
    expect(files['word/header1.xml']).toBeUndefined();
    expect(files['word/footer1.xml']).toBeUndefined();

    const docXml = strFromU8(files['word/document.xml']!);
    expect(docXml).toContain('w:w="12240" w:h="15840" w:orient="portrait"');
    expect(docXml).toContain('Risk reduction factor');
    expect(docXml).toContain('1 in 1,000 years');
  });
});
