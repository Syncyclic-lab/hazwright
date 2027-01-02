import { describe, expect, test } from 'vitest';
import { applyBowtieEdit, type BowtieDiagram } from './bowtie';
import { bowtieFromRow, bowtieStart, keepAsDrawn, lossEventIn, rowOf, rowState, updateFromRow, type BowtieFrom } from './bowtie-row';
import { HAZOP_ID } from '../study/hazop';
import { KEY } from '../study/lopa';
import { buildIndex, type Entries, type Entry } from '../study/model';
import { entry, link, subrowStudy } from '../study/walk-fixture';

const ROW: BowtieFrom = { kind: 'scenario', id: 's1a' };
const make = (entries: Entries, from = ROW) => bowtieFromRow(entries, buildIndex(entries), from, { topEvent: 'Loss of containment', hazard: '' })!;
const now = (entries: Entries, d: BowtieDiagram) => rowOf(entries, buildIndex(entries), d)!;
const state = (entries: Entries, d: BowtieDiagram) => rowState(d, now(entries, d));
const update = (entries: Entries, d: BowtieDiagram) => updateFromRow(d, now(entries, d));
const titles = (d: BowtieDiagram) => d.threats[0]!.barriers.map((b) => b.title);
/** What a study file gives back, with the keys in the order Rust may write them. */
const stored = (d: BowtieDiagram): BowtieDiagram => {
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
  return JSON.parse(JSON.stringify(sorted(d)));
};
/** As made before rows were remembered. */
const old = (d: BowtieDiagram): BowtieDiagram => { const { source: _source, ...rest } = d; return stored(rest as BowtieDiagram); };
const withRecords = (...more: Entry[]) => subrowStudy(more);

describe('the first guesses for a new bowtie', () => {
  test('a loss event is read from the consequence', () => {
    expect(lossEventIn('Loss of containment with fire')).toBe('Loss of containment');
    expect(lossEventIn('Tank rupture and pool fire')).toBe('Loss of containment');
    expect(lossEventIn('Release of H2S to atmosphere')).toBe('Loss of containment');
    expect(lossEventIn('Runaway reaction in R-101')).toBe('Runaway reaction');
    expect(lossEventIn('Vessel overpressure')).toBe('Overpressure');
  });
  test('and left blank when it names none, or denies it', () => {
    for (const t of ['Pump seal damage', 'Relief valve lifts to flare', 'No loss of containment expected', 'Operability only, no significant leak', 'No flow', '']) expect(lossEventIn(t)).toBe('');
  });
  test('the top event is never the deviation, and the hazard never the node', () => {
    const entries = withRecords();
    expect(bowtieStart(entries, buildIndex(entries), ROW)).toEqual({ topEvent: '', hazard: '', cause: 'Level transmitter reads low', consequence: 'Drum overfills' });
  });
  test('the hazard comes from the material given for the node', () => {
    const field = (id: string, name: string) => ({ id, name, type: 'text', choices: [], width: 'normal', hidden: false, builtin: false });
    const entries = withRecords(
      entry(HAZOP_ID, 'setup', { detail: JSON.stringify({ nodeFields: [field('m0', 'Construction material'), field('m1', 'Material')] }) }),
      entry('n1', 'node', { text: 'Feed drum', values: { 'col.m0': 'Carbon steel', 'col.m1': 'Liquid propane' } }),
      entry('sheet', 'lopa', { values: { [KEY.from]: 's1a' } }),
    );
    expect(bowtieStart(entries, buildIndex(entries), ROW)!.hazard).toBe('Liquid propane');
    expect(bowtieStart(entries, buildIndex(entries), { kind: 'lopa', id: 'sheet' })!.hazard).toBe('Liquid propane');
  });
  test('blanks are allowed', () => {
    expect(make(withRecords()).hazard.title).toBe('');
  });
});

describe('a diagram whose row has changed', () => {
  test('is the same until the row changes, also after the file has been saved', () => {
    const entries = withRecords();
    expect(state(entries, make(entries))).toBe('same');
    expect(state(entries, stored(make(entries)))).toBe('same');
    expect(rowState(make(entries), null)).toBe('same');
  });

  test('takes new words, new barriers and removals, and nothing else', () => {
    const d = stored(make(withRecords()));
    const entries = withRecords(
      entry('c1', 'cause', { parent: 'd1', text: 'Level transmitter stuck' }),
      entry('s1a', 'scenario', { parent: 'c1', detail: 'Drum overfills to flare' }),
      entry('g1', 'safeguard', { text: 'Independent level trip' }),
      entry('g3', 'safeguard', { text: 'Operator round' }),
      link('k2', 'elsewhere', 'g2'),
      link('k9', 's1a', 'g3', 5),
    );
    expect(state(entries, d)).toBe('changed');
    const next = update(entries, d);
    expect(next.threats[0]!.title).toBe('Level transmitter stuck');
    expect(next.consequences[0]!.title).toBe('Drum overfills to flare');
    expect(titles(next)).toEqual(['Independent level trip', 'Operator round']);
    expect(next.threats[0]!.barriers.map((b) => b.barrierType)).toEqual(['sis', 'procedural']);
    expect(next.threats[0]!.barriers[0]!.id).toBe(d.threats[0]!.barriers[0]!.id);
    expect(next.topEvent.title).toBe('Loss of containment');
    expect(state(entries, stored(next))).toBe('same');
  });

  test('keeps what the user added, reworded, filled in or removed', () => {
    let data = { diagrams: [make(withRecords())] };
    const id = data.diagrams[0]!.id, t = data.diagrams[0]!.threats[0]!, [alarm, trip] = t.barriers;
    const on = { diagramId: id, side: 'preventive' as const, branchId: t.id };
    data = applyBowtieEdit(data, { change: 'updateThreat', diagramId: id, threatId: t.id, patch: { title: 'My threat', frequency: '0.1' } });
    data = applyBowtieEdit(data, { change: 'updateBarrier', ...on, barrierId: alarm!.id, patch: { effectiveness: 'effective', owner: 'Operations' } });
    data = applyBowtieEdit(data, { change: 'removeBarrier', ...on, barrierId: trip!.id });
    data = applyBowtieEdit(data, { change: 'addBarrier', ...on, barrier: { title: 'Mine' } });
    data = applyBowtieEdit(data, { change: 'addThreat', diagramId: id, threat: { title: 'Second threat' } });
    const entries = withRecords(
      entry('c1', 'cause', { parent: 'd1', text: 'Reworded cause' }),
      entry('s1a', 'scenario', { parent: 'c1', detail: 'New consequence' }),
      link('k1', 'elsewhere', 'g1'),
    );
    const next = update(entries, data.diagrams[0]!);
    expect(next.threats.map((x) => x.title)).toEqual(['My threat', 'Second threat']);
    expect(next.threats[0]!.frequency).toBe('0.1');
    // The alarm left the row, but the user had given it an owner. The trip they removed does not come back.
    expect(titles(next)).toEqual(['High level alarm', 'Mine']);
    expect(next.threats[0]!.barriers[0]).toMatchObject({ effectiveness: 'effective', owner: 'Operations' });
    expect(next.consequences[0]!.title).toBe('New consequence');
  });

  test('can be kept as it is, until the row changes again', () => {
    const d = make(withRecords());
    const once = withRecords(entry('s1a', 'scenario', { parent: 'c1', detail: 'Second wording' }));
    const kept = stored(keepAsDrawn(d, now(once, d)));
    expect(state(once, kept)).toBe('same');
    expect(kept.consequences[0]!.title).toBe('Drum overfills');
    const twice = withRecords(entry('s1a', 'scenario', { parent: 'c1', detail: 'Third wording' }));
    expect(state(twice, kept)).toBe('changed');
    expect(update(twice, kept).consequences[0]!.title).toBe('Third wording');
  });

  test('follows a LOPA sheet, its layers and their PFD', () => {
    const sheet = (pfd: string) => withRecords(
      entry('sheet', 'lopa', { detail: 'Pool fire', values: { [KEY.from]: 's1a', [KEY.event]: 'Loop fails', [KEY.frequency]: '0.1' } }),
      entry('lay1', 'layer', { parent: 'sheet', text: 'Level trip', values: { [KEY.pfd]: pfd } }),
    );
    const d = make(sheet('0.1'), { kind: 'lopa', id: 'sheet' });
    expect(d.linkedScenarioId).toBe('s1a');
    expect(state(sheet('0.1'), d)).toBe('same');
    expect(state(sheet('0.01'), d)).toBe('changed');
    expect(update(sheet('0.01'), d).threats[0]!.barriers[0]!.pfd).toBe('0.01');
  });
});

describe('a diagram from before rows were remembered', () => {
  const changed = () => withRecords(entry('c1', 'cause', { parent: 'd1', text: 'Reworded cause' }), link('k2', 'elsewhere', 'g2'));

  test('says nothing while its words match', () => {
    const entries = withRecords();
    expect(state(entries, old(make(entries)))).toBe('same');
  });
  test('asks when they differ, and only once whichever answer is given', () => {
    const d = old(make(withRecords())), entries = changed();
    expect(state(entries, d)).toBe('unsure');
    const kept = keepAsDrawn(d, now(entries, d));
    expect(state(entries, kept)).toBe('same');
    expect(kept.threats).toEqual(d.threats);
    const next = update(entries, d);
    expect(state(entries, next)).toBe('same');
    expect(next.threats[0]!.title).toBe('Reworded cause');
    expect(titles(next)).toEqual(['High level alarm']);
  });
  test('updating leaves what the row does not speak about', () => {
    const d = old(make(withRecords()));
    d.threats[0]!.frequency = '0.1';
    d.threats[0]!.barriers[0]!.pfd = '0.1';
    d.threats[0]!.barriers[0]!.effectiveness = 'degraded';
    d.threats[0]!.barriers.push({ id: 'mine', title: 'Mine', barrierType: 'engineered', effectiveness: 'unassessed', owner: '', degradationFactors: [] });
    const t = update(changed(), d).threats[0]!;
    expect(t.frequency).toBe('0.1');
    expect(t.barriers.map((b) => b.title)).toEqual(['High level alarm', 'Mine']);
    expect(t.barriers[0]).toMatchObject({ pfd: '0.1', effectiveness: 'degraded' });
  });
});
