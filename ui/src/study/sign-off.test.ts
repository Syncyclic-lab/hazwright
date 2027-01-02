import { describe, expect, it } from 'vitest';
import type { Action } from './api';
import { toEntries, type Entries, type Entry } from './model';
import {
  addSignerAction, addTeamAction, changedSince, decideAction, removeSignerAction, savedSigners, setSignerAction, signersOf, teamNotListed,
} from './sign-off';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry =>
  ({ id, kind, parent: null, item: null, position: 1, text: '', detail: '', values: {}, ...more });
const setting = (name: string, value: unknown) => entry(`setup:${name}`, 'setup', { text: name, detail: JSON.stringify(value) });
const withEntry = (entries: Entries, e: Entry): Entries => new Map(entries).set(e.id, e);
/** What Rust does with a section. */
const after = (entries: Entries, action: Action): Entries => {
  if (action.do !== 'setSection') throw new Error(`not expected: ${action.do}`);
  return withEntry(entries, setting(action.section, JSON.parse(action.json)));
};
const member = (name: string, more: object = {}) => ({ id: name, name, role: '', discipline: 'Engineering', company: '', confirmed: true, ...more });
const team = [
  member('Ann Lee', { role: 'PHA Facilitator', discipline: 'Facilitator' }),
  member('Ann Lee', { id: 'ann2', role: 'Scribe', discipline: 'Scribe' }),
  member('Bo Ray'),
];
const study = () => toEntries([
  entry('cause', 'cause', { text: 'Valve shuts', values: { 'col.review': '' } }),
  entry('rec', 'recommendation', { text: 'Add a trip', values: { owner: 'Bo' } }),
  setting('prep', { scope: 'Unit 4', teamRoster: team, teamTaken: true }),
  setting('signoff', {}),
]);

describe('the sign-off list', () => {
  it('starts as the team, each person once, and stores nothing until it is changed', () => {
    expect(signersOf(study()).map((s) => [s.name, s.role, s.decision])).toEqual([
      ['Ann Lee', 'PHA Facilitator, Scribe', 'notYet'], ['Bo Ray', 'Engineering', 'notYet'],
    ]);
    expect(savedSigners(study())).toEqual([]);
    expect(signersOf(new Map())).toEqual([]);
  });

  it('keeps the whole list once one person is changed, added or removed', () => {
    let s = after(study(), setSignerAction(study(), 'Bo Ray', { comment: 'Close R1 first' }));
    expect(savedSigners(s).map((p) => p.name)).toEqual(['Ann Lee', 'Bo Ray']);
    s = after(s, addSignerAction(s, 'new'));
    expect(savedSigners(s)).toHaveLength(2); // a blank line is not printed
    s = after(s, setSignerAction(s, 'new', { name: 'Cy Dunn' }));
    s = after(s, removeSignerAction(s, 'Bo Ray'));
    expect(signersOf(s).map((p) => p.name)).toEqual(['Ann Lee', 'Cy Dunn']);
    expect(teamNotListed(s).map((p) => p.name)).toEqual(['Bo Ray']);
    s = after(s, addTeamAction(s));
    expect(signersOf(s).map((p) => p.name)).toEqual(['Ann Lee', 'Cy Dunn', 'Bo Ray']);
  });

  it('reads a damaged or unknown decision as Not yet', () => {
    expect(signersOf(toEntries([setting('signoff', { people: [null, { name: 'Ann', decision: 'maybe' }] })]))).toEqual([
      { id: 'row:0', name: 'Ann', role: '', decision: 'notYet', date: '', comment: '' },
    ]);
  });
});

describe('a decision', () => {
  const approved = (decision: 'approved' | 'approvedWithComments' = 'approved') => after(study(), decideAction(study(), 'Bo Ray', decision, '2027-01-02'));
  const bo = (s: Entries) => signersOf(s).find((p) => p.name === 'Bo Ray')!;

  it('is dated, and the date goes when it is taken back', () => {
    expect(bo(approved())).toMatchObject({ decision: 'approved', date: '2027-01-02' });
    const s = after(approved(), decideAction(approved(), 'Bo Ray', 'notYet'));
    expect(bo(s)).toMatchObject({ decision: 'notYet', date: '' });
    expect(bo(s).approvedStudy).toBeUndefined();
  });

  it('says when the study changed after an approval, until it is approved again or the change is undone', () => {
    const s = approved('approvedWithComments');
    expect(changedSince(s, bo(s))).toBe(false);
    const edited = withEntry(s, entry('cause', 'cause', { text: 'Valve fails shut' }));
    expect(changedSince(edited, bo(edited))).toBe(true);
    const again = after(edited, decideAction(edited, 'Bo Ray', 'approvedWithComments'));
    expect(changedSince(again, bo(again))).toBe(false);
    const undone = withEntry(edited, s.get('cause')!);
    expect(changedSince(undone, bo(undone))).toBe(false);
  });

  it('counts a changed scope, matrix, drawing revision, new row or deleted row', () => {
    const s = approved();
    const changes = [
      setting('prep', { scope: 'Units 4 and 5', teamRoster: team, teamTaken: true }),
      setting('matrix', { cells: [['high']] }),
      setting('pid', { drawings: [{ number: 'PID-1', revision: 'B' }] }),
      entry('cause2', 'cause', { text: 'Pump trips' }),
      entry('rec', 'recommendation', { text: 'Add two trips', values: { owner: 'Bo' } }),
    ];
    for (const e of changes) expect(changedSince(withEntry(s, e), bo(s)), e.id).toBe(true);
    const fewer = new Map(s);
    fewer.delete('cause');
    expect(changedSince(fewer, bo(s))).toBe(true);
  });

  it('leaves out the follow-up of actions, the team, sessions, looks and other sign-offs', () => {
    const s = approved();
    const kept = [
      entry('rec', 'recommendation', { text: 'Add a trip', values: { owner: 'Cy', status: 'Closed', dueDate: '2027-03-01' } }),
      entry('cause', 'cause', { text: 'Valve shuts' }), // a blank value is the same as none
      setting('prep', { scope: 'Unit 4', teamRoster: [], teamTaken: true }),
      setting('sessions', { sessions: [{ id: 's1' }] }),
      setting('appearance', { fontSizePx: 15 }),
      setting('pid', { drawings: [{ number: 'PID-1', revision: '' }], markups: [{ id: 'm' }] }),
    ];
    for (const e of kept) expect(changedSince(withEntry(s, e), bo(s)), e.id).toBe(false);
    const other = after(s, decideAction(s, 'Ann Lee', 'approved'));
    expect(changedSince(other, bo(other))).toBe(false);
  });

  it('never marks a study that was not approved', () => {
    const s = after(study(), decideAction(study(), 'Bo Ray', 'notApproved'));
    const edited = withEntry(s, entry('cause', 'cause', { text: 'Valve fails shut' }));
    expect(changedSince(edited, bo(edited))).toBe(false);
  });
});
