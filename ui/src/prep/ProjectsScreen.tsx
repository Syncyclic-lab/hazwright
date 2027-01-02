import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { summarize } from '../study/lopa';
import type { Entries, Index } from '../study/model';
import * as P from './projects';
import { fileName, health } from '../study/recent';
import { BufferedInput, BufferedTextarea } from '../shared/BufferedInput';
import { Button } from '../shared/ui';
import './projects.scss';

export type ProjectsScreenProps = {
  config: P.ProjectConfig | null; entries?: Entries; index?: Index;
  moduleCounts?: Partial<Record<P.ModuleKey, number>>; currentStudyPath?: string | null;
  onEditProject?: (edit: P.ProjectEdit, nextConfig: P.ProjectConfig) => void;
  /** What the open study covers, which Prep shows too. */
  scope?: string; onEditScope?: (scope: string) => void;
  onOpenModule?: (module: P.ModuleKey) => void; onOpenStudy?: (path: string) => void;
  onCreateStudy?: (project: P.ProjectSummary) => void;
  onPickLinkedFile?: (kind: P.LinkedFileKind) => Promise<{ name: string; path: string } | null>;
  onClose?: () => void;
};

const META = [
  ['proj-name', 'Project Name', 'projectName', 'e.g. Ethylene Cracker PHA'],
  ['proj-code', 'Project Number / MOC #', 'projectCode', 'e.g. MOC-2026-042'],
  ['proj-client', 'Client / Owner', 'client', 'e.g. Gulf Coast Refining'],
  ['proj-site', 'Site / Location', 'site', 'e.g. Baytown, TX'],
  ['proj-facility', 'Facility / Unit', 'facility', 'e.g. Unit 400 Reactor Train'],
] as const;

const badgeOf = (st: P.ProjectRollup['status'], g: number) =>
  st === 'gaps' ? [`${g} LOPA ${g === 1 ? 'gap' : 'gaps'}`, 'warn']
  : st === 'complete' ? ['All targets met', 'success'] : st === 'empty' ? ['New project', 'neutral'] : ['In progress', 'info'];

const Badge = ({ l, t }: { l: string; t: string }) => <span className={`project-badge tone-${t}`}>{l}</span>;
const Section = ({ t, sub, act, children }: { t: string; sub: string; act?: ReactNode; children: ReactNode }) => (
  <section className="projects-section"><div className="section-head"><div><h3>{t}</h3><p>{sub}</p></div>{act}</div>{children}</section>
);

const PF = ({ id, l, v, ph, af, area, opts, enter, buffered, rk, set }: { id: string; l: string; v: string; ph?: string; af?: boolean; area?: boolean; opts?: readonly { id: string; label: string }[]; enter?: () => void; buffered?: boolean; rk?: string; set: (v: string) => void }) => (
  <div className={`project-field${area ? ' full-width' : ''}`}>
    <label htmlFor={id}>{l}</label>
    {opts ? <select id={id} value={v} onChange={(e) => set(e.target.value)}>{opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
      : area ? (buffered ? <BufferedTextarea id={id} value={v} placeholder={ph} resetKey={rk} onCommit={set} /> : <textarea id={id} value={v} placeholder={ph} onChange={(e) => set(e.target.value)} />)
      : (buffered ? <BufferedInput id={id} value={v} placeholder={ph} autoFocus={af} resetKey={rk} onCommit={set} onKeyDown={enter ? (e) => { if (e.key === 'Enter') enter(); } : undefined} /> : <input id={id} value={v} placeholder={ph} autoFocus={af} onChange={(e) => set(e.target.value)} onKeyDown={enter ? (e) => { if (e.key === 'Enter') enter(); } : undefined} />)}
  </div>
);

const Row = ({ t, b, path, open, kind = 'primary', rm }: { t: string; b: ReactNode; path: string; open?: () => void; kind?: 'primary' | 'secondary'; rm: () => void }) => (
  <div className="linked-item-row">
    <div className="linked-item-info"><div className="linked-item-title"><span>{t}</span>{b}</div><div className="linked-item-path">{path}</div></div>
    <div className="linked-item-actions">{open && <Button kind={kind} onClick={open}>Open</Button>}<Button kind="subtle" onClick={rm}>Remove</Button></div>
  </div>
);

export function ProjectsScreen(p: ProjectsScreenProps) {
  const [projects, setProjects] = useState(P.loadProjects), [selId, setSelId] = useState(() => p.config?.projectId || P.loadProjects()[0]?.id || '');
  const [creating, setCreating] = useState(false), [nm, setNm] = useState(''), [code, setCode] = useState(''), [mode, setMode] = useState<P.StudyMode>('hazop-lopa');
  const [lKind, setLKind] = useState<P.LinkedFileKind>('pid-pdf'), [lName, setLName] = useState(''), [lPath, setLPath] = useState('');

  useEffect(() => {
    const fn = () => setProjects(P.loadProjects());
    window.addEventListener(P.PROJECTS_CHANGED, fn);
    return () => window.removeEventListener(P.PROJECTS_CHANGED, fn);
  }, []);
  useEffect(() => { if (p.config?.projectId) setSelId(p.config.projectId); }, [p.config?.projectId]);

  const sel = useMemo(() => projects.find((x) => x.id === selId) ?? null, [projects, selId]);
  const live = Boolean(p.config && (!sel || !p.config.projectId || p.config.projectId === sel.id));
  const cfg = useMemo(() => P.normalizeProjectConfig(live && p.config ? p.config : sel ? { ...sel, projectId: sel.id } : p.config), [live, p.config, sel]);
  const counts = useMemo(() => ({ ...(p.entries && p.index ? P.studyCountsFromEntries(p.entries, p.index) : {}), ...p.moduleCounts }), [p.entries, p.index, p.moduleCounts]);
  const effectiveStudies = useMemo<P.ProjectStudyRef[]>(() => {
    const base = sel?.studies ?? [];
    if (!live || !p.entries || !p.index) return base;
    const lopaSheets = summarize(p.entries, p.index);
    const met = lopaSheets.filter((s) => s.verdict.state === 'met').length;
    const short = lopaSheets.filter((s) => s.verdict.state === 'short').length;
    const check = lopaSheets.filter((s) => s.verdict.state === 'check').length;
    const livePath = p.currentStudyPath || '__current__';
    const liveRef: P.ProjectStudyRef = {
      path: livePath,
      title: cfg.projectName || (p.currentStudyPath ? fileName(p.currentStudyPath) : 'Current study'),
      studyMode: cfg.studyMode,
      updatedAt: new Date().toISOString(),
      nodes: p.index.nodes.length,
      sheets: lopaSheets.length,
      met,
      short,
      check,
      openActions: p.index.items.recommendation.length,
    };
    const rest = p.currentStudyPath ? base.filter((s) => s.path !== p.currentStudyPath) : base;
    return [liveRef, ...rest];
  }, [sel?.studies, live, p.entries, p.index, p.currentStudyPath, cfg.projectName, cfg.studyMode]);
  const r = useMemo(() => P.projectProgressRollup({ studies: effectiveStudies, linkedFiles: cfg.linkedFiles }), [effectiveStudies, cfg.linkedFiles]);

  const commit = (edit: P.ProjectEdit) => {
    const next = P.applyProjectEdit(cfg, edit);
    if (live) p.onEditProject?.(edit, next);
    const id = sel?.id || next.projectId;
    if (id) setProjects(P.saveProjectSummary(P.summaryFromConfig({ ...next, projectId: id }, sel?.studies ?? [])));
  };

  const createProject = () => {
    if (!nm.trim()) return;
    const id = P.newProjectId('proj');
    setProjects(P.saveProjectSummary(P.summaryFromConfig({ ...P.DEFAULT_PROJECT_CONFIG, projectId: id, projectName: nm.trim(), projectCode: code.trim(), studyMode: mode, enabledModules: P.defaultModulesForMode(mode) })));
    setSelId(id); setNm(''); setCode(''); setCreating(false);
  };

  const saveToHub = () => {
    const id = cfg.projectId || P.newProjectId('proj'), next: P.ProjectConfig = { ...cfg, projectId: id, projectName: cfg.projectName.trim() || 'Untitled Project' };
    if (p.config) p.onEditProject?.({ change: 'replace', config: next }, next);
    setProjects(P.saveProjectSummary(P.summaryFromConfig(next, sel?.studies ?? []))); setSelId(id);
  };

  const addFile = (name: string, path: string) => commit({ change: 'addLinkedFile', file: { id: P.newProjectId('file'), name: name.trim() || fileName(path), path, kind: lKind, addedAt: new Date().toISOString() } });
  const submitLink = () => { if (lPath.trim()) { addFile(lName, lPath.trim()); setLName(''); setLPath(''); } };

  const activeMods = P.MODULE_CATALOG.filter((m) => cfg.enabledModules[m.key]), [bLbl, bTone] = badgeOf(r.status, r.totalShort);
  const stats = [
    [r.studyCount, r.studyCount === 1 ? 'Study' : 'Studies', ''], [r.totalNodes, 'HAZOP Nodes', ''], [r.totalSheets, 'LOPA Sheets', ''],
    [r.totalOpenActions, 'Recommendations', ''],
    [r.totalShort > 0 ? `${r.totalShort} gaps` : `${r.completionPct}%`, r.totalShort > 0 ? 'LOPA Gaps' : 'Targets Met', r.totalShort > 0 ? ' is-warn' : r.totalMet > 0 ? ' is-success' : ''],
    ...(r.totalCheck ? [[r.totalCheck, 'LOPA Independence Checks', ' is-warn'] as const] : []),
    [r.linkedFileCount, 'Linked Files', ''],
  ] as const;

  return (
    <div className="projects-screen" data-testid="projects-screen">
      <aside className="projects-sidebar" aria-label="Project list">
        <div className="projects-sidebar-head"><h2>Project list</h2><Button kind="primary" onClick={() => setCreating((v) => !v)}>{creating ? 'Cancel' : '+ New'}</Button></div>
        {creating && (
          <div className="new-project-bar">
            <PF id="new-project-name" l="Project Name" v={nm} ph="e.g. Unit 400 Revamp PHA" af enter={createProject} set={setNm} />
            <PF id="new-project-code" l="Project Number" v={code} ph="e.g. PRJ-2026-400" set={setCode} />
            <PF id="new-project-mode" l="Default Study Mode" v={mode} opts={P.STUDY_MODES} set={(v) => setMode(v as P.StudyMode)} />
            <div className="new-project-actions"><Button kind="primary" disabled={!nm.trim()} onClick={createProject}>Create Project</Button></div>
          </div>
        )}
        <div className="projects-list" role="listbox" aria-label="Saved projects">
          {!projects.length ? <div className="projects-empty-sidebar">No named projects yet.</div> : projects.map((proj) => {
            const pr = P.projectProgressRollup(proj), [pl, pt] = badgeOf(pr.status, pr.totalShort), on = proj.id === selId;
            return (
              <button key={proj.id} type="button" role="option" aria-selected={on} className={`project-list-item${on ? ' active' : ''}`} onClick={() => setSelId(proj.id)}>
                <div className="project-list-top"><span className="project-list-name">{proj.projectName || 'Untitled Project'}</span>{proj.projectCode && <span className="project-list-code">{proj.projectCode}</span>}</div>
                <div className="project-list-meta"><span>{pr.studyCount} {pr.studyCount === 1 ? 'study' : 'studies'}</span><span>·</span><Badge l={pl} t={pt} /></div>
              </button>
            );
          })}
        </div>
      </aside>
      <main className="projects-main">
        <header className="projects-header">
          <div><h1>{cfg.projectName || 'Project'}</h1><p className="projects-subtitle">{[cfg.projectCode, cfg.client, cfg.site, cfg.facility].filter(Boolean).join(' · ') || 'Configure project metadata, modules, and linked files.'}</p></div>
          <div className="projects-header-actions">
            <Badge l={bLbl} t={bTone} />
            {!sel && p.config && <Button kind="secondary" onClick={saveToHub}>Save to project list</Button>}
            {sel && p.onCreateStudy && <Button kind="primary" onClick={() => p.onCreateStudy?.(sel)}>+ New Study in Project</Button>}
            {sel && <Button kind="danger" onClick={() => { const xs = P.deleteProjectSummary(sel.id); setProjects(xs); if (selId === sel.id) setSelId(xs[0]?.id ?? ''); }}>Delete Project</Button>}
            {p.onClose && <Button kind="subtle" onClick={p.onClose}>Close</Button>}
          </div>
        </header>
        <section className="project-rollup-strip" aria-label="Project progress summary">{stats.map(([val, lbl, cls]) => <div key={lbl} className={`rollup-stat${cls}`}><div className="rollup-value">{val}</div><div className="rollup-label">{lbl}</div></div>)}</section>
        <Section t="Quick-Launch Workspace Modules" sub={`${activeMods.length} of ${P.MODULE_CATALOG.length} modules active.`}>
          <div className="quick-launch-grid">{activeMods.map((m) => (
            <button key={m.key} type="button" className="module-launch-card" disabled={!p.onOpenModule} onClick={() => p.onOpenModule?.(m.key)}>
              <div className="launch-card-top"><span className="launch-card-title">{m.label}</span>{counts[m.key] !== undefined && <span className="launch-card-count">{counts[m.key]}</span>}</div>
              <span className="launch-card-desc">{m.description}</span>
            </button>
          ))}</div>
        </Section>
        <Section t="Study Mode & Enabled Modules" sub="Switch study presets or toggle modules.">
          <div className="study-mode-pills" role="radiogroup" aria-label="Study mode presets">{P.STUDY_MODES.map((m) => <button key={m.id} type="button" role="radio" aria-checked={cfg.studyMode === m.id} className={`study-mode-pill${cfg.studyMode === m.id ? ' active' : ''}`} onClick={() => commit({ change: 'studyMode', mode: m.id, resetModules: true })}><span className="mode-title">{m.label}</span><span className="mode-desc">{m.description}</span></button>)}</div>
          <div className="module-toggles-grid" aria-label="Individual module toggles">{P.MODULE_CATALOG.map((m) => <label key={m.key} className={`module-toggle-chip${cfg.enabledModules[m.key] ? ' enabled' : ''}`}><input type="checkbox" checked={cfg.enabledModules[m.key]} onChange={(e) => commit({ change: 'toggleModule', module: m.key, enabled: e.target.checked })} /><span>{m.label}</span></label>)}</div>
        </Section>
        <Section t="Project Metadata" sub="Kept in this study and in the project list. The report's cover uses the same client, site, facility and number.">
          <div className="project-meta-grid">
            {META.map(([id, lbl, k, ph]) => <PF key={id} id={id} l={lbl} v={cfg[k]} ph={ph} buffered rk={selId || 'live'} set={(v) => commit({ change: 'metadata', [k]: v })} />)}
            {live && p.onEditScope && <PF id="proj-scope" l="Study scope" v={p.scope ?? ''} area ph="What the study covers, as in Prep" buffered rk={selId || 'live'} set={p.onEditScope} />}
            <PF id="proj-notes" l="Notes" v={cfg.notes} area ph="Boundaries, standards, key assumptions..." buffered rk={selId || 'live'} set={(notes) => commit({ change: 'metadata', notes })} />
          </div>
        </Section>
        {sel && (
          <Section t={`Studies in This Project (${sel.studies.length})`} sub="Open linked .hazw studies.">
            {!sel.studies.length ? <p className="projects-subtitle">No studies attached yet.</p> : <div className="linked-items-list">{sel.studies.map((s) => {
              const h = health(s), cur = Boolean(p.currentStudyPath && p.currentStudyPath === s.path);
              return <Row key={s.path} t={s.title} b={<>{cur && <Badge l="Open" t="info" />}<Badge l={h.label} t={h.tone} /></>} path={`${s.nodes} nodes · ${s.sheets} LOPA · ${s.path}`} open={p.onOpenStudy && !cur ? () => p.onOpenStudy?.(s.path) : undefined} rm={() => { P.removeStudyFromProject(sel.id, s.path); setProjects(P.loadProjects()); }} />;
            })}</div>}
          </Section>
        )}
        <Section t={`Linked Drawings, Checklists & Reference Files (${cfg.linkedFiles.length})`} sub="Attach P&ID PDFs, PFDs, memos, and checklists." act={p.onPickLinkedFile && <Button kind="secondary" onClick={() => void p.onPickLinkedFile?.(lKind).then((x) => x && addFile(x.name, x.path))}>Browse File…</Button>}>
          {cfg.linkedFiles.length > 0 && <div className="linked-items-list">{cfg.linkedFiles.map((f) => <Row key={f.id} t={f.name} b={<Badge l={f.kind} t="neutral" />} path={f.path} kind="secondary" open={f.kind === 'study' && p.onOpenStudy ? () => p.onOpenStudy?.(f.path) : undefined} rm={() => commit({ change: 'removeLinkedFile', id: f.id })} />)}</div>}
          <div className="linked-file-form">
            <PF id="link-kind" l="Type" v={lKind} opts={P.LINKED_FILE_KINDS} set={(v) => setLKind(v as P.LinkedFileKind)} />
            <PF id="link-name" l="Display Name" v={lName} ph="e.g. P&ID-400-01 Rev C" set={setLName} />
            <PF id="link-path" l="File Path" v={lPath} ph="e.g. /drawings/PID-400-01.pdf" enter={submitLink} set={setLPath} />
            <Button kind="secondary" disabled={!lPath.trim()} onClick={submitLink}>Add Link</Button>
          </div>
        </Section>
      </main>
    </div>
  );
}
