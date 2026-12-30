// Round-Trip Excel Action Tracking Sync using shared ooxml engine.
import type { Action } from './api';
import type { Entries, Entry } from './model';
import { buildXlsx, maybeExcelDate, normHex, readXlsxRows, XML_DECL, type XlsxCell } from './ooxml';
import { read } from './report-content';
import { ratingOf, textOn, type RiskLevel } from './risk';
import { walkScenarios } from './study-walk';

export type TrackingField = 'owner' | 'status' | 'dueDate' | 'closureDate' | 'closureNotes';
export const TRACKING_KEYS: Record<TrackingField, string> = { owner: 'owner', status: 'status', dueDate: 'dueDate', closureDate: 'closureDate', closureNotes: 'closureNotes' };
export const TRACKING_LABELS: Record<TrackingField, string> = { owner: 'Owner', status: 'Status', dueDate: 'Due Date', closureDate: 'Closure Date', closureNotes: 'Closure Notes' };
const TRACKING_FIELDS: TrackingField[] = ['owner', 'status', 'dueDate', 'closureDate', 'closureNotes'];

const FIELD_ALIASES: Record<TrackingField, string[]> = {
  owner: ['owner', 'rec.owner', 'col.owner', 'responsible', 'assignee', 'action_owner'],
  status: ['status', 'rec.status', 'col.status', 'action_status'],
  dueDate: ['dueDate', 'due_date', 'due', 'rec.dueDate', 'col.dueDate', 'targetDate', 'target_date'],
  closureDate: ['closureDate', 'closure_date', 'closedDate', 'closed_date', 'rec.closureDate', 'col.closureDate'],
  closureNotes: ['closureNotes', 'closure_notes', 'closeoutNotes', 'closeout_notes', 'rec.closureNotes', 'col.closureNotes'],
};

export type ActionTrackerRow = {
  rowNumber: number; hazwrightId: string; ref: string; node: string; deviation: string; cause: string;
  recommendation: string; priority: string; owner: string; status: string; dueDate: string; closureDate: string; closureNotes: string;
  presentFields?: TrackingField[];
};
export type ActionSyncOptions = { allowRefFallback?: boolean };
export type ActionFieldDelta = { field: TrackingField; label: string; key: string; before: string; after: string };
export type ActionRowDiff = { itemId: string; ref: string; recommendationText: string; matchedBy: 'id' | 'ref'; rowNumber: number; changes: ActionFieldDelta[] };
export type ActionSyncResult = { totalRows: number; matchedCount: number; unchangedCount: number; diffs: ActionRowDiff[]; unmatchedRows: ActionTrackerRow[]; ignoredLockedEdits: number };

export function readTrackingField(values: Record<string, string>, field: TrackingField): string {
  for (const k of FIELD_ALIASES[field]) if (values[k] !== undefined) return values[k]!;
  return '';
}

const readPriority = (v: Record<string, string>, fb?: RiskLevel) =>
  v.priority?.trim() || v['rec.priority']?.trim() || v['col.priority']?.trim() || fb?.name || '';

function stylesXml(accentHex: string): string {
  const acc = normHex(accentHex, '0f6cbd'), ink = textOn(`#${acc}`).slice(1).toUpperCase(), up = acc.toUpperCase();
  const bdr = (c: string) => `<border><left style="thin"><color rgb="FF${c}"/></left><right style="thin"><color rgb="FF${c}"/></right><top style="thin"><color rgb="FF${c}"/></top><bottom style="thin"><color rgb="FF${c}"/></bottom><diagonal/></border>`;
  return `${XML_DECL}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="5"><font><sz val="10"/><color rgb="FF18212D"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="10"/><color rgb="FF${ink}"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="10"/><color rgb="FF18212D"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="13"/><color rgb="FF${up}"/><name val="Calibri"/><family val="2"/></font><font><sz val="10"/><color rgb="FF4A5567"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF4F6F9"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF334155"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF${up}"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>${bdr('D0D7E2')}${bdr('93C5FD')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="4" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

export const ACTION_TRACKER_HEADERS = ['Hazwright ID', 'Ref', 'Node', 'Deviation', 'Cause', 'Recommendation', 'Priority', 'Owner', 'Status', 'Due Date', 'Closure Date', 'Closure Notes'] as const;

type RecRecord = { item: Entry; ref: string; nodes: string[]; deviations: string[]; causes: string[]; priority: string };

function collectRecs(entries: Entries, study: ReturnType<typeof read>): RecRecord[] {
  const { index, matrix, items } = study, stageId = matrix.stages[0]?.id ?? '';
  const rankIdx = new Map(matrix.risks.map((r, i) => [r.id, i]));
  const meta = new Map<string, { node: string; dev: string; cause: string }>();
  for (const slot of walkScenarios(entries, index)) {
    const nl = `${slot.nodeNumber}. ${slot.node.text}`.trim();
    const causeText = slot.causeText.trim();
    const conseq = slot.consequence.trim();
    const cause = causeText && conseq ? `${causeText} → ${conseq}` : causeText || conseq;
    meta.set(slot.scenario.id, { node: nl, dev: slot.deviation.text, cause });
  }
  const seen = new Set<string>(), out: RecRecord[] = [];
  for (const { ref, item, causes } of items.values()) {
    if (!ref.startsWith('R')) continue;
    seen.add(item.id);
    const ns = new Set<string>(), ds = new Set<string>(), cs = new Set<string>();
    let best: RiskLevel | undefined, bestIdx = -1;
    for (const id of causes) {
      const m = meta.get(id);
      if (m) { if (m.node) ns.add(m.node); if (m.dev) ds.add(m.dev); if (m.cause) cs.add(m.cause); }
      if (stageId) {
        const ce = entries.get(id), rk = ce ? ratingOf(matrix, ce, stageId).worst?.risk : undefined;
        if (rk && (rankIdx.get(rk.id) ?? -1) > bestIdx) { bestIdx = rankIdx.get(rk.id)!; best = rk; }
      }
    }
    out.push({ item, ref, nodes: [...ns], deviations: [...ds], causes: [...cs], priority: readPriority(item.values, best) });
  }
  const unlinked = [...entries.values()].filter((e) => e.kind === 'recommendation' && !seen.has(e.id)).sort((a, b) => a.position - b.position);
  let extra = out.length;
  for (const item of unlinked) out.push({ item, ref: `R${++extra}`, nodes: [], deviations: [], causes: [], priority: readPriority(item.values) });
  return out;
}

export function exportActionTrackerXlsx(entries: Entries, studyTitle: string, today = ''): Uint8Array {
  const study = read(entries, studyTitle, today), recs = collectRecs(entries, study), title = study.words.title || studyTitle || 'HAZOP Study';
  const trackerRows: XlsxCell[][] = [
    ACTION_TRACKER_HEADERS.map((h, i) => ({ v: h, s: i >= 7 ? 4 : 3 })),
    ...recs.map((r) => [
      { v: r.item.id, s: 1 }, { v: r.ref, s: 1 }, { v: r.nodes.join('; '), s: 1 }, { v: r.deviations.join('; '), s: 1 },
      { v: r.causes.join('; '), s: 1 }, { v: r.item.text, s: 1 }, { v: r.priority, s: 1 },
      ...TRACKING_FIELDS.map((f) => ({ v: readTrackingField(r.item.values, f), s: 2 })),
    ]),
  ];
  const rules: [string, string][] = [
    ['Editable columns', 'Update ONLY the blue-headed tracking columns on the "Action Tracker" sheet: Owner, Status, Due Date, Closure Date, and Closure Notes.'],
    ['Do NOT change Hazwright ID', 'Column A ("Hazwright ID") uniquely links each row back to the Hazwright study record. Do not edit, clear, or duplicate these IDs.'],
    ['Locked HAZOP columns', 'Node, Deviation, Cause, Recommendation, and Priority are read-only context. Any edits to these columns are ignored during re-import to preserve the approved PHA record.'],
    ['Recommended Status values', 'Open, In Progress, Closed, Deferred, Cancelled.'],
    ['Date format', 'Use ISO dates (YYYY-MM-DD, e.g. 2026-06-30) for Due Date and Closure Date.'],
    ['Re-importing into Hazwright', 'Save this workbook as .xlsx and return it to the study facilitator. Hazwright will preview every field change before applying updates atomically.'],
  ];
  const instructionRows: XlsxCell[][] = [[{ v: `${title} — Action Tracker Sync Instructions`, s: 5 }, { v: '', s: 0 }], [{ v: '', s: 0 }, { v: '', s: 0 }], [{ v: 'Rule', s: 4 }, { v: 'Details', s: 4 }], ...rules.map(([k, v]) => [{ v: k, s: 6 }, { v, s: 7 }])];
  return buildXlsx(
    [
      { name: 'Action Tracker', rows: trackerRows, colWidths: [22, 8, 22, 20, 28, 40, 14, 18, 14, 14, 14, 34], freezeHeader: true, autoFilter: true, selected: true, defaultRowHeight: 18, autoRowHeight: false },
      { name: 'Instructions', rows: instructionRows, colWidths: [28, 84], defaultRowHeight: 18, autoRowHeight: false },
    ],
    stylesXml(study.report.accent),
    `${title} - Action Tracker`,
  );
}

type ColKey = keyof Omit<ActionTrackerRow, 'rowNumber'>;
const POSITIONAL: ColKey[] = ['hazwrightId', 'ref', 'node', 'deviation', 'cause', 'recommendation', 'priority', 'owner', 'status', 'dueDate', 'closureDate', 'closureNotes'];
const HEAD_MAP: Record<string, ColKey> = {
  'hazwright id': 'hazwrightId', id: 'hazwrightId', 'record id': 'hazwrightId', ref: 'ref', reference: 'ref',
  node: 'node', nodes: 'node', deviation: 'deviation', cause: 'cause', recommendation: 'recommendation', action: 'recommendation',
  priority: 'priority', owner: 'owner', 'action owner': 'owner', responsible: 'owner', assignee: 'owner', status: 'status',
  'due date': 'dueDate', due: 'dueDate', 'target date': 'dueDate', 'closure date': 'closureDate', 'closed date': 'closureDate', 'completion date': 'closureDate',
  'closure notes': 'closureNotes', 'closeout notes': 'closureNotes', 'closure comment': 'closureNotes', 'closure comments': 'closureNotes',
};
const normHead = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

export function parseActionTrackerXlsx(bytes: Uint8Array): ActionTrackerRow[] {
  const raw = readXlsxRows(bytes, (n) => { const l = n.toLowerCase(); return l === 'action tracker' || l.includes('action'); });
  if (!raw.length) return [];
  let hIdx = raw.findIndex((r) => r.cells.some((c) => { const n = normHead(c); return n === 'hazwright id' || n === 'ref' || n === 'recommendation'; }));
  if (hIdx < 0) hIdx = 0;
  const colMap = new Map<ColKey, number>();
  raw[hIdx]!.cells.forEach((c, i) => { const m = HEAD_MAP[normHead(c)]; if (m && !colMap.has(m)) colMap.set(m, i); });
  if (!colMap.size) POSITIONAL.forEach((k, i) => colMap.set(k, i));
  const presentFields: TrackingField[] = TRACKING_FIELDS.filter((f) => colMap.has(f));
  const g = (cells: string[], k: ColKey) => (colMap.has(k) ? (cells[colMap.get(k)!] ?? '').trim() : '');
  const out: ActionTrackerRow[] = [];
  for (let i = hIdx + 1; i < raw.length; i++) {
    const { rowNumber, cells } = raw[i]!;
    if (cells.every((c) => !c.trim())) continue;
    out.push({
      rowNumber, hazwrightId: g(cells, 'hazwrightId'), ref: g(cells, 'ref'), node: g(cells, 'node'), deviation: g(cells, 'deviation'),
      cause: g(cells, 'cause'), recommendation: g(cells, 'recommendation'), priority: g(cells, 'priority'), owner: g(cells, 'owner'),
      status: g(cells, 'status'), dueDate: maybeExcelDate(g(cells, 'dueDate')), closureDate: maybeExcelDate(g(cells, 'closureDate')), closureNotes: g(cells, 'closureNotes'),
      presentFields,
    });
  }
  return out;
}

export function diffActionTracker(entries: Entries, rows: ActionTrackerRow[], options: ActionSyncOptions = {}): ActionSyncResult {
  const recs = collectRecs(entries, read(entries, '', ''));
  const byId = new Map(recs.map((r) => [r.item.id, r])), byRef = new Map(recs.map((r) => [r.ref.trim().toUpperCase(), r]));
  const allowRef = Boolean(options.allowRefFallback);
  const diffs: ActionRowDiff[] = [], unmatchedRows: ActionTrackerRow[] = [];
  let matchedCount = 0, unchangedCount = 0, ignoredLockedEdits = 0;

  for (const row of rows) {
    const byIdHit = row.hazwrightId ? byId.get(row.hazwrightId) : undefined;
    const rec = byIdHit ?? (allowRef && !row.hazwrightId && row.ref ? byRef.get(row.ref.trim().toUpperCase()) : undefined);
    if (!rec) { unmatchedRows.push(row); continue; }
    matchedCount++;
    if (row.recommendation && row.recommendation.trim() !== rec.item.text.trim()) ignoredLockedEdits++;
    const fieldsToCheck: readonly TrackingField[] = row.presentFields ?? TRACKING_FIELDS;
    const changes: ActionFieldDelta[] = [];
    for (const f of fieldsToCheck) {
      const before = readTrackingField(rec.item.values, f).trim(), after = row[f].trim();
      if (before !== after) changes.push({ field: f, label: TRACKING_LABELS[f], key: TRACKING_KEYS[f], before, after });
    }
    if (changes.length) diffs.push({ itemId: rec.item.id, ref: rec.ref, recommendationText: rec.item.text, matchedBy: byIdHit ? 'id' : 'ref', rowNumber: row.rowNumber, changes });
    else unchangedCount++;
  }
  return { totalRows: rows.length, matchedCount, unchangedCount, diffs, unmatchedRows, ignoredLockedEdits };
}

export function buildActionSyncActions(entries: Entries, selectedDiffs: readonly ActionRowDiff[]): Action[] {
  const out: Action[] = [];
  for (const diff of selectedDiffs) {
    if (entries.get(diff.itemId)?.kind !== 'recommendation') continue;
    const values: Record<string, string> = {};
    let has = false;
    for (const d of diff.changes) if (d.key === TRACKING_KEYS[d.field]) { values[d.key] = d.after; has = true; }
    if (has) out.push({ do: 'setValues', id: diff.itemId, values });
  }
  return out;
}

export function buildActionSyncBatch(entries: Entries, selectedDiffs: readonly ActionRowDiff[]): Action | null {
  const actions = buildActionSyncActions(entries, selectedDiffs);
  return actions.length ? { do: 'batch', label: actions.length === 1 ? 'sync 1 action tracker row' : `sync ${actions.length} action tracker rows`, actions } : null;
}
