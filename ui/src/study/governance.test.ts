import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHECKLISTS,
  DEFAULT_GOVERNANCE,
  GOVERNANCE_ID,
  GOVERNANCE_NAME,
  applyGovernanceEdit,
  attendanceMatrix,
  checklistSummary,
  createDefaultGovernance,
  drawingByNode,
  governanceOf,
  newChecklist,
  newChecklistQuestion,
  newDrawing,
  newParkingItem,
  newSession,
  newTeamMember,
  openParkingCount,
  parseGovernance,
  type GovernanceData,
} from './governance';
import { toEntries, type Entry } from './model';

function setupEntry(detail: string): Entry {
  return {
    id: GOVERNANCE_ID,
    kind: 'setup',
    parent: null,
    item: null,
    position: 0,
    text: GOVERNANCE_NAME,
    detail,
    values: {},
  };
}

describe('defaults and reading', () => {
  it('seeds OSHA 1910.119(e) checklists in DEFAULT_GOVERNANCE', () => {
    expect(GOVERNANCE_ID).toBe('setup:governance');
    expect(GOVERNANCE_NAME).toBe('governance');
    expect(DEFAULT_GOVERNANCE.parkingLot).toEqual([]);
    expect(DEFAULT_GOVERNANCE.members).toEqual([]);
    expect(DEFAULT_GOVERNANCE.sessions).toEqual([]);
    expect(DEFAULT_GOVERNANCE.drawings).toEqual([]);

    const ids = DEFAULT_CHECKLISTS.map((c) => c.id);
    expect(ids).toEqual(['human-factors', 'facility-siting', 'previous-incidents']);
    for (const checklist of DEFAULT_CHECKLISTS) {
      expect(checklist.questions.length).toBeGreaterThanOrEqual(5);
      for (const question of checklist.questions) {
        expect(question.status).toBe('unanswered');
        expect(question.notes).toBe('');
      }
    }
  });

  it('createDefaultGovernance returns isolated clones', () => {
    const a = createDefaultGovernance();
    const b = createDefaultGovernance();
    a.checklists[0]!.questions[0]!.status = 'yes';
    expect(b.checklists[0]!.questions[0]!.status).toBe('unanswered');
    expect(DEFAULT_GOVERNANCE.checklists[0]!.questions[0]!.status).toBe('unanswered');
  });

  it('falls back to DEFAULT_GOVERNANCE when setup:governance is missing or invalid', () => {
    expect(governanceOf(toEntries([]))).toEqual(DEFAULT_GOVERNANCE);
    expect(governanceOf(toEntries([setupEntry('')]))).toEqual(DEFAULT_GOVERNANCE);
    expect(governanceOf(toEntries([setupEntry('{not json')]))).toEqual(DEFAULT_GOVERNANCE);
  });

  it('fills missing arrays on partial JSON and preserves explicit empty checklists', () => {
    const partial = parseGovernance(JSON.stringify({ members: [newTeamMember({ id: 'm1', name: 'Alice' })] }));
    expect(partial.members).toHaveLength(1);
    expect(partial.parkingLot).toEqual([]);
    expect(partial.sessions).toEqual([]);
    expect(partial.drawings).toEqual([]);
    expect(partial.checklists).toHaveLength(3);

    const emptyChecklists = parseGovernance(JSON.stringify({ checklists: [] }));
    expect(emptyChecklists.checklists).toEqual([]);
  });

  it('caches parsed governanceOf per Entry reference and updates on a new Entry', () => {
    const e1 = setupEntry(JSON.stringify({ ...createDefaultGovernance(), parkingLot: [newParkingItem({ id: 'p1', text: 'One' })] }));
    const entries1 = toEntries([e1]);
    const r1 = governanceOf(entries1);
    const r2 = governanceOf(entries1);
    expect(r1).toBe(r2);
    expect(r1.parkingLot).toHaveLength(1);

    const e2 = setupEntry(JSON.stringify({ ...createDefaultGovernance(), parkingLot: [] }));
    const r3 = governanceOf(toEntries([e2]));
    expect(r3).not.toBe(r1);
    expect(r3.parkingLot).toHaveLength(0);
  });

  it('round-trips cleanly through JSON serialization', () => {
    let data = createDefaultGovernance();
    data = applyGovernanceEdit(data, {
      change: 'addParkingItem',
      item: newParkingItem({ id: 'p1', text: 'Check PSV sizing', category: 'data-needed', nodeId: 'n1', owner: 'Bob' }),
    });
    data = applyGovernanceEdit(data, {
      change: 'addMember',
      member: newTeamMember({ id: 'm1', name: 'Bob', role: 'Process', discipline: 'Eng', company: 'Acme', email: 'bob@acme.test' }),
    });
    data = applyGovernanceEdit(data, {
      change: 'addSession',
      session: newSession({ id: 's1', date: '2026-12-01', label: 'Day 1', notes: 'Nodes 1-2', attendeeIds: ['m1'] }),
    });
    data = applyGovernanceEdit(data, {
      change: 'addDrawing',
      drawing: newDrawing({ id: 'd1', number: 'PID-101', title: 'Feed Drum', revision: 'B', date: '2026-01-10', nodeIds: ['n1'] }),
    });
    const roundTripped = parseGovernance(JSON.stringify(data));
    expect(roundTripped).toEqual(data);
  });
});

describe('parking lot edits and openParkingCount', () => {
  it('supports add, update, promote, and remove without mutating input', () => {
    const start = createDefaultGovernance();
    const p1 = newParkingItem({ id: 'p1', text: 'Verify valve fail position', category: 'question', nodeId: 'n1', deviationId: 'dev1', owner: 'Alex', createdAt: '2026-12-01' });
    const p2 = newParkingItem({ id: 'p2', text: 'Pull relief basis', category: 'data-needed', createdAt: '2026-12-02' });

    let state = applyGovernanceEdit(start, { change: 'addParkingItem', item: p1 });
    state = applyGovernanceEdit(state, { change: 'addParkingItem', item: p2 });
    expect(start.parkingLot).toHaveLength(0);
    expect(openParkingCount(state)).toBe(2);

    // Resolve p1
    state = applyGovernanceEdit(state, {
      change: 'updateParkingItem',
      id: 'p1',
      patch: { status: 'resolved', resolution: 'Confirmed fail-closed', deviationId: undefined },
    });
    expect(state.parkingLot[0]!.status).toBe('resolved');
    expect(state.parkingLot[0]!.resolution).toBe('Confirmed fail-closed');
    expect('deviationId' in state.parkingLot[0]!).toBe(false);
    expect(openParkingCount(state)).toBe(1);

    // Promote p2
    state = applyGovernanceEdit(state, {
      change: 'markPromoted',
      id: 'p2',
      promotedItemId: 'rec-42',
    });
    expect(state.parkingLot[1]!.status).toBe('promoted');
    expect(state.parkingLot[1]!.promotedItemId).toBe('rec-42');
    expect(state.parkingLot[1]!.resolution).toBe('Promoted to recommendation');
    expect(openParkingCount(state)).toBe(0);

    // Explicit resolution overrides default text
    state = applyGovernanceEdit(state, {
      change: 'markPromoted',
      id: 'p2',
      resolution: 'Added as R7',
    });
    expect(state.parkingLot[1]!.resolution).toBe('Added as R7');

    // Remove p1
    state = applyGovernanceEdit(state, { change: 'removeParkingItem', id: 'p1' });
    expect(state.parkingLot.map((i) => i.id)).toEqual(['p2']);

    // Unknown ID is a safe no-op
    const unchanged = applyGovernanceEdit(state, { change: 'updateParkingItem', id: 'missing', patch: { owner: 'X' } });
    expect(unchanged.parkingLot).toEqual(state.parkingLot);
  });
});

describe('team roster, sessions, and attendanceMatrix', () => {
  function seeded(): GovernanceData {
    let state = createDefaultGovernance();
    state = applyGovernanceEdit(state, { change: 'addMember', member: newTeamMember({ id: 'm1', name: 'Alice', role: 'Facilitator' }) });
    state = applyGovernanceEdit(state, { change: 'addMember', member: newTeamMember({ id: 'm2', name: 'Ben', role: 'Operations' }) });
    state = applyGovernanceEdit(state, { change: 'addMember', member: newTeamMember({ id: 'm3', name: 'Cara', role: 'I&E' }) });
    state = applyGovernanceEdit(state, { change: 'addSession', session: newSession({ id: 's1', label: 'Session 1', date: '2026-12-01' }) });
    state = applyGovernanceEdit(state, { change: 'addSession', session: newSession({ id: 's2', label: 'Session 2', date: '2026-12-02' }) });
    return state;
  }

  it('tracks attendance toggles without duplicates and computes row/column totals', () => {
    let state = seeded();
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's1', memberId: 'm1', present: true });
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's1', memberId: 'm1', present: true });
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's1', memberId: 'm2', present: true });
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's2', memberId: 'm1', present: true });
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's2', memberId: 'm3', present: true });

    // No duplicate attendeeIds
    expect(state.sessions[0]!.attendeeIds).toEqual(['m1', 'm2']);

    const mat = attendanceMatrix(state);
    expect(mat.isPresent('m1', 's1')).toBe(true);
    expect(mat.isPresent('m1', 's2')).toBe(true);
    expect(mat.isPresent('m2', 's1')).toBe(true);
    expect(mat.isPresent('m2', 's2')).toBe(false);
    expect(mat.isPresent('m3', 's1')).toBe(false);
    expect(mat.isPresent('m3', 's2')).toBe(true);
    expect(mat.isPresent('unknown', 's1')).toBe(false);

    expect(mat.memberTotals).toEqual({ m1: 2, m2: 1, m3: 1 });
    expect(mat.sessionTotals).toEqual({ s1: 2, s2: 2 });

    // Unchecking updates totals
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's1', memberId: 'm2', present: false });
    const mat2 = attendanceMatrix(state);
    expect(mat2.isPresent('m2', 's1')).toBe(false);
    expect(mat2.memberTotals.m2).toBe(0);
    expect(mat2.sessionTotals.s1).toBe(1);
  });

  it('ignores adding attendance for a nonexistent member and cascades member removal', () => {
    let state = seeded();
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's1', memberId: 'ghost', present: true });
    expect(state.sessions[0]!.attendeeIds).toEqual([]);

    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's1', memberId: 'm1', present: true });
    state = applyGovernanceEdit(state, { change: 'setAttendance', sessionId: 's2', memberId: 'm1', present: true });
    state = applyGovernanceEdit(state, { change: 'updateMember', id: 'm1', patch: { role: 'Lead Facilitator' } });
    expect(state.members[0]!.role).toBe('Lead Facilitator');

    state = applyGovernanceEdit(state, { change: 'removeMember', id: 'm1' });
    expect(state.members.map((m) => m.id)).toEqual(['m2', 'm3']);
    expect(state.sessions[0]!.attendeeIds).toEqual([]);
    expect(state.sessions[1]!.attendeeIds).toEqual([]);
  });

  it('ignores stale attendeeIds in attendanceMatrix and supports session update/remove', () => {
    let state = seeded();
    state = applyGovernanceEdit(state, {
      change: 'updateSession',
      id: 's1',
      patch: { notes: 'Completed Node 1', attendeeIds: ['m2', 'stale-id', 'm2'] },
    });
    expect(state.sessions[0]!.attendeeIds).toEqual(['m2', 'stale-id']);
    const mat = attendanceMatrix(state);
    expect(mat.sessionTotals.s1).toBe(1);
    expect(mat.memberTotals.m2).toBe(1);

    state = applyGovernanceEdit(state, { change: 'removeSession', id: 's2' });
    expect(state.sessions.map((s) => s.id)).toEqual(['s1']);
  });
});

describe('drawings and drawingByNode', () => {
  it('links and unlinks drawings to nodes without duplicates', () => {
    let state = createDefaultGovernance();
    const d1 = newDrawing({ id: 'd1', number: 'PID-101', title: 'Feed Drum', revision: 'A', nodeIds: ['n1'] });
    const d2 = newDrawing({ id: 'd2', number: 'PID-102', title: 'Reactor', revision: 'B', nodeIds: [] });

    state = applyGovernanceEdit(state, { change: 'addDrawing', drawing: d1 });
    state = applyGovernanceEdit(state, { change: 'addDrawing', drawing: d2 });
    state = applyGovernanceEdit(state, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n1', linked: true });
    state = applyGovernanceEdit(state, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n2', linked: true });
    state = applyGovernanceEdit(state, { change: 'setDrawingNode', drawingId: 'd2', nodeId: 'n2', linked: true });
    state = applyGovernanceEdit(state, { change: 'updateDrawing', id: 'd1', patch: { revision: 'C' } });

    expect(state.drawings[0]!.nodeIds).toEqual(['n1', 'n2']);
    expect(state.drawings[0]!.revision).toBe('C');

    const byNode = drawingByNode(state);
    expect(byNode.get('n1')?.map((d) => d.id)).toEqual(['d1']);
    expect(byNode.get('n2')?.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(byNode.get('n3')).toBeUndefined();

    // Unlink & remove
    state = applyGovernanceEdit(state, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n2', linked: false });
    expect(drawingByNode(state).get('n2')?.map((d) => d.id)).toEqual(['d2']);

    state = applyGovernanceEdit(state, { change: 'removeDrawing', id: 'd2' });
    expect(drawingByNode(state).get('n2')).toBeUndefined();
  });

  it('deduplicates repeated nodeIds already present in raw data', () => {
    const raw: GovernanceData = {
      ...createDefaultGovernance(),
      drawings: [{ id: 'd1', number: 'PID-1', title: '', revision: '', date: '', nodeIds: ['n1', 'n1'] }],
    };
    expect(drawingByNode(raw).get('n1')).toHaveLength(1);
  });
});

describe('checklists and checklistSummary', () => {
  it('computes accurate counts and completion percentage for seeded defaults', () => {
    const state = createDefaultGovernance();
    const summary = checklistSummary(state);
    const expectedTotal = DEFAULT_CHECKLISTS.reduce((sum, c) => sum + c.questions.length, 0);
    expect(summary.total).toBe(expectedTotal);
    expect(summary.answered).toBe(0);
    expect(summary.unanswered).toBe(expectedTotal);
    expect(summary.percentComplete).toBe(0);
    expect(summary.byChecklist['human-factors']?.total).toBe(6);
    expect(summary.byChecklist['facility-siting']?.total).toBe(6);
    expect(summary.byChecklist['previous-incidents']?.total).toBe(5);
  });

  it('supports status/notes/recommendation edits, custom checklists, and question add/remove', () => {
    let state = createDefaultGovernance();
    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'human-factors',
      questionId: 'hf-1',
      patch: { status: 'yes', notes: 'Walkdown verified valve tags.' },
    });
    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'human-factors',
      questionId: 'hf-2',
      patch: { status: 'no', notes: 'Alarm flood on compressor trip.', recommendationText: 'Perform alarm rationalization.' },
    });
    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'facility-siting',
      questionId: 'fs-1',
      patch: { status: 'na', notes: 'No occupied buildings within hazard zone.' },
    });

    // Clear recommendationText cleanly
    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'human-factors',
      questionId: 'hf-2',
      patch: { notes: 'Still reviewing alarm count.' },
    });
    expect(state.checklists[0]!.questions[1]!.recommendationText).toBe('Perform alarm rationalization.');

    const summary = checklistSummary(state);
    expect(summary.yes).toBe(1);
    expect(summary.no).toBe(1);
    expect(summary.na).toBe(1);
    expect(summary.answered).toBe(3);
    expect(summary.unanswered).toBe(summary.total - 3);
    expect(summary.withNotes).toBe(3);
    expect(summary.withRecommendations).toBe(1);
    expect(summary.percentComplete).toBe(Math.round((3 / summary.total) * 100));
    expect(summary.byChecklist['human-factors']?.no).toBe(1);

    // Add custom checklist & question
    const custom = newChecklist({ id: 'custom-1', title: 'RAGAGEP', description: 'API/ASME check' });
    state = applyGovernanceEdit(state, { change: 'addChecklist', checklist: custom });
    state = applyGovernanceEdit(state, {
      change: 'addChecklistQuestion',
      checklistId: 'custom-1',
      question: newChecklistQuestion({ id: 'cq-1', prompt: 'Is vessel stamped to ASME VIII?' }),
    });
    expect(checklistSummary(state).byChecklist['custom-1']?.total).toBe(1);

    // Remove question & checklist
    state = applyGovernanceEdit(state, { change: 'removeChecklistQuestion', checklistId: 'custom-1', questionId: 'cq-1' });
    expect(checklistSummary(state).byChecklist['custom-1']?.total).toBe(0);
    expect(checklistSummary(state).byChecklist['custom-1']?.percentComplete).toBe(0);

    state = applyGovernanceEdit(state, { change: 'removeChecklist', id: 'custom-1' });
    expect(state.checklists).toHaveLength(3);

    // Empty checklist list handles divide-by-zero cleanly
    const emptied = applyGovernanceEdit(state, {
      change: 'replace',
      data: { parkingLot: [], members: [], sessions: [], drawings: [], checklists: [] },
    });
    const emptySummary = checklistSummary(emptied);
    expect(emptySummary.total).toBe(0);
    expect(emptySummary.percentComplete).toBe(0);
  });

  it('deletes recommendationText when explicitly patched to undefined', () => {
    let state = createDefaultGovernance();
    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'human-factors',
      questionId: 'hf-1',
      patch: { recommendationText: 'Add tag' },
    });
    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'human-factors',
      questionId: 'hf-1',
      patch: { recommendationText: undefined },
    });
    expect('recommendationText' in state.checklists[0]!.questions[0]!).toBe(false);
  });

  it('clears nullable optional fields with null and preserves null in JSON.stringify', () => {
    let state = createDefaultGovernance();
    state = applyGovernanceEdit(state, {
      change: 'addParkingItem',
      item: newParkingItem({
        id: 'p1',
        text: 'Verify relief case',
        nodeId: 'n1',
        deviationId: 'd1',
        promotedItemId: 'r1',
      }),
    });
    const parkingPatch = {
      change: 'updateParkingItem' as const,
      id: 'p1',
      patch: { nodeId: null, deviationId: null, promotedItemId: null },
    };
    expect(JSON.parse(JSON.stringify(parkingPatch)).patch).toEqual({
      nodeId: null,
      deviationId: null,
      promotedItemId: null,
    });
    state = applyGovernanceEdit(state, parkingPatch);
    expect('nodeId' in state.parkingLot[0]!).toBe(false);
    expect('deviationId' in state.parkingLot[0]!).toBe(false);
    expect('promotedItemId' in state.parkingLot[0]!).toBe(false);

    state = applyGovernanceEdit(state, {
      change: 'updateChecklistQuestion',
      checklistId: 'human-factors',
      questionId: 'hf-1',
      patch: { recommendationText: 'Label valve' },
    });
    const checklistPatch = {
      change: 'updateChecklistQuestion' as const,
      checklistId: 'human-factors',
      questionId: 'hf-1',
      patch: { recommendationText: null },
    };
    expect(JSON.parse(JSON.stringify(checklistPatch)).patch).toEqual({
      recommendationText: null,
    });
    state = applyGovernanceEdit(state, checklistPatch);
    expect('recommendationText' in state.checklists[0]!.questions[0]!).toBe(false);
  });
});

describe('factory helpers', () => {
  it('trims text fields and generates unique IDs', () => {
    const a = newParkingItem({ text: '  Check drain line  ', owner: '  Sam ' });
    const b = newParkingItem({ text: 'Check vent line' });
    expect(a.id).not.toBe(b.id);
    expect(a.text).toBe('Check drain line');
    expect(a.owner).toBe('Sam');
    expect(a.category).toBe('question');
    expect(a.status).toBe('open');
    expect(a.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
