// Study-wide Find & Replace engine. Pure logic: no React and no Tauri.
import type { Action } from './api';
import type { Column } from './columns';
import { ownText, setupOf as hazopOf, valueKey } from './hazop';
import { causeOf, KEY, rowsOf, setupOf as lopaOf, sheetsOf } from './lopa';
import { buildIndex, linkedItems, sameWording, type Entries, type Entry, type Index, type ItemKind } from './model';
import { detailsOf, nodeKey } from './report';

export type SearchArea = 'hazop' | 'lopa';

export type SearchKind =
  | 'node'
  | 'deviation'
  | 'cause'
  | 'consequence'
  | 'safeguard'
  | 'recommendation'
  | 'column'
  | 'lopa'
  | 'layer'
  | 'modifier';

export const SEARCH_KIND_LABELS: Record<SearchKind, string> = {
  node: 'Node',
  deviation: 'Deviation',
  cause: 'Cause',
  consequence: 'Consequence',
  safeguard: 'Safeguard',
  recommendation: 'Recommendation',
  column: 'Custom column',
  lopa: 'LOPA sheet',
  layer: 'Protection layer',
  modifier: 'Modifier',
};

export type JumpTarget = {
  view: 'hazop' | 'lopa';
  nodeId?: string;
  deviationId?: string;
  scenarioId?: string;
  sheetId?: string;
  cell?: string;
};

export type TextSnippet = {
  text: string;
  start: number;
  end: number;
};

export type SearchMatch = {
  /** Stable identifier for this specific match occurrence. */
  id: string;
  area: SearchArea;
  kind: SearchKind;
  /** The Entry that holds the matched text (item id for safeguards/recommendations). */
  entryId: string;
  /** Storage slot on the Entry. */
  slot:
    | { type: 'field'; field: 'text' | 'detail' }
    | { type: 'value'; key: string }
    | { type: 'item'; linkId: string; allLinkIds: string[] };
  /** Short context label shown beside the snippet, e.g. `1.2.1 · High pressure`. */
  context: string;
  /** Which field matched, e.g. `Cause`, `Design intent`, `Owner`, `Safeguard`. */
  fieldLabel: string;
  /** Reference code if applicable (`1.2.1`, `S1`, `R2`, `LOPA 1`). */
  ref?: string;
  /** Node id containing this match, if any (also resolved for linked LOPA sheets). */
  nodeId?: string;
  /** Full text in which the match occurred. */
  fullText: string;
  /** Exact UTF-16 span of the match inside `fullText`. */
  matchStart: number;
  matchEnd: number;
  /** Cropped preview snippet with match offsets inside `snippet.text`. */
  snippet: TextSnippet;
  /** Where clicking the match should jump. */
  target: JumpTarget;
  /** Whether `planReplace` can emit a safe Action for this match. */
  replaceable: boolean;
  /** Explanation when `replaceable` is false (e.g. pick-list column). */
  readOnlyReason?: string;
  /** True when a safeguard/recommendation is linked to more than one cause. */
  shared: boolean;
  /** Number of HAZOP causes affected if this shared item is reworded everywhere. */
  affectedCauses: number;
  /** Cause refs (`1.2.1`, ...) affected by this item. */
  causeRefs: string[];
};

export type SearchOptions = {
  matchCase?: boolean;
  wholeWord?: boolean;
  areas?: SearchArea[];
  kinds?: SearchKind[];
  nodeId?: string;
  /** Maximum characters to include before/after the match in snippet previews. */
  snippetContext?: number;
};

export type ReplaceOptions = {
  /** For shared safeguards/recommendations: update every linked cause (default true) or only the first link. */
  everywhere?: boolean;
};

export type ReplacePlanItem = {
  entryId: string;
  kind: SearchKind;
  fieldLabel: string;
  context: string;
  ref?: string;
  before: string;
  after: string;
  matchCount: number;
  shared: boolean;
  affectedCauses: number;
  causeRefs: string[];
  action: Action;
};

export type ReplacePlan = {
  actions: Action[];
  items: ReplacePlanItem[];
  skipped: { match: SearchMatch; reason: string }[];
  affectedSharedCount: number;
  totalReplacements: number;
  warnings: string[];
};

type SearchableField = {
  area: SearchArea;
  kind: SearchKind;
  entryId: string;
  slot: SearchMatch['slot'];
  context: string;
  fieldLabel: string;
  ref?: string;
  nodeId?: string;
  nodeIds?: string[];
  text: string;
  target: JumpTarget;
  replaceable: boolean;
  readOnlyReason?: string;
  shared: boolean;
  affectedCauses: number;
  causeRefs: string[];
};

const WORD_CHAR = /[\p{L}\p{N}_]/u;

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR.test(ch);
}

/** Finds every literal occurrence of `query` in `text`, respecting case and whole-word flags. */
export function findOccurrences(
  text: string,
  query: string,
  matchCase = false,
  wholeWord = false,
): { start: number; end: number }[] {
  if (!query || !text) return [];
  const haystack = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  if (!needle.length) return [];

  const spans: { start: number; end: number }[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    const end = at + needle.length;
    const wordOk = !wholeWord || (!isWordChar(text[at - 1]) && !isWordChar(text[end]));
    if (wordOk) {
      spans.push({ start: at, end });
      from = end; // non-overlapping matches
    } else {
      from = at + 1;
    }
  }
  return spans;
}

/** Builds a cropped preview snippet centered around `[start, end]`. */
export function makeSnippet(text: string, start: number, end: number, contextChars = 48): TextSnippet {
  const flat = text.replace(/\s+/g, ' ');
  // If whitespace normalization shifted lengths, keep original text so offsets stay exact.
  const source = flat.length === text.length ? flat : text;
  const rawLeft = Math.max(0, start - contextChars);
  const rawRight = Math.min(source.length, end + contextChars);

  let left = rawLeft;
  if (left > 0) {
    const space = source.indexOf(' ', left);
    if (space > left && space < start) left = space + 1;
  }
  let right = rawRight;
  if (right < source.length) {
    const space = source.lastIndexOf(' ', right);
    if (space > end && space < right) right = space;
  }

  const prefix = left > 0 ? '…' : '';
  const suffix = right < source.length ? '…' : '';
  const body = source.slice(left, right);
  return {
    text: `${prefix}${body}${suffix}`,
    start: prefix.length + (start - left),
    end: prefix.length + (end - left),
  };
}

function collectCauseRefs(entries: Entries, index: Index) {
  const details = detailsOf(entries);
  const refs = new Map<string, string>();
  const itemInfo = new Map<
    string,
    {
      ref: string;
      item: Entry;
      causes: { causeId: string; ref: string; nodeId: string; deviationId: string; linkId: string }[];
    }
  >();
  const counts = { safeguard: 0, recommendation: 0 };
  const letter = { safeguard: 'S', recommendation: 'R' };

  // Mirror report-content.ts ordering so refs match printed reports.
  const orderedNodes = index.nodes.map((node, i) => ({
    node,
    number: i + 1,
    inReport: details[nodeKey(node.id)] !== 'out',
  }));
  const passOrder = [
    ...orderedNodes.filter((n) => n.inReport),
    ...orderedNodes.filter((n) => !n.inReport),
  ];

  for (const { node, number } of passOrder) {
    index.childrenOf(node.id).forEach((deviation, d) => {
      index.childrenOf(deviation.id).forEach((cause, c) => {
        const ref = `${number}.${d + 1}.${c + 1}`;
        refs.set(cause.id, ref);
        for (const kind of ['safeguard', 'recommendation'] as ItemKind[]) {
          for (const { link, item } of linkedItems(entries, index, cause.id, kind)) {
            const known = itemInfo.get(item.id);
            const loc = { causeId: cause.id, ref, nodeId: node.id, deviationId: deviation.id, linkId: link.id };
            if (known) known.causes.push(loc);
            else itemInfo.set(item.id, { ref: `${letter[kind]}${++counts[kind]}`, item, causes: [loc] });
          }
        }
      });
    });
  }

  return { refs, itemInfo };
}

function collectCustomColumnFields(
  column: Column,
  entry: Entry,
  base: Omit<SearchableField, 'kind' | 'slot' | 'fieldLabel' | 'text' | 'target' | 'replaceable' | 'readOnlyReason'>,
  target: JumpTarget,
): SearchableField | null {
  const isList = column.type === 'list';
  const text = isList ? ownText(column, entry) : (entry.values[valueKey(column.id)] ?? '');
  if (!text) return null;
  return {
    ...base,
    kind: 'column',
    slot: { type: 'value', key: valueKey(column.id) },
    fieldLabel: column.name,
    text,
    target,
    replaceable: !isList,
    readOnlyReason: isList ? 'Pick-list column: change choices in Study setup' : undefined,
  };
}

function collectFields(entries: Entries, index: Index): SearchableField[] {
  const fields: SearchableField[] = [];
  const hazop = hazopOf(entries);
  const lopa = lopaOf(entries);
  const { refs, itemInfo } = collectCauseRefs(entries, index);
  const customCauseCols = hazop.columns.filter((c) => !c.builtin && c.type !== 'risk');
  const nodeFields = hazop.nodeFields;
  const customLopaCols = lopa.columns.filter((c) => c.type !== 'risk');

  index.nodes.forEach((node, n) => {
    const nodeNum = n + 1;
    const nodeLabel = `Node ${nodeNum}: ${node.text || '(unnamed)'}`;
    const nodeBase = {
      area: 'hazop' as const,
      entryId: node.id,
      context: nodeLabel,
      nodeId: node.id,
      shared: false,
      affectedCauses: 0,
      causeRefs: [] as string[],
    };

    if (node.text) {
      fields.push({
        ...nodeBase,
        kind: 'node',
        slot: { type: 'field', field: 'text' },
        fieldLabel: 'Node name',
        ref: String(nodeNum),
        text: node.text,
        target: { view: 'hazop', nodeId: node.id },
        replaceable: true,
      });
    }
    if (node.detail) {
      fields.push({
        ...nodeBase,
        kind: 'node',
        slot: { type: 'field', field: 'detail' },
        fieldLabel: 'Design intent',
        ref: String(nodeNum),
        text: node.detail,
        target: { view: 'hazop', nodeId: node.id },
        replaceable: true,
      });
    }
    for (const col of nodeFields) {
      const colField = collectCustomColumnFields(
        col,
        node,
        { ...nodeBase, ref: String(nodeNum) },
        { view: 'hazop', nodeId: node.id, cell: `node:${node.id}:col:${col.id}` },
      );
      if (colField) fields.push(colField);
    }

    index.childrenOf(node.id).forEach((deviation, d) => {
      const devRef = `${nodeNum}.${d + 1}`;
      if (deviation.text) {
        fields.push({
          area: 'hazop',
          kind: 'deviation',
          entryId: deviation.id,
          slot: { type: 'field', field: 'text' },
          context: `${devRef} · ${node.text || `Node ${nodeNum}`}`,
          fieldLabel: 'Deviation',
          ref: devRef,
          nodeId: node.id,
          text: deviation.text,
          target: { view: 'hazop', nodeId: node.id, deviationId: deviation.id },
          replaceable: true,
          shared: false,
          affectedCauses: 0,
          causeRefs: [],
        });
      }

      index.childrenOf(deviation.id).forEach((cause) => {
        const ref = refs.get(cause.id) ?? devRef;
        const context = `${ref} · ${deviation.text || 'Deviation'}`;
        const causeBase = {
          area: 'hazop' as const,
          entryId: cause.id,
          context,
          ref,
          nodeId: node.id,
          shared: false,
          affectedCauses: 1,
          causeRefs: [ref],
        };

        if (cause.text) {
          fields.push({
            ...causeBase,
            kind: 'cause',
            slot: { type: 'field', field: 'text' },
            fieldLabel: 'Cause',
            text: cause.text,
            target: { view: 'hazop', nodeId: node.id, deviationId: deviation.id, scenarioId: cause.id, cell: `${cause.id}:text` },
            replaceable: true,
          });
        }
        if (cause.detail) {
          fields.push({
            ...causeBase,
            kind: 'consequence',
            slot: { type: 'field', field: 'detail' },
            fieldLabel: 'Consequence',
            text: cause.detail,
            target: { view: 'hazop', nodeId: node.id, deviationId: deviation.id, scenarioId: cause.id, cell: `${cause.id}:detail` },
            replaceable: true,
          });
        }
        for (const col of customCauseCols) {
          const colField = collectCustomColumnFields(
            col,
            cause,
            causeBase,
            { view: 'hazop', nodeId: node.id, deviationId: deviation.id, scenarioId: cause.id, cell: `${cause.id}:col:${col.id}` },
          );
          if (colField) fields.push(colField);
        }
      });
    });
  });

  // Shared safeguards & recommendations: emitted once per unique item so Replace All stays consistent.
  for (const { ref, item, causes } of itemInfo.values()) {
    if (!item.text || !causes.length) continue;
    const first = causes[0]!;
    const kind = item.kind as ItemKind;
    const causeRefs = causes.map((c) => c.ref);
    const shared = causes.length > 1;
    fields.push({
      area: 'hazop',
      kind,
      entryId: item.id,
      slot: { type: 'item', linkId: first.linkId, allLinkIds: causes.map((c) => c.linkId) },
      context: shared ? `${ref} · Used on ${causes.length} causes (${causeRefs.slice(0, 3).join(', ')}${causeRefs.length > 3 ? ', …' : ''})` : `${ref} · Cause ${first.ref}`,
      fieldLabel: kind === 'safeguard' ? 'Safeguard' : 'Recommendation',
      ref,
      nodeId: first.nodeId,
      nodeIds: [...new Set(causes.map((c) => c.nodeId))],
      text: item.text,
      target: {
        view: 'hazop',
        nodeId: first.nodeId,
        deviationId: first.deviationId,
        scenarioId: first.causeId,
        cell: `add:${kind}:${first.causeId}`,
      },
      replaceable: true,
      shared,
      affectedCauses: causes.length,
      causeRefs,
    });
  }

  // LOPA sheets, protection layers, modifiers, and custom LOPA columns.
  sheetsOf(entries).forEach((sheet, s) => {
    const sheetRef = `LOPA ${s + 1}`;
    const from = causeOf(entries, sheet);
    const linkedNodeId = from?.node.id;
    const causeRef = from ? refs.get(from.cause.id) : undefined;
    const sheetContext = sheet.text ? `${sheetRef} · ${sheet.text}` : sheetRef;
    const sheetBase = {
      area: 'lopa' as const,
      entryId: sheet.id,
      context: causeRef ? `${sheetContext} (Cause ${causeRef})` : sheetContext,
      ref: sheetRef,
      nodeId: linkedNodeId,
      shared: false,
      affectedCauses: causeRef ? 1 : 0,
      causeRefs: causeRef ? [causeRef] : [],
    };

    if (sheet.text) {
      fields.push({
        ...sheetBase,
        kind: 'lopa',
        slot: { type: 'field', field: 'text' },
        fieldLabel: 'LOPA title',
        text: sheet.text,
        target: { view: 'lopa', sheetId: sheet.id, nodeId: linkedNodeId, cell: `lopa:${sheet.id}:text` },
        replaceable: true,
      });
    }
    if (sheet.detail) {
      fields.push({
        ...sheetBase,
        kind: 'lopa',
        slot: { type: 'field', field: 'detail' },
        fieldLabel: 'LOPA consequence',
        text: sheet.detail,
        target: { view: 'lopa', sheetId: sheet.id, nodeId: linkedNodeId, cell: `lopa:${sheet.id}:detail` },
        replaceable: true,
      });
    }
    const eventText = sheet.values[KEY.event] ?? '';
    if (eventText) {
      fields.push({
        ...sheetBase,
        kind: 'lopa',
        slot: { type: 'value', key: KEY.event },
        fieldLabel: 'Initiating event',
        text: eventText,
        target: { view: 'lopa', sheetId: sheet.id, nodeId: linkedNodeId, cell: `lopa:${sheet.id}:event` },
        replaceable: true,
      });
    }
    for (const col of customLopaCols) {
      const colField = collectCustomColumnFields(
        col,
        sheet,
        sheetBase,
        { view: 'lopa', sheetId: sheet.id, nodeId: linkedNodeId, cell: `lopa:${sheet.id}:col:${col.id}` },
      );
      if (colField) fields.push(colField);
    }

    for (const layer of rowsOf(index, sheet.id, 'layer')) {
      if (!layer.text) continue;
      fields.push({
        ...sheetBase,
        entryId: layer.id,
        kind: 'layer',
        slot: { type: 'field', field: 'text' },
        fieldLabel: 'Protection layer',
        text: layer.text,
        target: { view: 'lopa', sheetId: sheet.id, nodeId: linkedNodeId, cell: `layer:${layer.id}` },
        replaceable: true,
      });
    }

    for (const modifier of rowsOf(index, sheet.id, 'modifier')) {
      if (!modifier.text) continue;
      fields.push({
        ...sheetBase,
        entryId: modifier.id,
        kind: 'modifier',
        slot: { type: 'field', field: 'text' },
        fieldLabel: 'Conditional modifier',
        text: modifier.text,
        target: { view: 'lopa', sheetId: sheet.id, nodeId: linkedNodeId, cell: `modifier:${modifier.id}` },
        replaceable: true,
      });
    }
  });

  return fields;
}

/** Searches across the whole study (HAZOP + LOPA) and returns matches with snippets and jump targets. */
export function searchStudy(entries: Entries, query: string, options: SearchOptions = {}): SearchMatch[] {
  const trimmed = query;
  if (!trimmed) return [];
  const { matchCase = false, wholeWord = false, areas, kinds, nodeId, snippetContext = 48 } = options;
  const areaSet = areas?.length ? new Set(areas) : null;
  const kindSet = kinds?.length ? new Set(kinds) : null;

  const index = buildIndex(entries);
  const fields = collectFields(entries, index);
  const matches: SearchMatch[] = [];

  for (const field of fields) {
    if (areaSet && !areaSet.has(field.area)) continue;
    if (kindSet && !kindSet.has(field.kind)) continue;
    if (nodeId) {
      const inNode = field.nodeIds ? field.nodeIds.includes(nodeId) : field.nodeId === nodeId;
      if (!inNode) continue;
    }

    const spans = findOccurrences(field.text, trimmed, matchCase, wholeWord);
    spans.forEach((span, i) => {
      const slotKey =
        field.slot.type === 'field' ? field.slot.field : field.slot.type === 'value' ? field.slot.key : 'item';
      matches.push({
        id: `${field.entryId}:${slotKey}:${span.start}-${span.end}:${i}`,
        area: field.area,
        kind: field.kind,
        entryId: field.entryId,
        slot: field.slot,
        context: field.context,
        fieldLabel: field.fieldLabel,
        ref: field.ref,
        nodeId: field.nodeId,
        fullText: field.text,
        matchStart: span.start,
        matchEnd: span.end,
        snippet: makeSnippet(field.text, span.start, span.end, snippetContext),
        target: field.target,
        replaceable: field.replaceable,
        readOnlyReason: field.readOnlyReason,
        shared: field.shared,
        affectedCauses: field.affectedCauses,
        causeRefs: field.causeRefs,
      });
    });
  }

  return matches;
}

/** Applies non-overlapping span replacements from end to start so offsets stay exact. */
function applySpans(text: string, spans: { start: number; end: number }[], replacement: string): string {
  const sorted = [...spans].sort((a, b) => b.start - a.start);
  let next = text;
  let lastStart = Infinity;
  for (const span of sorted) {
    if (span.end > lastStart) continue; // skip overlapping duplicate match
    next = next.slice(0, span.start) + replacement + next.slice(span.end);
    lastStart = span.start;
  }
  return next;
}

/**
 * Turns selected search matches into concrete, safe `Action[]` compatible with
 * the existing Rust command handler:
 * - `setText` for nodes, deviations, causes, consequences, LOPA sheets/layers/modifiers
 * - `setValues` (merged per entry) for custom text columns and LOPA initiating event
 * - `editItem` for shared safeguards and recommendations (never `setText`, which Rust rejects)
 */
export function planReplace(
  matches: SearchMatch[],
  replacement: string,
  entries?: Entries,
  options: ReplaceOptions = {},
): ReplacePlan {
  const { everywhere = true } = options;
  const skipped: { match: SearchMatch; reason: string }[] = [];
  const warnings: string[] = [];

  // Group replaceable matches by entryId + slot so multiple hits in one field apply together.
  const fieldGroups = new Map<string, { matches: SearchMatch[]; field: 'text' | 'detail' }>();
  const valueGroups = new Map<string, { entryId: string; byKey: Map<string, SearchMatch[]> }>();
  const itemGroups = new Map<string, SearchMatch[]>();

  for (const match of matches) {
    if (!match.replaceable) {
      skipped.push({ match, reason: match.readOnlyReason ?? 'This match cannot be replaced automatically' });
      continue;
    }
    if (match.slot.type === 'field') {
      const key = `${match.entryId}:${match.slot.field}`;
      const existing = fieldGroups.get(key);
      if (existing) existing.matches.push(match);
      else fieldGroups.set(key, { matches: [match], field: match.slot.field });
    } else if (match.slot.type === 'value') {
      let group = valueGroups.get(match.entryId);
      if (!group) {
        group = { entryId: match.entryId, byKey: new Map() };
        valueGroups.set(match.entryId, group);
      }
      const list = group.byKey.get(match.slot.key) ?? [];
      list.push(match);
      group.byKey.set(match.slot.key, list);
    } else {
      const list = itemGroups.get(match.entryId) ?? [];
      list.push(match);
      itemGroups.set(match.entryId, list);
    }
  }

  const items: ReplacePlanItem[] = [];
  const actions: Action[] = [];
  let affectedSharedCount = 0;
  let totalReplacements = 0;

  for (const { matches: groupMatches, field } of fieldGroups.values()) {
    const first = groupMatches[0]!;
    const after = applySpans(
      first.fullText,
      groupMatches.map((m) => ({ start: m.matchStart, end: m.matchEnd })),
      replacement,
    );
    if (after === first.fullText) continue;
    const action: Action = { do: 'setText', id: first.entryId, field, value: after };
    actions.push(action);
    totalReplacements += groupMatches.length;
    items.push({
      entryId: first.entryId,
      kind: first.kind,
      fieldLabel: first.fieldLabel,
      context: first.context,
      ref: first.ref,
      before: first.fullText,
      after,
      matchCount: groupMatches.length,
      shared: false,
      affectedCauses: first.affectedCauses,
      causeRefs: first.causeRefs,
      action,
    });
  }

  for (const group of valueGroups.values()) {
    const values: Record<string, string> = {};
    const changedItems: ReplacePlanItem[] = [];
    for (const [key, keyMatches] of group.byKey.entries()) {
      const first = keyMatches[0]!;
      const after = applySpans(
        first.fullText,
        keyMatches.map((m) => ({ start: m.matchStart, end: m.matchEnd })),
        replacement,
      );
      if (after === first.fullText) continue;
      values[key] = after;
      totalReplacements += keyMatches.length;
      changedItems.push({
        entryId: first.entryId,
        kind: first.kind,
        fieldLabel: first.fieldLabel,
        context: first.context,
        ref: first.ref,
        before: first.fullText,
        after,
        matchCount: keyMatches.length,
        shared: false,
        affectedCauses: first.affectedCauses,
        causeRefs: first.causeRefs,
        action: { do: 'setValues', id: group.entryId, values: { [key]: after } },
      });
    }
    if (!changedItems.length) continue;
    const mergedAction: Action = { do: 'setValues', id: group.entryId, values };
    actions.push(mergedAction);
    for (const item of changedItems) {
      items.push({ ...item, action: mergedAction });
    }
  }

  for (const groupMatches of itemGroups.values()) {
    const first = groupMatches[0]!;
    if (first.slot.type !== 'item') continue;
    const after = applySpans(
      first.fullText,
      groupMatches.map((m) => ({ start: m.matchStart, end: m.matchEnd })),
      replacement,
    );
    if (after === first.fullText) continue;
    // Rust edit_item deletes the link when given empty text (even when everywhere: true).
    if (!after.trim()) {
      for (const m of groupMatches) {
        skipped.push({
          match: m,
          reason: `Cannot replace ${m.ref ?? m.fieldLabel} with empty text (would unlink it instead of rewording)`,
        });
      }
      warnings.push(
        `Skipped ${first.ref ?? first.fieldLabel}: empty wording would unlink it from its cause.`,
      );
      continue;
    }

    if (entries) {
      const collision = [...entries.values()].find(
        (e) =>
          (e.kind === 'safeguard' || e.kind === 'recommendation') &&
          e.kind === first.kind &&
          e.id !== first.entryId &&
          sameWording(e.text, after),
      );
      if (collision) {
        warnings.push(
          `${first.ref ?? first.fieldLabel} will merge with existing ${first.kind} “${collision.text}”.`,
        );
      }
    }

    const action: Action = { do: 'editItem', link: first.slot.linkId, text: after, everywhere };
    actions.push(action);
    totalReplacements += groupMatches.length;
    if (first.shared && everywhere) affectedSharedCount += 1;
    items.push({
      entryId: first.entryId,
      kind: first.kind,
      fieldLabel: first.fieldLabel,
      context: first.context,
      ref: first.ref,
      before: first.fullText,
      after,
      matchCount: groupMatches.length,
      shared: first.shared,
      affectedCauses: everywhere ? first.affectedCauses : 1,
      causeRefs: everywhere ? first.causeRefs : first.causeRefs.slice(0, 1),
      action,
    });
  }

  if (affectedSharedCount > 0) {
    warnings.unshift(
      `${affectedSharedCount} shared ${affectedSharedCount === 1 ? 'item' : 'items'} will update across multiple causes.`,
    );
  }

  return { actions, items, skipped, affectedSharedCount, totalReplacements, warnings };
}
