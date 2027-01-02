// What the team brings to the study from before it: recommendations of the last PHA, incidents,
// and changes (MOCs) since then. One list of each kind, which Prep work, the Revalidation screen
// and the report all read and change through this file.
//
// Recommendations and incidents are kept in `setup:prep`, and MOCs in `setup:revalidation`.
// Prep work used to keep MOCs of its own in `setup:prep`. Those are still read, as part of the
// one MOC list, and the first change to that list moves them over in the same step.
import type { Action } from './api';
import { baselineOf, type Baseline } from './baseline';
import { newId } from './columns';
import { buildIndex, linkedItems, sameWording, toEntries, type Entries, type Entry } from './model';
import { walkScenarios } from './study-walk';
import { isClosedStatus, readTrackingField } from './tracking';

export const PREP_ID = 'setup:prep';
export const REVALIDATION_ID = 'setup:revalidation';

export type PriorItemKind = 'action' | 'incident' | 'moc';
export type PriorItemStatus = 'open' | 'verify' | 'closed';
export const PRIOR_KIND_NAMES: Record<PriorItemKind, string> = { action: 'Prior recommendation', incident: 'Incident', moc: 'MOC' };
export const PRIOR_STATUS_NAMES: Record<PriorItemStatus, string> = { open: 'Open', verify: 'Verify in meeting', closed: 'Closed' };

/** As kept in `setup:prep`. One of kind `moc` comes from a study saved before the lists were joined. */
export type PriorPhaItem = {
  id: string;
  kind: PriorItemKind;
  refCode: string;
  summary: string;
  status: PriorItemStatus;
  linkedNodeId?: string;
  /** The status it had in the last study, in that study's own words. */
  lastStatus?: string;
};

export type MocStatus = string;
export const MOC_STATUS_OPTIONS: string[] = ['Open', 'Verify in meeting', 'In Review', 'Approved', 'Implemented', 'Closed', 'Cancelled'];
export type MocItem = { id: string; mocNumber: string; title: string; date: string; affectedNodes: string; status: MocStatus; summary: string; reviewer: string; linkedNodeIds: string[] };

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const trimmed = (v: unknown) => str(v).trim();
type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => Boolean(v && typeof v === 'object' && !Array.isArray(v));

export function newMocItem(f: Partial<MocItem> & Pick<MocItem, 'title'>): MocItem {
  return {
    id: trimmed(f.id) || newId(), mocNumber: trimmed(f.mocNumber), title: trimmed(f.title), date: trimmed(f.date),
    affectedNodes: trimmed(f.affectedNodes), status: trimmed(f.status) || 'Open', summary: trimmed(f.summary), reviewer: trimmed(f.reviewer),
    linkedNodeIds: Array.isArray(f.linkedNodeIds) ? [...new Set(f.linkedNodeIds.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())))] : [],
  };
}

export const parseMocs = (raw: unknown): MocItem[] =>
  Array.isArray(raw) ? raw.map((m: unknown) => newMocItem({ ...(isRaw(m) ? (m as Partial<MocItem>) : {}), title: isRaw(m) ? str(m.title) : '' })) : [];

export function parsePriorItems(raw: unknown): PriorPhaItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isRaw)
    .map((x): PriorPhaItem => ({
      id: str(x.id) || newId(),
      kind: x.kind === 'incident' || x.kind === 'moc' ? x.kind : 'action',
      refCode: str(x.refCode),
      summary: trimmed(x.summary),
      status: x.status === 'closed' || x.status === 'verify' ? x.status : 'open',
      ...(str(x.linkedNodeId) ? { linkedNodeId: str(x.linkedNodeId) } : {}),
      ...(trimmed(x.lastStatus) ? { lastStatus: trimmed(x.lastStatus) } : {}),
    }))
    .filter((x) => x.summary.length > 0);
}

export function rawOf(entries: Entries, id: string): Raw {
  try {
    const v: unknown = JSON.parse(entries.get(id)?.detail ?? '{}');
    return isRaw(v) ? v : {};
  } catch {
    return {};
  }
}

/** Reads a list once for each saved state, so an item without an id keeps the one it was given. */
function listReader<T>(id: string, parse: (raw: Raw) => T[]) {
  const read = new WeakMap<Entry, T[]>(), none: T[] = [];
  return (entries: Entries): T[] => {
    const entry = entries.get(id);
    if (!entry) return none;
    let list = read.get(entry);
    if (!list) read.set(entry, (list = parse(rawOf(entries, id))));
    return list;
  };
}
const inPrep = listReader(PREP_ID, (raw) => parsePriorItems(raw.priorItems));
const inRegister = listReader(REVALIDATION_ID, (raw) => parseMocs(raw.mocs));

const asMoc = (p: PriorPhaItem): MocItem =>
  newMocItem({ id: p.id, mocNumber: p.refCode, title: p.summary, status: PRIOR_STATUS_NAMES[p.status], linkedNodeIds: p.linkedNodeId ? [p.linkedNodeId] : [] });

/** The register's MOCs with the older Prep work ones added. The same id, or the same number and title, is one MOC. */
function joined(register: MocItem[], prep: PriorPhaItem[]): MocItem[] {
  const out = [...register];
  for (const moc of prep.map(asMoc)) {
    const at = out.findIndex((m) => m.id === moc.id || (sameWording(m.mocNumber, moc.mocNumber) && sameWording(m.title, moc.title)));
    if (at < 0) { out.push(moc); continue; }
    const kept = out[at]!;
    // "Open" is what the register starts with, so a status somebody chose in Prep work says more.
    out[at] = { ...kept, status: kept.status === 'Open' ? moc.status : kept.status, linkedNodeIds: [...new Set([...kept.linkedNodeIds, ...moc.linkedNodeIds])] };
  }
  return out;
}

const joins = new WeakMap<MocItem[], { prep: PriorPhaItem[]; list: MocItem[] }>();
/** Every MOC of the study. Nothing else should read `mocs` out of `setup:revalidation`. */
export function mocsOf(entries: Entries): MocItem[] {
  const register = inRegister(entries), prep = inPrep(entries);
  if (!prep.some((p) => p.kind === 'moc')) return register;
  const hit = joins.get(register);
  if (hit?.prep === prep) return hit.list;
  const list = joined(register, prep.filter((p) => p.kind === 'moc'));
  joins.set(register, { prep, list });
  return list;
}

/** Recommendations of the last PHA, and incidents. */
export const priorItemsOf = (entries: Entries): PriorPhaItem[] => inPrep(entries).filter((p) => p.kind !== 'moc');

const part = (section: 'prep' | 'revalidation', value: Raw): Action => ({ do: 'setSection', section, json: JSON.stringify(value) });
const savePrior = (entries: Entries, label: string, items: PriorPhaItem[]): Action => ({
  do: 'batch', label, actions: [part('prep', { ...rawOf(entries, PREP_ID), priorItems: items })],
});

/** Saves the whole MOC list, and takes any older ones out of Prep work's record in the same step. */
export function saveMocsAction(entries: Entries, mocs: MocItem[], label = 'edit MOCs'): Action {
  const actions = [part('revalidation', { ...rawOf(entries, REVALIDATION_ID), mocs })];
  if (inPrep(entries).some((p) => p.kind === 'moc')) actions.push(part('prep', { ...rawOf(entries, PREP_ID), priorItems: priorItemsOf(entries) }));
  return { do: 'batch', label, actions };
}

/** One line of the three lists together, whichever kind it is. */
export type PriorRow = { kind: PriorItemKind; id: string; number: string; title: string; status: string; nodeIds: string[]; lastStatus?: string };
export type PriorEdit = Partial<{ number: string; title: string; status: string; nodeId: string }>;

export const priorRows = (entries: Entries): PriorRow[] => [
  ...priorItemsOf(entries).map((p): PriorRow => ({ kind: p.kind, id: p.id, number: p.refCode, title: p.summary, status: p.status, nodeIds: p.linkedNodeId ? [p.linkedNodeId] : [], ...(p.lastStatus ? { lastStatus: p.lastStatus } : {}) })),
  ...mocsOf(entries).map((m): PriorRow => ({ kind: 'moc', id: m.id, number: m.mocNumber, title: m.title, status: m.status, nodeIds: m.linkedNodeIds })),
];

/** The statuses one line can take, as value and words. A status from an imported MOC list stays on offer. */
export const statusChoices = (row: Pick<PriorRow, 'kind' | 'status'>): [string, string][] =>
  row.kind !== 'moc' ? Object.entries(PRIOR_STATUS_NAMES) : [...new Set([...MOC_STATUS_OPTIONS, row.status])].filter(Boolean).map((s) => [s, s]);

export const isPriorClosed = (row: Pick<PriorRow, 'kind' | 'status'>): boolean => isClosedStatus(row.status);

export type NewPrior = { id: string; kind: PriorItemKind; number: string; title: string; nodeId: string };
export function addPriorAction(entries: Entries, { id, kind, number, title, nodeId }: NewPrior): Action | null {
  if (!title.trim()) return null;
  const linked = nodeId ? { linkedNodeId: nodeId } : {};
  const item: PriorPhaItem = { id, kind, refCode: number.trim(), summary: title.trim(), status: 'open', ...linked };
  return kind === 'moc' ? saveMocsAction(entries, [...mocsOf(entries), asMoc(item)], 'add MOC') : savePrior(entries, 'add prior item', [...inPrep(entries), item]);
}

/** Changes one line. An empty title is not taken, because the line would vanish from the list. */
export function editPriorAction(entries: Entries, { kind, id }: Pick<PriorRow, 'kind' | 'id'>, edit: PriorEdit): Action | null {
  const { number, title, status, nodeId } = edit;
  if (title !== undefined && !title.trim()) return null;
  if (kind === 'moc') {
    const change = (m: MocItem) => newMocItem({
      ...m,
      ...(number !== undefined ? { mocNumber: number } : {}), ...(title !== undefined ? { title } : {}),
      ...(status !== undefined ? { status } : {}), ...(nodeId !== undefined ? { linkedNodeIds: nodeId ? [nodeId] : [] } : {}),
    });
    return saveMocsAction(entries, mocsOf(entries).map((m) => (m.id === id ? change(m) : m)));
  }
  return savePrior(entries, 'edit prior item', inPrep(entries).map((p) => {
    if (p.id !== id) return p;
    const next: PriorPhaItem = { ...p };
    if (number !== undefined) next.refCode = number.trim();
    if (title !== undefined) next.summary = title.trim();
    if (status === 'open' || status === 'verify' || status === 'closed') next.status = status;
    if (nodeId) next.linkedNodeId = nodeId;
    else if (nodeId === '') delete next.linkedNodeId;
    return next;
  }));
}

export const removePriorAction = (entries: Entries, { kind, id }: Pick<PriorRow, 'kind' | 'id'>): Action =>
  kind === 'moc'
    ? saveMocsAction(entries, mocsOf(entries).filter((m) => m.id !== id), 'delete MOC')
    : savePrior(entries, 'delete prior item', inPrep(entries).filter((p) => p.id !== id));

/** Written by the importer (hazwright-import, build.rs). */
const PREVIOUS_NUMBER = 'rec.previous_number';

const lastRecommendations = new WeakMap<Baseline, PriorPhaItem[]>();
/**
 * The last study's recommendations, by the number people know them by: the one they had in the
 * file it was imported from, or else R1, R2 as its own report numbered them.
 */
function recommendationsOf(baseline: Baseline): PriorPhaItem[] {
  const hit = lastRecommendations.get(baseline);
  if (hit) return hit;
  const entries = toEntries(baseline.records), index = buildIndex(entries);
  const used = walkScenarios(entries, index).flatMap((slot) => linkedItems(entries, index, slot.scenario.id, 'recommendation').map((l) => l.item));
  const numbers = new Map([...new Set(used)].map((item, i) => [item.id, `R${i + 1}`]));
  const all = [...new Set([...used, ...index.items.recommendation])];
  const list = all.filter((r) => r.text.trim()).map((r): PriorPhaItem => {
    const said = readTrackingField(r.values, 'status').trim();
    return { id: r.id, kind: 'action', refCode: r.values[PREVIOUS_NUMBER]?.trim() || (numbers.get(r.id) ?? ''), summary: r.text.trim(), status: isClosedStatus(said) ? 'closed' : 'open', ...(said ? { lastStatus: said } : {}) };
  });
  lastRecommendations.set(baseline, list);
  return list;
}

/** What "Fill from last study" would add: its recommendations that are not on the list yet, by id or by wording. */
export function missingFromLastStudy(entries: Entries): PriorPhaItem[] {
  const baseline = baselineOf(entries);
  if (!baseline) return [];
  const have = inPrep(entries).filter((p) => p.kind === 'action');
  return recommendationsOf(baseline).filter((r) => !have.some((p) => p.id === r.id || sameWording(p.summary, r.summary)));
}

export function fillFromLastStudyAction(entries: Entries): Action | null {
  const missing = missingFromLastStudy(entries);
  return missing.length ? savePrior(entries, 'fill from last study', [...inPrep(entries), ...missing]) : null;
}
