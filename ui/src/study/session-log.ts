import { newId } from './columns';
import { buildIndex, causeCountLabel, linkedItems, type Entries, type Entry } from './model';
import { detailsOf } from './report';
import { matrixOf, ratingOf, ratingText, type Matrix, type RiskLevel } from './risk';
import { deviationCounts, walkDeviation } from './study-walk';

export const SESSIONS_ID = 'setup:sessions';
export const SESSIONS_SECTION = 'sessions' as const;
export type AttendeeDiscipline = 'Operations' | 'Maintenance' | 'Engineering' | 'EHS/Safety' | 'Facilitator' | 'Scribe' | 'Other';
export const ATTENDEE_DISCIPLINES: readonly AttendeeDiscipline[] = ['Operations', 'Maintenance', 'Engineering', 'EHS/Safety', 'Facilitator', 'Scribe', 'Other'] as const;
export const DEFAULT_REQUIRED_DISCIPLINES: readonly AttendeeDiscipline[] = ['Operations', 'Engineering'] as const;
export const REQUIRED_OSHA_DISCIPLINES: readonly AttendeeDiscipline[] = DEFAULT_REQUIRED_DISCIPLINES;

export type SessionAttendee = { id: string; name: string; role: string; discipline: AttendeeDiscipline; qualifications: string; company?: string };
export type WorkshopSession = { id: string; label: string; date: string; startTime: string; endTime?: string; notes?: string; attendees: SessionAttendee[]; touchedNodeIds: string[] };
export type ParkingLotCategory = 'question' | 'psi-gap' | 'action' | 'follow-up' | 'assumption' | 'redline' | 'off-topic';
export const PARKING_LOT_CATEGORIES: readonly ParkingLotCategory[] = ['question', 'psi-gap', 'action', 'follow-up', 'assumption', 'redline', 'off-topic'] as const;
export const PARKING_LOT_CATEGORY_LABELS: Record<ParkingLotCategory, string> = {
  question: 'Question',
  'psi-gap': 'PSI Gap',
  action: 'Action',
  'follow-up': 'Follow-up',
  assumption: 'Assumption',
  redline: 'P&ID Redline',
  'off-topic': 'Off-Topic',
};
export type ParkingLotItem = {
  id: string;
  category: ParkingLotCategory;
  title: string;
  detail: string;
  nodeId?: string;
  deviationId?: string;
  scenarioId?: string;
  cellKey?: string;
  promotedItemId?: string;
  /** The PSI item on the Prep work list that this gap was logged from. */
  psiItemId?: string;
  owner: string;
  resolved: boolean;
  createdAt: string;
  resolvedAt?: string;
  sessionId?: string;
};
export type SessionLogData = { activeSessionId: string | null; sessions: WorkshopSession[]; parkingLot: ParkingLotItem[]; requiredDisciplines?: AttendeeDiscipline[] };
export const EMPTY_SESSION_LOG: SessionLogData = { activeSessionId: null, sessions: [], parkingLot: [] };

const DS = new Set<string>(ATTENDEE_DISCIPLINES), CS = new Set<string>(PARKING_LOT_CATEGORIES);
const str = (v: unknown) => (typeof v === 'string' ? v : ''), tr = (v: unknown) => str(v).trim();
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isO = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const p2 = (n: number) => String(n).padStart(2, '0');
const asD = (v: unknown): AttendeeDiscipline => (typeof v === 'string' && DS.has(v) ? (v as AttendeeDiscipline) : inferDiscipline(str(v)));
const asC = (v: unknown): ParkingLotCategory => (typeof v === 'string' && CS.has(v) ? (v as ParkingLotCategory) : 'off-topic');

const nodesOf = (entries: Entries) => {
  const o: Entry[] = [];
  for (const e of entries.values()) if (e.kind === 'node') o.push(e);
  return o.sort((a, b) => a.position - b.position);
};

function cleanAtt(r: unknown, fresh = false): SessionAttendee | null {
  if (!isO(r)) return null;
  const name = tr(r.name);
  if (!name) return null;
  const role = fresh ? tr(r.role) : str(r.role), company = tr(r.company);
  return { id: !fresh && str(r.id) ? str(r.id) : newId(), name, role, discipline: asD(fresh && !tr(r.discipline) ? role : r.discipline), qualifications: fresh ? tr(r.qualifications) : str(r.qualifications), ...(company ? { company } : {}) };
}

function cleanSess(r: unknown): WorkshopSession | null {
  if (!isO(r)) return null;
  const endTime = str(r.endTime), notes = str(r.notes);
  return {
    id: str(r.id) || newId(), label: tr(r.label) || 'Workshop Session', date: str(r.date) || formatLocalDate(), startTime: str(r.startTime) || '08:00',
    ...(endTime ? { endTime } : {}), ...(notes ? { notes } : {}),
    attendees: arr(r.attendees).map((a) => cleanAtt(a)).filter((a): a is SessionAttendee => a !== null),
    touchedNodeIds: [...new Set(arr(r.touchedNodeIds).filter((n): n is string => typeof n === 'string' && n.length > 0))],
  };
}

function cleanPark(r: unknown): ParkingLotItem | null {
  if (!isO(r)) return null;
  const title = tr(r.title);
  if (!title) return null;
  const nodeId = str(r.nodeId), deviationId = str(r.deviationId), scenarioId = str(r.scenarioId), cellKey = str(r.cellKey), promotedItemId = str(r.promotedItemId), resolvedAt = str(r.resolvedAt), sessionId = str(r.sessionId), psiItemId = str(r.psiItemId);
  return {
    id: str(r.id) || newId(), category: asC(r.category), title, detail: str(r.detail),
    ...(nodeId ? { nodeId } : {}),
    ...(deviationId ? { deviationId } : {}),
    ...(scenarioId ? { scenarioId } : {}),
    ...(cellKey ? { cellKey } : {}),
    ...(promotedItemId ? { promotedItemId } : {}),
    ...(psiItemId ? { psiItemId } : {}),
    owner: str(r.owner), resolved: Boolean(r.resolved),
    createdAt: str(r.createdAt) || new Date().toISOString(), ...(resolvedAt ? { resolvedAt } : {}), ...(sessionId ? { sessionId } : {}),
  };
}

function cleanRequiredDisciplines(raw: unknown): AttendeeDiscipline[] {
  const seen = new Set<AttendeeDiscipline>(), out: AttendeeDiscipline[] = [];
  for (const item of arr(raw)) {
    if (typeof item === 'string' && DS.has(item)) {
      const d = item as AttendeeDiscipline;
      if (!seen.has(d)) { seen.add(d); out.push(d); }
    }
  }
  return out;
}

export function requiredDisciplinesOf(data: Pick<SessionLogData, 'requiredDisciplines'>): AttendeeDiscipline[] {
  return Array.isArray(data.requiredDisciplines) ? cleanRequiredDisciplines(data.requiredDisciplines) : [...DEFAULT_REQUIRED_DISCIPLINES];
}

export const setRequiredDisciplines = (d: SessionLogData, list: readonly AttendeeDiscipline[]): SessionLogData => ({
  ...d,
  requiredDisciplines: cleanRequiredDisciplines(list),
});

export function parseSessionLog(raw: string | undefined): SessionLogData {
  if (!raw) return EMPTY_SESSION_LOG;
  try {
    const p = JSON.parse(raw) as unknown;
    if (!isO(p)) return EMPTY_SESSION_LOG;
    const sessions = arr(p.sessions).map(cleanSess).filter((s): s is WorkshopSession => s !== null);
    const parkingLot = arr(p.parkingLot).map(cleanPark).filter((i): i is ParkingLotItem => i !== null);
    const aid = str(p.activeSessionId);
    const hasReq = Array.isArray(p.requiredDisciplines);
    return {
      activeSessionId: aid && sessions.some((s) => s.id === aid) ? aid : null,
      sessions,
      parkingLot,
      ...(hasReq ? { requiredDisciplines: cleanRequiredDisciplines(p.requiredDisciplines) } : {}),
    };
  } catch { return EMPTY_SESSION_LOG; }
}

export const serializeSessionLog = (d: SessionLogData): string => JSON.stringify(d);
export const setSessionsAction = (d: SessionLogData) => ({ do: 'setSection' as const, section: SESSIONS_SECTION, json: serializeSessionLog(d) });

const readCache = new WeakMap<object, SessionLogData>();
export function sessionsOf(entries: Entries): SessionLogData {
  const e = entries.get(SESSIONS_ID);
  if (!e) return EMPTY_SESSION_LOG;
  let d = readCache.get(e);
  if (!d) readCache.set(e, (d = parseSessionLog(e.detail)));
  return d;
}

export const formatLocalDate = (n: Date = new Date()): string => `${n.getFullYear()}-${p2(n.getMonth() + 1)}-${p2(n.getDate())}`;
export const formatLocalTime = (n: Date = new Date()): string => `${p2(n.getHours())}:${p2(n.getMinutes())}`;

export function suggestSessionLabel(sessions: WorkshopSession[], now: Date = new Date()): string {
  const today = formatLocalDate(now), ds = [...new Set([...sessions.map((s) => s.date), today])].sort();
  const base = `Day ${Math.max(1, ds.indexOf(today) + 1)} ${now.getHours() < 12 ? 'Morning' : 'Afternoon'}`;
  if (!sessions.some((s) => s.label === base)) return base;
  let n = 2;
  while (sessions.some((s) => s.label === `${base} (${n})`)) n++;
  return `${base} (${n})`;
}

export function inferDiscipline(text: string): AttendeeDiscipline {
  const s = text.toLowerCase();
  return /\b(facilitator|chairman|chair|pha lead|study lead|leader)\b/.test(s) ? 'Facilitator'
    : /\b(scribe|recorder|secretary)\b/.test(s) ? 'Scribe'
    : /\b(operat|ops\b|boardman|shift|panel|control room|unit sup)/.test(s) ? 'Operations'
    : /\b(maint|mechanic|reliab|millwright|i&e|instrument tech|electrician|inspector|turnaround)/.test(s) ? 'Maintenance'
    : /\b(ehs|hse|safety|psm|environmental|loss prev|fire|industrial hygiene)/.test(s) ? 'EHS/Safety'
    : /\b(eng|process|chemical|controls|automation|project|metallurg|piping|design)/.test(s) ? 'Engineering'
    : 'Other';
}

function parseLine(line: string): SessionAttendee | null {
  const t = line.trim();
  if (!t) return null;
  const pm = t.match(/\(([^)]+)\)\s*$/), q = pm ? pm[1].trim() : '', rest = pm ? t.slice(0, pm.index).trim() : t;
  const [name = t, role = '', company] = rest.split(/\s+[-–—|]\s+|,\s*/).map((p) => p.trim()).filter(Boolean);
  if (!name) return null;
  const d = inferDiscipline(`${role} ${q} ${t}`);
  return { id: newId(), name, role: role || d, discipline: d, qualifications: q, ...(company ? { company } : {}) };
}

export function seedAttendeesFromStudy(entries: Entries): SessionAttendee[] {
  const out: SessionAttendee[] = [], seen = new Set<string>();
  const add = (a: SessionAttendee | null) => { const k = a?.name.trim().toLowerCase(); if (a && k && !seen.has(k)) { seen.add(k); out.push(a); } };
  const role = (n: string | undefined, r: string, d: AttendeeDiscipline) => n?.trim() && add({ id: newId(), name: n.trim(), role: r, discipline: d, qualifications: '' });
  const team = (raw: unknown) => {
    if (typeof raw === 'string') for (const l of raw.split(/\r?\n/)) add(parseLine(l));
    else for (const m of arr(raw)) add(typeof m === 'string' ? parseLine(m) : cleanAtt(m, true));
  };
  for (const id of ['setup:study', 'setup:governance'] as const) {
    const rec = entries.get(id);
    if (!rec?.detail) continue;
    try {
      const p = JSON.parse(rec.detail) as unknown;
      if (!isO(p)) continue;
      if (id === 'setup:study') { role(str(p.facilitator), 'PHA Facilitator', 'Facilitator'); role(str(p.scribe), 'Scribe', 'Scribe'); }
      team(p.team ?? p.attendees);
    } catch { /* ignore */ }
  }
  const d = detailsOf(entries);
  role(d.facilitator, 'PHA Facilitator', 'Facilitator'); role(d.scribe, 'Scribe', 'Scribe'); team(d.team);
  return out;
}

export const getActiveSession = (d: SessionLogData): WorkshopSession | null => d.activeSessionId ? (d.sessions.find((s) => s.id === d.activeSessionId) ?? null) : null;
export type StartSessionInput = { id?: string; label?: string; date?: string; startTime?: string; notes?: string; attendees?: SessionAttendee[]; now?: Date };

export function startSession(d: SessionLogData, i: StartSessionInput = {}): SessionLogData {
  const now = i.now ?? new Date(), st = i.startTime?.trim() || formatLocalTime(now);
  const prev = d.sessions.map((s) => (s.id === d.activeSessionId && !s.endTime ? { ...s, endTime: st } : s));
  const attendees = i.attendees ?? (d.sessions.length ? d.sessions[d.sessions.length - 1].attendees.map((a) => ({ ...a, id: newId() })) : []);
  const s: WorkshopSession = { id: i.id ?? newId(), label: i.label?.trim() || suggestSessionLabel(d.sessions, now), date: i.date?.trim() || formatLocalDate(now), startTime: st, ...(i.notes?.trim() ? { notes: i.notes.trim() } : {}), attendees, touchedNodeIds: [] };
  return { ...d, activeSessionId: s.id, sessions: [...prev, s] };
}

export const endActiveSession = (d: SessionLogData, et?: string, now: Date = new Date()): SessionLogData =>
  !d.activeSessionId ? d : { ...d, activeSessionId: null, sessions: d.sessions.map((s) => (s.id === d.activeSessionId ? { ...s, endTime: et?.trim() || formatLocalTime(now) } : s)) };
export const setActiveSession = (d: SessionLogData, id: string | null): SessionLogData =>
  id === d.activeSessionId || (id !== null && !d.sessions.some((s) => s.id === id)) ? d : { ...d, activeSessionId: id };

const mapS = (d: SessionLogData, id: string, fn: (s: WorkshopSession) => WorkshopSession): SessionLogData => {
  let hit = false;
  const sessions = d.sessions.map((s) => { if (s.id !== id) return s; const n = fn(s); if (n !== s) hit = true; return n; });
  return hit ? { ...d, sessions } : d;
};
export const updateSession = (d: SessionLogData, id: string, p: Partial<Pick<WorkshopSession, 'label' | 'date' | 'startTime' | 'endTime' | 'notes'>>): SessionLogData => mapS(d, id, (s) => ({ ...s, ...p }));
export const addAttendeeToSession = (d: SessionLogData, sid: string, a: Omit<SessionAttendee, 'id'> & { id?: string }): SessionLogData =>
  !a.name.trim() ? d : mapS(d, sid, (s) => ({ ...s, attendees: [...s.attendees, { id: a.id ?? newId(), name: a.name.trim(), role: a.role.trim(), discipline: a.discipline, qualifications: a.qualifications.trim(), ...(a.company?.trim() ? { company: a.company.trim() } : {}) }] }));
export const updateAttendeeInSession = (d: SessionLogData, sid: string, aid: string, p: Partial<Omit<SessionAttendee, 'id'>>): SessionLogData =>
  mapS(d, sid, (s) => {
    let hit = false;
    const attendees = s.attendees.map((a) => { if (a.id !== aid) return a; hit = true; const n = { ...a, ...p }; if (!n.company?.trim()) delete n.company; return n; });
    return hit ? { ...s, attendees } : s;
  });
export const removeAttendeeFromSession = (d: SessionLogData, sid: string, aid: string): SessionLogData =>
  mapS(d, sid, (s) => { const a = s.attendees.filter((x) => x.id !== aid); return a.length === s.attendees.length ? s : { ...s, attendees: a }; });
export const stampNodeInActiveSession = (d: SessionLogData, nid: string): SessionLogData =>
  !nid || !d.activeSessionId ? d : mapS(d, d.activeSessionId, (s) => (s.touchedNodeIds.includes(nid) ? s : { ...s, touchedNodeIds: [...s.touchedNodeIds, nid] }));

export type AddParkingLotInput = {
  id?: string;
  category: ParkingLotCategory;
  title: string;
  detail?: string;
  nodeId?: string;
  deviationId?: string;
  scenarioId?: string;
  cellKey?: string;
  promotedItemId?: string;
  psiItemId?: string;
  owner?: string;
  sessionId?: string;
  createdAt?: string;
};
export function addParkingLotItem(d: SessionLogData, i: AddParkingLotInput): SessionLogData {
  const title = i.title.trim();
  if (!title) return d;
  const sid = i.sessionId ?? d.activeSessionId;
  return {
    ...d,
    parkingLot: [
      {
        id: i.id ?? newId(),
        category: i.category,
        title,
        detail: (i.detail ?? '').trim(),
        ...(i.nodeId ? { nodeId: i.nodeId } : {}),
        ...(i.deviationId ? { deviationId: i.deviationId } : {}),
        ...(i.scenarioId ? { scenarioId: i.scenarioId } : {}),
        ...(i.cellKey ? { cellKey: i.cellKey } : {}),
        ...(i.promotedItemId ? { promotedItemId: i.promotedItemId } : {}),
        ...(i.psiItemId ? { psiItemId: i.psiItemId } : {}),
        owner: (i.owner ?? '').trim(),
        resolved: false,
        createdAt: i.createdAt ?? new Date().toISOString(),
        ...(sid ? { sessionId: sid } : {}),
      },
      ...d.parkingLot,
    ],
  };
}
const mapP = (d: SessionLogData, id: string, fn: (i: ParkingLotItem) => ParkingLotItem): SessionLogData => {
  let hit = false;
  const parkingLot = d.parkingLot.map((i) => (i.id === id ? ((hit = true), fn(i)) : i));
  return hit ? { ...d, parkingLot } : d;
};
export const updateParkingLotItem = (
  d: SessionLogData,
  id: string,
  p: Partial<Pick<ParkingLotItem, 'category' | 'title' | 'detail' | 'nodeId' | 'deviationId' | 'scenarioId' | 'cellKey' | 'promotedItemId' | 'owner'>>,
): SessionLogData =>
  mapP(d, id, (i) => {
    const n: ParkingLotItem = { ...i, ...p };
    if (!n.nodeId) delete n.nodeId;
    if (!n.deviationId) delete n.deviationId;
    if (!n.scenarioId) delete n.scenarioId;
    if (!n.cellKey) delete n.cellKey;
    if (!n.promotedItemId) delete n.promotedItemId;
    return n;
  });
export const toggleParkingLotResolved = (d: SessionLogData, id: string, at: string = new Date().toISOString()): SessionLogData =>
  mapP(d, id, (i) => { if (!i.resolved) return { ...i, resolved: true, resolvedAt: at }; const n = { ...i, resolved: false }; delete n.resolvedAt; return n; });
export const disconnectParkingLotItem = (d: SessionLogData, id: string): SessionLogData =>
  mapP(d, id, (i) => {
    const n: ParkingLotItem = { ...i };
    delete n.nodeId;
    delete n.deviationId;
    delete n.scenarioId;
    delete n.cellKey;
    return n;
  });
export const promoteParkingLotItem = (d: SessionLogData, id: string, itemId: string): SessionLogData =>
  mapP(d, id, (i) => ({ ...i, promotedItemId: itemId }));
export const deleteParkingLotItem = (d: SessionLogData, id: string): SessionLogData => { const f = d.parkingLot.filter((i) => i.id !== id); return f.length === d.parkingLot.length ? d : { ...d, parkingLot: f }; };

export type AttendanceMatrixRow = { nodeId: string; nodeNumber: number; nodeName: string; sessions: { id: string; label: string; date: string; startTime: string; endTime?: string }[]; disciplinesCovered: AttendeeDiscipline[]; missingRequiredDisciplines: AttendeeDiscipline[]; compliant: boolean; unreviewed: boolean; attendees: SessionAttendee[] };
export type AttendanceMatrix = { standard: 'OSHA PSM 29 CFR 1910.119(e)(4)'; requiredDisciplines: AttendeeDiscipline[]; totalNodes: number; reviewedNodes: number; compliantNodes: number; nonCompliantNodes: number; unreviewedNodes: number; rows: AttendanceMatrixRow[]; allAttendees: SessionAttendee[] };

function mergeAtt(list: SessionAttendee[]): SessionAttendee[] {
  const m = new Map<string, SessionAttendee>();
  for (const a of list) {
    const k = `${a.name.trim().toLowerCase()}|${a.discipline}`, c = m.get(k);
    if (!c) m.set(k, { ...a });
    else {
      const co = c.company || a.company;
      m.set(k, { ...c, role: c.role || a.role, qualifications: c.qualifications && a.qualifications && c.qualifications !== a.qualifications ? `${c.qualifications}; ${a.qualifications}` : c.qualifications || a.qualifications, ...(co ? { company: co } : {}) });
    }
  }
  return [...m.values()];
}

export function buildAttendanceMatrix(data: SessionLogData, entries: Entries): AttendanceMatrix {
  const req = requiredDisciplinesOf(data);
  let rev = 0, comp = 0, unrev = 0, gap = 0;
  const rows: AttendanceMatrixRow[] = nodesOf(entries).map((n, i) => {
    const ms = data.sessions.filter((s) => s.touchedNodeIds.includes(n.id)), attendees = mergeAtt(ms.flatMap((s) => s.attendees)), set = new Set(attendees.map((a) => a.discipline));
    const dc = ATTENDEE_DISCIPLINES.filter((d) => set.has(d)), md = req.filter((d) => !set.has(d));
    const unreviewed = !ms.length, compliant = !unreviewed && !md.length;
    if (unreviewed) unrev++; else { rev++; if (compliant) comp++; else gap++; }
    return { nodeId: n.id, nodeNumber: i + 1, nodeName: n.text || `Node ${i + 1}`, sessions: ms.map((s) => ({ id: s.id, label: s.label, date: s.date, startTime: s.startTime, ...(s.endTime ? { endTime: s.endTime } : {}) })), disciplinesCovered: dc, missingRequiredDisciplines: md, compliant, unreviewed, attendees };
  });
  return { standard: 'OSHA PSM 29 CFR 1910.119(e)(4)', requiredDisciplines: req, totalNodes: rows.length, reviewedNodes: rev, compliantNodes: comp, nonCompliantNodes: gap, unreviewedNodes: unrev, rows, allAttendees: mergeAtt(data.sessions.flatMap((s) => s.attendees)) };
}

const md = (t: string) => t.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
const mdTbl = (h: string[], rs: string[][]): string[] => [`| ${h.join(' | ')} |`, `| ${h.map(() => '---').join(' | ')} |`, ...rs.map((r) => `| ${r.map(md).join(' | ')} |`)];

export function formatAttendanceMatrixMarkdown(m: AttendanceMatrix): string {
  const out = [
    `## Team Attendance & Qualification Matrix (${m.standard})`, '',
    `- **Nodes with Required Disciplines Present:** ${m.compliantNodes} of ${m.totalNodes}`, `- **Nodes with Missing Disciplines:** ${m.nonCompliantNodes}`, `- **Unreviewed Nodes:** ${m.unreviewedNodes}`, `- **Required Disciplines:** ${m.requiredDisciplines.length ? m.requiredDisciplines.join(', ') : 'None configured'}`, '',
    ...(m.rows.length ? mdTbl(['Node', 'Sessions Reviewed', 'Disciplines Covered', 'Qualified Attendees', 'Discipline Status'], m.rows.map((r) => [
      `Node ${r.nodeNumber}: ${r.nodeName}`, r.sessions.length ? r.sessions.map((s) => `${s.label} (${s.date})`).join('; ') : 'Not stamped',
      r.disciplinesCovered.length ? r.disciplinesCovered.join(', ') : 'None',
      r.attendees.length ? r.attendees.map((a) => { const c = [a.discipline, a.qualifications].filter(Boolean).join(', '); return c ? `${a.name} (${c})` : a.name; }).join('; ') : '—',
      r.unreviewed ? 'Unreviewed' : r.compliant ? 'Required disciplines present' : `Missing disciplines: ${r.missingRequiredDisciplines.join(', ')}`,
    ])) : ['_No study nodes recorded._']),
  ];
  const fl = m.rows.filter((r) => !r.compliant);
  if (fl.length) out.push('', '### Representation Gaps Requiring Follow-Up', '', ...fl.map((r) => r.unreviewed ? `- **Node ${r.nodeNumber}: ${r.nodeName}** — Not yet reviewed in a stamped workshop session.` : `- **Node ${r.nodeNumber}: ${r.nodeName}** — Missing required representation: ${r.missingRequiredDisciplines.join(', ')}.`));
  if (m.allAttendees.length) out.push('', '### Team Qualifications Roster', '', ...mdTbl(['Name', 'Role', 'Discipline', 'Qualifications / Credentials', 'Company'], m.allAttendees.map((a) => [a.name, a.role || '—', a.discipline, a.qualifications || '—', a.company || '—'])));
  return out.join('\n');
}

export function formatParkingLotAppendix(data: SessionLogData, entries: Entries): string {
  const nm = new Map<string, string>();
  nodesOf(entries).forEach((n, i) => nm.set(n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`));
  const open = data.parkingLot.filter((i) => !i.resolved);
  return [
    '## Appendix: Parking Lot & Process Safety Information (PSI) Gaps', '',
    `- **Total Items:** ${data.parkingLot.length} (${open.length} open, ${data.parkingLot.length - open.length} resolved)`, `- **Open PSI Gaps:** ${open.filter((i) => i.category === 'psi-gap').length}`, '',
    ...(data.parkingLot.length ? mdTbl(['Category', 'Item', 'Detail', 'Linked Node', 'Owner', 'Status'], data.parkingLot.map((i) => [PARKING_LOT_CATEGORY_LABELS[i.category], i.title, i.detail || '—', i.nodeId ? (nm.get(i.nodeId) ?? i.nodeId) : 'Study-wide', i.owner || 'Unassigned', i.resolved ? 'Resolved' : 'Open'])) : ['_No parking lot items or PSI gaps recorded._']),
  ].join('\n');
}

export type WrapUpTouchedNode = { id: string; number: number; name: string; intent: string; deviationCount: number; causeCount: number; scenarioCount: number };
export type WrapUpRiskFinding = { causeId: string; ref: string; nodeId: string; nodeName: string; deviationName: string; cause: string; consequence: string; riskName: string; riskCode: string; riskColor: string; stageName: string; isResidual: boolean };
export type WrapUpRecommendation = { itemId: string; ref: string; text: string; nodeNames: string[]; causeRefs: string[]; owner?: string; status?: string };
export type WrapUpPsiGap = ParkingLotItem & { nodeName?: string };
export type DailyWrapUpSummary = { date: string; studyTitle: string; sessions: WorkshopSession[]; touchedNodes: WrapUpTouchedNode[]; highRiskFindings: WrapUpRiskFinding[]; openRecommendations: WrapUpRecommendation[]; openPsiGaps: WrapUpPsiGap[]; openParkingLotCount: number; attendanceWarnings: { nodeId: string; nodeName: string; missing: AttendeeDiscipline[] }[]; markdown: string; emailText: string; printableHtml: string };

const isHigh = (m: Matrix, r: RiskLevel) => /high|critical|extreme|intolerable|unacceptable|severe/i.test(r.name) || (m.risks.length > 0 && m.risks.findIndex((x) => x.id === r.id) >= m.risks.length - (m.risks.length >= 4 ? 2 : 1));
const isClosed = (e: Entry) => /^(closed|complete|completed|verified|done|cancelled|canceled|rejected)$/.test((e.values['col.status'] ?? e.values.status ?? '').trim().toLowerCase());
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function buildDailyWrapUp(data: SessionLogData, entries: Entries, date?: string, studyTitle?: string): DailyWrapUpSummary {
  const dt = date?.trim() || getActiveSession(data)?.date || (data.sessions.length ? data.sessions[data.sessions.length - 1].date : formatLocalDate());
  const title = studyTitle?.trim() || detailsOf(entries).title?.trim() || 'PHA / HAZOP Study';
  const idx = buildIndex(entries), mat = matrixOf(entries);
  const sessions = data.sessions.filter((s) => s.date === dt), tIds = new Set<string>(sessions.flatMap((s) => s.touchedNodeIds));
  const nNum = new Map<string, number>(), nName = new Map<string, string>();
  idx.nodes.forEach((n, i) => { nNum.set(n.id, i + 1); nName.set(n.id, n.text || `Node ${i + 1}`); });

  const touchedNodes: WrapUpTouchedNode[] = idx.nodes.filter((n) => tIds.has(n.id)).map((n) => {
    const ds = idx.childrenOf(n.id).filter((d) => d.kind === 'deviation');
    let causeCount = 0, scenarioCount = 0;
    for (const d of ds) {
      const c = deviationCounts(idx, d.id, entries);
      causeCount += c.causes;
      scenarioCount += c.consequences;
    }
    return { id: n.id, number: nNum.get(n.id) ?? 0, name: nName.get(n.id) ?? n.text, intent: n.detail, deviationCount: ds.length, causeCount, scenarioCount };
  });

  const scope = tIds.size ? tIds : new Set(idx.nodes.map((n) => n.id));
  const highRiskFindings: WrapUpRiskFinding[] = [], recMap = new Map<string, WrapUpRecommendation>(), recRef = new Map<string, string>();
  let seq = 0;

  idx.nodes.forEach((node, ni) => {
    const num = ni + 1, nLbl = `Node ${num}: ${nName.get(node.id) ?? `Node ${num}`}`, inS = scope.has(node.id);
    idx.childrenOf(node.id).forEach((dev, di) => {
      if (dev.kind !== 'deviation') return;
      walkDeviation(entries, idx, node, num, dev, di + 1).forEach((slot) => {
        const { scenario: sc, ref, causeText: ct, consequence: cq } = slot;
        for (const { item } of linkedItems(entries, idx, sc.id, 'recommendation')) {
          if (!recRef.has(item.id)) recRef.set(item.id, `R${++seq}`);
          if (inS && !isClosed(item)) {
            const cur = recMap.get(item.id);
            if (cur) { if (!cur.nodeNames.includes(nLbl)) cur.nodeNames.push(nLbl); if (!cur.causeRefs.includes(ref)) cur.causeRefs.push(ref); }
            else {
              const owner = (item.values['col.owner'] ?? item.values.owner ?? '').trim(), status = (item.values['col.status'] ?? item.values.status ?? '').trim();
              recMap.set(item.id, { itemId: item.id, ref: recRef.get(item.id)!, text: item.text, nodeNames: [nLbl], causeRefs: [ref], ...(owner ? { owner } : {}), ...(status ? { status } : {}) });
            }
          }
        }
        if (!inS) return;
        for (let si = mat.stages.length - 1; si >= 0; si--) {
          const stg = mat.stages[si], r = ratingOf(mat, sc, stg.id);
          if (r.worst) {
            if (isHigh(mat, r.worst.risk)) highRiskFindings.push({ causeId: sc.id, ref, nodeId: node.id, nodeName: nLbl, deviationName: dev.text || 'Deviation', cause: ct || '(No cause written)', consequence: cq || '(No consequence written)', riskName: r.worst.risk.name, riskCode: ratingText(r), riskColor: r.worst.risk.color, stageName: stg.name, isResidual: si > 0 });
            break;
          }
        }
      });
    });
  });

  const recs = [...recMap.values()];
  const psi: WrapUpPsiGap[] = data.parkingLot.filter((i) => i.category === 'psi-gap' && !i.resolved).map((i) => ({ ...i, ...(i.nodeId && nName.has(i.nodeId) ? { nodeName: `Node ${nNum.get(i.nodeId)}: ${nName.get(i.nodeId)}` } : {}) }));
  const warns = buildAttendanceMatrix(data, entries).rows.filter((r) => tIds.has(r.nodeId) && !r.compliant).map((r) => ({ nodeId: r.nodeId, nodeName: `Node ${r.nodeNumber}: ${r.nodeName}`, missing: r.missingRequiredDisciplines }));
  const openCnt = data.parkingLot.filter((i) => !i.resolved).length;
  const sessStr = sessions.length ? sessions.map((x) => `${x.label} (${x.attendees.length} present)`).join(', ') : 'None logged';

  const markdown = [
    `# Daily PHA Workshop Wrap-Up — ${title}`, `**Date:** ${dt}`, '', '## Executive Summary',
    `- **Sessions Held:** ${sessStr}`, `- **Nodes Reviewed Today:** ${touchedNodes.length}`, `- **Active High-Risk Findings:** ${highRiskFindings.length}`, `- **Open Recommendations:** ${recs.length}`, `- **Open PSI Gaps:** ${psi.length} (${openCnt} total open parking lot items)`, '',
    ...(warns.length ? ['## OSHA 29 CFR 1910.119(e)(4) Attendance Alerts', '', ...warns.map((w) => `- **${w.nodeName}:** Missing ${w.missing.join(', ')} representation.`), ''] : []),
    '## Nodes Reviewed Today', '', ...(touchedNodes.length ? [...mdTbl(['Node', 'Design Intent', 'Deviations', 'Causes & Consequences'], touchedNodes.map((n) => [`Node ${n.number}: ${n.name}`, n.intent || '—', String(n.deviationCount), causeCountLabel(n.causeCount, n.scenarioCount)])), ''] : ['_No nodes were stamped during sessions on this date._', '']),
    '## Active High-Risk Findings', '', ...(highRiskFindings.length ? [...mdTbl(['Ref', 'Node', 'Deviation', 'Cause', 'Consequence', 'Risk Rating'], highRiskFindings.map((f) => [f.ref, f.nodeName, f.deviationName, f.cause, f.consequence, `${f.riskCode} (${f.stageName})`])), ''] : ['_No active High-Risk scenarios identified in scope._', '']),
    '## Open Recommendations', '', ...(recs.length ? [...recs.map((r) => { const m = [r.nodeNames.join(', '), r.owner ? `Owner: ${r.owner}` : ''].filter(Boolean).join(' · '); return `- **${r.ref}:** ${r.text}${m ? ` _(${m})_` : ''}`; }), ''] : ['_No open recommendations in scope._', '']),
    '## Open PSI Gaps', '', ...(psi.length ? psi.map((g) => `- **${g.title}** (${g.nodeName ?? 'Study-wide'} · ${g.owner ? `Owner: ${g.owner}` : 'Unassigned'})${g.detail ? ` — ${g.detail}` : ''}`) : ['_No open Process Safety Information (PSI) gaps._']),
  ].join('\n').trimEnd();

  const emailText = [
    `Subject: Daily PHA Workshop Wrap-Up — ${title} (${dt})`, '', 'Team,', '', `Here is the ${dt} daily wrap-up for ${title}:`, '', 'SUMMARY',
    `  Sessions:             ${sessStr}`, `  Nodes Reviewed Today: ${touchedNodes.length}`, `  High-Risk Findings:   ${highRiskFindings.length}`, `  Open Recommendations: ${recs.length}`, `  Open PSI Gaps:        ${psi.length}`, '',
    ...(warns.length ? ['OSHA 29 CFR 1910.119(e)(4) ATTENDANCE ALERTS', ...warns.map((w) => `  ! ${w.nodeName}: Missing ${w.missing.join(', ')}`), ''] : []),
    'NODES REVIEWED TODAY', ...(touchedNodes.length ? touchedNodes.map((n) => `  - Node ${n.number}: ${n.name} (${n.deviationCount} deviations, ${causeCountLabel(n.causeCount, n.scenarioCount)})`) : ['  (None stamped on this date)']), '',
    'HIGH-RISK FINDINGS', ...(highRiskFindings.length ? highRiskFindings.flatMap((f) => [`  - [${f.ref}] ${f.nodeName} / ${f.deviationName}: ${f.cause}`, `      Consequence: ${f.consequence}`, `      Rating: ${f.riskCode} (${f.stageName})`]) : ['  (None in scope)']), '',
    'OPEN RECOMMENDATIONS', ...(recs.length ? recs.map((r) => `  - ${r.ref}: ${r.text} [${r.nodeNames.join(', ')}${r.owner ? `; Owner: ${r.owner}` : ''}]`) : ['  (None in scope)']), '',
    'OPEN PSI GAPS', ...(psi.length ? psi.flatMap((g) => [`  - ${g.title} [${g.nodeName ?? 'Study-wide'}; Owner: ${g.owner || 'Unassigned'}]`, ...(g.detail ? [`      ${g.detail}`] : [])]) : ['  (None open)']), '',
    'Generated by Hazwright PHA Workshop Suite.',
  ].join('\n');

  const hN = !touchedNodes.length ? '<p class="muted">No nodes were stamped during sessions on this date.</p>' : `<table><thead><tr><th>Node</th><th>Design Intent</th><th>Deviations</th><th>Causes &amp; Consequences</th></tr></thead><tbody>${touchedNodes.map((n) => `<tr><td><strong>Node ${n.number}: ${esc(n.name)}</strong></td><td>${esc(n.intent || '—')}</td><td>${n.deviationCount}</td><td>${esc(causeCountLabel(n.causeCount, n.scenarioCount))}</td></tr>`).join('')}</tbody></table>`;
  const hR = !highRiskFindings.length ? '<p class="muted">No active High-Risk scenarios identified in scope.</p>' : `<table><thead><tr><th>Ref</th><th>Node / Deviation</th><th>Cause &amp; Consequence</th><th>Risk</th></tr></thead><tbody>${highRiskFindings.map((f) => `<tr><td><code>${esc(f.ref)}</code></td><td><strong>${esc(f.nodeName)}</strong><br/>${esc(f.deviationName)}</td><td>${esc(f.cause)}<br/><span class="muted">${esc(f.consequence)}</span></td><td><span class="badge" style="background:${esc(f.riskColor)};color:#fff">${esc(f.riskCode)}</span><br/><small>${esc(f.stageName)}</small></td></tr>`).join('')}</tbody></table>`;
  const hO = !recs.length ? '<p class="muted">No open recommendations in scope.</p>' : `<ul>${recs.map((r) => `<li><strong>${esc(r.ref)}:</strong> ${esc(r.text)} <span class="muted">(${esc(r.nodeNames.join(', '))}${r.owner ? ` · Owner: ${esc(r.owner)}` : ''})</span></li>`).join('')}</ul>`;
  const hP = !psi.length ? '<p class="muted">No open PSI gaps.</p>' : `<ul>${psi.map((g) => `<li><strong>${esc(g.title)}</strong> <span class="muted">(${esc(g.nodeName ?? 'Study-wide')} · Owner: ${esc(g.owner || 'Unassigned')})</span>${g.detail ? `<br/><span class="muted">${esc(g.detail)}</span>` : ''}</li>`).join('')}</ul>`;
  const hW = warns.length ? `<div class="alert"><strong>OSHA 29 CFR 1910.119(e)(4) Representation Alerts:</strong><ul>${warns.map((w) => `<li><strong>${esc(w.nodeName)}:</strong> Missing ${esc(w.missing.join(', '))}</li>`).join('')}</ul></div>` : '';
  const kpi = (v: number, l: string) => `<div class="kpi"><strong>${v}</strong><span>${l}</span></div>`;
  const printableHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>Daily Workshop Wrap-Up — ${esc(title)} (${esc(dt)})</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;color:#18212d;margin:32px;line-height:1.45}h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.04em;color:#4a5567;margin:22px 0 8px;border-bottom:1px solid #dde4ed;padding-bottom:4px}.meta{color:#4a5567;font-size:13px;margin-bottom:16px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px}.kpi{border:1px solid #dde4ed;border-radius:6px;padding:10px 12px;background:#f6f8fb}.kpi strong{display:block;font-size:20px}.kpi span,.muted{font-size:12px;color:#4a5567}.alert{border:1px solid #92400e;background:#fef3c7;color:#92400e;padding:10px 14px;border-radius:6px;margin-bottom:16px;font-size:13px}table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #dde4ed;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f6f8fb;font-weight:600}ul{padding-left:20px;font-size:13px}li{margin-bottom:6px}.badge{display:inline-block;padding:2px 6px;border-radius:4px;font-weight:600;font-size:12px}@media print{body{margin:16px}}</style></head><body><h1>Daily PHA Workshop Wrap-Up — ${esc(title)}</h1><div class="meta">Date: <strong>${esc(dt)}</strong> · Sessions: ${esc(sessions.map((x) => x.label).join(', ') || 'None logged')}</div><div class="kpis">${kpi(touchedNodes.length, 'Nodes Reviewed')}${kpi(highRiskFindings.length, 'High-Risk Findings')}${kpi(recs.length, 'Open Recommendations')}${kpi(psi.length, 'Open PSI Gaps')}</div>${hW}<h2>Nodes Reviewed Today</h2>${hN}<h2>Active High-Risk Findings</h2>${hR}<h2>Open Recommendations</h2>${hO}<h2>Open PSI Gaps</h2>${hP}</body></html>`;

  return { date: dt, studyTitle: title, sessions, touchedNodes, highRiskFindings, openRecommendations: recs, openPsiGaps: psi, openParkingLotCount: openCnt, attendanceWarnings: warns, markdown, emailText, printableHtml };
}
