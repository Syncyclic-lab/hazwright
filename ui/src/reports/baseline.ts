// Loads, replaces, removes and compares the last study. Reading it back is in study/baseline.ts,
// because Prep work reads it too.
import type { Action } from '../study/api';
import { buildIndex, toEntries, type Entries, type Entry, type Kind, type StudyRecord } from '../study/model';
import { walkScenarios } from '../study/study-walk';
import { baselineOf, type Baseline, type Packed, type Snapshot } from '../study/baseline';
import { revalidationOf, serializeRevalidationData, updateRevalidationMeta } from './revalidation';
import { diffStudies, parseIsoDate, type RevalidationDiff } from './revalidation-diff';

export { BASELINE_ID, baselineOf, type Baseline } from '../study/baseline';

/** What was loaded: a whole study read from a file. */
export type LoadedStudy = { label: string; records: StudyRecord[] };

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
