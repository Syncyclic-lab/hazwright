// Who the study is for and who is on the team. Each fact has one home:
//   client, site, facility and project number  in `setup:project`
//   the team, with its facilitator and scribe  in the team list of `setup:prep`
// Every screen and the report read them here, and every edit comes here to be saved in that home.
//
// Older studies kept these facts on each screen: on the report's cover (`setup:report-details`) and
// on the Revalidation screen. What was typed there is still read when the home is empty, and the
// first edit moves it over. When it says something else than the home, that screen keeps its own
// words until the user picks the shared ones.
import type { Action } from './api';
import { newId } from './columns';
import type { Entries } from './model';
import { PREP_ID, rawOf, REVALIDATION_ID } from './prior';
import { detailsOf } from './report';
import { ATTENDEE_DISCIPLINES, inferDiscipline, type AttendeeDiscipline, type SessionAttendee } from './session-log';

const PROJECT_ID = 'setup:project';

export type StudyMember = {
  id: string;
  name: string;
  role: string;
  discipline: AttendeeDiscipline;
  company: string;
  qualifications?: string;
  confirmed: boolean;
};

const PROJECT_KEYS = { client: 'client', site: 'site', facility: 'facility', project: 'projectCode' } as const;
const LEADS = {
  facilitator: { discipline: 'Facilitator', role: 'PHA Facilitator' },
  scribe: { discipline: 'Scribe', role: 'Scribe' },
} as const;
type ProjectFact = keyof typeof PROJECT_KEYS;
type Lead = keyof typeof LEADS;
type TeamFact = Lead | 'team';
/** Named as the report's cover names them. */
export type StudyFact = ProjectFact | TeamFact;
const TEAM_FACTS: readonly TeamFact[] = ['facilitator', 'scribe', 'team'];
const FACTS: readonly StudyFact[] = ['client', 'site', 'facility', 'project', ...TEAM_FACTS];
export const isStudyFact = (key: string): key is StudyFact => (FACTS as readonly string[]).includes(key);
const isProjectFact = (key: StudyFact): key is ProjectFact => key in PROJECT_KEYS;
/** The place on the main bar or the Tools menu where the fact's home is edited. */
export const homeName = (key: StudyFact): string => (isProjectFact(key) ? 'Project' : 'Prep');

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isLead = (m: StudyMember) => m.discipline === 'Facilitator' || m.discipline === 'Scribe';

// ---- The team list ----

export function parseMembers(raw: unknown): StudyMember[] {
  const out: StudyMember[] = [];
  for (const item of list(raw)) {
    const x = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = text(x.name), qualifications = text(x.qualifications);
    if (!name) continue;
    out.push({
      id: text(x.id) || oldId(name), name, role: text(x.role),
      discipline: (ATTENDEE_DISCIPLINES as readonly unknown[]).includes(x.discipline) ? (x.discipline as AttendeeDiscipline) : 'Engineering',
      company: text(x.company), ...(qualifications ? { qualifications } : {}), confirmed: Boolean(x.confirmed),
    });
  }
  return out;
}

/** The same each time it is read, so that an edit finds the person the screen showed. */
const oldId = (name: string) => `old:${name.toLowerCase()}`;
const person = (name: string, more: Partial<StudyMember>): StudyMember =>
  ({ id: oldId(name), name, role: '', discipline: 'Other', company: '', confirmed: false, ...more });

/** "Name, role, company (qualifications)", as the report's team box holds them. */
function parseLine(line: string): StudyMember | null {
  const whole = line.trim(), tail = whole.match(/\(([^)]+)\)\s*$/), qualifications = tail ? tail[1]!.trim() : '';
  const [name, role = '', ...rest] = (tail ? whole.slice(0, tail.index) : whole).split(/\s+[-–—|]\s+|,\s*/).map((p) => p.trim()).filter(Boolean);
  if (!name) return whole ? person(whole, {}) : null;
  return person(name, { role, discipline: inferDiscipline(`${role} ${qualifications} ${whole}`), company: rest.join(', '), ...(qualifications ? { qualifications } : {}) });
}
const lineOf = (m: StudyMember): string => [m.name, m.role, m.company].filter(Boolean).join(', ') + (m.qualifications ? ` (${m.qualifications})` : '');
const leadText = (team: StudyMember[], lead: Lead): string => team.filter((m) => m.discipline === LEADS[lead].discipline).map((m) => m.name).join('; ');
const teamText = (team: StudyMember[]): string => team.filter((m) => !isLead(m)).map(lineOf).join('\n');
const textIn = (team: StudyMember[], key: TeamFact): string => (key === 'team' ? teamText(team) : leadText(team, key));

/** People named where studies kept them before there was one list. */
function oldTeam(entries: Entries, known: StudyMember[]): StudyMember[] {
  const team = [...known];
  const add = (m: StudyMember | null) => { if (m && !team.some((x) => same(x.name, m.name))) team.push(m); };
  const lead = (key: Lead, names: string) => {
    if (team.some((m) => m.discipline === LEADS[key].discipline)) return;
    for (const name of names.split(';').map((n) => n.trim()).filter(Boolean)) {
      const at = team.findIndex((m) => same(m.name, name) && !isLead(m));
      // One person can lead and write too. Each part is then a line of its own.
      if (at < 0) team.push(person(name, { ...LEADS[key], id: `${oldId(name)}:${key}` }));
      // A list that the user made says what each person is. The old boxes only add to it.
      else if (!known.some((m) => m.id === team[at]!.id)) team[at] = { ...team[at]!, discipline: LEADS[key].discipline };
    }
  };
  const people = (raw: unknown) => {
    if (typeof raw === 'string') return raw.split(/\r?\n/).forEach((l) => add(parseLine(l)));
    for (const x of list(raw)) {
      if (typeof x === 'string') add(parseLine(x));
      else for (const m of parseMembers([x])) {
        const said = text((x as Record<string, unknown>).discipline);
        add({ ...m, discipline: (ATTENDEE_DISCIPLINES as readonly string[]).includes(said) ? m.discipline : inferDiscipline(`${said} ${m.role}`) });
      }
    }
  };
  const study = rawOf(entries, 'setup:study'), governance = rawOf(entries, 'setup:governance'), cover = detailsOf(entries);
  lead('facilitator', text(cover.facilitator) || text(study.facilitator) || revalidationOwn(entries));
  lead('scribe', text(cover.scribe) || text(study.scribe));
  people(study.team ?? study.attendees);
  people(governance.team ?? governance.attendees ?? governance.members);
  people(cover.team);
  return team;
}

const homeTeam = (entries: Entries) => {
  const raw = rawOf(entries, PREP_ID);
  // `teamTaken`: the old places have been read into this list, so a person taken off it stays off.
  return { members: parseMembers(raw.teamRoster), taken: Boolean(raw.teamTaken) };
};

/** The one team list. */
export function teamOf(entries: Entries): StudyMember[] {
  const { members, taken } = homeTeam(entries);
  return taken ? members : oldTeam(entries, members);
}

export const attendeeFrom = (m: StudyMember): SessionAttendee =>
  ({ id: newId(), name: m.name, role: m.role, discipline: m.discipline, qualifications: m.qualifications ?? '', ...(m.company ? { company: m.company } : {}) });

/** Who can be ticked for a new session: the team list, then anyone else who came last time. */
export function offeredAttendees(team: StudyMember[], last: SessionAttendee[] = []): SessionAttendee[] {
  const people = team.map((m) => {
    const before = last.filter((a) => same(a.name, m.name)), both = team.filter((x) => same(x.name, m.name)).length > 1;
    // What was corrected in the last session is carried on, as the rest of that session is.
    const was = both ? before.find((a) => a.discipline === m.discipline) : before[0], now = attendeeFrom(m);
    return was ? { ...now, discipline: was.discipline, qualifications: was.qualifications || now.qualifications } : now;
  });
  return [...people, ...last.filter((a) => !inTeam(team, a.name))];
}

// ---- Reading a fact ----

const revalidationOwn = (entries: Entries) => text((rawOf(entries, REVALIDATION_ID).meta as Record<string, unknown> | undefined)?.facilitator);

const homeText = (entries: Entries, key: StudyFact): string =>
  isProjectFact(key) ? text(rawOf(entries, PROJECT_ID)[PROJECT_KEYS[key]]) : textIn(homeTeam(entries).members, key);

/** The fact as every screen but the report and Revalidation shows it. */
export const factOf = (entries: Entries, key: StudyFact): string =>
  isProjectFact(key) ? homeText(entries, key) || text(detailsOf(entries)[key]) : textIn(teamOf(entries), key);

/** What one screen shows, and the shared words when that screen has different ones of its own. */
export type ShownFact = { value: string; shared?: string };

const shown = (own: string, shared: string, fallback: string): ShownFact =>
  !own ? { value: shared || fallback } : shared && shared !== own ? { value: own, shared } : { value: own };

export function reportFact(entries: Entries, key: StudyFact): ShownFact {
  const own = text(detailsOf(entries)[key]), home = homeText(entries, key);
  // A list written another way, as "Name - role", is not a different list.
  return own && tidied(key, own) === home ? { value: own } : shown(own, home, factOf(entries, key));
}
const tidied = (key: StudyFact, own: string): string =>
  key === 'team' ? own.split(/\r?\n/).map((l) => parseLine(l)).filter((m) => m !== null).map(lineOf).join('\n') : own;

export const revalidationFacilitator = (entries: Entries): ShownFact => {
  const shared = homeText(entries, 'facilitator') || text(detailsOf(entries).facilitator);
  return shown(revalidationOwn(entries), shared, factOf(entries, 'facilitator'));
};

/** The report's cover details, with the shared facts filled in. */
export function coverDetailsOf(entries: Entries): Record<string, string> {
  const details = { ...detailsOf(entries) };
  for (const key of FACTS) details[key] = reportFact(entries, key).value;
  return details;
}

// ---- Changing a fact ----

const clearOnReport = (key: StudyFact): Action => ({ do: 'report', edit: { change: 'detail', key, value: '' } });
const ownOnRevalidation = (entries: Entries, facilitator: string): Action => {
  const raw = rawOf(entries, REVALIDATION_ID);
  return { do: 'setSection', section: 'revalidation', json: JSON.stringify({ ...raw, meta: { ...(raw.meta as object | undefined), facilitator } }) };
};

/** Takes away the copies that the home now holds, in the same step that changes the home. */
function withoutCopies(entries: Entries, label: string, home: Action, holds: (key: StudyFact, own: string) => boolean): Action {
  const actions = [home], lead = revalidationOwn(entries);
  for (const key of FACTS) {
    const own = text(detailsOf(entries)[key]);
    if (own && reportFact(entries, key).shared === undefined && holds(key, tidied(key, own))) actions.push(clearOnReport(key));
  }
  if (lead && revalidationFacilitator(entries).shared === undefined && holds('facilitator', lead)) actions.push(ownOnRevalidation(entries, ''));
  return actions.length === 1 ? home : { do: 'batch', label, actions };
}

/** Changes the team list. `edit` gets the whole list as it is then, with people from the old places. */
export function editTeamAction(entries: Entries, edit: (team: StudyMember[]) => StudyMember[]): Action {
  const before = teamOf(entries), after = edit(before);
  const json = JSON.stringify({ ...rawOf(entries, PREP_ID), teamRoster: after, teamTaken: true });
  return withoutCopies(entries, 'edit team list', { do: 'setSection', section: 'prep', json }, (key, own) =>
    !isProjectFact(key) && (textIn(after, key) === own || textIn(after, key) !== textIn(before, key)));
}

export const addToTeamAction = (entries: Entries, who: Omit<StudyMember, 'id' | 'confirmed'>): Action | null =>
  teamOf(entries).some((m) => same(m.name, who.name)) ? null : editTeamAction(entries, (team) => [...team, { ...who, id: newId(), confirmed: true }]);

export const inTeam = (team: StudyMember[], name: string): boolean => team.some((m) => same(m.name, name));

function withLead(team: StudyMember[], key: Lead, value: string): StudyMember[] {
  const { discipline } = LEADS[key], names = value.split(';').map((n) => n.trim()).filter(Boolean);
  // A person on the list takes the part. Otherwise the one who had it is given the new name.
  const has = team.filter((m) => m.discipline === discipline);
  const next = team.map((m) => (!isLead(m) && names.some((n) => same(n, m.name)) && !inTeam(has, m.name) ? { ...m, discipline } : m));
  const fresh = names.filter((n) => !next.some((m) => m.discipline === discipline && same(m.name, n)));
  const out: StudyMember[] = [];
  for (const m of next) {
    if (m.discipline !== discipline || names.some((n) => same(n, m.name))) out.push(m);
    else if (fresh.length) out.push({ ...m, name: fresh.shift()! });
  }
  return [...out, ...fresh.map((name) => person(name, { ...LEADS[key], id: newId() }))];
}

function withTeamText(team: StudyMember[], value: string): StudyMember[] {
  const rows = team.filter((m) => !isLead(m)), leads = team.filter(isLead);
  const typed = value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const kept = rows.find((m) => lineOf(m) === line), m = parseLine(line);
    return { kept, m };
  }).filter((t) => t.m && !inTeam(leads, t.m.name));
  const taken = new Set<string>();
  const claim = (m: StudyMember | undefined) => { if (!m || taken.has(m.id)) return undefined; taken.add(m.id); return m; };
  const found = typed.map(({ kept, m }) => claim(kept) ?? claim(rows.find((r) => same(r.name, m!.name))));
  // As many new names as people who are gone: the names were corrected.
  const gone = rows.filter((r) => !taken.has(r.id)), renamed = found.filter((f) => !f).length === gone.length;
  const people = typed.map(({ kept, m }, i): StudyMember => {
    const was = found[i] ?? (renamed ? gone.shift() : undefined);
    if (was && was === kept) return was;
    const { name, role, company, qualifications } = m!;
    // The cover has its own boxes for the facilitator and the scribe. This one never fills them.
    const discipline = was?.discipline ?? (isLead(m!) ? 'Other' : m!.discipline);
    return { id: was?.id ?? newId(), name, role, discipline, company, ...(qualifications ? { qualifications } : {}), confirmed: was?.confirmed ?? false };
  });
  return [...leads, ...people];
}

/** Saves a fact in its home. */
export function setFactAction(entries: Entries, key: StudyFact, value: string): Action {
  if (!isProjectFact(key)) return editTeamAction(entries, (team) => (key === 'team' ? withTeamText(team, value) : withLead(team, key, value)));
  const json = JSON.stringify({ ...rawOf(entries, PROJECT_ID), [PROJECT_KEYS[key]]: value });
  return withoutCopies(entries, 'edit study details', { do: 'setSection', section: 'project', json }, (k) => k === key);
}

/** An edit made on the report's cover. Where the report has words of its own, those are what changes. */
export const setReportFactAction = (entries: Entries, key: StudyFact, value: string): Action =>
  reportFact(entries, key).shared === undefined ? setFactAction(entries, key, value) : { do: 'report', edit: { change: 'detail', key, value } };

export const setRevalidationFacilitatorAction = (entries: Entries, value: string): Action =>
  revalidationFacilitator(entries).shared === undefined ? setFactAction(entries, 'facilitator', value) : ownOnRevalidation(entries, value);

/** "Use ... from Prep": the report's own words go, and the shared ones show. */
export const takeSharedOnReport = clearOnReport;
export const takeSharedOnRevalidation = (entries: Entries): Action => ownOnRevalidation(entries, '');

// ---- For the Project screen ----

export const projectFactsOf = (entries: Entries): Record<(typeof PROJECT_KEYS)[ProjectFact], string> =>
  ({ client: factOf(entries, 'client'), site: factOf(entries, 'site'), facility: factOf(entries, 'facility'), projectCode: factOf(entries, 'project') });

/** Saves the whole project record, and lets the report follow the facts that `changed` names. */
export function saveProjectAction(entries: Entries, json: string, changed: object): Action {
  return withoutCopies(entries, 'edit study details', { do: 'setSection', section: 'project', json }, (k) => isProjectFact(k) && PROJECT_KEYS[k] in changed);
}

/** What the study covers: one text, in Prep and on the Project screen. */
export const scopeOf = (entries: Entries): string => text(rawOf(entries, PREP_ID).scope);
export const setScopeAction = (entries: Entries, scope: string): Action =>
  ({ do: 'setSection', section: 'prep', json: JSON.stringify({ ...rawOf(entries, PREP_ID), scope }) });
