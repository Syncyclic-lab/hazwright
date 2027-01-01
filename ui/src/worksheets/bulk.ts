// Pure multi-row selection helpers and bulk action planners for the HAZOP worksheet.
// No React, no Tauri, no DOM access.
import type { Action } from '../study/api';
import { valueKey } from '../study/hazop';
import { buildIndex, consequencesOf, type Entries } from '../study/model';
import { likelihoodKey, severityKey } from '../study/risk';

export type BulkValueOptions = {
  /** Optional display order used to emit actions in predictable order. */
  orderedIds?: readonly string[];
  /** When true, only rows whose target value is currently empty/unset are updated. */
  onlyIfEmpty?: boolean;
  /** When true, write to cause records directly instead of expanding causes to their consequences. */
  causeSide?: boolean;
};

export type BulkRateInput = {
  /** Likelihood level ID, empty/null to clear, or undefined to leave untouched. */
  likelihood?: string | null;
  /** Severity level IDs keyed by category ID; empty/null clears, undefined leaves untouched. */
  severities?: Record<string, string | null | undefined>;
};

/** Returns a new selection set with `id` toggled on or off. */
export function toggleSelect(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/**
 * Selects a contiguous range between `anchorId` and `targetId` in `orderedIds` display order.
 * Replaces the previous selection unless `additive` is true (e.g., Ctrl+Shift+Click).
 */
export function selectRange(
  selected: ReadonlySet<string>,
  orderedIds: readonly string[],
  anchorId: string,
  targetId: string,
  additive = false,
): Set<string> {
  const targetIndex = orderedIds.indexOf(targetId);
  if (targetIndex < 0) return new Set(selected);

  const next = additive ? new Set(selected) : new Set<string>();
  const anchorIndex = orderedIds.indexOf(anchorId);
  if (anchorIndex < 0) {
    next.add(targetId);
    return next;
  }

  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  for (let i = start; i <= end; i++) {
    next.add(orderedIds[i]!);
  }
  return next;
}

/** Selected IDs ordered by display position and deduplicated. */
function orderedUnique(orderedIds: readonly string[], selected: Iterable<string>): string[] {
  const set = selected instanceof Set ? selected : new Set(selected);
  return orderedIds.filter((id) => set.has(id));
}

/** Resolves selected IDs in display order (when supplied) and deduplicates them. */
function resolveTargets(selected: Iterable<string>, orderedIds?: readonly string[]): string[] {
  if (orderedIds) return orderedUnique(orderedIds, selected);
  return [...new Set(selected)];
}

/** Expands selected cause IDs to their consequence (scenario) IDs when updating scenario-side values. */
function expandScenarioTargets(entries: Entries, ids: string[], causeSide = false): string[] {
  if (causeSide) return ids;
  const hasCause = ids.some((id) => entries.get(id)?.kind === 'cause');
  if (!hasCause) return ids;
  const index = buildIndex(entries);
  const out: string[] = [];
  for (const id of ids) {
    const entry = entries.get(id);
    if (!entry) continue;
    if (entry.kind === 'cause') {
      for (const sc of consequencesOf(index, entry.id)) out.push(sc.id);
    } else {
      out.push(id);
    }
  }
  return out;
}

/**
 * Plans setting a review/status (or any custom column) value across selected rows.
 * Only the targeted column key is emitted in `setValues`, so all other entry values are preserved.
 */
export function planBulkReview(
  entries: Entries,
  selected: Iterable<string>,
  columnId: string,
  value: string,
  options: BulkValueOptions = {},
): Action[] {
  const key = valueKey(columnId);
  const actions: Action[] = [];
  const targets = expandScenarioTargets(entries, resolveTargets(selected, options.orderedIds), options.causeSide);
  for (const id of targets) {
    const entry = entries.get(id);
    if (!entry) continue;
    if (options.onlyIfEmpty && (entry.values[key] ?? '').trim() !== '') continue;
    actions.push({ do: 'setValues', id, values: { [key]: value } });
  }
  return actions;
}

/**
 * Plans applying partial or full risk rating updates at `stageId` across selected rows.
 * Non-mentioned fields (other stages, unmentioned categories, custom columns) are left untouched
 * because only explicitly supplied keys are included in each `setValues` action.
 */
export function planBulkRate(
  entries: Entries,
  selected: Iterable<string>,
  stageId: string,
  rating: BulkRateInput,
  options: BulkValueOptions = {},
): Action[] {
  const patch: Record<string, string> = {};
  if (rating.likelihood !== undefined) {
    patch[likelihoodKey(stageId)] = rating.likelihood ?? '';
  }
  for (const [categoryId, levelId] of Object.entries(rating.severities ?? {})) {
    if (levelId !== undefined) {
      patch[severityKey(stageId, categoryId)] = levelId ?? '';
    }
  }
  const keys = Object.keys(patch);
  if (keys.length === 0) return [];

  const actions: Action[] = [];
  const targets = expandScenarioTargets(entries, resolveTargets(selected, options.orderedIds), false);
  for (const id of targets) {
    const entry = entries.get(id);
    if (!entry) continue;
    const values: Record<string, string> = {};
    for (const key of keys) {
      if (options.onlyIfEmpty && (entry.values[key] ?? '').trim() !== '') continue;
      values[key] = patch[key]!;
    }
    if (Object.keys(values).length > 0) {
      actions.push({ do: 'setValues', id, values });
    }
  }
  return actions;
}

/**
 * Plans moving multiple selected rows together by `by` (negative = up, positive = down).
 * Orders `move` actions so adjacent and non-adjacent selected rows never swap past each
 * other or scramble relative display order, and clamps cleanly at list boundaries.
 */
export function planBulkMove(
  orderedIds: readonly string[],
  selected: Iterable<string>,
  by: number,
): Action[] {
  if (by === 0) return [];
  const step = Math.trunc(by);
  if (step === 0) return [];

  const set = selected instanceof Set ? selected : new Set(selected);
  const selectedIndices: { id: string; index: number }[] = [];
  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i]!;
    if (set.has(id)) selectedIndices.push({ id, index: i });
  }
  if (selectedIndices.length === 0) return [];

  const actions: Action[] = [];
  if (step < 0) {
    // Moving up: process from top to bottom so leading rows clear space for following rows.
    const distance = -step;
    let lastPinned = -1;
    for (const { id, index } of selectedIndices) {
      const target = Math.max(lastPinned + 1, index - distance);
      const delta = target - index;
      if (delta !== 0) actions.push({ do: 'move', id, by: delta });
      lastPinned = target;
    }
  } else {
    // Moving down: process from bottom to top so trailing rows clear space for earlier rows.
    let lastPinned = orderedIds.length;
    for (let i = selectedIndices.length - 1; i >= 0; i--) {
      const { id, index } = selectedIndices[i]!;
      const target = Math.min(lastPinned - 1, index + step);
      const delta = target - index;
      if (delta !== 0) actions.push({ do: 'move', id, by: delta });
      lastPinned = target;
    }
  }
  return actions;
}

/**
 * Plans deleting selected rows in reverse display order so higher indices are removed first.
 */
export function planBulkDelete(orderedIds: readonly string[], selected: Iterable<string>): Action[] {
  const targets = orderedUnique(orderedIds, selected);
  targets.reverse();
  return targets.map((id) => ({ do: 'delete', id }));
}

/**
 * Plans duplicating selected rows in reverse display order so each copy lands directly
 * below its original without shifting earlier target positions.
 * Emits `copyCause` for cause records and `copyScenario` for scenarios.
 */
export function planBulkCopy(orderedIds: readonly string[], selected: Iterable<string>, entries?: Entries): Action[] {
  const targets = orderedUnique(orderedIds, selected);
  targets.reverse();
  return targets.map((id) => (entries?.get(id)?.kind === 'cause' ? { do: 'copyCause', id } : { do: 'copyScenario', id }));
}
