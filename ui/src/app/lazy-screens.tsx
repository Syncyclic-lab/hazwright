import { lazy, useMemo, type ComponentType } from 'react';
import type { Action } from '../study/api';
import type { BowtieDiagram } from '../worksheets/bowtie';
import type { ChecklistQuestion } from '../checklists/checklists';
import { governanceOf } from '../study/governance';
import type { Draft, Entries, Index } from '../study/model';
import {
  editProjectAction,
  type LinkedFileKind,
  type ModuleKey,
  type ProjectConfig,
} from '../prep/projects';
import type { StudyRecord } from '../study/model';
import { projectFactsOf, scopeOf, setScopeAction } from '../study/study-details';

export type SectionName = Extract<Action, { do: 'setSection' }>['section'];

const lazyPick = <M, K extends keyof M>(load: () => Promise<M>, key: K) =>
  lazy(() =>
    load().then((m) => ({
      default: m[key] as unknown as ComponentType<M[K] extends ComponentType<infer P> ? P : never>,
    })),
  );

export const LazyImport = lazyPick(() => import('../prep/ImportScreen'), 'Import');
export const LazyPidStudioScreen = lazyPick(() => import('../pid/PidStudioScreen'), 'PidStudioScreen');
export const LazyCmmsScreen = lazyPick(() => import('../connect/CmmsScreen'), 'CmmsScreen');
export const LazyQualityScreen = lazyPick(() => import('../quality/QualityScreen'), 'QualityScreen');
export const LazyRegistersScreen = lazyPick(() => import('../worksheets/RegistersScreen'), 'RegistersScreen');
export const LazyQuickParkingLot = lazyPick(() => import('./GovernanceScreen'), 'QuickParkingLot');
export const LazyAiAssistant = lazyPick(() => import('../connect/AiAssistant'), 'AiAssistant');
export const LazyDailyWrapUp = lazyPick(() => import('./DailyWrapUp'), 'DailyWrapUp');
export const LazyPsiDrawer = lazyPick(() => import('./PsiDrawer'), 'PsiDrawer');
export const LazyNewBowtieDialog = lazyPick(() => import('../worksheets/NewBowtieDialog'), 'NewBowtieDialog');
export const LazyFindReplace = lazyPick(() => import('../worksheets/FindReplace'), 'FindReplace');

export const LazyMethodologyScreen = lazy(async () => {
  const [{ MethodologyScreen }, { applyMethodologyEdit, methodologiesOf }] = await Promise.all([
    import('../worksheets/MethodologyScreen'),
    import('../worksheets/methodologies'),
  ]);
  return {
    default: ({ entries, open, restored, onDraft, onUpdate }: {
      entries: Entries; open?: { assessmentId?: string; groupId?: string } | null; restored: Draft | null; onDraft: (cell: string, text: string | null) => void;
      onUpdate: (build: (cur: Entries) => string) => void;
    }) => {
      const data = useMemo(() => methodologiesOf(entries), [entries]);
      return (
        <MethodologyScreen
          entries={entries}
          data={data}
          initialAssessmentId={open?.assessmentId}
          initialGroupId={open?.groupId}
          restored={restored}
          onDraft={onDraft}
          onEdit={(e) => onUpdate((cur) => JSON.stringify(applyMethodologyEdit(methodologiesOf(cur), e)))}
        />
      );
    },
  };
});

export const LazyChecklistsScreen = lazy(async () => {
  const [{ ChecklistsScreen }, cl] = await Promise.all([import('../checklists/ChecklistsScreen'), import('../checklists/checklists')]);
  return {
    default: (p: {
      entries: Entries;
      onUpdate: (build: (cur: Entries) => string) => void;
      onJumpToNode: (id: string) => void;
      checklistId?: string;
      /** `mark` is the checklists with the question marked as promoted, as JSON. */
      onPromote: (from: { id: string; title: string }, q: ChecklistQuestion, mark: (cur: Entries, itemId: string, text: string, nodeId?: string) => string) => void;
    }) => {
      const data = useMemo(() => {
        const s = cl.checklistsOf(p.entries);
        return s.checklists.length ? s : cl.migrateFromGovernance(governanceOf(p.entries).checklists);
      }, [p.entries]);
      const edited = (cur: Entries, e: Parameters<typeof cl.applyChecklistEdit>[1]) => {
        const s = cl.checklistsOf(cur);
        const base = s.checklists.length ? s : cl.migrateFromGovernance(governanceOf(cur).checklists);
        return JSON.stringify(cl.applyChecklistEdit(base, e));
      };
      return (
        <ChecklistsScreen
          entries={p.entries}
          data={data}
          onEdit={(e) => p.onUpdate((cur) => edited(cur, e))}
          onJumpToNode={p.onJumpToNode}
          initialChecklistId={p.checklistId}
          onPromoteToRecommendation={(from, q) =>
            p.onPromote(from, q, (cur, promotedItemId, recommendationText, linkedNodeId) =>
              edited(cur, { change: 'markPromoted', checklistId: from.id, questionId: q.id, promotedItemId, recommendationText, ...(linkedNodeId ? { linkedNodeId } : {}) }),
            )
          }
        />
      );
    },
  };
});

export const LazyBowtieScreen = lazy(async () => {
  const [{ BowtieScreen }, { bowtiesOf }] = await Promise.all([import('../worksheets/BowtieScreen'), import('../worksheets/bowtie')]);
  return {
    default: (p: {
      activeId: string;
      entries: Entries;
      index: Index;
      onSave: (json: string) => void;
      onExportSvg: (d: BowtieDiagram, svg: string) => void;
    }) => {
      const raw = useMemo(() => bowtiesOf(p.entries), [p.entries]);
      const data = useMemo(() => {
        const hit = p.activeId ? raw.diagrams.find((d) => d.id === p.activeId) : undefined;
        return hit ? { diagrams: [hit, ...raw.diagrams.filter((d) => d.id !== p.activeId)] } : raw;
      }, [raw, p.activeId]);
      return (
        <BowtieScreen
          key={p.activeId || 'bowtie'}
          entries={p.entries}
          index={p.index}
          data={data}
          onSave={(n) => p.onSave(JSON.stringify(n))}
          onExportSvg={p.onExportSvg}
        />
      );
    },
  };
});

export const LazyRevalidationScreen = lazy(async () => {
  const [{ RevalidationScreen }, rev] = await Promise.all([
    import('../reports/RevalidationScreen'),
    import('../reports/revalidation'),
  ]);
  return {
    default: (p: {
      entries: Entries;
      studyTitle: string;
      encrypted: boolean;
      onSaveSection: (s: SectionName, json: string) => void;
      onSend: (action: Action) => void;
      onChange: (build: (latest: Entries) => Action | null) => void;
      onLoadBaseline: () => Promise<{ label: string; records: StudyRecord[] } | null>;
      onJumpToNode: (id: string) => void;
    }) => (
      <RevalidationScreen
        entries={p.entries}
        studyTitle={p.studyTitle}
        encrypted={p.encrypted}
        onSend={p.onSend}
        onLoadBaseline={p.onLoadBaseline}
        onJumpToNode={p.onJumpToNode}
        onChange={p.onChange}
        onSaveAttachments={(n) => p.onSaveSection('attachments', rev.serializeAttachmentsData(n))}
      />
    ),
  };
});

export const LazyProjectsScreen = lazy(async () => {
  const [{ ProjectsScreen }, bt, cl, meth] = await Promise.all([
    import('../prep/ProjectsScreen'),
    import('../worksheets/bowtie'),
    import('../checklists/checklists'),
    import('../worksheets/methodologies'),
  ]);
  return {
    default: (p: {
      config: ProjectConfig | null;
      entries: Entries;
      index: Index;
      baseCounts: Partial<Record<ModuleKey, number>>;
      currentStudyPath: string;
      onChange: (build: (cur: Entries) => Action) => void;
      onOpenModule: (mod: ModuleKey) => void;
      onOpenStudy: (path: string) => void;
      onCreateStudy: () => void;
      onPickLinkedFile: (kind: LinkedFileKind) => Promise<{ name: string; path: string } | null>;
    }) => {
      const moduleCounts = useMemo<Partial<Record<ModuleKey, number>>>(() => {
        const s = cl.checklistsOf(p.entries);
        const c = s.checklists.length ? s : cl.migrateFromGovernance(governanceOf(p.entries).checklists);
        return {
          ...p.baseCounts,
          checklists: c.checklists.length,
          bowties: bt.bowtiesOf(p.entries).diagrams.length,
          methodologies: meth.methodologiesOf(p.entries).assessments.length,
        };
      }, [p.entries, p.baseCounts]);
      const config = useMemo(() => p.config && { ...p.config, ...projectFactsOf(p.entries) }, [p.config, p.entries]);
      return (
        <ProjectsScreen
          config={config}
          scope={scopeOf(p.entries)}
          onEditScope={(scope) => p.onChange((cur) => setScopeAction(cur, scope))}
          entries={p.entries}
          index={p.index}
          moduleCounts={moduleCounts}
          currentStudyPath={p.currentStudyPath}
          onEditProject={(e) => p.onChange((cur) => editProjectAction(cur, e))}
          onOpenModule={p.onOpenModule}
          onOpenStudy={p.onOpenStudy}
          onCreateStudy={p.onCreateStudy}
          onPickLinkedFile={p.onPickLinkedFile}
        />
      );
    },
  };
});
