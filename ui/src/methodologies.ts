// Study Mode options, non-HAZOP standard risk assessment methodologies (TRA/JSA,
// What-If, FMEA, SWIFT), Custom Methodology Builder helpers, and pure reducer for
// the `setup:methodologies` study record.
//
// Pure logic (no React, no Tauri), matching the planned Rust `setup:methodologies`
// record in `crates/hazwright-core/src/methodologies.rs`.
import { moved, newId, type Choice, type Width } from './columns';
import type { Entries, Entry } from './model';
import { ratingOf, ratingText, type Matrix, type Named } from './risk';

/** Record id in the study database (matches `setup:<name>` in `setup.rs`). */
export const METHODOLOGIES_ID = 'setup:methodologies';
export const METHODOLOGIES_NAME = 'methodologies';

// ---- Study Mode Options ----

export type StudyMode =
  | 'hazop-lopa'
  | 'hazop-only'
  | 'lopa-only'
  | 'pid-pha'
  | 'checklists-only'
  | 'bowtie-only'
  | 'risk-assessment';

export type AppModule =
  | 'hazop'
  | 'lopa'
  | 'pid'
  | 'bowtie'
  | 'methodologies'
  | 'registers'
  | 'quality'
  | 'governance'
  | 'report'
  | 'setup';

export type StudyModeInfo = {
  id: StudyMode;
  label: string;
  shortLabel: string;
  description: string;
  defaultView: AppModule;
};

export const STUDY_MODES: StudyModeInfo[] = [
  {
    id: 'hazop-lopa',
    label: 'HAZOP + LOPA',
    shortLabel: 'HAZOP + LOPA',
    description: 'Full process hazard analysis with HAZOP worksheets, LOPA sheets, P&IDs, Bow-Tie, and risk assessments.',
    defaultView: 'hazop',
  },
  {
    id: 'hazop-only',
    label: 'HAZOP Only',
    shortLabel: 'HAZOP',
    description: 'Focused HAZOP workshop without LOPA or non-HAZOP methodology tabs.',
    defaultView: 'hazop',
  },
  {
    id: 'lopa-only',
    label: 'LOPA Only',
    shortLabel: 'LOPA',
    description: 'Standalone Layer of Protection Analysis; opens directly to LOPA sheets and hides HAZOP.',
    defaultView: 'lopa',
  },
  {
    id: 'pid-pha',
    label: 'P&ID-Led PHA',
    shortLabel: 'P&ID PHA',
    description: 'Start from P&ID drawings and node markup with full HAZOP, LOPA, and risk tools.',
    defaultView: 'pid',
  },
  {
    id: 'checklists-only',
    label: 'Checklists Only',
    shortLabel: 'Checklists',
    description: 'Compliance and safety checklist reviews (e.g., OSHA 1910.119(e)) without HAZOP or LOPA.',
    defaultView: 'governance',
  },
  {
    id: 'bowtie-only',
    label: 'Bow-Tie Only',
    shortLabel: 'Bow-Tie',
    description: 'Barrier-based Bow-Tie risk visualization without HAZOP or LOPA worksheets.',
    defaultView: 'bowtie',
  },
  {
    id: 'risk-assessment',
    label: 'Risk Assessment (Non-HAZOP)',
    shortLabel: 'Risk Assessment',
    description: 'TRA / JSA, What-If, FMEA, SWIFT, or custom risk assessment methods without HAZOP or LOPA.',
    defaultView: 'methodologies',
  },
];

export type EnabledModules = {
  mode: StudyMode;
  defaultView: AppModule;
  /** Ordered list of visible top-level views for this mode. */
  views: AppModule[];
  hazop: boolean;
  lopa: boolean;
  pid: boolean;
  bowtie: boolean;
  methodologies: boolean;
  checklists: boolean;
  registers: boolean;
  quality: boolean;
  governance: boolean;
  report: boolean;
  setup: boolean;
};

/**
 * Returns which views and modules should be shown for a given `StudyMode`.
 * Used by NewStudy and App to show only the views the user chose.
 */
export function enabledModules(mode: StudyMode = 'hazop-lopa'): EnabledModules {
  const base = {
    mode,
    hazop: false,
    lopa: false,
    pid: false,
    bowtie: false,
    methodologies: false,
    checklists: false,
    registers: true,
    quality: false,
    governance: true,
    report: true,
    setup: true,
  };

  let flags: Omit<EnabledModules, 'defaultView' | 'views'>;
  let defaultView: AppModule;

  switch (mode) {
    case 'hazop-only':
      defaultView = 'hazop';
      flags = { ...base, hazop: true, pid: true, bowtie: true, checklists: true, quality: true };
      break;
    case 'lopa-only':
      defaultView = 'lopa';
      flags = { ...base, lopa: true };
      break;
    case 'pid-pha':
      defaultView = 'pid';
      flags = {
        ...base,
        hazop: true,
        lopa: true,
        pid: true,
        bowtie: true,
        methodologies: true,
        checklists: true,
        quality: true,
      };
      break;
    case 'checklists-only':
      defaultView = 'governance';
      flags = { ...base, checklists: true };
      break;
    case 'bowtie-only':
      defaultView = 'bowtie';
      flags = { ...base, bowtie: true };
      break;
    case 'risk-assessment':
      defaultView = 'methodologies';
      flags = { ...base, methodologies: true };
      break;
    case 'hazop-lopa':
    default:
      defaultView = 'hazop';
      flags = {
        ...base,
        mode: 'hazop-lopa',
        hazop: true,
        lopa: true,
        pid: true,
        bowtie: true,
        methodologies: true,
        checklists: true,
        quality: true,
      };
      break;
  }

  const order: AppModule[] = [
    'hazop',
    'lopa',
    'pid',
    'bowtie',
    'methodologies',
    'registers',
    'quality',
    'governance',
    'report',
    'setup',
  ];
  const views = order.filter((m) => flags[m]);

  return { ...flags, defaultView, views };
}

export function isModuleEnabled(mode: StudyMode, module: AppModule): boolean {
  return enabledModules(mode)[module];
}

// ---- Non-HAZOP Methodology Schema & Data ----

export type MethodCode = 'tra' | 'what-if' | 'fmea' | 'swift' | 'custom';

export type MethodColumnType = 'text' | 'list' | 'number' | 'risk' | 'controls' | 'actions' | 'rpn';

export const METHOD_COLUMN_TYPE_LABELS: Record<MethodColumnType, string> = {
  text: 'Text',
  list: 'Pick list',
  number: 'Number',
  risk: 'Risk rating',
  controls: 'Controls / Safeguards',
  actions: 'Actions / Recommendations',
  rpn: 'Auto RPN (S×O×D)',
};

export const METHOD_CODE_LABELS: Record<MethodCode, string> = {
  tra: 'TRA / JSA',
  'what-if': 'What-If',
  fmea: 'FMEA',
  swift: 'SWIFT',
  custom: 'Custom',
};

export type RpnFactor = 'severity' | 'occurrence' | 'detection';

export type MethodColumn = {
  id: string;
  name: string;
  type: MethodColumnType;
  width: Width;
  choices?: Choice[];
  stageId?: string;
  required?: boolean;
  min?: number;
  max?: number;
  rpnFactor?: RpnFactor;
};

export type MethodologySchema = {
  id: string;
  name: string;
  code: MethodCode;
  description: string;
  groupLabel: string;
  itemLabel: string;
  columns: MethodColumn[];
  useRpn?: boolean;
};

export type AssessmentRow = {
  id: string;
  /** Cell values keyed by `MethodColumn.id`. Multi-line items (`controls`, `actions`) are newline-separated. */
  cells: Record<string, string>;
  /**
   * Risk matrix values keyed by Hazwright risk keys (`risk.<stageId>.l`, `risk.<stageId>.s.<categoryId>`).
   * Directly compatible with `ratingOf(matrix, { values: row.riskValues }, stageId)`.
   */
  riskValues: Record<string, string>;
};

export type AssessmentGroup = {
  id: string;
  name: string;
  description: string;
  rows: AssessmentRow[];
};

export type RiskAssessment = {
  id: string;
  title: string;
  schema: MethodologySchema;
  groups: AssessmentGroup[];
  createdAt: string;
  updatedAt: string;
};

export type MethodologiesData = {
  studyMode?: StudyMode;
  assessments: RiskAssessment[];
};

// ---- 4 Built-in Standard Methodologies ----

export const STANDARD_METHODOLOGIES: MethodologySchema[] = [
  {
    id: 'std:tra',
    name: 'Task-Based Risk Assessment (TRA / JSA)',
    code: 'tra',
    description: 'Break a job into sequential steps, identify hazards and consequences, evaluate risk before and after controls, and assign owners.',
    groupLabel: 'Task',
    itemLabel: 'Step',
    columns: [
      { id: 'step', name: 'Job Step', type: 'text', width: 'normal', required: true },
      { id: 'hazard', name: 'Hazard', type: 'text', width: 'normal', required: true },
      { id: 'consequence', name: 'Potential Consequence', type: 'text', width: 'wide' },
      { id: 'initial-risk', name: 'Initial Risk', type: 'risk', width: 'narrow', stageId: 'before' },
      { id: 'controls', name: 'Existing Controls', type: 'controls', width: 'wide' },
      { id: 'residual-risk', name: 'Residual Risk', type: 'risk', width: 'narrow', stageId: 'after' },
      { id: 'action', name: 'Action Required', type: 'actions', width: 'wide' },
      { id: 'owner', name: 'Owner', type: 'text', width: 'narrow' },
    ],
  },
  {
    id: 'std:what-if',
    name: 'What-If Analysis',
    code: 'what-if',
    description: 'Structured brainstorming using "What if..." questions across areas or systems to uncover hazards, safeguards, and recommendations.',
    groupLabel: 'Area',
    itemLabel: 'What-If Question',
    columns: [
      { id: 'question', name: 'What-If Question', type: 'text', width: 'wide', required: true },
      { id: 'consequence', name: 'Potential Consequence', type: 'text', width: 'wide' },
      { id: 'initial-risk', name: 'Initial Risk', type: 'risk', width: 'narrow', stageId: 'before' },
      { id: 'safeguards', name: 'Existing Safeguards', type: 'controls', width: 'wide' },
      { id: 'residual-risk', name: 'Residual Risk', type: 'risk', width: 'narrow', stageId: 'after' },
      { id: 'recommendations', name: 'Recommendations', type: 'actions', width: 'wide' },
    ],
  },
  {
    id: 'std:fmea',
    name: 'FMEA (Failure Mode & Effects Analysis)',
    code: 'fmea',
    description: 'Component-level reliability and hazard analysis scoring Severity, Occurrence, and Detection (1–10) with live RPN calculation.',
    groupLabel: 'Subsystem',
    itemLabel: 'Component',
    useRpn: true,
    columns: [
      { id: 'component', name: 'Component / Function', type: 'text', width: 'normal', required: true },
      { id: 'failure-mode', name: 'Failure Mode', type: 'text', width: 'normal', required: true },
      { id: 'effect', name: 'Effect of Failure', type: 'text', width: 'wide' },
      {
        id: 'severity',
        name: 'Severity (1–10)',
        type: 'number',
        width: 'narrow',
        min: 1,
        max: 10,
        rpnFactor: 'severity',
      },
      { id: 'cause', name: 'Cause', type: 'text', width: 'normal' },
      {
        id: 'occurrence',
        name: 'Occurrence (1–10)',
        type: 'number',
        width: 'narrow',
        min: 1,
        max: 10,
        rpnFactor: 'occurrence',
      },
      { id: 'controls', name: 'Current Controls', type: 'controls', width: 'wide' },
      {
        id: 'detection',
        name: 'Detection (1–10)',
        type: 'number',
        width: 'narrow',
        min: 1,
        max: 10,
        rpnFactor: 'detection',
      },
      { id: 'rpn', name: 'RPN', type: 'rpn', width: 'narrow' },
      { id: 'action', name: 'Recommended Action', type: 'actions', width: 'wide' },
    ],
  },
  {
    id: 'std:swift',
    name: 'SWIFT (Structured What-If Technique)',
    code: 'swift',
    description: 'High-level, systems-oriented structured What-If workshop using checklist prompts and guidewords.',
    groupLabel: 'System',
    itemLabel: 'Prompt',
    columns: [
      {
        id: 'prompt',
        name: 'Guideword / Prompt',
        type: 'list',
        width: 'normal',
        required: true,
        choices: [
          { id: 'swift-material', name: 'Material / chemical hazards' },
          { id: 'swift-external', name: 'External events & environment' },
          { id: 'swift-human', name: 'Operating & human error' },
          { id: 'swift-utility', name: 'Utility / service failure' },
          { id: 'swift-equipment', name: 'Equipment / mechanical failure' },
          { id: 'swift-control', name: 'Instrumentation & control failure' },
          { id: 'swift-maintenance', name: 'Maintenance & inspection' },
          { id: 'swift-emergency', name: 'Emergency response & shutdown' },
        ],
      },
      { id: 'scenario', name: 'Hazard Scenario', type: 'text', width: 'wide', required: true },
      { id: 'controls', name: 'Existing Controls', type: 'controls', width: 'wide' },
      { id: 'risk', name: 'Risk Rating', type: 'risk', width: 'narrow', stageId: 'after' },
      { id: 'actions', name: 'Follow-up Actions', type: 'actions', width: 'wide' },
    ],
  },
];

export function standardMethodology(code: Exclude<MethodCode, 'custom'>): MethodologySchema {
  const found = STANDARD_METHODOLOGIES.find((m) => m.code === code) ?? STANDARD_METHODOLOGIES[0]!;
  return cloneSchemaKeepCode(found);
}

function cloneSchemaKeepCode(schema: MethodologySchema): MethodologySchema {
  return {
    ...schema,
    columns: schema.columns.map((c) => ({
      ...c,
      choices: c.choices ? c.choices.map((ch) => ({ ...ch })) : undefined,
    })),
  };
}

// ---- Reading from `Entries` ----

export const EMPTY_METHODOLOGIES: MethodologiesData = {
  studyMode: 'hazop-lopa',
  assessments: [],
};

const readCache = new WeakMap<Entry, MethodologiesData>();

/** Reads the `setup:methodologies` record from study entries (cached per Entry reference). */
export function methodologiesOf(entries: Entries): MethodologiesData {
  const entry = entries.get(METHODOLOGIES_ID);
  if (!entry) return EMPTY_METHODOLOGIES;
  let cached = readCache.get(entry);
  if (!cached) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<MethodologiesData>;
      if (parsed && typeof parsed === 'object') {
        cached = {
          studyMode: isValidStudyMode(parsed.studyMode) ? parsed.studyMode : 'hazop-lopa',
          assessments: Array.isArray(parsed.assessments) ? parsed.assessments : [],
        };
      } else {
        cached = EMPTY_METHODOLOGIES;
      }
    } catch {
      cached = EMPTY_METHODOLOGIES;
    }
    readCache.set(entry, cached);
  }
  return cached;
}

export function studyModeOf(entries: Entries): StudyMode {
  return methodologiesOf(entries).studyMode ?? 'hazop-lopa';
}

export function isValidStudyMode(value: unknown): value is StudyMode {
  return typeof value === 'string' && STUDY_MODES.some((m) => m.id === value);
}

// ---- FMEA RPN & Risk Matrix Helpers ----

export type RpnBand = 'none' | 'low' | 'medium' | 'high' | 'critical';

function findRpnColumnId(schema: MethodologySchema, factor: RpnFactor): string | undefined {
  const explicit = schema.columns.find((c) => c.rpnFactor === factor);
  if (explicit) return explicit.id;
  const byId = schema.columns.find((c) => c.id === factor);
  return byId?.id;
}

function parsePositiveNumber(raw: string | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Computes S × O × D for a row in an RPN-enabled schema, or `null` if incomplete. */
export function computeRpn(schema: MethodologySchema, row: AssessmentRow): number | null {
  const sCol = findRpnColumnId(schema, 'severity');
  const oCol = findRpnColumnId(schema, 'occurrence');
  const dCol = findRpnColumnId(schema, 'detection');
  if (!sCol || !oCol || !dCol) return null;
  const s = parsePositiveNumber(row.cells[sCol]);
  const o = parsePositiveNumber(row.cells[oCol]);
  const d = parsePositiveNumber(row.cells[dCol]);
  if (s === null || o === null || d === null) return null;
  return Math.round(s * o * d * 100) / 100;
}

/** Categorizes an RPN score into visual severity bands. */
export function rpnBand(rpn: number | null): RpnBand {
  if (rpn === null) return 'none';
  if (rpn >= 200) return 'critical';
  if (rpn >= 100) return 'high';
  if (rpn >= 50) return 'medium';
  return 'low';
}

/** Resolves the matrix stage for a `risk` column, falling back cleanly if the stage id is custom. */
export function resolveRiskStage(matrix: Matrix, column: MethodColumn): Named {
  const wanted = column.stageId;
  if (wanted) {
    const match = matrix.stages.find((s) => s.id === wanted);
    return match ? { id: match.id, name: column.name || match.name } : { id: wanted, name: column.name };
  }
  const first = matrix.stages[0];
  return first ? { id: first.id, name: column.name || first.name } : { id: column.id, name: column.name };
}

/** Returns a human-readable string for any cell in a row (used by search, CSV export, summaries). */
export function cellDisplayText(schema: MethodologySchema, column: MethodColumn, row: AssessmentRow, matrix: Matrix): string {
  if (column.type === 'rpn') {
    const rpn = computeRpn(schema, row);
    return rpn === null ? '' : String(rpn);
  }
  if (column.type === 'risk') {
    const stage = resolveRiskStage(matrix, column);
    const rating = ratingOf(matrix, { values: row.riskValues }, stage.id);
    return ratingText(rating);
  }
  const raw = row.cells[column.id] ?? '';
  if (column.type === 'list') {
    const choice = column.choices?.find((c) => c.id === raw);
    return choice ? choice.name : raw;
  }
  return raw;
}

// ---- Factory Helpers ----

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function newRow(cells: Record<string, string> = {}, riskValues: Record<string, string> = {}): AssessmentRow {
  return {
    id: newId(),
    cells: { ...cells },
    riskValues: { ...riskValues },
  };
}

export function newGroup(name: string, description = '', withStarterRow = true): AssessmentGroup {
  return {
    id: newId(),
    name,
    description,
    rows: withStarterRow ? [newRow()] : [],
  };
}

export function newAssessmentFromSchema(schema: MethodologySchema, title?: string): RiskAssessment {
  const now = todayIsoDate();
  const cloned = cloneSchemaKeepCode(schema);
  return {
    id: newId(),
    title: title?.trim() || cloned.name,
    schema: cloned,
    groups: [newGroup(`${cloned.groupLabel} 1`)],
    createdAt: now,
    updatedAt: now,
  };
}

export function newAssessmentFromStandard(code: Exclude<MethodCode, 'custom'>, title?: string): RiskAssessment {
  return newAssessmentFromSchema(standardMethodology(code), title);
}

// ---- Custom Methodology Builder Helpers ----

export function createCustomSchema(name = 'Custom Risk Assessment'): MethodologySchema {
  return {
    id: newId(),
    name: name.trim() || 'Custom Risk Assessment',
    code: 'custom',
    description: 'User-defined non-HAZOP risk assessment methodology.',
    groupLabel: 'Area',
    itemLabel: 'Item',
    columns: [
      { id: newId(), name: 'Hazard / Scenario', type: 'text', width: 'wide', required: true },
      { id: newId(), name: 'Consequence', type: 'text', width: 'wide' },
      { id: newId(), name: 'Existing Controls', type: 'controls', width: 'wide' },
      { id: newId(), name: 'Risk Rating', type: 'risk', width: 'narrow', stageId: 'after' },
      { id: newId(), name: 'Actions', type: 'actions', width: 'wide' },
    ],
  };
}

/** Clones any schema (standard or custom) into a new editable custom schema with fresh IDs. */
export function cloneSchema(schema: MethodologySchema, newName?: string): MethodologySchema {
  return {
    ...schema,
    id: newId(),
    name: newName?.trim() || `${schema.name} (Custom)`,
    code: 'custom',
    columns: schema.columns.map((c) => ({
      ...c,
      id: newId(),
      choices: c.choices ? c.choices.map((ch) => ({ id: newId(), name: ch.name })) : undefined,
    })),
  };
}

export function addSchemaColumn(
  schema: MethodologySchema,
  column: Omit<MethodColumn, 'id' | 'width'> & { id?: string; width?: Width },
): MethodologySchema {
  const nextCol: MethodColumn = {
    id: column.id ?? newId(),
    name: column.name.trim() || 'New Column',
    type: column.type,
    width: column.width ?? (column.type === 'risk' || column.type === 'number' || column.type === 'rpn' ? 'narrow' : 'normal'),
    ...(column.choices ? { choices: column.choices } : {}),
    ...(column.stageId ? { stageId: column.stageId } : {}),
    ...(column.required !== undefined ? { required: column.required } : {}),
    ...(column.min !== undefined ? { min: column.min } : {}),
    ...(column.max !== undefined ? { max: column.max } : {}),
    ...(column.rpnFactor ? { rpnFactor: column.rpnFactor } : {}),
  };
  const useRpn = schema.useRpn || nextCol.type === 'rpn';
  return {
    ...schema,
    useRpn,
    columns: [...schema.columns, nextCol],
  };
}

export function updateSchemaColumn(
  schema: MethodologySchema,
  columnId: string,
  patch: Partial<Omit<MethodColumn, 'id'>>,
): MethodologySchema {
  const columns = schema.columns.map((col) => (col.id === columnId ? { ...col, ...patch } : col));
  const hasRpn = columns.some((c) => c.type === 'rpn');
  return {
    ...schema,
    useRpn: patch.type === 'rpn' ? true : schema.useRpn && hasRpn,
    columns,
  };
}

export function removeSchemaColumn(schema: MethodologySchema, columnId: string): MethodologySchema {
  const columns = schema.columns.filter((c) => c.id !== columnId);
  return {
    ...schema,
    useRpn: schema.useRpn ? columns.some((c) => c.type === 'rpn') : false,
    columns,
  };
}

export function reorderSchemaColumn(schema: MethodologySchema, fromIndex: number, by: number): MethodologySchema {
  if (fromIndex < 0 || fromIndex >= schema.columns.length) return schema;
  return {
    ...schema,
    columns: moved(schema.columns, fromIndex, by),
  };
}

export function updateSchemaLabels(
  schema: MethodologySchema,
  patch: Partial<Pick<MethodologySchema, 'name' | 'description' | 'groupLabel' | 'itemLabel' | 'useRpn'>>,
): MethodologySchema {
  return {
    ...schema,
    ...patch,
  };
}

// ---- .hazmethod Template Export / Import ----

export type HazmethodTemplate = {
  format: 'hazwright-method';
  version: 1;
  exportedAt: string;
  schema: MethodologySchema;
};

const VALID_COLUMN_TYPES = new Set<MethodColumnType>(['text', 'list', 'number', 'risk', 'controls', 'actions', 'rpn']);
const VALID_WIDTHS = new Set<Width>(['narrow', 'normal', 'wide']);
const VALID_CODES = new Set<MethodCode>(['tra', 'what-if', 'fmea', 'swift', 'custom']);
const VALID_RPN_FACTORS = new Set<RpnFactor>(['severity', 'occurrence', 'detection']);

export function exportMethodTemplate(schema: MethodologySchema): string {
  const payload: HazmethodTemplate = {
    format: 'hazwright-method',
    version: 1,
    exportedAt: new Date().toISOString(),
    schema: cloneSchemaKeepCode(schema),
  };
  return JSON.stringify(payload, null, 2);
}

export type ParseTemplateResult =
  | { ok: true; schema: MethodologySchema }
  | { ok: false; error: string };

export function parseMethodTemplate(raw: string): ParseTemplateResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Invalid JSON in .hazmethod template.' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Template must be a JSON object.' };
  }
  const obj = parsed as Record<string, unknown>;
  // Accept either wrapped HazmethodTemplate or a bare MethodologySchema
  const candidate = (obj.format === 'hazwright-method' ? obj.schema : obj) as Record<string, unknown> | undefined;
  if (!candidate || typeof candidate !== 'object') {
    return { ok: false, error: 'Template is missing a schema object.' };
  }
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!name) {
    return { ok: false, error: 'Methodology schema requires a non-empty name.' };
  }
  if (!Array.isArray(candidate.columns) || candidate.columns.length === 0) {
    return { ok: false, error: 'Methodology schema must define at least one column.' };
  }

  const columns: MethodColumn[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < candidate.columns.length; i++) {
    const c = candidate.columns[i] as Record<string, unknown> | undefined;
    if (!c || typeof c !== 'object') {
      return { ok: false, error: `Column ${i + 1} is not a valid object.` };
    }
    const colName = typeof c.name === 'string' ? c.name.trim() : '';
    if (!colName) {
      return { ok: false, error: `Column ${i + 1} requires a non-empty name.` };
    }
    const colType = c.type as MethodColumnType;
    if (!VALID_COLUMN_TYPES.has(colType)) {
      return { ok: false, error: `Column "${colName}" has unsupported type "${String(c.type)}".` };
    }
    const width: Width = VALID_WIDTHS.has(c.width as Width) ? (c.width as Width) : 'normal';
    let id = typeof c.id === 'string' && c.id.trim() ? c.id.trim() : newId();
    if (seenIds.has(id)) id = newId();
    seenIds.add(id);

    const choices: Choice[] | undefined = Array.isArray(c.choices)
      ? c.choices
          .filter((ch): ch is Record<string, unknown> => Boolean(ch && typeof ch === 'object'))
          .map((ch) => ({
            id: typeof ch.id === 'string' && ch.id.trim() ? ch.id.trim() : newId(),
            name: typeof ch.name === 'string' ? ch.name.trim() : '',
          }))
          .filter((ch) => ch.name.length > 0)
      : undefined;

    columns.push({
      id,
      name: colName,
      type: colType,
      width,
      ...(choices && choices.length > 0 ? { choices } : {}),
      ...(typeof c.stageId === 'string' && c.stageId.trim() ? { stageId: c.stageId.trim() } : {}),
      ...(typeof c.required === 'boolean' ? { required: c.required } : {}),
      ...(typeof c.min === 'number' && Number.isFinite(c.min) ? { min: c.min } : {}),
      ...(typeof c.max === 'number' && Number.isFinite(c.max) ? { max: c.max } : {}),
      ...(VALID_RPN_FACTORS.has(c.rpnFactor as RpnFactor) ? { rpnFactor: c.rpnFactor as RpnFactor } : {}),
    });
  }

  const code: MethodCode = VALID_CODES.has(candidate.code as MethodCode) ? (candidate.code as MethodCode) : 'custom';
  const schema: MethodologySchema = {
    id: typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : newId(),
    name,
    code,
    description: typeof candidate.description === 'string' ? candidate.description : '',
    groupLabel: typeof candidate.groupLabel === 'string' && candidate.groupLabel.trim() ? candidate.groupLabel.trim() : 'Group',
    itemLabel: typeof candidate.itemLabel === 'string' && candidate.itemLabel.trim() ? candidate.itemLabel.trim() : 'Item',
    columns,
    useRpn: Boolean(candidate.useRpn) || columns.some((c) => c.type === 'rpn'),
  };

  return { ok: true, schema };
}

// ---- Pure Reducer (maps 1:1 to Rust `MethodologyEdit`) ----

export type MethodologyEdit =
  | { change: 'setStudyMode'; mode: StudyMode }
  | { change: 'addAssessment'; assessment: RiskAssessment }
  | { change: 'removeAssessment'; id: string }
  | { change: 'renameAssessment'; id: string; title: string }
  | { change: 'updateSchema'; assessmentId: string; schema: MethodologySchema }
  | { change: 'addGroup'; assessmentId: string; group: AssessmentGroup }
  | { change: 'updateGroup'; assessmentId: string; groupId: string; patch: { name?: string; description?: string } }
  | { change: 'removeGroup'; assessmentId: string; groupId: string }
  | { change: 'reorderGroup'; assessmentId: string; groupId: string; toIndex: number }
  | { change: 'addRow'; assessmentId: string; groupId: string; row: AssessmentRow; atIndex?: number }
  | { change: 'updateRow'; assessmentId: string; groupId: string; rowId: string; cells: Record<string, string> }
  | { change: 'setCell'; assessmentId: string; groupId: string; rowId: string; columnId: string; value: string }
  | { change: 'setRiskValues'; assessmentId: string; groupId: string; rowId: string; values: Record<string, string> }
  | { change: 'removeRow'; assessmentId: string; groupId: string; rowId: string }
  | { change: 'reorderRow'; assessmentId: string; groupId: string; rowId: string; toIndex: number };

function mapAssessment(
  data: MethodologiesData,
  assessmentId: string,
  fn: (assessment: RiskAssessment) => RiskAssessment,
): MethodologiesData {
  let changed = false;
  const now = todayIsoDate();
  const assessments = data.assessments.map((a) => {
    if (a.id !== assessmentId) return a;
    const next = fn(a);
    if (next === a) return a;
    changed = true;
    return { ...next, updatedAt: now };
  });
  return changed ? { ...data, assessments } : data;
}

function mapGroup(
  assessment: RiskAssessment,
  groupId: string,
  fn: (group: AssessmentGroup) => AssessmentGroup,
): RiskAssessment {
  let changed = false;
  const groups = assessment.groups.map((g) => {
    if (g.id !== groupId) return g;
    const next = fn(g);
    if (next === g) return g;
    changed = true;
    return next;
  });
  return changed ? { ...assessment, groups } : assessment;
}

function moveToIndex<T>(list: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex < 0 || fromIndex >= list.length) return list;
  const clamped = Math.max(0, Math.min(list.length - 1, toIndex));
  if (fromIndex === clamped) return list;
  const next = [...list];
  const [item] = next.splice(fromIndex, 1);
  next.splice(clamped, 0, item!);
  return next;
}

/** Pure state transition for `MethodologiesData`. */
export function applyMethodologyEdit(data: MethodologiesData, edit: MethodologyEdit): MethodologiesData {
  switch (edit.change) {
    case 'setStudyMode':
      return { ...data, studyMode: edit.mode };

    case 'addAssessment':
      return { ...data, assessments: [...data.assessments, edit.assessment] };

    case 'removeAssessment':
      return { ...data, assessments: data.assessments.filter((a) => a.id !== edit.id) };

    case 'renameAssessment':
      return mapAssessment(data, edit.id, (a) => ({
        ...a,
        title: edit.title.trim() || a.title,
      }));

    case 'updateSchema':
      return mapAssessment(data, edit.assessmentId, (a) => ({
        ...a,
        schema: cloneSchemaKeepCode(edit.schema),
      }));

    case 'addGroup':
      return mapAssessment(data, edit.assessmentId, (a) => ({
        ...a,
        groups: [...a.groups, edit.group],
      }));

    case 'updateGroup':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => ({
          ...g,
          ...(edit.patch.name !== undefined ? { name: edit.patch.name } : {}),
          ...(edit.patch.description !== undefined ? { description: edit.patch.description } : {}),
        })),
      );

    case 'removeGroup':
      return mapAssessment(data, edit.assessmentId, (a) => ({
        ...a,
        groups: a.groups.filter((g) => g.id !== edit.groupId),
      }));

    case 'reorderGroup':
      return mapAssessment(data, edit.assessmentId, (a) => {
        const from = a.groups.findIndex((g) => g.id === edit.groupId);
        const groups = moveToIndex(a.groups, from, edit.toIndex);
        return groups === a.groups ? a : { ...a, groups };
      });

    case 'addRow':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => {
          const rows = [...g.rows];
          if (edit.atIndex !== undefined && edit.atIndex >= 0 && edit.atIndex <= rows.length) {
            rows.splice(edit.atIndex, 0, edit.row);
          } else {
            rows.push(edit.row);
          }
          return { ...g, rows };
        }),
      );

    case 'updateRow':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => ({
          ...g,
          rows: g.rows.map((r) => (r.id === edit.rowId ? { ...r, cells: { ...r.cells, ...edit.cells } } : r)),
        })),
      );

    case 'setCell':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => ({
          ...g,
          rows: g.rows.map((r) =>
            r.id === edit.rowId ? { ...r, cells: { ...r.cells, [edit.columnId]: edit.value } } : r,
          ),
        })),
      );

    case 'setRiskValues':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => ({
          ...g,
          rows: g.rows.map((r) => {
            if (r.id !== edit.rowId) return r;
            const nextRisk = { ...r.riskValues };
            for (const [k, v] of Object.entries(edit.values)) {
              if (v === '') delete nextRisk[k];
              else nextRisk[k] = v;
            }
            return { ...r, riskValues: nextRisk };
          }),
        })),
      );

    case 'removeRow':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => ({
          ...g,
          rows: g.rows.filter((r) => r.id !== edit.rowId),
        })),
      );

    case 'reorderRow':
      return mapAssessment(data, edit.assessmentId, (a) =>
        mapGroup(a, edit.groupId, (g) => {
          const from = g.rows.findIndex((r) => r.id === edit.rowId);
          const rows = moveToIndex(g.rows, from, edit.toIndex);
          return rows === g.rows ? g : { ...g, rows };
        }),
      );
  }
}

// ---- Filtering, Stats, and CSV Export ----

/** Filters an assessment's groups/rows by a free-text query across group names, cells, risk ratings, and RPN. */
export function filterAssessmentGroups(
  assessment: RiskAssessment,
  query: string,
  matrix: Matrix,
): AssessmentGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return assessment.groups;
  const result: AssessmentGroup[] = [];
  for (const group of assessment.groups) {
    if (group.name.toLowerCase().includes(q) || group.description.toLowerCase().includes(q)) {
      result.push(group);
      continue;
    }
    const matchingRows = group.rows.filter((row) =>
      assessment.schema.columns.some((col) => cellDisplayText(assessment.schema, col, row, matrix).toLowerCase().includes(q)),
    );
    if (matchingRows.length > 0) {
      result.push({ ...group, rows: matchingRows });
    }
  }
  return result;
}

export type AssessmentStats = {
  groupCount: number;
  rowCount: number;
  ratedRowCount: number;
  maxRpn: number | null;
};

export function assessmentStats(assessment: RiskAssessment, matrix: Matrix): AssessmentStats {
  const riskCols = assessment.schema.columns.filter((c) => c.type === 'risk');
  let rowCount = 0;
  let ratedRowCount = 0;
  let maxRpn: number | null = null;

  for (const group of assessment.groups) {
    for (const row of group.rows) {
      rowCount++;
      if (
        riskCols.some((col) => {
          const stage = resolveRiskStage(matrix, col);
          return Boolean(ratingOf(matrix, { values: row.riskValues }, stage.id).worst);
        })
      ) {
        ratedRowCount++;
      }
      if (assessment.schema.useRpn) {
        const rpn = computeRpn(assessment.schema, row);
        if (rpn !== null && (maxRpn === null || rpn > maxRpn)) {
          maxRpn = rpn;
        }
      }
    }
  }

  return {
    groupCount: assessment.groups.length,
    rowCount,
    ratedRowCount,
    maxRpn,
  };
}

function escapeCsv(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Exports an assessment to RFC 4180 CSV with group name + all schema columns. */
export function assessmentToCsv(assessment: RiskAssessment, matrix: Matrix): string {
  const headers = [assessment.schema.groupLabel, ...assessment.schema.columns.map((c) => c.name)];
  const lines = [headers.map(escapeCsv).join(',')];

  for (const group of assessment.groups) {
    for (const row of group.rows) {
      const values = [
        group.name,
        ...assessment.schema.columns.map((col) => cellDisplayText(assessment.schema, col, row, matrix)),
      ];
      lines.push(values.map(escapeCsv).join(','));
    }
  }

  return lines.join('\r\n');
}
