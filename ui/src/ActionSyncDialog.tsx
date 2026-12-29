// Round-Trip Excel Action Tracking Sync modal.
// Allows facilitators to: (1) Export Action Tracker .xlsx, (2) Import an edited .xlsx,
// (3) Review exact old -> new field diffs with per-row checkboxes, and (4) Apply atomically.
import { useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { api, type Action } from './api';
import {
  buildActionSyncBatch,
  diffActionTracker,
  exportActionTrackerXlsx,
  parseActionTrackerXlsx,
  type ActionSyncResult,
} from './action-sync';
import type { Entries } from './model';
import { Button, Dialog } from './ui';
import './action-sync.scss';

export type ActionSyncDialogProps = {
  entries: Entries;
  studyTitle: string;
  onApply: (action: Action) => Promise<void> | void;
  onClose: () => void;
  /** Optional custom export handler (defaults to Tauri save dialog with browser download fallback). */
  onExportBytes?: (bytes: Uint8Array, suggestedName: string) => Promise<void> | void;
};

function safeBaseName(title: string): string {
  const cleaned = title.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || 'HAZOP Study';
}

function downloadBlob(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function ActionSyncDialog({
  entries,
  studyTitle,
  onApply,
  onClose,
  onExportBytes,
}: ActionSyncDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [fileName, setFileName] = useState<string>('');
  const [syncResult, setSyncResult] = useState<ActionSyncResult | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);

  const recommendationCount = useMemo(() => {
    let count = 0;
    for (const entry of entries.values()) {
      if (entry.kind === 'recommendation') count += 1;
    }
    return count;
  }, [entries]);

  const selectedDiffs = useMemo(() => {
    if (!syncResult) return [];
    return syncResult.diffs.filter((d) => selectedIds.has(d.itemId));
  }, [syncResult, selectedIds]);

  const allSelected = Boolean(
    syncResult && syncResult.diffs.length > 0 && selectedDiffs.length === syncResult.diffs.length,
  );

  const handleExport = async () => {
    setErrorMessage('');
    setStatusMessage('');
    setBusy(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const bytes = exportActionTrackerXlsx(entries, studyTitle, today);
      const suggested = `${safeBaseName(studyTitle)} - Action Tracker.xlsx`;

      if (onExportBytes) {
        await onExportBytes(bytes, suggested);
        setStatusMessage(`Exported ${suggested} (${recommendationCount} recommendations).`);
      } else {
        try {
          const path = await api.pickExportFile(suggested, 'Excel Action Tracker', 'xlsx');
          if (!path) return;
          await api.saveBytes(path, bytes);
          setStatusMessage(`Saved Action Tracker to ${path}.`);
        } catch {
          downloadBlob(bytes, suggested);
          setStatusMessage(`Downloaded ${suggested}.`);
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to export Action Tracker.');
    } finally {
      setBusy(false);
    }
  };

  const processFile = async (file: File) => {
    setErrorMessage('');
    setStatusMessage('');
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const rows = parseActionTrackerXlsx(new Uint8Array(buf));
      const result = diffActionTracker(entries, rows);
      setFileName(file.name);
      setSyncResult(result);
      setSelectedIds(new Set(result.diffs.map((d) => d.itemId)));
      if (result.diffs.length === 0) {
        setStatusMessage(
          result.matchedCount > 0
            ? `Checked ${result.matchedCount} matched recommendations — all tracking fields are already up to date.`
            : 'No matching recommendations were found in this workbook.',
        );
      }
    } catch (err) {
      setSyncResult(null);
      setSelectedIds(new Set());
      setErrorMessage(err instanceof Error ? err.message : 'Could not parse the selected .xlsx file.');
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void processFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  const toggleRow = (itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const toggleAll = () => {
    if (!syncResult) return;
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(syncResult.diffs.map((d) => d.itemId)));
  };

  const handleApply = async () => {
    const batch = buildActionSyncBatch(entries, selectedDiffs);
    if (!batch) return;
    setErrorMessage('');
    setBusy(true);
    try {
      await onApply(batch);
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to apply tracking updates.');
    } finally {
      setBusy(false);
    }
  };

  const primaryLabel =
    selectedDiffs.length > 0
      ? `Apply ${selectedDiffs.length} Update${selectedDiffs.length === 1 ? '' : 's'}`
      : 'Apply Updates';

  return (
    <Dialog
      title="Excel Action Tracker Sync"
      primaryText={primaryLabel}
      secondaryText="Close"
      primaryDisabled={busy || selectedDiffs.length === 0}
      onPrimary={() => void handleApply()}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="action-sync">
        <section className="action-sync-card">
          <div className="action-sync-card-head">
            <div>
              <h3>1. Export Action Tracker (.xlsx)</h3>
              <p>
                Generate a 2-sheet workbook with {recommendationCount} recommendation
                {recommendationCount === 1 ? '' : 's'} for plant engineers to update Owner, Status, Due Date,
                Closure Date, and Closure Notes.
              </p>
            </div>
            <Button kind="secondary" disabled={busy} onClick={() => void handleExport()} data-autofocus>
              Export Tracker .xlsx
            </Button>
          </div>
        </section>

        <section className="action-sync-card">
          <div className="action-sync-card-head">
            <div>
              <h3>2. Import Updated Tracker (.xlsx)</h3>
              <p>
                Upload the returned spreadsheet to preview field-by-field deltas. Locked HAZOP causes,
                consequences, safeguards, and recommendation wording are never modified.
              </p>
            </div>
          </div>

          <div
            className={`action-sync-dropzone${isDragging ? ' is-dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="action-sync-file-input"
              onChange={handleFileChange}
            />
            <div className="action-sync-drop-text">
              {fileName ? (
                <>
                  <strong>Loaded:</strong> {fileName}
                </>
              ) : (
                'Drop an updated Action Tracker .xlsx here, or choose a file'
              )}
            </div>
            <Button
              kind="secondary"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              Choose .xlsx File
            </Button>
          </div>
        </section>

        {errorMessage && (
          <div className="action-sync-banner is-error" role="alert">
            {errorMessage}
          </div>
        )}

        {statusMessage && (
          <div className="action-sync-banner is-info" role="status">
            {statusMessage}
          </div>
        )}

        {syncResult && (
          <section className="action-sync-review">
            <div className="action-sync-summary">
              <span className="action-sync-pill is-updated">
                {syncResult.diffs.length} with updates
              </span>
              <span className="action-sync-pill is-unchanged">
                {syncResult.unchangedCount} unchanged
              </span>
              {syncResult.unmatchedRows.length > 0 && (
                <span className="action-sync-pill is-warn">
                  {syncResult.unmatchedRows.length} unmatched row
                  {syncResult.unmatchedRows.length === 1 ? '' : 's'}
                </span>
              )}
              {syncResult.ignoredLockedEdits > 0 && (
                <span className="action-sync-pill is-warn">
                  {syncResult.ignoredLockedEdits} locked wording edit
                  {syncResult.ignoredLockedEdits === 1 ? '' : 's'} ignored
                </span>
              )}
            </div>

            {syncResult.diffs.length > 0 && (
              <div className="action-sync-table-wrap">
                <table className="action-sync-table">
                  <thead>
                    <tr>
                      <th className="col-check">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={toggleAll}
                          aria-label="Select all updates"
                        />
                      </th>
                      <th className="col-ref">Ref</th>
                      <th className="col-rec">Recommendation</th>
                      <th className="col-changes">Field Changes (Old → New)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {syncResult.diffs.map((diff) => {
                      const checked = selectedIds.has(diff.itemId);
                      return (
                        <tr key={diff.itemId} className={checked ? 'is-selected' : undefined}>
                          <td className="col-check">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRow(diff.itemId)}
                              aria-label={`Select update for ${diff.ref}`}
                            />
                          </td>
                          <td className="col-ref">
                            <span className="action-sync-ref">{diff.ref}</span>
                            {diff.matchedBy === 'ref' && (
                              <span className="action-sync-match-note" title="Matched by Ref fallback">
                                ref
                              </span>
                            )}
                          </td>
                          <td className="col-rec" title={diff.recommendationText}>
                            {diff.recommendationText}
                          </td>
                          <td className="col-changes">
                            <ul className="action-sync-deltas">
                              {diff.changes.map((delta) => (
                                <li key={delta.field} className="action-sync-delta">
                                  <span className="delta-label">{delta.label}:</span>{' '}
                                  <span className="delta-old">{delta.before || '(blank)'}</span>
                                  <span className="delta-arrow" aria-hidden="true">
                                    →
                                  </span>
                                  <span className="delta-new">{delta.after || '(blank)'}</span>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
