import { describe, expect, it } from 'vitest';
import { buildIndex, toEntries, type Entry } from '../study/model';
import { REC_KEY } from '../study/recommendations';
import { unfinishedIn } from './unfinished';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry =>
  ({ id, kind, parent: null, item: null, position: 1, text: id, detail: '', values: {}, ...more });
const said = (list: Entry[], quality = 0, hasHazop = true) => {
  const entries = toEntries(list);
  return unfinishedIn(entries, buildIndex(entries), quality, hasHazop).map((u) => u.text);
};
const node = entry('node', 'node'), deviation = (id: string) => entry(id, 'deviation', { parent: 'node' });
const row = (parent: string, values = {}) => [
  entry(`${parent}-cause`, 'cause', { parent }), entry(`${parent}-row`, 'scenario', { parent: `${parent}-cause`, detail: 'Drum overfills', values }),
];
const rec = (id: string, values: Record<string, string>) => entry(id, 'recommendation', { values: { [REC_KEY.level]: 'study', ...values } });

describe('what is unfinished before signing', () => {
  it('counts deviations that are not done, quality findings and recommendations without an owner', () => {
    expect(said([node, deviation('High level'), deviation('Low level'), ...row('High level')])).toEqual(['1 deviation not done']);
    expect(said([node, deviation('High level'), ...row('High level')], 2)).toEqual(['2 open quality findings']);
    expect(said([rec('a', {}), rec('b', { owner: 'Bo' }), rec('c', { status: 'Closed' }), entry('unused', 'recommendation')], 0, false)).toEqual([
      '1 recommendation with no owner',
    ]);
  });

  it('counts rows when progress goes by a column', () => {
    const column = (name: string) => entry('setup:hazop', 'setup', { detail: JSON.stringify({ columns: [{ id: 'review', name, type: 'list', choices: [] }] }) });
    const rows = [node, deviation('High level'), ...row('High level')];
    expect(said([column('Review'), ...rows])).toEqual(['1 row not yet reviewed']);
    expect(said([column('Status'), ...rows])).toEqual(['1 row with no Status yet']);
  });

  it('does not call an empty HAZOP finished, and leaves it out of a study without one', () => {
    expect(said([])).toEqual(['nothing recorded in the HAZOP']);
    expect(said([], 0, false)).toEqual([]);
  });
});
