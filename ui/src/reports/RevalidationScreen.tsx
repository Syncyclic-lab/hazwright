import { useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { api, type Action } from '../study/api';
import { buildIndex, type Entries } from '../study/model';
import { baselineOf, baselineTitle, changesSince, loadBaselineAction, removeBaselineAction, type LoadedStudy } from './baseline';
import { consequenceLabel, isWorthListing, nodeCauseParts, reviewCounts, type ReviewKind, type RowDelta } from './revalidation-diff';
import { addMoc, attachmentsOf, formatRevalidationChangeLog, mergeImportedMocs, parseMocList, removeMoc, revalidationOf, saveChangeLog, serializeRevalidationData, updateMoc, updateRevalidationMeta, type AttachmentsData, type RevalidationData, type RevalidationMetadata } from './revalidation';
import { type StudyRecord } from '../study/model';
import { MOC_STATUS_OPTIONS, PRIOR_KIND_NAMES, editPriorAction, mocsOf, newMocItem, priorItemsOf, saveMocsAction, statusChoices, type MocItem } from '../study/prior';
import { revalidationFacilitator, setRevalidationFacilitatorAction, takeSharedOnRevalidation } from '../study/study-details';
import { BufferedInput } from '../shared/BufferedInput';
import { ReportAppendicesManager } from './ReportAppendicesManager';
import { Button, Dialog, Message } from '../shared/ui';
import './revalidation.scss';

export type RevalidationTab = 'diff' | 'moc' | 'attachments';
type DeltaFilter = 'all' | 'nodes' | 'causes' | 'safeguards' | 'risk' | 'recommendations';

export type RevalidationScreenProps = {
  entries: Entries; attachmentsData?: AttachmentsData;
  /** Builds a change from the study as it is when its turn comes to be saved. */
  onChange: (build: (latest: Entries) => Action | null) => void;
  onSaveAttachments: (data: AttachmentsData) => void;
  /** Keeps or removes the last study, as one step that Undo can take back. */
  onSend: (action: Action) => void;
  onLoadBaseline?: () => Promise<LoadedStudy | null>;
  onJumpToNode?: (nodeId: string) => void; initialTab?: RevalidationTab; studyTitle?: string;
  /** The open study has a password, which then covers the last study kept inside it. */
  encrypted?: boolean;
};

type MocDraft = Omit<MocItem, 'id' | 'status'> & { id?: string; status: string };

const META_FIELDS: [string, string, keyof RevalidationMetadata, 'text' | 'date', string?][] = [
  ['rev-baseline-label', 'Last Study', 'baselineLabel', 'text', 'e.g. 2021 Unit 400 HAZOP Rev 2'],
  ['rev-baseline-date', 'Last Study Date', 'baselineDate', 'date'],
  ['rev-date', 'Revalidation Date', 'revalidationDate', 'date'],
  ['rev-next-due', 'Next 5-Year Due', 'nextDueDate', 'date'],
  ['rev-facilitator', 'Facilitator / Lead', 'facilitator', 'text', 'Lead PHA Facilitator'],
  ['rev-basis', 'Regulatory Basis', 'regulatoryBasis', 'text', 'OSHA 29 CFR 1910.119(e)(6)'],
];

function addFiveYears(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return '';
  const year = Number(m[1]) + 5;
  const month = m[2]!;
  let day = m[3]!;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (month === '02' && day === '29' && !isLeap) day = '28';
  return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

function downloadMd(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseBaselineJson(raw: string, filename: string): LoadedStudy {
  const p: unknown = JSON.parse(raw), fb = filename.replace(/\.json$/i, '');
  if (Array.isArray(p)) return { label: fb, records: p as StudyRecord[] };
  if (p && typeof p === 'object' && Array.isArray((p as { records?: unknown }).records)) {
    const o = p as { label?: string; title?: string; records: StudyRecord[] };
    return { label: o.label?.trim() || o.title?.trim() || fb, records: o.records };
  }
  throw new Error('JSON snapshot must be an array of study records or an object with a `records` array.');
}

const Field = ({ id, label, children }: { id?: string; label: string; children: ReactNode }) => <div className="rev-field"><label htmlFor={id}>{label}</label>{children}</div>;
const InputField = ({ id, label, value, onChange, type, placeholder, autofocus, buffered, whole, rk }: { id: string; label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; autofocus?: boolean; buffered?: boolean; /** Saved on leaving the box only, never half typed. */ whole?: boolean; rk?: string }) => (
  <Field id={id} label={label}>
    {buffered
      ? <BufferedInput id={id} data-autofocus={autofocus || undefined} type={type} resetKey={rk} debounceMs={whole ? 0 : undefined} value={value} placeholder={placeholder} onCommit={onChange} />
      : <input id={id} data-autofocus={autofocus || undefined} type={type} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />}
  </Field>
);
const Ctx = ({ c }: { c: ReactNode }) => <span className="rev-delta-context">{c}</span>;
const Pill = ({ on, onClick, c }: { on: boolean; onClick: () => void; c: ReactNode }) => <button type="button" className="rev-pill" aria-pressed={on} onClick={onClick}>{c}</button>;
const Empty = ({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) => <div className="rev-empty"><h3>{title}</h3><p>{text}</p>{children}</div>;
const Panel = ({ title, desc, actions, children }: { title: string; desc: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <div className="rev-panel"><div className="rev-panel-head"><div><h2>{title}</h2><p>{desc}</p></div>{actions && <div className="rev-actions">{actions}</div>}</div>{children}</div>
);
const DiffPair = ({ label, before, after }: { label?: string; before: string; after: string }) => (
  <div className="rev-diff-pair">{label && <strong>{label}:</strong>}<span className="rev-diff-before">{before}</span><span>→</span><span className="rev-diff-after">{after}</span></div>
);
const DeltaItem = ({ badgeCls, badge, title, context, action, children }: { badgeCls: string; badge: string; title?: string; context?: ReactNode; action?: ReactNode; children?: ReactNode }) => (
  <div className="rev-delta-item"><div className="rev-delta-top"><span className={`rev-badge is-${badgeCls}`}>{badge}</span>{title && <span className="rev-delta-title">{title}</span>}{context}{action}</div>{children}</div>
);

const REVIEW_BADGE: Record<ReviewKind, string> = { valid: 'unchanged', changed: 'modified', gone: 'removed', new: 'added', other: 'unchanged' };
/** Rows to list: added, removed or reworded, and any the team marked as more than still valid. */
const isListed = (r: RowDelta) => isWorthListing(r) && (r.status !== 'modified' || r.changes.length > 0 || (r.review !== undefined && r.review.kind !== 'valid'));

export function RevalidationScreen({
  entries, attachmentsData: attProp,
  onChange, onSaveAttachments: saveAtt, onSend, onLoadBaseline, onJumpToNode, initialTab = 'diff', studyTitle, encrypted = false,
}: RevalidationScreenProps) {
  const rev = revalidationOf(entries), allMocs = mocsOf(entries), att = attProp ?? attachmentsOf(entries);
  const index = useMemo(() => buildIndex(entries), [entries]);
  const base = baselineOf(entries);
  const nodeName = useMemo(() => new Map(index.nodes.map((n) => [n.id, n.text.trim() || '(Untitled node)'])), [index.nodes]);

  const [tab, setTab] = useState<RevalidationTab>(initialTab);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [dFilter, setDFilter] = useState<DeltaFilter>('all');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [dQuery, setDQuery] = useState('');
  const [reviewPick, setReviewPick] = useState('all');
  const [showMd, setShowMd] = useState(false);
  const [mocQ, setMocQ] = useState('');
  const [mocSt, setMocSt] = useState('all');
  const [mocDraft, setMocDraft] = useState<MocDraft | null>(null);

  const snapRef = useRef<HTMLInputElement>(null), mocRef = useRef<HTMLInputElement>(null);
  const autoNextDueRef = useRef<string | null>(null);

  const diff = changesSince(entries);
  const last = base && baselineTitle(entries, base);
  const lead = revalidationFacilitator(entries);
  const log = useMemo(() => diff ? formatRevalidationChangeLog(diff, {
    studyTitle, baselineLabel: last?.label, baselineDate: last?.date,
    revalidationDate: rev.meta.revalidationDate, nextDueDate: rev.meta.nextDueDate,
    facilitator: lead.value, regulatoryBasis: rev.meta.regulatoryBasis, mocs: allMocs,
  }) : null, [diff, studyTitle, rev.meta, lead.value, allMocs, last?.label, last?.date]);
  const incCount = useMemo(() => att.attachments.filter((a) => a.includeInReport).length, [att.attachments]);

  /** Every MOC edit: made to the one list as it is when the edit is saved. */
  const changeMocs = (edit: (data: RevalidationData) => RevalidationData) => onChange((latest) => saveMocsAction(latest, edit({ ...revalidationOf(latest), mocs: mocsOf(latest) }).mocs));
  const saveMeta = (patch: Partial<RevalidationMetadata>) => onChange((latest) => ({ do: 'setSection', section: 'revalidation', json: serializeRevalidationData(updateRevalidationMeta(revalidationOf(latest), patch)) }));
  const priors = useMemo(() => priorItemsOf(entries), [entries]);

  const info = (text: string) => setNotice({ kind: 'info', text });
  const fail = (err: unknown, fb: string) => setNotice({ kind: 'error', text: err instanceof Error ? err.message : fb });
  const takeFile = (e: ChangeEvent<HTMLInputElement>, fn: (f: File) => Promise<void>) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fn(f); };

  const applyBase = (loaded: LoadedStudy) => {
    onSend(loadBaselineAction(entries, loaded, new Date().toISOString().slice(0, 10)));
    info(`Loaded "${loaded.label}". It is kept inside this study and goes wherever this file goes.`);
  };
  const removeBase = () => { onSend(removeBaselineAction(entries)); info('Removed the last study. Undo brings it back.'); };
  const exportMd = async (markdown: string) => {
    const name = studyTitle || 'study';
    if (!('__TAURI_INTERNALS__' in window)) { downloadMd(`${name} change log.md`, markdown); info(`Downloaded ${name} change log.md.`); return; }
    try { const said = await saveChangeLog(api, name, markdown); if (said) info(said); } catch (e) { fail(e, String(e)); }
  };
  const copyTxt = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); info(`Copied ${label} to clipboard.`); }
    catch { setNotice({ kind: 'error', text: `Could not copy ${label} to clipboard.` }); }
  };

  const mocs = useMemo(() => {
    const q = mocQ.trim().toLowerCase();
    return allMocs.filter((m) => (mocSt === 'all' || m.status.toLowerCase() === mocSt.toLowerCase()) && (!q || `${m.mocNumber} ${m.title} ${m.affectedNodes} ${m.summary} ${m.reviewer}`.toLowerCase().includes(q)));
  }, [allMocs, mocQ, mocSt]);

  const listedRows = useMemo(() => diff?.rows.filter(isListed).length ?? 0, [diff]);
  const reviewByNode = useMemo(() => diff?.review ? diff.nodes.filter((n) => n.currentId).map((n) => ({ id: n.currentId!, name: n.displayName, ...reviewCounts(diff.rows.filter((r) => r.nodeId === n.currentId), diff.review!.choices) })) : [], [diff]);

  const vis = useMemo(() => {
    const q = dQuery.trim().toLowerCase(), hit = (s: string) => !q || s.toLowerCase().includes(q), want = (k: DeltaFilter) => dFilter === 'all' || dFilter === k;
    return {
      nodes: !diff || overdueOnly || !want('nodes') ? [] : diff.nodes.filter((n) => n.status !== 'unchanged' && hit(`${n.displayName} ${n.fieldChanges.map((f) => `${f.before} ${f.after}`).join(' ')}`)),
      causes: !diff || overdueOnly || !want('causes') ? [] : diff.rows.filter((c) => (reviewPick === 'all' ? isListed(c) : c.review?.name === reviewPick) && hit(`${c.review?.name ?? ''} ${c.reviewNote ?? ''} ${c.nodeName} ${c.deviationName} ${c.baselineRef ?? ''} ${c.currentRef ?? ''} ${c.baselineCause ?? ''} ${c.currentCause ?? ''} ${c.baselineConsequence ?? ''} ${c.currentConsequence ?? ''}`)),
      sgs: !diff || overdueOnly || !want('safeguards') ? [] : diff.safeguards.filter((sg) => hit(`${sg.nodeName} ${sg.deviationName} ${sg.ref ?? ''} ${sg.causeText} ${sg.consequence ?? ''} ${sg.text}`)),
      risks: !diff || overdueOnly || !want('risk') ? [] : diff.riskChanges.filter((r) => hit(`${r.nodeName} ${r.deviationName} ${r.ref ?? ''} ${r.causeText} ${r.consequence ?? ''} ${r.stageName} ${r.beforeRating} ${r.afterRating}`)),
      recs: !diff || !want('recommendations') ? [] : diff.recommendations.filter((r) => (!overdueOnly || r.isOverdue) && hit(`${r.text} ${r.owner} ${r.currentStatus} ${r.nodeNames.join(' ')}`)),
    };
  }, [diff, dFilter, overdueOnly, dQuery, reviewPick]);
  const totalVis = vis.nodes.length + vis.causes.length + vis.sgs.length + vis.risks.length + vis.recs.length;

  const handleMetaChange = (key: keyof RevalidationMetadata, value: string) => {
    if (key === 'facilitator') return onChange((latest) => setRevalidationFacilitatorAction(latest, value));
    if (key === 'revalidationDate') {
      const suggested = addFiveYears(value);
      const prevSuggested = addFiveYears(rev.meta.revalidationDate);
      const canAutoFill =
        !rev.meta.nextDueDate ||
        rev.meta.nextDueDate === autoNextDueRef.current ||
        (prevSuggested !== '' && rev.meta.nextDueDate === prevSuggested);
      if (suggested && canAutoFill) {
        autoNextDueRef.current = suggested;
        saveMeta({ revalidationDate: value, nextDueDate: suggested });
        return;
      }
    } else if (key === 'nextDueDate') {
      autoNextDueRef.current = null;
    }
    saveMeta({ [key]: value });
  };

  return (
    <section className="rev-screen" aria-label="Revalidation and Management of Change">
      <header className="rev-header">
        <div className="rev-header-title"><h1>Revalidation</h1><p>Compare against prior PHA baselines and track Management of Change (MOC) reviews.</p></div>
        <div className="rev-tabs" role="tablist" aria-label="Revalidation sections">
          {([
            ['diff', '5-Year Diff & Change Log', diff && diff.summary.recommendationsOverdue > 0 ? <span className="rev-tab-badge is-danger">{diff.summary.recommendationsOverdue} overdue</span> : null],
            ['moc', 'MOCs & Prior Items', <span className="rev-tab-badge">{allMocs.length + priors.length}</span>],
            ['attachments', 'Report Appendices', <span className="rev-tab-badge">{incCount}</span>],
          ] as [RevalidationTab, string, ReactNode][]).map(([id, lbl, b]) => (
            <button key={id} type="button" role="tab" className="rev-tab" aria-selected={tab === id} onClick={() => setTab(id)}>{lbl}{b}</button>
          ))}
        </div>
      </header>

      {notice && <Message kind={notice.kind} text={notice.text} onClose={() => setNotice(null)} />}

      <div className="rev-body">
        {tab === 'diff' && (
          <>
            <Panel
              title="Last study"
              desc={base && last
                ? `Comparing with ${last.label}${last.date ? `, ${last.date}` : ''}: ${base.rowCount} ${base.rowCount === 1 ? 'row' : 'rows'} in ${base.nodeCount} ${base.nodeCount === 1 ? 'node' : 'nodes'}. It is kept inside this study, and the report includes what changed since then.`
                : 'Load the study being revalidated. It is kept inside this one, and the report then includes what changed since.'}
              actions={<>
                {onLoadBaseline && <Button kind={base ? 'secondary' : 'primary'} disabled={loading} onClick={async () => { setLoading(true); try { const l = await onLoadBaseline(); if (l) applyBase(l); } catch (e) { fail(e, String(e)); } finally { setLoading(false); } }}>{loading ? 'Loading…' : base ? 'Replace last study' : 'Load last study'}</Button>}
                <Button kind={onLoadBaseline ? 'secondary' : 'primary'} onClick={() => snapRef.current?.click()}>Upload JSON Snapshot</Button>
                {base && <Button kind="subtle" onClick={removeBase}>Remove last study</Button>}
                <input ref={snapRef} type="file" accept=".json,application/json" className="rev-hidden-input" onChange={(e) => takeFile(e, async (f) => { try { applyBase(parseBaselineJson(await f.text(), f.name)); } catch (err) { fail(err, 'Failed to parse JSON snapshot.'); } })} />
              </>}
            >
              {!encrypted && <p className="rev-delta-context">This study has no password, so the last study’s text kept inside it is not protected either.</p>}
              <div className="rev-meta-grid">
                {META_FIELDS.map(([id, lbl, key, type, ph]) => (
                  <InputField key={id} id={id} label={lbl} type={type === 'date' ? 'date' : undefined} buffered={type !== 'date'} whole={key === 'facilitator'} rk="rev-meta" value={key === 'facilitator' ? lead.value : rev.meta[key]} placeholder={ph} onChange={(v) => handleMetaChange(key, v)} />
                ))}
              </div>
              {lead.shared !== undefined && <Button kind="subtle" onClick={() => onChange((latest) => takeSharedOnRevalidation(latest))}>Use “{lead.shared}” from Prep as facilitator</Button>}
            </Panel>

            {!diff ? (
              <Empty title="No last study loaded yet" text={<>Load the previous <code>.hazw</code> study, or a JSON snapshot of it, to see what changed since and to put the changes in the report.</>} />
            ) : (
              <>
                <div className="rev-kpi-grid">
                  {[
                    ['Nodes', `+${diff.summary.nodesAdded} / ~${diff.summary.nodesModified} / -${diff.summary.nodesRemoved}`, `${diff.summary.nodesUnchanged} unchanged`, ''],
                    ['Causes & Consequences', `+${diff.summary.rowsAdded} / ~${diff.summary.rowsModified} / -${diff.summary.rowsRemoved}`, `${diff.summary.rowsUnchanged} unchanged`, ''],
                    ['Safeguards', `+${diff.summary.safeguardsAdded} / ~${diff.summary.safeguardsModified} / -${diff.summary.safeguardsRemoved}`, `${diff.summary.safeguardsUnchanged} unchanged`, ''],
                    ['Risk Rating Changes', String(diff.summary.riskRatingsChanged), `${diff.summary.riskIncreased} increased · ${diff.summary.riskDecreased} decreased`, diff.summary.riskIncreased > 0 ? ' is-warn' : ''],
                    ['Recommendations', `${diff.summary.recommendationsOverdue} overdue`, `+${diff.summary.recommendationsAdded} added · ${diff.summary.recommendationsClosed} closed · ${diff.summary.recommendationsStillOpen} open`, diff.summary.recommendationsOverdue > 0 ? ' is-danger' : diff.summary.recommendationsClosed > 0 ? ' is-success' : ''],
                  ].map(([lbl, val, sub, cls]) => (
                    <div key={lbl} className={`rev-kpi${cls}`}><span className="rev-kpi-label">{lbl}</span><span className="rev-kpi-value">{val}</span><span className="rev-kpi-sub">{sub}</span></div>
                  ))}
                </div>

                {diff.review && (
                  <Panel title={`${diff.review.column} column`} desc="What the team marked on each row of the worksheet.">
                    <div className="rev-table-wrap"><table className="rev-table">
                      <thead><tr><th>Node</th>{diff.review.choices.map((c) => <th key={c.name}>{c.name}</th>)}<th>Not marked</th></tr></thead>
                      <tbody>
                        {reviewByNode.map((n) => <tr key={n.id}><td>{n.name}</td>{n.counts.map((c, i) => <td key={i}>{c}</td>)}<td>{n.blank}</td></tr>)}
                        <tr><td><strong>All nodes</strong></td>{diff.review.choices.map((c, i) => <td key={c.name}><strong>{reviewByNode.reduce((t, n) => t + n.counts[i]!, 0)}</strong></td>)}<td><strong>{reviewByNode.reduce((t, n) => t + n.blank, 0)}</strong></td></tr>
                      </tbody>
                    </table></div>
                  </Panel>
                )}

                <Panel
                  title={`Revalidation Deltas (${totalVis})`}
                  desc="Audit trail of every structural, safeguard, risk, and recommendation change."
                  actions={<>
                    <Button onClick={() => setShowMd((v) => !v)}>{showMd ? 'Hide Markdown Preview' : 'Preview Change Log'}</Button>
                    <Button onClick={() => log && copyTxt(log.markdown, 'Revalidation Change Log')}>Copy Change Log</Button>
                    <Button kind="primary" onClick={() => log && void exportMd(log.markdown)}>Export .md</Button>
                  </>}
                >
                  {showMd && log && <pre className="rev-markdown-pre" aria-label="Revalidation Change Log Markdown">{log.markdown}</pre>}
                  <div className="rev-toolbar">
                    <div className="rev-filter-pills" role="group" aria-label="Filter deltas by category">
                      {([['all', 'All'], ['nodes', `Nodes (${diff.nodes.filter((n) => n.status !== 'unchanged').length})`], ['causes', `Rows (${listedRows})`], ['safeguards', `Safeguards (${diff.safeguards.length})`], ['risk', `Risk (${diff.riskChanges.length})`], ['recommendations', `Recommendations (${diff.recommendations.length})`]] as [DeltaFilter, string][]).map(([k, lbl]) => (
                        <Pill key={k} on={dFilter === k} onClick={() => setDFilter(k)} c={lbl} />
                      ))}
                      <Pill on={overdueOnly} onClick={() => setOverdueOnly((v) => !v)} c="Overdue only" />
                    </div>
                    {diff.review && (
                      <select aria-label={`Show rows marked in ${diff.review.column}`} value={reviewPick} onChange={(e) => { setReviewPick(e.target.value); if (e.target.value !== 'all') setDFilter('causes'); }}>
                        <option value="all">{diff.review.column}: any</option>
                        {diff.review.choices.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                      </select>
                    )}
                    <input type="search" className="rev-search" placeholder="Filter deltas…" value={dQuery} onChange={(e) => setDQuery(e.target.value)} />
                  </div>

                  {totalVis === 0 ? (
                    <Empty title="No matching deltas" text="Try clearing filters or search terms, or your current study matches the baseline cleanly." />
                  ) : (
                    <div className="rev-delta-list">
                      {vis.nodes.map((n, i) => {
                        const sum = [n.addedDeviations.length && `+${n.addedDeviations.length} deviation(s)`, n.removedDeviations.length && `-${n.removedDeviations.length} deviation(s)`, ...nodeCauseParts(n)].filter(Boolean).join(' · ');
                        return (
                          <DeltaItem key={`node-${n.currentId ?? n.baselineId ?? i}`} badgeCls={n.status} badge={`NODE ${n.status.toUpperCase()}`} title={n.displayName} action={n.currentId && onJumpToNode ? <Button kind="subtle" onClick={() => onJumpToNode(n.currentId!)}>Open node</Button> : null}>
                            {n.fieldChanges.map((fc, fi) => <DiffPair key={fi} label={fc.field} before={fc.before || '(empty)'} after={fc.after || '(empty)'} />)}
                            {sum && <div className="rev-delta-context">{sum}</div>}
                          </DeltaItem>
                        );
                      })}
                      {vis.causes.map((c, i) => (
                        <DeltaItem key={`cause-${c.currentId ?? c.baselineId ?? i}`} badgeCls={c.status} badge={`ROW ${c.status.toUpperCase()}`} context={<>{c.review && <span className={`rev-badge is-${REVIEW_BADGE[c.review.kind]}`}>{c.review.name}</span>}<Ctx c={`${c.nodeName} › ${c.deviationName}${(c.currentRef ?? c.baselineRef) ? ` › ${c.currentRef ?? c.baselineRef}` : ''}`} /></>}>
                          <div className="rev-delta-detail">{c.status === 'removed' ? consequenceLabel(c.baselineRef, c.baselineCause, c.baselineConsequence) : consequenceLabel(c.currentRef, c.currentCause, c.currentConsequence)}</div>
                          {c.changes.map((ch, ci) => <DiffPair key={ci} label={ch.field} before={ch.before || '(empty)'} after={ch.after || '(empty)'} />)}
                          {c.reviewNote && <div className="rev-delta-context">Note: {c.reviewNote}</div>}
                        </DeltaItem>
                      ))}
                      {vis.sgs.map((sg, i) => (
                        <DeltaItem key={`sg-${sg.itemId}-${i}`} badgeCls={sg.status} badge={`SAFEGUARD ${sg.status.toUpperCase()}`} context={<Ctx c={`${sg.nodeName} › ${sg.deviationName} › ${consequenceLabel(sg.ref, sg.causeText, sg.consequence)}`} />}>
                          {sg.before !== undefined ? <DiffPair before={sg.before} after={sg.text} /> : <div className="rev-delta-detail">{sg.text}</div>}
                        </DeltaItem>
                      ))}
                      {vis.risks.map((r, i) => (
                        <DeltaItem key={`risk-${r.causeId}-${r.stageId}-${i}`} badgeCls={r.direction} badge={`RISK ${r.direction.toUpperCase()}`} title={r.stageName} context={<Ctx c={`${r.nodeName} › ${r.deviationName} › ${consequenceLabel(r.ref, r.causeText, r.consequence)}`} />}>
                          <DiffPair before={r.beforeRating} after={r.afterRating} />
                        </DeltaItem>
                      ))}
                      {vis.recs.map((r, i) => (
                        <DeltaItem key={`rec-${r.currentId ?? r.baselineId ?? i}`} badgeCls={r.isOverdue ? 'overdue' : r.lifecycle} badge={`REC ${r.wasClosed ? 'ALREADY CLOSED' : r.lifecycle.toUpperCase()}${r.isOverdue ? ` (${r.daysOverdue}d overdue)` : ''}`} context={<>{r.owner && <Ctx c={`Owner: ${r.owner}`} />}{r.dueDate && <Ctx c={`Due: ${r.dueDate}`} />}{r.currentStatus && <Ctx c={`Status: ${r.currentStatus}`} />}</>}>
                          <div className="rev-delta-detail">{r.text}</div>
                          {r.nodeNames.length > 0 && <div className="rev-delta-context">Nodes: {r.nodeNames.join(', ')}</div>}
                        </DeltaItem>
                      ))}
                    </div>
                  )}
                </Panel>
              </>
            )}
          </>
        )}

        {tab === 'moc' && (
          <Panel
            title="Management of Change (MOC) Register"
            desc="Import standard MOC exports (CSV, TSV, or .xlsx) or add records manually, and link each MOC to affected HAZOP nodes. Prep shows this same list."
            actions={<>
              <Button onClick={() => mocRef.current?.click()}>Import CSV / TSV / XLSX</Button>
              <Button kind="primary" onClick={() => setMocDraft({ mocNumber: '', title: '', date: new Date().toISOString().slice(0, 10), affectedNodes: '', status: 'Open', summary: '', reviewer: '', linkedNodeIds: [] })}>+ Add MOC</Button>
              <input ref={mocRef} type="file" accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="rev-hidden-input" onChange={(e) => takeFile(e, async (f) => {
                try {
                  const res = parseMocList(await f.arrayBuffer(), f.name);
                  if (!res.items.length) { setNotice({ kind: 'error', text: res.warnings[0] || `No MOC records found in "${f.name}".` }); return; }
                  const m = mergeImportedMocs({ ...rev, mocs: allMocs }, res.items); changeMocs((data) => mergeImportedMocs(data, res.items).data);
                  info(`Imported ${f.name}: ${m.added} added, ${m.updated} updated.${res.warnings.length ? ` (${res.warnings.join('; ')})` : ''}`);
                } catch (err) { fail(err, `Failed to import ${f.name}.`); }
              })} />
            </>}
          >
            <div className="rev-toolbar">
              <div className="rev-filter-pills">
                <Pill on={mocSt === 'all'} onClick={() => setMocSt('all')} c={`All (${allMocs.length})`} />
                {MOC_STATUS_OPTIONS.map((st) => {
                  const cnt = allMocs.filter((m) => m.status.toLowerCase() === st.toLowerCase()).length;
                  return cnt > 0 ? <Pill key={st} on={mocSt === st} onClick={() => setMocSt(st)} c={`${st} (${cnt})`} /> : null;
                })}
              </div>
              <input type="search" className="rev-search" placeholder="Search MOC #, title, equipment, reviewer…" value={mocQ} onChange={(e) => setMocQ(e.target.value)} />
            </div>
            {mocs.length === 0 ? (
              <Empty title={allMocs.length === 0 ? 'No MOC records yet' : 'No MOCs match your filter'} text="Import a CSV, TSV, or Excel (.xlsx) MOC list with columns such as MOC Number, Title, Date, Affected Nodes/Equipment, Status, Summary, and Reviewer." />
            ) : (
              <div className="rev-table-wrap"><table className="rev-table">
                <thead><tr><th>MOC #</th><th>Title &amp; Summary</th><th>Date</th><th>Status</th><th>Affected Equipment / Linked Nodes</th><th>Reviewer</th><th>Actions</th></tr></thead>
                <tbody>
                  {mocs.map((m) => (
                    <tr key={m.id}>
                      <td><strong>{m.mocNumber || '—'}</strong></td>
                      <td><div>{m.title}</div>{m.summary && <div className="rev-delta-context">{m.summary}</div>}</td>
                      <td>{m.date || '—'}</td>
                      <td><span className={`rev-badge ${/closed|implemented|approved/i.test(m.status) ? 'is-closed' : /cancel/i.test(m.status) ? 'is-removed' : 'is-open'}`}>{m.status || 'Open'}</span></td>
                      <td>
                        {m.affectedNodes && <div className="rev-delta-context">{m.affectedNodes}</div>}
                        {m.linkedNodeIds.length > 0 && <div className="rev-node-chips">{m.linkedNodeIds.map((nid) => <button key={nid} type="button" className="rev-node-chip" onClick={() => onJumpToNode?.(nid)} title={onJumpToNode ? 'Jump to node in HAZOP worksheet' : undefined}>{nodeName.get(nid) ?? nid}</button>)}</div>}
                      </td>
                      <td>{m.reviewer || '—'}</td>
                      <td><div className="rev-row-actions"><Button kind="subtle" onClick={() => setMocDraft({ ...m, linkedNodeIds: [...m.linkedNodeIds] })}>Edit</Button><Button kind="danger" onClick={() => { changeMocs((data) => removeMoc(data, m.id)); info(`Removed MOC ${m.mocNumber || m.title}.`); }}>Delete</Button></div></td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Panel>
        )}

        {tab === 'moc' && (
          <Panel title="Prior recommendations and incidents" desc="The same list as in Prep, where items are added, edited and filled from the last study.">
            {priors.length === 0 ? (
              <Empty title="None yet" text="Open Prep to add them or fill them from the last study." />
            ) : (
              <div className="rev-table-wrap"><table className="rev-table">
                <thead><tr><th>Kind</th><th>No.</th><th>Item</th><th>Node</th><th>In the last study</th><th>Status</th></tr></thead>
                <tbody>
                  {priors.map((p) => (
                    <tr key={p.id}>
                      <td>{PRIOR_KIND_NAMES[p.kind]}</td>
                      <td><strong>{p.refCode || '—'}</strong></td>
                      <td>{p.summary}</td>
                      <td>{(p.linkedNodeId && nodeName.get(p.linkedNodeId)) || '—'}</td>
                      <td>{p.lastStatus || '—'}</td>
                      <td><select aria-label={`Status for ${p.summary}`} value={p.status} onChange={(e) => { const status = e.target.value; onChange((latest) => editPriorAction(latest, p, { status })); }}>{statusChoices(p).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Panel>
        )}

        {tab === 'attachments' && (
          <div className="rev-panel">
            <ReportAppendicesManager
              data={att}
              onSave={saveAtt}
              variant="full"
              onNotice={setNotice}
              headerNote={
                <>
                  <strong>Tip:</strong> Report Appendices can now be managed directly inside{' '}
                  <strong>Report Builder</strong> (for both first-time PHAs and 5-year revalidations). Any changes made
                  here stay synced automatically.
                </>
              }
            />
          </div>
        )}
      </div>

      {mocDraft && (
        <Dialog title={mocDraft.id ? 'Edit MOC Record' : 'Add MOC Record'} primaryText={mocDraft.id ? 'Save Changes' : 'Add MOC'} secondaryText="Cancel" primaryDisabled={!mocDraft.title.trim()} onPrimary={() => { if (!mocDraft.title.trim()) return; const { id, ...r } = mocDraft; const made = newMocItem(r); changeMocs((data) => (id ? updateMoc(data, id, r) : addMoc(data, made))); info(`${id ? 'Updated' : 'Added'} MOC ${mocDraft.mocNumber || mocDraft.title}.`); setMocDraft(null); }} onSecondary={() => setMocDraft(null)} onClose={() => setMocDraft(null)}>
          <div className="rev-dialog-form">
            <div className="rev-dialog-row">
              <InputField id="moc-num" label="MOC Number" autofocus value={mocDraft.mocNumber} placeholder="MOC-2025-042" onChange={(v) => setMocDraft({ ...mocDraft, mocNumber: v })} />
              <InputField id="moc-date" label="Date" type="date" value={mocDraft.date} onChange={(v) => setMocDraft({ ...mocDraft, date: v })} />
            </div>
            <InputField id="moc-title" label="Title" value={mocDraft.title} placeholder="Install high-level interlock on Feed Surge Drum V-101" onChange={(v) => setMocDraft({ ...mocDraft, title: v })} />
            <div className="rev-dialog-row">
              <Field id="moc-status" label="Status"><select id="moc-status" value={mocDraft.status} onChange={(e) => setMocDraft({ ...mocDraft, status: e.target.value })}>{statusChoices({ kind: 'moc', status: mocDraft.status }).map(([st]) => <option key={st} value={st}>{st}</option>)}</select></Field>
              <InputField id="moc-reviewer" label="Reviewer" value={mocDraft.reviewer} placeholder="Process Safety Engineer" onChange={(v) => setMocDraft({ ...mocDraft, reviewer: v })} />
            </div>
            <InputField id="moc-affected" label="Affected Nodes / Equipment" value={mocDraft.affectedNodes} placeholder="Node 1, V-101, P-101A/B" onChange={(v) => setMocDraft({ ...mocDraft, affectedNodes: v })} />
            {index.nodes.length > 0 && <Field label="Link to Study Nodes"><div className="rev-node-picker">{index.nodes.map((n) => <label key={n.id} className="rev-checkbox-label"><input type="checkbox" checked={mocDraft.linkedNodeIds.includes(n.id)} onChange={(e) => setMocDraft({ ...mocDraft, linkedNodeIds: e.target.checked ? [...mocDraft.linkedNodeIds, n.id] : mocDraft.linkedNodeIds.filter((id) => id !== n.id) })} />{n.text.trim() || '(Untitled node)'}</label>)}</div></Field>}
            <Field id="moc-summary" label="Summary / PHA Impact"><textarea id="moc-summary" value={mocDraft.summary} placeholder="Describe technical change and hazard review outcome…" onChange={(e) => setMocDraft({ ...mocDraft, summary: e.target.value })} /></Field>
          </div>
        </Dialog>
      )}
    </section>
  );
}
