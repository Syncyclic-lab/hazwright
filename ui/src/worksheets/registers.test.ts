import { describe, expect, it } from 'vitest';
import { KEY, LOPA_ID, type LopaSetup } from '../study/lopa';
import { toEntries, type Entry } from '../study/model';
import {
  buildRegisters,
  filterRecommendations,
  filterSafeguards,
  filterScenarios,
  sortRecommendations,
  sortSafeguards,
  sortScenarios,
} from './registers';
import { DETAILS_ID, nodeKey } from '../study/report';
import { read } from '../reports/report-content';
import { MATRIX_ID, type Matrix } from '../study/risk';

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
  const matrix: Matrix = {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
      { id: 's2', code: '2', name: 'Moderate', description: '', byCategory: {}, perYear: null },
      { id: 's3', code: '3', name: 'Major', description: '', byCategory: {}, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
      { id: 'l2', code: 'B', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 },
      { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
    ],
    risks: [
      { id: 'low', name: 'Low', color: '#22aa22', action: '' },
      { id: 'med', name: 'Medium', color: '#ddaa00', action: '' },
      { id: 'high', name: 'High', color: '#cc0000', action: '' },
    ],
    categories: [{ id: 'cat', name: 'People' }],
    stages: [
      { id: 'before', name: 'Before' },
      { id: 'after', name: 'After' },
    ],
    cells: [
      ['low', 'low', 'med'],
      ['low', 'med', 'high'],
      ['med', 'high', 'high'],
    ],
    severityOnRows: false,
    locked: false,
  };

  const lopa: LopaSetup = {
    events: [],
    layers: [],
    modifiers: [],
    checks: [{ id: 'ind', name: 'Independent' }],
    requireChecks: true,
    showModifiers: true,
    numbers: 'probability', looks: 'power',
    names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
    targets: { s3: 1e-4, s2: 1e-3, s1: 1e-2 },
    columns: [],
  };

  return toEntries([
    entry(MATRIX_ID, 'setup', { detail: JSON.stringify(matrix) }),
    entry(LOPA_ID, 'setup', { detail: JSON.stringify(lopa) }),
    entry(DETAILS_ID, 'setup', { detail: JSON.stringify({ [nodeKey('n3')]: 'out' }) }),

    // Node 1 (included)
    entry('n1', 'node', { position: 0, text: 'Feed drum' }),
    entry('d1', 'deviation', { parent: 'n1', position: 0, text: 'High level' }),
    entry('c1', 'scenario', {
      parent: 'd1',
      position: 0,
      text: 'Level control valve fails open',
      detail: 'Overfill and spill',
      values: {
        'risk.before.l': 'l3',
        'risk.before.s.cat': 's3', // 3C High
        'risk.after.l': 'l2',
        'risk.after.s.cat': 's2', // 2B Medium
      },
    }),
    entry('c2', 'scenario', {
      parent: 'd1',
      position: 1,
      text: 'Bypass left open',
      detail: 'High level alarm sounds',
      values: {
        'risk.before.l': 'l2',
        'risk.before.s.cat': 's3', // 3B High (lower likelihood than c1)
      },
    }),

    // Node 2 (included)
    entry('n2', 'node', { position: 1, text: 'Reactor' }),
    entry('d2', 'deviation', { parent: 'n2', position: 0, text: 'High pressure' }),
    entry('c3', 'scenario', {
      parent: 'd2',
      position: 0,
      text: 'Cooling water loss',
      detail: 'Runaway reaction',
      values: {
        'risk.before.l': 'l1',
        'risk.before.s.cat': 's2', // 2A Low
      },
    }),
    entry('c4', 'scenario', {
      parent: 'd2',
      position: 1,
      text: 'Instrument air failure',
      detail: 'Unrated draft cause',
    }),

    // Node 3 (excluded from report)
    entry('n3', 'node', { position: 2, text: 'Utility flare' }),
    entry('d3', 'deviation', { parent: 'n3', position: 0, text: 'Low flow' }),
    entry('c5', 'scenario', { parent: 'd3', position: 0, text: 'Pilot flame out' }),

    // Safeguards & Recommendations
    entry('sg1', 'safeguard', { text: 'BPCS high level alarm' }),
    entry('sg2', 'safeguard', { text: 'PSV-201 relief valve' }),
    entry('sg3', 'safeguard', { text: 'Flare knock-out drum' }),
    entry('rec1', 'recommendation', {
      text: 'Add independent LSHH trip',
      values: { owner: 'I&E', priority: 'P1' },
    }),
    entry('rec2', 'recommendation', { text: 'Update operating procedure' }),

    entry('l_c1_sg1', 'link', { parent: 'c1', item: 'sg1', position: 0 }),
    entry('l_c1_sg2', 'link', { parent: 'c1', item: 'sg2', position: 1 }),
    entry('l_c2_sg1', 'link', { parent: 'c2', item: 'sg1', position: 0 }),
    entry('l_c3_sg1', 'link', { parent: 'c3', item: 'sg1', position: 0 }),
    entry('l_c5_sg3', 'link', { parent: 'c5', item: 'sg3', position: 0 }),

    entry('l_c1_rec1', 'link', { parent: 'c1', item: 'rec1', position: 2 }),
    entry('l_c2_rec1', 'link', { parent: 'c2', item: 'rec1', position: 1 }),
    entry('l_c3_rec2', 'link', { parent: 'c3', item: 'rec2', position: 1 }),

    // LOPA sheet 1: short (gap 10x) -> credits sg1 via KEY.from, does NOT list sg2
    entry('lopa1', 'lopa', {
      position: 0,
      text: 'Feed drum overfill',
      values: { [KEY.from]: 'c1', [KEY.event]: 'Valve fails open', [KEY.frequency]: '0.01', [KEY.severity]: 's3' },
    }),
    entry('lay1', 'layer', {
      parent: 'lopa1',
      position: 0,
      text: 'BPCS high level alarm',
      values: { [KEY.from]: 'sg1', [KEY.pfd]: '0.1', [KEY.check('ind')]: '1' },
    }),

    // LOPA sheet 2: met -> credits sg1 by wording match (no KEY.from) -> triggers common-cause reuse across 2 LOPA sheets!
    entry('lopa2', 'lopa', {
      position: 1,
      text: 'Reactor cooling loss',
      values: { [KEY.from]: 'c3', [KEY.event]: 'CW pump trip', [KEY.frequency]: '0.01', [KEY.severity]: 's2' },
    }),
    entry('lay2', 'layer', {
      parent: 'lopa2',
      position: 0,
      text: '  bpcs high level ALARM ',
      values: { [KEY.pfd]: '0.1', [KEY.check('ind')]: '1' },
    }),
  ]);
}

describe('buildRegisters numbering matches report-content.ts', () => {
  it('assigns identical cause, safeguard, and recommendation refs for included nodes', () => {
    const study = buildFixture();
    const reportStudy = read(study, 'Test', '2026-12-29');
    const reg = buildRegisters(study);

    // Causes in report
    for (const [causeId, expectedRef] of reportStudy.refs.entries()) {
      const row = reg.scenarios.find((s) => s.causeId === causeId);
      expect(row?.ref).toBe(expectedRef);
      expect(row?.inReport).toBe(true);
    }

    // Excluded node still appears with inReport: false
    const excluded = reg.scenarios.find((s) => s.causeId === 'c5');
    expect(excluded?.ref).toBe('3.1.1');
    expect(excluded?.inReport).toBe(false);

    // Safeguard & Recommendation refs match report-content.ts exactly
    for (const [itemId, info] of reportStudy.items.entries()) {
      if (info.ref.startsWith('S')) {
        expect(reg.safeguards.find((s) => s.itemId === itemId)?.ref).toBe(info.ref);
      } else {
        expect(reg.recommendations.find((r) => r.itemId === itemId)?.ref).toBe(info.ref);
      }
    }
  });
});

describe('Recommendation Register', () => {
  it('shows the number a recommendation had before the import, in a column of its own', () => {
    const entries = new Map(buildFixture());
    const rec = [...entries.values()].find((e) => e.text === 'Add independent LSHH trip')!;
    entries.set(rec.id, { ...rec, values: { ...rec.values, 'rec.previous_number': '14' } });
    const reg = buildRegisters(entries);
    expect(reg.recommendationCustomColumns).toContainEqual({ key: 'rec.previous_number', label: 'Previous number' });
    expect(reg.recommendations.find((r) => r.ref === 'R1')!.customFields['rec.previous_number']).toBe('14');
  });

  it('aggregates linked causes, worst before/after risk, LOPA gaps, and custom columns', () => {
    const reg = buildRegisters(buildFixture());
    const r1 = reg.recommendations.find((r) => r.ref === 'R1')!;
    expect(r1.text).toBe('Add independent LSHH trip');
    expect(r1.causes.map((c) => c.ref)).toEqual(['1.1.1', '1.1.2']);
    expect(r1.shared).toBe(true);
    expect(r1.worstBefore?.label).toBe('3C High');
    expect(r1.worstAfter?.label).toBe('2B Medium');
    expect(r1.hasLopaGap).toBe(true);
    expect(r1.lopaGaps[0]?.gapFactor).toBe(10);
    expect(r1.customFields).toEqual({ owner: 'I&E', priority: 'P1' });
    expect(reg.recommendationCustomColumns.map((c) => c.key)).toEqual(['owner', 'priority']);

    // Filter & sort
    expect(filterRecommendations(reg.recommendations, { lopaGapOnly: true }).map((r) => r.ref)).toEqual(['R1']);
    expect(filterRecommendations(reg.recommendations, { sharedOnly: true }).map((r) => r.ref)).toEqual(['R1']);
    expect(filterRecommendations(reg.recommendations, { search: 'procedure' }).map((r) => r.ref)).toEqual(['R2']);
    expect(sortRecommendations(reg.recommendations, 'worstBefore', 'desc').map((r) => r.ref)).toEqual(['R1', 'R2']);
  });
});

describe('Safeguard / IPL Register', () => {
  it('counts LOPA sheets, tracks unlisted safeguards, and flags common-cause reuse', () => {
    const reg = buildRegisters(buildFixture());
    const s1 = reg.safeguards.find((s) => s.ref === 'S1')!;
    expect(s1.countedSheetCount).toBe(2);
    expect(s1.reuseScope).toBe('both');
    expect(s1.commonCauseWarning).toMatch(/2 LOPA sheets/);
    expect(s1.commonCauseWarning).toMatch(/3 HAZOP causes/);

    const s2 = reg.safeguards.find((s) => s.ref === 'S2')!;
    expect(s2.countedSheetCount).toBe(0);
    expect(s2.reuseScope).toBe('none');
    expect(s2.unlistedOnLopa.map((u) => u.sheetNumber)).toEqual([1]);

    // Filter & sort
    expect(filterSafeguards(reg.safeguards, { warningsOnly: true }).map((s) => s.ref)).toEqual(['S1']);
    expect(filterSafeguards(reg.safeguards, { lopaCountedOnly: true }).map((s) => s.ref)).toEqual(['S1']);
    expect(filterSafeguards(reg.safeguards, { inReportOnly: true }).map((s) => s.ref)).toEqual(['S1', 'S2']);
    expect(sortSafeguards(reg.safeguards, 'countedLopa', 'desc').map((s) => s.ref)).toEqual(['S1', 'S2', 'S3']);
  });
});

describe('High-Risk Scenarios Register', () => {
  it('sorts worst-first by risk rank, severity, then likelihood, keeping unrated at bottom', () => {
    const reg = buildRegisters(buildFixture());
    // c1 (3C High) > c2 (3B High) > c3 (2A Low) > unrated (c4, c5)
    expect(reg.scenarios.map((s) => s.ref)).toEqual(['1.1.1', '1.1.2', '2.1.1', '2.1.2', '3.1.1']);

    // Asc still puts unrated rows last
    expect(sortScenarios(reg.scenarios, 'rank', 'asc', 'before').map((s) => s.ref)).toEqual([
      '2.1.1',
      '1.1.2',
      '1.1.1',
      '2.1.2',
      '3.1.1',
    ]);

    // Filters
    expect(filterScenarios(reg.scenarios, { riskId: 'high', stageId: 'before' }).map((s) => s.ref)).toEqual([
      '1.1.1',
      '1.1.2',
    ]);
    expect(filterScenarios(reg.scenarios, { riskId: 'unrated', stageId: 'before', inReportOnly: true }).map((s) => s.ref)).toEqual([
      '2.1.2',
    ]);
    expect(filterScenarios(reg.scenarios, { missingRec: true, inReportOnly: true }).map((s) => s.ref)).toEqual([
      '2.1.2',
    ]);
    expect(filterScenarios(reg.scenarios, { missingLopa: true, nodeId: 'n1' }).map((s) => s.ref)).toEqual(['1.1.2']);
    expect(filterScenarios(reg.scenarios, { hasLopaGap: true }).map((s) => s.ref)).toEqual(['1.1.1']);
  });

  it('ignores untouched blank causes so refs stay aligned with report-content.ts (#5)', () => {
    const study = buildFixture();
    study.set('c-blank', entry('c-blank', 'scenario', { parent: 'd1', position: -1, text: '  ', detail: '' }));
    const reg = buildRegisters(study);
    const reportStudy = read(study, 'Test', '2026-12-29');
    expect(reg.scenarios.find((s) => s.causeId === 'c-blank')).toBeUndefined();
    expect(reg.scenarios.find((s) => s.causeId === 'c1')?.ref).toBe('1.1.1');
    expect(reportStudy.refs.get('c1')).toBe('1.1.1');
  });

  it('walks deviation > cause > scenario with 1.1.1a/b/c refs, cause wording from parent cause, and legacy fallback', async () => {
    const { subrowStudy } = await import('../study/walk-fixture');
    const study = subrowStudy([
      entry('lopa-b', 'lopa', {
        text: 'Flare lift LOPA',
        values: { [KEY.from]: 's1b', [KEY.event]: 'Level transmitter reads low', [KEY.frequency]: '0.1', [KEY.severity]: 's3' },
      }),
    ]);
    const reg = buildRegisters(study);

    expect(reg.causeCount).toBe(3);
    expect(reg.consequenceCount).toBe(5);
    const byRef = sortScenarios(reg.scenarios, 'ref', 'asc');
    expect(byRef.map((s) => [s.ref, s.cause, s.consequence])).toEqual([
      ['1.1.1a', 'Level transmitter reads low', 'Drum overfills'],
      ['1.1.1b', 'Level transmitter reads low', 'Relief valve lifts to flare'],
      ['1.1.1c', 'Level transmitter reads low', 'Liquid carry-over to compressor'],
      ['1.1.2', 'Outlet valve fails closed', 'Drum overfills'],
      ['1.2.1', 'Legacy cause wording', 'Legacy consequence'],
    ]);
    // LOPA linked to s1b resolves ref 1.1.1b
    expect(byRef.find((s) => s.causeId === 's1b')?.hasLopa).toBe(true);
    // Safeguard g2 is shared across s1a & s1b of the SAME cause c1 -> NOT a cross-cause reuse warning (A27)
    const s2 = reg.safeguards.find((s) => s.itemId === 'g2')!;
    expect(s2.causes.map((c) => c.ref)).toEqual(['1.1.1a', '1.1.1b']);
    expect(s2.distinctCauseCount).toBe(1);
    expect(s2.reuseScope).toBe('none');
    expect(s2.commonCauseWarning).toBeNull();
    // Recommendation r1 is linked to s1c with ref 1.1.1c and cause wording from c1, defaults to Open status
    const r1 = reg.recommendations.find((r) => r.itemId === 'r1')!;
    expect(r1.causes[0]?.ref).toBe('1.1.1c');
    expect(r1.causes[0]?.text).toBe('Level transmitter reads low');
    expect(r1.effectiveStatus).toBe('Open');
  });

  it('filters High-Risk Scenarios strictly to matrix ranks requiring action and computes risk-based target days (A27)', () => {
    const study = buildFixture();
    const reg = buildRegisters(study);
    const highOnly = filterScenarios(reg.scenarios, { highRiskOnly: true });
    expect(highOnly.length).toBe(reg.highRiskScenarioCount);
    expect(highOnly.length).toBeLessThan(reg.scenarios.length);
    expect(highOnly.every((s) => s.isHighRisk)).toBe(true);
    // Recommendations default to 'Open' when status is unset and can be filtered by status
    expect(reg.recommendations.every((r) => r.effectiveStatus.length > 0)).toBe(true);
    const openRecs = filterRecommendations(reg.recommendations, { status: 'Open' });
    expect(openRecs.length).toBeGreaterThan(0);
  });

  it('renders recommendation column with rec-col, content-sized reg-fit columns, and Reword in reg-wording (Item D)', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { RegistersScreen } = await import('./RegistersScreen');
    const study = buildFixture();
    const html = renderToStaticMarkup(
      createElement(RegistersScreen, {
        entries: study,
        initialTab: 'recommendations',
        onJump: () => {},
        onEditItem: () => {},
        onUpdateTracking: () => {},
      }),
    );
    expect(html).toContain('<th class="rec-col"');
    expect(html).toContain('<td class="reg-wide rec-col"');
    expect(html).toContain('class="reg-fit"');
    expect(html).toContain('class="reg-fit reg-track-cell"');
    expect(html).toContain('class="reg-wording"');
    expect(html).toContain('reg-reword-btn');
  });

  it('reports Check independence on LOPA gap pills while a tag independence warning is open, then restores Target met once justified', () => {
    const study = buildFixture();
    // Add a duplicate PSV-202 layer on lopa2 (which currently meets target with 0.1 * 0.01 = 1e-3 <= 1e-3)
    study.set(
      'lay2',
      entry('lay2', 'layer', {
        parent: 'lopa2',
        position: 0,
        text: 'Primary PSV-202',
        values: { [KEY.pfd]: '0.1', [KEY.check('ind')]: 'true' },
      }),
    );
    study.set(
      'lay2b',
      entry('lay2b', 'layer', {
        parent: 'lopa2',
        position: 1,
        text: 'Backup PSV-202',
        values: { [KEY.pfd]: '0.1', [KEY.check('ind')]: 'true' },
      }),
    );

    const openReg = buildRegisters(study);
    const openPill = openReg.scenarios.find((s) => s.causeId === 'c3')?.lopaSheets[0];
    expect(openPill?.state).toBe('check');
    expect(openPill?.shortAnswer).toBe('Check independence');

    // Recording justification restores Target met
    const lay2b = study.get('lay2b')!;
    const resolvedStudy = new Map(study);
    resolvedStudy.set('lay2b', {
      ...lay2b,
      values: { ...lay2b.values, 'lopa.independentNote': 'Separate physical relief valve' },
    });
    const resolvedReg = buildRegisters(resolvedStudy);
    const resolvedPill = resolvedReg.scenarios.find((s) => s.causeId === 'c3')?.lopaSheets[0];
    expect(resolvedPill?.state).toBe('met');
    expect(resolvedPill?.shortAnswer).toBe('Target met');
  });
});

