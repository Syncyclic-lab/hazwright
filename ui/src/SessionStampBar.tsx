import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entries, Entry } from './model';
import {
  ATTENDEE_DISCIPLINES, REQUIRED_OSHA_DISCIPLINES, addAttendeeToSession, buildAttendanceMatrix,
  endActiveSession, formatLocalDate, formatLocalTime, getActiveSession, removeAttendeeFromSession,
  seedAttendeesFromStudy, setActiveSession, stampNodeInActiveSession, startSession,
  suggestSessionLabel, updateAttendeeInSession, type AttendeeDiscipline, type SessionLogData,
} from './session-log';
import { Button } from './ui';
import './session-log.scss';

export type SessionStampBarProps = {
  data: SessionLogData; entries: Entries; activeNodeId?: string | null;
  onChange: (next: SessionLogData) => void; onOpenWrapUp: () => void; onOpenPsiDrawer: () => void;
};

export function SessionStampBar({ data, entries, activeNodeId, onChange, onOpenWrapUp, onOpenPsiDrawer }: SessionStampBarProps) {
  const [pop, setPop] = useState(false);
  const [creating, setCreating] = useState(false);
  const [lbl, setLbl] = useState('');
  const [dt, setDt] = useState(() => formatLocalDate());
  const [tm, setTm] = useState(() => formatLocalTime());
  const [att, setAtt] = useState({ name: '', role: '', discipline: 'Operations' as AttendeeDiscipline, quals: '', company: '' });

  const barRef = useRef<HTMLDivElement>(null);
  const nodesRef = useRef<Entry[]>([]);

  const nodeRecs = useMemo(() => {
    const next: Entry[] = [];
    for (const e of entries.values()) if (e.kind === 'node') next.push(e);
    next.sort((a, b) => a.position - b.position);
    const prev = nodesRef.current;
    return prev.length === next.length && prev.every((n, i) => n === next[i]) ? prev : (nodesRef.current = next);
  }, [entries]);

  const nodeEntries = useMemo(() => new Map(nodeRecs.map((n) => [n.id, n])), [nodeRecs]);
  const matrix = useMemo(
    () => buildAttendanceMatrix({ activeSessionId: data.activeSessionId, sessions: data.sessions, parkingLot: [] }, nodeEntries),
    [nodeEntries, data.sessions, data.activeSessionId],
  );

  const r1 = entries.get('setup:study'), r2 = entries.get('setup:governance'), r3 = entries.get('setup:report-details');
  const seeded = useMemo(() => {
    const m: Entries = new Map();
    if (r1) m.set('setup:study', r1);
    if (r2) m.set('setup:governance', r2);
    if (r3) m.set('setup:report-details', r3);
    return seedAttendeesFromStudy(m);
  }, [r1, r2, r3]);

  const active = useMemo(() => getActiveSession(data), [data]);
  const { psi, park } = useMemo(() => {
    let p = 0, t = 0;
    for (const i of data.parkingLot) if (!i.resolved) { t++; if (i.category === 'psi-gap') p++; }
    return { psi: p, park: t };
  }, [data.parkingLot]);

  const covered = useMemo(() => {
    const s = new Set(active?.attendees.map((a) => a.discipline) ?? []);
    return REQUIRED_OSHA_DISCIPLINES.map((d) => [d, s.has(d)] as const);
  }, [active]);
  const missing = useMemo(() => covered.filter(([, ok]) => !ok).map(([d]) => d), [covered]);

  useEffect(() => {
    if (!pop) return;
    const onK = (e: KeyboardEvent) => e.key === 'Escape' && setPop(false);
    const onD = (e: MouseEvent) => barRef.current && !barRef.current.contains(e.target as Node) && setPop(false);
    window.addEventListener('keydown', onK); window.addEventListener('mousedown', onD);
    return () => { window.removeEventListener('keydown', onK); window.removeEventListener('mousedown', onD); };
  }, [pop]);

  const openNew = () => { setLbl(suggestSessionLabel(data.sessions)); setDt(formatLocalDate()); setTm(formatLocalTime()); setCreating(true); setPop(true); };
  const quickSeed = () => {
    if (!active || !seeded.length) return;
    const have = new Set(active.attendees.map((a) => a.name.trim().toLowerCase()));
    let next = data;
    for (const p of seeded) if (!have.has(p.name.trim().toLowerCase())) next = addAttendeeToSession(next, active.id, { ...p, id: undefined });
    onChange(next);
  };

  return (
    <div className="session-stamp-bar" ref={barRef} role="region" aria-label="Workshop session bar">
      <div className="session-stamp-left">
        {active ? (
          <>
            <button type="button" className="session-pill active" onClick={() => { setCreating(false); setPop((v) => !v); }} aria-expanded={pop} title="Manage active session attendance and OSHA 29 CFR 1910.119(e)(4) qualifications">
              <span className="session-dot" aria-hidden="true" />
              <span className="session-pill-text"><strong>{active.label}</strong> · {active.attendees.length} present · Stamping nodes ({active.touchedNodeIds.length})</span>
            </button>
            {missing.length > 0 && (
              <button type="button" className="session-osha-warn" onClick={() => { setCreating(false); setPop(true); }} title={`OSHA 29 CFR 1910.119(e)(4): Missing ${missing.join(', ')} in current session`}>
                Missing: {missing.join(', ')}
              </button>
            )}
          </>
        ) : (
          <Button kind="primary" className="session-start-btn" onClick={openNew} title="Start a workshop session to stamp OSHA 29 CFR 1910.119(e)(4) attendance on reviewed nodes">Start Session</Button>
        )}
        {data.sessions.length > 0 && !active && (
          <button type="button" className="session-pill idle" onClick={() => { setCreating(false); setPop((v) => !v); }}>
            {data.sessions.length} session{data.sessions.length === 1 ? '' : 's'} logged{matrix.nonCompliantNodes > 0 ? ` · ${matrix.nonCompliantNodes} OSHA gap` : ''}
          </button>
        )}
      </div>

      <div className="session-stamp-actions">
        <Button kind="subtle" className="session-action-btn" onClick={onOpenWrapUp} title="Generate 4:30 PM Daily Workshop Wrap-Up brief for plant management">4:30 PM Wrap-Up</Button>
        <Button kind="subtle" className={`session-action-btn${psi > 0 ? ' has-psi' : ''}`} onClick={onOpenPsiDrawer} title="Open Global Parking Lot & PSI Gap Drawer (Ctrl+Shift+Q)">
          PSI / Parking Lot (Ctrl+Shift+Q){park > 0 && <span className={`session-count-badge${psi > 0 ? ' warn' : ''}`}>{park}</span>}
        </Button>
      </div>

      {pop && (
        <div className="session-popover" role="dialog" aria-label="Session attendance and qualifications">
          <header className="session-popover-head">
            <div><h3>{creating ? 'Start Workshop Session' : 'Session Attendance & Qualifications'}</h3><p className="session-popover-sub">OSHA PSM 29 CFR 1910.119(e)(4) Node Stamping</p></div>
            <Button kind="subtle" aria-label="Close session popover" onClick={() => setPop(false)}>✕</Button>
          </header>

          {creating ? (
            <div className="session-create-form">
              <label>Session label<input type="text" value={lbl} onChange={(e) => setLbl(e.target.value)} placeholder="e.g. Day 2 Morning" autoFocus /></label>
              <div className="session-form-row">
                <label>Date<input type="date" value={dt} onChange={(e) => setDt(e.target.value)} /></label>
                <label>Start time<input type="time" value={tm} onChange={(e) => setTm(e.target.value)} /></label>
              </div>
              <p className="session-hint">{!data.sessions.length ? 'Attendees will auto-seed from study team details if present.' : 'Attendees will carry forward from your last session.'}</p>
              <div className="session-form-actions">
                <Button onClick={() => setCreating(false)}>Cancel</Button>
                <Button kind="primary" onClick={() => {
                  const init = !data.sessions.length && seeded.length ? seeded.map((a) => ({ ...a })) : undefined;
                  let next = startSession(data, { label: lbl.trim() || undefined, date: dt, startTime: tm, ...(init ? { attendees: init } : {}) });
                  if (activeNodeId) next = stampNodeInActiveSession(next, activeNodeId);
                  onChange(next); setCreating(false);
                }}>Start &amp; Stamp Nodes</Button>
              </div>
            </div>
          ) : (
            <div className="session-popover-body">
              <div className="session-switcher">
                <select aria-label="Select workshop session" value={data.activeSessionId ?? ''} onChange={(e) => onChange(setActiveSession(data, e.target.value || null))}>
                  <option value="">No active session (stamping paused)</option>
                  {data.sessions.map((s) => <option key={s.id} value={s.id}>{s.label} ({s.date} · {s.attendees.length} present)</option>)}
                </select>
                <Button onClick={openNew}>+ New</Button>
                {active && <Button kind="danger" onClick={() => onChange(endActiveSession(data))}>End</Button>}
              </div>

              {active ? (
                <>
                  <div className="session-osha-strip">
                    <span className="session-osha-label">Required representation:</span>
                    {covered.map(([d, ok]) => <span key={d} className={`osha-chip ${ok ? 'ok' : 'missing'}`} title={`${d} ${ok ? 'represented' : 'missing'} in ${active.label}`}>{ok ? '✓' : '!'} {d}</span>)}
                  </div>

                  <div className="session-attendee-list">
                    {!active.attendees.length ? (
                      <div className="session-empty"><p>No attendees recorded for this session yet.</p><Button onClick={quickSeed}>Seed from Study Team</Button></div>
                    ) : active.attendees.map((a) => (
                      <div key={a.id} className="session-attendee-row">
                        <div className="session-attendee-main">
                          <strong>{a.name}</strong>
                          <span className="session-attendee-meta">{a.role || a.discipline}{a.company ? ` · ${a.company}` : ''}</span>
                          <input type="text" className="session-qual-input" aria-label={`Qualifications for ${a.name}`} value={a.qualifications} placeholder="Qualifications / credentials (e.g. PE, 12 yrs Ops)" onChange={(e) => onChange(updateAttendeeInSession(data, active.id, a.id, { qualifications: e.target.value }))} />
                        </div>
                        <select aria-label={`Discipline for ${a.name}`} value={a.discipline} onChange={(e) => onChange(updateAttendeeInSession(data, active.id, a.id, { discipline: e.target.value as AttendeeDiscipline }))}>
                          {ATTENDEE_DISCIPLINES.map((d) => <option key={d} value={d}>{d}</option>)}
                        </select>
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
                      <Button kind="subtle" onClick={quickSeed}>Seed Team</Button>
                      <Button kind="primary" type="submit" disabled={!att.name.trim()}>Add Attendee</Button>
                    </div>
                  </form>
                </>
              ) : <div className="session-empty"><p>Start or resume a session to automatically stamp reviewed nodes with attendance.</p></div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
