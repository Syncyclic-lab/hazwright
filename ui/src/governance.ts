// Workshop Governance Pack: parking lot, team roster, sessions & attendance matrix,
// P&ID drawing register, and regulatory compliance checklists.
// Pure logic (no React, no Tauri), so it is easy to test and matches the planned
// Rust `setup:governance` record in `crates/hazwright-core/src/governance.rs`.
import { newId } from './columns';
import type { Entries, Entry } from './model';

/** Record id in the study database (matches `setup:<name>` in `setup.rs`). */
export const GOVERNANCE_ID = 'setup:governance';
export const GOVERNANCE_NAME = 'governance';

// ---- Parking Lot ----

export type ParkingCategory = 'question' | 'data-needed' | 'action' | 'follow-up';
export type ParkingStatus = 'open' | 'resolved' | 'promoted';

export const PARKING_CATEGORIES: ParkingCategory[] = ['question', 'data-needed', 'action', 'follow-up'];
export const PARKING_STATUSES: ParkingStatus[] = ['open', 'resolved', 'promoted'];

export const PARKING_CATEGORY_LABELS: Record<ParkingCategory, string> = {
  question: 'Question',
  'data-needed': 'Data needed',
  action: 'Action',
  'follow-up': 'Follow-up',
};

export const PARKING_STATUS_LABELS: Record<ParkingStatus, string> = {
  open: 'Open',
  resolved: 'Resolved',
  promoted: 'Promoted',
};

export type ParkingItem = {
  id: string;
  text: string;
  category: ParkingCategory;
  nodeId?: string;
  deviationId?: string;
  owner: string;
  status: ParkingStatus;
  resolution: string;
  createdAt: string;
  promotedItemId?: string;
};

// ---- Team & Sessions ----

export type TeamMember = {
  id: string;
  name: string;
  role: string;
  discipline: string;
  company: string;
  email: string;
};

export type Session = {
  id: string;
  date: string;
  label: string;
  notes: string;
  attendeeIds: string[];
};

// ---- Drawings / P&IDs ----

export type Drawing = {
  id: string;
  number: string;
  title: string;
  revision: string;
  date: string;
  nodeIds: string[];
};

// ---- Compliance Checklists ----

export type ChecklistStatus = 'unanswered' | 'yes' | 'no' | 'na';

export const CHECKLIST_STATUSES: ChecklistStatus[] = ['unanswered', 'yes', 'no', 'na'];

export const CHECKLIST_STATUS_LABELS: Record<ChecklistStatus, string> = {
  unanswered: 'Unanswered',
  yes: 'Yes',
  no: 'No',
  na: 'N/A',
};

export type ChecklistQuestion = {
  id: string;
  prompt: string;
  status: ChecklistStatus;
  notes: string;
  recommendationText?: string;
};

export type Checklist = {
  id: string;
  title: string;
  description: string;
  questions: ChecklistQuestion[];
};

// ---- Root governance document ----

export type GovernanceData = {
  parkingLot: ParkingItem[];
  members: TeamMember[];
  sessions: Session[];
  drawings: Drawing[];
  checklists: Checklist[];
};

// ---- Edits (maps 1:1 to Rust `GovernanceEdit` with camelCase `change` tag) ----

export type ParkingItemPatch = Partial<
  Omit<ParkingItem, 'id' | 'nodeId' | 'deviationId' | 'promotedItemId'>
> & {
  nodeId?: string | null;
  deviationId?: string | null;
  promotedItemId?: string | null;
};

export type ChecklistQuestionPatch = Partial<Omit<ChecklistQuestion, 'id' | 'recommendationText'>> & {
  recommendationText?: string | null;
};

export type GovernanceEdit =
  | { change: 'addParkingItem'; item: ParkingItem }
  | { change: 'updateParkingItem'; id: string; patch: ParkingItemPatch }
  | { change: 'removeParkingItem'; id: string }
  | { change: 'markPromoted'; id: string; promotedItemId?: string; resolution?: string }
  | { change: 'addMember'; member: TeamMember }
  | { change: 'updateMember'; id: string; patch: Partial<Omit<TeamMember, 'id'>> }
  | { change: 'removeMember'; id: string }
  | { change: 'addSession'; session: Session }
  | { change: 'updateSession'; id: string; patch: Partial<Omit<Session, 'id'>> }
  | { change: 'removeSession'; id: string }
  | { change: 'setAttendance'; sessionId: string; memberId: string; present: boolean }
  | { change: 'addDrawing'; drawing: Drawing }
  | { change: 'updateDrawing'; id: string; patch: Partial<Omit<Drawing, 'id'>> }
  | { change: 'removeDrawing'; id: string }
  | { change: 'setDrawingNode'; drawingId: string; nodeId: string; linked: boolean }
  | { change: 'addChecklist'; checklist: Checklist }
  | { change: 'removeChecklist'; id: string }
  | { change: 'addChecklistQuestion'; checklistId: string; question: ChecklistQuestion }
  | {
      change: 'updateChecklistQuestion';
      checklistId: string;
      questionId: string;
      patch: ChecklistQuestionPatch;
    }
  | { change: 'removeChecklistQuestion'; checklistId: string; questionId: string }
  | { change: 'replace'; data: GovernanceData };

// ---- OSHA 1910.119(e)-style seeded checklists ----

const q = (id: string, prompt: string): ChecklistQuestion => ({
  id,
  prompt,
  status: 'unanswered',
  notes: '',
});

export const DEFAULT_CHECKLISTS: Checklist[] = [
  {
    id: 'human-factors',
    title: 'Human Factors',
    description: 'OSHA 1910.119(e)(3)(vi) — Operator interface, procedures, fatigue, and error-likely situations.',
    questions: [
      q('hf-1', 'Are critical instruments, controls, and emergency valves accessible, clearly labeled, and unambiguous?'),
      q('hf-2', 'Are alarms prioritized and manageable during abnormal operating conditions without flooding the operator?'),
      q('hf-3', 'Are written operating procedures current, clear, and consistent with actual field practice and normal/emergency modes?'),
      q('hf-4', 'Are shift handovers, maintenance lockouts, and temporary bypasses documented and communicated reliably?'),
      q('hf-5', 'Have staffing levels, fatigue, and task complexity been considered for high-consequence responses?'),
      q('hf-6', 'Are operators trained and periodically refreshed on abnormal situations and emergency shutdown actions?'),
    ],
  },
  {
    id: 'facility-siting',
    title: 'Facility Siting',
    description: 'OSHA 1910.119(e)(3)(v) — Layout, occupied buildings, spacing, containment, and emergency egress.',
    questions: [
      q('fs-1', 'Are control rooms, offices, and other occupied buildings evaluated for blast, thermal, and toxic exposure risks?'),
      q('fs-2', 'Is equipment spacing adequate for safe maintenance, firefighting, and prevention of domino/escalation events?'),
      q('fs-3', 'Do relief valves, vents, and flare discharges terminate in safe locations away from personnel and ignition sources?'),
      q('fs-4', 'Are dikes, secondary containment, and process drainage sized and maintained to contain credible spills?'),
      q('fs-5', 'Are electrical area classifications and ignition-source controls appropriate for the hazardous materials present?'),
      q('fs-6', 'Are emergency escape routes, muster points, and safety showers/eyewashes unobstructed and clearly marked?'),
    ],
  },
  {
    id: 'previous-incidents',
    title: 'Previous Incidents',
    description: 'OSHA 1910.119(e)(3)(ii) — Identification of prior incidents with potential for catastrophic consequences.',
    questions: [
      q('pi-1', 'Have all process safety incidents and near-misses in this unit since the last PHA been reviewed by the team?'),
      q('pi-2', 'Have relevant incidents at sister facilities or similar processes in industry been reviewed for applicability?'),
      q('pi-3', 'Are corrective actions from prior incident investigations closed, verified, and sustained in the field?'),
      q('pi-4', 'Have recurring equipment failures, leaks, or spurious trips been captured in the HAZOP scenarios?'),
      q('pi-5', 'Have any open or overdue recommendations from the previous PHA or revalidation been tracked and addressed?'),
    ],
  },
];

function cloneChecklist(c: Checklist): Checklist {
  return {
    ...c,
    questions: c.questions.map((question) => ({ ...question })),
  };
}

/** Returns a fresh deep-copied default governance document. */
export function createDefaultGovernance(): GovernanceData {
  return {
    parkingLot: [],
    members: [],
    sessions: [],
    drawings: [],
    checklists: DEFAULT_CHECKLISTS.map(cloneChecklist),
  };
}

/** Default empty governance state seeded with OSHA 1910.119(e) checklists. */
export const DEFAULT_GOVERNANCE: GovernanceData = createDefaultGovernance();

// ---- Normalization & reading ----

function uniqueStrings(ids: string[]): string[] {
  return Array.from(new Set(ids));
}

function normalizeGovernance(raw: Partial<GovernanceData> | null | undefined): GovernanceData {
  if (!raw || typeof raw !== 'object') return createDefaultGovernance();
  return {
    parkingLot: Array.isArray(raw.parkingLot) ? raw.parkingLot.map((item) => ({ ...item })) : [],
    members: Array.isArray(raw.members) ? raw.members.map((m) => ({ ...m })) : [],
    sessions: Array.isArray(raw.sessions)
      ? raw.sessions.map((s) => ({ ...s, attendeeIds: Array.isArray(s.attendeeIds) ? uniqueStrings(s.attendeeIds) : [] }))
      : [],
    drawings: Array.isArray(raw.drawings)
      ? raw.drawings.map((d) => ({ ...d, nodeIds: Array.isArray(d.nodeIds) ? uniqueStrings(d.nodeIds) : [] }))
      : [],
    checklists: Array.isArray(raw.checklists)
      ? raw.checklists.map((c) => ({
          ...c,
          questions: Array.isArray(c.questions) ? c.questions.map((question) => ({ ...question })) : [],
        }))
      : DEFAULT_CHECKLISTS.map(cloneChecklist),
  };
}

/** Parses a JSON string into a normalized `GovernanceData` object. */
export function parseGovernance(json: string): GovernanceData {
  if (!json.trim()) return createDefaultGovernance();
  return normalizeGovernance(JSON.parse(json) as Partial<GovernanceData>);
}

const cache = new WeakMap<Entry, GovernanceData>();

/**
 * Reads governance data from `setup:governance`, cached per Entry object.
 * Falls back to `DEFAULT_GOVERNANCE` when the study does not yet hold the record.
 */
export function governanceOf(entries: Entries): GovernanceData {
  const entry = entries.get(GOVERNANCE_ID);
  if (!entry) return DEFAULT_GOVERNANCE;
  let data = cache.get(entry);
  if (!data) {
    try {
      data = parseGovernance(entry.detail);
    } catch {
      data = createDefaultGovernance();
    }
    cache.set(entry, data);
  }
  return data;
}

// ---- Factory helpers ----

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function newParkingItem(
  fields: Pick<ParkingItem, 'text'> & Partial<Omit<ParkingItem, 'text'>>,
): ParkingItem {
  return {
    id: fields.id ?? newId(),
    text: fields.text.trim(),
    category: fields.category ?? 'question',
    ...(fields.nodeId ? { nodeId: fields.nodeId } : {}),
    ...(fields.deviationId ? { deviationId: fields.deviationId } : {}),
    owner: fields.owner?.trim() ?? '',
    status: fields.status ?? 'open',
    resolution: fields.resolution ?? '',
    createdAt: fields.createdAt ?? todayIsoDate(),
    ...(fields.promotedItemId ? { promotedItemId: fields.promotedItemId } : {}),
  };
}

export function newTeamMember(
  fields: Pick<TeamMember, 'name'> & Partial<Omit<TeamMember, 'name'>>,
): TeamMember {
  return {
    id: fields.id ?? newId(),
    name: fields.name.trim(),
    role: fields.role?.trim() ?? '',
    discipline: fields.discipline?.trim() ?? '',
    company: fields.company?.trim() ?? '',
    email: fields.email?.trim() ?? '',
  };
}

export function newSession(
  fields: Partial<Session> = {},
): Session {
  return {
    id: fields.id ?? newId(),
    date: fields.date ?? todayIsoDate(),
    label: fields.label?.trim() ?? '',
    notes: fields.notes ?? '',
    attendeeIds: fields.attendeeIds ? uniqueStrings(fields.attendeeIds) : [],
  };
}

export function newDrawing(
  fields: Pick<Drawing, 'number'> & Partial<Omit<Drawing, 'number'>>,
): Drawing {
  return {
    id: fields.id ?? newId(),
    number: fields.number.trim(),
    title: fields.title?.trim() ?? '',
    revision: fields.revision?.trim() ?? '',
    date: fields.date ?? '',
    nodeIds: fields.nodeIds ? uniqueStrings(fields.nodeIds) : [],
  };
}

export function newChecklist(
  fields: Pick<Checklist, 'title'> & Partial<Omit<Checklist, 'title'>>,
): Checklist {
  return {
    id: fields.id ?? newId(),
    title: fields.title.trim(),
    description: fields.description?.trim() ?? '',
    questions: fields.questions ? fields.questions.map((question) => ({ ...question })) : [],
  };
}

export function newChecklistQuestion(
  fields: Pick<ChecklistQuestion, 'prompt'> & Partial<Omit<ChecklistQuestion, 'prompt'>>,
): ChecklistQuestion {
  return {
    id: fields.id ?? newId(),
    prompt: fields.prompt.trim(),
    status: fields.status ?? 'unanswered',
    notes: fields.notes ?? '',
    ...(fields.recommendationText !== undefined ? { recommendationText: fields.recommendationText } : {}),
  };
}

// ---- Pure reducer ----

function toggleId(ids: string[], id: string, include: boolean): string[] {
  const without = ids.filter((existing) => existing !== id);
  return include ? [...without, id] : without;
}

/**
 * Applies one edit to `GovernanceData` without mutating the input.
 * Unknown IDs are ignored gracefully so stale edits never throw.
 */
export function applyGovernanceEdit(data: GovernanceData, edit: GovernanceEdit): GovernanceData {
  switch (edit.change) {
    case 'addParkingItem':
      return {
        ...data,
        parkingLot: [...data.parkingLot, { ...edit.item }],
      };

    case 'updateParkingItem':
      return {
        ...data,
        parkingLot: data.parkingLot.map((item) => {
          if (item.id !== edit.id) return item;
          const { nodeId, deviationId, promotedItemId, ...rest } = edit.patch;
          const next: ParkingItem = { ...item, ...rest, id: item.id };
          if (nodeId === null || (nodeId === undefined && 'nodeId' in edit.patch)) delete next.nodeId;
          else if (nodeId !== undefined) next.nodeId = nodeId;
          if (deviationId === null || (deviationId === undefined && 'deviationId' in edit.patch)) {
            delete next.deviationId;
          } else if (deviationId !== undefined) {
            next.deviationId = deviationId;
          }
          if (promotedItemId === null || (promotedItemId === undefined && 'promotedItemId' in edit.patch)) {
            delete next.promotedItemId;
          } else if (promotedItemId !== undefined) {
            next.promotedItemId = promotedItemId;
          }
          return next;
        }),
      };

    case 'removeParkingItem':
      return {
        ...data,
        parkingLot: data.parkingLot.filter((item) => item.id !== edit.id),
      };

    case 'markPromoted':
      return {
        ...data,
        parkingLot: data.parkingLot.map((item) => {
          if (item.id !== edit.id) return item;
          const next: ParkingItem = {
            ...item,
            status: 'promoted',
            resolution: edit.resolution ?? (item.resolution || 'Promoted to recommendation'),
          };
          if (edit.promotedItemId) next.promotedItemId = edit.promotedItemId;
          return next;
        }),
      };

    case 'addMember':
      return {
        ...data,
        members: [...data.members, { ...edit.member }],
      };

    case 'updateMember':
      return {
        ...data,
        members: data.members.map((m) => (m.id === edit.id ? { ...m, ...edit.patch, id: m.id } : m)),
      };

    case 'removeMember':
      return {
        ...data,
        members: data.members.filter((m) => m.id !== edit.id),
        sessions: data.sessions.map((s) =>
          s.attendeeIds.includes(edit.id)
            ? { ...s, attendeeIds: s.attendeeIds.filter((id) => id !== edit.id) }
            : s,
        ),
      };

    case 'addSession':
      return {
        ...data,
        sessions: [...data.sessions, { ...edit.session, attendeeIds: uniqueStrings(edit.session.attendeeIds) }],
      };

    case 'updateSession':
      return {
        ...data,
        sessions: data.sessions.map((s) =>
          s.id === edit.id
            ? {
                ...s,
                ...edit.patch,
                id: s.id,
                attendeeIds: edit.patch.attendeeIds ? uniqueStrings(edit.patch.attendeeIds) : s.attendeeIds,
              }
            : s,
        ),
      };

    case 'removeSession':
      return {
        ...data,
        sessions: data.sessions.filter((s) => s.id !== edit.id),
      };

    case 'setAttendance': {
      const memberExists = data.members.some((m) => m.id === edit.memberId);
      if (edit.present && !memberExists) return data;
      return {
        ...data,
        sessions: data.sessions.map((s) =>
          s.id === edit.sessionId
            ? { ...s, attendeeIds: toggleId(s.attendeeIds, edit.memberId, edit.present) }
            : s,
        ),
      };
    }

    case 'addDrawing':
      return {
        ...data,
        drawings: [...data.drawings, { ...edit.drawing, nodeIds: uniqueStrings(edit.drawing.nodeIds) }],
      };

    case 'updateDrawing':
      return {
        ...data,
        drawings: data.drawings.map((d) =>
          d.id === edit.id
            ? {
                ...d,
                ...edit.patch,
                id: d.id,
                nodeIds: edit.patch.nodeIds ? uniqueStrings(edit.patch.nodeIds) : d.nodeIds,
              }
            : d,
        ),
      };

    case 'removeDrawing':
      return {
        ...data,
        drawings: data.drawings.filter((d) => d.id !== edit.id),
      };

    case 'setDrawingNode':
      return {
        ...data,
        drawings: data.drawings.map((d) =>
          d.id === edit.drawingId
            ? { ...d, nodeIds: toggleId(d.nodeIds, edit.nodeId, edit.linked) }
            : d,
        ),
      };

    case 'addChecklist':
      return {
        ...data,
        checklists: [...data.checklists, cloneChecklist(edit.checklist)],
      };

    case 'removeChecklist':
      return {
        ...data,
        checklists: data.checklists.filter((c) => c.id !== edit.id),
      };

    case 'addChecklistQuestion':
      return {
        ...data,
        checklists: data.checklists.map((c) =>
          c.id === edit.checklistId ? { ...c, questions: [...c.questions, { ...edit.question }] } : c,
        ),
      };

    case 'updateChecklistQuestion':
      return {
        ...data,
        checklists: data.checklists.map((c) =>
          c.id !== edit.checklistId
            ? c
            : {
                ...c,
                questions: c.questions.map((question) => {
                  if (question.id !== edit.questionId) return question;
                  const { recommendationText, ...rest } = edit.patch;
                  const next: ChecklistQuestion = { ...question, ...rest, id: question.id };
                  if (
                    recommendationText === null ||
                    (recommendationText === undefined && 'recommendationText' in edit.patch)
                  ) {
                    delete next.recommendationText;
                  } else if (recommendationText !== undefined) {
                    next.recommendationText = recommendationText;
                  }
                  return next;
                }),
              },
        ),
      };

    case 'removeChecklistQuestion':
      return {
        ...data,
        checklists: data.checklists.map((c) =>
          c.id === edit.checklistId
            ? { ...c, questions: c.questions.filter((question) => question.id !== edit.questionId) }
            : c,
        ),
      };

    case 'replace':
      return normalizeGovernance(edit.data);
  }
}

// ---- Derived read helpers ----

/** Count of parking lot items that are still open. */
export function openParkingCount(data: GovernanceData): number {
  let count = 0;
  for (const item of data.parkingLot) {
    if (item.status === 'open') count++;
  }
  return count;
}

export type AttendanceMatrix = {
  members: TeamMember[];
  sessions: Session[];
  /** `cells[memberId][sessionId]` is true when the member attended that session. */
  cells: Record<string, Record<string, boolean>>;
  /** Total sessions attended per member (only counting existing sessions). */
  memberTotals: Record<string, number>;
  /** Total members present per session (only counting existing members). */
  sessionTotals: Record<string, number>;
  isPresent: (memberId: string, sessionId: string) => boolean;
};

/** Builds a team × session attendance matrix with row and column totals. */
export function attendanceMatrix(data: GovernanceData): AttendanceMatrix {
  const memberIds = new Set(data.members.map((m) => m.id));
  const cells: Record<string, Record<string, boolean>> = {};
  const memberTotals: Record<string, number> = {};
  const sessionTotals: Record<string, number> = {};

  for (const member of data.members) {
    cells[member.id] = {};
    memberTotals[member.id] = 0;
  }

  for (const session of data.sessions) {
    let presentCount = 0;
    const seenInSession = new Set(session.attendeeIds);
    for (const memberId of seenInSession) {
      if (!memberIds.has(memberId)) continue;
      cells[memberId]![session.id] = true;
      memberTotals[memberId] = (memberTotals[memberId] ?? 0) + 1;
      presentCount++;
    }
    sessionTotals[session.id] = presentCount;
    for (const member of data.members) {
      if (cells[member.id]![session.id] === undefined) {
        cells[member.id]![session.id] = false;
      }
    }
  }

  return {
    members: data.members,
    sessions: data.sessions,
    cells,
    memberTotals,
    sessionTotals,
    isPresent: (memberId, sessionId) => cells[memberId]?.[sessionId] ?? false,
  };
}

export type ChecklistCounts = {
  id: string;
  title: string;
  total: number;
  answered: number;
  unanswered: number;
  yes: number;
  no: number;
  na: number;
  withNotes: number;
  withRecommendations: number;
  percentComplete: number;
};

export type ChecklistSummary = {
  total: number;
  answered: number;
  unanswered: number;
  yes: number;
  no: number;
  na: number;
  withNotes: number;
  withRecommendations: number;
  percentComplete: number;
  byChecklist: Record<string, ChecklistCounts>;
};

function summarizeChecklist(checklist: Checklist): ChecklistCounts {
  let unanswered = 0;
  let yes = 0;
  let no = 0;
  let na = 0;
  let withNotes = 0;
  let withRecommendations = 0;
  for (const question of checklist.questions) {
    if (question.status === 'yes') yes++;
    else if (question.status === 'no') no++;
    else if (question.status === 'na') na++;
    else unanswered++;
    if (question.notes.trim()) withNotes++;
    if (question.recommendationText?.trim()) withRecommendations++;
  }
  const total = checklist.questions.length;
  const answered = total - unanswered;
  return {
    id: checklist.id,
    title: checklist.title,
    total,
    answered,
    unanswered,
    yes,
    no,
    na,
    withNotes,
    withRecommendations,
    percentComplete: total === 0 ? 0 : Math.round((answered / total) * 100),
  };
}

/** Computes overall and per-checklist completion and status counts. */
export function checklistSummary(data: GovernanceData): ChecklistSummary {
  const byChecklist: Record<string, ChecklistCounts> = {};
  let total = 0;
  let unanswered = 0;
  let yes = 0;
  let no = 0;
  let na = 0;
  let withNotes = 0;
  let withRecommendations = 0;

  for (const checklist of data.checklists) {
    const counts = summarizeChecklist(checklist);
    byChecklist[checklist.id] = counts;
    total += counts.total;
    unanswered += counts.unanswered;
    yes += counts.yes;
    no += counts.no;
    na += counts.na;
    withNotes += counts.withNotes;
    withRecommendations += counts.withRecommendations;
  }

  const answered = total - unanswered;
  return {
    total,
    answered,
    unanswered,
    yes,
    no,
    na,
    withNotes,
    withRecommendations,
    percentComplete: total === 0 ? 0 : Math.round((answered / total) * 100),
    byChecklist,
  };
}

/** Maps each node ID to the drawings assigned to it (deduplicated per node). */
export function drawingByNode(data: GovernanceData): Map<string, Drawing[]> {
  const map = new Map<string, Drawing[]>();
  for (const drawing of data.drawings) {
    const uniqueNodeIds = new Set(drawing.nodeIds);
    for (const nodeId of uniqueNodeIds) {
      const list = map.get(nodeId);
      if (list) list.push(drawing);
      else map.set(nodeId, [drawing]);
    }
  }
  return map;
}
