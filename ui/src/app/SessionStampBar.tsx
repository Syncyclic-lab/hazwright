import { newId } from '../study/columns';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entries } from '../study/model';
import {
  ATTENDEE_DISCIPLINES, addAttendeeToSession,
  endActiveSession, formatLocalDate, formatLocalTime, getActiveSession, removeAttendeeFromSession,
  requiredDisciplinesOf, setActiveSession, setRequiredDisciplines,
  stampNodeInActiveSession, startSession, suggestSessionLabel, updateAttendeeInSession,
  type AttendeeDiscipline, type SessionLogData,
} from '../study/session-log';
import { attendeeFrom, inTeam, offeredAttendees, teamOf, type StudyMember } from '../study/study-details';
import { BufferedInput } from '../shared/BufferedInput';
import { Button } from '../shared/ui';
import './session-log.scss';

export type SessionStampBarProps = {
  data: SessionLogData; entries: Entries; activeNodeId?: string | null;
  onChange: (next: SessionLogData) => void;
  onAddToTeam: (who: Omit<StudyMember, 'id' | 'confirmed'>) => void; onOpenPrep: () => void;
  /** Counts up each time "Start session" is pressed on the status bar or in the Ctrl+K list. */
  startRequest?: number;
};

/** The same person can be there twice, as facilitator and as scribe. */
const whoKey = (a: { name: string; discipline: string }) => `${a.name.trim().toLowerCase()}|${a.discipline}`;

/** The strip for the session that is running, and the box where one is started. */
export function SessionStampBar({ data, entries, activeNodeId, onChange, onAddToTeam, onOpenPrep, startRequest }: SessionStampBarProps) {
  const [pop, setPop] = useState(false);
  const [creating, setCreating] = useState(false);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [editingReq, setEditingReq] = useState(false);
  const [lbl, setLbl] = useState('');
  const [dt, setDt] = useState(() => formatLocalDate());
  const [tm, setTm] = useState(() => formatLocalTime());
  const [att, setAtt] = useState({ name: '', role: '', discipline: 'Operations' as AttendeeDiscipline, quals: '', company: '' });

  const barRef = useRef<HTMLDivElement>(null);
  const lastStartReq = useRef(startRequest ?? 0);

  const requiredDisciplines = useMemo(() => requiredDisciplinesOf(data), [data.requiredDisciplines]);
  const team = useMemo(() => (pop ? teamOf(entries) : []), [pop, entries]);
  const last = data.sessions[data.sessions.length - 1];
  const active = useMemo(() => getActiveSession(data), [data]);
  const offered = useMemo(() => offeredAttendees(team, last?.attendees), [team, last]);

  const covered = useMemo(() => {
    const s = new Set(active?.attendees.map((a) => a.discipline) ?? []);
    return requiredDisciplines.map((d) => [d, s.has(d)] as const);
  }, [active, requiredDisciplines]);
  const missing = useMemo(() => covered.filter(([, ok]) => !ok).map(([d]) => d), [covered]);

  const toggleRequiredDiscipline = (d: AttendeeDiscipline) => {
    const has = requiredDisciplines.includes(d);
    const next = has ? requiredDisciplines.filter((x) => x !== d) : [...requiredDisciplines, d];
    onChange(setRequiredDisciplines(data, next));
  };

  useEffect(() => {
    if (!pop) return;
    const onK = (e: KeyboardEvent) => e.key === 'Escape' && setPop(false);
    const onD = (e: MouseEvent) => barRef.current && !barRef.current.contains(e.target as Node) && setPop(false);
    window.addEventListener('keydown', onK); window.addEventListener('mousedown', onD);
    return () => { window.removeEventListener('keydown', onK); window.removeEventListener('mousedown', onD); };
  }, [pop]);

  const openNew = () => {
    setLbl(suggestSessionLabel(data.sessions)); setDt(formatLocalDate()); setTm(formatLocalTime());
    setTicked(new Set((last?.attendees.length ? last.attendees : offeredAttendees(teamOf(entries))).map(whoKey)));
    setCreating(true); setPop(true);
  };
  const openPrep = () => { setPop(false); onOpenPrep(); };

  useEffect(() => {
    const req = startRequest ?? 0;
    if (req > lastStartReq.current) { lastStartReq.current = req; openNew(); }
  }, [startRequest]);

  const notHere = team.filter((m) => !active?.attendees.some((a) => a.name.trim().toLowerCase() === m.name.toLowerCase()));
  const copyTeam = () => {
    if (!active) return;
    onChange(notHere.reduce((next, m) => addAttendeeToSession(next, active.id, { ...attendeeFrom(m), id: undefined }), data));
  };
  const noTeam = (
    <div className="session-no-team">
      <p>The team list is empty. Add the team in Prep, or add people to the session as they arrive.</p>
      <Button onClick={openPrep}>Open Prep</Button>
    </div>
  );

  if (!active && !pop) return null;

  return (
    <div className={active ? 'session-stamp-bar' : 'session-start-box'} ref={barRef} role="region" aria-label="Workshop session">
      {active && (
          <div className="session-stamp-left">
            <button type="button" className="session-pill active" onClick={() => { setCreating(false); setPop((v) => !v); }} aria-expanded={pop} title="Change who is here and their qualifications">
              <span className="session-dot" aria-hidden="true" />
              <span className="session-pill-text"><strong>{active.label}</strong> · {active.attendees.length} present · Recording attendance for {active.touchedNodeIds.length} {active.touchedNodeIds.length === 1 ? 'node' : 'nodes'}</span>
            </button>
            {missing.length > 0 && (
              <button type="button" className="session-osha-warn" onClick={() => { setCreating(false); setPop(true); }} title={`Missing required disciplines in current session: ${missing.join(', ')}`}>
                Missing disciplines: {missing.join(', ')}
              </button>
            )}
          </div>
      )}

      {pop && (
        <div className="session-popover" role="dialog" aria-label="Session attendance and qualifications">
          <header className="session-popover-head">
            <div><h3>{creating ? 'Start a session' : 'Session attendance and qualifications'}</h3><p className="session-popover-sub">Keeps a record of who was present for each node (29 CFR 1910.119(e)(4))</p></div>
            <Button kind="subtle" aria-label="Close session box" onClick={() => setPop(false)}>✕</Button>
          </header>

          {creating ? (
            <div className="session-create-form">
              <label>Session label<input type="text" value={lbl} onChange={(e) => setLbl(e.target.value)} placeholder="e.g. Day 2 Morning" autoFocus /></label>
              <div className="session-form-row">
                <label>Date<input type="date" value={dt} onChange={(e) => setDt(e.target.value)} /></label>
                <label>Start time<input type="time" value={tm} onChange={(e) => setTm(e.target.value)} /></label>
              </div>
              <div className="session-who" role="group" aria-labelledby="session-who-head">
                {/* Not a fieldset: WebKit counts its legend twice at first, so the box jumps 20 px after it opens. */}
                <p id="session-who-head" className="session-who-head">Who is here{last?.attendees.length ? ` (ticked: the people at ${last.label})` : ''}</p>
                {!team.length && noTeam}
                {offered.map((a) => (
                  <label key={whoKey(a)} className="tick">
                    <input type="checkbox" checked={ticked.has(whoKey(a))} onChange={(e) => {
                      const on = e.target.checked;
                      setTicked((was) => { const next = new Set(was); if (on) next.add(whoKey(a)); else next.delete(whoKey(a)); return next; });
                    }} />
                    <span>{a.name} <small>{[a.role || a.discipline, a.company].filter(Boolean).join(' · ')}</small></span>
                  </label>
                ))}
              </div>
              {!active && data.sessions.length > 0 && (
                <label>Or go on with an earlier session
                  <select value="" onChange={(e) => { onChange(setActiveSession(data, e.target.value)); setCreating(false); }}>
                    <option value="" disabled>Choose a session</option>
                    {[...data.sessions].reverse().map((s) => <option key={s.id} value={s.id}>{s.label} ({s.date} · {s.attendees.length} present)</option>)}
                  </select>
                </label>
              )}
              <div className="session-form-actions">
                <Button onClick={() => { setCreating(false); if (!active) setPop(false); }}>Cancel</Button>
                <Button kind="primary" onClick={() => {
                  const attendees = offered.filter((a) => ticked.has(whoKey(a))).map((a) => ({ ...a, id: newId() }));
                  let next = startSession(data, { label: lbl.trim() || undefined, date: dt, startTime: tm, attendees });
                  if (activeNodeId) next = stampNodeInActiveSession(next, activeNodeId);
                  onChange(next); setCreating(false);
                }}>Start session</Button>
              </div>
            </div>
          ) : (
            <div className="session-popover-body">
              <div className="session-switcher">
                <select aria-label="Select workshop session" value={data.activeSessionId ?? ''} onChange={(e) => onChange(setActiveSession(data, e.target.value || null))}>
                  <option value="">No session running</option>
                  {data.sessions.map((s) => <option key={s.id} value={s.id}>{s.label} ({s.date} · {s.attendees.length} present)</option>)}
                </select>
                <Button onClick={openNew}>+ New</Button>
                {active && <Button kind="danger" onClick={() => { onChange(endActiveSession(data)); setPop(false); }}>End</Button>}
              </div>

              {active ? (
                <>
                  <div className="session-osha-strip">
                    <span className="session-osha-label">Required disciplines:</span>
                    {covered.length ? covered.map(([d, ok]) => <span key={d} className={`osha-chip ${ok ? 'ok' : 'missing'}`} title={`${d} ${ok ? 'present' : 'missing'} in ${active.label}`}>{ok ? '✓' : '!'} {d}</span>) : <span className="session-hint">None set</span>}
                    <Button kind="subtle" onClick={() => setEditingReq((v) => !v)} aria-expanded={editingReq} style={{ marginLeft: 'auto', fontSize: 11.5, padding: '2px 6px' }}>{editingReq ? 'Done' : 'Edit'}</Button>
                  </div>
                  {editingReq && (
                    <div className="session-req-editor" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', padding: '6px 8px', marginBottom: 8, borderRadius: 6, background: 'var(--surface-2, #f6f8fb)', fontSize: 12 }}>
                      {ATTENDEE_DISCIPLINES.map((d) => (
                        <label key={d} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                          <input type="checkbox" checked={requiredDisciplines.includes(d)} onChange={() => toggleRequiredDiscipline(d)} />
                          {d}
                        </label>
                      ))}
                      <div style={{ width: '100%', fontSize: 11, color: 'var(--muted, #5b6678)' }}>
                        Note: 29 CFR 1910.119(e)(4) calls for engineering &amp; process operations expertise, process experience, and PHA methodology knowledge.
                      </div>
                    </div>
                  )}

                  <div className="session-attendee-list">
                    {!active.attendees.length ? (
                      <div className="session-empty"><p>No attendees recorded for this session yet.</p>{team.length ? <Button onClick={copyTeam}>Copy from team list</Button> : noTeam}</div>
                    ) : active.attendees.map((a) => (
                      <div key={a.id} className="session-attendee-row">
                        <div className="session-attendee-main">
                          <strong>{a.name}</strong>
                          <span className="session-attendee-meta">{a.role || a.discipline}{a.company ? ` · ${a.company}` : ''}</span>
                          <BufferedInput type="text" className="session-qual-input" aria-label={`Qualifications for ${a.name}`} resetKey={`${active.id}:${a.id}`} value={a.qualifications} placeholder="Qualifications / credentials (e.g. PE, 12 yrs Ops)" onCommit={(qualifications) => onChange(updateAttendeeInSession(data, active.id, a.id, { qualifications }))} />
                        </div>
                        <select aria-label={`Discipline for ${a.name}`} value={a.discipline} onChange={(e) => onChange(updateAttendeeInSession(data, active.id, a.id, { discipline: e.target.value as AttendeeDiscipline }))}>
                          {ATTENDEE_DISCIPLINES.map((d) => <option key={d} value={d}>{d}</option>)}
                        </select>
                        {inTeam(team, a.name) ? <span /> : (
                          <Button kind="subtle" aria-label={`Add ${a.name} to the team list`} onClick={() => onAddToTeam({ name: a.name, role: a.role, discipline: a.discipline, company: a.company ?? '', ...(a.qualifications ? { qualifications: a.qualifications } : {}) })}>Add to team list</Button>
                        )}
                        <Button kind="subtle" aria-label={`Remove ${a.name}`} onClick={() => onChange(removeAttendeeFromSession(data, active.id, a.id))}>✕</Button>
                      </div>
                    ))}
                  </div>

                  <form className="session-add-attendee" onSubmit={(e) => {
                    e.preventDefault();
                    if (!att.name.trim()) return;
                    onChange(addAttendeeToSession(data, active.id, { name: att.name.trim(), role: att.role.trim(), discipline: att.discipline, qualifications: att.quals.trim(), ...(att.company.trim() ? { company: att.company.trim() } : {}) }));
                    setAtt((p) => ({ ...p, name: '', role: '', quals: '', company: '' }));
                  }}>
                    <div className="session-add-grid">
                      <input type="text" placeholder="Attendee name *" value={att.name} onChange={(e) => setAtt((p) => ({ ...p, name: e.target.value }))} required />
                      <select aria-label="New attendee discipline" value={att.discipline} onChange={(e) => setAtt((p) => ({ ...p, discipline: e.target.value as AttendeeDiscipline }))}>
                        {ATTENDEE_DISCIPLINES.map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                      <input type="text" placeholder="Role (e.g. Senior Operator)" value={att.role} onChange={(e) => setAtt((p) => ({ ...p, role: e.target.value }))} />
                      <input type="text" placeholder="Qualifications (e.g. 15 yrs Unit 4)" value={att.quals} onChange={(e) => setAtt((p) => ({ ...p, quals: e.target.value }))} />
                    </div>
                    <div className="session-add-foot">
                      <input type="text" placeholder="Company (optional)" value={att.company} onChange={(e) => setAtt((p) => ({ ...p, company: e.target.value }))} />
                      {active.attendees.length > 0 && notHere.length > 0 && <Button kind="subtle" title={`Adds ${notHere.map((m) => m.name).join(', ')}`} onClick={copyTeam}>Copy from team list</Button>}
                      <Button kind="primary" type="submit" disabled={!att.name.trim()}>Add Attendee</Button>
                    </div>
                  </form>
                </>
              ) : <div className="session-empty"><p>Choose a session to go on with, or start a new one.</p></div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
