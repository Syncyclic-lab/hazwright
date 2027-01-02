import { describe, expect, it } from 'vitest';
import { HAZOP_ID, type HazopSetup } from '../study/hazop';
import { KEY, LOPA_ID, type LopaSetup } from '../study/lopa';
import { toEntries, type Entry } from '../study/model';
import { MATRIX_ID, type Matrix } from '../study/risk';
import { findOccurrences, makeSnippet, planReplace, searchStudy } from './search';
import { subrowRecords } from '../study/walk-fixture';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id,
  kind,
  parent: null,
  item: null,
  position: 0,
  text: '',
  detail: '',
  values: {},
  ...more,
});

function buildFixture() {
  const hazop: HazopSetup = {
    columns: [
      { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'owner', name: 'Owner', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      {
        id: 'phase',
        name: 'Phase',
        type: 'list',
        choices: [{ id: 'ch-start', name: 'Pump P-101 Startup' }],
        width: 'narrow',
        hidden: false,
        builtin: false,
      },
    ],
    nodeFields: [
      { id: 'pid', name: 'P&ID', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
    ],
    nodeTypes: [],
    guidewords: [],
    parameters: [],
  };

  const lopa: LopaSetup = {
    events: [],
    layers: [],
    modifiers: [],
    checks: [{ id: 'chk-ind', name: 'Independent' }],
    requireChecks: false,
    showModifiers: true,
    numbers: 'probability', looks: 'power',
    names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
    targets: {},
    columns: [{ id: 'note', name: 'Analyst note', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false }],
  };

  const matrix: Matrix = {
    severities: [{ id: 's1', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
    likelihoods: [{ id: 'l1', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 }],
    risks: [{ id: 'r1', name: 'High', color: '#cc0000', action: '' }],
    categories: [{ id: 'c1', name: 'People' }],
    stages: [{ id: 'before', name: 'Before' }],
    cells: [['r1']],
    severityOnRows: false,
    locked: false,
  };

  return toEntries([
    entry(HAZOP_ID, 'setup', { detail: JSON.stringify(hazop) }),
    entry(LOPA_ID, 'setup', { detail: JSON.stringify(lopa) }),
    entry(MATRIX_ID, 'setup', { detail: JSON.stringify(matrix) }),
    entry('n1', 'node', {
      position: 0,
      text: 'Feed pump P-101 (spare)',
      detail: 'Transfer feed using P-101 to vessel V-101',
      values: { 'col.pid': 'PID-P-101-A' },
    }),
    entry('d1', 'deviation', { parent: 'n1', position: 0, text: 'No flow from P-101' }),
    entry('c1', 'scenario', {
      parent: 'd1',
      position: 0,
      text: 'P-101 trips and P-101 seals overheat',
      detail: 'Release around P-101 casing',
      values: { 'col.owner': 'P-101 team', 'col.phase': 'ch-start' },
    }),
    entry('n2', 'node', { position: 1, text: 'Separator V-101', detail: 'Separate vapor and liquid' }),
    entry('d2', 'deviation', { parent: 'n2', position: 0, text: 'High level' }),
    entry('c2', 'scenario', {
      parent: 'd2',
      position: 0,
      text: 'Inlet control valve sticks open',
      detail: 'Liquid carryover downstream',
    }),
    entry('sg1', 'safeguard', { text: 'PSV-101 protecting P-101 discharge' }),
    entry('sg2', 'safeguard', { text: 'PSV-102 protecting P-101 discharge' }),
    entry('rec1', 'recommendation', { text: 'Inspect P-101 vibration alarm' }),
    entry('lnk1', 'link', { parent: 'c1', item: 'sg1', position: 0 }),
    entry('lnk2', 'link', { parent: 'c2', item: 'sg1', position: 0 }),
    entry('lnk3', 'link', { parent: 'c2', item: 'sg2', position: 1 }),
    entry('lnk4', 'link', { parent: 'c1', item: 'rec1', position: 1 }),
    entry('lopa1', 'lopa', {
      position: 0,
      text: 'LOPA for P-101 trip',
      detail: 'Overpressure of P-101 line',
      values: { [KEY.from]: 'c1', [KEY.event]: 'Pump P-101 seal failure', 'col.note': 'Check P-101 vendor curve' },
    }),
    entry('lay1', 'layer', { parent: 'lopa1', position: 0, text: 'P-101 trip switch', values: { [KEY.pfd]: '0.01' } }),
    entry('mod1', 'modifier', { parent: 'lopa1', position: 0, text: 'Operator near P-101', values: { [KEY.chance]: '0.1' } }),
  ]);
}

describe('findOccurrences and makeSnippet', () => {
  it('handles case sensitivity, whole words, and regex metacharacters', () => {
    expect(findOccurrences('Feed (spare) and (SPARE)', '(spare)', false, false)).toEqual([
      { start: 5, end: 12 },
      { start: 17, end: 24 },
    ]);
    expect(findOccurrences('Feed (spare) and (SPARE)', '(spare)', true, false)).toEqual([
      { start: 5, end: 12 },
    ]);
    expect(findOccurrences('PSV PSV-101 myPSV', 'PSV', false, true)).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
  });

  it('produces snippet offsets matching the highlighted substring', () => {
    const long =
      'Long introductory sentence explaining the operating mode of Feed Pump P-101 during abnormal startup conditions and shutdown.';
    const start = long.indexOf('P-101');
    const end = start + 5;
    const snippet = makeSnippet(long, start, end, 20);
    expect(snippet.text.slice(snippet.start, snippet.end)).toBe('P-101');
    expect(snippet.text.startsWith('…')).toBe(true);
    expect(snippet.text.endsWith('…')).toBe(true);
  });
});

describe('searchStudy', () => {
  it('finds matches across nodes, deviations, causes, consequences, items, custom columns, and LOPA', () => {
    const study = buildFixture();
    const matches = searchStudy(study, 'P-101');
    const kinds = new Set(matches.map((m) => m.kind));
    expect(kinds).toEqual(
      new Set([
        'node',
        'deviation',
        'cause',
        'consequence',
        'column',
        'safeguard',
        'recommendation',
        'lopa',
        'layer',
        'modifier',
      ]),
    );

    // Every snippet slice matches the query text.
    for (const m of matches) {
      expect(m.snippet.text.slice(m.snippet.start, m.snippet.end)).toBe('P-101');
    }

    // Shared safeguard is deduplicated once and flagged as affecting 2 causes.
    const sgMatches = matches.filter((m) => m.entryId === 'sg1');
    expect(sgMatches).toHaveLength(1);
    expect(sgMatches[0]).toMatchObject({
      shared: true,
      affectedCauses: 2,
      causeRefs: ['1.1.1', '2.1.1'],
      ref: 'S1',
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1', cell: 'add:safeguard:c1' },
    });

    // Pick-list column matches display text but is read-only (find only).
    const listMatch = matches.find((m) => m.fieldLabel === 'Phase');
    expect(listMatch?.replaceable).toBe(false);
    expect(listMatch?.readOnlyReason).toMatch(/Pick-list/i);

    // LOPA match targets the LOPA view with sheetId.
    const lopaMatch = matches.find((m) => m.kind === 'lopa' && m.fieldLabel === 'Initiating event');
    expect(lopaMatch?.target).toMatchObject({ view: 'lopa', sheetId: 'lopa1', nodeId: 'n1' });
  });

  it('supports area, kind, and nodeId filters (including shared items used in node 2)', () => {
    const study = buildFixture();
    const lopaOnly = searchStudy(study, 'P-101', { areas: ['lopa'] });
    expect(lopaOnly.length).toBeGreaterThan(0);
    expect(lopaOnly.every((m) => m.area === 'lopa')).toBe(true);

    const causeOnly = searchStudy(study, 'P-101', { kinds: ['cause'] });
    expect(causeOnly).toHaveLength(2); // P-101 appears twice in c1.text

    const node2 = searchStudy(study, 'P-101', { nodeId: 'n2' });
    // sg1 is linked to c2 in n2, and sg2 is linked to c2 in n2.
    expect(node2.map((m) => m.entryId).sort()).toEqual(['sg1', 'sg2']);
  });
});

describe('planReplace', () => {
  it('plans safe setText, merged setValues, and editItem actions without mutating pick-list columns', () => {
    const study = buildFixture();
    const matches = searchStudy(study, 'P-101');
    const plan = planReplace(matches, 'P-202', study);

    // Pick-list column must be skipped, not rewritten with raw text.
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]!.match.fieldLabel).toBe('Phase');

    // Never uses setText on safeguards or recommendations.
    expect(
      plan.actions.some((a) => a.do === 'setText' && (a.id === 'sg1' || a.id === 'sg2' || a.id === 'rec1')),
    ).toBe(false);

    // Two matches inside c1.text combine into ONE setText action with both occurrences replaced.
    const c1Action = plan.actions.find((a) => a.do === 'setText' && a.id === 'c1' && a.field === 'text');
    expect(c1Action).toEqual({
      do: 'setText',
      id: 'c1',
      field: 'text',
      value: 'P-202 trips and P-202 seals overheat',
    });

    // LOPA initiating event + custom column merge into one setValues action per sheet.
    const lopaValues = plan.actions.find((a) => a.do === 'setValues' && a.id === 'lopa1');
    expect(lopaValues).toEqual({
      do: 'setValues',
      id: 'lopa1',
      values: {
        [KEY.event]: 'Pump P-202 seal failure',
        'col.note': 'Check P-202 vendor curve',
      },
    });

    // Shared safeguard uses editItem with everywhere: true and reports warning.
    const sgAction = plan.actions.find((a) => a.do === 'editItem' && a.link === 'lnk1');
    expect(sgAction).toEqual({
      do: 'editItem',
      link: 'lnk1',
      text: 'PSV-101 protecting P-202 discharge',
      everywhere: true,
    });
    expect(plan.affectedSharedCount).toBe(1);
    expect(plan.warnings.some((w) => w.includes('1 shared item'))).toBe(true);
  });

  it('supports everywhere: false for single-cause replacement', () => {
    const study = buildFixture();
    const sgMatch = searchStudy(study, 'PSV-101');
    const plan = planReplace(sgMatch, 'PSV-999', study, { everywhere: false });
    expect(plan.actions).toEqual([
      { do: 'editItem', link: 'lnk1', text: 'PSV-999 protecting P-101 discharge', everywhere: false },
    ]);
    expect(plan.affectedSharedCount).toBe(0);
  });

  it('skips empty replacement on safeguards/recommendations to prevent silent unlinking', () => {
    const study = buildFixture();
    const matches = searchStudy(study, 'Inspect P-101 vibration alarm');
    const plan = planReplace(matches, '   ', study);
    expect(plan.actions).toHaveLength(0);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.warnings.some((w) => w.includes('unlink'))).toBe(true);
  });

  it('warns when a replacement merges two distinct safeguards into one wording', () => {
    const study = buildFixture();
    const matches = searchStudy(study, 'PSV-101');
    const plan = planReplace(matches, 'PSV-102', study);
    expect(plan.warnings.some((w) => w.includes('merge with existing safeguard'))).toBe(true);
  });

  it('searches and replaces sub-rows: cause once on cause id -> first scenario, consequences with 1.1.1a/b/c refs, cause-side vs scenario-side columns, LOPA ref, legacy fallback', () => {
    const hazop: HazopSetup = {
      columns: [
        { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
        { id: 'causeRef', name: 'Cause Tag', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
        { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
        { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
        { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
        { id: 'owner', name: 'Owner', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      ],
      nodeFields: [],
      nodeTypes: [],
      guidewords: [],
      parameters: [],
    };
    const records = subrowRecords().map((r) => {
      if (r.id === 'c1') return { ...r, values: { 'col.causeRef': 'TAG-LT-101' } };
      if (r.id === 's1b') return { ...r, values: { 'col.owner': 'Flare Team TAG-LT-101' } };
      return r;
    });
    const study = toEntries([
      entry(HAZOP_ID, 'setup', { detail: JSON.stringify(hazop) }),
      ...records,
      entry('lopa-s1b', 'lopa', { position: 0, text: 'Flare relief LOPA', values: { [KEY.from]: 's1b' } }),
    ]);

    // Cause wording hits ONCE on cause record c1 (not 3 times for s1a/s1b/s1c) and jumps to first scenario s1a.
    const causeHits = searchStudy(study, 'Level transmitter reads low', { kinds: ['cause'] });
    expect(causeHits).toHaveLength(1);
    expect(causeHits[0]).toMatchObject({
      entryId: 'c1',
      ref: '1.1.1',
      affectedCauses: 3,
      causeRefs: ['1.1.1a', '1.1.1b', '1.1.1c'],
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd1', scenarioId: 's1a', cell: 'c1:text' },
    });
    const plan = planReplace(causeHits, 'LT-101 reads low', study);
    expect(plan.actions).toEqual([{ do: 'setText', id: 'c1', field: 'text', value: 'LT-101 reads low' }]);

    // Consequence hits per scenario with 1.1.1a / 1.1.1b / 1.1.1c and 1.1.2 (single consequence) and 1.2.1 (legacy).
    const flareHits = searchStudy(study, 'flare', { kinds: ['consequence'] });
    expect(flareHits).toHaveLength(1);
    expect(flareHits[0]).toMatchObject({ entryId: 's1b', ref: '1.1.1b', target: { scenarioId: 's1b', cell: 's1b:detail' } });

    const overfillHits = searchStudy(study, 'Drum overfills', { kinds: ['consequence'] });
    expect(overfillHits.map((m) => [m.entryId, m.ref])).toEqual([
      ['s1a', '1.1.1a'],
      ['s2', '1.1.2'],
    ]);

    const legacyHits = searchStudy(study, 'Legacy');
    expect(legacyHits.map((m) => [m.kind, m.entryId, m.ref])).toEqual([
      ['cause', 'l1', '1.2.1'],
      ['consequence', 'l1', '1.2.1'],
    ]);

    // Cause-side custom column (causeRef) hits on c1 -> jumps to s1a; scenario-side column (owner) hits on s1b -> ref 1.1.1b.
    const colHits = searchStudy(study, 'TAG-LT-101', { kinds: ['column'] });
    expect(colHits).toHaveLength(2);
    expect(colHits[0]).toMatchObject({ entryId: 'c1', ref: '1.1.1', fieldLabel: 'Cause Tag', target: { scenarioId: 's1a', cell: 'c1:col:causeRef' } });
    expect(colHits[1]).toMatchObject({ entryId: 's1b', ref: '1.1.1b', fieldLabel: 'Owner', target: { scenarioId: 's1b', cell: 's1b:col:owner' } });

    // LOPA sheet pointing at sub-row s1b displays ref 1.1.1b in its context.
    const lopaHits = searchStudy(study, 'Flare relief LOPA', { areas: ['lopa'] });
    expect(lopaHits).toHaveLength(1);
    expect(lopaHits[0]?.context).toContain('1.1.1b');
    expect(lopaHits[0]?.causeRefs).toEqual(['1.1.1b']);
  });
});
