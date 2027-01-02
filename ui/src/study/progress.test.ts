import { describe, expect, it } from 'vitest';
import type { Column } from './columns';
import { setupOf, valueKey, type HazopSetup, type ProgressRule } from './hazop';
import { buildIndex, toEntries, type Entry, type Kind } from './model';
import { deviationState, isComplete, measureOf, notDoneLabel, progressOf, progressSentence, progressText, ruleOf } from './progress';

const entry = (id: string, kind: Kind, parent: string | null, position: number, more: Partial<Entry> = {}): Entry => ({
  id, kind, parent, item: null, position, text: id, detail: '', values: {}, ...more,
});
const column = (id: string, name: string, type: Column['type'] = 'text', choices: string[] = []): Column => ({
  id, name, type, choices: choices.map((c) => ({ id: c, name: c.toUpperCase() })), width: 'normal', hidden: false, builtin: false,
});
const REVIEW = column('review', 'Review', 'list', ['valid', 'changed']);
const MODIFIED = column('m1', 'Modified', 'list', ['yes', 'no']);

const setup = (own: Column[], progress?: ProgressRule, before: Column[] = []): HazopSetup => ({
  ...setupOf(new Map()),
  columns: [column('cause', 'Cause'), ...before, column('consequence', 'Consequence'), ...own],
  progress,
});
const byColumn = (id: string, done: string[] = []): ProgressRule => ({ by: 'column', column: id, done });

/** Two deviations: one cause with two consequences, and one cause with one. */
const study = (values: Record<string, Record<string, string>> = {}) => {
  const list = [
    entry('n', 'node', null, 0),
    entry('d1', 'deviation', 'n', 0),
    entry('d2', 'deviation', 'n', 1),
    entry('d3', 'deviation', 'n', 2),
    entry('c1', 'cause', 'd1', 0),
    entry('s1', 'scenario', 'c1', 0, { text: '' }),
    entry('s2', 'scenario', 'c1', 1, { text: '' }),
    entry('c2', 'cause', 'd2', 0),
    entry('s3', 'scenario', 'c2', 0, { text: '' }),
    // A stray Ctrl+Enter, which no count includes.
    entry('c3', 'cause', 'd2', 1, { text: '' }),
    entry('s4', 'scenario', 'c3', 0, { text: '' }),
  ].map((e) => ({ ...e, values: values[e.id] ?? {} }));
  const index = buildIndex(toEntries(list));
  return (measure: ReturnType<typeof measureOf>) => progressOf(index, index.childrenOf('n'), measure);
};
const answer = (col: string, value: string) => ({ [valueKey(col)]: value });

describe('what progress counts', () => {
  it('is causes until there is a Review column, and then that', () => {
    expect(measureOf(setup([]))).toEqual({ by: 'causes' });
    expect(measureOf(setup([MODIFIED]))).toEqual({ by: 'causes' });
    expect(measureOf(setup([MODIFIED, REVIEW]))).toMatchObject({ by: 'column', column: { id: 'review' }, done: null });
  });

  it('a freshly imported study has reviewed nothing', () => {
    const measure = measureOf(setup([REVIEW]));
    expect(progressText(study()(measure), measure)).toBe('0 of 3 reviewed');
  });

  it('is finished only when the last consequence has an answer', () => {
    const measure = measureOf(setup([REVIEW]));
    const some = study({ s1: answer('review', 'valid'), s3: answer('review', 'changed') })(measure);
    expect(some).toEqual({ done: 2, total: 3 });
    expect(isComplete(some)).toBe(false);
    const all = study({ s1: answer('review', 'valid'), s2: answer('review', 'valid'), s3: answer('review', 'changed') })(measure);
    expect(isComplete(all)).toBe(true);
    expect(isComplete({ done: 0, total: 0 })).toBe(false);
  });

  it('counts causes when the column is on the cause side', () => {
    const measure = measureOf(setup([], byColumn('m1'), [MODIFIED]));
    expect(study({ c1: answer('m1', 'yes') })(measure)).toEqual({ done: 1, total: 2 });
  });

  it('can count only some answers', () => {
    const measure = measureOf(setup([MODIFIED], byColumn('m1', ['yes'])));
    expect(study({ s1: answer('m1', 'yes'), s2: answer('m1', 'no') })(measure)).toEqual({ done: 1, total: 3 });
  });

  it('does not count an answer that the sheet shows as blank', () => {
    expect(study({ s1: answer('review', 'not-a-choice') })(measureOf(setup([REVIEW])))).toEqual({ done: 0, total: 3 });
  });

  it('falls back quietly when the column, or the answers, are deleted', () => {
    expect(measureOf(setup([], byColumn('m1')))).toEqual({ by: 'causes' });
    expect(measureOf(setup([REVIEW], byColumn('m1', ['yes'])))).toMatchObject({ column: { id: 'review' }, done: null });
    expect(measureOf(setup([MODIFIED], byColumn('m1', ['deleted'])))).toMatchObject({ column: { id: 'm1' }, done: null });
    expect(measureOf(setup([{ ...MODIFIED, type: 'text' }], byColumn('m1')))).toEqual({ by: 'causes' });
  });

  it('can be causes or nothing even where there is a Review column', () => {
    expect(measureOf(setup([REVIEW], { by: 'causes', column: '', done: [] }))).toEqual({ by: 'causes' });
    expect(measureOf(setup([REVIEW], { by: 'hidden', column: '', done: [] }))).toEqual({ by: 'hidden' });
  });

  it('by causes counts deviations that are done, and those marked as having none', () => {
    const marked = study({ d3: { 'dev.status': 'reviewed-none' } })({ by: 'causes' });
    expect(marked).toEqual({ done: 1, total: 3 }); // the causes have no consequence yet
    expect(progressText(marked, { by: 'causes' })).toBe('1 of 3 done');
  });

  it('a deviation is done when every cause has wording and a consequence', () => {
    const state = (rows: Entry[], mark = '') => {
      const d = entry('d', 'deviation', null, 0, { values: mark ? { 'dev.status': mark } : {} });
      return deviationState(buildIndex(toEntries([d, ...rows])), d);
    };
    const cause = (id: string, text: string, ...details: string[]) => [
      entry(id, 'cause', 'd', 0, { text }),
      ...details.map((detail, i) => entry(`${id}${i}`, 'scenario', id, i, { text: '', detail })),
    ];
    expect(state([])).toBe('not-started');
    expect(state(cause('a', '', ''))).toBe('not-started'); // a stray Ctrl+Enter
    expect(state(cause('a', 'Valve shuts', ''))).toBe('started');
    expect(state(cause('a', '', 'Drum overfills'))).toBe('started');
    expect(state(cause('a', 'Valve shuts', 'Drum overfills', ''))).toBe('done');
    expect(state([...cause('a', 'Valve shuts', 'Drum overfills'), ...cause('b', 'Pump stops', '')])).toBe('started');
    expect(state(cause('a', 'No credible causes identified', ''))).toBe('done');
    expect(state([], 'not-applicable')).toBe('done');
    expect(state([entry('old', 'scenario', 'd', 0, { text: 'Valve shuts', detail: 'Drum overfills' })])).toBe('done'); // a row from an older version
  });

  it('uses the column’s own name', () => {
    const named = (name: string) => measureOf(setup([{ ...MODIFIED, name }], byColumn('m1')));
    const count = { done: 1, total: 9 };
    expect(progressText(count, named('Modified'))).toBe('1 of 9 modified');
    expect(progressSentence(count, named('Update review'))).toBe('1 of 9 rows reviewed');
    expect(progressText(count, named('Status'))).toBe('1 of 9 with Status');
    const label = (name: string) => { const m = named(name); return m.by === 'column' && notDoneLabel(m); };
    expect(label('Review')).toBe('Not yet reviewed');
    expect(label('Status')).toBe('No Status yet');
  });

  it('turns back into the rule it came from', () => {
    expect(ruleOf(measureOf(setup([MODIFIED], byColumn('m1', ['yes']))))).toEqual(byColumn('m1', ['yes']));
    expect(ruleOf({ by: 'hidden' })).toEqual({ by: 'hidden', column: '', done: [] });
  });
});
