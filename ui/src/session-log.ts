// Session Attendance & Qualification Stamping (OSHA PSM 29 CFR 1910.119(e)(4)),
// Daily Workshop Wrap-Up Generator, and Global Parking Lot & PSI Gap Drawer.
// Pure logic (no React, no Tauri), persisted in `setup:sessions` via Action::SetSection('sessions', json).
import { newId } from './columns';
import { buildIndex, linkedItems, type Entries, type Entry } from './model';
import { detailsOf } from './report';
import { matrixOf, ratingOf, ratingText, type Matrix, type RiskLevel } from './risk';

/** Record id in the study database (matches `setup:<name>` in `setup.rs`). */
export const SESSIONS_ID = 'setup:sessions';
export const SESSIONS_SECTION = 'sessions' as const;

export type AttendeeDiscipline =
  | 'Operations'
  | 'Maintenance'
  | 'Engineering'
  | 'EHS/Safety'
  | 'Facilitator'
  | 'Scribe'
  | 'Other';

export const ATTENDEE_DISCIPLINES: readonly AttendeeDiscipline[] = [
  'Operations',
  'Maintenance',
  'Engineering',
  'EHS/Safety',
  'Facilitator',
  'Scribe',
  'Other',
] as const;

/** Core disciplines required by OSHA PSM 29 CFR 1910.119(e)(4) for PHA team representation. */
export const REQUIRED_OSHA_DISCIPLINES: readonly AttendeeDiscipline[] = [
  'Operations',
  'Maintenance',
  'Engineering',
] as const;

export type SessionAttendee = {
  id: string;
  name: string;
  role: string;
  discipline: AttendeeDiscipline;
  qualifications: string;
  company?: string;
};

export type WorkshopSession = {
  id: string;
  label: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime?: string; // HH:MM
  notes?: string;
  attendees: SessionAttendee[];
  touchedNodeIds: string[];
};

export type ParkingLotCategory = 'psi-gap' | 'off-topic' | 'assumption' | 'redline';

export const PARKING_LOT_CATEGORIES: readonly ParkingLotCategory[] = [
  'psi-gap',
  'off-topic',
  'assumption',
  'redline',
] as const;

export const PARKING_LOT_CATEGORY_LABELS: Record<ParkingLotCategory, string> = {
  'psi-gap': 'PSI Gap',
  'off-topic': 'Off-Topic',
  assumption: 'Assumption',
  redline: 'P&ID Redline',
};

export type ParkingLotItem = {
  id: string;
  category: ParkingLotCategory;
  title: string;
  detail: string;
  nodeId?: string;
  owner: string;
  resolved: boolean;
  createdAt: string; // ISO timestamp
  resolvedAt?: string;
  sessionId?: string;
};

export type SessionLogData = {
  activeSessionId: string | null;
  sessions: WorkshopSession[];
  parkingLot: ParkingLotItem[];
};

export const EMPTY_SESSION_LOG: SessionLogData = {
  activeSessionId: null,
  sessions: [],
  parkingLot: [],
};

// ---- Persistence & Parsing ----

const DISCIPLINE_SET = new Set<string>(ATTENDEE_DISCIPLINES);
const CATEGORY_SET = new Set<string>(PARKING_LOT_CATEGORIES);

function normalizeDiscipline(value: unknown): AttendeeDiscipline {
  if (typeof value === 'string' && DISCIPLINE_SET.has(value)) return value as AttendeeDiscipline;
  return inferDiscipline(typeof value === 'string' ? value : '');
}

function normalizeCategory(value: unknown): ParkingLotCategory {
  if (typeof value === 'string' && CATEGORY_SET.has(value)) return value as ParkingLotCategory;
  return 'off-topic';
}

function sanitizeAttendee(raw: unknown): SessionAttendee | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;
  return {
    id: typeof obj.id === 'string' && obj.id ? obj.id : newId(),
    name,
    role: typeof obj.role === 'string' ? obj.role : '',
    discipline: normalizeDiscipline(obj.discipline),
    qualifications: typeof obj.qualifications === 'string' ? obj.qualifications : '',
    ...(typeof obj.company === 'string' && obj.company.trim() ? { company: obj.company.trim() } : {}),
  };
}

function sanitizeSession(raw: unknown): WorkshopSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id ? obj.id : newId();
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : 'Workshop Session';
  const date = typeof obj.date === 'string' && obj.date ? obj.date : formatLocalDate(new Date());
  const startTime = typeof obj.startTime === 'string' && obj.startTime ? obj.startTime : '08:00';
  const attendees = Array.isArray(obj.attendees)
    ? obj.attendees.map(sanitizeAttendee).filter((a): a is SessionAttendee => a !== null)
    : [];
  const touchedNodeIds = Array.isArray(obj.touchedNodeIds)
    ? [...new Set(obj.touchedNodeIds.filter((n): n is string => typeof n === 'string' && n.length > 0))]
    : [];
  return {
    id,
    label,
    date,
    startTime,
    ...(typeof obj.endTime === 'string' && obj.endTime ? { endTime: obj.endTime } : {}),
    ...(typeof obj.notes === 'string' && obj.notes ? { notes: obj.notes } : {}),
    attendees,
    touchedNodeIds,
  };
}

function sanitizeParkingItem(raw: unknown): ParkingLotItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!title) return null;
  return {
    id: typeof obj.id === 'string' && obj.id ? obj.id : newId(),
    category: normalizeCategory(obj.category),
    title,
    detail: typeof obj.detail === 'string' ? obj.detail : '',
    ...(typeof obj.nodeId === 'string' && obj.nodeId ? { nodeId: obj.nodeId } : {}),
    owner: typeof obj.owner === 'string' ? obj.owner : '',
    resolved: Boolean(obj.resolved),
    createdAt: typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : new Date().toISOString(),
    ...(typeof obj.resolvedAt === 'string' && obj.resolvedAt ? { resolvedAt: obj.resolvedAt } : {}),
    ...(typeof obj.sessionId === 'string' && obj.sessionId ? { sessionId: obj.sessionId } : {}),
  };
}

/** Parse serialized `setup:sessions` JSON defensively with defaults for missing fields. */
export function parseSessionLog(raw: string | undefined): SessionLogData {
  if (!raw) return EMPTY_SESSION_LOG;
  try {
    const parsed = JSON.parse(raw) as Partial<SessionLogData> | null;
    if (!parsed || typeof parsed !== 'object') return EMPTY_SESSION_LOG;
    const sessions = Array.isArray(parsed.sessions)
      ? parsed.sessions.map(sanitizeSession).filter((s): s is WorkshopSession => s !== null)
      : [];
    const parkingLot = Array.isArray(parsed.parkingLot)
      ? parsed.parkingLot.map(sanitizeParkingItem).filter((p): p is ParkingLotItem => p !== null)
      : [];
    const activeSessionId =
      typeof parsed.activeSessionId === 'string' && sessions.some((s) => s.id === parsed.activeSessionId)
        ? parsed.activeSessionId
        : null;
    return { activeSessionId, sessions, parkingLot };
  } catch {
    return EMPTY_SESSION_LOG;
  }
}

export function serializeSessionLog(data: SessionLogData): string {
  return JSON.stringify(data);
}

/** Action payload for persisting `setup:sessions` via `Action::SetSection`. */
export function setSessionsAction(data: SessionLogData): {
  do: 'setSection';
  section: typeof SESSIONS_SECTION;
  json: string;
} {
  return { do: 'setSection', section: SESSIONS_SECTION, json: serializeSessionLog(data) };
}

const readCache = new WeakMap<Entry, SessionLogData>();

/** Reads `setup:sessions` from study entries, cached per Entry reference. */
export function sessionsOf(entries: Entries): SessionLogData {
  const entry = entries.get(SESSIONS_ID);
  if (!entry) return EMPTY_SESSION_LOG;
  let data = readCache.get(entry);
  if (!data) {
    data = parseSessionLog(entry.detail);
    readCache.set(entry, data);
  }
  return data;
}

// ---- Time & Label Helpers ----

export function formatLocalDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatLocalTime(now: Date = new Date()): string {
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/** Suggests a default session label such as "Day 2 Morning" or "Day 2 Afternoon". */
export function suggestSessionLabel(sessions: WorkshopSession[], now: Date = new Date()): string {
  const today = formatLocalDate(now);
  const distinctDates = new Set(sessions.map((s) => s.date));
  distinctDates.add(today);
  const sortedDates = [...distinctDates].sort();
  const dayNumber = Math.max(1, sortedDates.indexOf(today) + 1);
  const period = now.getHours() < 12 ? 'Morning' : 'Afternoon';
  const base = `Day ${dayNumber} ${period}`;
  if (!sessions.some((s) => s.label === base)) return base;
  let suffix = 2;
  while (sessions.some((s) => s.label === `${base} (${suffix})`)) suffix++;
  return `${base} (${suffix})`;
}

// ---- Discipline Inference & Study Team Seeding ----

export function inferDiscipline(text: string): AttendeeDiscipline {
  const lower = text.toLowerCase();
  if (/\b(facilitator|chairman|chair|pha lead|study lead|leader)\b/.test(lower)) return 'Facilitator';
  if (/\b(scribe|recorder|secretary)\b/.test(lower)) return 'Scribe';
  if (/\b(operat|ops\b|boardman|shift|panel|control room|unit sup)/.test(lower)) return 'Operations';
  if (/\b(maint|mechanic|reliab|millwright|i&e|instrument tech|electrician|inspector|turnaround)/.test(lower)) {
    return 'Maintenance';
  }
  if (/\b(ehs|hse|safety|psm|environmental|loss prev|fire|industrial hygiene)/.test(lower)) return 'EHS/Safety';
  if (/\b(eng|process|chemical|controls|automation|project|metallurg|piping|design)/.test(lower)) {
    return 'Engineering';
  }
  return 'Other';
}

function parseTeamLine(line: string): SessionAttendee | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  // Support formats:
  // "Jane Doe - Process Engineer (PE, 12 yrs)"
  // "Jane Doe, Operations Lead, Shell"
  // "Jane Doe (Operations)"
  let name = trimmed;
  let role = '';
  let qualifications = '';
  let company: string | undefined;

  const parenMatch = trimmed.match(/\(([^)]+)\)\s*$/);
  let rest = trimmed;
  if (parenMatch) {
    qualifications = parenMatch[1].trim();
    rest = trimmed.slice(0, parenMatch.index).trim();
  }

  const sepParts = rest.split(/\s+[-–—|]\s+|,\s*/).map((p) => p.trim()).filter(Boolean);
  if (sepParts.length >= 1) name = sepParts[0];
  if (sepParts.length >= 2) role = sepParts[1];
  if (sepParts.length >= 3) company = sepParts[2];

  if (!name) return null;
  const discipline = inferDiscipline(`${role} ${qualifications} ${trimmed}`);
  return {
    id: newId(),
    name,
    role: role || discipline,
    discipline,
    qualifications,
    ...(company ? { company } : {}),
  };
}

/**
 * Auto-seeds session attendees from study metadata:
 * 1. `setup:study` (if present: `team`, `attendees`, `facilitator`, `scribe`)
 * 2. `setup:governance` (`team` roster if present)
 * 3. `setup:report-details` (`facilitator`, `scribe`, newline-separated `team`)
 */
export function seedAttendeesFromStudy(entries: Entries): SessionAttendee[] {
  const result: SessionAttendee[] = [];
  const seen = new Set<string>();

  const pushUnique = (attendee: SessionAttendee | null) => {
    if (!attendee) return;
    const key = attendee.name.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    result.push(attendee);
  };

  // 1. setup:study (if present in study)
  const studyEntry = entries.get('setup:study');
  if (studyEntry?.detail) {
    try {
      const parsed = JSON.parse(studyEntry.detail) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.facilitator === 'string' && parsed.facilitator.trim()) {
          pushUnique({
            id: newId(),
            name: parsed.facilitator.trim(),
            role: 'PHA Facilitator',
            discipline: 'Facilitator',
            qualifications: '',
          });
        }
        if (typeof parsed.scribe === 'string' && parsed.scribe.trim()) {
          pushUnique({
            id: newId(),
            name: parsed.scribe.trim(),
            role: 'Scribe',
            discipline: 'Scribe',
            qualifications: '',
          });
        }
        const teamList = parsed.team ?? parsed.attendees;
        if (Array.isArray(teamList)) {
          for (const member of teamList) {
            if (typeof member === 'string') {
              pushUnique(parseTeamLine(member));
            } else if (member && typeof member === 'object') {
              const m = member as Record<string, unknown>;
              const name = typeof m.name === 'string' ? m.name.trim() : '';
              if (!name) continue;
              const role = typeof m.role === 'string' ? m.role.trim() : '';
              const qualifications = typeof m.qualifications === 'string' ? m.qualifications.trim() : '';
              const company = typeof m.company === 'string' ? m.company.trim() : '';
              const discRaw = typeof m.discipline === 'string' && m.discipline.trim() ? m.discipline : role;
              pushUnique({
                id: newId(),
                name,
                role,
                discipline: normalizeDiscipline(discRaw),
                qualifications,
                ...(company ? { company } : {}),
              });
            }
          }
        } else if (typeof teamList === 'string') {
          for (const line of teamList.split(/\r?\n/)) pushUnique(parseTeamLine(line));
        }
      }
    } catch {
      // Ignore malformed setup:study
    }
  }

  // 2. setup:governance team roster
  const govEntry = entries.get('setup:governance');
  if (govEntry?.detail) {
    try {
      const parsed = JSON.parse(govEntry.detail) as { team?: unknown[] };
      if (Array.isArray(parsed?.team)) {
        for (const member of parsed.team) {
          if (!member || typeof member !== 'object') continue;
          const m = member as Record<string, unknown>;
          const name = typeof m.name === 'string' ? m.name.trim() : '';
          if (!name) continue;
          const role = typeof m.role === 'string' ? m.role.trim() : '';
          const disciplineRaw = typeof m.discipline === 'string' && m.discipline.trim() ? m.discipline : role;
          const company = typeof m.company === 'string' ? m.company.trim() : '';
          const qualifications = typeof m.qualifications === 'string' ? m.qualifications.trim() : '';
          pushUnique({
            id: newId(),
            name,
            role,
            discipline: normalizeDiscipline(disciplineRaw),
            qualifications,
            ...(company ? { company } : {}),
          });
        }
      }
    } catch {
      // Ignore malformed setup:governance
    }
  }

  // 3. setup:report-details cover fields
  const details = detailsOf(entries);
  if (details.facilitator?.trim()) {
    pushUnique({
      id: newId(),
      name: details.facilitator.trim(),
      role: 'PHA Facilitator',
      discipline: 'Facilitator',
      qualifications: '',
    });
  }
  if (details.scribe?.trim()) {
    pushUnique({
      id: newId(),
      name: details.scribe.trim(),
      role: 'Scribe',
      discipline: 'Scribe',
      qualifications: '',
    });
  }
  if (details.team?.trim()) {
    for (const line of details.team.split(/\r?\n/)) {
      pushUnique(parseTeamLine(line));
    }
  }

  return result;
}

// ---- Session Operations ----

export function getActiveSession(data: SessionLogData): WorkshopSession | null {
  if (!data.activeSessionId) return null;
  return data.sessions.find((s) => s.id === data.activeSessionId) ?? null;
}

export type StartSessionInput = {
  id?: string;
  label?: string;
  date?: string;
  startTime?: string;
  notes?: string;
  attendees?: SessionAttendee[];
  now?: Date;
};

export function startSession(data: SessionLogData, input: StartSessionInput = {}): SessionLogData {
  const now = input.now ?? new Date();
  const date = input.date?.trim() || formatLocalDate(now);
  const startTime = input.startTime?.trim() || formatLocalTime(now);
  const label = input.label?.trim() || suggestSessionLabel(data.sessions, now);

  // Close previously active session if it has no endTime yet.
  const prevSessions = data.sessions.map((s) =>
    s.id === data.activeSessionId && !s.endTime ? { ...s, endTime: startTime } : s,
  );

  // If no attendees supplied, carry over attendees from the most recent session if available.
  const inheritedAttendees =
    input.attendees ??
    (data.sessions.length > 0
      ? data.sessions[data.sessions.length - 1].attendees.map((a) => ({ ...a, id: newId() }))
      : []);

  const session: WorkshopSession = {
    id: input.id ?? newId(),
    label,
    date,
    startTime,
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    attendees: inheritedAttendees,
    touchedNodeIds: [],
  };

  return {
    ...data,
    activeSessionId: session.id,
    sessions: [...prevSessions, session],
  };
}

export function endActiveSession(data: SessionLogData, endTime?: string, now: Date = new Date()): SessionLogData {
  if (!data.activeSessionId) return data;
  const resolvedEnd = endTime?.trim() || formatLocalTime(now);
  return {
    ...data,
    activeSessionId: null,
    sessions: data.sessions.map((s) => (s.id === data.activeSessionId ? { ...s, endTime: resolvedEnd } : s)),
  };
}

export function setActiveSession(data: SessionLogData, sessionId: string | null): SessionLogData {
  if (sessionId === data.activeSessionId) return data;
  if (sessionId !== null && !data.sessions.some((s) => s.id === sessionId)) return data;
  return { ...data, activeSessionId: sessionId };
}

export function updateSession(
  data: SessionLogData,
  sessionId: string,
  patch: Partial<Pick<WorkshopSession, 'label' | 'date' | 'startTime' | 'endTime' | 'notes'>>,
): SessionLogData {
  let changed = false;
  const sessions = data.sessions.map((s) => {
    if (s.id !== sessionId) return s;
    changed = true;
    return { ...s, ...patch };
  });
  return changed ? { ...data, sessions } : data;
}

export function addAttendeeToSession(
  data: SessionLogData,
  sessionId: string,
  attendee: Omit<SessionAttendee, 'id'> & { id?: string },
): SessionLogData {
  const name = attendee.name.trim();
  if (!name) return data;
  let changed = false;
  const sessions = data.sessions.map((s) => {
    if (s.id !== sessionId) return s;
    changed = true;
    const created: SessionAttendee = {
      id: attendee.id ?? newId(),
      name,
      role: attendee.role.trim(),
      discipline: attendee.discipline,
      qualifications: attendee.qualifications.trim(),
      ...(attendee.company?.trim() ? { company: attendee.company.trim() } : {}),
    };
    return { ...s, attendees: [...s.attendees, created] };
  });
  return changed ? { ...data, sessions } : data;
}

export function updateAttendeeInSession(
  data: SessionLogData,
  sessionId: string,
  attendeeId: string,
  patch: Partial<Omit<SessionAttendee, 'id'>>,
): SessionLogData {
  let changed = false;
  const sessions = data.sessions.map((s) => {
    if (s.id !== sessionId) return s;
    const attendees = s.attendees.map((a) => {
      if (a.id !== attendeeId) return a;
      changed = true;
      const next: SessionAttendee = { ...a, ...patch };
      if (!next.company?.trim()) delete next.company;
      return next;
    });
    return changed ? { ...s, attendees } : s;
  });
  return changed ? { ...data, sessions } : data;
}

export function removeAttendeeFromSession(
  data: SessionLogData,
  sessionId: string,
  attendeeId: string,
): SessionLogData {
  let changed = false;
  const sessions = data.sessions.map((s) => {
    if (s.id !== sessionId) return s;
    const filtered = s.attendees.filter((a) => a.id !== attendeeId);
    if (filtered.length === s.attendees.length) return s;
    changed = true;
    return { ...s, attendees: filtered };
  });
  return changed ? { ...data, sessions } : data;
}

/**
 * Idempotently stamps `nodeId` into the active session's `touchedNodeIds`.
 * Returns the exact same `data` reference if there is no active session,
 * `nodeId` is empty, or `nodeId` is already stamped.
 */
export function stampNodeInActiveSession(data: SessionLogData, nodeId: string): SessionLogData {
  if (!nodeId || !data.activeSessionId) return data;
  const idx = data.sessions.findIndex((s) => s.id === data.activeSessionId);
  if (idx < 0) return data;
  const active = data.sessions[idx];
  if (active.touchedNodeIds.includes(nodeId)) return data;
  const nextSessions = [...data.sessions];
  nextSessions[idx] = { ...active, touchedNodeIds: [...active.touchedNodeIds, nodeId] };
  return { ...data, sessions: nextSessions };
}

// ---- Parking Lot & PSI Gap Operations ----

export type AddParkingLotInput = {
  id?: string;
  category: ParkingLotCategory;
  title: string;
  detail?: string;
  nodeId?: string;
  owner?: string;
  sessionId?: string;
  createdAt?: string;
};

export function addParkingLotItem(data: SessionLogData, input: AddParkingLotInput): SessionLogData {
  const title = input.title.trim();
  if (!title) return data;
  const item: ParkingLotItem = {
    id: input.id ?? newId(),
    category: input.category,
    title,
    detail: (input.detail ?? '').trim(),
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    owner: (input.owner ?? '').trim(),
    resolved: false,
    createdAt: input.createdAt ?? new Date().toISOString(),
    ...(input.sessionId ?? data.activeSessionId ? { sessionId: input.sessionId ?? data.activeSessionId! } : {}),
  };
  return { ...data, parkingLot: [item, ...data.parkingLot] };
}

export function updateParkingLotItem(
  data: SessionLogData,
  itemId: string,
  patch: Partial<Pick<ParkingLotItem, 'category' | 'title' | 'detail' | 'nodeId' | 'owner'>>,
): SessionLogData {
  let changed = false;
  const parkingLot = data.parkingLot.map((item) => {
    if (item.id !== itemId) return item;
    changed = true;
    const next: ParkingLotItem = { ...item, ...patch };
    if (!next.nodeId) delete next.nodeId;
    return next;
  });
  return changed ? { ...data, parkingLot } : data;
}

export function toggleParkingLotResolved(
  data: SessionLogData,
  itemId: string,
  resolvedAt: string = new Date().toISOString(),
): SessionLogData {
  let changed = false;
  const parkingLot = data.parkingLot.map((item) => {
    if (item.id !== itemId) return item;
    changed = true;
    if (item.resolved) {
      const next: ParkingLotItem = { ...item, resolved: false };
      delete next.resolvedAt;
      return next;
    }
    return { ...item, resolved: true, resolvedAt };
  });
  return changed ? { ...data, parkingLot } : data;
}

export function deleteParkingLotItem(data: SessionLogData, itemId: string): SessionLogData {
  const filtered = data.parkingLot.filter((item) => item.id !== itemId);
  return filtered.length === data.parkingLot.length ? data : { ...data, parkingLot: filtered };
}

// ---- OSHA 29 CFR 1910.119(e)(4) Attendance & Qualification Matrix ----

export type AttendanceMatrixRow = {
  nodeId: string;
  nodeNumber: number;
  nodeName: string;
  sessions: { id: string; label: string; date: string; startTime: string; endTime?: string }[];
  disciplinesCovered: AttendeeDiscipline[];
  missingRequiredDisciplines: AttendeeDiscipline[];
  compliant: boolean;
  unreviewed: boolean;
  attendees: SessionAttendee[];
};

export type AttendanceMatrix = {
  standard: 'OSHA PSM 29 CFR 1910.119(e)(4)';
  requiredDisciplines: AttendeeDiscipline[];
  totalNodes: number;
  reviewedNodes: number;
  compliantNodes: number;
  nonCompliantNodes: number;
  unreviewedNodes: number;
  rows: AttendanceMatrixRow[];
  allAttendees: SessionAttendee[];
};

function mergeAttendees(list: SessionAttendee[]): SessionAttendee[] {
  const byKey = new Map<string, SessionAttendee>();
  for (const a of list) {
    const key = `${a.name.trim().toLowerCase()}|${a.discipline}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...a });
    } else {
      const role = existing.role || a.role;
      const qualifications =
        existing.qualifications && a.qualifications && existing.qualifications !== a.qualifications
          ? `${existing.qualifications}; ${a.qualifications}`
          : existing.qualifications || a.qualifications;
      const company = existing.company || a.company;
      byKey.set(key, {
        ...existing,
        role,
        qualifications,
        ...(company ? { company } : {}),
      });
    }
  }
  return [...byKey.values()];
}

/**
 * Builds the OSHA PSM 29 CFR 1910.119(e)(4) Team Attendance & Qualification Matrix.
 * Evaluates every study node for reviewed sessions, covered disciplines, qualified attendees,
 * and flags any node missing Operations, Maintenance, or Engineering representation.
 */
export function buildAttendanceMatrix(data: SessionLogData, entries: Entries): AttendanceMatrix {
  const index = buildIndex(entries);
  const rows: AttendanceMatrixRow[] = index.nodes.map((node, i) => {
    const matchingSessions = data.sessions.filter((s) => s.touchedNodeIds.includes(node.id));
    const attendees = mergeAttendees(matchingSessions.flatMap((s) => s.attendees));
    const coveredSet = new Set(attendees.map((a) => a.discipline));
    const disciplinesCovered = ATTENDEE_DISCIPLINES.filter((d) => coveredSet.has(d));
    const missingRequiredDisciplines = REQUIRED_OSHA_DISCIPLINES.filter((d) => !coveredSet.has(d));
    const unreviewed = matchingSessions.length === 0;
    const compliant = !unreviewed && missingRequiredDisciplines.length === 0;

    return {
      nodeId: node.id,
      nodeNumber: i + 1,
      nodeName: node.text || `Node ${i + 1}`,
      sessions: matchingSessions.map((s) => ({
        id: s.id,
        label: s.label,
        date: s.date,
        startTime: s.startTime,
        ...(s.endTime ? { endTime: s.endTime } : {}),
      })),
      disciplinesCovered,
      missingRequiredDisciplines,
      compliant,
      unreviewed,
      attendees,
    };
  });

  const allAttendees = mergeAttendees(data.sessions.flatMap((s) => s.attendees));
  const reviewedNodes = rows.filter((r) => !r.unreviewed).length;
  const compliantNodes = rows.filter((r) => r.compliant).length;
  const unreviewedNodes = rows.filter((r) => r.unreviewed).length;
  const nonCompliantNodes = rows.filter((r) => !r.unreviewed && !r.compliant).length;

  return {
    standard: 'OSHA PSM 29 CFR 1910.119(e)(4)',
    requiredDisciplines: [...REQUIRED_OSHA_DISCIPLINES],
    totalNodes: rows.length,
    reviewedNodes,
    compliantNodes,
    nonCompliantNodes,
    unreviewedNodes,
    rows,
    allAttendees,
  };
}

function mdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/** Formats the OSHA 29 CFR 1910.119(e)(4) attendance & qualification matrix as Markdown for reports. */
export function formatAttendanceMatrixMarkdown(matrix: AttendanceMatrix): string {
  const lines: string[] = [
    `## Team Attendance & Qualification Matrix (${matrix.standard})`,
    '',
    `- **Nodes Compliant:** ${matrix.compliantNodes} of ${matrix.totalNodes}`,
    `- **Nodes with Discipline Gaps:** ${matrix.nonCompliantNodes}`,
    `- **Unreviewed Nodes:** ${matrix.unreviewedNodes}`,
    `- **Required Disciplines:** ${matrix.requiredDisciplines.join(', ')}`,
    '',
  ];

  if (matrix.rows.length === 0) {
    lines.push('_No study nodes recorded._');
  } else {
    lines.push('| Node | Sessions Reviewed | Disciplines Covered | Qualified Attendees | Compliance Status |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const row of matrix.rows) {
      const nodeLabel = `Node ${row.nodeNumber}: ${row.nodeName}`;
      const sessionsText =
        row.sessions.length > 0
          ? row.sessions.map((s) => `${s.label} (${s.date})`).join('; ')
          : 'Not stamped';
      const discText = row.disciplinesCovered.length > 0 ? row.disciplinesCovered.join(', ') : 'None';
      const attendeesText =
        row.attendees.length > 0
          ? row.attendees
              .map((a) => {
                const creds = [a.discipline, a.qualifications].filter(Boolean).join(', ');
                return creds ? `${a.name} (${creds})` : a.name;
              })
              .join('; ')
          : '—';
      const status = row.unreviewed
        ? 'Unreviewed'
        : row.compliant
          ? 'Compliant'
          : `GAP: Missing ${row.missingRequiredDisciplines.join(', ')}`;
      lines.push(
        `| ${mdCell(nodeLabel)} | ${mdCell(sessionsText)} | ${mdCell(discText)} | ${mdCell(attendeesText)} | ${mdCell(status)} |`,
      );
    }
  }

  const flagged = matrix.rows.filter((r) => !r.compliant);
  if (flagged.length > 0) {
    lines.push('', '### Representation Gaps Requiring Follow-Up', '');
    for (const row of flagged) {
      if (row.unreviewed) {
        lines.push(`- **Node ${row.nodeNumber}: ${row.nodeName}** — Not yet reviewed in a stamped workshop session.`);
      } else {
        lines.push(
          `- **Node ${row.nodeNumber}: ${row.nodeName}** — Missing required representation: ${row.missingRequiredDisciplines.join(', ')}.`,
        );
      }
    }
  }

  if (matrix.allAttendees.length > 0) {
    lines.push('', '### Team Qualifications Roster', '');
    lines.push('| Name | Role | Discipline | Qualifications / Credentials | Company |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const a of matrix.allAttendees) {
      lines.push(
        `| ${mdCell(a.name)} | ${mdCell(a.role || '—')} | ${mdCell(a.discipline)} | ${mdCell(a.qualifications || '—')} | ${mdCell(a.company || '—')} |`,
      );
    }
  }

  return lines.join('\n');
}

/** Formats the Parking Lot & PSI Gaps appendix as Markdown for PDF/DOCX/HTML reports. */
export function formatParkingLotAppendix(data: SessionLogData, entries: Entries): string {
  const index = buildIndex(entries);
  const nodeMap = new Map<string, string>();
  index.nodes.forEach((n, i) => nodeMap.set(n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`));

  const openItems = data.parkingLot.filter((i) => !i.resolved);
  const openPsi = openItems.filter((i) => i.category === 'psi-gap');

  const lines: string[] = [
    '## Appendix: Parking Lot & Process Safety Information (PSI) Gaps',
    '',
    `- **Total Items:** ${data.parkingLot.length} (${openItems.length} open, ${data.parkingLot.length - openItems.length} resolved)`,
    `- **Open PSI Gaps:** ${openPsi.length}`,
    '',
  ];

  if (data.parkingLot.length === 0) {
    lines.push('_No parking lot items or PSI gaps recorded._');
    return lines.join('\n');
  }

  lines.push('| Category | Item | Detail | Linked Node | Owner | Status |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const item of data.parkingLot) {
    const nodeLabel = item.nodeId ? (nodeMap.get(item.nodeId) ?? item.nodeId) : 'Study-wide';
    const status = item.resolved ? 'Resolved' : 'Open';
    lines.push(
      `| ${mdCell(PARKING_LOT_CATEGORY_LABELS[item.category])} | ${mdCell(item.title)} | ${mdCell(item.detail || '—')} | ${mdCell(nodeLabel)} | ${mdCell(item.owner || 'Unassigned')} | ${status} |`,
    );
  }

  return lines.join('\n');
}

// ---- Daily Workshop Wrap-Up Generator ----

export type WrapUpTouchedNode = {
  id: string;
  number: number;
  name: string;
  intent: string;
  deviationCount: number;
  scenarioCount: number;
};

export type WrapUpRiskFinding = {
  causeId: string;
  ref: string;
  nodeId: string;
  nodeName: string;
  deviationName: string;
  cause: string;
  consequence: string;
  riskName: string;
  riskCode: string;
  riskColor: string;
  stageName: string;
  isResidual: boolean;
};

export type WrapUpRecommendation = {
  itemId: string;
  ref: string;
  text: string;
  nodeNames: string[];
  causeRefs: string[];
  owner?: string;
  status?: string;
};

export type WrapUpPsiGap = ParkingLotItem & { nodeName?: string };

export type DailyWrapUpSummary = {
  date: string;
  studyTitle: string;
  sessions: WorkshopSession[];
  touchedNodes: WrapUpTouchedNode[];
  highRiskFindings: WrapUpRiskFinding[];
  openRecommendations: WrapUpRecommendation[];
  openPsiGaps: WrapUpPsiGap[];
  openParkingLotCount: number;
  attendanceWarnings: { nodeId: string; nodeName: string; missing: AttendeeDiscipline[] }[];
  markdown: string;
  emailText: string;
  printableHtml: string;
};

function isHighRiskLevel(matrix: Matrix, risk: RiskLevel): boolean {
  if (/high|critical|extreme|intolerable|unacceptable|severe/i.test(risk.name)) return true;
  const idx = matrix.risks.findIndex((r) => r.id === risk.id);
  if (idx < 0 || matrix.risks.length === 0) return false;
  if (matrix.risks.length >= 4) return idx >= matrix.risks.length - 2;
  return idx === matrix.risks.length - 1;
}

function isClosedRecommendation(item: Entry): boolean {
  const status = (item.values['col.status'] ?? item.values.status ?? '').trim().toLowerCase();
  return /^(closed|complete|completed|verified|done|cancelled|canceled|rejected)$/.test(status);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates the 4:30 PM Daily Workshop Wrap-Up brief for a given date (defaults to active session date,
 * most recent session date, or today). Returns structured data plus Markdown, plain email text, and printable HTML.
 */
export function buildDailyWrapUp(
  data: SessionLogData,
  entries: Entries,
  date?: string,
  studyTitle?: string,
): DailyWrapUpSummary {
  const active = getActiveSession(data);
  const targetDate =
    date?.trim() ||
    active?.date ||
    (data.sessions.length > 0 ? data.sessions[data.sessions.length - 1].date : formatLocalDate(new Date()));

  const details = detailsOf(entries);
  const resolvedTitle = studyTitle?.trim() || details.title?.trim() || 'PHA / HAZOP Study';
  const index = buildIndex(entries);
  const matrix = matrixOf(entries);

  const daySessions = data.sessions.filter((s) => s.date === targetDate);
  const touchedIdSet = new Set<string>();
  for (const s of daySessions) {
    for (const id of s.touchedNodeIds) touchedIdSet.add(id);
  }

  const nodeNumberMap = new Map<string, number>();
  const nodeNameMap = new Map<string, string>();
  index.nodes.forEach((n, i) => {
    nodeNumberMap.set(n.id, i + 1);
    nodeNameMap.set(n.id, n.text || `Node ${i + 1}`);
  });

  const touchedNodes: WrapUpTouchedNode[] = index.nodes
    .filter((n) => touchedIdSet.has(n.id))
    .map((node) => {
      const deviations = index.childrenOf(node.id);
      const scenarioCount = deviations.reduce((acc, d) => acc + index.childrenOf(d.id).length, 0);
      return {
        id: node.id,
        number: nodeNumberMap.get(node.id) ?? 0,
        name: nodeNameMap.get(node.id) ?? node.text,
        intent: node.detail,
        deviationCount: deviations.length,
        scenarioCount,
      };
    });

  // Scope for findings & recommendations: today's touched nodes if any, otherwise whole study.
  const scopeNodeIds = touchedIdSet.size > 0 ? touchedIdSet : new Set(index.nodes.map((n) => n.id));

  const highRiskFindings: WrapUpRiskFinding[] = [];
  const recMap = new Map<string, WrapUpRecommendation>();
  let recCounter = 0;
  const recRefById = new Map<string, string>();

  // Assign stable R1..Rn refs in study order (matching report-content.ts).
  index.nodes.forEach((node, nIdx) => {
    const nodeNum = nIdx + 1;
    const nodeName = nodeNameMap.get(node.id) ?? `Node ${nodeNum}`;
    const inScope = scopeNodeIds.has(node.id);

    index.childrenOf(node.id).forEach((deviation, dIdx) => {
      index.childrenOf(deviation.id).forEach((scenario, cIdx) => {
        const ref = `${nodeNum}.${dIdx + 1}.${cIdx + 1}`;

        // Link recommendations in study order so R-numbers remain stable.
        for (const { item } of linkedItems(entries, index, scenario.id, 'recommendation')) {
          if (!recRefById.has(item.id)) {
            recRefById.set(item.id, `R${++recCounter}`);
          }
          if (inScope && !isClosedRecommendation(item)) {
            const existing = recMap.get(item.id);
            const nodeLabel = `Node ${nodeNum}: ${nodeName}`;
            if (existing) {
              if (!existing.nodeNames.includes(nodeLabel)) existing.nodeNames.push(nodeLabel);
              if (!existing.causeRefs.includes(ref)) existing.causeRefs.push(ref);
            } else {
              const owner = (item.values['col.owner'] ?? item.values.owner ?? '').trim() || undefined;
              const status = (item.values['col.status'] ?? item.values.status ?? '').trim() || undefined;
              recMap.set(item.id, {
                itemId: item.id,
                ref: recRefById.get(item.id)!,
                text: item.text,
                nodeNames: [nodeLabel],
                causeRefs: [ref],
                ...(owner ? { owner } : {}),
                ...(status ? { status } : {}),
              });
            }
          }
        }

        if (!inScope || matrix.stages.length === 0) return;

        // Evaluate latest rated stage (residual if rated, else initial).
        let chosenStage = matrix.stages[matrix.stages.length - 1];
        let chosenRating = ratingOf(matrix, scenario, chosenStage.id);
        let isResidual = matrix.stages.length > 1;
        if (!chosenRating.worst) {
          for (let sIdx = matrix.stages.length - 2; sIdx >= 0; sIdx--) {
            const candidateStage = matrix.stages[sIdx];
            const candidateRating = ratingOf(matrix, scenario, candidateStage.id);
            if (candidateRating.worst) {
              chosenStage = candidateStage;
              chosenRating = candidateRating;
              isResidual = sIdx > 0;
              break;
            }
          }
        }

        if (chosenRating.worst && isHighRiskLevel(matrix, chosenRating.worst.risk)) {
          highRiskFindings.push({
            causeId: scenario.id,
            ref,
            nodeId: node.id,
            nodeName: `Node ${nodeNum}: ${nodeName}`,
            deviationName: deviation.text || 'Deviation',
            cause: scenario.text || '(No cause written)',
            consequence: scenario.detail || '(No consequence written)',
            riskName: chosenRating.worst.risk.name,
            riskCode: ratingText(chosenRating),
            riskColor: chosenRating.worst.risk.color,
            stageName: chosenStage.name,
            isResidual,
          });
        }
      });
    });
  });

  const openRecommendations = [...recMap.values()];

  const openPsiGaps: WrapUpPsiGap[] = data.parkingLot
    .filter((item) => item.category === 'psi-gap' && !item.resolved)
    .map((item) => ({
      ...item,
      ...(item.nodeId && nodeNameMap.has(item.nodeId)
        ? { nodeName: `Node ${nodeNumberMap.get(item.nodeId)}: ${nodeNameMap.get(item.nodeId)}` }
        : {}),
    }));

  const openParkingLotCount = data.parkingLot.filter((item) => !item.resolved).length;

  // Attendance warnings for today's touched nodes.
  const attendanceMatrix = buildAttendanceMatrix(data, entries);
  const attendanceWarnings = attendanceMatrix.rows
    .filter((row) => touchedIdSet.has(row.nodeId) && !row.compliant)
    .map((row) => ({
      nodeId: row.nodeId,
      nodeName: `Node ${row.nodeNumber}: ${row.nodeName}`,
      missing: row.missingRequiredDisciplines,
    }));

  const base = {
    date: targetDate,
    studyTitle: resolvedTitle,
    sessions: daySessions,
    touchedNodes,
    highRiskFindings,
    openRecommendations,
    openPsiGaps,
    openParkingLotCount,
    attendanceWarnings,
  };

  return {
    ...base,
    markdown: formatWrapUpMarkdown(base),
    emailText: formatWrapUpEmail(base),
    printableHtml: formatWrapUpHtml(base),
  };
}

type WrapUpCore = Omit<DailyWrapUpSummary, 'markdown' | 'emailText' | 'printableHtml'>;

function formatWrapUpMarkdown(s: WrapUpCore): string {
  const lines: string[] = [
    `# Daily PHA Workshop Wrap-Up — ${s.studyTitle}`,
    `**Date:** ${s.date}`,
    '',
    '## Executive Summary',
    `- **Sessions Held:** ${s.sessions.length > 0 ? s.sessions.map((x) => `${x.label} (${x.attendees.length} present)`).join(', ') : 'None logged'}`,
    `- **Nodes Reviewed Today:** ${s.touchedNodes.length}`,
    `- **Active High-Risk Findings:** ${s.highRiskFindings.length}`,
    `- **Open Recommendations:** ${s.openRecommendations.length}`,
    `- **Open PSI Gaps:** ${s.openPsiGaps.length} (${s.openParkingLotCount} total open parking lot items)`,
    '',
  ];

  if (s.attendanceWarnings.length > 0) {
    lines.push('## OSHA 29 CFR 1910.119(e)(4) Attendance Alerts', '');
    for (const w of s.attendanceWarnings) {
      lines.push(`- **${w.nodeName}:** Missing ${w.missing.join(', ')} representation.`);
    }
    lines.push('');
  }

  lines.push('## Nodes Reviewed Today', '');
  if (s.touchedNodes.length === 0) {
    lines.push('_No nodes were stamped during sessions on this date._', '');
  } else {
    lines.push('| Node | Design Intent | Deviations | Scenarios |');
    lines.push('| --- | --- | --- | --- |');
    for (const n of s.touchedNodes) {
      lines.push(`| Node ${n.number}: ${mdCell(n.name)} | ${mdCell(n.intent || '—')} | ${n.deviationCount} | ${n.scenarioCount} |`);
    }
    lines.push('');
  }

  lines.push('## Active High-Risk Findings', '');
  if (s.highRiskFindings.length === 0) {
    lines.push('_No active High-Risk scenarios identified in scope._', '');
  } else {
    lines.push('| Ref | Node | Deviation | Cause | Consequence | Risk Rating |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const f of s.highRiskFindings) {
      lines.push(
        `| ${f.ref} | ${mdCell(f.nodeName)} | ${mdCell(f.deviationName)} | ${mdCell(f.cause)} | ${mdCell(f.consequence)} | ${mdCell(`${f.riskCode} (${f.stageName})`)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Open Recommendations', '');
  if (s.openRecommendations.length === 0) {
    lines.push('_No open recommendations in scope._', '');
  } else {
    for (const r of s.openRecommendations) {
      const meta = [r.nodeNames.join(', '), r.owner ? `Owner: ${r.owner}` : ''].filter(Boolean).join(' · ');
      lines.push(`- **${r.ref}:** ${r.text}${meta ? ` _(${meta})_` : ''}`);
    }
    lines.push('');
  }

  lines.push('## Open PSI Gaps', '');
  if (s.openPsiGaps.length === 0) {
    lines.push('_No open Process Safety Information (PSI) gaps._', '');
  } else {
    for (const g of s.openPsiGaps) {
      const meta = [g.nodeName ?? 'Study-wide', g.owner ? `Owner: ${g.owner}` : 'Unassigned'].join(' · ');
      lines.push(`- **${g.title}** (${meta})${g.detail ? ` — ${g.detail}` : ''}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

function formatWrapUpEmail(s: WrapUpCore): string {
  const lines: string[] = [
    `Subject: Daily PHA Workshop Wrap-Up — ${s.studyTitle} (${s.date})`,
    '',
    'Team,',
    '',
    `Here is the ${s.date} daily wrap-up for ${s.studyTitle}:`,
    '',
    'SUMMARY',
    `  Sessions:             ${s.sessions.length > 0 ? s.sessions.map((x) => `${x.label} (${x.attendees.length} present)`).join(', ') : 'None logged'}`,
    `  Nodes Reviewed Today: ${s.touchedNodes.length}`,
    `  High-Risk Findings:   ${s.highRiskFindings.length}`,
    `  Open Recommendations: ${s.openRecommendations.length}`,
    `  Open PSI Gaps:        ${s.openPsiGaps.length}`,
    '',
  ];

  if (s.attendanceWarnings.length > 0) {
    lines.push('OSHA 29 CFR 1910.119(e)(4) ATTENDANCE ALERTS');
    for (const w of s.attendanceWarnings) {
      lines.push(`  ! ${w.nodeName}: Missing ${w.missing.join(', ')}`);
    }
    lines.push('');
  }

  lines.push('NODES REVIEWED TODAY');
  if (s.touchedNodes.length === 0) {
    lines.push('  (None stamped on this date)');
  } else {
    for (const n of s.touchedNodes) {
      lines.push(`  - Node ${n.number}: ${n.name} (${n.deviationCount} deviations, ${n.scenarioCount} scenarios)`);
    }
  }
  lines.push('');

  lines.push('HIGH-RISK FINDINGS');
  if (s.highRiskFindings.length === 0) {
    lines.push('  (None in scope)');
  } else {
    for (const f of s.highRiskFindings) {
      lines.push(`  - [${f.ref}] ${f.nodeName} / ${f.deviationName}: ${f.cause}`);
      lines.push(`      Consequence: ${f.consequence}`);
      lines.push(`      Rating: ${f.riskCode} (${f.stageName})`);
    }
  }
  lines.push('');

  lines.push('OPEN RECOMMENDATIONS');
  if (s.openRecommendations.length === 0) {
    lines.push('  (None in scope)');
  } else {
    for (const r of s.openRecommendations) {
      lines.push(`  - ${r.ref}: ${r.text} [${r.nodeNames.join(', ')}${r.owner ? `; Owner: ${r.owner}` : ''}]`);
    }
  }
  lines.push('');

  lines.push('OPEN PSI GAPS');
  if (s.openPsiGaps.length === 0) {
    lines.push('  (None open)');
  } else {
    for (const g of s.openPsiGaps) {
      lines.push(`  - ${g.title} [${g.nodeName ?? 'Study-wide'}; Owner: ${g.owner || 'Unassigned'}]`);
      if (g.detail) lines.push(`      ${g.detail}`);
    }
  }
  lines.push('');
  lines.push('Generated by Hazwright PHA Workshop Suite.');

  return lines.join('\n');
}

function formatWrapUpHtml(s: WrapUpCore): string {
  const nodesHtml =
    s.touchedNodes.length === 0
      ? '<p class="muted">No nodes were stamped during sessions on this date.</p>'
      : `<table><thead><tr><th>Node</th><th>Design Intent</th><th>Deviations</th><th>Scenarios</th></tr></thead><tbody>${s.touchedNodes
          .map(
            (n) =>
              `<tr><td><strong>Node ${n.number}: ${escapeHtml(n.name)}</strong></td><td>${escapeHtml(n.intent || '—')}</td><td>${n.deviationCount}</td><td>${n.scenarioCount}</td></tr>`,
          )
          .join('')}</tbody></table>`;

  const findingsHtml =
    s.highRiskFindings.length === 0
      ? '<p class="muted">No active High-Risk scenarios identified in scope.</p>'
      : `<table><thead><tr><th>Ref</th><th>Node / Deviation</th><th>Cause &amp; Consequence</th><th>Risk</th></tr></thead><tbody>${s.highRiskFindings
          .map(
            (f) =>
              `<tr><td><code>${escapeHtml(f.ref)}</code></td><td><strong>${escapeHtml(f.nodeName)}</strong><br/>${escapeHtml(f.deviationName)}</td><td>${escapeHtml(f.cause)}<br/><span class="muted">${escapeHtml(f.consequence)}</span></td><td><span class="badge" style="background:${escapeHtml(f.riskColor)};color:#fff">${escapeHtml(f.riskCode)}</span><br/><small>${escapeHtml(f.stageName)}</small></td></tr>`,
          )
          .join('')}</tbody></table>`;

  const recsHtml =
    s.openRecommendations.length === 0
      ? '<p class="muted">No open recommendations in scope.</p>'
      : `<ul>${s.openRecommendations
          .map(
            (r) =>
              `<li><strong>${escapeHtml(r.ref)}:</strong> ${escapeHtml(r.text)} <span class="muted">(${escapeHtml(r.nodeNames.join(', '))}${r.owner ? ` · Owner: ${escapeHtml(r.owner)}` : ''})</span></li>`,
          )
          .join('')}</ul>`;

  const psiHtml =
    s.openPsiGaps.length === 0
      ? '<p class="muted">No open PSI gaps.</p>'
      : `<ul>${s.openPsiGaps
          .map(
            (g) =>
              `<li><strong>${escapeHtml(g.title)}</strong> <span class="muted">(${escapeHtml(g.nodeName ?? 'Study-wide')} · Owner: ${escapeHtml(g.owner || 'Unassigned')})</span>${g.detail ? `<br/><span class="muted">${escapeHtml(g.detail)}</span>` : ''}</li>`,
          )
          .join('')}</ul>`;

  const warningsHtml =
    s.attendanceWarnings.length === 0
      ? ''
      : `<div class="alert"><strong>OSHA 29 CFR 1910.119(e)(4) Representation Alerts:</strong><ul>${s.attendanceWarnings
          .map((w) => `<li><strong>${escapeHtml(w.nodeName)}:</strong> Missing ${escapeHtml(w.missing.join(', '))}</li>`)
          .join('')}</ul></div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Daily Workshop Wrap-Up — ${escapeHtml(s.studyTitle)} (${escapeHtml(s.date)})</title>
<style>
  body { font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; color: #18212d; margin: 32px; line-height: 1.45; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.04em; color: #4a5567; margin: 22px 0 8px; border-bottom: 1px solid #dde4ed; padding-bottom: 4px; }
  .meta { color: #4a5567; font-size: 13px; margin-bottom: 16px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
  .kpi { border: 1px solid #dde4ed; border-radius: 6px; padding: 10px 12px; background: #f6f8fb; }
  .kpi strong { display: block; font-size: 20px; color: #18212d; }
  .kpi span { font-size: 12px; color: #4a5567; }
  .alert { border: 1px solid #92400e; background: #fef3c7; color: #92400e; padding: 10px 14px; border-radius: 6px; margin-bottom: 16px; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #dde4ed; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f6f8fb; font-weight: 600; }
  ul { padding-left: 20px; font-size: 13px; }
  li { margin-bottom: 6px; }
  .muted { color: #4a5567; font-size: 12px; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-weight: 600; font-size: 12px; }
  @media print { body { margin: 16px; } }
</style>
</head>
<body>
  <h1>Daily PHA Workshop Wrap-Up — ${escapeHtml(s.studyTitle)}</h1>
  <div class="meta">Date: <strong>${escapeHtml(s.date)}</strong> · Sessions: ${escapeHtml(s.sessions.map((x) => x.label).join(', ') || 'None logged')}</div>
  <div class="kpis">
    <div class="kpi"><strong>${s.touchedNodes.length}</strong><span>Nodes Reviewed</span></div>
    <div class="kpi"><strong>${s.highRiskFindings.length}</strong><span>High-Risk Findings</span></div>
    <div class="kpi"><strong>${s.openRecommendations.length}</strong><span>Open Recommendations</span></div>
    <div class="kpi"><strong>${s.openPsiGaps.length}</strong><span>Open PSI Gaps</span></div>
  </div>
  ${warningsHtml}
  <h2>Nodes Reviewed Today</h2>
  ${nodesHtml}
  <h2>Active High-Risk Findings</h2>
  ${findingsHtml}
  <h2>Open Recommendations</h2>
  ${recsHtml}
  <h2>Open PSI Gaps</h2>
  ${psiHtml}
</body>
</html>`;
}
