// The Scribe sheet: the node's header on top, one cause group per cause with one <tr>
// per consequence sub-row under it. No., Cause, and cause-side columns span all sub-rows
// of the cause via rowSpan; Consequence, ratings, safeguards, recommendations, LOPA, and
// right-hand columns belong to each sub-row.
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Action, LanCellLock } from './api';
import { planBulkCopy, planBulkMove, planBulkReview, selectRange, toggleSelect } from './bulk';
import { Cell } from './Cell';
import { shares, type Column, type Width } from './columns';
import { boxAfterCause, isCauseSide, isMergedColumn, layout, ownText, stageOf, valueKey, type HazopSetup } from './hazop';
import { frequencyWords, setupOf, summarize, targetFor } from './lopa';
import { ContextMenu, Menu, type MenuItem } from './Menu';
import { causeCountLabel, causesUsing, suggest, type Draft, type Entries, type Entry, type Index, type ItemKind } from './model';
import { NodeBanner } from './NodeBanner';
import { isMultiCellPaste, planCausePaste, type CausePastePlan } from './paste';
import {
  DEVIATION_STATUS_KEY,
  DEVIATION_STATUS_LABELS,
  deviationStatusOf,
  type DeviationStatus,
} from './quality';
import type { Matrix } from './risk';
import { RiskCell } from './RiskCell';
import { lopaPills, NO_LOPA, type Pill } from './row';
import { RowHead, SubRowStrip } from './RowHead';
import {
  buildProceedingPasteActions,
  captureProceedingSlice,
  columnIdFromCell,
  type ProceedingSlice,
} from './scenario-copy';
import type { ParkingLotItem } from './session-log';
import {
  buildConsequenceCatalog,
  buildSheetRows,
  sameSafeguardsActions,
  suggestConsequences,
  type ConsequenceCatalog,
  type SheetCauseGroup,
} from './sheet-model';
import type { TagCatalogEntry } from './tags';
import { Button, Dialog } from './ui';
import './hazop-rows.scss';

type Stage = Matrix['stages'][number];

export type CopiedConsequence = { id: string; label: string; causeId: string };
export type SelectedSheetCell = {
  cell: string;
  causeId: string;
  scenarioId: string;
  deviationId: string;
  columnId: string;
  ref: string;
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
  selectScenario?: (scenarioId: string | null, deviationId?: string) => void;
  lopa: (scenarioId: string) => void;
  move: (id: string, by: number) => void;
  remove: (id: string) => void;
  bulkDelete: (causeIds: string[], orderedCauseIds: string[], onDone: () => void) => void;
  batch: (label: string, actions: Action[]) => void;
  pasteCauses: (plan: CausePastePlan) => void;
  draft: (cell: string, text: string | null) => void;
  typing: (scenario: string | null, text: string, cell?: string) => void;
};

type Props = {
  entries: Entries;
  index: Index;
  node: Entry;
  deviation: Entry;
  setup: HazopSetup;
  matrix: Matrix;
  restored: Draft | null;
  edits: Edits;
  tagCatalog?: TagCatalogEntry[];
  viewAllDeviations?: boolean;
  onToggleViewAllDeviations?: () => void;
  copiedConsequence?: CopiedConsequence | null;
  onCopyConsequence?: (item: CopiedConsequence | null) => void;
  copiedSlice?: ProceedingSlice | null;
  onCopySlice?: (slice: ProceedingSlice | null) => void;
  parkingLot?: ParkingLotItem[];
  onParkCell?: (target: ParkCellTarget) => void;
  onOpenParkingLot?: () => void;
  onOpenBowtieFromScenario?: (scenarioId: string) => void;
  onSetDeviationStatus?: (deviationId: string, status: DeviationStatus) => void;
  onOpenMergeDuplicates?: () => void;
  lanLocks?: LanCellLock[];
  onEditingCellChange?: (cell: string | null) => void;
  onBlockedEdit?: (message: string) => void;
};

const NARROWEST: Record<Width, number> = { narrow: 96, normal: 124, wide: 164 };
const RATING_WIDTHS: Record<Width, number> = { narrow: 120, normal: 134, wide: 158 };
const HEAD_WIDTH = 48;
const STRIP_WIDTH = 276;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const hold = (event: MouseEvent) => event.preventDefault();
const leave = () => (document.activeElement as HTMLElement | null)?.blur();

type LinkedRowItem = { link: Entry; item: Entry; uses: number };
type SubRowLinked = { safeguards: LinkedRowItem[]; recommendations: LinkedRowItem[] };
type DragDropHint = { causeId: string; scenarioId: string; edge: 'before' | 'after' };

type LiveCtx = {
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
  openMoveDialog: (scenarioId: string, sourceCauseId: string, label: string) => void;
};

function cellKeyForColumn(causeId: string, scenarioId: string, column: Column, merged: boolean): string {
  if (column.id === 'cause') return `${causeId}:text`;
  if (column.id === 'consequence') return `${scenarioId}:detail`;
  if (column.id === 'safeguards') return `add:safeguard:${scenarioId}`;
  if (column.id === 'recommendations') return `add:recommendation:${scenarioId}`;
  if (column.type === 'risk') return `${scenarioId}:risk:${stageOf(column)}`;
  return merged ? `${causeId}:col:${column.id}` : `${scenarioId}:col:${column.id}`;
}

const placeItems = (id: string, at: number, count: number, what: string, edits: Edits) =>
  [
    { name: `Move ${what} up`, run: () => edits.move(id, -1), disabled: at <= 0 },
    { name: `Move ${what} down`, run: () => edits.move(id, 1), disabled: at >= count - 1 },
    { name: `Delete ${what}`, run: () => edits.remove(id) },
  ] as const;

function causeMenu(
  causeId: string,
  deviationId: string,
  lastScenarioId: string,
  at: number,
  count: number,
  ctxRef: MutableRefObject<LiveCtx>,
): MenuItem[] {
  const { edits, copiedConsequence } = ctxRef.current;
  const [up, down, remove] = placeItems(causeId, at, count, 'cause', edits);
  return [
    { name: '+ Consequence', keys: 'Ctrl+Shift+Enter', run: () => edits.addConsequence(causeId, lastScenarioId) },
    ...(copiedConsequence && edits.copyScenarioTo
      ? [
          {
            name: `Paste consequence (“${copiedConsequence.label.slice(0, 28)}”)`,
            run: () => edits.copyScenarioTo!(copiedConsequence.id, causeId, lastScenarioId),
          },
        ]
      : []),
    { name: 'Add cause below', run: () => edits.addCause(deviationId, causeId, '', (_s, c) => `${c ?? _s}:text`) },
    { name: 'Copy cause', keys: 'Ctrl+D', run: () => edits.copyCause(causeId) },
    { ...up, keys: 'Alt+Up' },
    { ...down, keys: 'Alt+Down' },
    { ...remove, keys: 'Ctrl+Shift+Del' },
  ];
}

function subRowContextMenu(
  causeId: string,
  deviationId: string,
  causeAt: number,
  causeCount: number,
  scenarioId: string,
  subAt: number,
  subCount: number,
  subRef: string,
  columnId: string,
  ctxRef: MutableRefObject<LiveCtx>,
  hasBowtie: boolean,
): MenuItem[] {
  const { edits, nodeId, columns, onParkCell, copiedConsequence, setCopiedConsequence, copiedSlice, copyProceeding, pasteProceeding, openMoveDialog, entries } =
    ctxRef.current;
  const [cUp, cDown, cDel] = placeItems(causeId, causeAt, causeCount, 'cause', edits);
  const [sUp, sDown, sDel] = placeItems(scenarioId, subAt, subCount, 'consequence', edits);
  const scenarioText = entries.get(scenarioId)?.detail.trim() || subRef;
  const targetCol = columns.find((c) => c.id === columnId);
  const merged = targetCol ? isCauseSide(columns, targetCol.id) : columnId === 'cause';
  const cellKey = targetCol ? cellKeyForColumn(causeId, scenarioId, targetCol, merged) : `${scenarioId}:detail`;
  return [
    ...(onParkCell
      ? [
          {
            name: 'Add to Parking Lot (link cell)',
            run: () =>
              onParkCell({
                nodeId,
                deviationId,
                scenarioId,
                cellKey,
                label: `${subRef} · ${targetCol?.name ?? columnId}`,
              }),
          },
        ]
      : []),
    {
      name: 'Copy this cell & proceeding →',
      keys: 'Ctrl+Shift+C',
      run: () => copyProceeding(causeId, scenarioId, columnId, subRef),
    },
    ...(copiedSlice
      ? [
          {
            name: `Paste proceeding (${copiedSlice.startColumnName} →)`,
            keys: 'Ctrl+Shift+V',
            run: () => pasteProceeding(causeId, scenarioId),
          },
        ]
      : []),
    { name: '+ Consequence', keys: 'Ctrl+Shift+Enter', run: () => edits.addConsequence(causeId, scenarioId) },
    {
      name: 'Copy consequence (to paste elsewhere)',
      run: () => setCopiedConsequence({ id: scenarioId, label: scenarioText, causeId }),
    },
    ...(copiedConsequence && edits.copyScenarioTo
      ? [
          {
            name: 'Paste copied consequence here',
            run: () => edits.copyScenarioTo!(copiedConsequence.id, causeId, scenarioId),
          },
        ]
      : []),
    { name: 'Duplicate consequence in this cause', run: () => edits.copyScenario(scenarioId) },
    ...(edits.moveConsequence
      ? [{ name: 'Move consequence to cause…', run: () => openMoveDialog(scenarioId, causeId, scenarioText) }]
      : []),
    { ...sUp, keys: 'Alt+Shift+Up' },
    { ...sDown, keys: 'Alt+Shift+Down' },
    { ...sDel },
    ...(hasBowtie ? [{ name: 'Open BowTie view', run: () => ctxRef.current.onOpenBowtie?.(scenarioId) }] : []),
    { name: 'Add cause below', run: () => edits.addCause(deviationId, causeId, '', (_s, c) => `${c ?? _s}:text`) },
    { name: 'Copy cause', keys: 'Ctrl+D', run: () => edits.copyCause(causeId) },
    { ...cUp, keys: 'Alt+Up' },
    { ...cDown, keys: 'Alt+Down' },
    { ...cDel, keys: 'Ctrl+Shift+Del' },
  ];
}

type CauseGroupProps = {
  group: SheetCauseGroup;
  deviationId: string;
  causeIndex: number;
  totalCauses: number;
  isSelected: boolean;
  selectedCellId: string | null;
  editingCellId: string | null;
  hasCopiedConsequence: boolean;
  dragScenarioId: string | null;
  dropHint: DragDropHint | null;
  pillsByScenario: Map<string, Pill>;
  linkedByScenario: Map<string, SubRowLinked>;
  parkedByCell: Map<string, ParkingLotItem[]>;
  lanLockByCell: Map<string, LanCellLock>;
  restored: Draft | null;
  columns: Column[];
  mergedColIds: Set<string>;
  stripColIndex: number;
  stageByCol: Map<string, Stage>;
  matrix: Matrix;
  lopaTarget: (severity: string) => string | null;
  nodeId: string;
  tagCatalog?: TagCatalogEntry[];
  hasBowtie: boolean;
  liveUsage: Pick<Map<string, number>, 'get'>;
  consequenceUsage: Pick<Map<string, number>, 'get'>;
  ctxRef: MutableRefObject<LiveCtx>;
  onSelectCell: (sel: SelectedSheetCell) => void;
  onStartEdit: (cell: string) => boolean | void;
  onExitEdit: () => void;
  onNavigateGrid: (fromCell: string, dir: 'up' | 'down' | 'left' | 'right') => void;
  onPointerDownScenario: (event: ReactPointerEvent<HTMLElement>, scenarioId: string) => void;
  onToggleRow: (causeId: string, shiftKey: boolean) => void;
  onContextMenu: (event: MouseEvent, causeId: string, deviationId: string, scenarioId: string, subRef: string, colId: string) => void;
};

function sameLinked(a: LinkedRowItem[], b: LinkedRowItem[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.link !== y.link || x.item !== y.item || x.uses !== y.uses) return false;
  }
  return true;
}

function sameCauseGroupProps(a: CauseGroupProps, b: CauseGroupProps): boolean {
  const dropMatches = (d: DragDropHint | null, causeId: string) => (d && d.causeId === causeId ? `${d.scenarioId}:${d.edge}` : '');
  const cellInGroup = (cellId: string | null, g: SheetCauseGroup, linkedMap: Map<string, SubRowLinked>) => {
    if (!cellId) return '';
    if (cellId.startsWith(`${g.cause.id}:`)) return cellId;
    for (const r of g.rows) {
      if (cellId.startsWith(`${r.scenario.id}:`) || cellId.endsWith(`:${r.scenario.id}`)) return cellId;
      const lnk = linkedMap.get(r.scenario.id);
      if (lnk?.safeguards.some((x) => cellId === `${x.link.id}:${x.item.id}` || cellId.startsWith(`${x.link.id}:`))) return cellId;
      if (lnk?.recommendations.some((x) => cellId === `${x.link.id}:${x.item.id}` || cellId.startsWith(`${x.link.id}:`))) return cellId;
    }
    return '';
  };
  if (
    a.group.cause !== b.group.cause ||
    a.group.causeRef !== b.group.causeRef ||
    a.group.span !== b.group.span ||
    a.deviationId !== b.deviationId ||
    a.causeIndex !== b.causeIndex ||
    a.totalCauses !== b.totalCauses ||
    a.isSelected !== b.isSelected ||
    a.hasCopiedConsequence !== b.hasCopiedConsequence ||
    a.dragScenarioId !== b.dragScenarioId ||
    dropMatches(a.dropHint, a.group.cause.id) !== dropMatches(b.dropHint, b.group.cause.id) ||
    cellInGroup(a.selectedCellId, a.group, a.linkedByScenario) !== cellInGroup(b.selectedCellId, b.group, b.linkedByScenario) ||
    cellInGroup(a.editingCellId, a.group, a.linkedByScenario) !== cellInGroup(b.editingCellId, b.group, b.linkedByScenario) ||
    a.restored !== b.restored ||
    a.parkedByCell !== b.parkedByCell ||
    a.lanLockByCell !== b.lanLockByCell ||
    a.columns !== b.columns ||
    a.mergedColIds !== b.mergedColIds ||
    a.stripColIndex !== b.stripColIndex ||
    a.matrix !== b.matrix ||
    a.lopaTarget !== b.lopaTarget ||
    a.nodeId !== b.nodeId ||
    a.tagCatalog !== b.tagCatalog ||
    a.hasBowtie !== b.hasBowtie
  ) {
    return false;
  }
  for (let i = 0; i < a.group.rows.length; i++) {
    const ra = a.group.rows[i]!;
    const rb = b.group.rows[i]!;
    if (ra.scenario !== rb.scenario || ra.ref !== rb.ref || ra.letter !== rb.letter) return false;
    const pa = a.pillsByScenario.get(ra.scenario.id) ?? NO_LOPA;
    const pb = b.pillsByScenario.get(rb.scenario.id) ?? NO_LOPA;
    if (pa.state !== pb.state || pa.text !== pb.text || pa.sheet !== pb.sheet) return false;
    const la = a.linkedByScenario.get(ra.scenario.id);
    const lb = b.linkedByScenario.get(rb.scenario.id);
    if (!la || !lb) return false;
    if (!sameLinked(la.safeguards, lb.safeguards) || !sameLinked(la.recommendations, lb.recommendations)) return false;
  }
  return true;
}

const CauseGroupRows = memo(function CauseGroupRows(p: CauseGroupProps) {
  const {
    group,
    deviationId,
    causeIndex,
    totalCauses,
    isSelected,
    selectedCellId,
    editingCellId,
    hasCopiedConsequence,
    dragScenarioId,
    dropHint,
    pillsByScenario,
    linkedByScenario,
    parkedByCell,
    lanLockByCell,
    restored,
    columns,
    mergedColIds,
    stripColIndex,
    stageByCol,
    matrix,
    lopaTarget,
    nodeId,
    tagCatalog,
    hasBowtie,
    liveUsage,
    consequenceUsage,
    ctxRef,
    onSelectCell,
    onStartEdit,
    onExitEdit,
    onNavigateGrid,
    onPointerDownScenario,
    onToggleRow,
    onContextMenu,
  } = p;

  const { cause, causeRef, span, rows } = group;
  const lastScenarioId = rows[rows.length - 1]!.scenario.id;
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);
  const onDraft = useCallback((c: string, t: string | null) => ctxRef.current.edits.draft(c, t), [ctxRef]);

  const [cUp, cDown, cDel] = placeItems(cause.id, causeIndex, totalCauses, 'cause', ctxRef.current.edits);

  const renderMergedBox = (column: Column) => {
    const firstRow = rows[0]!;
    const firstScenario = firstRow.scenario;
    const onFocusCause = (cellName: string) => (t: string) => ctxRef.current.edits.typing(firstScenario.id, t, cellName);
    if (column.id === 'cause') {
      const cellName = `${cause.id}:text`;
      return (
        <>
          <Cell
            key={cellName}
            cell={cellName}
            label={column.name}
            value={cause.text}
            restored={saved(cellName)}
            tagCatalog={tagCatalog}
            preferredNodeId={nodeId}
            managedSelection
            selected={selectedCellId === cellName}
            editing={editingCellId === cellName}
            onSelectCell={() =>
              onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: firstScenario.id, deviationId, columnId: 'cause', ref: firstRow.ref })
            }
            onStartEdit={() => onStartEdit(cellName)}
            onExitEdit={onExitEdit}
            onNavigateGrid={(dir) => onNavigateGrid(cellName, dir)}
            onCommit={(t) => ctxRef.current.edits.setText(cause.id, 'text', t)}
            onDraft={onDraft}
            onFocusText={onFocusCause(cellName)}
          />
          <div className="cause-bar">
            <button
              type="button"
              className="plain add-consequence-btn"
              tabIndex={-1}
              aria-label="Add consequence"
              title="Add another consequence for this cause (Ctrl+Shift+Enter)"
              onMouseDown={hold}
              onClick={() => {
                leave();
                ctxRef.current.edits.addConsequence(cause.id, lastScenarioId);
              }}
            >
              + Consequence
            </button>
            {hasCopiedConsequence && ctxRef.current.edits.copyScenarioTo && (
              <button
                type="button"
                className="plain paste-consequence-btn"
                tabIndex={-1}
                aria-label={`Paste copied consequence into cause ${causeRef}`}
                title="Paste copied consequence into this cause"
                onMouseDown={hold}
                onClick={() => {
                  leave();
                  const copied = ctxRef.current.copiedConsequence;
                  if (copied) ctxRef.current.edits.copyScenarioTo?.(copied.id, cause.id, lastScenarioId);
                }}
              >
                Paste cons.
              </button>
            )}
            <div className="cause-bar-extra" role="toolbar" aria-label={`Quick actions for cause ${causeRef}`}>
              <button
                type="button"
                className="plain"
                tabIndex={-1}
                aria-label="Add cause below"
                title="Add cause below"
                onMouseDown={hold}
                onClick={() => {
                  leave();
                  ctxRef.current.edits.addCause(deviationId, cause.id, '', (_s, c) => `${c ?? _s}:text`);
                }}
              >
                + Below
              </button>
              <button
                type="button"
                className="plain"
                tabIndex={-1}
                aria-label="Copy cause"
                title="Copy cause (Ctrl+D)"
                onMouseDown={hold}
                onClick={() => {
                  leave();
                  ctxRef.current.edits.copyCause(cause.id);
                }}
              >
                Copy
              </button>
              <button
                type="button"
                className="plain"
                tabIndex={-1}
                aria-label={cUp.name}
                title={`${cUp.name} (Alt+Up)`}
                disabled={cUp.disabled}
                onMouseDown={hold}
                onClick={() => {
                  leave();
                  cUp.run();
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="plain"
                tabIndex={-1}
                aria-label={cDown.name}
                title={`${cDown.name} (Alt+Down)`}
                disabled={cDown.disabled}
                onMouseDown={hold}
                onClick={() => {
                  leave();
                  cDown.run();
                }}
              >
                ↓
              </button>
              <button
                type="button"
                className="plain danger"
                tabIndex={-1}
                aria-label={cDel.name}
                title={`${cDel.name} (Ctrl+Shift+Del)`}
                onMouseDown={hold}
                onClick={() => {
                  leave();
                  cDel.run();
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </>
      );
    }

    const cellName = `${cause.id}:col:${column.id}`;
    const key = valueKey(column.id);
    const val = cause.values[key] ?? (group.isLegacy ? firstScenario.values[key] ?? '' : '');
    if (column.type !== 'list') {
      return (
        <Cell
          key={cellName}
          cell={cellName}
          label={column.name}
          value={val}
          restored={saved(cellName)}
          tagCatalog={tagCatalog}
          preferredNodeId={nodeId}
          managedSelection
          selected={selectedCellId === cellName}
          editing={editingCellId === cellName}
          onSelectCell={() =>
            onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: firstScenario.id, deviationId, columnId: column.id, ref: firstRow.ref })
          }
          onStartEdit={() => onStartEdit(cellName)}
          onExitEdit={onExitEdit}
          onNavigateGrid={(dir) => onNavigateGrid(cellName, dir)}
          onCommit={(t) => ctxRef.current.edits.setValue(cause.id, key, t)}
          onDraft={onDraft}
          onFocusText={onFocusCause(cellName)}
        />
      );
    }
    return (
      <select
        className="choice-box"
        data-cell={cellName}
        aria-label={column.name}
        value={ownText(column, cause) ? val : ''}
        onFocus={() =>
          onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: firstScenario.id, deviationId, columnId: column.id, ref: firstRow.ref })
        }
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const dir =
              e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : 'right';
            onNavigateGrid(cellName, dir);
          }
        }}
        onChange={(e) => ctxRef.current.edits.setValue(cause.id, key, e.target.value)}
      >
        <option value="">—</option>
        {column.choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    );
  };

  return (
    <tbody className="cause-group" data-cause={cause.id} data-deviation={deviationId}>
      {rows.map((sub, k) => {
        const s = sub.scenario;
        const linked = linkedByScenario.get(s.id) ?? { safeguards: [], recommendations: [] };
        const prevLinked = k > 0 ? linkedByScenario.get(rows[k - 1]!.scenario.id) : undefined;
        const prevSafeguards = prevLinked?.safeguards ?? [];
        const pill = pillsByScenario.get(s.id) ?? NO_LOPA;
        const onFocusScenario = (cellName: string) => (t: string) => ctxRef.current.edits.typing(s.id, t, cellName);

        const renderSubCell = (
          cellName: string,
          columnId: string,
          label: string,
          value: string,
          onCommit: (t: string, everywhere: boolean) => void,
          shared?: { count: number; causes: () => string[] },
          stablePrefix?: string,
        ) => {
          const isSel = selectedCellId === cellName || Boolean(stablePrefix && selectedCellId?.startsWith(`${stablePrefix}:`));
          const isEd = editingCellId === cellName || Boolean(stablePrefix && editingCellId?.startsWith(`${stablePrefix}:`));
          return (
            <Cell
              key={cellName}
              cell={cellName}
              label={label}
              value={value}
              restored={saved(cellName)}
              tagCatalog={tagCatalog}
              preferredNodeId={nodeId}
              shared={shared}
              managedSelection
              selected={isSel}
              editing={isEd}
              onSelectCell={() =>
                onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: s.id, deviationId, columnId, ref: sub.ref })
              }
              onStartEdit={() => onStartEdit(cellName)}
              onExitEdit={onExitEdit}
              onNavigateGrid={(dir) => onNavigateGrid(cellName, dir)}
              onCommit={onCommit}
              onDraft={onDraft}
              onFocusText={onFocusScenario(cellName)}
            />
          );
        };

        const renderItems = (kind: ItemKind, items: LinkedRowItem[]) => {
          const colId = kind === 'safeguard' ? 'safeguards' : 'recommendations';
          const addCell = `add:${kind}:${s.id}`;
          const showSameAbove = kind === 'safeguard' && k > 0 && items.length === 0 && prevSafeguards.length > 0;
          return (
            <>
              {showSameAbove && (
                <button
                  type="button"
                  tabIndex={-1}
                  className="plain same-sg-btn"
                  onMouseDown={hold}
                  onClick={() => {
                    const actions = sameSafeguardsActions(
                      s.id,
                      prevSafeguards.map((sg) => sg.item.text),
                    );
                    if (actions.length) ctxRef.current.edits.batch('same safeguards as above', actions);
                  }}
                >
                  Same safeguards as above
                </button>
              )}
              {items.map(({ link, item, uses }) => (
                <div className="item" key={link.id}>
                  {renderSubCell(
                    `${link.id}:${item.id}`,
                    colId,
                    `${kind} wording`,
                    item.text,
                    (text, everywhere) => ctxRef.current.edits.editItem(link, item, text, everywhere),
                    uses > 1 ? { count: uses, causes: () => causesUsing(ctxRef.current.entries, item.id) } : undefined,
                    link.id,
                  )}
                  {uses > 1 && <span className="shared" title="Shared with other consequences">×{uses}</span>}
                </div>
              ))}
              <Cell
                key={addCell}
                isAdd
                cell={addCell}
                label={`Add ${kind}`}
                placeholder={`Add ${kind}`}
                value=""
                restored={saved(addCell)}
                usage={liveUsage}
                tagCatalog={tagCatalog}
                preferredNodeId={nodeId}
                managedSelection
                selected={selectedCellId === addCell}
                editing={editingCellId === addCell}
                onSelectCell={() =>
                  onSelectCell({ cell: addCell, causeId: cause.id, scenarioId: s.id, deviationId, columnId: colId, ref: sub.ref })
                }
                onStartEdit={() => onStartEdit(addCell)}
                onExitEdit={onExitEdit}
                onNavigateGrid={(dir) => onNavigateGrid(addCell, dir)}
                suggestions={(typed) => {
                  const { index } = ctxRef.current;
                  return suggest(index.items[kind], typed, index.usage, new Set(items.map((l) => l.item.id)));
                }}
                onCommit={(text) => ctxRef.current.edits.addItem(s.id, kind, text)}
                onDraft={onDraft}
                onFocusText={onFocusScenario(addCell)}
              />
            </>
          );
        };

        const renderSubBox = (column: Column) => {
          if (column.id === 'consequence') {
            const cellName = `${s.id}:detail`;
            return (
              <div className="consequence-wrap">
                <span
                  className="consequence-drag"
                  aria-label={`Drag consequence ${sub.ref}`}
                  title="Drag to reorder in this cause or move to another cause"
                  onPointerDown={(e) => onPointerDownScenario(e, s.id)}
                >
                  ⋮⋮
                </span>
                {sub.letter && (
                  <span className="sub-no" title={sub.ref}>
                    {sub.letter}.
                  </span>
                )}
                <Cell
                  key={cellName}
                  cell={cellName}
                  label={column.name}
                  value={s.detail}
                  restored={saved(cellName)}
                  usage={consequenceUsage}
                  usageLabel={(n) => `Used ${n}×`}
                  suggestions={(typed) => suggestConsequences(ctxRef.current.consequenceCatalog, typed, s.detail)}
                  tagCatalog={tagCatalog}
                  preferredNodeId={nodeId}
                  managedSelection
                  selected={selectedCellId === cellName}
                  editing={editingCellId === cellName}
                  onSelectCell={() =>
                    onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: s.id, deviationId, columnId: 'consequence', ref: sub.ref })
                  }
                  onStartEdit={() => onStartEdit(cellName)}
                  onExitEdit={onExitEdit}
                  onNavigateGrid={(dir) => onNavigateGrid(cellName, dir)}
                  onCommit={(t) => ctxRef.current.edits.setText(s.id, 'detail', t)}
                  onDraft={onDraft}
                  onFocusText={onFocusScenario(cellName)}
                />
              </div>
            );
          }
          if (column.id === 'safeguards') return renderItems('safeguard', linked.safeguards);
          if (column.id === 'recommendations') return renderItems('recommendation', linked.recommendations);
          if (column.type === 'risk') {
            const stage = stageByCol.get(column.id);
            return stage ? (
              <RiskCell
                matrix={matrix}
                entry={s}
                stage={stage}
                cell={`${s.id}:risk:${stage.id}`}
                onSelectCell={(riskCell) =>
                  onSelectCell({ cell: riskCell, causeId: cause.id, scenarioId: s.id, deviationId, columnId: column.id, ref: sub.ref })
                }
                onNavigate={onNavigateGrid}
                onRate={(values) => ctxRef.current.edits.setValues(s.id, values)}
                lopa={{ target: lopaTarget, open: () => ctxRef.current.edits.lopa(s.id) }}
              />
            ) : null;
          }
          const cellName = `${s.id}:col:${column.id}`;
          const key = valueKey(column.id);
          const val = s.values[key] ?? '';
          if (column.type !== 'list') {
            return renderSubCell(cellName, column.id, column.name, val, (t) => ctxRef.current.edits.setValue(s.id, key, t));
          }
          return (
            <select
              className="choice-box"
              data-cell={cellName}
              aria-label={column.name}
              value={ownText(column, s) ? val : ''}
              onFocus={() =>
                onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: s.id, deviationId, columnId: column.id, ref: sub.ref })
              }
              onKeyDown={(e) => {
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  const dir =
                    e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : 'right';
                  onNavigateGrid(cellName, dir);
                }
              }}
              onChange={(e) => ctxRef.current.edits.setValue(s.id, key, e.target.value)}
            >
              <option value="">—</option>
              {column.choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          );
        };

        const [sUp, sDown, sDel] = placeItems(s.id, k, span, 'consequence', ctxRef.current.edits);
        const dropEdge = dropHint?.scenarioId === s.id ? dropHint.edge : null;
        const rowClass =
          [
            isSelected ? 'is-selected' : '',
            k > 0 ? 'is-subrow' : '',
            span > 1 ? 'has-subrows' : '',
            dragScenarioId === s.id ? 'is-dragging' : '',
            dropEdge === 'before' ? 'drop-before' : '',
            dropEdge === 'after' ? 'drop-after' : '',
          ]
            .filter(Boolean)
            .join(' ') || undefined;

        return (
          <tr
            key={s.id}
            data-scenario={s.id}
            data-cause={cause.id}
            data-deviation={deviationId}
            data-ref={sub.ref}
            className={rowClass}
            onContextMenu={(e) => {
              const colEl = (e.target as HTMLElement).closest<HTMLElement>('td[data-col]');
              onContextMenu(e, cause.id, deviationId, s.id, sub.ref, colEl?.dataset.col ?? 'consequence');
            }}
          >
            {k === 0 && (
              <>
                <td className="row-select" rowSpan={span > 1 ? span : undefined}>
                  <input
                    type="checkbox"
                    tabIndex={-1}
                    aria-label={`Select cause ${causeRef}`}
                    checked={isSelected}
                    onChange={(e) => onToggleRow(cause.id, (e.nativeEvent as globalThis.MouseEvent).shiftKey)}
                  />
                </td>
                <RowHead
                  number={causeRef}
                  rowSpan={span}
                  menu={causeMenu(cause.id, deviationId, lastScenarioId, causeIndex, totalCauses, ctxRef)}
                />
              </>
            )}
            {columns.map((col, colIdx) => {
              const renderParkBadge = (items: ParkingLotItem[] | undefined) =>
                items && items.length > 0 ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className="cell-park-badge"
                    aria-label={`${items.length} parked item${items.length === 1 ? '' : 's'} on ${col.name}`}
                    title={items.map((p) => p.title).join(' · ')}
                    onMouseDown={hold}
                    onClick={() => ctxRef.current.onOpenParkingLot?.()}
                  >
                    📌 {items.length}
                  </button>
                ) : null;

              const renderLockBadge = (lock: LanCellLock | undefined) =>
                lock ? (
                  <span className="cell-lan-lock" title={`Being edited by ${lock.name}`}>
                    🔒 {lock.name}
                  </span>
                ) : null;

              if (mergedColIds.has(col.id)) {
                if (k > 0) return null;
                const cellKey = cellKeyForColumn(cause.id, s.id, col, true);
                const parked = parkedByCell.get(cellKey);
                const lock = lanLockByCell.get(cellKey);
                return (
                  <td
                    key={col.id}
                    rowSpan={span > 1 ? span : undefined}
                    data-col={col.id}
                    data-label={col.name}
                    className={[
                      col.id === 'cause' ? 'cause-cell' : 'cause-side-cell',
                      parked?.length ? 'has-parked' : '',
                      lock ? 'is-lan-locked' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {renderLockBadge(lock)}
                    {renderParkBadge(parked)}
                    {renderMergedBox(col)}
                  </td>
                );
              }
              const isStripCol = colIdx === stripColIndex;
              const isUnderStrip = colIdx === stripColIndex || colIdx === stripColIndex + 1;
              const cellKey = cellKeyForColumn(cause.id, s.id, col, false);
              let parked = parkedByCell.get(cellKey);
              let lock = lanLockByCell.get(cellKey);
              if (col.id === 'safeguards' || col.id === 'recommendations') {
                const kindPrefix = col.id === 'safeguards' ? 'add:safeguard:' : 'add:recommendation:';
                if (!lock) lock = lanLockByCell.get(`${kindPrefix}${s.id}`) ?? lanLockByCell.get(`${s.id}:${col.id}`);
                const extra: ParkingLotItem[] = parked ? [...parked] : [];
                const itemList = col.id === 'safeguards' ? linked.safeguards : linked.recommendations;
                for (const { link, item } of itemList) {
                  const hit = parkedByCell.get(`${link.id}:${item.id}`);
                  if (hit) extra.push(...hit);
                  if (!lock) lock = lanLockByCell.get(`${link.id}:${item.id}`);
                }
                parked = extra.length ? extra : undefined;
              }
              const tdClass =
                [
                  col.type === 'risk' ? 'rate' : '',
                  isStripCol ? 'sub-strip-cell' : '',
                  isUnderStrip ? 'under-strip' : '',
                  parked?.length ? 'has-parked' : '',
                  lock ? 'is-lan-locked' : '',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined;
              return (
                <td key={col.id} data-col={col.id} data-label={col.name} className={tdClass}>
                  {renderLockBadge(lock)}
                  {renderParkBadge(parked)}
                  {renderSubBox(col)}
                  {isStripCol && (
                    <SubRowStrip
                      refLabel={sub.ref}
                      pill={pill}
                      onLopa={() => ctxRef.current.edits.lopa(s.id)}
                      onBowtie={hasBowtie ? () => ctxRef.current.onOpenBowtie?.(s.id) : undefined}
                      quick={[
                        {
                          label: 'Copy',
                          name: 'Copy consequence',
                          run: () =>
                            ctxRef.current.setCopiedConsequence({
                              id: s.id,
                              label: s.detail.trim() || sub.ref,
                              causeId: cause.id,
                            }),
                        },
                        { ...sUp, label: '↑', keys: 'Alt+Shift+Up' },
                        { ...sDown, label: '↓', keys: 'Alt+Shift+Down' },
                        { ...sDel, label: 'Delete' },
                      ]}
                    />
                  )}
                </td>
              );
            })}
          </tr>
        );
      })}
    </tbody>
  );
}, sameCauseGroupProps);

export function Sheet(props: Props) {
  const { entries, index, node, deviation, setup, matrix, restored, edits } = props;
  const deviations = index.childrenOf(node.id);
  const nodeAt = index.nodes.findIndex((n) => n.id === node.id);
  const devAt = deviations.findIndex((d) => d.id === deviation.id);
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);

  const [localViewAll, setLocalViewAll] = useState(false);
  const viewAll = props.onToggleViewAllDeviations ? Boolean(props.viewAllDeviations) : localViewAll;
  const toggleViewAll = () => {
    if (props.onToggleViewAllDeviations) props.onToggleViewAllDeviations();
    else setLocalViewAll((v) => !v);
  };

  const [localCopiedConsequence, setLocalCopiedConsequence] = useState<CopiedConsequence | null>(null);
  const [localCopiedSlice, setLocalCopiedSlice] = useState<ProceedingSlice | null>(null);
  const copiedConsequence = props.onCopyConsequence ? (props.copiedConsequence ?? null) : localCopiedConsequence;
  const setCopiedConsequence = props.onCopyConsequence ?? setLocalCopiedConsequence;
  const copiedSlice = props.onCopySlice ? (props.copiedSlice ?? null) : localCopiedSlice;
  const setCopiedSlice = props.onCopySlice ?? setLocalCopiedSlice;

  const [selectedCell, setSelectedCell] = useState<SelectedSheetCell | null>(null);
  const [editingCell, setEditingCell] = useState<string | null>(null);
  const [dragScenarioId, setDragScenarioId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<DragDropHint | null>(null);
  const [moveDialog, setMoveDialog] = useState<{
    scenarioId: string;
    sourceCauseId: string;
    label: string;
    targetCauseId: string;
  } | null>(null);
  const [confirmCausePaste, setConfirmCausePaste] = useState<{
    label: string;
    actions: Action[];
    count: number;
  } | null>(null);

  const tableRef = useRef<HTMLTableElement | null>(null);
  const consequenceCatalog = useMemo(() => buildConsequenceCatalog(entries), [entries]);

  const all = useMemo(() => layout(setup, matrix.stages), [setup, matrix.stages]);
  const columns = useMemo(() => all.filter((c) => !c.hidden), [all]);
  const mergedColIds = useMemo(() => new Set(columns.filter((c) => isMergedColumn(all, c.id)).map((c) => c.id)), [all, columns]);
  const stripColIndex = useMemo(() => {
    const idx = columns.findIndex((c) => !mergedColIds.has(c.id));
    return idx >= 0 ? idx : 0;
  }, [columns, mergedColIds]);
  const reviewCol = useMemo(() => all.find((c) => c.id === 'review' && c.type === 'list'), [all]);

  const sections = useMemo(() => {
    if (viewAll) {
      return deviations.map((d, i) => ({
        deviation: d,
        devIndex: i,
        groups: buildSheetRows(index, entries, nodeAt + 1, i + 1, d.id),
      }));
    }
    return [
      {
        deviation,
        devIndex: devAt,
        groups: buildSheetRows(index, entries, nodeAt + 1, devAt + 1, deviation.id),
      },
    ];
  }, [viewAll, deviations, deviation, devAt, index, entries, nodeAt]);

  const groupEntries = useMemo(
    () =>
      sections.flatMap((sec) =>
        sec.groups.map((group, causeIndex) => ({
          group,
          deviationId: sec.deviation.id,
          causeIndex,
          totalCauses: sec.groups.length,
        })),
      ),
    [sections],
  );
  const groups = useMemo(() => groupEntries.map((x) => x.group), [groupEntries]);

  const copyProceeding = useCallback(
    (causeId: string, scenarioId: string, columnId: string, refLabel: string) => {
      const slice = captureProceedingSlice(
        ctxRef.current.entries,
        ctxRef.current.index,
        columns,
        matrix,
        causeId,
        scenarioId,
        columnId,
        refLabel,
      );
      if (slice) setCopiedSlice(slice);
    },
    [columns, matrix, setCopiedSlice],
  );

  const pasteProceeding = useCallback(
    (targetCauseId: string, targetScenarioId: string) => {
      if (!copiedSlice) return;
      const actions = buildProceedingPasteActions(
        copiedSlice,
        targetCauseId,
        targetScenarioId,
        ctxRef.current.entries,
        ctxRef.current.index,
      );
      if (!actions.length) return;
      const label = `paste from ${copiedSlice.startColumnName} onward`;
      const targetCause = ctxRef.current.entries.get(targetCauseId);
      const siblingCount = ctxRef.current.index
        .childrenOf(targetCauseId)
        .filter((e) => e.kind === 'scenario').length;
      const changesCauseText = actions.some(
        (a) => a.do === 'setText' && a.id === targetCauseId && a.field === 'text' && a.value !== (targetCause?.text ?? ''),
      );
      if (changesCauseText && siblingCount > 1) {
        setConfirmCausePaste({ label, actions, count: siblingCount });
        return;
      }
      ctxRef.current.edits.batch(label, actions);
    },
    [copiedSlice],
  );

  const allNodeCauses = useMemo(
    () =>
      deviations.flatMap((d, di) =>
        buildSheetRows(index, entries, nodeAt + 1, di + 1, d.id).map((g) => ({
          causeId: g.cause.id,
          deviationId: d.id,
          deviationName: d.text || `Deviation ${di + 1}`,
          label: `${g.causeRef} ${g.cause.text.trim() || '(Blank cause)'}`,
        })),
      ),
    [deviations, index, entries, nodeAt],
  );

  const openMoveDialog = useCallback(
    (scenarioId: string, sourceCauseId: string, label: string) => {
      const other = allNodeCauses.find((c) => c.causeId !== sourceCauseId);
      setMoveDialog({
        scenarioId,
        sourceCauseId,
        label,
        targetCauseId: other?.causeId ?? sourceCauseId,
      });
    },
    [allNodeCauses],
  );

  const parkedByCell = useMemo(() => {
    const map = new Map<string, ParkingLotItem[]>();
    if (!props.parkingLot?.length) return map;
    for (const item of props.parkingLot) {
      if (item.resolved || !item.cellKey) continue;
      const list = map.get(item.cellKey);
      if (list) list.push(item);
      else map.set(item.cellKey, [item]);
    }
    return map;
  }, [props.parkingLot]);

  const ctxRef = useRef<LiveCtx>({
    entries,
    index,
    edits,
    nodeId: node.id,
    deviationId: deviation.id,
    columns,
    consequenceCatalog,
    onOpenBowtie: props.onOpenBowtieFromScenario,
    onParkCell: props.onParkCell,
    onOpenParkingLot: props.onOpenParkingLot,
    copiedConsequence,
    setCopiedConsequence,
    copiedSlice,
    copyProceeding,
    pasteProceeding,
    openMoveDialog,
  });
  ctxRef.current = {
    entries,
    index,
    edits,
    nodeId: node.id,
    deviationId: deviation.id,
    columns,
    consequenceCatalog,
    onOpenBowtie: props.onOpenBowtieFromScenario,
    onParkCell: props.onParkCell,
    onOpenParkingLot: props.onOpenParkingLot,
    copiedConsequence,
    setCopiedConsequence,
    copiedSlice,
    copyProceeding,
    pasteProceeding,
    openMoveDialog,
  };
  const liveUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.index.usage.get(id) }), []);
  const consequenceUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.consequenceCatalog.usage.get(id) }), []);

  const { colWidths, tableWidth, stageByCol } = useMemo(() => {
    const words = columns.filter((c) => c.type !== 'risk');
    const wordShares = shares(words);
    const shareByCol = new Map<string, number>();
    words.forEach((c, i) => shareByCol.set(c.id, wordShares[i]!));
    const widths = columns.map((c) => (c.type === 'risk' ? RATING_WIDTHS[c.width] : `${shareByCol.get(c.id) ?? 0}%`));
    const fixed = HEAD_WIDTH + columns.reduce((s, c) => s + (c.type === 'risk' ? RATING_WIDTHS[c.width] : 0), 0);
    let foot = 0;
    let share = 0;
    for (const c of columns.slice(stripColIndex, stripColIndex + 2)) {
      if (c.type === 'risk') foot += RATING_WIDTHS[c.width];
      else share += shareByCol.get(c.id) ?? 0;
    }
    const forStrip = share && foot < STRIP_WIDTH ? fixed + ((STRIP_WIDTH - foot) * 100) / share : 0;
    const minCols = HEAD_WIDTH + columns.reduce((s, c) => s + (c.type === 'risk' ? RATING_WIDTHS : NARROWEST)[c.width], 0);
    const stages = new Map<string, Stage>();
    for (const c of columns) {
      if (c.type === 'risk') {
        const st = matrix.stages.find((s) => s.id === stageOf(c));
        if (st) stages.set(c.id, st);
      }
    }
    return { colWidths: widths, tableWidth: Math.ceil(Math.max(forStrip, minCols)), stageByCol: stages };
  }, [columns, matrix.stages, stripColIndex]);

  const lopaEntry = entries.get('setup:lopa');
  const lopaSetup = useMemo(() => setupOf(entries), [lopaEntry]);
  const lopaTargets = useMemo(() => {
    const sevIds = matrix.severities.map((l) => l.id);
    const map = new Map<string, string | null>();
    for (const id of sevIds) {
      const t = targetFor(lopaSetup, sevIds, id);
      map.set(id, t === null ? null : frequencyWords(t, lopaSetup.numbers));
    }
    return map;
  }, [lopaSetup, matrix.severities]);
  const lopaTarget = useCallback((sev: string) => lopaTargets.get(sev) ?? null, [lopaTargets]);

  const pills = useMemo(() => lopaPills(summarize(entries, index)), [entries, index]);
  const [rightClick, setRightClick] = useState<{
    x: number;
    y: number;
    causeId: string;
    deviationId: string;
    scenarioId: string;
    subRef: string;
    colId: string;
  } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchorRow, setAnchorRow] = useState<string | null>(null);
  const [pastePlan, setPastePlan] = useState<CausePastePlan | null>(null);

  const causeIds = useMemo(() => groups.map((g) => g.cause.id), [groups]);
  const groupEntryById = useMemo(() => new Map(groupEntries.map((ge) => [ge.group.cause.id, ge])), [groupEntries]);
  const selectedIds = useMemo(() => (selected.size ? causeIds.filter((id) => selected.has(id)) : []), [causeIds, selected]);
  const allSelected = groups.length > 0 && selectedIds.length === groups.length;

  useEffect(() => {
    setSelected(new Set());
    setAnchorRow(null);
    setPastePlan(null);
    setRightClick(null);
    if (!viewAll) {
      setSelectedCell(null);
      setEditingCell(null);
    }
  }, [deviation.id, node.id, viewAll]);

  const anchorRef = useRef<string | null>(null);
  anchorRef.current = anchorRow;
  const causeIdsRef = useRef(causeIds);
  causeIdsRef.current = causeIds;

  const lanLockByCell = useMemo(() => {
    const map = new Map<string, LanCellLock>();
    if (!props.lanLocks?.length) return map;
    for (const lock of props.lanLocks) {
      map.set(lock.cellKey, lock);
    }
    return map;
  }, [props.lanLocks]);

  const lanLockByCellRef = useRef(lanLockByCell);
  lanLockByCellRef.current = lanLockByCell;
  const onBlockedEditRef = useRef(props.onBlockedEdit);
  onBlockedEditRef.current = props.onBlockedEdit;
  const onEditingCellChangeRef = useRef(props.onEditingCellChange);
  onEditingCellChangeRef.current = props.onEditingCellChange;

  useEffect(() => {
    onEditingCellChangeRef.current?.(editingCell);
  }, [editingCell]);

  const selectCell = useCallback((sel: SelectedSheetCell) => {
    setSelectedCell(sel);
    setEditingCell((prev) => (prev === sel.cell ? prev : null));
    ctxRef.current.edits.selectScenario?.(sel.scenarioId, sel.deviationId);
  }, []);

  const startEdit = useCallback((cell: string): boolean => {
    const lock = lanLockByCellRef.current.get(cell);
    if (lock) {
      onBlockedEditRef.current?.(`Being edited by ${lock.name}`);
      return false;
    }
    setEditingCell(cell);
    return true;
  }, []);

  const exitEdit = useCallback(() => {
    setEditingCell(null);
  }, []);

  const focusCellTarget = useCallback((el: HTMLElement) => {
    const tr = el.closest<HTMLElement>('tr[data-scenario]');
    const td = el.closest<HTMLElement>('td[data-col]');
    const dataCellEl = el.matches('[data-cell]') ? el : el.querySelector<HTMLElement>('[data-cell]');
    const cellName = el.dataset.cellBox ?? dataCellEl?.dataset.cell ?? '';
    if (tr && cellName) {
      const causeId = tr.dataset.cause ?? '';
      const scenarioId = tr.dataset.scenario ?? '';
      const devId = tr.dataset.deviation ?? ctxRef.current.deviationId;
      const refLabel = tr.dataset.ref ?? '';
      const columnId = td?.dataset.col ?? columnIdFromCell(cellName);
      selectCell({ cell: cellName, causeId, scenarioId, deviationId: devId, columnId, ref: refLabel });
    }
    el.focus();
  }, [selectCell]);

  const navigateGrid = useCallback(
    (fromCell: string, dir: 'up' | 'down' | 'left' | 'right') => {
      const table = tableRef.current;
      if (!table) return;
      const currentEl =
        table.querySelector<HTMLElement>(`[data-cell-box="${CSS.escape(fromCell)}"]`) ??
        table.querySelector<HTMLElement>(`[data-cell="${CSS.escape(fromCell)}"]`);
      if (!currentEl) return;

      if (dir === 'left' || dir === 'right') {
        const targets = Array.from(
          table.querySelectorAll<HTMLElement>(
            'tbody tr[data-scenario] [data-cell-box], tbody tr[data-scenario] select[data-cell], tbody tr[data-scenario] input[data-cell], tbody tr[data-scenario] button[data-cell]',
          ),
        );
        const idx = targets.indexOf(currentEl);
        if (idx < 0) return;
        const next = targets[idx + (dir === 'right' ? 1 : -1)];
        if (next) focusCellTarget(next);
        return;
      }

      const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr[data-scenario]'));
      const curRow = currentEl.closest<HTMLTableRowElement>('tr[data-scenario]');
      const curTd = currentEl.closest<HTMLElement>('td[data-col]');
      if (!curRow) return;
      const rowIdx = rows.indexOf(curRow);
      const nextRow = rows[rowIdx + (dir === 'down' ? 1 : -1)];
      if (!nextRow) return;
      const colId = curTd?.dataset.col;
      const boxSelector = '[data-cell-box], select[data-cell], input[data-cell], button[data-cell]';
      let matchInCol: HTMLElement | null = null;
      if (colId && curTd) {
        const curBoxes = Array.from(curTd.querySelectorAll<HTMLElement>(boxSelector));
        const boxIdx = Math.max(0, curBoxes.indexOf(currentEl));
        const nextTd = nextRow.querySelector<HTMLElement>(`td[data-col="${CSS.escape(colId)}"]`);
        if (nextTd) {
          const nextBoxes = Array.from(nextTd.querySelectorAll<HTMLElement>(boxSelector));
          matchInCol = nextBoxes[Math.min(boxIdx, nextBoxes.length - 1)] ?? null;
        }
      }
      const fallback = nextRow.querySelector<HTMLElement>(boxSelector);
      const target = matchInCol ?? fallback;
      if (target) focusCellTarget(target);
    },
    [focusCellTarget],
  );

  const pointerDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => pointerDragCleanupRef.current?.(), []);

  const onPointerDownScenario = useCallback((event: ReactPointerEvent<HTMLElement>, scenarioId: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // Leaving an active text box commits any typed wording before rows reorder.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== event.currentTarget) {
      document.activeElement.blur();
    }
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // Synthetic WebDriver pointers may not have an active capture target.
    }

    const SLACK = 4;
    const EDGE_ZONE = 48;
    const startX = event.clientX;
    const startY = event.clientY;
    let moving = false;
    let lastClientY = startY;
    let scrollRaf: number | null = null;
    let target: { causeId: string; scenarioId: string; index: number; edge: 'before' | 'after' } | null = null;

    const findScrollHost = (): HTMLElement | null => {
      const table = tableRef.current;
      if (!table) return null;
      let cur: HTMLElement | null = table.parentElement;
      while (cur) {
        const style = getComputedStyle(cur);
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return table.closest<HTMLElement>('.sheet-scroll');
    };

    const updateTarget = (clientY: number) => {
      const table = tableRef.current;
      if (!table) return;
      const rows = [...table.querySelectorAll<HTMLTableRowElement>('tr[data-scenario]')];
      if (!rows.length) return;
      let picked: HTMLTableRowElement = rows[0]!;
      let bestDist = Infinity;
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          picked = row;
          bestDist = 0;
          break;
        }
        const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          picked = row;
        }
      }
      const rect = picked.getBoundingClientRect();
      const targetCauseId = picked.dataset.cause ?? '';
      const targetScenarioId = picked.dataset.scenario ?? '';
      if (!targetCauseId || !targetScenarioId) return;
      const edge: 'before' | 'after' = clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      const causeRows = [...table.querySelectorAll<HTMLTableRowElement>(`tbody[data-cause="${CSS.escape(targetCauseId)}"] tr[data-scenario]`)];
      const index = Math.max(0, causeRows.indexOf(picked));
      target = { causeId: targetCauseId, scenarioId: targetScenarioId, index, edge };
      setDropHint((prev) =>
        prev && prev.causeId === targetCauseId && prev.scenarioId === targetScenarioId && prev.edge === edge
          ? prev
          : { causeId: targetCauseId, scenarioId: targetScenarioId, edge },
      );
    };

    const stopEdgeScroll = () => {
      if (scrollRaf !== null) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = null;
      }
    };

    const tickEdgeScroll = () => {
      scrollRaf = null;
      if (!moving) return;
      const host = findScrollHost();
      if (!host) return;
      const rect = host.getBoundingClientRect();
      let delta = 0;
      if (lastClientY < rect.top + EDGE_ZONE) {
        delta = -Math.max(4, Math.round(((rect.top + EDGE_ZONE - lastClientY) / EDGE_ZONE) * 14));
      } else if (lastClientY > rect.bottom - EDGE_ZONE) {
        delta = Math.max(4, Math.round(((lastClientY - (rect.bottom - EDGE_ZONE)) / EDGE_ZONE) * 14));
      }
      if (delta !== 0) {
        host.scrollTop += delta;
        updateTarget(lastClientY);
        scrollRaf = requestAnimationFrame(tickEdgeScroll);
      }
    };

    const cleanup = () => {
      stopEdgeScroll();
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKey, true);
      try {
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      pointerDragCleanupRef.current = null;
      setDragScenarioId(null);
      setDropHint(null);
    };

    const onMove = (ev: globalThis.PointerEvent) => {
      lastClientY = ev.clientY;
      if (!moving) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < SLACK) return;
        moving = true;
        setDragScenarioId(scenarioId);
      }
      ev.preventDefault();
      updateTarget(ev.clientY);
      if (scrollRaf === null) scrollRaf = requestAnimationFrame(tickEdgeScroll);
    };

    const onUp = () => {
      const committed = moving ? target : null;
      cleanup();
      if (!committed || committed.scenarioId === scenarioId || !ctxRef.current.edits.moveConsequence) return;
      let pos = committed.edge === 'after' ? committed.index + 1 : committed.index;
      const sourceEntry = ctxRef.current.entries.get(scenarioId);
      if (sourceEntry?.parent === committed.causeId) {
        const siblings = ctxRef.current.index.childrenOf(committed.causeId);
        const sourceIndex = siblings.findIndex((x) => x.id === scenarioId);
        if (sourceIndex >= 0 && sourceIndex < pos) pos -= 1;
        if (sourceIndex === pos) return;
      }
      ctxRef.current.edits.moveConsequence(scenarioId, committed.causeId, Math.max(0, pos));
    };

    const onCancel = () => cleanup();
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        cleanup();
      }
    };

    pointerDragCleanupRef.current?.();
    pointerDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKey, true);
  }, []);

  const toggleRow = useCallback((id: string, shiftKey: boolean) => {
    if (shiftKey && anchorRef.current) {
      const anchor = anchorRef.current;
      setSelected((prev) => selectRange(prev, causeIdsRef.current, anchor, id, false));
    } else {
      setSelected((prev) => toggleSelect(prev, id));
      setAnchorRow(id);
    }
  }, []);

  const openRowMenu = useCallback(
    (event: MouseEvent, causeId: string, devId: string, scenarioId: string, subRef: string, colId: string) => {
      const target = event.target as HTMLElement;
      if (target.closest('textarea:not([readonly]), input:not([type="checkbox"]), select')) return;
      event.preventDefault();
      setRightClick({ x: event.clientX, y: event.clientY, causeId, deviationId: devId, scenarioId, subRef, colId });
    },
    [],
  );

  const handleSheetKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key !== 'c' && key !== 'v') return;
    const target = event.target as HTMLElement | null;
    const tr = target?.closest<HTMLElement>('tr[data-scenario]');
    const td = target?.closest<HTMLElement>('td[data-col]');
    const causeId = selectedCell?.causeId ?? tr?.dataset.cause ?? '';
    const scenarioId = selectedCell?.scenarioId ?? tr?.dataset.scenario ?? '';
    const refLabel = selectedCell?.ref ?? tr?.dataset.ref ?? '';
    const colId = selectedCell?.columnId ?? td?.dataset.col ?? 'consequence';
    if (!causeId || !scenarioId) return;
    if (key === 'c') {
      event.preventDefault();
      copyProceeding(causeId, scenarioId, colId, refLabel);
    } else if (key === 'v' && copiedSlice) {
      event.preventDefault();
      pasteProceeding(causeId, scenarioId);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!isMultiCellPaste(text)) return;
    event.preventDefault();
    const targetEl = event.target as HTMLElement | null;
    const cellAttr = targetEl?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? '';
    const anchorCauseId = targetEl?.closest<HTMLElement>('[data-cause]')?.dataset.cause ?? null;
    const anchorScenarioId = targetEl?.closest<HTMLElement>('[data-scenario]')?.dataset.scenario ?? null;
    const anchorDevId = targetEl?.closest<HTMLElement>('[data-deviation]')?.dataset.deviation ?? deviation.id;
    const startColumnId = cellAttr.endsWith(':detail')
      ? 'consequence'
      : cellAttr.startsWith('add:safeguard:')
        ? 'safeguards'
        : cellAttr.startsWith('add:recommendation:')
          ? 'recommendations'
          : cellAttr.includes(':col:')
            ? cellAttr.slice(cellAttr.indexOf(':col:') + 5)
            : 'cause';
    const plan = planCausePaste(text, {
      deviationId: anchorDevId,
      columns,
      startColumnId,
      matrix,
      anchorCauseId,
      anchorScenarioId,
    });
    if (plan.rows.length > 0) setPastePlan(plan);
  };

  const clearSelection = () => {
    setSelected(new Set());
    setAnchorRow(null);
  };

  const { linkedByScenario, tallyText, realCauses } = useMemo(() => {
    const sgIds = new Set<string>();
    const recIds = new Set<string>();
    const linkedMap = new Map<string, SubRowLinked>();
    let filledCauses = 0;
    let filledConsequences = 0;

    for (const g of groups) {
      if (!g.isBlank) {
        filledCauses++;
        filledConsequences += g.rows.length;
      }
      for (const { scenario: s } of g.rows) {
        const safeguards: LinkedRowItem[] = [];
        const recommendations: LinkedRowItem[] = [];
        for (const link of index.childrenOf(s.id)) {
          const item = link.item ? entries.get(link.item) : undefined;
          if (!item) continue;
          const uses = index.usage.get(item.id) ?? 0;
          if (item.kind === 'safeguard') {
            sgIds.add(item.id);
            safeguards.push({ link, item, uses });
          } else if (item.kind === 'recommendation') {
            recIds.add(item.id);
            recommendations.push({ link, item, uses });
          }
        }
        linkedMap.set(s.id, { safeguards, recommendations });
      }
    }
    return {
      linkedByScenario: linkedMap,
      realCauses: filledCauses,
      tallyText: `${causeCountLabel(filledCauses, filledConsequences)}, ${plural(sgIds.size, 'safeguard')}, ${plural(recIds.size, 'recommendation')}`,
    };
  }, [groups, entries, index]);

  const headerCell = (cellName: string, label: string, value: string, onCommit: (t: string) => void) => (
    <Cell
      key={cellName}
      cell={cellName}
      label={label}
      value={value}
      restored={saved(cellName)}
      tagCatalog={props.tagCatalog}
      preferredNodeId={node.id}
      onCommit={onCommit}
      onDraft={(c, t) => ctxRef.current.edits.draft(c, t)}
      onFocusText={(t) => ctxRef.current.edits.typing(null, t, cellName)}
    />
  );

  const headerOwn = (column: Column, entry: Entry, cellName: string) => {
    const key = valueKey(column.id);
    const val = entry.values[key] ?? '';
    if (column.type !== 'list') return headerCell(cellName, column.name, val, (t) => ctxRef.current.edits.setValue(entry.id, key, t));
    return (
      <select
        className="choice-box"
        data-cell={cellName}
        aria-label={column.name}
        value={ownText(column, entry) ? val : ''}
        onChange={(e) => ctxRef.current.edits.setValue(entry.id, key, e.target.value)}
      >
        <option value="">—</option>
        {column.choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    );
  };

  const addCauseIn = (devId: string) => {
    const box = `add:cause:${devId}`;
    const typed = document.querySelector<HTMLTextAreaElement>(`[data-cell="${CSS.escape(box)}"]`);
    if (typed?.dataset.dirty && typed.value.trim()) {
      if (document.activeElement === typed) typed.blur();
      else edits.addCause(devId, null, typed.value.trim(), (s, c) => boxAfterCause(all, s, c));
    } else if (typed) {
      typed.focus();
      typed.scrollIntoView({ block: 'nearest' });
    }
  };

  const setDeviationStatus = (devId: string, status: DeviationStatus) => {
    if (props.onSetDeviationStatus) props.onSetDeviationStatus(devId, status);
    else edits.setValue(devId, DEVIATION_STATUS_KEY, status);
  };

  const devStatus = deviationStatusOf(deviation);
  const nodeFields = setup.nodeFields.filter((f) => !f.hidden);
  const preview = [node.detail && `Design intent: ${node.detail}`, ...nodeFields.map((f) => ownText(f, node) && `${f.name}: ${ownText(f, node)}`)]
    .filter(Boolean)
    .join(' · ');
  const folds = [`${node.id}:detail`, ...nodeFields.map((f) => `${node.id}:col:${f.id}`)];
  const hasBowtie = Boolean(props.onOpenBowtieFromScenario);

  const rightClickEntry = rightClick ? groupEntryById.get(rightClick.causeId) : undefined;
  const rightClickSubIdx =
    rightClick && rightClickEntry ? rightClickEntry.group.rows.findIndex((r) => r.scenario.id === rightClick.scenarioId) : -1;

  const deviationMenuItems: MenuItem[] = [
    ...(props.onOpenMergeDuplicates ? [{ name: 'Merge rows with the same cause', run: props.onOpenMergeDuplicates }] : []),
    { name: 'No causes', disabled: devStatus === 'reviewed-none', run: () => setDeviationStatus(deviation.id, 'reviewed-none') },
    { name: 'Not applicable', disabled: devStatus === 'not-applicable', run: () => setDeviationStatus(deviation.id, 'not-applicable') },
    ...(devStatus !== '' ? [{ name: 'Reopen deviation', run: () => setDeviationStatus(deviation.id, '') }] : []),
    ...placeItems(deviation.id, devAt, deviations.length, 'deviation', edits),
  ];

  const runBulk = (label: string, actions: Action[], clear = false) => {
    if (actions.length) edits.batch(label, actions);
    if (clear) clearSelection();
  };

  const selectedColName = selectedCell
    ? columns.find((c) => c.id === selectedCell.columnId)?.name ?? selectedCell.columnId
    : '';

  const showCellBar = Boolean(selectedCell || copiedSlice || copiedConsequence);

  return (
    <main className="workbench" onKeyDown={handleSheetKeyDown}>
      <NodeBanner
        number={nodeAt + 1}
        count={index.nodes.length}
        name={headerCell(`${node.id}:text`, 'Node name', node.text, (t) => ctxRef.current.edits.setText(node.id, 'text', t))}
        intent={headerCell(`${node.id}:detail`, 'Design intent', node.detail, (t) => ctxRef.current.edits.setText(node.id, 'detail', t))}
        fields={nodeFields.map((f) => ({ id: f.id, name: f.name, box: headerOwn(f, node, `${node.id}:col:${f.id}`) }))}
        deviation={
          viewAll ? (
            <span className="banner-all-devs">All {deviations.length} deviations</span>
          ) : (
            headerCell(`${deviation.id}:text`, 'Deviation', deviation.text, (t) => ctxRef.current.edits.setText(deviation.id, 'text', t))
          )
        }
        tally={tallyText}
        nodeMenu={<Menu label="Node" items={[...placeItems(node.id, nodeAt, index.nodes.length, 'node', edits)]} />}
        deviationMenu={viewAll ? null : <Menu label="This deviation" items={deviationMenuItems} />}
        deviationExtra={
          <Button
            kind="subtle"
            className="all-devs-toggle"
            aria-pressed={viewAll}
            title={viewAll ? 'Return to single deviation view' : 'View all deviations for this node on one sheet'}
            onClick={toggleViewAll}
          >
            {viewAll ? `All deviations (${deviations.length})` : 'All deviations'}
          </Button>
        }
        preview={preview}
        mustOpen={folds.includes(restored?.cell ?? '')}
      />
      {showCellBar && (
        <div className="cell-action-bar" role="toolbar" aria-label="Cell and scenario copy tools">
          {selectedCell && (
            <>
              <span className="cell-action-loc">
                {selectedCell.ref} · {selectedColName}
              </span>
              <Button
                kind="subtle"
                onClick={() => copyProceeding(selectedCell.causeId, selectedCell.scenarioId, selectedCell.columnId, selectedCell.ref)}
              >
                Copy cell &amp; proceeding →
              </Button>
              {props.onParkCell && (
                <Button
                  kind="subtle"
                  onClick={() =>
                    props.onParkCell!({
                      nodeId: node.id,
                      deviationId: selectedCell.deviationId,
                      scenarioId: selectedCell.scenarioId,
                      cellKey: selectedCell.cell,
                      label: `${selectedCell.ref} · ${selectedColName}`,
                    })
                  }
                >
                  📌 Park cell
                </Button>
              )}
              {copiedSlice && (
                <Button kind="primary" onClick={() => pasteProceeding(selectedCell.causeId, selectedCell.scenarioId)}>
                  Paste proceeding ({copiedSlice.startColumnName} →)
                </Button>
              )}
            </>
          )}
          {!selectedCell && copiedSlice && (
            <span className="cell-action-clip">
              Copied from {copiedSlice.sourceRef} ({copiedSlice.startColumnName} →) — select a row to paste
            </span>
          )}
          {copiedConsequence && (
            <>
              <span className="cell-action-clip">
                Copied consequence: “{copiedConsequence.label.slice(0, 28)}
                {copiedConsequence.label.length > 28 ? '…' : ''}”
              </span>
              {selectedCell && edits.copyScenarioTo && (
                <Button
                  kind="primary"
                  onClick={() => edits.copyScenarioTo!(copiedConsequence.id, selectedCell.causeId, selectedCell.scenarioId)}
                >
                  Paste consequence into {selectedCell.ref}
                </Button>
              )}
              <Button kind="subtle" onClick={() => edits.copyScenario(copiedConsequence.id)}>
                Duplicate in source cause
              </Button>
            </>
          )}
          {(copiedSlice || copiedConsequence) && (
            <Button
              kind="subtle"
              onClick={() => {
                setCopiedSlice(null);
                setCopiedConsequence(null);
              }}
            >
              Clear clipboard
            </Button>
          )}
        </div>
      )}
      {selectedIds.length > 0 && (
        <div className="bulk-bar" role="toolbar" aria-label="Bulk actions for selected causes">
          <strong>{selectedIds.length} selected</strong>
          <Button kind="subtle" onClick={clearSelection}>
            Clear
          </Button>
          {reviewCol && (
            <select
              aria-label="Set review status for selected causes"
              value=""
              onChange={(e) =>
                e.target.value &&
                runBulk(
                  'bulk review status',
                  planBulkReview(entries, selectedIds, reviewCol.id, e.target.value, {
                    orderedIds: causeIds,
                    causeSide: isCauseSide(all, reviewCol.id),
                  }),
                )
              }
            >
              <option value="">Set {reviewCol.name}…</option>
              {reviewCol.choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <Button kind="subtle" onClick={() => runBulk('copy selected causes', planBulkCopy(causeIds, selectedIds, entries), true)}>
            Copy
          </Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes up', planBulkMove(causeIds, selectedIds, -1))}>
            Move up
          </Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes down', planBulkMove(causeIds, selectedIds, 1))}>
            Move down
          </Button>
          <Button kind="subtle" className="bulk-danger" onClick={() => edits.bulkDelete(selectedIds, causeIds, clearSelection)}>
            Delete
          </Button>
        </div>
      )}
      <div className="sheet-scroll" onPaste={handlePaste}>
        <table ref={tableRef} className="sheet" style={{ minWidth: tableWidth + 28 }}>
          <colgroup>
            <col style={{ width: 28 }} />
            <col style={{ width: HEAD_WIDTH }} />
            {columns.map((c, i) => (
              <col key={c.id} style={{ width: colWidths[i] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="row-select">
                <input
                  type="checkbox"
                  tabIndex={-1}
                  aria-label="Select all causes"
                  checked={allSelected}
                  disabled={!groups.length}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(causeIds))}
                />
              </th>
              <th>No.</th>
              {columns.map((c) => (
                <th key={c.id}>{c.name}</th>
              ))}
            </tr>
          </thead>
          {sections.map((sec) => {
            const secDev = sec.deviation;
            const secAddBox = `add:cause:${secDev.id}`;
            const secStatus = deviationStatusOf(secDev);
            return [
              viewAll && (
                <tbody key={`band:${secDev.id}`} className="deviation-band" data-deviation-band={secDev.id}>
                  <tr>
                    <td colSpan={columns.length + 2}>
                      <div className="dev-band-row">
                        <strong className="dev-band-title">
                          {nodeAt + 1}.{sec.devIndex + 1} {secDev.text || 'Unnamed deviation'}
                        </strong>
                        <span className="dev-band-meta">
                          {secStatus
                            ? DEVIATION_STATUS_LABELS[secStatus]
                            : causeCountLabel(
                                sec.groups.filter((g) => !g.isBlank).length,
                                sec.groups.reduce((sum, g) => sum + (g.isBlank ? 0 : g.rows.length), 0),
                              )}
                        </span>
                      </div>
                    </td>
                  </tr>
                </tbody>
              ),
              ...sec.groups.map((group, causeIndex) => {
                const groupRestored =
                  restored &&
                  (restored.cell.startsWith(`${group.cause.id}:`) ||
                    group.rows.some(({ scenario: s }) => {
                      const linked = linkedByScenario.get(s.id);
                      return (
                        restored.cell.startsWith(`${s.id}:`) ||
                        restored.cell.endsWith(`:${s.id}`) ||
                        linked?.safeguards.some(({ link, item }) => restored.cell === `${link.id}:${item.id}`) ||
                        linked?.recommendations.some(({ link, item }) => restored.cell === `${link.id}:${item.id}`)
                      );
                    }))
                    ? restored
                    : null;
                return (
                  <CauseGroupRows
                    key={group.cause.id}
                    group={group}
                    deviationId={secDev.id}
                    causeIndex={causeIndex}
                    totalCauses={sec.groups.length}
                    isSelected={selected.has(group.cause.id)}
                    selectedCellId={selectedCell?.cell ?? null}
                    editingCellId={editingCell}
                    hasCopiedConsequence={Boolean(copiedConsequence)}
                    dragScenarioId={dragScenarioId}
                    dropHint={dropHint}
                    pillsByScenario={pills}
                    linkedByScenario={linkedByScenario}
                    parkedByCell={parkedByCell}
                    lanLockByCell={lanLockByCell}
                    restored={groupRestored}
                    columns={columns}
                    mergedColIds={mergedColIds}
                    stripColIndex={stripColIndex}
                    stageByCol={stageByCol}
                    matrix={matrix}
                    lopaTarget={lopaTarget}
                    nodeId={node.id}
                    tagCatalog={props.tagCatalog}
                    hasBowtie={hasBowtie}
                    liveUsage={liveUsage}
                    consequenceUsage={consequenceUsage}
                    ctxRef={ctxRef}
                    onSelectCell={selectCell}
                    onStartEdit={startEdit}
                    onExitEdit={exitEdit}
                    onNavigateGrid={navigateGrid}
                    onPointerDownScenario={onPointerDownScenario}
                    onToggleRow={toggleRow}
                    onContextMenu={openRowMenu}
                  />
                );
              }),
              <tbody key={`add:${secDev.id}`} className="add-cause-body">
                <tr>
                  <td className="row-select" />
                  <td className="row-head">
                    <div className="row-strip">
                      <button type="button" tabIndex={-1} className="plain" onMouseDown={hold} onClick={() => addCauseIn(secDev.id)}>
                        + Add cause
                      </button>
                    </div>
                  </td>
                  {columns.map((col, i) => (
                    <td key={col.id} data-label={col.name} className={i < 2 ? 'under-strip' : undefined}>
                      {col.id === 'cause' && (
                        <Cell
                          key={secAddBox}
                          isAdd
                          cell={secAddBox}
                          label={viewAll ? `Add cause to ${secDev.text || 'deviation'}` : 'Add cause'}
                          placeholder="Type a new cause"
                          value=""
                          restored={saved(secAddBox)}
                          tagCatalog={props.tagCatalog}
                          preferredNodeId={node.id}
                          onCommit={(t) =>
                            t.trim() && ctxRef.current.edits.addCause(secDev.id, null, t, (s, c) => boxAfterCause(all, s, c))
                          }
                          onDraft={(c, t) => ctxRef.current.edits.draft(c, t)}
                          onFocusText={(t) => ctxRef.current.edits.typing(null, t, secAddBox)}
                        />
                      )}
                    </td>
                  ))}
                </tr>
              </tbody>,
            ];
          })}
        </table>
        {!viewAll && realCauses === 0 && (
          <div className={devStatus ? 'empty-deviation-bar resolved' : 'empty-deviation-bar'} role="region" aria-label="Deviation status">
            {devStatus ? (
              <>
                <span>
                  Marked as <strong>{DEVIATION_STATUS_LABELS[devStatus]}</strong>.
                </span>
                {devStatus !== 'reviewed-none' && (
                  <Button kind="subtle" onClick={() => setDeviationStatus(deviation.id, 'reviewed-none')}>
                    No causes
                  </Button>
                )}
                {devStatus !== 'not-applicable' && (
                  <Button kind="subtle" onClick={() => setDeviationStatus(deviation.id, 'not-applicable')}>
                    Not applicable
                  </Button>
                )}
                <Button kind="subtle" onClick={() => setDeviationStatus(deviation.id, '')}>
                  Reopen
                </Button>
              </>
            ) : (
              <>
                <span>No causes recorded for this deviation.</span>
                <Button kind="subtle" onClick={() => setDeviationStatus(deviation.id, 'reviewed-none')}>
                  No causes
                </Button>
                <Button kind="subtle" onClick={() => setDeviationStatus(deviation.id, 'not-applicable')}>
                  Not applicable
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {rightClick && rightClickEntry && rightClickSubIdx >= 0 && (
        <ContextMenu
          x={rightClick.x}
          y={rightClick.y}
          items={subRowContextMenu(
            rightClick.causeId,
            rightClick.deviationId,
            rightClickEntry.causeIndex,
            rightClickEntry.totalCauses,
            rightClick.scenarioId,
            rightClickSubIdx,
            rightClickEntry.group.rows.length,
            rightClick.subRef,
            rightClick.colId,
            ctxRef,
            hasBowtie,
          )}
          onClose={() => setRightClick(null)}
        />
      )}
      {moveDialog && (
        <Dialog
          title="Move consequence to cause"
          primaryText="Move consequence"
          secondaryText="Cancel"
          primaryDisabled={!moveDialog.targetCauseId || moveDialog.targetCauseId === moveDialog.sourceCauseId}
          onPrimary={() => {
            const dlg = moveDialog;
            setMoveDialog(null);
            const targetSiblings = index.childrenOf(dlg.targetCauseId);
            edits.moveConsequence?.(dlg.scenarioId, dlg.targetCauseId, targetSiblings.length);
          }}
          onSecondary={() => setMoveDialog(null)}
          onClose={() => setMoveDialog(null)}
        >
          <div className="passphrase-dialog">
            <p>
              Choose the destination cause for <strong>“{moveDialog.label}”</strong>:
            </p>
            <label>
              <span>Destination cause</span>
              <select
                className="field"
                data-autofocus
                value={moveDialog.targetCauseId}
                onChange={(e) => setMoveDialog((d) => (d ? { ...d, targetCauseId: e.target.value } : null))}
              >
                {allNodeCauses.map((c) => (
                  <option key={c.causeId} value={c.causeId}>
                    {c.deviationName} — {c.label}
                    {c.causeId === moveDialog.sourceCauseId ? ' (current)' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </Dialog>
      )}
      {pastePlan && (
        <Dialog
          title={`Paste ${causeCountLabel(pastePlan.causes.filter((c) => !c.existingCauseId).length, pastePlan.consequenceCount)}?`}
          primaryText={`Paste ${pastePlan.consequenceCount}`}
          secondaryText="Cancel"
          onPrimary={() => {
            const plan = pastePlan;
            setPastePlan(null);
            edits.pasteCauses(plan);
          }}
          onSecondary={() => setPastePlan(null)}
          onClose={() => setPastePlan(null)}
        >
          <div className="paste-preview">
            <p>
              Columns detected: {pastePlan.mappedColumns.filter((c) => c.kind !== 'skip').map((c) => c.columnName).join(', ') || 'Cause'}
              {pastePlan.hasHeader ? ' (header row skipped)' : ''}
            </p>
            {pastePlan.truncated && (
              <p className="paste-warn">Clipboard exceeded the paste safety limit; only the first {pastePlan.rows.length} rows will be pasted.</p>
            )}
            {pastePlan.warnings.length > 0 && (
              <ul className="paste-warn">
                {pastePlan.warnings.slice(0, 5).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            <table className="paste-sample">
              <thead>
                <tr>
                  <th>Cause</th>
                  <th>Consequence</th>
                  <th>Safeguards</th>
                  <th>Recommendations</th>
                </tr>
              </thead>
              <tbody>
                {pastePlan.rows.slice(0, 5).map((r, i) => (
                  <tr key={i}>
                    <td>{r.sameCause ? '↳ (same cause)' : r.cause || '—'}</td>
                    <td>{r.consequence || '—'}</td>
                    <td>{r.safeguards.length || '—'}</td>
                    <td>{r.recommendations.length || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pastePlan.rows.length > 5 && <p className="hint">…and {pastePlan.rows.length - 5} more rows.</p>}
          </div>
        </Dialog>
      )}
      {confirmCausePaste && (
        <Dialog
          title="Change shared cause wording?"
          primaryText="Paste anyway"
          secondaryText="Cancel"
          onPrimary={() => {
            const pending = confirmCausePaste;
            setConfirmCausePaste(null);
            ctxRef.current.edits.batch(pending.label, pending.actions);
          }}
          onSecondary={() => setConfirmCausePaste(null)}
          onClose={() => setConfirmCausePaste(null)}
        >
          <p>This changes the cause wording for all {confirmCausePaste.count} consequences.</p>
        </Dialog>
      )}
    </main>
  );
}

