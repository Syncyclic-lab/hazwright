import { describe, expect, test } from 'vitest';
import { buildIndex, toEntries, type Entry } from '../study/model';
import {
  addStudyToProject,
  applyProjectEdit,
  DEFAULT_PROJECT_CONFIG,
  defaultModulesForMode,
  deleteProjectSummary,
  loadProjects,
  PROJECT_ID,
  projectOf,
  projectProgressRollup,
  PROJECTS_STORAGE_KEY,
  removeStudyFromProject,
  saveProjectSummary,
  serializeProjectConfig,
  studyCountsFromEntries,
  summaryFromConfig,
  type ProjectSummary,
  type StorageLike,
} from './projects';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

function makeEntry(overrides: Partial<Entry> & Pick<Entry, 'id' | 'kind'>): Entry {
  return {
    parent: null,
    item: null,
    position: 0,
    text: '',
    detail: '',
    values: {},
    ...overrides,
  };
}

describe('projects: setup:project config & pure reducers', () => {
  test('projectOf returns defaults when missing or damaged, and parses valid JSON', () => {
    expect(projectOf(toEntries([]))).toEqual(DEFAULT_PROJECT_CONFIG);

    const broken = toEntries([makeEntry({ id: PROJECT_ID, kind: 'setup', detail: '{bad json' })]);
    expect(projectOf(broken)).toEqual(DEFAULT_PROJECT_CONFIG);

    const valid = toEntries([
      makeEntry({
        id: PROJECT_ID,
        kind: 'setup',
        detail: JSON.stringify({
          projectId: 'proj_1',
          projectName: 'Unit 400 Revamp',
          projectCode: 'PRJ-400',
          client: 'Acme Refining',
          site: 'Houston',
          facility: 'Cracker',
          studyMode: 'hazop-only',
          enabledModules: { lopa: true },
          linkedFiles: [{ id: 'f1', name: 'PID-1', path: '/pids/pid1.pdf', kind: 'pid-pdf' }],
          notes: 'Initial scope',
        }),
      }),
    ]);

    const parsed = projectOf(valid);
    expect(parsed.projectName).toBe('Unit 400 Revamp');
    expect(parsed.studyMode).toBe('hazop-only');
    // hazop-only defaults + explicit override for lopa: true
    expect(parsed.enabledModules.hazop).toBe(true);
    expect(parsed.enabledModules.lopa).toBe(true);
    expect(parsed.enabledModules.bowties).toBe(false);
    expect(parsed.linkedFiles).toHaveLength(1);
    expect(parsed.linkedFiles[0].kind).toBe('pid-pdf');
  });

  test('defaultModulesForMode sets expected presets for every study mode', () => {
    expect(defaultModulesForMode('hazop-lopa').hazop).toBe(true);
    expect(defaultModulesForMode('hazop-lopa').lopa).toBe(true);
    expect(defaultModulesForMode('hazop-lopa').bowties).toBe(true);

    const hazopOnly = defaultModulesForMode('hazop-only');
    expect(hazopOnly.hazop).toBe(true);
    expect(hazopOnly.lopa).toBe(false);
    expect(hazopOnly.report).toBe(true);

    const lopaOnly = defaultModulesForMode('lopa-only');
    expect(lopaOnly.hazop).toBe(false);
    expect(lopaOnly.lopa).toBe(true);

    const pidPha = defaultModulesForMode('pid-pha');
    expect(pidPha.pid).toBe(true);
    expect(pidPha.hazop).toBe(true);
    expect(pidPha.lopa).toBe(true);

    const checklistsOnly = defaultModulesForMode('checklists-only');
    expect(checklistsOnly.checklists).toBe(true);
    expect(checklistsOnly.hazop).toBe(false);

    const bowtieOnly = defaultModulesForMode('bowtie-only');
    expect(bowtieOnly.bowties).toBe(true);
    expect(bowtieOnly.hazop).toBe(false);

    const risk = defaultModulesForMode('risk-assessment');
    expect(risk.methodologies).toBe(true);
    expect(risk.checklists).toBe(true);
    expect(risk.hazop).toBe(false);
  });

  test('applyProjectEdit handles metadata, studyMode, module toggles, and linked files', () => {
    let cfg = DEFAULT_PROJECT_CONFIG;
    cfg = applyProjectEdit(cfg, {
      change: 'metadata',
      projectName: 'Hydrotreater PHA',
      projectCode: 'HT-2026',
      client: 'Syncyclic',
    });
    expect(cfg.projectName).toBe('Hydrotreater PHA');
    expect(cfg.projectCode).toBe('HT-2026');
    expect(cfg.client).toBe('Syncyclic');

    // Switching studyMode resets modules by default
    cfg = applyProjectEdit(cfg, { change: 'studyMode', mode: 'lopa-only' });
    expect(cfg.studyMode).toBe('lopa-only');
    expect(cfg.enabledModules.hazop).toBe(false);
    expect(cfg.enabledModules.lopa).toBe(true);

    // Toggle individual module
    cfg = applyProjectEdit(cfg, { change: 'toggleModule', module: 'pid', enabled: true });
    expect(cfg.enabledModules.pid).toBe(true);

    // Switching studyMode with resetModules: false keeps custom toggles
    cfg = applyProjectEdit(cfg, { change: 'studyMode', mode: 'bowtie-only', resetModules: false });
    expect(cfg.studyMode).toBe('bowtie-only');
    expect(cfg.enabledModules.pid).toBe(true);
    expect(cfg.enabledModules.lopa).toBe(true);

    // Linked files: add, deduplicate by path, update, remove
    cfg = applyProjectEdit(cfg, {
      change: 'addLinkedFile',
      file: { id: 'f1', name: 'P&ID 101', path: '/drawings/101.pdf', kind: 'pid-pdf' },
    });
    expect(cfg.linkedFiles).toHaveLength(1);

    cfg = applyProjectEdit(cfg, {
      change: 'addLinkedFile',
      file: { id: 'f2', name: 'P&ID 101 Rev B', path: '/drawings/101.pdf', kind: 'pid-pdf' },
    });
    expect(cfg.linkedFiles).toHaveLength(1);
    expect(cfg.linkedFiles[0].name).toBe('P&ID 101 Rev B');

    cfg = applyProjectEdit(cfg, {
      change: 'updateLinkedFile',
      id: 'f2',
      patch: { notes: 'Issued for HAZOP' },
    });
    expect(cfg.linkedFiles[0].notes).toBe('Issued for HAZOP');

    cfg = applyProjectEdit(cfg, { change: 'removeLinkedFile', id: 'f2' });
    expect(cfg.linkedFiles).toHaveLength(0);

    // Round-trip serialization
    const serialized = serializeProjectConfig(cfg);
    expect(JSON.parse(serialized).projectName).toBe('Hydrotreater PHA');
  });
});

describe('projects: localStorage Projects Hub & progress rollup', () => {
  test('loadProjects recovers cleanly from missing or corrupted storage', () => {
    expect(loadProjects(memoryStorage())).toEqual([]);
    expect(loadProjects(memoryStorage({ [PROJECTS_STORAGE_KEY]: 'not-json' }))).toEqual([]);
    expect(loadProjects(memoryStorage({ [PROJECTS_STORAGE_KEY]: '{"not":"array"}' }))).toEqual([]);
  });

  test('saveProjectSummary, addStudyToProject, removeStudyFromProject, and deleteProjectSummary', () => {
    const store = memoryStorage();
    const p1: ProjectSummary = summaryFromConfig(
      { ...DEFAULT_PROJECT_CONFIG, projectId: 'p1', projectName: 'Alpha Plant' },
      [],
      '2026-01-01T00:00:00.000Z',
    );
    const p2: ProjectSummary = summaryFromConfig(
      { ...DEFAULT_PROJECT_CONFIG, projectId: 'p2', projectName: 'Beta Plant' },
      [],
      '2026-02-01T00:00:00.000Z',
    );

    saveProjectSummary(p1, store);
    const list = saveProjectSummary(p2, store);
    // Sorted newest updatedAt first
    expect(list.map((p) => p.id)).toEqual(['p2', 'p1']);

    // Add a study to p1
    const afterAdd = addStudyToProject(
      'p1',
      {
        path: '/studies/alpha-reactor.hazw',
        title: 'Alpha Reactor',
        studyMode: 'hazop-lopa',
        updatedAt: '2026-03-01T00:00:00.000Z',
        nodes: 5,
        sheets: 3,
        met: 2,
        short: 1,
        openActions: 4,
      },
      store,
    );
    expect(afterAdd?.studies).toHaveLength(1);

    // Updating the same study path deduplicates
    const afterUpdate = addStudyToProject(
      'p1',
      {
        path: '/studies/alpha-reactor.hazw',
        title: 'Alpha Reactor Rev 2',
        studyMode: 'hazop-lopa',
        updatedAt: '2026-03-02T00:00:00.000Z',
        nodes: 6,
        sheets: 3,
        met: 3,
        short: 0,
      },
      store,
    );
    expect(afterUpdate?.studies).toHaveLength(1);
    expect(afterUpdate?.studies[0].title).toBe('Alpha Reactor Rev 2');

    // Remove study
    const afterRemove = removeStudyFromProject('p1', '/studies/alpha-reactor.hazw', store);
    expect(afterRemove?.studies).toHaveLength(0);

    // Unknown project returns null
    expect(addStudyToProject('missing', afterUpdate!.studies[0], store)).toBeNull();

    // Delete project
    const remaining = deleteProjectSummary('p2', store);
    expect(remaining.map((p) => p.id)).toEqual(['p1']);
  });

  test('projectProgressRollup aggregates counts and derives status accurately', () => {
    expect(projectProgressRollup({ studies: [], linkedFiles: [] })).toMatchObject({
      studyCount: 0,
      status: 'empty',
      progress: [],
    });

    const withGaps = projectProgressRollup({
      studies: [
        {
          path: '/a.hazw',
          title: 'A',
          studyMode: 'hazop-lopa',
          updatedAt: '2026-01-01T00:00:00Z',
          nodes: 4,
          sheets: 4,
          met: 2,
          short: 1,
          openActions: 3,
          progress: { done: 2, total: 8, unit: 'deviations done' },
        },
        {
          path: '/b.hazw',
          title: 'B',
          studyMode: 'lopa-only',
          updatedAt: '2026-01-02T00:00:00Z',
          nodes: 2,
          sheets: 2,
          met: 2,
          short: 0,
          openActions: 1,
          progress: { done: 3, total: 12, unit: 'deviations done' },
        },
        {
          path: '/r.hazw',
          title: 'Revalidation',
          studyMode: 'hazop-only',
          updatedAt: '2026-01-03T00:00:00Z',
          nodes: 1,
          sheets: 0,
          met: 0,
          short: 0,
          progress: { done: 4, total: 9, unit: 'rows reviewed' },
        },
      ],
      linkedFiles: [{ id: 'f1', name: 'PID', path: '/p.pdf', kind: 'pid-pdf' }],
    });
    expect(withGaps).toEqual({
      studyCount: 3,
      totalNodes: 7,
      totalSheets: 6,
      totalMet: 4,
      totalShort: 1,
      totalIncomplete: 1,
      totalOpenActions: 4,
      linkedFileCount: 1,
      progress: [{ done: 5, total: 20, unit: 'deviations done' }, { done: 4, total: 9, unit: 'rows reviewed' }],
      status: 'gaps',
    });

    const complete = projectProgressRollup({
      studies: [
        {
          path: '/c.hazw',
          title: 'C',
          studyMode: 'lopa-only',
          updatedAt: '2026-01-01T00:00:00Z',
          nodes: 1,
          sheets: 2,
          met: 2,
          short: 0,
          progress: { done: 12, total: 12, unit: 'deviations done' },
        },
      ],
      linkedFiles: [],
    });
    expect(complete.status).toBe('complete');

    const halfWay = { path: '/d.hazw', title: 'D', studyMode: 'hazop-lopa' as const, updatedAt: '', nodes: 1, sheets: 1, met: 1, short: 0, progress: { done: 1, total: 12, unit: 'deviations done' } };
    expect(projectProgressRollup({ studies: [halfWay], linkedFiles: [] }).status).toBe('in-progress');
  });

  test('studyCountsFromEntries extracts live counts for nodes, LOPA, P&IDs, and registers', () => {
    const entries = toEntries([
      makeEntry({ id: 'n1', kind: 'node', text: 'Node 1' }),
      makeEntry({ id: 'n2', kind: 'node', text: 'Node 2' }),
      makeEntry({ id: 'sg1', kind: 'safeguard', text: 'PSV-101' }),
      makeEntry({ id: 'rec1', kind: 'recommendation', text: 'Add high pressure trip' }),
      makeEntry({ id: 'lopa1', kind: 'lopa', text: 'Overpressure' }),
      makeEntry({
        id: PROJECT_ID,
        kind: 'setup',
        detail: JSON.stringify({
          linkedFiles: [
            { id: 'f1', name: 'PID 1', path: '/1.pdf', kind: 'pid-pdf' },
            { id: 'f2', name: 'PID 2', path: '/2.pdf', kind: 'pid-pdf' },
            { id: 'f3', name: 'API 521', path: '/api521.json', kind: 'checklist' },
          ],
        }),
      }),
    ]);
    const index = buildIndex(entries);
    expect(studyCountsFromEntries(entries, index)).toEqual({
      hazop: 2,
      lopa: 1,
      pid: 2,
      checklists: 1,
      registers: 2,
    });
  });
});
