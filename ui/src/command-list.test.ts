import { describe, expect, it } from 'vitest';
import { find, grouped, keycaps, type Command } from './command-list';

const command = (name: string, more: Partial<Command> = {}): Command => ({ name, run: () => {}, ...more });
const names = (commands: Command[]) => commands.map((c) => c.name);

describe('the Ctrl+K list', () => {
  const all = [
    command('Save a copy', { group: 'File', keywords: 'clean send' }),
    command('New cause', { group: 'Edit' }),
    command('Go to node: Feed drum', { group: 'Go to' }),
    command('Go to deviation: Feed drum, High level', { group: 'Go to', searchOnly: true }),
    command('Something added later'),
  ];

  it('matches every word typed, in any order', () => {
    expect(names(find(all, 'drum go node'))).toEqual(['Go to node: Feed drum']);
  });

  it('also matches extra words that are not on screen', () => {
    expect(names(find(all, 'clean'))).toEqual(['Save a copy']);
  });

  it('keeps the long list of deviations until something is typed', () => {
    expect(names(find(all, ''))).not.toContain('Go to deviation: Feed drum, High level');
    expect(names(find(all, 'high level'))).toEqual(['Go to deviation: Feed drum, High level']);
  });

  it('puts the groups in one order, with the unnamed ones last', () => {
    expect(grouped(find(all, '')).map((g) => [g.name, names(g.commands)])).toEqual([
      ['Go to', ['Go to node: Feed drum']],
      ['Edit', ['New cause']],
      ['File', ['Save a copy']],
      ['Other', ['Something added later']],
    ]);
  });

  it('splits a shortcut into the keys to press', () => {
    expect(keycaps('Ctrl+Shift+D')).toEqual(['Ctrl', 'Shift', 'D']);
    expect(keycaps(undefined)).toEqual([]);
  });
});
