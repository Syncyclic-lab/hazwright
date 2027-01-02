import { lazy, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import type { Action } from '../study/api';
import type { BowtieDiagram } from '../worksheets/bowtie';
import type { ChecklistQuestion } from '../checklists/checklists';
import { governanceOf } from '../study/governance';
import type { Entries, Index } from '../study/model';
import {
  applyProjectEdit,
  projectOf,
  serializeProjectConfig,
  type LinkedFileKind,
  type ModuleKey,
  type ProjectConfig,
} from '../prep/projects';
import type { StudyRecord } from '../study/model';
import { Button } from '../shared/ui';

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
export const LazyFindReplace = lazyPick(() => import('../worksheets/FindReplace'), 'FindReplace');

export const LazyMethodologyScreen = lazy(async () => {
  const [{ MethodologyScreen }, { applyMethodologyEdit, methodologiesOf }] = await Promise.all([
    import('../worksheets/MethodologyScreen'),
    import('../worksheets/methodologies'),
  ]);
  return {
    default: ({ entries, open, onUpdate }: { entries: Entries; open?: { assessmentId?: string; groupId?: string } | null; onUpdate: (build: (cur: Entries) => string) => void }) => {
      const data = useMemo(() => methodologiesOf(entries), [entries]);
      return (
        <MethodologyScreen
          entries={entries}
          data={data}
          initialAssessmentId={open?.assessmentId}
          initialGroupId={open?.groupId}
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
      onUpdate: (build: (cur: Entries) => string) => void;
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
      return (
        <ProjectsScreen
          config={p.config}
          entries={p.entries}
          index={p.index}
          moduleCounts={moduleCounts}
          currentStudyPath={p.currentStudyPath}
          onEditProject={(e) => p.onUpdate((cur) => serializeProjectConfig(applyProjectEdit(projectOf(cur), e)))}
          onOpenModule={p.onOpenModule}
          onOpenStudy={p.onOpenStudy}
          onCreateStudy={p.onCreateStudy}
          onPickLinkedFile={p.onPickLinkedFile}
        />
      );
    },
  };
});

const KEY_HELP = [
  ['Enter', 'Save and move on'],
  ['Ctrl+Enter', 'New cause'],
  ['Down, then Enter', 'Reuse wording'],
  ['Ctrl+Z, Ctrl+Y', 'Undo, redo'],
  ['Ctrl+D', 'Copy cause'],
  ['Ctrl+E', 'Shared words: all rows or one'],
  ['Ctrl+F, Ctrl+H', 'Find, replace'],
  ['Ctrl+Shift+N', 'Quick parking lot'],
  ['Ctrl+Shift+Q', 'PSI / Parking Lot drawer'],
  ['Ctrl+Shift+A', 'AI Assistant'],
  ['Ctrl+Shift+D', 'Row spacing'],
  ['Ctrl+Shift+P', 'Freeze Room view'],
  ['Ctrl+K', 'Any command'],
];

export function KeysPopover() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={box} className="keys">
      <Button
        kind="subtle"
        className="keys-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Keys
      </Button>
      {open && (
        <div className="keys-popover" role="dialog" aria-label="Keyboard shortcuts">
          <dl>
            {KEY_HELP.map(([keys, does]) => (
              <div key={keys}>
                <dt>{keys}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
