// 5-Year Revalidation & MOC Diff Engine, Standard MOC Register, and Extra Report Appendices UI.
import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { buildIndex, type Entries } from './model';
import {
  ATTACHMENT_CATEGORIES,
  ATTACHMENT_CATEGORY_LABELS,
  MOC_STATUS_OPTIONS,
  addAttachment,
  addMoc,
  attachmentsOf,
  diffStudies,
  formatAttachmentsForReport,
  formatRevalidationChangeLog,
  mergeImportedMocs,
  newMocItem,
  newReportAttachment,
  parseAttachmentFile,
  parseMocList,
  removeAttachment,
  removeMoc,
  reorderAttachment,
  revalidationOf,
  toggleAttachmentInReport,
  updateAttachment,
  updateMoc,
  updateRevalidationMeta,
  type AttachmentCategory,
  type AttachmentFormat,
  type AttachmentsData,
  type MocItem,
  type ReportAttachment,
  type RevalidationData,
  type StudyRecord,
} from './revalidation';
import { Button, Dialog, Message } from './ui';
import './revalidation.scss';

export type RevalidationTab = 'diff' | 'moc' | 'attachments';
type DeltaFilter = 'all' | 'nodes' | 'causes' | 'safeguards' | 'risk' | 'recommendations';

export type RevalidationScreenProps = {
  entries: Entries;
  /** Optional override when state is held outside `entries` (defaults to `revalidationOf(entries)`). */
  revalidationData?: RevalidationData;
  /** Optional override when state is held outside `entries` (defaults to `attachmentsOf(entries)`). */
  attachmentsData?: AttachmentsData;
  /** Persists updated revalidation metadata & MOC register (`setup:revalidation`). */
  onSaveRevalidation: (data: RevalidationData) => void;
  /** Persists updated report appendices (`setup:attachments`). */
  onSaveAttachments: (data: AttachmentsData) => void;
  /** Optional native loader to open a prior `.hazw` study file as the revalidation baseline. */
  onLoadBaseline?: () => Promise<{ label: string; records: StudyRecord[] } | null>;
  /** Optional callback to jump to a node in the HAZOP worksheet. */
  onJumpToNode?: (nodeId: string) => void;
  initialTab?: RevalidationTab;
  studyTitle?: string;
};

type MocDraft = {
  id?: string;
  mocNumber: string;
  title: string;
  date: string;
  affectedNodes: string;
  status: string;
  summary: string;
  reviewer: string;
  linkedNodeIds: string[];
};

type AppendixDraft = {
  id?: string;
  title: string;
  category: AttachmentCategory;
  format: AttachmentFormat;
  filename: string;
  description: string;
  content: string;
  includeInReport: boolean;
};

function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseBaselineSnapshotJson(raw: string, filename: string): { label: string; records: StudyRecord[] } {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) {
    return { label: filename.replace(/\.json$/i, ''), records: parsed as StudyRecord[] };
  }
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown }).records)) {
    const obj = parsed as { label?: string; title?: string; records: StudyRecord[] };
    return {
      label: obj.label?.trim() || obj.title?.trim() || filename.replace(/\.json$/i, ''),
      records: obj.records,
    };
  }
  throw new Error('JSON snapshot must be an array of study records or an object with a `records` array.');
}

export function RevalidationScreen({
  entries,
  revalidationData: revProp,
  attachmentsData: attProp,
  onSaveRevalidation,
  onSaveAttachments,
  onLoadBaseline,
  onJumpToNode,
  initialTab = 'diff',
  studyTitle,
}: RevalidationScreenProps) {
  const revData = revProp ?? revalidationOf(entries);
  const attData = attProp ?? attachmentsOf(entries);
  const index = useMemo(() => buildIndex(entries), [entries]);
  const currentRecords = useMemo(() => [...entries.values()], [entries]);
  const nodeNameById = useMemo(
    () => new Map(index.nodes.map((n) => [n.id, n.text.trim() || '(Untitled node)'])),
    [index.nodes],
  );

  const [tab, setTab] = useState<RevalidationTab>(initialTab);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  // ---- Tab 1: Diff & Change Log state ----
  const [baseline, setBaseline] = useState<{ label: string; records: StudyRecord[] } | null>(null);
  const [loadingBaseline, setLoadingBaseline] = useState(false);
  const [deltaFilter, setDeltaFilter] = useState<DeltaFilter>('all');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [deltaSearch, setDeltaSearch] = useState('');
  const [showMarkdown, setShowMarkdown] = useState(false);
  const snapshotInputRef = useRef<HTMLInputElement>(null);

  const diff = useMemo(() => {
    if (!baseline) return null;
    return diffStudies(baseline.records, currentRecords);
  }, [baseline, currentRecords]);

  const changeLog = useMemo(() => {
    if (!diff) return null;
    return formatRevalidationChangeLog(diff, {
      studyTitle,
      baselineLabel: revData.meta.baselineLabel || baseline?.label,
      baselineDate: revData.meta.baselineDate,
      revalidationDate: revData.meta.revalidationDate,
      nextDueDate: revData.meta.nextDueDate,
      facilitator: revData.meta.facilitator,
      regulatoryBasis: revData.meta.regulatoryBasis,
      mocs: revData.mocs,
    });
  }, [diff, studyTitle, revData.meta, revData.mocs, baseline?.label]);

  // ---- Tab 2: MOC Register state ----
  const [mocSearch, setMocSearch] = useState('');
  const [mocStatusFilter, setMocStatusFilter] = useState<string>('all');
  const [mocDraft, setMocDraft] = useState<MocDraft | null>(null);
  const mocFileInputRef = useRef<HTMLInputElement>(null);

  // ---- Tab 3: Extra Report Appendices state ----
  const [expandedAppendixId, setExpandedAppendixId] = useState<string | null>(null);
  const [appendixDraft, setAppendixDraft] = useState<AppendixDraft | null>(null);
  const appendixFileInputRef = useRef<HTMLInputElement>(null);

  const formattedAppendices = useMemo(() => formatAttachmentsForReport(attData), [attData]);
  const includedCount = useMemo(
    () => attData.attachments.filter((a) => a.includeInReport).length,
    [attData.attachments],
  );

  // ---- Handlers: Baseline & Diff ----
  async function handleLoadPriorHazw() {
    if (!onLoadBaseline) return;
    setLoadingBaseline(true);
    try {
      const loaded = await onLoadBaseline();
      if (!loaded) return;
      setBaseline(loaded);
      if (!revData.meta.baselineLabel) {
        onSaveRevalidation(updateRevalidationMeta(revData, { baselineLabel: loaded.label }));
      }
      setNotice({ kind: 'info', text: `Loaded baseline "${loaded.label}" (${loaded.records.length} records).` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLoadingBaseline(false);
    }
  }

  async function handleSnapshotUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const loaded = parseBaselineSnapshotJson(text, file.name);
      setBaseline(loaded);
      if (!revData.meta.baselineLabel) {
        onSaveRevalidation(updateRevalidationMeta(revData, { baselineLabel: loaded.label }));
      }
      setNotice({
        kind: 'info',
        text: `Loaded baseline snapshot "${loaded.label}" (${loaded.records.length} records).`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to parse JSON snapshot.' });
    }
  }

  async function handleCopyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ kind: 'info', text: `Copied ${label} to clipboard.` });
    } catch {
      setNotice({ kind: 'error', text: `Could not copy ${label} to clipboard.` });
    }
  }

  // ---- Handlers: MOC Register ----
  async function handleMocFileImport(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const result = parseMocList(buf, file.name);
      if (result.items.length === 0) {
        setNotice({
          kind: 'error',
          text: result.warnings[0] || `No MOC records found in "${file.name}".`,
        });
        return;
      }
      const merged = mergeImportedMocs(revData, result.items);
      onSaveRevalidation(merged.data);
      const warnSuffix = result.warnings.length > 0 ? ` (${result.warnings.join('; ')})` : '';
      setNotice({
        kind: 'info',
        text: `Imported ${file.name}: ${merged.added} added, ${merged.updated} updated.${warnSuffix}`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : `Failed to import ${file.name}.` });
    }
  }

  function openNewMocDialog() {
    setMocDraft({
      mocNumber: '',
      title: '',
      date: new Date().toISOString().slice(0, 10),
      affectedNodes: '',
      status: 'Open',
      summary: '',
      reviewer: '',
      linkedNodeIds: [],
    });
  }

  function openEditMocDialog(item: MocItem) {
    setMocDraft({
      id: item.id,
      mocNumber: item.mocNumber,
      title: item.title,
      date: item.date,
      affectedNodes: item.affectedNodes,
      status: item.status,
      summary: item.summary,
      reviewer: item.reviewer,
      linkedNodeIds: [...item.linkedNodeIds],
    });
  }

  function saveMocDraft() {
    if (!mocDraft || !mocDraft.title.trim()) return;
    if (mocDraft.id) {
      onSaveRevalidation(
        updateMoc(revData, mocDraft.id, {
          mocNumber: mocDraft.mocNumber,
          title: mocDraft.title,
          date: mocDraft.date,
          affectedNodes: mocDraft.affectedNodes,
          status: mocDraft.status,
          summary: mocDraft.summary,
          reviewer: mocDraft.reviewer,
          linkedNodeIds: mocDraft.linkedNodeIds,
        }),
      );
      setNotice({ kind: 'info', text: `Updated MOC ${mocDraft.mocNumber || mocDraft.title}.` });
    } else {
      onSaveRevalidation(addMoc(revData, newMocItem(mocDraft)));
      setNotice({ kind: 'info', text: `Added MOC ${mocDraft.mocNumber || mocDraft.title}.` });
    }
    setMocDraft(null);
  }

  // ---- Handlers: Extra Report Appendices ----
  async function handleAppendixFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const att = parseAttachmentFile(text, file.name, { sizeBytes: file.size, mimeType: file.type });
      onSaveAttachments(addAttachment(attData, att));
      setExpandedAppendixId(att.id);
      setNotice({ kind: 'info', text: `Attached "${att.title}" (${att.format.toUpperCase()}).` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : `Failed to read ${file.name}.` });
    }
  }

  function openNewAppendixDialog(category: AttachmentCategory = 'custom') {
    setAppendixDraft({
      title: category === 'custom' ? '' : ATTACHMENT_CATEGORY_LABELS[category],
      category,
      format: category === 'process-description' ? 'markdown' : 'csv',
      filename: '',
      description: '',
      content: '',
      includeInReport: true,
    });
  }

  function openEditAppendixDialog(att: ReportAttachment) {
    setAppendixDraft({
      id: att.id,
      title: att.title,
      category: att.category,
      format: att.format,
      filename: att.filename,
      description: att.description,
      content: att.content,
      includeInReport: att.includeInReport,
    });
  }

  function saveAppendixDraft() {
    if (!appendixDraft || !appendixDraft.title.trim()) return;
    if (appendixDraft.id) {
      onSaveAttachments(
        updateAttachment(attData, appendixDraft.id, {
          title: appendixDraft.title,
          category: appendixDraft.category,
          format: appendixDraft.format,
          filename: appendixDraft.filename,
          description: appendixDraft.description,
          content: appendixDraft.content,
          includeInReport: appendixDraft.includeInReport,
        }),
      );
      setNotice({ kind: 'info', text: `Updated appendix "${appendixDraft.title}".` });
    } else {
      const created = newReportAttachment(appendixDraft);
      onSaveAttachments(addAttachment(attData, created));
      setExpandedAppendixId(created.id);
      setNotice({ kind: 'info', text: `Added appendix "${created.title}".` });
    }
    setAppendixDraft(null);
  }

  // ---- Filtered MOCs ----
  const filteredMocs = useMemo(() => {
    const q = mocSearch.trim().toLowerCase();
    return revData.mocs.filter((m) => {
      if (mocStatusFilter !== 'all' && m.status.toLowerCase() !== mocStatusFilter.toLowerCase()) return false;
      if (!q) return true;
      return (
        m.mocNumber.toLowerCase().includes(q) ||
        m.title.toLowerCase().includes(q) ||
        m.affectedNodes.toLowerCase().includes(q) ||
        m.summary.toLowerCase().includes(q) ||
        m.reviewer.toLowerCase().includes(q)
      );
    });
  }, [revData.mocs, mocSearch, mocStatusFilter]);

  // ---- Filtered Diff Entries ----
  const qDiff = deltaSearch.trim().toLowerCase();
  const matchesDiffQuery = (text: string) => !qDiff || text.toLowerCase().includes(qDiff);

  const visibleNodes = useMemo(
    () =>
      (diff?.nodes ?? []).filter(
        (n) =>
          n.status !== 'unchanged' &&
          !overdueOnly &&
          (deltaFilter === 'all' || deltaFilter === 'nodes') &&
          matchesDiffQuery(`${n.displayName} ${n.fieldChanges.map((f) => `${f.before} ${f.after}`).join(' ')}`),
      ),
    [diff, deltaFilter, overdueOnly, qDiff],
  );

  const visibleCauses = useMemo(
    () =>
      (diff?.causes ?? []).filter(
        (c) =>
          !overdueOnly &&
          (deltaFilter === 'all' || deltaFilter === 'causes') &&
          matchesDiffQuery(
            `${c.nodeName} ${c.deviationName} ${c.baselineCause ?? ''} ${c.currentCause ?? ''} ${c.baselineConsequence ?? ''} ${c.currentConsequence ?? ''}`,
          ),
      ),
    [diff, deltaFilter, overdueOnly, qDiff],
  );

  const visibleSafeguards = useMemo(
    () =>
      (diff?.safeguards ?? []).filter(
        (sg) =>
          !overdueOnly &&
          (deltaFilter === 'all' || deltaFilter === 'safeguards') &&
          matchesDiffQuery(`${sg.nodeName} ${sg.deviationName} ${sg.causeText} ${sg.text}`),
      ),
    [diff, deltaFilter, overdueOnly, qDiff],
  );

  const visibleRisks = useMemo(
    () =>
      (diff?.riskChanges ?? []).filter(
        (r) =>
          !overdueOnly &&
          (deltaFilter === 'all' || deltaFilter === 'risk') &&
          matchesDiffQuery(`${r.nodeName} ${r.deviationName} ${r.causeText} ${r.stageName} ${r.beforeRating} ${r.afterRating}`),
      ),
    [diff, deltaFilter, overdueOnly, qDiff],
  );

  const visibleRecs = useMemo(
    () =>
      (diff?.recommendations ?? []).filter(
        (r) =>
          (!overdueOnly || r.isOverdue) &&
          (deltaFilter === 'all' || deltaFilter === 'recommendations') &&
          matchesDiffQuery(`${r.text} ${r.owner} ${r.currentStatus} ${r.nodeNames.join(' ')}`),
      ),
    [diff, deltaFilter, overdueOnly, qDiff],
  );

  const totalVisibleDeltas =
    visibleNodes.length +
    visibleCauses.length +
    visibleSafeguards.length +
    visibleRisks.length +
    visibleRecs.length;

  return (
    <section className="rev-screen" aria-label="Revalidation and Management of Change">
      <header className="rev-header">
        <div className="rev-header-title">
          <h1>5-Year Revalidation &amp; MOC</h1>
          <p>Compare against prior PHA baselines, track MOCs, and attach supporting report appendices.</p>
        </div>

        <div className="rev-tabs" role="tablist" aria-label="Revalidation sections">
          <button
            type="button"
            role="tab"
            className="rev-tab"
            aria-selected={tab === 'diff'}
            onClick={() => setTab('diff')}
          >
            5-Year Diff &amp; Change Log
            {diff && diff.summary.recommendationsOverdue > 0 && (
              <span className="rev-tab-badge is-danger">{diff.summary.recommendationsOverdue} overdue</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            className="rev-tab"
            aria-selected={tab === 'moc'}
            onClick={() => setTab('moc')}
          >
            MOC Register
            <span className="rev-tab-badge">{revData.mocs.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="rev-tab"
            aria-selected={tab === 'attachments'}
            onClick={() => setTab('attachments')}
          >
            Report Appendices
            <span className="rev-tab-badge">{includedCount}</span>
          </button>
        </div>
      </header>

      {notice && <Message kind={notice.kind} text={notice.text} onClose={() => setNotice(null)} />}

      <div className="rev-body">
        {/* ======================== TAB 1: 5-YEAR DIFF & CHANGE LOG ======================== */}
        {tab === 'diff' && (
          <>
            <div className="rev-panel">
              <div className="rev-panel-head">
                <div>
                  <h2>Revalidation Baseline &amp; Metadata</h2>
                  <p>
                    {baseline
                      ? `Comparing baseline "${baseline.label}" (${baseline.records.length} records) against current study (${currentRecords.length} records).`
                      : 'Load a prior .hazw study or JSON snapshot to compute node, cause, safeguard, risk, and recommendation deltas.'}
                  </p>
                </div>
                <div className="rev-actions">
                  {onLoadBaseline && (
                    <Button kind="primary" disabled={loadingBaseline} onClick={handleLoadPriorHazw}>
                      {loadingBaseline ? 'Loading…' : 'Load Prior .hazw Study'}
                    </Button>
                  )}
                  <Button
                    kind={onLoadBaseline ? 'secondary' : 'primary'}
                    onClick={() => snapshotInputRef.current?.click()}
                  >
                    Upload JSON Snapshot
                  </Button>
                  {baseline && (
                    <Button kind="subtle" onClick={() => setBaseline(null)}>
                      Clear Baseline
                    </Button>
                  )}
                  <input
                    ref={snapshotInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="rev-hidden-input"
                    onChange={handleSnapshotUpload}
                  />
                </div>
              </div>

              <div className="rev-meta-grid">
                <div className="rev-field">
                  <label htmlFor="rev-baseline-label">Baseline Study Label</label>
                  <input
                    id="rev-baseline-label"
                    value={revData.meta.baselineLabel}
                    placeholder="e.g. 2021 Unit 400 HAZOP Rev 2"
                    onChange={(e) =>
                      onSaveRevalidation(updateRevalidationMeta(revData, { baselineLabel: e.target.value }))
                    }
                  />
                </div>
                <div className="rev-field">
                  <label htmlFor="rev-baseline-date">Baseline Date</label>
                  <input
                    id="rev-baseline-date"
                    type="date"
                    value={revData.meta.baselineDate}
                    onChange={(e) =>
                      onSaveRevalidation(updateRevalidationMeta(revData, { baselineDate: e.target.value }))
                    }
                  />
                </div>
                <div className="rev-field">
                  <label htmlFor="rev-date">Revalidation Date</label>
                  <input
                    id="rev-date"
                    type="date"
                    value={revData.meta.revalidationDate}
                    onChange={(e) =>
                      onSaveRevalidation(updateRevalidationMeta(revData, { revalidationDate: e.target.value }))
                    }
                  />
                </div>
                <div className="rev-field">
                  <label htmlFor="rev-next-due">Next 5-Year Due</label>
                  <input
                    id="rev-next-due"
                    type="date"
                    value={revData.meta.nextDueDate}
                    onChange={(e) =>
                      onSaveRevalidation(updateRevalidationMeta(revData, { nextDueDate: e.target.value }))
                    }
                  />
                </div>
                <div className="rev-field">
                  <label htmlFor="rev-facilitator">Facilitator / Lead</label>
                  <input
                    id="rev-facilitator"
                    value={revData.meta.facilitator}
                    placeholder="Lead PHA Facilitator"
                    onChange={(e) =>
                      onSaveRevalidation(updateRevalidationMeta(revData, { facilitator: e.target.value }))
                    }
                  />
                </div>
                <div className="rev-field">
                  <label htmlFor="rev-basis">Regulatory Basis</label>
                  <input
                    id="rev-basis"
                    value={revData.meta.regulatoryBasis}
                    placeholder="OSHA 29 CFR 1910.119(e)(6)"
                    onChange={(e) =>
                      onSaveRevalidation(updateRevalidationMeta(revData, { regulatoryBasis: e.target.value }))
                    }
                  />
                </div>
              </div>
            </div>

            {!diff ? (
              <div className="rev-empty">
                <h3>No baseline loaded yet</h3>
                <p>
                  Select a previous <code>.hazw</code> study file or upload a JSON study snapshot to automatically
                  generate an audit-ready 5-Year Revalidation Diff and Change Log.
                </p>
              </div>
            ) : (
              <>
                <div className="rev-kpi-grid">
                  <div className="rev-kpi">
                    <span className="rev-kpi-label">Nodes</span>
                    <span className="rev-kpi-value">
                      +{diff.summary.nodesAdded} / ~{diff.summary.nodesModified} / -{diff.summary.nodesRemoved}
                    </span>
                    <span className="rev-kpi-sub">{diff.summary.nodesUnchanged} unchanged</span>
                  </div>
                  <div className="rev-kpi">
                    <span className="rev-kpi-label">Causes &amp; Scenarios</span>
                    <span className="rev-kpi-value">
                      +{diff.summary.causesAdded} / ~{diff.summary.causesModified} / -{diff.summary.causesRemoved}
                    </span>
                    <span className="rev-kpi-sub">Added / Modified / Removed</span>
                  </div>
                  <div className="rev-kpi">
                    <span className="rev-kpi-label">Safeguards</span>
                    <span className="rev-kpi-value">
                      +{diff.summary.safeguardsAdded} / -{diff.summary.safeguardsRemoved}
                    </span>
                    <span className="rev-kpi-sub">Added / Removed</span>
                  </div>
                  <div className={`rev-kpi${diff.summary.riskIncreased > 0 ? ' is-warn' : ''}`}>
                    <span className="rev-kpi-label">Risk Rating Changes</span>
                    <span className="rev-kpi-value">{diff.summary.riskRatingsChanged}</span>
                    <span className="rev-kpi-sub">
                      {diff.summary.riskIncreased} increased · {diff.summary.riskDecreased} decreased
                    </span>
                  </div>
                  <div
                    className={`rev-kpi${
                      diff.summary.recommendationsOverdue > 0
                        ? ' is-danger'
                        : diff.summary.recommendationsClosed > 0
                          ? ' is-success'
                          : ''
                    }`}
                  >
                    <span className="rev-kpi-label">Recommendations</span>
                    <span className="rev-kpi-value">
                      {diff.summary.recommendationsOverdue} overdue
                    </span>
                    <span className="rev-kpi-sub">
                      +{diff.summary.recommendationsAdded} added · {diff.summary.recommendationsClosed} closed ·{' '}
                      {diff.summary.recommendationsStillOpen} open
                    </span>
                  </div>
                </div>

                <div className="rev-panel">
                  <div className="rev-panel-head">
                    <div>
                      <h2>Revalidation Deltas ({totalVisibleDeltas})</h2>
                      <p>Audit trail of every structural, safeguard, risk, and recommendation change.</p>
                    </div>
                    <div className="rev-actions">
                      <Button onClick={() => setShowMarkdown((v) => !v)}>
                        {showMarkdown ? 'Hide Markdown Preview' : 'Preview Change Log'}
                      </Button>
                      <Button
                        onClick={() => changeLog && handleCopyText(changeLog.markdown, 'Revalidation Change Log')}
                      >
                        Copy Change Log
                      </Button>
                      <Button
                        kind="primary"
                        onClick={() =>
                          changeLog &&
                          downloadTextFile(
                            `revalidation-change-log-${diff.asOfDate}.md`,
                            changeLog.markdown,
                          )
                        }
                      >
                        Export .md
                      </Button>
                    </div>
                  </div>

                  {showMarkdown && changeLog && (
                    <pre className="rev-markdown-pre" aria-label="Revalidation Change Log Markdown">
                      {changeLog.markdown}
                    </pre>
                  )}

                  <div className="rev-toolbar">
                    <div className="rev-filter-pills" role="group" aria-label="Filter deltas by category">
                      {(
                        [
                          ['all', 'All'],
                          ['nodes', `Nodes (${diff.nodes.filter((n) => n.status !== 'unchanged').length})`],
                          ['causes', `Causes (${diff.causes.length})`],
                          ['safeguards', `Safeguards (${diff.safeguards.length})`],
                          ['risk', `Risk (${diff.riskChanges.length})`],
                          ['recommendations', `Recommendations (${diff.recommendations.length})`],
                        ] as [DeltaFilter, string][]
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          className="rev-pill"
                          aria-pressed={deltaFilter === key}
                          onClick={() => setDeltaFilter(key)}
                        >
                          {label}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="rev-pill"
                        aria-pressed={overdueOnly}
                        onClick={() => setOverdueOnly((v) => !v)}
                      >
                        Overdue only
                      </button>
                    </div>
                    <input
                      type="search"
                      className="rev-search"
                      placeholder="Filter deltas…"
                      value={deltaSearch}
                      onChange={(e) => setDeltaSearch(e.target.value)}
                    />
                  </div>

                  {totalVisibleDeltas === 0 ? (
                    <div className="rev-empty">
                      <h3>No matching deltas</h3>
                      <p>Try clearing filters or search terms, or your current study matches the baseline cleanly.</p>
                    </div>
                  ) : (
                    <div className="rev-delta-list">
                      {visibleNodes.map((n, i) => (
                        <div key={`node-${n.currentId ?? n.baselineId ?? i}`} className="rev-delta-item">
                          <div className="rev-delta-top">
                            <span className={`rev-badge is-${n.status}`}>NODE {n.status.toUpperCase()}</span>
                            <span className="rev-delta-title">{n.displayName}</span>
                            {n.currentId && onJumpToNode && (
                              <Button kind="subtle" onClick={() => onJumpToNode(n.currentId!)}>
                                Open node
                              </Button>
                            )}
                          </div>
                          {n.fieldChanges.map((fc, fi) => (
                            <div key={fi} className="rev-diff-pair">
                              <strong>{fc.field}:</strong>
                              <span className="rev-diff-before">{fc.before || '(empty)'}</span>
                              <span>→</span>
                              <span className="rev-diff-after">{fc.after || '(empty)'}</span>
                            </div>
                          ))}
                          {(n.addedDeviations.length > 0 ||
                            n.removedDeviations.length > 0 ||
                            n.addedCauses > 0 ||
                            n.modifiedCauses > 0 ||
                            n.removedCauses > 0) && (
                            <div className="rev-delta-context">
                              {[
                                n.addedDeviations.length > 0 ? `+${n.addedDeviations.length} deviation(s)` : '',
                                n.removedDeviations.length > 0 ? `-${n.removedDeviations.length} deviation(s)` : '',
                                n.addedCauses > 0 ? `+${n.addedCauses} cause(s)` : '',
                                n.modifiedCauses > 0 ? `${n.modifiedCauses} modified cause(s)` : '',
                                n.removedCauses > 0 ? `-${n.removedCauses} cause(s)` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </div>
                      ))}

                      {visibleCauses.map((c, i) => (
                        <div key={`cause-${c.currentId ?? c.baselineId ?? i}`} className="rev-delta-item">
                          <div className="rev-delta-top">
                            <span className={`rev-badge is-${c.status}`}>CAUSE {c.status.toUpperCase()}</span>
                            <span className="rev-delta-context">
                              {c.nodeName} › {c.deviationName}
                            </span>
                          </div>
                          {c.status === 'modified' ? (
                            c.changes.map((ch, ci) => (
                              <div key={ci} className="rev-diff-pair">
                                <strong>{ch.field}:</strong>
                                <span className="rev-diff-before">{ch.before || '(empty)'}</span>
                                <span>→</span>
                                <span className="rev-diff-after">{ch.after || '(empty)'}</span>
                              </div>
                            ))
                          ) : (
                            <div className="rev-delta-detail">{c.currentCause || c.baselineCause}</div>
                          )}
                        </div>
                      ))}

                      {visibleSafeguards.map((sg, i) => (
                        <div key={`sg-${sg.itemId}-${i}`} className="rev-delta-item">
                          <div className="rev-delta-top">
                            <span className={`rev-badge is-${sg.status}`}>SAFEGUARD {sg.status.toUpperCase()}</span>
                            <span className="rev-delta-context">
                              {sg.nodeName} › {sg.deviationName} › {sg.causeText}
                            </span>
                          </div>
                          <div className="rev-delta-detail">{sg.text}</div>
                        </div>
                      ))}

                      {visibleRisks.map((r, i) => (
                        <div key={`risk-${r.causeId}-${r.stageId}-${i}`} className="rev-delta-item">
                          <div className="rev-delta-top">
                            <span className={`rev-badge is-${r.direction}`}>
                              RISK {r.direction.toUpperCase()}
                            </span>
                            <span className="rev-delta-title">{r.stageName}</span>
                            <span className="rev-delta-context">
                              {r.nodeName} › {r.deviationName} › {r.causeText}
                            </span>
                          </div>
                          <div className="rev-diff-pair">
                            <span className="rev-diff-before">{r.beforeRating}</span>
                            <span>→</span>
                            <span className="rev-diff-after">{r.afterRating}</span>
                          </div>
                        </div>
                      ))}

                      {visibleRecs.map((r, i) => (
                        <div key={`rec-${r.currentId ?? r.baselineId ?? i}`} className="rev-delta-item">
                          <div className="rev-delta-top">
                            <span className={`rev-badge is-${r.isOverdue ? 'overdue' : r.lifecycle}`}>
                              REC {r.lifecycle.toUpperCase()}
                              {r.isOverdue ? ` (${r.daysOverdue}d overdue)` : ''}
                            </span>
                            {r.owner && <span className="rev-delta-context">Owner: {r.owner}</span>}
                            {r.dueDate && <span className="rev-delta-context">Due: {r.dueDate}</span>}
                            {r.currentStatus && <span className="rev-delta-context">Status: {r.currentStatus}</span>}
                          </div>
                          <div className="rev-delta-detail">{r.text}</div>
                          {r.nodeNames.length > 0 && (
                            <div className="rev-delta-context">Nodes: {r.nodeNames.join(', ')}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {/* ======================== TAB 2: MOC REGISTER ======================== */}
        {tab === 'moc' && (
          <div className="rev-panel">
            <div className="rev-panel-head">
              <div>
                <h2>Management of Change (MOC) Register</h2>
                <p>
                  Import standard MOC exports (CSV, TSV, or .xlsx) or add records manually, and link each MOC to
                  affected HAZOP nodes.
                </p>
              </div>
              <div className="rev-actions">
                <Button onClick={() => mocFileInputRef.current?.click()}>Import CSV / TSV / XLSX</Button>
                <Button kind="primary" onClick={openNewMocDialog}>
                  + Add MOC
                </Button>
                <input
                  ref={mocFileInputRef}
                  type="file"
                  accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="rev-hidden-input"
                  onChange={handleMocFileImport}
                />
              </div>
            </div>

            <div className="rev-toolbar">
              <div className="rev-filter-pills">
                <button
                  type="button"
                  className="rev-pill"
                  aria-pressed={mocStatusFilter === 'all'}
                  onClick={() => setMocStatusFilter('all')}
                >
                  All ({revData.mocs.length})
                </button>
                {MOC_STATUS_OPTIONS.map((status) => {
                  const count = revData.mocs.filter((m) => m.status.toLowerCase() === status.toLowerCase()).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={status}
                      type="button"
                      className="rev-pill"
                      aria-pressed={mocStatusFilter === status}
                      onClick={() => setMocStatusFilter(status)}
                    >
                      {status} ({count})
                    </button>
                  );
                })}
              </div>
              <input
                type="search"
                className="rev-search"
                placeholder="Search MOC #, title, equipment, reviewer…"
                value={mocSearch}
                onChange={(e) => setMocSearch(e.target.value)}
              />
            </div>

            {filteredMocs.length === 0 ? (
              <div className="rev-empty">
                <h3>{revData.mocs.length === 0 ? 'No MOC records yet' : 'No MOCs match your filter'}</h3>
                <p>
                  Import a CSV, TSV, or Excel (.xlsx) MOC list with columns such as MOC Number, Title, Date, Affected
                  Nodes/Equipment, Status, Summary, and Reviewer.
                </p>
              </div>
            ) : (
              <div className="rev-table-wrap">
                <table className="rev-table">
                  <thead>
                    <tr>
                      <th>MOC #</th>
                      <th>Title &amp; Summary</th>
                      <th>Date</th>
                      <th>Status</th>
                      <th>Affected Equipment / Linked Nodes</th>
                      <th>Reviewer</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMocs.map((m) => (
                      <tr key={m.id}>
                        <td>
                          <strong>{m.mocNumber || '—'}</strong>
                        </td>
                        <td>
                          <div>{m.title}</div>
                          {m.summary && <div className="rev-delta-context">{m.summary}</div>}
                        </td>
                        <td>{m.date || '—'}</td>
                        <td>
                          <span
                            className={`rev-badge ${
                              /closed|implemented|approved/i.test(m.status)
                                ? 'is-closed'
                                : /cancel/i.test(m.status)
                                  ? 'is-removed'
                                  : 'is-open'
                            }`}
                          >
                            {m.status || 'Open'}
                          </span>
                        </td>
                        <td>
                          {m.affectedNodes && <div className="rev-delta-context">{m.affectedNodes}</div>}
                          {m.linkedNodeIds.length > 0 && (
                            <div className="rev-node-chips">
                              {m.linkedNodeIds.map((nid) => (
                                <button
                                  key={nid}
                                  type="button"
                                  className="rev-node-chip"
                                  onClick={() => onJumpToNode?.(nid)}
                                  title={onJumpToNode ? 'Jump to node in HAZOP worksheet' : undefined}
                                >
                                  {nodeNameById.get(nid) ?? nid}
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td>{m.reviewer || '—'}</td>
                        <td>
                          <div className="rev-row-actions">
                            <Button kind="subtle" onClick={() => openEditMocDialog(m)}>
                              Edit
                            </Button>
                            <Button
                              kind="danger"
                              onClick={() => {
                                onSaveRevalidation(removeMoc(revData, m.id));
                                setNotice({ kind: 'info', text: `Removed MOC ${m.mocNumber || m.title}.` });
                              }}
                            >
                              Delete
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ======================== TAB 3: EXTRA REPORT APPENDICES ======================== */}
        {tab === 'attachments' && (
          <div className="rev-panel">
            <div className="rev-panel-head">
              <div>
                <h2>Extra Report Files &amp; Appendices</h2>
                <p>
                  Attach Chemical Inventory Lists, P&amp;ID Lists, Incident Histories, Process Descriptions, or custom
                  CSV/TSV/Markdown appendices to include in generated PHA reports.
                </p>
              </div>
              <div className="rev-actions">
                <Button onClick={() => appendixFileInputRef.current?.click()}>Upload CSV / TSV / TXT / MD</Button>
                <Button kind="primary" onClick={() => openNewAppendixDialog('custom')}>
                  + Add Custom Appendix
                </Button>
                {includedCount > 0 && (
                  <Button
                    onClick={() => handleCopyText(formattedAppendices.markdown, 'Report Appendices Markdown')}
                  >
                    Copy Appendices (.md)
                  </Button>
                )}
                <input
                  ref={appendixFileInputRef}
                  type="file"
                  accept=".csv,.tsv,.txt,.md,.markdown,text/csv,text/tab-separated-values,text/plain,text/markdown"
                  className="rev-hidden-input"
                  onChange={handleAppendixFileUpload}
                />
              </div>
            </div>

            {attData.attachments.length === 0 ? (
              <div className="rev-empty">
                <h3>No extra report appendices attached</h3>
                <p>
                  Upload CSV/TSV/TXT/MD files or add a structured appendix such as a Chemical Inventory List, P&amp;ID
                  Register, Incident History, or Process Description.
                </p>
                <div className="rev-actions">
                  <Button onClick={() => openNewAppendixDialog('chemical-inventory')}>+ Chemical Inventory</Button>
                  <Button onClick={() => openNewAppendixDialog('pid-list')}>+ P&amp;ID List</Button>
                  <Button onClick={() => openNewAppendixDialog('incident-history')}>+ Incident History</Button>
                  <Button onClick={() => openNewAppendixDialog('process-description')}>+ Process Description</Button>
                </div>
              </div>
            ) : (
              <div className="rev-appendix-list">
                {attData.attachments.map((att, idx) => {
                  const isExpanded = expandedAppendixId === att.id;
                  const formattedSection = formattedAppendices.sections.find((s) => s.id === att.id);
                  return (
                    <div
                      key={att.id}
                      className={`rev-appendix-card${att.includeInReport ? '' : ' is-excluded'}`}
                    >
                      <div className="rev-appendix-head">
                        <div className="rev-appendix-title-group">
                          {formattedSection && <span className="rev-badge">{formattedSection.appendixLabel}</span>}
                          <h3>{att.title}</h3>
                          <span className="rev-badge">{ATTACHMENT_CATEGORY_LABELS[att.category]}</span>
                          <span className="rev-badge">{att.format.toUpperCase()}</span>
                          {att.filename && <span className="rev-delta-context">{att.filename}</span>}
                        </div>

                        <div className="rev-actions">
                          <label className="rev-checkbox-label">
                            <input
                              type="checkbox"
                              checked={att.includeInReport}
                              onChange={(e) =>
                                onSaveAttachments(toggleAttachmentInReport(attData, att.id, e.target.checked))
                              }
                            />
                            Include in report
                          </label>
                          <Button
                            kind="subtle"
                            disabled={idx === 0}
                            aria-label={`Move ${att.title} up`}
                            onClick={() => onSaveAttachments(reorderAttachment(attData, att.id, idx - 1))}
                          >
                            ↑
                          </Button>
                          <Button
                            kind="subtle"
                            disabled={idx === attData.attachments.length - 1}
                            aria-label={`Move ${att.title} down`}
                            onClick={() => onSaveAttachments(reorderAttachment(attData, att.id, idx + 1))}
                          >
                            ↓
                          </Button>
                          <Button
                            kind="subtle"
                            onClick={() => setExpandedAppendixId(isExpanded ? null : att.id)}
                          >
                            {isExpanded ? 'Hide Preview' : 'Preview'}
                          </Button>
                          <Button kind="subtle" onClick={() => openEditAppendixDialog(att)}>
                            Edit
                          </Button>
                          <Button
                            kind="danger"
                            onClick={() => {
                              onSaveAttachments(removeAttachment(attData, att.id));
                              setNotice({ kind: 'info', text: `Removed appendix "${att.title}".` });
                            }}
                          >
                            Delete
                          </Button>
                        </div>
                      </div>

                      {att.description && <p className="rev-delta-context">{att.description}</p>}

                      {isExpanded && (
                        <div>
                          {formattedSection?.table ? (
                            <div className="rev-table-wrap">
                              <table className="rev-table">
                                <thead>
                                  <tr>
                                    {formattedSection.table.headers.map((h, hi) => (
                                      <th key={hi}>{h}</th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {formattedSection.table.rows.slice(0, 50).map((row, ri) => (
                                    <tr key={ri}>
                                      {row.map((cellVal, ci) => (
                                        <td key={ci}>{cellVal}</td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : (
                            <pre className="rev-markdown-pre">{att.content || '(No content)'}</pre>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ======================== ADD / EDIT MOC DIALOG ======================== */}
      {mocDraft && (
        <Dialog
          title={mocDraft.id ? 'Edit MOC Record' : 'Add MOC Record'}
          primaryText={mocDraft.id ? 'Save Changes' : 'Add MOC'}
          secondaryText="Cancel"
          primaryDisabled={!mocDraft.title.trim()}
          onPrimary={saveMocDraft}
          onSecondary={() => setMocDraft(null)}
          onClose={() => setMocDraft(null)}
        >
          <div className="rev-dialog-form">
            <div className="rev-dialog-row">
              <div className="rev-field">
                <label htmlFor="moc-num">MOC Number</label>
                <input
                  id="moc-num"
                  data-autofocus
                  value={mocDraft.mocNumber}
                  placeholder="MOC-2025-042"
                  onChange={(e) => setMocDraft({ ...mocDraft, mocNumber: e.target.value })}
                />
              </div>
              <div className="rev-field">
                <label htmlFor="moc-date">Date</label>
                <input
                  id="moc-date"
                  type="date"
                  value={mocDraft.date}
                  onChange={(e) => setMocDraft({ ...mocDraft, date: e.target.value })}
                />
              </div>
            </div>
            <div className="rev-field">
              <label htmlFor="moc-title">Title</label>
              <input
                id="moc-title"
                value={mocDraft.title}
                placeholder="Install high-level interlock on Feed Surge Drum V-101"
                onChange={(e) => setMocDraft({ ...mocDraft, title: e.target.value })}
              />
            </div>
            <div className="rev-dialog-row">
              <div className="rev-field">
                <label htmlFor="moc-status">Status</label>
                <select
                  id="moc-status"
                  value={MOC_STATUS_OPTIONS.includes(mocDraft.status) ? mocDraft.status : 'Open'}
                  onChange={(e) => setMocDraft({ ...mocDraft, status: e.target.value })}
                >
                  {MOC_STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div className="rev-field">
                <label htmlFor="moc-reviewer">Reviewer</label>
                <input
                  id="moc-reviewer"
                  value={mocDraft.reviewer}
                  placeholder="Process Safety Engineer"
                  onChange={(e) => setMocDraft({ ...mocDraft, reviewer: e.target.value })}
                />
              </div>
            </div>
            <div className="rev-field">
              <label htmlFor="moc-affected">Affected Nodes / Equipment</label>
              <input
                id="moc-affected"
                value={mocDraft.affectedNodes}
                placeholder="Node 1, V-101, P-101A/B"
                onChange={(e) => setMocDraft({ ...mocDraft, affectedNodes: e.target.value })}
              />
            </div>
            {index.nodes.length > 0 && (
              <div className="rev-field">
                <label>Link to Study Nodes</label>
                <div className="rev-node-picker">
                  {index.nodes.map((n) => {
                    const checked = mocDraft.linkedNodeIds.includes(n.id);
                    return (
                      <label key={n.id} className="rev-checkbox-label">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...mocDraft.linkedNodeIds, n.id]
                              : mocDraft.linkedNodeIds.filter((id) => id !== n.id);
                            setMocDraft({ ...mocDraft, linkedNodeIds: next });
                          }}
                        />
                        {n.text.trim() || '(Untitled node)'}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="rev-field">
              <label htmlFor="moc-summary">Summary / PHA Impact</label>
              <textarea
                id="moc-summary"
                value={mocDraft.summary}
                placeholder="Describe technical change and hazard review outcome…"
                onChange={(e) => setMocDraft({ ...mocDraft, summary: e.target.value })}
              />
            </div>
          </div>
        </Dialog>
      )}

      {/* ======================== ADD / EDIT APPENDIX DIALOG ======================== */}
      {appendixDraft && (
        <Dialog
          title={appendixDraft.id ? 'Edit Report Appendix' : 'Add Report Appendix'}
          primaryText={appendixDraft.id ? 'Save Changes' : 'Add Appendix'}
          secondaryText="Cancel"
          primaryDisabled={!appendixDraft.title.trim()}
          onPrimary={saveAppendixDraft}
          onSecondary={() => setAppendixDraft(null)}
          onClose={() => setAppendixDraft(null)}
        >
          <div className="rev-dialog-form">
            <div className="rev-field">
              <label htmlFor="att-title">Appendix Title</label>
              <input
                id="att-title"
                data-autofocus
                value={appendixDraft.title}
                placeholder="e.g. Chemical Inventory List"
                onChange={(e) => setAppendixDraft({ ...appendixDraft, title: e.target.value })}
              />
            </div>
            <div className="rev-dialog-row">
              <div className="rev-field">
                <label htmlFor="att-cat">Category</label>
                <select
                  id="att-cat"
                  value={appendixDraft.category}
                  onChange={(e) =>
                    setAppendixDraft({ ...appendixDraft, category: e.target.value as AttachmentCategory })
                  }
                >
                  {ATTACHMENT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {ATTACHMENT_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="rev-field">
                <label htmlFor="att-fmt">Format</label>
                <select
                  id="att-fmt"
                  value={appendixDraft.format}
                  onChange={(e) =>
                    setAppendixDraft({ ...appendixDraft, format: e.target.value as AttachmentFormat })
                  }
                >
                  <option value="csv">CSV Table</option>
                  <option value="tsv">TSV Table</option>
                  <option value="markdown">Markdown</option>
                  <option value="text">Plain Text</option>
                  <option value="metadata">Document Metadata</option>
                </select>
              </div>
            </div>
            <div className="rev-field">
              <label htmlFor="att-desc">Description (optional)</label>
              <input
                id="att-desc"
                value={appendixDraft.description}
                placeholder="Brief context shown above this appendix in the PHA report"
                onChange={(e) => setAppendixDraft({ ...appendixDraft, description: e.target.value })}
              />
            </div>
            <div className="rev-field">
              <label htmlFor="att-content">Content</label>
              <textarea
                id="att-content"
                rows={7}
                value={appendixDraft.content}
                placeholder={
                  appendixDraft.format === 'csv'
                    ? 'Chemical,CAS #,Max Inventory (lb),Hazard Class\nAmmonia,7664-41-7,15000,Toxic'
                    : 'Enter appendix text or Markdown…'
                }
                onChange={(e) => setAppendixDraft({ ...appendixDraft, content: e.target.value })}
              />
            </div>
            <label className="rev-checkbox-label">
              <input
                type="checkbox"
                checked={appendixDraft.includeInReport}
                onChange={(e) => setAppendixDraft({ ...appendixDraft, includeInReport: e.target.checked })}
              />
              Include in generated PHA reports
            </label>
          </div>
        </Dialog>
      )}
    </section>
  );
}
