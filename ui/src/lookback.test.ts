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

  it('reads cause wording and cause-side values from the parent cause, prefixes sub-rows a/b/c, skips blank causes, and handles legacy rows', async () => {
    const { subrowStudy } = await import('./walk-fixture');
    const study = subrowStudy([
      entry('setup:hazop', 'setup', {
        detail: JSON.stringify({
          columns: [
            column('cause', 'Cause', 'text'),
            column('tag', 'Tag', 'text'),
            column('consequence', 'Consequence', 'text'),
            column('safeguards', 'Safeguards', 'text'),
          ],
        }),
      }),
    ]);
    study.get('c1')!.values['col.tag'] = 'LT-101';
    const history = recorded(study, buildIndex(study));
    expect(history.deviations).toHaveLength(2);
    const high = history.deviations[0]!;
    expect(high.causes.map((c) => [c.id, c.cells[0]![0], c.cells[1]![0], c.cells[2]![0]])).toEqual([
      ['s1a', 'Level transmitter reads low', 'LT-101', 'a. Drum overfills'],
      ['s1b', 'Level transmitter reads low', 'LT-101', 'b. Relief valve lifts to flare'],
      ['s1c', 'Level transmitter reads low', 'LT-101', 'c. Liquid carry-over to compressor'],
      ['s2', 'Outlet valve fails closed', '', 'Drum overfills'],
    ]);
    // Legacy row under d2
    expect(history.deviations[1]!.causes[0]!.cells[0]).toEqual(['Legacy cause wording']);
  });
});
