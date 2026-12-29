// Projects Hub & per-study project configuration (`setup:project`).
// Pure logic (no React, no Tauri) so every helper is straightforward to test.
// The `ProjectConfig` shape is stored as JSON in `entries.get('setup:project').detail`,
// matching `crates/hazwright-core` setup entries (`setup:hazop`, `setup:lopa`).

import { summarize } from './lopa';
import type { StudyMode } from './methodologies';
import type { Entries, Entry, Index } from './model';
import { fileName } from './recent';

export type { StudyMode };

export const PROJECT_ID = 'setup:project';
export const PROJECTS_STORAGE_KEY = 'hazwright.projects.v1';
export const PROJECTS_CHANGED = 'hazwright-projects-changed';

export type ModuleKey =
  | 'hazop'
  | 'lopa'
  | 'pid'
  | 'checklists'
  | 'bowties'
  | 'methodologies'
  | 'registers'
  | 'quality'
  | 'governance'
  | 'report';

export type EnabledModules = Record<ModuleKey, boolean>;

export type LinkedFileKind = 'study' | 'pid-pdf' | 'reference' | 'checklist';

export type LinkedFile = {
  id: string;
  name: string;
  path: string;
  kind: LinkedFileKind;
  addedAt?: string;
  notes?: string;
};

export type ProjectConfig = {
  projectId: string;
  projectName: string;
  projectCode: string;
  client: string;
  site: string;
  facility: string;
  studyMode: StudyMode;
  enabledModules: EnabledModules;
  linkedFiles: LinkedFile[];
  notes: string;
};

export type ProjectEdit =
  | {
      change: 'metadata';
      projectId?: string;
      projectName?: string;
      projectCode?: string;
      client?: string;
      site?: string;
      facility?: string;
      notes?: string;
    }
  | { change: 'studyMode'; mode: StudyMode; resetModules?: boolean }
  | { change: 'toggleModule'; module: ModuleKey; enabled: boolean }
  | { change: 'setModules'; enabledModules: Partial<EnabledModules> }
  | { change: 'addLinkedFile'; file: LinkedFile }
  | { change: 'updateLinkedFile'; id: string; patch: Partial<Omit<LinkedFile, 'id'>> }
  | { change: 'removeLinkedFile'; id: string }
  | { change: 'replace'; config: ProjectConfig };

export type ProjectStudyRef = {
  path: string;
  title: string;
  studyMode: StudyMode;
  updatedAt: string;
  nodes: number;
  sheets: number;
  met: number;
  short: number;
  openActions?: number;
};

export type ProjectSummary = {
  id: string;
  projectName: string;
  projectCode: string;
  client: string;
  site: string;
  facility: string;
  studyMode: StudyMode;
  enabledModules: EnabledModules;
  studies: ProjectStudyRef[];
  linkedFiles: LinkedFile[];
  notes: string;
  updatedAt: string;
};

export type ProjectRollup = {
  studyCount: number;
  totalNodes: number;
  totalSheets: number;
  totalMet: number;
  totalShort: number;
  totalIncomplete: number;
  totalOpenActions: number;
  linkedFileCount: number;
  completionPct: number;
  status: 'empty' | 'gaps' | 'complete' | 'in-progress';
};

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export type StudyModeMeta = {
  id: StudyMode;
  label: string;
  description: string;
};

export const STUDY_MODES: StudyModeMeta[] = [
  {
    id: 'hazop-lopa',
    label: 'Full PHA Suite (HAZOP + LOPA)',
    description: 'Complete HAZOP worksheets, LOPA calculations, P&ID markup, checklists, bowties, and reporting.',
  },
  {
    id: 'hazop-only',
    label: 'HAZOP Only',
    description: 'Focused guideword HAZOP facilitation with action registers, quality checks, and reports.',
  },
  {
    id: 'lopa-only',
    label: 'LOPA Only',
    description: 'Standalone Layer of Protection Analysis sheets, SIL gap checks, and IPL registers.',
  },
  {
    id: 'pid-pha',
    label: 'P&ID-Based PHA',
    description: 'P&ID drawing markup tightly linked to HAZOP nodes, deviations, and LOPA scenarios.',
  },
  {
    id: 'checklists-only',
    label: 'Checklists Only',
    description: 'Standards-based and custom safety checklists with action tracking and sign-off reports.',
  },
  {
    id: 'bowtie-only',
    label: 'Bowtie Only',
    description: 'Barrier-based bowtie diagrams mapping threats, top events, consequences, and degradation factors.',
  },
  {
    id: 'whatif-checklist',
    label: 'What-If / Checklist',
    description: 'Combined What-If brainstorming and structured safety checklist analysis with risk ranking.',
  },
  {
    id: 'dha',
    label: 'Dust Hazard Analysis (DHA — NFPA 652/660)',
    description: 'NFPA 652 / 660 combustible dust hazard analysis: explosion pentagon, venting, isolation, and housekeeping.',
  },
  {
    id: 'risk-assessment',
    label: 'Risk Assessment (What-If / FMEA)',
    description: 'Flexible methodology templates (What-If, FMEA, SWIFT, HAZID) with registers and reporting.',
  },
];

export type ModuleMeta = {
  key: ModuleKey;
  label: string;
  shortLabel: string;
  description: string;
};

export const MODULE_CATALOG: ModuleMeta[] = [
  { key: 'hazop', label: 'HAZOP Worksheet', shortLabel: 'HAZOP', description: 'Nodes, deviations, causes, consequences, safeguards, and recommendations.' },
  { key: 'lopa', label: 'LOPA Analysis', shortLabel: 'LOPA', description: 'Initiating events, IPL credit checks, PFD/RRF arithmetic, and SIL gap verdicts.' },
  { key: 'pid', label: 'P&ID Drawings', shortLabel: 'P&ID', description: 'PDF/image P&ID viewer with node highlighting and equipment callouts.' },
  { key: 'checklists', label: 'Safety Checklists', shortLabel: 'Checklists', description: 'Built-in and custom engineering checklists with compliance status.' },
  { key: 'bowties', label: 'Bowtie Diagrams', shortLabel: 'Bowties', description: 'Visual threat-to-consequence barrier analysis and degradation controls.' },
  { key: 'methodologies', label: 'PHA Methodologies', shortLabel: 'Methods', description: 'What-If, FMEA, HAZID, and SWIFT study templates.' },
  { key: 'registers', label: 'Action & IPL Registers', shortLabel: 'Registers', description: 'Centralized recommendation tracking, safeguard inventory, and owners.' },
  { key: 'quality', label: 'Quality & Audit', shortLabel: 'Quality', description: 'Automated completeness checks, weak safeguard flags, and consistency audits.' },
  { key: 'governance', label: 'Governance & Sign-Off', shortLabel: 'Governance', description: 'Team attendance, revision history, MOC links, and approval sign-offs.' },
  { key: 'report', label: 'Reports & Export', shortLabel: 'Report', description: 'Executive summaries, Word/PDF/Excel study deliverables.' },
];

export const LINKED_FILE_KINDS: { id: LinkedFileKind; label: string }[] = [
  { id: 'study', label: 'Study (.hazw)' },
  { id: 'pid-pdf', label: 'P&ID Drawing' },
  { id: 'reference', label: 'Reference Doc' },
  { id: 'checklist', label: 'Checklist' },
];

/** Returns the default module toggles for a given study mode. */
export function defaultModulesForMode(mode: StudyMode): EnabledModules {
  switch (mode) {
    case 'hazop-lopa':
      return {
        hazop: true,
        lopa: true,
        pid: true,
        checklists: true,
        bowties: true,
        methodologies: true,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'hazop-only':
      return {
        hazop: true,
        lopa: false,
        pid: true,
        checklists: false,
        bowties: false,
        methodologies: false,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'lopa-only':
      return {
        hazop: false,
        lopa: true,
        pid: false,
        checklists: false,
        bowties: false,
        methodologies: false,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'pid-pha':
      return {
        hazop: true,
        lopa: true,
        pid: true,
        checklists: true,
        bowties: false,
        methodologies: false,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'checklists-only':
      return {
        hazop: false,
        lopa: false,
        pid: false,
        checklists: true,
        bowties: false,
        methodologies: false,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'bowtie-only':
      return {
        hazop: false,
        lopa: false,
        pid: false,
        checklists: false,
        bowties: true,
        methodologies: false,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'whatif-checklist':
      return {
        hazop: false,
        lopa: false,
        pid: false,
        checklists: true,
        bowties: false,
        methodologies: true,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'dha':
      return {
        hazop: false,
        lopa: false,
        pid: true,
        checklists: true,
        bowties: false,
        methodologies: true,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
    case 'risk-assessment':
      return {
        hazop: false,
        lopa: false,
        pid: false,
        checklists: true,
        bowties: false,
        methodologies: true,
        registers: true,
        quality: true,
        governance: true,
        report: true,
      };
  }
}

export const DEFAULT_PROJECT_CONFIG: ProjectConfig = {
  projectId: '',
  projectName: '',
  projectCode: '',
  client: '',
  site: '',
  facility: '',
  studyMode: 'hazop-lopa',
  enabledModules: defaultModulesForMode('hazop-lopa'),
  linkedFiles: [],
  notes: '',
};

const VALID_MODES = new Set<StudyMode>(STUDY_MODES.map((m) => m.id));
const VALID_FILE_KINDS = new Set<LinkedFileKind>(['study', 'pid-pdf', 'reference', 'checklist']);

function normalizeStudyMode(value: unknown): StudyMode {
  return typeof value === 'string' && VALID_MODES.has(value as StudyMode) ? (value as StudyMode) : 'hazop-lopa';
}

function normalizeModules(raw: unknown, mode: StudyMode): EnabledModules {
  const base = defaultModulesForMode(mode);
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  const out = { ...base };
  for (const { key } of MODULE_CATALOG) {
    if (typeof obj[key] === 'boolean') out[key] = obj[key] as boolean;
  }
  return out;
}

function normalizeLinkedFiles(raw: unknown): LinkedFile[] {
  if (!Array.isArray(raw)) return [];
  const files: LinkedFile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.path !== 'string' || !obj.path.trim()) continue;
    const id = typeof obj.id === 'string' && obj.id ? obj.id : newProjectId('file');
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name : fileName(obj.path);
    const kind: LinkedFileKind =
      typeof obj.kind === 'string' && VALID_FILE_KINDS.has(obj.kind as LinkedFileKind)
        ? (obj.kind as LinkedFileKind)
        : 'reference';
    files.push({
      id,
      name,
      path: obj.path,
      kind,
      ...(typeof obj.addedAt === 'string' ? { addedAt: obj.addedAt } : {}),
      ...(typeof obj.notes === 'string' ? { notes: obj.notes } : {}),
    });
  }
  return files;
}

export function normalizeProjectConfig(raw: Partial<ProjectConfig> | null | undefined): ProjectConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_PROJECT_CONFIG,
      enabledModules: defaultModulesForMode(DEFAULT_PROJECT_CONFIG.studyMode),
      linkedFiles: [],
    };
  }
  const studyMode = normalizeStudyMode(raw.studyMode);
  return {
    projectId: typeof raw.projectId === 'string' ? raw.projectId : '',
    projectName: typeof raw.projectName === 'string' ? raw.projectName : '',
    projectCode: typeof raw.projectCode === 'string' ? raw.projectCode : '',
    client: typeof raw.client === 'string' ? raw.client : '',
    site: typeof raw.site === 'string' ? raw.site : '',
    facility: typeof raw.facility === 'string' ? raw.facility : '',
    studyMode,
    enabledModules: normalizeModules(raw.enabledModules, studyMode),
    linkedFiles: normalizeLinkedFiles(raw.linkedFiles),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
  };
}

export function newProjectId(prefix = 'proj'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}`;
}

const projectCache = new WeakMap<Entry, ProjectConfig>();

/** Reads the `setup:project` entry from a study, falling back cleanly to defaults. */
export function projectOf(entries: Entries): ProjectConfig {
  const entry = entries.get(PROJECT_ID);
  if (!entry) return normalizeProjectConfig(null);
  let cached = projectCache.get(entry);
  if (!cached) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<ProjectConfig>;
      cached = normalizeProjectConfig(parsed);
    } catch {
      cached = normalizeProjectConfig(null);
    }
    projectCache.set(entry, cached);
  }
  return cached;
}

/** Pure reducer applying a `ProjectEdit` to produce a new `ProjectConfig`. */
export function applyProjectEdit(config: ProjectConfig, edit: ProjectEdit): ProjectConfig {
  switch (edit.change) {
    case 'metadata':
      return {
        ...config,
        ...(edit.projectId !== undefined ? { projectId: edit.projectId } : {}),
        ...(edit.projectName !== undefined ? { projectName: edit.projectName } : {}),
        ...(edit.projectCode !== undefined ? { projectCode: edit.projectCode } : {}),
        ...(edit.client !== undefined ? { client: edit.client } : {}),
        ...(edit.site !== undefined ? { site: edit.site } : {}),
        ...(edit.facility !== undefined ? { facility: edit.facility } : {}),
        ...(edit.notes !== undefined ? { notes: edit.notes } : {}),
      };
    case 'studyMode': {
      const reset = edit.resetModules ?? true;
      return {
        ...config,
        studyMode: edit.mode,
        enabledModules: reset ? defaultModulesForMode(edit.mode) : { ...config.enabledModules },
      };
    }
    case 'toggleModule':
      return {
        ...config,
        enabledModules: {
          ...config.enabledModules,
          [edit.module]: edit.enabled,
        },
      };
    case 'setModules':
      return {
        ...config,
        enabledModules: {
          ...config.enabledModules,
          ...edit.enabledModules,
        },
      };
    case 'addLinkedFile': {
      const existingIdx = config.linkedFiles.findIndex(
        (f) => f.id === edit.file.id || samePath(f.path, edit.file.path),
      );
      if (existingIdx >= 0) {
        const next = [...config.linkedFiles];
        next[existingIdx] = { ...next[existingIdx], ...edit.file };
        return { ...config, linkedFiles: next };
      }
      return {
        ...config,
        linkedFiles: [...config.linkedFiles, edit.file],
      };
    }
    case 'updateLinkedFile':
      return {
        ...config,
        linkedFiles: config.linkedFiles.map((f) => (f.id === edit.id ? { ...f, ...edit.patch } : f)),
      };
    case 'removeLinkedFile':
      return {
        ...config,
        linkedFiles: config.linkedFiles.filter((f) => f.id !== edit.id),
      };
    case 'replace':
      return normalizeProjectConfig(edit.config);
  }
}

export function serializeProjectConfig(config: ProjectConfig): string {
  return JSON.stringify(normalizeProjectConfig(config));
}

// ---- Local Projects Hub Registry (localStorage: hazwright.projects.v1) ----

const samePath = (a: string, b: string) => {
  const plain = (path: string) => (/^[a-z]:|^\\\\/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path);
  return plain(a) === plain(b);
};

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function notifyProjectsChanged() {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event(PROJECTS_CHANGED));
    }
  } catch {
    // Non-browser environment (e.g. vitest node)
  }
}

function normalizeStudyRef(raw: unknown): ProjectStudyRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.path !== 'string' || !obj.path.trim()) return null;
  return {
    path: obj.path,
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title : fileName(obj.path),
    studyMode: normalizeStudyMode(obj.studyMode),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date(0).toISOString(),
    nodes: typeof obj.nodes === 'number' && Number.isFinite(obj.nodes) ? obj.nodes : 0,
    sheets: typeof obj.sheets === 'number' && Number.isFinite(obj.sheets) ? obj.sheets : 0,
    met: typeof obj.met === 'number' && Number.isFinite(obj.met) ? obj.met : 0,
    short: typeof obj.short === 'number' && Number.isFinite(obj.short) ? obj.short : 0,
    ...(typeof obj.openActions === 'number' && Number.isFinite(obj.openActions)
      ? { openActions: obj.openActions }
      : {}),
  };
}

function normalizeProjectSummary(raw: unknown): ProjectSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  const studyMode = normalizeStudyMode(obj.studyMode);
  const studies = Array.isArray(obj.studies)
    ? obj.studies.map(normalizeStudyRef).filter((s): s is ProjectStudyRef => s !== null)
    : [];
  return {
    id: obj.id,
    projectName: typeof obj.projectName === 'string' ? obj.projectName : 'Untitled Project',
    projectCode: typeof obj.projectCode === 'string' ? obj.projectCode : '',
    client: typeof obj.client === 'string' ? obj.client : '',
    site: typeof obj.site === 'string' ? obj.site : '',
    facility: typeof obj.facility === 'string' ? obj.facility : '',
    studyMode,
    enabledModules: normalizeModules(obj.enabledModules, studyMode),
    studies,
    linkedFiles: normalizeLinkedFiles(obj.linkedFiles),
    notes: typeof obj.notes === 'string' ? obj.notes : '',
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date(0).toISOString(),
  };
}

function writeProjects(list: ProjectSummary[], storage?: StorageLike): ProjectSummary[] {
  const sorted = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const store = storage ?? defaultStorage();
  if (store) {
    try {
      store.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(sorted));
    } catch {
      // Storage full or disabled
    }
  }
  notifyProjectsChanged();
  return sorted;
}

/** Loads all saved projects from the local Projects Hub registry. */
export function loadProjects(storage?: StorageLike): ProjectSummary[] {
  const store = storage ?? defaultStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeProjectSummary)
      .filter((p): p is ProjectSummary => p !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

/** Creates or updates a project summary in the local Projects Hub registry. */
export function saveProjectSummary(summary: ProjectSummary, storage?: StorageLike): ProjectSummary[] {
  const normalized = normalizeProjectSummary({
    ...summary,
    updatedAt: summary.updatedAt || new Date().toISOString(),
  });
  if (!normalized) return loadProjects(storage);
  const existing = loadProjects(storage);
  const next = [normalized, ...existing.filter((p) => p.id !== normalized.id)];
  return writeProjects(next, storage);
}

/** Deletes a project summary from the local Projects Hub registry. */
export function deleteProjectSummary(projectId: string, storage?: StorageLike): ProjectSummary[] {
  const existing = loadProjects(storage);
  const next = existing.filter((p) => p.id !== projectId);
  return writeProjects(next, storage);
}

/** Attaches or updates a study reference inside a named project. */
export function addStudyToProject(
  projectId: string,
  study: ProjectStudyRef,
  storage?: StorageLike,
): ProjectSummary | null {
  const existing = loadProjects(storage);
  const target = existing.find((p) => p.id === projectId);
  if (!target) return null;
  const normalizedStudy = normalizeStudyRef({
    ...study,
    updatedAt: study.updatedAt || new Date().toISOString(),
  });
  if (!normalizedStudy) return target;
  const studies = [normalizedStudy, ...target.studies.filter((s) => !samePath(s.path, normalizedStudy.path))];
  const updated: ProjectSummary = {
    ...target,
    studies,
    updatedAt: new Date().toISOString(),
  };
  writeProjects(
    existing.map((p) => (p.id === projectId ? updated : p)),
    storage,
  );
  return updated;
}

/** Removes a study reference from a named project. */
export function removeStudyFromProject(
  projectId: string,
  studyPath: string,
  storage?: StorageLike,
): ProjectSummary | null {
  const existing = loadProjects(storage);
  const target = existing.find((p) => p.id === projectId);
  if (!target) return null;
  const updated: ProjectSummary = {
    ...target,
    studies: target.studies.filter((s) => !samePath(s.path, studyPath)),
    updatedAt: new Date().toISOString(),
  };
  writeProjects(
    existing.map((p) => (p.id === projectId ? updated : p)),
    storage,
  );
  return updated;
}

/** Creates a `ProjectSummary` from a study's `ProjectConfig`. */
export function summaryFromConfig(
  config: ProjectConfig,
  studies: ProjectStudyRef[] = [],
  updatedAt = new Date().toISOString(),
): ProjectSummary {
  return {
    id: config.projectId || newProjectId('proj'),
    projectName: config.projectName || 'Untitled Project',
    projectCode: config.projectCode,
    client: config.client,
    site: config.site,
    facility: config.facility,
    studyMode: config.studyMode,
    enabledModules: { ...config.enabledModules },
    studies,
    linkedFiles: [...config.linkedFiles],
    notes: config.notes,
    updatedAt,
  };
}

/** Aggregates progress and health metrics across all studies and linked files in a project. */
export function projectProgressRollup(
  project: Pick<ProjectSummary, 'studies' | 'linkedFiles'>,
): ProjectRollup {
  const studies = project.studies ?? [];
  let totalNodes = 0;
  let totalSheets = 0;
  let totalMet = 0;
  let totalShort = 0;
  let totalOpenActions = 0;

  for (const s of studies) {
    totalNodes += s.nodes;
    totalSheets += s.sheets;
    totalMet += s.met;
    totalShort += s.short;
    totalOpenActions += s.openActions ?? 0;
  }

  const totalIncomplete = Math.max(0, totalSheets - totalMet - totalShort);
  const linkedFileCount = (project.linkedFiles ?? []).length;

  let completionPct = 0;
  if (totalSheets > 0) {
    completionPct = Math.round((totalMet / totalSheets) * 100);
  } else if (totalNodes > 0) {
    completionPct = 50;
  }

  let status: ProjectRollup['status'] = 'in-progress';
  if (studies.length === 0 && linkedFileCount === 0) {
    status = 'empty';
  } else if (totalShort > 0) {
    status = 'gaps';
  } else if (totalSheets > 0 && totalMet === totalSheets) {
    status = 'complete';
  }

  return {
    studyCount: studies.length,
    totalNodes,
    totalSheets,
    totalMet,
    totalShort,
    totalIncomplete,
    totalOpenActions,
    linkedFileCount,
    completionPct,
    status,
  };
}

/** Computes live counts for each module from a loaded study's entries and index. */
export function studyCountsFromEntries(entries: Entries, index: Index): Partial<Record<ModuleKey, number>> {
  const lopaSheets = summarize(entries, index);
  const project = projectOf(entries);
  const pidCount = project.linkedFiles.filter((f) => f.kind === 'pid-pdf').length;
  const checklistFiles = project.linkedFiles.filter((f) => f.kind === 'checklist').length;

  return {
    hazop: index.nodes.length,
    lopa: lopaSheets.length,
    pid: pidCount,
    checklists: checklistFiles,
    registers: index.items.recommendation.length + index.items.safeguard.length,
  };
}
