import { useEffect, useMemo, useRef, useState } from 'react';
import { causeCountLabel, type Entries } from '../study/model';
import { buildDailyWrapUp, formatLocalDate, getActiveSession, type SessionLogData } from '../study/session-log';
import { Button } from '../shared/ui';
import './session-log.scss';

export type DailyWrapUpProps = {
  open: boolean; data: SessionLogData; entries: Entries; studyTitle?: string; initialDate?: string;
  onClose: () => void; onSelectNode?: (nodeId: string) => void; onExportHtml?: (html: string, filename: string) => void;
};

type ViewMode = 'brief' | 'email' | 'markdown';

export function DailyWrapUp({ open, data, entries, studyTitle, initialDate, onClose, onSelectNode, onExportHtml }: DailyWrapUpProps) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const defDate = useMemo(
    () => initialDate || getActiveSession(data)?.date || (data.sessions.length ? data.sessions[data.sessions.length - 1].date : formatLocalDate()),
    [initialDate, data],
  );
  const [date, setDate] = useState(defDate);
  const [mode, setMode] = useState<ViewMode>('brief');
  const [copied, setCopied] = useState<'email' | 'markdown' | null>(null);

  useEffect(() => { if (open) setDate(defDate); }, [open, defDate]);
  useEffect(() => {
    const d = dlgRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  const dates = useMemo(() => [...new Set([...data.sessions.map((s) => s.date), date])].sort().reverse(), [data.sessions, date]);
  const s = useMemo(() => buildDailyWrapUp(data, entries, date, studyTitle), [data, entries, date, studyTitle]);

  if (!open) return null;

  const copy = async (text: string, kind: 'email' | 'markdown') => {
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    setCopied(kind);
    window.setTimeout(() => setCopied((c) => (c === kind ? null : c)), 2000);
  };

  const printOrExport = () => {
    const fn = `daily-wrapup-${s.date}.html`;
    if (onExportHtml) return onExportHtml(s.printableHtml, fn);
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (win) { win.document.open(); win.document.write(s.printableHtml); win.document.close(); win.focus(); win.print(); return; }
    const url = URL.createObjectURL(new Blob([s.printableHtml], { type: 'text/html;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: fn }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={dlgRef} className="dialog daily-wrapup-dialog" aria-label="4:30 PM Daily Wrap-Up"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}
    >
      <header className="wrapup-head">
        <div><h2>4:30 PM Daily Wrap-Up</h2><p className="wrapup-subtitle">{s.studyTitle} · Plant Manager Brief</p></div>
        <div className="wrapup-head-controls">
          <select aria-label="Workshop date" value={date} onChange={(e) => setDate(e.target.value)}>
            {dates.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <Button kind="subtle" aria-label="Close Daily Wrap-Up" onClick={onClose}>✕</Button>
        </div>
      </header>

      <div className="wrapup-toolbar">
        <div className="wrapup-tabs" role="tablist" aria-label="Brief format">
          {([['brief', 'Manager Brief'], ['email', 'Plain Email'], ['markdown', 'Markdown']] as [ViewMode, string][]).map(([m, l]) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>{l}</button>
          ))}
        </div>
        <div className="wrapup-export-btns">
          <Button onClick={() => void copy(s.emailText, 'email')}>{copied === 'email' ? 'Copied Email ✓' : 'Copy Email'}</Button>
          <Button onClick={() => void copy(s.markdown, 'markdown')}>{copied === 'markdown' ? 'Copied Markdown ✓' : 'Copy Markdown'}</Button>
          <Button kind="primary" onClick={printOrExport}>Print / Export Brief</Button>
        </div>
      </div>

      <div className="wrapup-body">
        {mode === 'brief' ? (
          <>
            <div className="wrapup-kpis">
              {([
                [s.touchedNodes.length, 'Nodes Reviewed', ''],
                [s.highRiskFindings.length, 'High-Risk Findings', s.highRiskFindings.length ? ' danger' : ''],
                [s.openRecommendations.length, 'Open Recommendations', ''],
                [s.openPsiGaps.length, 'Open PSI Gaps', s.openPsiGaps.length ? ' warn' : ''],
              ] as const).map(([v, l, cls]) => (
                <div key={l} className={`wrapup-kpi${cls}`}><strong>{v}</strong><span>{l}</span></div>
              ))}
            </div>

            {s.attendanceWarnings.length > 0 && (
              <div className="wrapup-alert" role="alert">
                <strong>OSHA 29 CFR 1910.119(e)(4) Attendance Alerts</strong>
                <ul>{s.attendanceWarnings.map((w) => <li key={w.nodeId}><strong>{w.nodeName}:</strong> Missing {w.missing.join(', ')} representation</li>)}</ul>
              </div>
            )}

            <section className="wrapup-section">
              <h3>Nodes Reviewed ({s.touchedNodes.length})</h3>
              {!s.touchedNodes.length ? (
                <p className="wrapup-empty">No nodes were stamped in sessions on {s.date}. Start a session to track reviewed nodes.</p>
              ) : (
                <table className="wrapup-table">
                  <thead><tr><th>Node</th><th>Design Intent</th><th>Deviations</th><th>Causes &amp; Consequences</th></tr></thead>
                  <tbody>
                    {s.touchedNodes.map((n) => (
                      <tr key={n.id}>
                        <td>{onSelectNode ? <button type="button" className="wrapup-link-btn" onClick={() => { onSelectNode(n.id); onClose(); }}>Node {n.number}: {n.name}</button> : <strong>Node {n.number}: {n.name}</strong>}</td>
                        <td>{n.intent || '—'}</td><td>{n.deviationCount}</td><td>{causeCountLabel(n.causeCount, n.scenarioCount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="wrapup-section">
              <h3>Active High-Risk Findings ({s.highRiskFindings.length})</h3>
              {!s.highRiskFindings.length ? <p className="wrapup-empty">No active High-Risk scenarios in scope.</p> : (
                <table className="wrapup-table">
                  <thead><tr><th>Ref</th><th>Node / Deviation</th><th>Cause &amp; Consequence</th><th>Risk</th></tr></thead>
                  <tbody>
                    {s.highRiskFindings.map((f) => (
                      <tr key={f.causeId}>
                        <td><code>{f.ref}</code></td>
                        <td><strong>{f.nodeName}</strong><div className="wrapup-muted">{f.deviationName}</div></td>
                        <td><div>{f.cause}</div><div className="wrapup-muted">{f.consequence}</div></td>
                        <td><span className="wrapup-risk-badge" style={{ backgroundColor: f.riskColor, color: '#fff' }}>{f.riskCode}</span><div className="wrapup-muted">{f.stageName}</div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="wrapup-section">
              <h3>Open Recommendations ({s.openRecommendations.length})</h3>
              {!s.openRecommendations.length ? <p className="wrapup-empty">No open recommendations in scope.</p> : (
                <ul className="wrapup-list">
                  {s.openRecommendations.map((r) => (
                    <li key={r.itemId}><strong>{r.ref}:</strong> {r.text}<span className="wrapup-muted"> ({r.nodeNames.join(', ')}{r.owner ? ` · Owner: ${r.owner}` : ''})</span></li>
                  ))}
                </ul>
              )}
            </section>

            <section className="wrapup-section">
              <h3>Open PSI Gaps ({s.openPsiGaps.length})</h3>
              {!s.openPsiGaps.length ? <p className="wrapup-empty">No open Process Safety Information (PSI) gaps.</p> : (
                <ul className="wrapup-list">
                  {s.openPsiGaps.map((g) => (
                    <li key={g.id}><strong>{g.title}</strong><span className="wrapup-muted"> ({g.nodeName ?? 'Study-wide'} · Owner: {g.owner || 'Unassigned'})</span>{g.detail && <div className="wrapup-muted">{g.detail}</div>}</li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : (
          <pre className="wrapup-pre" aria-label={mode === 'email' ? 'Plain email brief' : 'Markdown brief'}>
            {mode === 'email' ? s.emailText : s.markdown}
          </pre>
        )}
      </div>

      <footer className="wrapup-foot">
        <span className="wrapup-muted">Sessions on {s.date}: {s.sessions.length ? s.sessions.map((x) => x.label).join(', ') : 'None logged'}</span>
        <Button onClick={onClose}>Close</Button>
      </footer>
    </dialog>
  );
}
