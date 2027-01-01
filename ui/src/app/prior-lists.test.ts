// One list of prior recommendations, incidents and MOCs, shown by three modules.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrepWorkTab } from '../prep/PrepWorkTab';
import { editPrepAction } from '../prep/prep';
import { loadBaselineAction } from '../reports/baseline';
import { makeInteractiveHtmlReport } from '../reports/export-html';
import { blocksOf } from '../reports/report-content';
import { RevalidationScreen } from '../reports/RevalidationScreen';
import type { Action } from '../study/api';
import { toEntries, type Entries } from '../study/model';
import {
  addPriorAction, editPriorAction, fillFromLastStudyAction, missingFromLastStudy, mocsOf, newMocItem, priorItemsOf, priorRows, removePriorAction, saveMocsAction,
  type NewPrior,
} from '../study/prior';
import { entry, link } from '../study/walk-fixture';

const setting = (name: string, detail: unknown) => entry(`setup:${name}`, 'setup', { detail: JSON.stringify(detail) });
const apply = (entries: Entries, action: Action | null): Entries => {
  const next = new Map(entries);
  for (const a of action?.do === 'batch' ? action.actions : action ? [action] : []) if (a.do === 'setSection') next.set(`setup:${a.section}`, entry(`setup:${a.section}`, 'setup', { detail: a.json }));
  return next;
};
const raw = (entries: Entries, name: string) => JSON.parse(entries.get(`setup:${name}`)!.detail) as { priorItems?: unknown[]; mocs?: unknown[]; scope?: string; meta?: unknown };
const line = (more: Partial<NewPrior>): NewPrior => ({ id: 'new', kind: 'moc', number: '', title: 'Something', nodeId: '', ...more });
const report = setting('report', { sections: ['moc', 'prior'].map((kind) => ({ id: kind, kind, title: kind, text: '', on: true, newPage: false })) });

const screens = (entries: Entries) => {
  const nothing = () => {};
  return {
    prep: renderToStaticMarkup(createElement(PrepWorkTab, { entries, send: nothing, change: nothing, files: { saveMatrix: nothing, loadMatrix: nothing } })),
    register: renderToStaticMarkup(createElement(RevalidationScreen, { entries, onChange: nothing, onSaveAttachments: nothing, onSend: nothing, initialTab: 'moc' })),
    report: JSON.stringify(blocksOf(entries, 'Drum study', '2026-06-15')),
    webPage: makeInteractiveHtmlReport(entries, 'Drum study', '2026-06-15'),
  };
};

/** As saved before the lists were joined: MOCs in both records, and one of them in each. */
const older = () => toEntries([
  entry('n1', 'node', { text: 'Feed drum' }), report,
  setting('prep', {
    scope: 'Unit 100',
    priorItems: [
      { id: 'p1', kind: 'action', refCode: 'R4', summary: 'Test PSV-200 yearly', status: 'verify' },
      { id: 'p2', kind: 'incident', refCode: 'INC-7', summary: 'Drum overfilled in May', status: 'open' },
      { id: 'p3', kind: 'moc', refCode: 'moc-12', summary: 'Bypass  round FV-300', status: 'closed', linkedNodeId: 'n1' },
      { id: 'p4', kind: 'moc', refCode: 'MOC-15', summary: 'New seal on P-101', status: 'verify' },
      { id: 'p5', kind: 'moc', refCode: 'MOC-12', summary: 'Second bypass', status: 'open' },
    ],
  }),
  setting('revalidation', { meta: { facilitator: 'A. Lead' }, mocs: [
    { id: 'm1', mocNumber: 'MOC-12', title: 'Bypass round FV-300', date: '2024-02-01', affectedNodes: 'FV-300', status: 'Open', summary: '', reviewer: 'B. Eng', linkedNodeIds: [] },
    { id: 'm2', mocNumber: 'MOC-14', title: 'Larger LT-101 range', status: 'Approved' },
  ] }),
]);

describe('one list of each kind', () => {
  it('a MOC or a prior item entered once is in Prep work, the register and the report', () => {
    let entries = toEntries([entry('n1', 'node', { text: 'Feed drum' }), report, setting('prep', {}), setting('revalidation', {})]);
    entries = apply(entries, addPriorAction(entries, line({ number: 'MOC-20', title: 'Trip on FA-300', nodeId: 'n1' })));
    entries = apply(entries, addPriorAction(entries, line({ id: 'r', kind: 'action', number: 'R2', title: 'Add a level trip' })));
    for (const [name, made] of Object.entries(screens(entries))) {
      expect(made, name).toContain('Add a level trip');
      // The web page is given its MOC rows by the report screen.
      if (name !== 'webPage') expect(made, name).toContain('Trip on FA-300');
    }
    const fromRegister = apply(entries, saveMocsAction(entries, [...mocsOf(entries), newMocItem({ mocNumber: 'MOC-21', title: 'New flare tip' })]));
    expect(screens(fromRegister).prep).toContain('New flare tip');
  });

  it('a study saved before shows every entry, with the same MOC in both places as one', () => {
    const entries = older(), mocs = mocsOf(entries);
    expect(mocs.map((m) => [m.id, m.mocNumber, m.title, m.status])).toEqual([
      ['m1', 'MOC-12', 'Bypass round FV-300', 'Closed'],
      ['m2', 'MOC-14', 'Larger LT-101 range', 'Approved'],
      ['p4', 'MOC-15', 'New seal on P-101', 'Verify in meeting'],
      ['p5', 'MOC-12', 'Second bypass', 'Open'],
    ]);
    expect(mocs[0]).toMatchObject({ date: '2024-02-01', reviewer: 'B. Eng', linkedNodeIds: ['n1'] });
    expect(priorItemsOf(entries).map((p) => p.id)).toEqual(['p1', 'p2']);
    const { prep, register, report: printed } = screens(entries);
    for (const words of ['Test PSV-200 yearly', 'Drum overfilled in May', 'Bypass round FV-300', 'Larger LT-101 range', 'New seal on P-101', 'Second bypass'])
      for (const made of [prep, register, printed]) expect(made).toContain(words);
  });

  it('the first MOC change moves the older ones over in one step, and a deleted one stays away', () => {
    const entries = older();
    const after = apply(entries, removePriorAction(entries, { kind: 'moc', id: 'p4' }));
    expect(raw(after, 'prep').priorItems).toHaveLength(2);
    expect(raw(after, 'prep').scope).toBe('Unit 100');
    expect(raw(after, 'revalidation').meta).toEqual({ facilitator: 'A. Lead' });
    expect(mocsOf(after).map((m) => m.id)).toEqual(['m1', 'm2', 'p5']);
    expect(mocsOf(after)).toEqual(mocsOf(entries).filter((m) => m.id !== 'p4'));
  });

  it('number, words, node and status can be changed in place, and a line cannot be left without words', () => {
    let entries = older();
    for (const at of [{ kind: 'incident', id: 'p2' }, { kind: 'moc', id: 'm1' }] as const) {
      entries = apply(entries, editPriorAction(entries, at, { number: 'X-9', title: 'Said better', nodeId: 'n1' }));
      entries = apply(entries, editPriorAction(entries, at, { nodeId: '', status: at.kind === 'moc' ? 'Implemented' : 'verify' }));
      expect(priorRows(entries).find((r) => r.id === at.id)).toMatchObject({ number: 'X-9', title: 'Said better', nodeIds: [], status: at.kind === 'moc' ? 'Implemented' : 'verify' });
      expect(editPriorAction(entries, at, { title: '  ' })).toBeNull();
    }
    expect(mocsOf(entries)[0]).toMatchObject({ date: '2024-02-01', reviewer: 'B. Eng' });
  });

  it('saving something else in Prep work, or a prior item, loses no older MOC', () => {
    let entries = older();
    entries = apply(entries, editPrepAction(entries, () => ({ scope: 'Unit 200' })));
    entries = apply(entries, editPriorAction(entries, { kind: 'action', id: 'p1' }, { status: 'closed' }));
    expect(raw(entries, 'prep').scope).toBe('Unit 200');
    expect(priorRows(entries)).toHaveLength(6);
    expect(priorItemsOf(entries)[0]!.status).toBe('closed');
  });
});

describe('Fill from last study', () => {
  const last = [
    entry('n1', 'node', { text: 'Feed drum' }), entry('d1', 'deviation', { parent: 'n1', text: 'High level' }),
    entry('c1', 'cause', { parent: 'd1', text: 'LT-101 reads low' }), entry('s1', 'scenario', { parent: 'c1', detail: 'Drum overfills' }),
    entry('r3', 'recommendation', { text: 'Review the drum drawing' }),
    entry('r2', 'recommendation', { text: 'Add a second level transmitter', values: { 'col.status': 'In progress' } }),
    entry('r1', 'recommendation', { text: 'Test PSV-200 yearly', values: { 'col.status': 'Complete' } }),
    entry('r4', 'recommendation', { text: 'Label the drains', values: { 'rec.previous_number': '9' } }),
    link('k1', 's1', 'r1', 0), link('k2', 's1', 'r2', 1), link('k4', 's1', 'r4', 2),
  ];
  const study = (...priorItems: unknown[]) => {
    const entries = toEntries([...last, setting('prep', { priorItems }), setting('revalidation', {})]);
    return apply(entries, loadBaselineAction(entries, { label: '2021 study', records: last }, '2026-06-15'));
  };

  it('brings in its recommendations with their numbers and statuses, in one step', () => {
    const entries = study(), action = fillFromLastStudyAction(entries)!;
    expect(action).toMatchObject({ do: 'batch', label: 'fill from last study' });
    const filled = apply(entries, action);
    expect(priorItemsOf(filled).map((p) => [p.refCode, p.summary, p.status, p.lastStatus])).toEqual([
      ['R1', 'Test PSV-200 yearly', 'closed', 'Complete'],
      ['R2', 'Add a second level transmitter', 'open', 'In progress'],
      ['9', 'Label the drains', 'open', undefined],
      ['', 'Review the drum drawing', 'open', undefined],
    ]);
    expect(missingFromLastStudy(filled)).toEqual([]);
    expect(fillFromLastStudyAction(filled)).toBeNull();
  });

  it('skips what is already there, by wording, and after a rewording by id', () => {
    const entries = study({ id: 'typed', kind: 'action', refCode: 'HAZ-3', summary: 'test PSV-200  yearly', status: 'open' });
    const filled = apply(entries, fillFromLastStudyAction(entries));
    expect(priorItemsOf(filled).map((p) => p.id)).toEqual(['typed', 'r2', 'r4', 'r3']);
    const reworded = apply(filled, editPriorAction(filled, { kind: 'action', id: 'r2' }, { title: 'Second transmitter on the drum' }));
    expect(missingFromLastStudy(reworded)).toEqual([]);
  });

  it('has nothing to add without a last study', () => {
    expect(fillFromLastStudyAction(toEntries([setting('prep', {})]))).toBeNull();
  });
});
