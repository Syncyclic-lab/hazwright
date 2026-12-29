// Pure clipboard grid parser and action planner for pasting Excel/TSV/CSV blocks into HAZOP.
import type { Action } from './api';
import type { Column } from './columns';
import { deviationName, stageOf, valueKey } from './hazop';
import { sameWording, type Entry } from './model';
import { detectCsvDelim, parseCsvGrid } from './ooxml';
import { likelihoodKey, severityKey, type Matrix } from './risk';

export const MAX_PASTE_ROWS = 500;
export const MAX_PASTE_CELLS = 5000;

export type PasteDelimiter = '\t' | ',';
export type ParseGridOptions = { delimiter?: PasteDelimiter | 'auto'; maxRows?: number; maxCells?: number; trimTrailingEmptyRows?: boolean };
export type ParsedGrid = { rows: string[][]; delimiter: PasteDelimiter; truncated: boolean; totalRowsSeen: number };
export type PasteColumnKind = 'node' | 'intent' | 'deviation' | 'guideword' | 'parameter' | 'cause' | 'consequence' | 'safeguards' | 'recommendations' | 'risk' | 'custom' | 'skip';
export type PasteColumnMapping = { index: number; header: string; kind: PasteColumnKind; columnId: string | null; columnName: string; column?: Column };
export type PlannedCauseRow = {
  sourceRow: number; deviation?: string; nodeName?: string; nodeIntent?: string;
  cause: string; consequence: string; safeguards: string[]; recommendations: string[];
  values: Record<string, string>; createAction: Extract<Action, { do: 'addScenario' }>; warnings: string[];
};
export type CausePasteOptions = {
  deviationId: string; columns: Column[]; startColumnId?: string; hasHeader?: boolean | 'auto';
  delimiter?: PasteDelimiter | 'auto'; splitItems?: boolean; matrix?: Matrix; afterScenarioId?: string | null;
  maxRows?: number; maxCells?: number;
};
export type CausePastePlan = {
  delimiter: PasteDelimiter; hasHeader: boolean; headers: string[]; mappedColumns: PasteColumnMapping[];
  rows: PlannedCauseRow[]; warnings: string[]; truncated: boolean; totalRowsSeen: number;
  buildFollowUpActions: (rowIndex: number, scenarioId: string) => Action[];
  buildActions: (scenarioIds: readonly string[]) => Action[];
};
export type PlannedDeviation = { name: string; existingId: string | null; createAction: Extract<Action, { do: 'addDeviation' }> | null; causes: PlannedCauseRow[] };
export type NodePasteOptions = {
  nodeId: string; columns: Column[]; existingDeviations?: readonly Entry[]; defaultDeviationName?: string;
  hasHeader?: boolean | 'auto'; delimiter?: PasteDelimiter | 'auto'; splitItems?: boolean; matrix?: Matrix;
  maxRows?: number; maxCells?: number;
};
export type NodePastePlan = {
  delimiter: PasteDelimiter; hasHeader: boolean; headers: string[]; mappedColumns: PasteColumnMapping[];
  deviations: PlannedDeviation[]; rows: PlannedCauseRow[]; warnings: string[]; truncated: boolean; totalRowsSeen: number;
  buildDeviationActions: () => Extract<Action, { do: 'addDeviation' }>[];
  buildFollowUpActions: (rowIndex: number, scenarioId: string) => Action[];
  buildActions: (ids: { deviationId: (deviationName: string) => string; scenarioId: (rowIndex: number) => string }) => Action[];
};

const ALIASES: Record<Exclude<PasteColumnKind, 'risk' | 'custom' | 'skip'>, readonly string[]> = {
  node: ['node', 'node name', 'node id', 'section', 'study node'],
  intent: ['intent', 'design intent', 'node intent'],
  deviation: ['deviation', 'deviations'],
  guideword: ['guideword', 'guide word', 'guidewords', 'guide words'],
  parameter: ['parameter', 'parameters'],
  cause: ['cause', 'causes', 'possible cause', 'possible causes', 'initiating cause', 'initiating event', 'scenario'],
  consequence: ['consequence', 'consequences', 'potential consequence', 'potential consequences', 'impact', 'effect', 'effects'],
  safeguards: ['safeguard', 'safeguards', 'existing safeguard', 'existing safeguards', 'protection', 'barrier', 'barriers', 'controls', 'ipl', 'ipls'],
  recommendations: ['recommendation', 'recommendations', 'action', 'actions', 'action required', 'actions required', 'mitigation', 'follow up', 'followup'],
};
const BEFORE_RISK = ['before safeguards', 'risk before', 'initial risk', 'unmitigated risk', 'before risk', 'inherent risk'];
const AFTER_RISK = ['with safeguards', 'after safeguards', 'risk after', 'residual risk', 'mitigated risk', 'after risk', 'current risk'];
const BULLET_RE = /^(?:[-•*]\s+|\d+[.)]\s+)/;
const EMPTY_PH = new Set(['—', '–', '-']);
const BUILTIN_IDS = new Set(['cause', 'consequence', 'safeguards', 'recommendations']);
const normHead = (t: string) => t.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

export const detectDelimiter = (text: string): PasteDelimiter => detectCsvDelim(text, false) as PasteDelimiter;

export function parseClipboardGrid(text: string, o: ParseGridOptions = {}): ParsedGrid {
  const r = parseCsvGrid(text, {
    delimiter: o.delimiter && o.delimiter !== 'auto' ? o.delimiter : undefined,
    allowSemicolon: false, maxRows: o.maxRows ?? MAX_PASTE_ROWS, maxCells: o.maxCells ?? MAX_PASTE_CELLS,
    trimTrailingEmptyRows: o.trimTrailingEmptyRows ?? true,
  });
  return { rows: r.rows, delimiter: r.delimiter as PasteDelimiter, truncated: r.truncated, totalRowsSeen: r.totalRowsSeen };
}

export const parseGrid = (text: string, options?: ParseGridOptions): string[][] => parseClipboardGrid(text, options).rows;
export function isMultiCellPaste(text: string, options?: ParseGridOptions): boolean {
  const { rows } = parseClipboardGrid(text, options);
  return rows.length > 1 || rows.some((r) => r.length > 1);
}

export function splitListCell(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const t = raw.trim();
    if (!t || EMPTY_PH.has(t)) continue;
    const c = t.replace(BULLET_RE, '').trim();
    if (c && !EMPTY_PH.has(c) && !out.some((ex) => sameWording(ex, c))) out.push(c);
  }
  return out;
}

const colKind = (c: Column): PasteColumnKind => (BUILTIN_IDS.has(c.id) ? (c.id as PasteColumnKind) : c.type === 'risk' ? 'risk' : 'custom');
const colMap = (index: number, c?: Column, header = ''): PasteColumnMapping =>
  c ? { index, header, kind: colKind(c), columnId: c.id, columnName: c.name, column: c } : { index, header, kind: 'skip', columnId: null, columnName: header || `Column ${index + 1}` };

function matchHeader(heading: string, columns: Column[]): Omit<PasteColumnMapping, 'index' | 'header'> | null {
  const key = normHead(heading);
  if (!key) return null;
  for (const c of columns) if (normHead(c.name) === key || normHead(c.id) === key) return { kind: colKind(c), columnId: c.id, columnName: c.name, column: c };
  for (const [kind, list] of Object.entries(ALIASES) as [Exclude<PasteColumnKind, 'risk' | 'custom' | 'skip'>, readonly string[]][]) {
    if (list.includes(key)) { const c = BUILTIN_IDS.has(kind) ? columns.find((x) => x.id === kind) : undefined; return { kind, columnId: c?.id ?? null, columnName: c?.name ?? heading.trim(), column: c }; }
  }
  const rk = columns.filter((c) => c.type === 'risk');
  if (rk[0] && BEFORE_RISK.includes(key)) return { kind: 'risk', columnId: rk[0].id, columnName: rk[0].name, column: rk[0] };
  if (rk[1] && AFTER_RISK.includes(key)) return { kind: 'risk', columnId: rk[1].id, columnName: rk[1].name, column: rk[1] };
  return null;
}

function parseRisk(t: string, col: Column, matrix?: Matrix): { values: Record<string, string>; warning?: string } {
  if (!matrix) return { values: {}, warning: `Skipped risk rating "${t}" for ${col.name} (no risk matrix provided).` };
  const stage = stageOf(col);
  if (!matrix.stages.some((s) => s.id === stage)) return { values: {}, warning: `Skipped risk rating "${t}" for unknown stage "${col.name}".` };
  const [t0 = '', t1 = ''] = t.toUpperCase().split(/\s+/);
  let hit: { s: string; l: string } | null = null;
  for (const sev of matrix.severities) {
    const sc = sev.code.toUpperCase();
    if (!sc) continue;
    for (const lik of matrix.likelihoods) {
      const lc = lik.code.toUpperCase();
      if (lc && (t0 === sc + lc || t0 === lc + sc || (t1 && ((t0 === sc && t1 === lc) || (t0 === lc && t1 === sc))))) { hit = { s: sev.id, l: lik.id }; break; }
    }
    if (hit) break;
  }
  if (!hit) return { values: {}, warning: `Could not match risk rating "${t}" for ${col.name}.` };
  const values: Record<string, string> = { [likelihoodKey(stage)]: hit.l };
  if (matrix.categories.length === 1) values[severityKey(stage, matrix.categories[0]!.id)] = hit.s;
  else if (matrix.categories.length > 1) return { values, warning: `Risk rating "${t}" matched frequency only for ${col.name}; matrix has multiple severity categories.` };
  return { values };
}

function parseRow(rawRow: string[], sourceRow: number, maps: PasteColumnMapping[], devId: string, afterId: string | null, split: boolean, matrix?: Matrix): PlannedCauseRow | null {
  let cause = '', consequence = '', nodeName = '', nodeIntent = '', dev = '', gw = '', param = '', has = false;
  const safeguards: string[] = [], recommendations: string[] = [], values: Record<string, string> = {}, warnings: string[] = [];
  const push = (dst: string[], raw: string) => {
    if (!raw.trim()) return;
    for (const p of split ? splitListCell(raw) : [raw.trim()]) if (p && !EMPTY_PH.has(p) && !dst.some((x) => sameWording(x, p))) dst.push(p);
  };
  for (const m of maps) {
    const raw = rawRow[m.index] ?? '', t = raw.trim();
    if (t && m.kind !== 'skip') has = true;
    if (m.kind === 'node') nodeName = t;
    else if (m.kind === 'intent') nodeIntent = t;
    else if (m.kind === 'deviation') dev = t;
    else if (m.kind === 'guideword') gw = t;
    else if (m.kind === 'parameter') param = t;
    else if (m.kind === 'cause') cause = cause ? `${cause}\n${t}`.trim() : t;
    else if (m.kind === 'consequence') consequence = consequence ? `${consequence}\n${t}`.trim() : t;
    else if (m.kind === 'safeguards') push(safeguards, raw);
    else if (m.kind === 'recommendations') push(recommendations, raw);
    else if (m.kind === 'risk' && t && m.column) { const p = parseRisk(t, m.column, matrix); Object.assign(values, p.values); if (p.warning) warnings.push(p.warning); }
    else if (m.kind === 'custom' && t && m.column) {
      if (m.column.type === 'list') {
        const ch = m.column.choices.find((c) => c.name.trim().toLowerCase() === t.toLowerCase() || c.id.toLowerCase() === t.toLowerCase());
        if (ch) values[valueKey(m.column.id)] = ch.id; else warnings.push(`Unknown choice "${t}" for column "${m.column.name}".`);
      } else values[valueKey(m.column.id)] = t;
    }
  }
  if (!has) return null;
  if (!cause) warnings.push(`Row ${sourceRow}: blank cause cell.`);
  const comb = dev || (gw || param ? deviationName(gw, param) : '');
  return {
    sourceRow, ...(comb ? { deviation: comb } : {}), ...(nodeName ? { nodeName } : {}), ...(nodeIntent ? { nodeIntent } : {}),
    cause, consequence, safeguards, recommendations, values, createAction: { do: 'addScenario', deviation: devId, after: afterId, cause }, warnings,
  };
}

export function buildCauseActions(row: PlannedCauseRow, id: string): Action[] {
  const out: Action[] = [];
  if (row.consequence) out.push({ do: 'setText', id, field: 'detail', value: row.consequence });
  if (Object.keys(row.values).length) out.push({ do: 'setValues', id, values: { ...row.values } });
  for (const text of row.safeguards) out.push({ do: 'addItem', scenario: id, kind: 'safeguard', text });
  for (const text of row.recommendations) out.push({ do: 'addItem', scenario: id, kind: 'recommendation', text });
  return out;
}

function preparePaste(text: string, o: { delimiter?: PasteDelimiter | 'auto'; maxRows?: number; maxCells?: number; columns: Column[]; hasHeader?: boolean | 'auto' }, posFn: (i: number) => PasteColumnMapping) {
  const grid = parseClipboardGrid(text, { delimiter: o.delimiter, maxRows: o.maxRows, maxCells: o.maxCells });
  const warnings: string[] = [];
  if (grid.truncated) warnings.push(`Paste was capped at ${o.maxRows ?? MAX_PASTE_ROWS} rows / ${o.maxCells ?? MAX_PASTE_CELLS} cells.`);
  if (!grid.rows.length) return { grid, hasHeader: false, headers: [] as string[], mappedColumns: [] as PasteColumnMapping[], warnings };
  const r0 = grid.rows[0]!, hm = o.hasHeader ?? 'auto';
  const matched = r0.filter((c) => matchHeader(c, o.columns) !== null).length;
  const hasHeader = typeof hm === 'boolean' ? hm : matched >= 2 || (grid.rows.length >= 2 && r0.length === 1 && matched === 1);
  let width = 0;
  for (const r of grid.rows) if (r.length > width) width = r.length;
  const mappedColumns = hasHeader
    ? Array.from({ length: width }, (_, i) => { const h = r0[i]?.trim() ?? '', m = matchHeader(h, o.columns); return m ? { index: i, header: h, ...m } : colMap(i, undefined, h); })
    : Array.from({ length: width }, (_, i) => posFn(i));
  const skipped = mappedColumns.filter((m) => m.kind === 'skip' && m.header);
  if (skipped.length) warnings.push(`Unmapped columns skipped: ${skipped.map((m) => m.header).join(', ')}.`);
  return { grid, hasHeader, headers: hasHeader ? r0.map((h) => h.trim()) : [], mappedColumns, warnings };
}

export function planCausePaste(text: string, o: CausePasteOptions): CausePastePlan {
  const startAt = Math.max(0, o.columns.findIndex((c) => c.id === (o.startColumnId ?? 'cause')));
  const { grid, hasHeader, headers, mappedColumns, warnings } = preparePaste(text, o, (i) => colMap(i, o.columns[startAt + i]));
  const rows: PlannedCauseRow[] = [];
  for (let i = hasHeader ? 1 : 0; i < grid.rows.length; i++) {
    const p = parseRow(grid.rows[i]!, i + 1, mappedColumns, o.deviationId, o.afterScenarioId ?? null, o.splitItems ?? true, o.matrix);
    if (p) rows.push(p);
  }
  return {
    delimiter: grid.delimiter, hasHeader, headers, mappedColumns, rows, warnings, truncated: grid.truncated, totalRowsSeen: grid.totalRowsSeen,
    buildFollowUpActions: (idx, id) => (rows[idx] ? buildCauseActions(rows[idx]!, id) : []),
    buildActions: (ids) => rows.flatMap((r, i) => (ids[i] ? buildCauseActions(r, ids[i]!) : [])),
  };
}

export function planNodePaste(text: string, o: NodePasteOptions): NodePastePlan {
  const cIdx = o.columns.findIndex((c) => c.id === 'cause'), tail = cIdx >= 0 ? o.columns.slice(cIdx) : o.columns;
  const { grid, hasHeader, headers, mappedColumns, warnings } = preparePaste(text, o, (i) => (i === 0 ? { index: 0, header: '', kind: 'deviation', columnId: null, columnName: 'Deviation' } : colMap(i, tail[i - 1])));
  const existing = o.existingDeviations ?? [], fb = o.defaultDeviationName ?? 'General';
  const rows: PlannedCauseRow[] = [], deviations: PlannedDeviation[] = [], nodeNames = new Set<string>();
  let curDev = '', warned = false;

  for (let i = hasHeader ? 1 : 0; i < grid.rows.length; i++) {
    const p = parseRow(grid.rows[i]!, i + 1, mappedColumns, '', null, o.splitItems ?? true, o.matrix);
    if (!p) continue;
    if (p.nodeName) nodeNames.add(p.nodeName);
    if (p.deviation) curDev = p.deviation;
    else if (!curDev) { curDev = fb; if (!warned) { warnings.push(`Rows without a deviation were placed under "${fb}".`); warned = true; } }
    let g = deviations.find((d) => sameWording(d.name, curDev));
    if (!g) {
      const ex = existing.find((d) => sameWording(d.text, curDev));
      g = { name: ex ? ex.text : curDev, existingId: ex ? ex.id : null, createAction: ex ? null : { do: 'addDeviation', node: o.nodeId, name: curDev }, causes: [] };
      deviations.push(g);
    }
    p.deviation = g.name;
    p.createAction = { do: 'addScenario', deviation: g.existingId ?? g.name, after: null, cause: p.cause };
    g.causes.push(p); rows.push(p);
  }
  if (nodeNames.size > 1) warnings.push(`Pasted rows reference multiple nodes (${[...nodeNames].join(', ')}); all will be added to this node.`);

  const buildDeviationActions = () => deviations.flatMap((d) => (d.createAction ? [d.createAction] : []));
  return {
    delimiter: grid.delimiter, hasHeader, headers, mappedColumns, deviations, rows, warnings, truncated: grid.truncated, totalRowsSeen: grid.totalRowsSeen,
    buildDeviationActions,
    buildFollowUpActions: (idx, id) => (rows[idx] ? buildCauseActions(rows[idx]!, id) : []),
    buildActions: (ids) => {
      const out: Action[] = [...buildDeviationActions()];
      rows.forEach((r, i) => {
        out.push({ do: 'addScenario', deviation: ids.deviationId(r.deviation ?? fb), after: null, cause: r.cause });
        const sid = ids.scenarioId(i); if (sid) out.push(...buildCauseActions(r, sid));
      });
      return out;
    },
  };
}
