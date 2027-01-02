import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { BOWTIES_ID, type BowtieData } from '../worksheets/bowtie';
import { CHECKLISTS_ID, type ChecklistsData } from '../checklists/checklists';
import { makeDocx } from './export-docx';
import { METHODOLOGIES_ID, standardMethodology, type MethodologiesData } from '../worksheets/methodologies';
import { toEntries, type Entry } from '../study/model';
import { EMPTY, type ReportSetup, type Section, type SectionKind } from '../study/report';
import { fromWord, toBase64, type ReadXml } from './report-import';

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
    expect(docXml).toContain('<w:t>0.01</w:t>');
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

  test('embeds PNG logo on cover page with exact aspect ratio, content type, rels, DrawingML, and fromWord round-trip', () => {
    // Minimal PNG header + IHDR chunk (400 x 100 px -> 4:1 aspect ratio) + IEND
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
      0x00, 0x00, 0x00, 0x0d, // IHDR length = 13
      0x49, 0x48, 0x44, 0x52, // "IHDR"
      0x00, 0x00, 0x01, 0x90, // width = 400
      0x00, 0x00, 0x00, 0x64, // height = 100
      0x08, 0x02, 0x00, 0x00, 0x00, // 8-bit RGB
      0x00, 0x00, 0x00, 0x00, // CRC placeholder
      0x00, 0x00, 0x00, 0x00, // IEND length = 0
      0x49, 0x45, 0x4e, 0x44, // "IEND"
      0xae, 0x42, 0x60, 0x82, // IEND CRC
    ]);

    const entries = realisticStudy('probability', { logo: 'pic:logo' });
    entries.set(
      'pic:logo',
      entry('setup', {
        id: 'pic:logo',
        detail: JSON.stringify({
          name: 'acme-logo.png',
          mime: 'image/png',
          data: toBase64(pngBytes),
        }),
      }),
    );

    const bytes = makeDocx(entries, 'Logo Study', '2026-12-29');
    const files = unzipSync(bytes);

    expect(files['word/media/logo.png']).toBeDefined();
    expect(Array.from(files['word/media/logo.png']!)).toEqual(Array.from(pngBytes));

    const docs = new Map<string, Document>();
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) {
        docs.set(path, parseXmlStrict(path, data));
      }
    }

    const contentTypesXml = strFromU8(files['[Content_Types].xml']!);
    expect(contentTypesXml).toContain('<Default Extension="png" ContentType="image/png"/>');

    const docRelsXml = strFromU8(files['word/_rels/document.xml.rels']!);
    expect(docRelsXml).toContain(
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"',
    );

    // Every relationship target in word/_rels/document.xml.rels must exist under word/.
    const docRels = docs.get('word/_rels/document.xml.rels')!;
    let logoRelId = '';
    for (const rel of Array.from(docRels.getElementsByTagName('Relationship'))) {
      const target = rel.getAttribute('Target') ?? '';
      expect(files[`word/${target}`], `missing rel target word/${target}`).toBeDefined();
      if (target === 'media/logo.png') logoRelId = rel.getAttribute('Id') ?? '';
    }
    expect(logoRelId).toMatch(/^rId\d+$/);

    const docXml = strFromU8(files['word/document.xml']!);
    expect(docXml).toContain('<w:drawing><wp:inline');
    expect(docXml).toContain(`<a:blip r:embed="${logoRelId}"/>`);
    // 400x100 capped at max width 2.2 in (2011680 EMU) -> height = 502920 EMU (exact 4:1 ratio).
    expect(docXml).toContain('<wp:extent cx="2011680" cy="502920"/>');

    // Round-trip through fromWord() should recover the embedded PNG logo cleanly.
    const imported = fromWord(bytes, EMPTY, readXmlForImport);
    expect(imported.setup.logo).toBeTruthy();
    const recoveredLogo = imported.pictures[imported.setup.logo];
    expect(recoveredLogo).toBeDefined();
    expect(recoveredLogo?.mime).toBe('image/png');
    expect(recoveredLogo?.data).toBe(toBase64(pngBytes));
  });

  test('embeds JPEG logo and preserves aspect ratio from SOF0 header', () => {
    // Minimal JPEG with SOI + SOF0 (width = 180, height = 180 -> 1:1 aspect ratio) + EOI
    const jpgBytes = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, // SOF0
      0x00, 0x0b, // length = 11
      0x08, // 8-bit precision
      0x00, 0xb4, // height = 180
      0x00, 0xb4, // width = 180
      0x01, 0x01, 0x11, 0x00, // 1 component
      0xff, 0xd9, // EOI
    ]);

    const entries = realisticStudy('probability', { logo: 'pic:jpg' });
    entries.set(
      'pic:jpg',
      entry('setup', {
        id: 'pic:jpg',
        detail: JSON.stringify({
          name: 'badge.jpg',
          mime: 'image/jpeg',
          data: toBase64(jpgBytes),
        }),
      }),
    );

    const bytes = makeDocx(entries, 'JPEG Study', '2026-12-29');
    const files = unzipSync(bytes);
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) parseXmlStrict(path, data);
    }

    expect(files['word/media/logo.jpg']).toBeDefined();
    expect(strFromU8(files['[Content_Types].xml']!)).toContain(
      '<Default Extension="jpg" ContentType="image/jpeg"/>',
    );
    // 180x180 capped at max height 0.9 in (822960 EMU) -> 822960 x 822960 EMU.
    expect(strFromU8(files['word/document.xml']!)).toContain('<wp:extent cx="822960" cy="822960"/>');
  });

  test('renders v2 PHA appendices (Checklists, Bowtie Analyses, FMEA & TRA Risk Assessments) and polished EHS sign-off', () => {
    const entries = realisticStudy('probability');

    const checklistsData: ChecklistsData = {
      checklists: [
        {
          id: 'chk-hf',
          title: 'Human Factors Review',
          standard: 'OSHA 1910.119(e)(3)(vi)',
          description: 'Control room ergonomics & alarm review.',
          sections: ['HMI & Controls', 'Procedures'],
          questions: [
            {
              id: 'q1',
              section: 'HMI & Controls',
              prompt: 'Are emergency stop buttons clearly labeled & guarded?',
              type: 'yes-no-na',
              answer: 'yes',
              status: 'compliant',
              evidence: 'Field walkdown photo #12',
              notes: 'Verified in Unit 200',
              priority: 'low',
            },
            {
              id: 'q2',
              section: 'Procedures',
              prompt: 'Are abnormal shutdown steps verified annually?',
              type: 'yes-no-na',
              answer: 'no',
              status: 'gap',
              evidence: 'SOP-204 last revised 2022',
              notes: 'Overdue for revalidation',
              priority: 'high',
              recommendationText: 'Update SOP-204 before turnaround',
            },
          ],
        },
      ],
    };

    const bowtieData: BowtieData = {
      diagrams: [
        {
          id: 'bt-1',
          name: 'R-101 Thermal Runaway Bowtie',
          hazard: { title: 'Exothermic Reaction in R-101', description: 'Polymerization at 120 °C' },
          topEvent: { title: 'Loss of Temperature Control', description: 'Reactor exceeds 150 °C' },
          threats: [
            {
              id: 't1',
              title: 'Cooling water pump trip',
              frequency: '0.1 /yr',
              barriers: [
                {
                  id: 'b1',
                  title: 'TSHH-101 Emergency Quench',
                  barrierType: 'sis',
                  effectiveness: 'effective',
                  pfd: '0.01',
                  owner: 'I&E Lead',
                  degradationFactors: [
                    {
                      id: 'df1',
                      factor: 'Quench valve fouled or bypassed',
                      controls: ['Quarterly proof test', 'Bypass permit & alarm'],
                    },
                  ],
                },
              ],
            },
          ],
          consequences: [
            {
              id: 'c1',
              title: 'Vessel rupture & toxic release',
              severity: '4 Major',
              riskColor: '#dc2626',
              barriers: [
                {
                  id: 'b2',
                  title: 'PSV-101 to Emergency Scrubber',
                  barrierType: 'passive',
                  effectiveness: 'degraded',
                  owner: 'Mechanical Integrity',
                  degradationFactors: [],
                },
              ],
            },
          ],
        },
      ],
    };

    const fmeaSchema = standardMethodology('fmea');
    const traSchema = standardMethodology('tra');
    const methodologiesData: MethodologiesData = {
      studyMode: 'hazop-lopa',
      assessments: [
        {
          id: 'asmt-fmea',
          title: 'Cooling System FMEA',
          schema: fmeaSchema,
          createdAt: '2026-12-29',
          updatedAt: '2026-12-29',
          groups: [
            {
              id: 'g-fmea-1',
              name: 'Cooling Loop P-201',
              description: 'Primary jacket cooling circuit',
              rows: [
                {
                  id: 'r-fmea-1',
                  cells: {
                    component: 'Pump P-201A',
                    'failure-mode': 'Seal leak / loss of flow',
                    effect: 'Loss of reactor jacket cooling',
                    severity: '8',
                    cause: 'Mechanical seal wear',
                    occurrence: '5',
                    controls: 'Vibration monitoring\nStandby pump P-201B auto-start',
                    detection: '6',
                    action: 'Install dual mechanical seal flush monitor',
                  },
                  riskValues: {},
                },
              ],
            },
          ],
        },
        {
          id: 'asmt-tra',
          title: 'Catalyst Charging TRA',
          schema: traSchema,
          createdAt: '2026-12-29',
          updatedAt: '2026-12-29',
          groups: [
            {
              id: 'g-tra-1',
              name: 'Drum Transfer',
              description: '',
              rows: [
                {
                  id: 'r-tra-1',
                  cells: {
                    step: 'Connect transfer lance',
                    hazard: 'Pyrophoric catalyst exposure',
                    consequence: 'Flash fire & thermal burn',
                    controls: 'Nitrogen purge\nFire-retardant PPE',
                    action: 'Verify O2 analyzer < 1% prior to opening',
                    owner: 'Ops Supervisor',
                  },
                  riskValues: {
                    'risk.before.l': 'l3',
                    'risk.before.s.people': 's4',
                    'risk.after.l': 'l1',
                    'risk.after.s.people': 's4',
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    entries.set(CHECKLISTS_ID, entry('setup', { id: CHECKLISTS_ID, detail: JSON.stringify(checklistsData) }));
    entries.set(BOWTIES_ID, entry('setup', { id: BOWTIES_ID, detail: JSON.stringify(bowtieData) }));
    entries.set(METHODOLOGIES_ID, entry('setup', { id: METHODOLOGIES_ID, detail: JSON.stringify(methodologiesData) }));

    const bytes = makeDocx(entries, 'Full v2 Study', '2026-12-29');
    const files = unzipSync(bytes);

    // Every XML and .rels file in the archive must parse with 0 XML errors.
    const docs = new Map<string, Document>();
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) {
        docs.set(path, parseXmlStrict(path, data));
      }
    }

    const docRels = docs.get('word/_rels/document.xml.rels')!;
    for (const rel of Array.from(docRels.getElementsByTagName('Relationship'))) {
      const target = rel.getAttribute('Target') ?? '';
      expect(files[`word/${target}`], `missing rel target word/${target}`).toBeDefined();
    }

    const docXml = strFromU8(files['word/document.xml']!);

    // Polished Corporate EHS Sign-Off table
    expect(docXml).toContain('Role / Discipline');
    expect(docXml).toContain('<w:trHeight w:val="640" w:hRule="atLeast"/>');

    // Compliance Checklists Appendix
    expect(docXml).toContain('Compliance Checklists');
    expect(docXml).toContain('Human Factors Review (OSHA 1910.119(e)(3)(vi))');
    expect(docXml).toContain('Evidence / Notes');
    expect(docXml).toContain('FEE2E2'); // Gap shading
    expect(docXml).toContain('DCFCE7'); // Compliant shading
    expect(docXml).toContain('Update SOP-204 before turnaround');

    // Bowtie Analyses Appendix
    expect(docXml).toContain('Bowtie Analyses');
    expect(docXml).toContain('R-101 Thermal Runaway Bowtie');
    expect(docXml).toContain('Exothermic Reaction in R-101');
    expect(docXml).toContain('Loss of Temperature Control');
    expect(docXml).toContain('TSHH-101 Emergency Quench');
    expect(docXml).toContain('Quench valve fouled or bypassed');
    expect(docXml).toContain('Controls: Quarterly proof test; Bypass permit &amp; alarm');
    expect(docXml).toContain('PSV-101 to Emergency Scrubber');
    expect(docXml).toContain('Degraded');

    // Risk Assessments Appendix (FMEA with RPN + TRA with matrix ratings)
    expect(docXml).toContain('Risk Assessments');
    expect(docXml).toContain('Cooling System FMEA (FMEA)');
    expect(docXml).toContain('Pump P-201A');
    expect(docXml).toContain('>240<'); // Auto-computed RPN = 8 * 5 * 6
    expect(docXml).toContain('Catalyst Charging TRA (TRA / JSA)');
    expect(docXml).toContain('Pyrophoric catalyst exposure');
    expect(docXml).toContain('4C High');
    expect(docXml).toContain('4A Low');

    // Ensure each appendix appears once (not duplicated between blocksOf and makeDocx)
    expect(docXml.match(/R-101 Thermal Runaway Bowtie/g)).toHaveLength(2); // 1 in TOC + 1 in body
    expect(docXml.match(/Human Factors Review \(OSHA 1910\.119\(e\)\(3\)\(vi\)\)/g)).toHaveLength(2); // 1 in TOC + 1 in body
    expect(docXml.match(/Cooling System FMEA \(FMEA\)/g)).toHaveLength(2); // 1 in TOC + 1 in body

    // Round-trip compatibility with fromWord()
    const imported = fromWord(bytes, EMPTY, readXmlForImport);
    expect(imported.setup.sections.some((s) => s.kind === 'hazop')).toBe(true);
    expect(imported.setup.sections.some((s) => s.kind === 'signoff')).toBe(true);
  });

  test('emits Word vMerge restart/continue across multi-consequence sub-rows, numbers a/b only when >1, and prints cause + consequence counts', () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const matrix = {
      severities: [{ id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
      likelihoods: [{ id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 }],
      risks: [{ id: 'high', name: 'High', color: '#dc2626', action: 'Act' }],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before safeguards' }],
      cells: [['high']],
      severityOnRows: false,
      locked: false,
    };
    const columns = [
      { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'tag', name: 'Tag', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'risk:before', name: 'Before safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    ];
    const node = entry('node', { text: 'Feed Drum V-101', position: 0 });
    const dev = entry('deviation', { parent: node.id, text: 'High level', position: 0 });
    const c1 = entry('cause', { parent: dev.id, text: 'Level transmitter reads low', position: 0, values: { 'col.tag': 'LT-101' } });
    const s1a = entry('scenario', { parent: c1.id, detail: 'Drum overfills', position: 0, values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3' } });
    const s1b = entry('scenario', { parent: c1.id, detail: 'Relief valve lifts to flare', position: 1 });
    const c2 = entry('cause', { parent: dev.id, text: 'Outlet valve fails closed', position: 1, values: { 'col.tag': 'LV-102' } });
    const s2 = entry('scenario', { parent: c2.id, detail: 'Pipe overpressure', position: 0 });
    const entries = toEntries([
      setting('setup:matrix', matrix),
      setting('setup:hazop', { columns, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
      setting('setup:report', {
        ...EMPTY,
        sections: [
          { id: 'summary', kind: 'summary', title: 'Summary', text: '', on: true, newPage: false },
          { id: 'hazop', kind: 'hazop', title: 'HAZOP', text: '', on: true, newPage: false },
        ],
      }),
      node, dev, c1, s1a, s1b, c2, s2,
    ]);

    const bytes = makeDocx(entries, 'Word Subrows Study', '2026-12-29');
    const files = unzipSync(bytes);
    const docXml = strFromU8(files['word/document.xml']!);
    // Well-formed XML check
    parseXmlStrict('word/document.xml', files['word/document.xml']!);

    // Summary count label
    expect(docXml).toContain('2 causes, 3 consequences');

    // Cause 1 spans 2 sub-rows across 3 merged columns (No., Cause, Tag):
    // 3 restart cells on sub-row 0, 3 continue cells on sub-row 1.
    expect(docXml.match(/<w:vMerge w:val="restart"\/>/g)).toHaveLength(3);
    expect(docXml.match(/<w:vMerge\/>/g)).toHaveLength(3);

    // Cause wording appears ONCE (not repeated on continuation cell)
    expect(docXml.match(/Level transmitter reads low/g)).toHaveLength(1);
    expect(docXml.match(/LT-101/g)).toHaveLength(1);

    // Multi-consequence cause gets a./b., single-consequence cause does NOT
    expect(docXml).toContain('a. Drum overfills');
    expect(docXml).toContain('b. Relief valve lifts to flare');
    expect(docXml).toContain('Pipe overpressure');
    expect(docXml).not.toContain('a. Pipe overpressure');
  });

  test('supports mixed Portrait/Landscape sections, custom tables, and embedded highlighted P&ID PNG (Gate 3 A19/A20)', () => {
    // Valid 1x1 PNG bytes
    const pngBytes = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0),
    );
    const entries = realisticStudy('probability', {
      paper: 'letter',
      landscape: true,
      sections: [
        section('text', { id: 'intro-p', title: 'Portrait Narrative', text: 'Centered note', orientation: 'portrait', align: 'center' }),
        section('table', { id: 'tbl-1', title: 'Design Parameters', text: 'Parameter | Value\n---|---\nMAWP | 150 psig', orientation: 'portrait', newPage: false }),
        section('pid', { id: 'pid-1', title: 'Highlighted P&IDs', text: 'Marked-up unit P&ID.', orientation: 'landscape', newPage: true, pidDocId: 'doc-1', pidPage: 1 }),
      ],
    });
    const node = [...entries.values()].find((e) => e.kind === 'node')!;
    entries.set(
      'setup:pid',
      entry('setup', {
        id: 'setup:pid',
        detail: JSON.stringify({
          version: 1,
          documents: [{ id: 'doc-1', name: 'PID-100.pdf', pageCount: 1 }],
          markups: [{ id: 'm1', docId: 'doc-1', page: 1, kind: 'node-highlight', nodeId: node.id, color: '#2563eb', points: [{ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.2 }], layer: 'nodes', visible: true }],
          bookmarks: [],
          quickLinks: [],
          pins: [],
          defaultPinMode: 'cause',
          layers: { nodes: true, flow: true, tags: true, notes: true },
        }),
      }),
    );

    const bytes = makeDocx(entries, 'Mixed Study', '2026-12-30', {
      'pid:doc-1:1': { png: pngBytes, width: 1200, height: 800 },
    });
    const files = unzipSync(bytes);
    for (const [name, content] of Object.entries(files)) {
      if (name.endsWith('.xml') || name.endsWith('.rels')) parseXmlStrict(name, content);
    }

    const docXml = strFromU8(files['word/document.xml']!);
    const relsXml = strFromU8(files['word/_rels/document.xml.rels']!);
    const ctXml = strFromU8(files['[Content_Types].xml']!);

    expect(docXml).toContain('w:orient="portrait"');
    expect(docXml).toContain('w:orient="landscape"');
    expect(docXml).toContain('<w:jc w:val="center"/>');
    expect(docXml).toContain('Design Parameters');
    expect(docXml).toContain('150 psig');
    expect(docXml).toContain('PID-100.pdf');
    expect(docXml).toContain('<wp:inline');
    expect(relsXml).toContain('Target="media/pid_1.png"');
    expect(ctXml).toContain('Extension="png"');
    expect(files['word/media/pid_1.png']).toBeDefined();
  });
});
