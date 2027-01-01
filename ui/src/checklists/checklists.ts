import { moved, newId } from '../study/columns';
import type { Checklist as GovernanceChecklist } from '../study/governance';
import type { Entries } from '../study/model';

export const CHECKLISTS_ID = 'setup:checklists';
export const CHECKLISTS_NAME = 'checklists';
export const HAZCHECK_FORMAT = 'hazwright-checklist' as const;
export const HAZCHECK_VERSION = 1 as const;

export type QuestionType = 'yes-no-na' | 'pass-fail' | 'text' | 'rating' | 'select';
export type QuestionStatus = 'unanswered' | 'compliant' | 'gap' | 'na';
export type QuestionPriority = 'low' | 'medium' | 'high' | '';

export const QUESTION_TYPES: QuestionType[] = ['yes-no-na', 'pass-fail', 'rating', 'select', 'text'];
export const QUESTION_STATUSES: QuestionStatus[] = ['unanswered', 'compliant', 'gap', 'na'];
export const QUESTION_PRIORITIES: QuestionPriority[] = ['', 'low', 'medium', 'high'];
export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = { 'yes-no-na': 'Yes / No / N/A', 'pass-fail': 'Pass / Fail', rating: 'Rating (1–5)', select: 'Pick list', text: 'Free text' };
export const QUESTION_STATUS_LABELS: Record<QuestionStatus, string> = { unanswered: 'Unanswered', compliant: 'Compliant', gap: 'Gap', na: 'N/A' };
export const QUESTION_PRIORITY_LABELS: Record<QuestionPriority, string> = { '': 'None', low: 'Low', medium: 'Medium', high: 'High' };

/** The answer given in the study this one updates, shown beside the blank new one. */
export type LastAnswer = { answer: string; comment: string };
export type ChecklistQuestion = { id: string; section: string; prompt: string; type: QuestionType; choices?: string[]; answer: string; status: QuestionStatus; evidence: string; notes: string; priority: QuestionPriority; recommendationText?: string; promotedItemId?: string; linkedNodeId?: string; lastTime?: LastAnswer };
export type CustomChecklist = { id: string; title: string; standard: string; description: string; sections: string[]; questions: ChecklistQuestion[]; templateId?: string };
export type ChecklistsData = { checklists: CustomChecklist[] };
export type ChecklistTemplateId = 'human-factors' | 'facility-siting' | 'previous-incidents' | 'blank';
export type ChecklistTemplate = { id: ChecklistTemplateId; title: string; standard: string; description: string; sections: string[]; questions: { section: string; prompt: string; type: QuestionType; choices?: string[]; priority?: QuestionPriority }[] };

export type ChecklistPatch = Partial<Pick<CustomChecklist, 'title' | 'standard' | 'description'>>;
export type ChecklistQuestionPatch = Partial<Omit<ChecklistQuestion, 'id' | 'choices' | 'recommendationText' | 'promotedItemId' | 'linkedNodeId'>> & { choices?: string[] | null; recommendationText?: string | null; promotedItemId?: string | null; linkedNodeId?: string | null };

export type ChecklistEdit =
  | { change: 'addChecklist'; checklist: CustomChecklist }
  | { change: 'duplicateChecklist'; id: string; copyId?: string; title?: string }
  | { change: 'updateChecklist'; id: string; patch: ChecklistPatch }
  | { change: 'removeChecklist'; id: string }
  | { change: 'reorderChecklist'; id: string; toIndex: number }
  | { change: 'addSection'; checklistId: string; name: string }
  | { change: 'renameSection'; checklistId: string; oldName: string; newName: string }
  | { change: 'removeSection'; checklistId: string; name: string; moveQuestionsTo?: string; deleteQuestions?: boolean }
  | { change: 'reorderSection'; checklistId: string; name: string; toIndex: number }
  | { change: 'addQuestion'; checklistId: string; question: ChecklistQuestion; atIndex?: number }
  | { change: 'updateQuestion'; checklistId: string; questionId: string; patch: ChecklistQuestionPatch }
  | { change: 'removeQuestion'; checklistId: string; questionId: string }
  | { change: 'reorderQuestion'; checklistId: string; questionId: string; toIndex: number; section?: string }
  | { change: 'answerQuestion'; checklistId: string; questionId: string; answer: string; status?: QuestionStatus; evidence?: string; notes?: string; priority?: QuestionPriority }
  | { change: 'markPromoted'; checklistId: string; questionId: string; promotedItemId: string; recommendationText?: string; linkedNodeId?: string }
  | { change: 'replace'; data: ChecklistsData };

const tpl = (id: ChecklistTemplateId, title: string, standard: string, description: string, groups: [string, string[]][]): ChecklistTemplate => ({
  id, title, standard, description, sections: groups.map(([s]) => s),
  questions: groups.flatMap(([section, ps]) => ps.map((prompt) => ({ section, prompt, type: 'yes-no-na' as const }))),
});

export const CHECKLIST_TEMPLATES: ChecklistTemplate[] = [
  tpl('human-factors', 'Human Factors', 'OSHA 1910.119(e)(3)(vi) / CCPS', 'Evaluation of operator interface, procedures, fatigue/workload, maintenance labeling, and emergency response ergonomics.', [
    ['HMI & Controls', [
      'Are critical instruments, controls, and emergency valves accessible, clearly labeled, and unambiguous?',
      'Are alarms prioritized and manageable during abnormal operating conditions without flooding the operator?',
      'Are HMI graphics, color conventions, and engineering units consistent across displays and field gauges?',
      'Are emergency stop and shutdown controls clearly differentiated and protected against accidental actuation?',
    ]],
    ['Procedures & Training', [
      'Are written operating procedures current, clear, and consistent with actual field practice for startup, normal, abnormal, and emergency shutdown?',
      'Do operating procedures clearly state safe operating limits, consequences of deviation, and corrective steps?',
      'Are operators trained, competency-verified, and periodically refreshed on abnormal and emergency scenarios?',
    ]],
    ['Fatigue & Workload', [
      'Have staffing levels, task complexity, and time available been evaluated for high-consequence responses?',
      'Are shift schedules, overtime limits, and fatigue risk controls enforced for safety-critical roles?',
      'Are shift handovers structured to reliably communicate abnormal conditions, bypassed interlocks, and ongoing maintenance?',
    ]],
    ['Maintenance & Labeling', [
      'Are piping, isolation valves, electrical disconnects, and sample points durably tagged and legible in the field?',
      'Are lockout/tagout, blind lists, and temporary bypasses documented, authorized, and audited?',
      'Is safe physical access (platforms, lighting, clearance) provided for routine operation and critical maintenance tasks?',
    ]],
    ['Emergency Response', [
      'Are manual emergency isolation and mitigation actions feasible within the required response time under release conditions?',
      'Are emergency communications, PPE/SCBA, and response roles clearly defined and practiced in drills?',
    ]],
  ]),
  tpl('facility-siting', 'Facility Siting', 'API RP 752 / 753 / CCPS', 'Evaluation of occupied buildings, blast/thermal/toxic exposures, temporary structures, unit spacing, and emergency egress.', [
    ['Occupied Buildings', [
      'Have all permanent occupied buildings (control rooms, offices, labs, shops) been evaluated per API RP 752?',
      'Is the control room HVAC equipped with toxic/flammable gas detection and automatic isolation or pressurization?',
      'Are non-essential personnel located outside process hazard zones to minimize aggregate occupancy risk?',
    ]],
    ['Blast, Thermal & Toxic Exposure', [
      'Have vapor cloud explosion blast overpressures and structural integrity of nearby buildings been assessed?',
      'Have thermal radiation zones from pool fires, jet fires, and BLEVEs been evaluated for personnel and adjacent equipment?',
      'Have toxic gas dispersion plumes and shelter-in-place effectiveness been verified for credible release scenarios?',
    ]],
    ['Trailers & Temporary Structures', [
      'Are portable buildings and trailers sited outside blast, fire, and toxic hazard zones per API RP 753?',
      'Is there a formal Management of Change (MOC) approval before placing turnaround trailers or temporary structures?',
    ]],
    ['Unit Spacing & Containment', [
      'Is equipment spacing adequate for safe maintenance, firefighting access, and prevention of domino escalation?',
      'Do relief valves, vents, and flare discharges terminate in safe locations away from personnel and ignition sources?',
      'Are dikes, secondary containment, and process drainage sized and maintained to contain credible spills away from occupied areas?',
      'Are electrical area classifications and ignition-source controls (vehicles, hot work, fired heaters) appropriate for the materials present?',
    ]],
    ['Emergency Egress & Muster', [
      'Are primary and secondary emergency escape routes unobstructed, illuminated, and clearly marked?',
      'Are muster points and wind socks positioned so personnel can assemble upwind and outside hazard zones?',
      'Are safety showers and eyewashes unobstructed, inspected, and reachable within 10 seconds of chemical exposure points?',
    ]],
  ]),
  tpl('previous-incidents', 'Previous Incidents & Near Misses', 'OSHA 1910.119(e)(3)(ii)', 'Review of prior process safety incidents, near misses, industry lessons, and verification of corrective actions.', [
    ['Unit & Site History', [
      'Have all process safety incidents and near misses in this unit since the last PHA been reviewed by the team?',
      'Have recurring equipment failures, leaks, relief lifts, or spurious trips been captured in the HAZOP scenarios?',
    ]],
    ['Industry & Sister-Site Lessons', ['Have relevant incidents at sister facilities or industry safety bulletins (e.g., CSB, CCPS) been reviewed for applicability?']],
    ['Corrective Actions & Prior PHA', [
      'Are corrective actions from prior incident investigations closed, verified, and sustained in the field?',
      'Have open or overdue recommendations from the previous PHA or revalidation been tracked and addressed?',
    ]],
  ]),
  { id: 'blank', title: 'Custom Checklist', standard: '', description: '', sections: ['General'], questions: [] },
];

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isQT = (v: unknown): v is QuestionType => typeof v === 'string' && (QUESTION_TYPES as string[]).includes(v);
const isQS = (v: unknown): v is QuestionStatus => typeof v === 'string' && (QUESTION_STATUSES as string[]).includes(v);
const isQP = (v: unknown): v is QuestionPriority => typeof v === 'string' && (QUESTION_PRIORITIES as string[]).includes(v);
const uniq = (l: string[]) => [...new Set(l.map((s) => s.trim()).filter(Boolean))];
const cloneQ = (q: ChecklistQuestion): ChecklistQuestion => ({ ...q, ...(q.choices ? { choices: [...q.choices] } : {}) });
const deriveSec = (ex: string[], qs: ChecklistQuestion[]) => { const o = uniq([...ex, ...qs.map((q) => q.section)]); return o.length ? o : ['General']; };
const mvIdx = <T,>(l: T[], from: number, toIdx: number) => {
  if (from < 0) return l;
  const to = Math.max(0, Math.min(l.length - 1, toIdx));
  return from === to ? l : moved(l, from, to - from);
};

export function inferStatusFromAnswer(type: QuestionType, answer: string): QuestionStatus {
  const v = answer.trim().toLowerCase();
  if (!v) return 'unanswered';
  if (type === 'yes-no-na') return v === 'yes' ? 'compliant' : v === 'no' ? 'gap' : v === 'na' || v === 'n/a' ? 'na' : 'unanswered';
  if (type === 'pass-fail') return v === 'pass' ? 'compliant' : v === 'fail' ? 'gap' : v === 'na' || v === 'n/a' ? 'na' : 'unanswered';
  if (type === 'rating') { const n = Number(v); return !Number.isFinite(n) || n < 1 || n > 5 ? 'unanswered' : n <= 2 ? 'gap' : 'compliant'; }
  return 'compliant';
}

const lastAnswerOf = (v: unknown): LastAnswer | undefined => {
  if (!isObj(v)) return undefined;
  const answer = str(v.answer).trim(), comment = str(v.comment).trim();
  return answer || comment ? { answer, comment } : undefined;
};

const ANSWER_WORDS: Record<string, string> = { yes: 'Yes', no: 'No', na: 'N/A', pass: 'Pass', fail: 'Fail' };
/** Last time's answer as the card shows it, or null when the question had none. */
export function lastTimeText(q: Pick<ChecklistQuestion, 'lastTime'>): string | null {
  if (!q.lastTime) return null;
  const { answer, comment } = q.lastTime;
  return [ANSWER_WORDS[answer] ?? answer, comment].filter(Boolean).join(' · ');
}

function normQ(r: Partial<ChecklistQuestion> | null | undefined, defCh = false): ChecklistQuestion {
  const type: QuestionType = isQT(r?.type) ? r.type : 'yes-no-na', answer = str(r?.answer);
  const rc = Array.isArray(r?.choices) ? uniq(r.choices.filter((c): c is string => typeof c === 'string')) : undefined;
  const choices = type === 'select' && defCh && !rc ? ['Option 1', 'Option 2'] : rc;
  const lastTime = lastAnswerOf(r?.lastTime);
  return {
    id: str(r?.id).trim() ? r!.id! : newId(), section: str(r?.section).trim() || 'General', prompt: str(r?.prompt), type,
    ...(choices && (type === 'select' || choices.length > 0 || defCh) ? { choices } : {}), answer,
    status: isQS(r?.status) ? r.status : inferStatusFromAnswer(type, answer),
    evidence: str(r?.evidence), notes: str(r?.notes), priority: isQP(r?.priority) ? r.priority : '',
    ...(typeof r?.recommendationText === 'string' ? { recommendationText: r.recommendationText } : {}),
    ...(str(r?.promotedItemId) ? { promotedItemId: r!.promotedItemId } : {}),
    ...(str(r?.linkedNodeId) ? { linkedNodeId: r!.linkedNodeId } : {}),
    ...(lastTime ? { lastTime } : {}),
  };
}
export const newChecklistQuestion = (f: Pick<ChecklistQuestion, 'prompt'> & Partial<Omit<ChecklistQuestion, 'prompt'>>): ChecklistQuestion => normQ({ ...f, prompt: f.prompt.trim() }, true);

function normC(r: Partial<CustomChecklist> | null | undefined, trim = false): CustomChecklist {
  const qs = Array.isArray(r?.questions) ? r.questions.map((q) => (trim ? cloneQ(q) : normQ(q))) : [];
  const rs = Array.isArray(r?.sections) ? r.sections.filter((s): s is string => typeof s === 'string') : [];
  return {
    id: str(r?.id).trim() ? r!.id! : newId(), title: str(r?.title).trim() || 'Untitled Checklist',
    standard: trim ? str(r?.standard).trim() : str(r?.standard), description: trim ? str(r?.description).trim() : str(r?.description),
    sections: deriveSec(rs, qs), questions: qs, ...(str(r?.templateId) ? { templateId: r!.templateId } : {}),
  };
}
export const newCustomChecklist = (f: Pick<CustomChecklist, 'title'> & Partial<Omit<CustomChecklist, 'title'>>): CustomChecklist => normC(f, true);
export const cloneChecklist = (c: CustomChecklist): CustomChecklist => ({ ...c, sections: [...c.sections], questions: c.questions.map(cloneQ) });

export function createChecklistFromTemplate(id: ChecklistTemplateId, o: Partial<Pick<CustomChecklist, 'id' | 'title' | 'standard' | 'description'>> = {}): CustomChecklist {
  const t = CHECKLIST_TEMPLATES.find((x) => x.id === id) ?? CHECKLIST_TEMPLATES[CHECKLIST_TEMPLATES.length - 1]!;
  return {
    id: o.id ?? newId(), title: o.title?.trim() || t.title,
    standard: o.standard !== undefined ? o.standard.trim() : t.standard,
    description: o.description !== undefined ? o.description.trim() : t.description,
    sections: [...t.sections], questions: t.questions.map((q) => newChecklistQuestion({ ...q, priority: q.priority ?? '' })), templateId: t.id,
  };
}

export const createDefaultChecklists = (): ChecklistsData => ({ checklists: (['human-factors', 'facility-siting', 'previous-incidents'] as const).map((id) => createChecklistFromTemplate(id, { id })) });
export const DEFAULT_CHECKLISTS_DATA: ChecklistsData = createDefaultChecklists();
export const normalizeChecklistsData = (r: Partial<ChecklistsData> | null | undefined): ChecklistsData => !r || typeof r !== 'object' ? createDefaultChecklists() : { checklists: Array.isArray(r.checklists) ? r.checklists.map((c) => normC(c)) : createDefaultChecklists().checklists };
export const parseChecklistsData = (json: string): ChecklistsData => json.trim() ? normalizeChecklistsData(JSON.parse(json) as Partial<ChecklistsData>) : createDefaultChecklists();

const cache = new WeakMap<object, ChecklistsData>();
export function checklistsOf(entries: Entries): ChecklistsData {
  const e = entries.get(CHECKLISTS_ID);
  if (!e) return DEFAULT_CHECKLISTS_DATA;
  let d = cache.get(e);
  if (!d) { try { d = parseChecklistsData(e.detail); } catch { d = createDefaultChecklists(); } cache.set(e, d); }
  return d;
}

export const migrateFromGovernance = (gov: GovernanceChecklist[]): ChecklistsData => ({
  checklists: gov.map((l) => {
    const d = l.description.indexOf('—'), hs = d > 0 && d < 48;
    return {
      id: l.id, title: l.title, standard: hs ? l.description.slice(0, d).trim() : '', description: hs ? l.description.slice(d + 1).trim() : l.description, sections: ['General'],
      questions: l.questions.map((q) => {
        const answer = q.status === 'yes' || q.status === 'no' || q.status === 'na' ? q.status : '';
        const status: QuestionStatus = q.status === 'yes' ? 'compliant' : q.status === 'no' ? 'gap' : q.status === 'na' ? 'na' : 'unanswered';
        return { id: q.id, section: 'General', prompt: q.prompt, type: 'yes-no-na', answer, status, evidence: '', notes: q.notes ?? '', priority: status === 'gap' ? 'medium' : '', ...(q.recommendationText !== undefined ? { recommendationText: q.recommendationText } : {}) };
      }),
    };
  }),
});

const mapC = (data: ChecklistsData, id: string, fn: (c: CustomChecklist) => CustomChecklist): ChecklistsData => {
  let hit = false;
  const checklists = data.checklists.map((c) => (c.id === id ? ((hit = true), fn(c)) : c));
  return hit ? { ...data, checklists } : data;
};

export function applyChecklistEdit(data: ChecklistsData, e: ChecklistEdit): ChecklistsData {
  switch (e.change) {
    case 'addChecklist': return { ...data, checklists: [...data.checklists, normC(e.checklist)] };
    case 'duplicateChecklist': {
      const i = data.checklists.findIndex((c) => c.id === e.id);
      if (i < 0) return data;
      const src = data.checklists[i]!, cid = e.copyId ?? newId();
      const copy: CustomChecklist = { ...cloneChecklist(src), id: cid, title: e.title?.trim() || `${src.title} (Copy)`, questions: src.questions.map((q, qi) => { const nq = { ...cloneQ(q), id: e.copyId ? `${cid}:q${qi + 1}` : newId() }; delete nq.promotedItemId; return nq; }) };
      const next = [...data.checklists]; next.splice(i + 1, 0, copy); return { ...data, checklists: next };
    }
    case 'updateChecklist': return mapC(data, e.id, (c) => ({ ...c, ...(e.patch.title !== undefined ? { title: e.patch.title } : {}), ...(e.patch.standard !== undefined ? { standard: e.patch.standard } : {}), ...(e.patch.description !== undefined ? { description: e.patch.description } : {}) }));
    case 'removeChecklist': return { ...data, checklists: data.checklists.filter((c) => c.id !== e.id) };
    case 'reorderChecklist': { const list = mvIdx(data.checklists, data.checklists.findIndex((c) => c.id === e.id), e.toIndex); return list === data.checklists ? data : { ...data, checklists: list }; }
    case 'addSection': { const n = e.name.trim(); return !n ? data : mapC(data, e.checklistId, (c) => (c.sections.includes(n) ? c : { ...c, sections: [...c.sections, n] })); }
    case 'renameSection': {
      const n = e.newName.trim();
      return !n || e.oldName === n ? data : mapC(data, e.checklistId, (c) => {
        if (!c.sections.includes(e.oldName) && !c.questions.some((q) => q.section === e.oldName)) return c;
        const sec = uniq(c.sections.map((s) => (s === e.oldName ? n : s)));
        return { ...c, sections: sec.length ? sec : [n], questions: c.questions.map((q) => (q.section === e.oldName ? { ...q, section: n } : q)) };
      });
    }
    case 'removeSection': return mapC(data, e.checklistId, (c) => {
      const rem = c.sections.filter((s) => s !== e.name);
      if (e.deleteQuestions) return { ...c, sections: rem.length ? rem : ['General'], questions: c.questions.filter((q) => q.section !== e.name) };
      const fb = e.moveQuestionsTo?.trim() || rem[0] || 'General';
      return { ...c, sections: uniq([...rem, fb]), questions: c.questions.map((q) => (q.section === e.name ? { ...q, section: fb } : q)) };
    });
    case 'reorderSection': return mapC(data, e.checklistId, (c) => { const s = mvIdx(c.sections, c.sections.indexOf(e.name), e.toIndex); return s === c.sections ? c : { ...c, sections: s }; });
    case 'addQuestion': return mapC(data, e.checklistId, (c) => {
      const q = normQ(e.question), sections = c.sections.includes(q.section) ? c.sections : [...c.sections, q.section], questions = [...c.questions];
      if (e.atIndex !== undefined && e.atIndex >= 0 && e.atIndex <= questions.length) questions.splice(e.atIndex, 0, q); else questions.push(q);
      return { ...c, sections, questions };
    });
    case 'updateQuestion': return mapC(data, e.checklistId, (c) => {
      let added: string | null = null;
      const questions = c.questions.map((q) => {
        if (q.id !== e.questionId) return q;
        const { choices, recommendationText, promotedItemId, linkedNodeId, ...rest } = e.patch;
        const nq: ChecklistQuestion = { ...cloneQ(q), ...rest, id: q.id };
        if (rest.section !== undefined) { nq.section = rest.section.trim() || 'General'; if (!c.sections.includes(nq.section)) added = nq.section; }
        if (choices === null || (choices === undefined && 'choices' in e.patch)) delete nq.choices; else if (choices !== undefined) nq.choices = uniq(choices);
        if (nq.type === 'select' && !nq.choices?.length) nq.choices = ['Option 1', 'Option 2'];
        for (const [k, v] of [['recommendationText', recommendationText], ['promotedItemId', promotedItemId], ['linkedNodeId', linkedNodeId]] as const) {
          if (v === null || (v === undefined && k in e.patch)) delete nq[k]; else if (v !== undefined) nq[k] = v;
        }
        return nq;
      });
      return { ...c, sections: added ? [...c.sections, added] : c.sections, questions };
    });
    case 'removeQuestion': return mapC(data, e.checklistId, (c) => ({ ...c, questions: c.questions.filter((q) => q.id !== e.questionId) }));
    case 'reorderQuestion': return mapC(data, e.checklistId, (c) => {
      const from = c.questions.findIndex((q) => q.id === e.questionId);
      if (from < 0) return c;
      let qs = [...mvIdx(c.questions, from, e.toIndex)], secs = c.sections;
      if (e.section !== undefined) { const s = e.section.trim() || 'General'; qs = qs.map((q) => (q.id === e.questionId ? { ...q, section: s } : q)); if (!secs.includes(s)) secs = [...secs, s]; }
      return { ...c, sections: secs, questions: qs };
    });
    case 'answerQuestion': return mapC(data, e.checklistId, (c) => ({ ...c, questions: c.questions.map((q) => q.id !== e.questionId ? q : { ...q, answer: e.answer, status: e.status ?? inferStatusFromAnswer(q.type, e.answer), ...(e.evidence !== undefined ? { evidence: e.evidence } : {}), ...(e.notes !== undefined ? { notes: e.notes } : {}), ...(e.priority !== undefined ? { priority: e.priority } : {}) }) }));
    case 'markPromoted': return mapC(data, e.checklistId, (c) => ({ ...c, questions: c.questions.map((q) => q.id !== e.questionId ? q : { ...q, promotedItemId: e.promotedItemId, ...(e.recommendationText !== undefined ? { recommendationText: e.recommendationText } : {}), ...(e.linkedNodeId !== undefined ? { linkedNodeId: e.linkedNodeId } : {}) }) }));
    case 'replace': return normalizeChecklistsData(e.data);
  }
}

export type HazcheckTemplateQuestion = { section: string; prompt: string; type: QuestionType; choices?: string[]; priority?: QuestionPriority; recommendationText?: string;
  /** Only in a file exported with its answers. */
  answer?: string; status?: QuestionStatus; evidence?: string; notes?: string; lastTime?: LastAnswer };
export type HazcheckFile = { format: typeof HAZCHECK_FORMAT; version: typeof HAZCHECK_VERSION; exportedAt: string; checklist: { title: string; standard: string; description: string; sections: string[]; questions: HazcheckTemplateQuestion[] } };

const answersOf = (q: ChecklistQuestion) => ({
  ...(q.answer ? { answer: q.answer } : {}), ...(q.status !== 'unanswered' ? { status: q.status } : {}),
  ...(q.evidence ? { evidence: q.evidence } : {}), ...(q.notes ? { notes: q.notes } : {}), ...(q.lastTime ? { lastTime: q.lastTime } : {}),
});

export const exportChecklistTemplate = (c: CustomChecklist, exportedAt?: string, withAnswers = false): string => JSON.stringify({
  format: HAZCHECK_FORMAT, version: HAZCHECK_VERSION, exportedAt: exportedAt ?? new Date().toISOString(),
  checklist: { title: c.title, standard: c.standard, description: c.description, sections: [...c.sections], questions: c.questions.map((q) => ({ section: q.section, prompt: q.prompt, type: q.type, ...(q.type === 'select' && q.choices ? { choices: [...q.choices] } : {}), ...(q.priority ? { priority: q.priority } : {}), ...(q.recommendationText ? { recommendationText: q.recommendationText } : {}), ...(withAnswers ? answersOf(q) : {}) })) },
} satisfies HazcheckFile, null, 2);

export type ParseTemplateResult = { ok: true; checklist: CustomChecklist } | { ok: false; error: string };

export function parseChecklistTemplate(json: string): ParseTemplateResult {
  const fail = (error: string): ParseTemplateResult => ({ ok: false, error });
  if (typeof json !== 'string' || !json.trim()) return fail('Template file is empty.');
  let p: unknown;
  try { p = JSON.parse(json); } catch { return fail('Invalid JSON syntax in .hazcheck file.'); }
  if (!isObj(p)) return fail('Expected a JSON object at top level.');
  if (p.format !== HAZCHECK_FORMAT) return fail(`Unsupported format: expected "${HAZCHECK_FORMAT}".`);
  if (p.version !== HAZCHECK_VERSION) return fail(`Unsupported template version: expected ${HAZCHECK_VERSION}.`);
  if (!isObj(p.checklist)) return fail('Missing "checklist" object in template.');
  const rc = p.checklist;
  if (typeof rc.title !== 'string' || !rc.title.trim()) return fail('Checklist "title" must be a non-empty string.');
  if (rc.standard !== undefined && typeof rc.standard !== 'string') return fail('Checklist "standard" must be a string.');
  if (rc.description !== undefined && typeof rc.description !== 'string') return fail('Checklist "description" must be a string.');
  if (rc.sections !== undefined && (!Array.isArray(rc.sections) || !rc.sections.every((s) => typeof s === 'string'))) return fail('Checklist "sections" must be an array of strings.');
  if (!Array.isArray(rc.questions)) return fail('Checklist "questions" must be an array.');

  const questions: ChecklistQuestion[] = [];
  for (let i = 0; i < rc.questions.length; i++) {
    const q = rc.questions[i], n = i + 1;
    if (!isObj(q)) return fail(`Question #${n} must be an object.`);
    if (typeof q.prompt !== 'string' || !q.prompt.trim()) return fail(`Question #${n} is missing a non-empty "prompt".`);
    if (!isQT(q.type)) return fail(`Question #${n} has invalid "type" (${String(q.type)}). Expected one of: ${QUESTION_TYPES.join(', ')}.`);
    if (q.section !== undefined && typeof q.section !== 'string') return fail(`Question #${n} has invalid "section" (must be a string).`);
    if (q.type === 'select') {
      if (!Array.isArray(q.choices) || !q.choices.length || !q.choices.every((c) => typeof c === 'string' && c.trim())) return fail(`Question #${n} has type "select" and must provide a non-empty "choices" string array.`);
    } else if (q.choices !== undefined && (!Array.isArray(q.choices) || !q.choices.every((c) => typeof c === 'string'))) return fail(`Question #${n} "choices" must be an array of strings.`);
    if (q.priority !== undefined && !isQP(q.priority)) return fail(`Question #${n} has invalid "priority".`);
    if (q.recommendationText !== undefined && typeof q.recommendationText !== 'string') return fail(`Question #${n} "recommendationText" must be a string.`);
    for (const key of ['answer', 'evidence', 'notes'] as const) if (q[key] !== undefined && typeof q[key] !== 'string') return fail(`Question #${n} "${key}" must be a string.`);
    if (q.status !== undefined && !isQS(q.status)) return fail(`Question #${n} has invalid "status".`);
    questions.push(newChecklistQuestion({ answer: str(q.answer), status: q.status as QuestionStatus | undefined, evidence: str(q.evidence), notes: str(q.notes), lastTime: lastAnswerOf(q.lastTime), section: str(q.section).trim() || 'General', prompt: q.prompt.trim(), type: q.type, choices: Array.isArray(q.choices) ? (q.choices as string[]) : undefined, priority: (q.priority as QuestionPriority | undefined) ?? '', recommendationText: typeof q.recommendationText === 'string' ? q.recommendationText : undefined }));
  }
  return { ok: true, checklist: newCustomChecklist({ title: rc.title.trim(), standard: str(rc.standard).trim(), description: str(rc.description).trim(), sections: (rc.sections as string[] | undefined) ?? [], questions }) };
}

export type SectionStats = { section: string; total: number; answered: number; unanswered: number; compliant: number; gaps: number; na: number };
export type ChecklistStats = { id: string; title: string; total: number; answered: number; unanswered: number; compliant: number; gaps: number; na: number; promoted: number; highPriorityGaps: number; withEvidence: number; percentComplete: number; bySection: Record<string, SectionStats> };
export type AllChecklistsSummary = Omit<ChecklistStats, 'id' | 'title' | 'bySection'> & { checklistCount: number; byChecklist: Record<string, ChecklistStats> };

export function checklistStats(c: CustomChecklist): ChecklistStats {
  let unanswered = 0, compliant = 0, gaps = 0, na = 0, promoted = 0, highPriorityGaps = 0, withEvidence = 0;
  const bySection: Record<string, SectionStats> = {}, sec = (s: string) => (bySection[s] ??= { section: s, total: 0, answered: 0, unanswered: 0, compliant: 0, gaps: 0, na: 0 });
  for (const s of c.sections) sec(s);
  for (const q of c.questions) {
    const b = sec(q.section || 'General'); b.total++;
    if (q.status === 'compliant') { compliant++; b.compliant++; b.answered++; }
    else if (q.status === 'gap') { gaps++; b.gaps++; b.answered++; if (q.priority === 'high') highPriorityGaps++; }
    else if (q.status === 'na') { na++; b.na++; b.answered++; }
    else { unanswered++; b.unanswered++; }
    if (q.promotedItemId) promoted++;
    if (q.evidence.trim()) withEvidence++;
  }
  const total = c.questions.length, answered = total - unanswered;
  return { id: c.id, title: c.title, total, answered, unanswered, compliant, gaps, na, promoted, highPriorityGaps, withEvidence, percentComplete: total ? Math.round((answered / total) * 100) : 0, bySection };
}

export function allChecklistsSummary(data: ChecklistsData): AllChecklistsSummary {
  const byChecklist: Record<string, ChecklistStats> = {};
  let total = 0, unanswered = 0, compliant = 0, gaps = 0, na = 0, promoted = 0, highPriorityGaps = 0, withEvidence = 0;
  for (const c of data.checklists) {
    const s = (byChecklist[c.id] = checklistStats(c));
    total += s.total; unanswered += s.unanswered; compliant += s.compliant; gaps += s.gaps; na += s.na; promoted += s.promoted; highPriorityGaps += s.highPriorityGaps; withEvidence += s.withEvidence;
  }
  const answered = total - unanswered;
  return { checklistCount: data.checklists.length, total, answered, unanswered, compliant, gaps, na, promoted, highPriorityGaps, withEvidence, percentComplete: total ? Math.round((answered / total) * 100) : 0, byChecklist };
}

export const checklistFilename = (title: string): string => `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'checklist'}.hazcheck`;
