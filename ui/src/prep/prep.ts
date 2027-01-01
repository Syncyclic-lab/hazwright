// Pre-PHA Preparation workspace data model, OSHA 1910.119 PSI checklist, and readiness summary (Gate 5 A23).
import { newId, type Column } from '../study/columns';
import type { HazopSetup } from '../study/hazop';
import type { Entries, Entry } from '../study/model';
import type { PidStudioData } from '../pid/pid-studio';
import { addParkingLotItem, sessionsOf, setSessionsAction, type AttendeeDiscipline, type SessionLogData } from '../study/session-log';

export const PREP_ID = 'setup:prep';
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

export type PriorItemKind = 'action' | 'incident' | 'moc';
export type PriorItemStatus = 'open' | 'verify' | 'closed';

export type PriorPhaItem = {
  id: string;
  kind: PriorItemKind;
  refCode: string;
  summary: string;
  status: PriorItemStatus;
  linkedNodeId?: string;
};

export type PrepTeamMember = {
  id: string;
  name: string;
  role: string;
  discipline: AttendeeDiscipline;
  company: string;
  confirmed: boolean;
};

export type ReadyCheckItem = {
  id: string;
  label: string;
  done: boolean;
  notes: string;
};

export type PrepData = {
  scope: string;
  boundaries: string;
  operatingModes: string;
  objectives: string;
  psiChecklist: PrepPsiItem[];
  priorItems: PriorPhaItem[];
  teamRoster: PrepTeamMember[];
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
  { id: 'rdy-scope', label: 'Study scope, battery limits, and objectives agreed' },
  { id: 'rdy-nodes', label: 'Nodes defined with design intent, operating conditions, and P&IDs' },
  { id: 'rdy-pids', label: 'P&IDs uploaded and marked up by node' },
  { id: 'rdy-matrix', label: 'Risk Matrix, LOPA targets, and worksheet columns finalized' },
  { id: 'rdy-team', label: 'Multidisciplinary PHA team confirmed (Ops, Eng, Safety, Scribe)' },
  { id: 'rdy-prior', label: 'Prior PHA actions, incidents, and MOCs compiled for review' },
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

    const priorItems: PriorPhaItem[] = Array.isArray(p.priorItems)
      ? p.priorItems
          .filter((x): x is Record<string, unknown> => isRec(x) && typeof x.summary === 'string')
          .map((x): PriorPhaItem => ({
            id: str(x.id) || newId(),
            kind: x.kind === 'incident' || x.kind === 'moc' ? x.kind : 'action',
            refCode: str(x.refCode),
            summary: str(x.summary).trim(),
            status: x.status === 'closed' || x.status === 'verify' ? x.status : 'open',
            ...(str(x.linkedNodeId) ? { linkedNodeId: str(x.linkedNodeId) } : {}),
          }))
          .filter((x) => x.summary.length > 0)
      : [];

    const teamRoster: PrepTeamMember[] = Array.isArray(p.teamRoster)
      ? p.teamRoster
          .filter((x): x is Record<string, unknown> => isRec(x) && typeof x.name === 'string')
          .map((x): PrepTeamMember => ({
            id: str(x.id) || newId(),
            name: str(x.name).trim(),
            role: str(x.role),
            discipline: (str(x.discipline) as AttendeeDiscipline) || 'Engineering',
            company: str(x.company),
            confirmed: Boolean(x.confirmed),
          }))
          .filter((x) => x.name.length > 0)
      : [];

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
      priorItems,
      teamRoster,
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

export const PREP_NODE_PID_KEY = 'prep.pids';
export const PREP_NODE_CONDITIONS_KEY = 'prep.conditions';

/**
 * Finds the study's real node field corresponding to Prep Work's P&ID Drawings or Design Conditions column (H5).
 * Matches id `drawing` or a name containing "drawing" / "P&ID" for drawings, and a name containing "condition" for conditions.
 */
export function prepNodeField(setup: HazopSetup, kind: 'drawing' | 'conditions'): Column | undefined {
  const fields = setup.nodeFields ?? [];
  if (kind === 'drawing') {
    return (
      fields.find((f) => f.id === 'drawing') ??
      fields.find((f) => /drawing|p&id|\bpid\b/i.test(f.name))
    );
  }
  return (
    fields.find((f) => f.id === 'conditions') ??
    fields.find((f) => /condition/i.test(f.name))
  );
}

/** Reads a node's drawing or conditions value from the real `col.<id>` field, falling back to legacy `prep.*` when empty. */
export function readPrepNodeValue(node: Entry, setup: HazopSetup, kind: 'drawing' | 'conditions'): string {
  const field = prepNodeField(setup, kind);
  const realVal = field ? (node.values[`col.${field.id}`] ?? '') : '';
  if (realVal.trim().length > 0) return realVal;
  return node.values[kind === 'drawing' ? PREP_NODE_PID_KEY : PREP_NODE_CONDITIONS_KEY] ?? '';
}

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
  const markedNodeIds = new Set<string>();
  if (pidData) {
    for (const m of pidData.markups) if (m.nodeId) markedNodeIds.add(m.nodeId);
    for (const p of pidData.pins) if (p.nodeId) markedNodeIds.add(p.nodeId);
  }

  const drawingField = hazop ? prepNodeField(hazop, 'drawing') : undefined;
  let nodesWithIntent = 0;
  let nodesWithPidRef = 0;
  for (const n of nodes) {
    if (n.detail.trim().length > 0) nodesWithIntent++;
    const hasPidVal =
      Boolean(drawingField && n.values[`col.${drawingField.id}`]?.trim()) ||
      Boolean(n.values[PREP_NODE_PID_KEY]?.trim()) ||
      Object.entries(n.values).some(([k, v]) => /pid|drawing|dwg/i.test(k) && v.trim().length > 0);
    if (hasPidVal || markedNodeIds.has(n.id)) nodesWithPidRef++;
  }

  const psiApplicable = prep.psiChecklist.filter((i) => i.status !== 'na');
  const psiReady = psiApplicable.filter((i) => i.status === 'ready').length;
  const psiGaps = psiApplicable.filter((i) => i.status === 'gap').length;
  const teamConfirmed = prep.teamRoster.filter((m) => m.confirmed).length;
  const priorOpen = prep.priorItems.filter((i) => i.status !== 'closed').length;
  const readyDone = prep.readyChecklist.filter((i) => i.done).length;
  const readyTotal = prep.readyChecklist.length;
  const percent = readyTotal > 0 ? Math.round((readyDone / readyTotal) * 100) : 0;

  return {
    nodeCount: nodes.length,
    nodesWithIntent,
    nodesWithPidRef,
    pidDocCount: pidData?.documents.length ?? 0,
    psiReady,
    psiGaps,
    psiTotal: psiApplicable.length,
    teamConfirmed,
    teamTotal: prep.teamRoster.length,
    priorOpen,
    readyDone,
    readyTotal,
    percent,
  };
}
