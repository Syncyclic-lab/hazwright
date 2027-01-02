// Holds the screen's copy of the study, sends each action to Rust,
// and applies the small patch that comes back.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, room, type Action } from '../study/api';
import { APPEARANCE_ID, appearanceOf, applyAppearanceToDocument, setAppearanceAction } from '../shared/appearance';
import { autoLopaValues, evaluateAutoLopa, scenariosWithChangedValues } from '../worksheets/auto-lopa';
import type { AiSuggestion, AiTaskId } from '../connect/ai';
import type { BowtieDiagram } from '../worksheets/bowtie';
import type { BowtieFrom } from '../worksheets/bowtie-row';
import { METHODOLOGIES_ID } from '../worksheets/methodologies';
import { Commands, type Command } from './Commands';
import { command, DELETE_ITEM, PLACES, placeCommand, setupCommand } from './command-catalog';
import { FloatingNote } from './FloatingNote';
import { useDensity } from '../shared/density';
import { DropHint, useFileDrop } from '../shared/drop';
import { fit } from '../shared/fit';
import { newNodeAction, setupOf } from '../study/hazop';
import { asFrequency, frequencyWords, KEY as LOPA_KEY, setupOf as lopaSetupOf, summarize, times } from '../study/lopa';
import { Lopa } from '../worksheets/LopaScreen';
import { Menu } from '../shared/Menu';
import type { StudyMode } from '../study/study-mode';
import {
  applyPatch, buildIndex, causeCountLabel, created, toEntries,
  type Draft, type Entries, type Opened, type Patch,
} from '../study/model';
import { NewStudy, type NewStudyChoice } from '../prep/NewStudy';
import type { CausePastePlan } from '../worksheets/paste';
import { pidEditAction } from '../pid/drawing-links';
import { pidStudioOf, type PidEdit, type PidPhaPin, type PidViewport } from '../pid/pid-studio';
import type { CreatePhaFromPinRequest, CreatePhaFromPinResult } from '../pid/PidStudioScreen';
import { defaultModulesForMode, projectOf, serializeProjectConfig, type LinkedFileKind, type ProjectConfig } from '../prep/projects';
import { auditStudy, nothingToCheck, qualitySummaryText, qualityTone, type JumpTarget } from '../quality/quality';
import { DEVIATION_STATUS_KEY, type DeviationStatus } from '../study/deviation-status';
import { setQualityConfigAction } from '../quality/quality-rules';
import { addTemplate, remember, sortDropped, tally } from '../study/recent';
import type { RegisterTab } from '../worksheets/registers';
import { ReportScreen, type JumpPane } from '../reports/ReportScreen';
import type { StudyRecord } from '../study/model';
import { matrixOf } from '../study/risk';
import { lopaPills } from '../worksheets/row';
import { latestEvery, replaces, typedText } from './saving';
import {
  addParkingLotItem, endActiveSession, getActiveSession, promoteParkingLotItem, serializeSessionLog, sessionsOf, setSessionsAction,
  type ParkingLotItem, type SessionLogData,
} from '../study/session-log';
import { addToTeamAction } from '../study/study-details';
import { SessionStampBar } from './SessionStampBar';
import { PrepScreen } from '../prep/PrepScreen';
import { Setup, TABS } from '../prep/Setup';
import { pasteCauseNote, type CellClipboard, type CopiedCause, type ProceedingSlice } from '../worksheets/scenario-copy';
import { SCOPES, Sheet, type CopiedConsequence, type Edits, type ParkCellTarget, type SheetScope } from '../worksheets/Sheet';
import { computeDeleteImpact, cutCauseNote, planDuplicateCauseMerges, resolveActiveRowTarget, scopeShowing } from '../worksheets/sheet-model';
import { studyFileName, withNumbers } from '../prep/standard';
import { StatusBar } from './StatusBar';
import { causeGroups, deviationCounts, locate } from '../study/study-walk';
import { measureOf, progressOf, progressSentence } from '../study/progress';
import { StudyTree } from '../worksheets/StudyTree';
import { buildTagCatalog } from '../worksheets/tag-catalog';
import { type TagCatalogEntry } from '../study/tags';
import { Button, Message } from '../shared/ui';
import { WritingContext } from '../shared/writing';
import { Welcome } from './Welcome';
import {
  LazyAiAssistant, LazyBowtieScreen, LazyChecklistsScreen, LazyCmmsScreen,
  LazyDailyWrapUp, LazyFindReplace, LazyImport, LazyMethodologyScreen, LazyNewBowtieDialog, LazyPidStudioScreen,
  LazyProjectsScreen, LazyPsiDrawer, LazyQualityScreen, LazyQuickParkingLot, LazyRegistersScreen,
  LazyRevalidationScreen, LazySignOffScreen, type SectionName,
} from './lazy-screens';
import {
  baseFileName, buildLegacyGovernanceMigration, mapGovParkingCategory, withSessionStamp,
} from './study-actions';
import { useFormulaTrust } from '../quality/useFormulaTrust';
import { useRoomSync } from '../room/useRoomSync';
import { applyAiSuggestion } from './apply-ai-suggestion';
import { EncryptCopyDialog, UnlockDialog, type UnlockState } from './dialogs';
import { PromoteDialog, type PromoteTarget } from './PromoteDialog';
import { ON_STUDY, promoteActions, promotedNow, REC_KEY } from '../study/recommendations';
import { trackingAction } from '../worksheets/method-actions';
import { createPhaFromPin } from './pha-from-pin';
import { BAR_PLACES, primaryViewForMode, TOOL_PLACES, type Place, type View } from './places';
import { DeleteDialog } from '../worksheets/DeleteDialog';
import { planBulkDeletion, planDelete, type DeletePlan } from '../worksheets/delete-plan';
import { MergeDuplicatesDialog, type MergeScope } from '../worksheets/MergeDuplicatesDialog';
import './session-log.scss';

type AuditResult = ReturnType<typeof auditStudy>;
type Study = { path: string; title: string; entries: Entries; undo: string | null; redo: string | null; encrypted: boolean };
type Unsaved = { action: Action; words: string; reason: string };
const EMPTY_MAP: Entries = new Map();
const EMPTY_TAGS: TagCatalogEntry[] = [];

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
  const [wrapUpOpen, setWrapUpOpen] = useState(false);
  const [psiDrawerOpen, setPsiDrawerOpen] = useState(false);
  const [activeBowtieId, setActiveBowtieId] = useState('');
  const [bowtieFrom, setBowtieFrom] = useState<BowtieFrom | null>(null);
  const beforeBowtie = useRef<HTMLElement | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiEverOpened, setAiEverOpened] = useState(false);
  const [pidPdfBytes, setPidPdfBytes] = useState<Map<string, Uint8Array>>(() => new Map());
  const [returnToPid, setReturnToPid] = useState<PidViewport | null>(null);
  const [pidInitialViewport, setPidInitialViewport] = useState<PidViewport | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [unlock, setUnlock] = useState<UnlockState | null>(null);
  const [encrypting, setEncrypting] = useState(false);
  const [promote, setPromote] = useState<PromoteTarget | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<(DeletePlan & { onDone?: () => void }) | null>(null);
  const [mergeDialog, setMergeDialog] = useState<MergeScope | null>(null);
  /** Which register to open, and a count, so that asking again goes back to it. */
  const [registers, setRegisters] = useState<{ tab: RegisterTab; asked: number }>({ tab: 'recommendations', asked: 0 });
  const [reportAt, setReportAt] = useState<JumpPane>();
  const [registerFocus, setRegisterFocus] = useState<{ itemId: string; field?: 'owner' | 'dueDate' } | null>(null);
  /** The checklist or Methods sheet a recommendation came from, to open its screen on. */
  const [openSource, setOpenSource] = useState<JumpTarget | null>(null);
  const [sessionStartReq, setSessionStartReq] = useState(0);
  const [setupTab, setSetupTab] = useState<string>();
  const [error, setError] = useState('');
  const [damagedStudy, setDamagedStudy] = useState<{ path: string; passphrase?: string } | null>(null);
  const [recovering, setRecovering] = useState(false);
  /** The note that floats at the bottom and goes by itself. `undoes` is the study its Undo button belongs to. */
  const [note, setFloating] = useState<{ text: string; n: number; undoes: Entries | null }>({ text: '', n: 0, undoes: null });
  const setNote = useCallback((text: string) => setFloating((cur) => ({ text, n: cur.n + 1, undoes: null })), []);
  const setNoteUndo = useCallback(
    (offered: boolean) => setFloating((cur) => ({ ...cur, undoes: offered ? studyRef.current?.entries ?? null : null })), [],
  );
  /** What was found on opening the study, and the words brought back after a crash. These stay until closed. */
  const [openNotice, setOpenNotice] = useState('');
  const [recovered, setRecovered] = useState('');
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const [density, switchDensity] = useDensity();
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [sheetScope, setSheetScope] = useState<SheetScope>('deviation');
  /** Counts each time a deviation is asked for, so that a sheet showing several scrolls to it again. */
  const [lookAt, setLookAt] = useState(0);
  const [copiedConsequence, setCopiedConsequence] = useState<CopiedConsequence | null>(null);
  const [copiedSlice, setCopiedSlice] = useState<ProceedingSlice | null>(null);
  const [copiedCell, setCopiedCell] = useState<CellClipboard | null>(null);
  const [copiedCause, setCopiedCause] = useState<CopiedCause | null>(null);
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
  const { formulasApproved, approveFormulas, resetSessionTrust } = useFormulaTrust(entries);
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
  const revealCell = useRef<((cell: string) => boolean) | null>(null);
  const [, lookAgain] = useState(0);
  const selectNext = useRef(false);
  const typing = useRef<{ scenario: string | null; cell: string | null; text: string }>({ scenario: null, cell: null, text: '' });
  const stayOpen = useRef(false);
  const studyRef = useRef<Study | null>(null);
  const entriesRef = useRef<Entries>(EMPTY_MAP);
  const deviationRef = useRef(deviation);
  deviationRef.current = deviation;

  const waiting = useRef(0);
  const run = useCallback((work: () => Promise<void>) => {
    // Says on the page that something is still being saved or opened. The app tests wait for it.
    const page = document.documentElement;
    waiting.current++;
    page.dataset.working = '';
    queue.current = queue.current
      .then(work)
      .catch((reason) => setError(String(reason)))
      .finally(() => { if (--waiting.current === 0) delete page.dataset.working; });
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
      setRecovered('');
      draftCopy.cancel();
      typing.current = { scenario: typing.current.scenario, cell: null, text: '' };
      run(() => applyInQueue(action, after));
    },
    [applyInQueue, draftCopy, run],
  );

  /** Builds the action when its turn comes, from the study as it is then, so two quick changes both stay. */
  const change = useCallback(
    (build: (curEntries: Entries) => Action | null, after?: (patch: Patch) => void) => {
      setRestored(null);
      draftCopy.cancel();
      run(async () => {
        const action = build(studyRef.current?.entries ?? entriesRef.current);
        if (!action) return;
        setRecovered('');
        await applyInQueue(action, after);
      });
    },
    [applyInQueue, draftCopy, run],
  );

  const updateSection = useCallback(
    (section: SectionName, buildJson: (curEntries: Entries) => string | null, after?: (patch: Patch) => void) =>
      change((curEntries) => {
        const json = buildJson(curEntries);
        return json === null ? null : { do: 'setSection', section, json };
      }, after),
    [change],
  );

  const saveSection = useCallback((section: SectionName, json: string) => send({ do: 'setSection', section, json }), [send]);

  const resetTransient = useCallback(() => {
    setFindOpen(null);
    setQuickParkingOpen(false);
    setParkCellTarget(null);
    setWrapUpOpen(false);
    setPsiDrawerOpen(false);
    setActiveBowtieId('');
    setBowtieFrom(null);
    setAiOpen(false);
    setAiEverOpened(false);
    setPidPdfBytes(new Map());
    setReturnToPid(null);
    setPidInitialViewport(null);
    setPromote(null);
    setDeleteConfirm(null);
    setMergeDialog(null);
    setActiveScenarioId(null);
    setSelectedFieldId(null);
    setCopiedConsequence(null);
    setCopiedSlice(null);
    setCopiedCell(null);
    setCopiedCause(null);
    setNote('');
    setOpenNotice('');
    setRecovered('');
  }, [setNote]);

  const show = useCallback(
    (opened: Opened) => {
      const map = toEntries(opened.records);
      resetSessionTrust();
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
      const inMethods = where?.id === METHODOLOGIES_ID;
      setNodeId(where?.parent ?? '');
      setDeviationId(inMethods ? '' : where?.id ?? '');
      setRestored(where ? draft : null);
      setView(inMethods ? 'methodologies' : where?.kind === 'lopa' ? 'lopa' : where ? 'hazop' : primaryViewForMode(projectOf(map).studyMode));
      setSheetId(where?.kind === 'lopa' ? where.id : '');
      resetTransient();
      setOpenNotice(opened.notice ?? '');
      setRecovered(where && draft?.text ? `Recovered what you were typing: “${draft.text}”. Press Enter to keep it.` : '');
      const firstDev = idx.nodes[0] ? idx.childrenOf(idx.nodes[0].id)[0] : undefined;
      const firstDevHasCauses = firstDev ? causeGroups(idx, firstDev.id).length > 0 : false;
      focusNext.current = inMethods ? null : where && draft ? draft.cell : firstDev && !firstDevHasCauses ? `add:cause:${firstDev.id}` : null;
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
    [apply, resetSessionTrust, resetTransient, run],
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
    } else if (revealCell.current?.(target)) {
      // The row was off the screen and not drawn. It will be on the next pass.
      lookAgain((n) => n + 1);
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

  // ---- projector window ----
  const { roomOpen, roomFrozen, publishRoom, toggleRoom } = useRoomSync({
    study,
    index,
    node,
    deviation,
    activeScenarioId,
    selectedFieldId,
    view,
    sheetId,
    entriesRef,
    typing,
    run,
  });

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
    setLookAt((n) => n + 1);
    setActiveScenarioId(null);
    setSelectedFieldId(null);
    setRestored(null);
    typing.current = { scenario: null, cell: null, text: '' };
    const hasCauses = id ? causeGroups(index, id).length > 0 : false;
    focusNext.current = !hasCauses && id ? `add:cause:${id}` : null;
    selectNext.current = false;
  };
  const goNode = (id: string) => goDeviation(index.childrenOf(id)[0]?.id ?? '', id);
  /** A box in the header is not there in every view of the sheet, so shows one that has it. */
  const showBox = (cell: string) => setSheetScope((cur) => scopeShowing(cur, cell, entriesRef.current));
  const goView = (next: View) => {
    flush();
    setRegisterFocus(null);
    setOpenSource(null);
    setRestored(null);
    setReportAt(undefined);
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
    if (target.view === 'registers') {
      setRegisters((cur) => ({ tab: 'recommendations', asked: cur.asked + 1 }));
      setRegisterFocus(target.itemId ? { itemId: target.itemId, field: target.field } : null);
      return setView('registers');
    }
    if (target.view === 'checklists' || target.view === 'methodologies') {
      setOpenSource(target);
      return setView(target.view);
    }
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
    const cell =
      target.cell ??
      (target.scenarioId ? `${target.scenarioId}:text` : target.deviationId ? `add:cause:${target.deviationId}` : target.nodeId ? `${target.nodeId}:text` : null);
    if (cell) showBox(cell);
    focusNext.current = cell;
  };

  /** Opens the one Promote box. Something promoted before opens on the recommendation it became. */
  const openPromote = (target: PromoteTarget) => {
    const was = promotedNow(entriesRef.current, target.itemId);
    setPromote(was ? { ...target, text: was.text, where: null } : target);
  };

  const confirmPromote = () => {
    if (!promote) return;
    const { text, where, itemId: before, values, mark } = promote;
    setPromote(null);
    const updated = Boolean(promotedNow(entriesRef.current, before));
    const node = where?.nodeId ? entriesRef.current.get(where.nodeId)?.text || 'Unnamed node' : '';
    change(
      (cur) => {
        const { itemId, actions } = promoteActions(cur, { text, where, itemId: before, values });
        const marked = mark(cur, itemId, text.trim(), where);
        return { do: 'batch', label: updated ? 'update recommendation' : 'promote to recommendation', actions: marked ? [...actions, marked] : actions };
      },
      () => {
        setNote(updated ? 'Recommendation updated.' : node ? `Promoted to a recommendation on “${node}”.` : 'Promoted to a study-level recommendation.');
        setNoteUndo(true);
      },
    );
  };

  const newNode = (typeId?: string) => {
    flush();
    setView('hazop');
    const name = `Node ${index.nodes.length + 1}`;
    send(newNodeAction(setup, name, typeId), (patch) => {
      const added = created(patch, 'node');
      if (added) {
        setNodeId(added.id);
        setDeviationId('');
        focusNext.current = `${added.id}:text`;
        showBox(focusNext.current);
        setLookAt((n) => n + 1);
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
      const plan = planDelete(curEntries, target);
      if (plan.ask) return setDeleteConfirm(plan);
      send(plan.action, () => {
        setNote(plan.deletedMessage);
        setNoteUndo(true);
      });
    },
    [send],
  );

  const requestBulkDelete = useCallback(
    (ids: string[], orderedCauseIds: string[], onDone: () => void) => {
      flush();
      if (!ids.length) return;
      const plan = planBulkDeletion(studyRef.current?.entries ?? entriesRef.current, ids, orderedCauseIds);
      if (plan) setDeleteConfirm({ ...plan, onDone });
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
      const label = way === 'undo' ? studyRef.current?.undo : studyRef.current?.redo;
      const patch = await (way === 'undo' ? api.undo() : api.redo());
      receive(patch);
      if (patch.changes.length > 0 && label) {
        setRecovered('');
        setNote(`${way === 'undo' ? 'Undid' : 'Redid'}: ${label}`);
      }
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
    studyRef.current = null;
    entriesRef.current = EMPTY_MAP;
    setError(''); setDamagedStudy(null); resetTransient(); setStudy(null);
  }));
  const importPha = () => whenClean(() => setImporting(true));
  const newStudy = () => whenClean(() => setChoosing(true));

  const createStudy = (from: NewStudyChoice) => {
    if (unsaved.length) return;
    setChoosing(false);
    whenClean(() => run(async () => {
      const setupText = 'file' in from ? await api.readSetup(from.file) : await api.standardSetup(from.hazop, from.lopa);
      const path = await api.pickNewFile(studyFileName(from.name ?? ''));
      if (!path) return;
      const title = from.name || baseFileName(path).replace(/\.hazw$/i, '');
      const opened = await api.create(path, title, withNumbers(setupText, from.numbers), from.passphrase ?? null);
      show(opened);
      const mode: StudyMode = from.studyMode ?? 'hazop-lopa';
      const initial = toEntries(opened.records), base = projectOf(initial);
      const nextProject: ProjectConfig = { ...base, projectName: base.projectName || title, studyMode: mode, enabledModules: defaultModulesForMode(mode) };
      if (mode !== 'hazop-lopa') await apply({ do: 'setSection', section: 'project', json: serializeProjectConfig(nextProject) });
      if (nextProject.enabledModules.hazop) await apply(newNodeAction(setupOf(initial), 'Node 1'));
      const first = (await import('./first-sheet')).firstSheet(mode, from.method);
      if (first) await apply(first.action);
      const clean = await api.clearHistory();
      show(clean);
      setOpenSource(first?.open ?? null);
      setView(primaryViewForMode(mode));
    }));
  };

  // ---- v2 module handlers ----
  const handlePidEdit = useCallback(
    (edit: PidEdit) => change((curEntries) => (curEntries.size ? pidEditAction(curEntries, edit) : null)),
    [change],
  );
  const handlePdfLoaded = useCallback((docId: string, bytes: Uint8Array) => setPidPdfBytes((prev) => new Map(prev).set(docId, bytes)), []);

  const handleCreatePhaFromPin = (req: CreatePhaFromPinRequest): Promise<CreatePhaFromPinResult | null> => {
    if (!studyRef.current) return Promise.resolve(null);
    return new Promise((resolve) => run(async () => {
      try {
        const made = await createPhaFromPin(req, () => studyRef.current?.entries ?? entriesRef.current, apply, node?.id);
        if (made) {
          setNodeId(made.nodeId);
          setDeviationId(made.deviationId);
        }
        resolve(made);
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
        const latest = () => studyRef.current?.entries ?? entriesRef.current;
        setNote(await applyAiSuggestion(suggestion, {
          latest, apply, node, deviation, sheetId, title: studyRef.current?.title ?? '', openDeviation: setDeviationId,
        }));
      } finally { resolve(); }
    }));
  };

  const openLinkedBowtie = useCallback(
    (match: (d: BowtieDiagram) => boolean, from: BowtieFrom) => {
      beforeBowtie.current = document.activeElement as HTMLElement | null;
      flush();
      setRestored(null);
      run(async () => {
        const bt = await import('../worksheets/bowtie');
        const existing = bt.bowtiesOf(studyRef.current?.entries ?? entriesRef.current).diagrams.find(match);
        if (!existing) return setBowtieFrom(from);
        setActiveBowtieId(existing.id);
        setView('bowtie');
      });
    },
    [run],
  );
  const createLinkedBowtie = (diagram: BowtieDiagram) => {
    setBowtieFrom(null);
    run(async () => {
      const bt = await import('../worksheets/bowtie'), { diagrams } = bt.bowtiesOf(studyRef.current?.entries ?? entriesRef.current);
      await apply({ do: 'setSection', section: 'bowties', json: JSON.stringify({ diagrams: [diagram, ...diagrams] }) });
      setActiveBowtieId(diagram.id);
      setView('bowtie');
    });
  };

  const handleOpenBowtieFromScenario = useCallback(
    (causeId: string) => openLinkedBowtie((d) => d.linkedScenarioId === causeId, { kind: 'scenario', id: causeId }),
    [openLinkedBowtie],
  );
  const handleOpenBowtieFromLopa = useCallback(
    (lopaSheetId: string) => openLinkedBowtie((d) => d.linkedLopaId === lopaSheetId, { kind: 'lopa', id: lopaSheetId }),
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
    setEncrypting(true);
  };

  const confirmEncryptCopy = (pass: string) => {
    setEncrypting(false);
    run(async () => {
      const path = await api.pickNewFile(`${studyRef.current?.title ?? study?.title} encrypted.hazw`);
      if (!path) return;
      await api.encryptCopy(path, pass);
      setNote(`Encrypted study copy saved to ${path} (SQLCipher). Keep the passphrase safe — it cannot be recovered.`);
    });
  };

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
    (edited: Patch) => {
      const curEntries = studyRef.current?.entries ?? entriesRef.current;
      for (const scId of scenariosWithChangedValues(curEntries, edited.changes)) {
        const match = evaluateAutoLopa(curEntries, scId);
        if (!match) continue;
        send({ do: 'addLopa', from: match.scenarioId }, (patch) => {
          const added = created(patch, 'lopa');
          if (!added) return;
          const values = autoLopaValues(added.values[LOPA_KEY.event] ?? '', match);
          if (Object.keys(values).length) send({ do: 'setValues', id: added.id, values });
          const often = asFrequency(match.frequency);
          setNote(
            `Auto-brought to LOPA: ${match.eventName}${often === null ? '' : ` (${frequencyWords(often, lopaSetupOf(curEntries))})`}`,
          );
        });
      }
    },
    [send],
  );

  const edits = useMemo<Edits>(() => ({
    setValues: (id, values) => {
      typing.current = { scenario: id, cell: null, text: '' };
      send({ do: 'setValues', id, values }, maybeAutoBringToLopa);
    },
    setText: (id, field, value) => send({ do: 'setText', id, field, value }),
    setValue: (id, key, value) => send({ do: 'setValues', id, values: { [key]: value } }, maybeAutoBringToLopa),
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
        maybeAutoBringToLopa(p);
      });
    },
    moveConsequence: (id, targetCause, position) => {
      flush();
      send({ do: 'moveConsequence', id, targetCause, position }, () => {
        setActiveScenarioId(id);
      });
    },
    selectScenario: (scenarioId, devId, fieldId, nextNodeId) => {
      typing.current = { scenario: scenarioId, cell: null, text: '' };
      setActiveScenarioId(scenarioId);
      setSelectedFieldId(fieldId ?? null);
      if (nextNodeId) setNodeId((prev) => (prev === nextNodeId ? prev : nextNodeId));
      if (devId && devId !== deviationRef.current?.id) setDeviationId(devId);
    },
    cutCause: (id) => {
      flush();
      const curEntries = studyRef.current?.entries ?? entriesRef.current;
      const cutNote = cutCauseNote(computeDeleteImpact(curEntries, buildIndex(curEntries), [id]));
      send({ do: 'batch', label: 'cut cause', actions: [{ do: 'delete', id }] }, () => {
        if (!cutNote) return;
        setNote(cutNote);
        setNoteUndo(true);
      });
    },
    pasteCause: (action) => {
      flush();
      send(action, (patch) => {
        const addedCause = created(patch, 'cause');
        const addedScenario = created(patch, 'scenario');
        if (addedScenario) setActiveScenarioId(addedScenario.id);
        const target = addedCause?.id ?? addedScenario?.id;
        if (target) focusNext.current = `${target}:text`;
        setNote(pasteCauseNote(action, addedCause?.id));
        setNoteUndo(true);
        maybeAutoBringToLopa(patch);
      });
    },
    move: (id, by) => {
      const { cell } = flush();
      send({ do: 'move', id, by }, () => (focusNext.current = cell ?? `${id}:text`));
    },
    remove: (id) => requestDelete(id),
    bulkDelete: requestBulkDelete,
    batch: (label, actions, note) => {
      if (!actions.length) return;
      flush();
      send({ do: 'batch', label, actions }, (patch) => {
        if (note) { setNote(note); setNoteUndo(true); }
        maybeAutoBringToLopa(patch);
      });
    },
    track: (itemId, key, value) => change((cur) => trackingAction(cur, itemId, { [key]: value })),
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
        maybeAutoBringToLopa(patch);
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
  }), [change, draftCopy, handleAddConsequence, lopaFrom, maybeAutoBringToLopa, newCause, publishRoom, requestBulkDelete, requestDelete, run, send]);

  const openPanel = (fn: () => void) => () => { flush(); fn(); };
  const goPlace = ({ view: next, registersTab: tab }: Place) => {
    if (tab) setRegisters((cur) => ({ tab, asked: cur.asked + 1 }));
    goView(next);
  };
  const startSession = () => setSessionStartReq((n) => n + 1);
  const endSession = () => {
    if (!activeSession) return;
    flush();
    change((latest) => setSessionsAction(endActiveSession(sessionsOf(latest))));
    setNote(`Ended session: ${activeSession.label}`);
  };

  /** Takes the safeguard or recommendation the cursor is in off its row. */
  const deleteItemAtCursor = () => {
    const at = (document.activeElement as HTMLElement | null)?.dataset;
    const link = entriesRef.current.get((at?.cell ?? at?.cellBox ?? '').split(':')[0]!);
    if (link?.kind !== 'link') return setNote('Click the safeguard or recommendation to remove first.');
    const what = entriesRef.current.get(link.item ?? '')?.kind === 'recommendation' ? 'recommendation' : 'safeguard';
    flush();
    send({ do: 'delete', id: link.id }, () => {
      setNote(`Removed the ${what} from this row.`);
      setNoteUndo(true);
    });
  };

  const worksheetCommands: Command[] = view === 'hazop'
    ? [
        {
          name: 'Add cause below',
          usual: true,
          keys: 'Ctrl+Enter',
          keywords: 'new',
          run: () => {
            const active = document.activeElement as HTMLElement | null;
            const typedNewCause = active?.dataset.dirty && active.dataset.cell?.startsWith('add:cause:');
            const { scenario, cause } = flush();
            const cur = entriesRef.current;
            const { causeId, scenarioId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
            if (deviation && !typedNewCause) newCause(deviation.id, causeId ?? scenarioId, '');
          },
        },
        {
          name: 'Add consequence',
          usual: true,
          keys: 'Ctrl+Shift+Enter',
          run: () => {
            const { scenario, cause } = flush();
            const cur = entriesRef.current;
            const { causeId, scenarioId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
            if (causeId) handleAddConsequence(causeId, scenarioId);
          },
        },
        { name: 'Duplicate cause', keys: 'Ctrl+D', keywords: 'copy', run: () => onActiveCause((id) => ({ do: 'copyCause', id })) },
        { name: 'Duplicate consequence', keywords: 'copy', run: () => onActiveScenario((id) => ({ do: 'copyScenario', id })) },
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
        {
          name: 'Delete consequence',
          run: () => {
            const { scenario, cause } = flush();
            const cur = entriesRef.current;
            const { scenarioId } = resolveActiveRowTarget(cur, buildIndex(cur), scenario, cause);
            if (scenarioId) requestDelete(scenarioId);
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
            if (added) { setDeviationId(added.id); focusNext.current = `${added.id}:text`; showBox(focusNext.current); }
          })),
        },
        { ...DELETE_ITEM, run: deleteItemAtCursor },
        {
          name: 'Show or hide owner and due date on the sheet',
          keywords: 'recommendation status tracking line',
          run: () => send(setAppearanceAction({ ...appearance, hideRecTracking: !appearance.hideRecTracking })),
        },
        { name: 'Delete this deviation', run: () => deviation && requestDelete(deviation.id) },
        { name: 'Delete this node', run: () => node && requestDelete(node.id) },
      ]
    : [];

  const commands: Command[] = study
    ? [
        ...PLACES.map((place) => placeCommand(place, () => goPlace(place))),
        ...index.nodes.map((n): Command => ({
          group: 'Go to', name: `Go to node: ${n.text}`, searchOnly: true, run: () => goNode(n.id),
        })),
        ...sheets.map(({ sheet, verdict }, i): Command => ({
          group: 'Go to',
          name: `Go to LOPA sheet ${i + 1}: ${sheet.text}`,
          searchOnly: true,
          run: () => { goView('lopa'); setSheetId(sheet.id); },
          note: verdict.state === 'met' ? { text: 'Target met', tone: 'good' }
            : verdict.state === 'check' ? { text: 'Check independence', tone: 'bad' }
              : verdict.state === 'short' ? { text: `Gap ${times(verdict.factor)}`, tone: 'bad' }
                : { text: 'Not finished', tone: 'plain' },
        })),
        ...index.nodes.flatMap((n) => index.childrenOf(n.id).map((d): Command => ({
          group: 'Go to', name: `Go to deviation: ${n.text}, ${d.text}`, searchOnly: true, run: () => goDeviation(d.id, n.id),
        }))),
        ...SCOPES.map(({ id, name, about }): Command => ({
          group: 'Go to', name: `Show: ${name}`, keywords: `${about} view all deviations workbook combine`, searchOnly: true,
          run: () => { if (view !== 'hazop') goView('hazop'); setSheetScope(id); },
        })),
        ...worksheetCommands.map((c): Command => ({ ...c, group: 'Edit' })),
        ...(view !== 'hazop'
          ? ([
              { group: 'Edit', name: 'Merge rows with the same cause', keywords: 'dedupe duplicate combine subrows sub-rows', run: openMergeDuplicates },
            ] satisfies Command[])
          : []),
        command('newLopa', newLopa, view),
        command('newNode', () => newNode(), view),
        command('find', openPanel(() => setFindOpen('find')), view),
        command('replace', openPanel(() => setFindOpen('replace')), view),
        command('undo', () => history('undo'), view),
        command('redo', () => history('redo'), view),
        activeSession
          ? command('endSession', endSession, view)
          : command('startSession', openPanel(startSession), view),
        command('parkingLot', openPanel(() => setQuickParkingOpen(true)), view),
        command('parkingDrawer', openPanel(() => setPsiDrawerOpen((o) => !o)), view),
        command('dailySummary', openPanel(() => setWrapUpOpen(true)), view),
        { ...command('room', toggleRoom, view), name: roomOpen ? 'Close Room view' : 'Open Room view' },
        command('freeze', () => room.toggleFreeze(), view),
        command('ai', openPanel(() => setAiOpen((o) => !o)), view),
        command('density', switchDensity, view),
        ...TABS.map((tab) => setupCommand(tab, () => openSetup(tab.id))),
        command('exportStudy', saveCopy, view),
        command('exportEncrypted', startEncryptCopy, view),
        command('openStudy', openStudy, view),
        command('newStudy', newStudy, view),
        command('importPha', importPha, view),
        command('startScreen', closeStudy, view),
      ]
    : [];

  useEffect(() => {
    const GLOBAL_KEYS: Record<string, string> = {
      'ctrl+shift+a': 'Open AI Assistant', 'ctrl+f': 'Find in study', 'ctrl+h': 'Find and replace',
      'ctrl+shift+n': 'Quick parking lot', 'ctrl+shift+q': 'Toggle Parking lot drawer',
      'ctrl+shift+s': 'Export study file', 'ctrl+l': 'Go to LOPA',
    };
    const HAZOP_KEYS: Record<string, string> = {
      'ctrl+enter': 'Add cause below',
      'ctrl+shift+enter': 'Add consequence',
      'ctrl+d': 'Duplicate cause',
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
      if (HAZOP_KEYS[chord]) run_(HAZOP_KEYS[chord]!);
      else if (event.altKey && (key === 'pagedown' || key === 'pageup')) {
        event.preventDefault();
        const next = deviations[deviations.indexOf(deviation!) + (key === 'pagedown' ? 1 : -1)];
        if (next) goDeviation(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const unlockDialog = unlock && (
    <UnlockDialog
      unlock={unlock} onPass={(pass) => setUnlock((u) => (u ? { ...u, pass } : null))}
      onSubmit={() => void submitUnlock()} onCancel={cancelUnlock}
    />
  );
  const newStudyDialog = choosing && <NewStudy onCreate={createStudy} onClose={() => setChoosing(false)} />;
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
  const measure = measureOf(setup);
  const howFar = measure.by === 'hidden' ? '' : `${progressSentence(progressOf(index, deviations, measure), measure)}, `;
  const causeTotal = nodeCounts.reduce((sum, x) => sum + x.causes, 0);
  const consequenceTotal = nodeCounts.reduce((sum, x) => sum + x.consequences, 0);
  const progress =
    view === 'hazop' && node
      ? `${node.text || 'Unnamed node'}: ${howFar}${causeCountLabel(causeTotal, consequenceTotal)}`
      : '';
  const met = sheets.filter((s) => s.verdict.state === 'met').length;
  const lopaTally = sheets.length ? `LOPA: target met on ${met} of ${sheets.length}` : '';
  const qualityBadge = audit
    ? {
        label: qualitySummaryText(audit),
        tone: qualityTone(audit),
        onOpen: () => goView('quality'),
      }
    : undefined;
  // The registers screen is called Recommendations, which has its own button in the bar.
  const toolOpen = view !== 'registers' && TOOL_PLACES.some((t) => t.view === view);

  const selectNodeWithFirstDev = (id: string) => {
    setNodeId(id);
    const firstDev = index.childrenOf(id)[0];
    if (firstDev) setDeviationId(firstDev.id);
    setLookAt((n) => n + 1);
  };

  // The worksheet is the same on its own and beside a P&ID.
  const sheetProps = {
    entries: study.entries, index, setup, matrix, restored, edits, tagCatalog,
    copiedConsequence, onCopyConsequence: setCopiedConsequence,
    copiedSlice, onCopySlice: setCopiedSlice,
    copiedCell, onCopyCell: setCopiedCell,
    copiedCause, onCopyCause: setCopiedCause,
    revealRef: revealCell,
    parkingLot: sessionsData.parkingLot,
    onParkCell: (target: ParkCellTarget) => { setParkCellTarget(target); setQuickParkingOpen(true); },
    onOpenParkingLot: () => setPsiDrawerOpen(true),
    onOpenBowtieFromScenario: handleOpenBowtieFromScenario,
    onSetDeviationStatus: handleSetDeviationStatus,
    onOpenMergeDuplicates: openMergeDuplicates,
    scope: sheetScope, onScope: setSheetScope, lookAt,
  };

  return (
    <WritingContext value={lopaSetupOf(study.entries)}>
    <div className="app">
      <header className="bar">
        <strong>Hazwright</strong>
        <span title={`${study.title}\n${study.path}`}>{study.title}</span>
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
          {BAR_PLACES.map((place) => (!place.module || modules[place.module]) && (
            <Button key={place.view} kind="subtle" aria-current={view === place.view || undefined} onClick={() => goPlace(place)}>{place.name}</Button>
          ))}
          <Button kind="subtle" aria-current={view === 'setup' || undefined} onClick={() => openSetup(view === 'lopa' ? 'lopa' : undefined)}>Study setup</Button>
        </span>
        <span className={toolOpen ? 'tools-menu is-active' : 'tools-menu'}>
          <Menu label="Tools" items={TOOL_PLACES.map((place) => ({ name: place.name, run: () => goPlace(place) }))} />
        </span>
        <Button kind="subtle" aria-pressed={aiOpen} title="AI Assistant (Ctrl+Shift+A)" onClick={() => setAiOpen((o) => !o)}>AI</Button>
        <Button title="Commands (Ctrl+K)" onMouseDown={(e) => e.preventDefault()} onClick={() => setCommandsOpen(true)}>Commands</Button>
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
        onAddToTeam={(who) => change((latest) => addToTeamAction(latest, who))}
        onOpenPrep={() => goView('prep')}
      />
      {/* Over the drawing, not above it: a message that comes or goes must not move the page being marked up. */}
      <div className={view === 'pid' ? 'messages is-over' : 'messages'}>
        {damagedErrorBanner ?? (error && <Message kind="error" text={error} onClose={clearError} />)}
        {openNotice && <Message kind="info" text={openNotice} onClose={() => setOpenNotice('')} />}
        {recovered && <Message kind="info" text={recovered} onClose={() => setRecovered('')} />}
        {unsaved.map((entry, i) => (
          <div className="unsaved" role="alert" key={i}>
            <p><strong>Not saved:</strong> “{entry.words}”<small>{entry.reason}</small></p>
            <Button kind="primary" onClick={() => send(entry.action)}>Try again</Button>
            <Button kind="subtle" onClick={() => setUnsaved((list) => list.filter((u) => u !== entry))}>Discard</Button>
          </div>
        ))}
      </div>
      {view === 'setup' ? (
        <Setup first={setupTab} entries={study.entries} send={send} change={change} files={files} />
      ) : view === 'prep' ? (
        <PrepScreen entries={study.entries} send={send} change={change} onOpenPidStudio={() => goView('pid')} />
      ) : view === 'report' ? (
        <ReportScreen entries={study.entries} title={study.title} send={send} change={change} startAt={reportAt} onOpenQuality={() => goView('quality')}
          qualityNote={audit && audit.counts.error + audit.counts.warning > 0 ? qualitySummaryText(audit).replace(/^Quality:\s*/i, '') : undefined} />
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
          hazopOn={modules.hazop}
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
                onProgressRule={(rule) => send({ do: 'hazop', edit: { change: 'progress', rule } })}
              />
              {deviation ? (
                <Sheet {...sheetProps} node={node} deviation={deviation} />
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
              baseCounts={{ hazop: index.nodes.length, lopa: sheets.length, pid: pidData.documents.length, quality: audit && !nothingToCheck(audit) ? audit.counts.total : 0 }}
              currentStudyPath={study.path} onChange={change}
              onOpenModule={(mod) => {
                const place = BAR_PLACES.find((p) => p.module === mod);
                if (place) goPlace(place);
                else goView(mod === 'bowties' ? 'bowtie' : mod === 'governance' ? 'signoff' : mod);
              }}
              onOpenStudy={openFile} onCreateStudy={newStudy} onPickLinkedFile={handlePickLinkedFile}
            />
          ) : view === 'pid' ? (
            <LazyPidStudioScreen
              data={pidData} onEdit={handlePidEdit} entries={study.entries} index={index}
              pdfBytes={pidPdfBytes} onPdfLoaded={handlePdfLoaded} initialViewport={pidInitialViewport}
              activeNodeId={node?.id} onSelectNode={selectNodeWithFirstDev}
              onOpenFullWorksheet={handleOpenFullWorksheetFromPid} onCreatePhaFromPin={handleCreatePhaFromPin}
              onSelectPin={(pin) => { setNodeId(pin.nodeId); setDeviationId(pin.deviationId); setLookAt((n) => n + 1); }}
              renderWorksheetSlot={() => {
                // Choosing a pin or a node on the drawing chooses it here too.
                if (!node || !deviation) {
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
                    <Sheet
                      {...sheetProps} node={node} deviation={deviation}
                      onPick={(n, d) => { if (d) { setDeviationId(d); setLookAt((x) => x + 1); } else selectNodeWithFirstDev(n); }}
                    />
                  </div>
                );
              }}
            />
          ) : view === 'checklists' ? (
            <LazyChecklistsScreen
              entries={study.entries} onUpdate={(build) => updateSection('checklists', build)}
              onPromote={({ id, title }, q, mark) => openPromote({
                about: ['Checklist question', q.prompt || '(Untitled question)'], text: q.recommendationText?.trim() ?? '', itemId: q.promotedItemId,
                where: { ...ON_STUDY, nodeId: index.nodes.some((n) => n.id === q.linkedNodeId) ? q.linkedNodeId! : '' },
                values: { [REC_KEY.source]: `Checklist: ${title}`, [REC_KEY.sourceId]: id },
                mark: (cur, itemId, text, where) => ({ do: 'setSection', section: 'checklists', json: mark(cur, itemId, text, where?.nodeId) }),
              })}
              checklistId={openSource?.checklistId} onJumpToNode={goNode}
            />
          ) : view === 'bowtie' ? (
            <LazyBowtieScreen activeId={activeBowtieId} entries={study.entries} index={index} onSave={(json) => saveSection('bowties', json)} onExportSvg={handleExportBowtieSvg} />
          ) : view === 'methodologies' ? (
            <LazyMethodologyScreen
              entries={study.entries} open={openSource} onUpdate={(build) => updateSection('methodologies', build)} restored={restored}
              onDraft={(cell, text) => {
                if (text === null) { draftCopy.cancel(); return run(() => api.saveDraft(null)); }
                draftCopy.push({ deviation: METHODOLOGIES_ID, cell, text });
              }}
            />
          ) : view === 'registers' ? (
            <LazyRegistersScreen
              key={`${registers.tab} ${registers.asked}`}
              entries={study.entries}
              initialTab={registers.tab}
              index={index}
              pidState={pidData}
              studyTitle={study.title}
              onJump={handleJump}
              onEditItem={(link, text, everywhere) => send({ do: 'editItem', link, text, everywhere })}
              onUpdateTracking={(itemId, key, value) => change((cur) => trackingAction(cur, itemId, { [key]: value }))}
              onDelete={(id) => send({ do: 'delete', id }, () => { setNote('Recommendation deleted.'); setNoteUndo(true); })}
              focusItem={registerFocus} onFocused={() => setRegisterFocus(null)}
              onSend={(action) => send(action)}
              onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
            />
          ) : view === 'revalidation' ? (
            <LazyRevalidationScreen entries={study.entries} encrypted={study.encrypted} studyTitle={study.title} onOpenAppendices={() => { goView('report'); setReportAt('appendices'); }} onSend={(action) => send(action)} onChange={change} onLoadBaseline={handleLoadBaseline} onJumpToNode={goNode} />
          ) : view === 'signoff' ? (
            <LazySignOffScreen
              entries={study.entries} index={index} hasHazop={modules.hazop}
              qualityCount={audit ? audit.counts.error + audit.counts.warning : null}
              onChange={(build, said) => change(build, said ? () => { setNote(said); setNoteUndo(true); } : undefined)}
              onOpen={(place) => (place === 'registers' ? goPlace(BAR_PLACES.find((p) => p.view === place)!) : goView(place))}
            />
          ) : view === 'cmms' ? (
            <LazyCmmsScreen entries={study.entries} studyTitle={study.title} transport={(req) => api.aiRequest(req)} onMarkSynced={(id, values) => change((cur) => trackingAction(cur, id, values))} onJump={handleJump} />
          ) : (
            <LazyQualityScreen
              entries={study.entries}
              index={index}
              audit={audit ?? undefined}
              allowFormulas={formulasApproved}
              onApproveFormulas={() => approveFormulas()}
              onChangeConfig={(cfg) => {
                approveFormulas(cfg);
                send(setQualityConfigAction(cfg));
              }}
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
      {note.text && (
        <FloatingNote
          key={note.n} text={note.text} rest={view === 'pid' ? 96 : 38} onClose={() => setNote('')}
          onUndo={note.undoes === study.entries && study.undo ? () => { setNote(''); history('undo'); } : undefined}
        />
      )}
      {commandsOpen && <Commands commands={commands} onClose={() => setCommandsOpen(false)} />}
      <Suspense fallback={null}>
        {bowtieFrom && (
          <LazyNewBowtieDialog
            entries={study.entries} from={bowtieFrom} onCreate={createLinkedBowtie}
            onClose={() => { setBowtieFrom(null); requestAnimationFrame(() => beforeBowtie.current?.focus()); }}
          />
        )}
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
              const at = item.scenarioId ? locate(entriesRef.current, item.scenarioId) : null;
              const nodeId = at?.node.id ?? index.nodes.find((n) => n.id === item.nodeId)?.id ?? '';
              openPromote({
                about: ['Parked note', item.title], text: item.detail.trim() ? `${item.title}: ${item.detail.trim()}` : item.title, itemId: item.promotedItemId,
                where: {
                  ...ON_STUDY, nodeId, causeId: at?.scenario.id ?? '',
                  deviationId: at?.deviation.id ?? (index.childrenOf(nodeId).some((d) => d.id === item.deviationId) ? item.deviationId! : ''),
                },
                values: { [REC_KEY.source]: 'Parking lot' },
                mark: (cur, itemId) => ({ do: 'setSection', section: 'sessions', json: serializeSessionLog(promoteParkingLotItem(sessionsOf(cur), item.id, itemId)) }),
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
        sessionActive={Boolean(activeSession)}
        parkingCount={parkingCount}
        psiCount={psiCount}
        onStartSession={startSession}
        onEndSession={endSession}
        onOpenWrapUp={() => setWrapUpOpen(true)}
        onOpenPsi={() => setPsiDrawerOpen((o) => !o)}
      />
      {newStudyDialog}
      {unlockDialog}
      {encrypting && <EncryptCopyDialog onSubmit={confirmEncryptCopy} onCancel={() => setEncrypting(false)} />}
      {promote && (
        <PromoteDialog
          promote={promote} entries={study.entries} index={index}
          onChange={setPromote} onConfirm={confirmPromote} onCancel={() => setPromote(null)}
        />
      )}
      {deleteConfirm && <DeleteDialog plan={deleteConfirm} onConfirm={confirmDelete} onCancel={() => setDeleteConfirm(null)} />}
      {mergeDialog && (
        <MergeDuplicatesDialog
          scope={mergeDialog} entries={study.entries} index={index} deviation={deviation}
          onScope={setMergeDialog} onClose={() => setMergeDialog(null)}
          onMerge={(action, done) => send(action, () => { setNote(done); setNoteUndo(true); })}
        />
      )}
      {dragging && <DropHint />}
    </div>
    </WritingContext>
  );
}
