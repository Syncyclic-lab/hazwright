// Pure worksheet logic: rowSpan grouping, numbering, consequence suggestions,
// duplicate-cause merge planning, delete impact, and keyboard-target resolution.
// No React, no DOM, no Tauri.
import type { Action } from '../study/api';
import { KEY as LOPA_KEY, sheetsOf } from '../study/lopa';
import {
  consequenceLetter,
  consequencesOf,
  sameWording,
  suggest,
  type Entries,
  type Entry,
  type Index,
} from '../study/model';
import { causeGroups, isBlankCauseGroup } from '../study/study-walk';
import type { SheetScope } from './sheet/types';

const normKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export type SheetSubRow = {
  scenario: Entry;
  indexInCause: number;
  /** '' when the cause has one consequence, else 'a', 'b', … */
  letter: string;
  /** Full reference e.g. '1.1.1' or '1.1.1a', or '–' for a blank cause. */
  ref: string;
  isFirst: boolean;
  isLast: boolean;
};

export type SheetCauseGroup = {
  /** The cause record, or legacy scenario when upgrading in-memory fixtures. */
  cause: Entry;
  isLegacy: boolean;
  /** Untouched blank cause (e.g. stray Ctrl+Enter): skipped in numbering and counts. */
  isBlank: boolean;
  /** 1-based among filled causes in this deviation, or null when blank. */
  causeNumber: number | null;
  /** '1.1.1' for filled causes, '–' for blank causes. */
  causeRef: string;
  /** Number of <tr> sub-rows (rowSpan for No., Cause, and cause-side columns). */
  span: number;
  rows: SheetSubRow[];
};

/**
 * Builds the worksheet's cause groups and numbered sub-rows for one deviation.
 * Blank causes are rendered on the sheet so the scribe can still type into them,
 * but they are skipped in numbering ('–') so numbers match exports and secondary screens.
 */
export function buildSheetRows(
  index: Index,
  entries: Entries,
  nodeNumber: number,
  deviationNumber: number,
  deviationId: string,
): SheetCauseGroup[] {
  const groups = causeGroups(index, deviationId);
  const out: SheetCauseGroup[] = [];
  let filled = 0;

  for (const g of groups) {
    if (g.scenarios.length === 0) continue;
    const isBlank = isBlankCauseGroup(index, g.cause, entries);
    let causeNumber: number | null = null;
    let causeRef = '–';
    if (!isBlank) {
      filled++;
      causeNumber = filled;
      causeRef = `${nodeNumber}.${deviationNumber}.${filled}`;
    }
    const span = g.scenarios.length;
    const rows: SheetSubRow[] = g.scenarios.map((scenario, k) => {
      const letter = consequenceLetter(k, span);
      return {
        scenario,
        indexInCause: k,
        letter,
        ref: isBlank ? '–' : `${causeRef}${letter}`,
        isFirst: k === 0,
        isLast: k === span - 1,
      };
    });
    out.push({
      cause: g.cause,
      isLegacy: g.cause.kind !== 'cause',
      isBlank,
      causeNumber,
      causeRef,
      span,
      rows,
    });
  }
  return out;
}

export type ConsequenceCatalog = {
  items: Entry[];
  usage: Map<string, number>;
};

/**
 * Collects unique consequence wordings across the study with their usage counts,
 * so the Consequence cell can suggest earlier wording just like safeguards.
 */
export function buildConsequenceCatalog(entries: Entries): ConsequenceCatalog {
  const byKey = new Map<string, { text: string; count: number }>();
  for (const entry of entries.values()) {
    if (entry.kind !== 'scenario') continue;
    const text = entry.detail.trim().replace(/\s+/g, ' ');
    if (!text) continue;
    const key = text.toLowerCase();
    const hit = byKey.get(key);
    if (hit) hit.count++;
    else byKey.set(key, { text, count: 1 });
  }
  const items: Entry[] = [];
  const usage = new Map<string, number>();
  let pos = 0;
  for (const [key, { text, count }] of byKey) {
    items.push({
      id: key,
      kind: 'scenario',
      parent: null,
      item: null,
      position: pos++,
      text,
      detail: '',
      values: {},
    });
    usage.set(key, count);
  }
  return { items, usage };
}

/** Suggests earlier consequence wording matching what is being typed. */
export function suggestConsequences(
  catalog: ConsequenceCatalog,
  typed: string,
  currentSaved = '',
): Entry[] {
  const taken = new Set<string>();
  const cur = normKey(currentSaved);
  if (cur) taken.add(cur);
  return suggest(catalog.items, typed, catalog.usage, taken);
}

/**
 * Builds the `addItem` actions to link the previous sub-row's safeguards onto `targetScenarioId`
 * in one batch. Deduplicates by normalized wording.
 */
export function sameSafeguardsActions(targetScenarioId: string, prevSafeguardTexts: readonly string[]): Action[] {
  const seen: string[] = [];
  const actions: Action[] = [];
  for (const raw of prevSafeguardTexts) {
    const text = raw.trim();
    if (!text || seen.some((s) => sameWording(s, text))) continue;
    seen.push(text);
    actions.push({ do: 'addItem', scenario: targetScenarioId, kind: 'safeguard', text });
  }
  return actions;
}

export type DuplicateMergeGroup = {
  nodeId: string;
  nodeName: string;
  deviationId: string;
  deviationName: string;
  causeText: string;
  into: Entry;
  from: Entry[];
  /** Consequences that will sit under `into` after merging, in order. */
  consequences: string[];
  /** Number of duplicate cause rows that will be folded into `into`. */
  mergedCount: number;
};

/**
 * Finds causes within the same deviation that share identical normalized cause wording.
 * Blank causes and legacy scenarios are ignored.
 */
export function planDuplicateCauseMerges(
  index: Index,
  entries: Entries,
  scope: { kind: 'deviation'; deviationId: string } | { kind: 'study' },
): DuplicateMergeGroup[] {
  const deviations: { node: Entry; deviation: Entry }[] = [];
  if (scope.kind === 'deviation') {
    const dev = entries.get(scope.deviationId);
    const node = dev?.parent ? entries.get(dev.parent) : undefined;
    if (dev && node) deviations.push({ node, deviation: dev });
  } else {
    for (const node of index.nodes) {
      for (const dev of index.childrenOf(node.id)) {
        if (dev.kind === 'deviation') deviations.push({ node, deviation: dev });
      }
    }
  }

  const out: DuplicateMergeGroup[] = [];
  for (const { node, deviation } of deviations) {
    const buckets = new Map<string, Entry[]>();
    for (const child of index.childrenOf(deviation.id)) {
      if (child.kind !== 'cause') continue;
      const key = normKey(child.text);
      if (!key) continue;
      const list = buckets.get(key);
      if (list) list.push(child);
      else buckets.set(key, [child]);
    }
    for (const list of buckets.values()) {
      if (list.length < 2) continue;
      const [into, ...from] = list;
      const consequences: string[] = [];
      for (const cause of list) {
        for (const sc of consequencesOf(index, cause.id)) {
          consequences.push(sc.detail.trim() || '(no consequence)');
        }
      }
      out.push({
        nodeId: node.id,
        nodeName: node.text.trim() || 'Unnamed node',
        deviationId: deviation.id,
        deviationName: deviation.text.trim() || 'Unnamed deviation',
        causeText: into!.text.trim(),
        into: into!,
        from,
        consequences,
        mergedCount: from.length,
      });
    }
  }
  return out;
}

/** Converts duplicate merge groups into a single undoable Action (one `mergeCauses` or one `batch`). */
export function buildMergeAction(groups: readonly DuplicateMergeGroup[]): Action | null {
  if (groups.length === 0) return null;
  if (groups.length === 1) {
    const g = groups[0]!;
    return { do: 'mergeCauses', into: g.into.id, from: g.from.map((c) => c.id) };
  }
  return {
    do: 'batch',
    label: 'merge rows with the same cause',
    actions: groups.map((g) => ({ do: 'mergeCauses', into: g.into.id, from: g.from.map((c) => c.id) })),
  };
}

export type DeleteImpact = {
  causeCount: number;
  consequenceCount: number;
  scenarioIds: Set<string>;
  lopaSheets: string[];
};

/**
 * Computes what deleting one or more entries (nodes, deviations, causes, or scenarios)
 * will remove, including any LOPA sheets that will lose their HAZOP scenario link.
 */
export function computeDeleteImpact(entries: Entries, index: Index, ids: readonly string[]): DeleteImpact {
  const seenCauses = new Set<string>();
  const scenarioIds = new Set<string>();

  const collectCause = (cause: Entry) => {
    if (seenCauses.has(cause.id)) return;
    seenCauses.add(cause.id);
    for (const sc of consequencesOf(index, cause.id)) scenarioIds.add(sc.id);
  };

  const collectDeviation = (devId: string) => {
    for (const child of index.childrenOf(devId)) {
      if (child.kind === 'cause') collectCause(child);
      else if (child.kind === 'scenario') {
        seenCauses.add(child.id);
        scenarioIds.add(child.id);
      }
    }
  };

  for (const id of ids) {
    const target = entries.get(id);
    if (!target) continue;
    if (target.kind === 'node') {
      for (const dev of index.childrenOf(target.id)) {
        if (dev.kind === 'deviation') collectDeviation(dev.id);
      }
    } else if (target.kind === 'deviation') {
      collectDeviation(target.id);
    } else if (target.kind === 'cause') {
      collectCause(target);
    } else if (target.kind === 'scenario') {
      scenarioIds.add(target.id);
    }
  }

  const lopaSheets = sheetsOf(entries)
    .map((s, i) => ({ sheet: s, label: s.text.trim() || `LOPA sheet ${i + 1}` }))
    .filter(({ sheet }) => scenarioIds.has(sheet.values[LOPA_KEY.from] ?? ''))
    .map(({ label }) => label);

  return {
    causeCount: seenCauses.size,
    consequenceCount: scenarioIds.size,
    scenarioIds,
    lopaSheets,
  };
}

/** What to say after a cut that took the scenario away from LOPA sheets, or null when it took none. */
export function cutCauseNote({ lopaSheets }: Pick<DeleteImpact, 'lopaSheets'>): string | null {
  if (!lopaSheets.length) return null;
  const quoted = lopaSheets.map((name) => `“${name}”`);
  if (quoted.length === 1) {
    return `The cut cause has LOPA sheet ${quoted[0]}. It has no scenario now. Pasting the cause links it again.`;
  }
  const names = `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
  return `The cut cause has LOPA sheets ${names}. They have no scenario now. Pasting the cause links them again.`;
}

/** The cause above `causeId` in its deviation, else the one below, else null. */
export function neighbourCause(entries: Entries, index: Index, causeId: string): string | null {
  const parent = entries.get(causeId)?.parent;
  if (!parent) return null;
  const siblings = index.childrenOf(parent);
  const at = siblings.findIndex((e) => e.id === causeId);
  return (siblings[at - 1] ?? siblings[at + 1])?.id ?? null;
}

/**
 * Resolves the focused cause and sub-row (scenario) from DOM data attributes so
 * keyboard shortcuts work whether focus is in the merged Cause cell or a sub-row.
 */
export function resolveActiveRowTarget(
  entries: Entries,
  index: Index,
  activeScenarioId: string | null,
  activeCauseId: string | null,
): { causeId: string | null; scenarioId: string | null } {
  const scenario = activeScenarioId ? entries.get(activeScenarioId) : undefined;
  const causeFromAttr = activeCauseId ? entries.get(activeCauseId) : undefined;

  if (scenario?.kind === 'scenario') {
    const parent = scenario.parent ? entries.get(scenario.parent) : undefined;
    if (parent?.kind === 'cause') return { causeId: parent.id, scenarioId: scenario.id };
    return { causeId: causeFromAttr?.id ?? scenario.id, scenarioId: scenario.id };
  }
  if (causeFromAttr?.kind === 'cause') {
    const subs = consequencesOf(index, causeFromAttr.id);
    return { causeId: causeFromAttr.id, scenarioId: subs[subs.length - 1]?.id ?? null };
  }
  return { causeId: null, scenarioId: null };
}

/**
 * What to show so that a box in the header can be reached: a node's own boxes are not there for
 * the whole study, and a deviation's name is there only for one deviation. Any other box is on
 * the sheet in every view, so nothing changes.
 */
export function scopeShowing(scope: SheetScope, cell: string, entries: Entries): SheetScope {
  const kind = entries.get(cell.split(':')[0]!)?.kind;
  if (kind === 'deviation') return 'deviation';
  return kind === 'node' && scope === 'study' ? 'node' : scope;
}
