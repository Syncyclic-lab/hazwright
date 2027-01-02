import { describe, expect, it } from 'vitest';
import { buildActionSyncActions, diffActionTracker, exportActionTrackerXlsx, parseActionTrackerXlsx } from '../reports/action-sync';
import { placeText, read } from '../reports/report-content';
import type { Action } from '../study/api';
import { toEntries, type Entry } from '../study/model';
import { methodActionsOf, trackingAction } from './method-actions';
import { METHODOLOGIES_ID, newAssessmentFromStandard, newGroup, newRow, standardMethodology, type MethodColumn, type MethodologiesData } from './methodologies';
import { buildRegisters, filterRecommendations, HAZOP_SOURCE } from './registers';
import { planReplace, searchStudy } from './search';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id, kind, parent: null, item: null, position: 0, text: '', detail: '', values: {}, ...more,
});
const actionsColumn = standardMethodology('tra').columns.find((c) => c.type === 'actions')!.id;

/** One cause's recommendation, one on the study from a checklist, and one on a TRA row. */
function study(withOwnerColumn = false) {
  const tra = newAssessmentFromStandard('tra', 'Pump job');
  tra.schema = { ...tra.schema, columns: tra.schema.columns.filter((c) => c.id !== 'owner') };
  if (withOwnerColumn) tra.schema.columns.push({ id: 'who', name: 'Responsible person', type: 'text', width: 'normal' } as MethodColumn);
  const row = { ...newRow({ [actionsColumn]: 'Lock the pump out' }), id: 'row1' };
  tra.id = 'tra1';
  tra.groups = [{ ...newGroup('Isolate'), id: 'g1', rows: [row, { ...newRow({}), id: 'row2' }] }];
  const records = [
    entry('n1', 'node', { text: 'Feed drum' }),
    entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
    entry('c1', 'cause', { parent: 'd1', text: 'Valve sticks' }),
    entry('s1', 'scenario', { parent: 'c1', detail: 'Overflow' }),
    entry('r1', 'recommendation', { text: 'Add an alarm', position: 1 }),
    entry('k1', 'link', { parent: 's1', item: 'r1' }),
    entry('r2', 'recommendation', { text: 'Write a siting plan', position: 2, values: { 'rec.level': 'study', 'rec.source': 'Checklist: Siting', 'rec.sourceId': 'chk1' } }),
    entry(METHODOLOGIES_ID, 'setup', { detail: JSON.stringify({ assessments: [tra] } satisfies MethodologiesData) }),
  ];
  return toEntries(records);
}
const METHOD = 'method:tra1:row1';
const applied = (entries: ReturnType<typeof study>, action: Action | null) => {
  if (action?.do !== 'setSection') throw new Error('expected the Methods section to be saved');
  return new Map(entries).set(METHODOLOGIES_ID, { ...entries.get(METHODOLOGIES_ID)!, detail: action.json });
};

describe('actions on Methods sheets', () => {
  it('reads one for each row with an action written, open until someone says otherwise', () => {
    const found = methodActionsOf(study());
    expect(found.map((m) => [m.item.id, m.item.text, m.source, m.groupName])).toEqual([[METHOD, 'Lock the pump out', 'TRA: Pump job', 'Isolate']]);
    expect(found[0]!.item.values).toMatchObject({ owner: '', status: 'Open' });
  });

  it('keeps owner, due date and status on the row when the sheet has no owner column', () => {
    const next = applied(study(), trackingAction(study(), METHOD, { owner: 'Operations', dueDate: '2030-01-01', status: 'Closed' }));
    expect(methodActionsOf(next)[0]!.item.values).toMatchObject({ owner: 'Operations', dueDate: '2030-01-01', status: 'Closed' });
  });

  it("writes the owner in the sheet's own owner column", () => {
    const next = applied(study(true), trackingAction(study(true), METHOD, { owner: 'Operations' }));
    expect(JSON.parse(next.get(METHODOLOGIES_ID)!.detail).assessments[0].groups[0].rows[0].cells.who).toBe('Operations');
    expect(methodActionsOf(next)[0]!.item.values.owner).toBe('Operations');
    expect(methodActionsOf(applied(next, trackingAction(next, METHOD, { owner: '' })))[0]!.item.values.owner).toBe('');
  });

  it('sets a recommendation of the study on its own record, and nothing once it is gone', () => {
    expect(trackingAction(study(), 'r2', { owner: 'HSE' })).toEqual({ do: 'setValues', id: 'r2', values: { owner: 'HSE' } });
    expect(trackingAction(study(), 'gone', { owner: 'HSE' })).toBeNull();
  });
});

describe('one list of recommendations', () => {
  it('has all three sources in the register, and can show one', () => {
    const { recommendations: rows } = buildRegisters(study());
    expect(rows.map((r) => [r.itemId, r.source])).toEqual([['r1', HAZOP_SOURCE], ['r2', 'Checklist: Siting'], [METHOD, 'TRA: Pump job']]);
    expect(rows[1]).toMatchObject({ place: 'Study-level', sourceTarget: { view: 'checklists', checklistId: 'chk1' } });
    expect(rows[2]!.sourceTarget).toMatchObject({ view: 'methodologies', assessmentId: 'tra1', groupId: 'g1' });
    expect(filterRecommendations(rows, { source: 'TRA: Pump job' }).map((r) => r.itemId)).toEqual([METHOD]);
  });

  it('gives each the same number in the report as in the register', () => {
    const report = read(study(), 'Unit', '2030-01-01'), rows = buildRegisters(study()).recommendations;
    const items = [...report.items.values()].filter((it) => it.item.kind === 'recommendation');
    expect(items.map((it) => [it.item.id, it.ref])).toEqual(rows.map((r) => [r.itemId, r.ref]));
    expect(items.map((it) => placeText(report, it))).toEqual(['1.1.1', 'Study-level (Checklist: Siting)', expect.stringContaining('TRA: Pump job')]);
  });

  it('goes out to the action workbook and comes back to the sheet it is from', () => {
    const entries = study(), rows = parseActionTrackerXlsx(exportActionTrackerXlsx(entries, 'Unit'));
    expect(rows.map((r) => r.hazwrightId)).toEqual(['r1', 'r2', METHOD]);
    const { diffs, unmatchedRows } = diffActionTracker(entries, rows.map((r) => (r.hazwrightId === 'r1' ? r : { ...r, owner: 'HSE' })));
    expect(unmatchedRows).toEqual([]);
    expect(diffs.map((d) => d.itemId)).toEqual(['r2', METHOD]);
    expect(buildActionSyncActions(entries, diffs).map((a) => a.do)).toEqual(['setValues', 'setSection']);
  });

  it('finds and replaces words in a study-level recommendation', () => {
    const entries = study(), found = searchStudy(entries, 'siting plan');
    expect(found.map((m) => m.target)).toMatchObject([{ view: 'registers', itemId: 'r2' }]);
    expect(planReplace(found, 'layout plan', entries).actions).toEqual([expect.objectContaining({ do: 'editItem', link: 'r2', text: 'Write a layout plan' })]);
  });
});
