import { newId } from './columns';
import type { Entries } from './model';

export const GOVERNANCE_ID = 'setup:governance';
export const GOVERNANCE_NAME = 'governance';

export type ParkingCategory = 'question' | 'data-needed' | 'action' | 'follow-up';
export type ParkingStatus = 'open' | 'resolved' | 'promoted';
export const PARKING_CATEGORY_LABELS: Record<ParkingCategory, string> = { question: 'Question', 'data-needed': 'Data needed', action: 'Action', 'follow-up': 'Follow-up' };
export const PARKING_STATUS_LABELS: Record<ParkingStatus, string> = { open: 'Open', resolved: 'Resolved', promoted: 'Promoted' };
export const PARKING_CATEGORIES = Object.keys(PARKING_CATEGORY_LABELS) as ParkingCategory[];
export const PARKING_STATUSES = Object.keys(PARKING_STATUS_LABELS) as ParkingStatus[];

export type ParkingItem = { id: string; text: string; category: ParkingCategory; nodeId?: string; deviationId?: string; owner: string; status: ParkingStatus; resolution: string; createdAt: string; promotedItemId?: string };
export type TeamMember = { id: string; name: string; role: string; discipline: string; company: string; email: string };
export type Session = { id: string; date: string; label: string; notes: string; attendeeIds: string[] };
export type Drawing = { id: string; number: string; title: string; revision: string; date: string; nodeIds: string[] };

export type ChecklistStatus = 'unanswered' | 'yes' | 'no' | 'na';
export const CHECKLIST_STATUS_LABELS: Record<ChecklistStatus, string> = { unanswered: 'Unanswered', yes: 'Yes', no: 'No', na: 'N/A' };
export const CHECKLIST_STATUSES = Object.keys(CHECKLIST_STATUS_LABELS) as ChecklistStatus[];

export type ChecklistQuestion = { id: string; prompt: string; status: ChecklistStatus; notes: string; recommendationText?: string };
export type Checklist = { id: string; title: string; description: string; questions: ChecklistQuestion[] };
export type GovernanceData = { parkingLot: ParkingItem[]; members: TeamMember[]; sessions: Session[]; drawings: Drawing[]; checklists: Checklist[] };

type NullPatch<T, K extends keyof T> = Partial<Omit<T, 'id' | K>> & { [P in K]?: T[P] | null };
type WithReq<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, K>>;
export type ParkingItemPatch = NullPatch<ParkingItem, 'nodeId' | 'deviationId' | 'promotedItemId'>;
export type ChecklistQuestionPatch = NullPatch<ChecklistQuestion, 'recommendationText'>;

export type GovernanceEdit =
  | { change: 'addParkingItem'; item: ParkingItem } | { change: 'updateParkingItem'; id: string; patch: ParkingItemPatch }
  | { change: 'removeParkingItem'; id: string } | { change: 'markPromoted'; id: string; promotedItemId?: string; resolution?: string }
  | { change: 'addMember'; member: TeamMember } | { change: 'updateMember'; id: string; patch: Partial<Omit<TeamMember, 'id'>> } | { change: 'removeMember'; id: string }
  | { change: 'addSession'; session: Session } | { change: 'updateSession'; id: string; patch: Partial<Omit<Session, 'id'>> } | { change: 'removeSession'; id: string }
  | { change: 'setAttendance'; sessionId: string; memberId: string; present: boolean }
  | { change: 'addDrawing'; drawing: Drawing } | { change: 'updateDrawing'; id: string; patch: Partial<Omit<Drawing, 'id'>> } | { change: 'removeDrawing'; id: string }
  | { change: 'setDrawingNode'; drawingId: string; nodeId: string; linked: boolean }
  | { change: 'addChecklist'; checklist: Checklist } | { change: 'removeChecklist'; id: string }
  | { change: 'addChecklistQuestion'; checklistId: string; question: ChecklistQuestion }
  | { change: 'updateChecklistQuestion'; checklistId: string; questionId: string; patch: ChecklistQuestionPatch }
  | { change: 'removeChecklistQuestion'; checklistId: string; questionId: string }
  | { change: 'replace'; data: GovernanceData };

const mkCl = (id: string, title: string, description: string, pfx: string, qs: string[]): Checklist => ({
  id, title, description, questions: qs.map((prompt, i) => ({ id: `${pfx}-${i + 1}`, prompt, status: 'unanswered', notes: '' })),
});

export const DEFAULT_CHECKLISTS: Checklist[] = [
  mkCl('human-factors', 'Human Factors', 'OSHA 1910.119(e)(3)(vi) — Operator interface, procedures, fatigue, and error-likely situations.', 'hf', [
    'Are critical instruments, controls, and emergency valves accessible, clearly labeled, and unambiguous?',
    'Are alarms prioritized and manageable during abnormal operating conditions without flooding the operator?',
    'Are written operating procedures current, clear, and consistent with actual field practice and normal/emergency modes?',
    'Are shift handovers, maintenance lockouts, and temporary bypasses documented and communicated reliably?',
    'Have staffing levels, fatigue, and task complexity been considered for high-consequence responses?',
    'Are operators trained and periodically refreshed on abnormal situations and emergency shutdown actions?',
  ]),
  mkCl('facility-siting', 'Facility Siting', 'OSHA 1910.119(e)(3)(v) — Layout, occupied buildings, spacing, containment, and emergency egress.', 'fs', [
    'Are control rooms, offices, and other occupied buildings evaluated for blast, thermal, and toxic exposure risks?',
    'Is equipment spacing adequate for safe maintenance, firefighting, and prevention of domino/escalation events?',
    'Do relief valves, vents, and flare discharges terminate in safe locations away from personnel and ignition sources?',
    'Are dikes, secondary containment, and process drainage sized and maintained to contain credible spills?',
    'Are electrical area classifications and ignition-source controls appropriate for the hazardous materials present?',
    'Are emergency escape routes, muster points, and safety showers/eyewashes unobstructed and clearly marked?',
  ]),
  mkCl('previous-incidents', 'Previous Incidents', 'OSHA 1910.119(e)(3)(ii) — Identification of prior incidents with potential for catastrophic consequences.', 'pi', [
    'Have all process safety incidents and near-misses in this unit since the last PHA been reviewed by the team?',
    'Have relevant incidents at sister facilities or similar processes in industry been reviewed for applicability?',
    'Are corrective actions from prior incident investigations closed, verified, and sustained in the field?',
    'Have recurring equipment failures, leaks, or spurious trips been captured in the HAZOP scenarios?',
    'Have any open or overdue recommendations from the previous PHA or revalidation been tracked and addressed?',
  ]),
];

const uniq = (xs: string[]) => [...new Set(xs)];
const arr = <T>(v: unknown, fn: (x: T) => T = (x) => ({ ...x })): T[] => (Array.isArray(v) ? (v as T[]).map(fn) : []);
const uArr = (v: unknown) => (Array.isArray(v) ? uniq(v as string[]) : []);
const tr = (s?: string) => (typeof s === 'string' ? s.trim() : '');
const idOf = (f: { id?: string }) => f.id ?? newId();
const cloneCl = (c: Checklist): Checklist => ({ ...c, questions: arr(c.questions) });
const mapId = <T extends { id: string }>(xs: T[], id: string, fn: (x: T) => T) => xs.map((x) => (x.id === id ? fn(x) : x));
const rmId = <T extends { id: string }>(xs: T[], id: string) => xs.filter((x) => x.id !== id);
const tog = (xs: string[], id: string, on: boolean) => { const r = xs.filter((x) => x !== id); return on ? [...r, id] : r; };

export const createDefaultGovernance = (): GovernanceData => ({ parkingLot: [], members: [], sessions: [], drawings: [], checklists: DEFAULT_CHECKLISTS.map(cloneCl) });
export const DEFAULT_GOVERNANCE: GovernanceData = createDefaultGovernance();

const normGov = (raw: Partial<GovernanceData> | null | undefined): GovernanceData =>
  !raw || typeof raw !== 'object' ? createDefaultGovernance() : {
    parkingLot: arr(raw.parkingLot), members: arr(raw.members),
    sessions: arr(raw.sessions, (s) => ({ ...s, attendeeIds: uArr(s.attendeeIds) })),
    drawings: arr(raw.drawings, (d) => ({ ...d, nodeIds: uArr(d.nodeIds) })),
    checklists: Array.isArray(raw.checklists) ? raw.checklists.map(cloneCl) : DEFAULT_CHECKLISTS.map(cloneCl),
  };

export const parseGovernance = (json: string): GovernanceData => json.trim() ? normGov(JSON.parse(json) as Partial<GovernanceData>) : createDefaultGovernance();

const cache = new WeakMap<object, { s: string; v: GovernanceData }>();
export function governanceOf(entries: Entries): GovernanceData {
  const e = entries.get(GOVERNANCE_ID);
  if (!e) return DEFAULT_GOVERNANCE;
  const c = cache.get(e);
  if (c && c.s === e.detail) return c.v;
  let v: GovernanceData;
  try { v = parseGovernance(e.detail); } catch { v = createDefaultGovernance(); }
  cache.set(e, { s: e.detail, v });
  return v;
}

export const todayIsoDate = (): string => new Date().toISOString().slice(0, 10);
export const newParkingItem = (f: WithReq<ParkingItem, 'text'>): ParkingItem => ({ id: idOf(f), text: tr(f.text), category: f.category ?? 'question', ...(f.nodeId ? { nodeId: f.nodeId } : {}), ...(f.deviationId ? { deviationId: f.deviationId } : {}), owner: tr(f.owner), status: f.status ?? 'open', resolution: f.resolution ?? '', createdAt: f.createdAt ?? todayIsoDate(), ...(f.promotedItemId ? { promotedItemId: f.promotedItemId } : {}) });
export const newTeamMember = (f: WithReq<TeamMember, 'name'>): TeamMember => ({ id: idOf(f), name: tr(f.name), role: tr(f.role), discipline: tr(f.discipline), company: tr(f.company), email: tr(f.email) });
export const newSession = (f: Partial<Session> = {}): Session => ({ id: idOf(f), date: f.date ?? todayIsoDate(), label: tr(f.label), notes: f.notes ?? '', attendeeIds: uArr(f.attendeeIds) });
export const newDrawing = (f: WithReq<Drawing, 'number'>): Drawing => ({ id: idOf(f), number: tr(f.number), title: tr(f.title), revision: tr(f.revision), date: f.date ?? '', nodeIds: uArr(f.nodeIds) });
export const newChecklist = (f: WithReq<Checklist, 'title'>): Checklist => ({ id: idOf(f), title: tr(f.title), description: tr(f.description), questions: arr(f.questions) });
export const newChecklistQuestion = (f: WithReq<ChecklistQuestion, 'prompt'>): ChecklistQuestion => ({ id: idOf(f), prompt: tr(f.prompt), status: f.status ?? 'unanswered', notes: f.notes ?? '', ...(f.recommendationText !== undefined ? { recommendationText: f.recommendationText } : {}) });

function patchOpt<T extends Record<string, unknown>>(b: T, p: Record<string, unknown>, ks: string[]): T {
  const n = { ...b, ...p, id: b.id };
  for (const k of ks) if (k in p && p[k] == null) delete n[k];
  return n;
}

export function applyGovernanceEdit(d: GovernanceData, e: GovernanceEdit): GovernanceData {
  const set = (p: Partial<GovernanceData>): GovernanceData => ({ ...d, ...p });
  const modCl = (id: string, fn: (c: Checklist) => Checklist) => set({ checklists: mapId(d.checklists, id, fn) });
  switch (e.change) {
    case 'addParkingItem': return set({ parkingLot: [...d.parkingLot, { ...e.item }] });
    case 'updateParkingItem': return set({ parkingLot: mapId(d.parkingLot, e.id, (i) => patchOpt(i, e.patch as Record<string, unknown>, ['nodeId', 'deviationId', 'promotedItemId'])) });
    case 'removeParkingItem': return set({ parkingLot: rmId(d.parkingLot, e.id) });
    case 'markPromoted': return set({ parkingLot: mapId(d.parkingLot, e.id, (i) => ({ ...i, status: 'promoted', resolution: e.resolution ?? (i.resolution || 'Promoted to recommendation'), ...(e.promotedItemId ? { promotedItemId: e.promotedItemId } : {}) })) });
    case 'addMember': return set({ members: [...d.members, { ...e.member }] });
    case 'updateMember': return set({ members: mapId(d.members, e.id, (m) => ({ ...m, ...e.patch, id: m.id })) });
    case 'removeMember': return set({ members: rmId(d.members, e.id), sessions: d.sessions.map((s) => (s.attendeeIds.includes(e.id) ? { ...s, attendeeIds: s.attendeeIds.filter((x) => x !== e.id) } : s)) });
    case 'addSession': return set({ sessions: [...d.sessions, { ...e.session, attendeeIds: uniq(e.session.attendeeIds) }] });
    case 'updateSession': return set({ sessions: mapId(d.sessions, e.id, (s) => ({ ...s, ...e.patch, id: s.id, attendeeIds: e.patch.attendeeIds ? uniq(e.patch.attendeeIds) : s.attendeeIds })) });
    case 'removeSession': return set({ sessions: rmId(d.sessions, e.id) });
    case 'setAttendance': return e.present && !d.members.some((m) => m.id === e.memberId) ? d : set({ sessions: mapId(d.sessions, e.sessionId, (s) => ({ ...s, attendeeIds: tog(s.attendeeIds, e.memberId, e.present) })) });
    case 'addDrawing': return set({ drawings: [...d.drawings, { ...e.drawing, nodeIds: uniq(e.drawing.nodeIds) }] });
    case 'updateDrawing': return set({ drawings: mapId(d.drawings, e.id, (x) => ({ ...x, ...e.patch, id: x.id, nodeIds: e.patch.nodeIds ? uniq(e.patch.nodeIds) : x.nodeIds })) });
    case 'removeDrawing': return set({ drawings: rmId(d.drawings, e.id) });
    case 'setDrawingNode': return set({ drawings: mapId(d.drawings, e.drawingId, (x) => ({ ...x, nodeIds: tog(x.nodeIds, e.nodeId, e.linked) })) });
    case 'addChecklist': return set({ checklists: [...d.checklists, cloneCl(e.checklist)] });
    case 'removeChecklist': return set({ checklists: rmId(d.checklists, e.id) });
    case 'addChecklistQuestion': return modCl(e.checklistId, (c) => ({ ...c, questions: [...c.questions, { ...e.question }] }));
    case 'updateChecklistQuestion': return modCl(e.checklistId, (c) => ({ ...c, questions: mapId(c.questions, e.questionId, (q) => patchOpt(q, e.patch as Record<string, unknown>, ['recommendationText'])) }));
    case 'removeChecklistQuestion': return modCl(e.checklistId, (c) => ({ ...c, questions: rmId(c.questions, e.questionId) }));
    case 'replace': return normGov(e.data);
  }
}

export const openParkingCount = (d: GovernanceData): number => d.parkingLot.reduce((n, i) => n + (i.status === 'open' ? 1 : 0), 0);

export type AttendanceMatrix = { members: TeamMember[]; sessions: Session[]; cells: Record<string, Record<string, boolean>>; memberTotals: Record<string, number>; sessionTotals: Record<string, number>; isPresent: (memberId: string, sessionId: string) => boolean };

export function attendanceMatrix(d: GovernanceData): AttendanceMatrix {
  const mids = new Set(d.members.map((m) => m.id)), cells: Record<string, Record<string, boolean>> = {}, mt: Record<string, number> = {}, st: Record<string, number> = {};
  for (const m of d.members) { cells[m.id] = {}; mt[m.id] = 0; }
  for (const s of d.sessions) {
    let n = 0;
    for (const id of new Set(s.attendeeIds)) if (mids.has(id)) { cells[id]![s.id] = true; mt[id]!++; n++; }
    st[s.id] = n;
    for (const m of d.members) cells[m.id]![s.id] ??= false;
  }
  return { members: d.members, sessions: d.sessions, cells, memberTotals: mt, sessionTotals: st, isPresent: (m, s) => cells[m]?.[s] ?? false };
}

export type ChecklistCounts = { id: string; title: string; total: number; answered: number; unanswered: number; yes: number; no: number; na: number; withNotes: number; withRecommendations: number; percentComplete: number };
export type ChecklistSummary = Omit<ChecklistCounts, 'id' | 'title'> & { byChecklist: Record<string, ChecklistCounts> };

const pct = (a: number, t: number) => (t === 0 ? 0 : Math.round((a / t) * 100));
const zeroCnt = (total = 0) => ({ total, answered: 0, unanswered: 0, yes: 0, no: 0, na: 0, withNotes: 0, withRecommendations: 0 });

export function checklistSummary(d: GovernanceData): ChecklistSummary {
  const byChecklist: Record<string, ChecklistCounts> = {}, tot = zeroCnt();
  for (const cl of d.checklists) {
    const c = zeroCnt(cl.questions.length);
    for (const q of cl.questions) {
      if (q.status === 'yes' || q.status === 'no' || q.status === 'na') c[q.status]++; else c.unanswered++;
      if (q.notes.trim()) c.withNotes++;
      if (q.recommendationText?.trim()) c.withRecommendations++;
    }
    c.answered = c.total - c.unanswered;
    byChecklist[cl.id] = { id: cl.id, title: cl.title, ...c, percentComplete: pct(c.answered, c.total) };
    for (const k of Object.keys(tot) as (keyof typeof tot)[]) tot[k] += c[k];
  }
  return { ...tot, percentComplete: pct(tot.answered, tot.total), byChecklist };
}

export function drawingByNode(d: GovernanceData): Map<string, Drawing[]> {
  const m = new Map<string, Drawing[]>();
  for (const drw of d.drawings) for (const id of new Set(drw.nodeIds)) { const xs = m.get(id); if (xs) xs.push(drw); else m.set(id, [drw]); }
  return m;
}
