import { describe, expect, it } from 'vitest';
import { buildLegacyGovernanceMigration } from './study-actions';
import type { Action } from '../study/api';
import { checklistsOf } from '../checklists/checklists';
import {
  GOVERNANCE_ID,
  GOVERNANCE_NAME,
  applyGovernanceEdit,
  createDefaultGovernance,
  governanceOf,
  newChecklist,
  newChecklistQuestion,
  newDrawing,
  newParkingItem,
  newSession,
  newTeamMember,
  type GovernanceData,
} from '../study/governance';
import { toEntries, type Entries, type Entry } from '../study/model';
import { serializeSessionLog, sessionsOf } from '../study/session-log';

function setupEntry(name: string, detail: string): Entry {
  return {
    id: `setup:${name}`,
    kind: 'setup',
    parent: null,
    item: null,
    position: 0,
    text: name,
    detail,
    values: {},
  };
}

function applyActions(entries: Entries, actions: Action[]): Entries {
  const next = new Map(entries);
  for (const action of actions) {
    if (action.do === 'setSection') {
      next.set(`setup:${action.section}`, setupEntry(action.section, action.json));
    } else if (action.do === 'governance') {
      const updated = applyGovernanceEdit(governanceOf(next), action.edit);
      next.set(GOVERNANCE_ID, setupEntry(GOVERNANCE_NAME, JSON.stringify(updated)));
    } else if (action.do === 'batch') {
      const inner = applyActions(next, action.actions);
      next.clear();
      for (const [k, v] of inner) next.set(k, v);
    }
  }
  return next;
}

describe('buildLegacyGovernanceMigration (N2)', () => {
  it('migrates legacy parking lot, sessions, and checklists, clears legacy copies atomically, and never resurrects deleted items', async () => {
    const member1 = newTeamMember({
      id: 'mem-1',
      name: 'Alice Chen',
      role: 'Process Engineer',
      discipline: 'Process',
      company: 'Acme Chemical',
      email: 'alice@example.com',
    });
    const member2 = newTeamMember({
      id: 'mem-2',
      name: 'Bob Patel',
      role: 'Operations Lead',
      discipline: 'Operations',
      company: 'Acme Chemical',
      email: 'bob@example.com',
    });
    const drawing1 = newDrawing({
      id: 'drw-1',
      number: 'PID-1001',
      title: 'Feed Surge Drum',
      revision: 'Rev C',
      date: '2026-01-15',
      nodeIds: ['node-1'],
    });
    const drawing2 = newDrawing({
      id: 'drw-2',
      number: 'PID-1002',
      title: 'Reactor Overhead Condenser',
      revision: 'Rev B',
      date: '2026-02-01',
      nodeIds: ['node-2'],
    });
    const legacyParking = newParkingItem({
      id: 'pk-1',
      text: 'Confirm PSV-101 set pressure with relief study',
      category: 'data-needed',
      nodeId: 'node-1',
      owner: 'Alice Chen',
      status: 'open',
      resolution: 'Check latest sizing sheet',
      createdAt: '2026-03-01',
    });
    const legacySession = newSession({
      id: 'sess-1',
      date: '2026-03-01',
      label: 'Day 1 HAZOP',
      notes: 'Covered Node 1',
      attendeeIds: ['mem-1', 'mem-2'],
    });
    const customChecklist = newChecklist({
      id: 'chk-custom',
      title: 'Custom Relief Checklist',
      description: 'API 521 — Flare and relief verification',
      questions: [
        newChecklistQuestion({
          id: 'q-1',
          prompt: 'Are relief headers sloped toward the knockout drum?',
          status: 'no',
          notes: 'Verify low point drain on line 4"-FL-102',
          recommendationText: 'Walk down flare header slope',
        }),
      ],
    });
    const defaultGov = createDefaultGovernance();
    const answeredDefault = {
      ...defaultGov.checklists[0]!,
      questions: defaultGov.checklists[0]!.questions.map((q, idx) =>
        idx === 0 ? { ...q, status: 'yes' as const, notes: 'Verified in control room' } : q,
      ),
    };

    const legacyGov: GovernanceData = {
      parkingLot: [legacyParking],
      members: [member1, member2],
      sessions: [legacySession],
      drawings: [drawing1, drawing2],
      checklists: [answeredDefault, customChecklist],
    };

    let entries = toEntries([
      setupEntry(GOVERNANCE_NAME, JSON.stringify(legacyGov)),
      setupEntry('sessions', JSON.stringify({ activeSessionId: null, sessions: [], parkingLot: [] })),
      setupEntry('checklists', JSON.stringify({ checklists: [] })),
    ]);

    // 1. First open: migrate legacy items into unified stores AND clear legacy setup:governance copies.
    const firstActions = await buildLegacyGovernanceMigration(entries);
    expect(firstActions.length).toBeGreaterThanOrEqual(3);
    expect(firstActions.some((a) => a.do === 'setSection' && a.section === 'sessions')).toBe(true);
    expect(firstActions.some((a) => a.do === 'setSection' && a.section === 'checklists')).toBe(true);
    expect(firstActions.some((a) => a.do === 'governance' && a.edit.change === 'replace')).toBe(true);

    entries = applyActions(entries, firstActions);

    // Unified stores received the migrated data.
    const sessionsAfterFirst = sessionsOf(entries);
    expect(sessionsAfterFirst.parkingLot.map((p) => p.id)).toEqual(['pk-1']);
    expect(sessionsAfterFirst.parkingLot[0]?.title).toBe('Confirm PSV-101 set pressure with relief study');
    expect(sessionsAfterFirst.sessions.map((s) => s.id)).toEqual(['sess-1']);
    expect(sessionsAfterFirst.sessions[0]?.attendees.map((a) => a.name)).toEqual(['Alice Chen', 'Bob Patel']);

    const checklistsAfterFirst = checklistsOf(entries);
    expect(checklistsAfterFirst.checklists.map((c) => c.id)).toEqual(['human-factors', 'chk-custom']);

    // Legacy governance cleared parkingLot, sessions, checklists while preserving drawings & members.
    const govAfterFirst = governanceOf(entries);
    expect(govAfterFirst.parkingLot).toEqual([]);
    expect(govAfterFirst.sessions).toEqual([]);
    expect(govAfterFirst.checklists).toEqual([]);
    expect(govAfterFirst.drawings).toEqual([drawing1, drawing2]);
    expect(govAfterFirst.members).toEqual([member1, member2]);

    // 2. User deletes the parking lot item, session, and checklists from the unified stores.
    entries = applyActions(entries, [
      {
        do: 'setSection',
        section: 'sessions',
        json: serializeSessionLog({
          ...sessionsAfterFirst,
          parkingLot: [],
          sessions: [],
        }),
      },
      {
        do: 'setSection',
        section: 'checklists',
        json: JSON.stringify({ checklists: [] }),
      },
    ]);

    expect(sessionsOf(entries).parkingLot).toEqual([]);
    expect(sessionsOf(entries).sessions).toEqual([]);
    expect(checklistsOf(entries).checklists).toEqual([]);

    // 3. Study is reopened and migration runs again: NONE of the deleted items may come back.
    const secondActions = await buildLegacyGovernanceMigration(entries);
    expect(secondActions).toEqual([]);

    entries = applyActions(entries, secondActions);
    expect(sessionsOf(entries).parkingLot).toEqual([]);
    expect(sessionsOf(entries).sessions).toEqual([]);
    expect(checklistsOf(entries).checklists).toEqual([]);

    // Drawings and team members remain intact.
    const govAfterSecond = governanceOf(entries);
    expect(govAfterSecond.drawings).toEqual([drawing1, drawing2]);
    expect(govAfterSecond.members).toEqual([member1, member2]);
  });

  it('clears lingering legacy governance items even when they already exist in unified stores', async () => {
    const drawing = newDrawing({
      id: 'drw-keep',
      number: 'PID-2001',
      title: 'Column Overhead',
      revision: 'Rev 0',
      date: '2026-04-01',
      nodeIds: [],
    });
    const member = newTeamMember({
      id: 'mem-keep',
      name: 'Dana Kim',
      role: 'Facilitator',
      discipline: 'Process',
      company: 'Syncyclic',
      email: 'dana@example.com',
    });
    const legacyGov: GovernanceData = {
      parkingLot: [
        newParkingItem({ id: 'pk-existing', text: 'Already migrated item', category: 'question', owner: 'Dana' }),
      ],
      members: [member],
      sessions: [newSession({ id: 'sess-existing', label: 'Session 1', date: '2026-04-01', attendeeIds: ['mem-keep'] })],
      drawings: [drawing],
      checklists: [
        newChecklist({
          id: 'chk-existing',
          title: 'Existing Checklist',
          description: '',
          questions: [newChecklistQuestion({ id: 'q-existing', prompt: 'Check?', status: 'yes', notes: '' })],
        }),
      ],
    };

    let entries = toEntries([
      setupEntry(GOVERNANCE_NAME, JSON.stringify(legacyGov)),
      setupEntry(
        'sessions',
        JSON.stringify({
          activeSessionId: null,
          sessions: [
            {
              id: 'sess-existing',
              label: 'Session 1',
              date: '2026-04-01',
              startTime: '08:00',
              attendees: [],
              touchedNodeIds: [],
            },
          ],
          parkingLot: [
            {
              id: 'pk-existing',
              category: 'off-topic',
              title: 'Already migrated item',
              detail: '',
              owner: 'Dana',
              resolved: false,
              createdAt: '2026-04-01',
            },
          ],
        }),
      ),
      setupEntry(
        'checklists',
        JSON.stringify({
          checklists: [
            {
              id: 'chk-existing',
              title: 'Existing Checklist',
              standard: '',
              description: '',
              sections: ['General'],
              questions: [],
            },
          ],
        }),
      ),
    ]);

    const actions = await buildLegacyGovernanceMigration(entries);
    // No duplicate writes to sessions or checklists, only clearing setup:governance.
    expect(actions).toHaveLength(1);
    expect(actions[0]?.do).toBe('governance');

    entries = applyActions(entries, actions);
    expect(governanceOf(entries).parkingLot).toEqual([]);
    expect(governanceOf(entries).sessions).toEqual([]);
    expect(governanceOf(entries).checklists).toEqual([]);
    expect(governanceOf(entries).drawings).toEqual([drawing]);
    expect(governanceOf(entries).members).toEqual([member]);

    // Deleting the items afterward and reopening must not resurrect them.
    entries = applyActions(entries, [
      { do: 'setSection', section: 'sessions', json: JSON.stringify({ activeSessionId: null, sessions: [], parkingLot: [] }) },
      { do: 'setSection', section: 'checklists', json: JSON.stringify({ checklists: [] }) },
    ]);
    expect(await buildLegacyGovernanceMigration(entries)).toEqual([]);
  });

  it('does nothing on a fresh study with default untouched governance or missing setup:governance', async () => {
    expect(await buildLegacyGovernanceMigration(toEntries([]))).toEqual([]);

    const freshEntries = toEntries([
      setupEntry(GOVERNANCE_NAME, JSON.stringify(createDefaultGovernance())),
      setupEntry('sessions', JSON.stringify({ activeSessionId: null, sessions: [], parkingLot: [] })),
      setupEntry('checklists', JSON.stringify({ checklists: [] })),
    ]);
    expect(await buildLegacyGovernanceMigration(freshEntries)).toEqual([]);
  });
});
