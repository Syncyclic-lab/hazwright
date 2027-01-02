import { describe, expect, it } from 'vitest';
import { buildIndex, toEntries, type Entry } from './model';
import { canPromote, NEW_CAUSE, ON_STUDY, placeOf, promoteActions, promotedNow } from './recommendations';
import { dueInDays } from './tracking';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id, kind, parent: null, item: null, position: 0, text: '', detail: '', values: {}, ...more,
});
const base = [
  entry('n1', 'node', { text: 'Feed drum' }),
  entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
  entry('c1', 'cause', { parent: 'd1', text: 'Valve sticks' }),
  entry('s1', 'scenario', { parent: 'c1' }),
];
const study = (...more: Entry[]) => toEntries([...base, ...more]);
const rec = (more: Partial<Entry> = {}) => entry('r1', 'recommendation', { text: 'Train the crew', ...more });
const link = (id: string, item: string, parent = 's1') => entry(id, 'link', { parent, item });
const label = (values: Record<string, string>) => {
  const entries = study(rec({ values }));
  return placeOf(entries, buildIndex(entries), entries.get('r1')!).label;
};

describe('where a recommendation belongs', () => {
  it('names the study, the node or the deviation', () => {
    expect(label({ 'rec.level': 'study' })).toBe('Study-level');
    expect(label({ 'rec.level': 'node', 'rec.node': 'n1' })).toBe('Node 1: Feed drum');
    expect(label({ 'rec.level': 'node', 'rec.node': 'n1', 'rec.deviation': 'd1' })).toBe('Node 1: Feed drum, High level');
  });

  it('falls back to the study when its node was deleted', () => {
    expect(label({ 'rec.level': 'node', 'rec.node': 'gone', 'rec.deviation': 'd1' })).toBe('Study-level');
  });
});

describe('promoting', () => {
  it('needs wording, and the words of a new cause', () => {
    expect(canPromote('  ', ON_STUDY)).toBe(false);
    expect(canPromote('Do it', ON_STUDY)).toBe(true);
    expect(canPromote('Do it', { ...ON_STUDY, causeId: NEW_CAUSE })).toBe(false);
    expect(canPromote('Do it', { ...ON_STUDY, causeId: NEW_CAUSE, newCause: 'Pump trips' })).toBe(true);
  });

  it('makes one record on the study, with no cause', () => {
    const { itemId, actions } = promoteActions(study(), { text: ' Train the crew ', where: ON_STUDY, values: { 'rec.source': 'Checklist: Siting' } });
    expect(actions).toEqual([{
      do: 'addRecommendation', text: 'Train the crew', id: itemId,
      values: { 'rec.source': 'Checklist: Siting', 'rec.level': 'study', 'rec.node': '', 'rec.deviation': '' },
    }]);
  });

  it('puts it on a cause, old or new, only when one was chosen', () => {
    const where = { ...ON_STUDY, nodeId: 'n1', deviationId: 'd1' };
    expect(promoteActions(study(), { text: 'A', where }).actions.map((a) => a.do)).toEqual(['addRecommendation']);
    expect(promoteActions(study(), { text: 'A', where: { ...where, causeId: 's1' } }).actions).toContainEqual({ do: 'addItem', scenario: 's1', kind: 'recommendation', text: 'A' });
    const made = promoteActions(study(), { text: 'A', where: { ...where, causeId: NEW_CAUSE, newCause: 'Pump trips' } });
    expect(made.actions).toMatchObject([{ do: 'addScenario', deviation: 'd1', cause: 'Pump trips', items: [{ text: 'A', id: made.itemId }] }]);
  });

  it('promoted again, rewords the same recommendation and leaves it where it is', () => {
    const { itemId, actions } = promoteActions(study(rec(), link('k1', 'r1')), { text: 'Train both crews', where: null, itemId: 'r1' });
    expect(itemId).toBe('r1');
    expect(actions).toEqual([{ do: 'editItem', link: 'r1', text: 'Train both crews', everywhere: true }]);
  });

  it('moved, takes the old link away and makes no second one', () => {
    const { itemId, actions } = promoteActions(study(rec(), link('k1', 'r1')), { text: 'Train the crew', where: ON_STUDY, itemId: 'r1' });
    expect(itemId).toBe('r1');
    expect(actions).toEqual([
      { do: 'setValues', id: 'r1', values: { 'rec.level': 'study', 'rec.node': '', 'rec.deviation': '' } },
      { do: 'delete', id: 'k1' },
    ]);
  });

  it('starts again when the earlier one was deleted', () => {
    expect(promotedNow(study(), 'r1')).toBeNull();
    expect(promoteActions(study(), { text: 'A', where: ON_STUDY, itemId: 'r1' }).actions.map((a) => a.do)).toEqual(['addRecommendation']);
  });

  it('says where an earlier one is, and does not offer to move one that several causes use', () => {
    const second = entry('s2', 'scenario', { parent: 'c1', position: 1 });
    expect(promotedNow(study(rec(), link('k1', 'r1')), 'r1')).toMatchObject({ label: 'Feed drum, High level, Valve sticks', canMove: true });
    expect(promotedNow(study(rec(), second, link('k1', 'r1'), link('k2', 'r1', 's2')), 'r1')).toMatchObject({ label: '2 places', canMove: false });
  });
});

it('counts a due date from today on the calendar, over a month end', () => {
  expect(dueInDays(90, new Date(2026, 11, 15))).toBe('2027-03-15');
});
