import { describe, expect, it } from 'vitest';
import type { HazopSetup } from '../study/hazop';
import { KEY as LOPA_KEY, type LopaSetup } from '../study/lopa';
import { buildIndex, toEntries, type Entry } from '../study/model';
import { auditStudy, deviationOverviews, filterFindings, groupFindings, healthLabel, isOperatorOrAlarmLayer, mentionsBpcs, qualitySentences, qualitySummaryText, qualityTone, ruleSummaryCounts, type Finding } from './quality';
import { parseQualityConfig } from './quality-rules';
import { statesNoCause } from '../study/no-cause';
import { DEVIATION_STATUS_KEY, deviationStatusOf, isDeviationResolved } from '../study/deviation-status';
import { likelihoodKey, severityKey, type Matrix } from '../study/risk';

const MATRIX: Matrix = {
  severities: [
    { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
    { id: 's2', code: '2', name: 'Moderate', description: '', byCategory: {}, perYear: null },
    { id: 's3', code: '3', name: 'Major', description: '', byCategory: {}, perYear: null },
  ],
  likelihoods: [
    { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 1e-4 },
    { id: 'l2', code: 'B', name: 'Possible', description: '', byCategory: {}, perYear: 1e-2 },
    { id: 'l3', code: 'C', name: 'Frequent', description: '', byCategory: {}, perYear: 1e-1 },
  ],
  risks: [
    { id: 'r1', name: 'Low', color: '#00ff00', action: '' },
    { id: 'r2', name: 'Medium', color: '#ffff00', action: '' },
    { id: 'r3', name: 'High', color: '#ff0000', action: '' },
  ],
  categories: [{ id: 'safety', name: 'Safety' }],
  stages: [
    { id: 'before', name: 'Before safeguards' },
    { id: 'after', name: 'After safeguards' },
  ],
  cells: [
    ['r1', 'r1', 'r2'], // l1
    ['r1', 'r2', 'r3'], // l2
    ['r2', 'r3', 'r3'], // l3
  ],
  severityOnRows: false,
  locked: false,
};

const HAZOP: HazopSetup = {
  columns: [
    { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    {
      id: 'recommendations',
      name: 'Recommendations',
      type: 'text',
      choices: [],
      width: 'normal',
      hidden: false,
      builtin: true,
    },
  ],
  nodeFields: [],
  nodeTypes: [],
  guidewords: [],
  parameters: [],
};

const REVIEW_COLUMN = {
  id: 'review',
  name: 'Review',
  type: 'list' as const,
  choices: [
    { id: 'valid', name: 'Still valid' },
    { id: 'changed', name: 'Changed' },
  ],
  width: 'narrow' as const,
  hidden: false,
  builtin: false,
};

const LOPA: LopaSetup = {
  events: [],
  layers: [],
  modifiers: [],
  checks: [{ id: 'indep', name: 'Independent' }],
  requireChecks: true,
  showModifiers: true,
  numbers: 'probability', looks: 'power',
  names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
  targets: { s1: 1e-2, s2: 1e-3, s3: 1e-4 },
  columns: [],
};

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id,
  kind,
  parent: null,
  item: null,
  position: 0,
  text: id,
  detail: '',
  values: {},
  ...more,
});

const setups = (hazop: HazopSetup = HAZOP, matrix: Matrix = MATRIX, lopa: LopaSetup = LOPA): Entry[] => [
  entry('setup:matrix', 'setup', { detail: JSON.stringify(matrix) }),
  entry('setup:hazop', 'setup', { detail: JSON.stringify(hazop) }),
  entry('setup:lopa', 'setup', { detail: JSON.stringify(lopa) }),
];

const rated = (beforeL: string, beforeS: string, afterL: string, afterS: string): Record<string, string> => ({
  [likelihoodKey('before')]: beforeL,
  [severityKey('before', 'safety')]: beforeS,
  [likelihoodKey('after')]: afterL,
  [severityKey('after', 'safety')]: afterS,
});

const audit = (records: Entry[]) => {
  const entries = toEntries(records);
  return auditStudy(entries, buildIndex(entries));
};

describe('deviation status helpers', () => {
  it('normalizes missing or unknown values to empty string', () => {
    expect(deviationStatusOf({ values: {} })).toBe('');
    expect(deviationStatusOf({ values: { [DEVIATION_STATUS_KEY]: 'bogus' } })).toBe('');
    expect(deviationStatusOf({ values: { [DEVIATION_STATUS_KEY]: 'reviewed-none' } })).toBe('reviewed-none');
    expect(deviationStatusOf({ values: { [DEVIATION_STATUS_KEY]: 'not-applicable' } })).toBe('not-applicable');
    expect(isDeviationResolved({ values: {} })).toBe(false);
    expect(isDeviationResolved({ values: { [DEVIATION_STATUS_KEY]: 'reviewed-none' } })).toBe(true);
    expect(isDeviationResolved({ values: { [DEVIATION_STATUS_KEY]: 'not-applicable' } })).toBe(true);
  });

  it('lists deviations in study order with cause counts and status', () => {
    const entries = toEntries([
      ...setups(),
      entry('n1', 'node', { text: 'Feed pump', position: 1 }),
      entry('d1', 'deviation', { parent: 'n1', text: 'No flow', position: 1 }),
      entry('d2', 'deviation', {
        parent: 'n1',
        text: 'Reverse flow',
        position: 2,
        values: { [DEVIATION_STATUS_KEY]: 'not-applicable' },
      }),
      entry('c1', 'scenario', { parent: 'd1', text: 'Suction valve shut', detail: 'Pump cavitates' }),
    ]);
    expect(deviationOverviews(buildIndex(entries))).toEqual([
      { nodeId: 'n1', nodeName: 'Feed pump', deviationId: 'd1', deviationName: 'No flow', causeCount: 1, consequenceCount: 1, status: '', state: 'done' },
      {
        nodeId: 'n1',
        nodeName: 'Feed pump',
        deviationId: 'd2',
        deviationName: 'Reverse flow',
        causeCount: 0,
        consequenceCount: 0,
        status: 'not-applicable',
        state: 'done',
      },
    ]);
  });
});

describe('auditStudy baseline cases', () => {
  it('returns clean result for an empty study', () => {
    const result = audit(setups());
    expect(result.findings).toEqual([]);
    expect(result.counts).toEqual({
      total: 0,
      error: 0,
      warning: 0,
      info: 0,
      byCategory: { hazop: 0, risk: 0, lopa: 0, revalidation: 0 },
    });
    expect(result.health.score).toBe(100);
    expect(healthLabel(result.health.score, result.counts)).toBe('Healthy');
    expect(qualitySummaryText(result)).toBe('Nothing to check yet');
    expect(qualityTone(result)).toBe('none');
  });

  it('returns zero findings for a complete, compliant study', () => {
    const result = audit([
      ...setups({ ...HAZOP, columns: [...HAZOP.columns, REVIEW_COLUMN] }),
      entry('n1', 'node', { text: 'Reactor' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High pressure' }),
      entry('d2', 'deviation', {
        parent: 'n1',
        text: 'Low temperature',
        values: { [DEVIATION_STATUS_KEY]: 'reviewed-none' },
      }),
      entry('d3', 'deviation', {
        parent: 'n1',
        text: 'Reverse flow',
        values: { [DEVIATION_STATUS_KEY]: 'not-applicable' },
      }),
      entry('sg1', 'safeguard', { text: 'PSV-101' }),
      entry('rec1', 'recommendation', { text: 'Add independent pressure switch', values: { owner: 'Dana', dueDate: '2027-03-01' } }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Blocked outlet',
        detail: 'Vessel overpressure',
        values: { ...rated('l3', 's3', 'l1', 's3'), 'col.review': 'valid' },
      }),
      entry('lk-sg', 'link', { parent: 'c1', item: 'sg1' }),
      entry('lk-rec', 'link', { parent: 'c1', item: 'rec1' }),
      entry('lopa1', 'lopa', {
        text: 'Blocked outlet LOPA',
        values: { [LOPA_KEY.from]: 'c1', [LOPA_KEY.event]: 'Manual valve closed', [LOPA_KEY.frequency]: '0.01', [LOPA_KEY.severity]: 's3' },
      }),
      entry('lay1', 'layer', {
        parent: 'lopa1',
        text: 'PSV-101',
        values: { [LOPA_KEY.from]: 'sg1', [LOPA_KEY.pfd]: '0.01', [LOPA_KEY.check('indep')]: 'yes' },
      }),
    ]);

    expect(result.findings).toEqual([]);
    expect(result.health).toMatchObject({
      nodes: 1,
      deviations: 3,
      deviationsWithCauses: 1,
      deviationsResolved: 2,
      deviationsEmpty: 0,
      causes: 1,
      causesWithConsequence: 1,
      causesFullyRated: 1,
      lopaSheets: 1,
      lopaMet: 1,
      lopaShort: 0,
      lopaIncomplete: 0,
      score: 100,
    });
  });
});

describe('the counts read as sentences and add up', () => {
  const said = (records: Entry[]) => qualitySentences(audit([...setups(), ...records]).health).map((s) => `${s.total}: ${s.parts}`);

  it('splits deviations and consequences into parts that make the whole', () => {
    expect(
      said([
        entry('n1', 'node', { text: 'Drum' }),
        entry('d1', 'deviation', { parent: 'n1', text: 'High level', position: 0 }),
        entry('d2', 'deviation', { parent: 'n1', text: 'Low level', position: 1 }),
        entry('d3', 'deviation', { parent: 'n1', text: 'No flow', position: 2 }),
        entry('c1', 'cause', { parent: 'd1', text: 'Valve shuts' }),
        entry('s1', 'scenario', { parent: 'c1', detail: 'Overfills', values: rated('l1', 's1', 'l1', 's1'), position: 0 }),
        entry('s2', 'scenario', { parent: 'c1', detail: 'Lifts', values: { [severityKey('before', 'safety')]: 's2' }, position: 1 }),
        entry('s3', 'scenario', { parent: 'c1', detail: 'Carries over', values: { [likelihoodKey('after')]: 'l1' }, position: 2 }),
        entry('c2', 'cause', { parent: 'd2', text: 'Pump stops' }),
        entry('s4', 'scenario', { parent: 'c2' }),
      ]),
    ).toEqual([
      '3 deviations: 1 done, 1 started, 1 not started',
      '4 consequences: 1 rated, 2 partly rated, 1 not rated',
      '0 LOPA sheets: none yet',
    ]);
  });

  it('a study with only untouched deviations has nothing to check yet, and is not green', () => {
    const result = audit([...setups(), entry('n1', 'node', { text: 'Drum' }), entry('d1', 'deviation', { parent: 'n1', text: 'High level' })]);
    expect(qualitySummaryText(result)).toBe('Nothing to check yet');
    expect(qualityTone(result)).toBe('none');
    expect(qualitySentences(result.health)[0]).toEqual({ total: '1 deviation', parts: '1 not started', complete: false });
  });
});

describe('HAZOP, risk, and revalidation rules', () => {
  it('flags untouched empty deviations and ignores resolved ones', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Separator' }),
      entry('d-empty', 'deviation', { parent: 'n1', text: 'No flow' }),
      entry('d-reviewed', 'deviation', {
        parent: 'n1',
        text: 'Less flow',
        values: { [DEVIATION_STATUS_KEY]: 'reviewed-none' },
      }),
      entry('d-na', 'deviation', {
        parent: 'n1',
        text: 'Reverse flow',
        values: { [DEVIATION_STATUS_KEY]: 'not-applicable' },
      }),
    ]);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      rule: 'empty-deviation',
      severity: 'info',
      category: 'hazop',
      location: 'Separator · No flow',
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd-empty' },
    });
  });

  it('flags a rated cause missing its consequence, and a half-entered rating, with cell jump targets', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Column' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Level transmitter drift',
        detail: '',
        values: { [severityKey('before', 'safety')]: 's2' }, // missing likelihood for before; after is wholly blank, which is not a finding
      }),
    ]);

    const byRule = (rule: string) => result.findings.filter((f) => f.rule === rule);
    expect(byRule('missing-consequence')).toHaveLength(1);
    expect(byRule('missing-consequence')[0]).toMatchObject({
      severity: 'warning',
      category: 'hazop',
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1', cell: 'c1:detail' },
    });

    const missingRisks = byRule('missing-risk');
    expect(missingRisks).toHaveLength(1);
    expect(missingRisks[0]?.detail).toContain('missing likelihood');
    expect(missingRisks[0]?.target.cell).toBe('c1:col:risk:before');
  });

  it('flags after-safeguards risk higher than before-safeguards risk as an error', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Tank' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High pressure' }),
      entry('rec1', 'recommendation', { text: 'Fix rating' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Thermal expansion',
        detail: 'Minor weep',
        values: rated('l1', 's1', 'l2', 's2'), // Low -> Medium
      }),
      entry('lk-rec', 'link', { parent: 'c1', item: 'rec1' }),
    ]);

    const increased = result.findings.filter((f) => f.rule === 'risk-increased');
    expect(increased).toHaveLength(1);
    expect(increased[0]).toMatchObject({
      severity: 'error',
      category: 'risk',
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1', cell: 'c1:col:risk:after' },
    });
  });

  it('flags high/highest-rank causes with neither recommendation nor LOPA sheet', () => {
    const customMatrix: Matrix = {
      ...MATRIX,
      risks: [
        { id: 'r1', name: 'A', color: '#00ff00', action: '' },
        { id: 'r2', name: 'B', color: '#ffff00', action: '' },
        { id: 'r3', name: 'C', color: '#ff0000', action: '' }, // highest rank, custom name
      ],
    };

    const result = audit([
      ...setups(HAZOP, customMatrix),
      entry('n1', 'node', { text: 'Reactor' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'Runaway' }),
      entry('c-open', 'scenario', {
        parent: 'd1',
        text: 'Cooling loss',
        detail: 'Rupture',
        values: rated('l3', 's3', 'l2', 's3'), // r3 after
      }),
      entry('c-rec', 'scenario', {
        parent: 'd1',
        text: 'Catalyst overdose',
        detail: 'Rupture',
        values: rated('l3', 's3', 'l2', 's3'),
      }),
      entry('rec1', 'recommendation', { text: 'Add quench' }),
      entry('lk-rec', 'link', { parent: 'c-rec', item: 'rec1' }),
      entry('c-mitigated', 'scenario', {
        parent: 'd1',
        text: 'Agitator stop',
        detail: 'Overheat',
        values: rated('l3', 's3', 'l1', 's1'), // drops to A (Low) after safeguards
      }),
    ]);

    const highFindings = result.findings.filter((f) => f.rule === 'high-risk-unmitigated');
    expect(highFindings).toHaveLength(1);
    expect(highFindings[0]).toMatchObject({
      severity: 'error',
      category: 'risk',
      target: {
        view: 'hazop',
        nodeId: 'n1',
        deviationId: 'd1',
        scenarioId: 'c-open',
        cell: 'add:recommendation:c-open',
      },
    });
  });

  it('flags unreviewed rows only when a review column exists', () => {
    const baseRecords = [
      entry('n1', 'node', { text: 'Header' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'Low pressure' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Compressor trip',
        detail: 'Loss of feed',
        values: rated('l1', 's1', 'l1', 's1'),
      }),
      entry('c2', 'scenario', {
        parent: 'd1',
        text: 'Valve sticks',
        detail: 'Low feed',
        values: { ...rated('l1', 's1', 'l1', 's1'), 'col.review': 'valid' },
      }),
    ];

    expect(audit([...setups(HAZOP), ...baseRecords]).findings.filter((f) => f.rule === 'unreviewed-row')).toEqual([]);

    const withReview = audit([...setups({ ...HAZOP, columns: [...HAZOP.columns, REVIEW_COLUMN] }), ...baseRecords]);
    const unreviewed = withReview.findings.filter((f) => f.rule === 'unreviewed-row');
    expect(unreviewed).toHaveLength(1);
    expect(unreviewed[0]).toMatchObject({
      severity: 'warning',
      category: 'revalidation',
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1', cell: 'c1:col:review' },
    });
  });

  it('flags a half-entered rating in any of 3+ stages, and not a stage left wholly blank', () => {
    const threeStageMatrix: Matrix = {
      ...MATRIX,
      stages: [
        { id: 'before', name: 'Initial' },
        { id: 'after', name: 'Mitigated' },
        { id: 'target', name: 'Post-recommendation' },
      ],
    };

    const result = audit([
      ...setups(HAZOP, threeStageMatrix),
      entry('n1', 'node', { text: 'Pump' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'Deadhead' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Discharge valve closed',
        detail: 'Seal failure',
        values: {
          [likelihoodKey('before')]: 'l2',
          [severityKey('before', 'safety')]: 's2',
          [likelihoodKey('after')]: 'l1', // partial: missing severity
          // target completely unrated: not a finding
        },
      }),
    ]);

    const missingRisks = result.findings.filter((f) => f.rule === 'missing-risk');
    expect(missingRisks).toHaveLength(1);
    expect(missingRisks[0]).toMatchObject({
      severity: 'warning',
      category: 'risk',
      target: { view: 'hazop', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1', cell: 'c1:col:risk:after' },
    });
    expect(missingRisks[0]?.detail).toContain('missing severity');
  });

  it('flags missing-safeguard for rated causes with zero safeguards, and never for an unrated one', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Separator' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High pressure' }),
      entry('sg1', 'safeguard', { text: 'PSV-101' }),
      entry('c-with-cons', 'scenario', {
        parent: 'd1',
        text: 'Blocked outlet',
        detail: 'Overpressure',
      }),
      entry('c-rated-only', 'scenario', {
        parent: 'd1',
        text: 'Control valve fails open',
        detail: '',
        values: rated('l2', 's2', 'l1', 's2'),
      }),
      entry('c-bare', 'scenario', {
        parent: 'd1',
        text: 'Draft cause only',
        detail: '',
      }),
      entry('c-protected', 'scenario', {
        parent: 'd1',
        text: 'Thermal expansion',
        detail: 'Minor weep',
        values: rated('l1', 's1', 'l1', 's1'),
      }),
      entry('lk-sg', 'link', { parent: 'c-protected', item: 'sg1' }),
    ]);

    const missingSg = result.findings.filter((f) => f.rule === 'missing-safeguard');
    expect(missingSg).toHaveLength(1);
    expect(missingSg.map((f) => f.target.scenarioId)).toEqual(['c-rated-only']);
    // The owner's default: a row with no rating raises nothing, whatever else it holds or lacks.
    expect(result.findings.filter((f) => f.target.scenarioId === 'c-with-cons' || f.target.scenarioId === 'c-bare')).toEqual([]);
    expect(missingSg[0]).toMatchObject({
      severity: 'warning',
      category: 'hazop',
      location: 'Separator · High pressure',
      target: {
        view: 'hazop',
        nodeId: 'n1',
        deviationId: 'd1',
        scenarioId: 'c-rated-only',
        cell: 'add:safeguard:c-rated-only',
      },
    });
  });

  it('flags orphan, empty, and dangling recommendations while allowing valid linked recommendations', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Reactor' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High temperature' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Cooling water loss',
        detail: 'Runaway',
        values: rated('l2', 's2', 'l1', 's2'),
      }),
      entry('sg1', 'safeguard', { text: 'TI-101 alarm' }),
      entry('lk-sg', 'link', { parent: 'c1', item: 'sg1' }),
      entry('rec-valid', 'recommendation', { text: 'Install redundant cooling pump' }),
      entry('lk-valid', 'link', { parent: 'c1', item: 'rec-valid' }),
      entry('rec-orphan', 'recommendation', { text: 'Review relief valve sizing' }),
      entry('rec-orphan-empty', 'recommendation', { text: '   ' }),
      entry('rec-dangling', 'recommendation', { text: 'Verify interlock trip point' }),
      entry('lk-dangling', 'link', { parent: 'deleted-scenario', item: 'rec-dangling' }),
      entry('rec-empty-linked', 'recommendation', { text: '' }),
      entry('lk-empty', 'link', { parent: 'c1', item: 'rec-empty-linked' }),
    ]);

    const orphanFindings = result.findings.filter((f) => f.rule === 'orphan-recommendation');
    expect(orphanFindings).toHaveLength(4);
    expect(orphanFindings.every((f) => f.severity === 'warning' && f.category === 'hazop')).toBe(true);
    expect(orphanFindings.find((f) => f.id === 'orphan-recommendation:rec-orphan')?.detail).toContain(
      'Review relief valve sizing',
    );
    expect(orphanFindings.find((f) => f.id === 'orphan-recommendation:rec-orphan-empty')?.title).toContain('Empty');
    expect(orphanFindings.find((f) => f.id === 'orphan-recommendation:dangling:rec-dangling')?.detail).toContain(
      'deleted or missing cause',
    );
    expect(orphanFindings.find((f) => f.id === 'orphan-recommendation:empty:rec-empty-linked')).toMatchObject({
      location: 'Reactor · High temperature',
      target: {
        view: 'hazop',
        nodeId: 'n1',
        deviationId: 'd1',
        scenarioId: 'c1',
        cell: 'add:recommendation:c1',
      },
    });
    expect(orphanFindings.some((f) => f.id.includes('rec-valid'))).toBe(false);
  });
});

describe('HAZOP-LOPA consistency and CCPS/IEC 61511 rules', () => {
  it('flags unlisted safeguards added on the linked HAZOP cause', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Boiler' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High pressure' }),
      entry('sg1', 'safeguard', { text: 'PSV-1' }),
      entry('sg2', 'safeguard', { text: 'High pressure cutout' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Firing runaway',
        detail: 'Overpressure',
        values: rated('l2', 's3', 'l1', 's2'),
      }),
      entry('lk1', 'link', { parent: 'c1', item: 'sg1' }),
      entry('lk2', 'link', { parent: 'c1', item: 'sg2' }),
      entry('lopa1', 'lopa', {
        text: 'Boiler overpressure',
        values: { [LOPA_KEY.from]: 'c1', [LOPA_KEY.frequency]: '0.01', [LOPA_KEY.severity]: 's3', [LOPA_KEY.event]: 'Fuel valve sticks' },
      }),
      entry('lay1', 'layer', {
        parent: 'lopa1',
        text: 'PSV-1',
        values: { [LOPA_KEY.from]: 'sg1', [LOPA_KEY.pfd]: '0.01', [LOPA_KEY.check('indep')]: 'yes' },
      }),
    ]);

    const unlistedFindings = result.findings.filter((f) => f.rule === 'lopa-unlisted-safeguard');
    expect(unlistedFindings).toHaveLength(1);
    expect(unlistedFindings[0]).toMatchObject({
      severity: 'warning',
      category: 'lopa',
      target: { view: 'lopa', sheetId: 'lopa1', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1' },
    });
    expect(unlistedFindings[0]?.detail).toContain('High pressure cutout');
  });

  it('flags severity mismatch between HAZOP cause and LOPA sheet', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Vessel' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High pressure' }),
      entry('c1', 'scenario', {
        parent: 'd1',
        text: 'Blocked vent',
        detail: 'Rupture',
        values: rated('l2', 's3', 'l1', 's2'),
      }),
      entry('lopa1', 'lopa', {
        text: 'Blocked vent LOPA',
        values: { [LOPA_KEY.from]: 'c1', [LOPA_KEY.frequency]: '0.001', [LOPA_KEY.severity]: 's2' },
      }),
    ]);

    const mismatch = result.findings.filter((f) => f.rule === 'lopa-severity-mismatch');
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]).toMatchObject({
      severity: 'error',
      category: 'lopa',
      target: { view: 'lopa', sheetId: 'lopa1', nodeId: 'n1', deviationId: 'd1', scenarioId: 'c1' },
    });
    expect(mismatch[0]?.detail).toContain('3 Major');
    expect(mismatch[0]?.detail).toContain('2 Moderate');
  });

  it('flags short (error) and incomplete (warning) LOPA sheets lacking a recommendation', () => {
    const records = [
      ...setups(),
      entry('n1', 'node', { text: 'Reactor' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High temp' }),
      entry('c-short', 'scenario', {
        parent: 'd1',
        text: 'Coolant loss',
        detail: 'Overheat',
        values: rated('l2', 's3', 'l1', 's2'),
      }),
      entry('c-inc', 'scenario', {
        parent: 'd1',
        text: 'Heater failure',
        detail: 'Overheat',
        values: rated('l2', 's3', 'l1', 's2'),
      }),
      entry('c-has-rec', 'scenario', {
        parent: 'd1',
        text: 'Fouling',
        detail: 'Overheat',
        values: rated('l2', 's3', 'l1', 's2'),
      }),
      entry('rec1', 'recommendation', { text: 'Add SIF' }),
      entry('lk-rec', 'link', { parent: 'c-has-rec', item: 'rec1' }),
      entry('lopa-short', 'lopa', {
        text: 'Short sheet',
        values: { [LOPA_KEY.from]: 'c-short', [LOPA_KEY.frequency]: '0.1', [LOPA_KEY.severity]: 's3' },
      }),
      entry('lopa-inc', 'lopa', {
        text: 'Incomplete sheet',
        values: { [LOPA_KEY.from]: 'c-inc', [LOPA_KEY.frequency]: '', [LOPA_KEY.severity]: 's3' },
      }),
      entry('lopa-ok', 'lopa', {
        text: 'Short with rec',
        values: { [LOPA_KEY.from]: 'c-has-rec', [LOPA_KEY.frequency]: '0.1', [LOPA_KEY.severity]: 's3' },
      }),
    ];

    const noRec = audit(records).findings.filter((f) => f.rule === 'lopa-no-recommendation');
    expect(noRec).toHaveLength(2);
    expect(noRec.find((f) => f.target.sheetId === 'lopa-short')).toMatchObject({
      severity: 'error',
      target: { view: 'hazop', scenarioId: 'c-short', cell: 'add:recommendation:c-short' },
    });
    expect(noRec.find((f) => f.target.sheetId === 'lopa-inc')).toMatchObject({
      severity: 'warning',
      target: { view: 'hazop', scenarioId: 'c-inc', cell: 'add:recommendation:c-inc' },
    });
  });

  it('detects BPCS double-counting (initiator+layer and >1 layer) without flagging SIS or uncounted layers', () => {
    expect(mentionsBpcs('BPCS pressure loop fails')).toBe(true);
    expect(mentionsBpcs('DCS control valve sticks open')).toBe(true);
    expect(mentionsBpcs('Safety PLC high pressure trip')).toBe(false);
    expect(mentionsBpcs('SIS-101 shutdown')).toBe(false);
    expect(mentionsBpcs('Generic PLC trip')).toBe(true);

    const result = audit([
      ...setups(),
      entry('lopa-both', 'lopa', {
        text: 'BPCS bad sheet',
        values: { [LOPA_KEY.event]: 'BPCS level controller fails', [LOPA_KEY.frequency]: '0.1', [LOPA_KEY.severity]: 's2' },
      }),
      entry('lay-b1', 'layer', {
        parent: 'lopa-both',
        text: 'LIC-101 control loop',
        values: { [LOPA_KEY.pfd]: '0.1', [LOPA_KEY.check('indep')]: 'yes' },
      }),
      entry('lay-b2', 'layer', {
        parent: 'lopa-both',
        text: 'DCS flow control',
        values: { [LOPA_KEY.pfd]: '0.1', [LOPA_KEY.check('indep')]: 'yes' },
      }),
      entry('lopa-clean', 'lopa', {
        text: 'Independent sheet',
        values: { [LOPA_KEY.event]: 'Pump seal rupture', [LOPA_KEY.frequency]: '0.01', [LOPA_KEY.severity]: 's2' },
      }),
      entry('lay-sis', 'layer', {
        parent: 'lopa-clean',
        text: 'Safety PLC trip (SIS-1)',
        values: { [LOPA_KEY.pfd]: '0.01', [LOPA_KEY.check('indep')]: 'yes' },
      }),
      entry('lay-uncounted', 'layer', {
        parent: 'lopa-clean',
        text: 'BPCS backup loop',
        values: { [LOPA_KEY.pfd]: '0.1' }, // missing indep check
      }),
      entry('lay-ok-bpcs', 'layer', {
        parent: 'lopa-clean',
        text: 'BPCS primary loop',
        values: { [LOPA_KEY.pfd]: '0.1', [LOPA_KEY.check('indep')]: 'yes' },
      }),
    ]);

    const bpcsFindings = result.findings.filter((f) => f.rule === 'lopa-bpcs-double-count');
    expect(bpcsFindings).toHaveLength(2);
    expect(bpcsFindings.every((f) => f.severity === 'error' && f.target.sheetId === 'lopa-both')).toBe(true);
    expect(bpcsFindings.some((f) => f.id.includes(':ie:'))).toBe(true);
    expect(bpcsFindings.some((f) => f.id.includes(':multi:'))).toBe(true);
  });

  it('flags aggressive operator/alarm PFD (< 0.1) only on counted operator/alarm layers', () => {
    expect(isOperatorOrAlarmLayer('High level alarm with operator action')).toBe(true);
    expect(isOperatorOrAlarmLayer('Operator manual shutdown')).toBe(true);
    expect(isOperatorOrAlarmLayer('Relief valve PSV-202')).toBe(false);

    const result = audit([
      ...setups(),
      entry('lopa1', 'lopa', {
        text: 'Alarm audit',
        values: { [LOPA_KEY.event]: 'Valve failure', [LOPA_KEY.frequency]: '0.1', [LOPA_KEY.severity]: 's3' },
      }),
      entry('lay-bad', 'layer', {
        parent: 'lopa1',
        text: 'Operator responds to PAH',
        values: { [LOPA_KEY.pfd]: '0.01', [LOPA_KEY.check('indep')]: 'yes' },
      }),
      entry('lay-floor', 'layer', {
        parent: 'lopa1',
        text: 'High level alarm',
        values: { [LOPA_KEY.pfd]: '1/10', [LOPA_KEY.check('indep')]: 'yes' },
      }),
      entry('lay-psv', 'layer', {
        parent: 'lopa1',
        text: 'PSV-101 relief valve',
        values: { [LOPA_KEY.pfd]: '0.01', [LOPA_KEY.check('indep')]: 'yes' },
      }),
      entry('lay-uncounted', 'layer', {
        parent: 'lopa1',
        text: 'Operator manual action',
        values: { [LOPA_KEY.pfd]: '0.001' }, // missing indep check
      }),
    ]);

    const alarmFindings = result.findings.filter((f) => f.rule === 'lopa-aggressive-alarm-pfd');
    expect(alarmFindings).toHaveLength(1);
    expect(alarmFindings[0]).toMatchObject({
      severity: 'warning',
      category: 'lopa',
      target: { view: 'lopa', sheetId: 'lopa1', cell: `lay-bad:${LOPA_KEY.pfd}` },
    });
  });

  it('flags lopa-unchecked-ipl when layers fail required IPL checks or lack a valid PFD/RRF', () => {
    const iplSetup: LopaSetup = {
      ...LOPA,
      checks: [
        { id: 'indep', name: 'Independent' },
        { id: 'audit', name: 'Auditable' },
        { id: 'dep', name: 'Dependable' },
        { id: 'spec', name: 'Specific' },
      ],
      requireChecks: true,
    };

    const result = audit([
      ...setups(HAZOP, MATRIX, iplSetup),
      entry('lopa1', 'lopa', {
        text: 'Overpressure LOPA',
        values: { [LOPA_KEY.event]: 'Blocked outlet', [LOPA_KEY.frequency]: '0.1', [LOPA_KEY.severity]: 's3' },
      }),
      entry('lay-valid', 'layer', {
        parent: 'lopa1',
        text: 'PSV-101',
        values: {
          [LOPA_KEY.pfd]: '0.01',
          [LOPA_KEY.check('indep')]: 'yes',
          [LOPA_KEY.check('audit')]: 'yes',
          [LOPA_KEY.check('dep')]: 'yes',
          [LOPA_KEY.check('spec')]: 'yes',
        },
      }),
      entry('lay-unchecked', 'layer', {
        parent: 'lopa1',
        text: 'High pressure interlock',
        values: {
          [LOPA_KEY.pfd]: '0.01',
          [LOPA_KEY.check('indep')]: 'yes',
          [LOPA_KEY.check('spec')]: 'yes',
          // missing audit and dep
        },
      }),
      entry('lay-no-pfd', 'layer', {
        parent: 'lopa1',
        text: 'Rupture disc',
        values: {
          [LOPA_KEY.pfd]: '',
          [LOPA_KEY.check('indep')]: 'yes',
          [LOPA_KEY.check('audit')]: 'yes',
          [LOPA_KEY.check('dep')]: 'yes',
          [LOPA_KEY.check('spec')]: 'yes',
        },
      }),
      entry('lay-bad-pfd', 'layer', {
        parent: 'lopa1',
        text: 'Check valve',
        values: {
          [LOPA_KEY.pfd]: '2.5', // invalid PFD (> 1)
          [LOPA_KEY.check('indep')]: 'yes',
          [LOPA_KEY.check('audit')]: 'yes',
          [LOPA_KEY.check('dep')]: 'yes',
          [LOPA_KEY.check('spec')]: 'yes',
        },
      }),
    ]);

    const unchecked = result.findings.filter((f) => f.rule === 'lopa-unchecked-ipl');
    expect(unchecked).toHaveLength(3);
    expect(unchecked.every((f) => f.severity === 'warning' && f.category === 'lopa')).toBe(true);
    expect(unchecked.some((f) => f.id.includes('lay-valid'))).toBe(false);

    const checkFail = unchecked.find((f) => f.id.includes('lay-unchecked'));
    expect(checkFail).toMatchObject({
      target: { view: 'lopa', sheetId: 'lopa1', cell: `lay-unchecked:${LOPA_KEY.pfd}` },
    });
    expect(checkFail?.detail).toContain('Not answered: Auditable, Dependable');

    const noPfd = unchecked.find((f) => f.id.includes('lay-no-pfd'));
    expect(noPfd?.detail).toContain('No PFD yet');

    const badPfd = unchecked.find((f) => f.id.includes('lay-bad-pfd'));
    expect(badPfd?.detail).toContain('between 0 and 1');

    // Negative case: when requireChecks is false and PFD is valid, no unchecked IPL findings
    const relaxedSetup: LopaSetup = { ...iplSetup, requireChecks: false };
    const relaxedResult = audit([
      ...setups(HAZOP, MATRIX, relaxedSetup),
      entry('lopa2', 'lopa', {
        text: 'Relaxed LOPA',
        values: { [LOPA_KEY.event]: 'Valve failure', [LOPA_KEY.frequency]: '0.01', [LOPA_KEY.severity]: 's2' },
      }),
      entry('lay-ok', 'layer', {
        parent: 'lopa2',
        text: 'PSV-202',
        values: { [LOPA_KEY.pfd]: '0.01' },
      }),
    ]);
    expect(relaxedResult.findings.filter((f) => f.rule === 'lopa-unchecked-ipl')).toEqual([]);
  });
});

describe('sorting, summary text, and filtering', () => {
  it('sorts errors before warnings before info and filters accurately', () => {
    const result = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Feed drum' }),
      entry('d-empty', 'deviation', { parent: 'n1', text: 'Low level' }), // info
      entry('d-high', 'deviation', { parent: 'n1', text: 'High pressure' }),
      entry('sg1', 'safeguard', { text: 'PSV-101' }),
      entry('c1', 'scenario', {
        parent: 'd-high',
        text: 'Blocked discharge',
        detail: '', // warning: missing consequence
        values: rated('l3', 's3', 'l2', 's3'), // error: high-risk-unmitigated
      }),
      entry('lk-sg', 'link', { parent: 'c1', item: 'sg1' }),
    ]);

    expect(result.findings.map((f) => f.severity)).toEqual(['error', 'warning', 'info']);
    expect(result.counts).toMatchObject({ total: 3, error: 1, warning: 1, info: 1 });
    expect(qualitySummaryText(result)).toBe('Quality: 1 error, 1 warning, 1 info');
    expect(healthLabel(result.health.score, result.counts)).toBe('Action required');

    expect(filterFindings(result.findings, { severity: 'warning' })).toHaveLength(1);
    expect(filterFindings(result.findings, { category: 'risk' })).toHaveLength(1);
    expect(filterFindings(result.findings, { rule: 'empty-deviation' })).toHaveLength(1);
    expect(filterFindings(result.findings, { query: 'discharge' })).toHaveLength(2);
    expect(filterFindings(result.findings, { severity: 'error', query: 'nonexistent' })).toEqual([]);

    expect(ruleSummaryCounts(result.findings)).toEqual([
      { rule: 'high-risk-unmitigated', severity: 'error', count: 1, label: '1 high-risk consequence needing action' },
      { rule: 'missing-consequence', severity: 'warning', count: 1, label: '1 rated row with no consequence' },
      { rule: 'empty-deviation', severity: 'info', count: 1, label: '1 untouched deviation' },
    ]);
  });

  it('ignores untouched blank causes in auditStudy and deviationOverviews (#5)', () => {
    const records = [
      ...setups(),
      entry('n1', 'node', { text: 'Separator' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('c-blank', 'scenario', { parent: 'd1', text: '   ', detail: '' }),
    ];
    const entries = toEntries(records);
    const index = buildIndex(entries);
    const result = auditStudy(entries, index);
    expect(result.health.causes).toBe(0);
    expect(result.health.deviationsEmpty).toBe(1);
    expect(result.findings.map((f) => f.rule)).toEqual(['empty-deviation']);
    expect(deviationOverviews(index, entries)[0]?.causeCount).toBe(0);
  });
});

describe('multi-consequence cause sub-rows', () => {
  it('counts 1 cause with 3 consequences without flagging duplicate causes, and checks ratings/safeguards per consequence', () => {
    const records = [
      ...setups(),
      entry('n1', 'node', { text: 'Feed drum' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('c1', 'cause', { parent: 'd1', text: 'Level transmitter reads low', position: 0 }),
      entry('s1a', 'scenario', { parent: 'c1', text: '', detail: 'Drum overfills', position: 0, values: rated('l2', 's2', 'l1', 's2') }),
      entry('s1b', 'scenario', { parent: 'c1', text: '', detail: 'Relief valve lifts to flare', position: 1, values: rated('l3', 's3', 'l2', 's3') }),
      entry('s1c', 'scenario', { parent: 'c1', text: '', detail: 'Liquid carry-over to compressor', position: 2, values: rated('l2', 's2', 'l1', 's2') }),
      // Blank cause should be ignored
      entry('c-blank', 'cause', { parent: 'd1', text: '', position: 1 }),
      entry('s-blank', 'scenario', { parent: 'c-blank', text: '', detail: '', position: 0 }),
      entry('sg1', 'safeguard', { text: 'High level alarm' }),
      entry('lk1', 'link', { parent: 's1a', item: 'sg1' }),
      entry('lk2', 'link', { parent: 's1b', item: 'sg1' }),
      entry('lk3', 'link', { parent: 's1c', item: 'sg1' }),
      // LOPA sheet linked to s1b (high-risk sub-row) that is short and has no rec
      entry('lopa1', 'lopa', {
        text: 'Flare lift LOPA',
        values: { [LOPA_KEY.from]: 's1b', [LOPA_KEY.event]: 'Level transmitter reads low', [LOPA_KEY.frequency]: '0.1', [LOPA_KEY.severity]: 's3' },
      }),
      entry('lay1', 'layer', {
        parent: 'lopa1',
        text: 'High level alarm',
        values: { [LOPA_KEY.from]: 'sg1', [LOPA_KEY.pfd]: '0.1', [LOPA_KEY.check('indep')]: 'yes' },
      }),
    ];
    const entries = toEntries(records);
    const index = buildIndex(entries);
    const res = auditStudy(entries, index);

    expect(res.health.causes).toBe(1);
    expect(res.health.consequences).toBe(3);
    expect(res.health.consequencesFullyRated).toBe(3);
    expect(res.health.causesFullyRated).toBe(1);
    // Must NEVER flag a single cause with 3 consequences as repeated-cause
    expect(res.findings.filter((f) => f.rule === 'repeated-cause')).toEqual([]);
    // LOPA finding reads cause wording from parent cause record, not empty scenario.text
    const lopaNoRec = res.findings.find((f) => f.rule === 'lopa-no-recommendation');
    expect(lopaNoRec?.detail).toContain('Level transmitter reads low');
    expect(lopaNoRec?.detail).toContain('Relief valve lifts to flare');
    // Deviation overview tracks both counts
    expect(deviationOverviews(index, entries)).toEqual([
      { nodeId: 'n1', nodeName: 'Feed drum', deviationId: 'd1', deviationName: 'High level', causeCount: 1, consequenceCount: 3, status: '', state: 'done' },
    ]);
  });

  it('flags two separate cause records with identical wording as repeated-cause (info)', () => {
    const res = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Feed drum' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('c1', 'cause', { parent: 'd1', text: 'Level transmitter reads low', position: 0 }),
      entry('s1', 'scenario', { parent: 'c1', text: '', detail: 'Drum overfills', values: rated('l2', 's2', 'l1', 's2') }),
      entry('c2', 'cause', { parent: 'd1', text: '  level transmitter reads low ', position: 1 }),
      entry('s2', 'scenario', { parent: 'c2', text: '', detail: 'Relief valve lifts', values: rated('l2', 's2', 'l1', 's2') }),
      entry('sg1', 'safeguard', { text: 'High level alarm' }),
      entry('lk1', 'link', { parent: 's1', item: 'sg1' }),
      entry('lk2', 'link', { parent: 's2', item: 'sg1' }),
    ]);

    expect(res.health.causes).toBe(2);
    expect(res.health.consequences).toBe(2);
    const dup = res.findings.filter((f) => f.rule === 'repeated-cause');
    expect(dup).toHaveLength(1);
    expect(dup[0]?.severity).toBe('info');
    expect(dup[0]?.detail.toLowerCase()).toContain('level transmitter reads low');
  });
});

describe('Gate 4 — Matrix-driven quality checks & customizable rules (A25, A26)', () => {
  it('enforces Risk Matrix requiresRecommendation, requiresLopa, and requiresOwnerDueDate flags (A25)', () => {
    const customMatrix: Matrix = {
      ...MATRIX,
      risks: [
        { id: 'r1', name: 'Low', color: '#22c55e', action: '', requiresRecommendation: false, requiresLopa: false, requiresOwnerDueDate: false },
        { id: 'r2', name: 'Medium', color: '#eab308', action: '', requiresRecommendation: true, requiresLopa: false, requiresOwnerDueDate: true, suggestedDueDays: 180 },
        { id: 'r3', name: 'High', color: '#ef4444', action: '', requiresRecommendation: true, requiresLopa: true, requiresOwnerDueDate: true, suggestedDueDays: 60 },
      ],
    };
    const res = audit([
      entry('setup:matrix', 'setup', { detail: JSON.stringify(customMatrix) }),
      entry('setup:hazop', 'setup', { detail: JSON.stringify({ columns: [], nodeFields: [], nodeTypes: [] }) }),
      entry('n1', 'node', { text: 'Reactor' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High temperature' }),
      entry('c1', 'cause', { parent: 'd1', text: 'Cooling water fails' }),
      // Medium after-risk without recommendation -> flagged because Medium has requiresRecommendation=true
      entry('s1', 'scenario', { parent: 'c1', detail: 'Off-spec product', values: rated('l2', 's2', 'l2', 's2') }),
      // High after-risk with recommendation (missing owner/due) and no LOPA -> flagged for matrix-requires-lopa + missing-owner-due
      entry('s2', 'scenario', { parent: 'c1', detail: 'Runaway reaction', values: rated('l3', 's3', 'l2', 's3') }),
      entry('sg1', 'safeguard', { text: 'High temp alarm' }),
      entry('rec1', 'recommendation', { text: 'Add independent quench trip' }),
      entry('lk1', 'link', { parent: 's1', item: 'sg1' }),
      entry('lk2', 'link', { parent: 's2', item: 'sg1' }),
      entry('lk3', 'link', { parent: 's2', item: 'rec1' }),
    ]);

    expect(res.findings.some((f) => f.rule === 'high-risk-unmitigated' && f.target.scenarioId === 's1')).toBe(true);
    expect(res.findings.some((f) => f.rule === 'matrix-requires-lopa' && f.target.scenarioId === 's2')).toBe(true);
    expect(res.findings.some((f) => f.rule === 'missing-owner-due' && f.target.itemId === 'rec1')).toBe(true);
  });

  it('opens the register on the box that is empty, and never calls a study-level recommendation an orphan', () => {
    const due = (values: Record<string, string>) => audit([...setups(), entry('r1', 'recommendation', { text: 'Write a startup procedure', values: { 'rec.level': 'study', ...values } })]).findings;
    expect(due({}).map((f) => [f.rule, f.location, f.target])).toEqual([['missing-owner-due', 'Study-level', { view: 'registers', itemId: 'r1', field: 'owner' }]]);
    expect(due({ owner: 'Operations' }).map((f) => f.target.field)).toEqual(['dueDate']);
    expect(due({ owner: 'Operations', dueDate: '2030-01-01' })).toEqual([]);
  });

  it('supports disabling built-in rules, Simple Rules, and safe sandboxed Formula Rules with trust gating (A26)', async () => {
    const { QUALITY_CONFIG_ID, validateFormula } = await import('./quality-rules');
    expect(validateFormula('severityCode >= 3 && !hasLopa && safeguardCount < 2')).toBeNull();
    expect(validateFormula('severityCode >=')).not.toBeNull();

    const qualityCfg = {
      disabledBuiltins: ['missing-safeguard'],
      rules: [
        {
          id: 'simple-1',
          name: 'Major scenarios need 2 safeguards',
          enabled: true,
          severity: 'warning',
          category: 'risk',
          mode: 'simple',
          whenField: 'severityCode',
          whenOp: 'gte',
          whenValue: '3',
          requireTarget: 'safeguard',
          requireMinCount: 2,
          message: 'Add a second independent safeguard.',
        },
        {
          id: 'formula-1',
          name: 'Runaway needs LOPA',
          enabled: true,
          severity: 'error',
          category: 'lopa',
          mode: 'formula',
          expression: 'consequence.includes("runaway") && !hasLopa',
          message: 'Runaway consequence must be evaluated in LOPA.',
        },
      ],
    };

    const records = [
      ...setups(),
      entry(QUALITY_CONFIG_ID, 'setup', { detail: JSON.stringify(qualityCfg) }),
      entry('n1', 'node', { text: 'Reactor' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High temperature' }),
      entry('c1', 'cause', { parent: 'd1', text: 'Cooling fails' }),
      entry('s1', 'scenario', { parent: 'c1', detail: 'Thermal runaway', values: rated('l3', 's3', 'l1', 's3') }),
      entry('rec1', 'recommendation', { text: 'Install quench' }),
      entry('lk1', 'link', { parent: 's1', item: 'rec1' }),
    ];
    const entries = toEntries(records);
    const index = buildIndex(entries);

    // With allowFormulas = false, built-in disable & simple rule apply, formula rule is paused
    const paused = auditStudy(entries, index, false);
    expect(paused.findings.some((f) => f.rule === 'missing-safeguard')).toBe(false);
    expect(paused.findings.some((f) => f.customRuleId === 'simple-1')).toBe(true);
    expect(paused.findings.some((f) => f.customRuleId === 'formula-1')).toBe(false);

    // With allowFormulas = true, formula rule also triggers
    const approved = auditStudy(entries, index, true);
    expect(approved.findings.some((f) => f.customRuleId === 'formula-1')).toBe(true);
  });

  it('filters out bulk empty-deviation noise when hideBulkNoise is enabled (Audit-3 M6)', () => {
    const res = audit([
      ...setups(),
      entry('n1', 'node', { text: 'Feed drum' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('d2', 'deviation', { parent: 'n1', text: 'Empty deviation' }),
      entry('c1', 'cause', { parent: 'd1', text: 'Level transmitter stuck' }),
      // Rated scenario without safeguard or consequence
      entry('s1', 'scenario', { parent: 'c1', detail: '', values: rated('l1', 's1', 'l1', 's1') }),
    ]);

    const all = filterFindings(res.findings, {});
    expect(all.some((f) => f.rule === 'empty-deviation')).toBe(true);
    expect(all.some((f) => f.rule === 'missing-consequence')).toBe(true);

    const focused = filterFindings(res.findings, { hideBulkNoise: true });
    expect(focused.some((f) => f.rule === 'empty-deviation')).toBe(false);
    expect(focused.some((f) => f.rule === 'missing-consequence')).toBe(true);

    // Explicit rule filter overrides hideBulkNoise so clicking a rule pill always works
    const explicit = filterFindings(res.findings, { hideBulkNoise: true, rule: 'empty-deviation' });
    expect(explicit.length).toBeGreaterThan(0);
    expect(explicit.every((f) => f.rule === 'empty-deviation')).toBe(true);
  });
});

describe('the default check: a rated row needs a consequence', () => {
  const row = (detail: string, values: Record<string, string> = {}) =>
    audit([
      ...setups(),
      entry('n1', 'node', { text: 'Feed drum' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('sg1', 'safeguard', { text: 'LAH-101' }),
      entry('c1', 'scenario', { parent: 'd1', text: 'Level transmitter reads low', detail, values }),
      entry('lk', 'link', { parent: 'c1', item: 'sg1' }),
    ]).findings.map((f) => f.rule);

  it('flags a rated row whose consequence is blank or only a placeholder', () => {
    for (const detail of ['', '   ', 'TBD', 'tbd.', '?', '-', 'To be determined'])
      expect(row(detail, rated('l1', 's1', 'l1', 's1')), detail).toEqual(['missing-consequence']);
  });

  it('flags it as soon as any part of a rating is entered', () => {
    expect(row('', { [severityKey('before', 'safety')]: 's2' })).toEqual(['missing-risk', 'missing-consequence']);
  });

  it('raises nothing for a row with no rating, whatever its consequence says', () => {
    for (const detail of ['', 'TBD', 'No significant consequences', 'Drum overfills']) expect(row(detail), detail).toEqual([]);
  });

  it('accepts real wording on a rated row', () => {
    expect(row('Drum overfills', rated('l1', 's1', 'l1', 's1'))).toEqual([]);
    expect(row('No significant consequences', rated('l1', 's1', 'l1', 's1'))).toEqual([]);
  });
});

describe('warnings a person should act on', () => {
  const base = (...more: Entry[]) => [
    ...setups(),
    entry('n1', 'node', { text: 'Feed drum', position: 1 }),
    entry('n2', 'node', { text: 'Reflux drum', position: 2 }),
    entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
    entry('d2', 'deviation', { parent: 'n2', text: 'Low level' }),
    ...more,
  ];

  it('passes over a row that says no cause was found, and counts it', () => {
    const res = audit(
      base(
        entry('c1', 'cause', { parent: 'd1', text: '- No new causes identified.' }),
        entry('s1', 'scenario', { parent: 'c1' }),
        entry('c2', 'cause', { parent: 'd2', text: 'None' }),
        entry('s2', 'scenario', { parent: 'c2' }),
      ),
    );
    expect(res.findings).toEqual([]);
    expect(res.health).toMatchObject({ statedNoCause: 2, causes: 0, consequences: 0, deviationsEmpty: 0 });
  });

  it('still checks such a row once something is recorded against it', () => {
    const res = audit(
      base(
        entry('c1', 'cause', { parent: 'd1', text: 'No new causes' }),
        entry('s1', 'scenario', { parent: 'c1', detail: 'Drum overfills' }),
        entry('c2', 'cause', { parent: 'd2', text: 'No causes' }),
        entry('s2', 'scenario', { parent: 'c2', values: rated('l1', 's1', 'l1', 's1') }),
      ),
    );
    expect(res.health.statedNoCause).toBe(0);
    expect(res.health.causes).toBe(2);
    // s1 has a consequence but no rating, so it is counted and raises nothing. s2 is rated, so it is checked.
    expect(res.findings.some((f) => f.target.scenarioId === 's1')).toBe(false);
    expect(res.findings.some((f) => f.target.scenarioId === 's2')).toBe(true);
  });

  it('matches whole words at the start, and a single word only alone', () => {
    expect(statesNoCause('No causes')).toBe(true);
    expect(statesNoCause('NO  CAUSES: see node 2')).toBe(true);
    expect(statesNoCause('N/A')).toBe(true);
    expect(statesNoCause('None of the pumps start')).toBe(false);
    expect(statesNoCause('No flow from upstream')).toBe(false);
    expect(statesNoCause('LT-101 fails; no causes upstream')).toBe(false);
    expect(statesNoCause('')).toBe(false);
  });

  it('uses the list the team saved', () => {
    const own = parseQualityConfig(JSON.stringify({ disabledBuiltins: [], rules: [], noCausePhrases: ['Nothing found', ' '] }));
    expect(own.noCausePhrases).toEqual(['Nothing found']);
    expect(statesNoCause('Nothing found today', own.noCausePhrases)).toBe(true);
    expect(statesNoCause('No causes', own.noCausePhrases)).toBe(false);
  });

  it('flags every open recommendation without an owner or due date, once, at any rank', () => {
    const res = audit(
      base(
        entry('c1', 'cause', { parent: 'd1', text: 'LT-101 reads low' }),
        entry('s1', 'scenario', { parent: 'c1', detail: 'Drum overfills', values: rated('l1', 's1', 'l1', 's1') }),
        entry('s2', 'scenario', { parent: 'c1', detail: 'Carryover', values: rated('l1', 's1', 'l1', 's1') }),
        entry('r1', 'recommendation', { text: 'Add a level alarm' }),
        entry('r2', 'recommendation', { text: 'Test PSV-200', values: { owner: 'Dana' } }),
        entry('r3', 'recommendation', { text: 'Done already', values: { status: 'Closed' } }),
        entry('r4', 'recommendation', { text: 'Owned and dated', values: { owner: 'Dana', dueDate: '2027-03-01' } }),
        ...['r1', 'r2', 'r3', 'r4'].map((r) => entry(`k-${r}`, 'link', { parent: 's1', item: r })),
        entry('k-again', 'link', { parent: 's2', item: 'r1' }),
      ),
    );
    const found = res.findings.filter((f) => f.rule === 'missing-owner-due');
    expect(found.map((f) => f.title)).toEqual(['Recommendation has no owner or due date', 'Recommendation has no due date']);
  });

  it('groups by check and then node, with counts', () => {
    const res = audit(
      base(
        ...['d1', 'd1', 'd2'].flatMap((d, i) => [
          entry(`c${i}`, 'cause', { parent: d, text: `Valve ${i} closes`, position: i }),
          entry(`s${i}`, 'scenario', { parent: `c${i}`, detail: 'Overfill', values: rated('l1', 's1', 'l1', 's1') }),
        ]),
      ),
    );
    const entries = [entry('n1', 'node', { text: 'Feed drum' }), entry('n2', 'node', { text: 'Reflux drum' })];
    const group = groupFindings(res.findings, entries).find((g) => g.key === 'missing-safeguard')!;
    expect(group).toMatchObject({ count: 3, severity: 'warning' });
    expect(group.nodes.map((n) => [n.name, n.findings.length])).toEqual([['Feed drum', 2], ['Reflux drum', 1]]);
    // Nothing is lost by grouping.
    expect(groupFindings(res.findings, entries).reduce((n, g) => n + g.count, 0)).toBe(res.findings.length);
  });

  it('keeps each custom check in a group of its own', () => {
    const f = (id: string, customRuleId: string) => ({ id, rule: 'custom-rule', customRuleId, severity: 'warning', category: 'risk', title: customRuleId, detail: '', location: '', target: { view: 'hazop' } }) as Finding;
    expect(groupFindings([f('1', 'A'), f('2', 'B'), f('3', 'A')], []).map((g) => [g.label, g.count])).toEqual([['A', 2], ['B', 1]]);
  });
});
