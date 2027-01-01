import { describe, expect, it } from 'vitest';
import type { Column } from '../study/columns';
import { valueKey } from '../study/hazop';
import { buildIndex, toEntries, type Entry, type Kind } from '../study/model';
import type { ColumnMeasure } from '../study/progress';
import { planBulkReview } from './bulk';
import { rowsToSet, showRows, waitingRows } from './review-rows';
import { buildSheetRows } from './sheet-model';

const entry = (id: string, kind: Kind, parent: string | null, position: number, text = id): Entry => ({
  id, kind, parent, item: null, position, text, detail: '', values: {},
});
const list = (id: string): Column => ({
  id, name: id, type: 'list', width: 'normal', hidden: false, builtin: false,
  choices: [{ id: 'valid', name: 'Still valid' }, { id: 'changed', name: 'Changed' }],
});
const review: ColumnMeasure = { by: 'column', column: list('review'), causeSide: false, done: null };

/** Node n1 has d1 (c1 with two consequences, c2, and a blank cause) and d2 (c3); node n2 has d3 (c4). */
function sheet(answered: Record<string, string>) {
  const records = [
    entry('n1', 'node', null, 0), entry('n2', 'node', null, 1),
    entry('d1', 'deviation', 'n1', 0), entry('d2', 'deviation', 'n1', 1), entry('d3', 'deviation', 'n2', 0),
    entry('c1', 'cause', 'd1', 0), entry('s1a', 'scenario', 'c1', 0, ''), entry('s1b', 'scenario', 'c1', 1, ''),
    entry('c2', 'cause', 'd1', 1), entry('s2', 'scenario', 'c2', 0, ''),
    entry('blank', 'cause', 'd1', 2, ''), entry('sBlank', 'scenario', 'blank', 0, ''),
    entry('c3', 'cause', 'd2', 0), entry('s3', 'scenario', 'c3', 0, ''),
    entry('c4', 'cause', 'd3', 0), entry('s4', 'scenario', 'c4', 0, ''),
  ].map((e) => (answered[e.id] ? { ...e, values: { [valueKey('review')]: answered[e.id]! } } : e));
  const entries = toEntries(records);
  const index = buildIndex(entries);
  const sections = index.nodes.flatMap((node, ni) =>
    index.childrenOf(node.id).map((d, di) => ({ node, id: d.id, groups: buildSheetRows(index, entries, ni + 1, di + 1, d.id) })),
  );
  return { entries, sections, groups: sections.flatMap((s) => s.groups) };
}
const names = (shown: ReturnType<typeof showRows<ReturnType<typeof sheet>['sections'][number]>>) =>
  shown.map((s) => [s.id, s.shown.map((x) => x.group.cause.id)]);

describe('the "Not yet reviewed" filter', () => {
  it('off, shows everything and marks where each node starts', () => {
    const shown = showRows(sheet({}).sections, null, null, false);
    expect(names(shown)).toEqual([['d1', ['c1', 'c2', 'blank']], ['d2', ['c3']], ['d3', ['c4']]]);
    expect(shown.map((s) => s.isFirstOfNode)).toEqual([true, false, true]);
  });

  it('keeps a cause whole while one of its consequences waits', () => {
    const { sections, groups } = sheet({ s1a: 'valid', s2: 'valid' });
    expect(names(showRows(sections, review, null, false))[0]).toEqual(['d1', ['c1', 'blank']]);
    expect(groups.flatMap((g) => waitingRows(review, g)).map((r) => r.id)).toEqual(['s1b', 's3', 's4']);
  });

  it('keeps numbers and places, so that a row moves and reads as it does unfiltered', () => {
    const { sections } = sheet({ s1a: 'valid', s1b: 'valid' });
    const first = showRows(sections, review, null, false)[0]!.shown[0]!;
    expect([first.group.causeRef, first.causeIndex]).toEqual(['1.1.2', 1]);
  });

  it('drops a deviation with nothing left, and the node band moves to the next one', () => {
    const { sections } = sheet({ s3: 'valid', s4: 'changed' });
    const plain = sections.map((s) => ({ ...s, groups: s.groups.filter((g) => !g.isBlank) }));
    expect(names(showRows(plain, review, null, false))).toEqual([['d1', ['c1', 'c2']]]);
    const later = showRows(sheet({ s3: 'x' }).sections.slice(1), review, null, false);
    expect(later.map((s) => [s.id, s.isFirstOfNode])).toEqual([['d2', true], ['d3', true]]);
  });

  it('keeps the only deviation on the sheet, so that a cause can still be added', () => {
    const only = [sheet({ s3: 'valid' }).sections[1]!];
    expect(names(showRows(only, review, null, true))).toEqual([['d2', []]]);
    expect(showRows(only, review, null, false)).toEqual([]);
  });

  it('does not take away the row being worked in', () => {
    const { sections } = sheet({ s3: 'valid' });
    expect(names(showRows(sections, review, 'c3', false))[1]).toEqual(['d2', ['c3']]);
  });
});

describe('"Set Review to" on selected causes', () => {
  it('sets every consequence of the ticked causes, but not blank rows', () => {
    const { groups } = sheet({});
    expect(rowsToSet(groups, review.column, false).map((r) => r.id)).toEqual(['s1a', 's1b', 's2', 's3', 's4']);
    expect(rowsToSet(groups, review.column, true).map((r) => r.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('with the filter on, leaves the answers that are already there', () => {
    const { entries, groups } = sheet({ s1a: 'changed' });
    const rows = rowsToSet(groups.slice(0, 1), review.column, false, review).map((r) => r.id);
    expect(planBulkReview(entries, rows, 'review', 'valid')).toEqual([
      { do: 'setValues', id: 's1b', values: { [valueKey('review')]: 'valid' } },
    ]);
  });

  it('the filter does not limit some other column', () => {
    const { groups } = sheet({ s1a: 'changed' });
    expect(rowsToSet(groups.slice(0, 1), list('owner'), false, review).map((r) => r.id)).toEqual(['s1a', 's1b']);
  });
});
