import { describe, expect, test } from 'vitest';
import type { Column } from '../study/columns';
import { buildIndex, toEntries, type Entry } from '../study/model';
import type { Matrix } from '../study/risk';
import {
  buildCellPasteActions,
  buildPasteCauseAction,
  buildProceedingPasteActions,
  buildTextPasteActions,
  captureCellClipboard,
  captureFullCause,
  captureProceedingSlice,
  cellCopyText,
  columnIdFromCell,
  pasteCauseNote,
  planClear,
  proceedingCopyText,
} from './scenario-copy';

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
  {
    id: 'status',
    name: 'Status',
    type: 'list',
    choices: [
      { id: 'open', name: 'Open' },
      { id: 'closed', name: 'Closed' },
    ],
    width: 'narrow',
    hidden: false,
    builtin: false,
  },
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
          'col.notes': 'Check PSV',
        },
      },
      { do: 'addItem', scenario: 's2', kind: 'safeguard', text: 'LSHH-103 trip' },
      { do: 'addItem', scenario: 's2', kind: 'recommendation', text: 'Verify interlock' },
    ]);
  });

  test('a blank source never clears the target', () => {
    const entries = toEntries([
      entry('node', 'n1', { text: 'Drum' }),
      entry('deviation', 'd1', { parent: 'n1', text: 'High level' }),
      entry('cause', 'c2', { parent: 'd1', text: 'Existing cause' }),
      entry('scenario', 's2', {
        parent: 'c2',
        detail: 'Existing consequence',
        values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3', 'col.notes': 'Keep note' },
      }),
    ]);
    const index = buildIndex(entries);

    const actions = buildProceedingPasteActions(
      {
        startColumnId: 'cause',
        startColumnName: 'Cause',
        sourceRef: '1.1.1b',
        columnNames: ['Cause', 'Consequence', 'Before safeguards', 'After safeguards', 'Notes'],
        causeText: '',
        causeValues: { 'col.custom': '' },
        consequenceText: '',
        scenarioValues: {
          'risk.before.l': '',
          'risk.before.s.people': '',
          'risk.after.l': '',
          'risk.after.s.people': '',
          'col.notes': '',
        },
        safeguards: [],
        recommendations: [],
      },
      'c2',
      's2',
      entries,
      index,
    );

    expect(actions.filter((a) => a.do === 'setText')).toEqual([]);
    const riskKeys = actions
      .filter((a): a is Extract<typeof a, { do: 'setValues' }> => a.do === 'setValues')
      .flatMap((a) => Object.keys(a.values))
      .filter((k) => k.startsWith('risk.'));
    expect(riskKeys).toEqual([]);
    expect(actions).toEqual([]);
  });

  test('a rated stage copies whole while a completely unrated stage is left out', () => {
    const entries = toEntries([
      entry('cause', 'c2', { text: 'Target cause' }),
      entry('scenario', 's2', {
        parent: 'c2',
        detail: 'Target cons',
        values: {
          'risk.before.s.people': 's4',
          'risk.before.s.env': 's3',
          'risk.before.l': 'l3',
          'risk.after.s.people': 's2',
          'risk.after.l': 'l1',
        },
      }),
    ]);
    const index = buildIndex(entries);

    const actions = buildProceedingPasteActions(
      {
        startColumnId: 'risk:before',
        startColumnName: 'Before safeguards',
        sourceRef: '1.1.1a',
        columnNames: ['Before safeguards', 'After safeguards'],
        causeValues: {},
        scenarioValues: {
          'risk.before.l': '',
          'risk.before.s.people': 's4',
          'risk.before.s.env': '',
          'risk.after.l': '',
          'risk.after.s.people': '',
          'risk.after.s.env': '',
        },
      },
      'c2',
      's2',
      entries,
      index,
    );

    expect(actions).toEqual([
      {
        do: 'setValues',
        id: 's2',
        values: {
          'risk.before.l': '',
          'risk.before.s.people': 's4',
          'risk.before.s.env': '',
        },
      },
    ]);
  });
});

describe('single-cell copy/cut/paste', () => {
  const buildStudy = () => {
    const entries = toEntries([
      entry('node', 'n1', { text: 'Separator' }),
      entry('node', 'n2', { text: 'Compressor' }),
      entry('deviation', 'd1', { parent: 'n1', text: 'High level' }),
      entry('deviation', 'd2', { parent: 'n2', text: 'High pressure' }),
      entry('cause', 'c1', { parent: 'd1', text: 'Inlet valve stuck open' }),
      entry('scenario', 's1', {
        parent: 'c1',
        detail: 'Liquid carryover to flare',
        values: {
          'risk.before.s.people': 's4',
          'risk.before.l': 'l3',
          'col.notes': 'Check LIC-101',
          'col.status': 'open',
        },
      }),
      entry('safeguard', 'sg1', { text: 'LSHH-101 trip' }),
      entry('safeguard', 'sg2', { text: 'High level alarm LAH-101' }),
      entry('recommendation', 'rec1', { text: 'Verify trip set point' }),
      entry('link', 'lk1', { parent: 's1', item: 'sg1' }),
      entry('link', 'lk2', { parent: 's1', item: 'sg2' }),
      entry('link', 'lk3', { parent: 's1', item: 'rec1' }),
      entry('cause', 'c2', { parent: 'd2', text: 'Discharge blocked' }),
      entry('scenario', 's2', { parent: 'c2', detail: 'Overpressure' }),
      entry('link', 'lk4', { parent: 's2', item: 'sg1' }),
    ]);
    return { entries, index: buildIndex(entries) };
  };

  test('copies and cuts a single text cell and pastes across nodes', () => {
    const { entries, index } = buildStudy();
    const res = captureCellClipboard(
      entries,
      index,
      columns,
      matrix,
      { cell: 's1:detail', causeId: 'c1', scenarioId: 's1', columnId: 'consequence', ref: '1.1.1' },
      'cut',
    );
    expect(res).not.toBeNull();
    expect(res!.payload.text).toBe('Liquid carryover to flare');
    expect(res!.cutActions).toEqual([{ do: 'setText', id: 's1', field: 'detail', value: '' }]);

    const pasteActions = buildCellPasteActions(
      res!.payload,
      { cell: 's2:detail', causeId: 'c2', scenarioId: 's2', columnId: 'consequence' },
      entries,
      index,
      columns,
      matrix,
    );
    expect(pasteActions).toEqual([{ do: 'setText', id: 's2', field: 'detail', value: 'Liquid carryover to flare' }]);
  });

  test('copies/cuts a single safeguard item vs. whole safeguards cell and deduplicates on paste', () => {
    const { entries, index } = buildStudy();

    // Single safeguard item cut deletes only that link
    const single = captureCellClipboard(
      entries,
      index,
      columns,
      matrix,
      { cell: 'lk2:sg2', causeId: 'c1', scenarioId: 's1', columnId: 'safeguards', ref: '1.1.1' },
      'cut',
    );
    expect(single!.payload.singleItem).toBe(true);
    expect(single!.payload.items).toEqual(['High level alarm LAH-101']);
    expect(single!.cutActions).toEqual([{ do: 'delete', id: 'lk2' }]);

    // Pasting into an existing safeguard item edits that link; pasting into add-box appends
    const editExisting = buildCellPasteActions(
      single!.payload,
      { cell: 'lk4:sg1', causeId: 'c2', scenarioId: 's2', columnId: 'safeguards' },
      entries,
      index,
      columns,
      matrix,
    );
    expect(editExisting).toEqual([
      { do: 'editItem', link: 'lk4', text: 'High level alarm LAH-101', everywhere: false },
    ]);

    // Whole safeguards cell copies all safeguards and deduplicates already-present sg1 on s2
    const whole = captureCellClipboard(
      entries,
      index,
      columns,
      matrix,
      { cell: 'add:safeguard:s1', causeId: 'c1', scenarioId: 's1', columnId: 'safeguards', ref: '1.1.1' },
      'copy',
    );
    expect(whole!.payload.singleItem).toBe(false);
    expect(whole!.payload.items).toEqual(['LSHH-101 trip', 'High level alarm LAH-101']);
    const appendActions = buildCellPasteActions(
      whole!.payload,
      { cell: 'add:safeguard:s2', causeId: 'c2', scenarioId: 's2', columnId: 'safeguards' },
      entries,
      index,
      columns,
      matrix,
    );
    expect(appendActions).toEqual([{ do: 'addItem', scenario: 's2', kind: 'safeguard', text: 'High level alarm LAH-101' }]);
  });

  test('a cut recommendation carries its status, owner and due date to the paste', () => {
    const tracked = { status: 'Closed', owner: 'Ann', due: '2027-01-31' };
    const entries = toEntries([
      entry('cause', 'c1', { text: 'Pump stops' }),
      entry('scenario', 's1', { parent: 'c1' }),
      entry('scenario', 's2', { parent: 'c1', position: 1 }),
      entry('recommendation', 'blank', { text: ' ', values: { status: 'Open' } }),
      entry('recommendation', 'rec1', { text: 'Add trip', values: tracked }),
      entry('safeguard', 'sg1', { text: 'PSV-101' }),
      entry('link', 'lk0', { parent: 's1', item: 'blank' }),
      entry('link', 'lk1', { parent: 's1', item: 'rec1', position: 1 }),
      entry('link', 'lk2', { parent: 's1', item: 'sg1', position: 2 }),
    ]);
    const index = buildIndex(entries);
    const cut = (cell: string, columnId: string) =>
      captureCellClipboard(entries, index, columns, matrix, { cell, causeId: 'c1', scenarioId: 's1', columnId }, 'cut')!
        .payload;
    const paste = (clip: ReturnType<typeof cut>, kind: string, columnId: string) =>
      buildCellPasteActions(
        clip,
        { cell: `add:${kind}:s2`, causeId: 'c1', scenarioId: 's2', columnId },
        entries,
        index,
        columns,
        matrix,
      );
    const added = { do: 'addItem', scenario: 's2', kind: 'recommendation', text: 'Add trip', values: tracked };

    const single = cut('lk1:rec1', 'recommendations');
    expect(paste(single, 'recommendation', 'recommendations')).toEqual([added]);
    const whole = cut('add:recommendation:s1', 'recommendations');
    expect(paste(whole, 'recommendation', 'recommendations')).toEqual([added]);

    // Action tracking means nothing on a safeguard, and an item without values sends none.
    expect(paste(single, 'safeguard', 'safeguards')).toEqual([
      { do: 'addItem', scenario: 's2', kind: 'safeguard', text: 'Add trip' },
    ]);
    expect(paste(cut('lk2:sg1', 'safeguards'), 'safeguard', 'safeguards')).toEqual([
      { do: 'addItem', scenario: 's2', kind: 'safeguard', text: 'PSV-101' },
    ]);
  });

  test('a single value from another program goes into the selected cell', () => {
    const { entries, index } = buildStudy();
    const paste = (columnId: string, text: string, cell = '') =>
      buildTextPasteActions(text, { cell, causeId: 'c1', scenarioId: 's1', columnId }, entries, index, columns, matrix);
    expect(paste('cause', ' Valve\nfails ')).toEqual([{ do: 'setText', id: 'c1', field: 'text', value: 'Valve fails' }]);
    expect(paste('consequence', 'High level')).toEqual([{ do: 'setText', id: 's1', field: 'detail', value: 'High level' }]);
    expect(paste('safeguards', 'New trip\nNew alarm', 'add:safeguard:s1')).toEqual([
      { do: 'addItem', scenario: 's1', kind: 'safeguard', text: 'New trip' },
      { do: 'addItem', scenario: 's1', kind: 'safeguard', text: 'New alarm' },
    ]);
    expect(paste('risk:after', '4C High')).toEqual([
      { do: 'setValues', id: 's1', values: { 'risk.after.l': 'l3', 'risk.after.s.people': 's4' } },
    ]);
    expect(paste('risk:after', 'not a rating')).toEqual([]);
    expect(paste('status', 'nonsense')).toEqual([]);
  });

  test('the text put on the system clipboard is what the cell shows', () => {
    const { entries, index } = buildStudy();
    const text = (columnId: string) =>
      cellCopyText(
        captureCellClipboard(entries, index, columns, matrix, { cell: '', causeId: 'c1', scenarioId: 's1', columnId }, 'copy')!
          .payload,
      );
    expect(text('cause')).toBe(entries.get('c1')!.text);
    expect(text('risk:before')).toBe('4C High');
    expect(text('risk:after')).toBe('');
    const slice = captureProceedingSlice(entries, index, columns, matrix, 'c1', 's1', 'cause', '1.1.1')!;
    expect(proceedingCopyText(slice).startsWith(`${entries.get('c1')!.text}; ${entries.get('s1')!.detail}`)).toBe(true);
  });

  test('copies/cuts a risk cell and remaps stage keys when pasting Before -> After', () => {
    const { entries, index } = buildStudy();
    const res = captureCellClipboard(
      entries,
      index,
      columns,
      matrix,
      { cell: 's1:risk:before', causeId: 'c1', scenarioId: 's1', columnId: 'risk:before', ref: '1.1.1' },
      'cut',
    );
    expect(res!.payload.kind).toBe('risk');
    expect(res!.cutActions).toEqual([
      { do: 'setValues', id: 's1', values: { 'risk.before.l': '', 'risk.before.s.people': '' } },
    ]);

    const pasteIntoAfter = buildCellPasteActions(
      res!.payload,
      { cell: 's2:risk:after', causeId: 'c2', scenarioId: 's2', columnId: 'risk:after' },
      entries,
      index,
      columns,
      matrix,
    );
    expect(pasteIntoAfter).toEqual([
      { do: 'setValues', id: 's2', values: { 'risk.after.l': 'l3', 'risk.after.s.people': 's4' } },
    ]);
  });

  test('copies/cuts custom text and list columns and pastes accurately', () => {
    const { entries, index } = buildStudy();
    const listCut = captureCellClipboard(
      entries,
      index,
      columns,
      matrix,
      { cell: 's1:col:status', causeId: 'c1', scenarioId: 's1', columnId: 'status', ref: '1.1.1' },
      'cut',
    );
    expect(listCut!.payload.text).toBe('open');
    expect(listCut!.payload.displayText).toBe('Open');
    expect(listCut!.cutActions).toEqual([{ do: 'setValues', id: 's1', values: { 'col.status': '' } }]);

    const pasteToList = buildCellPasteActions(
      listCut!.payload,
      { cell: 's2:col:status', causeId: 'c2', scenarioId: 's2', columnId: 'status' },
      entries,
      index,
      columns,
      matrix,
    );
    expect(pasteToList).toEqual([{ do: 'setValues', id: 's2', values: { 'col.status': 'open' } }]);

    // Pasting custom list display text into a plain text column uses display label
    const pasteToNotes = buildCellPasteActions(
      listCut!.payload,
      { cell: 's2:col:notes', causeId: 'c2', scenarioId: 's2', columnId: 'notes' },
      entries,
      index,
      columns,
      matrix,
    );
    expect(pasteToNotes).toEqual([{ do: 'setValues', id: 's2', values: { 'col.notes': 'Open' } }]);
  });
});

describe('full-cause copy/cut/paste across deviations & nodes', () => {
  test('captures multi-consequence cause with causeValues, ratings, safeguards, recommendations and builds AddScenario with more[]', () => {
    const entries = toEntries([
      entry('node', 'n1', { text: 'Feed drum' }),
      entry('node', 'n2', { text: 'Booster pump' }),
      entry('deviation', 'd1', { parent: 'n1', text: 'High level' }),
      entry('deviation', 'd_empty', { parent: 'n2', text: 'No flow' }),
      entry('cause', 'c1', { parent: 'd1', text: 'Control valve fails open', values: { 'col.owner': 'Alex' } }),
      entry('scenario', 's1a', {
        parent: 'c1',
        position: 0,
        detail: 'Liquid carryover to compressor',
        values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3' },
      }),
      entry('scenario', 's1b', {
        parent: 'c1',
        position: 1,
        detail: 'Flare knockout drum flooded',
        values: { 'risk.after.s.people': 's4', 'col.notes': 'Check drain' },
      }),
      entry('safeguard', 'sg1', { text: 'LSHH-103' }),
      entry('recommendation', 'rec1', { text: 'Add independent level switch' }),
      entry('link', 'lk1', { parent: 's1a', item: 'sg1' }),
      entry('link', 'lk2', { parent: 's1b', item: 'rec1' }),
    ]);
    const index = buildIndex(entries);

    const copied = captureFullCause(entries, index, 'c1', '1.1.1', 'copy');
    expect(copied).not.toBeNull();
    expect(copied!.causeText).toBe('Control valve fails open');
    expect(copied!.causeValues).toEqual({ 'col.owner': 'Alex' });
    expect(copied!.consequences).toHaveLength(2);

    // Paste into an EMPTY deviation on a DIFFERENT node (n2 / d_empty)
    const action = buildPasteCauseAction(copied!, 'd_empty', null);
    expect(action).toEqual({
      do: 'addScenario',
      deviation: 'd_empty',
      after: null,
      cause: 'Control valve fails open',
      causeValues: { 'col.owner': 'Alex' },
      consequence: 'Liquid carryover to compressor',
      values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3' },
      items: [{ kind: 'safeguard', text: 'LSHH-103' }],
      more: [
        {
          consequence: 'Flare knockout drum flooded',
          values: { 'risk.after.s.people': 's4', 'col.notes': 'Check drain' },
          items: [{ kind: 'recommendation', text: 'Add independent level switch' }],
        },
      ],
    });
  });

  test('a cut cause carries its original ids to the paste, and a copied one never does', () => {
    const entries = toEntries([
      entry('cause', 'c1', { parent: 'd1', text: 'Pump stops' }),
      entry('scenario', 's1', { parent: 'c1', detail: 'No flow' }),
      entry('scenario', 's2', { parent: 'c1', position: 1, detail: 'Overheats' }),
      entry('scenario', 'old', { parent: 'd2', text: 'Legacy cause', detail: 'Legacy' }),
    ]);
    const index = buildIndex(entries);
    const paste = (id: string, mode: 'copy' | 'cut') =>
      buildPasteCauseAction(captureFullCause(entries, index, id, '1.1.1', mode)!, 'd3');

    const copy = { do: 'addScenario', deviation: 'd3', after: null, cause: 'Pump stops', consequence: 'No flow' };
    expect(paste('c1', 'copy')).toEqual({ ...copy, more: [{ consequence: 'Overheats' }] });
    expect(paste('c1', 'cut')).toEqual({
      ...copy,
      causeId: 'c1',
      scenarioId: 's1',
      more: [{ consequence: 'Overheats', id: 's2' }],
    });
    // A scenario from before causes had their own record gives back only its own id.
    const legacy = paste('old', 'cut');
    expect(legacy).toMatchObject({ scenarioId: 'old' });
    expect(legacy).not.toHaveProperty('causeId');
  });

  test('a cut cause carries the ids of its items and links, and a copied one never does', () => {
    const entries = toEntries([
      entry('cause', 'c1', { parent: 'd1', text: 'Pump stops' }),
      entry('scenario', 's1', { parent: 'c1' }),
      entry('safeguard', 'sg1', { text: 'PSV-101' }),
      entry('recommendation', 'rec1', { text: 'Add trip', values: { status: 'Open' } }),
      entry('link', 'lk1', { parent: 's1', item: 'sg1' }),
      entry('link', 'lk2', { parent: 's1', item: 'rec1', position: 1 }),
    ]);
    const items = (mode: 'copy' | 'cut') =>
      captureFullCause(entries, buildIndex(entries), 'c1', '1.1.1', mode)!.consequences[0]!.items;
    const sg = { kind: 'safeguard', text: 'PSV-101' };
    const rec = { kind: 'recommendation', text: 'Add trip', values: { status: 'Open' } };
    expect(items('copy')).toEqual([sg, rec]);
    expect(items('cut')).toEqual([
      { ...sg, id: 'sg1', linkId: 'lk1' },
      { ...rec, id: 'rec1', linkId: 'lk2' },
    ]);
  });

  test('the note says Moved only when the cause got its own id back', () => {
    const paste = { do: 'addScenario', deviation: 'd1', after: null, cause: 'Pump stops' } as const;
    expect(pasteCauseNote({ ...paste, causeId: 'c1' }, 'c1')).toBe('Moved cause into deviation.');
    expect(pasteCauseNote({ ...paste, causeId: 'c1' }, 'new')).toBe('Pasted cause into deviation.');
    expect(pasteCauseNote(paste, 'new')).toBe('Pasted cause into deviation.');
    expect(pasteCauseNote(paste, undefined)).toBe('Pasted cause into deviation.');
  });
});

describe('planClear: Delete on a selected cell', () => {
  const entries = toEntries([
    entry('cause', 'c1', { text: 'Pump trips' }),
    entry('scenario', 's1', { parent: 'c1', detail: 'Loss of flow', values: { 'risk.before.l': 'l3', 'risk.before.s.people': 's4', 'col.status': 'open' } }),
    entry('safeguard', 'sg1', { text: 'FAL-101 alarm' }),
    entry('safeguard', 'sg2', { text: 'Spare pump' }),
    entry('link', 'k1', { parent: 's1', item: 'sg1' }),
    entry('link', 'k2', { parent: 's1', item: 'sg2', position: 1 }),
  ]);
  const plan = (cell: string, columnId: string, oneLevel = false) =>
    planClear(entries, buildIndex(entries), columns, matrix, { cell, columnId, causeId: 'c1', scenarioId: 's1' }, oneLevel);

  test('empties words, a rating and a pick list', () => {
    expect(plan('s1:detail', 'consequence')).toMatchObject({
      note: 'Cleared Consequence.', actions: [{ do: 'setText', id: 's1', field: 'detail', value: '' }],
    });
    expect(plan('s1:risk:before', 'risk:before')?.actions).toEqual([
      { do: 'setValues', id: 's1', values: { 'risk.before.l': '', 'risk.before.s.people': '' } },
    ]);
    expect(plan('s1:col:status', 'status')?.actions).toEqual([{ do: 'setValues', id: 's1', values: { 'col.status': '' } }]);
  });

  test('takes one box of a rating when the cursor is in it', () => {
    expect(plan('s1:risk:before:l', 'risk:before', true)?.actions).toEqual([{ do: 'setValues', id: 's1', values: { 'risk.before.l': '' } }]);
    expect(plan('s1:risk:before', 'risk:before', true)?.actions).toEqual([{ do: 'setValues', id: 's1', values: { 'risk.before.s.people': '' } }]);
    expect(plan('s1:risk:after:l', 'risk:after', true)).toBeNull();
  });

  test('takes one safeguard off the row, and never the rest from the empty box below them', () => {
    expect(plan('k1:sg1', 'safeguards')).toEqual({
      label: 'remove safeguard', note: 'Removed the safeguard from this row.', removes: 'safeguard', actions: [{ do: 'delete', id: 'k1' }],
    });
    expect(plan('add:safeguard:s1', 'safeguards')).toBeNull();
  });

  test('does nothing on an empty cell', () => {
    expect(plan('s1:col:notes', 'notes')).toBeNull();
  });
});
