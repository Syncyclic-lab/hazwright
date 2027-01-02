import { describe, expect, it } from 'vitest';
import type { Action } from '../study/api';
import { setupOf } from '../study/hazop';
import { buildIndex, toEntries, type Entries, type Entry } from '../study/model';
import { readPrepNodeValue } from '../study/node-fields';
import { addToBox, boxHas, drawingRegister, nodesWithDrawing, pidEditAction, removalQuestion } from './drawing-links';
import { emptyPidStudio, newPidDocument, PID_ID, pidStudioOf, type PidDocument, type PidEdit, type PidMarkup, type PidPhaPin, type PidStudioData } from './pid-studio';

const entry = (id: string, kind: Entry['kind'], over: Partial<Entry> = {}): Entry => ({ id, kind, parent: null, item: null, position: 0, text: id, detail: '', values: {}, ...over });
const box = { id: 'drawing', name: 'P&ID', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false };
const study = (pid: Partial<PidStudioData> = {}, fields: unknown[] = [box], values: Record<string, string> = {}): Entries =>
  toEntries([
    entry('n1', 'node', { text: 'Feed drum', values }), entry('n2', 'node', { text: 'Reactor', position: 1 }),
    entry('setup:hazop', 'setup', { detail: JSON.stringify({ columns: [], nodeFields: fields, nodeTypes: [] }) }),
    entry(PID_ID, 'setup', { detail: JSON.stringify({ ...emptyPidStudio(), ...pid }) }),
  ]);

/** What Rust does with the few actions these edits make. */
function apply(entries: Entries, action: Action): Entries {
  const next = new Map(entries);
  const put = (id: string, over: Partial<Entry>) => next.set(id, { ...next.get(id)!, ...over });
  for (const a of action.do === 'batch' ? action.actions : [action]) {
    if (a.do === 'setSection') put(PID_ID, { detail: a.json });
    else if (a.do === 'setValues') put(a.id, { values: { ...next.get(a.id)!.values, ...a.values } });
    else if (a.do === 'hazop' && a.edit.change === 'nodeFields') put('setup:hazop', { detail: JSON.stringify({ ...setupOf(next), nodeFields: a.edit.fields }) });
    else throw new Error(`unexpected ${a.do}`);
  }
  return next;
}
const run = (entries: Entries, ...edits: PidEdit[]) => edits.reduce((e, edit) => apply(e, pidEditAction(e, edit)), entries);

const doc = (id: string, name: string, pageCount = 1, drawingNumbers?: Record<number, string>): PidDocument => ({ ...newPidDocument(name, pageCount, { drawingNumbers }), id });
const add = (document: PidDocument): PidEdit => ({ change: 'addDocument', document });
const markup = (id: string, docId: string, page: number, nodeId?: string): PidMarkup => ({ id, docId, page, kind: 'node-highlight', nodeId, color: '#000', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], layer: 'nodes' });
const highlight = (id: string, docId: string, page: number, nodeId: string): PidEdit => ({ change: 'addMarkup', markup: markup(id, docId, page, nodeId) });
const pin = (id: string, docId: string, page: number, nodeId: string): PidPhaPin => ({ id, docId, page, x: 0.5, y: 0.5, pinMode: 'cause', nodeId, deviationId: 'd', scenarioId: 's', label: 'C-1' });

const register = (e: Entries) => drawingRegister(e, pidStudioOf(e)).map((d) => [d.number, d.nodeIds.join()]);
const words = (e: Entries, id = 'n1') => readPrepNodeValue(e.get(id)!, setupOf(e), 'drawing');

describe('uploading a PDF', () => {
  it('adds each drawing number found in it, or the file name without .pdf', () => {
    expect(register(run(study(), add(doc('a', 'set.pdf', 3, { 1: 'D-1', 2: 'D-2', 3: 'D-2' }))))).toEqual([['D-1', ''], ['D-2', '']]);
    expect(register(run(study(), add(doc('a', 'PID-100.PDF'))))).toEqual([['PID-100', '']]);
  });

  it('never adds a drawing twice, and keeps what the user typed about it', () => {
    const typed = { id: 'x', number: 'pid-100', title: 'Feed', revision: 'B', date: '', nodeIds: ['n2'] };
    const e = run(study({ drawings: [typed] }), add(doc('a', 'PID-100.pdf')), add(doc('b', 'scan.pdf', 1, { 1: 'PID-100' })));
    expect(pidStudioOf(e).drawings).toEqual([typed]);
  });
});

describe('marking a node', () => {
  it('links the drawing and adds its number to the words in the node’s box, in one action', () => {
    const start = run(study({}, [box], { 'col.drawing': 'PFD-7 rev 2' }), add(doc('a', 'set.pdf', 2, { 1: 'D-1', 2: 'D-2' })));
    const action = pidEditAction(start, highlight('m', 'a', 2, 'n1'));
    expect(action).toMatchObject({ do: 'batch', label: 'mark P&ID' });
    const e = run(apply(start, action), { change: 'addPin', pin: pin('p', 'a', 1, 'n1') }, highlight('m2', 'a', 2, 'n1'));
    expect(register(e)).toEqual([['D-1', 'n1'], ['D-2', 'n1']]);
    expect(words(e)).toBe('PFD-7 rev 2, D-2, D-1');
  });

  it('gives the study a P&ID box when it has none, and moves an older Prep value into it', () => {
    const e = run(study({}, [], { 'prep.pids': 'OLD-1' }), add(doc('a', 'D-1.pdf')), highlight('m', 'a', 1, 'n1'));
    expect(setupOf(e).nodeFields.map((f) => f.name)).toEqual(['P&ID Drawings']);
    expect(e.get('n1')!.values).toEqual({ 'col.drawing': 'OLD-1, D-1', 'prep.pids': '' });
  });

  it('leaves a pick-list box alone', () => {
    const e = run(study({}, [{ ...box, type: 'list' }]), add(doc('a', 'D-1.pdf')), highlight('m', 'a', 1, 'n1'));
    expect(words(e)).toBe('');
    expect(register(e)).toEqual([['D-1', 'n1']]);
  });

  it('ticking a node in the register writes the number too', () => {
    const start = run(study(), add(doc('a', 'D-1.pdf')));
    const e = run(start, { change: 'drawing', edit: { change: 'setDrawingNode', drawingId: pidStudioOf(start).drawings![0]!.id, nodeId: 'n2', linked: true } });
    expect(words(e, 'n2')).toBe('D-1');
  });
});

describe('a study from before PDFs were listed', () => {
  const old = () => study({ documents: [doc('a', 'set.pdf', 2, { 1: 'D-1' }), doc('b', 'Flare.pdf')], markups: [markup('m', 'a', 1, 'n1'), markup('gone', 'a', 1, 'deleted')], pins: [pin('p', 'b', 1, 'n2')] });

  it('shows them without changing the file, and keeps them under the same ids once saved', () => {
    const e = old(), shown = drawingRegister(e, pidStudioOf(e));
    expect(shown.map((d) => [d.number, d.nodeIds])).toEqual([['D-1', ['n1']], ['Flare', ['n2']]]);
    const saved = run(e, { change: 'drawing', edit: { change: 'updateDrawing', id: shown[1]!.id, patch: { revision: 'C' } } });
    expect(pidStudioOf(saved).drawings).toEqual([shown[0], { ...shown[1], revision: 'C' }]);
  });

  it('a drawing the user removed or unticked does not come back by itself', () => {
    const e = old(), [first, second] = drawingRegister(e, pidStudioOf(e));
    const next = run(e, { change: 'drawing', edit: { change: 'removeDrawing', id: first!.id } }, { change: 'drawing', edit: { change: 'setDrawingNode', drawingId: second!.id, nodeId: 'n2', linked: false } }, { change: 'setDrawingNumber', id: 'b', page: 1, number: 'Flare' });
    expect(register(next)).toEqual([['Flare', '']]);
  });
});

describe('changing a number', () => {
  it('a rename in the register goes to the page and to the words Hazwright wrote, not to typed ones', () => {
    const start = run(study({}, [box], { 'col.drawing': 'scan1 old' }), add(doc('a', 'scan1.pdf')), highlight('m', 'a', 1, 'n1'), highlight('m2', 'a', 1, 'n2'));
    const e = run(start, { change: 'drawing', edit: { change: 'updateDrawing', id: pidStudioOf(start).drawings![0]!.id, patch: { number: 'PID-7' } } }, highlight('m3', 'a', 1, 'n2'));
    expect(register(e)).toEqual([['PID-7', 'n1,n2']]);
    expect(pidStudioOf(e).documents[0]!.drawingNumbers).toEqual({ 1: 'PID-7' });
    expect([words(e), words(e, 'n2')]).toEqual(['scan1 old', 'PID-7']);
  });

  it('typing the page numbers of a PDF one by one replaces the file name, each node going with its page', () => {
    let e = run(study(), add(doc('a', 'set.pdf', 2)), highlight('m1', 'a', 1, 'n1'), highlight('m2', 'a', 2, 'n2'));
    expect(register(e)).toEqual([['set', 'n1,n2']]);
    e = run(e, { change: 'setDrawingNumber', id: 'a', page: 1, number: 'D-1' });
    expect(register(e)).toEqual([['set', 'n2'], ['D-1', 'n1']]);
    e = run(e, { change: 'setDrawingNumber', id: 'a', page: 2, number: 'D-2' });
    expect(register(e)).toEqual([['D-2', 'n2'], ['D-1', 'n1']]);
    expect([words(e), words(e, 'n2')]).toEqual(['D-1', 'D-2']);
  });

  it('numbers read all at once end the same way', () => {
    const e = run(study(), add(doc('a', 'set.pdf', 2)), highlight('m1', 'a', 1, 'n1'), highlight('m2', 'a', 2, 'n2'), { change: 'fillDrawingNumbers', id: 'a', numbers: { 1: 'D-1', 2: 'D-2' } });
    expect(register(e)).toEqual([['D-2', 'n2'], ['D-1', 'n1']]);
  });

  it('a page renumbered to a drawing that is listed joins it, and typed details are kept', () => {
    const start = run(study(), add(doc('a', 'set.pdf', 2, { 1: 'D-1', 2: 'D-Z' })), highlight('m', 'a', 2, 'n1'), highlight('m1', 'a', 1, 'n1'));
    expect(words(start)).toBe('D-Z, D-1');
    const joined = run(start, { change: 'setDrawingNumber', id: 'a', page: 2, number: 'D-1' });
    expect(register(joined)).toEqual([['D-1', 'n1']]);
    expect(words(joined)).toBe('D-1');
    const z = pidStudioOf(start).drawings![1]!.id;
    const kept = run(start, { change: 'drawing', edit: { change: 'updateDrawing', id: z, patch: { title: 'Typed' } } }, { change: 'setDrawingNumber', id: 'a', page: 2, number: 'D-1' });
    expect(register(kept)).toEqual([['D-1', 'n1'], ['D-Z', '']]);
  });
});

describe('taking things away', () => {
  it('removing a PDF or a mark keeps the register and the boxes', () => {
    const e = run(study(), add(doc('a', 'D-1.pdf')), highlight('m', 'a', 1, 'n1'));
    for (const edit of [{ change: 'removeMarkup', id: 'm' }, { change: 'removeDocument', id: 'a' }] as PidEdit[]) {
      const next = run(e, edit);
      expect(register(next)).toEqual([['D-1', 'n1']]);
      expect(words(next)).toBe('D-1');
    }
  });

  it('asks about a PDF and about the last mark of a node, and says what stays', () => {
    const e = run(study(), add(doc('a', 'D-1.pdf')), highlight('m', 'a', 1, 'n1'));
    const ask = (on: Entries, edit: PidEdit) => removalQuestion(on, pidStudioOf(on), edit);
    expect(ask(e, { change: 'removeDocument', id: 'a' })!.goes).toContain('1 mark');
    expect(ask(e, { change: 'removeMarkup', id: 'm' })!.stays).toContain('D-1 stays in the register');
    expect(ask(run(e, highlight('m2', 'a', 1, 'n1')), { change: 'removeMarkup', id: 'm' })).toBeNull();
  });
});

it('a node counts as covered by the register, a mark or the words in its box', () => {
  const count = (e: Entries) => [...nodesWithDrawing(e, buildIndex(e).nodes, pidStudioOf(e), setupOf(e))];
  expect(count(study())).toEqual([]);
  expect(count(study({ markups: [markup('m', 'a', 1, 'n2')] }, [box], { 'col.drawing': 'PID-9' }))).toEqual(['n1', 'n2']);
  expect(count(study({ drawings: [{ id: 'd', number: 'D', title: '', revision: '', date: '', nodeIds: ['n2'] }] }))).toEqual(['n2']);
});

it('finds a number only as a whole word', () => {
  expect(['PID-10 rev C', 'see pid-10.pdf', '(PID-10), PID-11'].every((t) => boxHas(t, 'PID-10'))).toBe(true);
  expect(['PID-101', 'PID-10-A', 'X-PID-10', ''].some((t) => boxHas(t, 'PID-10'))).toBe(false);
  expect(addToBox('PID-101', 'PID-10')).toBe('PID-101, PID-10');
});
