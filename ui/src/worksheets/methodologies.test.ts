import { describe, expect, it } from 'vitest';
import { EMPTY_METHODOLOGIES, METHODOLOGIES_ID, STANDARD_METHODOLOGIES, addSchemaColumn, applyMethodologyEdit, assessmentStats, assessmentToCsv, cellDisplayText, cloneSchema, computeRpn, createCustomSchema, exportMethodTemplate, filterAssessmentGroups, methodologiesOf, newAssessmentFromSchema, newAssessmentFromStandard, newGroup, newRow, parseMethodTemplate, removeSchemaColumn, reorderSchemaColumn, resolveRiskStage, rpnBand, sheetMinWidth, standardMethodology, studyModeOf, updateSchemaColumn, updateSchemaLabels, type MethodologiesData } from './methodologies';
import { STUDY_MODES, enabledModules, isModuleEnabled, type StudyMode } from '../study/study-mode';
import type { Entries, Entry } from '../study/model';
import { likelihoodKey, severityKey, type Matrix } from '../study/risk';

const SAMPLE_MATRIX: Matrix = {
  severities: [
    { id: 's1', code: '1', name: 'Minor', description: '', byCategory: { people: 'First aid' }, perYear: null },
    { id: 's2', code: '2', name: 'Major', description: '', byCategory: { people: 'Hospitalization' }, perYear: null },
    { id: 's3', code: '3', name: 'Catastrophic', description: '', byCategory: { people: 'Fatality' }, perYear: null },
  ],
  likelihoods: [
    { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
    { id: 'l2', code: 'B', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 },
    { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
  ],
  risks: [
    { id: 'r1', name: 'Low', color: '#22c55e', action: 'Acceptable' },
    { id: 'r2', name: 'Medium', color: '#eab308', action: 'ALARP' },
    { id: 'r3', name: 'High', color: '#ef4444', action: 'Mitigate immediately' },
  ],
  categories: [{ id: 'people', name: 'People' }],
  stages: [
    { id: 'before', name: 'Initial' },
    { id: 'after', name: 'Residual' },
  ],
  cells: [
    ['r1', 'r1', 'r2'],
    ['r1', 'r2', 'r3'],
    ['r2', 'r3', 'r3'],
  ],
  severityOnRows: false,
  locked: false,
};

function makeEntries(data?: MethodologiesData): Entries {
  const entries: Entries = new Map();
  if (data) {
    const entry: Entry = {
      id: METHODOLOGIES_ID,
      kind: 'setup',
      parent: null,
      item: null,
      position: 0,
      text: 'methodologies',
      detail: JSON.stringify(data),
      values: {},
    };
    entries.set(METHODOLOGIES_ID, entry);
  }
  return entries;
}

describe('StudyMode & enabledModules', () => {
  it('defines all 9 study modes with valid default views', () => {
    const expected: StudyMode[] = [
      'hazop-lopa',
      'hazop-only',
      'lopa-only',
      'pid-pha',
      'checklists-only',
      'bowtie-only',
      'risk-assessment',
      'whatif-checklist',
      'dha',
    ];
    expect(STUDY_MODES.map((m) => m.id)).toEqual(expected);
    for (const mode of expected) {
      const mod = enabledModules(mode);
      expect(mod.views).toContain(mod.defaultView);
    }
  });

  it('hazop-only hides LOPA while keeping HAZOP', () => {
    const mod = enabledModules('hazop-only');
    expect(mod.defaultView).toBe('hazop');
    expect(mod.hazop).toBe(true);
    expect(mod.lopa).toBe(false);
    expect(mod.views).not.toContain('lopa');
    expect(isModuleEnabled('hazop-only', 'hazop')).toBe(true);
    expect(isModuleEnabled('hazop-only', 'lopa')).toBe(false);
  });

  it('lopa-only opens straight to LOPA and hides HAZOP', () => {
    const mod = enabledModules('lopa-only');
    expect(mod.defaultView).toBe('lopa');
    expect(mod.lopa).toBe(true);
    expect(mod.hazop).toBe(false);
    expect(mod.views).toContain('lopa');
    expect(mod.views).not.toContain('hazop');
  });

  it('risk-assessment opens to methodologies and hides HAZOP & LOPA', () => {
    const mod = enabledModules('risk-assessment');
    expect(mod.defaultView).toBe('methodologies');
    expect(mod.methodologies).toBe(true);
    expect(mod.hazop).toBe(false);
    expect(mod.lopa).toBe(false);
  });

  it('whatif-checklist opens to methodologies with checklists enabled and hides HAZOP & LOPA', () => {
    const mod = enabledModules('whatif-checklist');
    expect(mod.defaultView).toBe('methodologies');
    expect(mod.methodologies).toBe(true);
    expect(mod.checklists).toBe(true);
    expect(mod.hazop).toBe(false);
    expect(mod.lopa).toBe(false);
    expect(mod.views).toContain('methodologies');
    expect(mod.views).not.toContain('hazop');
    expect(mod.views).not.toContain('lopa');
  });

  it('dha opens to methodologies with checklists and P&ID enabled and hides HAZOP & LOPA', () => {
    const mod = enabledModules('dha');
    expect(mod.defaultView).toBe('methodologies');
    expect(mod.methodologies).toBe(true);
    expect(mod.checklists).toBe(true);
    expect(mod.pid).toBe(true);
    expect(mod.hazop).toBe(false);
    expect(mod.lopa).toBe(false);
    expect(mod.views).toContain('methodologies');
    expect(mod.views).toContain('pid');
  });

  it('reads studyMode from entries with safe fallback', () => {
    expect(studyModeOf(makeEntries())).toBe('hazop-lopa');
    expect(studyModeOf(makeEntries({ studyMode: 'lopa-only', assessments: [] }))).toBe('lopa-only');
    expect(studyModeOf(makeEntries({ studyMode: 'whatif-checklist', assessments: [] }))).toBe('whatif-checklist');
    expect(studyModeOf(makeEntries({ studyMode: 'dha', assessments: [] }))).toBe('dha');

    const corrupt: Entries = new Map([
      [
        METHODOLOGIES_ID,
        {
          id: METHODOLOGIES_ID,
          kind: 'setup',
          parent: null,
          item: null,
          position: 0,
          text: 'methodologies',
          detail: '{not-valid-json',
          values: {},
        },
      ],
    ]);
    expect(methodologiesOf(corrupt)).toEqual(EMPTY_METHODOLOGIES);
  });
});

describe('STANDARD_METHODOLOGIES', () => {
  it('provides TRA/JSA, What-If, What-If/Checklist, DHA, FMEA, and SWIFT schemas', () => {
    expect(STANDARD_METHODOLOGIES.map((m) => m.code)).toEqual([
      'tra',
      'what-if',
      'whatif-checklist',
      'dha',
      'fmea',
      'swift',
    ]);

    const tra = standardMethodology('tra');
    expect(tra.groupLabel).toBe('Task');
    expect(tra.columns.map((c) => c.id)).toEqual([
      'step',
      'hazard',
      'consequence',
      'initial-risk',
      'controls',
      'residual-risk',
      'action',
      'owner',
    ]);

    const whatIf = standardMethodology('what-if');
    expect(whatIf.groupLabel).toBe('Area');
    expect(whatIf.columns.some((c) => c.id === 'question')).toBe(true);

    const whatIfChecklist = standardMethodology('whatif-checklist');
    expect(whatIfChecklist.name).toBe('What-If / Checklist');
    expect(whatIfChecklist.groupLabel).toBe('Process Area');
    const wcCatCol = whatIfChecklist.columns.find((c) => c.id === 'category');
    expect(wcCatCol?.type).toBe('list');
    expect(wcCatCol?.choices).toHaveLength(6);
    expect(whatIfChecklist.starterRows?.length).toBeGreaterThanOrEqual(6);

    const dha = standardMethodology('dha');
    expect(dha.name).toBe('Dust Hazard Analysis (DHA — NFPA 652/660)');
    expect(dha.groupLabel).toBe('Building / Process Area');
    expect(dha.columns.map((c) => c.id)).toEqual([
      'process-unit',
      'dust-properties',
      'pentagon-category',
      'scenario',
      'safeguards',
      'housekeeping-ignition',
      'risk',
      'recommendations',
    ]);
    const dhaCatCol = dha.columns.find((c) => c.id === 'pentagon-category');
    expect(dhaCatCol?.type).toBe('list');
    expect(dhaCatCol?.choices).toHaveLength(7);
    expect(dha.starterRows?.length).toBeGreaterThanOrEqual(5);

    const fmea = standardMethodology('fmea');
    expect(fmea.useRpn).toBe(true);
    expect(fmea.columns.some((c) => c.type === 'rpn')).toBe(true);
    expect(fmea.columns.filter((c) => c.rpnFactor)).toHaveLength(3);

    const swift = standardMethodology('swift');
    expect(swift.groupLabel).toBe('System');
    const promptCol = swift.columns.find((c) => c.id === 'prompt');
    expect(promptCol?.type).toBe('list');
    expect(promptCol?.choices?.length).toBeGreaterThanOrEqual(5);
  });

  it('populates starter rows when creating What-If / Checklist and DHA assessments', () => {
    const wcAssessment = newAssessmentFromStandard('whatif-checklist');
    expect(wcAssessment.groups).toHaveLength(1);
    expect(wcAssessment.groups[0]!.rows.length).toBeGreaterThanOrEqual(6);
    expect(wcAssessment.groups[0]!.rows[0]!.cells.category).toBe('wc-process');
    expect(wcAssessment.groups[0]!.rows[0]!.cells.question).toContain('What if');

    const dhaAssessment = newAssessmentFromStandard('dha', 'Mill Building DHA');
    expect(dhaAssessment.title).toBe('Mill Building DHA');
    expect(dhaAssessment.groups).toHaveLength(1);
    expect(dhaAssessment.groups[0]!.rows.length).toBeGreaterThanOrEqual(5);
    expect(dhaAssessment.groups[0]!.rows[0]!.cells['process-unit']).toContain('Baghouse');
    expect(dhaAssessment.groups[0]!.rows[0]!.cells['pentagon-category']).toBe('dha-baghouse');

    // Round-trip DHA template preserves code and starter rows
    const exported = exportMethodTemplate(standardMethodology('dha'));
    const parsed = parseMethodTemplate(exported);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.schema.code).toBe('dha');
      expect(parsed.schema.starterRows?.length).toBe(standardMethodology('dha').starterRows?.length);
    }
  });

  it('returns deep clones from standardMethodology', () => {
    const a = standardMethodology('swift');
    a.columns[0]!.name = 'Mutated';
    a.columns[0]!.choices![0]!.name = 'Changed';
    const b = standardMethodology('swift');
    expect(b.columns[0]!.name).toBe('Guideword / Prompt');
    expect(b.columns[0]!.choices![0]!.name).not.toBe('Changed');

    const d1 = standardMethodology('dha');
    d1.starterRows![0]!['process-unit'] = 'Mutated';
    const d2 = standardMethodology('dha');
    expect(d2.starterRows![0]!['process-unit']).not.toBe('Mutated');
  });
});

describe('FMEA RPN & Risk Matrix helpers', () => {
  it('computes RPN = S * O * D and classifies bands', () => {
    const fmea = standardMethodology('fmea');
    const row = newRow({ severity: '8', occurrence: '5', detection: '4' });
    expect(computeRpn(fmea, row)).toBe(160);
    expect(rpnBand(160)).toBe('high');
    expect(rpnBand(250)).toBe('critical');
    expect(rpnBand(60)).toBe('medium');
    expect(rpnBand(24)).toBe('low');
    expect(rpnBand(null)).toBe('none');

    expect(computeRpn(fmea, newRow({ severity: '8', occurrence: '5' }))).toBeNull();
    expect(computeRpn(fmea, newRow({ severity: '0', occurrence: '5', detection: '4' }))).toBeNull();
    expect(computeRpn(fmea, newRow({ severity: 'abc', occurrence: '5', detection: '4' }))).toBeNull();
  });

  it('resolves risk stages and formats cell display text with Matrix', () => {
    const tra = standardMethodology('tra');
    const initialRiskCol = tra.columns.find((c) => c.id === 'initial-risk')!;
    expect(resolveRiskStage(SAMPLE_MATRIX, initialRiskCol)).toEqual({ id: 'before', name: 'Initial Risk' });

    const row = newRow(
      { step: 'Isolate pump', hazard: 'High pressure' },
      {
        [likelihoodKey('before')]: 'l3',
        [severityKey('before', 'people')]: 's3',
      },
    );
    expect(cellDisplayText(tra, initialRiskCol, row, SAMPLE_MATRIX)).toBe('3C High');
  });
});

describe('Custom Methodology Builder & .hazmethod import/export', () => {
  it('creates, clones, edits, reorders, and removes columns', () => {
    let schema = createCustomSchema('Hot Work JSA');
    expect(schema.code).toBe('custom');
    const initialCount = schema.columns.length;

    schema = addSchemaColumn(schema, { name: 'Permit #', type: 'text', width: 'narrow' });
    expect(schema.columns).toHaveLength(initialCount + 1);
    const addedId = schema.columns.at(-1)!.id;

    schema = updateSchemaColumn(schema, addedId, { name: 'Hot Work Permit', required: true });
    expect(schema.columns.at(-1)!.name).toBe('Hot Work Permit');
    expect(schema.columns.at(-1)!.required).toBe(true);

    schema = reorderSchemaColumn(schema, schema.columns.length - 1, -1);
    expect(schema.columns[schema.columns.length - 2]!.id).toBe(addedId);

    schema = removeSchemaColumn(schema, addedId);
    expect(schema.columns).toHaveLength(initialCount);

    schema = updateSchemaLabels(schema, { groupLabel: 'Permit Area', itemLabel: 'Check' });
    expect(schema.groupLabel).toBe('Permit Area');
    expect(schema.itemLabel).toBe('Check');

    const cloned = cloneSchema(standardMethodology('fmea'), 'Electrical FMEA');
    expect(cloned.code).toBe('custom');
    expect(cloned.name).toBe('Electrical FMEA');
    expect(cloned.columns[0]!.id).not.toBe(standardMethodology('fmea').columns[0]!.id);
  });

  it('round-trips .hazmethod templates and rejects malformed inputs', () => {
    const swift = standardMethodology('swift');
    const exported = exportMethodTemplate(swift);
    const parsed = parseMethodTemplate(exported);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.schema.name).toBe(swift.name);
      expect(parsed.schema.columns).toHaveLength(swift.columns.length);
      expect(parsed.schema.columns[0]!.choices).toHaveLength(swift.columns[0]!.choices!.length);
    }

    expect(parseMethodTemplate('not json').ok).toBe(false);
    expect(parseMethodTemplate(JSON.stringify({ name: '', columns: [] })).ok).toBe(false);
    expect(
      parseMethodTemplate(JSON.stringify({ name: 'Bad', columns: [{ name: 'X', type: 'invalid-type' }] })).ok,
    ).toBe(false);
  });
});

describe('applyMethodologyEdit reducer', () => {
  it('handles assessment, group, row, cell, and risk edits immutably', () => {
    let data: MethodologiesData = { studyMode: 'hazop-lopa', assessments: [] };

    data = applyMethodologyEdit(data, { change: 'setStudyMode', mode: 'risk-assessment' });
    expect(data.studyMode).toBe('risk-assessment');

    const assessment = newAssessmentFromStandard('tra', 'Pump Maintenance TRA');
    data = applyMethodologyEdit(data, { change: 'addAssessment', assessment });
    expect(data.assessments).toHaveLength(1);

    data = applyMethodologyEdit(data, {
      change: 'renameAssessment',
      id: assessment.id,
      title: 'Pump Seal Replacement TRA',
    });
    expect(data.assessments[0]!.title).toBe('Pump Seal Replacement TRA');

    const group2 = newGroup('Task 2: Reassembly');
    data = applyMethodologyEdit(data, { change: 'addGroup', assessmentId: assessment.id, group: group2 });
    expect(data.assessments[0]!.groups).toHaveLength(2);

    data = applyMethodologyEdit(data, {
      change: 'reorderGroup',
      assessmentId: assessment.id,
      groupId: group2.id,
      toIndex: 0,
    });
    expect(data.assessments[0]!.groups[0]!.id).toBe(group2.id);

    const row1 = data.assessments[0]!.groups[0]!.rows[0]!;
    data = applyMethodologyEdit(data, {
      change: 'setCell',
      assessmentId: assessment.id,
      groupId: group2.id,
      rowId: row1.id,
      columnId: 'step',
      value: 'Torque flange bolts',
    });
    expect(data.assessments[0]!.groups[0]!.rows[0]!.cells.step).toBe('Torque flange bolts');

    data = applyMethodologyEdit(data, {
      change: 'setRiskValues',
      assessmentId: assessment.id,
      groupId: group2.id,
      rowId: row1.id,
      values: {
        [likelihoodKey('before')]: 'l2',
        [severityKey('before', 'people')]: 's2',
      },
    });
    expect(data.assessments[0]!.groups[0]!.rows[0]!.riskValues[likelihoodKey('before')]).toBe('l2');

    // Clearing a risk key with empty string removes it
    data = applyMethodologyEdit(data, {
      change: 'setRiskValues',
      assessmentId: assessment.id,
      groupId: group2.id,
      rowId: row1.id,
      values: { [likelihoodKey('before')]: '' },
    });
    expect(data.assessments[0]!.groups[0]!.rows[0]!.riskValues[likelihoodKey('before')]).toBeUndefined();

    const row2 = newRow({ step: 'Leak test' });
    data = applyMethodologyEdit(data, {
      change: 'addRow',
      assessmentId: assessment.id,
      groupId: group2.id,
      row: row2,
      atIndex: 0,
    });
    expect(data.assessments[0]!.groups[0]!.rows[0]!.id).toBe(row2.id);

    data = applyMethodologyEdit(data, {
      change: 'reorderRow',
      assessmentId: assessment.id,
      groupId: group2.id,
      rowId: row2.id,
      toIndex: 1,
    });
    expect(data.assessments[0]!.groups[0]!.rows[1]!.id).toBe(row2.id);

    data = applyMethodologyEdit(data, {
      change: 'removeRow',
      assessmentId: assessment.id,
      groupId: group2.id,
      rowId: row2.id,
    });
    expect(data.assessments[0]!.groups[0]!.rows).toHaveLength(1);

    data = applyMethodologyEdit(data, { change: 'removeAssessment', id: assessment.id });
    expect(data.assessments).toHaveLength(0);
  });
});

describe('Filtering, stats, and CSV export', () => {
  it('filters rows, computes stats, and exports escaped CSV', () => {
    const fmea = newAssessmentFromSchema(standardMethodology('fmea'), 'Cooling Water FMEA');
    const gId = fmea.groups[0]!.id;
    let data: MethodologiesData = { assessments: [fmea] };
    data = applyMethodologyEdit(data, {
      change: 'updateRow',
      assessmentId: fmea.id,
      groupId: gId,
      rowId: fmea.groups[0]!.rows[0]!.id,
      cells: {
        component: 'Pump P-101, "Main"',
        'failure-mode': 'Seal leak',
        effect: 'Loss of cooling\nOverheating',
        severity: '9',
        occurrence: '4',
        detection: '5',
      },
    });
    const updated = data.assessments[0]!;

    const stats = assessmentStats(updated, SAMPLE_MATRIX);
    expect(stats.groupCount).toBe(1);
    expect(stats.rowCount).toBe(1);
    expect(stats.maxRpn).toBe(180);

    expect(filterAssessmentGroups(updated, '180', SAMPLE_MATRIX)).toHaveLength(1);
    expect(filterAssessmentGroups(updated, 'seal leak', SAMPLE_MATRIX)).toHaveLength(1);
    expect(filterAssessmentGroups(updated, 'nonexistent-xyz', SAMPLE_MATRIX)).toHaveLength(0);

    const csv = assessmentToCsv(updated, SAMPLE_MATRIX);
    expect(csv).toContain('Subsystem,Component / Function,Failure Mode');
    expect(csv).toContain('"Pump P-101, ""Main"""');
    expect(csv).toContain('"Loss of cooling\nOverheating"');
    expect(csv).toContain(',180,');
  });

  it('keeps typed cells and headings from running as spreadsheet formulas in the CSV', () => {
    const a = newAssessmentFromStandard('fmea', 'Pump FMEA');
    const [first, second, third, fourth] = a.schema.columns.filter((c) => c.type === 'text');
    a.schema.columns[0] = { ...a.schema.columns[0]!, name: '=1+1' };
    a.groups[0]!.name = '@SUM(A1)';
    a.groups[0]!.rows = [
      {
        id: 'row-1',
        riskValues: {},
        cells: {
          [first!.id]: '=HYPERLINK("http://x","y")',
          [second!.id]: '+cmd',
          [third!.id]: '-2+3',
          [fourth!.id]: 'P-101 = main pump',
        },
      },
    ];
    const csv = assessmentToCsv(a, SAMPLE_MATRIX);
    expect(csv).toContain(",'=1+1,");
    expect(csv).toContain("\r\n'@SUM(A1),");
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csv).toContain(",'+cmd");
    expect(csv).toContain(",'-2+3");
    expect(csv).toContain(',P-101 = main pump');
  });

  it('preserves spaces during renameAssessment while rejecting all-whitespace titles (B1)', () => {
    const a = newAssessmentFromStandard('what-if', 'Initial Title');
    let data: MethodologiesData = { studyMode: 'risk-assessment', assessments: [a] };
    data = applyMethodologyEdit(data, { change: 'renameAssessment', id: a.id, title: 'Boiler start up ' });
    expect(data.assessments[0]!.title).toBe('Boiler start up ');
    data = applyMethodologyEdit(data, { change: 'renameAssessment', id: a.id, title: '   ' });
    expect(data.assessments[0]!.title).toBe('Boiler start up ');
  });
});

describe('the sheet fits', () => {
  it('every standard method fits beside the list in a 1366 px window', () => {
    // 1366 less the 248 px list, the 2 x 16 px edges, the 2 px frame and a 15 px scroll bar.
    for (const m of STANDARD_METHODOLOGIES) expect(sheetMinWidth(m), m.name).toBeLessThanOrEqual(1069);
  });
});
