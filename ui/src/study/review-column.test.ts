import { describe, expect, it } from 'vitest';
import type { Column } from './columns';
import { causeSideColumns, HAZOP_ID, setupOf } from './hazop';
import { toEntries, type Entry } from './model';
import { isReviewFirst, moveReviewFirst } from './review-column';

const column = (id: string, more: Partial<Column> = {}): Column =>
  ({ id, name: id, type: 'text', choices: [], width: 'normal', hidden: false, builtin: true, ...more }) as Column;
const review = column('review', { name: 'Review', type: 'list', builtin: false });
const study = (columns: Column[]) =>
  toEntries([{ id: HAZOP_ID, kind: 'setup', parent: null, item: null, position: 0, text: '', detail: JSON.stringify({ columns }), values: {} } as Entry]);
const base = ['cause', 'consequence', 'safeguards', 'recommendations'].map((id) => column(id));
const moved = (columns: Column[]) => {
  const action = moveReviewFirst(study(columns));
  return action?.do === 'hazop' && action.edit.change === 'columns' ? action.edit.columns : null;
};

describe('Review beside the row number', () => {
  it('offers to move a Review column that stands elsewhere, keeping one answer per consequence', () => {
    const next = moved([...base, review])!;
    expect(next[0]).toMatchObject({ id: 'review', perRow: true });
    expect(next.filter((c) => c.id === 'review')).toHaveLength(1);
    expect(causeSideColumns(next)).toEqual([]);
  });

  it('has nothing to offer when Review is first, hidden or not there', () => {
    const first = [{ ...review, perRow: true }, ...base];
    expect(moved(first)).toBeNull();
    expect(isReviewFirst(setupOf(study(first)), first)).toBe(true);
    expect(moved([...base, { ...review, hidden: true }])).toBeNull();
    expect(moved(base)).toBeNull();
  });
});
