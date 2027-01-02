import type { Action } from '../study/api';
import { governanceOf, type ParkingCategory } from '../study/governance';
import type { Entries } from '../study/model';
import {
  ATTENDEE_DISCIPLINES,
  formatLocalDate,
  getActiveSession,
  inferDiscipline,
  serializeSessionLog,
  sessionsOf,
  stampNodeInActiveSession,
  type AttendeeDiscipline,
  type ParkingLotCategory,
  type SessionAttendee,
  type WorkshopSession,
} from '../study/session-log';

const DEFAULT_GOV_CHECKLIST_IDS = new Set(['human-factors', 'facility-siting', 'previous-incidents']);

export function mapGovParkingCategory(cat: ParkingCategory): ParkingLotCategory {
  if (cat === 'question') return 'question';
  if (cat === 'data-needed') return 'psi-gap';
  if (cat === 'action') return 'action';
  if (cat === 'follow-up') return 'follow-up';
  return 'off-topic';
}

function enclosingNodeId(entries: Entries, id: string | null | undefined): string | null {
  for (let cur = id ? entries.get(id) : undefined, g = 0; cur && g < 12; g++) {
    if (cur.kind === 'node') return cur.id;
    cur = cur.parent ? entries.get(cur.parent) : undefined;
  }
  return null;
}

export function resolveNodeIdBeforeAction(entries: Entries, action: Action): string | null {
  switch (action.do) {
    case 'addDeviation':
      return action.node;
    case 'addScenario':
      return enclosingNodeId(entries, action.deviation);
    case 'addConsequence':
      return enclosingNodeId(entries, action.cause);
    case 'mergeCauses':
      return enclosingNodeId(entries, action.into);
    case 'addItem':
      return enclosingNodeId(entries, action.scenario);
    case 'addRecommendation':
      return enclosingNodeId(entries, action.values?.['rec.node']);
    case 'editItem':
      return enclosingNodeId(entries, action.link);
    case 'setText':
    case 'setValues':
    case 'copyScenario':
    case 'copyCause':
    case 'move':
    case 'delete':
      return enclosingNodeId(entries, action.id);
    case 'copyScenarioTo':
    case 'moveConsequence':
      return enclosingNodeId(entries, action.targetCause) ?? enclosingNodeId(entries, action.id);
    case 'batch':
      for (const sub of action.actions) {
        const found = resolveNodeIdBeforeAction(entries, sub);
        if (found) return found;
      }
      return null;
    default:
      return null;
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
    case 'addRecommendation': return 'add recommendation';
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
    const cl = await import('../checklists/checklists');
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

export const baseFileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
