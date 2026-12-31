import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { makeWorkbook, sanitizeSheetName } from './export-xlsx';
import { toEntries, type Entry } from '../study/model';
import { EMPTY, type ReportSetup } from '../study/report';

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

function realisticStudy(numbers: 'probability' | 'factor' = 'probability', reportOverrides: Partial<ReportSetup> = {}) {
  next = 0;
  const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });

  const matrix = {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: 'First aid', byCategory: { people: 'Minor injury' }, perYear: null },
      { id: 's4', code: '4', name: 'Major', description: 'Severe harm', byCategory: { people: 'Fatality', env: 'Major spill' }, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
      { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
    ],
    risks: [
      { id: 'low', name: 'Low', color: '#dcfce7', action: 'Accept' },
      { id: 'med', name: 'Medium', color: '#fef08a', action: 'Manage' },
      { id: 'high', name: 'High', color: '#dc2626', action: 'Immediate action' },
    ],
    categories: [
      { id: 'people', name: 'People' },
      { id: 'env', name: 'Environment' },
    ],
    stages: [
      { id: 'before', name: 'Before safeguards' },
      { id: 'after', name: 'After safeguards' },
    ],
    cells: [
      ['low', 'med'],
      ['med', 'high'],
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
    {
      id: 'owner',
      name: 'Discipline',
      type: 'list',
      choices: [{ id: 'proc', name: 'Process' }, { id: 'inst', name: 'Instrumentation' }],
      width: 'narrow',
      hidden: false,
      builtin: false,
    },
    { id: 'secret', name: 'Hidden Note', type: 'text', choices: [], width: 'narrow', hidden: true, builtin: false },
  ];

  const nodeFields = [
    { id: 'pid', name: 'P&ID', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
    { id: 'internal', name: 'Internal', type: 'text', choices: [], width: 'narrow', hidden: true, builtin: false },
  ];

  const node1 = entry('node', {
    text: 'Separator V-101 <HP> & "Feed"',
    detail: 'Separate gas/oil phase\x00\x07\x0B\x0C\x1F',
    values: { 'col.pid': 'P&ID-101-A', 'col.internal': 'DO-NOT-SHOW' },
  });
  const node2 = entry('node', {
    text: 'Pump P-202 🚀',
    detail: 'Boost feed pressure',
    values: { 'col.pid': 'P&ID-202-B' },
  });

  const dev1 = entry('deviation', { parent: node1.id, text: 'High level' });
  const devEmpty = entry('deviation', { parent: node1.id, text: 'Low level' });
  const dev2 = entry('deviation', { parent: node2.id, text: 'No flow' });

  const guard1 = entry('safeguard', { text: 'LSHH-103 independent trip <SIL2> & alarm' });
  const guard2 = entry('safeguard', { text: 'PSV-101 relief valve' });
  const rec1 = entry('recommendation', {
    text: 'Verify LSHH-103 proof test interval & setpoint > 85% "critical"\x01\x02',
    detail: 'Check against IEC 61511',
    values: { owner: 'M. Rivera', due: '2027-03-01' },
  });
  const rec2 = entry('recommendation', {
    text: 'Install low-flow trip on P-202',
  });

  const cause1 = entry('scenario', {
    parent: dev1.id,
    text: 'LV-101 fails closed\x08 while inflow > outflow',
    detail: 'Overfill & liquid carryover to flare',
    values: {
      'risk.before.l': 'l3',
      'risk.before.s.people': 's4',
      'risk.before.s.env': 's1',
      'risk.after.l': 'l1',
      'risk.after.s.people': 's4',
      'col.owner': 'inst',
      'col.secret': 'NEVER-EXPORT',
    },
  });
  const cause2 = entry('scenario', {
    parent: dev1.id,
    text: 'Level transmitter LT-101 drifts low',
    detail: 'Delayed operator response',
    values: {
      'risk.before.l': 'l3',
      'risk.before.s.people': 's1',
      'col.owner': 'proc',
    },
  });
  const cause3 = entry('scenario', {
    parent: dev2.id,
    text: 'Suction valve locked shut',
    detail: 'Pump dead-heading & seal failure 🔥',
    values: {
      'risk.before.l': 'l1',
      'risk.before.s.people': 's4',
    },
  });

  const lopa1 = entry('lopa', {
    text: 'V-101 Overfill Scenario',
    detail: 'Liquid carryover causing flare knockout overpressure',
    values: {
      'lopa.from': cause1.id,
      'lopa.event': 'LV-101 fails closed',
      'lopa.frequency': '0.1',
      'lopa.severity': 's4',
      'col.sif': 'SIF-101',
    },
  });
  const mod1 = entry('modifier', {
    parent: lopa1.id,
    text: 'Personnel present',
    values: { 'lopa.chance': '0.5' },
  });
  const layer1 = entry('layer', {
    parent: lopa1.id,
    text: 'LSHH-103 trip',
    values: { 'lopa.pfd': '0.01', 'lopa.check.ind': '1' },
  });
  const layerUncounted = entry('layer', {
    parent: lopa1.id,
    text: 'Operator alarm (unverified)',
    values: { 'lopa.pfd': '0.1' },
  });

  const lopa2 = entry('lopa', {
    text: 'P-202 Dead-head',
    detail: 'Seal rupture and spray fire',
    values: {
      'lopa.from': cause3.id,
      'lopa.event': 'Suction valve shut',
      'lopa.frequency': '0.01',
      'lopa.severity': 's1',
    },
  });
  const layer2 = entry('layer', {
    parent: lopa2.id,
    text: 'PSV / bypass line',
    values: { 'lopa.pfd': '0.01', 'lopa.check.ind': '1' },
  });

  const lopaSetup = {
    events: [],
    layers: [],
    modifiers: [],
    checks: [{ id: 'ind', name: 'Independent' }],
    requireChecks: true,
    showModifiers: true,
    numbers,
    names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
    targets: { s1: 0.001, s4: 0.00001 },
    columns: [{ id: 'sif', name: 'SIF Tag', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false }],
  };

  return toEntries([
    setting('setup:report', { ...EMPTY, accent: '#0f6cbd', ...reportOverrides }),
    setting('setup:report-details', {
      title: 'Amine Unit & Gas Plant <Rev B>',
      subtitle: 'Process Hazard Analysis',
      client: 'Acme "Energy" Corp',
      site: 'Unit 400',
      project: 'PRJ-2026-09',
      revision: 'B',
      date: '2026-12-29',
      facilitator: 'A. Patel',
      scribe: 'J. Kim',
      team: 'A. Patel\nJ. Kim\nM. Rivera',
    }),
    setting('setup:matrix', matrix),
    setting('setup:hazop', { columns, nodeFields, nodeTypes: [], guidewords: [], parameters: [] }),
    setting('setup:lopa', lopaSetup),
    node1,
    node2,
    dev1,
    devEmpty,
    dev2,
    guard1,
    guard2,
    rec1,
    rec2,
    cause1,
    cause2,
    cause3,
    entry('link', { parent: cause1.id, item: guard1.id }),
    entry('link', { parent: cause2.id, item: guard1.id }),
    entry('link', { parent: cause1.id, item: guard2.id }),
    entry('link', { parent: cause1.id, item: rec1.id }),
    entry('link', { parent: cause2.id, item: rec1.id }),
    entry('link', { parent: cause3.id, item: rec2.id }),
    lopa1,
    mod1,
    layer1,
    layerUncounted,
    lopa2,
    layer2,
  ]);
}

function readSharedStrings(doc: Document): string[] {
  const sis = Array.from(doc.getElementsByTagName('si'));
  return sis.map((si) =>
    Array.from(si.getElementsByTagName('t'))
      .map((t) => t.textContent ?? '')
      .join(''),
  );
}

function readSheetRows(doc: Document, shared: string[]): string[][] {
  const rowEls = Array.from(doc.getElementsByTagName('row'));
  return rowEls.map((rowEl) => {
    const out: string[] = [];
    for (const c of Array.from(rowEl.getElementsByTagName('c'))) {
      const ref = c.getAttribute('r') ?? '';
      const colMatch = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
      let colIdx = 0;
      for (const ch of colMatch) colIdx = colIdx * 26 + (ch.charCodeAt(0) - 64);
      colIdx -= 1;
      const v = c.getElementsByTagName('v')[0]?.textContent ?? '';
      const t = c.getAttribute('t');
      out[colIdx] = t === 's' ? (shared[Number(v)] ?? '') : v;
    }
    return out;
  });
}

describe('sanitizeSheetName', () => {
  test('strips forbidden characters, trims to 31 chars, and deduplicates', () => {
    const used = new Set<string>();
    expect(sanitizeSheetName("My/Sheet: [One]*?\\ 'test'", used)).toBe("My Sheet One 'test");
    const long1 = sanitizeSheetName('A'.repeat(40), used);
    const long2 = sanitizeSheetName('A'.repeat(40), used);
    expect(long1.length).toBeLessThanOrEqual(31);
    expect(long2.length).toBeLessThanOrEqual(31);
    expect(long1.toLowerCase()).not.toBe(long2.toLowerCase());
    expect(sanitizeSheetName('///???', used)).toBe('Sheet');
  });
});

describe('makeWorkbook (.xlsx)', () => {
  test('produces valid OOXML with all 5 worksheets and well-formed XML', () => {
    const bytes = makeWorkbook(realisticStudy('probability'), 'Fallback Title', '2026-12-29');
    const files = unzipSync(bytes);

    const required = [
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/sharedStrings.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
      'xl/worksheets/sheet3.xml',
      'xl/worksheets/sheet4.xml',
      'xl/worksheets/sheet5.xml',
    ];
    for (const part of required) expect(files[part], `missing ${part}`).toBeDefined();

    // Every XML and .rels file must parse strictly with zero warnings/errors.
    const docs = new Map<string, Document>();
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) {
        docs.set(path, parseXmlStrict(path, data));
      }
    }

    // Verify workbook sheet names and relationships match targets.
    const wb = docs.get('xl/workbook.xml')!;
    const sheetEls = Array.from(wb.getElementsByTagName('sheet'));
    expect(sheetEls.map((s) => s.getAttribute('name'))).toEqual([
      'Summary',
      'Action Register',
      'HAZOP',
      'LOPA',
      'Safeguards',
    ]);
    const wbRels = docs.get('xl/_rels/workbook.xml.rels')!;
    const relTargets = new Map(
      Array.from(wbRels.getElementsByTagName('Relationship')).map((r) => [
        r.getAttribute('Id'),
        r.getAttribute('Target'),
      ]),
    );
    for (const s of sheetEls) {
      const rId = s.getAttribute('r:id');
      const target = relTargets.get(rId);
      expect(target).toBeDefined();
      expect(files[`xl/${target}`]).toBeDefined();
    }

    // Verify styles.xml has required none + gray125 fills and custom risk fill color (#dc2626 -> FFDC2626).
    const stylesXml = strFromU8(files['xl/styles.xml']!);
    expect(stylesXml).toContain('patternType="none"');
    expect(stylesXml).toContain('patternType="gray125"');
    expect(stylesXml).toContain('FFDC2626');
    expect(stylesXml).toContain('FF0F6CBD');

    const shared = readSharedStrings(docs.get('xl/sharedStrings.xml')!);

    // Summary sheet
    const summaryRows = readSheetRows(docs.get('xl/worksheets/sheet1.xml')!, shared);
    const summaryFlat = summaryRows.flat().join(' | ');
    expect(summaryFlat).toContain('Amine Unit & Gas Plant <Rev B>');
    expect(summaryFlat).toContain('Acme "Energy" Corp');
    expect(summaryFlat).toContain('Nodes');
    expect(summaryFlat).toContain('LOPA sheets meeting target');
    expect(summaryFlat).toContain('3 causes, 3 consequences');
    expect(summaryFlat).toContain('Consequences by risk rank');
    expect(summaryFlat).toContain('High');

    // Action Register sheet: frozen header, autoFilter, R1/R2, node fields, extra columns, LOPA gap status.
    const actionDoc = docs.get('xl/worksheets/sheet2.xml')!;
    expect(actionDoc.getElementsByTagName('pane')[0]?.getAttribute('state')).toBe('frozen');
    expect(actionDoc.getElementsByTagName('autoFilter').length).toBe(1);
    const actionRows = readSheetRows(actionDoc, shared);
    expect(actionRows[0]).toEqual([
      'Ref',
      'Recommendation',
      'Linked Cause Refs',
      'Cause Count',
      'Nodes',
      'P&ID',
      'Worst Before safeguards',
      'Worst After safeguards',
      'LOPA Gap Status',
      'Notes',
      'due',
      'owner',
    ]);
    expect(actionRows[1]![0]).toBe('R1');
    expect(actionRows[1]![1]).toBe('Verify LSHH-103 proof test interval & setpoint > 85% "critical"');
    expect(actionRows[1]![2]).toBe('1.1.1, 1.1.2');
    expect(actionRows[1]![3]).toBe('2');
    expect(actionRows[1]![5]).toBe('P&ID-101-A');
    expect(actionRows[1]![6]).toBe('High');
    expect(actionRows[1]![7]).toBe('Medium');
    expect(actionRows[1]![8]).toContain('Short by 50×');
    expect(actionRows[1]![9]).toBe('Check against IEC 61511');
    expect(actionRows[1]![10]).toBe('2027-03-01');
    expect(actionRows[1]![11]).toBe('M. Rivera');
    expect(actionRows[2]![0]).toBe('R2');
    expect(actionRows[2]![8]).toContain('Meets target');

    // HAZOP sheet: frozen header, autoFilter, visible columns only, special chars & emoji preserved, controls stripped.
    const hazopDoc = docs.get('xl/worksheets/sheet3.xml')!;
    expect(hazopDoc.getElementsByTagName('pane')[0]?.getAttribute('state')).toBe('frozen');
    expect(hazopDoc.getElementsByTagName('autoFilter').length).toBe(1);
    const hazopRows = readSheetRows(hazopDoc, shared);
    expect(hazopRows[0]).toEqual([
      'Node',
      'Design intent',
      'P&ID',
      'Deviation',
      'No.',
      'Cause',
      'Consequence',
      'Before safeguards',
      'Safeguards',
      'After safeguards',
      'Recommendations',
      'Discipline',
    ]);
    const hazopText = hazopRows.flat().join('\n');
    expect(hazopText).toContain('Separator V-101 <HP> & "Feed"');
    expect(hazopText).toContain('Separate gas/oil phase');
    expect(hazopText).toContain('Boost feed pressure');
    expect(hazopText).toContain('Pump P-202 🚀');
    expect(hazopText).toContain('LV-101 fails closed while inflow > outflow');
    expect(hazopText).toContain('Pump dead-heading & seal failure 🔥');
    expect(hazopText).not.toContain('DO-NOT-SHOW');
    expect(hazopText).not.toContain('NEVER-EXPORT');
    expect(hazopText).toContain('People: 4C High');
    expect(hazopText).toContain('Environment: 1C Medium');
    expect(hazopText).toContain('Instrumentation');
    expect(hazopText).toContain('(no causes recorded)');
    // Control chars must not appear anywhere in sharedStrings XML.
    expect(strFromU8(files['xl/sharedStrings.xml']!)).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F]/);

    // LOPA sheet (probability mode)
    const lopaDoc = docs.get('xl/worksheets/sheet4.xml')!;
    expect(lopaDoc.getElementsByTagName('autoFilter').length).toBe(1);
    const lopaRows = readSheetRows(lopaDoc, shared);
    expect(lopaRows[0]).toContain('Frequency (/yr)');
    expect(lopaRows[0]).toContain('Target (/yr)');
    expect(lopaRows[0]).toContain('Mitigated Frequency (/yr)');
    expect(lopaRows[0]).toContain('SIF Tag');
    expect(lopaRows).toHaveLength(3);
    expect(lopaRows[1]![1]).toBe('V-101 Overfill Scenario');
    expect(lopaRows[1]![2]).toBe('1.1.1');
    expect(lopaRows[1]![6]).toBe('0.1');
    expect(lopaRows[1]![7]).toBe('0.00001');
    expect(lopaRows[1]![8]).toContain('LSHH-103 trip (PFD 1.00E-02)');
    expect(lopaRows[1]![8]).not.toContain('Operator alarm'); // uncounted because check not ticked
    expect(lopaRows[1]![9]).toContain('Personnel present (5.00E-01)');
    expect(lopaRows[1]![10]).toBe('0.0005');
    expect(lopaRows[1]![11]).toBe('Short by 50×');
    expect(lopaRows[1]![12]).toBe('SIL 1');
    expect(lopaRows[1]![14]).toBe('SIF-101');
    expect(lopaRows[2]![11]).toBe('Target met');
    expect(lopaRows[2]![12]).toBe('');

    // Safeguards sheet
    const guardDoc = docs.get('xl/worksheets/sheet5.xml')!;
    const guardRows = readSheetRows(guardDoc, shared);
    expect(guardRows[0]).toEqual(['Ref', 'Safeguard', 'Cause Count', 'Linked Cause Refs', 'Nodes']);
    expect(guardRows[1]).toEqual([
      'S1',
      'LSHH-103 independent trip <SIL2> & alarm',
      '2',
      '1.1.1, 1.1.2',
      'Separator V-101 <HP> & "Feed"',
    ]);
    expect(guardRows[2]![0]).toBe('S2');
  });

  test('respects LOPA numbers: factor mode', () => {
    const bytes = makeWorkbook(realisticStudy('factor'), 'Factor Study', '2026-12-29');
    const files = unzipSync(bytes);
    const shared = readSharedStrings(parseXmlStrict('xl/sharedStrings.xml', files['xl/sharedStrings.xml']!));
    const lopaRows = readSheetRows(parseXmlStrict('xl/worksheets/sheet4.xml', files['xl/worksheets/sheet4.xml']!), shared);

    expect(lopaRows[0]).toContain('Frequency (1 in N yr)');
    expect(lopaRows[0]).toContain('Target (1 in N yr)');
    expect(lopaRows[0]).toContain('Mitigated Frequency (1 in N yr)');
    expect(lopaRows[1]![6]).toBe('1 in 10 years');
    expect(lopaRows[1]![7]).toBe('1 in 100,000 years');
    expect(lopaRows[1]![8]).toContain('RRF 100×');
    expect(lopaRows[1]![9]).toContain('RRF 2×');
    expect(lopaRows[1]![10]).toBe('1 in 2,000 years');
    expect(lopaRows[1]![11]).toBe('Short by 50×');
    expect(lopaRows[1]![12]).toBe('SIL 1');
  });

  test('handles empty study and left-out columns/empty deviations cleanly', () => {
    const minimal = toEntries([
      entry('setup', {
        id: 'setup:report',
        detail: JSON.stringify({ ...EMPTY, emptyDeviations: false, leftOutColumns: ['consequence'] }),
      }),
    ]);
    const bytes = makeWorkbook(minimal, 'Empty <Study>', '2026-12-29');
    const files = unzipSync(bytes);
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) parseXmlStrict(path, data);
    }
    const shared = readSharedStrings(parseXmlStrict('xl/sharedStrings.xml', files['xl/sharedStrings.xml']!));
    const actionRows = readSheetRows(
      parseXmlStrict('xl/worksheets/sheet2.xml', files['xl/worksheets/sheet2.xml']!),
      shared,
    );
    expect(actionRows).toHaveLength(1); // header only, still valid filter-ready sheet
  });

  test('includes Checklists, Bowties, and What-If / DHA Methodologies worksheets when present (B3)', async () => {
    const { BOWTIES_ID } = await import('../worksheets/bowtie');
    const { CHECKLISTS_ID } = await import('../checklists/checklists');
    const { METHODOLOGIES_ID, standardMethodology } = await import('../worksheets/methodologies');

    const entries = realisticStudy('probability');
    entries.set(CHECKLISTS_ID, entry('setup', {
      id: CHECKLISTS_ID,
      detail: JSON.stringify({
        checklists: [{
          id: 'chk-1',
          title: 'Facility Siting Checklist',
          standard: 'API RP 752',
          description: 'Control room review',
          sections: ['Buildings'],
          questions: [{
            id: 'q1', section: 'Buildings', prompt: 'Are blast walls inspected?',
            type: 'yes-no-na', answer: 'no', status: 'gap', evidence: 'Audit 2026', notes: 'Needs follow-up', priority: 'high', recommendationText: 'Schedule structural inspection',
          }],
        }],
      }),
    }));
    entries.set(BOWTIES_ID, entry('setup', {
      id: BOWTIES_ID,
      detail: JSON.stringify({
        diagrams: [{
          id: 'bt-1',
          name: 'Amine Absorber Overpressure Bowtie',
          hazard: { title: 'High-Pressure Sour Gas', description: '600 psig H2S' },
          topEvent: { title: 'Loss of Containment', description: 'Flange leak' },
          threats: [{
            id: 't1', title: 'Blocked overhead valve', frequency: '0.1 /yr',
            barriers: [{ id: 'b1', title: 'PSV-401 to Flare', barrierType: 'passive', effectiveness: 'effective', owner: 'MI Lead', degradationFactors: [] }],
          }],
          consequences: [{
            id: 'c1', title: 'Toxic H2S cloud', severity: '4 Major', riskColor: '#dc2626',
            barriers: [{ id: 'b2', title: 'H2S area detectors', barrierType: 'active', effectiveness: 'degraded', owner: 'I&E', degradationFactors: [] }],
          }],
        }],
      }),
    }));
    entries.set(METHODOLOGIES_ID, entry('setup', {
      id: METHODOLOGIES_ID,
      detail: JSON.stringify({
        studyMode: 'dha',
        assessments: [{
          id: 'asmt-dha',
          title: 'Grain Silo DHA',
          schema: standardMethodology('dha'),
          createdAt: '2026-12-29',
          updatedAt: '2026-12-29',
          groups: [{
            id: 'g1',
            name: 'Bucket Elevator',
            description: 'Main leg',
            rows: [{
              id: 'r1',
              cells: {
                'process-unit': 'Elevator Leg EL-1',
                'dust-properties': 'Corn starch dust (Kst 200)',
                scenario: 'Dust deflagration inside casing',
                safeguards: 'Bearing temperature sensors & explosion vents',
                'housekeeping-ignition': 'Periodic bearing lubrication & thermal inspection',
                recommendations: 'Verify NFPA 652 housekeeping log',
              },
              riskValues: {},
            }],
          }],
        }],
      }),
    }));

    const bytes = makeWorkbook(entries, 'Full Study', '2026-12-29');
    const files = unzipSync(bytes);
    const docs = new Map<string, Document>();
    for (const [path, data] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) docs.set(path, parseXmlStrict(path, data));
    }

    const wb = docs.get('xl/workbook.xml')!;
    const sheetNames = Array.from(wb.getElementsByTagName('sheet')).map((s) => s.getAttribute('name'));
    expect(sheetNames).toEqual([
      'Summary',
      'Action Register',
      'HAZOP',
      'LOPA',
      'Safeguards',
      'Checklists',
      'Bowties',
      'Grain Silo DHA',
    ]);

    const shared = readSharedStrings(docs.get('xl/sharedStrings.xml')!);
    const clText = readSheetRows(docs.get('xl/worksheets/sheet6.xml')!, shared).flat().join(' | ');
    expect(clText).toContain('Facility Siting Checklist');
    expect(clText).toContain('Schedule structural inspection');

    const btText = readSheetRows(docs.get('xl/worksheets/sheet7.xml')!, shared).flat().join(' | ');
    expect(btText).toContain('Amine Absorber Overpressure Bowtie');
    expect(btText).toContain('PSV-401 to Flare');
    expect(btText).toContain('H2S area detectors');

    const dhaText = readSheetRows(docs.get('xl/worksheets/sheet8.xml')!, shared).flat().join(' | ');
    expect(dhaText).toContain('Grain Silo DHA');
    expect(dhaText).toContain('Bucket Elevator');
    expect(dhaText).toContain('Verify NFPA 652 housekeeping log');
  });

  test('merges No., Cause, and cause-side columns across sub-rows, numbers 1.1.1 + a/b/c only when >1, omits blank causes, and keeps Hazwright marker', () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const matrix = {
      severities: [
        { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
        { id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null },
      ],
      likelihoods: [
        { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
        { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
      ],
      risks: [
        { id: 'low', name: 'Low', color: '#dcfce7', action: 'Accept' },
        { id: 'high', name: 'High', color: '#dc2626', action: 'Act' },
      ],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before safeguards' }],
      cells: [['low', 'low'], ['low', 'high']],
      severityOnRows: false,
      locked: false,
    };
    const columns = [
      { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'tag', name: 'Equipment Tag', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'risk:before', name: 'Before safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'notes', name: 'Notes', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false },
    ];
    const node = entry('node', { text: 'Feed Drum V-101', position: 0 });
    const dev1 = entry('deviation', { parent: node.id, text: 'High level', position: 0 });
    const devEmpty = entry('deviation', { parent: node.id, text: 'Low level', position: 1 });
    // Cause 1: 3 consequences + cause-side Equipment Tag
    const c1 = entry('cause', { parent: dev1.id, text: 'Level transmitter reads low', position: 0, values: { 'col.tag': 'LT-101' } });
    const s1a = entry('scenario', { parent: c1.id, detail: 'Drum overfills', position: 0, values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3', 'col.notes': 'High risk' } });
    const s1b = entry('scenario', { parent: c1.id, detail: 'Relief valve lifts to flare', position: 1, values: { 'risk.before.s.people': 's1', 'risk.before.l': 'l1', 'col.notes': 'Flare load' } });
    const s1c = entry('scenario', { parent: c1.id, detail: 'Liquid carryover to compressor', position: 2 });
    // Cause 2: 1 consequence (must NOT get letter prefix)
    const c2 = entry('cause', { parent: dev1.id, text: 'Outlet valve fails closed', position: 1, values: { 'col.tag': 'LV-102' } });
    const s2 = entry('scenario', { parent: c2.id, detail: 'Drum overpressures', position: 0 });
    // Blank cause under devEmpty (must be ignored)
    const cBlank = entry('cause', { parent: devEmpty.id, text: '  ', position: 0 });
    const sBlank = entry('scenario', { parent: cBlank.id, detail: '', position: 0 });
    const sg1 = entry('safeguard', { text: 'High level alarm' });
    const rec1 = entry('recommendation', { text: 'Add independent level trip' });
    const entries = toEntries([
      setting('setup:matrix', matrix),
      setting('setup:hazop', { columns, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
      setting('setup:report', { ...EMPTY, emptyDeviations: true }),
      node, dev1, devEmpty, c1, s1a, s1b, s1c, c2, s2, cBlank, sBlank, sg1, rec1,
      entry('link', { parent: s1a.id, item: sg1.id }),
      entry('link', { parent: s1b.id, item: sg1.id }),
      entry('link', { parent: s1a.id, item: rec1.id }),
    ]);

    const bytes = makeWorkbook(entries, 'Subrows Study', '2026-12-29');
    const files = unzipSync(bytes);
    expect(strFromU8(files['docProps/core.xml']!)).toContain('<dc:creator>Hazwright</dc:creator>');
    expect(strFromU8(files['docProps/app.xml']!)).toContain('<Application>Hazwright</Application>');

    const shared = readSharedStrings(parseXmlStrict('xl/sharedStrings.xml', files['xl/sharedStrings.xml']!));
    const summaryRows = readSheetRows(parseXmlStrict('xl/worksheets/sheet1.xml', files['xl/worksheets/sheet1.xml']!), shared);
    expect(summaryRows.some((r) => r[0] === 'Exported by' && r[1] === 'Hazwright')).toBe(true);
    expect(summaryRows.flat().join(' | ')).toContain('2 causes, 4 consequences');
    expect(summaryRows.some((r) => r[0] === 'Causes' && r[1] === '2')).toBe(true);
    expect(summaryRows.some((r) => r[0] === 'Consequences' && r[1] === '4')).toBe(true);

    // HAZOP sheet: header has No., no Cause Ref, no LOPA Notes.
    const hazopDoc = parseXmlStrict('xl/worksheets/sheet3.xml', files['xl/worksheets/sheet3.xml']!);
    const hazopRows = readSheetRows(hazopDoc, shared);
    expect(hazopRows[0]).toEqual([
      'Node', 'Deviation', 'No.', 'Cause', 'Equipment Tag', 'Consequence',
      'Before safeguards', 'Safeguards', 'Recommendations', 'Notes',
    ]);
    expect(hazopRows[0]).not.toContain('Cause Ref');
    expect(hazopRows[0]).not.toContain('LOPA Notes');

    // Merge ranges in HAZOP XML: Cause 1 spans rows 2..4 on cols C (No.), D (Cause), E (Equipment Tag).
    const merges = Array.from(hazopDoc.getElementsByTagName('mergeCell')).map((m) => m.getAttribute('ref'));
    expect(merges).toEqual(['C2:C4', 'D2:D4', 'E2:E4']);

    // Row 2..4 = Cause 1 sub-rows a, b, c; cause/No./cause-side only populated on row 2.
    expect(hazopRows[1]![2]).toBe('1.1.1');
    expect(hazopRows[1]![3]).toBe('Level transmitter reads low');
    expect(hazopRows[1]![4]).toBe('LT-101');
    expect(hazopRows[1]![5]).toBe('a. Drum overfills');
    expect(hazopRows[1]![6]).toBe('4C High');
    expect(hazopRows[1]![9]).toBe('High risk');

    expect(hazopRows[2]![2]).toBe('');
    expect(hazopRows[2]![3]).toBe('');
    expect(hazopRows[2]![4]).toBe('');
    expect(hazopRows[2]![5]).toBe('b. Relief valve lifts to flare');
    expect(hazopRows[2]![6]).toBe('1A Low');
    expect(hazopRows[2]![9]).toBe('Flare load');

    expect(hazopRows[3]![5]).toBe('c. Liquid carryover to compressor');

    // Row 5 = Cause 2 (single consequence -> no letter prefix, no merge).
    expect(hazopRows[4]![2]).toBe('1.1.2');
    expect(hazopRows[4]![3]).toBe('Outlet valve fails closed');
    expect(hazopRows[4]![4]).toBe('LV-102');
    expect(hazopRows[4]![5]).toBe('Drum overpressures');

    // Row 6 = Low level empty deviation (blank cause ignored).
    expect(hazopRows[5]![1]).toContain('Low level');
    expect(hazopRows[5]![3]).toBe('(no causes recorded)');

    // Action Register and Safeguards use 1.1.1a / 1.1.1b refs and map scenario -> node cleanly.
    const actionRows = readSheetRows(parseXmlStrict('xl/worksheets/sheet2.xml', files['xl/worksheets/sheet2.xml']!), shared);
    expect(actionRows[1]![2]).toBe('1.1.1a');
    expect(actionRows[1]![4]).toBe('Feed Drum V-101');

    const guardRows = readSheetRows(parseXmlStrict('xl/worksheets/sheet5.xml', files['xl/worksheets/sheet5.xml']!), shared);
    expect(guardRows[1]![3]).toBe('1.1.1a, 1.1.1b');
    expect(guardRows[1]![4]).toBe('Feed Drum V-101');
  });

  test('matches the real-exporter Rust round-trip fixture headings and HAZOP cells', async () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const matrix = {
      severities: [
        { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
        { id: 's2', code: '2', name: 'Moderate', description: '', byCategory: {}, perYear: null },
        { id: 's3', code: '3', name: 'Serious', description: '', byCategory: {}, perYear: null },
        { id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null },
        { id: 's5', code: '5', name: 'Catastrophic', description: '', byCategory: {}, perYear: null },
      ],
      likelihoods: [
        { id: 'l1', code: 'A', name: 'Remote', description: '', byCategory: {}, perYear: 0.0001 },
        { id: 'l2', code: 'B', name: 'Unlikely', description: '', byCategory: {}, perYear: 0.001 },
        { id: 'l3', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 },
        { id: 'l4', code: 'D', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
        { id: 'l5', code: 'E', name: 'Frequent', description: '', byCategory: {}, perYear: 1.0 },
      ],
      risks: [
        { id: 'low', name: 'Low', color: '#dbeafe', action: 'No further action needed.' },
        { id: 'medium', name: 'Medium', color: '#fef3c7', action: 'Reduce if it is practical to do so.' },
        { id: 'high', name: 'High', color: '#fed7aa', action: 'Action required, with an owner and a date.' },
        { id: 'extreme', name: 'Extreme', color: '#fecdd3', action: 'Action required before operation continues.' },
      ],
      categories: [
        { id: 'people', name: 'People' },
        { id: 'environment', name: 'Environment' },
      ],
      stages: [
        { id: 'before', name: 'Before safeguards' },
        { id: 'after', name: 'After safeguards' },
      ],
      cells: [
        ['low', 'low', 'low', 'medium', 'medium'],
        ['low', 'low', 'medium', 'medium', 'high'],
        ['low', 'medium', 'medium', 'high', 'high'],
        ['medium', 'medium', 'high', 'high', 'extreme'],
        ['medium', 'high', 'high', 'extreme', 'extreme'],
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
    const nodeFields = [
      { id: 'drawing', name: 'P&ID', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'conditions', name: 'Design Conditions', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false },
    ];
    const node = entry('node', {
      text: 'Truck unloading: transfer hose to V-101 inlet',
      detail: 'Transfer liquid propane from road tanker to V-101 at 150 gpm',
      position: 0,
      values: { 'col.drawing': 'PID-100 rev C', 'col.conditions': '250 psig / -20 to 130 F' },
    });
    const devNoFlow = entry('deviation', { parent: node.id, text: 'No flow', position: 0 });
    const devLessFlow = entry('deviation', { parent: node.id, text: 'Less flow', position: 1 });
    const c1 = entry('cause', { parent: devNoFlow.id, text: 'XV-101 closes during transfer (instrument air failure)', position: 0 });
    const s1a = entry('scenario', {
      parent: c1.id,
      detail: 'P-101 deadheads; seal failure releases LPG, flash fire',
      position: 0,
      values: {
        'risk.before.s.people': 's4',
        'risk.before.s.environment': 's2',
        'risk.before.l': 'l3',
        'risk.after.s.people': 's4',
        'risk.after.s.environment': 's2',
        'risk.after.l': 'l2',
      },
    });
    const s1b = entry('scenario', {
      parent: c1.id,
      detail: 'Hose over-pressured between P-101 and closed XV-101; hose rupture, pool fire',
      position: 1,
      values: {
        'risk.before.s.people': 's5',
        'risk.before.s.environment': 's3',
        'risk.before.l': 'l2',
      },
    });
    const sg1 = entry('safeguard', { text: 'PSV-101 relief on V-101' });
    const sg2 = entry('safeguard', { text: 'Excess flow valve EFV-101' });
    const rec1 = entry('recommendation', { text: 'Add low-flow trip on P-101 (FSL-101) with 5 s delay' });
    const entries = toEntries([
      setting('setup:matrix', matrix),
      setting('setup:hazop', { columns, nodeFields, nodeTypes: [], guidewords: [], parameters: [] }),
      setting('setup:report', { ...EMPTY, emptyDeviations: true }),
      node, devNoFlow, devLessFlow, c1, s1a, s1b, sg1, sg2, rec1,
      entry('link', { parent: s1a.id, item: sg1.id }),
      entry('link', { parent: s1a.id, item: sg2.id }),
      entry('link', { parent: s1a.id, item: rec1.id }),
      entry('link', { parent: s1b.id, item: sg1.id }),
    ]);

    const bytes = makeWorkbook(entries, 'Propane Unloading HAZOP', '2026-12-30');
    const fsSpec = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsSpec)) as {
      existsSync: (p: URL) => boolean;
      readFileSync: (p: URL) => Uint8Array;
      writeFileSync: (p: URL, data: Uint8Array) => void;
    };
    const fixtureUrl = new URL('../../../crates/hazwright-import/tests/fixtures/hazwright-roundtrip.xlsx', import.meta.url);
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    if (env?.UPDATE_ROUNDTRIP_FIXTURE === '1') {
      fs.writeFileSync(fixtureUrl, bytes);
    }
    expect(fs.existsSync(fixtureUrl), `Fixture missing at ${fixtureUrl.pathname}`).toBe(true);

    const extractHazopRows = (buf: Uint8Array) => {
      const files = unzipSync(buf);
      const shared = readSharedStrings(parseXmlStrict('xl/sharedStrings.xml', files['xl/sharedStrings.xml']!));
      const wb = parseXmlStrict('xl/workbook.xml', files['xl/workbook.xml']!);
      const rels = parseXmlStrict('xl/_rels/workbook.xml.rels', files['xl/_rels/workbook.xml.rels']!);
      const targets = new Map(
        Array.from(rels.getElementsByTagName('Relationship')).map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]),
      );
      const hazopSheet = Array.from(wb.getElementsByTagName('sheet')).find((s) => s.getAttribute('name') === 'HAZOP');
      const target = targets.get(hazopSheet?.getAttribute('r:id') ?? '')!;
      return readSheetRows(parseXmlStrict(`xl/${target}`, files[`xl/${target}`]!), shared);
    };

    const actualRows = extractHazopRows(bytes);
    const fixtureRows = extractHazopRows(new Uint8Array(fs.readFileSync(fixtureUrl)));
    expect(actualRows).toEqual(fixtureRows);
    expect(actualRows[0]).toEqual([
      'Node',
      'Design intent',
      'P&ID',
      'Design Conditions',
      'Deviation',
      'No.',
      'Cause',
      'Consequence',
      'Before safeguards',
      'Safeguards',
      'After safeguards',
      'Recommendations',
    ]);
  });

  test('LOPA sheet Warnings cell includes tag independence warnings when a tag is double-counted', () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const matrix = {
      severities: [{ id: 's1', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
      likelihoods: [{ id: 'l1', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 }],
      risks: [{ id: 'high', name: 'High', color: '#fed7aa', action: '' }],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before safeguards' }],
      cells: [['high']],
      severityOnRows: false,
      locked: false,
    };
    const lopaSetup = {
      events: [],
      layers: [],
      modifiers: [],
      checks: [{ id: 'ind', name: 'Independent' }],
      requireChecks: true,
      showModifiers: false,
      numbers: 'probability',
      names: { modifiers: 'Modifiers', layers: 'Protection layers' },
      targets: { s1: 0.0001 },
      columns: [],
    };
    const sheet = entry('lopa', {
      text: 'Overpressure Scenario',
      values: { 'lopa.event': 'Control valve fails open', 'lopa.frequency': '0.1', 'lopa.severity': 's1' },
    });
    const lay1 = entry('layer', {
      parent: sheet.id,
      text: 'Primary credit for PSV-101',
      values: { 'lopa.pfd': '0.01', 'lopa.check.ind': '1' },
    });
    const lay2 = entry('layer', {
      parent: sheet.id,
      text: 'Backup relief PSV-101',
      values: { 'lopa.pfd': '0.01', 'lopa.check.ind': '1' },
    });
    const entries = toEntries([
      setting('setup:matrix', matrix),
      setting('setup:lopa', lopaSetup),
      sheet,
      lay1,
      lay2,
    ]);
    const bytes = makeWorkbook(entries, 'LOPA Independence Export', '2026-12-30');
    const files = unzipSync(bytes);
    const shared = readSharedStrings(parseXmlStrict('xl/sharedStrings.xml', files['xl/sharedStrings.xml']!));
    const summaryRows = readSheetRows(parseXmlStrict('xl/worksheets/sheet1.xml', files['xl/worksheets/sheet1.xml']!), shared);
    const lopaRows = readSheetRows(parseXmlStrict('xl/worksheets/sheet4.xml', files['xl/worksheets/sheet4.xml']!), shared);
    const warnIdx = lopaRows[0]!.indexOf('Warnings');
    const verdictIdx = lopaRows[0]!.indexOf('Verdict / Gap');
    const mitigatedIdx = lopaRows[0]!.indexOf('Mitigated Frequency (/yr)');
    expect(warnIdx).toBeGreaterThan(-1);
    expect(lopaRows[1]![warnIdx]).toContain('double-counted');
    expect(lopaRows[1]![warnIdx]).toContain('PSV-101');
    // Must NOT report Target met while open, and math (0.1 * 0.01 * 0.01 = 1e-5) stays untouched
    expect(lopaRows[1]![verdictIdx]).toBe('Check independence');
    expect(Number(lopaRows[1]![mitigatedIdx])).toBeCloseTo(1e-5, 10);
    const metSummaryRow = summaryRows.find((r) => r[0] === 'LOPA sheets meeting target');
    expect(metSummaryRow?.[1]).toBe('0');

    // Recording a written independence justification resolves the warning, restores Target met, and preserves audit trail
    entries.set(lay2.id, {
      ...lay2,
      values: { ...lay2.values, 'lopa.independentNote': 'Independent relief device PSV-101B verified' },
    });
    const bytes2 = makeWorkbook(entries, 'LOPA Independence Export', '2026-12-30');
    const files2 = unzipSync(bytes2);
    const shared2 = readSharedStrings(parseXmlStrict('xl/sharedStrings.xml', files2['xl/sharedStrings.xml']!));
    const summaryRows2 = readSheetRows(parseXmlStrict('xl/worksheets/sheet1.xml', files2['xl/worksheets/sheet1.xml']!), shared2);
    const lopaRows2 = readSheetRows(parseXmlStrict('xl/worksheets/sheet4.xml', files2['xl/worksheets/sheet4.xml']!), shared2);
    expect(lopaRows2[1]![verdictIdx]).toBe('Target met');
    expect(Number(lopaRows2[1]![mitigatedIdx])).toBeCloseTo(1e-5, 10);
    expect(lopaRows2[1]![warnIdx]).toContain('Independent relief device PSV-101B verified');
    expect(summaryRows2.find((r) => r[0] === 'LOPA sheets meeting target')?.[1]).toBe('1');
  });
});

