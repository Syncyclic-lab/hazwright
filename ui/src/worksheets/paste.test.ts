import { describe, expect, it } from 'vitest';
import { newColumn, type Column } from '../study/columns';
import { layout, valueKey, type HazopSetup } from '../study/hazop';
import type { Entry } from '../study/model';
import { likelihoodKey, severityKey, type Matrix } from '../study/risk';
import {
  MAX_PASTE_CELLS,
  MAX_PASTE_ROWS,
  buildCauseActions,
  detectDelimiter,
  isGridPasteWhileTyping,
  isMultiCellPaste,
  parseClipboardGrid,
  parseGrid,
  planCausePaste,
  planNodePaste,
  splitListCell,
} from './paste';

const builtin = (id: string, name: string): Column => ({ ...newColumn(name, 'text'), id, builtin: true });
const ownerCol: Column = { ...newColumn('Owner', 'text'), id: 'owner' };
const statusCol: Column = {
  ...newColumn('Review status', 'list'),
  id: 'status',
  choices: [
    { id: 'open', name: 'Open' },
    { id: 'done', name: 'Reviewed' },
  ],
};
const setup: HazopSetup = {
  columns: [
    builtin('cause', 'Possible causes'),
    builtin('consequence', 'Consequences'),
    builtin('safeguards', 'Safeguards'),
    builtin('recommendations', 'Recommendations'),
    ownerCol,
    statusCol,
  ],
  nodeFields: [],
  nodeTypes: [],
  guidewords: [],
  parameters: [],
};
const matrix: Matrix = {
  severities: [
    { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
    { id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null },
  ],
  likelihoods: [
    { id: 'lA', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: null },
    { id: 'lC', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: null },
  ],
  risks: [
    { id: 'r1', name: 'Low', color: '#00ff00', action: '' },
    { id: 'r2', name: 'High', color: '#ff0000', action: '' },
  ],
  categories: [{ id: 'people', name: 'People' }],
  stages: [
    { id: 'before', name: 'Before safeguards' },
    { id: 'after', name: 'With safeguards' },
  ],
  cells: [
    ['r1', 'r1'],
    ['r1', 'r2'],
  ],
  severityOnRows: false,
  locked: false,
};
const columns = layout(setup, matrix.stages);

describe('detectDelimiter and parseGrid', () => {
  it('parses Excel TSV with CRLF, trailing blank lines, and UTF-8 BOM', () => {
    const raw = '\uFEFFCause\tConsequence\r\nPump trips\tNo flow\r\nValve stuck\tOverpressure\r\n\r\n';
    expect(detectDelimiter(raw)).toBe('\t');
    expect(parseGrid(raw)).toEqual([
      ['Cause', 'Consequence'],
      ['Pump trips', 'No flow'],
      ['Valve stuck', 'Overpressure'],
    ]);
  });

  it('parses CSV with quoted multi-line cells, commas, and escaped quotes', () => {
    const raw = [
      'Cause,Safeguards,Notes',
      '"Valve ""A"" fails, closed","PSV-101\r\nHigh pressure alarm","Line 1\nLine 2"',
      '"Pump stops","Operator checks, logs","1/2"" vent"',
    ].join('\n');
    expect(detectDelimiter(raw)).toBe(',');
    expect(parseGrid(raw)).toEqual([
      ['Cause', 'Safeguards', 'Notes'],
      ['Valve "A" fails, closed', 'PSV-101\nHigh pressure alarm', 'Line 1\nLine 2'],
      ['Pump stops', 'Operator checks, logs', '1/2" vent'],
    ]);
  });

  it('prefers tabs over commas when Excel cells contain prose commas', () => {
    const raw = 'Pump trips, losing head\tTank drains, slowly';
    expect(detectDelimiter(raw)).toBe('\t');
    expect(parseGrid(raw)).toEqual([['Pump trips, losing head', 'Tank drains, slowly']]);
  });

  it('handles LF, CR, empty middle cells, and empty input', () => {
    expect(parseGrid('')).toEqual([]);
    expect(parseGrid('\r\n\r\n')).toEqual([]);
    expect(parseGrid('a\t\tc\rd\te\t')).toEqual([
      ['a', '', 'c'],
      ['d', 'e', ''],
    ]);
  });

  it('enforces maxRows and maxCells safety limits and marks truncated', () => {
    const manyRows = Array.from({ length: 10 }, (_, i) => `r${i}\tv${i}`).join('\n');
    const rowLimited = parseClipboardGrid(manyRows, { maxRows: 3 });
    expect(rowLimited.truncated).toBe(true);
    expect(rowLimited.rows).toHaveLength(3);

    const exact = parseClipboardGrid('a\tb\nc\td\n\n', { maxRows: 2 });
    expect(exact.truncated).toBe(false);
    expect(exact.rows).toHaveLength(2);

    const cellLimited = parseClipboardGrid('a\tb\tc\nd\te\tf', { maxCells: 4 });
    expect(cellLimited.truncated).toBe(true);
    expect(cellLimited.rows.flat().length).toBeLessThanOrEqual(4);

    expect(MAX_PASTE_ROWS).toBeGreaterThan(0);
    expect(MAX_PASTE_CELLS).toBeGreaterThan(0);
  });

  it('distinguishes single-cell pastes (including quoted newlines) from multi-cell pastes', () => {
    expect(isMultiCellPaste('')).toBe(false);
    expect(isMultiCellPaste('Pump trips')).toBe(false);
    expect(isMultiCellPaste('Pump trips\r\n')).toBe(false);
    expect(isMultiCellPaste('"Line 1\nLine 2"\r\n')).toBe(false);

    expect(isMultiCellPaste('Pump trips\tNo flow')).toBe(true);
    expect(isMultiCellPaste('Cause 1\nCause 2')).toBe(true);
    expect(isMultiCellPaste('a,b')).toBe(true);
  });

  it('opens the grid from a box being edited only for a tab or real rows and columns of CSV', () => {
    for (const plain of [
      '',
      'Pump trips',
      'Pump trips, low flow',
      'Pump trips, low flow\r\n',
      'Cause 1\nCause 2',
      'Pump trips, low flow, high level.\nOperator responds, then closes XV-101.',
      'Pump trips, low flow.\n\nValve sticks, high level.',
      '"Pump trips, low flow\nTank drains"',
    ]) expect(isGridPasteWhileTyping(plain), plain).toBe(false);
    for (const grid of [
      'Pump trips\tNo flow',
      'Pump trips, losing head\tTank drains, slowly',
      'Cause,Consequence\nPump trips,No flow\r\n',
      'Cause,Consequence,Owner\n"Pump trips, seal fails",No flow,Sam',
      Array.from({ length: 3000 }, (_, i) => `Cause ${i},Consequence ${i}`).join('\n'),
    ]) expect(isGridPasteWhileTyping(grid), grid.slice(0, 60)).toBe(true);
  });
});

describe('splitListCell', () => {
  it('splits lines, strips bullets, skips placeholders, preserves tag IDs, and deduplicates', () => {
    expect(
      splitListCell('- PSV-101\r\n• High pressure alarm\n1. PSV-101\n—\n* Operator response\n'),
    ).toEqual(['PSV-101', 'High pressure alarm', 'Operator response']);
    expect(splitListCell('1) Check level\n2) Close XV-202')).toEqual(['Check level', 'Close XV-202']);
    expect(splitListCell('   \n-\n')).toEqual([]);
  });
});

describe('planCausePaste', () => {
  it('detects headers matching built-in aliases and custom columns, splits multi-line items, and builds actions', () => {
    const tsv = [
      'Possible causes\tConsequences\tBefore safeguards\tExisting safeguards\tActions required\tOwner\tReview status\tUnknown',
      '"Pump trips"\t"Loss of flow"\t"4C High"\t"PSV-101\nFAL-102"\t"- Add alarm\n- Verify interlock"\t"Sam"\t"Reviewed"\t"ignored"',
      '"Valve closed"\t"Overpressure"\t"1A"\t"—"\t"Inspect valve"\t"Alex"\t"Pending"\t"x"',
    ].join('\r\n');

    const plan = planCausePaste(tsv, { deviationId: 'dev-1', columns, matrix });
    expect(plan.hasHeader).toBe(true);
    expect(plan.delimiter).toBe('\t');
    expect(plan.warnings.some((w) => w.includes('Unknown'))).toBe(true);
    expect(plan.rows).toHaveLength(2);

    const first = plan.rows[0]!;
    expect(first.cause).toBe('Pump trips');
    expect(first.consequence).toBe('Loss of flow');
    expect(first.safeguards).toEqual(['PSV-101', 'FAL-102']);
    expect(first.recommendations).toEqual(['Add alarm', 'Verify interlock']);
    expect(first.values).toEqual({
      [likelihoodKey('before')]: 'lC',
      [severityKey('before', 'people')]: 's4',
      [valueKey('owner')]: 'Sam',
      [valueKey('status')]: 'done',
    });
    expect(first.createAction).toEqual({ do: 'addScenario', deviation: 'dev-1', after: null, cause: 'Pump trips' });

    const second = plan.rows[1]!;
    expect(second.safeguards).toEqual([]);
    expect(second.recommendations).toEqual(['Inspect valve']);
    expect(second.warnings.some((w) => w.includes('Pending'))).toBe(true);

    expect(buildCauseActions(first, 'sc-1')).toEqual([
      { do: 'setText', id: 'sc-1', field: 'detail', value: 'Loss of flow' },
      {
        do: 'setValues',
        id: 'sc-1',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
          [valueKey('owner')]: 'Sam',
          [valueKey('status')]: 'done',
        },
      },
      { do: 'addItem', scenario: 'sc-1', kind: 'safeguard', text: 'PSV-101' },
      { do: 'addItem', scenario: 'sc-1', kind: 'safeguard', text: 'FAL-102' },
      { do: 'addItem', scenario: 'sc-1', kind: 'recommendation', text: 'Add alarm' },
      { do: 'addItem', scenario: 'sc-1', kind: 'recommendation', text: 'Verify interlock' },
    ]);

    expect(plan.buildActions(['sc-1', 'sc-2']).filter((a) => a.do === 'addItem')).toHaveLength(5);
  });

  it('maps columns positionally from startColumnId when no header row is present', () => {
    const tsv = 'Line blocks\tHigh pressure\t\tPSV-101\t\tCheck set pressure';
    const plan = planCausePaste(tsv, {
      deviationId: 'dev-1',
      columns: columns.filter((c) => c.type !== 'risk'),
      hasHeader: 'auto',
    });
    expect(plan.hasHeader).toBe(false);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]!.cause).toBe('Line blocks');
    expect(plan.rows[0]!.consequence).toBe('High pressure');
    expect(plan.rows[0]!.safeguards).toEqual([]);
  });

  it('honors startColumnId and splitItems: false', () => {
    const tsv = 'Overpressure\t"PSV-101\nBurst disc"';
    const plan = planCausePaste(tsv, {
      deviationId: 'dev-1',
      columns: columns.filter((c) => c.type !== 'risk'),
      startColumnId: 'consequence',
      hasHeader: false,
      splitItems: false,
    });
    expect(plan.rows[0]!.consequence).toBe('Overpressure');
    expect(plan.rows[0]!.safeguards).toEqual(['PSV-101\nBurst disc']);
    expect(plan.rows[0]!.warnings.some((w) => w.includes('blank cause'))).toBe(true);
  });

  it('handles single-column headed paste and skips blank data rows', () => {
    const tsv = 'Cause\nPump trips\n   \nSeal leak\n';
    const plan = planCausePaste(tsv, { deviationId: 'dev-1', columns });
    expect(plan.hasHeader).toBe(true);
    expect(plan.rows.map((r) => r.cause)).toEqual(['Pump trips', 'Seal leak']);
  });
});

describe('planNodePaste', () => {
  const existingDevs: Entry[] = [
    { id: 'd-existing', kind: 'deviation', parent: 'node-1', item: null, position: 0, text: 'No flow', detail: '', values: {} },
  ];

  it('groups deviations, carries forward blank deviation cells, reuses existing deviations, and combines guideword+parameter', () => {
    const tsv = [
      'Node\tGuideword\tParameter\tCause\tConsequence\tSafeguards',
      'N-1\tNo\tFlow\tPump trips\tDry run\tFAL-101',
      'N-1\t\t\tSuction blocked\tCavitation\tLow current trip',
      'N-2\tMore\tPressure\tOutlet shut\tRupture\tPSV-201',
    ].join('\n');

    const plan = planNodePaste(tsv, { nodeId: 'node-1', columns, existingDeviations: existingDevs });
    expect(plan.hasHeader).toBe(true);
    expect(plan.deviations).toHaveLength(2);
    expect(plan.deviations[0]!.existingId).toBe('d-existing');
    expect(plan.deviations[0]!.createAction).toBeNull();
    expect(plan.deviations[0]!.causes).toHaveLength(2);
    expect(plan.deviations[1]!.name).toBe('More pressure');
    expect(plan.deviations[1]!.existingId).toBeNull();
    expect(plan.deviations[1]!.createAction).toEqual({ do: 'addDeviation', node: 'node-1', name: 'More pressure' });
    expect(plan.warnings.some((w) => w.includes('multiple nodes'))).toBe(true);

    expect(plan.buildDeviationActions()).toEqual([{ do: 'addDeviation', node: 'node-1', name: 'More pressure' }]);

    const actions = plan.buildActions({
      deviationId: (name) => (name === 'No flow' ? 'd-existing' : 'd-new'),
      scenarioId: (idx) => `sc-${idx + 1}`,
    });
    expect(actions[0]).toEqual({ do: 'addDeviation', node: 'node-1', name: 'More pressure' });
    expect(actions.filter((a) => a.do === 'addScenario')).toEqual([
      {
        do: 'addScenario',
        deviation: 'd-existing',
        after: null,
        cause: 'Pump trips',
        consequence: 'Dry run',
        items: [{ kind: 'safeguard', text: 'FAL-101' }],
      },
      {
        do: 'addScenario',
        deviation: 'd-existing',
        after: null,
        cause: 'Suction blocked',
        consequence: 'Cavitation',
        items: [{ kind: 'safeguard', text: 'Low current trip' }],
      },
      {
        do: 'addScenario',
        deviation: 'd-new',
        after: null,
        cause: 'Outlet shut',
        consequence: 'Rupture',
        items: [{ kind: 'safeguard', text: 'PSV-201' }],
      },
    ]);
  });

  it('places rows before any deviation under defaultDeviationName with a warning', () => {
    const tsv = 'Deviation\tCause\n\tOrphan cause\nHigh level\tLCV stuck';
    const plan = planNodePaste(tsv, { nodeId: 'node-1', columns, defaultDeviationName: 'Unspecified' });
    expect(plan.deviations.map((d) => d.name)).toEqual(['Unspecified', 'High level']);
    expect(plan.warnings.some((w) => w.includes('Unspecified'))).toBe(true);
  });

  it('returns empty plan for blank input', () => {
    const plan = planNodePaste('  \r\n  ', { nodeId: 'node-1', columns });
    expect(plan.rows).toEqual([]);
    expect(plan.deviations).toEqual([]);
    expect(plan.consequenceCount).toBe(0);
    expect(plan.buildDeviationActions()).toEqual([]);
    expect(plan.buildActions({ deviationId: () => 'd', scenarioId: () => 's' })).toEqual([]);
  });

  it('groups blank-cause sub-rows per deviation and emits addScenario with more (omitting more when single)', () => {
    const causeTagCol: Column = { ...newColumn('Cause ref', 'text'), id: 'causeRef' };
    const setupWithCauseSide: HazopSetup = {
      ...setup,
      columns: [
        builtin('cause', 'Possible causes'),
        causeTagCol,
        builtin('consequence', 'Consequences'),
        builtin('safeguards', 'Safeguards'),
        builtin('recommendations', 'Recommendations'),
        ownerCol,
      ],
    };
    const cols = layout(setupWithCauseSide, matrix.stages);
    const tsv = [
      'Deviation\tCause\tCause ref\tConsequence\tBefore safeguards\tSafeguards\tRecommendations\tOwner',
      'No flow\tPump trips\tC-01\tDry run\t4C\tFAL-101\tInstall low-flow trip\tSam',
      '\t\t\tSeal damage\t1A\tSeal flush\t\tAlex',
      '\tSuction blocked\tC-02\tCavitation\t1A\tStrainer\t\tSam',
      'High pressure\t\t\tOrphan in new dev\t4C\tPSV-201\t\tPat',
      '\tOutlet valve shut\tC-03\tOverpressure\t4C\tPSV-201\tAdd PAH\tPat',
      '\t\t\tFlange leak\t1A\tGas detector\t\tPat',
    ].join('\n');

    const plan = planNodePaste(tsv, { nodeId: 'node-1', columns: cols, existingDeviations: existingDevs, matrix });
    expect(plan.hasHeader).toBe(true);
    expect(plan.consequenceCount).toBe(6);
    expect(plan.deviations).toHaveLength(2);

    const noFlow = plan.deviations[0]!;
    expect(noFlow.plannedCauses).toHaveLength(2);
    expect(noFlow.plannedCauses[0]!.cause).toBe('Pump trips');
    expect(noFlow.plannedCauses[0]!.causeValues).toEqual({ [valueKey('causeRef')]: 'C-01' });
    expect(noFlow.plannedCauses[0]!.rows).toHaveLength(2);
    expect(noFlow.plannedCauses[0]!.rows[0]!.sameCause).toBe(false);
    expect(noFlow.plannedCauses[0]!.rows[1]!.sameCause).toBe(true);
    expect(noFlow.plannedCauses[0]!.rows[1]!.warnings).toEqual([]);

    // First row of High pressure has blank cause: must NOT attach to No flow's last cause
    const highPress = plan.deviations[1]!;
    expect(highPress.plannedCauses).toHaveLength(2);
    expect(highPress.plannedCauses[0]!.cause).toBe('');
    expect(highPress.plannedCauses[0]!.rows[0]!.sameCause).toBe(false);
    expect(highPress.plannedCauses[0]!.rows[0]!.warnings.some((w) => w.includes('blank cause'))).toBe(true);
    expect(highPress.plannedCauses[1]!.cause).toBe('Outlet valve shut');
    expect(highPress.plannedCauses[1]!.rows).toHaveLength(2);

    const actions = plan.buildActions({
      deviationId: (name) => (name === 'No flow' ? 'd-existing' : 'd-hp'),
    });
    expect(actions).toEqual([
      { do: 'addDeviation', node: 'node-1', name: 'High pressure' },
      {
        do: 'addScenario',
        deviation: 'd-existing',
        after: null,
        cause: 'Pump trips',
        causeValues: { [valueKey('causeRef')]: 'C-01' },
        consequence: 'Dry run',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
          [valueKey('owner')]: 'Sam',
        },
        items: [
          { kind: 'safeguard', text: 'FAL-101' },
          { kind: 'recommendation', text: 'Install low-flow trip' },
        ],
        more: [
          {
            consequence: 'Seal damage',
            values: {
              [likelihoodKey('before')]: 'lA',
              [severityKey('before', 'people')]: 's1',
              [valueKey('owner')]: 'Alex',
            },
            items: [{ kind: 'safeguard', text: 'Seal flush' }],
          },
        ],
      },
      {
        do: 'addScenario',
        deviation: 'd-existing',
        after: null,
        cause: 'Suction blocked',
        causeValues: { [valueKey('causeRef')]: 'C-02' },
        consequence: 'Cavitation',
        values: {
          [likelihoodKey('before')]: 'lA',
          [severityKey('before', 'people')]: 's1',
          [valueKey('owner')]: 'Sam',
        },
        items: [{ kind: 'safeguard', text: 'Strainer' }],
      },
      {
        do: 'addScenario',
        deviation: 'd-hp',
        after: null,
        cause: '',
        consequence: 'Orphan in new dev',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
          [valueKey('owner')]: 'Pat',
        },
        items: [{ kind: 'safeguard', text: 'PSV-201' }],
      },
      {
        do: 'addScenario',
        deviation: 'd-hp',
        after: null,
        cause: 'Outlet valve shut',
        causeValues: { [valueKey('causeRef')]: 'C-03' },
        consequence: 'Overpressure',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
          [valueKey('owner')]: 'Pat',
        },
        items: [
          { kind: 'safeguard', text: 'PSV-201' },
          { kind: 'recommendation', text: 'Add PAH' },
        ],
        more: [
          {
            consequence: 'Flange leak',
            values: {
              [likelihoodKey('before')]: 'lA',
              [severityKey('before', 'people')]: 's1',
              [valueKey('owner')]: 'Pat',
            },
            items: [{ kind: 'safeguard', text: 'Gas detector' }],
          },
        ],
      },
    ]);
    // Verify `more` is omitted on single-consequence scenarios
    const suctionAction = actions[2] as Extract<(typeof actions)[number], { do: 'addScenario' }>;
    expect('more' in suctionAction).toBe(false);
  });
});

describe('sub-row grouping, causeValues, anchored paste, and buildBatch', () => {
  const causeRefCol: Column = { ...newColumn('Cause ref', 'text'), id: 'causeRef' };
  const causeCatCol: Column = {
    ...newColumn('Cause category', 'list'),
    id: 'causeCat',
    choices: [
      { id: 'mech', name: 'Mechanical' },
      { id: 'inst', name: 'Instrument' },
    ],
  };
  const setupWithCauseSide: HazopSetup = {
    ...setup,
    columns: [
      builtin('cause', 'Possible causes'),
      causeRefCol,
      causeCatCol,
      builtin('consequence', 'Consequences'),
      builtin('safeguards', 'Safeguards'),
      builtin('recommendations', 'Recommendations'),
      ownerCol,
      statusCol,
    ],
  };
  const colsWithCauseSide = layout(setupWithCauseSide, matrix.stages);

  it('groups Excel merged/blank cause rows into one PlannedCause with per-consequence ratings, safeguards, and recommendations', () => {
    // Excel copies merged vertical cause cells as wording on the first row and blank on subsequent rows
    const tsv = [
      'Possible causes\tConsequences\tBefore safeguards\tWith safeguards\tSafeguards\tRecommendations\tOwner',
      'Control valve fails open\tVessel overpressure\t4C\t1A\t"PSV-101\nPAH-101"\tVerify PSV sizing\tSam',
      '\tDownstream relief lifting\t4A\t1A\tFlare header\t\tAlex',
      '\tOff-spec product\t1C\t\tLab check\tAdd analyzer\tPat',
      'Pump seal leak\tFlammable release\t4C\t4A\tGas detector\t\tSam',
    ].join('\r\n');

    const plan = planCausePaste(tsv, { deviationId: 'dev-1', columns, matrix });
    expect(plan.hasHeader).toBe(true);
    expect(plan.causes).toHaveLength(2);
    expect(plan.rows).toHaveLength(4);
    expect(plan.consequenceCount).toBe(4);

    expect(plan.rows.map((r) => r.sameCause)).toEqual([false, true, true, false]);
    expect(plan.rows.every((r) => r.warnings.length === 0)).toBe(true);

    expect(plan.causes[0]!.existingCauseId).toBeNull();
    expect(plan.causes[0]!.cause).toBe('Control valve fails open');
    expect(plan.causes[0]!.rows).toHaveLength(3);
    expect(plan.causes[1]!.cause).toBe('Pump seal leak');
    expect(plan.causes[1]!.rows).toHaveLength(1);

    const batch = plan.buildBatch();
    expect(batch).toEqual([
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: null,
        cause: 'Control valve fails open',
        consequence: 'Vessel overpressure',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
          [likelihoodKey('after')]: 'lA',
          [severityKey('after', 'people')]: 's1',
          [valueKey('owner')]: 'Sam',
        },
        items: [
          { kind: 'safeguard', text: 'PSV-101' },
          { kind: 'safeguard', text: 'PAH-101' },
          { kind: 'recommendation', text: 'Verify PSV sizing' },
        ],
        more: [
          {
            consequence: 'Downstream relief lifting',
            values: {
              [likelihoodKey('before')]: 'lA',
              [severityKey('before', 'people')]: 's4',
              [likelihoodKey('after')]: 'lA',
              [severityKey('after', 'people')]: 's1',
              [valueKey('owner')]: 'Alex',
            },
            items: [{ kind: 'safeguard', text: 'Flare header' }],
          },
          {
            consequence: 'Off-spec product',
            values: {
              [likelihoodKey('before')]: 'lC',
              [severityKey('before', 'people')]: 's1',
              [valueKey('owner')]: 'Pat',
            },
            items: [
              { kind: 'safeguard', text: 'Lab check' },
              { kind: 'recommendation', text: 'Add analyzer' },
            ],
          },
        ],
      },
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: null,
        cause: 'Pump seal leak',
        consequence: 'Flammable release',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
          [likelihoodKey('after')]: 'lA',
          [severityKey('after', 'people')]: 's4',
          [valueKey('owner')]: 'Sam',
        },
        items: [{ kind: 'safeguard', text: 'Gas detector' }],
      },
    ]);

    // `more` and `causeValues` must be omitted when empty / single consequence
    expect('more' in batch[1]!).toBe(false);
    expect('causeValues' in batch[0]!).toBe(false);
    expect('causeValues' in batch[1]!).toBe(false);
  });

  it('splits cause-side columns into causeValues and keeps ratings and right-hand columns in values', () => {
    const tsv = [
      'Cause\tCause ref\tCause category\tConsequence\tBefore safeguards\tOwner\tReview status',
      'Pump trips\tREF-10\tMechanical\tNo flow\t4C\tSam\tReviewed',
      '\t\t\tDry run\t1A\tAlex\tOpen',
      'Sensor drifts\tREF-11\tBogus\tWrong level\t\tPat\t',
    ].join('\n');

    const plan = planCausePaste(tsv, { deviationId: 'dev-1', columns: colsWithCauseSide, matrix });
    expect(plan.hasHeader).toBe(true);
    expect(plan.causes).toHaveLength(2);
    expect(plan.consequenceCount).toBe(3);

    const r0 = plan.rows[0]!;
    expect(r0.causeValues).toEqual({
      [valueKey('causeRef')]: 'REF-10',
      [valueKey('causeCat')]: 'mech',
    });
    expect(r0.values).toEqual({
      [likelihoodKey('before')]: 'lC',
      [severityKey('before', 'people')]: 's4',
      [valueKey('owner')]: 'Sam',
      [valueKey('status')]: 'done',
    });

    const r1 = plan.rows[1]!;
    expect(r1.sameCause).toBe(true);
    expect(r1.causeValues).toEqual({});
    expect(r1.values).toEqual({
      [likelihoodKey('before')]: 'lA',
      [severityKey('before', 'people')]: 's1',
      [valueKey('owner')]: 'Alex',
      [valueKey('status')]: 'open',
    });

    // Unknown choice in a cause-side list column warns and does not populate causeValues
    const r2 = plan.rows[2]!;
    expect(r2.causeValues).toEqual({ [valueKey('causeRef')]: 'REF-11' });
    expect(r2.warnings.some((w) => w.includes('Bogus'))).toBe(true);

    const batch = plan.buildBatch();
    expect(batch[0]).toEqual({
      do: 'addScenario',
      deviation: 'dev-1',
      after: null,
      cause: 'Pump trips',
      causeValues: {
        [valueKey('causeRef')]: 'REF-10',
        [valueKey('causeCat')]: 'mech',
      },
      consequence: 'No flow',
      values: {
        [likelihoodKey('before')]: 'lC',
        [severityKey('before', 'people')]: 's4',
        [valueKey('owner')]: 'Sam',
        [valueKey('status')]: 'done',
      },
      more: [
        {
          consequence: 'Dry run',
          values: {
            [likelihoodKey('before')]: 'lA',
            [severityKey('before', 'people')]: 's1',
            [valueKey('owner')]: 'Alex',
            [valueKey('status')]: 'open',
          },
        },
      ],
    });
    expect(batch[1]).toEqual({
      do: 'addScenario',
      deviation: 'dev-1',
      after: null,
      cause: 'Sensor drifts',
      causeValues: { [valueKey('causeRef')]: 'REF-11' },
      consequence: 'Wrong level',
      values: { [valueKey('owner')]: 'Pat' },
    });
  });

  it('joins leading blank-cause rows to anchorCauseId and emits addConsequence in reverse order with after: anchorScenarioId', () => {
    const tsv = [
      'Cause\tConsequence\tBefore safeguards\tSafeguards\tRecommendations',
      '\tSecond consequence\t4C\tPSV-1\tCheck PSV',
      '\tThird consequence\t1A\tAlarm-2\t',
      'New cause\tFresh consequence\t\t\t',
      '\tFresh sub-consequence\t\tBarrier-1\t',
    ].join('\n');

    const plan = planCausePaste(tsv, {
      deviationId: 'dev-1',
      columns,
      matrix,
      afterScenarioId: 'sc-anchor',
      anchorCauseId: 'cause-anchor',
      anchorScenarioId: 'sc-anchor',
    });

    expect(plan.causes).toHaveLength(2);
    expect(plan.consequenceCount).toBe(4);
    expect(plan.causes[0]!.existingCauseId).toBe('cause-anchor');
    expect(plan.causes[0]!.rows.map((r) => r.consequence)).toEqual(['Second consequence', 'Third consequence']);
    expect(plan.rows.map((r) => r.sameCause)).toEqual([true, true, false, true]);
    expect(plan.rows.every((r) => r.warnings.length === 0)).toBe(true);

    expect(plan.buildBatch()).toEqual([
      // Emitted in reverse order so they land in pasted order right after sc-anchor
      {
        do: 'addConsequence',
        cause: 'cause-anchor',
        after: 'sc-anchor',
        consequence: 'Third consequence',
        values: {
          [likelihoodKey('before')]: 'lA',
          [severityKey('before', 'people')]: 's1',
        },
        items: [{ kind: 'safeguard', text: 'Alarm-2' }],
      },
      {
        do: 'addConsequence',
        cause: 'cause-anchor',
        after: 'sc-anchor',
        consequence: 'Second consequence',
        values: {
          [likelihoodKey('before')]: 'lC',
          [severityKey('before', 'people')]: 's4',
        },
        items: [
          { kind: 'safeguard', text: 'PSV-1' },
          { kind: 'recommendation', text: 'Check PSV' },
        ],
      },
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: 'sc-anchor',
        cause: 'New cause',
        consequence: 'Fresh consequence',
        more: [
          {
            consequence: 'Fresh sub-consequence',
            items: [{ kind: 'safeguard', text: 'Barrier-1' }],
          },
        ],
      },
    ]);
  });

  it('emits addConsequence in forward order without after when anchorCauseId is given without anchorScenarioId', () => {
    const tsv = '\tFirst appended\n\tSecond appended';
    const plan = planCausePaste(tsv, {
      deviationId: 'dev-1',
      columns: columns.filter((c) => c.type !== 'risk'),
      hasHeader: false,
      anchorCauseId: 'cause-anchor',
    });

    expect(plan.causes).toHaveLength(1);
    expect(plan.causes[0]!.existingCauseId).toBe('cause-anchor');
    expect(plan.rows.every((r) => r.sameCause)).toBe(true);
    expect(plan.rows.every((r) => r.warnings.length === 0)).toBe(true);

    const batch = plan.buildBatch();
    expect(batch).toEqual([
      { do: 'addConsequence', cause: 'cause-anchor', consequence: 'First appended' },
      { do: 'addConsequence', cause: 'cause-anchor', consequence: 'Second appended' },
    ]);
    expect('after' in batch[0]!).toBe(false);
    expect('after' in batch[1]!).toBe(false);
  });

  it('handles first row blank without anchor: warns only on first row and groups subsequent blank rows under it', () => {
    const tsv = [
      'Cause\tConsequence',
      '\tFirst orphan consequence',
      '\tSecond consequence of same blank cause',
      'Named cause\tThird consequence',
    ].join('\n');

    const plan = planCausePaste(tsv, { deviationId: 'dev-1', columns });
    expect(plan.causes).toHaveLength(2);
    expect(plan.consequenceCount).toBe(3);

    expect(plan.rows[0]!.sameCause).toBe(false);
    expect(plan.rows[0]!.warnings.some((w) => w.includes('blank cause'))).toBe(true);
    expect(plan.rows[1]!.sameCause).toBe(true);
    expect(plan.rows[1]!.warnings).toEqual([]);
    expect(plan.rows[2]!.sameCause).toBe(false);
    expect(plan.rows[2]!.warnings).toEqual([]);

    expect(plan.buildBatch()).toEqual([
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: null,
        cause: '',
        consequence: 'First orphan consequence',
        more: [{ consequence: 'Second consequence of same blank cause' }],
      },
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: null,
        cause: 'Named cause',
        consequence: 'Third consequence',
      },
    ]);
  });

  it('when no cause column is mapped: attaches every row to anchorCauseId if given, else makes each row its own new cause', () => {
    const colsNoRisk = columns.filter((c) => c.type !== 'risk');
    const tsv = 'Overpressure\tPSV-101\nFlange leak\tGas detector';

    const anchored = planCausePaste(tsv, {
      deviationId: 'dev-1',
      columns: colsNoRisk,
      startColumnId: 'consequence',
      hasHeader: false,
      anchorCauseId: 'cause-7',
      anchorScenarioId: 'sc-7a',
    });
    expect(anchored.causes).toHaveLength(1);
    expect(anchored.causes[0]!.existingCauseId).toBe('cause-7');
    expect(anchored.consequenceCount).toBe(2);
    expect(anchored.rows.map((r) => r.sameCause)).toEqual([true, true]);
    expect(anchored.rows.every((r) => r.warnings.length === 0)).toBe(true);
    expect(anchored.buildBatch()).toEqual([
      {
        do: 'addConsequence',
        cause: 'cause-7',
        after: 'sc-7a',
        consequence: 'Flange leak',
        items: [{ kind: 'safeguard', text: 'Gas detector' }],
      },
      {
        do: 'addConsequence',
        cause: 'cause-7',
        after: 'sc-7a',
        consequence: 'Overpressure',
        items: [{ kind: 'safeguard', text: 'PSV-101' }],
      },
    ]);

    const unanchored = planCausePaste(tsv, {
      deviationId: 'dev-1',
      columns: colsNoRisk,
      startColumnId: 'consequence',
      hasHeader: false,
    });
    expect(unanchored.causes).toHaveLength(2);
    expect(unanchored.consequenceCount).toBe(2);
    expect(unanchored.rows.map((r) => r.sameCause)).toEqual([false, false]);
    expect(unanchored.rows.every((r) => r.warnings.some((w) => w.includes('blank cause')))).toBe(true);
    expect(unanchored.buildBatch()).toEqual([
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: null,
        cause: '',
        consequence: 'Overpressure',
        items: [{ kind: 'safeguard', text: 'PSV-101' }],
      },
      {
        do: 'addScenario',
        deviation: 'dev-1',
        after: null,
        cause: '',
        consequence: 'Flange leak',
        items: [{ kind: 'safeguard', text: 'Gas detector' }],
      },
    ]);
  });

  it('omits all empty optional fields in buildBatch for minimal single-cause paste', () => {
    const plan = planCausePaste('Cause\nPump trips\n', { deviationId: 'dev-1', columns });
    expect(plan.hasHeader).toBe(true);
    expect(plan.causes).toHaveLength(1);
    expect(plan.consequenceCount).toBe(1);
    const batch = plan.buildBatch();
    expect(batch).toEqual([{ do: 'addScenario', deviation: 'dev-1', after: null, cause: 'Pump trips' }]);
    const keys = Object.keys(batch[0]!).sort();
    expect(keys).toEqual(['after', 'cause', 'deviation', 'do']);
  });
});
