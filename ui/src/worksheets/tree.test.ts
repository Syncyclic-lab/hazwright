import { describe, expect, it } from 'vitest';
import { buildIndex, toEntries, type Entry, type Kind } from '../study/model';
import { studyProgress } from '../study/progress';
import { studyTree, withoutLeadingNumber } from './tree';

const entry = (id: string, kind: Kind, parent: string | null, position: number, text = '', detail = ''): Entry => ({
  id,
  kind,
  parent,
  item: null,
  position,
  text,
  detail,
  values: {},
});

const index = buildIndex(
  toEntries([
    entry('n2', 'node', null, 1, 'Overhead condenser'),
    entry('n1', 'node', null, 0, 'Feed reactor'),
    entry('d1', 'deviation', 'n1', 0, 'High pressure'),
    entry('d2', 'deviation', 'n1', 1, 'No flow'),
    entry('d3', 'deviation', 'n2', 0, 'High temperature'),
    entry('s1', 'scenario', 'd1', 0, 'Valve fails open', 'Vessel overpressure'),
    entry('s2', 'scenario', 'd1', 1, 'Outlet blocked', 'Vessel overpressure'),
  ]),
);

const shown = (filter: string) => studyTree(index, filter).map((b) => [b.number, b.deviations.map((d) => d.id)]);

describe('the study tree', () => {
  it('lists every node in order with how far it has got', () => {
    const tree = studyTree(index, '');
    expect(tree.map((b) => [b.node.id, b.number, b.progress.done, b.progress.total])).toEqual([
      ['n1', 1, 1, 2],
      ['n2', 2, 0, 1],
    ]);
  });

  it('counts the whole study', () => {
    expect(studyProgress(index)).toEqual({ done: 1, total: 3 });
  });

  it('keeps all of a node whose name matches', () => {
    expect(shown('REACTOR')).toEqual([[1, ['d1', 'd2']]]);
  });

  it('finds deviations across nodes, keeping the node numbers', () => {
    expect(shown('high')).toEqual([
      [1, ['d1']],
      [2, ['d3']],
    ]);
    expect(shown('condenser high')).toEqual([[2, ['d3']]]);
  });

  it('keeps the tally of a filtered node', () => {
    expect(studyTree(index, 'no flow')[0]).toMatchObject({ progress: { done: 1, total: 2 } });
  });

  it('shows nothing when nothing matches', () => {
    expect(shown('turbine')).toEqual([]);
  });

  it('finds a node that has no deviations yet', () => {
    const empty = buildIndex(toEntries([entry('n1', 'node', null, 0, 'Flare header')]));
    expect(studyTree(empty, 'flare')).toHaveLength(1);
  });

  it('ignores blank causes created by Ctrl+Enter when counting deviations that are done', () => {
    const idx = buildIndex(
      toEntries([
        entry('n1', 'node', null, 0, 'Feed reactor'),
        entry('d1', 'deviation', 'n1', 0, 'High pressure'),
        entry('d2', 'deviation', 'n1', 1, 'No flow'),
        entry('c1', 'cause', 'd1', 0, 'Valve fails open'),
        entry('s1', 'scenario', 'c1', 0, '', 'Vessel overpressure'),
        entry('cBlank', 'cause', 'd2', 0, ''),
        entry('sBlank', 'scenario', 'cBlank', 0, ''),
      ]),
    );
    expect(studyProgress(idx)).toEqual({ done: 1, total: 2 });
    expect(studyTree(idx, '')[0]).toMatchObject({ progress: { done: 1, total: 2 } });
  });
});

describe('withoutLeadingNumber', () => {
  it('drops the number a node name starts with, so a heading shows it once', () => {
    expect(withoutLeadingNumber('1. Out from Pump Island')).toBe('Out from Pump Island');
    expect(withoutLeadingNumber(' 12) Overhead condenser ')).toBe('Overhead condenser');
  });

  it('keeps numbers that are part of the name', () => {
    expect(withoutLeadingNumber('10.5 bar header')).toBe('10.5 bar header');
    expect(withoutLeadingNumber('2 inch drain')).toBe('2 inch drain');
    expect(withoutLeadingNumber('')).toBe('');
  });
});
