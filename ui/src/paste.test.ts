import { describe, expect, it } from 'vitest';
import { newColumn, type Column } from './columns';
import { layout, valueKey, type HazopSetup } from './hazop';
import type { Entry } from './model';
import { likelihoodKey, severityKey, type Matrix } from './risk';
import {
  MAX_PASTE_CELLS,
  MAX_PASTE_ROWS,
  buildCauseActions,
  detectDelimiter,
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
      { do: 'addScenario', deviation: 'd-existing', after: null, cause: 'Pump trips' },
      { do: 'addScenario', deviation: 'd-existing', after: null, cause: 'Suction blocked' },
      { do: 'addScenario', deviation: 'd-new', after: null, cause: 'Outlet shut' },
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
    expect(plan.buildDeviationActions()).toEqual([]);
    expect(plan.buildActions({ deviationId: () => 'd', scenarioId: () => 's' })).toEqual([]);
  });
});
