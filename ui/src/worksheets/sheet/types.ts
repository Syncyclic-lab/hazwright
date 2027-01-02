import type { MouseEvent } from 'react';
import type { Action } from '../../study/api';
import type { Column, Width } from '../../study/columns';
import type { Entries, Entry, Index, ItemKind } from '../../study/model';
import type { CausePastePlan } from '../paste';
import type { Matrix } from '../../study/risk';
import type { CellClipboard, CopiedCause, planClear, ProceedingSlice } from '../scenario-copy';
import type { ConsequenceCatalog } from '../sheet-model';

export type Stage = Matrix['stages'][number];

/** What is on the sheet: one deviation, every deviation of one node, or the whole study. */
export type SheetScope = 'deviation' | 'node' | 'study';
export const SCOPES: { id: SheetScope; name: string; about: string }[] = [
  { id: 'deviation', name: 'This deviation', about: 'Only the rows of one deviation' },
  { id: 'node', name: 'This node', about: 'Every deviation of this node on one sheet' },
  { id: 'study', name: 'Whole study', about: 'Every deviation of every node on one sheet' },
];

export type CopiedConsequence = { id: string; label: string; causeId: string };

export type SelectedSheetCell = {
  cell: string;
  causeId: string;
  scenarioId: string;
  deviationId: string;
  nodeId: string;
  columnId: string;
  ref: string;
};

/** A menu that is open at `x`, `y`: for the cell that was right-clicked, or a cause's or consequence's ⋯. */
export type RowMenu = {
  x: number;
  y: number;
  part: 'cell' | 'cause' | 'consequence';
  causeId: string;
  scenarioId: string;
  columnId: string;
  cell: string | null;
};

export type ParkCellTarget = {
  nodeId: string;
  deviationId: string;
  scenarioId: string;
  cellKey: string;
  label: string;
};

export type Edits = {
  setText: (id: string, field: 'text' | 'detail', value: string) => void;
  setValue: (id: string, key: string, value: string) => void;
  setValues: (id: string, values: Record<string, string>) => void;
  addCause: (deviation: string, after: string | null, cause: string, then?: (scenario: string, cause?: string) => string) => void;
  addConsequence: (cause: string, after: string | null) => void;
  addItem: (scenario: string, kind: ItemKind, text: string) => void;
  editItem: (link: Entry, item: Entry, text: string, everywhere: boolean) => void;
  copyCause: (causeId: string) => void;
  copyScenario: (scenarioId: string) => void;
  copyScenarioTo?: (scenarioId: string, targetCause: string, after?: string | null) => void;
  moveConsequence?: (scenarioId: string, targetCause: string, position: number) => void;
  selectScenario?: (scenarioId: string | null, deviationId?: string, fieldId?: string | null, nodeId?: string) => void;
  cutCause?: (causeId: string) => void;
  pasteCause?: (action: Action) => void;
  lopa: (scenarioId: string) => void;
  move: (id: string, by: number) => void;
  remove: (id: string) => void;
  bulkDelete: (causeIds: string[], orderedCauseIds: string[], onDone: () => void) => void;
  /** With a `note`, says so in the floating note, with its Undo button. */
  batch: (label: string, actions: Action[], note?: string) => void;
  /** Owner, due date or status of a recommendation, kept where the Recommendations register keeps it. */
  track: (itemId: string, key: string, value: string) => void;
  pasteCauses: (plan: CausePastePlan) => void;
  draft: (cell: string, text: string | null) => void;
  typing: (scenario: string | null, text: string, cell?: string) => void;
};

export type LinkedRowItem = { link: Entry; item: Entry; uses: number };
export type SubRowLinked = { safeguards: LinkedRowItem[]; recommendations: LinkedRowItem[] };
export type DragDropHint = { causeId: string; scenarioId: string; edge: 'before' | 'after' };

export type LiveCtx = {
  entries: Entries;
  index: Index;
  edits: Edits;
  nodeId: string;
  deviationId: string;
  columns: Column[];
  consequenceCatalog: ConsequenceCatalog;
  onOpenBowtie?: (scenarioId: string) => void;
  onParkCell?: (target: ParkCellTarget) => void;
  onOpenParkingLot?: () => void;
  copiedConsequence: CopiedConsequence | null;
  setCopiedConsequence: (item: CopiedConsequence | null) => void;
  copiedSlice: ProceedingSlice | null;
  copyProceeding: (causeId: string, scenarioId: string, columnId: string, ref: string) => void;
  pasteProceeding: (causeId: string, scenarioId: string) => void;
  copiedCell: CellClipboard | null;
  copyCell: (target: SelectedSheetCell, mode: 'copy' | 'cut') => void;
  pasteCell: (target: SelectedSheetCell) => void;
  planClear: (target: SelectedSheetCell, oneLevel?: boolean) => ReturnType<typeof planClear>;
  /** Empties the cell, or takes the safeguard or recommendation it shows off the row. */
  clearCell: (target: SelectedSheetCell, oneLevel?: boolean) => void;
  copiedCause: CopiedCause | null;
  copyFullCause: (causeId: string, sourceRef: string, mode: 'copy' | 'cut') => void;
  pasteFullCause: (targetDeviationId: string, afterCauseId: string | null) => void;
  openMoveDialog: (scenarioId: string, sourceCauseId: string, label: string) => void;
};

/** Wide enough that an ordinary long word, such as “instrumentation”, fits on one line. */
export const NARROWEST: Record<Width, number> = { narrow: 116, normal: 144, wide: 196 };
export const RATING_WIDTHS: Record<Width, number> = { narrow: 146, normal: 158, wide: 178 };
export const MULTI_RATING_WIDTHS: Record<Width, number> = { narrow: 184, normal: 196, wide: 214 };
export const HEAD_WIDTH = 48;
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const hold = (event: MouseEvent) => event.preventDefault();
export const leave = () => (document.activeElement as HTMLElement | null)?.blur();
