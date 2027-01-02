// Pre-PHA Preparation workspace data model, OSHA 1910.119 PSI checklist, and readiness summary (Gate 5 A23).
import { newId } from '../study/columns';
import type { HazopSetup } from '../study/hazop';
import type { Entries, Entry } from '../study/model';
import { isPriorClosed, parsePriorItems, PREP_ID, priorRows, type PriorPhaItem } from '../study/prior';
import { nodesWithDrawing } from '../pid/drawing-links';
import type { PidStudioData } from '../pid/pid-studio';
import { addParkingLotItem, sessionsOf, setSessionsAction, type AttendeeDiscipline, type SessionLogData } from '../study/session-log';
import { parseMembers, teamOf, type StudyMember } from '../study/study-details';

export { PREP_ID };
export { PREP_NODE_CONDITIONS_KEY, PREP_NODE_PID_KEY, prepNodeField, readPrepNodeValue } from '../study/node-fields';
export const PREP_SECTION = 'prep' as const;

export type PsiStatus = 'pending' | 'ready' | 'gap' | 'na';

export type PrepPsiItem = {
  id: string;
  label: string;
  status: PsiStatus;
  refDoc: string;
  owner: string;
  notes: string;
};

export type ReadyCheckItem = {
  id: string;
  label: string;
  /** Ticked by hand. What the study itself shows is worked out in `readyRows`. */
  done: boolean;
  notes: string;
};

export type PrepData = {
  scope: string;
  boundaries: string;
  operatingModes: string;
  objectives: string;
  psiChecklist: PrepPsiItem[];
  /** Read and change these through study/prior.ts. They are here so that saving the rest keeps them. */
  priorItems: PriorPhaItem[];
  /** Read and change these through study/study-details.ts, as with the prior items. */
  teamRoster: StudyMember[];
  teamTaken?: boolean;
  readyChecklist: ReadyCheckItem[];
};

export const DEFAULT_PSI_CHECKLIST: readonly Omit<PrepPsiItem, 'status' | 'refDoc' | 'owner' | 'notes'>[] = [
  { id: 'psi-pids', label: 'Up-to-date P&IDs (field-verified / redlined)' },
  { id: 'psi-pfds', label: 'Process Flow Diagrams (PFDs) & Heat/Material Balances' },
  { id: 'psi-sds', label: 'Chemical SDS, Reactivity & Toxicity Matrix' },
  { id: 'psi-relief', label: 'Relief System Design Basis & PSV Sizing Calculations' },
  { id: 'psi-equip', label: 'Equipment Datasheets, Design Pressures/Temps & Metallurgy' },
  { id: 'psi-ce', label: 'Cause & Effect Matrix, Interlock & Alarm Setpoint Lists' },
  { id: 'psi-sol', label: 'Safe Operating Limits & Consequences of Deviation' },
  { id: 'psi-sops', label: 'Standard Operating Procedures (SOPs) & Emergency Procedures' },
  { id: 'psi-plot', label: 'Plot Plan & Electrical Area Classification Drawings' },
];

export const DEFAULT_READY_CHECKLIST: readonly { id: string; label: string }[] = [
  { id: 'rdy-scope', label: 'Study scope written' },
  { id: 'rdy-nodes', label: 'Every node has a design intent and a P&ID' },
  { id: 'rdy-pids', label: 'P&ID drawings uploaded' },
  { id: 'rdy-matrix', label: 'Risk matrix, LOPA targets and worksheet columns agreed' },
  { id: 'rdy-team', label: 'Team confirmed, with Operations, Engineering and Safety' },
  { id: 'rdy-prior', label: 'Prior actions, incidents and MOCs collected for review' },
];

export function defaultPrepData(): PrepData {
  return {
    scope: '',
    boundaries: '',
    operatingModes: 'Normal operation, Startup, Normal shutdown, Emergency shutdown',
    objectives: '',
    psiChecklist: DEFAULT_PSI_CHECKLIST.map((item) => ({
      ...item,
      status: 'pending',
      refDoc: '',
      owner: '',
      notes: '',
    })),
    priorItems: [],
    teamRoster: [],
    readyChecklist: DEFAULT_READY_CHECKLIST.map((item) => ({
      ...item,
      done: false,
      notes: '',
    })),
  };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function parsePrepData(raw: string | undefined): PrepData {
  const base = defaultPrepData();
  if (!raw) return base;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (!p || typeof p !== 'object') return base;
    const isRec = (x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object');
    const psiChecklist: PrepPsiItem[] =
      Array.isArray(p.psiChecklist) && p.psiChecklist.length > 0
        ? p.psiChecklist
            .filter((x): x is Record<string, unknown> => isRec(x) && typeof x.label === 'string')
            .map((x): PrepPsiItem => ({
              id: str(x.id) || newId(),
              label: str(x.label).trim() || 'PSI document',
              status: x.status === 'ready' || x.status === 'gap' || x.status === 'na' ? x.status : 'pending',
              refDoc: str(x.refDoc),
              owner: str(x.owner),
              notes: str(x.notes),
            }))
        : base.psiChecklist;

    const readyChecklist: ReadyCheckItem[] =
      Array.isArray(p.readyChecklist) && p.readyChecklist.length > 0
        ? p.readyChecklist
            .filter((x): x is Record<string, unknown> => isRec(x) && typeof x.label === 'string')
            .map((x): ReadyCheckItem => ({
              id: str(x.id) || newId(),
              label: str(x.label).trim() || 'Gate item',
              done: Boolean(x.done),
              notes: str(x.notes),
            }))
        : base.readyChecklist;

    return {
      scope: str(p.scope),
      boundaries: str(p.boundaries),
      operatingModes: p.operatingModes !== undefined ? str(p.operatingModes) : base.operatingModes,
      objectives: str(p.objectives),
      psiChecklist,
      priorItems: parsePriorItems(p.priorItems),
      teamRoster: parseMembers(p.teamRoster),
      ...(p.teamTaken ? { teamTaken: true } : {}),
      readyChecklist,
    };
  } catch {
    return base;
  }
}

const cache = new WeakMap<Entry, PrepData>();

export function prepOf(entries: Entries): PrepData {
  const e = entries.get(PREP_ID);
  if (!e) return defaultPrepData();
  let parsed = cache.get(e);
  if (!parsed) {
    parsed = parsePrepData(e.detail);
    cache.set(e, parsed);
  }
  return parsed;
}

export const setPrepAction = (data: PrepData) => ({
  do: 'setSection' as const,
  section: PREP_SECTION,
  json: JSON.stringify(data),
});

/** One change to the prep record in `latest`. What the change does not name stays as it is there. */
export function editPrepAction(latest: Entries, edit: (prep: PrepData) => Partial<PrepData>) {
  const prep = prepOf(latest);
  return setPrepAction({ ...prep, ...edit(prep) });
}

const psiGapTitle = (item: PrepPsiItem) => `Missing PSI: ${item.label}`;

/** Is this item's gap on the parking lot? Gaps logged before they carried the item's id are known by their title. */
export const psiGapLogged = (log: SessionLogData, item: PrepPsiItem): boolean =>
  log.parkingLot.some((p) => (p.psiItemId ? p.psiItemId === item.id : p.category === 'psi-gap' && p.title === psiGapTitle(item)));

/** Puts a PSI item's gap on the parking lot, once. */
export function logPsiGapAction(latest: Entries, id: string) {
  const item = prepOf(latest).psiChecklist.find((x) => x.id === id), log = sessionsOf(latest);
  if (!item || psiGapLogged(log, item)) return null;
  return setSessionsAction(
    addParkingLotItem(log, {
      category: 'psi-gap',
      title: psiGapTitle(item),
      detail: item.refDoc ? `Reference: ${item.refDoc}` : 'Flagged during Pre-PHA preparation.',
      owner: item.owner,
      psiItemId: item.id,
    }),
  );
}

/** One line of the ready checklist. Only a check the study can answer has words for what is missing. */
export type ReadyRow = {
  id: string;
  label: string;
  /** `study`: the study shows it is ready. `hand`: someone ticked it. */
  ready: 'study' | 'hand' | null;
  /** What the study still lacks, '' when nothing, null when the study cannot tell. */
  missing: string | null;
};

const NEEDED: readonly [AttendeeDiscipline, string][] = [['Operations', 'Operations'], ['Engineering', 'Engineering'], ['EHS/Safety', 'Safety']];
const listed = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0] ?? '');

type Counted = Pick<PrepReadiness, 'nodeCount' | 'nodesWithIntent' | 'nodesWithPidRef' | 'pidDocCount'>;

/** The checks that the study can answer, each with what is missing. */
function missingIn(prep: PrepData, team: StudyMember[], n: Counted): Record<string, string> {
  const without = (count: number, what: string) => (count ? [`${count} of ${n.nodeCount} ${n.nodeCount === 1 ? 'node has' : 'nodes have'} no ${what}`] : []);
  const absent = NEEDED.filter(([d]) => !team.some((m) => m.confirmed && m.discipline === d)).map(([, name]) => name);
  return {
    'rdy-scope': prep.scope.trim() ? '' : 'No scope written yet',
    'rdy-nodes': n.nodeCount
      ? [...without(n.nodeCount - n.nodesWithIntent, 'design intent'), ...without(n.nodeCount - n.nodesWithPidRef, 'P&ID')].join('; ')
      : 'No nodes yet',
    'rdy-pids': n.pidDocCount ? '' : 'No drawings uploaded yet',
    'rdy-team': !team.length ? 'No one on the team list yet' : absent.length ? `No confirmed person from ${listed(absent)}` : '',
  };
}

function readyRows(prep: PrepData, missing: Record<string, string>): ReadyRow[] {
  return prep.readyChecklist.map(({ id, label, done }) => {
    const lacks = missing[id] ?? null;
    return {
      id,
      // Studies keep the words of the day they were made. A check that is worked out says what it checks now.
      label: lacks === null ? label : DEFAULT_READY_CHECKLIST.find((x) => x.id === id)!.label,
      ready: lacks === '' ? 'study' : done ? 'hand' : null,
      missing: lacks,
    };
  });
}

/** Ticks one line of the ready checklist by hand, or takes that tick away. */
export const markReadyAction = (latest: Entries, id: string, done: boolean) =>
  editPrepAction(latest, (p) => ({ readyChecklist: p.readyChecklist.map((x) => (x.id === id ? { ...x, done } : x)) }));

export type PrepReadiness = {
  nodeCount: number;
  nodesWithIntent: number;
  nodesWithPidRef: number;
  pidDocCount: number;
  psiReady: number;
  psiGaps: number;
  psiTotal: number;
  teamConfirmed: number;
  teamTotal: number;
  priorOpen: number;
  ready: ReadyRow[];
  readyDone: number;
  readyTotal: number;
  percent: number;
};

export function computePrepReadiness(
  prep: PrepData,
  entries: Entries,
  pidData?: PidStudioData,
  hazop?: HazopSetup,
): PrepReadiness {
  const nodes: Entry[] = [];
  for (const e of entries.values()) {
    if (e.kind === 'node') nodes.push(e);
  }
  let nodesWithIntent = 0;
  for (const n of nodes) if (n.detail.trim().length > 0) nodesWithIntent++;
  const nodesWithPidRef = nodesWithDrawing(entries, nodes, pidData, hazop).size;

  const psiApplicable = prep.psiChecklist.filter((i) => i.status !== 'na');
  const psiReady = psiApplicable.filter((i) => i.status === 'ready').length;
  const psiGaps = psiApplicable.filter((i) => i.status === 'gap').length;
  const team = teamOf(entries);
  const teamConfirmed = team.filter((m) => m.confirmed).length;
  const priorOpen = priorRows(entries).filter((row) => !isPriorClosed(row)).length;
  const pidDocCount = pidData?.documents.length ?? 0;
  const ready = readyRows(prep, missingIn(prep, team, { nodeCount: nodes.length, nodesWithIntent, nodesWithPidRef, pidDocCount }));
  const readyDone = ready.filter((r) => r.ready).length;
  const readyTotal = ready.length;
  const percent = readyTotal > 0 ? Math.round((readyDone / readyTotal) * 100) : 0;

  return {
    nodeCount: nodes.length,
    nodesWithIntent,
    nodesWithPidRef,
    pidDocCount,
    psiReady,
    psiGaps,
    psiTotal: psiApplicable.length,
    teamConfirmed,
    teamTotal: team.length,
    priorOpen,
    ready,
    readyDone,
    readyTotal,
    percent,
  };
}
