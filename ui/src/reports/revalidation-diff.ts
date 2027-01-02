// What changed between the last study and this one: rows, safeguards, ratings and
// recommendations. Pure logic: the screen, the report and the exports only show it.
//
// A row is one consequence of a cause. Rows are paired in this order, so that a row that
// was moved or renumbered is never read as one removed and one added:
//   1. the same record, wherever it now sits
//   2. inside the same deviation: the same cause wording, then the closest wording
//   3. anywhere else in the study: exactly the same cause and consequence
import type { Column } from '../study/columns';
import { causeSideColumns, layout, NODE_TYPE_KEY, ownText, setupOf as hazopOf, valueKey, type HazopSetup } from '../study/hazop';
import { buildIndex, causeCountLabel, linkedItems, toEntries, type Entries, type Entry, type Index, type StudyRecord } from '../study/model';
import { matrixOf, ratingOf, ratingText, type Matrix } from '../study/risk';
import { placeOf } from '../study/recommendations';
import { locate, walkScenarios, type ScenarioSlot } from '../study/study-walk';
import { isClosedStatus } from '../study/tracking';

export const normalizeText = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();
const same = (a: string, b: string) => a === b || normalizeText(a) === normalizeText(b);

const NODE_NUM_BASE = ['number', 'nodeNumber', 'node_number'];

export function extractNodeNumber(node: Pick<Entry, 'text' | 'values'>): string | null {
  for (const k of NODE_NUM_BASE) { const v = (node.values[`col.${k}`] ?? node.values[k])?.trim(); if (v) return normalizeText(v); }
  const t = node.text.trim();
  const m = t.match(/^(?:node\s*#?\s*|n[-_.\s]*)(\d+[a-z]?)(?:\s*[:.\-\u2013\u2014)\s]|$)/i) ?? t.match(/^(\d+[a-z]?)\s*[:.\-\u2013\u2014)]\s+/i);
  return m?.[1] ? m[1].toLowerCase() : null;
}

/** The node's name without its number, so that renumbering the nodes does not unpair them. */
const normCoreName = (t: string) => normalizeText(t.trim().replace(/^(?:node\s*#?\s*\d+[a-z]?\s*[:.\-\u2013\u2014)]*\s*|\d+[a-z]?\s*[:.\-\u2013\u2014)]\s+)/i, '').trim() || t);
const padIso = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
const localIso = (d: Date) => padIso(d.getFullYear(), d.getMonth() + 1, d.getDate());

export function parseIsoDate(raw: string | Date | undefined | null): string | null {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  const t = raw.trim();
  if (!t) return null;
  const iso = t.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (iso) { const r = padIso(Number(iso[1]), Number(iso[2]), Number(iso[3])); if (r) return r; }
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) { const r = padIso(Number(us[3]), Number(us[1]), Number(us[2])); if (r) return r; }
  const ms = Date.parse(t);
  // Words such as "June 15, 2026" are read as midnight here, not in Greenwich.
  return Number.isNaN(ms) ? null : localIso(new Date(ms));
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export type DiffStatus = 'added' | 'removed' | 'modified' | 'unchanged';
export type FieldChange = { field: string; before: string; after: string };
/** What someone picked in the worksheet's Review column. `gone` is "No longer applies". */
export type ReviewKind = 'valid' | 'changed' | 'gone' | 'new' | 'other';
export type ReviewChoice = { name: string; kind: ReviewKind };
/**
 * Node-level counts. `addedCauses` / `removedCauses` / `modifiedCauses` count consequence deltas
 * (one per scenario); `addedCauseRecords` / `removedCauseRecords` count whole causes added or removed.
 */
export type NodeDelta = { status: DiffStatus; baselineId?: string; currentId?: string; nodeNumber?: string | null; baselineName?: string; currentName?: string; displayName: string; fieldChanges: FieldChange[]; addedDeviations: string[]; removedDeviations: string[]; addedCauses: number; removedCauses: number; modifiedCauses: number; addedCauseRecords?: number; removedCauseRecords?: number };
/** One consequence (scenario); the cause wording is read from its cause. Ids are scenario ids. */
export type CauseDelta = { status: DiffStatus; nodeName: string; nodeId?: string; deviationName: string; baselineId?: string; currentId?: string; baselineCause?: string; currentCause?: string; baselineConsequence?: string; currentConsequence?: string; changes: FieldChange[]; baselineRef?: string; currentRef?: string };
/**
 * Every row of both studies, in worksheet order with the removed ones last. `modified` means
 * anything about the row changed: its words (`changes`), its safeguards or its ratings.
 */
export type RowDelta = CauseDelta & {
  /** For a row that is gone: the last study's node. */
  baselineNodeId?: string;
  review?: ReviewChoice;
  reviewNote?: string;
  ratingChanges: number;
  safeguardChanges: number;
  safeguardsSame: number;
};
export type SafeguardDelta = { status: 'added' | 'removed' | 'modified'; nodeName: string; nodeId?: string; deviationName: string; causeText: string; consequence?: string; ref?: string; rowId: string; itemId: string; text: string; before?: string };
export type RiskDirection = 'increased' | 'decreased' | 'changed' | 'added' | 'removed';
/** `causeId` is the SCENARIO id the rating belongs to. */
export type RiskRatingDelta = { nodeName: string; nodeId?: string; deviationName: string; causeText: string; consequence?: string; ref?: string; causeId: string; stageId: string; stageName: string; beforeRating: string; afterRating: string; beforeRiskIndex: number | null; afterRiskIndex: number | null; beforeColor?: string; afterColor?: string; direction: RiskDirection };
export type RecommendationLifecycle = 'added' | 'closed' | 'open' | 'overdue';
/** `wasClosed`: it was closed already when the last study ended, so it is not news. */
export type RecommendationDelta = { lifecycle: RecommendationLifecycle; baselineId?: string; currentId?: string; text: string; baselineText?: string; baselineStatus: string; currentStatus: string; owner: string; dueDate: string; isOverdue: boolean; daysOverdue: number; closedReason?: 'marked-closed' | 'removed-from-study'; wasClosed?: boolean; nodeNames: string[]; nodeIds: string[]; refs: string[] };
export type RevalidationDiffSummary = {
  nodesAdded: number; nodesRemoved: number; nodesModified: number; nodesUnchanged: number;
  rowsAdded: number; rowsRemoved: number; rowsModified: number; rowsUnchanged: number;
  causesAdded: number; causesRemoved: number; causesModified: number;
  safeguardsAdded: number; safeguardsRemoved: number; safeguardsModified: number; safeguardsUnchanged: number;
  riskRatingsChanged: number; riskIncreased: number; riskDecreased: number;
  recommendationsAdded: number; recommendationsClosed: number; recommendationsAlreadyClosed: number; recommendationsRemoved: number; recommendationsModified: number; recommendationsUnchanged: number;
  recommendationsStillOpen: number; recommendationsOverdue: number; totalBaselineRecommendations: number; totalCurrentRecommendations: number;
};
export type RevalidationDiff = {
  asOfDate: string; nodes: NodeDelta[]; rows: RowDelta[];
  /** The rows that were added, removed or reworded (not those where only a safeguard or rating moved). */
  causes: CauseDelta[];
  safeguards: SafeguardDelta[]; riskChanges: RiskRatingDelta[]; recommendations: RecommendationDelta[];
  /** The Review column, when this study has one. */
  review: { column: string; choices: ReviewChoice[] } | null;
  summary: RevalidationDiffSummary;
};
export type DiffOptions = { today?: string | Date };

// ---- Words -----------------------------------------------------------------------------

const SMALL_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'is', 'of', 'on', 'or', 'the', 'to', 'with']);
const wordCache = new Map<string, Set<string>>();
function wordsOf(text: string): Set<string> {
  let words = wordCache.get(text);
  if (!words) {
    if (wordCache.size > 20_000) wordCache.clear();
    words = new Set((normalizeText(text).match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []).filter((w) => !SMALL_WORDS.has(w)));
    wordCache.set(text, words);
  }
  return words;
}

/**
 * How alike two wordings are, from 0 to 1. Wordings that name different tags (LT-101 and
 * LT-102) are never alike: that is another device, however close the rest reads.
 */
export function likeness(a: string, b: string): number {
  const x = wordsOf(a), y = wordsOf(b);
  if (!x.size || !y.size) return 0;
  const tags = (words: Set<string>) => [...words].filter((w) => /\d/.test(w));
  const tx = tags(x), ty = tags(y);
  if (tx.length && ty.length && !tx.some((t) => y.has(t))) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return (2 * shared) / (x.size + y.size);
}

/** Pairs the closest first. A score of 0 never pairs. */
function closest<T>(base: T[], curr: T[], score: (b: T, c: T) => number): [T, T][] {
  const found: { b: T; c: T; s: number }[] = [];
  for (const b of base) for (const c of curr) { const s = score(b, c); if (s > 0) found.push({ b, c, s }); }
  found.sort((x, y) => y.s - x.s);
  const used = new Set<T>(), pairs: [T, T][] = [];
  for (const { b, c } of found) if (!used.has(b) && !used.has(c)) { used.add(b).add(c); pairs.push([b, c]); }
  return pairs;
}

/** Pairs two lists one rule at a time. Under each rule, equal keys pair in order. */
class Pairing<T extends object> {
  readonly pairs: [T, T][] = [];
  private readonly used = new Set<T>();
  constructor(private readonly base: T[], private readonly curr: T[]) {}
  get removed() { return this.base.filter((x) => !this.used.has(x)); }
  get added() { return this.curr.filter((x) => !this.used.has(x)); }
  join(b: T, c: T) { this.used.add(b).add(c); this.pairs.push([b, c]); }
  byKey(key: (x: T) => string | null): this {
    const waiting = new Map<string, T[]>();
    for (const c of this.added) { const k = key(c); if (k) { const l = waiting.get(k); if (l) l.push(c); else waiting.set(k, [c]); } }
    if (waiting.size) for (const b of this.removed) { const k = key(b), c = k ? waiting.get(k)?.shift() : undefined; if (c) this.join(b, c); }
    return this;
  }
  byScore(score: (b: T, c: T) => number): this {
    for (const [b, c] of closest(this.removed, this.added, score)) this.join(b, c);
    return this;
  }
}

// ---- The Review column -----------------------------------------------------------------

const REVIEW_KINDS: [ReviewKind, RegExp][] = [
  ['gone', /no longer|not applicable|does not apply|removed|deleted|obsolete/i],
  ['valid', /valid|no change|unchanged|same|accepted/i],
  ['changed', /chang|modif|revis|updat/i],
  ['new', /\bnew\b|added/i],
];
const reviewKind = (id: string, name: string): ReviewKind =>
  id === 'valid' || id === 'changed' || id === 'gone' || id === 'new' ? id : (REVIEW_KINDS.find(([, words]) => words.test(name))?.[0] ?? 'other');

/** The Review column an import adds, or a pick list of that name the team made itself. */
export const reviewColumnOf = (setup: HazopSetup): Column | undefined =>
  setup.columns.find((c) => c.id === 'review' && c.type === 'list') ??
  setup.columns.find((c) => c.type === 'list' && /^(update |revalidation )?review( status)?$/i.test(c.name.trim()));

/** Where the team writes why: a column named for review notes, or else plain Notes or Comments. */
export const reviewNoteColumnOf = (setup: HazopSetup): Column | undefined => {
  const written = setup.columns.filter((c) => c.type === 'text' && !c.builtin && !c.hidden);
  return (
    written.find((c) => /review.*(note|comment|remark)|(note|comment|remark).*review/i.test(c.name)) ??
    written.find((c) => /^(team |pha )?(notes?|comments?|remarks?)$/i.test(c.name.trim()))
  );
};

// ---- Reading one study -----------------------------------------------------------------

type Side = { entries: Entries; index: Index; matrix: Matrix; setup: HazopSetup; rows: ScenarioSlot[]; byNode: Map<string, ScenarioSlot[]>; byDeviation: Map<string, ScenarioSlot[]> };

function sideOf(records: StudyRecord[]): Side {
  const entries = toEntries(records), index = buildIndex(entries), rows = walkScenarios(entries, index);
  const byNode = new Map<string, ScenarioSlot[]>(), byDeviation = new Map<string, ScenarioSlot[]>();
  const into = (map: Map<string, ScenarioSlot[]>, id: string, row: ScenarioSlot) => { const l = map.get(id); if (l) l.push(row); else map.set(id, [row]); };
  for (const row of rows) { into(byNode, row.node.id, row); into(byDeviation, row.deviation.id, row); }
  return { entries, index, matrix: matrixOf(entries), setup: hazopOf(entries), rows, byNode, byDeviation };
}

const rowKey = (row: ScenarioSlot): string | null => {
  const cause = normalizeText(row.causeText), consequence = normalizeText(row.consequence);
  return cause && consequence ? `${cause}\n${consequence}` : null;
};

/** How many of the smaller place's rows are also in the other: the same records or the same words. */
function sharedRows(base: ScenarioSlot[] = [], curr: ScenarioSlot[] = []): number {
  if (!base.length || !curr.length) return 0;
  const ids = new Set(base.map((r) => r.scenario.id)), words = new Set(base.map(rowKey));
  const shared = curr.filter((r) => { const k = rowKey(r); return ids.has(r.scenario.id) || (k !== null && words.has(k)); }).length;
  return shared / Math.min(base.length, curr.length);
}

const isDeviation = (e: Entry) => e.kind === 'deviation';
const byId = (e: Entry) => e.id;
const byName = (e: Entry) => normalizeText(e.text) || null;

function pairNodes(base: Side, curr: Side) {
  const shared = (b: Entry, c: Entry) => sharedRows(base.byNode.get(b.id), curr.byNode.get(c.id));
  return new Pairing(base.index.nodes, curr.index.nodes)
    .byKey(byId).byKey(byName).byKey((n) => normCoreName(n.text) || null)
    .byScore((b, c) => { const s = shared(b, c); return s >= 0.5 ? s : 0; })
    // The same number is not enough: inserting a node renumbers those after it.
    .byScore((b, c) => { const n = extractNodeNumber(b); return n && n === extractNodeNumber(c) && (likeness(normCoreName(b.text), normCoreName(c.text)) > 0 || shared(b, c) > 0) ? 1 : 0; });
}

/** One cause of one deviation with those of its rows that are not paired yet. */
type Group = { causeId: string; text: string; rows: ScenarioSlot[] };
function groupsOf(rows: ScenarioSlot[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) { const g = groups.get(row.cause.id); if (g) g.rows.push(row); else groups.set(row.cause.id, { causeId: row.cause.id, text: row.causeText, rows: [row] }); }
  return [...groups.values()];
}
const detailsOf = (g: Group) => g.rows.map((r) => normalizeText(r.consequence));

function causeScore(b: Group, c: Group): number {
  const theirs = new Set(detailsOf(c).filter(Boolean));
  const sameConsequence = detailsOf(b).some((d) => theirs.has(d));
  const cause = likeness(b.text, c.text);
  if (sameConsequence) return cause >= 0.3 ? 1 + cause : !b.text.trim() || !c.text.trim() ? 1 : 0;
  if (cause < 0.5) return 0;
  let best = 0;
  for (const x of b.rows) for (const y of c.rows) best = Math.max(best, likeness(x.consequence, y.consequence));
  return best >= 0.5 ? (cause + best) / 2 : 0;
}

/** Every row of the two studies, paired. Returns the last study's row for each row of this one. */
function pairRows(base: Side, curr: Side, deviations: [Entry, Entry][]): Map<ScenarioSlot, ScenarioSlot> {
  const before = new Map<ScenarioSlot, ScenarioSlot>(), used = new Set<ScenarioSlot>();
  const join = (b: ScenarioSlot, c: ScenarioSlot) => { before.set(c, b); used.add(b); };
  const joinAll = (pairs: [ScenarioSlot, ScenarioSlot][]) => { for (const [b, c] of pairs) join(b, c); };
  const old = (rows: ScenarioSlot[] = []) => rows.filter((r) => !used.has(r)), now = (rows: ScenarioSlot[] = []) => rows.filter((r) => !before.has(r));

  joinAll(new Pairing(base.rows, curr.rows).byKey((r) => r.scenario.id).pairs);

  for (const [b, c] of deviations) {
    const bRows = old(base.byDeviation.get(b.id)), cRows = now(curr.byDeviation.get(c.id));
    if (!bRows.length || !cRows.length) continue;
    const causes = new Pairing(groupsOf(bRows), groupsOf(cRows))
      .byKey((g) => g.causeId)
      .byKey((g) => (g.text.trim() ? `${normalizeText(g.text)}\n${detailsOf(g).sort().join('\n')}` : null))
      // One wording can stand in several rows, so the one with the same consequence comes first.
      .byScore((x, y) => (x.text.trim() && same(x.text, y.text) ? causeScore(x, y) : 0))
      .byKey((g) => normalizeText(g.text) || null)
      .byScore(causeScore);
    for (const [x, y] of causes.pairs) {
      const rows = new Pairing(x.rows, y.rows)
        .byKey((r) => normalizeText(r.consequence) || null)
        .byScore((p, q) => { const s = likeness(p.consequence, q.consequence); return s >= 0.5 ? s : 0; });
      // A cause with one consequence then and one now: it is the same row, reworded.
      const [lone] = rows.removed, [loneNow] = rows.added;
      if (lone && loneNow && lone.consequenceCount === 1 && loneNow.consequenceCount === 1) rows.join(lone, loneNow);
      joinAll(rows.pairs);
    }
  }

  joinAll(new Pairing(old(base.rows), now(curr.rows)).byKey(rowKey).pairs);
  return before;
}

// ---- Ratings ---------------------------------------------------------------------------

type Rated = { text: string; index: number | null; color?: string };

function describeRisk(matrix: Matrix, entry: Entry, stageId: string, scale: Matrix): Rated {
  if (matrix.stages.length > 0 && matrix.risks.length > 0) {
    const r = ratingOf(matrix, entry, stageId), label = ratingText(r);
    if (label) {
      const risk = r.worst?.risk;
      if (!risk) return { text: label, index: null };
      // Both ratings are placed on this study's scale, in case the matrix changed in between.
      const index = scale.risks.findIndex((rk) => same(rk.name, risk.name));
      return { text: label, index: index >= 0 ? index : null, color: risk.color };
    }
  }
  const l = entry.values[`risk.${stageId}.l`]?.trim() ?? '';
  const sevs = Object.entries(entry.values).filter(([k, v]) => k.startsWith(`risk.${stageId}.s.`) && v.trim()).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v.trim());
  return !l && !sevs.length ? { text: '', index: null } : { text: `${sevs.join('/') || '?'}-${l || '?'}`, index: null };
}

const directionOf = (b: Rated, a: Rated): RiskDirection =>
  !b.text ? 'added' : !a.text ? 'removed' : b.index === null || a.index === null || a.index === b.index ? 'changed' : a.index > b.index ? 'increased' : 'decreased';

/** The rating points of both studies. One with the same name is the same point, whatever its id. */
function stagesOf(base: Matrix, curr: Matrix): { before: string; after: string; name: string }[] {
  const left = [...base.stages];
  const out = curr.stages.map((s) => {
    let at = left.findIndex((x) => x.id === s.id);
    if (at < 0) at = left.findIndex((x) => same(x.name, s.name));
    const was = at >= 0 ? left.splice(at, 1)[0] : undefined;
    return { before: was?.id ?? s.id, after: s.id, name: s.name };
  });
  return [...out, ...left.map((s) => ({ before: s.id, after: s.id, name: s.name }))];
}

// ---- Recommendations -------------------------------------------------------------------

const STATUS_BASE = ['status', 'state', 'rec.status', 'action.status'];
const DUE_BASE = ['dueDate', 'due_date', 'due', 'targetDate', 'target_date', 'deadline'];
const OWNER_BASE = ['owner', 'responsible', 'assignee', 'actionParty', 'action_party'];

function firstVal(values: Record<string, string>, baseKeys: string[]): string {
  for (const k of baseKeys) { const v = (values[k] ?? values[`col.${k}`])?.trim(); if (v) return v; }
  const low = new Map<string, string>();
  for (const [k, v] of Object.entries(values)) if (v.trim()) low.set(k.toLowerCase(), v.trim());
  for (const k of baseKeys) { const v = low.get(k.toLowerCase()) ?? low.get(`col.${k.toLowerCase()}`); if (v) return v; }
  return '';
}
const recStatus = (e: Entry) => firstVal(e.values, STATUS_BASE) || 'Open';
const recOwner = (e: Entry) => firstVal(e.values, OWNER_BASE);
const recDue = (e: Entry) => { const r = firstVal(e.values, DUE_BASE); return parseIsoDate(r) ?? r; };
const isClosed = isClosedStatus;

type Used = { nodes: Map<string, string>; refs: string[] };
/** Where each recommendation is used: its nodes (id to name) and its rows, in worksheet order. */
function usesOf(side: Side): Map<string, Used> {
  const refs = new Map(side.rows.map((r) => [r.scenario.id, r.ref])), out = new Map<string, Used>();
  for (const e of side.entries.values()) {
    if (e.kind !== 'link' || !e.item || !e.parent || side.entries.get(e.item)?.kind !== 'recommendation') continue;
    const node = locate(side.entries, e.parent)?.node;
    if (!node) continue;
    let u = out.get(e.item);
    if (!u) out.set(e.item, (u = { nodes: new Map(), refs: [] }));
    u.nodes.set(node.id, node.text.trim());
    const ref = refs.get(e.parent);
    if (ref) u.refs.push(ref);
  }
  for (const r of side.index.items.recommendation) {
    const { nodeId, nodeName } = placeOf(side.entries, side.index, r);
    if (!nodeId) continue;
    const u = out.get(r.id) ?? { nodes: new Map<string, string>(), refs: [] };
    out.set(r.id, u);
    u.nodes.set(nodeId, nodeName);
  }
  return out;
}

function diffRecommendations(base: Side, curr: Side, nodeNow: Map<string, string>, asOfDate: string): RecommendationDelta[] {
  const out: RecommendationDelta[] = [];
  const bUse = usesOf(base), cUse = usesOf(curr);
  const placed = (u: Used | undefined, now: (id: string) => string | undefined) => ({
    nodeNames: u ? [...new Set([...u.nodes.values()].filter(Boolean))] : [],
    nodeIds: u ? [...u.nodes.keys()].map(now).filter((id): id is string => id !== undefined) : [],
    refs: u?.refs ?? [],
  });
  const overDays = (st: string, due: string) => { const iso = parseIsoDate(due); return !isClosed(st) && iso ? Math.max(0, daysBetween(iso, asOfDate)) : 0; };
  const match = new Pairing(base.index.items.recommendation, curr.index.items.recommendation)
    .byKey(byId).byKey(byName)
    .byScore((b, c) => { const s = likeness(b.text, c.text); return s >= 0.75 ? s : 0; });

  for (const r of match.added) {
    const st = recStatus(r), due = recDue(r), days = overDays(st, due);
    out.push({ lifecycle: 'added', currentId: r.id, text: r.text, baselineStatus: '', currentStatus: st, owner: recOwner(r), dueDate: due, isOverdue: days > 0, daysOverdue: days, ...placed(cUse.get(r.id), (id) => id) });
  }
  for (const r of match.removed) {
    const was = recStatus(r);
    out.push({ lifecycle: 'closed', baselineId: r.id, text: r.text, baselineStatus: was, currentStatus: 'Removed / Closed', owner: recOwner(r), dueDate: recDue(r), isOverdue: false, daysOverdue: 0, closedReason: 'removed-from-study', ...(isClosed(was) ? { wasClosed: true } : {}), ...placed(bUse.get(r.id), (id) => nodeNow.get(id)) });
  }
  const order = new Map(curr.index.items.recommendation.map((r, i) => [r.id, i]));
  for (const [b, c] of [...match.pairs].sort(([, x], [, y]) => order.get(x.id)! - order.get(y.id)!)) {
    const bSt = recStatus(b), cSt = recStatus(c), due = recDue(c) || recDue(b), closed = isClosed(cSt), days = overDays(cSt, due);
    out.push({
      lifecycle: closed ? 'closed' : days > 0 ? 'overdue' : 'open', baselineId: b.id, currentId: c.id, text: c.text, ...(same(b.text, c.text) ? {} : { baselineText: b.text }),
      baselineStatus: bSt, currentStatus: cSt, owner: recOwner(c) || recOwner(b), dueDate: due, isOverdue: days > 0, daysOverdue: days,
      ...(closed ? { closedReason: 'marked-closed' as const, ...(isClosed(bSt) ? { wasClosed: true } : {}) } : {}), ...placed(cUse.get(c.id), (id) => id),
    });
  }
  return out;
}

// ---- The comparison --------------------------------------------------------------------

/** A column's words on one row. A value sits on the cause or on the consequence, whichever side the column is on. */
function wordsIn(col: Column, row: ScenarioSlot): string {
  const holder = row.scenario.values[valueKey(col.id)]?.trim() ? row.scenario : row.cause;
  return (ownText(col, holder) || (holder.values[valueKey(col.id)] ?? '')).trim();
}

/** The team's own columns that both studies have. One that only one of them has is not a change to every row. */
function sharedColumns(base: Side, curr: Side, skip: Set<string>): { before: Column; after: Column; causeSide: boolean }[] {
  const own = (setup: HazopSetup) => setup.columns.filter((c) => !c.builtin && c.type !== 'risk' && !['cause', 'consequence', 'safeguards', 'recommendations'].includes(c.id));
  const was = own(base.setup), side = new Set(causeSideColumns(layout(curr.setup, curr.matrix.stages)).map((c) => c.id));
  return own(curr.setup).filter((c) => !c.hidden && !skip.has(c.id)).flatMap((after) => {
    const before = was.find((c) => c.id === after.id) ?? was.find((c) => same(c.name, after.name));
    return before ? [{ before, after, causeSide: side.has(after.id) }] : [];
  });
}

/** The node's own fields by name, so that a field reads the same whatever its id was. */
function nodeFields(setup: HazopSetup, node: Entry): Map<string, FieldChange> {
  const out = new Map<string, FieldChange>();
  for (const [key, raw] of Object.entries(node.values)) {
    if (!raw.trim()) continue;
    if (key === NODE_TYPE_KEY) continue; // only which list its deviations came from
    const field = setup.nodeFields.find((f) => valueKey(f.id) === key), name = field?.name || key.replace(/^col\./, '');
    out.set(normalizeText(name), { field: name, before: '', after: (field && ownText(field, node)) || raw.trim() });
  }
  return out;
}

function nodeFieldChanges(base: Side, curr: Side, b: Entry, c: Entry): FieldChange[] {
  const changes: FieldChange[] = [];
  const note = (field: string, before: string, after: string) => { if (!same(before, after)) changes.push({ field, before: before.trim(), after: after.trim() }); };
  note('Node Name', b.text, c.text);
  note('Design Intent', b.detail, c.detail);
  const was = nodeFields(base.setup, b), now = nodeFields(curr.setup, c);
  for (const key of [...new Set([...was.keys(), ...now.keys()])].sort()) note((now.get(key) ?? was.get(key))!.field, was.get(key)?.after ?? '', now.get(key)?.after ?? '');
  return changes;
}

const nodeNameOf = (node: Entry) => node.text.trim() || '(Untitled node)';
const deviationNameOf = (deviation: Entry) => deviation.text.trim() || '(Untitled deviation)';

export function diffStudies(baseline: StudyRecord[], current: StudyRecord[], options: DiffOptions = {}): RevalidationDiff {
  const asOfDate = parseIsoDate(options.today) ?? localIso(new Date())!;
  const base = sideOf(baseline), curr = sideOf(current);
  const bMat = base.matrix.stages.length ? base.matrix : curr.matrix, cMat = curr.matrix.stages.length ? curr.matrix : base.matrix;
  const stages = stagesOf(bMat, cMat);

  const nodeMatch = pairNodes(base, curr);
  const nodeNow = new Map(nodeMatch.pairs.map(([b, c]) => [b.id, c.id]));
  const deviationsOf = (side: Side, node: Entry) => side.index.childrenOf(node.id).filter(isDeviation);
  const deviationMatch = new Map(nodeMatch.pairs.map(([b, c]) => [c.id,
    new Pairing(deviationsOf(base, b), deviationsOf(curr, c)).byKey(byId).byKey(byName)
      .byScore((x, y) => { const s = sharedRows(base.byDeviation.get(x.id), curr.byDeviation.get(y.id)); return s >= 0.5 ? s : 0; }),
  ]));
  const deviationPairs = [...deviationMatch.values()].flatMap((m) => m.pairs);
  const deviationNow = new Map(deviationPairs.map(([b, c]) => [b.id, c.id]));
  const before = pairRows(base, curr, deviationPairs);

  const reviewCol = reviewColumnOf(curr.setup), noteCol = reviewCol && reviewNoteColumnOf(curr.setup);
  const columns = sharedColumns(base, curr, new Set([reviewCol?.id, noteCol?.id].filter((id): id is string => Boolean(id))));
  const choices: ReviewChoice[] = (reviewCol?.choices ?? []).map((c) => ({ name: c.name, kind: reviewKind(c.id, c.name) }));
  const reviewOf = (row: ScenarioSlot): Pick<RowDelta, 'review' | 'reviewNote'> => {
    if (!reviewCol) return {};
    const said = wordsIn(reviewCol, row), note = noteCol ? wordsIn(noteCol, row) : '';
    let review = said ? choices.find((c) => same(c.name, said)) : undefined;
    if (said && !review) choices.push((review = { name: said, kind: reviewKind('', said) }));
    return { ...(review ? { review } : {}), ...(note ? { reviewNote: note } : {}) };
  };

  const rows: RowDelta[] = [], safeguards: SafeguardDelta[] = [], riskChanges: RiskRatingDelta[] = [];
  const guardsOf = (side: Side, row: ScenarioSlot) => linkedItems(side.entries, side.index, row.scenario.id, 'safeguard').map((x) => x.item);
  const causeSeen = new Set<string>();

  for (const row of curr.rows) {
    const was = before.get(row);
    const where = { nodeName: nodeNameOf(row.node), nodeId: row.node.id, deviationName: deviationNameOf(row.deviation) };
    const at = { ...where, causeText: row.causeText, consequence: row.consequence, ref: row.ref };
    const here = { currentId: row.scenario.id, currentCause: row.causeText, currentConsequence: row.consequence, currentRef: row.ref };
    const guards = guardsOf(curr, row);
    if (!was) {
      for (const g of guards) safeguards.push({ status: 'added', ...at, rowId: row.scenario.id, itemId: g.id, text: g.text });
      rows.push({ status: 'added', ...where, ...here, changes: [], ...reviewOf(row), ratingChanges: 0, safeguardChanges: guards.length, safeguardsSame: 0 });
      continue;
    }

    const changes: FieldChange[] = [];
    const note = (field: string, x: string, y: string) => { if (!same(x, y)) changes.push({ field, before: x, after: y }); };
    // What belongs to the cause is one change, told on the first of its rows.
    const causePair = `${was.cause.id} ${row.cause.id}`, firstOfCause = !causeSeen.has(causePair);
    causeSeen.add(causePair);
    if (firstOfCause) note('Cause', was.causeText, row.causeText);
    note('Consequence', was.consequence, row.consequence);
    if (deviationNow.get(was.deviation.id) !== row.deviation.id) note('Moved', `${nodeNameOf(was.node)} › ${deviationNameOf(was.deviation)}`, `${where.nodeName} › ${where.deviationName}`);
    for (const col of columns) if (firstOfCause || !col.causeSide) note(col.after.name, wordsIn(col.before, was), wordsIn(col.after, row));

    const guardMatch = new Pairing(guardsOf(base, was), guards).byKey(byId).byKey(byName).byScore((x, y) => { const s = likeness(x.text, y.text); return s >= 0.6 ? s : 0; });
    const guardsBefore = safeguards.length;
    for (const g of guardMatch.added) safeguards.push({ status: 'added', ...at, rowId: row.scenario.id, itemId: g.id, text: g.text });
    for (const g of guardMatch.removed) safeguards.push({ status: 'removed', ...at, rowId: row.scenario.id, itemId: g.id, text: g.text });
    for (const [x, y] of guardMatch.pairs) if (!same(x.text, y.text)) safeguards.push({ status: 'modified', ...at, rowId: row.scenario.id, itemId: y.id, text: y.text, before: x.text });
    const safeguardChanges = safeguards.length - guardsBefore;

    const points = [...stages];
    // Ratings kept under a point that neither matrix has, such as in a snapshot without its matrix.
    for (const e of [was.scenario, row.scenario]) for (const k of Object.keys(e.values)) { const id = /^risk\.([^.]+)\.(?:l|s\..+)$/.exec(k)?.[1]; if (id && !points.some((p) => p.before === id || p.after === id)) points.push({ before: id, after: id, name: id }); }
    const ratingsBefore = riskChanges.length;
    for (const point of points) {
      const b = describeRisk(bMat, was.scenario, point.before, cMat), a = describeRisk(cMat, row.scenario, point.after, cMat);
      if (same(b.text, a.text)) continue;
      riskChanges.push({ ...at, causeId: row.scenario.id, stageId: point.after, stageName: point.name, beforeRating: b.text || 'Unrated', afterRating: a.text || 'Unrated', beforeRiskIndex: b.index, afterRiskIndex: a.index, ...(b.color ? { beforeColor: b.color } : {}), ...(a.color ? { afterColor: a.color } : {}), direction: directionOf(b, a) });
    }
    const ratingChanges = riskChanges.length - ratingsBefore;

    rows.push({
      status: changes.length || safeguardChanges || ratingChanges ? 'modified' : 'unchanged', ...where, ...here,
      baselineId: was.scenario.id, baselineCause: was.causeText, baselineConsequence: was.consequence, baselineRef: was.ref,
      changes, ...reviewOf(row), ratingChanges, safeguardChanges, safeguardsSame: guards.length - guardMatch.added.length - guardMatch.pairs.filter(([x, y]) => !same(x.text, y.text)).length,
    });
  }

  const kept = new Set(before.values());
  for (const row of base.rows) {
    if (kept.has(row)) continue;
    const nodeId = nodeNow.get(row.node.id), now = nodeId ? curr.entries.get(nodeId) : undefined;
    const where = { nodeName: nodeNameOf(now ?? row.node), ...(nodeId ? { nodeId } : {}), deviationName: deviationNameOf(row.deviation) };
    const guards = guardsOf(base, row);
    for (const g of guards) safeguards.push({ status: 'removed', ...where, causeText: row.causeText, consequence: row.consequence, ref: row.ref, rowId: row.scenario.id, itemId: g.id, text: g.text });
    rows.push({ status: 'removed', ...where, baselineNodeId: row.node.id, baselineId: row.scenario.id, baselineCause: row.causeText, baselineConsequence: row.consequence, baselineRef: row.ref, changes: [], ratingChanges: 0, safeguardChanges: guards.length, safeguardsSame: 0 });
  }

  // ---- Node by node
  const causesKept = new Set<string>();
  for (const [c, b] of before) causesKept.add(c.cause.id).add(b.cause.id);
  const causesGone = (list: ScenarioSlot[] = []) => new Set(list.map((r) => r.cause.id).filter((id) => !causesKept.has(id))).size;
  const rowsOfNode = new Map<string, RowDelta[]>();
  for (const r of rows) { const key = r.nodeId ?? ''; const l = rowsOfNode.get(key); if (l) l.push(r); else rowsOfNode.set(key, [r]); }
  const wasNode = new Map(nodeMatch.pairs.map(([b, c]) => [c.id, b]));
  const count = <T>(list: T[], fn: (x: T) => boolean) => list.reduce((n, x) => n + (fn(x) ? 1 : 0), 0);

  const nodes: NodeDelta[] = curr.index.nodes.map((node): NodeDelta => {
    const was = wasNode.get(node.id), mine = rowsOfNode.get(node.id) ?? [], devs = deviationMatch.get(node.id);
    const counts = {
      addedCauses: count(mine, (r) => r.status === 'added'), removedCauses: count(mine, (r) => r.status === 'removed'), modifiedCauses: count(mine, (r) => r.changes.length > 0),
      addedCauseRecords: causesGone(curr.byNode.get(node.id)), removedCauseRecords: was ? causesGone(base.byNode.get(was.id)) : 0,
    };
    const shared = { currentId: node.id, currentName: node.text, displayName: nodeNameOf(node), nodeNumber: extractNodeNumber(node) ?? (was ? extractNodeNumber(was) : null), ...counts };
    if (!was || !devs) return { status: 'added', ...shared, fieldChanges: [], addedDeviations: deviationsOf(curr, node).map((d) => d.text), removedDeviations: [] };
    const fieldChanges = nodeFieldChanges(base, curr, was, node);
    const touched = fieldChanges.length > 0 || devs.added.length > 0 || devs.removed.length > 0 || mine.some((r) => r.status !== 'unchanged');
    return { status: touched ? 'modified' : 'unchanged', ...shared, baselineId: was.id, baselineName: was.text, fieldChanges, addedDeviations: devs.added.map((d) => d.text), removedDeviations: devs.removed.map((d) => d.text) };
  });
  for (const node of nodeMatch.removed) {
    const mine = base.byNode.get(node.id) ?? [];
    nodes.push({ status: 'removed', baselineId: node.id, nodeNumber: extractNodeNumber(node), baselineName: node.text, displayName: nodeNameOf(node), fieldChanges: [], addedDeviations: [], removedDeviations: deviationsOf(base, node).map((d) => d.text), addedCauses: 0, removedCauses: count(mine, (r) => !kept.has(r)), modifiedCauses: 0, addedCauseRecords: 0, removedCauseRecords: causesGone(mine) });
  }

  return summed({
    asOfDate, nodes, rows, safeguards, riskChanges, recommendations: diffRecommendations(base, curr, nodeNow, asOfDate),
    review: reviewCol ? { column: reviewCol.name, choices } : null,
  });
}

/** Adds what follows from the lists: the reworded rows and every count. */
function summed(parts: Omit<RevalidationDiff, 'causes' | 'summary'>): RevalidationDiff {
  const { nodes, rows, safeguards, riskChanges, recommendations } = parts;
  const causes = rows.filter((r) => r.status === 'added' || r.status === 'removed' || r.changes.length > 0);
  const cnt = <T>(a: T[], fn: (x: T) => boolean) => a.reduce((n, x) => n + (fn(x) ? 1 : 0), 0);
  const st = (list: { status: DiffStatus }[], status: DiffStatus) => cnt(list, (x) => x.status === status);
  const both = recommendations.filter((r) => r.baselineId && r.currentId), altered = (r: RecommendationDelta) => !same(r.baselineStatus, r.currentStatus) || r.baselineText !== undefined;
  return {
    ...parts, causes,
    summary: {
      nodesAdded: st(nodes, 'added'), nodesRemoved: st(nodes, 'removed'), nodesModified: st(nodes, 'modified'), nodesUnchanged: st(nodes, 'unchanged'),
      rowsAdded: st(rows, 'added'), rowsRemoved: st(rows, 'removed'), rowsModified: st(rows, 'modified'), rowsUnchanged: st(rows, 'unchanged'),
      causesAdded: st(causes, 'added'), causesRemoved: st(causes, 'removed'), causesModified: st(causes, 'modified'),
      safeguardsAdded: st(safeguards, 'added'), safeguardsRemoved: st(safeguards, 'removed'), safeguardsModified: st(safeguards, 'modified'), safeguardsUnchanged: rows.reduce((n, r) => n + r.safeguardsSame, 0),
      riskRatingsChanged: riskChanges.length, riskIncreased: cnt(riskChanges, (r) => r.direction === 'increased'), riskDecreased: cnt(riskChanges, (r) => r.direction === 'decreased'),
      recommendationsAdded: cnt(recommendations, (r) => r.lifecycle === 'added'),
      recommendationsClosed: cnt(recommendations, (r) => r.lifecycle === 'closed' && !r.wasClosed), recommendationsAlreadyClosed: cnt(recommendations, (r) => Boolean(r.wasClosed)),
      recommendationsRemoved: cnt(recommendations, (r) => !r.currentId), recommendationsModified: cnt(both, altered), recommendationsUnchanged: cnt(both, (r) => !altered(r)),
      recommendationsStillOpen: cnt(recommendations, (r) => r.lifecycle === 'open' || r.lifecycle === 'overdue'), recommendationsOverdue: cnt(recommendations, (r) => r.isOverdue),
      totalBaselineRecommendations: cnt(recommendations, (r) => Boolean(r.baselineId)), totalCurrentRecommendations: cnt(recommendations, (r) => Boolean(r.currentId)),
    },
  };
}

/**
 * The comparison for some of this study's nodes, counted again. What belongs to no node of
 * this study stays in: nodes and rows that are gone, and recommendations nothing uses.
 */
export function forNodes(diff: RevalidationDiff, shown: Set<string>): RevalidationDiff {
  const keep = (x: { nodeId?: string }) => x.nodeId === undefined || shown.has(x.nodeId);
  return summed({
    ...diff,
    nodes: diff.nodes.filter((n) => n.currentId === undefined || shown.has(n.currentId)),
    rows: diff.rows.filter(keep), safeguards: diff.safeguards.filter(keep), riskChanges: diff.riskChanges.filter(keep),
    recommendations: diff.recommendations.filter((r) => !r.nodeIds.length || r.nodeIds.some((id) => shown.has(id))),
  });
}

/** How many rows got each review answer, in the column's own order. Rows that are gone cannot be reviewed. */
export function reviewCounts(rows: RowDelta[], choices: ReviewChoice[]): { counts: number[]; blank: number } {
  const counts = choices.map(() => 0);
  let blank = 0;
  for (const r of rows) {
    if (r.status === 'removed') continue;
    const at = r.review ? choices.findIndex((c) => c.name === r.review!.name) : -1;
    if (at >= 0) counts[at] = counts[at]! + 1; else blank++;
  }
  return { counts, blank };
}

/** Did the comparison or the team find anything to say about this row? */
export const isWorthListing = (r: RowDelta): boolean => r.status !== 'unchanged' || (r.review !== undefined && r.review.kind !== 'valid');

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const countPart = (consequences: number, causeRecords: number | undefined) =>
  causeRecords ? causeCountLabel(causeRecords, consequences) : plural(consequences, 'consequence', 'consequences');

/** "+1 cause, 3 consequences", "2 modified consequences", "-1 consequence" for a node delta. */
export function nodeCauseParts(n: NodeDelta): string[] {
  return [
    n.addedCauses ? `+${countPart(n.addedCauses, n.addedCauseRecords)}` : '',
    n.modifiedCauses ? `${n.modifiedCauses} modified ${n.modifiedCauses === 1 ? 'consequence' : 'consequences'}` : '',
    n.removedCauses ? `-${countPart(n.removedCauses, n.removedCauseRecords)}` : '',
  ].filter(Boolean);
}

/** "1.1.1a Cause → Consequence": how a consequence is named in deltas. */
export function consequenceLabel(ref: string | undefined, cause: string | undefined, consequence: string | undefined): string {
  const c = cause?.trim() || '(no cause written)';
  const q = consequence?.trim();
  return `${ref ? `${ref} ` : ''}${c}${q ? ` → ${q}` : ''}`;
}
