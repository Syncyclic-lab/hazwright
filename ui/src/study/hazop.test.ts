import { describe, expect, it } from 'vitest';
import { newColumn, type Column } from './columns';
import {
  boxAfterCause,
  causeSideColumns,
  cellName,
  deviationName,
  isCauseSide,
  isMergedColumn,
  layout,
  missingDeviations,
  newNodeAction,
  nodeTypeActions,
  nodeTypeOf,
  ownText,
  valueKey,
  type HazopSetup,
} from './hazop';

const builtin = (id: string): Column => ({ ...newColumn(id, 'text'), id, builtin: true });
const setup: HazopSetup = {
  columns: ['cause', 'consequence', 'safeguards', 'recommendations'].map(builtin),
  nodeFields: [],
  nodeTypes: [],
  guidewords: [],
  parameters: [],
};
const stages = [
  { id: 'before', name: 'Before safeguards' },
  { id: 'after', name: 'With safeguards' },
];
const ids = (columns: Column[]) => columns.map((c) => c.id);

describe('the worksheet layout', () => {
  it('puts new rating columns beside what they rate', () => {
    expect(ids(layout(setup, stages))).toEqual([
      'cause',
      'consequence',
      'risk:before',
      'safeguards',
      'risk:after',
      'recommendations',
    ]);
  });

  it('keeps where the team put them, and drops a rating point the matrix removed', () => {
    const placed = layout(setup, stages);
    const moved = { ...setup, columns: [placed[2], ...placed.filter((c) => c.id !== 'risk:before')] };
    expect(ids(layout(moved, stages))[0]).toBe('risk:before');
    expect(ids(layout(moved, [stages[1]]))).not.toContain('risk:before');
  });

  it('moves the cursor from the cause to the next box that can be typed in', () => {
    const columns = layout(setup, stages);
    expect(boxAfterCause(columns, 's1')).toBe('s1:detail');
    columns[1] = { ...columns[1], hidden: true };
    expect(boxAfterCause(columns, 's1')).toBe('add:safeguard:s1');
  });

  it('identifies cause-side columns placed left of Consequence (including hidden ones)', () => {
    const refCol: Column = { ...newColumn('Cause Ref', 'text'), id: 'cref' };
    const hiddenSide: Column = { ...newColumn('Hidden Side', 'text'), id: 'hside', hidden: true };
    const notesCol: Column = { ...newColumn('Notes', 'text'), id: 'notes' };
    const withCustom: HazopSetup = {
      ...setup,
      columns: [builtin('cause'), refCol, hiddenSide, builtin('consequence'), notesCol, builtin('safeguards'), builtin('recommendations')],
    };
    const cols = layout(withCustom, stages);
    expect(causeSideColumns(cols).map((c) => c.id)).toEqual(['cref', 'hside']);
    expect(isCauseSide(cols, 'cref')).toBe(true);
    expect(isCauseSide(cols, 'hside')).toBe(true);
    expect(isCauseSide(cols, 'cause')).toBe(false);
    expect(isCauseSide(cols, 'notes')).toBe(false);
    expect(isCauseSide(cols, 'risk:before')).toBe(false);
    expect(isMergedColumn(cols, 'cause')).toBe(true);
    expect(isMergedColumn(cols, 'cref')).toBe(true);
    expect(isMergedColumn(cols, 'consequence')).toBe(false);
    expect(boxAfterCause(cols, 's1', 'c1')).toBe('c1:col:cref');
    expect(cellName(builtin('cause'), 's1', 'c1')).toBe('c1:text');
  });
});

describe('own columns', () => {
  it('show the choice by name, so renaming it renames every row', () => {
    const status: Column = { ...newColumn('Status', 'list'), id: 'st', choices: [{ id: '1', name: 'Open' }] };
    expect(ownText(status, { values: { [valueKey('st')]: '1' } })).toBe('Open');
    expect(ownText(status, { values: { [valueKey('st')]: 'gone' } })).toBe('');
  });
  it('name a deviation from its two words', () => {
    expect(deviationName('More', 'Flow')).toBe('More flow');
    expect(deviationName('', 'Flow')).toBe('Flow');
  });
});

describe('the type of a node', () => {
  const typed: HazopSetup = {
    ...setup,
    nodeTypes: [
      { id: 'vessel', name: 'Vessel', deviations: ['High level', 'Low level'] },
      { id: 'pump', name: 'Pump', deviations: ['No flow', 'high level ', 'Leak', 'leak'] },
    ],
  };

  it('is kept on a new node, also when nobody chose one', () => {
    expect(newNodeAction(typed, 'Node 1')).toMatchObject({ deviations: ['High level', 'Low level'], values: { 'node.type': 'vessel' } });
    expect(newNodeAction(typed, 'Node 2', 'pump')).toMatchObject({ values: { 'node.type': 'pump' } });
    expect(newNodeAction(setup, 'Node 1')).toMatchObject({ values: {} });
  });

  it('is not set on an old node, or when the type is gone', () => {
    expect(nodeTypeOf(typed, { values: { 'node.type': 'pump' } })?.name).toBe('Pump');
    expect(nodeTypeOf(typed, { values: {} })).toBeUndefined();
    expect(nodeTypeOf(typed, { values: { 'node.type': 'gone' } })).toBeUndefined();
  });

  it('adds only the deviations the node lacks, once each', () => {
    const pump = typed.nodeTypes[1]!;
    const add = missingDeviations(pump, ['High level', 'Our own']);
    expect(add).toEqual(['No flow', 'Leak']);
    expect(nodeTypeActions('n1', pump, add)).toEqual([
      { do: 'setValues', id: 'n1', values: { 'node.type': 'pump' } },
      { do: 'addDeviation', node: 'n1', name: 'No flow' },
      { do: 'addDeviation', node: 'n1', name: 'Leak' },
    ]);
  });
});
