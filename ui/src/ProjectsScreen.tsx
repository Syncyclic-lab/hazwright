// Projects Hub & per-study Project Configuration screen.
// Ties together studies, P&ID sets, checklists, bowties, risk assessments,
// and enabled module toggles under named Projects.

import { useEffect, useMemo, useState } from 'react';
import type { Entries, Index } from './model';
import {
  applyProjectEdit,
  defaultModulesForMode,
  deleteProjectSummary,
  LINKED_FILE_KINDS,
  loadProjects,
  MODULE_CATALOG,
  newProjectId,
  normalizeProjectConfig,
  projectProgressRollup,
  PROJECTS_CHANGED,
  removeStudyFromProject,
  saveProjectSummary,
  STUDY_MODES,
  studyCountsFromEntries,
  summaryFromConfig,
  type LinkedFile,
  type LinkedFileKind,
  type ModuleKey,
  type ProjectConfig,
  type ProjectEdit,
  type ProjectSummary,
  type StudyMode,
} from './projects';
import { fileName, health } from './recent';
import { Button } from './ui';
import './projects.scss';

export type ProjectsScreenProps = {
  /** Current study's project config (null when opened from the Start Screen with no study open). */
  config: ProjectConfig | null;
  /** Optional open study entries & index for live module counts. */
  entries?: Entries;
  index?: Index;
  /** Optional live module counts override (e.g. checklists, bowties, quality issues from App). */
  moduleCounts?: Partial<Record<ModuleKey, number>>;
  /** Path of the currently open study, if any. */
  currentStudyPath?: string | null;
  /** Called whenever the active study's `setup:project` config is edited. */
  onEditProject?: (edit: ProjectEdit, nextConfig: ProjectConfig) => void;
  /** Navigate directly to an enabled module. */
  onOpenModule?: (module: ModuleKey) => void;
  /** Open a study file by path. */
  onOpenStudy?: (path: string) => void;
  /** Create a new study inside the selected project. */
  onCreateStudy?: (project: ProjectSummary) => void;
  /** Optional native file picker callback for linking files/drawings. */
  onPickLinkedFile?: (kind: LinkedFileKind) => Promise<{ name: string; path: string } | null>;
  /** Optional close button handler when shown as an overlay or dedicated view. */
  onClose?: () => void;
};

function statusBadge(status: ReturnType<typeof projectProgressRollup>['status'], shortCount: number) {
  if (status === 'gaps') return { label: `${shortCount} LOPA ${shortCount === 1 ? 'gap' : 'gaps'}`, tone: 'warn' };
  if (status === 'complete') return { label: 'All targets met', tone: 'success' };
  if (status === 'empty') return { label: 'New project', tone: 'neutral' };
  return { label: 'In progress', tone: 'info' };
}

export function ProjectsScreen(props: ProjectsScreenProps) {
  const [projects, setProjects] = useState<ProjectSummary[]>(() => loadProjects());
  const [selectedId, setSelectedId] = useState<string>(() => {
    if (props.config?.projectId) return props.config.projectId;
    const list = loadProjects();
    return list[0]?.id ?? '';
  });

  // New project quick-create form
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newMode, setNewMode] = useState<StudyMode>('hazop-lopa');

  // Manual linked file form
  const [linkKind, setLinkKind] = useState<LinkedFileKind>('pid-pdf');
  const [linkName, setLinkName] = useState('');
  const [linkPath, setLinkPath] = useState('');

  useEffect(() => {
    const refresh = () => setProjects(loadProjects());
    window.addEventListener(PROJECTS_CHANGED, refresh);
    return () => window.removeEventListener(PROJECTS_CHANGED, refresh);
  }, []);

  // Keep selectedId in sync if the open study's projectId changes
  useEffect(() => {
    if (props.config?.projectId) {
      setSelectedId(props.config.projectId);
    }
  }, [props.config?.projectId]);

  const selectedSummary = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? null,
    [projects, selectedId],
  );

  // Whether we are currently editing the open study's own project config
  const editingOpenStudy = Boolean(
    props.config && (!selectedSummary || !props.config.projectId || props.config.projectId === selectedSummary.id),
  );

  const activeConfig: ProjectConfig = useMemo(() => {
    if (editingOpenStudy && props.config) {
      return normalizeProjectConfig(props.config);
    }
    if (selectedSummary) {
      return normalizeProjectConfig({
        projectId: selectedSummary.id,
        projectName: selectedSummary.projectName,
        projectCode: selectedSummary.projectCode,
        client: selectedSummary.client,
        site: selectedSummary.site,
        facility: selectedSummary.facility,
        studyMode: selectedSummary.studyMode,
        enabledModules: selectedSummary.enabledModules,
        linkedFiles: selectedSummary.linkedFiles,
        notes: selectedSummary.notes,
      });
    }
    return normalizeProjectConfig(props.config);
  }, [editingOpenStudy, props.config, selectedSummary]);

  const liveCounts = useMemo<Partial<Record<ModuleKey, number>>>(() => {
    const fromEntries = props.entries && props.index ? studyCountsFromEntries(props.entries, props.index) : {};
    return { ...fromEntries, ...props.moduleCounts };
  }, [props.entries, props.index, props.moduleCounts]);

  const rollup = useMemo(
    () =>
      projectProgressRollup({
        studies: selectedSummary?.studies ?? [],
        linkedFiles: activeConfig.linkedFiles,
      }),
    [selectedSummary, activeConfig.linkedFiles],
  );

  const commitEdit = (edit: ProjectEdit) => {
    const next = applyProjectEdit(activeConfig, edit);
    if (editingOpenStudy && props.onEditProject) {
      props.onEditProject(edit, next);
    }
    // Sync to local Projects Hub if this project is registered (or has a projectId/name)
    const hubId = selectedSummary?.id || next.projectId;
    if (hubId) {
      const updatedSummary: ProjectSummary = {
        ...(selectedSummary ?? summaryFromConfig({ ...next, projectId: hubId })),
        id: hubId,
        projectName: next.projectName || 'Untitled Project',
        projectCode: next.projectCode,
        client: next.client,
        site: next.site,
        facility: next.facility,
        studyMode: next.studyMode,
        enabledModules: { ...next.enabledModules },
        linkedFiles: [...next.linkedFiles],
        notes: next.notes,
        updatedAt: new Date().toISOString(),
      };
      setProjects(saveProjectSummary(updatedSummary));
    }
  };

  const handleCreateProject = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const id = newProjectId('proj');
    const summary: ProjectSummary = {
      id,
      projectName: trimmed,
      projectCode: newCode.trim(),
      client: '',
      site: '',
      facility: '',
      studyMode: newMode,
      enabledModules: defaultModulesForMode(newMode),
      studies: [],
      linkedFiles: [],
      notes: '',
      updatedAt: new Date().toISOString(),
    };
    const nextList = saveProjectSummary(summary);
    setProjects(nextList);
    setSelectedId(id);
    setNewName('');
    setNewCode('');
    setCreating(false);
  };

  const handleSaveCurrentToHub = () => {
    const id = activeConfig.projectId || newProjectId('proj');
    const nextConfig: ProjectConfig = {
      ...activeConfig,
      projectId: id,
      projectName: activeConfig.projectName.trim() || 'Untitled Project',
    };
    if (props.config && props.onEditProject) {
      props.onEditProject({ change: 'replace', config: nextConfig }, nextConfig);
    }
    const summary = summaryFromConfig(nextConfig, selectedSummary?.studies ?? []);
    setProjects(saveProjectSummary(summary));
    setSelectedId(id);
  };

  const handleDeleteProject = (id: string) => {
    const nextList = deleteProjectSummary(id);
    setProjects(nextList);
    if (selectedId === id) {
      setSelectedId(nextList[0]?.id ?? '');
    }
  };

  const handleAddLinkedFile = () => {
    const trimmedPath = linkPath.trim();
    if (!trimmedPath) return;
    const file: LinkedFile = {
      id: newProjectId('file'),
      name: linkName.trim() || fileName(trimmedPath),
      path: trimmedPath,
      kind: linkKind,
      addedAt: new Date().toISOString(),
    };
    commitEdit({ change: 'addLinkedFile', file });
    setLinkName('');
    setLinkPath('');
  };

  const handleBrowseLinkedFile = async () => {
    if (!props.onPickLinkedFile) return;
    const picked = await props.onPickLinkedFile(linkKind);
    if (!picked) return;
    commitEdit({
      change: 'addLinkedFile',
      file: {
        id: newProjectId('file'),
        name: picked.name || fileName(picked.path),
        path: picked.path,
        kind: linkKind,
        addedAt: new Date().toISOString(),
      },
    });
  };

  const enabledModulesList = MODULE_CATALOG.filter((m) => activeConfig.enabledModules[m.key]);
  const badge = statusBadge(rollup.status, rollup.totalShort);

  return (
    <div className="projects-screen" data-testid="projects-screen">
      {/* Left Sidebar: Projects Switcher */}
      <aside className="projects-sidebar" aria-label="Projects Hub">
        <div className="projects-sidebar-head">
          <h2>Projects Hub</h2>
          <Button kind="primary" onClick={() => setCreating((v) => !v)}>
            {creating ? 'Cancel' : '+ New'}
          </Button>
        </div>

        {creating && (
          <div className="new-project-bar">
            <div className="project-field">
              <label htmlFor="new-project-name">Project Name</label>
              <input
                id="new-project-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Unit 400 Revamp PHA"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateProject();
                }}
              />
            </div>
            <div className="project-field">
              <label htmlFor="new-project-code">Project Code</label>
              <input
                id="new-project-code"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder="e.g. PRJ-2026-400"
              />
            </div>
            <div className="project-field">
              <label htmlFor="new-project-mode">Default Study Mode</label>
              <select
                id="new-project-mode"
                value={newMode}
                onChange={(e) => setNewMode(e.target.value as StudyMode)}
              >
                {STUDY_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="new-project-actions">
              <Button kind="primary" disabled={!newName.trim()} onClick={handleCreateProject}>
                Create Project
              </Button>
            </div>
          </div>
        )}

        <div className="projects-list" role="listbox" aria-label="Saved projects">
          {projects.length === 0 ? (
            <div className="projects-empty-sidebar">
              No named projects saved yet. Create a project to organize studies, P&amp;IDs, checklists, and bowties together.
            </div>
          ) : (
            projects.map((proj) => {
              const r = projectProgressRollup(proj);
              const b = statusBadge(r.status, r.totalShort);
              const isActive = proj.id === selectedId;
              return (
                <button
                  key={proj.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`project-list-item${isActive ? ' active' : ''}`}
                  onClick={() => setSelectedId(proj.id)}
                >
                  <div className="project-list-top">
                    <span className="project-list-name">{proj.projectName || 'Untitled Project'}</span>
                    {proj.projectCode && <span className="project-list-code">{proj.projectCode}</span>}
                  </div>
                  <div className="project-list-meta">
                    <span>
                      {r.studyCount} {r.studyCount === 1 ? 'study' : 'studies'}
                    </span>
                    <span>·</span>
                    <span className={`project-badge tone-${b.tone}`}>{b.label}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Dashboard */}
      <main className="projects-main">
        <header className="projects-header">
          <div>
            <h1>{activeConfig.projectName || 'Current Study Project'}</h1>
            <p className="projects-subtitle">
              {[activeConfig.projectCode, activeConfig.client, activeConfig.site, activeConfig.facility]
                .filter(Boolean)
                .join(' · ') || 'Configure project metadata, enabled PHA modules, and linked studies or drawings.'}
            </p>
          </div>
          <div className="projects-header-actions">
            <span className={`project-badge tone-${badge.tone}`}>{badge.label}</span>
            {!selectedSummary && props.config && (
              <Button kind="secondary" onClick={handleSaveCurrentToHub}>
                Save to Projects Hub
              </Button>
            )}
            {selectedSummary && props.onCreateStudy && (
              <Button kind="primary" onClick={() => props.onCreateStudy?.(selectedSummary)}>
                + New Study in Project
              </Button>
            )}
            {selectedSummary && (
              <Button kind="danger" onClick={() => handleDeleteProject(selectedSummary.id)}>
                Delete Project
              </Button>
            )}
            {props.onClose && (
              <Button kind="subtle" onClick={props.onClose}>
                Close
              </Button>
            )}
          </div>
        </header>

        {/* Progress Rollup Strip */}
        <section className="project-rollup-strip" aria-label="Project progress summary">
          <div className="rollup-stat">
            <div className="rollup-value">{rollup.studyCount}</div>
            <div className="rollup-label">Studies</div>
          </div>
          <div className="rollup-stat">
            <div className="rollup-value">{rollup.totalNodes}</div>
            <div className="rollup-label">HAZOP Nodes</div>
          </div>
          <div className="rollup-stat">
            <div className="rollup-value">{rollup.totalSheets}</div>
            <div className="rollup-label">LOPA Sheets</div>
          </div>
          <div className={`rollup-stat${rollup.totalShort > 0 ? ' is-warn' : rollup.totalMet > 0 ? ' is-success' : ''}`}>
            <div className="rollup-value">
              {rollup.totalShort > 0 ? `${rollup.totalShort} gaps` : `${rollup.completionPct}%`}
            </div>
            <div className="rollup-label">{rollup.totalShort > 0 ? 'LOPA Gaps' : 'Targets Met'}</div>
          </div>
          <div className="rollup-stat">
            <div className="rollup-value">{rollup.linkedFileCount}</div>
            <div className="rollup-label">Linked Files</div>
          </div>
        </section>

        {/* Quick-Launch Enabled Modules */}
        <section className="projects-section">
          <div className="section-head">
            <div>
              <h3>Quick-Launch Workspace Modules</h3>
              <p>
                {enabledModulesList.length} of {MODULE_CATALOG.length} modules active for this project.
              </p>
            </div>
          </div>
          <div className="quick-launch-grid">
            {enabledModulesList.map((mod) => {
              const count = liveCounts[mod.key];
              return (
                <button
                  key={mod.key}
                  type="button"
                  className="module-launch-card"
                  disabled={!props.onOpenModule}
                  onClick={() => props.onOpenModule?.(mod.key)}
                >
                  <div className="launch-card-top">
                    <span className="launch-card-title">{mod.label}</span>
                    {count !== undefined && <span className="launch-card-count">{count}</span>}
                  </div>
                  <span className="launch-card-desc">{mod.description}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Study Mode & Module Toggles */}
        <section className="projects-section">
          <div className="section-head">
            <div>
              <h3>Study Mode &amp; Enabled Modules</h3>
              <p>Switch presets anytime (HAZOP-only, LOPA-only, P&amp;ID PHA, Full Suite) or toggle individual modules.</p>
            </div>
          </div>
          <div className="study-mode-pills" role="radiogroup" aria-label="Study mode presets">
            {STUDY_MODES.map((mode) => {
              const active = activeConfig.studyMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`study-mode-pill${active ? ' active' : ''}`}
                  onClick={() => commitEdit({ change: 'studyMode', mode: mode.id, resetModules: true })}
                >
                  <span className="mode-title">{mode.label}</span>
                  <span className="mode-desc">{mode.description}</span>
                </button>
              );
            })}
          </div>

          <div className="module-toggles-grid" aria-label="Individual module toggles">
            {MODULE_CATALOG.map((mod) => {
              const checked = activeConfig.enabledModules[mod.key];
              return (
                <label key={mod.key} className={`module-toggle-chip${checked ? ' enabled' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => commitEdit({ change: 'toggleModule', module: mod.key, enabled: e.target.checked })}
                  />
                  <span>{mod.label}</span>
                </label>
              );
            })}
          </div>
        </section>

        {/* Project Metadata */}
        <section className="projects-section">
          <div className="section-head">
            <div>
              <h3>Project Metadata</h3>
              <p>Saved inside this study&apos;s `setup:project` record and synced with the local Projects Hub.</p>
            </div>
          </div>
          <div className="project-meta-grid">
            <div className="project-field">
              <label htmlFor="proj-name">Project Name</label>
              <input
                id="proj-name"
                value={activeConfig.projectName}
                onChange={(e) => commitEdit({ change: 'metadata', projectName: e.target.value })}
                placeholder="e.g. Ethylene Cracker PHA"
              />
            </div>
            <div className="project-field">
              <label htmlFor="proj-code">Project Code / MOC #</label>
              <input
                id="proj-code"
                value={activeConfig.projectCode}
                onChange={(e) => commitEdit({ change: 'metadata', projectCode: e.target.value })}
                placeholder="e.g. MOC-2026-042"
              />
            </div>
            <div className="project-field">
              <label htmlFor="proj-client">Client / Owner</label>
              <input
                id="proj-client"
                value={activeConfig.client}
                onChange={(e) => commitEdit({ change: 'metadata', client: e.target.value })}
                placeholder="e.g. Gulf Coast Refining"
              />
            </div>
            <div className="project-field">
              <label htmlFor="proj-site">Site / Location</label>
              <input
                id="proj-site"
                value={activeConfig.site}
                onChange={(e) => commitEdit({ change: 'metadata', site: e.target.value })}
                placeholder="e.g. Baytown, TX"
              />
            </div>
            <div className="project-field">
              <label htmlFor="proj-facility">Facility / Unit</label>
              <input
                id="proj-facility"
                value={activeConfig.facility}
                onChange={(e) => commitEdit({ change: 'metadata', facility: e.target.value })}
                placeholder="e.g. Unit 400 Reactor Train"
              />
            </div>
            <div className="project-field full-width">
              <label htmlFor="proj-notes">Scope &amp; Notes</label>
              <textarea
                id="proj-notes"
                value={activeConfig.notes}
                onChange={(e) => commitEdit({ change: 'metadata', notes: e.target.value })}
                placeholder="Study boundaries, applicable standards (IEC 61882 / OSHA 1910.119), key assumptions..."
              />
            </div>
          </div>
        </section>

        {/* Project Studies */}
        {selectedSummary && (
          <section className="projects-section">
            <div className="section-head">
              <div>
                <h3>Studies in This Project ({selectedSummary.studies.length})</h3>
                <p>Open any linked `.hazw` study or track progress across the project.</p>
              </div>
            </div>
            {selectedSummary.studies.length === 0 ? (
              <p className="projects-subtitle">No studies attached to this project yet.</p>
            ) : (
              <div className="linked-items-list">
                {selectedSummary.studies.map((study) => {
                  const h = health(study);
                  const isCurrent = Boolean(props.currentStudyPath && props.currentStudyPath === study.path);
                  return (
                    <div key={study.path} className="linked-item-row">
                      <div className="linked-item-info">
                        <div className="linked-item-title">
                          <span>{study.title}</span>
                          {isCurrent && <span className="project-badge tone-info">Open</span>}
                          <span className={`project-badge tone-${h.tone}`}>{h.label}</span>
                        </div>
                        <div className="linked-item-path">
                          {study.nodes} nodes · {study.sheets} LOPA · {study.path}
                        </div>
                      </div>
                      <div className="linked-item-actions">
                        {props.onOpenStudy && !isCurrent && (
                          <Button kind="primary" onClick={() => props.onOpenStudy?.(study.path)}>
                            Open
                          </Button>
                        )}
                        <Button
                          kind="subtle"
                          onClick={() => {
                            removeStudyFromProject(selectedSummary.id, study.path);
                            setProjects(loadProjects());
                          }}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Linked Files & Drawings */}
        <section className="projects-section">
          <div className="section-head">
            <div>
              <h3>Linked Drawings, Checklists &amp; Reference Files ({activeConfig.linkedFiles.length})</h3>
              <p>Keep P&amp;ID PDFs, PFDs, relief memos, and checklists attached to this project.</p>
            </div>
            {props.onPickLinkedFile && (
              <Button kind="secondary" onClick={() => void handleBrowseLinkedFile()}>
                Browse File…
              </Button>
            )}
          </div>

          {activeConfig.linkedFiles.length > 0 && (
            <div className="linked-items-list">
              {activeConfig.linkedFiles.map((file) => (
                <div key={file.id} className="linked-item-row">
                  <div className="linked-item-info">
                    <div className="linked-item-title">
                      <span>{file.name}</span>
                      <span className="project-badge tone-neutral">{file.kind}</span>
                    </div>
                    <div className="linked-item-path">{file.path}</div>
                  </div>
                  <div className="linked-item-actions">
                    {file.kind === 'study' && props.onOpenStudy && (
                      <Button kind="secondary" onClick={() => props.onOpenStudy?.(file.path)}>
                        Open
                      </Button>
                    )}
                    <Button
                      kind="subtle"
                      onClick={() => commitEdit({ change: 'removeLinkedFile', id: file.id })}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="linked-file-form">
            <div className="project-field">
              <label htmlFor="link-kind">Type</label>
              <select
                id="link-kind"
                value={linkKind}
                onChange={(e) => setLinkKind(e.target.value as LinkedFileKind)}
              >
                {LINKED_FILE_KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="project-field">
              <label htmlFor="link-name">Display Name</label>
              <input
                id="link-name"
                value={linkName}
                onChange={(e) => setLinkName(e.target.value)}
                placeholder="e.g. P&ID-400-01 Rev C"
              />
            </div>
            <div className="project-field">
              <label htmlFor="link-path">File Path</label>
              <input
                id="link-path"
                value={linkPath}
                onChange={(e) => setLinkPath(e.target.value)}
                placeholder="e.g. /drawings/PID-400-01.pdf"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddLinkedFile();
                }}
              />
            </div>
            <Button kind="secondary" disabled={!linkPath.trim()} onClick={handleAddLinkedFile}>
              Add Link
            </Button>
          </div>
        </section>
      </main>
    </div>
  );
}
