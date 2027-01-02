import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { KEY, LOPA_ID, type LopaSetup } from './lopa';
import { buildIndex, toEntries, type Entry } from './model';
import { emptyPidStudio, PID_ID, type PidStudioData } from '../pid/pid-studio';
import { entry as fixtureEntry, subrowRecords } from './walk-fixture';
import { auditLopaSheetTagIndependence, auditTagIndependence, extractSafeguardTags, extractTags, parseTagLoop, suggestTags } from './tags';
import { buildSceRegister, buildTagCatalog, exportSceCsv, exportSceXlsx } from '../worksheets/tag-catalog';

function entry(partial: Partial<Entry> & Pick<Entry, 'id' | 'kind'>): Entry {
  return {
    parent: null,
    item: null,
    position: 0,
    text: '',
    detail: '',
    values: {},
    ...partial,
  };
}

function buildSampleStudy() {
  const lopaSetup: LopaSetup = {
    events: [],
    layers: [],
    modifiers: [],
    checks: [{ id: 'indep', name: 'Independent' }],
    requireChecks: true,
    showModifiers: true,
    numbers: 'probability', looks: 'power',
    names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
    targets: { s4: 1e-4 },
    columns: [],
  };

  const pidData: PidStudioData = {
    ...emptyPidStudio(),
    markups: [
      {
        id: 'm1',
        docId: 'doc1',
        page: 1,
        kind: 'tag',
        nodeId: 'n1',
        color: '#92400e',
        points: [{ x: 0.2, y: 0.3 }],
        text: 'PSV 204',
        layer: 'tags',
      },
      {
        id: 'm2',
        docId: 'doc1',
        page: 1,
        kind: 'tag',
        nodeId: 'n2',
        color: '#92400e',
        points: [{ x: 0.4, y: 0.5 }],
        text: 'LSHH-110',
        layer: 'tags',
      },
    ],
    bookmarks: [
      {
        id: 'b1',
        label: 'Reactor R-201 Relief',
        docId: 'doc1',
        page: 1,
        x: 0.5,
        y: 0.5,
        zoom: 1.5,
        nodeId: 'n1',
        notes: 'Check PT-204 and XV-103 isolation',
      },
    ],
  };

  const records: Entry[] = [
    entry({ id: LOPA_ID, kind: 'setup', detail: JSON.stringify(lopaSetup) }),
    entry({ id: PID_ID, kind: 'setup', detail: JSON.stringify(pidData) }),

    // Node 1
    entry({ id: 'n1', kind: 'node', position: 1, text: 'Reactor R-201 Feed System', detail: 'Fed by P-101A/B' }),
    entry({ id: 'd1', kind: 'deviation', parent: 'n1', position: 1, text: 'High pressure' }),
    entry({
      id: 'c1',
      kind: 'scenario',
      parent: 'd1',
      position: 1,
      text: 'LIC-101 fails closed on reactor outlet',
      detail: 'Overpressure of R-201',
    }),
    entry({ id: 'sg1', kind: 'safeguard', text: 'Relief valve PSV 204 sized for blocked outlet' }),
    entry({ id: 'sg2', kind: 'safeguard', text: 'High-high level trip LSHH-110 closes XV-103' }),
    entry({ id: 'sg3', kind: 'safeguard', text: 'High level alarm LAHH-101 in control room' }),
    entry({ id: 'l1', kind: 'link', parent: 'c1', item: 'sg1', position: 1 }),
    entry({ id: 'l2', kind: 'link', parent: 'c1', item: 'sg2', position: 2 }),
    entry({ id: 'l3', kind: 'link', parent: 'c1', item: 'sg3', position: 3 }),

    // Node 2
    entry({ id: 'n2', kind: 'node', position: 2, text: 'Heat Exchanger E-302 Loop' }),
    entry({ id: 'd2', kind: 'deviation', parent: 'n2', position: 1, text: 'High level' }),
    entry({ id: 'c2', kind: 'scenario', parent: 'd2', position: 1, text: 'Pump P-101A deadheads into E-302' }),
    entry({ id: 'sg4', kind: 'safeguard', text: 'SIS-101 trips feed valve FV-401 via PT-204' }),
    entry({ id: 'l4', kind: 'link', parent: 'c2', item: 'sg4', position: 1 }),

    // LOPA Sheet 1 (linked to c1: LIC-101 fails closed)
    entry({
      id: 'lopa1',
      kind: 'lopa',
      position: 1,
      text: 'Reactor R-201 Overpressure',
      values: {
        [KEY.from]: 'c1',
        [KEY.event]: 'BPCS LIC-101 fails closed',
        [KEY.frequency]: '0.1',
        [KEY.severity]: 's4',
      },
    }),
    // Counted IPL 1: PSV-204 (PFD 0.01)
    entry({
      id: 'lay1',
      kind: 'layer',
      parent: 'lopa1',
      position: 1,
      text: 'PSV-204 relief valve',
      values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' },
    }),
    // Counted IPL 2: LAHH-101 (shares ISA loop L-101 with cause LIC-101!)
    entry({
      id: 'lay2',
      kind: 'layer',
      parent: 'lopa1',
      position: 2,
      text: 'Operator response to LAHH-101',
      values: { [KEY.pfd]: '0.1', [KEY.check('indep')]: 'true' },
    }),
    // Counted IPL 3: LT-101 (shares ISA loop L-101 with LAHH-101 AND with cause LIC-101!)
    entry({
      id: 'lay3',
      kind: 'layer',
      parent: 'lopa1',
      position: 3,
      text: 'High level interlock LT-101',
      values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' },
    }),
    // Uncounted IPL 4: PSV 204 (missing check -> should NOT trigger duplicate-tag warning!)
    entry({
      id: 'lay4',
      kind: 'layer',
      parent: 'lopa1',
      position: 4,
      text: 'Duplicate check PSV 204',
      values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'false' },
    }),

    // LOPA Sheet 2 (linked to c2: Pump P-101A deadheads)
    entry({
      id: 'lopa2',
      kind: 'lopa',
      position: 2,
      text: 'Exchanger E-302 Overpressure',
      values: {
        [KEY.from]: 'c2',
        [KEY.event]: 'Pump P-101A deadheads',
        [KEY.frequency]: '0.1',
        [KEY.severity]: 's4',
      },
    }),
    // Counted IPLs that double-count PSV-204 (space vs hyphen normalization)
    entry({
      id: 'lay5',
      kind: 'layer',
      parent: 'lopa2',
      position: 1,
      text: 'Relief valve PSV-204',
      values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' },
    }),
    entry({
      id: 'lay6',
      kind: 'layer',
      parent: 'lopa2',
      position: 2,
      text: 'Secondary credit for PSV 204',
      values: { [KEY.pfd]: '0.05', [KEY.check('indep')]: 'true' },
    }),
    // Independent pressure trip PT-101 (should NOT collide with pump P-101A!)
    entry({
      id: 'lay7',
      kind: 'layer',
      parent: 'lopa2',
      position: 3,
      text: 'SIS-101 pressure trip via PT-101',
      values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' },
    }),
  ];

  const entries = toEntries(records);
  const index = buildIndex(entries);
  return { entries, index, pidData };
}

describe('extractTags', () => {
  it('extracts and normalizes plant equipment and instrument tags', () => {
    const text =
      'PSV 204, LSHH_110, pt-101, LT-101, LIC-101, XV 103, P-101A, R-201, E-302, FV-401, SIS-101, ESD 01';
    expect(extractTags(text)).toEqual([
      'PSV-204',
      'LSHH-110',
      'PT-101',
      'LT-101',
      'LIC-101',
      'XV-103',
      'P-101A',
      'R-201',
      'E-302',
      'FV-401',
      'SIS-101',
      'ESD-01',
    ]);
  });

  it('expands redundant equipment train suffixes like P-101A/B and deduplicates', () => {
    expect(extractTags('Pumps P-101A/B discharge to R-201; backup P-101A')).toEqual([
      'P-101A',
      'P-101B',
      'R-201',
    ]);
  });

  it('avoids false positives on plain English words, standards, dates, and scientific notation', () => {
    const text =
      'Node 1 Stage 2 reviewed on 2026-12-29 (Jan 2026) per IEC 61511, API 520, ISO 9001, SIL 2, SIL-2, LOPA-01. ' +
      'Target frequency 1.00E-05 / yr at 100 psig in 200 seconds for a 100 barrel tank; PFD 0.01, RRF 100, Rev 12, 100-200.';
    expect(extractTags(text)).toEqual([]);
  });
});

describe('parseTagLoop', () => {
  it('groups ISA-5.1 instruments into shared loop families', () => {
    expect(parseTagLoop('LT-101').family).toBe('L-101');
    expect(parseTagLoop('LIC-101').family).toBe('L-101');
    expect(parseTagLoop('LAHH-101').family).toBe('L-101');
    expect(parseTagLoop('LSHH-101').family).toBe('L-101');

    expect(parseTagLoop('PT-204').family).toBe('P-204');
    expect(parseTagLoop('PIC-204').family).toBe('P-204');
    expect(parseTagLoop('PAH-204').family).toBe('P-204');
  });

  it('classifies all 7 equipment/instrument categories accurately', () => {
    expect(parseTagLoop('PSV 204').category).toBe('Relief/PSV');
    expect(parseTagLoop('LSHH-110').category).toBe('SIS/Interlock');
    expect(parseTagLoop('SIS-101').category).toBe('SIS/Interlock');
    expect(parseTagLoop('ESD-01').category).toBe('SIS/Interlock');
    expect(parseTagLoop('LAHH-101').category).toBe('Alarm');
    expect(parseTagLoop('PAH-204').category).toBe('Alarm');
    expect(parseTagLoop('LIC-101').category).toBe('BPCS/Control');
    expect(parseTagLoop('PT-204').category).toBe('BPCS/Control');
    expect(parseTagLoop('XV-103').category).toBe('Valve');
    expect(parseTagLoop('FV-401').category).toBe('Valve');
    expect(parseTagLoop('P-101A').category).toBe('Rotating/Fixed Equipment');
    expect(parseTagLoop('R-201').category).toBe('Rotating/Fixed Equipment');
    expect(parseTagLoop('E-302').category).toBe('Rotating/Fixed Equipment');
    expect(parseTagLoop('UPS-01').category).toBe('Other');
  });

  it('keeps mechanical relief devices and rotating equipment separate from ISA instrument loops', () => {
    const psv = parseTagLoop('PSV-204');
    expect(psv.family).toBe('PSV-204');
    expect(psv.isInstrumentLoop).toBe(false);

    const pump = parseTagLoop('P-101A');
    expect(pump.family).toBe('P-101');
    expect(pump.isInstrumentLoop).toBe(false);
  });
});

describe('buildTagCatalog & suggestTags', () => {
  it('collects tags across HAZOP, LOPA, and P&ID Studio with counts and node links', () => {
    const { entries } = buildSampleStudy();
    const catalog = buildTagCatalog(entries);

    const psv = catalog.find((c) => c.tag === 'PSV-204');
    expect(psv).toBeDefined();
    expect(psv!.inPid).toBe(true);
    expect(psv!.nodeIds).toContain('n1');
    expect(psv!.nodeIds).toContain('n2');
    expect(psv!.count).toBeGreaterThanOrEqual(5);

    const lshh = catalog.find((c) => c.tag === 'LSHH-110');
    expect(lshh).toBeDefined();
    expect(lshh!.inPid).toBe(true);
    expect(lshh!.nodeIds).toContain('n1');
    expect(lshh!.nodeIds).toContain('n2');
  });

  it('prioritizes current node and P&ID tags in suggestTags', () => {
    const { entries } = buildSampleStudy();
    const catalog = buildTagCatalog(entries);

    // Query "L" with preferredNodeId = 'n2' should rank LSHH-110 (in n2 + P&ID) ahead of LIC-101 (in n1 only)
    const n2Suggestions = suggestTags('L', catalog, 'n2');
    expect(n2Suggestions[0]?.tag).toBe('LSHH-110');

    // Handles spaces and lowercase in query
    const psvSuggestions = suggestTags('psv 2', catalog, 'n1');
    expect(psvSuggestions[0]?.tag).toBe('PSV-204');
  });
});

describe('what counts as asking for a tag', () => {
  const catalog = ['FA-300', 'LAH-101', 'TCV-210', 'PSV-200', 'FIC-1160'].map((tag) => ({
    tag, parsed: parseTagLoop(tag), count: 1, nodeIds: [], inPid: false, sources: [],
  }));
  const found = (query: string) => suggestTags(query, catalog).map((e) => e.tag);

  it('does not match the name of a category', () => {
    for (const word of ['alarm', 'valve', 'relief', 'control', 'equipment', 'other']) expect(found(word)).toEqual([]);
  });

  it('does not match a number inside a longer drawing number, or the middle of a tag', () => {
    expect(found('12-345')).toEqual([]);
    expect(found('450')).toEqual([]);
    expect(found('sv')).toEqual([]);
  });

  it('matches the start of a tag, its loop and its loop number', () => {
    expect(found('psv')).toEqual(['PSV-200']);
    expect(found('F-116')).toEqual(['FIC-1160']);
    expect(found('210')).toEqual(['TCV-210']);
  });
});

describe('flame arrestor tags', () => {
  it('are equipment, not alarms, and not part of a flow loop', () => {
    expect(parseTagLoop('FA-300')).toMatchObject({ category: 'Rotating/Fixed Equipment', isInstrumentLoop: false, family: 'FA-300' });
    expect(parseTagLoop('FAL-300').category).toBe('Alarm');
    expect(extractTags('Flame arrestor FA-300 fitted')).toEqual(['FA-300']);
  });

  it('are still credited as the safeguard, without the vessel they protect', () => {
    expect(extractSafeguardTags('Flame arrestor FA-300 on TK-101')).toEqual(['FA-300']);
  });
});

describe('auditTagIndependence & auditLopaSheetTagIndependence', () => {
  it('detects duplicate tags, shared ISA loops, and cause-IPL common-cause failures while ignoring uncounted IPLs', () => {
    const { entries, index } = buildSampleStudy();
    const warnings = auditTagIndependence(entries, index);

    // LOPA 1:
    // - lay4 (PSV 204) is NOT counted -> no duplicate-tag warning on lopa1
    expect(warnings.filter((w) => w.sheetId === 'lopa1' && w.kind === 'duplicate-tag')).toHaveLength(0);

    // - lay2 (LAHH-101) + lay3 (LT-101) share ISA loop L-101 -> shared-loop warning
    const loopWarn = warnings.find((w) => w.sheetId === 'lopa1' && w.kind === 'shared-loop');
    expect(loopWarn).toBeDefined();
    expect(loopWarn!.family).toBe('L-101');
    expect(loopWarn!.tags).toEqual(expect.arrayContaining(['LAHH-101', 'LT-101']));

    // - Cause LIC-101 shares loop L-101 with both LAHH-101 and LT-101 -> cause-ipl-common-cause
    const ccfWarns = warnings.filter((w) => w.sheetId === 'lopa1' && w.kind === 'cause-ipl-common-cause');
    expect(ccfWarns).toHaveLength(2);

    // LOPA 2:
    // - lay5 (PSV-204) + lay6 (PSV 204) -> duplicate-tag error
    const dupWarn = warnings.find((w) => w.sheetId === 'lopa2' && w.kind === 'duplicate-tag');
    expect(dupWarn).toBeDefined();
    expect(dupWarn!.tagOrFamily).toBe('PSV-204');

    // - Cause P-101A (pump) vs lay7 PT-101 (pressure transmitter) -> NO false common-cause warning!
    expect(warnings.filter((w) => w.sheetId === 'lopa2' && w.kind === 'cause-ipl-common-cause')).toHaveLength(0);
  });

  it('supports instant inline audit via auditLopaSheetTagIndependence(sheet, causeText, index)', () => {
    const records: Entry[] = [
      entry({ id: 's1', kind: 'lopa', text: 'Overfill', values: { [KEY.frequency]: '0.1' } }),
      entry({ id: 'i1', kind: 'layer', parent: 's1', position: 1, text: 'BPCS LT-101', values: { [KEY.pfd]: '0.1' } }),
      entry({ id: 'i2', kind: 'layer', parent: 's1', position: 2, text: 'Alarm LAHH-101', values: { [KEY.pfd]: '0.1' } }),
    ];
    const entries = toEntries(records);
    const index = buildIndex(entries);
    const warnings = auditLopaSheetTagIndependence(records[0], 'LIC-101 controller fails', index);

    expect(warnings.some((w) => w.kind === 'shared-loop' && w.family === 'L-101')).toBe(true);
    expect(warnings.filter((w) => w.kind === 'cause-ipl-common-cause')).toHaveLength(2);
  });
});

describe('buildSceRegister, exportSceCsv & exportSceXlsx', () => {
  it('builds a deduplicated SCE register with PFD/RRF, warnings, P&ID status, and performance standards', () => {
    const { entries, index } = buildSampleStudy();
    const register = buildSceRegister(entries, index);

    const psv = register.find((r) => r.tag === 'PSV-204');
    expect(psv).toBeDefined();
    expect(psv!.category).toBe('Relief/PSV');
    expect(psv!.inPid).toBe(true);
    expect(psv!.safeguardCount).toBe(1);
    expect(psv!.lopaIplCount).toBe(3); // lay1, lay5, lay6 (lay4 is uncounted)
    expect(psv!.totalLopaCount).toBe(4);
    expect(psv!.lowestPfd).toBe(0.01);
    expect(psv!.maxRrf).toBe(100);
    expect(psv!.silBand).toBe('SIL 1');
    expect(psv!.warningCount).toBe(1); // duplicate-tag on lopa2
    expect(psv!.performanceStandard).toContain('API 520');

    const lahh = register.find((r) => r.tag === 'LAHH-101');
    expect(lahh).toBeDefined();
    expect(lahh!.category).toBe('Alarm');
    expect(lahh!.loopFamily).toBe('L-101');
    expect(lahh!.warningCount).toBe(2); // shared-loop + cause-ipl-common-cause
    expect(lahh!.performanceStandard).toContain('ISA-18.2');

    // Non-safeguard/non-IPL equipment like R-201 or P-101A should NOT appear in the SCE register
    expect(register.find((r) => r.tag === 'R-201')).toBeUndefined();
    expect(register.find((r) => r.tag === 'P-101A')).toBeUndefined();
  });

  it('exports valid CSV with all expected headers and rows', () => {
    const { entries, index } = buildSampleStudy();
    const register = buildSceRegister(entries, index);
    const csv = exportSceCsv(register, 'power');

    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toContain('Tag,Category,ISA Loop Family,In P&ID');
    expect(lines.length).toBe(register.length + 1);
    expect(csv).toContain('PSV-204,Relief/PSV,PSV-204,Yes');
    expect(csv).toContain('LAHH-101,Alarm,L-101,No');
  });

  it('neutralizes CSV formula injection triggers (=, +, -, @, tab, CR) with a leading single quote', () => {
    const base = buildSceRegister(buildSampleStudy().entries, buildSampleStudy().index)[0]!;
    const crafted = [
      { ...base, tag: '=CMD("calc")', category: 'Other' as const, loopFamily: '+1+1', performanceStandard: '-2+3' },
      { ...base, tag: '@SUM(A1:A2)', category: 'Other' as const, loopFamily: '  =HYPERLINK("http://evil")', performanceStandard: '\t=1+1' },
      { ...base, tag: '\r=2+2', category: 'Other' as const, loopFamily: 'L-101', performanceStandard: 'Safe text' },
    ];
    const csv = exportSceCsv(crafted, 'power');
    const lines = csv.trim().split('\r\n');
    expect(lines[1]).toContain(`"'=CMD(""calc"")",Other,'+1+1`);
    expect(lines[1]).toContain(`'-2+3`);
    expect(lines[2]).toContain(`'@SUM(A1:A2),Other,"'  =HYPERLINK(""http://evil"")"`);
    expect(lines[2]).toContain(`'\t=1+1`);
    // \r inside cell triggers CSV quoting as well as leading-quote neutralization
    expect(csv).toContain(`"'\r=2+2"`);
    // Safe text is not altered
    expect(csv).toContain(',Safe text');
  });

  it('exports a valid OOXML XLSX workbook via fflate zipSync', () => {
    const { entries, index } = buildSampleStudy();
    const register = buildSceRegister(entries, index);
    const bytes = exportSceXlsx(register, 'Unit 100 Reactor Study', 'power');

    expect(bytes).toBeInstanceOf(Uint8Array);
    // ZIP magic header "PK\x03\x04"
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    const files = unzipSync(bytes);
    expect(files['[Content_Types].xml']).toBeDefined();
    expect(files['xl/workbook.xml']).toBeDefined();
    expect(files['xl/worksheets/sheet1.xml']).toBeDefined();
    expect(files['xl/worksheets/sheet2.xml']).toBeDefined();
    expect(files['xl/sharedStrings.xml']).toBeDefined();

    const sharedStrings = strFromU8(files['xl/sharedStrings.xml']);
    expect(sharedStrings).toContain('Unit 100 Reactor Study');
    expect(sharedStrings).toContain('PSV-204');
    expect(sharedStrings).toContain('LAHH-101');
    expect(sharedStrings).toContain('L-101');
  });

  it('indexes cause + scenario tags, audits LOPA independence from parent cause wording, and emits 1.1.1a/b refs in SCE register', () => {
    const records = subrowRecords().map((r) => {
      if (r.id === 'c1') return { ...r, text: 'Level transmitter LT-101 reads low' };
      if (r.id === 's1b') return { ...r, detail: 'Relief valve PSV-201 lifts to flare' };
      if (r.id === 'g1') return { ...r, text: 'High level alarm LAH-102' };
      if (r.id === 'g2') return { ...r, text: 'High-high level trip LSHH-101' };
      return r;
    });
    const lopaSetup: LopaSetup = {
      events: [], layers: [], modifiers: [],
      checks: [{ id: 'indep', name: 'Independent' }],
      requireChecks: true, showModifiers: false, numbers: 'probability', looks: 'power',
      names: { modifiers: 'Modifiers', layers: 'Protection layers' }, targets: {}, columns: [],
    };
    const entries = toEntries([
      ...records,
      fixtureEntry(LOPA_ID, 'setup', { detail: JSON.stringify(lopaSetup) }),
      fixtureEntry('lopa-1', 'lopa', { text: 'Feed drum overflow', values: { [KEY.from]: 's1a' } }),
      fixtureEntry('lay-1', 'layer', { parent: 'lopa-1', text: 'LSHH-101 trip', values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' } }),
    ]);
    const index = buildIndex(entries);

    // Tag catalog picks up tags from cause record (LT-101) AND scenario detail (PSV-201) AND linked safeguards (LAH-102, LSHH-101).
    const catalog = buildTagCatalog(entries);
    expect(catalog.find((t) => t.tag === 'LT-101')).toMatchObject({ nodeIds: ['n1'], sources: ['cause'] });
    expect(catalog.find((t) => t.tag === 'PSV-201')).toMatchObject({ nodeIds: ['n1'], sources: ['cause'] });
    expect(catalog.find((t) => t.tag === 'LAH-102')?.nodeIds).toEqual(['n1']);

    // Independence audit catches common-cause ISA loop L-101 between parent cause c1 (LT-101) and counted IPL (LSHH-101) even though s1a.text is ''.
    const warnings = auditTagIndependence(entries, index);
    expect(warnings.some((w) => w.kind === 'cause-ipl-common-cause' && w.tagOrFamily === 'L-101')).toBe(true);

    // SCE register lists per-consequence refs (1.1.1a, 1.1.1b, 1.1.2, 1.2.1) with non-empty cause wording from parent cause / legacy fallback.
    const sce = buildSceRegister(entries, index);
    const lshh = sce.find((s) => s.tag === 'LSHH-101');
    expect(lshh?.causes.map((c) => c.ref)).toEqual(['1.1.1a', '1.1.1b']);
    expect(lshh?.causes.every((c) => c.text === 'Level transmitter LT-101 reads low')).toBe(true);

    const lah = sce.find((s) => s.tag === 'LAH-102');
    expect(lah?.causes.map((c) => c.ref)).toEqual(['1.1.1a', '1.1.2', '1.2.1']);
    expect(lah?.causes.find((c) => c.ref === '1.2.1')?.text).toBe('Legacy cause wording');
  });
});

describe('Card 3: independence check precision and EFV valve classification', () => {
  it('does not treat tags in the LOPA sheet title (node name) as initiating-event tags', () => {
    const lopaSetup: LopaSetup = {
      events: [], layers: [], modifiers: [],
      checks: [{ id: 'indep', name: 'Independent' }],
      requireChecks: true, showModifiers: false, numbers: 'probability', looks: 'power',
      names: { modifiers: 'Modifiers', layers: 'Protection layers' }, targets: {}, columns: [],
    };
    const entries = toEntries([
      fixtureEntry(LOPA_ID, 'setup', { detail: JSON.stringify(lopaSetup) }),
      fixtureEntry('n1', 'node', { text: 'Truck unloading: transfer hose to V-101 inlet' }),
      fixtureEntry('d1', 'deviation', { parent: 'n1', text: 'No flow' }),
      fixtureEntry('c1', 'cause', { parent: 'd1', text: 'Road tanker runs empty' }),
      fixtureEntry('s1', 'scenario', { parent: 'c1', detail: 'Hose rupture, pool fire' }),
      fixtureEntry('lopa1', 'lopa', {
        text: 'Truck unloading: transfer hose to V-101 inlet: No flow',
        values: { [KEY.from]: 's1', [KEY.event]: 'Road tanker runs empty', [KEY.frequency]: '0.1', [KEY.severity]: 's5' },
      }),
      fixtureEntry('lay1', 'layer', {
        parent: 'lopa1',
        text: 'V-101 full-vacuum rating',
        values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' },
      }),
    ]);
    const index = buildIndex(entries);
    expect(auditTagIndependence(entries, index)).toEqual([]);
  });

  it('does not credit protected equipment tags following on/at/in/of when a valve, instrument, or relief tag is named', () => {
    const lopaSetup: LopaSetup = {
      events: [], layers: [], modifiers: [],
      checks: [{ id: 'indep', name: 'Independent' }],
      requireChecks: true, showModifiers: false, numbers: 'probability', looks: 'power',
      names: { modifiers: 'Modifiers', layers: 'Protection layers' }, targets: {}, columns: [],
    };
    const entries = toEntries([
      fixtureEntry(LOPA_ID, 'setup', { detail: JSON.stringify(lopaSetup) }),
      fixtureEntry('n1', 'node', { text: 'Truck unloading to V-101' }),
      fixtureEntry('d1', 'deviation', { parent: 'n1', text: 'No flow' }),
      fixtureEntry('c1', 'cause', { parent: 'd1', text: 'Overpressure in V-101 inlet' }),
      fixtureEntry('s1', 'scenario', { parent: 'c1', detail: 'Hose rupture' }),
      fixtureEntry('sg1', 'safeguard', { text: 'PSV-101 relief on V-101' }),
      fixtureEntry('sg2', 'safeguard', { text: 'LAH-201 alarm in TK-201' }),
      fixtureEntry('sg3', 'safeguard', { text: 'XV-101 isolation at P-101' }),
      fixtureEntry('sg4', 'safeguard', { text: 'PSH-301 switch of R-301' }),
      fixtureEntry('sg5', 'safeguard', { text: 'Vessel V-999 rated for full pressure' }),
      fixtureEntry('k1', 'link', { parent: 's1', item: 'sg1' }),
      fixtureEntry('k2', 'link', { parent: 's1', item: 'sg2' }),
      fixtureEntry('k3', 'link', { parent: 's1', item: 'sg3' }),
      fixtureEntry('k4', 'link', { parent: 's1', item: 'sg4' }),
      fixtureEntry('k5', 'link', { parent: 's1', item: 'sg5' }),
      fixtureEntry('lopa1', 'lopa', {
        text: 'Truck unloading to V-101: No flow',
        values: { [KEY.from]: 's1', [KEY.event]: 'Overpressure in V-101 inlet', [KEY.frequency]: '0.1', [KEY.severity]: 's5' },
      }),
      fixtureEntry('lay1', 'layer', {
        parent: 'lopa1',
        text: 'PSV-101 relief on V-101',
        values: { [KEY.pfd]: '0.01', [KEY.check('indep')]: 'true' },
      }),
    ]);
    const index = buildIndex(entries);

    expect(auditTagIndependence(entries, index)).toEqual([]);
    const sceTags = buildSceRegister(entries, index).map((r) => r.tag);
    expect(sceTags).toContain('PSV-101');
    expect(sceTags).toContain('LAH-201');
    expect(sceTags).toContain('XV-101');
    expect(sceTags).toContain('PSH-301');
    expect(sceTags).toContain('V-999');
    expect(sceTags).not.toContain('V-101');
    expect(sceTags).not.toContain('TK-201');
    expect(sceTags).not.toContain('P-101');
    expect(sceTags).not.toContain('R-301');
  });

  it('classifies EFV as a non-instrument Valve so EFV-101 keeps loop family EFV-101', () => {
    const parsed = parseTagLoop('EFV-101');
    expect(parsed.category).toBe('Valve');
    expect(parsed.isInstrumentLoop).toBe(false);
    expect(parsed.family).toBe('EFV-101');
    expect(extractTags('Excess flow valve EFV-101')).toEqual(['EFV-101']);
  });
});

describe('extractSafeguardTags & LOPA independence: rotating/agitation equipment after "of" / "of the"', () => {
  function auditSheet(initiatingEvent: string, layers: string[]) {
    const records: Entry[] = [
      entry({
        id: 's1',
        kind: 'lopa',
        text: 'Shared equipment check',
        values: { [KEY.event]: initiatingEvent, [KEY.frequency]: '0.1' },
      }),
      ...layers.map((text, i) =>
        entry({
          id: `lay-${i + 1}`,
          kind: 'layer',
          parent: 's1',
          position: i + 1,
          text,
          values: { [KEY.pfd]: '0.1' },
        }),
      ),
    ];
    const entries = toEntries(records);
    const index = buildIndex(entries);
    return auditLopaSheetTagIndependence(records[0], '', index);
  }

  it('flags cause-IPL common cause when counted layer stops initiating-event pump P-101 ("stop of P-101")', () => {
    const warnings = auditSheet('P-101 starts when it should not', [
      'High level trip LSHH-101 stop of P-101',
    ]);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        kind: 'cause-ipl-common-cause',
        severity: 'error',
        tagOrFamily: 'P-101',
      }),
    );
  });

  it('flags duplicate tag when two counted layers both act on P-101 via "of P-101"', () => {
    const warnings = auditSheet('Feed upset', [
      'XV-101 trip of P-101',
      'LAH-102 alarm, operator stop of P-101',
    ]);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        kind: 'duplicate-tag',
        severity: 'error',
        tagOrFamily: 'P-101',
      }),
    );
  });

  it('flags cause-IPL common cause when counted layer restarts initiating-event agitator AG-101 ("restart of AG-101")', () => {
    const warnings = auditSheet('Agitator AG-101 fails', [
      'TSHH-101 restart of AG-101',
    ]);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        kind: 'cause-ipl-common-cause',
        severity: 'error',
        tagOrFamily: 'AG-101',
      }),
    );
  });

  it('flags cause-IPL common cause when counted layer opens spare path of initiating-event compressor K-101 ("of K-101")', () => {
    const warnings = auditSheet('Compressor K-101 surge', [
      'XV-301 opens spare path of K-101',
    ]);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        kind: 'cause-ipl-common-cause',
        severity: 'error',
        tagOrFamily: 'K-101',
      }),
    );
  });

  it('flags cause-IPL common cause when counted layer trips initiating-event pump via "of the P-101 motor"', () => {
    const warnings = auditSheet('P-101 fails', [
      'FSL-101 low flow trip of the P-101 motor',
    ]);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        kind: 'cause-ipl-common-cause',
        severity: 'error',
        tagOrFamily: 'P-101',
      }),
    );
  });

  it('still shows no error for "PSV-101 relief on V-101" with "LSHH-103 trip closes inlet to V-101"', () => {
    const warnings = auditSheet('Feed upset', [
      'PSV-101 relief on V-101',
      'LSHH-103 trip closes inlet to V-101',
    ]);
    expect(warnings).toEqual([]);
  });

  it('keeps all rotating/agitation prefixes after "of" / "of the" while preserving location-preposition filtering elsewhere', () => {
    for (const prefix of ['P', 'PU', 'PUMP', 'K', 'CP', 'COMP', 'BL', 'FN', 'AG', 'MX']) {
      const tag = `${prefix}-101`;
      expect(extractSafeguardTags(`LSHH-101 trip of ${tag}`)).toEqual(['LSHH-101', tag]);
      expect(extractSafeguardTags(`LSHH-101 trip of the ${tag} motor`)).toEqual(['LSHH-101', tag]);
      // Still ignored after on / at / in
      expect(extractSafeguardTags(`XV-101 isolation at ${tag}`)).toEqual(['XV-101']);
      expect(extractSafeguardTags(`PSV-101 relief on ${tag}`)).toEqual(['PSV-101']);
      expect(extractSafeguardTags(`LAH-101 alarm in ${tag}`)).toEqual(['LAH-101']);
    }
    // Fixed equipment after "of" / "of the" is still ignored
    expect(extractSafeguardTags('PSH-301 switch of R-301')).toEqual(['PSH-301']);
    expect(extractSafeguardTags('PSH-301 switch of the V-101 drum')).toEqual(['PSH-301']);
  });
});

describe('independence justifications & unresolvedIndependenceWarnings', () => {
  it('marks duplicate-tag, shared-loop, and cause-IPL warnings resolved when lopa.independentNote is recorded', async () => {
    const tagsMod = await import('./tags');
    const unresolvedIndependenceWarnings = (tagsMod as Record<string, unknown>).unresolvedIndependenceWarnings as (
      ws: ReturnType<typeof auditLopaSheetTagIndependence>,
    ) => ReturnType<typeof auditLopaSheetTagIndependence>;
    expect(typeof unresolvedIndependenceWarnings).toBe('function');

    const make = (note1 = '', note2 = '') => {
      const records: Entry[] = [
        entry({
          id: 's1',
          kind: 'lopa',
          text: 'Overpressure',
          values: { [KEY.event]: 'Control valve fails open', [KEY.frequency]: '0.1' },
        }),
        entry({
          id: 'lay-1',
          kind: 'layer',
          parent: 's1',
          position: 1,
          text: 'Primary credit for PSV-101',
          values: { [KEY.pfd]: '0.01', ...(note1 ? { 'lopa.independentNote': note1 } : {}) },
        }),
        entry({
          id: 'lay-2',
          kind: 'layer',
          parent: 's1',
          position: 2,
          text: 'Backup relief PSV-101',
          values: { [KEY.pfd]: '0.01', ...(note2 ? { 'lopa.independentNote': note2 } : {}) },
        }),
      ];
      const entries = toEntries(records);
      const index = buildIndex(entries);
      return { entries, index, sheet: records[0]! };
    };

    // Without justification: open blocker
    const open = make();
    const openWarnings = auditLopaSheetTagIndependence(open.sheet, '', open.index);
    expect(openWarnings).toHaveLength(1);
    expect(openWarnings[0]!.resolved).toBe(false);
    expect(unresolvedIndependenceWarnings(openWarnings)).toHaveLength(1);

    // Whitespace-only note does NOT resolve warning
    const wsOnly = make('   ', '');
    expect(unresolvedIndependenceWarnings(auditLopaSheetTagIndependence(wsOnly.sheet, '', wsOnly.index))).toHaveLength(1);

    // Recording a non-empty justification on a flagged layer resolves the warning and carries audit trail
    const justified = make('', 'PSV-101B is a separate physical relief valve on secondary nozzle');
    const justifiedWarnings = auditLopaSheetTagIndependence(justified.sheet, '', justified.index);
    expect(justifiedWarnings).toHaveLength(1);
    expect(justifiedWarnings[0]!.resolved).toBe(true);
    expect(justifiedWarnings[0]!.justifications).toEqual([
      {
        layerId: 'lay-2',
        layerName: 'Backup relief PSV-101',
        note: 'PSV-101B is a separate physical relief valve on secondary nozzle',
      },
    ]);
    expect(unresolvedIndependenceWarnings(justifiedWarnings)).toHaveLength(0);
    // SCE register warningCount drops to 0 once justified
    const sce = buildSceRegister(justified.entries, justified.index).find((r) => r.tag === 'PSV-101');
    expect(sce?.warningCount).toBe(0);
  });

  it('requires justification on each layer with a cause-IPL common-cause warning and resolves shared-loop warnings', async () => {
    const { unresolvedIndependenceWarnings } = await import('./tags');
    const makeLoop = (note1 = '', note2 = '') => {
      const records: Entry[] = [
        entry({
          id: 's1',
          kind: 'lopa',
          text: 'Overfill',
          values: { [KEY.event]: 'LIC-101 controller fails', [KEY.frequency]: '0.1' },
        }),
        entry({
          id: 'i1',
          kind: 'layer',
          parent: 's1',
          position: 1,
          text: 'BPCS LT-101',
          values: { [KEY.pfd]: '0.1', ...(note1 ? { [KEY.independentNote]: note1 } : {}) },
        }),
        entry({
          id: 'i2',
          kind: 'layer',
          parent: 's1',
          position: 2,
          text: 'Alarm LAHH-101',
          values: { [KEY.pfd]: '0.1', ...(note2 ? { [KEY.independentNote]: note2 } : {}) },
        }),
      ];
      const entries = toEntries(records);
      return auditLopaSheetTagIndependence(records[0]!, '', buildIndex(entries));
    };

    // Initially 3 open warnings: 1 shared-loop + 2 cause-ipl-common-cause
    expect(unresolvedIndependenceWarnings(makeLoop())).toHaveLength(3);

    // Justifying only i1 resolves shared-loop (2 layers, 1 note) and i1's common-cause, leaving i2's common-cause open
    const oneNote = makeLoop('Separate transmitter tap');
    expect(unresolvedIndependenceWarnings(oneNote)).toHaveLength(1);
    expect(unresolvedIndependenceWarnings(oneNote)[0]!.layerIds).toEqual(['i2']);

    // Justifying both resolves all 3 warnings
    expect(unresolvedIndependenceWarnings(makeLoop('Separate transmitter tap', 'Dedicated radar switch'))).toHaveLength(0);
  });
});


