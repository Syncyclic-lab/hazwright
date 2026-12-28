import { describe, expect, it } from 'vitest';
import { buildIndex, toEntries, type Entry } from './model';
import { recorded } from './lookback';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id,
  kind,
  parent: null,
  item: null,
  position: 0,
  text: id,
  detail: '',
  values: {},
  ...more,
});

const column = (id: string, name: string, type: string, hidden = false) => ({
  id,
  name,
  type,
  choices: [],
  width: 'normal',
  hidden,
  builtin: false,
});

describe('recorded', () => {
  it('follows the team’s columns, in study order, leaving out empty deviations', () => {
    const study = toEntries([
      entry('setup:hazop', 'setup', {
        detail: JSON.stringify({
          columns: [
            column('cause', 'Cause', 'text'),
            column('consequence', 'Effect', 'text', true),
            column('who', 'Owner', 'text'),
            column('safeguards', 'Safeguards', 'text'),
          ],
        }),
      }),
      entry('n', 'node', { text: 'Drum' }),
      entry('low', 'deviation', { parent: 'n', position: 1, text: 'Low level' }),
      entry('high', 'deviation', { parent: 'n', position: 0, text: 'High level' }),
      entry('s', 'scenario', { parent: 'high', text: 'Valve shuts', values: { 'col.who': 'Sam' } }),
      entry('trip', 'safeguard', { text: 'Level trip' }),
      entry('l', 'link', { parent: 's', item: 'trip' }),
    ]);
    const history = recorded(study, buildIndex(study));
    expect(history.columns).toEqual(['Cause', 'Owner', 'Safeguards']);
    expect(history.deviations).toEqual([
      {
        id: 'high',
        node: 'Drum',
        deviation: 'High level',
        causes: [{ id: 's', cells: [['Valve shuts'], ['Sam'], ['Level trip']] }],
      },
    ]);
  });
});
