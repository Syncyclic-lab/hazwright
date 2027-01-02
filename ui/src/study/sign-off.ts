// Who approves the study, what each of them decided and when. Kept as `setup:signoff`.
// Until someone edits it, the list is the study's team, and nothing is stored.
import type { Action } from './api';
import { newId } from './columns';
import type { Entries, Entry } from './model';
import { PREP_ID, rawOf } from './prior';
import { REC_KEY } from './recommendations';
import { teamOf, type StudyMember } from './study-details';
import { dueInDays } from './tracking';

const SIGN_OFF_ID = 'setup:signoff';

export const DECISIONS = [
  ['notYet', 'Not yet'],
  ['approved', 'Approved'],
  ['approvedWithComments', 'Approved with comments'],
  ['notApproved', 'Not approved'],
] as const;
export type Decision = (typeof DECISIONS)[number][0];
export const decisionLabel = (d: Decision): string => DECISIONS.find(([id]) => id === d)![1];
export const isDecision = (v: unknown): v is Decision => DECISIONS.some(([id]) => id === v);

export type Signer = {
  id: string;
  name: string;
  role: string;
  decision: Decision;
  /** As the date boxes store it: 2026-12-31, or empty. */
  date: string;
  comment: string;
  /** What the study said when it was approved (`studyMark`), to tell whether it has changed since. */
  approvedStudy?: string;
};

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const key = (name: string) => name.trim().toLowerCase();
const isApproval = (d: Decision) => d === 'approved' || d === 'approvedWithComments';

/** What was saved, or null while the list is still the team's. */
function saved(entries: Entries): Signer[] | null {
  const { people } = rawOf(entries, SIGN_OFF_ID);
  if (!Array.isArray(people)) return null;
  return people.filter((p) => p && typeof p === 'object').map((p: Record<string, unknown>, i): Signer => ({
    id: text(p.id) || `row:${i}`, name: text(p.name), role: text(p.role), decision: isDecision(p.decision) ? p.decision : 'notYet',
    date: text(p.date), comment: text(p.comment), ...(text(p.approvedStudy) ? { approvedStudy: text(p.approvedStudy) } : {}),
  }));
}

const roleOf = (m: StudyMember) => m.role || (m.discipline === 'Other' ? '' : m.discipline);

/** The team as people to sign, each once: one person can be listed as facilitator and as scribe. */
function fromTeam(entries: Entries): Signer[] {
  const out = new Map<string, Signer>();
  for (const m of teamOf(entries)) {
    const had = out.get(key(m.name)), role = roleOf(m);
    if (!had) out.set(key(m.name), { id: m.id, name: m.name, role, decision: 'notYet', date: '', comment: '' });
    else if (role && !had.role.split(', ').includes(role)) had.role = [had.role, role].filter(Boolean).join(', ');
  }
  return [...out.values()];
}

/** Everyone on the Sign-off screen. */
export const signersOf = (entries: Entries): Signer[] => saved(entries) ?? fromTeam(entries);

/** For the report: the people to print, or none when nobody has used the Sign-off screen. */
export const savedSigners = (entries: Entries): Signer[] =>
  (saved(entries) ?? []).filter((s) => s.name.trim() || s.decision !== 'notYet');

/** People on the team who are not in the sign-off list. */
export function teamNotListed(entries: Entries): Signer[] {
  const listed = new Set(signersOf(entries).map((s) => key(s.name)));
  return fromTeam(entries).filter((s) => !listed.has(key(s.name)));
}

// ---- Changing it ----

const save = (people: Signer[]): Action => ({ do: 'setSection', section: 'signoff', json: JSON.stringify({ people }) });
const editOne = (entries: Entries, id: string, edit: (s: Signer) => Signer): Action =>
  save(signersOf(entries).map((s) => (s.id === id ? edit(s) : s)));

export const addSignerAction = (entries: Entries, id: string = newId()): Action =>
  save([...signersOf(entries), { id, name: '', role: '', decision: 'notYet', date: '', comment: '' }]);
export const addTeamAction = (entries: Entries): Action => save([...signersOf(entries), ...teamNotListed(entries)]);
export const removeSignerAction = (entries: Entries, id: string): Action => save(signersOf(entries).filter((s) => s.id !== id));
export const setSignerAction = (entries: Entries, id: string, patch: Partial<Pick<Signer, 'name' | 'role' | 'date' | 'comment'>>): Action =>
  editOne(entries, id, (s) => ({ ...s, ...patch }));

/** A decision is dated today and, when it is an approval, tied to the study as it is now. */
export const decideAction = (entries: Entries, id: string, decision: Decision, today = dueInDays(0)): Action =>
  editOne(entries, id, ({ approvedStudy: _, ...s }) => ({
    ...s, decision, date: decision === 'notYet' ? '' : today, ...(isApproval(decision) ? { approvedStudy: studyMark(entries) } : {}),
  }));

// ---- Has the study changed since? ----

/** Kept beside the analysis, and not part of what is approved: looks, dates of saving, and how an action is going. */
const LEFT_OUT = new Set(['color', 'severityOnRows', 'locked', 'examples', 'createdAt', 'updatedAt', 'tracking']);
const tidy = (value: unknown): string => JSON.stringify(value, (k, v: unknown) => (LEFT_OUT.has(k) ? undefined : v)) ?? '';

/**
 * The record as the approver read it. Of a recommendation that is its words and where it belongs:
 * its owner, due date and status go on changing after every sign-off.
 */
function recordText({ id, kind, parent, item, position, text: words, detail, values }: Entry): string {
  const kept = Object.entries(values)
    .filter(([k, v]) => v && (kind !== 'recommendation' || k === REC_KEY.level || k === REC_KEY.node || k === REC_KEY.deviation))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([id, kind, parent, item, position, words, detail, kept]);
}

/** The revisions in the drawing register. Drawings come and go in it by themselves, without one. */
function revisions(entries: Entries): string[] {
  const list = rawOf(entries, 'setup:pid').drawings ?? rawOf(entries, 'setup:governance').drawings;
  return (Array.isArray(list) ? list : []).filter((d) => text(d?.revision)).map((d) => `${text(d.number)} ${text(d.revision)}`).sort();
}

/** A short text from a long one, the same each time. (cyrb53) */
function digest(parts: string[]): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const part of parts) {
    for (let i = 0; i <= part.length; i++) {
      const c = i < part.length ? part.charCodeAt(i) : 10;
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const marks = new WeakMap<Entries, string>();
/**
 * Stands for everything an approver approves: the worksheets, LOPA, the risk matrix, the other
 * methods and the scope. The sign-off, sessions, the report and how things look are not in it.
 * It is saved with each approval, so putting more or less in it marks every approval as changed.
 */
export function studyMark(entries: Entries): string {
  let mark = marks.get(entries);
  if (mark === undefined) {
    const records = [...entries.values()].filter((e) => e.kind !== 'setup').sort((x, y) => (x.id < y.id ? -1 : 1));
    const { scope, boundaries, operatingModes } = rawOf(entries, PREP_ID);
    const { targets, checks, requireChecks } = rawOf(entries, 'setup:lopa');
    mark = digest([
      ...records.map(recordText),
      ...['matrix', 'checklists', 'bowties', 'methodologies'].map((name) => tidy(rawOf(entries, `setup:${name}`))),
      tidy([text(scope), text(boundaries), text(operatingModes)]),
      tidy([targets, checks, requireChecks]),
      tidy(revisions(entries)),
    ]);
    marks.set(entries, mark);
  }
  return mark;
}

export const CHANGED_SINCE = 'Changed since this was approved';
export const changedSince = (entries: Entries, s: Signer): boolean =>
  isApproval(s.decision) && s.approvedStudy !== undefined && s.approvedStudy !== studyMark(entries);
