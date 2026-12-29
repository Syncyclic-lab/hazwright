// Holds the screen's copy of the study, sends each action to Rust,
// and applies the small patch that comes back.
import { Menu } from './Menu';
import { recorded, NOTHING } from './lookback';
import { useDensity } from './density';
import { StatusBar } from './StatusBar';
import { Button, Dialog, Message } from './ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, room, type Action } from './api';
import { Commands, type Command } from './Commands';
import { CmmsScreen } from './CmmsScreen';
import { Lopa } from './LopaScreen';
import { formatNumber, KEY as LOPA_KEY, summarize } from './lopa';
import { lopaPills } from './row';
import { setupOf } from './hazop';
import {
  applyPatch,
  buildIndex,
  DEFAULT_DEVIATIONS,
  toEntries,
  type Draft,
  type Entries,
  type Entry,
  type Opened,
  type Patch,
  type RoomData,
} from './model';
import { matrixOf } from './risk';
import { discussing } from './projector';
import { latestEvery, replaces, typedText } from './saving';
import { ReportScreen } from './ReportScreen';
import { Setup, TABS } from './Setup';
import { Sheet, type Edits } from './Sheet';
import { StudyTree } from './StudyTree';
import { Welcome } from './Welcome';
import { NewStudy, type NewStudyChoice } from './NewStudy';
import { Import } from './ImportScreen';
import { withNumbers } from './standard';
import { DropHint, useFileDrop } from './drop';
import { addTemplate, remember, sortDropped, tally } from './recent';
import { FindReplace } from './FindReplace';
import { GovernanceScreen, QuickParkingLot } from './GovernanceScreen';
import { governanceOf, type ParkingItem } from './governance';
import type { CausePastePlan } from './paste';
import {
  auditStudy,
  DEVIATION_STATUS_KEY,
  isDeviationResolved,
  qualitySummaryText,
  type DeviationStatus,
  type JumpTarget,
} from './quality';
import { QualityScreen } from './QualityScreen';
import { RegistersScreen } from './RegistersScreen';
import { newId } from './columns';
import { AiAssistant } from './AiAssistant';
import type { AiSuggestion, AiTaskId } from './ai';
import { BowtieScreen } from './BowtieScreen';
import {
  applyBowtieEdit,
  bowtieFromLopa,
  bowtieFromScenario,
  bowtiesOf,
  createBlankDiagram,
  inferBarrierType,
  type BowtieDiagram,
} from './bowtie';
import { ChecklistsScreen } from './ChecklistsScreen';
import {
  applyChecklistEdit,
  checklistsOf,
  createChecklistFromTemplate,
  migrateFromGovernance,
  newChecklistQuestion,
  type ChecklistEdit,
  type ChecklistQuestion,
} from './checklists';
import { MethodologyScreen } from './MethodologyScreen';
import { applyMethodologyEdit, methodologiesOf, type MethodologyEdit, type StudyMode } from './methodologies';
import {
  PidStudioScreen,
  ReturnToPidBanner,
  type CreatePhaFromPinRequest,
  type CreatePhaFromPinResult,
} from './PidStudioScreen';
import {
  applyPidEdit,
  nextPinLabel,
  pidStudioOf,
  sanitizePidStudioForSave,
  type PidEdit,
  type PidPhaPin,
  type PidViewport,
} from './pid-studio';
import { ProjectsScreen } from './ProjectsScreen';
import {
  defaultModulesForMode,
  projectOf,
  serializeProjectConfig,
  type LinkedFileKind,
  type ModuleKey,
  type ProjectConfig,
} from './projects';
import { RevalidationScreen } from './RevalidationScreen';
import { serializeAttachmentsData, serializeRevalidationData, type StudyRecord } from './revalidation';
import { SceScreen } from './SceScreen';
import { buildTagCatalog } from './tags';
import { SessionStampBar } from './SessionStampBar';
import { DailyWrapUp } from './DailyWrapUp';
import { PsiDrawer } from './PsiDrawer';
import {
  getActiveSession,
  serializeSessionLog,
  sessionsOf,
  stampNodeInActiveSession,
  type SessionLogData,
} from './session-log';
import './revalidation.scss';
import './session-log.scss';
import './tags.scss';
import './action-sync.scss';

/** The keys a scribe needs most. Ctrl+K lists everything else. */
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

type Study = {
  path: string;
  title: string;
  entries: Entries;
  undo: string | null;
  redo: string | null;
  encrypted: boolean;
};
/** Words that could not be saved, kept until they are, or until the person discards them. */
type Unsaved = { action: Action; words: string; reason: string };

/** Which screen is showing. */
type View =
  | 'projects'
  | 'hazop'
  | 'lopa'
  | 'pid'
  | 'checklists'
  | 'bowtie'
  | 'methodologies'
  | 'registers'
  | 'sce'
  | 'revalidation'
  | 'cmms'
  | 'quality'
  | 'governance'
  | 'report'
  | 'setup';

function isPassphraseError(reason: unknown): boolean {
  const msg = String(reason);
  return (
    msg.includes('This study is encrypted') ||
    msg.includes('That passphrase did not unlock') ||
    msg.includes('PassphraseRequired')
  );
}

function enclosingNodeId(entries: Entries, id: string | null | undefined): string | null {
  let cursor = id ? entries.get(id) : undefined;
  let guard = 0;
  while (cursor && guard < 12) {
    if (cursor.kind === 'node') return cursor.id;
    cursor = cursor.parent ? entries.get(cursor.parent) : undefined;
    guard += 1;
  }
  return null;
}

function resolveNodeIdForAction(entries: Entries, action: Action, patch: Patch): string | null {
  switch (action.do) {
    case 'addNode':
      return patch.changes.find((c) => !c.before && c.after?.kind === 'node')?.after?.id ?? null;
    case 'addDeviation':
      return action.node;
    case 'addScenario':
      return enclosingNodeId(entries, action.deviation);
    case 'addItem':
      return enclosingNodeId(entries, action.scenario);
    case 'editItem':
      return enclosingNodeId(entries, action.link);
    case 'setText':
    case 'setValues':
    case 'copyScenario':
    case 'move':
    case 'delete':
      return enclosingNodeId(entries, action.id);
    case 'batch': {
      for (const sub of action.actions) {
        const found = resolveNodeIdForAction(entries, sub, patch);
        if (found) return found;
      }
      return null;
    }
    default:
      return null;
  }
}

function primaryViewForMode(mode: StudyMode): View {
  switch (mode) {
    case 'lopa-only':
      return 'lopa';
    case 'pid-pha':
      return 'pid';
    case 'checklists-only':
      return 'checklists';
    case 'bowtie-only':
      return 'bowtie';
    case 'whatif-checklist':
    case 'dha':
    case 'risk-assessment':
      return 'methodologies';
    case 'hazop-only':
    case 'hazop-lopa':
    default:
      return 'hazop';
  }
}

function viewForModule(module: ModuleKey): View {
  return module === 'bowties' ? 'bowtie' : module;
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
  const [wrapUpOpen, setWrapUpOpen] = useState(false);
  const [psiDrawerOpen, setPsiDrawerOpen] = useState(false);
  const [activeBowtieId, setActiveBowtieId] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [pidPdfBytes, setPidPdfBytes] = useState<Map<string, Uint8Array>>(() => new Map());
  const [returnToPid, setReturnToPid] = useState<PidViewport | null>(null);
  const [pidInitialViewport, setPidInitialViewport] = useState<PidViewport | null>(null);
  /** True while the New study dialog asks what the study starts from. */
  const [choosing, setChoosing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [unlockPrompt, setUnlockPrompt] = useState<{ path: string; error: string } | null>(null);
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [baselineUnlock, setBaselineUnlock] = useState<{
    path: string;
    error: string;
    resolve: (val: { label: string; records: StudyRecord[] } | null) => void;
  } | null>(null);
  const [baselinePassphrase, setBaselinePassphrase] = useState('');
  const [baselineUnlockBusy, setBaselineUnlockBusy] = useState(false);
  const [encryptCopyOpen, setEncryptCopyOpen] = useState(false);
  const [encryptCopyPass, setEncryptCopyPass] = useState('');
  const [encryptCopyConfirm, setEncryptCopyConfirm] = useState('');
  /** The Study setup tab to start on, when a command names one. */
  const [setupTab, setSetupTab] = useState<string>();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const [density, switchDensity] = useDensity();
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomFrozen, setRoomFrozen] = useState(false);

  const index = useMemo(() => buildIndex(study?.entries ?? new Map()), [study?.entries]);
  const sheets = useMemo(() => (study ? summarize(study.entries, index) : []), [study?.entries, index]);
  const audit = useMemo(() => (study ? auditStudy(study.entries, index) : null), [study?.entries, index]);
  const projectConfig = useMemo(() => (study ? projectOf(study.entries) : null), [study?.entries]);
  const modules = projectConfig?.enabledModules ?? defaultModulesForMode('hazop-lopa');
  const pidData = useMemo(() => pidStudioOf(study?.entries ?? new Map()), [study?.entries]);
  const sessionsData = useMemo(() => sessionsOf(study?.entries ?? new Map()), [study?.entries]);
  const tagCatalog = useMemo(() => (study ? buildTagCatalog(study.entries, pidData) : []), [study?.entries, pidData]);
  const checklistsData = useMemo(() => {
    if (!study) return { checklists: [] };
    const stored = checklistsOf(study.entries);
    if (stored.checklists.length > 0) return stored;
    const gov = governanceOf(study.entries);
    return gov.checklists.length > 0 ? migrateFromGovernance(gov.checklists) : stored;
  }, [study?.entries]);
  const bowtiesData = useMemo(() => bowtiesOf(study?.entries ?? new Map()), [study?.entries]);
  const methodologiesData = useMemo(() => methodologiesOf(study?.entries ?? new Map()), [study?.entries]);
  const node = index.nodes.find((n) => n.id === nodeId) ?? index.nodes[0];
  const deviations = node ? index.childrenOf(node.id) : [];
  const deviation = deviations.find((d) => d.id === deviationId) ?? deviations[0];

  // Actions run one at a time and in the order they were made.
  const queue = useRef(Promise.resolve());
  const focusNext = useRef<string | null>(null);
  const typing = useRef<{ scenario: string | null; text: string }>({ scenario: null, text: '' });
  /** Set when something needs an answer before the study may be closed. */
  const stayOpen = useRef(false);
  const roomData = useRef<RoomData | null>(null);
  const soFarRef = useRef(NOTHING);
  const entriesRef = useRef<Entries>(new Map());
  entriesRef.current = study?.entries ?? new Map();

  const run = useCallback((work: () => Promise<void>) => {
    queue.current = queue.current.then(work).catch((reason) => setError(String(reason)));
  }, []);

  // The safety copy of what is being typed: at most a quarter of a second behind.
  const draftCopy = useMemo(
    () => latestEvery(250, (draft: Draft) => run(() => api.saveDraft(JSON.stringify(draft)))),
    [run],
  );

  const receive = useCallback((patch: Patch) => {
    setError('');
    setStudy((s) => {
      if (!s) return s;
      const nextEntries = applyPatch(s.entries, patch);
      entriesRef.current = nextEntries;
      return { ...s, entries: nextEntries, undo: patch.undo, redo: patch.redo };
    });
  }, []);

  const send = useCallback(
    (action: Action, after?: (patch: Patch) => void) => {
      setRestored(null);
      draftCopy.cancel(); // the action itself stores these words
      run(async () => {
        const stillUnsaved = (list: Unsaved[]) => list.filter((u) => !replaces(action, u.action));
        const beforeEntries = entriesRef.current;
        let patch: Patch;
        try {
          patch = await api.apply(action);
        } catch (reason) {
          const words = typedText(action);
          if (words === null) throw reason;
          stayOpen.current = true;
          setUnsaved((list) => [...stillUnsaved(list), { action, words, reason: String(reason) }]);
          return;
        }
        setUnsaved(stillUnsaved);
        const afterEntries = applyPatch(beforeEntries, patch);
        entriesRef.current = afterEntries;
        receive(patch);
        after?.(patch);

        // Automatically stamp the active node when a node or child record is edited during an active workshop session.
        const currentSessions = sessionsOf(afterEntries);
        const activeSession = getActiveSession(currentSessions);
        if (activeSession) {
          const stampedNodeId =
            resolveNodeIdForAction(afterEntries, action, patch) ??
            resolveNodeIdForAction(beforeEntries, action, patch);
          if (stampedNodeId && !activeSession.touchedNodeIds.includes(stampedNodeId)) {
            const stamped = stampNodeInActiveSession(currentSessions, stampedNodeId);
            const stampPatch = await api.apply({
              do: 'setSection',
              section: 'sessions',
              json: serializeSessionLog(stamped),
            });
            receive(stampPatch);
          }
        }
      });
    },
    [draftCopy, receive, run],
  );

  const show = useCallback((opened: Opened) => {
    const entries = toEntries(opened.records);
    entriesRef.current = entries;
    let draft: Draft | null = null;
    try {
      draft = opened.draft ? (JSON.parse(opened.draft) as Draft) : null;
    } catch {
      draft = null; // a damaged safety copy must never stop the study from opening
    }
    const where = draft ? entries.get(draft.deviation) : undefined;
    const savedMode = projectOf(entries).studyMode;
    setError(''); // an earlier attempt to open something may have failed
    setStudy({
      path: opened.path,
      title: opened.title,
      entries,
      undo: opened.undo,
      redo: opened.redo,
      encrypted: Boolean(opened.encrypted),
    });
    setNodeId(where?.parent ?? '');
    setDeviationId(where?.id ?? '');
    setRestored(where ? draft : null);
    setView(where?.kind === 'lopa' ? 'lopa' : where ? 'hazop' : primaryViewForMode(savedMode));
    setSheetId(where?.kind === 'lopa' ? where.id : '');
    setFindOpen(null);
    setQuickParkingOpen(false);
    setWrapUpOpen(false);
    setPsiDrawerOpen(false);
    setActiveBowtieId('');
    setAiOpen(false);
    setPidPdfBytes(new Map());
    setReturnToPid(null);
    setPidInitialViewport(null);
    const recovered =
      where && draft?.text ? `Recovered what you were typing: “${draft.text}”. Press Enter to keep it.` : '';
    setNote([opened.notice, recovered].filter(Boolean).join(' '));
    // Start where the scribe left off, or ready to type the first cause.
    const first = [...entries.values()].filter((e) => e.kind === 'node').sort((a, b) => a.position - b.position)[0];
    const firstDeviation = [...entries.values()]
      .filter((e) => e.parent === first?.id)
      .sort((a, b) => a.position - b.position)[0];
    focusNext.current = where && draft ? draft.cell : firstDeviation ? `add:cause:${firstDeviation.id}` : null;
  }, []);

  useEffect(() => {
    run(async () => {
      try {
        const opened = await api.start();
        if (opened) show(opened);
      } catch (reason) {
        const msg = String(reason);
        const match = msg.match(/PassphraseRequired:(.+)$/);
        if (match && match[1]) {
          setUnlockPassphrase('');
          setUnlockPrompt({ path: match[1].trim(), error: '' });
          return;
        }
        throw reason;
      }
    });
  }, [run, show]);

  // Put the cursor where the last action asked for it, once that cell is on screen.
  useEffect(() => {
    if (!focusNext.current) return;
    const cell = document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(focusNext.current)}"]`);
    if (cell) {
      cell.focus();
      focusNext.current = null;
    }
  });

  // Keeps this study at the top of the start screen's list, with its latest counts.
  useEffect(() => {
    if (study) remember(study.path, tally(study.entries, index));
  }, [study?.path, index]);

  // ---- the projector window ----
  const publishRoom = useCallback(() => {
    if (roomData.current) room.show({ ...roomData.current, typing: typing.current.text });
  }, []);

  useEffect(() => {
    if (!study || !node || !deviation) return;
    roomData.current = discussing(study.entries, index, study.title, node, deviation, typing.current.scenario);
    publishRoom();
  }, [study, index, node, deviation, publishRoom]);

  const soFar = useMemo(() => (study ? recorded(study.entries, index) : NOTHING), [study?.entries, index]);
  soFarRef.current = soFar;
  useEffect(() => void room.showHistory(soFar), [soFar]);

  useEffect(() => {
    const listening = room.onReady(() => {
      setRoomOpen(true);
      room.showHistory(soFarRef.current);
      publishRoom();
    });
    return () => void listening.then((stop) => stop());
  }, [publishRoom]);

  useEffect(() => {
    const listening = Promise.all([
      room.onFrozen(setRoomFrozen),
      room.onClosed(() => {
        setRoomOpen(false);
        setRoomFrozen(false);
      }),
    ]);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  // ---- actions ----
  /** Saves the cell being typed in, so that shortcuts act on what is visible. */
  const flush = () => {
    const active = document.activeElement as HTMLElement | null;
    const cell = active?.dataset.cell ?? null;
    const scenario = active?.closest<HTMLElement>('[data-scenario]')?.dataset.scenario ?? null;
    active?.blur();
    return { cell, scenario };
  };

  const goDeviation = (id: string, inNode?: string) => {
    flush();
    setView('hazop');
    if (inNode) setNodeId(inNode);
    setDeviationId(id);
    setRestored(null);
    typing.current = { scenario: null, text: '' };
    focusNext.current = `add:cause:${id}`;
  };

  const goNode = (id: string) => goDeviation(index.childrenOf(id)[0]?.id ?? '', id);

  const created = (patch: Patch, kind: Entry['kind']) =>
    patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;

  const goView = (next: View) => {
    flush();
    setRestored(null);
    setView(next);
  };

  const newLopa = () => {
    goView('lopa');
    send({ do: 'addLopa', from: null }, (patch) => {
      const added = created(patch, 'lopa');
      if (!added) return;
      setSheetId(added.id);
      focusNext.current = `${added.id}:text`;
    });
  };

  /** The cause's LOPA sheet. A new one starts from the cause, so nothing is typed twice. */
  const lopaFrom = (cause: string) => {
    const existing = lopaPills(sheets).get(cause)?.sheet;
    goView('lopa');
    if (existing) return setSheetId(existing);
    send({ do: 'addLopa', from: cause }, (patch) => {
      const added = created(patch, 'lopa');
      if (added) setSheetId(added.id);
    });
  };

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
    typing.current = { scenario: target.scenarioId ?? null, text: '' };
    focusNext.current =
      target.cell ??
      (target.scenarioId
        ? `${target.scenarioId}:text`
        : target.deviationId
          ? `add:cause:${target.deviationId}`
          : target.nodeId
            ? `${target.nodeId}:text`
            : null);
  };

  const setDeviationStatus = (id: string, status: DeviationStatus) => {
    send({ do: 'setValues', id, values: { [DEVIATION_STATUS_KEY]: status } });
  };

  const promoteToRecommendation = (item: ParkingItem, targetNodeId?: string) => {
    const targetNode =
      index.nodes.find((n) => n.id === (targetNodeId || item.nodeId)) ?? node ?? index.nodes[0];
    if (!targetNode) {
      setNote('Add a node and deviation before promoting a parking lot item.');
      return;
    }
    const targetDevs = index.childrenOf(targetNode.id);
    const dev = targetDevs.find((d) => d.id === item.deviationId) ?? targetDevs[0];
    if (!dev) {
      setNote(`Node “${targetNode.text || 'Unnamed node'}” has no deviations yet.`);
      return;
    }
    const existingCause = targetDevs.flatMap((d) => index.childrenOf(d.id))[0];
    const mark = (promotedItemId: string) =>
      send({ do: 'governance', edit: { change: 'markPromoted', id: item.id, promotedItemId } });
    if (existingCause) {
      send({ do: 'addItem', scenario: existingCause.id, kind: 'recommendation', text: item.text }, (patch) => {
        const added = created(patch, 'recommendation');
        mark(added?.id ?? '');
        setNote(`Promoted to recommendation on “${targetNode.text || 'Unnamed node'}”.`);
      });
      return;
    }
    run(async () => {
      const sPatch = await api.apply({ do: 'addScenario', deviation: dev.id, after: null, cause: 'Parking lot follow-up' });
      receive(sPatch);
      const scenario = created(sPatch, 'scenario');
      if (!scenario) return;
      const iPatch = await api.apply({ do: 'addItem', scenario: scenario.id, kind: 'recommendation', text: item.text });
      receive(iPatch);
      const added = created(iPatch, 'recommendation');
      const gPatch = await api.apply({
        do: 'governance',
        edit: { change: 'markPromoted', id: item.id, promotedItemId: added?.id ?? '' },
      });
      receive(gPatch);
      setNote(`Promoted to recommendation on “${targetNode.text || 'Unnamed node'}”.`);
    });
  };

  const setup = setupOf(study?.entries ?? new Map());

  /** Adds a node with the deviations of its type. The header button uses the first type. */
  const newNode = (typeId?: string) => {
    flush();
    setView('hazop');
    const name = `Node ${index.nodes.length + 1}`;
    const type = setup.nodeTypes.find((t) => t.id === typeId) ?? setup.nodeTypes[0];
    const deviations = type?.deviations ?? DEFAULT_DEVIATIONS;
    send({ do: 'addNode', name, intent: '', deviations }, (patch) => {
      const added = created(patch, 'node');
      if (!added) return;
      setNodeId(added.id);
      setDeviationId('');
      focusNext.current = `${added.id}:text`;
    });
  };

  const newCause = (in_: string, after: string | null, cause: string, then?: (scenario: string) => string) => {
    send({ do: 'addScenario', deviation: in_, after, cause }, (patch) => {
      const added = created(patch, 'scenario');
      // A typed cause goes on to the next box. A blank row starts at the cause.
      if (added) focusNext.current = then ? then(added.id) : `${added.id}:${cause ? 'detail' : 'text'}`;
    });
  };

  const newDeviation = (nodeId: string, name: string) => {
    flush();
    setView('hazop');
    send({ do: 'addDeviation', node: nodeId, name }, (patch) => {
      const added = created(patch, 'deviation');
      if (!added) return;
      setDeviationId(added.id);
      focusNext.current = `add:cause:${added.id}`;
    });
  };

  const history = (way: 'undo' | 'redo') => {
    const { cell } = flush();
    run(async () => {
      receive(await (way === 'undo' ? api.undo() : api.redo()));
      focusNext.current = cell;
    });
  };

  const onCause = (action: (scenario: string) => Action) => {
    const { cell, scenario } = flush();
    if (scenario) send(action(scenario), () => (focusNext.current = cell));
  };

  const openPath = async (path: string) => {
    try {
      show(await api.open(path));
    } catch (reason) {
      if (isPassphraseError(reason)) {
        setUnlockPassphrase('');
        setUnlockPrompt({ path, error: '' });
        return;
      }
      throw reason;
    }
  };

  const submitUnlock = async () => {
    if (!unlockPrompt || !unlockPassphrase || unlockBusy) return;
    setUnlockBusy(true);
    try {
      const opened = await api.open(unlockPrompt.path, unlockPassphrase);
      setUnlockPrompt(null);
      setUnlockPassphrase('');
      show(opened);
    } catch (reason) {
      if (isPassphraseError(reason)) {
        setUnlockPrompt((prev) => (prev ? { ...prev, error: String(reason) } : null));
      } else {
        setUnlockPrompt(null);
        setError(String(reason));
      }
    } finally {
      setUnlockBusy(false);
    }
  };

  const openFile = (path: string) => {
    if (unsaved.length) return;
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return; // a save failed: keep the study and the words on screen
    run(async () => {
      if (stayOpen.current) return;
      await openPath(path);
    });
  };

  const openStudy = () => {
    if (unsaved.length) return;
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return;
    run(async () => {
      if (stayOpen.current) return;
      const path = await api.pickFile();
      if (path) await openPath(path);
    });
  };

  /** Back to the start screen. The study is already saved; words that are not keep it on screen. */
  const closeStudy = () => {
    if (unsaved.length) return; // the "Not saved" notice is on screen
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return;
    run(async () => {
      if (stayOpen.current) return;
      setNote('');
      setError('');
      setAiOpen(false);
      setPidPdfBytes(new Map());
      setReturnToPid(null);
      setPidInitialViewport(null);
      setStudy(null);
    });
  };

  const importPha = () => {
    if (unsaved.length) return; // the "Not saved" notice is on screen
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return;
    setImporting(true);
  };

  const imported = (opened: Opened) => {
    setImporting(false);
    show(opened);
    setView('hazop');
  };

  /** Every new study begins by choosing what it starts from. */
  const newStudy = () => {
    if (unsaved.length) return;
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return;
    setChoosing(true);
  };

  const createStudy = (from: NewStudyChoice) => {
    if (unsaved.length) return;
    setChoosing(false);
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return;
    run(async () => {
      if (stayOpen.current) return;
      // Read first, so that a template which has gone does not cost a file name.
      const setupText = 'file' in from ? await api.readSetup(from.file) : await api.standardSetup(from.hazop, from.lopa);
      const template = withNumbers(setupText, from.numbers);
      const path = await api.pickNewFile('New study.hazw');
      if (!path) return;
      const title = path
        .split(/[\\/]/)
        .pop()!
        .replace(/\.hazw$/i, '');
      const opened = await api.create(path, title, template, from.passphrase ?? null);
      show(opened);
      const mode: StudyMode = from.studyMode ?? 'hazop-lopa';
      const baseProject = projectOf(toEntries(opened.records));
      const nextProject: ProjectConfig = {
        ...baseProject,
        projectName: baseProject.projectName || title,
        studyMode: mode,
        enabledModules: defaultModulesForMode(mode),
      };
      if (mode !== 'hazop-lopa') {
        receive(await api.apply({ do: 'setSection', section: 'project', json: serializeProjectConfig(nextProject) }));
      }
      if (nextProject.enabledModules.hazop) {
        // The template's first node type decides which deviations the first node gets.
        const type = setupOf(toEntries(opened.records)).nodeTypes[0];
        const deviations = type?.deviations ?? DEFAULT_DEVIATIONS;
        receive(await api.apply({ do: 'addNode', name: 'Node 1', intent: '', deviations }));
      }
      setView(primaryViewForMode(mode));
    });
  };

  // ---- v2 module handlers ----
  const handlePidEdit = useCallback(
    (edit: PidEdit) => {
      if (!study) return;
      const current = pidStudioOf(study.entries);
      const next = sanitizePidStudioForSave(applyPidEdit(current, edit));
      send({ do: 'setSection', section: 'pid', json: JSON.stringify(next) });
    },
    [study, send],
  );

  const handlePdfLoaded = useCallback((docId: string, bytes: Uint8Array) => {
    setPidPdfBytes((prev) => {
      const next = new Map(prev);
      next.set(docId, bytes);
      return next;
    });
  }, []);

  const handleCreatePhaFromPin = (req: CreatePhaFromPinRequest): Promise<CreatePhaFromPinResult | null> => {
    if (!study) return Promise.resolve(null);
    return new Promise((resolve) => {
      run(async () => {
        try {
          const currentEntries = entriesRef.current;
          const currentIndex = buildIndex(currentEntries);
          const currentSetup = setupOf(currentEntries);
          const currentPid = pidStudioOf(currentEntries);

          let targetNodeId = req.nodeId && currentIndex.nodes.some((n) => n.id === req.nodeId) ? req.nodeId : '';
          let firstCreatedDevId = '';
          if (!targetNodeId) {
            if (req.newNodeName?.trim() || currentIndex.nodes.length === 0) {
              const name = req.newNodeName?.trim() || `Node ${currentIndex.nodes.length + 1}`;
              const deviationsList = currentSetup.nodeTypes[0]?.deviations ?? DEFAULT_DEVIATIONS;
              const nPatch = await api.apply({ do: 'addNode', name, intent: '', deviations: deviationsList });
              receive(nPatch);
              const addedNode = created(nPatch, 'node');
              const addedDev = created(nPatch, 'deviation');
              if (!addedNode) {
                resolve(null);
                return;
              }
              targetNodeId = addedNode.id;
              if (addedDev) firstCreatedDevId = addedDev.id;
            } else {
              targetNodeId = node?.id ?? currentIndex.nodes[0]!.id;
            }
          }

          let targetDevId =
            req.deviationId && currentEntries.get(req.deviationId)?.parent === targetNodeId ? req.deviationId : '';
          if (!targetDevId) {
            if (req.newDeviationName?.trim()) {
              const dPatch = await api.apply({
                do: 'addDeviation',
                node: targetNodeId,
                name: req.newDeviationName.trim(),
              });
              receive(dPatch);
              const addedDev = created(dPatch, 'deviation');
              if (!addedDev) {
                resolve(null);
                return;
              }
              targetDevId = addedDev.id;
            } else {
              const existingDevs = currentIndex.childrenOf(targetNodeId);
              targetDevId = existingDevs[0]?.id ?? firstCreatedDevId;
              if (!targetDevId) {
                const dPatch = await api.apply({ do: 'addDeviation', node: targetNodeId, name: 'General' });
                receive(dPatch);
                const addedDev = created(dPatch, 'deviation');
                if (!addedDev) {
                  resolve(null);
                  return;
                }
                targetDevId = addedDev.id;
              }
            }
          }

          const causeText = req.pinMode === 'cause' ? req.text : '';
          const sPatch = await api.apply({ do: 'addScenario', deviation: targetDevId, after: null, cause: causeText });
          receive(sPatch);
          const addedScenario = created(sPatch, 'scenario');
          if (!addedScenario) {
            resolve(null);
            return;
          }
          if (req.pinMode === 'consequence') {
            const cPatch = await api.apply({ do: 'setText', id: addedScenario.id, field: 'detail', value: req.text });
            receive(cPatch);
          }
          setNodeId(targetNodeId);
          setDeviationId(targetDevId);
          resolve({
            nodeId: targetNodeId,
            deviationId: targetDevId,
            scenarioId: addedScenario.id,
            label: nextPinLabel(currentPid.pins, req.pinMode),
          });
        } catch (reason) {
          setError(String(reason));
          resolve(null);
        }
      });
    });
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

  const handleChecklistEdit = useCallback(
    (edit: ChecklistEdit) => {
      const next = applyChecklistEdit(checklistsData, edit);
      send({ do: 'setSection', section: 'checklists', json: JSON.stringify(next) });
    },
    [checklistsData, send],
  );

  const promoteChecklistQuestion = (checklistId: string, question: ChecklistQuestion, targetNodeId?: string) => {
    const recText = (question.recommendationText || question.prompt).trim();
    if (!recText) return;
    const targetNode =
      index.nodes.find((n) => n.id === (targetNodeId || question.linkedNodeId)) ?? node ?? index.nodes[0];
    if (!targetNode) {
      setNote('Add a node and deviation before promoting a checklist item to a recommendation.');
      return;
    }
    const targetDevs = index.childrenOf(targetNode.id);
    const dev = targetDevs[0];
    if (!dev) {
      setNote(`Node “${targetNode.text || 'Unnamed node'}” has no deviations yet.`);
      return;
    }
    const existingCause = targetDevs.flatMap((d) => index.childrenOf(d.id))[0];
    const mark = (promotedItemId: string) =>
      handleChecklistEdit({ change: 'markPromoted', checklistId, questionId: question.id, promotedItemId });
    if (existingCause) {
      send({ do: 'addItem', scenario: existingCause.id, kind: 'recommendation', text: recText }, (patch) => {
        const added = created(patch, 'recommendation');
        mark(added?.id ?? '');
        setNote(`Promoted checklist gap to recommendation on “${targetNode.text || 'Unnamed node'}”.`);
      });
      return;
    }
    run(async () => {
      const sPatch = await api.apply({ do: 'addScenario', deviation: dev.id, after: null, cause: 'Checklist follow-up' });
      receive(sPatch);
      const scenario = created(sPatch, 'scenario');
      if (!scenario) return;
      const iPatch = await api.apply({ do: 'addItem', scenario: scenario.id, kind: 'recommendation', text: recText });
      receive(iPatch);
      const added = created(iPatch, 'recommendation');
      const next = applyChecklistEdit(checklistsData, {
        change: 'markPromoted',
        checklistId,
        questionId: question.id,
        promotedItemId: added?.id ?? '',
      });
      receive(await api.apply({ do: 'setSection', section: 'checklists', json: JSON.stringify(next) }));
      setNote(`Promoted checklist gap to recommendation on “${targetNode.text || 'Unnamed node'}”.`);
    });
  };

  const handleExportBowtieSvg = (diagram: BowtieDiagram, svg: string) => {
    run(async () => {
      const safeName = (diagram.name.trim() || 'bowtie').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase();
      const path = await api.pickExportFile(`${safeName}.svg`, 'SVG image', 'svg');
      if (!path) return;
      await api.saveBytes(path, new TextEncoder().encode(svg));
      setNote(`Bowtie SVG saved to ${path}.`);
    });
  };

  const handleMethodologyEdit = useCallback(
    (edit: MethodologyEdit) => {
      const next = applyMethodologyEdit(methodologiesData, edit);
      send({ do: 'setSection', section: 'methodologies', json: JSON.stringify(next) });
    },
    [methodologiesData, send],
  );

  const handlePickLinkedFile = async (kind: LinkedFileKind): Promise<{ name: string; path: string } | null> => {
    try {
      const path =
        kind === 'pid-pdf'
          ? (await api.pickPdfFiles())?.[0] ?? null
          : kind === 'study'
            ? await api.pickFile()
            : await api.pickImportFile();
      if (!path) return null;
      const name = path.split(/[\\/]/).pop() ?? path;
      return { name, path };
    } catch (reason) {
      setError(String(reason));
      return null;
    }
  };

  const handleApplyAiSuggestion = (suggestion: AiSuggestion, _taskId: AiTaskId): Promise<void> => {
    if (!study) return Promise.resolve();
    return new Promise((resolve) => {
      run(async () => {
        try {
          const currentEntries = entriesRef.current;
          const currentIndex = buildIndex(currentEntries);
          const currentSheets = summarize(currentEntries, currentIndex);

          if (suggestion.kind === 'hazop-scenario') {
            const targetDev = deviation ?? (node ? currentIndex.childrenOf(node.id)[0] : undefined);
            if (!targetDev) {
              setNote('Open or add a node with a deviation to apply HAZOP suggestions.');
              return;
            }
            const cause = suggestion.fields.cause || suggestion.title || suggestion.body;
            const sPatch = await api.apply({ do: 'addScenario', deviation: targetDev.id, after: null, cause });
            receive(sPatch);
            const added = created(sPatch, 'scenario');
            if (!added) return;
            const followUps: Action[] = [];
            if (suggestion.fields.consequence) {
              followUps.push({ do: 'setText', id: added.id, field: 'detail', value: suggestion.fields.consequence });
            }
            if (suggestion.fields.safeguards) {
              for (const sg of suggestion.fields.safeguards.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean)) {
                followUps.push({ do: 'addItem', scenario: added.id, kind: 'safeguard', text: sg });
              }
            }
            if (suggestion.fields.recommendations) {
              for (const rec of suggestion.fields.recommendations.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean)) {
                followUps.push({ do: 'addItem', scenario: added.id, kind: 'recommendation', text: rec });
              }
            }
            if (followUps.length) {
              receive(await api.apply({ do: 'batch', label: 'apply AI HAZOP suggestion', actions: followUps }));
            }
            setNote(`Added AI-suggested scenario to “${targetDev.text || 'Deviation'}”.`);
            return;
          }

          if (suggestion.kind === 'lopa-layer') {
            const activeSheet = currentSheets.find((s) => s.sheet.id === sheetId)?.sheet ?? currentSheets[0]?.sheet;
            if (!activeSheet) {
              setNote('Create or open a LOPA sheet before applying a LOPA layer suggestion.');
              return;
            }
            const role = (suggestion.fields.role || '').toLowerCase();
            const name = suggestion.fields.name || suggestion.title;
            const val = suggestion.fields.value || '';
            if (role === 'initiating_event' || role === 'initiating-event') {
              const values: Record<string, string> = { [LOPA_KEY.event]: name };
              if (val) values[LOPA_KEY.frequency] = val;
              receive(await api.apply({ do: 'setValues', id: activeSheet.id, values }));
              setNote(`Updated LOPA initiating event “${name}”.`);
              return;
            }
            const kind = role.includes('modifier') ? 'modifier' : 'layer';
            const valueKeyName = kind === 'layer' ? LOPA_KEY.pfd : LOPA_KEY.chance;
            receive(
              await api.apply({
                do: 'addLopaRow',
                lopa: activeSheet.id,
                kind,
                name,
                values: val ? { [valueKeyName]: val } : {},
              }),
            );
            setNote(`Added AI-suggested ${kind} “${name}” to LOPA sheet.`);
            return;
          }

          if (suggestion.kind === 'checklist-item') {
            const stored = checklistsOf(currentEntries);
            const currentChecklists =
              stored.checklists.length > 0 ? stored : migrateFromGovernance(governanceOf(currentEntries).checklists);
            const targetChecklist =
              currentChecklists.checklists[0] ?? createChecklistFromTemplate('blank', { title: 'AI Suggested Checklist' });
            const baseData =
              currentChecklists.checklists.length > 0
                ? currentChecklists
                : applyChecklistEdit(currentChecklists, { change: 'addChecklist', checklist: targetChecklist });
            const section =
              suggestion.fields.category || suggestion.fields.section || targetChecklist.sections[0] || 'General';
            const prompt =
              suggestion.fields.question || suggestion.fields.prompt || suggestion.title || suggestion.body;
            const notes = suggestion.fields.reference || suggestion.fields.rationale || '';
            const q = newChecklistQuestion({ section, prompt, notes });
            const next = applyChecklistEdit(baseData, {
              change: 'addQuestion',
              checklistId: targetChecklist.id,
              question: q,
            });
            receive(await api.apply({ do: 'setSection', section: 'checklists', json: JSON.stringify(next) }));
            setNote(`Added AI-suggested question to checklist “${targetChecklist.title}”.`);
            return;
          }

          if (suggestion.kind === 'bowtie-element') {
            let data = bowtiesOf(currentEntries);
            let targetDiagram = data.diagrams[0];
            if (!targetDiagram) {
              targetDiagram = createBlankDiagram(study.title || 'Bowtie');
              data = { diagrams: [targetDiagram] };
            }
            const side = (
              suggestion.fields.side ||
              suggestion.fields.kind ||
              suggestion.fields.type ||
              ''
            ).toLowerCase();
            const label = suggestion.fields.title || suggestion.title || suggestion.body;
            let next = data;
            if (side.includes('consequence')) {
              next = applyBowtieEdit(data, {
                change: 'addConsequence',
                diagramId: targetDiagram.id,
                consequence: { title: label },
              });
            } else if (side.includes('mitigat')) {
              let targetConseqId: string | undefined = targetDiagram.consequences[0]?.id;
              if (!targetConseqId) {
                next = applyBowtieEdit(next, {
                  change: 'addConsequence',
                  diagramId: targetDiagram.id,
                  consequence: { title: 'Primary Consequence' },
                });
                targetConseqId = next.diagrams.find((d) => d.id === targetDiagram.id)?.consequences[0]?.id;
              }
              if (targetConseqId) {
                next = applyBowtieEdit(next, {
                  change: 'addBarrier',
                  diagramId: targetDiagram.id,
                  side: 'mitigative',
                  branchId: targetConseqId,
                  barrier: { title: label, barrierType: inferBarrierType(label) },
                });
              }
            } else if (side.includes('prevent') || side.includes('barrier')) {
              let targetThreatId: string | undefined = targetDiagram.threats[0]?.id;
              if (!targetThreatId) {
                next = applyBowtieEdit(next, {
                  change: 'addThreat',
                  diagramId: targetDiagram.id,
                  threat: { title: 'Primary Threat' },
                });
                targetThreatId = next.diagrams.find((d) => d.id === targetDiagram.id)?.threats[0]?.id;
              }
              if (targetThreatId) {
                next = applyBowtieEdit(next, {
                  change: 'addBarrier',
                  diagramId: targetDiagram.id,
                  side: 'preventive',
                  branchId: targetThreatId,
                  barrier: { title: label, barrierType: inferBarrierType(label) },
                });
              }
            } else {
              next = applyBowtieEdit(data, {
                change: 'addThreat',
                diagramId: targetDiagram.id,
                threat: { title: label },
              });
            }
            receive(await api.apply({ do: 'setSection', section: 'bowties', json: JSON.stringify(next) }));
            setNote(`Added AI-suggested element to bowtie “${targetDiagram.name}”.`);
            return;
          }

          if (suggestion.kind === 'pha-prep-item') {
            const category = (suggestion.fields.category || '').toLowerCase();
            if (category === 'deviation' && node) {
              const devName = (
                suggestion.fields.title ||
                suggestion.title.replace(/^\[[^\]]+\]\s*/, '') ||
                'New deviation'
              ).trim();
              const dPatch = await api.apply({ do: 'addDeviation', node: node.id, name: devName });
              receive(dPatch);
              const added = created(dPatch, 'deviation');
              if (added) setDeviationId(added.id);
              setNote(`Added AI-suggested deviation “${devName}” to “${node.text || 'Unnamed node'}”.`);
              return;
            }
            const item: ParkingItem = {
              id: newId(),
              text: [suggestion.fields.title || suggestion.title, suggestion.body].filter(Boolean).join(': ').trim(),
              category: category === 'parking_lot_question' ? 'question' : 'follow-up',
              nodeId: node?.id,
              deviationId: deviation?.id,
              owner: '',
              status: 'open',
              resolution: '',
              createdAt: new Date().toISOString().slice(0, 10),
            };
            receive(await api.apply({ do: 'governance', edit: { change: 'addParkingItem', item } }));
            setNote('Saved PHA Prep item to Governance Parking Lot.');
            return;
          }

          // audit-finding, summary-draft, custom-note -> Governance parking lot
          const item: ParkingItem = {
            id: newId(),
            text: `${suggestion.title}: ${suggestion.body}`.trim(),
            category: suggestion.kind === 'audit-finding' ? 'action' : 'follow-up',
            nodeId: node?.id,
            deviationId: deviation?.id,
            owner: '',
            status: 'open',
            resolution: '',
            createdAt: new Date().toISOString().slice(0, 10),
          };
          receive(await api.apply({ do: 'governance', edit: { change: 'addParkingItem', item } }));
          setNote('Saved AI suggestion to Governance Parking Lot.');
        } finally {
          resolve();
        }
      });
    });
  };

  const handleOpenBowtieFromScenario = (causeId: string) => {
    if (!study) return;
    const existing = bowtiesData.diagrams.find((d) => d.linkedScenarioId === causeId);
    if (existing) {
      setActiveBowtieId(existing.id);
      goView('bowtie');
      return;
    }
    const diagram = bowtieFromScenario(study.entries, index, causeId);
    if (!diagram) return;
    const next = { diagrams: [diagram, ...bowtiesData.diagrams] };
    send({ do: 'setSection', section: 'bowties', json: JSON.stringify(next) });
    setActiveBowtieId(diagram.id);
    goView('bowtie');
  };

  const handleOpenBowtieFromLopa = (lopaSheetId: string) => {
    if (!study) return;
    const existing = bowtiesData.diagrams.find((d) => d.linkedLopaId === lopaSheetId);
    if (existing) {
      setActiveBowtieId(existing.id);
      goView('bowtie');
      return;
    }
    const diagram = bowtieFromLopa(study.entries, index, lopaSheetId);
    if (!diagram) return;
    const next = { diagrams: [diagram, ...bowtiesData.diagrams] };
    send({ do: 'setSection', section: 'bowties', json: JSON.stringify(next) });
    setActiveBowtieId(diagram.id);
    goView('bowtie');
  };

  const handleSessionsChange = useCallback(
    (next: SessionLogData) => {
      send({ do: 'setSection', section: 'sessions', json: serializeSessionLog(next) });
    },
    [send],
  );

  const handleLoadBaseline = async (): Promise<{ label: string; records: StudyRecord[] } | null> => {
    const path = await api.pickHazwFile();
    if (!path) return null;
    const label = path.split(/[\\/]/).pop()?.replace(/\.hazw$/i, '') || path;
    try {
      const records = await api.readStudyRecords(path);
      return { label, records };
    } catch (reason) {
      if (isPassphraseError(reason)) {
        return new Promise((resolve) => {
          setBaselinePassphrase('');
          setBaselineUnlock({ path, error: '', resolve });
        });
      }
      throw reason;
    }
  };

  const submitBaselineUnlock = async () => {
    if (!baselineUnlock || !baselinePassphrase || baselineUnlockBusy) return;
    setBaselineUnlockBusy(true);
    try {
      const records = await api.readStudyRecords(baselineUnlock.path, baselinePassphrase);
      const label = baselineUnlock.path.split(/[\\/]/).pop()?.replace(/\.hazw$/i, '') || baselineUnlock.path;
      const done = baselineUnlock.resolve;
      setBaselineUnlock(null);
      setBaselinePassphrase('');
      done({ label, records });
    } catch (reason) {
      if (isPassphraseError(reason)) {
        setBaselineUnlock((prev) => (prev ? { ...prev, error: String(reason) } : null));
      } else {
        const done = baselineUnlock.resolve;
        setBaselineUnlock(null);
        setBaselinePassphrase('');
        setError(String(reason));
        done(null);
      }
    } finally {
      setBaselineUnlockBusy(false);
    }
  };

  const saveCopy = () => {
    flush();
    run(async () => {
      const path = await api.pickNewFile(`${study?.title} export.hazw`);
      if (!path) return;
      await api.saveCopy(path);
      setNote(
        study?.encrypted
          ? `Unencrypted study copy exported to ${path} (leaves out edit history). Use “Export encrypted copy…” to keep SQLCipher encryption.`
          : `Study exported to ${path}. It opens in Hazwright on any PC, and leaves out the edit history.`,
      );
    });
  };

  const startEncryptCopy = () => {
    flush();
    setEncryptCopyPass('');
    setEncryptCopyConfirm('');
    setEncryptCopyOpen(true);
  };

  const confirmEncryptCopy = () => {
    if (!encryptCopyPass || encryptCopyPass !== encryptCopyConfirm) return;
    const pass = encryptCopyPass;
    setEncryptCopyOpen(false);
    setEncryptCopyPass('');
    setEncryptCopyConfirm('');
    run(async () => {
      const path = await api.pickNewFile(`${study?.title} encrypted.hazw`);
      if (!path) return;
      await api.encryptCopy(path, pass);
      setNote(`Encrypted study copy saved to ${path} (SQLCipher). Keep the passphrase safe — it cannot be recovered.`);
    });
  };

  const openRoom = () => run(api.openRoom);

  const openSetup = (tab?: string) => {
    setSetupTab(tab);
    goView('setup');
  };

  const files = {
    saveMatrix: () => {
      flush();
      run(async () => {
        const path = await api.pickNewMatrixFile(`${study?.title} risk matrix.hazmatrix`);
        if (!path) return;
        await api.exportMatrix(path);
        setNote(`Risk matrix saved to ${path}.`);
      });
    },
    loadMatrix: () => {
      flush();
      run(async () => {
        const path = await api.pickMatrixFile();
        if (path) receive(await api.importMatrix(path));
      });
    },
  };

  const edits: Edits = {
    setValues: (id, values) => {
      typing.current = { scenario: id, text: '' }; // the Room view follows the cause being rated
      send({ do: 'setValues', id, values });
    },
    setText: (id, field, value) => send({ do: 'setText', id, field, value }),
    setValue: (id, key, value) => send({ do: 'setValues', id, values: { [key]: value } }),
    addCause: newCause,
    lopa: lopaFrom,
    copy: (id) => {
      flush();
      send({ do: 'copyScenario', id }, (patch) => {
        const added = created(patch, 'scenario');
        if (added) focusNext.current = `${added.id}:text`;
      });
    },
    move: (id, by) => {
      const { cell } = flush();
      // The cursor stays with the work, so the same button can be pressed again.
      send({ do: 'move', id, by }, () => (focusNext.current = cell ?? `${id}:text`));
    },
    remove: (id) => {
      flush();
      send({ do: 'delete', id });
    },
    batch: (label, actions) => {
      if (!actions.length) return;
      flush();
      send({ do: 'batch', label, actions });
    },
    pasteCauses: (plan: CausePastePlan) => {
      flush();
      run(async () => {
        const ids: string[] = [];
        for (const row of plan.rows) {
          const patch = await api.apply(row.createAction);
          receive(patch);
          const added = created(patch, 'scenario');
          if (added) ids.push(added.id);
        }
        const followUps = ids.flatMap((id, i) => plan.buildFollowUpActions(i, id));
        if (followUps.length) {
          const patch = await api.apply({ do: 'batch', label: 'paste causes', actions: followUps });
          receive(patch);
        }
        if (ids.length) {
          setNote(`Pasted ${ids.length} ${ids.length === 1 ? 'cause' : 'causes'}.`);
          focusNext.current = `${ids[0]}:text`;
        }
      });
    },
    addItem: (scenario, kind, text) => send({ do: 'addItem', scenario, kind, text }),
    editItem: (link, item, text, everywhere) => {
      if (text !== item.text) send({ do: 'editItem', link: link.id, text, everywhere });
    },
    draft: (cell, text) => {
      if (text === null) {
        draftCopy.cancel();
        return run(() => api.saveDraft(null)); // the typing was cancelled
      }
      if (deviation) draftCopy.push({ deviation: deviation.id, cell, text });
    },
    typing: (scenario, text) => {
      typing.current = { scenario: scenario ?? typing.current.scenario, text };
      publishRoom();
    },
  };

  /** Commands that act on the HAZOP worksheet, so they are only offered while it is on screen. */
  const worksheetCommands: Command[] =
    view === 'hazop'
      ? [
          { name: 'New cause', keys: 'Ctrl+Enter', run: () => deviation && newCause(deviation.id, null, '') },
          { name: 'Copy cause', keys: 'Ctrl+D', run: () => onCause((id) => ({ do: 'copyScenario', id })) },
          { name: 'Delete cause', keys: 'Ctrl+Shift+Delete', run: () => onCause((id) => ({ do: 'delete', id })) },
          { name: 'Move cause up', keys: 'Alt+Up', run: () => onCause((id) => ({ do: 'move', id, by: -1 })) },
          { name: 'Move cause down', keys: 'Alt+Down', run: () => onCause((id) => ({ do: 'move', id, by: 1 })) },
          {
            name: 'New deviation',
            run: () => {
              flush();
              if (node)
                send({ do: 'addDeviation', node: node.id, name: 'New deviation' }, (patch) => {
                  const added = created(patch, 'deviation');
                  if (!added) return;
                  setDeviationId(added.id);
                  focusNext.current = `${added.id}:text`;
                });
            },
          },
          { name: 'Delete this deviation', run: () => deviation && send({ do: 'delete', id: deviation.id }) },
          { name: 'Delete this node', run: () => node && send({ do: 'delete', id: node.id }) },
        ]
      : [];
  const commands: Command[] = study
    ? [
        { group: 'Go to', name: 'Go to Project', keywords: 'hub modules study mode files', run: () => goView('projects') },
        { group: 'Go to', name: 'Go to HAZOP', run: () => goView('hazop') },
        { group: 'Go to', name: 'Go to LOPA', keys: 'Ctrl+L', run: () => goView('lopa') },
        {
          group: 'Go to',
          name: 'Go to P&ID Studio',
          keywords: 'pid drawings pdf markup nodes pins bookmarks',
          run: () => goView('pid'),
        },
        {
          group: 'Go to',
          name: 'Go to Checklists',
          keywords: 'osha human factors facility siting compliance builder',
          run: () => goView('checklists'),
        },
        {
          group: 'Go to',
          name: 'Go to Bowtie',
          keywords: 'barriers threats top event consequences degradation svg',
          run: () => goView('bowtie'),
        },
        {
          group: 'Go to',
          name: 'Go to Risk Assessments',
          keywords: 'tra jsa what-if fmea rpn swift custom methodology',
          run: () => goView('methodologies'),
        },
        {
          group: 'Go to',
          name: 'Go to Registers',
          keywords: 'recommendations safeguards ipl high risk scenarios',
          run: () => goView('registers'),
        },
        {
          group: 'Go to',
          name: 'Go to SCE Register',
          keywords: 'safety critical equipment tags ipl independence pfd rrf',
          run: () => goView('sce'),
        },
        {
          group: 'Go to',
          name: 'Go to Revalidation & MOC',
          keywords: '5-year diff baseline change log moc attachments appendices',
          run: () => goView('revalidation'),
        },
        {
          group: 'Go to',
          name: 'Go to CMMS / Action Sync',
          keywords: 'sap pm maximo jira webhook work order notification actions sync',
          run: () => goView('cmms'),
        },
        {
          group: 'Go to',
          name: 'Go to Quality',
          keywords: 'audit completeness issues checks review',
          run: () => goView('quality'),
        },
        {
          group: 'Go to',
          name: 'Go to Governance',
          keywords: 'parking lot team attendance drawings pid checklists osha',
          run: () => goView('governance'),
        },
        {
          group: 'Go to',
          name: 'Go to Report',
          keywords: 'pdf export print word excel template',
          run: () => goView('report'),
        },
        ...index.nodes.map((n): Command => ({
          group: 'Go to',
          name: `Go to node: ${n.text}`,
          run: () => goNode(n.id),
        })),
        ...sheets.map(({ sheet, verdict }, i): Command => {
          const note: Command['note'] =
            verdict.state === 'met'
              ? { text: 'Target met', tone: 'good' }
              : verdict.state === 'short'
                ? { text: `Gap ${formatNumber(verdict.factor)}×`, tone: 'bad' }
                : { text: 'Not finished', tone: 'plain' };
          const run = () => {
            goView('lopa');
            setSheetId(sheet.id);
          };
          return { group: 'Go to', name: `Go to LOPA sheet ${i + 1}: ${sheet.text}`, note, run };
        }),
        ...index.nodes.flatMap((n) =>
          index.childrenOf(n.id).map((d): Command => ({
            group: 'Go to',
            name: `Go to deviation: ${n.text}, ${d.text}`,
            searchOnly: true,
            run: () => goDeviation(d.id, n.id),
          })),
        ),
        ...worksheetCommands.map((c): Command => ({ ...c, group: 'Edit' })),
        {
          group: 'Edit',
          name: 'Find in study',
          keys: 'Ctrl+F',
          keywords: 'search locate',
          run: () => {
            flush();
            setFindOpen('find');
          },
        },
        {
          group: 'Edit',
          name: 'Find and replace',
          keys: 'Ctrl+H',
          keywords: 'search substitute reword',
          run: () => {
            flush();
            setFindOpen('replace');
          },
        },
        { group: 'Edit', name: 'Undo', keys: 'Ctrl+Z', run: () => history('undo') },
        { group: 'Edit', name: 'Redo', keys: 'Ctrl+Y', run: () => history('redo') },
        { group: 'Edit', name: 'New node', run: () => newNode() },
        { group: 'Edit', name: 'New LOPA sheet', run: newLopa },
        {
          group: 'Workshop and projector',
          name: 'Open AI Assistant',
          keys: 'Ctrl+Shift+A',
          keywords: 'ai ollama claude openai gemini local llm suggest brainstorm',
          run: () => {
            flush();
            setAiOpen((open) => !open);
          },
        },
        {
          group: 'Workshop and projector',
          name: 'Quick parking lot',
          keys: 'Ctrl+Shift+N',
          keywords: 'note question follow up issue',
          run: () => {
            flush();
            setQuickParkingOpen(true);
          },
        },
        {
          group: 'Workshop and projector',
          name: 'Toggle PSI / Parking Lot drawer',
          keys: 'Ctrl+Shift+Q',
          keywords: 'psi gap parking lot assumption redline drawer',
          run: () => {
            flush();
            setPsiDrawerOpen((open) => !open);
          },
        },
        {
          group: 'Workshop and projector',
          name: '4:30 PM Daily Wrap-Up',
          keywords: 'daily summary brief plant manager email attendance',
          run: () => {
            flush();
            setWrapUpOpen(true);
          },
        },
        { group: 'Workshop and projector', name: 'Open Room view', keywords: 'projector', run: openRoom },
        {
          group: 'Workshop and projector',
          name: 'Freeze or unfreeze the Room view',
          keys: 'Ctrl+Shift+P',
          run: () => room.toggleFreeze(),
        },
        {
          group: 'Workshop and projector',
          name: 'Switch row spacing: compact or comfortable',
          keys: 'Ctrl+Shift+D',
          keywords: 'density',
          run: switchDensity,
        },
        ...TABS.map((tab): Command => ({
          group: 'Study setup',
          name: `Study setup: ${tab.name}`,
          run: () => openSetup(tab.id),
        })),
        {
          group: 'File',
          name: 'Export study file',
          keys: 'Ctrl+Shift+S',
          keywords: 'save a copy clean send backup without undo history',
          note: { text: 'Leaves out undo history', tone: 'plain' },
          run: saveCopy,
        },
        {
          group: 'File',
          name: 'Export encrypted copy…',
          keywords: 'sqlcipher encrypt passphrase itar security backup',
          note: { text: 'SQLCipher encrypted', tone: 'plain' },
          run: startEncryptCopy,
        },
        { group: 'File', name: 'Open a study', run: openStudy },
        { group: 'File', name: 'New study', run: newStudy },
        { group: 'File', name: 'Import an existing PHA', run: importPha },
        { group: 'File', name: 'Go to start screen', run: closeStudy },
      ]
    : [];

  // ---- keyboard shortcuts ----
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The rating box and dialogs have their own keys.
      if (!study || document.querySelector('.picker, dialog[open]')) return;
      const key = event.key.toLowerCase();
      const active = document.activeElement as HTMLElement | null;
      const inTextInput = Boolean(
        active && (active.matches('input, textarea') || active.isContentEditable),
      );
      const run_ = (name: string) => {
        event.preventDefault();
        commands.find((c) => c.name === name)?.run();
      };
      if (event.ctrlKey && key === 'k') {
        event.preventDefault();
        setCommandsOpen((open) => !open);
      } else if (commandsOpen) {
        return;
      } else if (event.ctrlKey && event.shiftKey && key === 'a') {
        run_('Open AI Assistant');
      } else if (event.ctrlKey && !event.shiftKey && key === 'f') {
        run_('Find in study');
      } else if (event.ctrlKey && !event.shiftKey && key === 'h') {
        run_('Find and replace');
      } else if (event.ctrlKey && event.shiftKey && key === 'n') {
        run_('Quick parking lot');
      } else if (event.ctrlKey && event.shiftKey && key === 'q') {
        run_('Toggle PSI / Parking Lot drawer');
      } else if (event.ctrlKey && event.shiftKey && key === 'd') {
        event.preventDefault();
        switchDensity(); // before Ctrl+D, and on every screen
      } else if (event.ctrlKey && event.shiftKey && key === 's') {
        run_('Export study file');
      } else if (event.ctrlKey && key === 'l') {
        run_('Go to LOPA');
      } else if (event.ctrlKey && event.shiftKey && key === 'p') {
        event.preventDefault(); // otherwise Windows offers to print
        room.toggleFreeze();
      } else if (event.ctrlKey && (key === 'z' || key === 'y')) {
        // Inside a managed cell (`data-cell`), undo typing only while unsaved (`data-dirty`);
        // once saved, Ctrl+Z/Ctrl+Y undoes or redoes the study step immediately.
        // Inside any other text input/textarea/contenteditable, let native undo/redo work.
        if (active?.dataset.cell ? active.dataset.dirty : inTextInput) return;
        run_(key === 'y' || event.shiftKey ? 'Redo' : 'Undo');
      } else if (view !== 'hazop') {
        return; // away from the worksheet, only global shortcuts above keep their keys
      } else if (event.ctrlKey && key === 'enter') {
        event.preventDefault();
        const typedNewCause = active?.dataset.dirty && active.dataset.cell?.startsWith('add:cause:');
        const { scenario } = flush(); // leaving the cell already adds a typed cause
        if (deviation && !typedNewCause) newCause(deviation.id, scenario, '');
      } else if (event.ctrlKey && key === 'd') run_('Copy cause');
      else if (event.ctrlKey && event.shiftKey && key === 'delete') run_('Delete cause');
      else if (event.altKey && key === 'arrowup') run_('Move cause up');
      else if (event.altKey && key === 'arrowdown') run_('Move cause down');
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

  const unlockDialog = unlockPrompt && (
    <Dialog
      title="Unlock encrypted study"
      primaryText={unlockBusy ? 'Unlocking…' : 'Unlock'}
      secondaryText="Cancel"
      primaryDisabled={!unlockPassphrase || unlockBusy}
      onPrimary={() => void submitUnlock()}
      onSecondary={() => {
        setUnlockPrompt(null);
        setUnlockPassphrase('');
      }}
      onClose={() => {
        setUnlockPrompt(null);
        setUnlockPassphrase('');
      }}
    >
      <div className="passphrase-dialog">
        <p>Enter the passphrase to unlock {unlockPrompt.path.split(/[\\/]/).pop() ?? unlockPrompt.path}.</p>
        <label>
          <span>Passphrase</span>
          <input
            type="password"
            className="field"
            data-autofocus
            autoComplete="current-password"
            value={unlockPassphrase}
            onChange={(e) => setUnlockPassphrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && unlockPassphrase && !unlockBusy) {
                e.preventDefault();
                void submitUnlock();
              }
            }}
          />
        </label>
        {unlockPrompt.error && <p className="passphrase-error">{unlockPrompt.error}</p>}
      </div>
    </Dialog>
  );

  const baselineUnlockDialog = baselineUnlock && (
    <Dialog
      title="Unlock baseline study"
      primaryText={baselineUnlockBusy ? 'Unlocking…' : 'Unlock'}
      secondaryText="Cancel"
      primaryDisabled={!baselinePassphrase || baselineUnlockBusy}
      onPrimary={() => void submitBaselineUnlock()}
      onSecondary={() => {
        const done = baselineUnlock.resolve;
        setBaselineUnlock(null);
        setBaselinePassphrase('');
        done(null);
      }}
      onClose={() => {
        const done = baselineUnlock.resolve;
        setBaselineUnlock(null);
        setBaselinePassphrase('');
        done(null);
      }}
    >
      <div className="passphrase-dialog">
        <p>
          Enter the passphrase to read baseline study{' '}
          {baselineUnlock.path.split(/[\\/]/).pop() ?? baselineUnlock.path}.
        </p>
        <label>
          <span>Passphrase</span>
          <input
            type="password"
            className="field"
            data-autofocus
            autoComplete="current-password"
            value={baselinePassphrase}
            onChange={(e) => setBaselinePassphrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && baselinePassphrase && !baselineUnlockBusy) {
                e.preventDefault();
                void submitBaselineUnlock();
              }
            }}
          />
        </label>
        {baselineUnlock.error && <p className="passphrase-error">{baselineUnlock.error}</p>}
      </div>
    </Dialog>
  );

  const encryptCopyMismatch = encryptCopyConfirm.length > 0 && encryptCopyPass !== encryptCopyConfirm;
  const encryptCopyDialog = encryptCopyOpen && (
    <Dialog
      title="Export encrypted copy"
      primaryText="Choose file…"
      secondaryText="Cancel"
      primaryDisabled={!encryptCopyPass || encryptCopyPass !== encryptCopyConfirm}
      onPrimary={confirmEncryptCopy}
      onSecondary={() => setEncryptCopyOpen(false)}
      onClose={() => setEncryptCopyOpen(false)}
    >
      <div className="passphrase-dialog">
        <p>
          Save a clean SQLCipher-encrypted copy of this study (without edit history). Keep the passphrase safe — it
          cannot be recovered.
        </p>
        <label>
          <span>Passphrase</span>
          <input
            type="password"
            className="field"
            data-autofocus
            autoComplete="new-password"
            value={encryptCopyPass}
            onChange={(e) => setEncryptCopyPass(e.target.value)}
          />
        </label>
        <label>
          <span>Confirm passphrase</span>
          <input
            type="password"
            className="field"
            autoComplete="new-password"
            value={encryptCopyConfirm}
            onChange={(e) => setEncryptCopyConfirm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && encryptCopyPass && encryptCopyPass === encryptCopyConfirm) {
                e.preventDefault();
                confirmEncryptCopy();
              }
            }}
          />
        </label>
        {encryptCopyMismatch && <p className="passphrase-error">Passphrases do not match.</p>}
      </div>
    </Dialog>
  );

  // ---- files dragged onto the window ----
  const dragging = useFileDrop((paths) => {
    if (document.querySelector('dialog[open]')) return; // answer the question first
    const { file, setups } = sortDropped(paths);
    if (file) openFile(file);
    else if (!study && setups.length) setups.forEach(addTemplate);
    else if (setups.length) setError('To load a setup into this study, use Study setup.');
    else setError('That is not a Hazwright study. Drop a .hazw file.');
  });

  if (importing) return <Import onDone={imported} onCancel={() => setImporting(false)} />;

  if (!study)
    return (
      <>
        <Welcome
          onNew={newStudy}
          onUseTemplate={(file) => createStudy({ file })}
          onOpen={openStudy}
          onImport={importPha}
          onOpenFile={openFile}
          error={error}
          onCloseError={() => setError('')}
        />
        {newStudyDialog}
        {unlockDialog}
        {dragging && <DropHint />}
      </>
    );

  // The status bar's tallies.
  const started = deviations.filter((d) => index.childrenOf(d.id).length > 0 || isDeviationResolved(d)).length;
  const causeTotal = deviations.reduce((sum, d) => sum + index.childrenOf(d.id).length, 0);
  const progress =
    view === 'hazop' && node
      ? `${node.text || 'Unnamed node'}: ${started} of ${deviations.length} deviations done, ${causeTotal} ${causeTotal === 1 ? 'cause' : 'causes'}`
      : '';
  const met = sheets.filter((s) => s.verdict.state === 'met').length;
  const lopaTally = sheets.length ? `LOPA: ${met} of ${sheets.length} meet target` : '';
  const qualityBadge = audit
    ? {
        label:
          audit.counts.error || audit.counts.warning
            ? qualitySummaryText(audit.counts)
            : `Quality: ${audit.health.score}`,
        tone: (audit.counts.error > 0 ? 'error' : audit.counts.warning > 0 ? 'warn' : 'ok') as
          | 'error'
          | 'warn'
          | 'ok',
        onOpen: () => goView('quality'),
      }
    : undefined;

  const moduleCounts: Partial<Record<ModuleKey, number>> = {
    hazop: index.nodes.length,
    lopa: sheets.length,
    pid: pidData.documents.length,
    checklists: checklistsData.checklists.length,
    bowties: bowtiesData.diagrams.length,
    methodologies: methodologiesData.assessments.length,
    quality: audit ? audit.counts.error + audit.counts.warning : 0,
  };

  return (
    <div className="app">
      <header className="bar">
        <strong>Hazwright</strong>
        <span title={study.path}>{study.title}</span>
        <Menu
          label="File"
          items={[
            { name: 'New study', run: newStudy },
            { name: 'Open a study', run: openStudy },
            { name: 'Import an existing PHA', run: importPha },
            { name: 'Export study file', run: saveCopy },
            { name: 'Export encrypted copy…', run: startEncryptCopy },
            { name: 'Export PDF report', run: () => goView('report') },
            { name: 'Start screen', run: closeStudy },
          ]}
        />
        <span className="group spacer">
          <Button kind="subtle" disabled={!study.undo} title={study.undo ?? ''} onClick={() => history('undo')}>
            Undo
          </Button>
          <Button kind="subtle" disabled={!study.redo} title={study.redo ?? ''} onClick={() => history('redo')}>
            Redo
          </Button>
        </span>
        <span className="group views">
          <Button kind="subtle" aria-current={view === 'projects' || undefined} onClick={() => goView('projects')}>
            Project
          </Button>
          {modules.hazop && (
            <Button kind="subtle" aria-current={view === 'hazop' || undefined} onClick={() => goView('hazop')}>
              HAZOP
            </Button>
          )}
          {modules.lopa && (
            <Button kind="subtle" aria-current={view === 'lopa' || undefined} onClick={() => goView('lopa')}>
              LOPA
            </Button>
          )}
          {modules.pid && (
            <Button kind="subtle" aria-current={view === 'pid' || undefined} onClick={() => goView('pid')}>
              P&amp;ID
            </Button>
          )}
          {modules.checklists && (
            <Button kind="subtle" aria-current={view === 'checklists' || undefined} onClick={() => goView('checklists')}>
              Checklists
            </Button>
          )}
          {modules.bowties && (
            <Button kind="subtle" aria-current={view === 'bowtie' || undefined} onClick={() => goView('bowtie')}>
              Bowtie
            </Button>
          )}
          {modules.methodologies && (
            <Button
              kind="subtle"
              aria-current={view === 'methodologies' || undefined}
              onClick={() => goView('methodologies')}
            >
              Methods
            </Button>
          )}
          <Button kind="subtle" aria-current={view === 'report' || undefined} onClick={() => goView('report')}>
            Report
          </Button>
          <Button
            kind="subtle"
            aria-current={view === 'setup' || undefined}
            onClick={() => openSetup(view === 'lopa' ? 'lopa' : undefined)}
          >
            Study setup
          </Button>
        </span>
        <Menu
          label="More"
          items={[
            { name: 'Registers', run: () => goView('registers') },
            { name: 'SCE Register', run: () => goView('sce') },
            { name: 'Revalidation & MOC', run: () => goView('revalidation') },
            { name: 'CMMS / Action Sync', run: () => goView('cmms') },
            { name: 'Quality', run: () => goView('quality') },
            { name: 'Governance', run: () => goView('governance') },
          ]}
        />
        {modules.hazop && (
          <span className="group">
            <Button kind="subtle" onClick={() => newNode()}>
              New node
            </Button>
          </span>
        )}
        <Button
          kind="subtle"
          aria-pressed={aiOpen}
          title="AI Assistant (Ctrl+Shift+A)"
          onClick={() => setAiOpen((open) => !open)}
        >
          AI
        </Button>
        <details className="keys">
          <summary>Keys</summary>
          <dl>
            {KEY_HELP.map(([keys, does]) => (
              <div key={keys}>
                <dt>{keys}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </details>
        <Button onClick={() => setCommandsOpen(true)}>Commands (Ctrl+K)</Button>
        <Button kind="primary" onClick={openRoom}>
          Room view
        </Button>
      </header>
      <SessionStampBar
        data={sessionsData}
        entries={study.entries}
        activeNodeId={node?.id ?? null}
        onChange={handleSessionsChange}
        onOpenWrapUp={() => setWrapUpOpen(true)}
        onOpenPsiDrawer={() => setPsiDrawerOpen((open) => !open)}
      />
      {error && <Message kind="error" text={error} onClose={() => setError('')} />}
      {note && <Message kind="info" text={note} onClose={() => setNote('')} />}
      {unsaved.map((entry, i) => (
        <div className="unsaved" role="alert" key={i}>
          <p>
            <strong>Not saved:</strong> “{entry.words}”<small>{entry.reason}</small>
          </p>
          <Button kind="primary" onClick={() => send(entry.action)}>
            Try again
          </Button>
          <Button kind="subtle" onClick={() => setUnsaved((list) => list.filter((u) => u !== entry))}>
            Discard
          </Button>
        </div>
      ))}
      {view === 'projects' ? (
        <ProjectsScreen
          config={projectConfig}
          entries={study.entries}
          index={index}
          moduleCounts={moduleCounts}
          currentStudyPath={study.path}
          onEditProject={(_edit, nextConfig) =>
            send({ do: 'setSection', section: 'project', json: serializeProjectConfig(nextConfig) })
          }
          onOpenModule={(mod) => goView(viewForModule(mod))}
          onOpenStudy={openFile}
          onCreateStudy={() => newStudy()}
          onPickLinkedFile={handlePickLinkedFile}
        />
      ) : view === 'pid' ? (
        <PidStudioScreen
          data={pidData}
          onEdit={handlePidEdit}
          entries={study.entries}
          index={index}
          pdfBytes={pidPdfBytes}
          onPdfLoaded={handlePdfLoaded}
          initialViewport={pidInitialViewport}
          activeNodeId={node?.id}
          onSelectNode={(id) => {
            setNodeId(id);
            const firstDev = index.childrenOf(id)[0];
            if (firstDev) setDeviationId(firstDev.id);
          }}
          onOpenFullWorksheet={handleOpenFullWorksheetFromPid}
          onCreatePhaFromPin={handleCreatePhaFromPin}
          onSelectPin={(pin) => {
            setNodeId(pin.nodeId);
            setDeviationId(pin.deviationId);
          }}
          renderWorksheetSlot={({ selectedPin, activeNodeId }) => {
            const slotNode =
              index.nodes.find((n) => n.id === (selectedPin?.nodeId || activeNodeId || node?.id)) ?? index.nodes[0];
            const slotDevs = slotNode ? index.childrenOf(slotNode.id) : [];
            const slotDev =
              slotDevs.find((d) => d.id === (selectedPin?.deviationId || deviation?.id)) ?? slotDevs[0];
            if (!slotNode || !slotDev) {
              return (
                <div className="pid-worksheet-empty">
                  <h4>No HAZOP worksheet yet</h4>
                  <p>Drop a PHA pin on the P&amp;ID or add a node to edit the worksheet beside the drawing.</p>
                  <Button kind="primary" onClick={() => newNode()}>
                    Add a node
                  </Button>
                </div>
              );
            }
            return (
              <div className="pid-split-sheet">
                <div className="pid-split-sheet-bar">
                  <select
                    aria-label="Split view node"
                    value={slotNode.id}
                    onChange={(e) => {
                      setNodeId(e.target.value);
                      const firstDev = index.childrenOf(e.target.value)[0];
                      if (firstDev) setDeviationId(firstDev.id);
                    }}
                  >
                    {index.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.text || 'Unnamed node'}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Split view deviation"
                    value={slotDev.id}
                    onChange={(e) => setDeviationId(e.target.value)}
                  >
                    {slotDevs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.text || 'Unnamed deviation'}
                      </option>
                    ))}
                  </select>
                </div>
                <Sheet
                  entries={study.entries}
                  index={index}
                  node={slotNode}
                  deviation={slotDev}
                  setup={setup}
                  matrix={matrixOf(study.entries)}
                  restored={restored}
                  edits={edits}
                  tagCatalog={tagCatalog}
                  onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
                />
              </div>
            );
          }}
        />
      ) : view === 'checklists' ? (
        <ChecklistsScreen
          entries={study.entries}
          data={checklistsData}
          onEdit={handleChecklistEdit}
          onPromoteToRecommendation={promoteChecklistQuestion}
          onJumpToNode={goNode}
          undo={study.undo}
          onUndo={() => history('undo')}
        />
      ) : view === 'bowtie' ? (
        <BowtieScreen
          key={activeBowtieId || 'bowtie'}
          entries={study.entries}
          index={index}
          data={
            activeBowtieId && bowtiesData.diagrams.some((d) => d.id === activeBowtieId)
              ? {
                  diagrams: [
                    bowtiesData.diagrams.find((d) => d.id === activeBowtieId)!,
                    ...bowtiesData.diagrams.filter((d) => d.id !== activeBowtieId),
                  ],
                }
              : bowtiesData
          }
          onSave={(next) => send({ do: 'setSection', section: 'bowties', json: JSON.stringify(next) })}
          onExportSvg={handleExportBowtieSvg}
        />
      ) : view === 'methodologies' ? (
        <MethodologyScreen entries={study.entries} data={methodologiesData} onEdit={handleMethodologyEdit} />
      ) : view === 'setup' ? (
        <Setup
          first={setupTab}
          entries={study.entries}
          send={send}
          files={files}
          undo={study.undo}
          onUndo={() => history('undo')}
        />
      ) : view === 'report' ? (
        <ReportScreen
          entries={study.entries}
          title={study.title}
          send={send}
          onExportStudy={saveCopy}
          onOpenQuality={() => goView('quality')}
        />
      ) : view === 'registers' ? (
        <RegistersScreen
          entries={study.entries}
          onJump={handleJump}
          onEditItem={(link, text, everywhere) => send({ do: 'editItem', link, text, everywhere })}
          onSend={(action) => send(action)}
          onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
          undo={study.undo}
          onUndo={() => history('undo')}
        />
      ) : view === 'sce' ? (
        <SceScreen
          entries={study.entries}
          index={index}
          pidState={pidData}
          studyTitle={study.title}
          onJump={handleJump}
        />
      ) : view === 'revalidation' ? (
        <RevalidationScreen
          entries={study.entries}
          studyTitle={study.title}
          onSaveRevalidation={(next) =>
            send({ do: 'setSection', section: 'revalidation', json: serializeRevalidationData(next) })
          }
          onSaveAttachments={(next) =>
            send({ do: 'setSection', section: 'attachments', json: serializeAttachmentsData(next) })
          }
          onLoadBaseline={handleLoadBaseline}
          onJumpToNode={goNode}
        />
      ) : view === 'cmms' ? (
        <CmmsScreen
          entries={study.entries}
          studyTitle={study.title}
          transport={(req) => api.aiRequest(req)}
          onMarkSynced={(id, values) => send({ do: 'setValues', id, values })}
          onJump={handleJump}
        />
      ) : view === 'quality' ? (
        <QualityScreen
          entries={study.entries}
          index={index}
          audit={audit ?? undefined}
          onJump={handleJump}
          onSetDeviationStatus={setDeviationStatus}
        />
      ) : view === 'governance' ? (
        <GovernanceScreen
          entries={study.entries}
          onEdit={(edit) => send({ do: 'governance', edit })}
          onPromoteToRecommendation={promoteToRecommendation}
          onJumpToNode={(nId, dId) => (dId ? goDeviation(dId, nId) : goNode(nId))}
          undo={study.undo}
          onUndo={() => history('undo')}
        />
      ) : view === 'lopa' ? (
        <Lopa
          entries={study.entries}
          index={index}
          sheetId={sheetId}
          restored={restored}
          send={send}
          onSheet={(id) => {
            setRestored(null);
            setSheetId(id);
          }}
          onDraft={(sheet, cell, text) => {
            if (text === null) {
              draftCopy.cancel();
              return run(() => api.saveDraft(null));
            }
            draftCopy.push({ deviation: sheet, cell, text });
          }}
          focus={(cell) => (focusNext.current = cell)}
          onCause={(node, deviation) => goDeviation(deviation, node)}
          onSetup={() => openSetup('lopa')}
          tagCatalog={tagCatalog}
          onOpenBowtieFromLopa={handleOpenBowtieFromLopa}
        />
      ) : (
        <>
          {returnToPid && (
            <ReturnToPidBanner
              viewport={returnToPid}
              docName={pidData.documents.find((d) => d.id === returnToPid.docId)?.name}
              onReturn={(vp) => {
                setPidInitialViewport(vp);
                setReturnToPid(null);
                goView('pid');
              }}
              onDismiss={() => setReturnToPid(null)}
            />
          )}
          {node ? (
            <div className="body">
              <StudyTree
                key={study.path}
                studyKey={study.path}
                index={index}
                setup={setup}
                node={node}
                deviationId={deviation?.id ?? ''}
                onNode={goNode}
                onDeviation={goDeviation}
                onAddNode={newNode}
                onAddDeviation={newDeviation}
              />
              {deviation ? (
                <Sheet
                  entries={study.entries}
                  index={index}
                  node={node}
                  deviation={deviation}
                  setup={setup}
                  matrix={matrixOf(study.entries)}
                  restored={restored}
                  edits={edits}
                  tagCatalog={tagCatalog}
                  onOpenBowtieFromScenario={handleOpenBowtieFromScenario}
                />
              ) : (
                <main className="welcome">
                  <p>This node has no deviations.</p>
                  <Button kind="primary" onClick={() => commands.find((c) => c.name === 'New deviation')?.run()}>
                    Add a deviation
                  </Button>
                </main>
              )}
            </div>
          ) : (
            <div className="welcome">
              <p>This study has no nodes yet.</p>
              <Button kind="primary" onClick={() => newNode()}>
                Add a node
              </Button>
            </div>
          )}
        </>
      )}
      {commandsOpen && <Commands commands={commands} onClose={() => setCommandsOpen(false)} />}
      {findOpen && (
        <FindReplace
          entries={study.entries}
          initialMode={findOpen}
          onJump={(target) => {
            setFindOpen(null);
            handleJump(target);
          }}
          onSend={(action) => send(action)}
          onSendAll={(actions) => {
            if (actions.length) send({ do: 'batch', label: 'replace all', actions });
          }}
          onClose={() => setFindOpen(null)}
        />
      )}
      {quickParkingOpen && (
        <QuickParkingLot
          entries={study.entries}
          defaultNodeId={node?.id ?? ''}
          defaultDeviationId={deviation?.id ?? ''}
          onAdd={(item) => send({ do: 'governance', edit: { change: 'addParkingItem', item } })}
          onClose={() => setQuickParkingOpen(false)}
        />
      )}
      <DailyWrapUp
        open={wrapUpOpen}
        data={sessionsData}
        entries={study.entries}
        studyTitle={study.title}
        onClose={() => setWrapUpOpen(false)}
        onSelectNode={goNode}
      />
      <PsiDrawer
        open={psiDrawerOpen}
        data={sessionsData}
        entries={study.entries}
        activeNodeId={node?.id ?? null}
        onChange={handleSessionsChange}
        onClose={() => setPsiDrawerOpen(false)}
        onSelectNode={(id) => {
          goNode(id);
          setPsiDrawerOpen(false);
        }}
      />
      <AiAssistant
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        entries={study.entries}
        index={index}
        focus={{
          studyTitle: study.title,
          nodeId: node?.id,
          deviationId: deviation?.id,
          causeId: typing.current.scenario ?? undefined,
        }}
        transport={(req) => api.aiRequest(req)}
        onApplySuggestion={handleApplyAiSuggestion}
      />
      <StatusBar
        save={unsaved.length ? 'unsaved' : error ? 'error' : 'saved'}
        encrypted={study.encrypted}
        progress={progress}
        lopa={lopaTally}
        quality={qualityBadge}
        density={density}
        onDensity={switchDensity}
        roomOpen={roomOpen}
        frozen={roomFrozen}
        onFreeze={() => room.toggleFreeze()}
      />
      {newStudyDialog}
      {unlockDialog}
      {baselineUnlockDialog}
      {encryptCopyDialog}
      {dragging && <DropHint />}
    </div>
  );
}
