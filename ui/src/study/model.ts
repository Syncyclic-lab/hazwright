// Pure logic for the screen: no React and no Tauri, so it is easy to test.
// The shapes below match the Rust structs in crates/hazwright-core.
import type { ColumnType } from './columns';

export type Kind =
  | 'node'
  | 'deviation'
  /** A cause, typed once. Its consequences are the scenarios beneath it. */
  | 'cause'
  /** One cause–consequence pair (the LOPA scenario): consequence, ratings, links. */
  | 'scenario'
  | 'link'
  | 'safeguard'
  | 'recommendation'
  | 'setup'
  | 'lopa'
  | 'layer'
  | 'modifier';
export type ItemKind = 'safeguard' | 'recommendation';

export type Entry = {
  id: string;
  kind: Kind;
  parent: string | null;
  item: string | null;
  position: number;
  text: string;
  detail: string;
  /** Anything else known about this entry, such as `risk.before.l`. */
  values: Record<string, string>;
};

export type Change = { id: string; before: Entry | null; after: Entry | null };
export type Patch = { changes: Change[]; undo: string | null; redo: string | null };
export type Opened = {
  path: string;
  title: string;
  records: Entry[];
  undo: string | null;
  redo: string | null;
  draft: string | null;
  notice: string | null;
  encrypted?: boolean;
};

/** Half-typed text: which cell it was in, and what it said. */
export type Draft = { deviation: string; cell: string; text: string };

export type Entries = Map<string, Entry>;

const normKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** Do two wordings differ only in capitals or spacing? Then they are one entry. */
export function sameWording(a: string, b: string) {
  return a === b || normKey(a) === normKey(b);
}

export const toEntries = (records: Entry[]): Entries => {
  const map: Entries = new Map();
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    map.set(r.id, r);
  }
  return map;
};

const immutableMaps = new WeakSet<Entries>();

export function applyPatch(entries: Entries, patch: Patch): Entries {
  const { changes } = patch;
  if (changes.length === 0) return entries;
  let mutated = false;
  for (let i = 0; i < changes.length; i++) {
    const { id, after } = changes[i]!;
    if (after ? entries.get(id) !== after : entries.has(id)) {
      mutated = true;
      break;
    }
  }
  if (!mutated) return entries;
  const next = new Map(entries);
  for (let i = 0; i < changes.length; i++) {
    const { id, after } = changes[i]!;
    if (after) next.set(id, after);
    else next.delete(id);
  }
  immutableMaps.add(next);
  return next;
}

const EMPTY_ENTRIES: Entry[] = [];
const inOrder = (a: Entry, b: Entry) => a.position - b.position;

function sortIfNeeded(list: Entry[]) {
  for (let i = 1; i < list.length; i++) {
    if (list[i - 1]!.position > list[i]!.position) {
      list.sort(inOrder);
      return;
    }
  }
}

export type Index = {
  nodes: Entry[];
  items: Record<ItemKind, Entry[]>;
  usage: Map<string, number>;
  childrenOf: (id: string) => Entry[];
};

type CachedIndex = { index: Index; itemLinks: Map<string, Entry[]>; snap: Entry[] };
const indexCache = new WeakMap<Entries, CachedIndex>();

function getValidCached(entries: Entries): CachedIndex | null {
  const cached = indexCache.get(entries);
  if (!cached || cached.snap.length !== entries.size) return null;
  if (entries.size > 256 && immutableMaps.has(entries)) return cached;
  let i = 0;
  for (const e of entries.values()) {
    if (e !== cached.snap[i++]) return null;
  }
  return cached;
}

/** Lookups built once per Entries state and cached by WeakMap reference across all screens. */
export function buildIndex(entries: Entries): Index {
  const valid = getValidCached(entries);
  if (valid) return valid.index;

  const children = new Map<string, Entry[]>();
  const itemLinks = new Map<string, Entry[]>();
  const nodes: Entry[] = [];
  const safeguards: Entry[] = [];
  const recommendations: Entry[] = [];
  const usage = new Map<string, number>();
  const snap: Entry[] = [];

  for (const entry of entries.values()) {
    snap.push(entry);
    const { kind, parent, item } = entry;
    if (kind === 'node') nodes.push(entry);
    else if (kind === 'safeguard') safeguards.push(entry);
    else if (kind === 'recommendation') recommendations.push(entry);

    if (parent) {
      const list = children.get(parent);
      if (list) list.push(entry);
      else children.set(parent, [entry]);
    }
    if (item) {
      usage.set(item, (usage.get(item) ?? 0) + 1);
      const links = itemLinks.get(item);
      if (links) links.push(entry);
      else itemLinks.set(item, [entry]);
    }
  }

  sortIfNeeded(nodes);
  for (const list of children.values()) {
    if (list.length > 1) sortIfNeeded(list);
  }

  const built: Index = {
    nodes,
    items: { safeguard: safeguards, recommendation: recommendations },
    usage,
    childrenOf: (id: string): Entry[] => children.get(id) ?? EMPTY_ENTRIES,
  };
  indexCache.set(entries, { index: built, itemLinks, snap });
  return built;
}

/** A link together with the safeguard or recommendation it points to. */
export function linkedItems(entries: Entries, index: Index, scenario: string, kind: ItemKind) {
  const links = index.childrenOf(scenario);
  if (links.length === 0) return [] as { link: Entry; item: Entry }[];
  const out: { link: Entry; item: Entry }[] = [];
  for (let i = 0; i < links.length; i++) {
    const link = links[i]!;
    const item = link.item ? entries.get(link.item) : undefined;
    if (item?.kind === kind) out.push({ link, item });
  }
  return out;
}

const wordTokensCache = new WeakMap<Entry, { lower: string; words: string[] }>();

function tokensOf(item: Entry) {
  let cached = wordTokensCache.get(item);
  if (!cached) {
    const lower = item.text.toLowerCase();
    cached = { lower, words: lower.split(/[\s-]+/) };
    wordTokensCache.set(item, cached);
  }
  return cached;
}

/**
 * Earlier wording that matches what is being typed. Best first:
 * starts with it, then has a word starting with it, then contains every word.
 * Within a group, the most used comes first.
 */
export function suggest(items: Entry[], typed: string, usage: Map<string, number>, taken: Set<string>): Entry[] {
  const query = typed.trim().toLowerCase();
  if (!query || items.length === 0) return [];
  const words = query.split(/\s+/);
  const scored: { item: Entry; score: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (taken.has(item.id)) continue;
    const { lower, words: itemWords } = tokensOf(item);
    if (lower === query) continue;
    let score = -1;
    if (lower.startsWith(query)) score = 0;
    else if (itemWords.some((w) => w.startsWith(query))) score = 1;
    else if (words.every((w) => lower.includes(w))) score = 2;
    if (score >= 0) scored.push({ item, score });
  }
  if (scored.length === 0) return [];
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (usage.get(b.item.id) ?? 0) - (usage.get(a.item.id) ?? 0) ||
      a.item.text.localeCompare(b.item.text),
  );
  return scored.slice(0, 5).map((s) => s.item);
}

/** Every cause that relies on an item, shown before a shared wording is changed. */
export function causesUsing(entries: Entries, item: string): string[] {
  let cached = getValidCached(entries);
  if (!cached) {
    buildIndex(entries);
    cached = indexCache.get(entries) ?? null;
  }
  const links = cached?.itemLinks.get(item);
  if (!links) return [];
  const causes: string[] = [];
  for (let i = 0; i < links.length; i++) {
    const parent = links[i]!.parent;
    const scenario = parent ? entries.get(parent) : undefined;
    if (scenario) causes.push(causeText(entries, scenario) || '(no cause written)');
  }
  return causes;
}

// ---- Causes and their consequences --------------------------------------------------
// The tree is node > deviation > cause > scenario > link. A cause is stored once; each
// scenario beneath it is one consequence of that cause, with its own ratings, safeguards,
// recommendations and right-hand columns. LOPA sheets, P&ID pins and bowties point at a
// scenario, because a LOPA scenario is one cause with one consequence.

/** The causes under a deviation, in order. */
export function causesOf(index: Index, deviation: string): Entry[] {
  const list = index.childrenOf(deviation);
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.kind !== 'cause') return list.filter((e) => e.kind === 'cause');
  }
  return list;
}

/** The consequences (scenarios) of one cause, in order. */
export function consequencesOf(index: Index, cause: string): Entry[] {
  const list = index.childrenOf(cause);
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.kind !== 'scenario') return list.filter((e) => e.kind === 'scenario');
  }
  return list;
}

const scenariosCache = new WeakMap<Index, Map<string, Entry[]>>();

/** Every scenario under a deviation, cause by cause, in worksheet order. */
export function scenariosOf(index: Index, deviation: string): Entry[] {
  let perIndex = scenariosCache.get(index);
  if (!perIndex) {
    perIndex = new Map();
    scenariosCache.set(index, perIndex);
  }
  const hit = perIndex.get(deviation);
  if (hit) return hit;
  const out: Entry[] = [];
  const causes = causesOf(index, deviation);
  for (let i = 0; i < causes.length; i++) {
    const subs = consequencesOf(index, causes[i]!.id);
    for (let j = 0; j < subs.length; j++) out.push(subs[j]!);
  }
  perIndex.set(deviation, out);
  return out;
}

/** The cause a scenario belongs to. */
export function causeOf(entries: Entries, scenario: Entry): Entry | undefined {
  const parent = scenario.parent ? entries.get(scenario.parent) : undefined;
  return parent?.kind === 'cause' ? parent : undefined;
}

/** The cause wording of a scenario, read from its single cause record. */
export function causeText(entries: Entries, scenario: Entry): string {
  if (scenario.kind === 'cause') return scenario.text;
  return causeOf(entries, scenario)?.text ?? scenario.text;
}

/** The deviation a cause or scenario sits under. */
export function deviationOf(entries: Entries, entry: Entry): Entry | undefined {
  let cur: Entry | undefined = entry;
  for (let hops = 0; cur && hops < 3; hops++) {
    if (cur.kind === 'deviation') return cur;
    cur = cur.parent ? entries.get(cur.parent) : undefined;
  }
  return cur?.kind === 'deviation' ? cur : undefined;
}

/**
 * Letter for a consequence within its cause: '' when the cause has only one,
 * otherwise 'a', 'b', … 'z', 'aa', 'ab', … so 1.1.1a and 1.1.1b.
 */
export function consequenceLetter(indexInCause: number, countInCause: number): string {
  if (countInCause <= 1) return '';
  let n = indexInCause;
  let out = '';
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** "2 causes, 3 consequences" style counts. */
export function causeCountLabel(causes: number, consequences: number): string {
  const c = `${causes} ${causes === 1 ? 'cause' : 'causes'}`;
  return `${c}, ${consequences} ${consequences === 1 ? 'consequence' : 'consequences'}`;
}

/** Our own starter list, built from the usual HAZOP guidewords. */
export const DEFAULT_DEVIATIONS = [
  'No flow',
  'More flow',
  'Less flow',
  'Reverse flow',
  'High pressure',
  'Low pressure',
  'High temperature',
  'Low temperature',
  'High level',
  'Low level',
  'Wrong material or contamination',
  'Loss of containment',
];

export type RoomField = {
  id: string;
  name: string;
  type: ColumnType;
  lines: string[];
  /** Parallel entry ids for linked item fields (safeguards, recommendations) so live edits match in place. */
  itemIds?: string[];
  /** Index of the line currently being edited live in place, if any. */
  liveIndex?: number;
  color?: string;
  ink?: string;
};

export type RoomLiveEdit = {
  cell: string;
  fieldId: string;
  ownerId?: string;
  itemId?: string;
  isAdd?: boolean;
  text: string;
};

export type RoomMatrixStagePin = {
  stageId: string;
  stageName: string;
  sevId: string;
  likId: string;
  label: string;
  color: string;
  ink: string;
};

export type RoomMatrixContext = {
  severities: { id: string; code: string; name: string }[];
  likelihoods: { id: string; code: string; name: string }[];
  risks: { id: string; name: string; color: string; action: string }[];
  cells: string[][];
  severityOnRows: boolean;
  pins: RoomMatrixStagePin[];
};

export type RoomPidContext = {
  activeNodeId: string;
  activeNodeName: string;
  activeNodeIndex: number;
  activeScenarioId: string;
  documents: { id: string; name: string; assetId?: string; pageCount: number; dataBase64?: string }[];
  markups: {
    id: string;
    docId: string;
    page: number;
    kind: string;
    nodeId?: string;
    color: string;
    linetype?: string;
    points: { x: number; y: number }[];
    text?: string;
    strokeWidth?: number;
    layer: string;
    visible?: boolean;
  }[];
  pins: {
    id: string;
    docId: string;
    page: number;
    x: number;
    y: number;
    pinMode: string;
    nodeId: string;
    deviationId: string;
    scenarioId: string;
    label: string;
  }[];
  layers: Record<string, boolean>;
  drawings: { number: string; title: string; rev: string }[];
};

export type RoomLopaScreen = {
  id: string;
  title: string;
  initiatingEvent: string;
  initiatingFrequency: string;
  targetFrequency: string;
  mitigatedFrequency: string;
  verdictState: 'met' | 'check' | 'short' | 'incomplete';
  verdictText: string;
  verdictNote?: string;
  independenceWarnings?: string[];
  layers: { name: string; pfd: string; counted: boolean }[];
  modifiers: { name: string; pfd: string }[];
};

export type RoomChecklistScreen = {
  title: string;
  done: number;
  total: number;
  items: { section: string; prompt: string; status: string; notes: string }[];
};

export type RoomSiblingConsequence = {
  id: string;
  letter: string;
  detail: string;
  rating: string;
  color?: string;
  ink?: string;
};

/** A record of an earlier study, read for a revalidation. */
export type StudyRecord = Entry;

export type RoomViewMode = 'hazop' | 'lopa' | 'checklists' | 'setup' | 'pid' | 'other';

export type RoomData = {
  title: string;
  node: string;
  nodeId?: string;
  intent: string;
  nodeFields: { name: string; value: string }[];
  deviation: string;
  fields: RoomField[];
  causeNumber: number;
  causeCount: number;
  causeEntryId?: string;
  deviationId: string;
  causeId: string;
  /** How far this node has got, or null when the study hides progress. */
  progress: { done: number; total: number; words: string } | null;
  typing: string;
  liveEdit?: RoomLiveEdit | null;
  selectedFieldId?: string | null;
  activeView?: RoomViewMode;
  activeViewLabel?: string;
  allConsequences?: RoomSiblingConsequence[];
  matrixContext?: RoomMatrixContext;
  pidContext?: RoomPidContext;
  lopaScreen?: RoomLopaScreen | null;
  checklistScreen?: RoomChecklistScreen | null;
  appearance?: { fontStack: string; accentColor: string; badgeStyle: string };
};

/** The first record of this kind that a change added. */
export const created = (patch: Patch, kind: Entry['kind']) => patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;
