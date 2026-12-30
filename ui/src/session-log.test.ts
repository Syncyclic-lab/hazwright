import { describe, expect, it } from 'vitest';
import type { Entries, Entry } from './model';
import { DETAILS_ID } from './report';
import { MATRIX_ID, type Matrix } from './risk';
import {
  EMPTY_SESSION_LOG,
  SESSIONS_ID,
  addAttendeeToSession,
  addParkingLotItem,
  buildAttendanceMatrix,
  buildDailyWrapUp,
  deleteParkingLotItem,
  endActiveSession,
  formatAttendanceMatrixMarkdown,
  formatParkingLotAppendix,
  getActiveSession,
  inferDiscipline,
  parseSessionLog,
  removeAttendeeFromSession,
  seedAttendeesFromStudy,
  serializeSessionLog,
  sessionsOf,
  setActiveSession,
  setSessionsAction,
  stampNodeInActiveSession,
  startSession,
  suggestSessionLabel,
  toggleParkingLotResolved,
  updateAttendeeInSession,
  updateParkingLotItem,
  updateSession,
  type SessionLogData,
} from './session-log';

function makeEntry(partial: Partial<Entry> & Pick<Entry, 'id' | 'kind'>): Entry {
  return {
    parent: null,
    item: null,
    position: 0,
    text: '',
    detail: '',
    values: {},
    ...partial,
  };
}

function makeMatrix(): Matrix {
  return {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
      { id: 's2', code: '2', name: 'Moderate', description: '', byCategory: {}, perYear: null },
      { id: 's3', code: '3', name: 'Major', description: '', byCategory: {}, perYear: null },
      { id: 's4', code: '4', name: 'Catastrophic', description: '', byCategory: {}, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 1e-5 },
      { id: 'l2', code: 'B', name: 'Unlikely', description: '', byCategory: {}, perYear: 1e-4 },
      { id: 'l3', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 1e-3 },
      { id: 'l4', code: 'D', name: 'Likely', description: '', byCategory: {}, perYear: 1e-2 },
    ],
    risks: [
      { id: 'r1', name: 'Low', color: '#15803d', action: 'Acceptable' },
      { id: 'r2', name: 'Medium', color: '#d97706', action: 'ALARP' },
      { id: 'r3', name: 'High', color: '#dc2626', action: 'Mitigate promptly' },
      { id: 'r4', name: 'Critical', color: '#7f1d1d', action: 'Immediate action' },
    ],
    categories: [{ id: 'safety', name: 'Safety' }],
    stages: [
      { id: 'before', name: 'Unmitigated' },
      { id: 'after', name: 'Residual' },
    ],
    cells: [
      ['r1', 'r1', 'r2', 'r3'],
      ['r1', 'r2', 'r2', 'r3'],
      ['r2', 'r2', 'r3', 'r4'],
      ['r2', 'r3', 'r4', 'r4'],
    ],
    severityOnRows: false,
    locked: false,
  };
}

function buildSampleEntries(): Entries {
  const entries: Entries = new Map();
  entries.set(MATRIX_ID, makeEntry({ id: MATRIX_ID, kind: 'setup', detail: JSON.stringify(makeMatrix()) }));
  entries.set(
    DETAILS_ID,
    makeEntry({
      id: DETAILS_ID,
      kind: 'setup',
      detail: JSON.stringify({
        title: 'Alkylation Unit PHA Revalidation',
        facilitator: 'Elena Vance',
        scribe: 'Marcus Cole',
        team: 'Priya Nair - Senior Process Engineer (PE, 14 yrs)\nCarlos Mendez, Shift Operations Lead, Gulf Refining\nDan Kowalski - Mechanical Maintenance Tech (API 510)',
      }),
    }),
  );

  // Nodes
  entries.set('n1', makeEntry({ id: 'n1', kind: 'node', position: 0, text: 'Feed Surge Drum V-101', detail: 'Maintain 50% level at 45 psig' }));
  entries.set('n2', makeEntry({ id: 'n2', kind: 'node', position: 1, text: 'Reactor R-201', detail: 'Exothermic alkylation at 110 F' }));
  entries.set('n3', makeEntry({ id: 'n3', kind: 'node', position: 2, text: 'Deisobutanizer Tower T-301', detail: 'Overhead distillation' }));

  // Deviations & Scenarios for n1
  entries.set('d1', makeEntry({ id: 'd1', kind: 'deviation', parent: 'n1', position: 0, text: 'High pressure' }));
  entries.set(
    'c1',
    makeEntry({
      id: 'c1',
      kind: 'scenario',
      parent: 'd1',
      position: 0,
      text: 'Blocked outlet valve XV-101 fails closed',
      detail: 'Overpressure of V-101 leading to flange rupture and hydrocarbon release <script>alert(1)</script>',
      values: {
        'risk.before.l': 'l4',
        'risk.before.s.safety': 's4',
        'risk.after.l': 'l3',
        'risk.after.s.safety': 's4', // 4C Critical
      },
    }),
  );
  entries.set(
    'c2',
    makeEntry({
      id: 'c2',
      kind: 'scenario',
      parent: 'd1',
      position: 1,
      text: 'Minor instrument air leak',
      detail: 'Control valve drifts toward safe position',
      values: {
        'risk.before.l': 'l2',
        'risk.before.s.safety': 's1',
        'risk.after.l': 'l1',
        'risk.after.s.safety': 's1', // 1A Low
      },
    }),
  );

  // Recommendations
  entries.set(
    'rec1',
    makeEntry({
      id: 'rec1',
      kind: 'recommendation',
      text: 'Verify PSV-101 sizing basis for blocked outlet case',
      values: { 'col.owner': 'Priya Nair', 'col.status': 'Open' },
    }),
  );
  entries.set(
    'rec2',
    makeEntry({
      id: 'rec2',
      kind: 'recommendation',
      text: 'Update operating procedure OP-101 for startup',
      values: { 'col.owner': 'Carlos Mendez', 'col.status': 'Closed' },
    }),
  );
  entries.set('lnk1', makeEntry({ id: 'lnk1', kind: 'link', parent: 'c1', item: 'rec1', position: 0 }));
  entries.set('lnk2', makeEntry({ id: 'lnk2', kind: 'link', parent: 'c1', item: 'rec2', position: 1 }));

  return entries;
}

describe('session-log persistence', () => {
  it('returns EMPTY_SESSION_LOG for missing or malformed setup:sessions', () => {
    const entries: Entries = new Map();
    expect(sessionsOf(entries)).toBe(EMPTY_SESSION_LOG);
    expect(parseSessionLog(undefined)).toEqual(EMPTY_SESSION_LOG);
    expect(parseSessionLog('{invalid json')).toEqual(EMPTY_SESSION_LOG);
    expect(parseSessionLog('null')).toEqual(EMPTY_SESSION_LOG);
  });

  it('round-trips SessionLogData via serializeSessionLog / parseSessionLog and caches per Entry', () => {
    let data = startSession(EMPTY_SESSION_LOG, {
      id: 'sess-1',
      label: 'Day 1 Morning',
      date: '2026-05-12',
      startTime: '08:30',
      attendees: [
        { id: 'a1', name: 'Carlos Mendez', role: 'Ops Lead', discipline: 'Operations', qualifications: '15 yrs' },
      ],
    });
    data = stampNodeInActiveSession(data, 'n1');
    data = addParkingLotItem(data, {
      id: 'p1',
      category: 'psi-gap',
      title: 'Missing PSV-101 datasheet',
      detail: 'Need latest relief calc from 2024 turnaround',
      nodeId: 'n1',
      owner: 'Priya',
      createdAt: '2026-05-12T09:15:00.000Z',
    });

    const action = setSessionsAction(data);
    expect(action.do).toBe('setSection');
    expect(action.section).toBe('sessions');

    const entry = makeEntry({ id: SESSIONS_ID, kind: 'setup', detail: action.json });
    const entries: Entries = new Map([[SESSIONS_ID, entry]]);
    const read1 = sessionsOf(entries);
    const read2 = sessionsOf(entries);

    expect(read1).toBe(read2); // WeakMap cache hit
    expect(read1.activeSessionId).toBe('sess-1');
    expect(read1.sessions).toHaveLength(1);
    expect(read1.sessions[0].touchedNodeIds).toEqual(['n1']);
    expect(read1.parkingLot).toHaveLength(1);
    expect(read1.parkingLot[0].category).toBe('psi-gap');
    expect(parseSessionLog(serializeSessionLog(read1))).toEqual(read1);
  });

  it('clears activeSessionId if it references a non-existent session', () => {
    const parsed = parseSessionLog(JSON.stringify({ activeSessionId: 'ghost', sessions: [], parkingLot: [] }));
    expect(parsed.activeSessionId).toBeNull();
  });
});

describe('session lifecycle & attendee management', () => {
  it('starts, updates, switches, and ends sessions cleanly', () => {
    let data = startSession(EMPTY_SESSION_LOG, {
      id: 's1',
      label: 'Day 1 Morning',
      date: '2026-05-12',
      startTime: '08:00',
      attendees: [
        { id: 'a1', name: 'Carlos', role: 'Operator', discipline: 'Operations', qualifications: '10 yrs' },
      ],
    });
    expect(getActiveSession(data)?.id).toBe('s1');

    // Starting a second session closes the first and carries attendees forward
    data = startSession(data, {
      id: 's2',
      label: 'Day 1 Afternoon',
      date: '2026-05-12',
      startTime: '13:00',
    });
    expect(data.activeSessionId).toBe('s2');
    expect(data.sessions[0].endTime).toBe('13:00');
    expect(data.sessions[1].attendees).toHaveLength(1);
    expect(data.sessions[1].attendees[0].name).toBe('Carlos');

    data = updateSession(data, 's2', { notes: 'Reviewed high-pressure deviations' });
    expect(data.sessions[1].notes).toBe('Reviewed high-pressure deviations');

    data = setActiveSession(data, 's1');
    expect(data.activeSessionId).toBe('s1');

    data = endActiveSession(data, '16:30');
    expect(data.activeSessionId).toBeNull();
    expect(data.sessions[0].endTime).toBe('16:30');
  });

  it('adds, updates, and removes attendees in a session', () => {
    let data = startSession(EMPTY_SESSION_LOG, { id: 's1', label: 'Day 1 Morning', date: '2026-05-12', startTime: '08:00' });
    data = addAttendeeToSession(data, 's1', {
      id: 'a1',
      name: 'Priya Nair',
      role: 'Process Engineer',
      discipline: 'Engineering',
      qualifications: 'PE',
      company: 'Gulf Refining',
    });
    expect(data.sessions[0].attendees).toHaveLength(1);

    data = updateAttendeeInSession(data, 's1', 'a1', { qualifications: 'PE, 14 yrs Process Eng' });
    expect(data.sessions[0].attendees[0].qualifications).toBe('PE, 14 yrs Process Eng');

    data = removeAttendeeFromSession(data, 's1', 'a1');
    expect(data.sessions[0].attendees).toHaveLength(0);
  });

  it('suggests incremental Day labels based on session dates and time of day', () => {
    const morning = new Date(2026, 4, 12, 9, 0);
    const afternoon = new Date(2026, 4, 12, 14, 0);
    const nextDay = new Date(2026, 4, 13, 9, 0);

    expect(suggestSessionLabel([], morning)).toBe('Day 1 Morning');
    const s1 = startSession(EMPTY_SESSION_LOG, { label: 'Day 1 Morning', date: '2026-05-12', startTime: '08:30' });
    expect(suggestSessionLabel(s1.sessions, morning)).toBe('Day 1 Morning (2)');
    expect(suggestSessionLabel(s1.sessions, afternoon)).toBe('Day 1 Afternoon');
    expect(suggestSessionLabel(s1.sessions, nextDay)).toBe('Day 2 Morning');
  });

  it('auto-seeds attendees from setup:report-details and setup:study with discipline inference', () => {
    const entries = buildSampleEntries();
    entries.set(
      'setup:study',
      makeEntry({
        id: 'setup:study',
        kind: 'setup',
        detail: JSON.stringify({
          team: [{ name: 'Aisha Patel', role: 'PSM Safety Lead', discipline: 'EHS/Safety', qualifications: 'CSP' }],
        }),
      }),
    );

    const seeded = seedAttendeesFromStudy(entries);
    const byName = new Map(seeded.map((a) => [a.name, a]));

    expect(byName.get('Aisha Patel')?.discipline).toBe('EHS/Safety');
    expect(byName.get('Elena Vance')?.discipline).toBe('Facilitator');
    expect(byName.get('Marcus Cole')?.discipline).toBe('Scribe');
    expect(byName.get('Priya Nair')?.discipline).toBe('Engineering');
    expect(byName.get('Priya Nair')?.qualifications).toBe('PE, 14 yrs');
    expect(byName.get('Carlos Mendez')?.discipline).toBe('Operations');
    expect(byName.get('Carlos Mendez')?.company).toBe('Gulf Refining');
    expect(byName.get('Dan Kowalski')?.discipline).toBe('Maintenance');
    expect(byName.get('Dan Kowalski')?.qualifications).toBe('API 510');
    expect(inferDiscipline('Boardman / Unit Operator')).toBe('Operations');
  });
});

describe('stampNodeInActiveSession', () => {
  it('idempotently stamps nodeId and returns unchanged reference when no-op', () => {
    // No active session -> unchanged reference
    expect(stampNodeInActiveSession(EMPTY_SESSION_LOG, 'n1')).toBe(EMPTY_SESSION_LOG);

    const s1 = startSession(EMPTY_SESSION_LOG, { id: 's1', label: 'Day 1 Morning', date: '2026-05-12', startTime: '08:00' });
    // Empty nodeId -> unchanged reference
    expect(stampNodeInActiveSession(s1, '')).toBe(s1);

    // First stamp adds nodeId
    const stamped = stampNodeInActiveSession(s1, 'n1');
    expect(stamped).not.toBe(s1);
    expect(stamped.sessions[0].touchedNodeIds).toEqual(['n1']);

    // Second stamp of same nodeId -> exact same reference (idempotent)
    expect(stampNodeInActiveSession(stamped, 'n1')).toBe(stamped);

    // Different nodeId appends cleanly
    const stamped2 = stampNodeInActiveSession(stamped, 'n2');
    expect(stamped2.sessions[0].touchedNodeIds).toEqual(['n1', 'n2']);
  });
});

describe('OSHA 29 CFR 1910.119(e)(4) attendance matrix', () => {
  it('defaults required disciplines to Operations & Engineering, supports customization, and avoids claiming OSHA compliance', () => {
    const entries = buildSampleEntries();
    let data: SessionLogData = startSession(EMPTY_SESSION_LOG, {
      id: 's1',
      label: 'Day 1 Morning',
      date: '2026-05-12',
      startTime: '08:00',
      attendees: [
        { id: 'a1', name: 'Carlos Mendez', role: 'Ops Lead', discipline: 'Operations', qualifications: '15 yrs' },
        { id: 'a2', name: 'Priya Nair', role: 'Process Eng', discipline: 'Engineering', qualifications: 'PE' },
      ],
    });
    data = stampNodeInActiveSession(data, 'n1');

    // Day 1 Afternoon: Engineering stepped out! Only Operations present on n2.
    data = startSession(data, {
      id: 's2',
      label: 'Day 1 Afternoon',
      date: '2026-05-12',
      startTime: '13:00',
      attendees: [
        { id: 'a4', name: 'Carlos Mendez', role: 'Ops Lead', discipline: 'Operations', qualifications: '15 yrs' },
      ],
    });
    data = stampNodeInActiveSession(data, 'n2');
    // n3 is never stamped (unreviewed)

    const matrix = buildAttendanceMatrix(data, entries);
    expect(matrix.standard).toBe('OSHA PSM 29 CFR 1910.119(e)(4)');
    expect(matrix.requiredDisciplines).toEqual(['Operations', 'Engineering']);
    expect(matrix.totalNodes).toBe(3);
    expect(matrix.reviewedNodes).toBe(2);
    expect(matrix.compliantNodes).toBe(1);
    expect(matrix.nonCompliantNodes).toBe(1);
    expect(matrix.unreviewedNodes).toBe(1);

    const row1 = matrix.rows.find((r) => r.nodeId === 'n1')!;
    expect(row1.compliant).toBe(true);
    expect(row1.missingRequiredDisciplines).toEqual([]);
    expect(row1.disciplinesCovered).toEqual(['Operations', 'Engineering']);

    const row2 = matrix.rows.find((r) => r.nodeId === 'n2')!;
    expect(row2.compliant).toBe(false);
    expect(row2.unreviewed).toBe(false);
    expect(row2.missingRequiredDisciplines).toEqual(['Engineering']);

    const row3 = matrix.rows.find((r) => r.nodeId === 'n3')!;
    expect(row3.compliant).toBe(false);
    expect(row3.unreviewed).toBe(true);
    expect(row3.missingRequiredDisciplines).toEqual(['Operations', 'Engineering']);

    const md = formatAttendanceMatrixMarkdown(matrix);
    expect(md).toContain('OSHA PSM 29 CFR 1910.119(e)(4)');
    expect(md).toContain('Node 1: Feed Surge Drum V-101');
    expect(md).toContain('Required disciplines present');
    expect(md).not.toContain('Compliant');
    expect(md).toContain('Missing disciplines: Engineering');
    expect(md).toContain('Unreviewed');
    expect(md).toContain('Team Qualifications Roster');

    // Custom requiredDisciplines (e.g. site policy requiring Maintenance & EHS/Safety)
    const customData: SessionLogData = parseSessionLog(
      serializeSessionLog({ ...data, requiredDisciplines: ['Operations', 'Engineering', 'Maintenance'] }),
    );
    expect(customData.requiredDisciplines).toEqual(['Operations', 'Engineering', 'Maintenance']);
    const customMatrix = buildAttendanceMatrix(customData, entries);
    expect(customMatrix.rows.find((r) => r.nodeId === 'n1')!.missingRequiredDisciplines).toEqual(['Maintenance']);
  });
});

describe('parking lot & PSI gap operations + appendix', () => {
  it('supports add, update, resolve/reopen, delete, and markdown appendix formatting', () => {
    const entries = buildSampleEntries();
    let data = addParkingLotItem(EMPTY_SESSION_LOG, {
      id: 'p1',
      category: 'psi-gap',
      title: 'Missing relief valve calc for PSV-101',
      detail: 'Need 2024 flare header backpressure study',
      nodeId: 'n1',
      owner: 'Priya Nair',
    });
    data = addParkingLotItem(data, {
      id: 'p2',
      category: 'redline',
      title: 'P&ID-101 missing check valve CV-104',
      nodeId: 'n1',
      owner: 'Dan Kowalski',
    });
    expect(data.parkingLot).toHaveLength(2);

    data = updateParkingLotItem(data, 'p2', { detail: 'Field verified during walkdown' });
    expect(data.parkingLot.find((p) => p.id === 'p2')?.detail).toBe('Field verified during walkdown');

    data = toggleParkingLotResolved(data, 'p2', '2026-05-12T16:00:00Z');
    expect(data.parkingLot.find((p) => p.id === 'p2')?.resolved).toBe(true);
    expect(data.parkingLot.find((p) => p.id === 'p2')?.resolvedAt).toBe('2026-05-12T16:00:00Z');

    const appendix = formatParkingLotAppendix(data, entries);
    expect(appendix).toContain('Open PSI Gaps:** 1');
    expect(appendix).toContain('Missing relief valve calc for PSV-101');
    expect(appendix).toContain('Node 1: Feed Surge Drum V-101');
    expect(appendix).toContain('| P&ID Redline |');
    expect(appendix).toContain('| Resolved |');

    data = toggleParkingLotResolved(data, 'p2');
    expect(data.parkingLot.find((p) => p.id === 'p2')?.resolved).toBe(false);
    expect(data.parkingLot.find((p) => p.id === 'p2')?.resolvedAt).toBeUndefined();

    data = deleteParkingLotItem(data, 'p2');
    expect(data.parkingLot).toHaveLength(1);
  });
});

describe('buildDailyWrapUp', () => {
  it('summarizes touched nodes, high-risk findings, open recs, open PSI gaps, and renders MD/Email/HTML safely', () => {
    const entries = buildSampleEntries();
    let data = startSession(EMPTY_SESSION_LOG, {
      id: 's1',
      label: 'Day 2 Morning',
      date: '2026-05-13',
      startTime: '08:30',
      attendees: [
        { id: 'a1', name: 'Carlos Mendez', role: 'Ops Lead', discipline: 'Operations', qualifications: '15 yrs' },
      ],
    });
    data = stampNodeInActiveSession(data, 'n1');
    data = addParkingLotItem(data, {
      id: 'p1',
      category: 'psi-gap',
      title: 'Verify V-101 MAWP stamp',
      detail: 'U-1 form not in PSI binder',
      nodeId: 'n1',
      owner: 'Dan Kowalski',
    });
    data = addParkingLotItem(data, {
      id: 'p2',
      category: 'off-topic',
      title: 'Check parking lot lighting',
      owner: 'Site Facilities',
    });

    const wrapUp = buildDailyWrapUp(data, entries, '2026-05-13');
    expect(wrapUp.date).toBe('2026-05-13');
    expect(wrapUp.studyTitle).toBe('Alkylation Unit PHA Revalidation');
    expect(wrapUp.touchedNodes).toHaveLength(1);
    expect(wrapUp.touchedNodes[0].name).toBe('Feed Surge Drum V-101');

    // Only c1 (4C Critical) is high-risk; c2 (1A Low) is excluded
    expect(wrapUp.highRiskFindings).toHaveLength(1);
    expect(wrapUp.highRiskFindings[0].ref).toBe('1.1.1');
    expect(wrapUp.highRiskFindings[0].riskName).toBe('Critical');
    expect(wrapUp.highRiskFindings[0].stageName).toBe('Residual');

    // Only rec1 (Open) is included; rec2 (Closed) is excluded
    expect(wrapUp.openRecommendations).toHaveLength(1);
    expect(wrapUp.openRecommendations[0].ref).toBe('R1');
    expect(wrapUp.openRecommendations[0].owner).toBe('Priya Nair');

    // Only open psi-gap items are in openPsiGaps, while total open parking lot is 2
    expect(wrapUp.openPsiGaps).toHaveLength(1);
    expect(wrapUp.openPsiGaps[0].title).toBe('Verify V-101 MAWP stamp');
    expect(wrapUp.openParkingLotCount).toBe(2);

    // Attendance warning for n1 missing Engineering
    expect(wrapUp.attendanceWarnings).toHaveLength(1);
    expect(wrapUp.attendanceWarnings[0].missing).toEqual(['Engineering']);

    // Formats
    expect(wrapUp.markdown).toContain('# Daily PHA Workshop Wrap-Up — Alkylation Unit PHA Revalidation');
    expect(wrapUp.markdown).toContain('Missing Engineering representation');
    expect(wrapUp.emailText).toContain('Subject: Daily PHA Workshop Wrap-Up — Alkylation Unit PHA Revalidation (2026-05-13)');
    expect(wrapUp.emailText).toContain('R1: Verify PSV-101 sizing basis');
    expect(wrapUp.printableHtml).toContain('<!DOCTYPE html>');
    // XSS safety: raw <script> tag must be escaped
    expect(wrapUp.printableHtml).not.toContain('<script>alert(1)</script>');
    expect(wrapUp.printableHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('reports causes and consequences counts and sub-row high-risk findings for multi-consequence causes', async () => {
    const { entry: mkEntry, subrowStudy } = await import('./walk-fixture');
    const { likelihoodKey, severityKey } = await import('./risk');
    const matrix = {
      severities: [{ id: 's1', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
      likelihoods: [{ id: 'l1', code: 'D', name: 'Likely', description: '', byCategory: {}, perYear: null }],
      risks: [{ id: 'high', name: 'High', color: '#dc2626', action: '' }],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before' }],
      cells: [['high']],
      severityOnRows: false,
      locked: false,
    };
    const study = subrowStudy([mkEntry('setup:matrix', 'setup', { detail: JSON.stringify(matrix) })]);
    study.get('s1b')!.values = {
      [likelihoodKey('before')]: 'l1',
      [severityKey('before', 'people')]: 's1',
    };
    const data: SessionLogData = {
      activeSessionId: null,
      sessions: [
        {
          id: 'sess-1',
          label: 'Day 1',
          date: '2026-05-14',
          startTime: '08:00',
          attendees: [
            { id: 'a1', name: 'Ops', role: 'Lead', discipline: 'Operations', qualifications: '' },
            { id: 'a2', name: 'Eng', role: 'PE', discipline: 'Engineering', qualifications: '' },
          ],
          touchedNodeIds: ['n1'],
        },
      ],
      parkingLot: [],
      requiredDisciplines: ['Operations', 'Engineering'],
    };

    const wrapUp = buildDailyWrapUp(data, study, '2026-05-14', 'Sub-row Study');
    expect(wrapUp.touchedNodes[0]).toMatchObject({ causeCount: 3, scenarioCount: 5 });
    expect(wrapUp.markdown).toContain('3 causes, 5 consequences');
    expect(wrapUp.emailText).toContain('3 causes, 5 consequences');
    expect(wrapUp.printableHtml).toContain('3 causes, 5 consequences');
    expect(wrapUp.highRiskFindings).toHaveLength(1);
    expect(wrapUp.highRiskFindings[0]).toMatchObject({
      ref: '1.1.1b',
      cause: 'Level transmitter reads low',
      consequence: 'Relief valve lifts to flare',
    });
  });

  it('preserves question, action, follow-up categories and deviationId on parking lot items (#28a)', () => {
    let data = EMPTY_SESSION_LOG;
    data = addParkingLotItem(data, {
      id: 'p-q',
      category: 'question',
      title: 'Verify high level trip setpoint',
      nodeId: 'n1',
      deviationId: 'd-high-level',
      owner: 'Dana',
    });
    data = addParkingLotItem(data, {
      id: 'p-a',
      category: 'action',
      title: 'Pull relief basis calculation',
      nodeId: 'n1',
      deviationId: 'd-high-pressure',
    });
    const roundTripped = parseSessionLog(serializeSessionLog(data));
    const q = roundTripped.parkingLot.find((i) => i.id === 'p-q');
    const a = roundTripped.parkingLot.find((i) => i.id === 'p-a');
    expect(q).toMatchObject({
      category: 'question',
      nodeId: 'n1',
      deviationId: 'd-high-level',
      owner: 'Dana',
    });
    expect(a).toMatchObject({
      category: 'action',
      nodeId: 'n1',
      deviationId: 'd-high-pressure',
    });
  });

  it('links parking lot items to a cell, disconnects cleanly, and marks promoted recommendations (A28b)', async () => {
    const { disconnectParkingLotItem, promoteParkingLotItem } = await import('./session-log');
    let data = addParkingLotItem(EMPTY_SESSION_LOG, {
      id: 'p-cell',
      category: 'follow-up',
      title: 'Confirm relief valve set pressure',
      nodeId: 'n1',
      deviationId: 'd1',
      scenarioId: 's1',
      cellKey: 's1:detail',
      owner: 'Sam',
    });
    const rt = parseSessionLog(serializeSessionLog(data));
    expect(rt.parkingLot[0]).toMatchObject({ scenarioId: 's1', cellKey: 's1:detail' });

    const promoted = promoteParkingLotItem(rt, 'p-cell', 'rec-99');
    expect(promoted.parkingLot[0]?.promotedItemId).toBe('rec-99');

    const disconnected = disconnectParkingLotItem(rt, 'p-cell');
    expect(disconnected.parkingLot[0]?.nodeId).toBeUndefined();
    expect(disconnected.parkingLot[0]?.deviationId).toBeUndefined();
    expect(disconnected.parkingLot[0]?.scenarioId).toBeUndefined();
    expect(disconnected.parkingLot[0]?.cellKey).toBeUndefined();
  });
});
