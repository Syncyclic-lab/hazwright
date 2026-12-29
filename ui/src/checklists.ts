// Dedicated Checklists Section & Customizable Checklist Builder.
// Pure logic (no React, no Tauri), designed to live in `setup:checklists`
// (matching `setup:<name>` in `crates/hazwright-core/src/setup.rs`) so it gets
// automatic SQLite persistence and undo/redo once wired in Wave 2.
import { moved, newId } from './columns';
import type { Checklist as GovernanceChecklist } from './governance';
import type { Entries, Entry } from './model';

/** Record id in the study database (matches `setup:<name>` in `setup.rs`). */
export const CHECKLISTS_ID = 'setup:checklists';
export const CHECKLISTS_NAME = 'checklists';

export const HAZCHECK_FORMAT = 'hazwright-checklist' as const;
export const HAZCHECK_VERSION = 1 as const;

// ---- Core types ----

export type QuestionType = 'yes-no-na' | 'pass-fail' | 'text' | 'rating' | 'select';
export type QuestionStatus = 'unanswered' | 'compliant' | 'gap' | 'na';
export type QuestionPriority = 'low' | 'medium' | 'high' | '';

export const QUESTION_TYPES: QuestionType[] = ['yes-no-na', 'pass-fail', 'rating', 'select', 'text'];
export const QUESTION_STATUSES: QuestionStatus[] = ['unanswered', 'compliant', 'gap', 'na'];
export const QUESTION_PRIORITIES: QuestionPriority[] = ['', 'low', 'medium', 'high'];

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  'yes-no-na': 'Yes / No / N/A',
  'pass-fail': 'Pass / Fail',
  rating: 'Rating (1–5)',
  select: 'Pick list',
  text: 'Free text',
};

export const QUESTION_STATUS_LABELS: Record<QuestionStatus, string> = {
  unanswered: 'Unanswered',
  compliant: 'Compliant',
  gap: 'Gap',
  na: 'N/A',
};

export const QUESTION_PRIORITY_LABELS: Record<QuestionPriority, string> = {
  '': 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

export type ChecklistQuestion = {
  id: string;
  section: string;
  prompt: string;
  type: QuestionType;
  choices?: string[];
  answer: string;
  status: QuestionStatus;
  evidence: string;
  notes: string;
  priority: QuestionPriority;
  recommendationText?: string;
  promotedItemId?: string;
  linkedNodeId?: string;
};

export type CustomChecklist = {
  id: string;
  title: string;
  standard: string;
  description: string;
  sections: string[];
  questions: ChecklistQuestion[];
  templateId?: string;
};

export type ChecklistsData = {
  checklists: CustomChecklist[];
};

export type ChecklistTemplateId = 'human-factors' | 'facility-siting' | 'previous-incidents' | 'blank';

export type ChecklistTemplate = {
  id: ChecklistTemplateId;
  title: string;
  standard: string;
  description: string;
  sections: string[];
  questions: {
    section: string;
    prompt: string;
    type: QuestionType;
    choices?: string[];
    priority?: QuestionPriority;
  }[];
};

// ---- Edits (maps 1:1 to Rust `ChecklistsEdit` with camelCase `change` tag) ----

export type ChecklistPatch = Partial<Pick<CustomChecklist, 'title' | 'standard' | 'description'>>;

export type ChecklistQuestionPatch = Partial<
  Omit<ChecklistQuestion, 'id' | 'choices' | 'recommendationText' | 'promotedItemId' | 'linkedNodeId'>
> & {
  choices?: string[] | null;
  recommendationText?: string | null;
  promotedItemId?: string | null;
  linkedNodeId?: string | null;
};

export type ChecklistEdit =
  | { change: 'addChecklist'; checklist: CustomChecklist }
  | { change: 'duplicateChecklist'; id: string; copyId?: string; title?: string }
  | { change: 'updateChecklist'; id: string; patch: ChecklistPatch }
  | { change: 'removeChecklist'; id: string }
  | { change: 'reorderChecklist'; id: string; toIndex: number }
  | { change: 'addSection'; checklistId: string; name: string }
  | { change: 'renameSection'; checklistId: string; oldName: string; newName: string }
  | {
      change: 'removeSection';
      checklistId: string;
      name: string;
      moveQuestionsTo?: string;
      deleteQuestions?: boolean;
    }
  | { change: 'reorderSection'; checklistId: string; name: string; toIndex: number }
  | { change: 'addQuestion'; checklistId: string; question: ChecklistQuestion; atIndex?: number }
  | { change: 'updateQuestion'; checklistId: string; questionId: string; patch: ChecklistQuestionPatch }
  | { change: 'removeQuestion'; checklistId: string; questionId: string }
  | { change: 'reorderQuestion'; checklistId: string; questionId: string; toIndex: number; section?: string }
  | {
      change: 'answerQuestion';
      checklistId: string;
      questionId: string;
      answer: string;
      status?: QuestionStatus;
      evidence?: string;
      notes?: string;
      priority?: QuestionPriority;
    }
  | {
      change: 'markPromoted';
      checklistId: string;
      questionId: string;
      promotedItemId: string;
      recommendationText?: string;
      linkedNodeId?: string;
    }
  | { change: 'replace'; data: ChecklistsData };

// ---- Built-in templates ----

export const CHECKLIST_TEMPLATES: ChecklistTemplate[] = [
  {
    id: 'human-factors',
    title: 'Human Factors',
    standard: 'OSHA 1910.119(e)(3)(vi) / CCPS',
    description:
      'Evaluation of operator interface, procedures, fatigue/workload, maintenance labeling, and emergency response ergonomics.',
    sections: [
      'HMI & Controls',
      'Procedures & Training',
      'Fatigue & Workload',
      'Maintenance & Labeling',
      'Emergency Response',
    ],
    questions: [
      // HMI & Controls
      {
        section: 'HMI & Controls',
        prompt: 'Are critical instruments, controls, and emergency valves accessible, clearly labeled, and unambiguous?',
        type: 'yes-no-na',
      },
      {
        section: 'HMI & Controls',
        prompt: 'Are alarms prioritized and manageable during abnormal operating conditions without flooding the operator?',
        type: 'yes-no-na',
      },
      {
        section: 'HMI & Controls',
        prompt: 'Are HMI graphics, color conventions, and engineering units consistent across displays and field gauges?',
        type: 'yes-no-na',
      },
      {
        section: 'HMI & Controls',
        prompt: 'Are emergency stop and shutdown controls clearly differentiated and protected against accidental actuation?',
        type: 'yes-no-na',
      },
      // Procedures & Training
      {
        section: 'Procedures & Training',
        prompt:
          'Are written operating procedures current, clear, and consistent with actual field practice for startup, normal, abnormal, and emergency shutdown?',
        type: 'yes-no-na',
      },
      {
        section: 'Procedures & Training',
        prompt: 'Do operating procedures clearly state safe operating limits, consequences of deviation, and corrective steps?',
        type: 'yes-no-na',
      },
      {
        section: 'Procedures & Training',
        prompt: 'Are operators trained, competency-verified, and periodically refreshed on abnormal and emergency scenarios?',
        type: 'yes-no-na',
      },
      // Fatigue & Workload
      {
        section: 'Fatigue & Workload',
        prompt: 'Have staffing levels, task complexity, and time available been evaluated for high-consequence responses?',
        type: 'yes-no-na',
      },
      {
        section: 'Fatigue & Workload',
        prompt: 'Are shift schedules, overtime limits, and fatigue risk controls enforced for safety-critical roles?',
        type: 'yes-no-na',
      },
      {
        section: 'Fatigue & Workload',
        prompt: 'Are shift handovers structured to reliably communicate abnormal conditions, bypassed interlocks, and ongoing maintenance?',
        type: 'yes-no-na',
      },
      // Maintenance & Labeling
      {
        section: 'Maintenance & Labeling',
        prompt: 'Are piping, isolation valves, electrical disconnects, and sample points durably tagged and legible in the field?',
        type: 'yes-no-na',
      },
      {
        section: 'Maintenance & Labeling',
        prompt: 'Are lockout/tagout, blind lists, and temporary bypasses documented, authorized, and audited?',
        type: 'yes-no-na',
      },
      {
        section: 'Maintenance & Labeling',
        prompt: 'Is safe physical access (platforms, lighting, clearance) provided for routine operation and critical maintenance tasks?',
        type: 'yes-no-na',
      },
      // Emergency Response
      {
        section: 'Emergency Response',
        prompt: 'Are manual emergency isolation and mitigation actions feasible within the required response time under release conditions?',
        type: 'yes-no-na',
      },
      {
        section: 'Emergency Response',
        prompt: 'Are emergency communications, PPE/SCBA, and response roles clearly defined and practiced in drills?',
        type: 'yes-no-na',
      },
    ],
  },
  {
    id: 'facility-siting',
    title: 'Facility Siting',
    standard: 'API RP 752 / 753 / CCPS',
    description:
      'Evaluation of occupied buildings, blast/thermal/toxic exposures, temporary structures, unit spacing, and emergency egress.',
    sections: [
      'Occupied Buildings',
      'Blast, Thermal & Toxic Exposure',
      'Trailers & Temporary Structures',
      'Unit Spacing & Containment',
      'Emergency Egress & Muster',
    ],
    questions: [
      // Occupied Buildings
      {
        section: 'Occupied Buildings',
        prompt: 'Have all permanent occupied buildings (control rooms, offices, labs, shops) been evaluated per API RP 752?',
        type: 'yes-no-na',
      },
      {
        section: 'Occupied Buildings',
        prompt: 'Is the control room HVAC equipped with toxic/flammable gas detection and automatic isolation or pressurization?',
        type: 'yes-no-na',
      },
      {
        section: 'Occupied Buildings',
        prompt: 'Are non-essential personnel located outside process hazard zones to minimize aggregate occupancy risk?',
        type: 'yes-no-na',
      },
      // Blast, Thermal & Toxic Exposure
      {
        section: 'Blast, Thermal & Toxic Exposure',
        prompt: 'Have vapor cloud explosion blast overpressures and structural integrity of nearby buildings been assessed?',
        type: 'yes-no-na',
      },
      {
        section: 'Blast, Thermal & Toxic Exposure',
        prompt: 'Have thermal radiation zones from pool fires, jet fires, and BLEVEs been evaluated for personnel and adjacent equipment?',
        type: 'yes-no-na',
      },
      {
        section: 'Blast, Thermal & Toxic Exposure',
        prompt: 'Have toxic gas dispersion plumes and shelter-in-place effectiveness been verified for credible release scenarios?',
        type: 'yes-no-na',
      },
      // Trailers & Temporary Structures
      {
        section: 'Trailers & Temporary Structures',
        prompt: 'Are portable buildings and trailers sited outside blast, fire, and toxic hazard zones per API RP 753?',
        type: 'yes-no-na',
      },
      {
        section: 'Trailers & Temporary Structures',
        prompt: 'Is there a formal Management of Change (MOC) approval before placing turnaround trailers or temporary structures?',
        type: 'yes-no-na',
      },
      // Unit Spacing & Containment
      {
        section: 'Unit Spacing & Containment',
        prompt: 'Is equipment spacing adequate for safe maintenance, firefighting access, and prevention of domino escalation?',
        type: 'yes-no-na',
      },
      {
        section: 'Unit Spacing & Containment',
        prompt: 'Do relief valves, vents, and flare discharges terminate in safe locations away from personnel and ignition sources?',
        type: 'yes-no-na',
      },
      {
        section: 'Unit Spacing & Containment',
        prompt: 'Are dikes, secondary containment, and process drainage sized and maintained to contain credible spills away from occupied areas?',
        type: 'yes-no-na',
      },
      {
        section: 'Unit Spacing & Containment',
        prompt: 'Are electrical area classifications and ignition-source controls (vehicles, hot work, fired heaters) appropriate for the materials present?',
        type: 'yes-no-na',
      },
      // Emergency Egress & Muster
      {
        section: 'Emergency Egress & Muster',
        prompt: 'Are primary and secondary emergency escape routes unobstructed, illuminated, and clearly marked?',
        type: 'yes-no-na',
      },
      {
        section: 'Emergency Egress & Muster',
        prompt: 'Are muster points and wind socks positioned so personnel can assemble upwind and outside hazard zones?',
        type: 'yes-no-na',
      },
      {
        section: 'Emergency Egress & Muster',
        prompt: 'Are safety showers and eyewashes unobstructed, inspected, and reachable within 10 seconds of chemical exposure points?',
        type: 'yes-no-na',
      },
    ],
  },
  {
    id: 'previous-incidents',
    title: 'Previous Incidents & Near Misses',
    standard: 'OSHA 1910.119(e)(3)(ii)',
    description:
      'Review of prior process safety incidents, near misses, industry lessons, and verification of corrective actions.',
    sections: ['Unit & Site History', 'Industry & Sister-Site Lessons', 'Corrective Actions & Prior PHA'],
    questions: [
      {
        section: 'Unit & Site History',
        prompt: 'Have all process safety incidents and near misses in this unit since the last PHA been reviewed by the team?',
        type: 'yes-no-na',
      },
      {
        section: 'Unit & Site History',
        prompt: 'Have recurring equipment failures, leaks, relief lifts, or spurious trips been captured in the HAZOP scenarios?',
        type: 'yes-no-na',
      },
      {
        section: 'Industry & Sister-Site Lessons',
        prompt: 'Have relevant incidents at sister facilities or industry safety bulletins (e.g., CSB, CCPS) been reviewed for applicability?',
        type: 'yes-no-na',
      },
      {
        section: 'Corrective Actions & Prior PHA',
        prompt: 'Are corrective actions from prior incident investigations closed, verified, and sustained in the field?',
        type: 'yes-no-na',
      },
      {
        section: 'Corrective Actions & Prior PHA',
        prompt: 'Have open or overdue recommendations from the previous PHA or revalidation been tracked and addressed?',
        type: 'yes-no-na',
      },
    ],
  },
  {
    id: 'blank',
    title: 'Custom Checklist',
    standard: '',
    description: '',
    sections: ['General'],
    questions: [],
  },
];

// ---- Helpers & factories ----

function uniqueStrings(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (QUESTION_TYPES as string[]).includes(value);
}

function isQuestionStatus(value: unknown): value is QuestionStatus {
  return typeof value === 'string' && (QUESTION_STATUSES as string[]).includes(value);
}

function isQuestionPriority(value: unknown): value is QuestionPriority {
  return typeof value === 'string' && (QUESTION_PRIORITIES as string[]).includes(value);
}

/** Infers a default `QuestionStatus` from a question's type and answer string. */
export function inferStatusFromAnswer(type: QuestionType, answer: string): QuestionStatus {
  const normalized = answer.trim().toLowerCase();
  if (!normalized) return 'unanswered';
  if (type === 'yes-no-na') {
    if (normalized === 'yes') return 'compliant';
    if (normalized === 'no') return 'gap';
    if (normalized === 'na' || normalized === 'n/a') return 'na';
    return 'unanswered';
  }
  if (type === 'pass-fail') {
    if (normalized === 'pass') return 'compliant';
    if (normalized === 'fail') return 'gap';
    if (normalized === 'na' || normalized === 'n/a') return 'na';
    return 'unanswered';
  }
  if (type === 'rating') {
    const n = Number(normalized);
    if (!Number.isFinite(n) || n < 1 || n > 5) return 'unanswered';
    return n <= 2 ? 'gap' : 'compliant';
  }
  // 'text' or 'select'
  return 'compliant';
}

export function newChecklistQuestion(
  fields: Pick<ChecklistQuestion, 'prompt'> & Partial<Omit<ChecklistQuestion, 'prompt'>>,
): ChecklistQuestion {
  const type = fields.type ?? 'yes-no-na';
  const answer = fields.answer ?? '';
  const status = fields.status ?? inferStatusFromAnswer(type, answer);
  const choices =
    type === 'select'
      ? uniqueStrings(fields.choices ?? ['Option 1', 'Option 2'])
      : fields.choices
        ? uniqueStrings(fields.choices)
        : undefined;
  return {
    id: fields.id ?? newId(),
    section: fields.section?.trim() || 'General',
    prompt: fields.prompt.trim(),
    type,
    ...(choices ? { choices } : {}),
    answer,
    status,
    evidence: fields.evidence ?? '',
    notes: fields.notes ?? '',
    priority: fields.priority ?? '',
    ...(fields.recommendationText !== undefined ? { recommendationText: fields.recommendationText } : {}),
    ...(fields.promotedItemId !== undefined ? { promotedItemId: fields.promotedItemId } : {}),
    ...(fields.linkedNodeId !== undefined ? { linkedNodeId: fields.linkedNodeId } : {}),
  };
}

export function newCustomChecklist(
  fields: Pick<CustomChecklist, 'title'> & Partial<Omit<CustomChecklist, 'title'>>,
): CustomChecklist {
  const questions = (fields.questions ?? []).map(cloneQuestion);
  const sections = deriveSections(fields.sections ?? [], questions);
  return {
    id: fields.id ?? newId(),
    title: fields.title.trim() || 'Untitled Checklist',
    standard: fields.standard?.trim() ?? '',
    description: fields.description?.trim() ?? '',
    sections,
    questions,
    ...(fields.templateId ? { templateId: fields.templateId } : {}),
  };
}

function cloneQuestion(q: ChecklistQuestion): ChecklistQuestion {
  return {
    ...q,
    ...(q.choices ? { choices: [...q.choices] } : {}),
  };
}

function deriveSections(explicit: string[], questions: ChecklistQuestion[]): string[] {
  const combined = uniqueStrings([...explicit, ...questions.map((q) => q.section)]);
  return combined.length > 0 ? combined : ['General'];
}

export function cloneChecklist(c: CustomChecklist): CustomChecklist {
  return {
    ...c,
    sections: [...c.sections],
    questions: c.questions.map(cloneQuestion),
  };
}

/** Instantiates a fresh `CustomChecklist` with unique IDs from one of `CHECKLIST_TEMPLATES`. */
export function createChecklistFromTemplate(
  templateId: ChecklistTemplateId,
  overrides: Partial<Pick<CustomChecklist, 'id' | 'title' | 'standard' | 'description'>> = {},
): CustomChecklist {
  const tpl = CHECKLIST_TEMPLATES.find((t) => t.id === templateId) ?? CHECKLIST_TEMPLATES[CHECKLIST_TEMPLATES.length - 1]!;
  return {
    id: overrides.id ?? newId(),
    title: overrides.title?.trim() || tpl.title,
    standard: overrides.standard !== undefined ? overrides.standard.trim() : tpl.standard,
    description: overrides.description !== undefined ? overrides.description.trim() : tpl.description,
    sections: [...tpl.sections],
    questions: tpl.questions.map((q) =>
      newChecklistQuestion({
        section: q.section,
        prompt: q.prompt,
        type: q.type,
        choices: q.choices,
        priority: q.priority ?? '',
      }),
    ),
    templateId: tpl.id,
  };
}

/** Returns a fresh default `ChecklistsData` seeded with Human Factors, Facility Siting, and Previous Incidents. */
export function createDefaultChecklists(): ChecklistsData {
  return {
    checklists: [
      createChecklistFromTemplate('human-factors', { id: 'human-factors' }),
      createChecklistFromTemplate('facility-siting', { id: 'facility-siting' }),
      createChecklistFromTemplate('previous-incidents', { id: 'previous-incidents' }),
    ],
  };
}

export const DEFAULT_CHECKLISTS_DATA: ChecklistsData = createDefaultChecklists();

// ---- Normalization, parsing & reading from Entries ----

function normalizeQuestion(raw: Partial<ChecklistQuestion> | null | undefined): ChecklistQuestion {
  const type: QuestionType = isQuestionType(raw?.type) ? raw.type : 'yes-no-na';
  const answer = typeof raw?.answer === 'string' ? raw.answer : '';
  const status: QuestionStatus = isQuestionStatus(raw?.status) ? raw.status : inferStatusFromAnswer(type, answer);
  const priority: QuestionPriority = isQuestionPriority(raw?.priority) ? raw.priority : '';
  const choices = Array.isArray(raw?.choices)
    ? uniqueStrings(raw.choices.filter((c): c is string => typeof c === 'string'))
    : undefined;
  return {
    id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id : newId(),
    section: typeof raw?.section === 'string' && raw.section.trim() ? raw.section.trim() : 'General',
    prompt: typeof raw?.prompt === 'string' ? raw.prompt : '',
    type,
    ...(choices && (type === 'select' || choices.length > 0) ? { choices } : {}),
    answer,
    status,
    evidence: typeof raw?.evidence === 'string' ? raw.evidence : '',
    notes: typeof raw?.notes === 'string' ? raw.notes : '',
    priority,
    ...(typeof raw?.recommendationText === 'string' ? { recommendationText: raw.recommendationText } : {}),
    ...(typeof raw?.promotedItemId === 'string' && raw.promotedItemId ? { promotedItemId: raw.promotedItemId } : {}),
    ...(typeof raw?.linkedNodeId === 'string' && raw.linkedNodeId ? { linkedNodeId: raw.linkedNodeId } : {}),
  };
}

function normalizeChecklist(raw: Partial<CustomChecklist> | null | undefined): CustomChecklist {
  const questions = Array.isArray(raw?.questions) ? raw.questions.map((q) => normalizeQuestion(q)) : [];
  const rawSections = Array.isArray(raw?.sections)
    ? raw.sections.filter((s): s is string => typeof s === 'string')
    : [];
  return {
    id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id : newId(),
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Untitled Checklist',
    standard: typeof raw?.standard === 'string' ? raw.standard : '',
    description: typeof raw?.description === 'string' ? raw.description : '',
    sections: deriveSections(rawSections, questions),
    questions,
    ...(typeof raw?.templateId === 'string' && raw.templateId ? { templateId: raw.templateId } : {}),
  };
}

export function normalizeChecklistsData(raw: Partial<ChecklistsData> | null | undefined): ChecklistsData {
  if (!raw || typeof raw !== 'object') return createDefaultChecklists();
  return {
    checklists: Array.isArray(raw.checklists)
      ? raw.checklists.map((c) => normalizeChecklist(c))
      : createDefaultChecklists().checklists,
  };
}

/** Parses a JSON string into a normalized `ChecklistsData` object. */
export function parseChecklistsData(json: string): ChecklistsData {
  if (!json.trim()) return createDefaultChecklists();
  return normalizeChecklistsData(JSON.parse(json) as Partial<ChecklistsData>);
}

const cache = new WeakMap<Entry, ChecklistsData>();

/**
 * Reads checklists data from `setup:checklists`, cached per Entry object.
 * Falls back to `DEFAULT_CHECKLISTS_DATA` when the study does not yet hold the record.
 */
export function checklistsOf(entries: Entries): ChecklistsData {
  const entry = entries.get(CHECKLISTS_ID);
  if (!entry) return DEFAULT_CHECKLISTS_DATA;
  let data = cache.get(entry);
  if (!data) {
    try {
      data = parseChecklistsData(entry.detail);
    } catch {
      data = createDefaultChecklists();
    }
    cache.set(entry, data);
  }
  return data;
}

// ---- Migration from legacy `governance.checklists` ----

/**
 * Converts legacy `governance.checklists` into the rich `ChecklistsData` format,
 * preserving IDs, answers, notes, and recommendation drafts.
 */
export function migrateFromGovernance(governanceChecklists: GovernanceChecklist[]): ChecklistsData {
  const checklists: CustomChecklist[] = governanceChecklists.map((legacy) => {
    const dashIdx = legacy.description.indexOf('—');
    let standard = '';
    let description = legacy.description;
    if (dashIdx > 0 && dashIdx < 48) {
      standard = legacy.description.slice(0, dashIdx).trim();
      description = legacy.description.slice(dashIdx + 1).trim();
    }
    const questions: ChecklistQuestion[] = legacy.questions.map((q) => {
      let answer = '';
      let status: QuestionStatus = 'unanswered';
      if (q.status === 'yes') {
        answer = 'yes';
        status = 'compliant';
      } else if (q.status === 'no') {
        answer = 'no';
        status = 'gap';
      } else if (q.status === 'na') {
        answer = 'na';
        status = 'na';
      }
      return {
        id: q.id,
        section: 'General',
        prompt: q.prompt,
        type: 'yes-no-na',
        answer,
        status,
        evidence: '',
        notes: q.notes ?? '',
        priority: status === 'gap' ? 'medium' : '',
        ...(q.recommendationText !== undefined ? { recommendationText: q.recommendationText } : {}),
      };
    });
    return {
      id: legacy.id,
      title: legacy.title,
      standard,
      description,
      sections: ['General'],
      questions,
    };
  });
  return { checklists };
}

// ---- Pure reducer (`applyChecklistEdit`) ----

function mapChecklist(
  data: ChecklistsData,
  checklistId: string,
  fn: (c: CustomChecklist) => CustomChecklist,
): ChecklistsData {
  let changed = false;
  const checklists = data.checklists.map((c) => {
    if (c.id !== checklistId) return c;
    changed = true;
    return fn(c);
  });
  return changed ? { ...data, checklists } : data;
}

/**
 * Applies one edit to `ChecklistsData` without mutating the input.
 * Unknown IDs are ignored gracefully so stale edits never throw.
 */
export function applyChecklistEdit(data: ChecklistsData, edit: ChecklistEdit): ChecklistsData {
  switch (edit.change) {
    case 'addChecklist':
      return {
        ...data,
        checklists: [...data.checklists, normalizeChecklist(edit.checklist)],
      };

    case 'duplicateChecklist': {
      const source = data.checklists.find((c) => c.id === edit.id);
      if (!source) return data;
      const copyId = edit.copyId ?? newId();
      const copy: CustomChecklist = {
        ...cloneChecklist(source),
        id: copyId,
        title: edit.title?.trim() || `${source.title} (Copy)`,
        questions: source.questions.map((q, i) => ({
          ...cloneQuestion(q),
          id: edit.copyId ? `${copyId}:q${i + 1}` : newId(),
          // Duplicating a checklist resets promoted links so it doesn't alias the original study item
          promotedItemId: undefined,
        })),
      };
      // Strip undefined promotedItemId keys cleanly
      for (const q of copy.questions) {
        if (q.promotedItemId === undefined) delete q.promotedItemId;
      }
      const idx = data.checklists.findIndex((c) => c.id === edit.id);
      const next = [...data.checklists];
      next.splice(idx + 1, 0, copy);
      return { ...data, checklists: next };
    }

    case 'updateChecklist':
      return mapChecklist(data, edit.id, (c) => ({
        ...c,
        ...(edit.patch.title !== undefined ? { title: edit.patch.title } : {}),
        ...(edit.patch.standard !== undefined ? { standard: edit.patch.standard } : {}),
        ...(edit.patch.description !== undefined ? { description: edit.patch.description } : {}),
      }));

    case 'removeChecklist':
      return {
        ...data,
        checklists: data.checklists.filter((c) => c.id !== edit.id),
      };

    case 'reorderChecklist': {
      const from = data.checklists.findIndex((c) => c.id === edit.id);
      if (from < 0) return data;
      const clamped = Math.max(0, Math.min(data.checklists.length - 1, edit.toIndex));
      if (from === clamped) return data;
      return {
        ...data,
        checklists: moved(data.checklists, from, clamped - from),
      };
    }

    case 'addSection': {
      const name = edit.name.trim();
      if (!name) return data;
      return mapChecklist(data, edit.checklistId, (c) => {
        if (c.sections.includes(name)) return c;
        return { ...c, sections: [...c.sections, name] };
      });
    }

    case 'renameSection': {
      const oldName = edit.oldName;
      const newName = edit.newName.trim();
      if (!newName || oldName === newName) return data;
      return mapChecklist(data, edit.checklistId, (c) => {
        if (!c.sections.includes(oldName) && !c.questions.some((q) => q.section === oldName)) {
          return c;
        }
        const replacedSections = uniqueStrings(c.sections.map((s) => (s === oldName ? newName : s)));
        const questions = c.questions.map((q) => (q.section === oldName ? { ...q, section: newName } : q));
        return {
          ...c,
          sections: replacedSections.length > 0 ? replacedSections : [newName],
          questions,
        };
      });
    }

    case 'removeSection':
      return mapChecklist(data, edit.checklistId, (c) => {
        const remaining = c.sections.filter((s) => s !== edit.name);
        if (edit.deleteQuestions) {
          const questions = c.questions.filter((q) => q.section !== edit.name);
          return {
            ...c,
            sections: remaining.length > 0 ? remaining : ['General'],
            questions,
          };
        }
        const fallback = edit.moveQuestionsTo?.trim() || remaining[0] || 'General';
        const nextSections = uniqueStrings([...remaining, fallback]);
        const questions = c.questions.map((q) => (q.section === edit.name ? { ...q, section: fallback } : q));
        return {
          ...c,
          sections: nextSections,
          questions,
        };
      });

    case 'reorderSection':
      return mapChecklist(data, edit.checklistId, (c) => {
        const from = c.sections.indexOf(edit.name);
        if (from < 0) return c;
        const clamped = Math.max(0, Math.min(c.sections.length - 1, edit.toIndex));
        if (from === clamped) return c;
        return {
          ...c,
          sections: moved(c.sections, from, clamped - from),
        };
      });

    case 'addQuestion':
      return mapChecklist(data, edit.checklistId, (c) => {
        const q = normalizeQuestion(edit.question);
        const sections = c.sections.includes(q.section) ? c.sections : [...c.sections, q.section];
        const questions = [...c.questions];
        if (edit.atIndex !== undefined && edit.atIndex >= 0 && edit.atIndex <= questions.length) {
          questions.splice(edit.atIndex, 0, q);
        } else {
          questions.push(q);
        }
        return { ...c, sections, questions };
      });

    case 'updateQuestion':
      return mapChecklist(data, edit.checklistId, (c) => {
        let addedSection: string | null = null;
        const questions = c.questions.map((q) => {
          if (q.id !== edit.questionId) return q;
          const { choices, recommendationText, promotedItemId, linkedNodeId, ...rest } = edit.patch;
          const next: ChecklistQuestion = { ...cloneQuestion(q), ...rest, id: q.id };

          if (rest.section !== undefined) {
            const trimmed = rest.section.trim() || 'General';
            next.section = trimmed;
            if (!c.sections.includes(trimmed)) addedSection = trimmed;
          }

          if (choices === null || (choices === undefined && 'choices' in edit.patch)) {
            delete next.choices;
          } else if (choices !== undefined) {
            next.choices = uniqueStrings(choices);
          }
          // When switching to 'select', ensure at least default choices exist if none provided
          if (next.type === 'select' && (!next.choices || next.choices.length === 0)) {
            next.choices = ['Option 1', 'Option 2'];
          }

          if (
            recommendationText === null ||
            (recommendationText === undefined && 'recommendationText' in edit.patch)
          ) {
            delete next.recommendationText;
          } else if (recommendationText !== undefined) {
            next.recommendationText = recommendationText;
          }

          if (promotedItemId === null || (promotedItemId === undefined && 'promotedItemId' in edit.patch)) {
            delete next.promotedItemId;
          } else if (promotedItemId !== undefined) {
            next.promotedItemId = promotedItemId;
          }

          if (linkedNodeId === null || (linkedNodeId === undefined && 'linkedNodeId' in edit.patch)) {
            delete next.linkedNodeId;
          } else if (linkedNodeId !== undefined) {
            next.linkedNodeId = linkedNodeId;
          }

          return next;
        });
        return {
          ...c,
          sections: addedSection ? [...c.sections, addedSection] : c.sections,
          questions,
        };
      });

    case 'removeQuestion':
      return mapChecklist(data, edit.checklistId, (c) => ({
        ...c,
        questions: c.questions.filter((q) => q.id !== edit.questionId),
      }));

    case 'reorderQuestion':
      return mapChecklist(data, edit.checklistId, (c) => {
        const from = c.questions.findIndex((q) => q.id === edit.questionId);
        if (from < 0) return c;
        const clamped = Math.max(0, Math.min(c.questions.length - 1, edit.toIndex));
        let questions = from === clamped ? [...c.questions] : moved(c.questions, from, clamped - from);
        let sections = c.sections;
        if (edit.section !== undefined) {
          const targetSection = edit.section.trim() || 'General';
          questions = questions.map((q) => (q.id === edit.questionId ? { ...q, section: targetSection } : q));
          if (!sections.includes(targetSection)) sections = [...sections, targetSection];
        }
        return { ...c, sections, questions };
      });

    case 'answerQuestion':
      return mapChecklist(data, edit.checklistId, (c) => ({
        ...c,
        questions: c.questions.map((q) => {
          if (q.id !== edit.questionId) return q;
          const status = edit.status ?? inferStatusFromAnswer(q.type, edit.answer);
          return {
            ...q,
            answer: edit.answer,
            status,
            ...(edit.evidence !== undefined ? { evidence: edit.evidence } : {}),
            ...(edit.notes !== undefined ? { notes: edit.notes } : {}),
            ...(edit.priority !== undefined ? { priority: edit.priority } : {}),
          };
        }),
      }));

    case 'markPromoted':
      return mapChecklist(data, edit.checklistId, (c) => ({
        ...c,
        questions: c.questions.map((q) => {
          if (q.id !== edit.questionId) return q;
          const next: ChecklistQuestion = {
            ...q,
            promotedItemId: edit.promotedItemId,
          };
          if (edit.recommendationText !== undefined) next.recommendationText = edit.recommendationText;
          if (edit.linkedNodeId !== undefined) next.linkedNodeId = edit.linkedNodeId;
          return next;
        }),
      }));

    case 'replace':
      return normalizeChecklistsData(edit.data);
  }
}

// ---- .hazcheck template export / import ----

export type HazcheckTemplateQuestion = {
  section: string;
  prompt: string;
  type: QuestionType;
  choices?: string[];
  priority?: QuestionPriority;
  recommendationText?: string;
};

export type HazcheckFile = {
  format: typeof HAZCHECK_FORMAT;
  version: typeof HAZCHECK_VERSION;
  exportedAt: string;
  checklist: {
    title: string;
    standard: string;
    description: string;
    sections: string[];
    questions: HazcheckTemplateQuestion[];
  };
};

/**
 * Exports a `CustomChecklist` as a clean `.hazcheck` JSON template string
 * (strips study-specific answers, evidence, and promoted item links).
 */
export function exportChecklistTemplate(checklist: CustomChecklist, exportedAt?: string): string {
  const payload: HazcheckFile = {
    format: HAZCHECK_FORMAT,
    version: HAZCHECK_VERSION,
    exportedAt: exportedAt ?? new Date().toISOString(),
    checklist: {
      title: checklist.title,
      standard: checklist.standard,
      description: checklist.description,
      sections: [...checklist.sections],
      questions: checklist.questions.map((q) => ({
        section: q.section,
        prompt: q.prompt,
        type: q.type,
        ...(q.type === 'select' && q.choices ? { choices: [...q.choices] } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
        ...(q.recommendationText ? { recommendationText: q.recommendationText } : {}),
      })),
    },
  };
  return JSON.stringify(payload, null, 2);
}

export type ParseTemplateResult =
  | { ok: true; checklist: CustomChecklist }
  | { ok: false; error: string };

/**
 * Strictly validates and parses a `.hazcheck` JSON string into a fresh `CustomChecklist`
 * with newly generated IDs.
 */
export function parseChecklistTemplate(json: string): ParseTemplateResult {
  if (typeof json !== 'string' || !json.trim()) {
    return { ok: false, error: 'Template file is empty.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax in .hazcheck file.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Expected a JSON object at top level.' };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== HAZCHECK_FORMAT) {
    return { ok: false, error: `Unsupported format: expected "${HAZCHECK_FORMAT}".` };
  }
  if (obj.version !== HAZCHECK_VERSION) {
    return { ok: false, error: `Unsupported template version: expected ${HAZCHECK_VERSION}.` };
  }
  if (!obj.checklist || typeof obj.checklist !== 'object' || Array.isArray(obj.checklist)) {
    return { ok: false, error: 'Missing "checklist" object in template.' };
  }
  const rawChecklist = obj.checklist as Record<string, unknown>;
  if (typeof rawChecklist.title !== 'string' || !rawChecklist.title.trim()) {
    return { ok: false, error: 'Checklist "title" must be a non-empty string.' };
  }
  if (rawChecklist.standard !== undefined && typeof rawChecklist.standard !== 'string') {
    return { ok: false, error: 'Checklist "standard" must be a string.' };
  }
  if (rawChecklist.description !== undefined && typeof rawChecklist.description !== 'string') {
    return { ok: false, error: 'Checklist "description" must be a string.' };
  }
  if (
    rawChecklist.sections !== undefined &&
    (!Array.isArray(rawChecklist.sections) || !rawChecklist.sections.every((s) => typeof s === 'string'))
  ) {
    return { ok: false, error: 'Checklist "sections" must be an array of strings.' };
  }
  if (!Array.isArray(rawChecklist.questions)) {
    return { ok: false, error: 'Checklist "questions" must be an array.' };
  }

  const questions: ChecklistQuestion[] = [];
  for (let i = 0; i < rawChecklist.questions.length; i++) {
    const item = rawChecklist.questions[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `Question #${i + 1} must be an object.` };
    }
    const q = item as Record<string, unknown>;
    if (typeof q.prompt !== 'string' || !q.prompt.trim()) {
      return { ok: false, error: `Question #${i + 1} is missing a non-empty "prompt".` };
    }
    if (!isQuestionType(q.type)) {
      return {
        ok: false,
        error: `Question #${i + 1} has invalid "type" (${String(q.type)}). Expected one of: ${QUESTION_TYPES.join(', ')}.`,
      };
    }
    if (q.section !== undefined && typeof q.section !== 'string') {
      return { ok: false, error: `Question #${i + 1} has invalid "section" (must be a string).` };
    }
    if (q.type === 'select') {
      if (
        !Array.isArray(q.choices) ||
        q.choices.length === 0 ||
        !q.choices.every((c) => typeof c === 'string' && c.trim().length > 0)
      ) {
        return {
          ok: false,
          error: `Question #${i + 1} has type "select" and must provide a non-empty "choices" string array.`,
        };
      }
    } else if (
      q.choices !== undefined &&
      (!Array.isArray(q.choices) || !q.choices.every((c) => typeof c === 'string'))
    ) {
      return { ok: false, error: `Question #${i + 1} "choices" must be an array of strings.` };
    }
    if (q.priority !== undefined && !isQuestionPriority(q.priority)) {
      return { ok: false, error: `Question #${i + 1} has invalid "priority".` };
    }
    if (q.recommendationText !== undefined && typeof q.recommendationText !== 'string') {
      return { ok: false, error: `Question #${i + 1} "recommendationText" must be a string.` };
    }

    questions.push(
      newChecklistQuestion({
        section: typeof q.section === 'string' && q.section.trim() ? q.section.trim() : 'General',
        prompt: q.prompt.trim(),
        type: q.type,
        choices: Array.isArray(q.choices) ? (q.choices as string[]) : undefined,
        priority: (q.priority as QuestionPriority | undefined) ?? '',
        recommendationText: typeof q.recommendationText === 'string' ? q.recommendationText : undefined,
      }),
    );
  }

  const rawSections = (rawChecklist.sections as string[] | undefined) ?? [];
  const checklist = newCustomChecklist({
    title: rawChecklist.title.trim(),
    standard: typeof rawChecklist.standard === 'string' ? rawChecklist.standard.trim() : '',
    description: typeof rawChecklist.description === 'string' ? rawChecklist.description.trim() : '',
    sections: rawSections,
    questions,
  });
  return { ok: true, checklist };
}

// ---- Progress & gap summary helpers ----

export type SectionStats = {
  section: string;
  total: number;
  answered: number;
  unanswered: number;
  compliant: number;
  gaps: number;
  na: number;
};

export type ChecklistStats = {
  id: string;
  title: string;
  total: number;
  answered: number;
  unanswered: number;
  compliant: number;
  gaps: number;
  na: number;
  promoted: number;
  highPriorityGaps: number;
  withEvidence: number;
  percentComplete: number;
  bySection: Record<string, SectionStats>;
};

export type AllChecklistsSummary = {
  checklistCount: number;
  total: number;
  answered: number;
  unanswered: number;
  compliant: number;
  gaps: number;
  na: number;
  promoted: number;
  highPriorityGaps: number;
  withEvidence: number;
  percentComplete: number;
  byChecklist: Record<string, ChecklistStats>;
};

export function checklistStats(checklist: CustomChecklist): ChecklistStats {
  let unanswered = 0;
  let compliant = 0;
  let gaps = 0;
  let na = 0;
  let promoted = 0;
  let highPriorityGaps = 0;
  let withEvidence = 0;

  const bySection: Record<string, SectionStats> = {};
  for (const sec of checklist.sections) {
    bySection[sec] = { section: sec, total: 0, answered: 0, unanswered: 0, compliant: 0, gaps: 0, na: 0 };
  }

  for (const q of checklist.questions) {
    const secKey = q.section || 'General';
    const sec =
      bySection[secKey] ??
      (bySection[secKey] = {
        section: secKey,
        total: 0,
        answered: 0,
        unanswered: 0,
        compliant: 0,
        gaps: 0,
        na: 0,
      });
    sec.total++;

    if (q.status === 'compliant') {
      compliant++;
      sec.compliant++;
      sec.answered++;
    } else if (q.status === 'gap') {
      gaps++;
      sec.gaps++;
      sec.answered++;
      if (q.priority === 'high') highPriorityGaps++;
    } else if (q.status === 'na') {
      na++;
      sec.na++;
      sec.answered++;
    } else {
      unanswered++;
      sec.unanswered++;
    }

    if (q.promotedItemId) promoted++;
    if (q.evidence.trim()) withEvidence++;
  }

  const total = checklist.questions.length;
  const answered = total - unanswered;
  return {
    id: checklist.id,
    title: checklist.title,
    total,
    answered,
    unanswered,
    compliant,
    gaps,
    na,
    promoted,
    highPriorityGaps,
    withEvidence,
    percentComplete: total === 0 ? 0 : Math.round((answered / total) * 100),
    bySection,
  };
}

export function allChecklistsSummary(data: ChecklistsData): AllChecklistsSummary {
  const byChecklist: Record<string, ChecklistStats> = {};
  let total = 0;
  let unanswered = 0;
  let compliant = 0;
  let gaps = 0;
  let na = 0;
  let promoted = 0;
  let highPriorityGaps = 0;
  let withEvidence = 0;

  for (const c of data.checklists) {
    const stats = checklistStats(c);
    byChecklist[c.id] = stats;
    total += stats.total;
    unanswered += stats.unanswered;
    compliant += stats.compliant;
    gaps += stats.gaps;
    na += stats.na;
    promoted += stats.promoted;
    highPriorityGaps += stats.highPriorityGaps;
    withEvidence += stats.withEvidence;
  }

  const answered = total - unanswered;
  return {
    checklistCount: data.checklists.length,
    total,
    answered,
    unanswered,
    compliant,
    gaps,
    na,
    promoted,
    highPriorityGaps,
    withEvidence,
    percentComplete: total === 0 ? 0 : Math.round((answered / total) * 100),
    byChecklist,
  };
}

/** Slugifies a checklist title for `.hazcheck` download filenames. */
export function checklistFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'checklist'}.hazcheck`;
}
