// The last study, kept inside this one (`setup:baseline`) so that the change log is there
// whenever the study is opened, reported or sent to someone.
//
// Only what the comparison reads is kept: nodes, deviations, causes, consequences, safeguards
// and recommendations, the matrix and the column names. Drawings, LOPA sheets and history stay
// behind. Parents and links are written as places in the list and not as ids, which makes the
// snapshot about half the size of the records. It has a record of its own, written only when
// it is loaded or removed, so an edit to the study never writes it again.
import type { Action } from '../study/api';
import { buildIndex, toEntries, type Entries, type Entry, type Kind, type StudyRecord } from '../study/model';
import { walkScenarios } from '../study/study-walk';
import { revalidationOf, serializeRevalidationData, updateRevalidationMeta } from './revalidation';
import { diffStudies, parseIsoDate, type RevalidationDiff } from './revalidation-diff';

export const BASELINE_ID = 'setup:baseline';

/** What was loaded: a whole study read from a file. */
export type LoadedStudy = { label: string; records: StudyRecord[] };
export type Baseline = {
  label: string;
  /** The last study's own date, as far as it gives one. ISO, or ''. */
  date: string;
  /** The day it was loaded into this study. */
  loadedAt: string;
  nodeCount: number;
  /** Rows of the worksheet: one for each consequence. */
  rowCount: number;
  records: StudyRecord[];
};

/** kind, id, place of the parent (-1 for none), text, detail, values, places of the linked items. */
type Packed = [Kind, string, number, string, string, Record<string, string>?, number[]?];
type Snapshot = { version: 1; label: string; date: string; loadedAt: string; nodes: number; rows: number; records: Packed[] };

const ITEMS: Kind[] = ['safeguard', 'recommendation'];
const TREE: Kind[] = ['node', 'deviation', 'cause', 'scenario'];
const words = (value: unknown) => (typeof value === 'string' ? value : '');

const inJson = (record: StudyRecord | undefined): Record<string, unknown> => {
  try { const v: unknown = JSON.parse(record?.detail ?? ''); return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}; } catch { return {}; }
};

/** The day the last study was finished: its own revalidation date, or else the date on its cover. */
function dateOf(records: StudyRecord[]): string {
  const find = (id: string) => inJson(records.find((r) => r.id === id));
  const meta = find('setup:revalidation').meta as Record<string, unknown> | undefined;
  return parseIsoDate(words(meta?.revalidationDate)) ?? parseIsoDate(words(find('setup:report-details').date)) ?? '';
}

export function packBaseline(loaded: LoadedStudy, today: string): string {
  const entry = (r: StudyRecord): Entry => ({ ...r, parent: r.parent ?? null, item: r.item ?? null, position: r.position ?? 0, text: words(r.text), detail: words(r.detail), values: r.values ?? {} });
  const all = loaded.records.filter((r) => r && typeof r.id === 'string').map(entry);
  const entries = toEntries(all), index = buildIndex(entries), rowCount = walkScenarios(entries, index).length;
  if (!index.nodes.length) throw new Error('That file holds no nodes, so there is nothing to compare with.');

  const places = new Map<string, number>(), records: Packed[] = [];
  const add = (r: Entry, more: { detail?: string; items?: number[] } = {}) => {
    places.set(r.id, records.length);
    const packed: Packed = [r.kind, r.id, r.parent ? (places.get(r.parent) ?? -1) : -1, r.text, more.detail ?? r.detail];
    const values = Object.fromEntries(Object.entries(r.values).filter(([, v]) => typeof v === 'string' && v.trim()));
    if (Object.keys(values).length || more.items?.length) packed.push(values);
    if (more.items?.length) packed.push(more.items);
    records.push(packed);
  };
  const matrix = entries.get('setup:matrix'), hazop = entries.get('setup:hazop');
  if (matrix) add(matrix);
  if (hazop) { const { columns = [], nodeFields = [] } = inJson(hazop); add(hazop, { detail: JSON.stringify({ columns, nodeFields }) }); }
  for (const r of all) if (ITEMS.includes(r.kind)) add(r);
  const walk = (r: Entry) => {
    const below = index.childrenOf(r.id);
    add(r, { items: below.flatMap((k) => (k.item && places.has(k.item) ? [places.get(k.item)!] : [])) });
    for (const child of below) if (TREE.includes(child.kind)) walk(child);
  };
  index.nodes.forEach(walk);
  return JSON.stringify({ version: 1, label: loaded.label, date: dateOf(all), loadedAt: today, nodes: index.nodes.length, rows: rowCount, records } satisfies Snapshot);
}

function unpack(json: string): Baseline | null {
  const snap = JSON.parse(json) as Partial<Snapshot>;
  if (!Array.isArray(snap.records) || !snap.records.length) return null;
  const packed = snap.records, records: StudyRecord[] = [];
  packed.forEach(([kind, id, parent, text, detail, values, items], i) => {
    records.push({ id, kind, parent: packed[parent]?.[1] ?? null, item: null, position: i, text, detail, values: values ?? {} });
    items?.forEach((place, n) => {
      const item = packed[place]?.[1];
      if (item) records.push({ id: `${id}>${n}`, kind: 'link', parent: id, item, position: n, text: '', detail: '', values: {} });
    });
  });
  return { label: words(snap.label), date: words(snap.date), loadedAt: words(snap.loadedAt), nodeCount: snap.nodes ?? 0, rowCount: snap.rows ?? 0, records };
}

const read = new WeakMap<Entry, Baseline | null>();
/** The last study, or null when none was loaded. */
export function baselineOf(entries: Entries): Baseline | null {
  const entry = entries.get(BASELINE_ID);
  if (!entry) return null;
  let found = read.get(entry);
  if (found === undefined) {
    try { found = unpack(entry.detail); } catch { found = null; }
    read.set(entry, found);
  }
  return found;
}

/** The name and date to print: what the team typed on the Revalidation screen, or else the file's own. */
export function baselineTitle(entries: Entries, baseline: Baseline): { label: string; date: string } {
  const { meta } = revalidationOf(entries);
  return { label: meta.baselineLabel.trim() || baseline.label || 'Last study', date: meta.baselineDate.trim() || baseline.date };
}

/** Keeps a last study in this one, in one step. A name or date the team typed over is left as it is. */
export function loadBaselineAction(entries: Entries, loaded: LoadedStudy, today: string): Action {
  const before = baselineOf(entries), rev = revalidationOf(entries), json = packBaseline(loaded, today);
  const date = (JSON.parse(json) as Snapshot).date;
  const follows = (typed: string, was: string | undefined) => !typed.trim() || typed === was;
  const meta = {
    ...(follows(rev.meta.baselineLabel, before?.label) ? { baselineLabel: loaded.label } : {}),
    ...(follows(rev.meta.baselineDate, before?.date) ? { baselineDate: date } : {}),
  };
  return {
    do: 'batch', label: before ? 'replace last study' : 'load last study',
    actions: [
      { do: 'setSection', section: 'baseline', json },
      { do: 'setSection', section: 'revalidation', json: serializeRevalidationData(updateRevalidationMeta(rev, meta)) },
    ],
  };
}

/** Takes the last study out again, with the name and date that came from it. */
export function removeBaselineAction(entries: Entries): Action {
  const before = baselineOf(entries), rev = revalidationOf(entries);
  const meta = {
    ...(before && rev.meta.baselineLabel === before.label ? { baselineLabel: '' } : {}),
    ...(before && rev.meta.baselineDate === before.date ? { baselineDate: '' } : {}),
  };
  return {
    do: 'batch', label: 'remove last study',
    actions: [
      { do: 'setSection', section: 'baseline', json: '{}' },
      { do: 'setSection', section: 'revalidation', json: serializeRevalidationData(updateRevalidationMeta(rev, meta)) },
    ],
  };
}

const compared = new WeakMap<Entries, { today: string; diff: RevalidationDiff }>();
/** The comparison with the last study, worked out once for each state of this study. */
export function changesSince(entries: Entries, today = ''): RevalidationDiff | null {
  const baseline = baselineOf(entries);
  if (!baseline) return null;
  const hit = compared.get(entries);
  if (hit?.today === today) return hit.diff;
  const diff = diffStudies(baseline.records, [...entries.values()], { today });
  compared.set(entries, { today, diff });
  return diff;
}
