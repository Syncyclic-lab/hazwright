// 4:30 PM Daily Workshop Wrap-Up modal/panel for plant management distribution.
// Displays today's reviewed nodes, active High-Risk findings, open recommendations,
// and open PSI gaps with Copy Email, Copy Markdown, and Print/Export Brief actions.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entries } from './model';
import {
  buildDailyWrapUp,
  formatLocalDate,
  getActiveSession,
  type SessionLogData,
} from './session-log';
import { Button } from './ui';

export type DailyWrapUpProps = {
  open: boolean;
  data: SessionLogData;
  entries: Entries;
  studyTitle?: string;
  initialDate?: string;
  onClose: () => void;
  onSelectNode?: (nodeId: string) => void;
  onExportHtml?: (html: string, filename: string) => void;
};

type ViewMode = 'brief' | 'email' | 'markdown';

export function DailyWrapUp({
  open,
  data,
  entries,
  studyTitle,
  initialDate,
  onClose,
  onSelectNode,
  onExportHtml,
}: DailyWrapUpProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const defaultDate = useMemo(() => {
    if (initialDate) return initialDate;
    const active = getActiveSession(data);
    if (active) return active.date;
    if (data.sessions.length > 0) return data.sessions[data.sessions.length - 1].date;
    return formatLocalDate();
  }, [initialDate, data]);

  const [selectedDate, setSelectedDate] = useState(defaultDate);
  const [viewMode, setViewMode] = useState<ViewMode>('brief');
  const [copied, setCopied] = useState<'email' | 'markdown' | null>(null);

  useEffect(() => {
    if (open) setSelectedDate(defaultDate);
  }, [open, defaultDate]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const sessionDates = useMemo(() => {
    const dates = new Set(data.sessions.map((s) => s.date));
    dates.add(selectedDate);
    return [...dates].sort().reverse();
  }, [data.sessions, selectedDate]);

  const summary = useMemo(
    () => buildDailyWrapUp(data, entries, selectedDate, studyTitle),
    [data, entries, selectedDate, studyTitle],
  );

  if (!open) return null;

  const copyText = async (text: string, kind: 'email' | 'markdown') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      window.setTimeout(() => setCopied((curr) => (curr === kind ? null : curr)), 2000);
    } catch {
      // Fallback for restricted environments
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(kind);
      window.setTimeout(() => setCopied((curr) => (curr === kind ? null : curr)), 2000);
    }
  };

  const handlePrintOrExport = () => {
    const filename = `daily-wrapup-${summary.date}.html`;
    if (onExportHtml) {
      onExportHtml(summary.printableHtml, filename);
      return;
    }
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (win) {
      win.document.open();
      win.document.write(summary.printableHtml);
      win.document.close();
      win.focus();
      win.print();
      return;
    }
    // Fallback: download HTML brief if popups are blocked
    const blob = new Blob([summary.printableHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={dialogRef}
      className="dialog daily-wrapup-dialog"
      aria-label="4:30 PM Daily Wrap-Up"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="wrapup-head">
        <div>
          <h2>4:30 PM Daily Wrap-Up</h2>
          <p className="wrapup-subtitle">
            {summary.studyTitle} · Plant Manager Brief
          </p>
        </div>
        <div className="wrapup-head-controls">
          <select
            aria-label="Workshop date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
          >
            {sessionDates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <Button kind="subtle" aria-label="Close Daily Wrap-Up" onClick={onClose}>
            ✕
          </Button>
        </div>
      </header>

      <div className="wrapup-toolbar">
        <div className="wrapup-tabs" role="tablist" aria-label="Brief format">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'brief'}
            className={viewMode === 'brief' ? 'active' : ''}
            onClick={() => setViewMode('brief')}
          >
            Manager Brief
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'email'}
            className={viewMode === 'email' ? 'active' : ''}
            onClick={() => setViewMode('email')}
          >
            Plain Email
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'markdown'}
            className={viewMode === 'markdown' ? 'active' : ''}
            onClick={() => setViewMode('markdown')}
          >
            Markdown
          </button>
        </div>

        <div className="wrapup-export-btns">
          <Button onClick={() => void copyText(summary.emailText, 'email')}>
            {copied === 'email' ? 'Copied Email ✓' : 'Copy Email'}
          </Button>
          <Button onClick={() => void copyText(summary.markdown, 'markdown')}>
            {copied === 'markdown' ? 'Copied Markdown ✓' : 'Copy Markdown'}
          </Button>
          <Button kind="primary" onClick={handlePrintOrExport}>
            Print / Export Brief
          </Button>
        </div>
      </div>

      <div className="wrapup-body">
        {viewMode === 'brief' && (
          <>
            <div className="wrapup-kpis">
              <div className="wrapup-kpi">
                <strong>{summary.touchedNodes.length}</strong>
                <span>Nodes Reviewed</span>
              </div>
              <div className={`wrapup-kpi${summary.highRiskFindings.length > 0 ? ' danger' : ''}`}>
                <strong>{summary.highRiskFindings.length}</strong>
                <span>High-Risk Findings</span>
              </div>
              <div className="wrapup-kpi">
                <strong>{summary.openRecommendations.length}</strong>
                <span>Open Recommendations</span>
              </div>
              <div className={`wrapup-kpi${summary.openPsiGaps.length > 0 ? ' warn' : ''}`}>
                <strong>{summary.openPsiGaps.length}</strong>
                <span>Open PSI Gaps</span>
              </div>
            </div>

            {summary.attendanceWarnings.length > 0 && (
              <div className="wrapup-alert" role="alert">
                <strong>OSHA 29 CFR 1910.119(e)(4) Attendance Alerts</strong>
                <ul>
                  {summary.attendanceWarnings.map((w) => (
                    <li key={w.nodeId}>
                      <strong>{w.nodeName}:</strong> Missing {w.missing.join(', ')} representation
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <section className="wrapup-section">
              <h3>Nodes Reviewed ({summary.touchedNodes.length})</h3>
              {summary.touchedNodes.length === 0 ? (
                <p className="wrapup-empty">
                  No nodes were stamped in sessions on {summary.date}. Start a session to track reviewed nodes.
                </p>
              ) : (
                <table className="wrapup-table">
                  <thead>
                    <tr>
                      <th>Node</th>
                      <th>Design Intent</th>
                      <th>Deviations</th>
                      <th>Scenarios</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.touchedNodes.map((n) => (
                      <tr key={n.id}>
                        <td>
                          {onSelectNode ? (
                            <button
                              type="button"
                              className="wrapup-link-btn"
                              onClick={() => {
                                onSelectNode(n.id);
                                onClose();
                              }}
                            >
                              Node {n.number}: {n.name}
                            </button>
                          ) : (
                            <strong>
                              Node {n.number}: {n.name}
                            </strong>
                          )}
                        </td>
                        <td>{n.intent || '—'}</td>
                        <td>{n.deviationCount}</td>
                        <td>{n.scenarioCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="wrapup-section">
              <h3>Active High-Risk Findings ({summary.highRiskFindings.length})</h3>
              {summary.highRiskFindings.length === 0 ? (
                <p className="wrapup-empty">No active High-Risk scenarios in scope.</p>
              ) : (
                <table className="wrapup-table">
                  <thead>
                    <tr>
                      <th>Ref</th>
                      <th>Node / Deviation</th>
                      <th>Cause &amp; Consequence</th>
                      <th>Risk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.highRiskFindings.map((f) => (
                      <tr key={f.causeId}>
                        <td>
                          <code>{f.ref}</code>
                        </td>
                        <td>
                          <strong>{f.nodeName}</strong>
                          <div className="wrapup-muted">{f.deviationName}</div>
                        </td>
                        <td>
                          <div>{f.cause}</div>
                          <div className="wrapup-muted">{f.consequence}</div>
                        </td>
                        <td>
                          <span
                            className="wrapup-risk-badge"
                            style={{ backgroundColor: f.riskColor, color: '#ffffff' }}
                          >
                            {f.riskCode}
                          </span>
                          <div className="wrapup-muted">{f.stageName}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="wrapup-section">
              <h3>Open Recommendations ({summary.openRecommendations.length})</h3>
              {summary.openRecommendations.length === 0 ? (
                <p className="wrapup-empty">No open recommendations in scope.</p>
              ) : (
                <ul className="wrapup-list">
                  {summary.openRecommendations.map((r) => (
                    <li key={r.itemId}>
                      <strong>{r.ref}:</strong> {r.text}
                      <span className="wrapup-muted">
                        {' '}
                        ({r.nodeNames.join(', ')}
                        {r.owner ? ` · Owner: ${r.owner}` : ''})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="wrapup-section">
              <h3>Open PSI Gaps ({summary.openPsiGaps.length})</h3>
              {summary.openPsiGaps.length === 0 ? (
                <p className="wrapup-empty">No open Process Safety Information (PSI) gaps.</p>
              ) : (
                <ul className="wrapup-list">
                  {summary.openPsiGaps.map((g) => (
                    <li key={g.id}>
                      <strong>{g.title}</strong>
                      <span className="wrapup-muted">
                        {' '}
                        ({g.nodeName ?? 'Study-wide'} · Owner: {g.owner || 'Unassigned'})
                      </span>
                      {g.detail && <div className="wrapup-muted">{g.detail}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}

        {viewMode === 'email' && (
          <pre className="wrapup-pre" aria-label="Plain email brief">
            {summary.emailText}
          </pre>
        )}

        {viewMode === 'markdown' && (
          <pre className="wrapup-pre" aria-label="Markdown brief">
            {summary.markdown}
          </pre>
        )}
      </div>

      <footer className="wrapup-foot">
        <span className="wrapup-muted">
          Sessions on {summary.date}:{' '}
          {summary.sessions.length > 0 ? summary.sessions.map((s) => s.label).join(', ') : 'None logged'}
        </span>
        <Button onClick={onClose}>Close</Button>
      </footer>
    </dialog>
  );
}
