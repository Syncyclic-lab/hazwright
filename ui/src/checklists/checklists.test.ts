import { describe, expect, it } from 'vitest';
import {
  CHECKLISTS_ID,
  CHECKLIST_TEMPLATES,
  HAZCHECK_FORMAT,
  HAZCHECK_VERSION,
  allChecklistsSummary,
  applyChecklistEdit,
  checklistFilename,
  checklistStats,
  checklistsOf,
  createChecklistFromTemplate,
  createDefaultChecklists,
  exportChecklistTemplate,
  inferStatusFromAnswer,
  lastTimeText,
  migrateFromGovernance,
  newChecklistQuestion,
  newCustomChecklist,
  parseChecklistTemplate,
  parseChecklistsData,
  type ChecklistsData,
} from './checklists';
import { DEFAULT_CHECKLISTS as LEGACY_CHECKLISTS, type Checklist as GovernanceChecklist } from '../study/governance';
import { toEntries, type Entry } from '../study/model';

function makeSetupEntry(detail: string): Entry {
  return {
    id: CHECKLISTS_ID,
    kind: 'setup',
    parent: null,
    item: null,
    position: 0,
    text: 'checklists',
    detail,
    values: {},
  };
}

describe('checklists templates & factories', () => {
  it('ships all four built-in templates with expected categorized sections', () => {
    const ids = CHECKLIST_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual(['human-factors', 'facility-siting', 'previous-incidents', 'blank']);

    const hf = CHECKLIST_TEMPLATES.find((t) => t.id === 'human-factors')!;
    expect(hf.standard).toContain('OSHA 1910.119');
    expect(hf.sections).toEqual([
      'HMI & Controls',
      'Procedures & Training',
      'Fatigue & Workload',
      'Maintenance & Labeling',
      'Emergency Response',
    ]);
    expect(hf.questions.length).toBeGreaterThanOrEqual(12);

    const fs = CHECKLIST_TEMPLATES.find((t) => t.id === 'facility-siting')!;
    expect(fs.standard).toContain('API RP 752');
    expect(fs.sections).toEqual([
      'Occupied Buildings',
      'Blast, Thermal & Toxic Exposure',
      'Trailers & Temporary Structures',
      'Unit Spacing & Containment',
      'Emergency Egress & Muster',
    ]);
    expect(fs.questions.length).toBeGreaterThanOrEqual(12);

    const blank = CHECKLIST_TEMPLATES.find((t) => t.id === 'blank')!;
    expect(blank.questions).toHaveLength(0);
    expect(blank.sections).toEqual(['General']);
  });

  it('creates unique IDs each time a template is instantiated', () => {
    const a = createChecklistFromTemplate('human-factors');
    const b = createChecklistFromTemplate('human-factors');
    expect(a.id).not.toBe(b.id);
    expect(a.questions[0]!.id).not.toBe(b.questions[0]!.id);
    expect(a.templateId).toBe('human-factors');
  });

  it('seeds default checklists with Human Factors, Facility Siting, and Previous Incidents', () => {
    const data = createDefaultChecklists();
    expect(data.checklists.map((c) => c.id)).toEqual([
      'human-factors',
      'facility-siting',
      'previous-incidents',
    ]);
  });
});

describe('checklistsOf & parsing', () => {
  it('falls back to default checklists when setup:checklists is absent or malformed', () => {
    const empty = checklistsOf(toEntries([]));
    expect(empty.checklists).toHaveLength(3);

    const broken = checklistsOf(toEntries([makeSetupEntry('{not valid json')]));
    expect(broken.checklists).toHaveLength(3);
  });

  it('parses valid setup:checklists JSON and caches per Entry reference', () => {
    const custom: ChecklistsData = {
      checklists: [
        newCustomChecklist({
          id: 'c1',
          title: 'SIS Pre-Startup',
          standard: 'IEC 61511',
          sections: ['Logic Solver'],
          questions: [
            newChecklistQuestion({
              id: 'q1',
              section: 'Logic Solver',
              prompt: 'FAT complete?',
              type: 'pass-fail',
              answer: 'pass',
            }),
          ],
        }),
      ],
    };
    const entry = makeSetupEntry(JSON.stringify(custom));
    const entries = toEntries([entry]);
    const first = checklistsOf(entries);
    const second = checklistsOf(entries);
    expect(first).toBe(second); // WeakMap cache hit
    expect(first.checklists[0]!.title).toBe('SIS Pre-Startup');
    expect(first.checklists[0]!.questions[0]!.status).toBe('compliant');
  });

  it('parseChecklistsData returns defaults on blank string', () => {
    expect(parseChecklistsData('   ').checklists).toHaveLength(3);
  });
});

describe('inferStatusFromAnswer', () => {
  it('maps answers accurately for every question type', () => {
    expect(inferStatusFromAnswer('yes-no-na', 'yes')).toBe('compliant');
    expect(inferStatusFromAnswer('yes-no-na', 'no')).toBe('gap');
    expect(inferStatusFromAnswer('yes-no-na', 'na')).toBe('na');
    expect(inferStatusFromAnswer('yes-no-na', '')).toBe('unanswered');

    expect(inferStatusFromAnswer('pass-fail', 'pass')).toBe('compliant');
    expect(inferStatusFromAnswer('pass-fail', 'fail')).toBe('gap');
    expect(inferStatusFromAnswer('pass-fail', 'na')).toBe('na');

    expect(inferStatusFromAnswer('rating', '1')).toBe('gap');
    expect(inferStatusFromAnswer('rating', '2')).toBe('gap');
    expect(inferStatusFromAnswer('rating', '3')).toBe('compliant');
    expect(inferStatusFromAnswer('rating', '5')).toBe('compliant');
    expect(inferStatusFromAnswer('rating', '')).toBe('unanswered');

    expect(inferStatusFromAnswer('select', 'Verified')).toBe('compliant');
    expect(inferStatusFromAnswer('select', '')).toBe('unanswered');

    expect(inferStatusFromAnswer('text', 'Reviewed in field')).toBe('compliant');
    expect(inferStatusFromAnswer('text', '   ')).toBe('unanswered');
  });
});

describe('applyChecklistEdit reducer', () => {
  function sampleData(): ChecklistsData {
    return {
      checklists: [
        newCustomChecklist({
          id: 'c1',
          title: 'Human Factors',
          standard: 'OSHA 1910.119(e)',
          description: 'Initial',
          sections: ['Controls', 'Training'],
          questions: [
            newChecklistQuestion({
              id: 'q1',
              section: 'Controls',
              prompt: 'Valves labeled?',
              type: 'yes-no-na',
              promotedItemId: 'rec-99',
            }),
            newChecklistQuestion({
              id: 'q2',
              section: 'Training',
              prompt: 'Refresher current?',
              type: 'yes-no-na',
            }),
          ],
        }),
        newCustomChecklist({
          id: 'c2',
          title: 'Facility Siting',
          sections: ['Buildings'],
          questions: [],
        }),
      ],
    };
  }

  it('adds, duplicates, updates, reorders, and removes checklists without mutating input', () => {
    const start = sampleData();
    const added = applyChecklistEdit(start, {
      change: 'addChecklist',
      checklist: newCustomChecklist({ id: 'c3', title: 'Custom' }),
    });
    expect(start.checklists).toHaveLength(2);
    expect(added.checklists).toHaveLength(3);

    const duped = applyChecklistEdit(added, {
      change: 'duplicateChecklist',
      id: 'c1',
      copyId: 'c1-copy',
    });
    expect(duped.checklists).toHaveLength(4);
    expect(duped.checklists[1]!.id).toBe('c1-copy');
    expect(duped.checklists[1]!.title).toBe('Human Factors (Copy)');
    // Duplicating clears promotedItemId so it doesn't alias original recommendation
    expect(duped.checklists[1]!.questions[0]!.promotedItemId).toBeUndefined();
    expect(duped.checklists[1]!.questions[0]!.id).toBe('c1-copy:q1');

    const updated = applyChecklistEdit(duped, {
      change: 'updateChecklist',
      id: 'c1-copy',
      patch: { title: 'Unit 2 HF', standard: 'CCPS', description: 'Scoped to Unit 2' },
    });
    expect(updated.checklists[1]!.title).toBe('Unit 2 HF');
    expect(updated.checklists[1]!.standard).toBe('CCPS');
    expect(updated.checklists[1]!.description).toBe('Scoped to Unit 2');

    const reordered = applyChecklistEdit(updated, {
      change: 'reorderChecklist',
      id: 'c3',
      toIndex: 0,
    });
    expect(reordered.checklists[0]!.id).toBe('c3');

    const removed = applyChecklistEdit(reordered, {
      change: 'removeChecklist',
      id: 'c1-copy',
    });
    expect(removed.checklists.find((c) => c.id === 'c1-copy')).toBeUndefined();
  });

  it('adds, renames, reorders, and removes sections cleanly', () => {
    let state = sampleData();
    state = applyChecklistEdit(state, { change: 'addSection', checklistId: 'c1', name: 'Alarms' });
    expect(state.checklists[0]!.sections).toEqual(['Controls', 'Training', 'Alarms']);

    // Duplicate section name is ignored
    state = applyChecklistEdit(state, { change: 'addSection', checklistId: 'c1', name: 'Alarms' });
    expect(state.checklists[0]!.sections).toEqual(['Controls', 'Training', 'Alarms']);

    // Rename section updates both sections list and questions
    state = applyChecklistEdit(state, {
      change: 'renameSection',
      checklistId: 'c1',
      oldName: 'Controls',
      newName: 'HMI & Controls',
    });
    expect(state.checklists[0]!.sections).toEqual(['HMI & Controls', 'Training', 'Alarms']);
    expect(state.checklists[0]!.questions[0]!.section).toBe('HMI & Controls');

    // Reorder section
    state = applyChecklistEdit(state, {
      change: 'reorderSection',
      checklistId: 'c1',
      name: 'Alarms',
      toIndex: 0,
    });
    expect(state.checklists[0]!.sections).toEqual(['Alarms', 'HMI & Controls', 'Training']);

    // Remove section moves questions to fallback section by default
    const movedOut = applyChecklistEdit(state, {
      change: 'removeSection',
      checklistId: 'c1',
      name: 'HMI & Controls',
    });
    expect(movedOut.checklists[0]!.sections).toEqual(['Alarms', 'Training']);
    expect(movedOut.checklists[0]!.questions[0]!.section).toBe('Alarms');

    // Remove section with deleteQuestions: true drops its questions
    const deletedQs = applyChecklistEdit(state, {
      change: 'removeSection',
      checklistId: 'c1',
      name: 'HMI & Controls',
      deleteQuestions: true,
    });
    expect(deletedQs.checklists[0]!.questions.map((q) => q.id)).toEqual(['q2']);
  });

  it('adds, updates (type/choices/nullable fields), reorders, answers, marks promoted, and removes questions', () => {
    let state = sampleData();
    state = applyChecklistEdit(state, {
      change: 'addQuestion',
      checklistId: 'c1',
      atIndex: 1,
      question: newChecklistQuestion({
        id: 'q-new',
        section: 'New Section',
        prompt: 'Rate alarm clarity',
        type: 'rating',
      }),
    });
    expect(state.checklists[0]!.questions.map((q) => q.id)).toEqual(['q1', 'q-new', 'q2']);
    expect(state.checklists[0]!.sections).toContain('New Section');

    // Change type to 'select' automatically ensures default choices
    state = applyChecklistEdit(state, {
      change: 'updateQuestion',
      checklistId: 'c1',
      questionId: 'q-new',
      patch: { type: 'select' },
    });
    expect(state.checklists[0]!.questions[1]!.choices).toEqual(['Option 1', 'Option 2']);

    // Custom choices + linkedNodeId + clearing via null
    state = applyChecklistEdit(state, {
      change: 'updateQuestion',
      checklistId: 'c1',
      questionId: 'q-new',
      patch: { choices: ['Good', 'Fair', 'Poor'], linkedNodeId: 'node-1', recommendationText: 'Fix HMI' },
    });
    expect(state.checklists[0]!.questions[1]!.choices).toEqual(['Good', 'Fair', 'Poor']);
    expect(state.checklists[0]!.questions[1]!.linkedNodeId).toBe('node-1');

    state = applyChecklistEdit(state, {
      change: 'updateQuestion',
      checklistId: 'c1',
      questionId: 'q-new',
      patch: { linkedNodeId: null, recommendationText: null },
    });
    expect(state.checklists[0]!.questions[1]!.linkedNodeId).toBeUndefined();
    expect(state.checklists[0]!.questions[1]!.recommendationText).toBeUndefined();

    // Answer question with auto-status and explicit status override
    state = applyChecklistEdit(state, {
      change: 'answerQuestion',
      checklistId: 'c1',
      questionId: 'q2',
      answer: 'no',
      evidence: 'Training log 2024',
      notes: '2 operators overdue',
      priority: 'high',
    });
    const q2 = state.checklists[0]!.questions.find((q) => q.id === 'q2')!;
    expect(q2.status).toBe('gap');
    expect(q2.evidence).toBe('Training log 2024');
    expect(q2.priority).toBe('high');

    // Mark promoted
    state = applyChecklistEdit(state, {
      change: 'markPromoted',
      checklistId: 'c1',
      questionId: 'q2',
      promotedItemId: 'rec-42',
      recommendationText: 'Complete refresher training before startup',
      linkedNodeId: 'node-3',
    });
    const q2p = state.checklists[0]!.questions.find((q) => q.id === 'q2')!;
    expect(q2p.promotedItemId).toBe('rec-42');
    expect(q2p.recommendationText).toBe('Complete refresher training before startup');
    expect(q2p.linkedNodeId).toBe('node-3');

    // Reorder question and move across section
    state = applyChecklistEdit(state, {
      change: 'reorderQuestion',
      checklistId: 'c1',
      questionId: 'q2',
      toIndex: 0,
      section: 'Controls',
    });
    expect(state.checklists[0]!.questions[0]!.id).toBe('q2');
    expect(state.checklists[0]!.questions[0]!.section).toBe('Controls');

    // Remove question
    state = applyChecklistEdit(state, {
      change: 'removeQuestion',
      checklistId: 'c1',
      questionId: 'q-new',
    });
    expect(state.checklists[0]!.questions.map((q) => q.id)).toEqual(['q2', 'q1']);
  });

  it('ignores unknown checklist or question IDs without throwing', () => {
    const start = sampleData();
    expect(applyChecklistEdit(start, { change: 'removeChecklist', id: 'nope' }).checklists).toHaveLength(2);
    expect(
      applyChecklistEdit(start, {
        change: 'answerQuestion',
        checklistId: 'nope',
        questionId: 'q1',
        answer: 'yes',
      }),
    ).toBe(start);
  });
});

describe('.hazcheck export & strict import validation', () => {
  it('roundtrips a checklist cleanly while stripping study-specific answers and links', () => {
    const source = newCustomChecklist({
      id: 'orig-id',
      title: 'Custom Siting Review',
      standard: 'API RP 752',
      description: 'Plant-specific siting template',
      sections: ['Buildings', 'Spacing'],
      questions: [
        newChecklistQuestion({
          id: 'orig-q1',
          section: 'Buildings',
          prompt: 'Blast rating verified?',
          type: 'yes-no-na',
          answer: 'no',
          status: 'gap',
          evidence: 'Study rev 2',
          notes: 'Needs follow-up',
          priority: 'high',
          promotedItemId: 'rec-1',
          linkedNodeId: 'node-1',
        }),
        newChecklistQuestion({
          id: 'orig-q2',
          section: 'Spacing',
          prompt: 'Occupancy class',
          type: 'select',
          choices: ['Low', 'Medium', 'High'],
          answer: 'High',
        }),
      ],
    });

    const json = exportChecklistTemplate(source, '2026-01-01T00:00:00.000Z');
    const raw = JSON.parse(json);
    expect(raw.format).toBe(HAZCHECK_FORMAT);
    expect(raw.version).toBe(HAZCHECK_VERSION);
    expect(raw.checklist.questions[0].answer).toBeUndefined();
    expect(raw.checklist.questions[0].promotedItemId).toBeUndefined();

    const parsed = parseChecklistTemplate(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.checklist.id).not.toBe('orig-id');
    expect(parsed.checklist.title).toBe('Custom Siting Review');
    expect(parsed.checklist.standard).toBe('API RP 752');
    expect(parsed.checklist.sections).toEqual(['Buildings', 'Spacing']);
    expect(parsed.checklist.questions).toHaveLength(2);
    expect(parsed.checklist.questions[0]!.answer).toBe('');
    expect(parsed.checklist.questions[0]!.status).toBe('unanswered');
    expect(parsed.checklist.questions[0]!.priority).toBe('high');
    expect(parsed.checklist.questions[1]!.choices).toEqual(['Low', 'Medium', 'High']);
  });

  it('carries answers only when asked, and brings them back', () => {
    const source = newCustomChecklist({ title: 'Siting', questions: [
      newChecklistQuestion({ prompt: 'Is the muster point upwind?', answer: 'no', evidence: 'Plot plan', notes: 'Move it', lastTime: { answer: 'Yes, no issues.', comment: 'Walked in May' } }),
      newChecklistQuestion({ prompt: 'Any trailers?' }),
    ] });
    const bare = exportChecklistTemplate(source);
    expect(bare).not.toContain('Move it');
    expect(bare).not.toContain('Yes, no issues.');

    const back = parseChecklistTemplate(exportChecklistTemplate(source, undefined, true));
    if (!back.ok) throw new Error(back.error);
    const [first, second] = back.checklist.questions;
    expect(first).toMatchObject({ answer: 'no', status: 'gap', evidence: 'Plot plan', notes: 'Move it', lastTime: { answer: 'Yes, no issues.', comment: 'Walked in May' } });
    expect(second).toMatchObject({ answer: '', status: 'unanswered' });
    expect(second).not.toHaveProperty('lastTime');
  });

  it('rejects an answer that is not text', () => {
    const file = (q: object) => JSON.stringify({ format: 'hazwright-checklist', version: 1, checklist: { title: 'A', questions: [{ prompt: 'B', type: 'text', ...q }] } });
    expect(parseChecklistTemplate(file({ answer: 4 }))).toMatchObject({ ok: false });
    expect(parseChecklistTemplate(file({ status: 'maybe' }))).toMatchObject({ ok: false });
  });

  it('rejects invalid .hazcheck payloads with descriptive errors', () => {
    expect(parseChecklistTemplate('').ok).toBe(false);
    expect(parseChecklistTemplate('{bad').ok).toBe(false);
    expect(parseChecklistTemplate('[]').ok).toBe(false);
    expect(parseChecklistTemplate(JSON.stringify({ format: 'wrong', version: 1, checklist: {} })).ok).toBe(false);
    expect(
      parseChecklistTemplate(JSON.stringify({ format: HAZCHECK_FORMAT, version: 99, checklist: {} })).ok,
    ).toBe(false);
    expect(
      parseChecklistTemplate(
        JSON.stringify({
          format: HAZCHECK_FORMAT,
          version: HAZCHECK_VERSION,
          checklist: { title: '   ', questions: [] },
        }),
      ).ok,
    ).toBe(false);
    // Invalid question type
    const badType = parseChecklistTemplate(
      JSON.stringify({
        format: HAZCHECK_FORMAT,
        version: HAZCHECK_VERSION,
        checklist: {
          title: 'Test',
          questions: [{ section: 'A', prompt: 'Q?', type: 'checkbox' }],
        },
      }),
    );
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.error).toContain('an answer type Hazwright does not know');

    // Select without choices
    const noChoices = parseChecklistTemplate(
      JSON.stringify({
        format: HAZCHECK_FORMAT,
        version: HAZCHECK_VERSION,
        checklist: {
          title: 'Test',
          questions: [{ section: 'A', prompt: 'Pick one', type: 'select', choices: [] }],
        },
      }),
    );
    expect(noChoices.ok).toBe(false);
    if (!noChoices.ok) expect(noChoices.error).toContain('choices');
  });
});

describe('migrateFromGovernance', () => {
  it('migrates legacy governance checklists preserving IDs, answers, notes, and recommendations', () => {
    const legacy: GovernanceChecklist[] = [
      {
        ...LEGACY_CHECKLISTS[0]!,
        questions: [
          { id: 'hf-1', prompt: 'Q1', status: 'yes', notes: 'Verified' },
          { id: 'hf-2', prompt: 'Q2', status: 'no', notes: 'Alarm flood', recommendationText: 'Rationalize alarms' },
          { id: 'hf-3', prompt: 'Q3', status: 'na', notes: 'Not applicable' },
          { id: 'hf-4', prompt: 'Q4', status: 'unanswered', notes: '' },
        ],
      },
    ];

    const migrated = migrateFromGovernance(legacy);
    expect(migrated.checklists).toHaveLength(1);
    const c = migrated.checklists[0]!;
    expect(c.id).toBe('human-factors');
    expect(c.standard).toBe('OSHA 1910.119(e)(3)(vi)');
    expect(c.description).toContain('Operator interface');
    expect(c.questions.map((q) => [q.id, q.answer, q.status, q.priority])).toEqual([
      ['hf-1', 'yes', 'compliant', ''],
      ['hf-2', 'no', 'gap', 'medium'],
      ['hf-3', 'na', 'na', ''],
      ['hf-4', '', 'unanswered', ''],
    ]);
    expect(c.questions[1]!.recommendationText).toBe('Rationalize alarms');
  });
});

describe('checklistStats & allChecklistsSummary', () => {
  it('computes accurate per-checklist, per-section, and aggregate progress & gap metrics', () => {
    const c1 = newCustomChecklist({
      id: 'c1',
      title: 'One',
      sections: ['A', 'B'],
      questions: [
        newChecklistQuestion({ id: '1', section: 'A', prompt: 'P1', answer: 'yes', evidence: 'Doc 1' }),
        newChecklistQuestion({
          id: '2',
          section: 'A',
          prompt: 'P2',
          answer: 'no',
          priority: 'high',
          promotedItemId: 'rec-1',
        }),
        newChecklistQuestion({ id: '3', section: 'B', prompt: 'P3', answer: 'na' }),
        newChecklistQuestion({ id: '4', section: 'B', prompt: 'P4', answer: '' }),
      ],
    });
    const c2 = newCustomChecklist({
      id: 'c2',
      title: 'Empty',
      sections: ['General'],
      questions: [],
    });

    const s1 = checklistStats(c1);
    expect(s1.total).toBe(4);
    expect(s1.answered).toBe(3);
    expect(s1.unanswered).toBe(1);
    expect(s1.compliant).toBe(1);
    expect(s1.gaps).toBe(1);
    expect(s1.na).toBe(1);
    expect(s1.promoted).toBe(1);
    expect(s1.highPriorityGaps).toBe(1);
    expect(s1.withEvidence).toBe(1);
    expect(s1.percentComplete).toBe(75);
    expect(s1.bySection['A']).toMatchObject({ total: 2, answered: 2, compliant: 1, gaps: 1 });
    expect(s1.bySection['B']).toMatchObject({ total: 2, answered: 1, na: 1, unanswered: 1 });

    const s2 = checklistStats(c2);
    expect(s2.percentComplete).toBe(0);

    const agg = allChecklistsSummary({ checklists: [c1, c2] });
    expect(agg.checklistCount).toBe(2);
    expect(agg.total).toBe(4);
    expect(agg.gaps).toBe(1);
    expect(agg.percentComplete).toBe(75);
    expect(agg.byChecklist['c1']!.gaps).toBe(1);
    expect(agg.byChecklist['c2']!.total).toBe(0);
  });

  it('builds safe .hazcheck download filenames', () => {
    expect(checklistFilename('Human Factors (OSHA 1910.119)')).toBe('human-factors-osha-1910-119.hazcheck');
    expect(checklistFilename('   ')).toBe('checklist.hazcheck');
  });
});

describe('last time', () => {
  // What the importer writes: no answer, status or notes at all.
  const imported = JSON.stringify({ checklists: [{ id: 'c', title: 'Siting', sections: ['Roads'], questions: [
    { id: 'q1', section: 'Roads', prompt: 'Two ways out?', type: 'yes-no-na', lastTime: { answer: 'Yes, no issues.', comment: 'Gate 2' } },
    { id: 'q2', section: 'Roads', prompt: 'Signs up?', type: 'yes-no-na' },
  ] }] });

  it('starts imported questions unanswered with the old answer beside them', () => {
    const data = parseChecklistsData(imported);
    const [q1, q2] = data.checklists[0]!.questions;
    expect(q1).toMatchObject({ answer: '', status: 'unanswered' });
    expect(lastTimeText(q1!)).toBe('Yes, no issues. · Gate 2');
    expect(lastTimeText(q2!)).toBeNull();
    expect(checklistStats(data.checklists[0]!)).toMatchObject({ total: 2, answered: 0 });
  });

  it('keeps the old answer when the new one is given', () => {
    const next = applyChecklistEdit(parseChecklistsData(imported), { change: 'answerQuestion', checklistId: 'c', questionId: 'q1', answer: 'no' });
    expect(next.checklists[0]!.questions[0]).toMatchObject({ answer: 'no', status: 'gap', lastTime: { answer: 'Yes, no issues.', comment: 'Gate 2' } });
  });
});
