import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import type { Action } from '../study/api';
import { toEntries, type Entries, type Entry } from '../study/model';
import { EMPTY, type ReportSetup, type Section } from '../study/report';
import { entry, link } from '../study/walk-fixture';
import { baselineOf, baselineTitle, changesSince, loadBaselineAction, packBaseline, removeBaselineAction } from './baseline';
import { makeDocx } from './export-docx';
import { makeInteractiveHtmlReport } from './export-html';
import { makeWorkbook } from './export-xlsx';
import { blocksOf, read } from './report-content';
import { changesIn } from './report-changes';
import { diffStudies, reviewCounts } from './revalidation-diff';
import { REVALIDATION_ID, revalidationOf, saveChangeLog } from './revalidation';

const TODAY = '2026-06-15';
const setting = (id: string, detail: unknown) => entry(id, 'setup', { detail: JSON.stringify(detail) });
const level = (id: string, name: string) => ({ id, code: id, name, description: '', byCategory: {}, perYear: null });
const matrix = {
  severities: [level('s1', 'Minor'), level('s2', 'Major')], likelihoods: [level('l1', 'Rare'), level('l2', 'Likely')],
  risks: [{ id: 'low', name: 'Low', color: '#22c55e', action: '' }, { id: 'high', name: 'High', color: '#ef4444', action: '' }],
  categories: [{ id: 'people', name: 'People' }], stages: [{ id: 'after', name: 'Residual risk' }],
  cells: [['low', 'low'], ['low', 'high']], severityOnRows: false, locked: false,
};
const column = (id: string, name: string, type = 'text', more = {}) => ({ id, name, type, choices: [], width: 'normal', hidden: false, builtin: false, ...more });
const builtin = ['cause', 'consequence', 'safeguards', 'recommendations'].map((id) => column(id, id, 'text', { builtin: true }));
const reviewColumn = column('review', 'Review', 'list', {
  choices: [['valid', 'Still valid'], ['changed', 'Changed'], ['gone', 'No longer applies'], ['new', 'New']].map(([id, name]) => ({ id, name, color: '#ffffff' })),
});
const hazop = (...extra: unknown[]) => setting('setup:hazop', { columns: [...builtin, ...extra], nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] });
const rated = (s: string, l: string) => ({ 'risk.after.l': l, 'risk.after.s.people': s });
const row = (id: string, deviation: string, position: number, cause: string, consequence: string, values: Record<string, string> = {}): Entry[] => [
  entry(`c-${id}`, 'cause', { parent: deviation, position, text: cause }),
  entry(`s-${id}`, 'scenario', { parent: `c-${id}`, detail: consequence, values }),
];
const node = (id: string, position: number, text: string, deviation = 'High level'): Entry[] => [
  entry(id, 'node', { position, text }), entry(`${id}-d`, 'deviation', { parent: id, text: deviation }),
];

/** The last study: two nodes, four rows. */
const last = (): Entry[] => [
  setting('setup:matrix', matrix), hazop(),
  setting('setup:report-details', { date: '2021-05-04' }),
  ...node('n1', 0, 'Feed drum'), ...node('n2', 1, 'Product cooler', 'High temperature'),
  ...row('a', 'n1-d', 0, 'LT-101 reads low', 'Drum overfills', rated('s1', 'l1')),
  ...row('b', 'n1-d', 1, 'Outlet valve sticks shut', 'Liquid reaches the flare', rated('s2', 'l2')),
  ...row('x', 'n2-d', 0, 'Cooling water lost', 'Product too hot'),
  ...row('y', 'n2-d', 1, 'Fan FA-300 trips', 'Product leaves warm'),
  entry('g1', 'safeguard', { text: 'PSV-200 relieves to flare' }), entry('g2', 'safeguard', { text: 'Operator round each shift' }),
  entry('r1', 'recommendation', { text: 'Test PSV-200 yearly', values: { 'col.status': 'Open' } }),
  entry('r2', 'recommendation', { text: 'Add a trip on the drum', values: { 'col.status': 'Open', 'col.dueDate': '2026-06-01' } }),
  link('k1', 's-a', 'g1'), link('k2', 's-a', 'g2', 1), link('k3', 's-a', 'r1', 2), link('k4', 's-b', 'r2'),
];

const change = (records: Entry[], changes: Record<string, Partial<Entry>>): Entry[] => records.map((r) => (changes[r.id] ? { ...r, ...changes[r.id] } : r));
/** This study: the same records, edited, with a Review column. */
const now = (): Entry[] => [
  ...change(last(), {
    'setup:hazop': hazop(reviewColumn, column('notes', 'Review notes')),
    's-a': { values: { ...rated('s2', 'l2'), 'col.review': 'changed', 'col.notes': 'The drum now runs fuller' } },
    's-b': { detail: 'Liquid reaches the flare header', values: { ...rated('s2', 'l2'), 'col.review': 'gone' } },
    's-x': { values: { 'col.review': 'valid' } },
    r1: { text: 'Test PSV-200 yearly', values: { 'col.status': 'Closed' } },
  }).filter((r) => r.id !== 'k2' && r.id !== 'c-y' && r.id !== 's-y'),
  ...row('z', 'n2-d', 2, 'Strainer plugs', 'Less cooling', { 'col.review': 'new' }),
  entry('g3', 'safeguard', { text: 'Low flow alarm on the water' }), link('k5', 's-z', 'g3'),
  entry('r3', 'recommendation', { text: 'Clean the strainer monthly' }), link('k6', 's-z', 'r3', 1),
];

const apply = (entries: Entries, action: Action): Entries => {
  const next = new Map(entries);
  const one = (a: Action) => {
    if (a.do === 'batch') a.actions.forEach(one);
    else if (a.do === 'setSection') next.set(`setup:${a.section}`, entry(`setup:${a.section}`, 'setup', { detail: a.json }));
  };
  one(action);
  return next;
};
const section = (more: Partial<Section> = {}): Section => ({ id: 'changes', kind: 'changes', title: 'Changes since last study', text: '', on: true, newPage: false, ...more });
const report = (more: Partial<Section> = {}, rest: Partial<ReportSetup> = {}) => setting('setup:report', { ...EMPTY, sections: [section(more)], ...rest });
const loaded = (more: Entry[] = [report()], records = now()) =>
  apply(toEntries([...records, ...more]), loadBaselineAction(toEntries(records), { label: '2021 study', records: last() }, TODAY));
const said = (entries: Entries) => JSON.stringify(blocksOf(entries, 'Cooler study', TODAY));
type TableBlock = Extract<ReturnType<typeof blocksOf>[number], { type: 'table' }>;
const tableRow = (entries: Entries, first: string, after = '') => {
  const blocks = blocksOf(entries, 'Cooler study', TODAY);
  const from = after ? blocks.findIndex((b) => b.type === 'heading' && b.text.startsWith(after)) : 0;
  for (const b of blocks.slice(from)) if (b.type === 'table') for (const r of (b as TableBlock).rows) { const words = r.cells.map((c) => c.runs.map((x) => x.text).join(' | ')); if (words[0] === first) return words.slice(1); }
  return undefined;
};

describe('the last study kept in this one', () => {
  test('compares the same after packing as the whole file does', () => {
    const packed = baselineOf(loaded())!;
    expect(packed).toMatchObject({ label: '2021 study', date: '2021-05-04', loadedAt: TODAY, nodeCount: 2, rowCount: 4 });
    expect(diffStudies(packed.records, now(), { today: TODAY })).toEqual(diffStudies(last(), now(), { today: TODAY }));
    expect(diffStudies(packed.records, last(), { today: TODAY }).summary).toMatchObject({ rowsUnchanged: 4, rowsModified: 0, safeguardsUnchanged: 2, recommendationsModified: 0 });
  });

  test('gives its name and date unless the team typed their own, and takes them along when removed', () => {
    const first = loaded();
    expect(revalidationOf(first).meta).toMatchObject({ baselineLabel: '2021 study', baselineDate: '2021-05-04' });
    const second = apply(first, loadBaselineAction(first, { label: '2016 study', records: last() }, TODAY));
    expect(baselineTitle(second, baselineOf(second)!).label).toBe('2016 study');
    const gone = apply(second, removeBaselineAction(second));
    expect(baselineOf(gone)).toBeNull();
    expect(changesSince(gone)).toBeNull();
    expect(revalidationOf(gone).meta).toMatchObject({ baselineLabel: '', baselineDate: '' });

    const typed = toEntries([...now(), setting(REVALIDATION_ID, { meta: { baselineLabel: 'Our five-year study' } })]);
    const kept = apply(typed, loadBaselineAction(typed, { label: '2021 study', records: last() }, TODAY));
    expect(baselineTitle(kept, baselineOf(kept)!).label).toBe('Our five-year study');
  });

  test('a file with no nodes is refused, and a damaged record reads as none', () => {
    expect(() => packBaseline({ label: 'Empty', records: [] }, TODAY)).toThrow('no nodes');
    for (const detail of ['{}', '', 'not json', '{"records":[]}']) expect(baselineOf(toEntries([entry('setup:baseline', 'setup', { detail })]))).toBeNull();
  });

  test('the comparison is worked out once for each state of the study', () => {
    const entries = loaded();
    expect(changesSince(entries, TODAY)).toBe(changesSince(entries, TODAY));
  });
});

describe('matching rows', () => {
  const only = (a: Entry[], b: Entry[]) => diffStudies(a, b, { today: TODAY });
  /** As an import makes it: the same words, every id new. */
  const fresh = (records: Entry[]): Entry[] => {
    const id = (x: string | null) => (x && !x.startsWith('setup:') ? `new-${x}` : x);
    return records.map((r) => ({ ...r, id: id(r.id)!, parent: id(r.parent), item: id(r.item) }));
  };

  test('the order and the numbers of rows and nodes do not matter', () => {
    const turned = fresh(last()).map((r) => (r.kind === 'cause' || r.kind === 'node' ? { ...r, position: 9 - r.position } : r));
    expect(only(last(), turned).summary).toMatchObject({ rowsUnchanged: 4, rowsAdded: 0, rowsRemoved: 0, rowsModified: 0, nodesUnchanged: 2, riskRatingsChanged: 0 });
  });

  test('a node put in front does not unpair the nodes after it', () => {
    const named = change(last(), { n1: { text: 'Node 1: Feed drum' }, n2: { text: 'Node 2: Product cooler' } });
    const later = [...change(fresh(last()), { 'new-n1': { text: 'Node 2: Feed drum', position: 1 }, 'new-n2': { text: 'Node 3: Product cooler', position: 2 } }), ...node('n0', 0, 'Node 1: Suction pot')];
    expect(only(named, later).summary).toMatchObject({ nodesAdded: 1, nodesRemoved: 0, rowsAdded: 0, rowsRemoved: 0 });
  });

  test('a row moved to another node is one moved row', () => {
    for (const make of [(r: Entry[]) => r, fresh]) {
      const moved = make(change(last(), { 'c-b': { parent: 'n2-d', position: 5 } }));
      const diff = only(last(), moved);
      expect(diff.summary).toMatchObject({ rowsAdded: 0, rowsRemoved: 0, rowsModified: 1 });
      expect(diff.rows.find((r) => r.status === 'modified')!.changes).toEqual([{ field: 'Moved', before: 'Feed drum › High level', after: 'Product cooler › High temperature' }]);
    }
  });

  test('a reworded row is changed, and one that names another tag is a different row', () => {
    const words = (text: string) => only(last(), change(fresh(last()), { 'new-c-a': { text } })).summary;
    expect(words('LT-101 reads too low')).toMatchObject({ rowsModified: 1, rowsAdded: 0, rowsRemoved: 0 });
    expect(only([...node('n1', 0, 'Drum'), ...row('p', 'n1-d', 0, 'LT-101 reads low', 'Drum overfills')], fresh([...node('n1', 0, 'Drum'), ...row('p', 'n1-d', 0, 'LT-102 reads low', 'Drum overfills')])).summary)
      .toMatchObject({ rowsModified: 0, rowsAdded: 1, rowsRemoved: 1 });
  });

  test('one cause wording in two rows pairs each with its own consequence', () => {
    const twice = (first: string, second: string) => [...node('n1', 0, 'Drum'), ...row('p', 'n1-d', 0, 'Valve shuts', first), ...row('q', 'n1-d', 1, 'Valve shuts', second)];
    expect(only(twice('Pump runs dry', 'Drum overfills'), fresh(twice('Drum overfills', 'Pump runs dry'))).summary).toMatchObject({ rowsUnchanged: 2, rowsModified: 0 });
  });

  test('a column is compared only when both studies have it', () => {
    const own = (records: Entry[], name: string, value: string) => change(records, { 'setup:hazop': hazop(column('drawing', name)), 's-a': { values: { ...rated('s1', 'l1'), 'col.drawing': value } } });
    expect(only(last(), own(last(), 'Drawing', 'D-10')).summary.rowsModified).toBe(0);
    expect(only(own(last(), 'Drawing', 'D-10'), own(last(), 'Drawing', 'D-11')).rows.find((r) => r.status === 'modified')!.changes).toEqual([{ field: 'Drawing', before: 'D-10', after: 'D-11' }]);
  });

  test('a reworded safeguard is one change, and a recommendation closed last time is not news', () => {
    const before = change(last(), { r1: { values: { 'col.status': 'Closed' } } });
    const diff = only(before, change(before, { g1: { text: 'PSV-200 relieves to the flare header' } }));
    expect(diff.summary).toMatchObject({ safeguardsModified: 1, safeguardsAdded: 0, safeguardsRemoved: 0, recommendationsClosed: 0, recommendationsAlreadyClosed: 1 });
  });
});

describe('the section "Changes since last study"', () => {
  test('is left out when no last study is loaded', () => {
    expect(said(toEntries([...now(), report()]))).not.toContain('Changes since last study');
  });

  test('says what it compares with and counts each sort of change', () => {
    const entries = loaded();
    expect(said(entries)).toContain('Compared with 2021 study, 2021-05-04 (4 rows). Compared on 2026-06-15.');
    expect(tableRow(entries, 'Nodes')).toEqual(['0', '0', '2', '0']);
    expect(tableRow(entries, 'Rows (one for each consequence)')).toEqual(['1', '1', '2', '1']);
    expect(tableRow(entries, 'Safeguards, counted on each row')).toEqual(['1', '1', '0', '1']);
    expect(tableRow(entries, 'Recommendations')).toEqual(['1', '0', '1', '1']);
    expect(tableRow(entries, 'Risk ratings changed')).toEqual(['1']);
    expect(tableRow(entries, 'Recommendations closed since the last study')).toEqual(['1']);
    expect(tableRow(entries, 'Recommendations overdue, new ones included')).toEqual(['1']);
  });

  test('tells each node\'s changes: before and now, new, gone, ratings, recommendations', () => {
    const made = said(loaded());
    for (const words of ['Changes in Node 1: Feed drum', 'Changed rows (1)', 'Safeguard removed', 'Operator round each shift', 'Rows removed or no longer applying (1)', 'The drum now runs fuller',
      'Risk ratings changed (1)', 'Increased', 'New rows (1)', 'Strainer plugs', 'Low flow alarm on the water', 'Fan FA-300 trips', 'Not in this study', 'Open → Closed', 'Still open, 14 days overdue', 'Clean the strainer monthly'])
      expect(made, words).toContain(words);
  });

  test('counts the Review answers for each node, and has no Review column when the study has none', () => {
    const entries = loaded(), head = 'What the team marked';
    expect(tableRow(entries, 'Node 1: Feed drum', head)).toEqual(['0', '1', '1', '0', '0']);
    expect(tableRow(entries, 'Node 2: Product cooler', head)).toEqual(['1', '0', '0', '1', '0']);
    expect(tableRow(entries, 'All nodes', head)).toEqual(['1', '1', '1', '1', '0']);
    const diff = changesSince(entries, TODAY)!;
    expect(reviewCounts(diff.rows, diff.review!.choices)).toEqual({ counts: [1, 1, 1, 1], blank: 0 });

    const without = loaded([report()], change(now(), { 'setup:hazop': hazop() }));
    expect(said(without)).not.toContain(head);
    expect(said(without)).toContain('Changed rows (2)');
  });

  test('counts only stops after the counts', () => {
    const made = said(loaded([report({ depth: 'summary' })]));
    expect(made).toContain('Rows changed in each node');
    expect(made).not.toContain('Strainer plugs');
  });

  test('covers only the nodes in the report, counts as well', () => {
    const entries = loaded([report(), setting('setup:report-details', { 'node:n1': 'out' })], now().filter((r) => r.id !== 'setup:report-details'));
    const made = said(entries);
    expect(made).toContain('the 1 of 2 nodes that are in this report');
    expect(made).not.toContain('Drum overfills');
    expect(tableRow(entries, 'Rows (one for each consequence)')).toEqual(['1', '1', '0', '1']);
    expect(tableRow(entries, 'Risk ratings changed')).toEqual(['0']);
    expect(tableRow(entries, 'Recommendations')).toEqual(['1', '0', '0', '0']);
    expect(changesIn(read(entries, 'Cooler study', TODAY))!.diff.nodes).toHaveLength(1);
  });

  test('a study that did not change says so', () => {
    const closed = last().filter((r) => r.kind !== 'recommendation' && r.item !== 'r1' && r.item !== 'r2');
    const entries = apply(toEntries([...closed, report()]), loadBaselineAction(toEntries(closed), { label: '2021 study', records: closed }, TODAY));
    expect(said(entries)).toContain('Nothing has changed since the last study.');
  });

  test('is in the Word file, the web page and the workbook', () => {
    const entries = loaded();
    const xml = strFromU8(unzipSync(makeDocx(entries, 'Cooler study', TODAY))['word/document.xml']!);
    const faults: string[] = [];
    new DOMParser({ onError: (_, m) => faults.push(m) }).parseFromString(xml, 'application/xml');
    expect(faults).toEqual([]);
    for (const words of ['Changes since last study', 'Strainer plugs', 'The drum now runs fuller']) expect(xml).toContain(words);
    expect(makeInteractiveHtmlReport(entries, 'Cooler study', TODAY)).toContain('Operator round each shift');
    const book = unzipSync(makeWorkbook(entries, 'Cooler study', TODAY));
    expect(strFromU8(book['xl/workbook.xml']!)).toContain('name="Changes"');
    expect(strFromU8(unzipSync(makeWorkbook(toEntries([...now(), report()]), 'Cooler study', TODAY))['xl/workbook.xml']!)).not.toContain('name="Changes"');
  });
});

describe('saving the change log', () => {
  test('asks where, saves there and says where', async () => {
    const pickExportFile = vi.fn(async () => '/reports/Cooler A-B change log.md'), saveBytes = vi.fn(async (_: string, __: Uint8Array) => {});
    expect(await saveChangeLog({ pickExportFile, saveBytes }, 'Cooler A/B', '# Log')).toBe('Saved the change log to /reports/Cooler A-B change log.md.');
    expect(pickExportFile).toHaveBeenCalledWith('Cooler A B change log.md', 'Markdown', 'md');
    expect(new TextDecoder().decode(saveBytes.mock.calls[0]![1])).toBe('# Log');
  });
  test('saves and says nothing when the question is closed, and passes a failed save on', async () => {
    const saveBytes = vi.fn(async () => { throw new Error('The disk is full.'); });
    expect(await saveChangeLog({ pickExportFile: async () => null, saveBytes }, 'Cooler', '')).toBeNull();
    expect(saveBytes).not.toHaveBeenCalled();
    await expect(saveChangeLog({ pickExportFile: async () => '/x.md', saveBytes }, 'Cooler', '')).rejects.toThrow('The disk is full.');
  });
});
