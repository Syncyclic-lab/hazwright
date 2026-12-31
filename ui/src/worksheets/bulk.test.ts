import { describe, expect, it } from 'vitest';
import type { Action } from '../study/api';
import {
  planBulkCopy,
  planBulkDelete,
  planBulkMove,
  planBulkRate,
  planBulkReview,
  selectRange,
  toggleSelect,
} from './bulk';
import { valueKey } from '../study/hazop';
import { toEntries, type Entry } from '../study/model';
import { likelihoodKey, severityKey } from '../study/risk';

const scenario = (id: string, position: number, values: Record<string, string> = {}): Entry => ({
  id,
  kind: 'scenario',
  parent: 'dev-1',
  item: null,
  position,
  text: `Cause ${id}`,
  detail: `Consequence ${id}`,
  values,
});

/** Mirrors Rust `Action::Move` semantics so tests verify final display order directly. */
function applyMoves(order: string[], actions: Action[]): string[] {
  const next = [...order];
  for (const action of actions) {
    if (action.do !== 'move') throw new Error(`Expected move, got ${action.do}`);
    const from = next.indexOf(action.id);
    if (from < 0) continue;
    const to = Math.max(0, Math.min(next.length - 1, from + action.by));
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
  }
  return next;
}

describe('toggleSelect and selectRange', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];

  it('toggles individual IDs immutably', () => {
    const empty = new Set<string>();
    const withB = toggleSelect(empty, 'b');
    expect([...withB]).toEqual(['b']);
    expect([...empty]).toEqual([]);

    const withoutB = toggleSelect(withB, 'b');
    expect([...withoutB]).toEqual([]);
    expect([...withB]).toEqual(['b']);
  });

  it('selects contiguous ranges forward and backward in display order', () => {
    const fwd = selectRange(new Set(['e']), order, 'b', 'd');
    expect([...fwd]).toEqual(['b', 'c', 'd']);

    const bwd = selectRange(new Set(), order, 'd', 'b');
    expect([...bwd]).toEqual(['b', 'c', 'd']);

    const additive = selectRange(new Set(['a']), order, 'c', 'e', true);
    expect([...additive].sort()).toEqual(['a', 'c', 'd', 'e']);
  });

  it('handles missing anchor or target gracefully', () => {
    expect([...selectRange(new Set(['a']), order, 'missing', 'c')]).toEqual(['c']);
    expect([...selectRange(new Set(['a']), order, 'missing', 'c', true)].sort()).toEqual(['a', 'c']);
    expect([...selectRange(new Set(['a']), order, 'b', 'missing')]).toEqual(['a']);
  });
});

describe('planBulkReview', () => {
  const entries = toEntries([
    scenario('s1', 0, { [valueKey('owner')]: 'Sam', [valueKey('review')]: 'Reviewed' }),
    scenario('s2', 1, { [valueKey('owner')]: 'Jo' }),
    scenario('s3', 2, { [likelihoodKey('before')]: 'lC' }),
  ]);

  it('emits only the targeted column key so unrelated values are preserved', () => {
    const actions = planBulkReview(entries, ['s3', 's1', 'missing'], 'review', 'Accepted', {
      orderedIds: ['s1', 's2', 's3'],
    });
    expect(actions).toEqual([
      { do: 'setValues', id: 's1', values: { [valueKey('review')]: 'Accepted' } },
      { do: 'setValues', id: 's3', values: { [valueKey('review')]: 'Accepted' } },
    ]);
  });

  it('supports onlyIfEmpty to avoid overwriting already-reviewed rows', () => {
    const actions = planBulkReview(entries, ['s1', 's2', 's3'], 'review', 'Pending', {
      orderedIds: ['s1', 's2', 's3'],
      onlyIfEmpty: true,
    });
    expect(actions).toEqual([
      { do: 'setValues', id: 's2', values: { [valueKey('review')]: 'Pending' } },
      { do: 'setValues', id: 's3', values: { [valueKey('review')]: 'Pending' } },
    ]);
  });
});

describe('planBulkRate', () => {
  const entries = toEntries([
    scenario('s1', 0, {
      [likelihoodKey('before')]: 'lA',
      [severityKey('before', 'people')]: 's4',
      [severityKey('before', 'env')]: 's2',
      [valueKey('owner')]: 'Sam',
    }),
    scenario('s2', 1, {
      [likelihoodKey('after')]: 'lB',
    }),
  ]);

  it('preserves non-mentioned stages, categories, and custom values', () => {
    const actions = planBulkRate(entries, ['s1', 's2'], 'before', {
      likelihood: 'lC',
      severities: { people: 's5', env: undefined },
    });
    expect(actions).toEqual([
      {
        do: 'setValues',
        id: 's1',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's5',
        },
      },
      {
        do: 'setValues',
        id: 's2',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's5',
        },
      },
    ]);
  });

  it('returns empty array when no fields are specified', () => {
    expect(planBulkRate(entries, ['s1'], 'before', {})).toEqual([]);
    expect(planBulkRate(entries, ['s1'], 'before', { severities: { people: undefined } })).toEqual([]);
  });

  it('supports clearing values via empty string or null, and onlyIfEmpty per field', () => {
    expect(planBulkRate(entries, ['s1'], 'before', { likelihood: null })).toEqual([
      { do: 'setValues', id: 's1', values: { [likelihoodKey('before')]: '' } },
    ]);

    const onlyEmpty = planBulkRate(
      entries,
      ['s1', 's2'],
      'before',
      { likelihood: 'lC', severities: { people: 's4' } },
      { onlyIfEmpty: true },
    );
    expect(onlyEmpty).toEqual([
      {
        do: 'setValues',
        id: 's2',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
        },
      },
    ]);
  });
});

describe('planBulkMove', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];

  it('moves adjacent rows up and down without scrambling order', () => {
    const up = planBulkMove(order, ['c', 'b'], -1);
    expect(applyMoves(order, up)).toEqual(['b', 'c', 'a', 'd', 'e']);

    const down = planBulkMove(order, ['b', 'c'], 1);
    expect(applyMoves(order, down)).toEqual(['a', 'd', 'b', 'c', 'e']);
  });

  it('clamps cleanly at top and bottom boundaries without swapping selected rows', () => {
    expect(planBulkMove(order, ['a', 'b'], -1)).toEqual([]);
    expect(planBulkMove(order, ['d', 'e'], 1)).toEqual([]);

    const up2 = planBulkMove(order, ['b', 'd'], -2);
    expect(applyMoves(order, up2)).toEqual(['b', 'd', 'a', 'c', 'e']);

    const down2 = planBulkMove(order, ['a', 'c'], 2);
    expect(applyMoves(order, down2)).toEqual(['b', 'd', 'a', 'e', 'c']);
  });

  it('moves non-adjacent rows while keeping relative order', () => {
    const up = planBulkMove(order, ['a', 'c', 'e'], -1);
    expect(applyMoves(order, up)).toEqual(['a', 'c', 'b', 'e', 'd']);

    const down = planBulkMove(order, ['a', 'c', 'e'], 1);
    expect(applyMoves(order, down)).toEqual(['b', 'a', 'd', 'c', 'e']);
  });

  it('returns empty for zero move or empty selection', () => {
    expect(planBulkMove(order, ['b'], 0)).toEqual([]);
    expect(planBulkMove(order, [], 1)).toEqual([]);
  });
});

describe('planBulkDelete and planBulkCopy', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('deletes in reverse display order and deduplicates', () => {
    expect(planBulkDelete(order, ['b', 'd', 'b', 'missing'])).toEqual([
      { do: 'delete', id: 'd' },
      { do: 'delete', id: 'b' },
    ]);
  });

  it('copies in reverse display order and deduplicates', () => {
    expect(planBulkCopy(order, ['a', 'c', 'a'])).toEqual([
      { do: 'copyScenario', id: 'c' },
      { do: 'copyScenario', id: 'a' },
    ]);
  });

  it('emits copyCause for cause records and expands bulk review to consequences', () => {
    const entries = toEntries([
      { id: 'c1', kind: 'cause', parent: 'd1', item: null, position: 0, text: 'Valve stuck', detail: '', values: {} },
      { id: 's1a', kind: 'scenario', parent: 'c1', item: null, position: 0, text: '', detail: 'A', values: {} },
      { id: 's1b', kind: 'scenario', parent: 'c1', item: null, position: 1, text: '', detail: 'B', values: {} },
    ]);
    expect(planBulkCopy(['c1'], ['c1'], entries)).toEqual([{ do: 'copyCause', id: 'c1' }]);
    expect(planBulkReview(entries, ['c1'], 'review', 'Accepted', { orderedIds: ['c1'] })).toEqual([
      { do: 'setValues', id: 's1a', values: { [valueKey('review')]: 'Accepted' } },
      { do: 'setValues', id: 's1b', values: { [valueKey('review')]: 'Accepted' } },
    ]);
    expect(planBulkReview(entries, ['c1'], 'cref', 'C-1', { orderedIds: ['c1'], causeSide: true })).toEqual([
      { do: 'setValues', id: 'c1', values: { [valueKey('cref')]: 'C-1' } },
    ]);
  });
});
