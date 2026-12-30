import { describe, expect, test } from 'vitest';
import type { Column } from './columns';
import { buildIndex, toEntries, type Entry } from './model';
import type { Matrix } from './risk';
import { buildProceedingPasteActions, captureProceedingSlice, columnIdFromCell } from './scenario-copy';

const entry = (kind: Entry['kind'], id: string, more: Partial<Entry> = {}): Entry => ({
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

const columns: Column[] = [
  { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'wide', hidden: false, builtin: true },
  { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
  { id: 'risk:before', name: 'Before safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
  { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
  { id: 'risk:after', name: 'After safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
  { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
  { id: 'notes', name: 'Notes', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
];

const matrix: Matrix = {
  severities: [{ id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
  likelihoods: [{ id: 'l3', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 }],
  risks: [{ id: 'high', name: 'High', color: '#dc2626', action: 'Act' }],
  categories: [{ id: 'people', name: 'People' }],
  stages: [
    { id: 'before', name: 'Before safeguards' },
    { id: 'after', name: 'After safeguards' },
  ],
  cells: [['high']],
  severityOnRows: false,
  locked: false,
};

describe('scenario-copy (#6)', () => {
  test('columnIdFromCell resolves all worksheet cell ids accurately', () => {
    const entries = toEntries([
      entry('safeguard', 'sg1', { text: 'PSV-101' }),
      entry('recommendation', 'rec1', { text: 'Add trip' }),
    ]);
    expect(columnIdFromCell('c1:text', entries)).toBe('cause');
    expect(columnIdFromCell('s1:detail', entries)).toBe('consequence');
    expect(columnIdFromCell('s1:risk:before', entries)).toBe('risk:before');
    expect(columnIdFromCell('s1:risk:after:l', entries)).toBe('risk:after');
    expect(columnIdFromCell('add:safeguard:s1', entries)).toBe('safeguards');
    expect(columnIdFromCell('lk1:sg1', entries)).toBe('safeguards');
    expect(columnIdFromCell('lk2:rec1', entries)).toBe('recommendations');
    expect(columnIdFromCell('s1:col:notes', entries)).toBe('notes');
  });

  test('captures consequence and all proceeding columns and pastes into another deviation scenario', () => {
    const entries = toEntries([
      entry('node', 'n1', { text: 'Drum' }),
      entry('deviation', 'd1', { parent: 'n1', text: 'High level' }),
      entry('deviation', 'd2', { parent: 'n1', text: 'High pressure' }),
      entry('cause', 'c1', { parent: 'd1', text: 'Valve fails open' }),
      entry('scenario', 's1', {
        parent: 'c1',
        detail: 'Drum overfills',
        values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3', 'col.notes': 'Check PSV' },
      }),
      entry('safeguard', 'sg1', { text: 'LSHH-103 trip' }),
      entry('recommendation', 'rec1', { text: 'Verify interlock' }),
      entry('link', 'l1', { parent: 's1', item: 'sg1' }),
      entry('link', 'l2', { parent: 's1', item: 'rec1' }),
      entry('cause', 'c2', { parent: 'd2', text: 'Outlet blocked' }),
      entry('scenario', 's2', { parent: 'c2', detail: 'Old text' }),
    ]);
    const index = buildIndex(entries);

    const slice = captureProceedingSlice(entries, index, columns, matrix, 'c1', 's1', 'consequence', '1.1.1');
    expect(slice).not.toBeNull();
    expect(slice!.causeText).toBeUndefined(); // started at Consequence, NOT Cause!
    expect(slice!.consequenceText).toBe('Drum overfills');
    expect(slice!.scenarioValues['risk.before.s.people']).toBe('s4');
    expect(slice!.scenarioValues['risk.before.l']).toBe('l3');
    expect(slice!.scenarioValues['col.notes']).toBe('Check PSV');
    expect(slice!.safeguards).toEqual(['LSHH-103 trip']);
    expect(slice!.recommendations).toEqual(['Verify interlock']);

    const actions = buildProceedingPasteActions(slice!, 'c2', 's2', entries, index);
    expect(actions).toEqual([
      { do: 'setText', id: 's2', field: 'detail', value: 'Drum overfills' },
      {
        do: 'setValues',
        id: 's2',
        values: {
          'risk.before.l': 'l3',
          'risk.before.s.people': 's4',
          'risk.after.l': '',
          'risk.after.s.people': '',
          'col.notes': 'Check PSV',
        },
      },
      { do: 'addItem', scenario: 's2', kind: 'safeguard', text: 'LSHH-103 trip' },
      { do: 'addItem', scenario: 's2', kind: 'recommendation', text: 'Verify interlock' },
    ]);
  });
});
