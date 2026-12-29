// Compact single-row session attendance & stamping bar for live PHA/HAZOP workshops.
// Shows active session ("Day 2 Morning · 4 present · Stamping nodes") or "Start Session",
// quick attendee/credential popover (auto-seeding from study team), and quick launchers for
// the 4:30 PM Daily Wrap-Up and Global Parking Lot / PSI Gap Drawer (Ctrl+Shift+Q).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entries } from './model';
import {
  ATTENDEE_DISCIPLINES,
  REQUIRED_OSHA_DISCIPLINES,
  addAttendeeToSession,
  buildAttendanceMatrix,
  endActiveSession,
  formatLocalDate,
  formatLocalTime,
  getActiveSession,
  removeAttendeeFromSession,
  seedAttendeesFromStudy,
  setActiveSession,
  startSession,
  suggestSessionLabel,
  updateAttendeeInSession,
  type AttendeeDiscipline,
  type SessionLogData,
} from './session-log';
import { Button } from './ui';

export type SessionStampBarProps = {
  data: SessionLogData;
  entries: Entries;
  activeNodeId?: string | null;
  onChange: (next: SessionLogData) => void;
  onOpenWrapUp: () => void;
  onOpenPsiDrawer: () => void;
};

export function SessionStampBar({
  data,
  entries,
  activeNodeId,
  onChange,
  onOpenWrapUp,
  onOpenPsiDrawer,
}: SessionStampBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newDate, setNewDate] = useState(() => formatLocalDate());
  const [newStartTime, setNewStartTime] = useState(() => formatLocalTime());

  // Attendee quick-add form state
  const [attName, setAttName] = useState('');
  const [attRole, setAttRole] = useState('');
  const [attDiscipline, setAttDiscipline] = useState<AttendeeDiscipline>('Operations');
  const [attQuals, setAttQuals] = useState('');
  const [attCompany, setAttCompany] = useState('');

  const barRef = useRef<HTMLDivElement>(null);
  const activeSession = useMemo(() => getActiveSession(data), [data]);
  const matrix = useMemo(() => buildAttendanceMatrix(data, entries), [data, entries]);

  const openPsiCount = useMemo(
    () => data.parkingLot.filter((i) => !i.resolved && i.category === 'psi-gap').length,
    [data.parkingLot],
  );
  const openParkingCount = useMemo(() => data.parkingLot.filter((i) => !i.resolved).length, [data.parkingLot]);

  const activeCovered = useMemo(() => {
    const set = new Set(activeSession?.attendees.map((a) => a.discipline) ?? []);
    return REQUIRED_OSHA_DISCIPLINES.map((d) => ({ discipline: d, present: set.has(d) }));
  }, [activeSession]);

  const activeMissing = useMemo(
    () => activeCovered.filter((c) => !c.present).map((c) => c.discipline),
    [activeCovered],
  );

  // Close popover on Escape or outside click.
  useEffect(() => {
    if (!popoverOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    const onPointer = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPointer);
    };
  }, [popoverOpen]);

  const handleOpenNewSessionForm = () => {
    setNewLabel(suggestSessionLabel(data.sessions));
    setNewDate(formatLocalDate());
    setNewStartTime(formatLocalTime());
    setCreating(true);
    setPopoverOpen(true);
  };

  const handleStartSession = () => {
    const seeded = data.sessions.length === 0 ? seedAttendeesFromStudy(entries) : undefined;
    let next = startSession(data, {
      label: newLabel.trim() || undefined,
      date: newDate,
      startTime: newStartTime,
      ...(seeded && seeded.length > 0 ? { attendees: seeded } : {}),
    });
    // Immediately stamp current node if one is open.
    if (activeNodeId && next.activeSessionId) {
      next = {
        ...next,
        sessions: next.sessions.map((s) =>
          s.id === next.activeSessionId && !s.touchedNodeIds.includes(activeNodeId)
            ? { ...s, touchedNodeIds: [...s.touchedNodeIds, activeNodeId] }
            : s,
        ),
      };
    }
    onChange(next);
    setCreating(false);
  };

  const handleQuickSeedFromStudy = () => {
    if (!activeSession) return;
    const seeded = seedAttendeesFromStudy(entries);
    if (seeded.length === 0) return;
    const existingNames = new Set(activeSession.attendees.map((a) => a.name.trim().toLowerCase()));
    let next = data;
    for (const person of seeded) {
      if (!existingNames.has(person.name.trim().toLowerCase())) {
        next = addAttendeeToSession(next, activeSession.id, person);
      }
    }
    onChange(next);
  };

  const handleAddAttendee = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !attName.trim()) return;
    onChange(
      addAttendeeToSession(data, activeSession.id, {
        name: attName.trim(),
        role: attRole.trim(),
        discipline: attDiscipline,
        qualifications: attQuals.trim(),
        ...(attCompany.trim() ? { company: attCompany.trim() } : {}),
      }),
    );
    setAttName('');
    setAttRole('');
    setAttQuals('');
    setAttCompany('');
  };

  return (
    <div className="session-stamp-bar" ref={barRef} role="region" aria-label="Workshop session bar">
      <div className="session-stamp-left">
        {activeSession ? (
          <>
            <button
              type="button"
              className="session-pill active"
              onClick={() => {
                setCreating(false);
                setPopoverOpen((v) => !v);
              }}
              aria-expanded={popoverOpen}
              title="Manage active session attendance and OSHA 29 CFR 1910.119(e)(4) qualifications"
            >
              <span className="session-dot" aria-hidden="true" />
              <span className="session-pill-text">
                <strong>{activeSession.label}</strong>
                {' · '}
                {activeSession.attendees.length} present
                {' · '}
                Stamping nodes ({activeSession.touchedNodeIds.length})
              </span>
            </button>
            {activeMissing.length > 0 && (
              <button
                type="button"
                className="session-osha-warn"
                onClick={() => {
                  setCreating(false);
                  setPopoverOpen(true);
                }}
                title={`OSHA 29 CFR 1910.119(e)(4): Missing ${activeMissing.join(', ')} in current session`}
              >
                Missing: {activeMissing.join(', ')}
              </button>
            )}
          </>
        ) : (
          <Button
            kind="primary"
            className="session-start-btn"
            onClick={handleOpenNewSessionForm}
            title="Start a workshop session to stamp OSHA 29 CFR 1910.119(e)(4) attendance on reviewed nodes"
          >
            Start Session
          </Button>
        )}

        {data.sessions.length > 0 && !activeSession && (
          <button
            type="button"
            className="session-pill idle"
            onClick={() => {
              setCreating(false);
              setPopoverOpen((v) => !v);
            }}
          >
            {data.sessions.length} session{data.sessions.length === 1 ? '' : 's'} logged
            {matrix.nonCompliantNodes > 0 ? ` · ${matrix.nonCompliantNodes} OSHA gap` : ''}
          </button>
        )}
      </div>

      <div className="session-stamp-actions">
        <Button
          kind="subtle"
          className="session-action-btn"
          onClick={onOpenWrapUp}
          title="Generate 4:30 PM Daily Workshop Wrap-Up brief for plant management"
        >
          4:30 PM Wrap-Up
        </Button>
        <Button
          kind="subtle"
          className={`session-action-btn${openPsiCount > 0 ? ' has-psi' : ''}`}
          onClick={onOpenPsiDrawer}
          title="Open Global Parking Lot & PSI Gap Drawer (Ctrl+Shift+Q)"
        >
          PSI / Parking Lot (Ctrl+Shift+Q)
          {openParkingCount > 0 && (
            <span className={`session-count-badge${openPsiCount > 0 ? ' warn' : ''}`}>
              {openParkingCount}
            </span>
          )}
        </Button>
      </div>

      {popoverOpen && (
        <div className="session-popover" role="dialog" aria-label="Session attendance and qualifications">
          <header className="session-popover-head">
            <div>
              <h3>{creating ? 'Start Workshop Session' : 'Session Attendance & Qualifications'}</h3>
              <p className="session-popover-sub">OSHA PSM 29 CFR 1910.119(e)(4) Node Stamping</p>
            </div>
            <Button kind="subtle" aria-label="Close session popover" onClick={() => setPopoverOpen(false)}>
              ✕
            </Button>
          </header>

          {creating ? (
            <div className="session-create-form">
              <label>
                Session label
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="e.g. Day 2 Morning"
                  autoFocus
                />
              </label>
              <div className="session-form-row">
                <label>
                  Date
                  <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
                </label>
                <label>
                  Start time
                  <input type="time" value={newStartTime} onChange={(e) => setNewStartTime(e.target.value)} />
                </label>
              </div>
              <p className="session-hint">
                {data.sessions.length === 0
                  ? 'Attendees will auto-seed from study team details if present.'
                  : 'Attendees will carry forward from your last session.'}
              </p>
              <div className="session-form-actions">
                <Button onClick={() => setCreating(false)}>Cancel</Button>
                <Button kind="primary" onClick={handleStartSession}>
                  Start &amp; Stamp Nodes
                </Button>
              </div>
            </div>
          ) : (
            <div className="session-popover-body">
              <div className="session-switcher">
                <select
                  aria-label="Select workshop session"
                  value={data.activeSessionId ?? ''}
                  onChange={(e) => onChange(setActiveSession(data, e.target.value || null))}
                >
                  <option value="">No active session (stamping paused)</option>
                  {data.sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} ({s.date} · {s.attendees.length} present)
                    </option>
                  ))}
                </select>
                <Button onClick={handleOpenNewSessionForm}>+ New</Button>
                {activeSession && (
                  <Button kind="danger" onClick={() => onChange(endActiveSession(data))}>
                    End
                  </Button>
                )}
              </div>

              {activeSession ? (
                <>
                  <div className="session-osha-strip">
                    <span className="session-osha-label">Required representation:</span>
                    {activeCovered.map(({ discipline, present }) => (
                      <span
                        key={discipline}
                        className={`osha-chip ${present ? 'ok' : 'missing'}`}
                        title={
                          present
                            ? `${discipline} represented in ${activeSession.label}`
                            : `${discipline} missing in ${activeSession.label}`
                        }
                      >
                        {present ? '✓' : '!'} {discipline}
                      </span>
                    ))}
                  </div>

                  <div className="session-attendee-list">
                    {activeSession.attendees.length === 0 ? (
                      <div className="session-empty">
                        <p>No attendees recorded for this session yet.</p>
                        <Button onClick={handleQuickSeedFromStudy}>Seed from Study Team</Button>
                      </div>
                    ) : (
                      activeSession.attendees.map((att) => (
                        <div key={att.id} className="session-attendee-row">
                          <div className="session-attendee-main">
                            <strong>{att.name}</strong>
                            <span className="session-attendee-meta">
                              {att.role || att.discipline}
                              {att.company ? ` · ${att.company}` : ''}
                            </span>
                            <input
                              type="text"
                              className="session-qual-input"
                              aria-label={`Qualifications for ${att.name}`}
                              value={att.qualifications}
                              placeholder="Qualifications / credentials (e.g. PE, 12 yrs Ops)"
                              onChange={(e) =>
                                onChange(
                                  updateAttendeeInSession(data, activeSession.id, att.id, {
                                    qualifications: e.target.value,
                                  }),
                                )
                              }
                            />
                          </div>
                          <select
                            aria-label={`Discipline for ${att.name}`}
                            value={att.discipline}
                            onChange={(e) =>
                              onChange(
                                updateAttendeeInSession(data, activeSession.id, att.id, {
                                  discipline: e.target.value as AttendeeDiscipline,
                                }),
                              )
                            }
                          >
                            {ATTENDEE_DISCIPLINES.map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                          <Button
                            kind="subtle"
                            aria-label={`Remove ${att.name}`}
                            onClick={() => onChange(removeAttendeeFromSession(data, activeSession.id, att.id))}
                          >
                            ✕
                          </Button>
                        </div>
                      ))
                    )}
                  </div>

                  <form className="session-add-attendee" onSubmit={handleAddAttendee}>
                    <div className="session-add-grid">
                      <input
                        type="text"
                        placeholder="Attendee name *"
                        value={attName}
                        onChange={(e) => setAttName(e.target.value)}
                        required
                      />
                      <select
                        aria-label="New attendee discipline"
                        value={attDiscipline}
                        onChange={(e) => setAttDiscipline(e.target.value as AttendeeDiscipline)}
                      >
                        {ATTENDEE_DISCIPLINES.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        placeholder="Role (e.g. Senior Operator)"
                        value={attRole}
                        onChange={(e) => setAttRole(e.target.value)}
                      />
                      <input
                        type="text"
                        placeholder="Qualifications (e.g. 15 yrs Unit 4)"
                        value={attQuals}
                        onChange={(e) => setAttQuals(e.target.value)}
                      />
                    </div>
                    <div className="session-add-foot">
                      <input
                        type="text"
                        placeholder="Company (optional)"
                        value={attCompany}
                        onChange={(e) => setAttCompany(e.target.value)}
                      />
                      <Button kind="subtle" onClick={handleQuickSeedFromStudy}>
                        Seed Team
                      </Button>
                      <Button kind="primary" type="submit" disabled={!attName.trim()}>
                        Add Attendee
                      </Button>
                    </div>
                  </form>
                </>
              ) : (
                <div className="session-empty">
                  <p>Start or resume a session to automatically stamp reviewed nodes with attendance.</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
