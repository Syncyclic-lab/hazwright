// The change log as Markdown, the MOC register with its import, and extra report attachments.
// The comparison itself is in revalidation-diff.ts, and the last study it reads in baseline.ts.
import { strFromU8 } from 'fflate';
import { moved, newId } from '../study/columns';
import type { Entries } from '../study/model';
import { colLetter, excelSerialToIso, parseCsvGrid, readXlsxRows } from '../study/ooxml';
import { consequenceLabel, isWorthListing, nodeCauseParts, normalizeText, parseIsoDate, reviewCounts, type RevalidationDiff, type RowDelta, type RevalidationDiffSummary } from './revalidation-diff';

export const REVALIDATION_ID = 'setup:revalidation';
export const REVALIDATION_NAME = 'revalidation' as const;
export const ATTACHMENTS_ID = 'setup:attachments';
export const ATTACHMENTS_NAME = 'attachments' as const;

export type ReportTable = { headers: string[]; rows: string[][] };
export type ChangeLogSection = { id: string; title: string; intro?: string; bullets?: string[]; table?: ReportTable };
export type RevalidationChangeLogMeta = { studyTitle?: string; baselineLabel?: string; baselineDate?: string; revalidationDate?: string; nextDueDate?: string; facilitator?: string; regulatoryBasis?: string; mocs?: MocItem[] };
export type RevalidationChangeLog = { title: string; generatedAt: string; summary: RevalidationDiffSummary; sections: ChangeLogSection[]; markdown: string };

const escMd = (v: string) => v.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || '—';
const mdTable = (t: ReportTable) => [`| ${t.headers.map(escMd).join(' | ')} |`, `| ${t.headers.map(() => '---').join(' | ')} |`, ...t.rows.map((r) => `| ${r.map(escMd).join(' | ')} |`)].join('\n');

export function formatRevalidationChangeLog(diff: RevalidationDiff, meta: RevalidationChangeLogMeta = {}): RevalidationChangeLog {
  const title = meta.studyTitle ? `PHA 5-Year Revalidation Change Log — ${meta.studyTitle}` : 'PHA 5-Year Revalidation Change Log';
  const generatedAt = meta.revalidationDate || diff.asOfDate;
  const bullets = [
    meta.baselineLabel ? `Baseline Study: ${meta.baselineLabel}${meta.baselineDate ? ` (${meta.baselineDate})` : ''}` : meta.baselineDate ? `Baseline Date: ${meta.baselineDate}` : '',
    `Revalidation Date: ${generatedAt}`,
    meta.nextDueDate ? `Next Revalidation Due: ${meta.nextDueDate}` : '',
    meta.facilitator ? `Facilitator / Lead: ${meta.facilitator}` : '',
    `Regulatory Basis: ${meta.regulatoryBasis || 'OSHA 29 CFR 1910.119(e)(6) / EPA RMP 5-Year Revalidation'}`,
  ].filter(Boolean);

  const s = diff.summary, cn = diff.nodes.filter((n) => n.status !== 'unchanged');
  const sec = (id: string, t: string, intro: string, headers: string[], rows: string[][]): ChangeLogSection => ({ id, title: t, intro, ...(rows.length ? { table: { headers, rows } } : {}) });
  const reviewed = (r: RowDelta) => [r.review?.name ?? '', r.reviewNote ?? ''].filter(Boolean).join(': ');
  const byNode = diff.review ? diff.nodes.filter((n) => n.currentId).map((n) => ({ name: n.displayName, ...reviewCounts(diff.rows.filter((r) => r.nodeId === n.currentId), diff.review!.choices) })) : [];
  const listed = diff.rows.filter((r) => r.changes.length > 0 || (r.status !== 'modified' && isWorthListing(r)) || (r.review !== undefined && r.review.kind !== 'valid'));
  const sections: ChangeLogSection[] = [
    {
      id: 'summary', title: 'Executive Summary', bullets,
      table: {
        headers: ['Category', 'Added', 'Modified', 'Removed / Closed', 'Open / Overdue'],
        rows: [
          ['Nodes', String(s.nodesAdded), String(s.nodesModified), String(s.nodesRemoved), `${s.nodesUnchanged} unchanged`],
          ['Causes / Consequences', String(s.causesAdded), String(s.causesModified), String(s.causesRemoved), '—'],
          ['Safeguards', String(s.safeguardsAdded), String(s.safeguardsModified), String(s.safeguardsRemoved), '—'],
          ['Risk Ratings', `${s.riskIncreased} increased`, `${s.riskRatingsChanged} total changed`, `${s.riskDecreased} decreased`, '—'],
          ['Recommendations', String(s.recommendationsAdded), String(s.recommendationsModified), `${s.recommendationsClosed} closed`, `${s.recommendationsStillOpen} still open (${s.recommendationsOverdue} overdue)`],
        ],
      },
    },
    sec('nodes', 'Node Changes', cn.length ? `${cn.length} node(s) changed since the baseline study.` : 'No nodes were added, removed, or modified relative to the baseline study.', ['Status', 'Node', 'Details'],
      cn.map((n) => [n.status.toUpperCase(), n.displayName, [...n.fieldChanges.map((f) => `${f.field}: "${f.before || '—'}" -> "${f.after || '—'}"`), n.addedDeviations.length && `+${n.addedDeviations.length} deviation(s)`, n.removedDeviations.length && `-${n.removedDeviations.length} deviation(s)`, ...nodeCauseParts(n)].filter(Boolean).join('; ') || 'Structure updated'])),
    sec('causes', 'Cause & Consequence Changes', listed.length ? `${listed.length} consequence(s) changed or marked by the team.` : 'No causes or consequences were added, removed, or modified.', ['Status', 'Node', 'Deviation', 'Cause / Change', ...(diff.review ? [diff.review.column] : [])],
      listed.map((c) => [c.status.toUpperCase(), c.nodeName, c.deviationName, c.changes.length ? `${consequenceLabel(c.currentRef, c.currentCause, c.currentConsequence)}; ${c.changes.map((ch) => `${ch.field}: "${ch.before}" -> "${ch.after}"`).join('; ')}` : c.status === 'removed' ? consequenceLabel(c.baselineRef, c.baselineCause, c.baselineConsequence) : consequenceLabel(c.currentRef, c.currentCause, c.currentConsequence), ...(diff.review ? [reviewed(c)] : [])])),
    sec('safeguards', 'Safeguard Changes', diff.safeguards.length ? `${s.safeguardsAdded} safeguard(s) added, ${s.safeguardsRemoved} removed, ${s.safeguardsModified} reworded.` : 'No safeguards were added or removed.', ['Change', 'Node', 'Deviation', 'Cause', 'Safeguard'],
      diff.safeguards.map((sg) => [sg.status.toUpperCase(), sg.nodeName, sg.deviationName, consequenceLabel(sg.ref, sg.causeText, sg.consequence), sg.before !== undefined ? `"${sg.before}" -> "${sg.text}"` : sg.text])),
    sec('risk', 'Risk Rating Changes', diff.riskChanges.length ? `${diff.riskChanges.length} risk rating change(s) (${s.riskIncreased} increased, ${s.riskDecreased} decreased).` : 'No scenario risk ratings changed.', ['Node', 'Deviation', 'Cause', 'Stage', 'Baseline', 'Current', 'Direction'],
      diff.riskChanges.map((r) => [r.nodeName, r.deviationName, consequenceLabel(r.ref, r.causeText, r.consequence), r.stageName, r.beforeRating, r.afterRating, r.direction.toUpperCase()])),
    sec('recommendations', 'Recommendation Lifecycle Status', diff.recommendations.length ? `${s.recommendationsAdded} newly added, ${s.recommendationsClosed} closed, ${s.recommendationsStillOpen} still open (${s.recommendationsOverdue} overdue as of ${diff.asOfDate}).` : 'No recommendations present in either baseline or current study.', ['Lifecycle', 'Recommendation', 'Owner', 'Due Date', 'Status', 'Nodes'],
      diff.recommendations.map((r) => [r.lifecycle === 'overdue' ? `OVERDUE (${r.daysOverdue}d)` : r.lifecycle === 'added' && r.isOverdue ? `ADDED (OVERDUE ${r.daysOverdue}d)` : r.wasClosed ? 'ALREADY CLOSED' : r.lifecycle.toUpperCase(), r.text, r.owner || '—', r.dueDate || '—', r.currentStatus || '—', r.nodeNames.join(', ') || '—'])),
  ];
  if (diff.review) sections.splice(1, 0, sec('review', 'Review Status', `What the team recorded in the ${diff.review.column} column.`, ['Node', ...diff.review.choices.map((c) => c.name), 'Not marked'], byNode.map((n) => [n.name, ...n.counts.map(String), String(n.blank)])));
  if (meta.mocs?.length) sections.push(sec('mocs', 'Management of Change (MOC) Register Reviewed', `${meta.mocs.length} MOC record(s) reviewed during this revalidation cycle.`, ['MOC #', 'Title', 'Date', 'Status', 'Affected Nodes / Equipment', 'Reviewer'], meta.mocs.map((m) => [m.mocNumber || '—', m.title, m.date || '—', m.status || '—', m.affectedNodes || '—', m.reviewer || '—'])));
  sections.forEach((section, i) => (section.title = `${i + 1}. ${section.title}`));

  const md: string[] = [`# ${title}`, ''];
  for (const sc of sections) {
    md.push(`## ${sc.title}`, '');
    if (sc.intro) md.push(sc.intro, '');
    if (sc.bullets?.length) { for (const b of sc.bullets) md.push(`- ${b}`); md.push(''); }
    if (sc.table) md.push(mdTable(sc.table), '');
  }
  return { title, generatedAt, summary: diff.summary, sections, markdown: `${md.join('\n').trim()}\n` };
}

type Files = { pickExportFile: (suggested: string, label: string, extension: string) => Promise<string | null>; saveBytes: (path: string, bytes: Uint8Array) => Promise<void> };
/** Asks where to save the change log and saves it. Says where it went, or null if nothing was chosen. */
export async function saveChangeLog(files: Files, studyTitle: string, markdown: string): Promise<string | null> {
  const name = studyTitle.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim() || 'study';
  const path = await files.pickExportFile(`${name} change log.md`, 'Markdown', 'md');
  if (!path) return null;
  await files.saveBytes(path, new TextEncoder().encode(markdown));
  return `Saved the change log to ${path}.`;
}

export type MocStatus = 'Open' | 'In Review' | 'Approved' | 'Implemented' | 'Closed' | 'Cancelled' | string;
export const MOC_STATUS_OPTIONS: string[] = ['Open', 'In Review', 'Approved', 'Implemented', 'Closed', 'Cancelled'];
export type MocItem = { id: string; mocNumber: string; title: string; date: string; affectedNodes: string; status: MocStatus; summary: string; reviewer: string; linkedNodeIds: string[] };
export type RevalidationMetadata = { baselineLabel: string; baselineDate: string; revalidationDate: string; nextDueDate: string; facilitator: string; methodology: string; regulatoryBasis: string; notes: string };
export type RevalidationData = { meta: RevalidationMetadata; mocs: MocItem[] };
export type MocColumnField = 'mocNumber' | 'title' | 'date' | 'affectedNodes' | 'status' | 'summary' | 'reviewer';
export type MocImportResult = { items: MocItem[]; detectedColumns: Partial<Record<MocColumnField, string>>; warnings: string[]; totalRows: number; skippedRows: number };

export const createDefaultRevalidationData = (): RevalidationData => ({
  meta: { baselineLabel: '', baselineDate: '', revalidationDate: '', nextDueDate: '', facilitator: '', methodology: 'HAZOP Revalidation', regulatoryBasis: 'OSHA 29 CFR 1910.119(e)(6)', notes: '' },
  mocs: [],
});
export const DEFAULT_REVALIDATION_DATA: RevalidationData = createDefaultRevalidationData();
const trimStr = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function newMocItem(f: Partial<MocItem> & Pick<MocItem, 'title'>): MocItem {
  return {
    id: trimStr(f.id) || newId(), mocNumber: trimStr(f.mocNumber), title: trimStr(f.title), date: trimStr(f.date),
    affectedNodes: trimStr(f.affectedNodes), status: trimStr(f.status) || 'Open', summary: trimStr(f.summary), reviewer: trimStr(f.reviewer),
    linkedNodeIds: Array.isArray(f.linkedNodeIds) ? [...new Set(f.linkedNodeIds.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())))] : [],
  };
}
const normMoc = (raw: Partial<MocItem> | null | undefined): MocItem => newMocItem({ ...(raw ?? {}), title: typeof raw?.title === 'string' ? raw.title : '' });

export function normalizeRevalidationData(raw: Partial<RevalidationData> | null | undefined): RevalidationData {
  const def = createDefaultRevalidationData();
  if (!raw || typeof raw !== 'object') return def;
  const m = (raw.meta && typeof raw.meta === 'object' ? raw.meta : {}) as Record<string, unknown>;
  const meta = { ...def.meta };
  for (const k of Object.keys(meta) as (keyof RevalidationMetadata)[]) if (typeof m[k] === 'string') meta[k] = m[k];
  return { meta, mocs: Array.isArray(raw.mocs) ? raw.mocs.map(normMoc) : [] };
}

export const parseRevalidationData = (json: string): RevalidationData => (json.trim() ? normalizeRevalidationData(JSON.parse(json) as Partial<RevalidationData>) : createDefaultRevalidationData());
export const serializeRevalidationData = (data: RevalidationData): string => JSON.stringify(normalizeRevalidationData(data));

const revalidationCache = new WeakMap<object, { raw: string; data: RevalidationData }>();
export function revalidationOf(entries: Entries): RevalidationData {
  const entry = entries.get(REVALIDATION_ID);
  if (!entry) return DEFAULT_REVALIDATION_DATA;
  const hit = revalidationCache.get(entry);
  if (hit && hit.raw === entry.detail) return hit.data;
  let data: RevalidationData;
  try { data = parseRevalidationData(entry.detail); } catch { data = createDefaultRevalidationData(); }
  revalidationCache.set(entry, { raw: entry.detail, data });
  return data;
}

export const updateRevalidationMeta = (data: RevalidationData, patch: Partial<RevalidationMetadata>): RevalidationData => ({ ...data, meta: { ...data.meta, ...patch } });
export const addMoc = (data: RevalidationData, item: MocItem): RevalidationData => ({ ...data, mocs: [...data.mocs, normMoc(item)] });
export const updateMoc = (data: RevalidationData, id: string, patch: Partial<Omit<MocItem, 'id'>>): RevalidationData => ({ ...data, mocs: data.mocs.map((m) => (m.id === id ? normMoc({ ...m, ...patch, id: m.id }) : m)) });
export const removeMoc = (data: RevalidationData, id: string): RevalidationData => ({ ...data, mocs: data.mocs.filter((m) => m.id !== id) });
export const setMocNodeLink = (data: RevalidationData, mocId: string, nodeId: string, linked: boolean): RevalidationData => ({
  ...data, mocs: data.mocs.map((m) => { if (m.id !== mocId) return m; const s = new Set(m.linkedNodeIds); if (linked) s.add(nodeId); else s.delete(nodeId); return { ...m, linkedNodeIds: [...s] }; }),
});

export function mergeImportedMocs(data: RevalidationData, imported: MocItem[]): { data: RevalidationData; added: number; updated: number } {
  const next = [...data.mocs], byNum = new Map<string, number>();
  next.forEach((m, i) => { const k = normalizeText(m.mocNumber); if (k) byNum.set(k, i); });
  let added = 0, updated = 0;
  for (const item of imported) {
    const k = normalizeText(item.mocNumber), idx = k ? byNum.get(k) : undefined;
    if (idx !== undefined) { const ex = next[idx]!; next[idx] = normMoc({ ...ex, ...item, id: ex.id, linkedNodeIds: [...new Set([...ex.linkedNodeIds, ...item.linkedNodeIds])] }); updated++; }
    else { if (k) byNum.set(k, next.length); next.push(normMoc(item)); added++; }
  }
  return { data: { ...data, mocs: next }, added, updated };
}

export const parseDelimitedText = (raw: string, delimiter?: ',' | '\t' | ';'): string[][] => parseCsvGrid(raw, { delimiter, allowSemicolon: true, trimCells: true, skipEmptyRows: true }).rows;
export const parseXlsxSheet = (bytes: Uint8Array): string[][] => readXlsxRows(bytes).map((r) => r.cells.map((c) => c.trim())).filter((r) => r.some(Boolean));

const MOC_PATTERNS: [MocColumnField, RegExp[]][] = [
  ['mocNumber', [/^(?:moc|change|mcr|ecn|ecr)\s*(?:#|no\.?|num(?:ber)?|id)$/i, /^(?:moc|ref(?:erence)?|id|number|no\.?)$/i]],
  ['title', [/^(?:(?:moc|change)\s*)?(?:title|name|subject|short\s*description|description)$/i]],
  ['date', [/^(?:moc\s*)?date$/i, /^(?:effective|implementation|implemented|closed|approval|approved|created|initiated)\s*date$/i, /^date\s*(?:implemented|closed|approved|opened)$/i]],
  ['affectedNodes', [/^(?:affected\s*)?(?:nodes?|equipment|units?|systems?|areas?|tag\s*#?s?|p&ids?|drawings?)(?:\s*\/\s*(?:nodes?|equipment|units?|systems?))?$/i]],
  ['status', [/^(?:moc\s*)?(?:status|state|stage|phase)$/i]],
  ['summary', [/^(?:(?:change\s*)?(?:summary|scope|details)|notes|comments|reason|justification|(?:pha|hazard|safety)\s*(?:impact|summary|notes|review))$/i]],
  ['reviewer', [/^(?:reviewer|reviewed\s*by|approver|approved\s*by|owner|engineer|lead|sponsor|originator|initiator|assigned\s*to)$/i]],
];

export function parseMocList(bytesOrText: Uint8Array | ArrayBuffer | string, filename: string): MocImportResult {
  const low = filename.trim().toLowerCase(), delim = low.endsWith('.tsv') ? '\t' : low.endsWith('.csv') ? ',' : undefined;
  let grid: string[][];
  if (typeof bytesOrText === 'string') grid = parseDelimitedText(bytesOrText, delim);
  else {
    const b = bytesOrText instanceof Uint8Array ? bytesOrText : new Uint8Array(bytesOrText);
    grid = low.endsWith('.xlsx') || (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) ? parseXlsxSheet(b) : parseDelimitedText(strFromU8(b), delim);
  }
  if (!grid.length) return { items: [], detectedColumns: {}, warnings: ['File is empty.'], totalRows: 0, skippedRows: 0 };

  const headers = grid[0]!, idxMap: Partial<Record<MocColumnField, number>> = {}, detectedColumns: Partial<Record<MocColumnField, string>> = {}, used = new Set<number>();
  for (const [f, pats] of MOC_PATTERNS) for (const p of pats) { const i = headers.findIndex((h, idx) => !used.has(idx) && p.test(h.trim())); if (i >= 0) { idxMap[f] = i; detectedColumns[f] = headers[i]!.trim(); used.add(i); break; } }
  const warnings: string[] = [];
  if (idxMap.mocNumber === undefined && idxMap.title === undefined) {
    warnings.push('Could not auto-detect MOC Number or Title columns from header row; falling back to first two columns.');
    idxMap.mocNumber = 0; if (headers.length > 1) idxMap.title = 1;
  }
  const col = (r: string[], f: MocColumnField) => (idxMap[f] !== undefined ? (r[idxMap[f]!] ?? '').trim() : '');
  const normDt = (raw: string) => { const t = raw.trim(); if (!t) return ''; if (/^\d{5}(?:\.\d+)?$/.test(t)) { const iso = excelSerialToIso(Number(t)); if (iso) return iso; } return parseIsoDate(t) ?? t; };
  const items: MocItem[] = [];
  let skippedRows = 0;
  for (let i = 1; i < grid.length; i++) {
    const r = grid[i]!, mocNumber = col(r, 'mocNumber'), title = col(r, 'title');
    if (!mocNumber && !title) { skippedRows++; continue; }
    items.push(newMocItem({ mocNumber, title: title || mocNumber, date: normDt(col(r, 'date')), affectedNodes: col(r, 'affectedNodes'), status: col(r, 'status') || 'Open', summary: col(r, 'summary'), reviewer: col(r, 'reviewer'), linkedNodeIds: [] }));
  }
  return { items, detectedColumns, warnings, totalRows: grid.length - 1, skippedRows };
}

export type AttachmentCategory = 'chemical-inventory' | 'pid-list' | 'incident-history' | 'process-description' | 'moc-summary' | 'custom';
export const ATTACHMENT_CATEGORIES: AttachmentCategory[] = ['chemical-inventory', 'pid-list', 'incident-history', 'process-description', 'moc-summary', 'custom'];
export const ATTACHMENT_CATEGORY_LABELS: Record<AttachmentCategory, string> = { 'chemical-inventory': 'Chemical Inventory List', 'pid-list': 'P&ID / Drawing List', 'incident-history': 'Incident History', 'process-description': 'Process Description', 'moc-summary': 'MOC Summary', custom: 'Custom Appendix' };
export type AttachmentFormat = 'csv' | 'tsv' | 'markdown' | 'text' | 'table' | 'metadata';
const ATT_FMTS = new Set<string>(['csv', 'tsv', 'markdown', 'text', 'table', 'metadata']);

export type ReportAttachment = { id: string; title: string; category: AttachmentCategory; format: AttachmentFormat; filename: string; content: string; description: string; includeInReport: boolean; addedAt: string; sizeBytes?: number; mimeType?: string; headers?: string[]; rows?: string[][] };
export type AttachmentsData = { attachments: ReportAttachment[] };
export const createDefaultAttachmentsData = (): AttachmentsData => ({ attachments: [] });
export const DEFAULT_ATTACHMENTS_DATA: AttachmentsData = createDefaultAttachmentsData();

export function newReportAttachment(f: Pick<ReportAttachment, 'title'> & Partial<Omit<ReportAttachment, 'title'>>): ReportAttachment {
  return {
    id: trimStr(f.id) || newId(), title: trimStr(f.title) || 'Untitled Appendix',
    category: typeof f.category === 'string' && (ATTACHMENT_CATEGORIES as string[]).includes(f.category) ? f.category : 'custom',
    format: typeof f.format === 'string' && ATT_FMTS.has(f.format) ? (f.format as AttachmentFormat) : 'text',
    filename: trimStr(f.filename), content: typeof f.content === 'string' ? f.content : '', description: trimStr(f.description),
    includeInReport: typeof f.includeInReport === 'boolean' ? f.includeInReport : true, addedAt: trimStr(f.addedAt) || new Date().toISOString().slice(0, 10),
    ...(typeof f.sizeBytes === 'number' ? { sizeBytes: f.sizeBytes } : {}),
    ...(typeof f.mimeType === 'string' && f.mimeType ? { mimeType: f.mimeType } : {}),
    ...(Array.isArray(f.headers) ? { headers: f.headers.map(String) } : {}),
    ...(Array.isArray(f.rows) ? { rows: f.rows.map((r) => r.map(String)) } : {}),
  };
}
const normAtt = (raw: Partial<ReportAttachment> | null | undefined): ReportAttachment => newReportAttachment({ ...(raw ?? {}), title: typeof raw?.title === 'string' ? raw.title : 'Untitled Appendix' });
export const normalizeAttachmentsData = (raw: Partial<AttachmentsData> | null | undefined): AttachmentsData => (raw && typeof raw === 'object' && Array.isArray(raw.attachments) ? { attachments: raw.attachments.map(normAtt) } : createDefaultAttachmentsData());
export const parseAttachmentsData = (json: string): AttachmentsData => (json.trim() ? normalizeAttachmentsData(JSON.parse(json) as Partial<AttachmentsData>) : createDefaultAttachmentsData());
export const serializeAttachmentsData = (data: AttachmentsData): string => JSON.stringify(normalizeAttachmentsData(data));

const attachmentsCache = new WeakMap<object, { raw: string; data: AttachmentsData }>();
export function attachmentsOf(entries: Entries): AttachmentsData {
  const entry = entries.get(ATTACHMENTS_ID);
  if (!entry) return DEFAULT_ATTACHMENTS_DATA;
  const hit = attachmentsCache.get(entry);
  if (hit && hit.raw === entry.detail) return hit.data;
  let data: AttachmentsData;
  try { data = parseAttachmentsData(entry.detail); } catch { data = createDefaultAttachmentsData(); }
  attachmentsCache.set(entry, { raw: entry.detail, data });
  return data;
}

export const addAttachment = (data: AttachmentsData, item: ReportAttachment): AttachmentsData => ({ attachments: [...data.attachments, normAtt(item)] });
export const updateAttachment = (data: AttachmentsData, id: string, patch: Partial<Omit<ReportAttachment, 'id'>>): AttachmentsData => ({ attachments: data.attachments.map((a) => (a.id === id ? normAtt({ ...a, ...patch, id: a.id }) : a)) });
export const removeAttachment = (data: AttachmentsData, id: string): AttachmentsData => ({ attachments: data.attachments.filter((a) => a.id !== id) });
export const toggleAttachmentInReport = (data: AttachmentsData, id: string, includeInReport: boolean): AttachmentsData => updateAttachment(data, id, { includeInReport });
export function reorderAttachment(data: AttachmentsData, id: string, toIndex: number): AttachmentsData {
  const from = data.attachments.findIndex((a) => a.id === id);
  if (from < 0) return data;
  const to = Math.max(0, Math.min(data.attachments.length - 1, toIndex));
  return from === to ? data : { attachments: moved(data.attachments, from, to - from) };
}

export function parseAttachmentFile(content: string, filename: string, o: { category?: AttachmentCategory; title?: string; sizeBytes?: number; mimeType?: string } = {}): ReportAttachment {
  const low = filename.toLowerCase();
  const format: AttachmentFormat = low.endsWith('.csv') ? 'csv' : low.endsWith('.tsv') ? 'tsv' : low.endsWith('.md') || low.endsWith('.markdown') ? 'markdown' : low.endsWith('.txt') ? 'text' : 'metadata';
  const category: AttachmentCategory = o.category ?? (/chem|sds|msds|inventory|material/.test(low) ? 'chemical-inventory' : /p&?id|drawing|dwg/.test(low) ? 'pid-list' : /incident|near[\s_-]?miss|event/.test(low) ? 'incident-history' : /process|description|basis|narrative/.test(low) ? 'process-description' : /moc|change/.test(low) ? 'moc-summary' : 'custom');
  const title = o.title?.trim() || filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Uploaded Appendix';
  const grid = format === 'csv' || format === 'tsv' ? parseDelimitedText(content, format === 'tsv' ? '\t' : ',') : [];
  return newReportAttachment({ title, category, format, filename, content, includeInReport: true, sizeBytes: o.sizeBytes ?? content.length, mimeType: o.mimeType, ...(grid.length ? { headers: grid[0]!, rows: grid.slice(1) } : {}) });
}

export type ReportAppendixSection = { id: string; appendixLabel: string; title: string; category: AttachmentCategory; categoryLabel: string; format: AttachmentFormat; filename: string; description: string; table?: ReportTable; paragraphs?: string[]; rawMarkdown?: string };
export type FormattedReportAppendices = { sections: ReportAppendixSection[]; markdown: string };

const formattedCache = new WeakMap<object, FormattedReportAppendices>();
export function formatAttachmentsForReport(data: AttachmentsData): FormattedReportAppendices {
  const hit = formattedCache.get(data);
  if (hit) return hit;
  const sections: ReportAppendixSection[] = [], md: string[] = [];
  data.attachments.filter((a) => a.includeInReport).forEach((att, idx) => {
    const appendixLabel = `Appendix ${colLetter(idx)}`, categoryLabel = ATTACHMENT_CATEGORY_LABELS[att.category] ?? 'Custom Appendix';
    let table: ReportTable | undefined, paragraphs: string[] | undefined, rawMarkdown: string | undefined;
    if (att.format === 'csv' || att.format === 'tsv') {
      const grid = parseDelimitedText(att.content, att.format === 'tsv' ? '\t' : ',');
      if (grid.length) { const headers = grid[0]!, n = headers.length; table = { headers, rows: grid.slice(1).map((r) => (r.length >= n ? r.slice(0, n) : [...r, ...Array<string>(n - r.length).fill('')])) }; }
      else if (att.headers?.length) table = { headers: att.headers, rows: att.rows ?? [] };
    } else if (att.format === 'table' && att.headers?.length) table = { headers: att.headers, rows: att.rows ?? [] };
    else if (att.format === 'markdown') rawMarkdown = att.content.trim();
    else if (att.format === 'text') paragraphs = att.content.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
    else if (att.format === 'metadata') paragraphs = [[att.filename && `File: ${att.filename}`, att.sizeBytes && `Size: ${att.sizeBytes} bytes`, att.description].filter(Boolean).join(' — ') || 'Attached reference document.'];
    sections.push({ id: att.id, appendixLabel, title: att.title, category: att.category, categoryLabel, format: att.format, filename: att.filename, description: att.description, ...(table ? { table } : {}), ...(paragraphs ? { paragraphs } : {}), ...(rawMarkdown ? { rawMarkdown } : {}) });
    md.push(`## ${appendixLabel}: ${att.title}`, '');
    if (att.description) md.push(att.description, '');
    if (table) md.push(mdTable(table), ''); else if (rawMarkdown) md.push(rawMarkdown, ''); else if (paragraphs?.length) for (const p of paragraphs) md.push(p, '');
  });
  const res: FormattedReportAppendices = { sections, markdown: md.join('\n').trim() + (md.length ? '\n' : '') };
  formattedCache.set(data, res);
  return res;
}
