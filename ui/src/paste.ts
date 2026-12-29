// Pure clipboard grid parser and action planner for pasting Excel/TSV/CSV blocks
// into the HAZOP worksheet. No React, no Tauri, no DOM access.
import type { Action } from './api';
import type { Column } from './columns';
import { deviationName, stageOf, valueKey } from './hazop';
import { sameWording, type Entry } from './model';
import { likelihoodKey, severityKey, type Matrix } from './risk';

/** Default safety guard against accidentally pasting huge sheets. */
export const MAX_PASTE_ROWS = 500;
export const MAX_PASTE_CELLS = 5000;

export type PasteDelimiter = '\t' | ',';

export type ParseGridOptions = {
  delimiter?: PasteDelimiter | 'auto';
  maxRows?: number;
  maxCells?: number;
  /** Drop trailing rows where every cell is empty/whitespace. Defaults to true. */
  trimTrailingEmptyRows?: boolean;
};

export type ParsedGrid = {
  rows: string[][];
  delimiter: PasteDelimiter;
  truncated: boolean;
  /** Rows encountered (before dropping trailing empty rows, up to the guard). */
  totalRowsSeen: number;
};

export type PasteColumnKind =
  | 'node'
  | 'intent'
  | 'deviation'
  | 'guideword'
  | 'parameter'
  | 'cause'
  | 'consequence'
  | 'safeguards'
  | 'recommendations'
  | 'risk'
  | 'custom'
  | 'skip';

export type PasteColumnMapping = {
  index: number;
  header: string;
  kind: PasteColumnKind;
  columnId: string | null;
  columnName: string;
  column?: Column;
};

export type PlannedCauseRow = {
  /** 1-based row number in the pasted grid (header is row 1 when present). */
  sourceRow: number;
  /** Deviation name when parsed by `planNodePaste`. */
  deviation?: string;
  /** Node name if a Node column was present in the pasted block. */
  nodeName?: string;
  /** Design intent if an Intent column was present in the pasted block. */
  nodeIntent?: string;
  cause: string;
  consequence: string;
  safeguards: string[];
  recommendations: string[];
  /** Custom column and matched risk rating values keyed for `setValues`. */
  values: Record<string, string>;
  /** Action that creates the scenario record; apply first to obtain its real ID. */
  createAction: Extract<Action, { do: 'addScenario' }>;
  warnings: string[];
};

export type CausePasteOptions = {
  deviationId: string;
  /** Visible worksheet columns in order (`layout(setup, matrix.stages).filter(c => !c.hidden)`). */
  columns: Column[];
  /** First column to map when no header row is detected. Defaults to `'cause'`. */
  startColumnId?: string;
  /** Force header handling or detect automatically (default `'auto'`). */
  hasHeader?: boolean | 'auto';
  /** Explicit delimiter override (default `'auto'`). */
  delimiter?: PasteDelimiter | 'auto';
  /** Split multi-line safeguard/recommendation cells into separate `addItem` actions. Defaults to true. */
  splitItems?: boolean;
  /** Optional risk matrix used to parse rating codes like `4C` or `4C High`. */
  matrix?: Matrix;
  /** Optional anchor passed to `addScenario.after` (default `null` to append). */
  afterScenarioId?: string | null;
  maxRows?: number;
  maxCells?: number;
};

export type CausePastePlan = {
  delimiter: PasteDelimiter;
  hasHeader: boolean;
  headers: string[];
  mappedColumns: PasteColumnMapping[];
  rows: PlannedCauseRow[];
  warnings: string[];
  truncated: boolean;
  totalRowsSeen: number;
  /** Follow-up actions (`setText`, `setValues`, `addItem`) for one created scenario. */
  buildFollowUpActions: (rowIndex: number, scenarioId: string) => Action[];
  /**
   * Builds the full action sequence given the created scenario IDs (one per row in `rows`).
   * Useful after executing each `row.createAction` or when applying rows to existing scenarios.
   */
  buildActions: (scenarioIds: readonly string[]) => Action[];
};

export type PlannedDeviation = {
  name: string;
  /** Existing deviation ID matched by `sameWording`, or null if new. */
  existingId: string | null;
  /** Action to create the deviation when `existingId` is null. */
  createAction: Extract<Action, { do: 'addDeviation' }> | null;
  causes: PlannedCauseRow[];
};

export type NodePasteOptions = {
  nodeId: string;
  columns: Column[];
  /** Existing deviations under this node so matching names reuse them instead of duplicating. */
  existingDeviations?: readonly Entry[];
  /** Used when a pasted row appears before any deviation name is given. Defaults to `'General'`. */
  defaultDeviationName?: string;
  hasHeader?: boolean | 'auto';
  delimiter?: PasteDelimiter | 'auto';
  splitItems?: boolean;
  matrix?: Matrix;
  maxRows?: number;
  maxCells?: number;
};

export type NodePastePlan = {
  delimiter: PasteDelimiter;
  hasHeader: boolean;
  headers: string[];
  mappedColumns: PasteColumnMapping[];
  deviations: PlannedDeviation[];
  rows: PlannedCauseRow[];
  warnings: string[];
  truncated: boolean;
  totalRowsSeen: number;
  /** Actions to create only the deviations that do not already exist on the node. */
  buildDeviationActions: () => Extract<Action, { do: 'addDeviation' }>[];
  buildFollowUpActions: (rowIndex: number, scenarioId: string) => Action[];
  /**
   * Builds concrete `Action[]` once deviation IDs and scenario IDs are known.
   * For new deviations, pass the ID returned after running `buildDeviationActions()`.
   */
  buildActions: (ids: {
    deviationId: (deviationName: string) => string;
    scenarioId: (rowIndex: number) => string;
  }) => Action[];
};

const BUILTIN_ALIASES: Record<Exclude<PasteColumnKind, 'risk' | 'custom' | 'skip'>, readonly string[]> = {
  node: ['node', 'node name', 'node id', 'section', 'study node'],
  intent: ['intent', 'design intent', 'node intent'],
  deviation: ['deviation', 'deviations'],
  guideword: ['guideword', 'guide word', 'guidewords', 'guide words'],
  parameter: ['parameter', 'parameters'],
  cause: ['cause', 'causes', 'possible cause', 'possible causes', 'initiating cause', 'initiating event', 'scenario'],
  consequence: [
    'consequence',
    'consequences',
    'potential consequence',
    'potential consequences',
    'impact',
    'effect',
    'effects',
  ],
  safeguards: [
    'safeguard',
    'safeguards',
    'existing safeguard',
    'existing safeguards',
    'protection',
    'barrier',
    'barriers',
    'controls',
    'ipl',
    'ipls',
  ],
  recommendations: [
    'recommendation',
    'recommendations',
    'action',
    'actions',
    'action required',
    'actions required',
    'mitigation',
    'follow up',
    'followup',
  ],
};

const BEFORE_RISK_ALIASES = [
  'before safeguards',
  'risk before',
  'initial risk',
  'unmitigated risk',
  'before risk',
  'inherent risk',
];
const AFTER_RISK_ALIASES = [
  'with safeguards',
  'after safeguards',
  'risk after',
  'residual risk',
  'mitigated risk',
  'after risk',
  'current risk',
];

const BULLET_PREFIX = /^(?:[-•*]\s+|\d+[.)]\s+)/;
const EMPTY_PLACEHOLDERS = new Set(['—', '–', '-']);

function normalizeHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function hasTrailingContent(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') return true;
  }
  return false;
}

/** Detects tab (Excel TSV) vs comma (CSV) by scanning unquoted characters. */
export function detectDelimiter(text: string): PasteDelimiter {
  const input = stripBom(text);
  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  // Inspect up to the first 16 KiB so huge pastes stay snappy.
  const limit = Math.min(input.length, 16384);
  for (let i = 0; i < limit; i++) {
    const ch = input[i]!;
    if (ch === '"') {
      if (inQuotes && input[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (inQuotes) continue;
    if (ch === '\t') tabs++;
    else if (ch === ',') commas++;
  }
  if (tabs > 0) return '\t';
  if (commas > 0) return ',';
  return '\t';
}

/**
 * Parses TSV or CSV clipboard text into rows and columns with full support for
 * RFC 4180 quoted multi-line cells, escaped quotes (`""`), CRLF/CR/LF endings,
 * trailing empty rows, and row/cell safety limits.
 */
export function parseClipboardGrid(text: string, options: ParseGridOptions = {}): ParsedGrid {
  const input = stripBom(text);
  const delimiter: PasteDelimiter =
    options.delimiter && options.delimiter !== 'auto' ? options.delimiter : detectDelimiter(input);
  const maxRows = options.maxRows ?? MAX_PASTE_ROWS;
  const maxCells = options.maxCells ?? MAX_PASTE_CELLS;
  const trimTrailing = options.trimTrailingEmptyRows ?? true;

  if (!input.length) return { rows: [], delimiter, truncated: false, totalRowsSeen: 0 };

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let cellCount = 0;
  let truncated = false;
  let i = 0;

  const pushCell = (): boolean => {
    if (cellCount + 1 > maxCells) {
      truncated = true;
      return false;
    }
    row.push(field);
    field = '';
    afterClosingQuote = false;
    cellCount++;
    return true;
  };

  const finishRow = (nextIndex: number): boolean => {
    if (!pushCell()) return false;
    if (rows.length + 1 > maxRows) {
      truncated = true;
      return false;
    }
    rows.push(row);
    row = [];
    if (rows.length === maxRows) {
      if (hasTrailingContent(input, nextIndex)) truncated = true;
      return false;
    }
    return true;
  };

  while (i < input.length) {
    const ch = input[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
          i++;
        }
      } else if (ch === '\r') {
        field += '\n';
        i += input[i + 1] === '\n' ? 2 : 1;
      } else {
        field += ch;
        i++;
      }
      continue;
    }

    if (ch === '"' && field.length === 0 && !afterClosingQuote) {
      inQuotes = true;
      i++;
      continue;
    }

    if (ch === delimiter) {
      if (!pushCell()) break;
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      const next = ch === '\r' && input[i + 1] === '\n' ? i + 2 : i + 1;
      if (!finishRow(next)) break;
      i = next;
      continue;
    }

    field += ch;
    i++;
  }

  // Push the final row if we reached EOF without truncation and there is content on it.
  if (!truncated && (field.length > 0 || row.length > 0 || afterClosingQuote)) {
    if (cellCount + 1 <= maxCells && rows.length + 1 <= maxRows) {
      row.push(field);
      rows.push(row);
    } else {
      truncated = true;
    }
  }

  const totalRowsSeen = rows.length;
  if (trimTrailing) {
    while (rows.length > 0 && rows[rows.length - 1]!.every((cell) => cell.trim() === '')) {
      rows.pop();
    }
  }

  return { rows, delimiter, truncated, totalRowsSeen };
}

/** Parses clipboard TSV/CSV text into a 2D array of cell strings. */
export function parseGrid(text: string, options?: ParseGridOptions): string[][] {
  return parseClipboardGrid(text, options).rows;
}

/**
 * True when the pasted text represents more than a single cell (multiple rows
 * after trimming trailing empty lines, or multiple columns in any row).
 * A single quoted cell containing newlines returns false.
 */
export function isMultiCellPaste(text: string, options?: ParseGridOptions): boolean {
  const { rows } = parseClipboardGrid(text, options);
  return rows.length > 1 || rows.some((r) => r.length > 1);
}

/**
 * Splits a multi-line safeguard/recommendation cell into individual items.
 * Strips bullet prefixes (`- `, `• `, `* `, `1. `, `1) `) while preserving tag IDs like `PSV-101`.
 */
export function splitListCell(text: string): string[] {
  const out: string[] = [];
  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || EMPTY_PLACEHOLDERS.has(trimmed)) continue;
    const cleaned = trimmed.replace(BULLET_PREFIX, '').trim();
    if (!cleaned || EMPTY_PLACEHOLDERS.has(cleaned)) continue;
    if (!out.some((existing) => sameWording(existing, cleaned))) {
      out.push(cleaned);
    }
  }
  return out;
}

function matchHeader(heading: string, columns: Column[]): Omit<PasteColumnMapping, 'index' | 'header'> | null {
  const key = normalizeHeading(heading);
  if (!key) return null;

  // Exact match against the study's own columns first (supports renamed built-ins and custom columns).
  for (const column of columns) {
    if (normalizeHeading(column.name) === key || normalizeHeading(column.id) === key) {
      if (column.id === 'cause') return { kind: 'cause', columnId: column.id, columnName: column.name, column };
      if (column.id === 'consequence') {
        return { kind: 'consequence', columnId: column.id, columnName: column.name, column };
      }
      if (column.id === 'safeguards') {
        return { kind: 'safeguards', columnId: column.id, columnName: column.name, column };
      }
      if (column.id === 'recommendations') {
        return { kind: 'recommendations', columnId: column.id, columnName: column.name, column };
      }
      if (column.type === 'risk') return { kind: 'risk', columnId: column.id, columnName: column.name, column };
      return { kind: 'custom', columnId: column.id, columnName: column.name, column };
    }
  }

  // Built-in aliases (node, intent, deviation, cause, consequence, safeguards, recommendations, etc.).
  for (const [kind, aliases] of Object.entries(BUILTIN_ALIASES) as [
    Exclude<PasteColumnKind, 'risk' | 'custom' | 'skip'>,
    readonly string[],
  ][]) {
    if (aliases.includes(key)) {
      const col =
        kind === 'cause' || kind === 'consequence' || kind === 'safeguards' || kind === 'recommendations'
          ? columns.find((c) => c.id === kind)
          : undefined;
      return { kind, columnId: col?.id ?? null, columnName: col?.name ?? heading.trim(), column: col };
    }
  }

  // Common risk-stage aliases.
  const riskColumns = columns.filter((c) => c.type === 'risk');
  if (riskColumns.length > 0 && BEFORE_RISK_ALIASES.includes(key)) {
    const col = riskColumns[0]!;
    return { kind: 'risk', columnId: col.id, columnName: col.name, column: col };
  }
  if (riskColumns.length > 1 && AFTER_RISK_ALIASES.includes(key)) {
    const col = riskColumns[1]!;
    return { kind: 'risk', columnId: col.id, columnName: col.name, column: col };
  }

  return null;
}

function shouldTreatAsHeader(
  firstRow: string[],
  totalRows: number,
  columns: Column[],
  hasHeader: boolean | 'auto',
): boolean {
  if (hasHeader === true) return true;
  if (hasHeader === false) return false;
  const matched = firstRow.filter((cell) => matchHeader(cell, columns) !== null).length;
  if (matched >= 2) return true;
  return totalRows >= 2 && firstRow.length === 1 && matched === 1;
}

function columnToMapping(index: number, column: Column | undefined, header = ''): PasteColumnMapping {
  if (!column) {
    return { index, header, kind: 'skip', columnId: null, columnName: header || `Column ${index + 1}` };
  }
  if (column.id === 'cause' || column.id === 'consequence' || column.id === 'safeguards' || column.id === 'recommendations') {
    return { index, header, kind: column.id, columnId: column.id, columnName: column.name, column };
  }
  if (column.type === 'risk') {
    return { index, header, kind: 'risk', columnId: column.id, columnName: column.name, column };
  }
  return { index, header, kind: 'custom', columnId: column.id, columnName: column.name, column };
}

function buildCauseMappings(
  rows: string[][],
  columns: Column[],
  startColumnId: string,
  hasHeader: boolean,
): PasteColumnMapping[] {
  const width = Math.max(...rows.map((r) => r.length), 0);
  if (hasHeader && rows[0]) {
    return Array.from({ length: width }, (_, index) => {
      const header = rows[0]![index]?.trim() ?? '';
      const matched = matchHeader(header, columns);
      if (matched) return { index, header, ...matched };
      return { index, header, kind: 'skip', columnId: null, columnName: header || `Column ${index + 1}` };
    });
  }
  const startAt = Math.max(0, columns.findIndex((c) => c.id === startColumnId));
  return Array.from({ length: width }, (_, index) => columnToMapping(index, columns[startAt + index]));
}

function buildNodeMappings(rows: string[][], columns: Column[], hasHeader: boolean): PasteColumnMapping[] {
  const width = Math.max(...rows.map((r) => r.length), 0);
  if (hasHeader && rows[0]) {
    return Array.from({ length: width }, (_, index) => {
      const header = rows[0]![index]?.trim() ?? '';
      const matched = matchHeader(header, columns);
      if (matched) return { index, header, ...matched };
      return { index, header, kind: 'skip', columnId: null, columnName: header || `Column ${index + 1}` };
    });
  }
  // Without a header row, assume Deviation followed by the worksheet columns starting at cause.
  const causeIndex = columns.findIndex((c) => c.id === 'cause');
  const tail = causeIndex >= 0 ? columns.slice(causeIndex) : columns;
  return Array.from({ length: width }, (_, index) => {
    if (index === 0) return { index, header: '', kind: 'deviation', columnId: null, columnName: 'Deviation' };
    return columnToMapping(index, tail[index - 1]);
  });
}

function parseRiskCell(raw: string, column: Column, matrix: Matrix | undefined): {
  values: Record<string, string>;
  warning?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { values: {} };
  if (!matrix) {
    return { values: {}, warning: `Skipped risk rating "${trimmed}" for ${column.name} (no risk matrix provided).` };
  }
  const stage = stageOf(column);
  if (!matrix.stages.some((s) => s.id === stage)) {
    return { values: {}, warning: `Skipped risk rating "${trimmed}" for unknown stage "${column.name}".` };
  }

  // Match severity/likelihood codes such as "4C", "4C High", "4 C", or "C4".
  const compact = trimmed.toUpperCase().replace(/\s+/g, ' ');
  const firstToken = compact.split(/\s+/)[0] ?? '';
  const twoTokens = compact.split(/\s+/).slice(0, 2);
  let matched: { sevId: string; likId: string } | null = null;

  for (const sev of matrix.severities) {
    for (const lik of matrix.likelihoods) {
      const sc = sev.code.toUpperCase();
      const lc = lik.code.toUpperCase();
      if (!sc || !lc) continue;
      if (
        firstToken === sc + lc ||
        firstToken === lc + sc ||
        (twoTokens.length === 2 &&
          ((twoTokens[0] === sc && twoTokens[1] === lc) || (twoTokens[0] === lc && twoTokens[1] === sc)))
      ) {
        matched = { sevId: sev.id, likId: lik.id };
        break;
      }
    }
    if (matched) break;
  }

  if (!matched) {
    return { values: {}, warning: `Could not match risk rating "${trimmed}" for ${column.name}.` };
  }

  const values: Record<string, string> = { [likelihoodKey(stage)]: matched.likId };
  if (matrix.categories.length === 1) {
    values[severityKey(stage, matrix.categories[0]!.id)] = matched.sevId;
    return { values };
  }
  if (matrix.categories.length > 1) {
    return {
      values,
      warning: `Risk rating "${trimmed}" matched frequency only for ${column.name}; matrix has multiple severity categories.`,
    };
  }
  return { values };
}

function parseRow(
  rawRow: string[],
  sourceRow: number,
  mappings: PasteColumnMapping[],
  deviationId: string,
  afterScenarioId: string | null,
  splitItems: boolean,
  matrix: Matrix | undefined,
): PlannedCauseRow | null {
  let cause = '';
  let consequence = '';
  let nodeName = '';
  let nodeIntent = '';
  let deviation = '';
  let guideword = '';
  let parameter = '';
  const safeguards: string[] = [];
  const recommendations: string[] = [];
  const values: Record<string, string> = {};
  const warnings: string[] = [];
  let hasAnyContent = false;

  const pushItems = (target: string[], raw: string) => {
    if (!raw.trim()) return;
    const parts = splitItems ? splitListCell(raw) : [raw.trim()];
    for (const part of parts) {
      if (!part || EMPTY_PLACEHOLDERS.has(part)) continue;
      if (!target.some((existing) => sameWording(existing, part))) target.push(part);
    }
  };

  for (const map of mappings) {
    const raw = rawRow[map.index] ?? '';
    const trimmed = raw.trim();
    if (trimmed && map.kind !== 'skip') hasAnyContent = true;

    switch (map.kind) {
      case 'node':
        nodeName = trimmed;
        break;
      case 'intent':
        nodeIntent = trimmed;
        break;
      case 'deviation':
        deviation = trimmed;
        break;
      case 'guideword':
        guideword = trimmed;
        break;
      case 'parameter':
        parameter = trimmed;
        break;
      case 'cause':
        cause = cause ? `${cause}\n${trimmed}`.trim() : trimmed;
        break;
      case 'consequence':
        consequence = consequence ? `${consequence}\n${trimmed}`.trim() : trimmed;
        break;
      case 'safeguards':
        pushItems(safeguards, raw);
        break;
      case 'recommendations':
        pushItems(recommendations, raw);
        break;
      case 'risk':
        if (trimmed && map.column) {
          const parsed = parseRiskCell(trimmed, map.column, matrix);
          Object.assign(values, parsed.values);
          if (parsed.warning) warnings.push(parsed.warning);
        }
        break;
      case 'custom':
        if (trimmed && map.column) {
          if (map.column.type === 'list') {
            const needle = trimmed.toLowerCase();
            const choice = map.column.choices.find(
              (c) => c.name.trim().toLowerCase() === needle || c.id.toLowerCase() === needle,
            );
            if (choice) {
              values[valueKey(map.column.id)] = choice.id;
            } else {
              warnings.push(`Unknown choice "${trimmed}" for column "${map.column.name}".`);
            }
          } else {
            values[valueKey(map.column.id)] = trimmed;
          }
        }
        break;
      case 'skip':
        break;
    }
  }

  if (!hasAnyContent) return null;
  const combinedDeviation = deviation || (guideword || parameter ? deviationName(guideword, parameter) : '');
  if (!cause) warnings.push(`Row ${sourceRow}: blank cause cell.`);

  const row: PlannedCauseRow = {
    sourceRow,
    cause,
    consequence,
    safeguards,
    recommendations,
    values,
    createAction: { do: 'addScenario', deviation: deviationId, after: afterScenarioId, cause },
    warnings,
  };
  if (combinedDeviation) row.deviation = combinedDeviation;
  if (nodeName) row.nodeName = nodeName;
  if (nodeIntent) row.nodeIntent = nodeIntent;
  return row;
}

/**
 * Builds the follow-up `Action[]` (`setText`, `setValues`, `addItem`) for a single
 * planned cause row once its scenario ID is known.
 */
export function buildCauseActions(row: PlannedCauseRow, scenarioId: string): Action[] {
  const actions: Action[] = [];
  if (row.consequence) {
    actions.push({ do: 'setText', id: scenarioId, field: 'detail', value: row.consequence });
  }
  if (Object.keys(row.values).length > 0) {
    actions.push({ do: 'setValues', id: scenarioId, values: { ...row.values } });
  }
  for (const text of row.safeguards) {
    actions.push({ do: 'addItem', scenario: scenarioId, kind: 'safeguard', text });
  }
  for (const text of row.recommendations) {
    actions.push({ do: 'addItem', scenario: scenarioId, kind: 'recommendation', text });
  }
  return actions;
}

/**
 * Plans pasting a TSV/CSV block of causes into a single deviation.
 * Detects optional header rows (matching built-in aliases and custom columns),
 * splits multi-line safeguard/recommendation cells into separate `addItem` actions,
 * and returns both a structured preview list and concrete `Action[]` builders.
 */
export function planCausePaste(text: string, options: CausePasteOptions): CausePastePlan {
  const grid = parseClipboardGrid(text, {
    delimiter: options.delimiter,
    maxRows: options.maxRows,
    maxCells: options.maxCells,
  });
  const warnings: string[] = [];
  if (grid.truncated) {
    warnings.push(
      `Paste was capped at ${options.maxRows ?? MAX_PASTE_ROWS} rows / ${options.maxCells ?? MAX_PASTE_CELLS} cells.`,
    );
  }
  if (!grid.rows.length) {
    return {
      delimiter: grid.delimiter,
      hasHeader: false,
      headers: [],
      mappedColumns: [],
      rows: [],
      warnings,
      truncated: grid.truncated,
      totalRowsSeen: grid.totalRowsSeen,
      buildFollowUpActions: () => [],
      buildActions: () => [],
    };
  }

  const hasHeader = shouldTreatAsHeader(
    grid.rows[0]!,
    grid.rows.length,
    options.columns,
    options.hasHeader ?? 'auto',
  );
  const headers = hasHeader ? grid.rows[0]!.map((h) => h.trim()) : [];
  const mappedColumns = buildCauseMappings(grid.rows, options.columns, options.startColumnId ?? 'cause', hasHeader);

  const skipped = mappedColumns.filter((m) => m.kind === 'skip' && m.header);
  if (skipped.length > 0) {
    warnings.push(`Unmapped columns skipped: ${skipped.map((m) => m.header).join(', ')}.`);
  }

  const splitItems = options.splitItems ?? true;
  const startIndex = hasHeader ? 1 : 0;
  const rows: PlannedCauseRow[] = [];
  for (let i = startIndex; i < grid.rows.length; i++) {
    const parsed = parseRow(
      grid.rows[i]!,
      i + 1,
      mappedColumns,
      options.deviationId,
      options.afterScenarioId ?? null,
      splitItems,
      options.matrix,
    );
    if (parsed) rows.push(parsed);
  }

  const buildFollowUpActions = (rowIndex: number, scenarioId: string): Action[] => {
    const row = rows[rowIndex];
    return row ? buildCauseActions(row, scenarioId) : [];
  };

  const buildActions = (scenarioIds: readonly string[]): Action[] => {
    const actions: Action[] = [];
    for (let i = 0; i < rows.length; i++) {
      const scenarioId = scenarioIds[i];
      if (!scenarioId) continue;
      actions.push(...buildCauseActions(rows[i]!, scenarioId));
    }
    return actions;
  };

  return {
    delimiter: grid.delimiter,
    hasHeader,
    headers,
    mappedColumns,
    rows,
    warnings,
    truncated: grid.truncated,
    totalRowsSeen: grid.totalRowsSeen,
    buildFollowUpActions,
    buildActions,
  };
}

/**
 * Plans pasting a multi-deviation block into a single node.
 * Groups consecutive/matching deviations (carrying forward blank deviation cells
 * from merged Excel exports), matches existing deviations by `sameWording`, and
 * emits `addDeviation` actions only for new deviations.
 */
export function planNodePaste(text: string, options: NodePasteOptions): NodePastePlan {
  const grid = parseClipboardGrid(text, {
    delimiter: options.delimiter,
    maxRows: options.maxRows,
    maxCells: options.maxCells,
  });
  const warnings: string[] = [];
  if (grid.truncated) {
    warnings.push(
      `Paste was capped at ${options.maxRows ?? MAX_PASTE_ROWS} rows / ${options.maxCells ?? MAX_PASTE_CELLS} cells.`,
    );
  }
  if (!grid.rows.length) {
    return {
      delimiter: grid.delimiter,
      hasHeader: false,
      headers: [],
      mappedColumns: [],
      deviations: [],
      rows: [],
      warnings,
      truncated: grid.truncated,
      totalRowsSeen: grid.totalRowsSeen,
      buildDeviationActions: () => [],
      buildFollowUpActions: () => [],
      buildActions: () => [],
    };
  }

  const hasHeader = shouldTreatAsHeader(
    grid.rows[0]!,
    grid.rows.length,
    options.columns,
    options.hasHeader ?? 'auto',
  );
  const headers = hasHeader ? grid.rows[0]!.map((h) => h.trim()) : [];
  const mappedColumns = buildNodeMappings(grid.rows, options.columns, hasHeader);

  const skipped = mappedColumns.filter((m) => m.kind === 'skip' && m.header);
  if (skipped.length > 0) {
    warnings.push(`Unmapped columns skipped: ${skipped.map((m) => m.header).join(', ')}.`);
  }

  const existing = options.existingDeviations ?? [];
  const fallbackName = options.defaultDeviationName ?? 'General';
  const splitItems = options.splitItems ?? true;
  const rows: PlannedCauseRow[] = [];
  const deviations: PlannedDeviation[] = [];
  const nodeNames = new Set<string>();
  let currentDeviation = '';
  let warnedDefault = false;

  const findOrAddDeviation = (name: string): PlannedDeviation => {
    const found = deviations.find((d) => sameWording(d.name, name));
    if (found) return found;
    const existingMatch = existing.find((d) => sameWording(d.text, name));
    const entry: PlannedDeviation = {
      name: existingMatch ? existingMatch.text : name,
      existingId: existingMatch ? existingMatch.id : null,
      createAction: existingMatch ? null : { do: 'addDeviation', node: options.nodeId, name },
      causes: [],
    };
    deviations.push(entry);
    return entry;
  };

  const startIndex = hasHeader ? 1 : 0;
  for (let i = startIndex; i < grid.rows.length; i++) {
    const parsed = parseRow(grid.rows[i]!, i + 1, mappedColumns, '', null, splitItems, options.matrix);
    if (!parsed) continue;
    if (parsed.nodeName) nodeNames.add(parsed.nodeName);

    if (parsed.deviation) {
      currentDeviation = parsed.deviation;
    } else if (!currentDeviation) {
      currentDeviation = fallbackName;
      if (!warnedDefault) {
        warnings.push(`Rows without a deviation were placed under "${fallbackName}".`);
        warnedDefault = true;
      }
    }

    const group = findOrAddDeviation(currentDeviation);
    parsed.deviation = group.name;
    parsed.createAction = { do: 'addScenario', deviation: group.existingId ?? group.name, after: null, cause: parsed.cause };
    group.causes.push(parsed);
    rows.push(parsed);
  }

  if (nodeNames.size > 1) {
    warnings.push(`Pasted rows reference multiple nodes (${[...nodeNames].join(', ')}); all will be added to this node.`);
  }

  const buildDeviationActions = (): Extract<Action, { do: 'addDeviation' }>[] =>
    deviations.flatMap((d) => (d.createAction ? [d.createAction] : []));

  const buildFollowUpActions = (rowIndex: number, scenarioId: string): Action[] => {
    const row = rows[rowIndex];
    return row ? buildCauseActions(row, scenarioId) : [];
  };

  const buildActions = (ids: {
    deviationId: (deviationName: string) => string;
    scenarioId: (rowIndex: number) => string;
  }): Action[] => {
    const actions: Action[] = [...buildDeviationActions()];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const devId = ids.deviationId(row.deviation ?? fallbackName);
      actions.push({ do: 'addScenario', deviation: devId, after: null, cause: row.cause });
      const scenarioId = ids.scenarioId(i);
      if (scenarioId) {
        actions.push(...buildCauseActions(row, scenarioId));
      }
    }
    return actions;
  };

  return {
    delimiter: grid.delimiter,
    hasHeader,
    headers,
    mappedColumns,
    deviations,
    rows,
    warnings,
    truncated: grid.truncated,
    totalRowsSeen: grid.totalRowsSeen,
    buildDeviationActions,
    buildFollowUpActions,
    buildActions,
  };
}
