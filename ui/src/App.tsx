// Holds the screen's copy of the study, sends each action to Rust,
// and applies the small patch that comes back.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { api, lanRoom, room, type Action, type LanStatus, type ScenarioItemInput } from './api';
import { APPEARANCE_ID, appearanceOf, applyAppearanceToDocument } from './appearance';
import { evaluateAutoLopa } from './auto-lopa';
import type { AiSuggestion, AiTaskId } from './ai';
import type { BowtieDiagram } from './bowtie';
import { planBulkDelete } from './bulk';
import type { ChecklistQuestion } from './checklists';
import { newId } from './columns';
import { Commands, type Command } from './Commands';
import { useDensity } from './density';
import { DropHint, useFileDrop } from './drop';
import { fit } from './fit';
import { governanceOf, type ParkingCategory } from './governance';
import { setupOf } from './hazop';
import { LanShareDialog } from './LanShareDialog';
import { NOTHING, recorded } from './lookback';
import { formatNumber, KEY as LOPA_KEY, summarize } from './lopa';
import { Lopa } from './LopaScreen';
import { Menu } from './Menu';
import type { StudyMode } from './methodologies';
import {
  applyPatch, buildIndex, causeCountLabel, causeText, DEFAULT_DEVIATIONS, scenariosOf, toEntries,
  type Draft, type Entries, type Entry, type Index, type Opened, type Patch, type RoomData, type RoomViewMode,
} from './model';
import { NewStudy, type NewStudyChoice } from './NewStudy';
import type { CausePastePlan } from './paste';
import {
  applyPidEdit, nextPinLabel, pidStudioOf, sanitizePidStudioForSave,
  type PidEdit, type PidPhaPin, type PidViewport,
} from './pid-studio';
import type { CreatePhaFromPinRequest, CreatePhaFromPinResult } from './PidStudioScreen';
import { discussing, parseLiveEdit } from './projector';
import {
  applyProjectEdit, defaultModulesForMode, projectOf, serializeProjectConfig,
  type LinkedFileKind, type ModuleKey, type ProjectConfig,
} from './projects';
import {
  auditStudy, DEVIATION_STATUS_KEY, isDeviationResolved, qualitySummaryText,
  type DeviationStatus, type JumpTarget,
} from './quality';
import { qualityConfigOf, setQualityConfigAction } from './quality-rules';
import { addTemplate, remember, sortDropped, tally } from './recent';
import type { RegisterTab } from './registers';
import { ReportScreen } from './ReportScreen';
import type { StudyRecord } from './revalidation';
import { matrixOf } from './risk';
import { lopaPills } from './row';
import { latestEvery, replaces, typedText } from './saving';
import {
  ATTENDEE_DISCIPLINES, addParkingLotItem, formatLocalDate, getActiveSession, inferDiscipline,
  promoteParkingLotItem, serializeSessionLog, sessionsOf, stampNodeInActiveSession,
  type AttendeeDiscipline, type ParkingLotCategory, type ParkingLotItem, type SessionAttendee, type SessionLogData, type WorkshopSession,
} from './session-log';
import { SessionStampBar } from './SessionStampBar';
import { Setup, TABS } from './Setup';
import type { ProceedingSlice } from './scenario-copy';
import { Sheet, type CopiedConsequence, type Edits, type ParkCellTarget } from './Sheet';
import {
  buildMergeAction, computeDeleteImpact, planDuplicateCauseMerges, resolveActiveRowTarget,
} from './sheet-model';
import { withNumbers } from './standard';
import { StatusBar } from './StatusBar';
import { causeGroups, deviationCounts } from './study-walk';
import { StudyTree } from './StudyTree';
import { buildTagCatalog, type TagCatalogEntry } from './tags';
import { Button, Dialog, Message } from './ui';
import { Welcome } from './Welcome';
import './session-log.scss';

type AuditResult = ReturnType<typeof auditStudy>;
type SectionName = Extract<Action, { do: 'setSection' }>['section'];
type Study = { path: string; title: string; entries: Entries; undo: string | null; redo: string | null; encrypted: boolean };
type Unsaved = { action: Action; words: string; reason: string };
type DeleteConfirm = {
  action: Action;
  primaryText: string;
  title: string;
  summary: string;
  deletedMessage: string;
  lopaSheets: string[];
  onDone?: () => void;
};
type PromoteTarget = {
  recText: string;
  fallbackCause: string;
  label: string;
  nodeId: string;
  deviationId: string;
  causeId: string;
  markPromoted: (id: string) => void;
};
type UnlockState = {
  kind: 'study' | 'baseline';
  path: string;
  pass: string;
  busy: boolean;
  error: string;
  resolve?: (val: { label: string; records: StudyRecord[] } | null) => void;
};
type View =
  | 'projects' | 'hazop' | 'lopa' | 'pid' | 'checklists' | 'bowtie' | 'methodologies'
  | 'registers' | 'revalidation' | 'cmms' | 'quality' | 'report' | 'setup';

const lazyPick = <M, K extends keyof M>(load: () => Promise<M>, key: K) =>
  lazy(() => load().then((m) => ({ default: m[key] as unknown as ComponentType<M[K] extends ComponentType<infer P> ? P : never> })));

const LazyImport = lazyPick(() => import('./ImportScreen'), 'Import');
const LazyPidStudioScreen = lazyPick(() => import('./PidStudioScreen'), 'PidStudioScreen');
const LazyCmmsScreen = lazyPick(() => import('./CmmsScreen'), 'CmmsScreen');
const LazyQualityScreen = lazyPick(() => import('./QualityScreen'), 'QualityScreen');
const LazyRegistersScreen = lazyPick(() => import('./RegistersScreen'), 'RegistersScreen');
const LazyQuickParkingLot = lazyPick(() => import('./GovernanceScreen'), 'QuickParkingLot');
const LazyAiAssistant = lazyPick(() => import('./AiAssistant'), 'AiAssistant');
const LazyDailyWrapUp = lazyPick(() => import('./DailyWrapUp'), 'DailyWrapUp');
const LazyPsiDrawer = lazyPick(() => import('./PsiDrawer'), 'PsiDrawer');
const LazyFindReplace = lazyPick(() => import('./FindReplace'), 'FindReplace');

const LazyMethodologyScreen = lazy(async () => {
  const [{ MethodologyScreen }, { applyMethodologyEdit, methodologiesOf }] = await Promise.all([
    import('./MethodologyScreen'), import('./methodologies'),
  ]);
  return {
    default: ({ entries, onUpdate }: { entries: Entries; onUpdate: (build: (cur: Entries) => string) => void }) => {
      const data = useMemo(() => methodologiesOf(entries), [entries]);
      return (
        <MethodologyScreen
          entries={entries} data={data}
          onEdit={(e) => onUpdate((cur) => JSON.stringify(applyMethodologyEdit(methodologiesOf(cur), e)))}
        />
      );
    },
  };
});

const LazyChecklistsScreen = lazy(async () => {
  const [{ ChecklistsScreen }, cl] = await Promise.all([import('./ChecklistsScreen'), import('./checklists')]);
  return {
    default: (p: {
      entries: Entries; onUpdate: (build: (cur: Entries) => string) => void; onJumpToNode: (id: string) => void; undo: string | null; onUndo: () => void;
      onPromote: (q: ChecklistQuestion, nodeId: string | undefined, mark: (id: string) => void) => void;
    }) => {
      const data = useMemo(() => {
        const s = cl.checklistsOf(p.entries);
        return s.checklists.length ? s : cl.migrateFromGovernance(governanceOf(p.entries).checklists);
      }, [p.entries]);
      const edit = (e: Parameters<typeof cl.applyChecklistEdit>[1]) =>
        p.onUpdate((cur) => {
          const s = cl.checklistsOf(cur);
          const base = s.checklists.length ? s : cl.migrateFromGovernance(governanceOf(cur).checklists);
          return JSON.stringify(cl.applyChecklistEdit(base, e));
        });
      return (
        <ChecklistsScreen
          entries={p.entries} data={data} onEdit={edit} onJumpToNode={p.onJumpToNode} undo={p.undo} onUndo={p.onUndo}
          onPromoteToRecommendation={(cid, q, nid) =>
            p.onPromote(q, nid, (promotedItemId) => edit({ change: 'markPromoted', checklistId: cid, questionId: q.id, promotedItemId }))
          }
        />
      );
    },
  };
});

const LazyBowtieScreen = lazy(async () => {
  const [{ BowtieScreen }, { bowtiesOf }] = await Promise.all([import('./BowtieScreen'), import('./bowtie')]);
  return {
    default: (p: { activeId: string; entries: Entries; index: Index; onSave: (json: string) => void; onExportSvg: (d: BowtieDiagram, svg: string) => void }) => {
      const raw = useMemo(() => bowtiesOf(p.entries), [p.entries]);
      const data = useMemo(() => {
        const hit = p.activeId ? raw.diagrams.find((d) => d.id === p.activeId) : undefined;
        return hit ? { diagrams: [hit, ...raw.diagrams.filter((d) => d.id !== p.activeId)] } : raw;
      }, [raw, p.activeId]);
      return <BowtieScreen key={p.activeId || 'bowtie'} entries={p.entries} index={p.index} data={data} onSave={(n) => p.onSave(JSON.stringify(n))} onExportSvg={p.onExportSvg} />;
    },
  };
});

const LazyRevalidationScreen = lazy(async () => {
  const [{ RevalidationScreen }, rev] = await Promise.all([import('./RevalidationScreen'), import('./revalidation')]);
  return {
    default: (p: {
      entries: Entries; studyTitle: string; onSaveSection: (s: SectionName, json: string) => void;
      onLoadBaseline: () => Promise<{ label: string; records: StudyRecord[] } | null>; onJumpToNode: (id: string) => void;
    }) => (
      <RevalidationScreen
        entries={p.entries} studyTitle={p.studyTitle} onLoadBaseline={p.onLoadBaseline} onJumpToNode={p.onJumpToNode}
        onSaveRevalidation={(n) => p.onSaveSection('revalidation', rev.serializeRevalidationData(n))}
        onSaveAttachments={(n) => p.onSaveSection('attachments', rev.serializeAttachmentsData(n))}
      />
    ),
  };
});

const LazyProjectsScreen = lazy(async () => {
  const [{ ProjectsScreen }, bt, cl, meth] = await Promise.all([
    import('./ProjectsScreen'), import('./bowtie'), import('./checklists'), import('./methodologies'),
  ]);
  return {
    default: (p: {
      config: ProjectConfig | null; entries: Entries; index: Index; baseCounts: Partial<Record<ModuleKey, number>>;
      currentStudyPath: string; onUpdate: (build: (cur: Entries) => string) => void; onOpenModule: (mod: ModuleKey) => void;
      onOpenStudy: (path: string) => void; onCreateStudy: () => void;
      onPickLinkedFile: (kind: LinkedFileKind) => Promise<{ name: string; path: string } | null>;
    }) => {
      const moduleCounts = useMemo<Partial<Record<ModuleKey, number>>>(() => {
        const s = cl.checklistsOf(p.entries);
        const c = s.checklists.length ? s : cl.migrateFromGovernance(governanceOf(p.entries).checklists);
        return {
          ...p.baseCounts, checklists: c.checklists.length,
          bowties: bt.bowtiesOf(p.entries).diagrams.length, methodologies: meth.methodologiesOf(p.entries).assessments.length,
        };
      }, [p.entries, p.baseCounts]);
      return (
        <ProjectsScreen
          config={p.config} entries={p.entries} index={p.index} moduleCounts={moduleCounts} currentStudyPath={p.currentStudyPath}
          onEditProject={(e) => p.onUpdate((cur) => serializeProjectConfig(applyProjectEdit(projectOf(cur), e)))} onOpenModule={p.onOpenModule}
          onOpenStudy={p.onOpenStudy} onCreateStudy={p.onCreateStudy} onPickLinkedFile={p.onPickLinkedFile}
        />
      );
    },
  };
});

const KEY_HELP = [
  ['Enter', 'Save and move on'], ['Ctrl+Enter', 'New cause'], ['Down, then Enter', 'Reuse wording'],
  ['Ctrl+Z, Ctrl+Y', 'Undo, redo'], ['Ctrl+D', 'Copy cause'], ['Ctrl+E', 'Shared words: all rows or one'],
  ['Ctrl+F, Ctrl+H', 'Find, replace'], ['Ctrl+Shift+N', 'Quick parking lot'], ['Ctrl+Shift+Q', 'PSI / Parking Lot drawer'],
  ['Ctrl+Shift+A', 'AI Assistant'], ['Ctrl+Shift+D', 'Row spacing'], ['Ctrl+Shift+P', 'Freeze Room view'], ['Ctrl+K', 'Any command'],
];

const GO_TO_SPECS: { view: View; name: string; keys?: string; keywords?: string; registersTab?: RegisterTab }[] = [
  { view: 'projects', name: 'Go to Project', keywords: 'hub modules study mode files' },
  { view: 'hazop', name: 'Go to HAZOP' },
  { view: 'lopa', name: 'Go to LOPA', keys: 'Ctrl+L' },
  { view: 'pid', name: 'Go to P&ID Studio', keywords: 'pid drawings pdf markup nodes pins bookmarks' },
  { view: 'checklists', name: 'Go to Checklists', keywords: 'osha human factors facility siting compliance builder' },
  { view: 'bowtie', name: 'Go to Bowtie', keywords: 'barriers threats top event consequences degradation svg' },
  { view: 'methodologies', name: 'Go to Risk Assessments', keywords: 'tra jsa what-if fmea rpn swift custom methodology' },
  { view: 'registers', name: 'Go to Registers', keywords: 'recommendations safeguards ipl high risk scenarios', registersTab: 'recommendations' },
  { view: 'registers', name: 'Go to SCE Register', keywords: 'safety critical equipment tags ipl independence pfd rrf', registersTab: 'sce' },
  { view: 'revalidation', name: 'Go to Revalidation & MOC', keywords: '5-year diff baseline change log moc attachments appendices' },
  { view: 'cmms', name: 'Go to CMMS / Action Sync', keywords: 'sap pm maximo jira webhook work order notification actions sync' },
  { view: 'quality', name: 'Go to Quality', keywords: 'audit completeness issues checks review' },
  { view: 'report', name: 'Go to Report', keywords: 'pdf export print word excel template' },
];

const HEADER_MODULES: { key?: ModuleKey; view: View; label: string }[] = [
  { key: 'hazop', view: 'hazop', label: 'HAZOP' },
  { key: 'lopa', view: 'lopa', label: 'LOPA' },
  { key: 'pid', view: 'pid', label: 'P&ID' },
  { key: 'checklists', view: 'checklists', label: 'Checklists' },
  { view: 'report', label: 'Report' },
];

const TOOL_ITEMS: { view: View; label: string; shortLabel: string; registersTab?: RegisterTab }[] = [
  { view: 'bowtie', label: 'Bowtie', shortLabel: 'Bowtie' },
  { view: 'methodologies', label: 'Methods', shortLabel: 'Methods' },
  { view: 'registers', label: 'Registers & SCE', shortLabel: 'Registers', registersTab: 'recommendations' },
  { view: 'revalidation', label: 'Revalidation & MOC', shortLabel: 'Revalidation' },
  { view: 'cmms', label: 'CMMS / Action Sync', shortLabel: 'CMMS' },
  { view: 'quality', label: 'Quality', shortLabel: 'Quality' },
  { view: 'projects', label: 'Project', shortLabel: 'Project' },
];

const EMPTY_MAP: Entries = new Map();
const EMPTY_TAGS: TagCatalogEntry[] = [];
const DEFAULT_GOV_CHECKLIST_IDS = new Set(['human-factors', 'facility-siting', 'previous-incidents']);
const baseFileName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const created = (patch: Patch, kind: Entry['kind']) => patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;

export function mapGovParkingCategory(cat: ParkingCategory): ParkingLotCategory {
  if (cat === 'question') return 'question';
  if (cat === 'data-needed') return 'psi-gap';
  if (cat === 'action') return 'action';
  if (cat === 'follow-up') return 'follow-up';
  return 'off-topic';
}

function KeysPopover() {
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

function sameTagCatalog(a: TagCatalogEntry[], b: TagCatalogEntry[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x.tag !== y.tag || x.count !== y.count || x.inPid !== y.inPid || x.nodeIds.length !== y.nodeIds.length) return false;
  }
  return true;
}

const isPassphraseError = (reason: unknown) =>
  /This study is encrypted|That passphrase did not unlock|PassphraseRequired/.test(String(reason));

const isDamagedError = (reason: unknown) => /damaged/i.test(String(reason));

function enclosingNodeId(entries: Entries, id: string | null | undefined): string | null {
  for (let cur = id ? entries.get(id) : undefined, g = 0; cur && g < 12; g++) {
    if (cur.kind === 'node') return cur.id;
    cur = cur.parent ? entries.get(cur.parent) : undefined;
  }
  return null;
}

export function resolveNodeIdBeforeAction(entries: Entries, action: Action): string | null {
  switch (action.do) {
    case 'addDeviation': return action.node;
    case 'addScenario': return enclosingNodeId(entries, action.deviation);
    case 'addConsequence': return enclosingNodeId(entries, action.cause);
    case 'mergeCauses': return enclosingNodeId(entries, action.into);
    case 'addItem': return enclosingNodeId(entries, action.scenario);
    case 'editItem': return enclosingNodeId(entries, action.link);
    case 'setText': case 'setValues': case 'copyScenario': case 'copyCause': case 'move': case 'delete':
      return enclosingNodeId(entries, action.id);
    case 'copyScenarioTo': case 'moveConsequence':
      return enclosingNodeId(entries, action.targetCause) ?? enclosingNodeId(entries, action.id);
    case 'batch':
      for (const sub of action.actions) {
        const found = resolveNodeIdBeforeAction(entries, sub);
        if (found) return found;
      }
      return null;
    default: return null;
  }
}

export function undoLabelForAction(action: Action): string {
  switch (action.do) {
    case 'addNode': return 'add node';
    case 'addDeviation': return 'add deviation';
    case 'addScenario': return 'add cause';
    case 'addConsequence': return 'add consequence';
    case 'copyScenario': return 'copy consequence';
    case 'copyScenarioTo': return 'paste consequence';
    case 'moveConsequence': return 'move consequence';
    case 'copyCause': return 'copy cause';
    case 'mergeCauses': return 'merge causes';
    case 'setText': return 'edit text';
    case 'setValues':
      return Object.keys(action.values).every((k) => k.startsWith('risk.')) ? 'rate risk' : 'edit value';
    case 'matrix': return 'change risk matrix';
    case 'addLopa': return 'add LOPA';
    case 'copyLopa': return 'copy LOPA';
    case 'addLopaRow': return action.kind === 'layer' ? 'add protection layer' : 'add modifier';
    case 'lopa': return 'change LOPA setup';
    case 'hazop': return 'change HAZOP setup';
    case 'report': return 'change report';
    case 'governance': return 'change governance';
    case 'setSection': return `edit ${action.section}`;
    case 'useSetup': return 'load setup file';
    case 'addItem': return action.kind === 'safeguard' ? 'add safeguard' : 'add recommendation';
    case 'editItem': return action.everywhere ? 'reword everywhere' : 'reword here';
    case 'delete': return 'delete';
    case 'move': return 'move';
    case 'batch': return action.label || 'batch edit';
  }
}

function actionTouchesSessions(action: Action): boolean {
  if (action.do === 'setSection' && action.section === 'sessions') return true;
  if (action.do === 'batch') return action.actions.some(actionTouchesSessions);
  return false;
}

/** Bundles an active-session node stamp into the same undoable batch as the edit (B4). */
export function withSessionStamp(entries: Entries, action: Action): Action {
  if (actionTouchesSessions(action)) return action;
  const currentSessions = sessionsOf(entries);
  const activeSession = getActiveSession(currentSessions);
  if (!activeSession) return action;
  const stampedId = resolveNodeIdBeforeAction(entries, action);
  if (!stampedId || activeSession.touchedNodeIds.includes(stampedId)) return action;
  const stampAction: Action = {
    do: 'setSection',
    section: 'sessions',
    json: serializeSessionLog(stampNodeInActiveSession(currentSessions, stampedId)),
  };
  if (action.do === 'batch') {
    return { do: 'batch', label: action.label, actions: [...action.actions, stampAction] };
  }
  return { do: 'batch', label: undoLabelForAction(action), actions: [action, stampAction] };
}

/** Idempotently migrates legacy `setup:governance` parking lot, sessions, and checklists into unified stores and clears the legacy copies (B5, N2). */
export async function buildLegacyGovernanceMigration(entries: Entries): Promise<Action[]> {
  if (!entries.has('setup:governance')) return [];
  const gov = governanceOf(entries);
  const actions: Action[] = [];

  const hasLegacyParking = gov.parkingLot.length > 0;
  const hasLegacySessions = gov.sessions.length > 0;
  const hasGovChecklistData = (c: (typeof gov.checklists)[number]) =>
    !DEFAULT_GOV_CHECKLIST_IDS.has(c.id) ||
    c.questions.some((q) => q.status !== 'unanswered' || q.notes.trim() || q.recommendationText?.trim());
  const hasLegacyChecklists = gov.checklists.some(hasGovChecklistData);

  if (!hasLegacyParking && !hasLegacySessions && !hasLegacyChecklists) return [];

  const curSessions = sessionsOf(entries);
  let nextSessions = curSessions;
  let sessionsChanged = false;

  const existingParkingIds = new Set(curSessions.parkingLot.map((p) => p.id));
  const migratedParking = gov.parkingLot
    .filter((item) => item.text.trim() && !existingParkingIds.has(item.id))
    .map((item) => ({
      id: item.id,
      category: mapGovParkingCategory(item.category),
      title: item.text.trim(),
      detail: item.resolution?.trim() ?? '',
      ...(item.nodeId ? { nodeId: item.nodeId } : {}),
      ...(item.deviationId ? { deviationId: item.deviationId } : {}),
      owner: item.owner?.trim() ?? '',
      resolved: item.status === 'resolved' || item.status === 'promoted',
      createdAt: item.createdAt || new Date().toISOString(),
    }));
  if (migratedParking.length) {
    nextSessions = { ...nextSessions, parkingLot: [...nextSessions.parkingLot, ...migratedParking] };
    sessionsChanged = true;
  }

  const existingSessionIds = new Set(curSessions.sessions.map((s) => s.id));
  const memberById = new Map(gov.members.map((m) => [m.id, m]));
  const migratedSessions: WorkshopSession[] = gov.sessions
    .filter((gs) => !existingSessionIds.has(gs.id))
    .map((gs) => {
      const attendees: SessionAttendee[] = gs.attendeeIds
        .map((mid) => memberById.get(mid))
        .filter((m): m is NonNullable<typeof m> => Boolean(m && m.name.trim()))
        .map((m) => {
          const disc = (ATTENDEE_DISCIPLINES as readonly string[]).includes(m.discipline)
            ? (m.discipline as AttendeeDiscipline)
            : inferDiscipline(`${m.discipline} ${m.role}`);
          return {
            id: m.id,
            name: m.name.trim(),
            role: m.role.trim(),
            discipline: disc,
            qualifications: '',
            ...(m.company.trim() ? { company: m.company.trim() } : {}),
          };
        });
      return {
        id: gs.id,
        label: gs.label.trim() || 'Workshop Session',
        date: gs.date || formatLocalDate(),
        startTime: '08:00',
        ...(gs.notes.trim() ? { notes: gs.notes.trim() } : {}),
        attendees,
        touchedNodeIds: [],
      };
    });
  if (migratedSessions.length) {
    nextSessions = { ...nextSessions, sessions: [...nextSessions.sessions, ...migratedSessions] };
    sessionsChanged = true;
  }

  if (sessionsChanged) {
    actions.push({ do: 'setSection', section: 'sessions', json: serializeSessionLog(nextSessions) });
  }

  if (hasLegacyChecklists) {
    const cl = await import('./checklists');
    if (!entries.has('setup:checklists')) {
      const migrated = cl.migrateFromGovernance(gov.checklists);
      if (migrated.checklists.length) {
        actions.push({ do: 'setSection', section: 'checklists', json: JSON.stringify(migrated) });
      }
    } else {
      const existing = cl.checklistsOf(entries);
      const existingIds = new Set(existing.checklists.map((c) => c.id));
      const missing = gov.checklists.filter((c) => !existingIds.has(c.id) && hasGovChecklistData(c));
      if (missing.length) {
        const migratedMissing = cl.migrateFromGovernance(missing).checklists;
        actions.push({
          do: 'setSection',
          section: 'checklists',
          json: JSON.stringify({ checklists: [...existing.checklists, ...migratedMissing] }),
        });
      }
    }
  }

  actions.push({
    do: 'governance',
    edit: {
      change: 'replace',
      data: {
        ...gov,
        parkingLot: [],
        sessions: [],
        checklists: [],
      },
    },
  });

  return actions;
}

function primaryViewForMode(mode: StudyMode): View {
  if (mode === 'lopa-only') return 'lopa';
  if (mode === 'pid-pha') return 'pid';
  if (mode === 'checklists-only') return 'checklists';
  if (mode === 'bowtie-only') return 'bowtie';
  if (mode === 'whatif-checklist' || mode === 'dha' || mode === 'risk-assessment') return 'methodologies';
  return 'hazop';
}

export function App() {
  const [study, setStudy] = useState<Study | null>(null);
  const [view, setView] = useState<View>('hazop');
  const [sheetId, setSheetId] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [deviationId, setDeviationId] = useState('');
  const [restored, setRestored] = useState<Draft | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [findOpen, setFindOpen] = useState<'find' | 'replace' | null>(null);
  const [quickParkingOpen, setQuickParkingOpen] = useState(false);
  const [parkCellTarget, setParkCellTarget] = useState<ParkCellTarget | null>(null);
  const [formulasApproved, setFormulasApproved] = useState(true);
  const [wrapUpOpen, setWrapUpOpen] = useState(false);
  const [psiDrawerOpen, setPsiDrawerOpen] = useState(false);
  const [activeBowtieId, setActiveBowtieId] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [aiEverOpened, setAiEverOpened] = useState(false);
  const [pidPdfBytes, setPidPdfBytes] = useState<Map<string, Uint8Array>>(() => new Map());
  const [returnToPid, setReturnToPid] = useState<PidViewport | null>(null);
  const [pidInitialViewport, setPidInitialViewport] = useState<PidViewport | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [unlock, setUnlock] = useState<UnlockState | null>(null);
  const [encCopy, setEncCopy] = useState<{ pass: string; confirm: string } | null>(null);
  const [promote, setPromote] = useState<PromoteTarget | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirm | null>(null);
  const [mergeDialog, setMergeDialog] = useState<'deviation' | 'study' | null>(null);
  const [registersTab, setRegistersTab] = useState<RegisterTab>('recommendations');
  const [sessionStartReq, setSessionStartReq] = useState(0);
  const [setupTab, setSetupTab] = useState<string>();
  const [error, setError] = useState('');
  const [damagedStudy, setDamagedStudy] = useState<{ path: string; passphrase?: string } | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [note, setNote] = useState('');
  const [noteUndo, setNoteUndo] = useState(false);
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const [density, switchDensity] = useDensity();
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomFrozen, setRoomFrozen] = useState(false);
  const [lanShareOpen, setLanShareOpen] = useState(false);
  const [lanStatus, setLanStatus] = useState<LanStatus | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const lanRunning = Boolean(lanStatus?.running);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [allDeviationsView, setAllDeviationsView] = useState(false);
  const [copiedConsequence, setCopiedConsequence] = useState<CopiedConsequence | null>(null);
  const [copiedSlice, setCopiedSlice] = useState<ProceedingSlice | null>(null);
  const [idleAudit, setIdleAudit] = useState<AuditResult | null>(null);
  const [tagCatalog, setTagCatalog] = useState<TagCatalogEntry[]>(EMPTY_TAGS);

  useEffect(() => {
    if (aiOpen && !aiEverOpened) setAiEverOpened(true);
  }, [aiOpen, aiEverOpened]);

  // Block browser default context menu outside editable text inputs (#26).
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.matches('input, textarea') || target.isContentEditable || target.closest('[contenteditable="true"]'))) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('contextmenu', onContextMenu);
    return () => window.removeEventListener('contextmenu', onContextMenu);
  }, []);

  const entries = study?.entries ?? EMPTY_MAP;
  const index = useMemo(() => buildIndex(entries), [entries]);
  const sheets = useMemo(() => (study ? summarize(study.entries, index) : []), [study, index]);

  const projectEntry = entries.get('setup:project');
  const projectConfig = useMemo(() => (study ? projectOf(entries) : null), [Boolean(study), projectEntry]);
  const modules = projectConfig?.enabledModules ?? defaultModulesForMode('hazop-lopa');
  const pidEntry = entries.get('setup:pid');
  const pidData = useMemo(() => pidStudioOf(entries), [pidEntry]);
  const sessionsEntry = entries.get('setup:sessions');
  const sessionsData = useMemo(() => sessionsOf(entries), [sessionsEntry]);
  const activeSession = useMemo(() => getActiveSession(sessionsData), [sessionsData]);
  const { parkingCount, psiCount } = useMemo(() => {
    let park = 0, psi = 0;
    for (const item of sessionsData.parkingLot) {
      if (!item.resolved) {
        park++;
        if (item.category === 'psi-gap') psi++;
      }
    }
    return { parkingCount: park, psiCount: psi };
  }, [sessionsData.parkingLot]);
  const hazopEntry = entries.get('setup:hazop');
  const setup = useMemo(() => setupOf(entries), [hazopEntry]);
  const matrixEntry = entries.get('setup:matrix');
  const matrix = useMemo(() => matrixOf(entries), [matrixEntry]);
  const appearanceEntry = entries.get(APPEARANCE_ID);
  const appearance = useMemo(() => appearanceOf(entries), [appearanceEntry]);

  useEffect(() => {
    applyAppearanceToDocument(appearance, density);
    document.querySelectorAll<HTMLElement>('.cell textarea').forEach(fit);
  }, [appearance, density]);

  const liveAudit = useMemo(() => (study && view === 'quality' ? auditStudy(study.entries, index, formulasApproved) : null), [study, view, index, formulasApproved]);
  useEffect(() => {
    if (!study) return void setIdleAudit(null);
    if (view === 'quality') return;
    const timer = setTimeout(() => setIdleAudit(auditStudy(study.entries, index, formulasApproved)), idleAudit ? 250 : 40);
    return () => clearTimeout(timer);
  }, [study?.entries, index, view, formulasApproved]);
  const audit = liveAudit ?? idleAudit;

  const needsTags = view === 'hazop' || view === 'lopa' || view === 'pid';
  useEffect(() => {
    if (!study) return void setTagCatalog(EMPTY_TAGS);
    if (!needsTags) return;
    const timer = setTimeout(() => {
      const next = buildTagCatalog(study.entries, pidData);
      setTagCatalog((prev) => (sameTagCatalog(prev, next) ? prev : next.length ? next : EMPTY_TAGS));
    }, tagCatalog === EMPTY_TAGS ? 40 : 180);
    return () => clearTimeout(timer);
  }, [study?.entries, pidData, needsTags]);

  const node = index.nodes.find((n) => n.id === nodeId) ?? index.nodes[0];
  const deviations = node ? index.childrenOf(node.id) : [];
  const deviation = deviations.find((d) => d.id === deviationId) ?? deviations[0];

  const queue = useRef(Promise.resolve());
  const focusNext = useRef<string | null>(null);
  const selectNext = useRef(false);
  const typing = useRef<{ scenario: string | null; cell: string | null; text: string }>({ scenario: null, cell: null, text: '' });
  const stayOpen = useRef(false);
  const roomData = useRef<RoomData | null>(null);
  const studyRef = useRef<Study | null>(null);
  const entriesRef = useRef<Entries>(EMPTY_MAP);
  const deviationRef = useRef(deviation);
  deviationRef.current = deviation;

  const run = useCallback((work: () => Promise<void>) => {
    queue.current = queue.current.then(work).catch((reason) => setError(String(reason)));
  }, []);

  const draftCopy = useMemo(() => latestEvery(250, (draft: Draft) => run(() => api.saveDraft(JSON.stringify(draft)))), [run]);

  const receive = useCallback((patch: Patch) => {
    setError('');
    const current = studyRef.current;
    if (!current) return;
    const nextEntries = applyPatch(current.entries, patch);
    const nextStudy: Study = { ...current, entries: nextEntries, undo: patch.undo, redo: patch.redo };
    studyRef.current = nextStudy;
    entriesRef.current = nextEntries;
    setStudy(nextStudy);
  }, []);

  const apply = useCallback(
    async (action: Action) => {
      const p = await api.apply(action);
      receive(p);
      return p;
    },
    [receive],
  );

  const applyInQueue = useCallback(
    async (action: Action, after?: (patch: Patch) => void) => {
      const stillUnsaved = (list: Unsaved[]) => list.filter((u) => !replaces(action, u.action));
      const beforeEntries = studyRef.current?.entries ?? entriesRef.current;
      const effectiveAction = withSessionStamp(beforeEntries, action);
      let patch: Patch;
      try {
        patch = await api.apply(effectiveAction);
      } catch (reason) {
        const words = typedText(action);
        if (words === null) throw reason;
        stayOpen.current = true;
        setUnsaved((list) => [...stillUnsaved(list), { action, words, reason: String(reason) }]);
        return;
      }
      setUnsaved(stillUnsaved);
      receive(patch);
      after?.(patch);
    },
    [receive],
  );

  const send = useCallback(
    (action: Action, after?: (patch: Patch) => void) => {
      setRestored(null);
      draftCopy.cancel();
      typing.current = { scenario: typing.current.scenario, cell: null, text: '' };
      run(() => applyInQueue(action, after));
    },
    [applyInQueue, draftCopy, run],
  );

  const updateSection = useCallback(
    (section: SectionName, buildJson: (curEntries: Entries) => string | null, after?: (patch: Patch) => void) => {
      setRestored(null);
      draftCopy.cancel();
      run(async () => {
        const curEntries = studyRef.current?.entries ?? entriesRef.current;
        const json = buildJson(curEntries);
        if (json === null) return;
        await applyInQueue({ do: 'setSection', section, json }, after);
      });
    },
    [applyInQueue, draftCopy, run],
  );

  const saveSection = useCallback((section: SectionName, json: string) => send({ do: 'setSection', section, json }), [send]);

  const resetTransient = useCallback(() => {
    setFindOpen(null);
    setQuickParkingOpen(false);
    setParkCellTarget(null);
    setWrapUpOpen(false);
    setPsiDrawerOpen(false);
    setActiveBowtieId('');
    setAiOpen(false);
    setAiEverOpened(false);
    setPidPdfBytes(new Map());
    setReturnToPid(null);
    setPidInitialViewport(null);
    setPromote(null);
    setDeleteConfirm(null);
    setMergeDialog(null);
    setActiveScenarioId(null);
    setCopiedConsequence(null);
    setCopiedSlice(null);
    setNoteUndo(false);
  }, []);

  const show = useCallback(
    (opened: Opened) => {
      const map = toEntries(opened.records);
      const hasExternalFormulas = qualityConfigOf(map).rules.some((r) => r.enabled && r.mode === 'formula');
      setFormulasApproved(!hasExternalFormulas);
      const nextStudy: Study = {
        path: opened.path, title: opened.title, entries: map,
        undo: opened.undo, redo: opened.redo, encrypted: Boolean(opened.encrypted),
      };
      studyRef.current = nextStudy;
      entriesRef.current = map;
      const idx = buildIndex(map);
      let draft: Draft | null = null;
      try {
        draft = opened.draft ? (JSON.parse(opened.draft) as Draft) : null;
      } catch {
        draft = null;
      }
      const where = draft ? map.get(draft.deviation) : undefined;
      setError('');
      setDamagedStudy(null);
      setTagCatalog(EMPTY_TAGS);
      setIdleAudit(null);
      setStudy(nextStudy);
      setNodeId(where?.parent ?? '');
      setDeviationId(where?.id ?? '');
      setRestored(where ? draft : null);
      setView(where?.kind === 'lopa' ? 'lopa' : where ? 'hazop' : primaryViewForMode(projectOf(map).studyMode));
      setSheetId(where?.kind === 'lopa' ? where.id : '');
      resetTransient();
      const recovered = where && draft?.text ? `Recovered what you were typing: “${draft.text}”. Press Enter to keep it.` : '';
      setNote([opened.notice, recovered].filter(Boolean).join(' '));
      setNoteUndo(false);
      const firstDev = idx.nodes[0] ? idx.childrenOf(idx.nodes[0].id)[0] : undefined;
      const firstDevHasCauses = firstDev ? causeGroups(idx, firstDev.id).length > 0 : false;
      focusNext.current = where && draft ? draft.cell : firstDev && !firstDevHasCauses ? `add:cause:${firstDev.id}` : null;
      selectNext.current = false;

      if (map.has('setup:governance')) {
        const openedPath = opened.path;
        run(async () => {
          if (studyRef.current?.path !== openedPath) return;
          const migrationActions = await buildLegacyGovernanceMigration(studyRef.current.entries);
          if (!migrationActions.length || studyRef.current?.path !== openedPath) return;
          if (migrationActions.length === 1) await apply(migrationActions[0]!);
          else await apply({ do: 'batch', label: 'migrate legacy governance data', actions: migrationActions });
        });
      }
    },
    [apply, resetTransient, run],
  );

  useEffect(() => {
    run(async () => {
      try {
        const opened = await api.start();
        if (opened) show(opened);
      } catch (reason) {
        const match = String(reason).match(/PassphraseRequired:(.+)$/);
        if (match?.[1]) return setUnlock({ kind: 'study', path: match[1].trim(), pass: '', busy: false, error: '' });
        throw reason;
      }
    });
  }, [run, show]);

  useEffect(() => {
    if (!focusNext.current) return;
    let target = focusNext.current;
    let cell = document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(target)}"]`);
    if (!cell && target.includes(':')) {
      const idxColon = target.indexOf(':');
      const maybeId = target.slice(0, idxColon);
      const rest = target.slice(idxColon);
      const entry = entriesRef.current.get(maybeId);
      if (entry?.kind === 'scenario' && entry.parent) {
        const parent = entriesRef.current.get(entry.parent);
        if (parent?.kind === 'cause') {
          target = `${parent.id}${rest}`;
          cell = document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(target)}"]`);
        }
      }
    }
    if (cell) {
      cell.focus();
      if (selectNext.current && (cell instanceof HTMLInputElement || cell instanceof HTMLTextAreaElement)) {
        cell.select();
      }
      focusNext.current = null;
      selectNext.current = false;
    }
  });

  const rememberedPathRef = useRef('');
  useEffect(() => {
    if (!study) {
      rememberedPathRef.current = '';
      return;
    }
    if (rememberedPathRef.current !== study.path) {
      rememberedPathRef.current = study.path;
      remember(study.path, tally(study.entries, index));
      return;
    }
    const timer = setTimeout(() => remember(study.path, tally(study.entries, index)), 250);
    return () => clearTimeout(timer);
  }, [study?.path, study?.entries, index]);

  // ---- projector window & LAN Shared Room View ----
  const [roomTick, setRoomTick] = useState(0);
  const publishRoom = useCallback(() => {
    if ((roomOpen || lanRunning) && roomData.current) {
      const liveEdit = parseLiveEdit(typing.current.cell, typing.current.text, entriesRef.current);
      const payload = { ...roomData.current, typing: typing.current.text, liveEdit };
      if (roomOpen) void room.show(payload);
      if (lanRunning) void lanRoom.pushData(payload);
    }
  }, [roomOpen, lanRunning]);

  useEffect(() => {
    if (!roomOpen && !lanRunning) return;
    const historySnapshot = study ? recorded(study.entries, index) : NOTHING;
    if (roomOpen) void room.showHistory(historySnapshot);
    if (lanRunning) void lanRoom.pushHistory(historySnapshot);
    if (study && node && deviation) {
      const targetScenario = activeScenarioId ?? typing.current.scenario;
      let targetDev = deviation;
      if (targetScenario) {
        const sc = study.entries.get(targetScenario);
        const parent = sc?.parent ? study.entries.get(sc.parent) : undefined;
        const dev = parent?.kind === 'cause' && parent.parent ? study.entries.get(parent.parent) : parent;
        if (dev?.kind === 'deviation') targetDev = dev;
      }
      const roomView: RoomViewMode =
        view === 'hazop' || view === 'lopa' || view === 'checklists' || view === 'setup' || view === 'pid'
          ? view
          : 'other';
      const viewLabels: Record<View, string> = {
        projects: 'Projects',
        hazop: 'HAZOP',
        lopa: 'LOPA',
        pid: 'P&ID Studio',
        checklists: 'Checklists',
        bowtie: 'BowTie',
        methodologies: 'Methods',
        registers: 'Registers',
        revalidation: 'Revalidation',
        cmms: 'CMMS',
        quality: 'Quality',
        report: 'Report',
        setup: 'Study setup',
      };
      roomData.current = discussing(study.entries, index, study.title, node, targetDev, targetScenario, {
        activeView: roomView,
        activeViewLabel: viewLabels[view],
        activeSheetId: sheetId,
      });
      const liveEdit = parseLiveEdit(typing.current.cell, typing.current.text, study.entries);
      const payload = { ...roomData.current, typing: typing.current.text, liveEdit };
      if (roomOpen) void room.show(payload);
      if (lanRunning) void lanRoom.pushData(payload);
    }
  }, [roomOpen, lanRunning, roomTick, study, index, node, deviation, activeScenarioId, view, sheetId]);

  useEffect(() => {
    const listening = Promise.all([
      room.onReady(() => { setRoomOpen(true); setRoomTick((t) => t + 1); }),
      room.onFrozen(setRoomFrozen),
      room.onClosed(() => { setRoomOpen(false); setRoomFrozen(false); }),
    ]);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  useEffect(() => {
    void lanRoom.status().then(setLanStatus).catch(() => {});
    const listening = Promise.all([
      lanRoom.onStatus(setLanStatus),
      lanRoom.onStudyPatch((patch) => {
        receive(patch);
        setNote('Updated by remote facilitator over LAN.');
        setNoteUndo(true);
      }),
      lanRoom.onCommand((cmd) => {
        if (cmd.type === 'selectScenario' && cmd.scenarioId) {
          const map = entriesRef.current;
          const sc = map.get(cmd.scenarioId);
          if (!sc) return;
          const parent = sc.parent ? map.get(sc.parent) : undefined;
          const dev = parent?.kind === 'cause' && parent.parent ? map.get(parent.parent) : parent;
          const nd = dev?.parent ? map.get(dev.parent) : undefined;
          if (nd?.kind === 'node') setNodeId(nd.id);
          if (dev?.kind === 'deviation') setDeviationId(dev.id);
          setActiveScenarioId(sc.id);
          setView('hazop');
        }
      }),
    ]);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, [receive]);

  const startLanShare = useCallback(async () => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.start();
      setLanStatus(next);
      setRoomTick((t) => t + 1);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, []);

  const stopLanShare = useCallback(async () => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.stop();
      setLanStatus(next);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, []);

  const setLanControl = useCallback(async (clientId: string | null) => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.setControl(clientId);
      setLanStatus(next);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, []);

  const kickLanClient = useCallback(async (clientId: string) => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.kickClient(clientId);
      setLanStatus(next);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, []);

  const handleScribeCellChange = useCallback(
    (cell: string | null) => {
      if (lanRunning) void lanRoom.setScribeCell(cell);
    },
    [lanRunning],
  );

  // Render active node's highlighted P&ID to PNG for LAN guests when node or markups change (not on keystrokes) (H3).
  useEffect(() => {
    if (!lanRunning || !study || !node) return;
    let cancelled = false;
    void import('./pid-render')
      .then(({ renderNodePidDataUrl }) => renderNodePidDataUrl(study.entries, node.id))
      .then((rendered) => {
        if (cancelled) return;
        void lanRoom.pushPidImage(rendered?.name ?? null, rendered?.dataUrl ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lanRunning, study?.path, node?.id, pidEntry]);

  // ---- actions ----
  const flush = () => {
    const active = document.activeElement as HTMLElement | null;
    const cell = active?.dataset.cell ?? null;
    const scenario = active?.closest<HTMLElement>('[data-scenario]')?.dataset.scenario ?? null;
    const cause = active?.closest<HTMLElement>('[data-cause]')?.dataset.cause ?? null;
    active?.blur();
    return { cell, scenario, cause };
  };

  const whenClean = (fn: () => void) => {
    if (unsaved.length) return;
    stayOpen.current = false;
    flush();
    if (!stayOpen.current) fn();
  };

  const goDeviation = (id: string, inNode?: string) => {
    flush();
    setView('hazop');
    if (inNode) setNodeId(inNode);
    setDeviationId(id);
    setAllDeviationsView(false);
    setActiveScenarioId(null);
    setRestored(null);
    typing.current = { scenario: null, cell: null, text: '' };
    const hasCauses = id ? causeGroups(index, id).length > 0 : false;
    if (!hasCauses && id) {
      focusNext.current = `add:cause:${id}`;
      selectNext.current = false;
    } else {
      focusNext.current = null;
      selectNext.current = false;
      requestAnimationFrame(() => {
        document.querySelector('.sheet-scroll')?.scrollTo({ top: 0 });
        document.querySelector('.body > main')?.scrollTo({ top: 0 });
      });
    }
  };
  const goNode = (id: string) => goDeviation(index.childrenOf(id)[0]?.id ?? '', id);
  const goView = (next: View) => {
    flush();
    setRestored(null);
    setView(next);
  };

  const newLopa = () => {
    goView('lopa');
    send({ do: 'addLopa', from: null }, (patch) => {
      const added = created(patch, 'lopa');
      if (added) {
        setSheetId(added.id);
        focusNext.current = `${added.id}:text`;
      }
    });
  };

  const lopaFrom = useCallback(
    (cause: string) => {
      const cur = entriesRef.current;
      const existing = lopaPills(summarize(cur, buildIndex(cur))).get(cause)?.sheet;
      flush();
      setRestored(null);
      setView('lopa');
      if (existing) return setSheetId(existing);
      send({ do: 'addLopa', from: cause }, (patch) => {
        const added = created(patch, 'lopa');
        if (added) setSheetId(added.id);
      });
    },
    [send],
  );

  const handleJump = (target: JumpTarget) => {
    flush();
    setRestored(null);
    if (target.view === 'lopa') {
      setView('lopa');
      if (target.sheetId) setSheetId(target.sheetId);
      focusNext.current = target.cell ?? null;
      return;
    }
    setView('hazop');
    if (target.nodeId) setNodeId(target.nodeId);
    if (target.deviationId) setDeviationId(target.deviationId);
    typing.current = { scenario: target.scenarioId ?? null, cell: null, text: '' };
    focusNext.current =
      target.cell ??
      (target.scenarioId ? `${target.scenarioId}:text` : target.deviationId ? `add:cause:${target.deviationId}` : target.nodeId ? `${target.nodeId}:text` : null);
  };

  const promoteTextToNode = (
    recText: string, fallbackCause: string, label: string, targetNodeId: string | undefined, preferredDevId: string | undefined, markPromoted: (id: string) => void,
  ) => {
    const trimmed = recText.trim();
    if (!trimmed) return;
    const targetNode = index.nodes.find((n) => n.id === targetNodeId) ?? node ?? index.nodes[0];
    if (!targetNode) return setNote(`Add a node and deviation before promoting a ${label}.`);
    const targetDevs = index.childrenOf(targetNode.id);
    if (!targetDevs.length) return setNote(`Node “${targetNode.text || 'Unnamed node'}” has no deviations yet.`);
    const dev =
      (preferredDevId ? targetDevs.find((d) => d.id === preferredDevId) : undefined) ??
      (targetNode.id === node?.id && deviation ? deviation : undefined) ??
      targetDevs[0]!;
    const devScenarios = scenariosOf(index, dev.id);
    setPromote({
      recText: trimmed,
      fallbackCause,
      label,
      nodeId: targetNode.id,
      deviationId: dev.id,
      causeId: devScenarios[0]?.id ?? '__new__',
      markPromoted,
    });
  };

  const confirmPromote = () => {
    if (!promote) return;
    const target = promote;
    setPromote(null);
    const curEntries = studyRef.current?.entries ?? entriesRef.current;
    const targetNode = curEntries.get(target.nodeId);
    const doneNote = `Promoted to recommendation on “${targetNode?.text || 'Unnamed node'}”.`;
    if (target.causeId && target.causeId !== '__new__' && curEntries.has(target.causeId)) {
      send({ do: 'addItem', scenario: target.causeId, kind: 'recommendation', text: target.recText }, (patch) => {
        target.markPromoted(created(patch, 'recommendation')?.id ?? '');
        setNote(doneNote);
      });
      return;
    }
    send(
      {
        do: 'addScenario',
        deviation: target.deviationId,
        after: null,
        cause: target.fallbackCause,
        items: [{ kind: 'recommendation', text: target.recText }],
      },
      (patch) => {
        target.markPromoted(created(patch, 'recommendation')?.id ?? '');
        setNote(doneNote);
      },
    );
  };

  const newNode = (typeId?: string) => {
    flush();
    setView('hazop');
    const name = `Node ${index.nodes.length + 1}`;
    const type = setup.nodeTypes.find((t) => t.id === typeId) ?? setup.nodeTypes[0];
    send({ do: 'addNode', name, intent: '', deviations: type?.deviations ?? DEFAULT_DEVIATIONS }, (patch) => {
      const added = created(patch, 'node');
      if (added) {
        setNodeId(added.id);
        setDeviationId('');
        focusNext.current = `${added.id}:text`;
        selectNext.current = true;
      }
    });
  };

  const handleSetDeviationStatus = useCallback(
    (id: string, status: DeviationStatus) => send({ do: 'setValues', id, values: { [DEVIATION_STATUS_KEY]: status } }),
    [send],
  );

  const handleAddConsequence = useCallback(
    (causeId: string, after: string | null = null) => {
      flush();
      send({ do: 'addConsequence', cause: causeId, after }, (patch) => {
        const added = created(patch, 'scenario');
        if (added) {
          focusNext.current = `${added.id}:detail`;
          selectNext.current = false;
        }
      });
    },
    [send],
  );

  const requestDelete = useCallback(
    (id: string) => {
      flush();
      const curEntries = studyRef.current?.entries ?? entriesRef.current;
      const target = curEntries.get(id);
      if (!target) return;
      if (target.kind !== 'node' && target.kind !== 'deviation' && target.kind !== 'cause' && target.kind !== 'scenario') {
        send({ do: 'delete', id });
        return;
      }
      const curIndex = buildIndex(curEntries);
      const impact = computeDeleteImpact(curEntries, curIndex, [id]);
      const lopaNote = impact.lopaSheets.length
        ? ` (${impact.lopaSheets.length} LOPA ${impact.lopaSheets.length === 1 ? 'sheet' : 'sheets'} unlinked)`
        : '';

      if (target.kind === 'scenario') {
        const detail = target.detail.trim();
        const label = detail ? `Consequence “${detail.slice(0, 60)}${detail.length > 60 ? '…' : ''}”` : 'Consequence';
        send({ do: 'delete', id }, () => {
          setNote(`${label} deleted${lopaNote}.`);
          setNoteUndo(true);
        });
        return;
      }

      if (target.kind === 'cause') {
        const text = target.text.trim();
        const label = text ? `Cause “${text.slice(0, 60)}${text.length > 60 ? '…' : ''}”` : 'Cause';
        const consWord = `${impact.consequenceCount} ${impact.consequenceCount === 1 ? 'consequence' : 'consequences'}`;
        const deletedMessage = impact.consequenceCount > 1
          ? `${label} deleted (${consWord})${lopaNote}.`
          : `${label} deleted${lopaNote}.`;
        if (impact.consequenceCount <= 1 && impact.lopaSheets.length === 0) {
          send({ do: 'delete', id }, () => {
            setNote(deletedMessage);
            setNoteUndo(true);
          });
          return;
        }
        setDeleteConfirm({
          action: { do: 'delete', id },
          primaryText: 'Delete cause',
          title: impact.consequenceCount > 1 ? `Delete cause (${consWord})?` : 'Delete cause?',
          summary: `This removes ${label} and its ${consWord}. You can restore it with Undo.`,
          deletedMessage,
          lopaSheets: impact.lopaSheets,
        });
        return;
      }

      const label = target.text.trim() || (target.kind === 'node' ? 'Unnamed node' : 'Unnamed deviation');
      const countText = causeCountLabel(impact.causeCount, impact.consequenceCount);
      const deletedMessage = impact.causeCount > 0 ? `${label} deleted (${countText})${lopaNote}.` : `${label} deleted.`;
      const hasContent = impact.causeCount > 0 || impact.lopaSheets.length > 0;
      if (!hasContent) {
        send({ do: 'delete', id }, () => {
          setNote(deletedMessage);
          setNoteUndo(true);
        });
        return;
      }

      setDeleteConfirm({
        action: { do: 'delete', id },
        primaryText: 'Delete',
        title: impact.causeCount > 0 ? `Delete ${label} (${countText})?` : `Delete ${label}?`,
        summary: `This removes ${label} and its ${countText}. You can restore it with Undo.`,
        deletedMessage,
        lopaSheets: impact.lopaSheets,
      });
    },
    [send],
  );

  const requestBulkDelete = useCallback(
    (ids: string[], orderedCauseIds: string[], onDone: () => void) => {
      flush();
      if (!ids.length) return;
      const curEntries = studyRef.current?.entries ?? entriesRef.current;
      const curIndex = buildIndex(curEntries);
      const impact = computeDeleteImpact(curEntries, curIndex, ids);
      const actions = planBulkDelete(orderedCauseIds, ids);
      if (!actions.length) return;
      const countText = causeCountLabel(impact.causeCount, impact.consequenceCount);
      const lopaNote = impact.lopaSheets.length
        ? ` (${impact.lopaSheets.length} LOPA ${impact.lopaSheets.length === 1 ? 'sheet' : 'sheets'} unlinked)`
        : '';
      const action: Action = actions.length === 1 ? actions[0]! : { do: 'batch', label: 'delete selected causes', actions };
      setDeleteConfirm({
        action,
        primaryText: 'Delete',
        title: `Delete ${countText}?`,
        summary: `This removes ${countText}. You can restore them with Undo.`,
        deletedMessage: `Deleted ${countText}${lopaNote}.`,
        lopaSheets: impact.lopaSheets,
        onDone,
      });
    },
    [],
  );

  const confirmDelete = () => {
    if (!deleteConfirm) return;
    const pending = deleteConfirm;
    setDeleteConfirm(null);
    send(pending.action, () => {
      pending.onDone?.();
      setNote(pending.deletedMessage);
      setNoteUndo(true);
    });
  };

  const newCause = useCallback(
    (in_: string, after: string | null, cause: string, then?: (scenario: string, cause?: string) => string) =>
      send({ do: 'addScenario', deviation: in_, after, cause }, (patch) => {
        const addedScenario = created(patch, 'scenario');
        const addedCause = created(patch, 'cause');
        if (addedScenario) {
          const cid = addedCause?.id ?? addedScenario.id;
          focusNext.current = then ? then(addedScenario.id, cid) : cause ? `${addedScenario.id}:detail` : `${cid}:text`;
        }
      }),
    [send],
  );

  const newDeviation = (inNodeId: string, name: string) => {
    flush();
    setView('hazop');
    send({ do: 'addDeviation', node: inNodeId, name }, (patch) => {
      const added = created(patch, 'deviation');
      if (added) { setDeviationId(added.id); focusNext.current = `add:cause:${added.id}`; }
    });
  };

  const history = (way: 'undo' | 'redo') => {
    const { cell } = flush();
    run(async () => {
      receive(await (way === 'undo' ? api.undo() : api.redo()));
      if (way === 'undo') setNoteUndo(false);
      focusNext.current = cell;
    });
  };

  const onActiveCause = (action: (causeId: string) => Action) => {
    const { cell, scenario, cause } = flush();
    const { causeId } = resolveActiveRowTarget(entriesRef.current, buildIndex(entriesRef.current), scenario, cause);
    if (causeId) send(action(causeId), () => (focusNext.current = cell));
  };

  const onActiveScenario = (action: (scenarioId: string) => Action) => {
    const { cell, scenario, cause } = flush();
    const { scenarioId } = resolveActiveRowTarget(entriesRef.current, buildIndex(entriesRef.current), scenario, cause);
    if (scenarioId) send(action(scenarioId), () => (focusNext.current = cell));
  };

  const openPath = async (path: string) => {
    setDamagedStudy(null);
    try {
      show(await api.open(path));
    } catch (reason) {
      if (isPassphraseError(reason)) return setUnlock({ kind: 'study', path, pass: '', busy: false, error: '' });
      if (isDamagedError(reason)) setDamagedStudy({ path });
      throw reason;
    }
  };

  const submitUnlock = async () => {
    if (!unlock || !unlock.pass || unlock.busy) return;
    setUnlock((u) => (u ? { ...u, busy: true } : null));
    try {
      if (unlock.kind === 'study') {
        const opened = await api.open(unlock.path, unlock.pass);
        setUnlock(null);
        show(opened);
      } else {
        const records = await api.readStudyRecords(unlock.path, unlock.pass);
        const label = baseFileName(unlock.path).replace(/\.hazw$/i, '') || unlock.path;
        const done = unlock.resolve;
        setUnlock(null);
        done?.({ label, records });
      }
    } catch (reason) {
      if (isPassphraseError(reason)) setUnlock((u) => (u ? { ...u, busy: false, error: String(reason) } : null));
      else {
        const done = unlock.resolve;
        if (unlock.kind === 'study' && isDamagedError(reason)) {
          setDamagedStudy({ path: unlock.path, passphrase: unlock.pass });
        } else {
          setDamagedStudy(null);
        }
        setUnlock(null);
        setError(String(reason));
        done?.(null);
      }
    }
  };

  const clearError = () => {
    setError('');
    setDamagedStudy(null);
  };

  const recoverDamaged = () => {
    if (!damagedStudy || recovering) return;
    const failed = damagedStudy;
    setRecovering(true);
    run(async () => {
      try {
        const base = baseFileName(failed.path).replace(/\.hazw$/i, '') || 'Study';
        const target = await api.pickNewFile(`${base} recovered.hazw`);
        if (!target) return;
        await api.recoverDamagedCopy(failed.path, target, failed.passphrase);
        setDamagedStudy(null);
        setError('');
        const opened = await api.open(target, failed.passphrase ?? null);
        show(opened);
        setNote(`Recovered copy saved to ${target}. Original file was not modified.`);
      } finally {
        setRecovering(false);
      }
    });
  };

  const cancelUnlock = () => { unlock?.resolve?.(null); setUnlock(null); };
  const openFile = (path: string) => whenClean(() => run(() => openPath(path)));
  const openStudy = () => whenClean(() => run(async () => { const p = await api.pickFile(); if (p) await openPath(p); }));
  const closeStudy = () => whenClean(() => run(async () => {
    const cur = studyRef.current;
    if (cur) remember(cur.path, tally(cur.entries, buildIndex(cur.entries)));
    await lanRoom.stop().then(setLanStatus).catch(() => {});
    setLanShareOpen(false);
    studyRef.current = null;
    entriesRef.current = EMPTY_MAP;
    setNote(''); setError(''); setDamagedStudy(null); resetTransient(); setStudy(null);
  }));
  const importPha = () => whenClean(() => setImporting(true));
  const newStudy = () => whenClean(() => setChoosing(true));

  const createStudy = (from: NewStudyChoice) => {
    if (unsaved.length) return;
    setChoosing(false);
    whenClean(() => run(async () => {
      const setupText = 'file' in from ? await api.readSetup(from.file) : await api.standardSetup(from.hazop, from.lopa);
      const path = await api.pickNewFile('New study.hazw');
      if (!path) return;
      const title = baseFileName(path).replace(/\.hazw$/i, '');
      const opened = await api.create(path, title, withNumbers(setupText, from.numbers), from.passphrase ?? null);
      show(opened);
      const mode: StudyMode = from.studyMode ?? 'hazop-lopa';
      const initial = toEntries(opened.records), base = projectOf(initial);
      const nextProject: ProjectConfig = { ...base, projectName: base.projectName || title, studyMode: mode, enabledModules: defaultModulesForMode(mode) };
      if (mode !== 'hazop-lopa') await apply({ do: 'setSection', section: 'project', json: serializeProjectConfig(nextProject) });
      if (nextProject.enabledModules.hazop) await apply({ do: 'addNode', name: 'Node 1', intent: '', deviations: setupOf(initial).nodeTypes[0]?.deviations ?? DEFAULT_DEVIATIONS });
      const clean = await api.clearHistory();
      show(clean);
      setView(primaryViewForMode(mode));
    }));
  };

  // ---- v2 module handlers ----
  const handlePidEdit = useCallback(
    (edit: PidEdit) =>
      updateSection('pid', (curEntries) =>
        curEntries.size ? JSON.stringify(sanitizePidStudioForSave(applyPidEdit(pidStudioOf(curEntries), edit))) : null,
      ),
    [updateSection],
  );
  const handlePdfLoaded = useCallback((docId: string, bytes: Uint8Array) => setPidPdfBytes((prev) => new Map(prev).set(docId, bytes)), []);

  const handleCreatePhaFromPin = (req: CreatePhaFromPinRequest): Promise<CreatePhaFromPinResult | null> => {
    if (!studyRef.current) return Promise.resolve(null);
    return new Promise((resolve) => run(async () => {
      try {
        const curEntries = studyRef.current?.entries ?? entriesRef.current, curIndex = buildIndex(curEntries), curPid = pidStudioOf(curEntries);
        let targetNodeId = req.nodeId && curIndex.nodes.some((n) => n.id === req.nodeId) ? req.nodeId : '';
        let firstCreatedDevId = '';
        if (!targetNodeId) {
          if (req.newNodeName?.trim() || curIndex.nodes.length === 0) {
            const name = req.newNodeName?.trim() || `Node ${curIndex.nodes.length + 1}`;
            const nPatch = await apply({ do: 'addNode', name, intent: '', deviations: setupOf(curEntries).nodeTypes[0]?.deviations ?? DEFAULT_DEVIATIONS });
            const addedNode = created(nPatch, 'node');
            if (!addedNode) return resolve(null);
            targetNodeId = addedNode.id;
            firstCreatedDevId = created(nPatch, 'deviation')?.id ?? '';
          } else targetNodeId = node?.id ?? curIndex.nodes[0]!.id;
        }

        let targetDevId = req.deviationId && (studyRef.current?.entries ?? entriesRef.current).get(req.deviationId)?.parent === targetNodeId ? req.deviationId : '';
        if (!targetDevId) {
          const devName = req.newDeviationName?.trim();
          const latestEntries = studyRef.current?.entries ?? entriesRef.current;
          const latestIndex = buildIndex(latestEntries);
          if (devName) targetDevId = created(await apply({ do: 'addDeviation', node: targetNodeId, name: devName }), 'deviation')?.id ?? '';
          else targetDevId = latestIndex.childrenOf(targetNodeId)[0]?.id ?? firstCreatedDevId ?? '';
          if (!targetDevId) targetDevId = created(await apply({ do: 'addDeviation', node: targetNodeId, name: 'General' }), 'deviation')?.id ?? '';
          if (!targetDevId) return resolve(null);
        }

        const latestEntries = studyRef.current?.entries ?? entriesRef.current;
        const addedScenario = created(
          await apply(
            withSessionStamp(latestEntries, {
              do: 'addScenario',
              deviation: targetDevId,
              after: null,
              cause: req.pinMode === 'cause' ? req.text : '',
              ...(req.pinMode === 'consequence' ? { consequence: req.text } : {}),
            }),
          ),
          'scenario',
        );
        if (!addedScenario) return resolve(null);
        setNodeId(targetNodeId);
        setDeviationId(targetDevId);
        resolve({ nodeId: targetNodeId, deviationId: targetDevId, scenarioId: addedScenario.id, label: nextPinLabel(curPid.pins, req.pinMode) });
      } catch (reason) { setError(String(reason)); resolve(null); }
    }));
  };

  const handleOpenFullWorksheetFromPid = (pin: PidPhaPin | null, returnViewport: PidViewport) => {
    setReturnToPid(returnViewport);
    if (pin) {
      setNodeId(pin.nodeId);
      setDeviationId(pin.deviationId);
      focusNext.current = pin.pinMode === 'consequence' ? `${pin.scenarioId}:detail` : `${pin.scenarioId}:text`;
    }
    goView('hazop');
  };

  const handleExportBowtieSvg = (diagram: BowtieDiagram, svg: string) => run(async () => {
    const safeName = (diagram.name.trim() || 'bowtie').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase();
    const path = await api.pickExportFile(`${safeName}.svg`, 'SVG image', 'svg');
    if (path) { await api.saveBytes(path, new TextEncoder().encode(svg)); setNote(`Bowtie SVG saved to ${path}.`); }
  });

  const handlePickLinkedFile = async (kind: LinkedFileKind): Promise<{ name: string; path: string } | null> => {
    try {
      const path = kind === 'pid-pdf' ? (await api.pickPdfFiles())?.[0] ?? null : kind === 'study' ? await api.pickFile() : await api.pickImportFile();
      return path ? { name: baseFileName(path), path } : null;
    } catch (reason) { setError(String(reason)); return null; }
  };

  const handleApplyAiSuggestion = (suggestion: AiSuggestion, _taskId: AiTaskId): Promise<void> => {
    if (!studyRef.current) return Promise.resolve();
    return new Promise((resolve) => run(async () => {
      try {
        const curStudy = studyRef.current;
        if (!curStudy) return;
        const curEntries = curStudy.entries, curIndex = buildIndex(curEntries), f = suggestion.fields;
        if (suggestion.kind === 'hazop-scenario') {
          const targetDev = deviation ?? (node ? curIndex.childrenOf(node.id)[0] : undefined);
          if (!targetDev) return setNote('Open or add a node with a deviation to apply HAZOP suggestions.');
          const split = (raw?: string) => (raw ? raw.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean) : []);
          const items: ScenarioItemInput[] = [
            ...split(f.safeguards).map((text) => ({ kind: 'safeguard' as const, text })),
            ...split(f.recommendations).map((text) => ({ kind: 'recommendation' as const, text })),
          ];
          const addAction: Action = {
            do: 'addScenario',
            deviation: targetDev.id,
            after: null,
            cause: f.cause || suggestion.title || suggestion.body,
            ...(f.consequence ? { consequence: f.consequence } : {}),
            ...(items.length ? { items } : {}),
          };
          const batched = withSessionStamp(curEntries, { do: 'batch', label: 'apply AI HAZOP suggestion', actions: [addAction] });
          await apply(batched);
          return setNote(`Added AI-suggested scenario to “${targetDev.text || 'Deviation'}”.`);
        }

        if (suggestion.kind === 'lopa-layer') {
          const curSheets = summarize(curEntries, curIndex);
          const activeSheet = curSheets.find((s) => s.sheet.id === sheetId)?.sheet ?? curSheets[0]?.sheet;
          if (!activeSheet) return setNote('Create or open a LOPA sheet before applying a LOPA layer suggestion.');
          const role = (f.role || '').toLowerCase(), name = f.name || suggestion.title, val = f.value || '';
          if (role === 'initiating_event' || role === 'initiating-event') {
            await apply({ do: 'setValues', id: activeSheet.id, values: { [LOPA_KEY.event]: name, ...(val ? { [LOPA_KEY.frequency]: val } : {}) } });
            return setNote(`Updated LOPA initiating event “${name}”.`);
          }
          const kind = role.includes('modifier') ? 'modifier' : 'layer';
          await apply({ do: 'addLopaRow', lopa: activeSheet.id, kind, name, values: val ? { [kind === 'layer' ? LOPA_KEY.pfd : LOPA_KEY.chance]: val } : {} });
          return setNote(`Added AI-suggested ${kind} “${name}” to LOPA sheet.`);
        }

        if (suggestion.kind === 'checklist-item') {
          const clMod = await import('./checklists');
          const latestEntries = studyRef.current?.entries ?? curEntries;
          const stored = clMod.checklistsOf(latestEntries);
          const cur = stored.checklists.length ? stored : clMod.migrateFromGovernance(governanceOf(latestEntries).checklists);
          const target = cur.checklists[0] ?? clMod.createChecklistFromTemplate('blank', { title: 'AI Suggested Checklist' });
          const base = cur.checklists.length ? cur : clMod.applyChecklistEdit(cur, { change: 'addChecklist', checklist: target });
          const question = clMod.newChecklistQuestion({
            section: f.category || f.section || target.sections[0] || 'General',
            prompt: f.question || f.prompt || suggestion.title || suggestion.body,
            notes: f.reference || f.rationale || '',
          });
          await apply({ do: 'setSection', section: 'checklists', json: JSON.stringify(clMod.applyChecklistEdit(base, { change: 'addQuestion', checklistId: target.id, question })) });
          return setNote(`Added AI-suggested question to checklist “${target.title}”.`);
        }

        if (suggestion.kind === 'bowtie-element') {
          const bt = await import('./bowtie');
          const latestEntries = studyRef.current?.entries ?? curEntries;
          let data = bt.bowtiesOf(latestEntries), diag = data.diagrams[0];
          if (!diag) { diag = bt.createBlankDiagram(curStudy.title || 'Bowtie'); data = { diagrams: [diag] }; }
          const side = (f.side || f.kind || f.type || '').toLowerCase(), label = f.title || suggestion.title || suggestion.body;
          let next = data;
          if (side.includes('consequence')) {
            next = bt.applyBowtieEdit(data, { change: 'addConsequence', diagramId: diag.id, consequence: { title: label } });
          } else if (side.includes('mitigat') || side.includes('prevent') || side.includes('barrier')) {
            const isMit = side.includes('mitigat');
            let branchId: string | undefined = isMit ? diag.consequences[0]?.id : diag.threats[0]?.id;
            if (!branchId) {
              next = bt.applyBowtieEdit(next, isMit ? { change: 'addConsequence', diagramId: diag.id, consequence: { title: 'Primary Consequence' } } : { change: 'addThreat', diagramId: diag.id, threat: { title: 'Primary Threat' } });
              const updated = next.diagrams.find((d) => d.id === diag!.id);
              branchId = isMit ? updated?.consequences[0]?.id : updated?.threats[0]?.id;
            }
            if (branchId) next = bt.applyBowtieEdit(next, { change: 'addBarrier', diagramId: diag.id, side: isMit ? 'mitigative' : 'preventive', branchId, barrier: { title: label, barrierType: bt.inferBarrierType(label) } });
          } else next = bt.applyBowtieEdit(data, { change: 'addThreat', diagramId: diag.id, threat: { title: label } });
          await apply({ do: 'setSection', section: 'bowties', json: JSON.stringify(next) });
          return setNote(`Added AI-suggested element to bowtie “${diag.name}”.`);
        }

        const category = (f.category || '').toLowerCase(), isPrep = suggestion.kind === 'pha-prep-item';
        if (isPrep && category === 'deviation' && node) {
          const devName = (f.title || suggestion.title.replace(/^\[[^\]]+\]\s*/, '') || 'New deviation').trim();
          const added = created(await apply(withSessionStamp(curEntries, { do: 'addDeviation', node: node.id, name: devName })), 'deviation');
          if (added) setDeviationId(added.id);
          return setNote(`Added AI-suggested deviation “${devName}” to “${node.text || 'Unnamed node'}”.`);
        }

        const curSessions = sessionsOf(curEntries);
        const title = (isPrep ? f.title || suggestion.title || suggestion.body : suggestion.title || suggestion.body).trim() || 'AI follow-up';
        const detail = (isPrep ? (f.title ? suggestion.body : '') : suggestion.title ? suggestion.body : '').trim();
        const nextSessions = addParkingLotItem(curSessions, {
          id: newId(),
          category: isPrep ? (category === 'parking_lot_question' ? 'psi-gap' : 'off-topic') : suggestion.kind === 'audit-finding' ? 'psi-gap' : 'off-topic',
          title,
          detail,
          nodeId: node?.id,
        });
        await apply({ do: 'setSection', section: 'sessions', json: serializeSessionLog(nextSessions) });
        setNote(isPrep ? 'Saved PHA Prep item to Parking Lot & PSI drawer.' : 'Saved AI suggestion to Parking Lot & PSI drawer.');
      } finally { resolve(); }
    }));
  };

  const openLinkedBowtie = useCallback(
    (match: (d: BowtieDiagram) => boolean, build: (bt: typeof import('./bowtie'), curEntries: Entries, curIndex: Index) => BowtieDiagram | null) => {
      flush();
      setRestored(null);
      run(async () => {
        const bt = await import('./bowtie'), curEntries = studyRef.current?.entries ?? entriesRef.current, curBowties = bt.bowtiesOf(curEntries);
        const existing = curBowties.diagrams.find(match);
        if (existing) { setActiveBowtieId(existing.id); return setView('bowtie'); }
        const diagram = build(bt, curEntries, buildIndex(curEntries));
        if (!diagram) return;
        await apply({ do: 'setSection', section: 'bowties', json: JSON.stringify({ diagrams: [diagram, ...curBowties.diagrams] }) });
        setActiveBowtieId(diagram.id);
        setView('bowtie');
      });
    },
    [apply, run],
  );

  const handleOpenBowtieFromScenario = useCallback(
    (causeId: string) => openLinkedBowtie((d) => d.linkedScenarioId === causeId, (bt, e, idx) => bt.bowtieFromScenario(e, idx, causeId)),
    [openLinkedBowtie],
  );
  const handleOpenBowtieFromLopa = useCallback(
    (lopaSheetId: string) => openLinkedBowtie((d) => d.linkedLopaId === lopaSheetId, (bt, e, idx) => bt.bowtieFromLopa(e, idx, lopaSheetId)),
    [openLinkedBowtie],
  );
  const handleSessionsChange = useCallback((next: SessionLogData) => saveSection('sessions', serializeSessionLog(next)), [saveSection]);

  const handleLoadBaseline = async (): Promise<{ label: string; records: StudyRecord[] } | null> => {
    const path = await api.pickHazwFile();
    if (!path) return null;
    const label = baseFileName(path).replace(/\.hazw$/i, '') || path;
    try {
      return { label, records: await api.readStudyRecords(path) };
    } catch (reason) {
      if (isPassphraseError(reason)) {
        return new Promise((resolve) => setUnlock({ kind: 'baseline', path, pass: '', busy: false, error: '', resolve }));
      }
      throw reason;
    }
  };

  const saveCopy = () => {
    flush();
    run(async () => {
      const curStudy = studyRef.current;
      const path = await api.pickNewFile(`${curStudy?.title ?? study?.title} export.hazw`);
      if (!path) return;
      await api.saveCopy(path);
      setNote(
        curStudy?.encrypted
          ? `Encrypted study copy exported to ${path} — opens with the same passphrase.`
          : `Study exported to ${path}. It opens in Hazwright on any PC, and leaves out the edit history.`,
      );
    });
  };

  const startEncryptCopy = () => {
    flush();
    setEncCopy({ pass: '', confirm: '' });
  };

  const confirmEncryptCopy = () => {
    if (!encCopy?.pass || encCopy.pass !== encCopy.confirm) return;
    const pass = encCopy.pass;
    setEncCopy(null);
    run(async () => {
      const path = await api.pickNewFile(`${studyRef.current?.title ?? study?.title} encrypted.hazw`);
      if (!path) return;
      await api.encryptCopy(path, pass);
      setNote(`Encrypted study copy saved to ${path} (SQLCipher). Keep the passphrase safe — it cannot be recovered.`);
    });
  };

  const toggleRoom = () =>
    run(async () => {
      const opened = await api.toggleRoom();
      setRoomOpen(opened);
      if (!opened) setRoomFrozen(false);
    });
  const openSetup = (tab?: string) => { setSetupTab(tab); goView('setup'); };

  const files = useMemo(() => ({
    saveMatrix: () => {
      flush();
      run(async () => {
        const path = await api.pickNewMatrixFile(`${study?.title} risk matrix.hazmatrix`);
        if (path) { await api.exportMatrix(path); setNote(`Risk matrix saved to ${path}.`); }
      });
    },
    loadMatrix: () => {
      flush();
      run(async () => { const path = await api.pickMatrixFile(); if (path) receive(await api.importMatrix(path)); });
    },
  }), [study?.title, receive, run]);

  const openMergeDuplicates = useCallback(() => {
    flush();
    const curEntries = studyRef.current?.entries ?? entriesRef.current;
    const curIndex = buildIndex(curEntries);
    const devId = deviationRef.current?.id;
    const devMerges = devId ? planDuplicateCauseMerges(curIndex, curEntries, { kind: 'deviation', deviationId: devId }) : [];
    setMergeDialog(devMerges.length > 0 ? 'deviation' : 'study');
  }, []);

  const maybeAutoBringToLopa = useCallback(
    (editedId: string, keys: string[]) => {
      if (!keys.some((k) => k.startsWith('risk.') || k.startsWith('col.'))) return;
      const curEntries = studyRef.current?.entries ?? entriesRef.current;
      const target = curEntries.get(editedId);
      if (!target) return;
      const scenarioIds: string[] = [];
      if (target.kind === 'scenario') {
        scenarioIds.push(target.id);
      } else if (target.kind === 'cause') {
        for (const e of curEntries.values()) {
          if (e.kind === 'scenario' && e.parent === target.id) scenarioIds.push(e.id);
        }
      }
      for (const scId of scenarioIds) {
        const match = evaluateAutoLopa(curEntries, scId);
        if (!match) continue;
        send({ do: 'addLopa', from: match.scenarioId }, (patch) => {
          const added = created(patch, 'lopa');
          if (!added) return;
          const lopaVals: Record<string, string> = {
            [LOPA_KEY.event]: match.eventName,
            ...(match.frequency ? { [LOPA_KEY.frequency]: match.frequency } : {}),
          };
          send({ do: 'setValues', id: added.id, values: lopaVals });
          setNote(
            `Auto-brought to LOPA: ${match.eventName}${match.frequency ? ` (${match.frequency}/yr)` : ''}`,
          );
          setNoteUndo(false);
        });
      }
    },
    [send],
  );

  const edits = useMemo<Edits>(() => ({
    setValues: (id, values) => {
      typing.current = { scenario: id, cell: null, text: '' };
      send({ do: 'setValues', id, values }, () => maybeAutoBringToLopa(id, Object.keys(values)));
    },
    setText: (id, field, value) => send({ do: 'setText', id, field, value }),
    setValue: (id, key, value) => send({ do: 'setValues', id, values: { [key]: value } }, () => maybeAutoBringToLopa(id, [key])),
    addCause: newCause,
    addConsequence: handleAddConsequence,
    lopa: lopaFrom,
    copyCause: (id) => {
      flush();
      send({ do: 'copyCause', id }, (p) => {
        const addedCause = created(p, 'cause');
        const addedScenario = created(p, 'scenario');
        const target = addedCause?.id ?? addedScenario?.id;
        if (target) focusNext.current = `${target}:text`;
      });
    },
    copyScenario: (id) => {
      flush();
      send({ do: 'copyScenario', id }, (p) => {
        const added = created(p, 'scenario');
        if (added) focusNext.current = `${added.id}:detail`;
      });
    },
    copyScenarioTo: (id, targetCause, after = null) => {
      flush();
      send({ do: 'copyScenarioTo', id, targetCause, after }, (p) => {
        const added = created(p, 'scenario');
        if (added) {
          setActiveScenarioId(added.id);
          focusNext.current = `${added.id}:detail`;
        }
      });
    },
    moveConsequence: (id, targetCause, position) => {
      flush();
      send({ do: 'moveConsequence', id, targetCause, position }, () => {
        setActiveScenarioId(id);
      });
    },
    selectScenario: (scenarioId, devId) => {
      typing.current = { scenario: scenarioId, cell: null, text: '' };
      setActiveScenarioId(scenarioId);
      if (devId && devId !== deviationRef.current?.id) setDeviationId(devId);
    },
    move: (id, by) => {
      const { cell } = flush();
      send({ do: 'move', id, by }, () => (focusNext.current = cell ?? `${id}:text`));
    },
    remove: (id) => requestDelete(id),
    bulkDelete: requestBulkDelete,
    batch: (label, actions) => { if (actions.length) { flush(); send({ do: 'batch', label, actions }); } },
    pasteCauses: (plan: CausePastePlan) => {
      flush();
      const actions = plan.buildBatch();
      if (!actions.length) return;
      const sendAction: Action = actions.length === 1 ? actions[0]! : { do: 'batch', label: 'paste causes', actions };
      send(sendAction, (patch) => {
        const addedCauses = patch.changes.filter((c) => !c.before && c.after?.kind === 'cause').map((c) => c.after!);
        const addedScenarios = patch.changes.filter((c) => !c.before && c.after?.kind === 'scenario').map((c) => c.after!);
        if (addedScenarios.length) {
          setNote(
            addedCauses.length > 0
              ? `Pasted ${causeCountLabel(addedCauses.length, addedScenarios.length)}.`
              : `Pasted ${addedScenarios.length} ${addedScenarios.length === 1 ? 'consequence' : 'consequences'}.`,
          );
          setNoteUndo(true);
          focusNext.current = addedCauses[0] ? `${addedCauses[0].id}:text` : `${addedScenarios[0]!.id}:detail`;
        }
      });
    },
    addItem: (scenario, kind, text) => send({ do: 'addItem', scenario, kind, text }),
    editItem: (link, item, text, everywhere) => { if (text !== item.text) send({ do: 'editItem', link: link.id, text, everywhere }); },
    draft: (cell, text) => {
      if (text === null) { draftCopy.cancel(); return run(() => api.saveDraft(null)); }
      if (deviationRef.current) draftCopy.push({ deviation: deviationRef.current.id, cell, text });
    },
    typing: (scenario, text, cell) => {
      typing.current = {
        scenario: scenario ?? typing.current.scenario,
        cell: cell ?? null,
        text,
      };
      if (scenario) setActiveScenarioId((prev) => (prev === scenario ? prev : scenario));
      publishRoom();
    },
  }), [draftCopy, handleAddConsequence, lopaFrom, newCause, publishRoom, requestBulkDelete, requestDelete, run, send]);

  const openPanel = (fn: () => void) => () => { flush(); fn(); };
  const cmd = (group: Command['group'], name: string, run: () => void, keys?: string, keywords?: string, note?: Command['note']): Command => ({
    group, name, keys, keywords, note, run,
  });

  const worksheetCommands: Command[] = view === 'hazop'
    ? [
        { name: 'New cause', keys: 'Ctrl+Enter', run: () => deviation && newCause(deviation.id, null, '') },
        {
          name: 'Add consequence',
          keys: 'Ctrl+Shift+Enter',
          run: () => {
            const { scenario, cause } = flush();
            const cur = entriesRef.current;
            const { causeId, scenarioId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
            if (causeId) handleAddConsequence(causeId, scenarioId);
          },
        },
        { name: 'Copy cause', keys: 'Ctrl+D', run: () => onActiveCause((id) => ({ do: 'copyCause', id })) },
        {
          name: 'Delete cause',
          keys: 'Ctrl+Shift+Delete',
          run: () => {
            const { scenario, cause } = flush();
            const cur = entriesRef.current;
            const { causeId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
            if (causeId) requestDelete(causeId);
          },
        },
        { name: 'Move cause up', keys: 'Alt+Up', run: () => onActiveCause((id) => ({ do: 'move', id, by: -1 })) },
        { name: 'Move cause down', keys: 'Alt+Down', run: () => onActiveCause((id) => ({ do: 'move', id, by: 1 })) },
        { name: 'Move consequence up', keys: 'Alt+Shift+Up', run: () => onActiveScenario((id) => ({ do: 'move', id, by: -1 })) },
        { name: 'Move consequence down', keys: 'Alt+Shift+Down', run: () => onActiveScenario((id) => ({ do: 'move', id, by: 1 })) },
        { name: 'Merge rows with the same cause', keywords: 'dedupe duplicate combine subrows sub-rows', run: openMergeDuplicates },
        {
          name: 'New deviation',
          run: openPanel(() => node && send({ do: 'addDeviation', node: node.id, name: 'New deviation' }, (p) => {
            const added = created(p, 'deviation');
            if (added) { setDeviationId(added.id); focusNext.current = `${added.id}:text`; }
          })),
        },
        { name: 'Delete this deviation', run: () => deviation && requestDelete(deviation.id) },
        { name: 'Delete this node', run: () => node && requestDelete(node.id) },
      ]
    : [];

  const commands: Command[] = study
    ? [
        ...GO_TO_SPECS.map((s) =>
          cmd(
            'Go to',
            s.name,
            () => {
              if (s.registersTab) setRegistersTab(s.registersTab);
              goView(s.view);
            },
            s.keys,
            s.keywords,
          ),
        ),
        ...index.nodes.map((n) => cmd('Go to', `Go to node: ${n.text}`, () => goNode(n.id))),
        ...sheets.map(({ sheet, verdict }, i): Command => cmd(
          'Go to',
          `Go to LOPA sheet ${i + 1}: ${sheet.text}`,
          () => { goView('lopa'); setSheetId(sheet.id); },
          undefined,
          undefined,
          verdict.state === 'met' ? { text: 'Target met', tone: 'good' }
            : verdict.state === 'short' ? { text: `Gap ${formatNumber(verdict.factor)}×`, tone: 'bad' }
              : { text: 'Not finished', tone: 'plain' },
        )),
        ...index.nodes.flatMap((n) => index.childrenOf(n.id).map((d): Command => ({
          group: 'Go to', name: `Go to deviation: ${n.text}, ${d.text}`, searchOnly: true, run: () => goDeviation(d.id, n.id),
        }))),
        ...worksheetCommands.map((c): Command => ({ ...c, group: 'Edit' })),
        ...(view !== 'hazop' ? [cmd('Edit', 'Merge rows with the same cause', openMergeDuplicates, undefined, 'dedupe duplicate combine subrows sub-rows')] : []),
        cmd('Edit', 'Find in study', openPanel(() => setFindOpen('find')), 'Ctrl+F', 'search locate'),
        cmd('Edit', 'Find and replace', openPanel(() => setFindOpen('replace')), 'Ctrl+H', 'search substitute reword'),
        cmd('Edit', 'Undo', () => history('undo'), 'Ctrl+Z'),
        cmd('Edit', 'Redo', () => history('redo'), 'Ctrl+Y'),
        cmd('Edit', 'New node', () => newNode()),
        cmd('Edit', 'New LOPA sheet', newLopa),
        cmd('Workshop and projector', 'Open AI Assistant', openPanel(() => setAiOpen((o) => !o)), 'Ctrl+Shift+A', 'ai ollama claude openai gemini local llm suggest brainstorm'),
        cmd('Workshop and projector', 'Quick parking lot', openPanel(() => setQuickParkingOpen(true)), 'Ctrl+Shift+N', 'note question follow up issue'),
        cmd('Workshop and projector', 'Toggle Parking lot drawer', openPanel(() => setPsiDrawerOpen((o) => !o)), 'Ctrl+Shift+Q', 'psi gap parking lot assumption redline drawer'),
        cmd('Workshop and projector', 'Daily summary', openPanel(() => setWrapUpOpen(true)), undefined, '4:30 pm wrap up daily summary brief plant manager email attendance'),
        cmd('Workshop and projector', roomOpen ? 'Close Room view' : 'Open Room view', toggleRoom, undefined, 'projector'),
        cmd(
          'Workshop and projector',
          lanRunning ? 'Manage LAN Shared Room View…' : 'Share Room View on LAN…',
          openPanel(() => { setLanError(null); setLanShareOpen(true); }),
          undefined,
          'remote facilitator network lan pin control handoff',
        ),
        cmd('Workshop and projector', 'Freeze or unfreeze the Room view', () => room.toggleFreeze(), 'Ctrl+Shift+P'),
        cmd('Workshop and projector', 'Switch row spacing: compact or comfortable', switchDensity, 'Ctrl+Shift+D', 'density'),
        ...TABS.map((tab) => cmd('Study setup', `Study setup: ${tab.name}`, () => openSetup(tab.id))),
        cmd('File', 'Export study file', saveCopy, 'Ctrl+Shift+S', 'save a copy clean send backup without undo history', { text: 'Leaves out undo history', tone: 'plain' }),
        cmd('File', 'Export encrypted copy…', startEncryptCopy, undefined, 'sqlcipher encrypt passphrase itar security backup', { text: 'SQLCipher encrypted', tone: 'plain' }),
        cmd('File', 'Open a study', openStudy),
        cmd('File', 'New study', newStudy),
        cmd('File', 'Import an existing PHA', runImportPha),
        cmd('File', 'Go to start screen', closeStudy),
      ]
    : [];

  function runImportPha() { importPha(); }

  useEffect(() => {
    const GLOBAL_KEYS: Record<string, string> = {
      'ctrl+shift+a': 'Open AI Assistant', 'ctrl+f': 'Find in study', 'ctrl+h': 'Find and replace',
      'ctrl+shift+n': 'Quick parking lot', 'ctrl+shift+q': 'Toggle Parking lot drawer',
      'ctrl+shift+s': 'Export study file', 'ctrl+l': 'Go to LOPA',
    };
    const HAZOP_KEYS: Record<string, string> = {
      'ctrl+d': 'Copy cause',
      'ctrl+shift+delete': 'Delete cause',
      'alt+arrowup': 'Move cause up',
      'alt+arrowdown': 'Move cause down',
      'alt+shift+arrowup': 'Move consequence up',
      'alt+shift+arrowdown': 'Move consequence down',
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !study || document.querySelector('.picker, dialog[open]')) return;
      const key = event.key.toLowerCase();
      const chord = `${event.ctrlKey ? 'ctrl+' : ''}${event.altKey ? 'alt+' : ''}${event.shiftKey ? 'shift+' : ''}${key}`;
      const active = document.activeElement as HTMLElement | null;
      const inTextInput = Boolean(active && (active.matches('input, textarea') || active.isContentEditable));
      const run_ = (name: string) => { event.preventDefault(); commands.find((c) => c.name === name)?.run(); };

      if (event.ctrlKey && key === 'k') { event.preventDefault(); setCommandsOpen((o) => !o); return; }
      if (commandsOpen) return;
      if (GLOBAL_KEYS[chord]) return run_(GLOBAL_KEYS[chord]!);
      if (chord === 'ctrl+shift+d') { event.preventDefault(); return switchDensity(); }
      if (chord === 'ctrl+shift+p') { event.preventDefault(); return void room.toggleFreeze(); }
      if (event.ctrlKey && (key === 'z' || key === 'y')) {
        if (active?.dataset.cell ? active.dataset.dirty : inTextInput) return;
        return run_(key === 'y' || event.shiftKey ? 'Redo' : 'Undo');
      }
      if (view !== 'hazop') return;
      if (event.ctrlKey && event.shiftKey && key === 'enter') {
        event.preventDefault();
        const { scenario, cause } = flush();
        const cur = entriesRef.current;
        const { causeId, scenarioId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
        if (causeId) handleAddConsequence(causeId, scenarioId);
      } else if (event.ctrlKey && key === 'enter') {
        event.preventDefault();
        const typedNewCause = active?.dataset.dirty && active.dataset.cell?.startsWith('add:cause:');
        const { scenario, cause } = flush();
        const cur = entriesRef.current;
        const { causeId, scenarioId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
        if (deviation && !typedNewCause) newCause(deviation.id, causeId ?? scenarioId, '');
      } else if (HAZOP_KEYS[chord]) run_(HAZOP_KEYS[chord]!);
      else if (event.altKey && (key === 'pagedown' || key === 'pageup')) {
        event.preventDefault();
        const next = deviations[deviations.indexOf(deviation!) + (key === 'pagedown' ? 1 : -1)];
        if (next) goDeviation(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const newStudyDialog = choosing && <NewStudy onCreate={createStudy} onClose={() => setChoosing(false)} />;
  const unlockDialog = unlock && (
    <Dialog
      title={unlock.kind === 'study' ? 'Unlock encrypted study' : 'Unlock baseline study'}
      primaryText={unlock.busy ? 'Unlocking…' : 'Unlock'} secondaryText="Cancel"
      primaryDisabled={!unlock.pass || unlock.busy} onPrimary={() => void submitUnlock()}
      onSecondary={cancelUnlock} onClose={cancelUnlock}
    >
      <div className="passphrase-dialog">
        <p>{unlock.kind === 'study' ? `Enter the passphrase to unlock ${baseFileName(unlock.path)}.` : `Enter the passphrase to read baseline study ${baseFileName(unlock.path)}.`}</p>
        <label>
          <span>Passphrase</span>
          <input
            type="password" className="field" data-autofocus autoComplete="current-password" value={unlock.pass}
            onChange={(e) => setUnlock((u) => (u ? { ...u, pass: e.target.value } : null))}
            onKeyDown={(e) => { if (e.key === 'Enter' && unlock.pass && !unlock.busy) { e.preventDefault(); void submitUnlock(); } }}
          />
        </label>
        {unlock.error && <p className="passphrase-error">{unlock.error}</p>}
      </div>
    </Dialog>
  );

  const encryptCopyDialog = encCopy && (
    <Dialog
      title="Export encrypted copy" primaryText="Choose file…" secondaryText="Cancel"
      primaryDisabled={!encCopy.pass || encCopy.pass !== encCopy.confirm}
      onPrimary={confirmEncryptCopy} onSecondary={() => setEncCopy(null)} onClose={() => setEncCopy(null)}
    >
      <div className="passphrase-dialog">
        <p>Save a clean SQLCipher-encrypted copy of this study (without edit history). Keep the passphrase safe — it cannot be recovered.</p>
        <label>
          <span>Passphrase</span>
          <input type="password" className="field" data-autofocus autoComplete="new-password" value={encCopy.pass} onChange={(e) => setEncCopy((c) => (c ? { ...c, pass: e.target.value } : null))} />
        </label>
        <label>
          <span>Confirm passphrase</span>
          <input
            type="password" className="field" autoComplete="new-password" value={encCopy.confirm}
            onChange={(e) => setEncCopy((c) => (c ? { ...c, confirm: e.target.value } : null))}
            onKeyDown={(e) => { if (e.key === 'Enter' && encCopy.pass && encCopy.pass === encCopy.confirm) { e.preventDefault(); confirmEncryptCopy(); } }}
          />
        </label>
        {encCopy.confirm.length > 0 && encCopy.pass !== encCopy.confirm && <p className="passphrase-error">Passphrases do not match.</p>}
      </div>
    </Dialog>
  );

  const promoteDevs = promote ? index.childrenOf(promote.nodeId) : [];
  const promoteScenarios = promote && promote.deviationId ? scenariosOf(index, promote.deviationId) : [];
  const promoteDialog = promote && (
    <Dialog
      title="Promote to recommendation"
      primaryText="Promote"
      secondaryText="Cancel"
      primaryDisabled={!promote.deviationId}
      onPrimary={confirmPromote}
      onSecondary={() => setPromote(null)}
      onClose={() => setPromote(null)}
    >
      <div className="passphrase-dialog">
        <p>Choose which node, deviation, and cause should receive this recommendation:</p>
        <label>
          <span>Recommendation</span>
          <input
            type="text"
            className="field"
            value={promote.recText}
            onChange={(e) => setPromote((p) => (p ? { ...p, recText: e.target.value } : null))}
          />
        </label>
        <label>
          <span>Node</span>
          <select
            className="field"
            value={promote.nodeId}
            onChange={(e) => {
              const nextNodeId = e.target.value;
              const nextDevs = index.childrenOf(nextNodeId);
              const nextDevId = nextDevs[0]?.id ?? '';
              const nextScenarios = nextDevId ? scenariosOf(index, nextDevId) : [];
              setPromote((p) => (p ? { ...p, nodeId: nextNodeId, deviationId: nextDevId, causeId: nextScenarios[0]?.id ?? '__new__' } : null));
            }}
          >
            {index.nodes.map((n, i) => (
              <option key={n.id} value={n.id}>{n.text || `Node ${i + 1}`}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Deviation</span>
          <select
            className="field"
            value={promote.deviationId}
            onChange={(e) => {
              const nextDevId = e.target.value;
              const nextScenarios = nextDevId ? scenariosOf(index, nextDevId) : [];
              setPromote((p) => (p ? { ...p, deviationId: nextDevId, causeId: nextScenarios[0]?.id ?? '__new__' } : null));
            }}
          >
            {promoteDevs.map((d) => (
              <option key={d.id} value={d.id}>{d.text || 'Unnamed deviation'}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Cause</span>
          <select
            className="field"
            data-autofocus
            value={promote.causeId}
            onChange={(e) => setPromote((p) => (p ? { ...p, causeId: e.target.value } : null))}
          >
            {promoteScenarios.map((s, i) => {
              const cText = study ? causeText(study.entries, s) : s.text;
              const label = s.detail.trim() ? `${cText || '(Blank cause)'} → ${s.detail.trim()}` : cText || '(Blank cause)';
              return <option key={s.id} value={s.id}>{`${i + 1}. ${label}`}</option>;
            })}
            <option value="__new__">{`+ Create new cause (“${promote.fallbackCause}”)`}</option>
          </select>
        </label>
      </div>
    </Dialog>
  );

  const deleteConfirmDialog = deleteConfirm && (
    <Dialog
      title={deleteConfirm.title}
      primaryText={deleteConfirm.primaryText}
      secondaryText="Cancel"
      onPrimary={confirmDelete}
      onSecondary={() => setDeleteConfirm(null)}
      onClose={() => setDeleteConfirm(null)}
    >
      <div className="passphrase-dialog">
        <p>{deleteConfirm.summary}</p>
        {deleteConfirm.lopaSheets.length > 0 && (
          <div className="delete-confirm-lopa" role="alert">
            <strong>
              {deleteConfirm.lopaSheets.length === 1
                ? '1 LOPA sheet will lose its HAZOP cause link:'
                : `${deleteConfirm.lopaSheets.length} LOPA sheets will lose their HAZOP cause link:`}
            </strong>
            <ul>
              {deleteConfirm.lopaSheets.map((name, i) => (
                <li key={`${name}-${i}`}>{name}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );

  const mergeGroups = useMemo(() => {
    if (!mergeDialog || !study) return [];
    return planDuplicateCauseMerges(
      index,
      study.entries,
      mergeDialog === 'deviation' && deviation
        ? { kind: 'deviation', deviationId: deviation.id }
        : { kind: 'study' },
    );
  }, [mergeDialog, study, index, deviation]);

  const mergeTotalRows = mergeGroups.reduce((sum, g) => sum + g.mergedCount, 0);

  const confirmMergeDuplicates = () => {
    const action = buildMergeAction(mergeGroups);
    const groupCount = mergeGroups.length;
    const folded = mergeTotalRows;
    setMergeDialog(null);
    if (!action) return;
    send(action, () => {
      setNote(`Merged ${folded} duplicate ${folded === 1 ? 'row' : 'rows'} into ${groupCount} ${groupCount === 1 ? 'cause' : 'causes'}.`);
      setNoteUndo(true);
    });
  };

  const mergeDuplicatesDialog = mergeDialog && study && (
    <Dialog
      title="Merge rows with the same cause"
      primaryText="Merge"
      secondaryText="Cancel"
      primaryDisabled={mergeGroups.length === 0}
      onPrimary={confirmMergeDuplicates}
      onSecondary={() => setMergeDialog(null)}
      onClose={() => setMergeDialog(null)}
    >
      <div className="merge-preview">
        {deviation && (
          <div className="merge-scope" role="group" aria-label="Merge scope">
            <Button kind={mergeDialog === 'deviation' ? 'primary' : 'subtle'} onClick={() => setMergeDialog('deviation')}>
              This deviation
            </Button>
            <Button kind={mergeDialog === 'study' ? 'primary' : 'subtle'} onClick={() => setMergeDialog('study')}>
              Whole study
            </Button>
          </div>
        )}
        {mergeGroups.length === 0 ? (
          <p>
            No duplicate causes found in {mergeDialog === 'deviation' ? 'this deviation' : 'this study'}.
          </p>
        ) : (
          <>
            <p>
              {mergeTotalRows} duplicate {mergeTotalRows === 1 ? 'row' : 'rows'} will be combined into{' '}
              {mergeGroups.length} {mergeGroups.length === 1 ? 'cause' : 'causes'} as sub-rows. One Undo restores all of them.
            </p>
            {mergeGroups.map((g) => (
              <div className="merge-group" key={g.into.id}>
                <header>
                  <strong>{g.causeText}</strong>
                  <span className="merge-loc">
                    {mergeDialog === 'study' ? `${g.nodeName} › ${g.deviationName} · ` : ''}
                    {g.from.length + 1} rows → 1 cause ({g.consequences.length} consequences)
                  </span>
                </header>
                <ol type="a">
                  {g.consequences.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ol>
              </div>
            ))}
          </>
        )}
      </div>
    </Dialog>
  );

  const dragging = useFileDrop((paths) => {
    if (document.querySelector('dialog[open]')) return;
    const { file, setups } = sortDropped(paths);
    if (file) openFile(file);
    else if (!study && setups.length) setups.forEach(addTemplate);
    else if (setups.length) setError('To load a setup into this study, use Study setup.');
    else setError('That is not a Hazwright study. Drop a .hazw file.');
  });

  if (importing) {
    return (
      <Suspense fallback={null}>
        <LazyImport onDone={(o) => { setImporting(false); show(o); setView('hazop'); }} onCancel={() => setImporting(false)} />
      </Suspense>
    );
  }

  const damagedErrorBanner = error && damagedStudy ? (
    <div className="message error" role="alert">
      <p>{error}</p>
      <Button kind="primary" disabled={recovering} onClick={recoverDamaged}>
        {recovering ? 'Recovering…' : 'Recover copy anyway…'}
      </Button>
      <Button kind="subtle" aria-label="Close message" onClick={clearError}>
        ✕
      </Button>
    </div>
  ) : null;

  if (!study) {
    return (
      <>
        {damagedErrorBanner}
        <Welcome onNew={newStudy} onUseTemplate={(file) => createStudy({ file })} onOpen={openStudy} onImport={importPha} onOpenFile={openFile} error={damagedStudy ? '' : error} onCloseError={clearError} />
        {newStudyDialog}
        {unlockDialog}
        {dragging && <DropHint />}
      </>
    );
  }

  const nodeCounts = deviations.map((d) => ({ dev: d, ...deviationCounts(index, d.id, study.entries) }));
  const started = nodeCounts.filter((x) => x.causes > 0 || isDeviationResolved(x.dev)).length;
  const causeTotal = nodeCounts.reduce((sum, x) => sum + x.causes, 0);
  const consequenceTotal = nodeCounts.reduce((sum, x) => sum + x.consequences, 0);
  const progress =
    view === 'hazop' && node
      ? `${node.text || 'Unnamed node'}: ${started} of ${deviations.length} deviations done, ${causeCountLabel(causeTotal, consequenceTotal)}`
      : '';
  const met = sheets.filter((s) => s.verdict.state === 'met').length;
  const lopaTally = sheets.length ? `LOPA: ${met} of ${sheets.length} meet target` : '';
  const qualityBadge = audit
    ? {
        label: qualitySummaryText(audit.counts),
        tone: (audit.counts.error > 0 ? 'error' : audit.counts.warning > 0 ? 'warn' : 'ok') as 'error' | 'warn' | 'ok',
        onOpen: () => goView('quality'),
      }
    : undefined;
  const activeTool = TOOL_ITEMS.find((t) => t.view === view);

  const selectNodeWithFirstDev = (id: string) => {
    setNodeId(id);
    const firstDev = index.childrenOf(id)[0];
    if (firstDev) setDeviationId(firstDev.id);
  };

  return (
    <div className="app">
      <header className="bar">
        <strong>Hazwright</strong>
        <span title={study.path}>{study.title}</span>
        <Menu
          label="File"
          items={[
            { name: 'New study', run: newStudy }, { name: 'Open a study', run: openStudy },
            { name: 'Import an existing PHA', run: importPha }, { name: 'Export study file', run: saveCopy },
            { name: 'Export encrypted copy…', run: startEncryptCopy }, { name: 'Report…', run: () => goView('report') },
            { name: 'Start screen', run: closeStudy },
          ]}
        />
        <span className="group spacer">
          <Button kind="subtle" disabled={!study.undo} title={study.undo ?? ''} onClick={() => history('undo')}>Undo</Button>
          <Button kind="subtle" disabled={!study.redo} title={study.redo ?? ''} onClick={() => history('redo')}>Redo</Button>
        </span>
        <span className="group views">
          {HEADER_MODULES.map((m) => (!m.key || modules[m.key]) && (
            <Button key={m.view} kind="subtle" aria-current={view === m.view || undefined} onClick={() => goView(m.view)}>{m.label}</Button>
          ))}
          <Button kind="subtle" aria-current={view === 'setup' || undefined} onClick={() => openSetup(view === 'lopa' ? 'lopa' : undefined)}>Study setup</Button>
        </span>
        <span className={activeTool ? 'tools-menu is-active' : 'tools-menu'}>
          <Menu
            label={activeTool ? `Tools: ${activeTool.shortLabel}` : 'Tools'}
            name="Tools"
            items={[
              ...TOOL_ITEMS.map((item) => ({
                name: item.label,
                run: () => {
                  if (item.registersTab) setRegistersTab(item.registersTab);
                  goView(item.view);
                },
              })),
              {
                name: lanRunning ? 'Share Room View (LAN · Live)' : 'Share Room View (LAN)',
                run: () => {
                  setLanError(null);
                  setLanShareOpen(true);
                },
              },
            ]}
          />
        </span>
        <Button kind="subtle" aria-pressed={aiOpen} title="AI Assistant (Ctrl+Shift+A)" onClick={() => setAiOpen((o) => !o)}>AI</Button>
        <KeysPopover />
        <Button title="Commands (Ctrl+K)" onClick={() => setCommandsOpen(true)}>Commands</Button>
        <Button
          kind="primary"
          className="room-btn"
          aria-pressed={roomOpen}
          title={roomOpen ? 'Close Room view' : 'Open Room view'}
          onClick={toggleRoom}
        >
          Room view
        </Button>
      </header>
      <SessionStampBar
        data={sessionsData}
        entries={study.entries}
        activeNodeId={node?.id ?? null}
        startRequest={sessionStartReq}
        onChange={handleSessionsChange}
        onOpenWrapUp={() => setWrapUpOpen(true)}
        onOpenPsiDrawer={() => setPsiDrawerOpen((o) => !o)}
      />
      {damagedErrorBanner ?? (error && <Message kind="error" text={error} onClose={clearError} />)}
      {note && (
        noteUndo && study.undo ? (
          <div className="message info" role="status">
            <p>{note}</p>
            <Button kind="primary" onClick={() => { setNote(''); setNoteUndo(false); history('undo'); }}>Undo</Button>
            <Button kind="subtle" aria-label="Close message" onClick={() => { setNote(''); setNoteUndo(false); }}>✕</Button>
          </div>
        ) : (
          <Message kind="info" text={note} onClose={() => { setNote(''); setNoteUndo(false); }} />
        )
      )}
      {unsaved.map((entry, i) => (
        <div className="unsaved" role="alert" key={i}>
          <p><strong>Not saved:</strong> “{entry.words}”<small>{entry.reason}</small></p>
          <Button kind="primary" onClick={() => send(entry.action)}>Try again</Button>
          <Button kind="subtle" onClick={() => setUnsaved((list) => list.filter((u) => u !== entry))}>Discard</Button>
        </div>
      ))}
      {view === 'setup' ? (
        <Setup first={setupTab} entries={study.entries} send={send} files={files} onOpenPidStudio={() => goView('pid')} />
      ) : view === 'report' ? (
        <ReportScreen entries={study.entries} title={study.title} send={send} onExportStudy={saveCopy} onOpenQuality={() => goView('quality')} />
      ) : view === 'lopa' ? (
        <Lopa
          entries={study.entries} index={index} sheetId={sheetId} restored={restored} send={send}
          onSheet={(id) => { setRestored(null); setSheetId(id); }}
          onDraft={(sheet, cell, text) => {
            if (text === null) { draftCopy.cancel(); return run(() => api.saveDraft(null)); }
            draftCopy.push({ deviation: sheet, cell, text });
          }}
          focus={(cell) => (focusNext.current = cell)}
          onCause={(nId, dId) => goDeviation(dId, nId)}
          onSetup={() => openSetup('lopa')}
          tagCatalog={tagCatalog}
          onOpenBowtieFromLopa={handleOpenBowtieFromLopa}
        />
      ) : view === 'hazop' ? (
        <>
          {returnToPid && (
            <div className="pid-return-banner" role="region" aria-label="Return to P&ID">
              <Button kind="primary" onClick={() => { setPidInitialViewport(returnToPid); setReturnToPid(null); goView('pid'); }}>
                ← Close Worksheet &amp; Return to P&amp;ID
              </Button>
              <span className="pid-return-meta">
                {pidData.documents.find((d) => d.id === returnToPid.docId)?.name ? `${pidData.documents.find((d) => d.id === returnToPid.docId)!.name} · ` : ''}
                Page {returnToPid.page} · {Math.round(returnToPid.zoom * 100)}%
              </span>
              <Button kind="subtle" aria-label="Dismiss P&ID return banner" onClick={() => setReturnToPid(null)}>✕</Button>
            </div>
          )}
          {node ? (
            <div className="body">
              <StudyTree
                key={study.path} studyKey={study.path} index={index} setup={setup} node={node}
                deviationId={deviation?.id ?? ''} onNode={goNode} onDeviation={goDeviation}
                onAddNode={newNode} onAddDeviation={newDeviation}
                onSetDeviationStatus={handleSetDeviationStatus}
              />
              {deviation ? (
                <Sheet
                  entries={study.entries} index={index} node={node} deviation={deviation} setup={setup}
                  matrix={matrix} restored={restored} edits={edits} tagCatalog={tagCatalog}
                  viewAllDeviations={allDeviationsView}
                  onToggleViewAllDeviations={() => setAllDeviationsView((v) => !v)}
                  copiedConsequence={copiedConsequence}
                  onCopyConsequence={setCopiedConsequence}
                  copiedSlice={copiedSlice}
                  onCopySlice={setCopiedSlice}
                  parkingLot={sessionsData.parkingLot}
                  onParkCell={(target) => { setParkCellTarget(target); setQuickParkingOpen(true); }}
                  onOpenParkingLot={() => setPsiDrawerOpen(true)}
                  onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
                  onSetDeviationStatus={handleSetDeviationStatus}
                  onOpenMergeDuplicates={openMergeDuplicates}
                  lanLocks={lanStatus?.locks}
                  onEditingCellChange={handleScribeCellChange}
                  onBlockedEdit={(msg) => { setNote(msg); setNoteUndo(false); }}
                />
              ) : (
                <main className="welcome">
                  <p>This node has no deviations.</p>
                  <Button kind="primary" onClick={() => commands.find((c) => c.name === 'New deviation')?.run()}>Add a deviation</Button>
                </main>
              )}
            </div>
          ) : (
            <div className="welcome">
              <p>This study has no nodes yet.</p>
              <Button kind="primary" onClick={() => newNode()}>Add a node</Button>
            </div>
          )}
        </>
      ) : (
        <Suspense fallback={null}>
          {view === 'projects' ? (
            <LazyProjectsScreen
              config={projectConfig} entries={study.entries} index={index}
              baseCounts={{ hazop: index.nodes.length, lopa: sheets.length, pid: pidData.documents.length, quality: audit ? audit.counts.error + audit.counts.warning : 0 }}
              currentStudyPath={study.path} onUpdate={(build) => updateSection('project', build)}
              onOpenModule={(mod) => goView(mod === 'bowties' ? 'bowtie' : mod === 'governance' ? 'pid' : mod)}
              onOpenStudy={openFile} onCreateStudy={newStudy} onPickLinkedFile={handlePickLinkedFile}
            />
          ) : view === 'pid' ? (
            <LazyPidStudioScreen
              data={pidData} onEdit={handlePidEdit} entries={study.entries} index={index}
              pdfBytes={pidPdfBytes} onPdfLoaded={handlePdfLoaded} initialViewport={pidInitialViewport}
              activeNodeId={node?.id} onSelectNode={selectNodeWithFirstDev}
              onOpenFullWorksheet={handleOpenFullWorksheetFromPid} onCreatePhaFromPin={handleCreatePhaFromPin}
              onSelectPin={(pin) => { setNodeId(pin.nodeId); setDeviationId(pin.deviationId); }}
              renderWorksheetSlot={({ selectedPin, activeNodeId }) => {
                const slotNode = index.nodes.find((n) => n.id === (selectedPin?.nodeId || activeNodeId || node?.id)) ?? index.nodes[0];
                const slotDevs = slotNode ? index.childrenOf(slotNode.id) : [];
                const slotDev = slotDevs.find((d) => d.id === (selectedPin?.deviationId || deviation?.id)) ?? slotDevs[0];
                if (!slotNode || !slotDev) {
                  return (
                    <div className="pid-worksheet-empty">
                      <h4>No HAZOP worksheet yet</h4>
                      <p>Drop a PHA pin on the P&amp;ID or add a node to edit the worksheet beside the drawing.</p>
                      <Button kind="primary" onClick={() => newNode()}>Add a node</Button>
                    </div>
                  );
                }
                return (
                  <div className="pid-split-sheet">
                    <div className="pid-split-sheet-bar">
                      <select aria-label="Split view node" value={slotNode.id} onChange={(e) => selectNodeWithFirstDev(e.target.value)}>
                        {index.nodes.map((n) => <option key={n.id} value={n.id}>{n.text || 'Unnamed node'}</option>)}
                      </select>
                      <select aria-label="Split view deviation" value={slotDev.id} onChange={(e) => setDeviationId(e.target.value)}>
                        {slotDevs.map((d) => <option key={d.id} value={d.id}>{d.text || 'Unnamed deviation'}</option>)}
                      </select>
                    </div>
                    <Sheet
                      entries={study.entries} index={index} node={slotNode} deviation={slotDev} setup={setup}
                      matrix={matrix} restored={restored} edits={edits} tagCatalog={tagCatalog}
                      copiedConsequence={copiedConsequence}
                      onCopyConsequence={setCopiedConsequence}
                      copiedSlice={copiedSlice}
                      onCopySlice={setCopiedSlice}
                      parkingLot={sessionsData.parkingLot}
                      onParkCell={(target) => { setParkCellTarget(target); setQuickParkingOpen(true); }}
                      onOpenParkingLot={() => setPsiDrawerOpen(true)}
                      onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
                      onSetDeviationStatus={handleSetDeviationStatus}
                      onOpenMergeDuplicates={openMergeDuplicates}
                      lanLocks={lanStatus?.locks}
                      onEditingCellChange={handleScribeCellChange}
                      onBlockedEdit={(msg) => { setNote(msg); setNoteUndo(false); }}
                    />
                  </div>
                );
              }}
            />
          ) : view === 'checklists' ? (
            <LazyChecklistsScreen
              entries={study.entries} onUpdate={(build) => updateSection('checklists', build)}
              onPromote={(q, targetNodeId, mark) => promoteTextToNode((q.recommendationText || q.prompt).trim(), 'Checklist follow-up', 'checklist item to a recommendation', targetNodeId || q.linkedNodeId, undefined, mark)}
              onJumpToNode={goNode} undo={study.undo} onUndo={() => history('undo')}
            />
          ) : view === 'bowtie' ? (
            <LazyBowtieScreen activeId={activeBowtieId} entries={study.entries} index={index} onSave={(json) => saveSection('bowties', json)} onExportSvg={handleExportBowtieSvg} />
          ) : view === 'methodologies' ? (
            <LazyMethodologyScreen entries={study.entries} onUpdate={(build) => updateSection('methodologies', build)} />
          ) : view === 'registers' ? (
            <LazyRegistersScreen
              key={registersTab}
              entries={study.entries}
              initialTab={registersTab}
              index={index}
              pidState={pidData}
              studyTitle={study.title}
              onJump={handleJump}
              onEditItem={(link, text, everywhere) => send({ do: 'editItem', link, text, everywhere })}
              onUpdateTracking={(itemId, key, value) => send({ do: 'setValues', id: itemId, values: { [key]: value } })}
              onSend={(action) => send(action)}
              onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
            />
          ) : view === 'revalidation' ? (
            <LazyRevalidationScreen entries={study.entries} studyTitle={study.title} onSaveSection={saveSection} onLoadBaseline={handleLoadBaseline} onJumpToNode={goNode} />
          ) : view === 'cmms' ? (
            <LazyCmmsScreen entries={study.entries} studyTitle={study.title} transport={(req) => api.aiRequest(req)} onMarkSynced={(id, values) => send({ do: 'setValues', id, values })} onJump={handleJump} />
          ) : (
            <LazyQualityScreen
              entries={study.entries}
              index={index}
              audit={audit ?? undefined}
              allowFormulas={formulasApproved}
              onApproveFormulas={() => setFormulasApproved(true)}
              onChangeConfig={(cfg) => send(setQualityConfigAction(cfg))}
              onSaveRankRequirements={(updates) =>
                send({
                  do: 'batch',
                  label: 'set risk rank recommendation requirements',
                  actions: updates.map(({ id, requires }) => ({
                    do: 'matrix',
                    edit: { change: 'setRisk', id, field: 'requiresRecommendation', value: String(requires) },
                  })),
                })
              }
              onJump={handleJump}
              onSetDeviationStatus={handleSetDeviationStatus}
            />
          )}
        </Suspense>
      )}
      {commandsOpen && <Commands commands={commands} onClose={() => setCommandsOpen(false)} />}
      <Suspense fallback={null}>
        {findOpen && (
          <LazyFindReplace
            entries={study.entries} initialMode={findOpen}
            onJump={(target) => { setFindOpen(null); handleJump(target); }}
            onSend={(action) => send(action)}
            onSendAll={(actions) => actions.length && send({ do: 'batch', label: 'replace all', actions })}
            onClose={() => setFindOpen(null)}
          />
        )}
        {quickParkingOpen && (
          <LazyQuickParkingLot
            entries={study.entries}
            defaultNodeId={parkCellTarget?.nodeId ?? node?.id ?? ''}
            defaultDeviationId={parkCellTarget?.deviationId ?? deviation?.id ?? ''}
            linkedCellLabel={parkCellTarget?.label}
            onAdd={(item) => {
              const linked = parkCellTarget;
              updateSection('sessions', (curEntries) =>
                serializeSessionLog(
                  addParkingLotItem(sessionsOf(curEntries), {
                    id: item.id,
                    category: mapGovParkingCategory(item.category),
                    title: item.text,
                    detail: item.resolution || '',
                    nodeId: item.nodeId || linked?.nodeId || undefined,
                    deviationId: item.deviationId || linked?.deviationId || undefined,
                    ...(linked?.scenarioId ? { scenarioId: linked.scenarioId } : {}),
                    ...(linked?.cellKey ? { cellKey: linked.cellKey } : {}),
                    owner: item.owner || '',
                    createdAt: item.createdAt || new Date().toISOString(),
                  }),
                ),
              );
              setParkCellTarget(null);
              setNote(linked ? `Parked item linked to ${linked.label}.` : 'Added item to Parking lot.');
              setNoteUndo(false);
            }}
            onClose={() => { setQuickParkingOpen(false); setParkCellTarget(null); }}
          />
        )}
        {wrapUpOpen && (
          <LazyDailyWrapUp open={wrapUpOpen} data={sessionsData} entries={study.entries} studyTitle={study.title} onClose={() => setWrapUpOpen(false)} onSelectNode={goNode} />
        )}
        {psiDrawerOpen && (
          <LazyPsiDrawer
            open={psiDrawerOpen} data={sessionsData} entries={study.entries} activeNodeId={node?.id ?? null} activeDeviationId={deviation?.id ?? null}
            onChange={handleSessionsChange} onClose={() => setPsiDrawerOpen(false)}
            onSelectNode={(nid, did) => {
              if (did) goDeviation(did, nid);
              else goNode(nid);
              setPsiDrawerOpen(false);
            }}
            onJumpToCell={({ nodeId: nid, deviationId: did, scenarioId: sid, cellKey }) => {
              handleJump({ view: 'hazop', nodeId: nid, deviationId: did, scenarioId: sid, cell: cellKey });
              setPsiDrawerOpen(false);
            }}
            onConvertToRecommendation={(item: ParkingLotItem) => {
              if (!item.scenarioId) return;
              const recText = item.detail.trim() ? `${item.title} — ${item.detail.trim()}` : item.title;
              send({ do: 'addItem', scenario: item.scenarioId, kind: 'recommendation', text: recText }, (patch) => {
                const addedRec = created(patch, 'recommendation');
                const addedLink = created(patch, 'link');
                const promotedId = addedRec?.id ?? addedLink?.item ?? item.id;
                updateSection('sessions', (curEntries) =>
                  serializeSessionLog(promoteParkingLotItem(sessionsOf(curEntries), item.id, promotedId)),
                );
                setNote('Converted parking lot item to a scenario recommendation.');
                setNoteUndo(true);
              });
            }}
          />
        )}
        {(aiOpen || aiEverOpened) && (
          <LazyAiAssistant
            open={aiOpen} onClose={() => setAiOpen(false)} entries={study.entries} index={index}
            focus={{ studyTitle: study.title, nodeId: node?.id, deviationId: deviation?.id, causeId: typing.current.scenario ?? undefined }}
            transport={(req) => api.aiRequest(req)} onApplySuggestion={handleApplyAiSuggestion}
          />
        )}
      </Suspense>
      <StatusBar
        save={unsaved.length ? 'unsaved' : error ? 'error' : 'saved'} encrypted={study.encrypted}
        progress={progress} lopa={lopaTally} quality={qualityBadge} density={density} onDensity={switchDensity}
        roomOpen={roomOpen} frozen={roomFrozen} onFreeze={() => room.toggleFreeze()}
        lanStatus={lanStatus}
        onOpenLanShare={() => { setLanError(null); setLanShareOpen(true); }}
        sessionActive={Boolean(activeSession)}
        sessionCount={sessionsData.sessions.length}
        parkingCount={parkingCount}
        psiCount={psiCount}
        onStartSession={() => setSessionStartReq((n) => n + 1)}
        onOpenWrapUp={() => setWrapUpOpen(true)}
        onOpenPsi={() => setPsiDrawerOpen((o) => !o)}
      />
      {lanShareOpen && (
        <LanShareDialog
          status={lanStatus}
          busy={lanBusy}
          error={lanError}
          onStart={() => void startLanShare()}
          onStop={() => void stopLanShare()}
          onSetControl={(clientId) => void setLanControl(clientId)}
          onKickClient={(clientId) => void kickLanClient(clientId)}
          onClose={() => setLanShareOpen(false)}
        />
      )}
      {newStudyDialog}
      {unlockDialog}
      {encryptCopyDialog}
      {promoteDialog}
      {deleteConfirmDialog}
      {mergeDuplicatesDialog}
      {dragging && <DropHint />}
    </div>
  );
}
