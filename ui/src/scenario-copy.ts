// Copy a selected worksheet cell together with every column to its right in that scenario,
// and paste that proceeding slice into any target scenario in any deviation or node.
import type { Action } from './api';
import type { Column } from './columns';
import { isCauseSide, stageOf, valueKey } from './hazop';
import { linkedItems, type Entries, type Index } from './model';
import { likelihoodKey, severityKey, type Matrix } from './risk';

export type ProceedingSlice = {
  startColumnId: string;
  startColumnName: string;
  sourceRef: string;
  columnNames: string[];
  causeText?: string;
  causeValues: Record<string, string>;
  consequenceText?: string;
  scenarioValues: Record<string, string>;
  safeguards?: string[];
  recommendations?: string[];
};

/** Maps any worksheet `data-cell` identifier back to its column id. */
export function columnIdFromCell(cell: string, entries?: Entries): string {
  if (!cell) return 'cause';
  if (cell.endsWith(':text') || cell.startsWith('add:cause:')) return 'cause';
  if (cell.endsWith(':detail')) return 'consequence';
  if (cell.startsWith('add:safeguard:')) return 'safeguards';
  if (cell.startsWith('add:recommendation:')) return 'recommendations';
  const riskIdx = cell.indexOf(':risk:');
  if (riskIdx >= 0) {
    const rest = cell.slice(riskIdx + ':risk:'.length);
    const stageId = rest.split(':')[0] ?? rest;
    return `risk:${stageId}`;
  }
  const colIdx = cell.indexOf(':col:');
  if (colIdx >= 0) return cell.slice(colIdx + ':col:'.length);
  // Existing linked item cell format: `${linkId}:${itemId}`
  const colon = cell.indexOf(':');
  if (colon > 0 && entries) {
    const itemId = cell.slice(colon + 1);
    const item = entries.get(itemId);
    if (item?.kind === 'safeguard') return 'safeguards';
    if (item?.kind === 'recommendation') return 'recommendations';
  }
  return 'cause';
}

export function captureProceedingSlice(
  entries: Entries,
  index: Index,
  columns: Column[],
  matrix: Matrix,
  causeId: string,
  scenarioId: string,
  startColumnId: string,
  sourceRef: string,
): ProceedingSlice | null {
  const cause = entries.get(causeId);
  const scenario = entries.get(scenarioId);
  if (!cause || !scenario) return null;

  const startAt = Math.max(0, columns.findIndex((c) => c.id === startColumnId));
  const targetCols = columns.slice(startAt);
  if (!targetCols.length) return null;

  const slice: ProceedingSlice = {
    startColumnId: targetCols[0]!.id,
    startColumnName: targetCols[0]!.name,
    sourceRef,
    columnNames: targetCols.map((c) => c.name),
    causeValues: {},
    scenarioValues: {},
  };

  for (const col of targetCols) {
    if (col.id === 'cause') {
      slice.causeText = cause.text;
    } else if (col.id === 'consequence') {
      slice.consequenceText = scenario.detail;
    } else if (col.id === 'safeguards') {
      slice.safeguards = linkedItems(entries, index, scenarioId, 'safeguard').map((x) => x.item.text);
    } else if (col.id === 'recommendations') {
      slice.recommendations = linkedItems(entries, index, scenarioId, 'recommendation').map((x) => x.item.text);
    } else if (col.type === 'risk') {
      const stageId = stageOf(col);
      const lKey = likelihoodKey(stageId);
      slice.scenarioValues[lKey] = scenario.values[lKey] ?? '';
      for (const cat of matrix.categories) {
        const sKey = severityKey(stageId, cat.id);
        slice.scenarioValues[sKey] = scenario.values[sKey] ?? '';
      }
    } else if (isCauseSide(columns, col.id)) {
      const k = valueKey(col.id);
      slice.causeValues[k] = cause.values[k] ?? '';
    } else {
      const k = valueKey(col.id);
      slice.scenarioValues[k] = scenario.values[k] ?? '';
    }
  }

  return slice;
}

export function buildProceedingPasteActions(
  slice: ProceedingSlice,
  targetCauseId: string,
  targetScenarioId: string,
  entries: Entries,
  index: Index,
): Action[] {
  const actions: Action[] = [];
  if (slice.causeText !== undefined && slice.causeText.trim() !== '') {
    actions.push({ do: 'setText', id: targetCauseId, field: 'text', value: slice.causeText });
  }

  const nextCauseValues: Record<string, string> = {};
  for (const [key, value] of Object.entries(slice.causeValues)) {
    if (value.trim() !== '') nextCauseValues[key] = value;
  }
  if (Object.keys(nextCauseValues).length > 0) {
    actions.push({ do: 'setValues', id: targetCauseId, values: nextCauseValues });
  }

  if (slice.consequenceText !== undefined && slice.consequenceText.trim() !== '') {
    actions.push({ do: 'setText', id: targetScenarioId, field: 'detail', value: slice.consequenceText });
  }

  // Group risk.<stage>.* keys so a rated stage copies whole (preserving blanks for its other categories),
  // while a completely unrated stage is omitted so it never erases ratings on the target row.
  const riskByStage = new Map<string, [string, string][]>();
  const nonRiskValues: Record<string, string> = {};
  for (const [key, value] of Object.entries(slice.scenarioValues)) {
    const match = /^risk\.([^.]+)\./.exec(key);
    if (match) {
      const stageId = match[1]!;
      const list = riskByStage.get(stageId);
      if (list) list.push([key, value]);
      else riskByStage.set(stageId, [[key, value]]);
    } else if (value.trim() !== '') {
      nonRiskValues[key] = value;
    }
  }

  const nextScenarioValues: Record<string, string> = {};
  for (const pairs of riskByStage.values()) {
    const stageHasRating = pairs.some(([, value]) => value.trim() !== '');
    if (!stageHasRating) continue;
    for (const [key, value] of pairs) {
      nextScenarioValues[key] = value;
    }
  }
  Object.assign(nextScenarioValues, nonRiskValues);

  if (Object.keys(nextScenarioValues).length > 0) {
    actions.push({ do: 'setValues', id: targetScenarioId, values: nextScenarioValues });
  }
  if (slice.safeguards?.length) {
    const existing = new Set(
      linkedItems(entries, index, targetScenarioId, 'safeguard').map((x) => x.item.text.trim().toLowerCase()),
    );
    for (const text of slice.safeguards) {
      if (text.trim() && !existing.has(text.trim().toLowerCase())) {
        actions.push({ do: 'addItem', scenario: targetScenarioId, kind: 'safeguard', text });
      }
    }
  }
  if (slice.recommendations?.length) {
    const existing = new Set(
      linkedItems(entries, index, targetScenarioId, 'recommendation').map((x) => x.item.text.trim().toLowerCase()),
    );
    for (const text of slice.recommendations) {
      if (text.trim() && !existing.has(text.trim().toLowerCase())) {
        actions.push({ do: 'addItem', scenario: targetScenarioId, kind: 'recommendation', text });
      }
    }
  }
  return actions;
}
