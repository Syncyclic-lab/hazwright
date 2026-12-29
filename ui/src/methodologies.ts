import { moved, newId, type Choice, type Width } from './columns';
import type { Entries } from './model';
import { ratingOf, ratingText, type Matrix, type Named } from './risk';

export const METHODOLOGIES_ID = 'setup:methodologies';
export const METHODOLOGIES_NAME = 'methodologies';

export type StudyMode = 'hazop-lopa' | 'hazop-only' | 'lopa-only' | 'pid-pha' | 'checklists-only' | 'bowtie-only' | 'risk-assessment' | 'whatif-checklist' | 'dha';
export type AppModule = 'hazop' | 'lopa' | 'pid' | 'bowtie' | 'methodologies' | 'registers' | 'quality' | 'governance' | 'report' | 'setup';
export type StudyModeInfo = { id: StudyMode; label: string; shortLabel: string; description: string; defaultView: AppModule };

const sm = (id: StudyMode, label: string, shortLabel: string, defaultView: AppModule, description: string): StudyModeInfo => ({ id, label, shortLabel, description, defaultView });
export const STUDY_MODES: StudyModeInfo[] = [
  sm('hazop-lopa', 'HAZOP + LOPA', 'HAZOP + LOPA', 'hazop', 'Full process hazard analysis with HAZOP worksheets, LOPA sheets, P&IDs, Bow-Tie, and risk assessments.'),
  sm('hazop-only', 'HAZOP Only', 'HAZOP', 'hazop', 'Focused HAZOP workshop without LOPA or non-HAZOP methodology tabs.'),
  sm('lopa-only', 'LOPA Only', 'LOPA', 'lopa', 'Standalone Layer of Protection Analysis; opens directly to LOPA sheets and hides HAZOP.'),
  sm('pid-pha', 'P&ID-Led PHA', 'P&ID PHA', 'pid', 'Start from P&ID drawings and node markup with full HAZOP, LOPA, and risk tools.'),
  sm('checklists-only', 'Checklists Only', 'Checklists', 'governance', 'Compliance and safety checklist reviews (e.g., OSHA 1910.119(e)) without HAZOP or LOPA.'),
  sm('bowtie-only', 'Bow-Tie Only', 'Bow-Tie', 'bowtie', 'Barrier-based Bow-Tie risk visualization without HAZOP or LOPA worksheets.'),
  sm('risk-assessment', 'Risk Assessment (Non-HAZOP)', 'Risk Assessment', 'methodologies', 'TRA / JSA, What-If, FMEA, SWIFT, or custom risk assessment methods without HAZOP or LOPA.'),
  sm('whatif-checklist', 'What-If / Checklist', 'What-If / Checklist', 'methodologies', 'Combined What-If brainstorming and structured safety checklist analysis with risk ranking and recommendations.'),
  sm('dha', 'Dust Hazard Analysis (DHA — NFPA 652/660)', 'DHA (NFPA 652/660)', 'methodologies', 'NFPA 652 / NFPA 660 combustible dust hazard analysis covering the dust explosion pentagon, ignition controls, venting, isolation, and housekeeping.'),
];

export type EnabledModules = {
  mode: StudyMode; defaultView: AppModule; views: AppModule[];
  hazop: boolean; lopa: boolean; pid: boolean; bowtie: boolean; methodologies: boolean;
  checklists: boolean; registers: boolean; quality: boolean; governance: boolean; report: boolean; setup: boolean;
};

const ORDER: AppModule[] = ['hazop', 'lopa', 'pid', 'bowtie', 'methodologies', 'registers', 'quality', 'governance', 'report', 'setup'];
type FKey = keyof Omit<EnabledModules, 'mode' | 'defaultView' | 'views'>;
const FULL: FKey[] = ['hazop', 'lopa', 'pid', 'bowtie', 'methodologies', 'checklists', 'quality'];
const SPECS: Record<StudyMode, [AppModule, FKey[]]> = {
  'hazop-lopa': ['hazop', FULL], 'hazop-only': ['hazop', ['hazop', 'pid', 'bowtie', 'checklists', 'quality']],
  'lopa-only': ['lopa', ['lopa']], 'pid-pha': ['pid', FULL], 'checklists-only': ['governance', ['checklists']],
  'bowtie-only': ['bowtie', ['bowtie']], 'risk-assessment': ['methodologies', ['methodologies']],
  'whatif-checklist': ['methodologies', ['methodologies', 'checklists']], dha: ['methodologies', ['methodologies', 'checklists', 'pid']],
};

export function enabledModules(mode: StudyMode = 'hazop-lopa'): EnabledModules {
  const m: StudyMode = mode in SPECS ? mode : 'hazop-lopa', [defaultView, ex] = SPECS[m];
  const f = { mode: m, hazop: false, lopa: false, pid: false, bowtie: false, methodologies: false, checklists: false, registers: true, quality: false, governance: true, report: true, setup: true };
  for (const k of ex) f[k] = true;
  return { ...f, defaultView, views: ORDER.filter((v) => f[v]) };
}
export const isModuleEnabled = (mode: StudyMode, mod: AppModule): boolean => enabledModules(mode)[mod];

export type MethodCode = 'tra' | 'what-if' | 'whatif-checklist' | 'dha' | 'fmea' | 'swift' | 'custom';
export type MethodColumnType = 'text' | 'list' | 'number' | 'risk' | 'controls' | 'actions' | 'rpn';
export const METHOD_COLUMN_TYPE_LABELS: Record<MethodColumnType, string> = { text: 'Text', list: 'Pick list', number: 'Number', risk: 'Risk rating', controls: 'Controls / Safeguards', actions: 'Actions / Recommendations', rpn: 'Auto RPN (S×O×D)' };
export const METHOD_CODE_LABELS: Record<MethodCode, string> = { tra: 'TRA / JSA', 'what-if': 'What-If', 'whatif-checklist': 'What-If / Checklist', dha: 'DHA (NFPA 652/660)', fmea: 'FMEA', swift: 'SWIFT', custom: 'Custom' };

export type RpnFactor = 'severity' | 'occurrence' | 'detection';
export type MethodColumn = { id: string; name: string; type: MethodColumnType; width: Width; choices?: Choice[]; stageId?: string; required?: boolean; min?: number; max?: number; rpnFactor?: RpnFactor };
export type MethodologySchema = { id: string; name: string; code: MethodCode; description: string; groupLabel: string; itemLabel: string; columns: MethodColumn[]; useRpn?: boolean; starterRows?: Record<string, string>[] };
export type AssessmentRow = { id: string; cells: Record<string, string>; riskValues: Record<string, string> };
export type AssessmentGroup = { id: string; name: string; description: string; rows: AssessmentRow[] };
export type RiskAssessment = { id: string; title: string; schema: MethodologySchema; groups: AssessmentGroup[]; createdAt: string; updatedAt: string };
export type MethodologiesData = { studyMode?: StudyMode; assessments: RiskAssessment[] };

const col = (id: string, name: string, type: MethodColumnType, width: Width, extra: Partial<MethodColumn> = {}): MethodColumn => ({ id, name, type, width, ...extra });
const ch = (ps: [string, string][]): Choice[] => ps.map(([id, name]) => ({ id, name }));
const rowsOf = (ks: string[], ts: string[][]): Record<string, string>[] => ts.map((t) => Object.fromEntries(ks.map((k, i) => [k, t[i]!])));

export const STANDARD_METHODOLOGIES: MethodologySchema[] = [
  {
    id: 'std:tra', name: 'Task-Based Risk Assessment (TRA / JSA)', code: 'tra', groupLabel: 'Task', itemLabel: 'Step',
    description: 'Break a job into sequential steps, identify hazards and consequences, evaluate risk before and after controls, and assign owners.',
    columns: [col('step', 'Job Step', 'text', 'normal', { required: true }), col('hazard', 'Hazard', 'text', 'normal', { required: true }), col('consequence', 'Potential Consequence', 'text', 'wide'), col('initial-risk', 'Initial Risk', 'risk', 'narrow', { stageId: 'before' }), col('controls', 'Existing Controls', 'controls', 'wide'), col('residual-risk', 'Residual Risk', 'risk', 'narrow', { stageId: 'after' }), col('action', 'Action Required', 'actions', 'wide'), col('owner', 'Owner', 'text', 'narrow')],
  },
  {
    id: 'std:what-if', name: 'What-If Analysis', code: 'what-if', groupLabel: 'Area', itemLabel: 'What-If Question',
    description: 'Structured brainstorming using "What if..." questions across areas or systems to uncover hazards, safeguards, and recommendations.',
    columns: [col('question', 'What-If Question', 'text', 'wide', { required: true }), col('consequence', 'Potential Consequence', 'text', 'wide'), col('initial-risk', 'Initial Risk', 'risk', 'narrow', { stageId: 'before' }), col('safeguards', 'Existing Safeguards', 'controls', 'wide'), col('residual-risk', 'Residual Risk', 'risk', 'narrow', { stageId: 'after' }), col('recommendations', 'Recommendations', 'actions', 'wide')],
  },
  {
    id: 'std:whatif-checklist', name: 'What-If / Checklist', code: 'whatif-checklist', groupLabel: 'Process Area', itemLabel: 'What-If / Checklist Item',
    description: 'Combined What-If brainstorming and structured safety checklist across process upsets, equipment, instrumentation, human factors, utilities, and emergency response.',
    columns: [
      col('category', 'Checklist Category', 'list', 'normal', { required: true, choices: ch([['wc-process', 'Process Upsets / What-If'], ['wc-equipment', 'Equipment / Mechanical Failure'], ['wc-controls', 'Instrumentation & Controls'], ['wc-human', 'Human Factors / Operating Procedures'], ['wc-utilities', 'Utilities / Loss of Containment'], ['wc-fire', 'Fire / Explosion / Emergency Response']]) }),
      col('question', 'What-If Question / Checklist Prompt', 'text', 'wide', { required: true }), col('consequence', 'Potential Consequence', 'text', 'wide'), col('initial-risk', 'Initial Risk', 'risk', 'narrow', { stageId: 'before' }), col('safeguards', 'Existing Safeguards', 'controls', 'wide'), col('residual-risk', 'Residual Risk', 'risk', 'narrow', { stageId: 'after' }), col('recommendations', 'Recommendations', 'actions', 'wide'), col('owner', 'Action Owner', 'text', 'narrow'),
    ],
    starterRows: rowsOf(['category', 'question', 'consequence', 'safeguards', 'recommendations'], [
      ['wc-process', 'What if feed flow stops, reverses, or exceeds design temperature/pressure?', 'Process upset, off-spec product, or overpressure of downstream vessel.', 'Low-flow alarm and high-pressure relief valve (PSV).', 'Verify relief sizing for blocked-outlet and reverse-flow cases.'],
      ['wc-equipment', 'What if rotating equipment seal, hose, or piping gasket fails during transfer?', 'Loss of containment with potential operator exposure or spill.', 'Preventive maintenance inspection schedule and secondary containment.', 'Confirm mechanical integrity inspection interval and seal flush alarms.'],
      ['wc-controls', 'What if a critical control valve fails open/closed or primary sensor drifts?', 'Uncontrolled level, temperature, or pressure excursion.', 'Independent high/low alarm and fail-safe actuator position.', 'Verify fail-safe valve position matches hazard scenario and test interlocks.'],
      ['wc-human', 'What if an operator opens the wrong valve or skips a critical procedure step?', 'Misdirected flow, unintended mixing, or incomplete LOTO isolation.', 'Written SOPs, valve tagging, and two-person verification for critical steps.', 'Audit valve labels and incorporate checklist sign-off in batch sheet.'],
      ['wc-utilities', 'What if electrical power, instrument air, cooling water, or nitrogen inerting fails?', 'Loss of cooling or inerting blanket leading to runaway or flammable atmosphere.', 'Fail-safe valve action on air loss and backup utility header.', 'Confirm safe-state behavior on total utility outage during annual drill.'],
      ['wc-fire', 'What if a flammable release encounters an ignition source or fire protection fails?', 'Pool fire, vapor cloud ignition, or escalation to adjacent equipment.', 'Hazardous area classification, grounding, and deluge/sprinkler coverage.', 'Verify firewater isolation, egress clearance, and emergency shutdown access.'],
    ]),
  },
  {
    id: 'std:dha', name: 'Dust Hazard Analysis (DHA — NFPA 652/660)', code: 'dha', groupLabel: 'Building / Process Area', itemLabel: 'DHA Scenario',
    description: 'NFPA 652 / NFPA 660 combustible dust hazard analysis evaluating the dust explosion pentagon across process units, ignition sources, venting, suppression, isolation, and housekeeping.',
    columns: [
      col('process-unit', 'Process Unit / Equipment', 'text', 'normal', { required: true }), col('dust-properties', 'Dust Material / Kst / MIE', 'text', 'normal'),
      col('pentagon-category', 'NFPA 652/660 Focus Area', 'list', 'normal', { required: true, choices: ch([['dha-accumulation', 'Combustible Dust Accumulation / Fugitive Dust'], ['dha-ignition', 'Ignition Sources (Electrostatic / Spark / Hot Surface / Smoldering)'], ['dha-baghouse', 'Dust Collector / Baghouse Deflagration'], ['dha-silo-elevator', 'Silo / Hopper / Bin / Bucket Elevator Explosion'], ['dha-isolation', 'Deflagration Propagation & Isolation'], ['dha-housekeeping', 'Housekeeping & Cleaning Failure'], ['dha-grounding', 'Bonding / Grounding & Electrical Area Classification']]) }),
      col('scenario', 'Hazard / Dust Pentagon Scenario', 'text', 'wide', { required: true }), col('safeguards', 'Existing Safeguards / Venting / Suppression / Isolation', 'controls', 'wide'), col('housekeeping-ignition', 'Housekeeping / Ignition Control', 'controls', 'wide'), col('risk', 'Risk', 'risk', 'narrow', { stageId: 'after' }), col('recommendations', 'Recommendations', 'actions', 'wide'),
    ],
    starterRows: rowsOf(['process-unit', 'dust-properties', 'pentagon-category', 'scenario', 'safeguards', 'housekeeping-ignition', 'recommendations'], [
      ['Dust Collector / Baghouse (DC-101)', 'Combustible dust (verify Kst, Pmax, MIE, MEC via ASTM testing)', 'dha-baghouse', 'Explosible dust cloud in dirty-air plenum ignited by spark, smoldering ember, or electrostatic discharge during pulse-jet cleaning.', 'NFPA 68 deflagration vent discharging to safe outdoor area; differential pressure monitoring.', 'Grounded conductive filter cages; inlet spark detection; no hot work without permit.', 'Verify NFPA 68 vent sizing against current Kst/Pmax and confirm inlet/outlet deflagration isolation.'],
      ['Bulk Storage Silo & Bucket Elevator', 'Bulk powder / grain / polymer dust (St-1/St-2)', 'dha-silo-elevator', 'Dust cloud during pneumatic filling or bucket elevator belt slip / hot bearing igniting confined cloud.', 'Roof explosion vent on silo; belt alignment, zero-speed, and bearing temperature switches on elevator.', 'Periodic bearing lubrication & thermal inspection; magnetic separator upstream of elevator.', 'Confirm elevator leg/head venting or suppression per NFPA 61/652/660 and test speed/alignment interlocks.'],
      ['Interconnected Ductwork & Rotary Airlocks', 'Conveyed combustible dust', 'dha-isolation', 'Primary deflagration in dust collector or grinder propagates through ductwork to upstream process room or downstream hopper.', 'Passive flap isolation valve on inlet duct; NFPA-compliant rotary airlock at collector discharge.', 'Annual inspection of flap valve latch/seal and rotary airlock vane-to-housing clearance.', 'Verify rotary airlock rotor tip clearance meets NFPA 69 flame-quenching limits and document annual PM.'],
      ['Packaging / Grinding Room & Overhead Surfaces', 'Fugitive process dust', 'dha-accumulation', 'Fugitive dust accumulates above 1/32 in (0.8 mm) on floors/rafters and is dispersed into a secondary dust explosion.', 'Local exhaust ventilation (LEV) at bag-dump and transfer points.', 'Written NFPA 652/660 housekeeping schedule; Class II rated conductive vacuum; compressed-air blowdown prohibited.', 'Establish overhead beam inspection cadence and confirm Class II Division 2 electrical classification.'],
      ['FIBC / Drum Unloading & Flexible Hoses', 'Low-MIE powder (<30 mJ)', 'dha-grounding', 'Electrostatic discharge from ungrounded conductive hopper, non-conductive hose, or Type A/B FIBC ignites dust cloud.', 'Ground verification interlock clamp on FIBC unloading frame.', 'Use Type C grounded or Type D FIBCs; periodic ground resistance testing (<10 ohms metal).', 'Verify static-dissipative flexible connectors and audit bonding/grounding continuity records.'],
    ]),
  },
  {
    id: 'std:fmea', name: 'FMEA (Failure Mode & Effects Analysis)', code: 'fmea', groupLabel: 'Subsystem', itemLabel: 'Component', useRpn: true,
    description: 'Component-level reliability and hazard analysis scoring Severity, Occurrence, and Detection (1–10) with live RPN calculation.',
    columns: [col('component', 'Component / Function', 'text', 'normal', { required: true }), col('failure-mode', 'Failure Mode', 'text', 'normal', { required: true }), col('effect', 'Effect of Failure', 'text', 'wide'), col('severity', 'Severity (1–10)', 'number', 'narrow', { min: 1, max: 10, rpnFactor: 'severity' }), col('cause', 'Cause', 'text', 'normal'), col('occurrence', 'Occurrence (1–10)', 'number', 'narrow', { min: 1, max: 10, rpnFactor: 'occurrence' }), col('controls', 'Current Controls', 'controls', 'wide'), col('detection', 'Detection (1–10)', 'number', 'narrow', { min: 1, max: 10, rpnFactor: 'detection' }), col('rpn', 'RPN', 'rpn', 'narrow'), col('action', 'Recommended Action', 'actions', 'wide')],
  },
  {
    id: 'std:swift', name: 'SWIFT (Structured What-If Technique)', code: 'swift', groupLabel: 'System', itemLabel: 'Prompt',
    description: 'High-level, systems-oriented structured What-If workshop using checklist prompts and guidewords.',
    columns: [
      col('prompt', 'Guideword / Prompt', 'list', 'normal', { required: true, choices: ch([['swift-material', 'Material / chemical hazards'], ['swift-external', 'External events & environment'], ['swift-human', 'Operating & human error'], ['swift-utility', 'Utility / service failure'], ['swift-equipment', 'Equipment / mechanical failure'], ['swift-control', 'Instrumentation & control failure'], ['swift-maintenance', 'Maintenance & inspection'], ['swift-emergency', 'Emergency response & shutdown']]) }),
      col('scenario', 'Hazard Scenario', 'text', 'wide', { required: true }), col('controls', 'Existing Controls', 'controls', 'wide'), col('risk', 'Risk Rating', 'risk', 'narrow', { stageId: 'after' }), col('actions', 'Follow-up Actions', 'actions', 'wide'),
    ],
  },
];

const cloneKeep = (s: MethodologySchema): MethodologySchema => ({ ...s, columns: s.columns.map((c) => ({ ...c, choices: c.choices?.map((x) => ({ ...x })) })), ...(s.starterRows ? { starterRows: s.starterRows.map((r) => ({ ...r })) } : {}) });
export const standardMethodology = (code: Exclude<MethodCode, 'custom'>): MethodologySchema => cloneKeep(STANDARD_METHODOLOGIES.find((m) => m.code === code) ?? STANDARD_METHODOLOGIES[0]!);

export const EMPTY_METHODOLOGIES: MethodologiesData = { studyMode: 'hazop-lopa', assessments: [] };
const readCache = new WeakMap<object, MethodologiesData>();
export const isValidStudyMode = (v: unknown): v is StudyMode => typeof v === 'string' && STUDY_MODES.some((m) => m.id === v);

export function methodologiesOf(entries: Entries): MethodologiesData {
  const e = entries.get(METHODOLOGIES_ID);
  if (!e) return EMPTY_METHODOLOGIES;
  let d = readCache.get(e);
  if (!d) {
    try { const p = JSON.parse(e.detail) as Partial<MethodologiesData>; d = p && typeof p === 'object' ? { studyMode: isValidStudyMode(p.studyMode) ? p.studyMode : 'hazop-lopa', assessments: Array.isArray(p.assessments) ? p.assessments : [] } : EMPTY_METHODOLOGIES; }
    catch { d = EMPTY_METHODOLOGIES; }
    readCache.set(e, d);
  }
  return d;
}
export const studyModeOf = (entries: Entries): StudyMode => methodologiesOf(entries).studyMode ?? 'hazop-lopa';

export type RpnBand = 'none' | 'low' | 'medium' | 'high' | 'critical';
const rpnCol = (s: MethodologySchema, f: RpnFactor) => (s.columns.find((c) => c.rpnFactor === f) ?? s.columns.find((c) => c.id === f))?.id;
const pos = (v: string | undefined) => { const n = v?.trim() ? Number(v.trim()) : NaN; return Number.isFinite(n) && n > 0 ? n : null; };

export function computeRpn(schema: MethodologySchema, row: AssessmentRow): number | null {
  const s = rpnCol(schema, 'severity'), o = rpnCol(schema, 'occurrence'), d = rpnCol(schema, 'detection');
  if (!s || !o || !d) return null;
  const sv = pos(row.cells[s]), ov = pos(row.cells[o]), dv = pos(row.cells[d]);
  return sv !== null && ov !== null && dv !== null ? Math.round(sv * ov * dv * 100) / 100 : null;
}
export const rpnBand = (rpn: number | null): RpnBand => rpn === null ? 'none' : rpn >= 200 ? 'critical' : rpn >= 100 ? 'high' : rpn >= 50 ? 'medium' : 'low';

export function resolveRiskStage(matrix: Matrix, column: MethodColumn): Named {
  if (column.stageId) { const m = matrix.stages.find((s) => s.id === column.stageId); return m ? { id: m.id, name: column.name || m.name } : { id: column.stageId, name: column.name }; }
  const f = matrix.stages[0];
  return f ? { id: f.id, name: column.name || f.name } : { id: column.id, name: column.name };
}

export function cellDisplayText(schema: MethodologySchema, column: MethodColumn, row: AssessmentRow, matrix: Matrix): string {
  if (column.type === 'rpn') { const r = computeRpn(schema, row); return r === null ? '' : String(r); }
  if (column.type === 'risk') return ratingText(ratingOf(matrix, { values: row.riskValues }, resolveRiskStage(matrix, column).id));
  const raw = row.cells[column.id] ?? '';
  return column.type === 'list' ? (column.choices?.find((c) => c.id === raw)?.name ?? raw) : raw;
}

export const todayIsoDate = (): string => new Date().toISOString().slice(0, 10);
export const newRow = (cells: Record<string, string> = {}, riskValues: Record<string, string> = {}): AssessmentRow => ({ id: newId(), cells: { ...cells }, riskValues: { ...riskValues } });
export const newGroup = (name: string, description = '', withStarterRow = true): AssessmentGroup => ({ id: newId(), name, description, rows: withStarterRow ? [newRow()] : [] });

export function newAssessmentFromSchema(schema: MethodologySchema, title?: string): RiskAssessment {
  const now = todayIsoDate(), c = cloneKeep(schema);
  const g = c.starterRows?.length ? { id: newId(), name: `${c.groupLabel} 1`, description: '', rows: c.starterRows.map((x) => newRow(x)) } : newGroup(`${c.groupLabel} 1`);
  return { id: newId(), title: title?.trim() || c.name, schema: c, groups: [g], createdAt: now, updatedAt: now };
}
export const newAssessmentFromStandard = (code: Exclude<MethodCode, 'custom'>, title?: string): RiskAssessment => newAssessmentFromSchema(standardMethodology(code), title);

export const createCustomSchema = (name = 'Custom Risk Assessment'): MethodologySchema => ({
  id: newId(), name: name.trim() || 'Custom Risk Assessment', code: 'custom', description: 'User-defined non-HAZOP risk assessment methodology.', groupLabel: 'Area', itemLabel: 'Item',
  columns: [col(newId(), 'Hazard / Scenario', 'text', 'wide', { required: true }), col(newId(), 'Consequence', 'text', 'wide'), col(newId(), 'Existing Controls', 'controls', 'wide'), col(newId(), 'Risk Rating', 'risk', 'narrow', { stageId: 'after' }), col(newId(), 'Actions', 'actions', 'wide')],
});

export function cloneSchema(schema: MethodologySchema, newName?: string): MethodologySchema {
  const cm = new Map<string, string>(), chm = new Map<string, Map<string, string>>();
  const columns = schema.columns.map((c) => {
    const id = newId(); cm.set(c.id, id); const m = new Map<string, string>();
    const choices = c.choices?.map((x) => { const cid = newId(); m.set(x.id, cid); return { id: cid, name: x.name }; });
    if (choices) chm.set(c.id, m);
    return { ...c, id, choices };
  });
  const starterRows = schema.starterRows?.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [cm.get(k) ?? k, chm.get(k)?.get(v) ?? v])));
  return { ...schema, id: newId(), name: newName?.trim() || `${schema.name} (Custom)`, code: 'custom', columns, ...(starterRows ? { starterRows } : {}) };
}

export function addSchemaColumn(schema: MethodologySchema, column: Omit<MethodColumn, 'id' | 'width'> & { id?: string; width?: Width }): MethodologySchema {
  const n: MethodColumn = { ...column, id: column.id ?? newId(), name: column.name.trim() || 'New Column', width: column.width ?? (column.type === 'risk' || column.type === 'number' || column.type === 'rpn' ? 'narrow' : 'normal') };
  return { ...schema, useRpn: schema.useRpn || n.type === 'rpn', columns: [...schema.columns, n] };
}
export function updateSchemaColumn(schema: MethodologySchema, columnId: string, patch: Partial<Omit<MethodColumn, 'id'>>): MethodologySchema {
  const columns = schema.columns.map((c) => (c.id === columnId ? { ...c, ...patch } : c));
  return { ...schema, useRpn: patch.type === 'rpn' ? true : schema.useRpn && columns.some((c) => c.type === 'rpn'), columns };
}
export function removeSchemaColumn(schema: MethodologySchema, columnId: string): MethodologySchema {
  const columns = schema.columns.filter((c) => c.id !== columnId);
  return { ...schema, useRpn: schema.useRpn ? columns.some((c) => c.type === 'rpn') : false, columns };
}
export const reorderSchemaColumn = (s: MethodologySchema, from: number, by: number): MethodologySchema => from < 0 || from >= s.columns.length ? s : { ...s, columns: moved(s.columns, from, by) };
export const updateSchemaLabels = (s: MethodologySchema, p: Partial<Pick<MethodologySchema, 'name' | 'description' | 'groupLabel' | 'itemLabel' | 'useRpn'>>): MethodologySchema => ({ ...s, ...p });

export type HazmethodTemplate = { format: 'hazwright-method'; version: 1; exportedAt: string; schema: MethodologySchema };
const V_TYPES = new Set<MethodColumnType>(['text', 'list', 'number', 'risk', 'controls', 'actions', 'rpn']);
const V_W = new Set<Width>(['narrow', 'normal', 'wide']);
const V_CODES = new Set<MethodCode>(['tra', 'what-if', 'whatif-checklist', 'dha', 'fmea', 'swift', 'custom']);
const V_RPN = new Set<RpnFactor>(['severity', 'occurrence', 'detection']);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));

export const exportMethodTemplate = (schema: MethodologySchema): string => JSON.stringify({ format: 'hazwright-method', version: 1, exportedAt: new Date().toISOString(), schema: cloneKeep(schema) } satisfies HazmethodTemplate, null, 2);

export type ParseTemplateResult = { ok: true; schema: MethodologySchema } | { ok: false; error: string };

export function parseMethodTemplate(raw: string): ParseTemplateResult {
  const fail = (error: string): ParseTemplateResult => ({ ok: false, error });
  let p: unknown;
  try { p = JSON.parse(raw); } catch { return fail('Invalid JSON in .hazmethod template.'); }
  if (!isObj(p)) return fail('Template must be a JSON object.');
  const cand = p.format === 'hazwright-method' ? p.schema : p;
  if (!isObj(cand)) return fail('Template is missing a schema object.');
  const name = str(cand.name).trim();
  if (!name) return fail('Methodology schema requires a non-empty name.');
  if (!Array.isArray(cand.columns) || !cand.columns.length) return fail('Methodology schema must define at least one column.');

  const columns: MethodColumn[] = [], seen = new Set<string>();
  for (let i = 0; i < cand.columns.length; i++) {
    const c = cand.columns[i];
    if (!isObj(c)) return fail(`Column ${i + 1} is not a valid object.`);
    const cn = str(c.name).trim();
    if (!cn) return fail(`Column ${i + 1} requires a non-empty name.`);
    const type = c.type as MethodColumnType;
    if (!V_TYPES.has(type)) return fail(`Column "${cn}" has unsupported type "${String(c.type)}".`);
    let id = str(c.id).trim() || newId();
    if (seen.has(id)) id = newId();
    seen.add(id);
    const choices = Array.isArray(c.choices) ? c.choices.filter(isObj).map((x) => ({ id: str(x.id).trim() || newId(), name: str(x.name).trim() })).filter((x) => x.name) : undefined;
    columns.push({ id, name: cn, type, width: V_W.has(c.width as Width) ? (c.width as Width) : 'normal', ...(choices?.length ? { choices } : {}), ...(str(c.stageId).trim() ? { stageId: str(c.stageId).trim() } : {}), ...(typeof c.required === 'boolean' ? { required: c.required } : {}), ...(typeof c.min === 'number' && Number.isFinite(c.min) ? { min: c.min } : {}), ...(typeof c.max === 'number' && Number.isFinite(c.max) ? { max: c.max } : {}), ...(V_RPN.has(c.rpnFactor as RpnFactor) ? { rpnFactor: c.rpnFactor as RpnFactor } : {}) });
  }
  const starterRows = Array.isArray(cand.starterRows) ? cand.starterRows.filter(isObj).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v === 'string') as [string, string][])).filter((r) => Object.keys(r).length > 0) : undefined;
  return { ok: true, schema: { id: str(cand.id).trim() || newId(), name, code: V_CODES.has(cand.code as MethodCode) ? (cand.code as MethodCode) : 'custom', description: str(cand.description), groupLabel: str(cand.groupLabel).trim() || 'Group', itemLabel: str(cand.itemLabel).trim() || 'Item', columns, useRpn: Boolean(cand.useRpn) || columns.some((c) => c.type === 'rpn'), ...(starterRows?.length ? { starterRows } : {}) } };
}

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

const mapA = (data: MethodologiesData, id: string, fn: (a: RiskAssessment) => RiskAssessment): MethodologiesData => {
  let hit = false;
  const now = todayIsoDate(), assessments = data.assessments.map((a) => { if (a.id !== id) return a; const n = fn(a); return n === a ? a : ((hit = true), { ...n, updatedAt: now }); });
  return hit ? { ...data, assessments } : data;
};
const mapG = (a: RiskAssessment, id: string, fn: (g: AssessmentGroup) => AssessmentGroup): RiskAssessment => {
  let hit = false;
  const groups = a.groups.map((g) => { if (g.id !== id) return g; const n = fn(g); return n === g ? g : ((hit = true), n); });
  return hit ? { ...a, groups } : a;
};
const mv = <T,>(l: T[], from: number, toIdx: number): T[] => { if (from < 0 || from >= l.length) return l; const to = Math.max(0, Math.min(l.length - 1, toIdx)); return from === to ? l : moved(l, from, to - from); };

export function applyMethodologyEdit(data: MethodologiesData, e: MethodologyEdit): MethodologiesData {
  switch (e.change) {
    case 'setStudyMode': return { ...data, studyMode: e.mode };
    case 'addAssessment': return { ...data, assessments: [...data.assessments, e.assessment] };
    case 'removeAssessment': return { ...data, assessments: data.assessments.filter((a) => a.id !== e.id) };
    case 'renameAssessment': return mapA(data, e.id, (a) => ({ ...a, title: e.title.trim() ? e.title : a.title }));
    case 'updateSchema': return mapA(data, e.assessmentId, (a) => ({ ...a, schema: cloneKeep(e.schema) }));
    case 'addGroup': return mapA(data, e.assessmentId, (a) => ({ ...a, groups: [...a.groups, e.group] }));
    case 'updateGroup': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => ({ ...g, ...(e.patch.name !== undefined ? { name: e.patch.name } : {}), ...(e.patch.description !== undefined ? { description: e.patch.description } : {}) })));
    case 'removeGroup': return mapA(data, e.assessmentId, (a) => ({ ...a, groups: a.groups.filter((g) => g.id !== e.groupId) }));
    case 'reorderGroup': return mapA(data, e.assessmentId, (a) => { const gs = mv(a.groups, a.groups.findIndex((g) => g.id === e.groupId), e.toIndex); return gs === a.groups ? a : { ...a, groups: gs }; });
    case 'addRow': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => { const rows = [...g.rows]; if (e.atIndex !== undefined && e.atIndex >= 0 && e.atIndex <= rows.length) rows.splice(e.atIndex, 0, e.row); else rows.push(e.row); return { ...g, rows }; }));
    case 'updateRow': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => ({ ...g, rows: g.rows.map((r) => (r.id === e.rowId ? { ...r, cells: { ...r.cells, ...e.cells } } : r)) })));
    case 'setCell': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => ({ ...g, rows: g.rows.map((r) => (r.id === e.rowId ? { ...r, cells: { ...r.cells, [e.columnId]: e.value } } : r)) })));
    case 'setRiskValues': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => ({ ...g, rows: g.rows.map((r) => { if (r.id !== e.rowId) return r; const rv = { ...r.riskValues }; for (const [k, v] of Object.entries(e.values)) { if (v === '') delete rv[k]; else rv[k] = v; } return { ...r, riskValues: rv }; }) })));
    case 'removeRow': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => ({ ...g, rows: g.rows.filter((r) => r.id !== e.rowId) })));
    case 'reorderRow': return mapA(data, e.assessmentId, (a) => mapG(a, e.groupId, (g) => { const rs = mv(g.rows, g.rows.findIndex((r) => r.id === e.rowId), e.toIndex); return rs === g.rows ? g : { ...g, rows: rs }; }));
  }
}

export function filterAssessmentGroups(a: RiskAssessment, query: string, m: Matrix): AssessmentGroup[] {
  const q = query.trim().toLowerCase();
  return !q ? a.groups : a.groups.flatMap((g) => {
    if (g.name.toLowerCase().includes(q) || g.description.toLowerCase().includes(q)) return [g];
    const rows = g.rows.filter((r) => a.schema.columns.some((c) => cellDisplayText(a.schema, c, r, m).toLowerCase().includes(q)));
    return rows.length ? [{ ...g, rows }] : [];
  });
}

export type AssessmentStats = { groupCount: number; rowCount: number; ratedRowCount: number; maxRpn: number | null };

export function assessmentStats(a: RiskAssessment, m: Matrix): AssessmentStats {
  const rCols = a.schema.columns.filter((c) => c.type === 'risk');
  let rowCount = 0, ratedRowCount = 0, maxRpn: number | null = null;
  for (const g of a.groups) for (const r of g.rows) {
    rowCount++;
    if (rCols.some((c) => Boolean(ratingOf(m, { values: r.riskValues }, resolveRiskStage(m, c).id).worst))) ratedRowCount++;
    if (a.schema.useRpn) { const rpn = computeRpn(a.schema, r); if (rpn !== null && (maxRpn === null || rpn > maxRpn)) maxRpn = rpn; }
  }
  return { groupCount: a.groups.length, rowCount, ratedRowCount, maxRpn };
}

const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const assessmentToCsv = (a: RiskAssessment, m: Matrix): string => [[a.schema.groupLabel, ...a.schema.columns.map((c) => c.name)].map(esc).join(','), ...a.groups.flatMap((g) => g.rows.map((r) => [g.name, ...a.schema.columns.map((c) => cellDisplayText(a.schema, c, r, m))].map(esc).join(',')))].join('\r\n');
