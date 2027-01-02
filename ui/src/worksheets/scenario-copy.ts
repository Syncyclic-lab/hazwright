// Copy a selected worksheet cell, a full cause, or a cell together with every column
// to its right in that scenario, and paste into any target scenario, deviation, or node.
import type { Action, PastedConsequenceInput, ScenarioItemInput } from '../study/api';
import type { Column } from '../study/columns';
import { isCauseSide, ownText, stageOf, valueKey } from '../study/hazop';
import { linkedItems, type Entries, type Index, type ItemKind } from '../study/model';
import { parseRisk, splitListCell } from './paste';
import { likelihoodKey, ratingOf, ratingText, severityKey, type Matrix } from '../study/risk';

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

export type CellClipboardKind = 'cause' | 'consequence' | 'safeguards' | 'recommendations' | 'risk' | 'custom';

export type CellClipboard = {
  mode: 'copy' | 'cut';
  kind: CellClipboardKind;
  columnId: string;
  columnName: string;
  sourceRef: string;
  text?: string;
  /** Human-readable text for custom list columns when pasted into text columns. */
  displayText?: string;
  items?: string[];
  /** Status, owner, due date and so on of each entry in `items`, in the same order. */
  itemValues?: Record<string, string>[];
  singleItem?: boolean;
  riskStageId?: string;
  riskValues?: Record<string, string>;
  preview: string;
};

export type CopiedCause = {
  mode: 'copy' | 'cut';
  sourceCauseId: string;
  sourceRef: string;
  causeText: string;
  causeValues: Record<string, string>;
  /** Set for a cut only, like the `id` of each consequence, so links to them work again after the paste. */
  originalCauseId?: string;
  consequences: PastedConsequenceInput[];
  preview: string;
};

export type CellTarget = {
  cell: string;
  causeId: string;
  scenarioId: string;
  columnId: string;
  ref?: string;
};

const shortPreview = (raw: string, max = 32) => {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return '(empty)';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

function resolveLinkedCell(entries: Entries, cell: string): { linkId: string; itemId: string; kind: ItemKind; text: string; values: Record<string, string> } | null {
  if (!cell || cell.startsWith('add:') || cell.includes(':col:') || cell.includes(':risk:')) return null;
  const colon = cell.indexOf(':');
  if (colon <= 0) return null;
  const linkId = cell.slice(0, colon);
  const itemId = cell.slice(colon + 1);
  const link = entries.get(linkId);
  const item = entries.get(itemId);
  if (link?.kind === 'link' && item && (item.kind === 'safeguard' || item.kind === 'recommendation')) {
    return { linkId: link.id, itemId: item.id, kind: item.kind, text: item.text, values: item.values };
  }
  return null;
}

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

export function captureCellClipboard(
  entries: Entries,
  index: Index,
  columns: Column[],
  matrix: Matrix,
  target: CellTarget,
  mode: 'copy' | 'cut',
): { payload: CellClipboard; cutActions: Action[] } | null {
  const cause = entries.get(target.causeId);
  const scenario = entries.get(target.scenarioId);
  if (!cause || !scenario) return null;

  const col = columns.find((c) => c.id === target.columnId);
  const colName = col?.name ?? target.columnId;
  const sourceRef = target.ref ?? '';

  if (target.columnId === 'cause') {
    const text = cause.text;
    return {
      payload: {
        mode,
        kind: 'cause',
        columnId: 'cause',
        columnName: colName,
        sourceRef,
        text,
        preview: shortPreview(text),
      },
      cutActions: text ? [{ do: 'setText', id: cause.id, field: 'text', value: '' }] : [],
    };
  }

  if (target.columnId === 'consequence') {
    const text = scenario.detail;
    return {
      payload: {
        mode,
        kind: 'consequence',
        columnId: 'consequence',
        columnName: colName,
        sourceRef,
        text,
        preview: shortPreview(text),
      },
      cutActions: text ? [{ do: 'setText', id: scenario.id, field: 'detail', value: '' }] : [],
    };
  }

  if (target.columnId === 'safeguards' || target.columnId === 'recommendations') {
    const itemKind: ItemKind = target.columnId === 'safeguards' ? 'safeguard' : 'recommendation';
    const linkedCell = resolveLinkedCell(entries, target.cell);
    if (linkedCell && linkedCell.kind === itemKind) {
      return {
        payload: {
          mode,
          kind: target.columnId,
          columnId: target.columnId,
          columnName: colName,
          sourceRef,
          text: linkedCell.text,
          items: [linkedCell.text],
          itemValues: [{ ...linkedCell.values }],
          singleItem: true,
          preview: shortPreview(linkedCell.text),
        },
        cutActions: [{ do: 'delete', id: linkedCell.linkId }],
      };
    }
    const linked = linkedItems(entries, index, scenario.id, itemKind);
    const worded = linked.filter((x) => x.item.text.trim() !== '');
    const items = worded.map((x) => x.item.text);
    const preview =
      items.length === 0
        ? '(empty)'
        : items.length === 1
          ? shortPreview(items[0]!)
          : `${items.length} ${itemKind}s`;
    return {
      payload: {
        mode,
        kind: target.columnId,
        columnId: target.columnId,
        columnName: colName,
        sourceRef,
        text: items.join('; '),
        items,
        itemValues: worded.map((x) => ({ ...x.item.values })),
        singleItem: false,
        preview,
      },
      cutActions: linked.map((x) => ({ do: 'delete', id: x.link.id })),
    };
  }

  if (col?.type === 'risk' || target.columnId.startsWith('risk:')) {
    const stageId = col ? stageOf(col) : target.columnId.slice('risk:'.length);
    const riskValues: Record<string, string> = {};
    const clearValues: Record<string, string> = {};
    const lKey = likelihoodKey(stageId);
    riskValues[lKey] = scenario.values[lKey] ?? '';
    clearValues[lKey] = '';
    for (const cat of matrix.categories) {
      const sKey = severityKey(stageId, cat.id);
      riskValues[sKey] = scenario.values[sKey] ?? '';
      clearValues[sKey] = '';
    }
    const hasRating = Object.values(riskValues).some((v) => v.trim() !== '');
    const rated = ratingText(ratingOf(matrix, scenario, stageId));
    return {
      payload: {
        mode,
        kind: 'risk',
        columnId: col?.id ?? target.columnId,
        columnName: colName,
        sourceRef,
        riskStageId: stageId,
        riskValues,
        preview: rated || '(unrated)',
      },
      cutActions: hasRating ? [{ do: 'setValues', id: scenario.id, values: clearValues }] : [],
    };
  }

  if (!col) return null;
  const causeSide = isCauseSide(columns, col.id);
  const owner = causeSide ? cause : scenario;
  const key = valueKey(col.id);
  const rawVal = owner.values[key] ?? '';
  const displayText = col.type === 'list' ? ownText(col, owner) : rawVal;
  return {
    payload: {
      mode,
      kind: 'custom',
      columnId: col.id,
      columnName: col.name,
      sourceRef,
      text: rawVal,
      displayText,
      preview: shortPreview(displayText || rawVal),
    },
    cutActions: rawVal ? [{ do: 'setValues', id: owner.id, values: { [key]: '' } }] : [],
  };
}

/** The value that one box of a rating cell holds, from the box's name (see RiskCell). */
function levelKey(cell: string, matrix: Matrix): string {
  const [stage = '', part, category] = cell.slice(cell.indexOf(':risk:') + ':risk:'.length).split(':');
  return part === 'l' ? likelihoodKey(stage) : severityKey(stage, category ?? matrix.categories[0]?.id ?? '');
}

/**
 * What Delete does on a selected cell: empties it, or takes one safeguard or recommendation off the row.
 * With `oneLevel`, only the severity or frequency box named by the cell. Null when nothing is there.
 */
export function planClear(
  entries: Entries,
  index: Index,
  columns: Column[],
  matrix: Matrix,
  target: CellTarget,
  oneLevel = false,
): { label: string; note: string; actions: Action[]; removes: ItemKind | null } | null {
  const cut = captureCellClipboard(entries, index, columns, matrix, target, 'cut');
  if (!cut?.cutActions.length) return null;
  const { kind, singleItem, columnName } = cut.payload;
  if (kind === 'safeguards' || kind === 'recommendations') {
    // Only ever one: the box for adding another is empty, and Delete there must not take the rest.
    if (!singleItem) return null;
    const removes = kind === 'safeguards' ? 'safeguard' : 'recommendation';
    return { label: `remove ${removes}`, note: `Removed the ${removes} from this row.`, actions: cut.cutActions, removes };
  }
  const plan = { label: `clear ${columnName.toLowerCase()}`, note: `Cleared ${columnName}.`, removes: null };
  if (kind !== 'risk' || !oneLevel) return { ...plan, actions: cut.cutActions };
  const key = levelKey(target.cell, matrix);
  if (!entries.get(target.scenarioId)?.values[key]) return null;
  return { ...plan, actions: [{ do: 'setValues', id: target.scenarioId, values: { [key]: '' } }] };
}

export function buildCellPasteActions(
  clip: CellClipboard,
  target: CellTarget,
  entries: Entries,
  index: Index,
  columns: Column[],
  matrix: Matrix,
): Action[] {
  const targetCause = entries.get(target.causeId);
  const targetScenario = entries.get(target.scenarioId);
  if (!targetCause || !targetScenario) return [];

  const targetCol = columns.find((c) => c.id === target.columnId);

  // Risk -> Risk (supports pasting across stages, e.g. Before -> After)
  if (targetCol?.type === 'risk' || target.columnId.startsWith('risk:')) {
    if (clip.kind !== 'risk' || !clip.riskValues || !clip.riskStageId) return [];
    const targetStageId = targetCol ? stageOf(targetCol) : target.columnId.slice('risk:'.length);
    const nextValues: Record<string, string> = {};
    const srcLKey = likelihoodKey(clip.riskStageId);
    if (srcLKey in clip.riskValues) {
      nextValues[likelihoodKey(targetStageId)] = clip.riskValues[srcLKey] ?? '';
    }
    for (const cat of matrix.categories) {
      const srcSKey = severityKey(clip.riskStageId, cat.id);
      if (srcSKey in clip.riskValues) {
        nextValues[severityKey(targetStageId, cat.id)] = clip.riskValues[srcSKey] ?? '';
      }
    }
    return Object.keys(nextValues).length ? [{ do: 'setValues', id: target.scenarioId, values: nextValues }] : [];
  }

  // Safeguards / Recommendations target
  if (target.columnId === 'safeguards' || target.columnId === 'recommendations') {
    const itemKind: ItemKind = target.columnId === 'safeguards' ? 'safeguard' : 'recommendation';
    const texts =
      clip.items !== undefined
        ? clip.items.map((t) => t.trim()).filter(Boolean)
        : (clip.displayText ?? clip.text ?? '').trim()
          ? [(clip.displayText ?? clip.text ?? '').trim()]
          : [];
    if (!texts.length) return [];

    const targetLinked = resolveLinkedCell(entries, target.cell);
    if (targetLinked && targetLinked.kind === itemKind && texts.length === 1) {
      if (texts[0] === targetLinked.text) return [];
      return [{ do: 'editItem', link: targetLinked.linkId, text: texts[0]!, everywhere: false }];
    }

    const existing = new Set(
      linkedItems(entries, index, target.scenarioId, itemKind).map((x) => x.item.text.trim().toLowerCase()),
    );
    // Used only if the item is gone (cut from its last scenario); one that still exists keeps its own.
    const valuesOf = new Map<string, Record<string, string>>();
    if (clip.kind === target.columnId) {
      clip.items?.forEach((text, i) => valuesOf.set(text.trim(), clip.itemValues?.[i] ?? {}));
    }
    const actions: Action[] = [];
    for (const text of texts) {
      if (!existing.has(text.toLowerCase())) {
        existing.add(text.toLowerCase());
        const values = valuesOf.get(text) ?? {};
        actions.push({
          do: 'addItem',
          scenario: target.scenarioId,
          kind: itemKind,
          text,
          ...(Object.keys(values).length ? { values: { ...values } } : {}),
        });
      }
    }
    return actions;
  }

  // Text-like payload value
  const textValue =
    clip.kind === 'risk'
      ? clip.preview === '(unrated)'
        ? ''
        : clip.preview
      : clip.displayText !== undefined && clip.kind === 'custom'
        ? clip.displayText
        : clip.text ?? clip.items?.join('; ') ?? '';

  if (target.columnId === 'cause') {
    if (textValue === targetCause.text) return [];
    return [{ do: 'setText', id: target.causeId, field: 'text', value: textValue }];
  }

  if (target.columnId === 'consequence') {
    if (textValue === targetScenario.detail) return [];
    return [{ do: 'setText', id: target.scenarioId, field: 'detail', value: textValue }];
  }

  if (!targetCol) return [];
  const owner = isCauseSide(columns, targetCol.id) ? targetCause : targetScenario;
  const key = valueKey(targetCol.id);
  if (targetCol.type === 'list') {
    const raw = (clip.text ?? '').trim();
    const display = textValue.trim();
    if (!raw && !display) {
      return owner.values[key] ? [{ do: 'setValues', id: owner.id, values: { [key]: '' } }] : [];
    }
    const matched =
      targetCol.choices.find((c) => c.id === raw) ??
      targetCol.choices.find((c) => c.name.trim().toLowerCase() === display.toLowerCase()) ??
      targetCol.choices.find((c) => c.name.trim().toLowerCase() === raw.toLowerCase());
    if (!matched) return [];
    if (owner.values[key] === matched.id) return [];
    return [{ do: 'setValues', id: owner.id, values: { [key]: matched.id } }];
  }

  if ((owner.values[key] ?? '') === textValue) return [];
  return [{ do: 'setValues', id: owner.id, values: { [key]: textValue } }];
}

/** Puts one value copied in another program into the selected cell, worded the way typing it would be. */
export function buildTextPasteActions(
  text: string,
  target: CellTarget,
  entries: Entries,
  index: Index,
  columns: Column[],
  matrix: Matrix,
): Action[] {
  const value = text.trim().replace(/\s+/g, ' ');
  if (!value) return [];
  const col = columns.find((c) => c.id === target.columnId);
  if (col?.type === 'risk') {
    const { values, warning } = parseRisk(value, col, matrix);
    return warning || !entries.has(target.scenarioId) ? [] : [{ do: 'setValues', id: target.scenarioId, values }];
  }
  const isList = target.columnId === 'safeguards' || target.columnId === 'recommendations';
  const clip: CellClipboard = {
    mode: 'copy',
    kind: 'custom',
    columnId: '',
    columnName: '',
    sourceRef: '',
    text: value,
    ...(isList ? { items: splitListCell(text) } : {}),
    preview: shortPreview(value),
  };
  return buildCellPasteActions(clip, target, entries, index, columns, matrix);
}

/** What a copied cell puts on the system clipboard. */
export const cellCopyText = (clip: CellClipboard): string =>
  clip.kind === 'risk' ? (clip.preview === '(unrated)' ? '' : clip.preview) : (clip.displayText ?? clip.text ?? '');

/** One line, so pasting it into a box that is being edited stays plain text. */
export const proceedingCopyText = (slice: ProceedingSlice): string =>
  [slice.causeText, slice.consequenceText, ...(slice.safeguards ?? []), ...(slice.recommendations ?? [])]
    .filter((t) => t?.trim())
    .join('; ');

export function captureFullCause(
  entries: Entries,
  index: Index,
  causeId: string,
  sourceRef: string,
  mode: 'copy' | 'cut',
): CopiedCause | null {
  const cause = entries.get(causeId);
  if (!cause) return null;

  const collectItems = (scenarioId: string): ScenarioItemInput[] => {
    const sgs = linkedItems(entries, index, scenarioId, 'safeguard').map((x): ScenarioItemInput => ({
      kind: 'safeguard',
      text: x.item.text,
      ...(Object.keys(x.item.values).length ? { values: { ...x.item.values } } : {}),
      ...(mode === 'cut' ? { id: x.item.id, linkId: x.link.id } : {}),
    }));
    const recs = linkedItems(entries, index, scenarioId, 'recommendation').map((x): ScenarioItemInput => ({
      kind: 'recommendation',
      text: x.item.text,
      ...(Object.keys(x.item.values).length ? { values: { ...x.item.values } } : {}),
      ...(mode === 'cut' ? { id: x.item.id, linkId: x.link.id } : {}),
    }));
    return [...sgs, ...recs];
  };

  if (cause.kind === 'cause') {
    const scenarios = index.childrenOf(cause.id).filter((e) => e.kind === 'scenario');
    const consequences: PastedConsequenceInput[] = scenarios.length
      ? scenarios.map((s) => {
          const items = collectItems(s.id);
          return {
            consequence: s.detail,
            ...(Object.keys(s.values).length ? { values: { ...s.values } } : {}),
            ...(items.length ? { items } : {}),
            ...(mode === 'cut' ? { id: s.id } : {}),
          };
        })
      : [{ consequence: '' }];
    return {
      mode,
      sourceCauseId: cause.id,
      sourceRef,
      causeText: cause.text,
      causeValues: { ...cause.values },
      ...(mode === 'cut' ? { originalCauseId: cause.id } : {}),
      consequences,
      preview: shortPreview(cause.text || sourceRef),
    };
  }

  if (cause.kind === 'scenario') {
    const items = collectItems(cause.id);
    return {
      mode,
      sourceCauseId: cause.id,
      sourceRef,
      causeText: cause.text,
      causeValues: {},
      consequences: [
        {
          consequence: cause.detail,
          ...(Object.keys(cause.values).length ? { values: { ...cause.values } } : {}),
          ...(items.length ? { items } : {}),
          ...(mode === 'cut' ? { id: cause.id } : {}),
        },
      ],
      preview: shortPreview(cause.text || cause.detail || sourceRef),
    };
  }

  return null;
}

export function buildPasteCauseAction(
  copied: CopiedCause,
  targetDeviationId: string,
  afterCauseId: string | null = null,
): Action {
  const [first, ...more] = copied.consequences;
  return {
    do: 'addScenario',
    deviation: targetDeviationId,
    after: afterCauseId,
    cause: copied.causeText,
    ...(Object.keys(copied.causeValues).length ? { causeValues: { ...copied.causeValues } } : {}),
    ...(first?.consequence !== undefined ? { consequence: first.consequence } : {}),
    ...(first?.values && Object.keys(first.values).length ? { values: { ...first.values } } : {}),
    ...(first?.items?.length ? { items: first.items } : {}),
    ...(more.length ? { more } : {}),
    ...(copied.originalCauseId ? { causeId: copied.originalCauseId } : {}),
    ...(first?.id ? { scenarioId: first.id } : {}),
  };
}

/** A cause that got its own id back was moved. Otherwise, such as after Undo of the cut, it is a copy. */
export function pasteCauseNote(action: Action, addedCauseId: string | undefined): string {
  const moved = action.do === 'addScenario' && action.causeId !== undefined && action.causeId === addedCauseId;
  return moved ? 'Moved cause into deviation.' : 'Pasted cause into deviation.';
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
