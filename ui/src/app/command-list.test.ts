import { describe, expect, it } from 'vitest';
import { CATALOG, command as fromCatalog, DELETE_ITEM, PLACES, placeCommand, setupCommand, type CommandId } from './command-catalog';
import { find, grouped, keycaps, starting, withRecent, type Command } from './command-list';

const command = (name: string, more: Partial<Command> = {}): Command => ({ name, run: () => {}, ...more });
const names = (commands: Command[]) => commands.map((c) => c.name);
const nothing = () => {};

describe('the Ctrl+K list', () => {
  const all = [
    command('Save a copy', { group: 'File', keywords: 'clean send' }),
    command('New cause', { group: 'Edit', usual: true }),
    command('Undo', { group: 'Edit', usual: true }),
    command('Go to HAZOP', { group: 'Go to' }),
    command('Go to node: Feed drum', { group: 'Go to', searchOnly: true }),
    command('Go to deviation: Feed drum, High level', { group: 'Go to', searchOnly: true }),
    command('Something added later'),
  ];

  it('matches every word typed, in any order', () => {
    expect(names(find(all, 'drum node go'))).toEqual(['Go to node: Feed drum']);
  });

  it('also matches extra words that are not on screen', () => {
    expect(names(find(all, 'clean'))).toEqual(['Save a copy']);
  });

  it('finds the lines of the study once something is typed', () => {
    expect(names(starting(all, [])).filter((n) => n.includes('drum'))).toEqual([]);
    expect(names(find(all, 'high level'))).toEqual(['Go to deviation: Feed drum, High level']);
  });

  it('puts a name before keywords, and a whole word before part of one', () => {
    const list = [command('Steam trap'), command('Other', { keywords: 'team' }), command('Team list')];
    expect(names(find(list, 'team'))).toEqual(['Team list', 'Other', 'Steam trap']);
  });

  it('starts with what this screen is used for, then the places', () => {
    expect(grouped(starting(all, [])).map((g) => [g.name, names(g.commands)])).toEqual([
      ['Suggested', ['New cause', 'Undo']],
      ['Go to', ['Go to HAZOP']],
    ]);
  });

  it('puts what was used last first, once, and forgets what is no longer there', () => {
    expect(names(starting(all, ['Gone now', 'Undo', 'Save a copy'])).slice(0, 3)).toEqual(['Undo', 'Save a copy', 'New cause']);
  });

  it('remembers commands but not places or the names in a study', () => {
    expect(withRecent(['Undo', 'Redo'], command('Redo', { group: 'Edit' }))).toEqual(['Redo', 'Undo']);
    expect(withRecent(['Undo'], command('Go to HAZOP', { group: 'Go to' }))).toEqual(['Undo']);
    expect(withRecent(['Undo'], command('Go to node: Feed drum', { searchOnly: true }))).toEqual(['Undo']);
  });

  it('shows the heading of the best match first, and puts a command with none under Other', () => {
    expect(grouped(find(all, 'a')).map((g) => g.name)[0]).toBe('File');
    expect(grouped(find(all, 'later'))).toEqual([{ name: 'Other', commands: [all[6]] }]);
  });

  it('splits a shortcut into the keys to press', () => {
    expect(keycaps('Ctrl+Shift+D')).toEqual(['Ctrl', 'Shift', 'D']);
    expect(keycaps(undefined)).toEqual([]);
  });
});

describe('everyday words', () => {
  const tabs = [
    { id: 'matrix', name: 'Risk matrix' }, { id: 'hazop', name: 'HAZOP' }, { id: 'lopa', name: 'LOPA' },
    { id: 'appearance', name: 'Look & feel' }, { id: 'file', name: 'Save or load' },
  ];
  const all = [
    ...PLACES.map((p) => placeCommand(p, nothing)),
    ...(Object.keys(CATALOG) as CommandId[]).map((id) => fromCatalog(id, nothing, 'hazop')),
    ...tabs.map((t) => setupCommand(t, nothing)),
    { ...DELETE_ITEM, run: nothing },
  ];

  it.each([
    ['team', 'Go to Prep'],
    ['attendance', 'Start session'],
    ['font', 'Study setup: Look & feel'],
    ['colour', 'Study setup: Look & feel'],
    ['color', 'Study setup: Look & feel'],
    ['owner', 'Go to Recommendations'],
    ['due date', 'Go to Recommendations'],
    ['date due', 'Go to Recommendations'],
    ['safeguards', 'Go to Recommendations'],
    ['sign off', 'Go to Sign-off'],
    ['sign-off', 'Go to Sign-off'],
    ['signoff', 'Go to Sign-off'],
    ['approve', 'Go to Sign-off'],
    ['start session', 'Start session'],
    ['session start', 'Start session'],
    ['end session', 'End session'],
    ['delete safeguard', 'Remove this safeguard or recommendation'],
    ['delete recommendation', 'Remove this safeguard or recommendation'],
    ['save', 'Export study file'],
    ['save', 'Study setup: Save or load'],
    ['backup', 'Export study file'],
    ['back up', 'Export study file'],
    ['password', 'Save a password protected copy…'],
    ['print', 'Go to Report'],
    ['logo', 'Go to Report'],
    ['node type', 'Study setup: HAZOP'],
    ['node types', 'Study setup: HAZOP'],
    ['drawing', 'Go to P&ID'],
    ['pid', 'Go to P&ID'],
    ['P&ID', 'Go to P&ID'],
    ['appendix', 'Go to Report'],
    ['MOC', 'Go to Revalidation'],
    ['what-if', 'Go to Methods'],
    ['what if', 'Go to Methods'],
    ['whatif', 'Go to Methods'],
    ['FMEA', 'Go to Methods'],
    ['dust', 'Go to Methods'],
    ['SCE', 'Go to Safety critical equipment'],
  ])('%s finds %s near the top', (typed, wanted) => {
    expect(names(find(all, typed)).slice(0, 3)).toContain(wanted);
  });

  it('gives every place and command its own name', () => {
    expect(new Set(names(all)).size).toBe(all.length);
  });

  it('offers a short list on every screen before anything is typed', () => {
    for (const { view } of PLACES) {
      const list = starting((Object.keys(CATALOG) as CommandId[]).map((id) => fromCatalog(id, nothing, view)), []);
      expect(list.length).toBeGreaterThanOrEqual(3);
      expect(list.length).toBeLessThanOrEqual(7);
    }
  });
});
