// Pure logic for the screen: no React and no Tauri, so it is easy to test.
// The shapes below match the Rust structs in crates/hazwright-core.
import type { ColumnType } from './columns';

export type Kind =
  'node' | 'deviation' | 'scenario' | 'link' | 'safeguard' | 'recommendation' | 'setup' | 'lopa' | 'layer' | 'modifier';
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
  /** Something to tell the person about how the study was opened. */
  notice: string | null;
  /** True when the `.hazw` file on disk is encrypted at rest with SQLCipher. */
  encrypted?: boolean;
};

/** Half-typed text: which cell it was in, and what it said. */
export type Draft = { deviation: string; cell: string; text: string };

export type Entries = Map<string, Entry>;

/** Do two wordings differ only in capitals or spacing? Then they are one entry. */
export function sameWording(a: string, b: string) {
  const key = (text: string) => text.trim().split(/\s+/).join(' ').toLowerCase();
  return key(a) === key(b);
}

export const toEntries = (records: Entry[]): Entries => new Map(records.map((r) => [r.id, r]));

export function applyPatch(entries: Entries, patch: Patch): Entries {
  const next = new Map(entries);
  for (const { id, after } of patch.changes) {
    if (after) next.set(id, after);
    else next.delete(id);
  }
  return next;
}

/** Lookups built once per change, so drawing the screen stays quick in large studies. */
export function buildIndex(entries: Entries) {
  const children = new Map<string, Entry[]>();
  const nodes: Entry[] = [];
  const items: Record<ItemKind, Entry[]> = { safeguard: [], recommendation: [] };
  const usage = new Map<string, number>();
  for (const entry of entries.values()) {
    if (entry.kind === 'node') nodes.push(entry);
    if (entry.kind === 'safeguard' || entry.kind === 'recommendation') items[entry.kind].push(entry);
    if (entry.parent) {
      const list = children.get(entry.parent);
      if (list) list.push(entry);
      else children.set(entry.parent, [entry]);
    }
    if (entry.item) usage.set(entry.item, (usage.get(entry.item) ?? 0) + 1);
  }
  const inOrder = (a: Entry, b: Entry) => a.position - b.position;
  nodes.sort(inOrder);
  for (const list of children.values()) list.sort(inOrder);
  return {
    nodes,
    items,
    usage,
    childrenOf: (id: string): Entry[] => children.get(id) ?? [],
  };
}
export type Index = ReturnType<typeof buildIndex>;

/** A link together with the safeguard or recommendation it points to. */
export function linkedItems(entries: Entries, index: Index, scenario: string, kind: ItemKind) {
  return index.childrenOf(scenario).flatMap((link) => {
    const item = link.item ? entries.get(link.item) : undefined;
    return item?.kind === kind ? [{ link, item }] : [];
  });
}

/**
 * Earlier wording that matches what is being typed. Best first:
 * starts with it, then has a word starting with it, then contains every word.
 * Within a group, the most used comes first.
 */
export function suggest(items: Entry[], typed: string, usage: Map<string, number>, taken: Set<string>): Entry[] {
  const query = typed.trim().toLowerCase();
  if (!query) return [];
  const words = query.split(/\s+/);
  const scored: { item: Entry; score: number }[] = [];
  for (const item of items) {
    if (taken.has(item.id)) continue;
    const text = item.text.toLowerCase();
    if (text === query) continue;
    const score = text.startsWith(query)
      ? 0
      : text.split(/[\s-]+/).some((word) => word.startsWith(query))
        ? 1
        : words.every((word) => text.includes(word))
          ? 2
          : -1;
    if (score >= 0) scored.push({ item, score });
  }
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
  const causes: string[] = [];
  for (const link of entries.values()) {
    if (link.item === item && link.parent) causes.push(entries.get(link.parent)?.text || '(no cause written)');
  }
  return causes;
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

/** One column of the cause being discussed, as the projector shows it. */
export type RoomField = {
  id: string;
  name: string;
  type: ColumnType;
  lines: string[];
  /** For a rating: the rank's colour, and the text colour that reads on it. */
  color?: string;
  ink?: string;
};

/** What the projector window shows. */
export type RoomData = {
  title: string;
  node: string;
  intent: string;
  /** The team's own boxes beside the node's name, such as a drawing number. */
  nodeFields: { name: string; value: string }[];
  deviation: string;
  /** The current cause, in the team's columns and order. */
  fields: RoomField[];
  causeNumber: number;
  causeCount: number;
  deviationId: string;
  causeId: string;
  deviationsDone: number;
  deviationCount: number;
  typing: string;
};
