import { summarize } from '../study/lopa';
import type { StudyMode } from '../study/study-mode';
import type { Entries, Index } from '../study/model';
import { fileName, isFinished, type Tally } from '../study/recent';
import type { KeptCount } from '../study/progress';
import type { Action } from '../study/api';
import { saveProjectAction } from '../study/study-details';

export type { StudyMode };
export const PROJECT_ID = 'setup:project';
export const PROJECTS_STORAGE_KEY = 'hazwright.projects.v1';
export const PROJECTS_CHANGED = 'hazwright-projects-changed';

export type ModuleKey = 'hazop' | 'lopa' | 'pid' | 'checklists' | 'bowties' | 'methodologies' | 'registers' | 'quality' | 'governance' | 'report';
export type EnabledModules = Record<ModuleKey, boolean>;
export type LinkedFileKind = 'study' | 'pid-pdf' | 'reference' | 'checklist';
export type LinkedFile = { id: string; name: string; path: string; kind: LinkedFileKind; addedAt?: string; notes?: string };
export type ProjectConfig = { projectId: string; projectName: string; projectCode: string; client: string; site: string; facility: string; studyMode: StudyMode; enabledModules: EnabledModules; linkedFiles: LinkedFile[]; notes: string };
export type ProjectEdit =
  | { change: 'metadata'; projectId?: string; projectName?: string; projectCode?: string; client?: string; site?: string; facility?: string; notes?: string }
  | { change: 'studyMode'; mode: StudyMode; resetModules?: boolean } | { change: 'toggleModule'; module: ModuleKey; enabled: boolean }
  | { change: 'setModules'; enabledModules: Partial<EnabledModules> } | { change: 'addLinkedFile'; file: LinkedFile }
  | { change: 'updateLinkedFile'; id: string; patch: Partial<Omit<LinkedFile, 'id'>> } | { change: 'removeLinkedFile'; id: string }
  | { change: 'replace'; config: ProjectConfig };

export type ProjectStudyRef = { path: string; title: string; studyMode: StudyMode; updatedAt: string; openActions?: number } & Tally;
export type ProjectSummary = Omit<ProjectConfig, 'projectId'> & { id: string; studies: ProjectStudyRef[]; updatedAt: string };
export type ProjectRollup = { studyCount: number; totalNodes: number; totalSheets: number; totalMet: number; totalShort: number; totalCheck?: number; totalIncomplete: number; totalOpenActions: number; linkedFileCount: number; /** One for each thing counted, as studies can count deviations or rows. */ progress: KeptCount[]; status: 'empty' | 'gaps' | 'complete' | 'in-progress' };
export type StorageLike = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void };
export type StudyModeMeta = { id: StudyMode; label: string; description: string };
export type ModuleMeta = { key: ModuleKey; label: string; description: string };

export const STUDY_MODES: StudyModeMeta[] = ([
  ['hazop-lopa', 'Full PHA Suite (HAZOP + LOPA)', 'Complete HAZOP worksheets, LOPA calculations, P&ID markup, checklists, bowties, and reporting.'],
  ['hazop-only', 'HAZOP Only', 'Focused guideword HAZOP facilitation with action registers, quality checks, and reports.'],
  ['lopa-only', 'LOPA Only', 'Standalone Layer of Protection Analysis sheets, SIL gap checks, and IPL registers.'],
  ['pid-pha', 'P&ID-Based PHA', 'P&ID drawing markup tightly linked to HAZOP nodes, deviations, and LOPA scenarios.'],
  ['checklists-only', 'Checklists Only', 'Standards-based and custom safety checklists with action tracking and sign-off reports.'],
  ['bowtie-only', 'Bowtie Only', 'Barrier-based bowtie diagrams mapping threats, top events, consequences, and degradation factors.'],
  ['whatif-checklist', 'What-If / Checklist', 'Combined What-If brainstorming and structured safety checklist analysis with risk ranking.'],
  ['dha', 'Dust Hazard Analysis (DHA — NFPA 652/660)', 'NFPA 652 / 660 combustible dust hazard analysis: explosion pentagon, venting, isolation, and housekeeping.'],
  ['risk-assessment', 'Risk Assessment (What-If / FMEA)', 'Flexible methodology templates (What-If, FMEA, SWIFT, HAZID) with registers and reporting.'],
] as const).map(([id, label, description]) => ({ id, label, description }));

export const MODULE_CATALOG: ModuleMeta[] = ([
  ['hazop', 'HAZOP', 'Nodes, deviations, causes, consequences, safeguards, and recommendations.'],
  ['lopa', 'LOPA', 'Initiating events, IPL credit checks, PFD/RRF arithmetic, and SIL gap verdicts.'],
  ['pid', 'P&ID', 'PDF/image P&ID viewer with node highlighting and equipment callouts.'],
  ['checklists', 'Checklists', 'Built-in and custom engineering checklists with compliance status.'],
  ['bowties', 'Bowtie', 'Visual threat-to-consequence barrier analysis and degradation controls.'],
  ['methodologies', 'Methods', 'What-If, FMEA, HAZID, and SWIFT study templates.'],
  ['registers', 'Recommendations', 'Centralized recommendation tracking, safeguard inventory, and owners.'],
  ['quality', 'Quality', 'Automated completeness checks, weak safeguard flags, and consistency audits.'],
  ['governance', 'Governance & Sign-Off', 'Team attendance, revision history, MOC links, and approval sign-offs.'],
  ['report', 'Report', 'Executive summaries, Word/PDF/Excel study deliverables.'],
] as const).map(([key, label, description]) => ({ key, label, description }));

export const LINKED_FILE_KINDS: { id: LinkedFileKind; label: string }[] = ([
  ['study', 'Study (.hazw)'], ['pid-pdf', 'P&ID Drawing'], ['reference', 'Reference Doc'], ['checklist', 'Checklist'],
] as const).map(([id, label]) => ({ id, label }));

const BASE = new Set<ModuleKey>(['registers', 'quality', 'governance', 'report']);
const EXTRAS: Record<StudyMode, ModuleKey[]> = {
  'hazop-lopa': ['hazop', 'lopa', 'pid', 'checklists', 'bowties', 'methodologies'],
  'hazop-only': ['hazop', 'pid'], 'lopa-only': ['lopa'], 'pid-pha': ['hazop', 'lopa', 'pid', 'checklists'],
  'checklists-only': ['checklists'], 'bowtie-only': ['bowties'],
  'whatif-checklist': ['checklists', 'methodologies'], dha: ['pid', 'checklists', 'methodologies'], 'risk-assessment': ['checklists', 'methodologies'],
};

export function defaultModulesForMode(mode: StudyMode): EnabledModules {
  const on = new Set<ModuleKey>(EXTRAS[mode] ?? EXTRAS['hazop-lopa']);
  return Object.fromEntries(MODULE_CATALOG.map(({ key }) => [key, BASE.has(key) || on.has(key)])) as EnabledModules;
}

export const DEFAULT_PROJECT_CONFIG: ProjectConfig = {
  projectId: '', projectName: '', projectCode: '', client: '', site: '', facility: '',
  studyMode: 'hazop-lopa', enabledModules: defaultModulesForMode('hazop-lopa'), linkedFiles: [], notes: '',
};

const MODES = new Set<StudyMode>(STUDY_MODES.map((m) => m.id));
const KINDS = new Set<LinkedFileKind>(LINKED_FILE_KINDS.map((k) => k.id));
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object');
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const tryJson = (s: string): unknown => { try { return JSON.parse(s); } catch { return null; } };
const normMode = (v: unknown): StudyMode => (MODES.has(v as StudyMode) ? (v as StudyMode) : 'hazop-lopa');

function normMods(raw: unknown, mode: StudyMode): EnabledModules {
  const out = defaultModulesForMode(mode);
  if (isObj(raw)) for (const { key } of MODULE_CATALOG) out[key] = bool(raw[key], out[key]);
  return out;
}

function normFiles(raw: unknown): LinkedFile[] {
  const out: LinkedFile[] = [];
  for (const x of arr(raw)) {
    if (!isObj(x) || !str(x.path).trim()) continue;
    const path = str(x.path), nm = str(x.name);
    out.push({
      id: str(x.id) || newProjectId('file'), name: nm.trim() ? nm : fileName(path), path,
      kind: KINDS.has(x.kind as LinkedFileKind) ? (x.kind as LinkedFileKind) : 'reference',
      ...(typeof x.addedAt === 'string' ? { addedAt: x.addedAt } : {}), ...(typeof x.notes === 'string' ? { notes: x.notes } : {}),
    });
  }
  return out;
}

function normBase(raw: Record<string, unknown>, defName = '') {
  const studyMode = normMode(raw.studyMode);
  return {
    projectName: str(raw.projectName, defName), projectCode: str(raw.projectCode), client: str(raw.client),
    site: str(raw.site), facility: str(raw.facility), studyMode,
    enabledModules: normMods(raw.enabledModules, studyMode), linkedFiles: normFiles(raw.linkedFiles), notes: str(raw.notes),
  };
}

export const normalizeProjectConfig = (raw: Partial<ProjectConfig> | null | undefined): ProjectConfig =>
  isObj(raw) ? { projectId: str(raw.projectId), ...normBase(raw) } : { ...DEFAULT_PROJECT_CONFIG, enabledModules: defaultModulesForMode('hazop-lopa'), linkedFiles: [] };

export const newProjectId = (p = 'proj'): string =>
  `${p}_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)}`;

const cache = new WeakMap<object, { d: string; v: ProjectConfig }>();
export function projectOf(entries: Entries): ProjectConfig {
  const e = entries.get(PROJECT_ID);
  if (!e) return DEFAULT_PROJECT_CONFIG;
  const c = cache.get(e);
  if (c && c.d === e.detail) return c.v;
  const v = normalizeProjectConfig(tryJson(e.detail) as Partial<ProjectConfig>);
  cache.set(e, { d: e.detail, v });
  return v;
}

const META_KEYS = ['projectId', 'projectName', 'projectCode', 'client', 'site', 'facility', 'notes'] as const;

export function applyProjectEdit(c: ProjectConfig, e: ProjectEdit): ProjectConfig {
  const setF = (linkedFiles: LinkedFile[]) => ({ ...c, linkedFiles });
  switch (e.change) {
    case 'metadata': { const n = { ...c }; for (const k of META_KEYS) if (e[k] !== undefined) n[k] = e[k]; return n; }
    case 'studyMode': return { ...c, studyMode: e.mode, enabledModules: bool(e.resetModules, true) ? defaultModulesForMode(e.mode) : { ...c.enabledModules } };
    case 'toggleModule': return { ...c, enabledModules: { ...c.enabledModules, [e.module]: e.enabled } };
    case 'setModules': return { ...c, enabledModules: { ...c.enabledModules, ...e.enabledModules } };
    case 'addLinkedFile': {
      const i = c.linkedFiles.findIndex((f) => f.id === e.file.id || samePath(f.path, e.file.path));
      if (i < 0) return setF([...c.linkedFiles, e.file]);
      const xs = [...c.linkedFiles]; xs[i] = { ...xs[i], ...e.file }; return setF(xs);
    }
    case 'updateLinkedFile': return setF(c.linkedFiles.map((f) => (f.id === e.id ? { ...f, ...e.patch } : f)));
    case 'removeLinkedFile': return setF(c.linkedFiles.filter((f) => f.id !== e.id));
    case 'replace': return normalizeProjectConfig(e.config);
  }
}

export const serializeProjectConfig = (c: ProjectConfig): string => JSON.stringify(normalizeProjectConfig(c));

/** One edit to the project record in `latest`. The client, site and the like are then the report's too. */
export const editProjectAction = (latest: Entries, e: ProjectEdit): Action =>
  saveProjectAction(latest, serializeProjectConfig(applyProjectEdit(projectOf(latest), e)), e.change === 'replace' ? e.config : e);

const normPath = (p: string) => (/^[a-z]:|^\\\\/i.test(p) ? p.replace(/\\/g, '/').toLowerCase() : p);
const samePath = (a: string, b: string) => normPath(a) === normPath(b);
const EPOCH = new Date(0).toISOString(), nowIso = () => new Date().toISOString();
const getStore = (s?: StorageLike): StorageLike | null => { if (s) return s; try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

const normProgress = (raw: unknown): { progress?: KeptCount } =>
  isObj(raw) ? { progress: { done: num(raw.done), total: num(raw.total), unit: str(raw.unit) } } : {};

function normRef(raw: unknown): ProjectStudyRef | null {
  if (!isObj(raw) || !str(raw.path).trim()) return null;
  const path = str(raw.path), t = str(raw.title), oa = raw.openActions, check = num(raw.check);
  return {
    path, title: t.trim() ? t : fileName(path), studyMode: normMode(raw.studyMode), updatedAt: str(raw.updatedAt, EPOCH),
    nodes: num(raw.nodes), sheets: num(raw.sheets), met: num(raw.met), short: num(raw.short), ...(check ? { check } : {}), ...normProgress(raw.progress),
    ...(typeof oa === 'number' && Number.isFinite(oa) ? { openActions: oa } : {}),
  };
}

const normSum = (raw: unknown): ProjectSummary | null =>
  isObj(raw) && str(raw.id).trim() ? { id: str(raw.id), ...normBase(raw, 'Untitled Project'), studies: arr(raw.studies).map(normRef).filter((s): s is ProjectStudyRef => s !== null), updatedAt: str(raw.updatedAt, EPOCH) } : null;

function saveAll(xs: ProjectSummary[], s?: StorageLike): ProjectSummary[] {
  const out = [...xs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  try { getStore(s)?.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(out)); } catch { /* ignore */ }
  try { if (typeof window !== 'undefined') window.dispatchEvent?.(new Event(PROJECTS_CHANGED)); } catch { /* ignore */ }
  return out;
}

export function loadProjects(s?: StorageLike): ProjectSummary[] {
  let raw: string | null = null;
  try { raw = getStore(s)?.getItem(PROJECTS_STORAGE_KEY) ?? null; } catch { return []; }
  return raw ? arr(tryJson(raw)).map(normSum).filter((p): p is ProjectSummary => p !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
}

export function saveProjectSummary(p: ProjectSummary, s?: StorageLike): ProjectSummary[] {
  const n = normSum({ ...p, updatedAt: p.updatedAt || nowIso() }), xs = loadProjects(s);
  return n ? saveAll([n, ...xs.filter((x) => x.id !== n.id)], s) : xs;
}

export const deleteProjectSummary = (id: string, s?: StorageLike): ProjectSummary[] => saveAll(loadProjects(s).filter((p) => p.id !== id), s);

function modStudies(id: string, s: StorageLike | undefined, fn: (xs: ProjectStudyRef[]) => ProjectStudyRef[] | null): ProjectSummary | null {
  const xs = loadProjects(s), t = xs.find((p) => p.id === id);
  if (!t) return null;
  const studies = fn(t.studies);
  if (!studies) return t;
  const u: ProjectSummary = { ...t, studies, updatedAt: nowIso() };
  saveAll(xs.map((p) => (p.id === id ? u : p)), s);
  return u;
}

export const addStudyToProject = (id: string, study: ProjectStudyRef, s?: StorageLike): ProjectSummary | null =>
  modStudies(id, s, (xs) => { const n = normRef({ ...study, updatedAt: study.updatedAt || nowIso() }); return n ? [n, ...xs.filter((x) => !samePath(x.path, n.path))] : null; });

export const removeStudyFromProject = (id: string, path: string, s?: StorageLike): ProjectSummary | null =>
  modStudies(id, s, (xs) => xs.filter((x) => !samePath(x.path, path)));

export const summaryFromConfig = ({ projectId, ...c }: ProjectConfig, studies: ProjectStudyRef[] = [], updatedAt = nowIso()): ProjectSummary => ({
  ...c, id: projectId || newProjectId('proj'), projectName: c.projectName || 'Untitled Project',
  enabledModules: { ...c.enabledModules }, studies, linkedFiles: [...c.linkedFiles], updatedAt,
});

export function projectProgressRollup(p: Pick<ProjectSummary, 'studies' | 'linkedFiles'>): ProjectRollup {
  const xs = p.studies ?? [], fc = (p.linkedFiles ?? []).length;
  const progress: KeptCount[] = [];
  let n = 0, sh = 0, met = 0, short = 0, check = 0, acts = 0;
  for (const s of xs) {
    n += s.nodes; sh += s.sheets; met += s.met; short += s.short; check += s.check ?? 0; acts += s.openActions ?? 0;
    if (!s.progress?.unit || !s.progress.total) continue;
    const at = progress.findIndex((p) => p.unit === s.progress!.unit), was = progress[at];
    if (was) progress[at] = { ...was, done: was.done + s.progress.done, total: was.total + s.progress.total };
    else progress.push(s.progress);
  }
  const status: ProjectRollup['status'] = !xs.length && !fc ? 'empty' : short > 0 ? 'gaps' : xs.length > 0 && xs.every(isFinished) ? 'complete' : 'in-progress';
  return { studyCount: xs.length, totalNodes: n, totalSheets: sh, totalMet: met, totalShort: short, ...(check ? { totalCheck: check } : {}), totalIncomplete: Math.max(0, sh - met - short - check), totalOpenActions: acts, linkedFileCount: fc, progress, status };
}

export function studyCountsFromEntries(entries: Entries, index: Index): Partial<Record<ModuleKey, number>> {
  let pid = 0, checklists = 0;
  for (const f of projectOf(entries).linkedFiles) if (f.kind === 'pid-pdf') pid++; else if (f.kind === 'checklist') checklists++;
  return { hazop: index.nodes.length, lopa: summarize(entries, index).length, pid, checklists, registers: index.items.recommendation.length + index.items.safeguard.length };
}
