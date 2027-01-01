// The last study, kept inside this one (`setup:baseline`) so that the change log is there
// whenever the study is opened, reported or sent to someone.
//
// Only what the comparison reads is kept: nodes, deviations, causes, consequences, safeguards
// and recommendations, the matrix and the column names. Drawings, LOPA sheets and history stay
// behind. Parents and links are written as places in the list and not as ids, which makes the
// snapshot about half the size of the records. It has a record of its own, written only when
// it is loaded or removed, so an edit to the study never writes it again.
import type { Entries, Entry, Kind, StudyRecord } from './model';

export const BASELINE_ID = 'setup:baseline';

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
export type Packed = [Kind, string, number, string, string, Record<string, string>?, number[]?];
export type Snapshot = { version: 1; label: string; date: string; loadedAt: string; nodes: number; rows: number; records: Packed[] };

const words = (value: unknown) => (typeof value === 'string' ? value : '');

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
