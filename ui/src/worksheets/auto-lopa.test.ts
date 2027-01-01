import { describe, expect, it } from 'vitest';
import { autoLopaValues, evaluateAutoLopa, scenariosWithChangedValues } from './auto-lopa';
import { buildCauseCategoryColumn, CAUSE_CATEGORY_COLUMN_ID } from '../study/cause-category';
import { valueKey } from '../study/hazop';
import { KEY as LOPA_KEY } from '../study/lopa';
import { toEntries, type Entry } from '../study/model';
import { severityKey } from '../study/risk';

function entry(id: string, kind: Entry['kind'], overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    kind,
    parent: overrides.parent ?? null,
    item: overrides.item ?? null,
    position: overrides.position ?? 0,
    text: overrides.text ?? '',
    detail: overrides.detail ?? '',
    values: overrides.values ?? {},
  };
}

const MATRIX_JSON = JSON.stringify({
  severities: [
    { id: 's1', code: '1', name: 'Minor' },
    { id: 's2', code: '2', name: 'Moderate' },
    { id: 's3', code: '3', name: 'Serious' },
    { id: 's4', code: '4', name: 'Major' },
  ],
  likelihoods: [
    { id: 'l1', code: 'A', name: 'Rare' },
    { id: 'l2', code: 'B', name: 'Possible' },
  ],
  risks: [
    { id: 'low', name: 'Low', color: '#22c55e' },
    { id: 'high', name: 'High', color: '#ef4444', requiresRecommendation: true },
  ],
  categories: [{ id: 'safety', name: 'Safety' }],
  stages: [{ id: 'before', name: 'Before' }],
  cells: {},
});

const LOPA_JSON = JSON.stringify({
  events: [
    { id: 'ie-bpcs', name: 'BPCS control loop failure', value: 0.1 },
    { id: 'ie-pump', name: 'Pump seal failure', value: 0.01 },
  ],
  layers: [],
  modifiers: [],
  criteria: [],
  targets: {},
  numbers: 'decimal',
});

describe('auto-lopa (Gate 4 A08)', () => {
  it('builds a standard Cause Category pick-list linked 1-to-1 with LOPA initiating events', () => {
    const col = buildCauseCategoryColumn([
      { id: 'ie-bpcs', name: 'BPCS control loop failure', value: 0.1 },
      { id: 'ie-pump', name: 'Pump seal failure', value: 0.01 },
    ]);
    expect(col.id).toBe(CAUSE_CATEGORY_COLUMN_ID);
    expect(col.type).toBe('list');
    expect(col.choices).toEqual([
      { id: 'cc-ie-bpcs', name: 'BPCS control loop failure', lopaIeId: 'ie-bpcs' },
      { id: 'cc-ie-pump', name: 'Pump seal failure', lopaIeId: 'ie-pump' },
    ]);
  });

  it('triggers auto-bring to LOPA only when severity >= threshold, choice links to LOPA IE, and no LOPA exists yet', () => {
    const col = buildCauseCategoryColumn([
      { id: 'ie-bpcs', name: 'BPCS control loop failure', value: 0.1 },
      { id: 'ie-pump', name: 'Pump seal failure', value: 0.01 },
    ]);
    const hazopJson = JSON.stringify({
      columns: [
        { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'wide', hidden: false, builtin: true },
        col,
        { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'wide', hidden: false, builtin: true },
      ],
      nodeFields: [],
      nodeTypes: [],
      autoLopa: {
        enabled: true,
        minSeverityId: 's3',
        causeCategoryColumnId: col.id,
      },
    });

    const base = [
      entry('setup:matrix', 'setup', { detail: MATRIX_JSON }),
      entry('setup:lopa', 'setup', { detail: LOPA_JSON }),
      entry('setup:hazop', 'setup', { detail: hazopJson }),
      entry('n1', 'node', { text: 'Separator' }),
      entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
      entry('c1', 'cause', {
        parent: 'd1',
        text: 'LIC-101 fails low',
        values: { [valueKey(col.id)]: 'cc-ie-bpcs' },
      }),
    ];

    // High severity (s4 >= s3) + linked IE -> matches!
    const highEntries = toEntries([
      ...base,
      entry('sc-hi', 'scenario', {
        parent: 'c1',
        detail: 'Liquid carryover',
        values: { [severityKey('before', 'safety')]: 's4' },
      }),
    ]);
    expect(evaluateAutoLopa(highEntries, 'sc-hi')).toMatchObject({
      scenarioId: 'sc-hi',
      eventId: 'ie-bpcs',
      eventName: 'BPCS control loop failure',
      frequency: '0.1',
    });

    // Low severity (s2 < s3) -> does NOT trigger
    const lowEntries = toEntries([
      ...base,
      entry('sc-lo', 'scenario', {
        parent: 'c1',
        detail: 'Minor upset',
        values: { [severityKey('before', 'safety')]: 's2' },
      }),
    ]);
    expect(evaluateAutoLopa(lowEntries, 'sc-lo')).toBeNull();

    // Already has a linked LOPA sheet -> does NOT duplicate
    const existingEntries = toEntries([
      ...base,
      entry('sc-hi', 'scenario', {
        parent: 'c1',
        detail: 'Liquid carryover',
        values: { [severityKey('before', 'safety')]: 's4' },
      }),
      entry('lopa-1', 'lopa', { values: { [LOPA_KEY.from]: 'sc-hi' } }),
    ]);
    expect(evaluateAutoLopa(existingEntries, 'sc-hi')).toBeNull();
  });
});

describe('autoLopaValues', () => {
  const match = { eventName: 'BPCS control loop failure', frequency: '0.1' };

  it('keeps the HAZOP cause wording and sets only the frequency', () => {
    expect(autoLopaValues('LIC-101 fails low', match)).toEqual({ [LOPA_KEY.frequency]: '0.1' });
  });

  it('keeps a cause the team worded exactly like another library event', () => {
    expect(autoLopaValues('Pump seal fails', match)).toEqual({ [LOPA_KEY.frequency]: '0.1' });
  });

  it('uses the library name when there is no wording', () => {
    expect(autoLopaValues('  ', match)).toEqual({
      [LOPA_KEY.event]: 'BPCS control loop failure',
      [LOPA_KEY.frequency]: '0.1',
    });
  });

  it('leaves the frequency alone when the library has none', () => {
    expect(autoLopaValues('LIC-101 fails low', { ...match, frequency: '' })).toEqual({});
  });
});

describe('scenariosWithChangedValues', () => {
  const risk = severityKey('before', 'safety');
  const cat = valueKey(CAUSE_CATEGORY_COLUMN_ID);
  const cause = entry('c1', 'cause', { parent: 'd1', text: 'Pump stops', values: { [cat]: 'cc-1' } });
  const s1 = entry('s1', 'scenario', { parent: 'c1', values: { [risk]: 's4' } });
  const s2 = entry('s2', 'scenario', { parent: 'c1' });
  const other = entry('s3', 'scenario', { parent: 'c2', values: { [risk]: 's4' } });
  const entries = toEntries([cause, s1, s2, other]);

  it('finds a scenario whose rating was pasted', () => {
    expect(scenariosWithChangedValues(entries, [{ id: 's1', before: { ...s1, values: {} }, after: s1 }])).toEqual(['s1']);
  });

  it('finds every scenario of a cause whose category was pasted', () => {
    expect(scenariosWithChangedValues(entries, [{ id: 'c1', before: { ...cause, values: {} }, after: cause }])).toEqual(['s1', 's2']);
  });

  it('lists each scenario of a newly pasted cause once', () => {
    expect(
      scenariosWithChangedValues(entries, [
        { id: 's1', before: null, after: s1 },
        { id: 'c1', before: null, after: cause },
        { id: 's2', before: null, after: s2 },
      ]),
    ).toEqual(['s1', 's2']);
  });

  it('ignores wording changes, deletions and unrelated values', () => {
    expect(
      scenariosWithChangedValues(entries, [
        { id: 'c1', before: { ...cause, text: 'Old' }, after: cause },
        { id: 's1', before: s1, after: { ...s1, values: { ...s1.values, note: 'x' } } },
        { id: 's9', before: entry('s9', 'scenario', { values: { [risk]: 's4' } }), after: null },
      ]),
    ).toEqual([]);
  });
});
