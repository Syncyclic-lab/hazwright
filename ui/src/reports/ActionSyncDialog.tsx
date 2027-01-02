import { useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { api, type Action } from '../study/api';
import { actionCount, buildActionSyncBatch, diffActionTracker, exportActionTrackerXlsx, parseActionTrackerXlsx, type ActionSyncResult, type ActionTrackerRow } from './action-sync';
import type { Entries } from '../study/model';
import { Button, Dialog } from '../shared/ui';
import './action-sync.scss';

export type ActionSyncDialogProps = {
  entries: Entries; studyTitle: string;
  onApply: (action: Action) => Promise<void> | void;
  onClose: () => void;
  onExportBytes?: (bytes: Uint8Array, suggestedName: string) => Promise<void> | void;
};

const safeBase = (t: string) => t.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'HAZOP Study';

function downloadXlsx(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

export function ActionSyncDialog({ entries, studyTitle, onApply, onClose, onExportBytes }: ActionSyncDialogProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState(''), [err, setErr] = useState(''), [name, setName] = useState('');
  const [rows, setRows] = useState<ActionTrackerRow[] | null>(null);
  const [allowRefFallback, setAllowRefFallback] = useState(false);
  const [res, setRes] = useState<ActionSyncResult | null>(null);
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  const [drag, setDrag] = useState(false), [busy, setBusy] = useState(false);

  const recCount = useMemo(() => actionCount(entries), [entries]);
  const selDiffs = useMemo(() => (res ? res.diffs.filter((d) => sel.has(d.itemId)) : []), [res, sel]);
  const allSel = Boolean(res?.diffs.length && selDiffs.length === res.diffs.length);

  const computeDiff = (parsed: ActionTrackerRow[], fallback: boolean) => {
    const r = diffActionTracker(entries, parsed, { allowRefFallback: fallback });
    setRes(r);
    setSel(new Set(r.diffs.map((d) => d.itemId)));
    if (!r.diffs.length) setMsg(r.matchedCount > 0 ? `Checked ${r.matchedCount} matched recommendations — all tracking fields are already up to date.` : 'No matching recommendations were found in this workbook.');
    else setMsg('');
  };

  const handleExport = async () => {
    setErr(''); setMsg(''); setBusy(true);
    try {
      const bytes = exportActionTrackerXlsx(entries, studyTitle, new Date().toISOString().slice(0, 10));
      const suggested = `${safeBase(studyTitle)} - Action Tracker.xlsx`;
      if (onExportBytes) { await onExportBytes(bytes, suggested); setMsg(`Saved ${suggested} (${recCount} recommendations).`); }
      else {
        try { const p = await api.pickExportFile(suggested, 'Excel Action Tracker', 'xlsx'); if (!p) return; await api.saveBytes(p, bytes); setMsg(`Saved Action Tracker to ${p}.`); }
        catch { downloadXlsx(bytes, suggested); setMsg(`Downloaded ${suggested}.`); }
      }
    } catch (e) { setErr(e instanceof Error ? e.message : 'The action tracker could not be saved.'); }
    finally { setBusy(false); }
  };

  const loadFile = async (file: File) => {
    setErr(''); setMsg(''); setBusy(true);
    try {
      const parsed = parseActionTrackerXlsx(new Uint8Array(await file.arrayBuffer()));
      setName(file.name);
      setRows(parsed);
      computeDiff(parsed, allowRefFallback);
    } catch (e) { setRows(null); setRes(null); setSel(new Set()); setErr(e instanceof Error ? e.message : 'That Excel file could not be read.'); }
    finally { setBusy(false); }
  };

  const toggleRefFallback = (nextVal: boolean) => {
    setAllowRefFallback(nextVal);
    if (rows) computeDiff(rows, nextVal);
  };

  const handleApply = async () => {
    const batch = buildActionSyncBatch(entries, selDiffs);
    if (!batch) return;
    setErr(''); setBusy(true);
    try { await onApply(batch); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'The updates could not be made.'); }
    finally { setBusy(false); }
  };

  return (
    <Dialog title="Excel action tracker" primaryText={selDiffs.length ? `Apply ${selDiffs.length} Update${selDiffs.length === 1 ? '' : 's'}` : 'Apply Updates'} secondaryText="Close" primaryDisabled={busy || !selDiffs.length} onPrimary={() => void handleApply()} onSecondary={onClose} onClose={onClose}>
      <div className="action-sync">
        <section className="action-sync-card"><div className="action-sync-card-head">
          <div><h3>1. Save the tracker to Excel</h3><p>Makes an Excel file with {recCount} recommendation{recCount === 1 ? '' : 's'} for plant engineers to update Owner, Status, Due Date, Closure Date, and Closure Notes.</p></div>
          <Button kind="secondary" disabled={busy} onClick={() => void handleExport()} data-autofocus>Save tracker (.xlsx)</Button>
        </div></section>

        <section className="action-sync-card">
          <div className="action-sync-card-head"><div><h3>2. Load the filled-in tracker</h3><p>Choose the returned file to see every change first. The words of causes, consequences, safeguards and recommendations are never changed.</p></div></div>
          <div className={`action-sync-dropzone${drag ? ' is-dragging' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) void loadFile(f); }}>
            <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="action-sync-file-input" onChange={(e: ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadFile(f); }} />
            <div className="action-sync-drop-text">{name ? <><strong>Loaded:</strong> {name}</> : 'Drop an updated Action Tracker .xlsx here, or choose a file'}</div>
            <Button kind="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>Choose .xlsx File</Button>
          </div>
          <div className="action-sync-option" style={{ marginTop: 10, fontSize: 12.5 }}>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" checked={allowRefFallback} onChange={(e) => toggleRefFallback(e.target.checked)} />
              <span>
                Match rows by their number (R1, R2…) when the Hazwright ID is missing
                <span style={{ display: 'block', color: 'var(--muted, #5b6678)', fontSize: 11.5, marginTop: 2 }}>
                  Caution: R1, R2… numbers can shift if recommendations were added, deleted, or reordered since export. Verify every matched row carefully before applying.
                </span>
              </span>
            </label>
          </div>
        </section>

        {err && <div className="action-sync-banner is-error" role="alert">{err}</div>}
        {msg && <div className="action-sync-banner is-info" role="status">{msg}</div>}

        {res && (
          <section className="action-sync-review">
            <div className="action-sync-summary">
              <span className="action-sync-pill is-updated">{res.diffs.length} with updates</span>
              <span className="action-sync-pill is-unchanged">{res.unchangedCount} unchanged</span>
              {res.unmatchedRows.length > 0 && <span className="action-sync-pill is-warn">{res.unmatchedRows.length} unmatched row{res.unmatchedRows.length === 1 ? '' : 's'}</span>}
              {res.ignoredLockedEdits > 0 && <span className="action-sync-pill is-warn">{res.ignoredLockedEdits} locked wording edit{res.ignoredLockedEdits === 1 ? '' : 's'} ignored</span>}
            </div>
            {res.diffs.length > 0 && (
              <div className="action-sync-table-wrap"><table className="action-sync-table">
                <thead><tr>
                  <th className="col-check"><input type="checkbox" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(res.diffs.map((d) => d.itemId)))} aria-label="Select all updates" /></th>
                  <th className="col-ref">Ref</th><th className="col-rec">Recommendation</th><th className="col-changes">Changes (old, then new)</th>
                </tr></thead>
                <tbody>
                  {res.diffs.map((diff) => {
                    const on = sel.has(diff.itemId);
                    return (
                      <tr key={diff.itemId} className={on ? 'is-selected' : undefined}>
                        <td className="col-check"><input type="checkbox" checked={on} onChange={() => setSel((p) => { const n = new Set(p); if (n.has(diff.itemId)) n.delete(diff.itemId); else n.add(diff.itemId); return n; })} aria-label={`Select update for ${diff.ref}`} /></td>
                        <td className="col-ref"><span className="action-sync-ref">{diff.ref}</span>{diff.matchedBy === 'ref' && <span className="action-sync-match-note" title="Matched by its number, not its ID">ref</span>}</td>
                        <td className="col-rec" title={diff.recommendationText}>{diff.recommendationText}</td>
                        <td className="col-changes"><ul className="action-sync-deltas">{diff.changes.map((d) => <li key={d.field} className="action-sync-delta"><span className="delta-label">{d.label}:</span> <span className="delta-old">{d.before || '(blank)'}</span><span className="delta-arrow" aria-hidden="true">→</span><span className="delta-new">{d.after || '(blank)'}</span></li>)}</ul></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table></div>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
