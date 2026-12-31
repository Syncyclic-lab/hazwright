import {
  memo,
  useCallback,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { LanCellLock } from '../api';
import { Cell } from '../Cell';
import type { Column } from '../columns';
import { isCauseSide, ownText, stageOf, valueKey } from '../hazop';
import type { MenuItem } from '../Menu';
import { causesUsing, suggest, type Draft, type ItemKind } from '../model';
import type { Matrix } from '../risk';
import { RiskCell } from '../RiskCell';
import { NO_LOPA, type Pill } from '../row';
import { RowHead, SubRowStrip } from '../RowHead';
import type { ParkingLotItem } from '../session-log';
import { sameSafeguardsActions, suggestConsequences, type SheetCauseGroup } from '../sheet-model';
import type { TagCatalogEntry } from '../tags';
import {
  hold,
  leave,
  type DragDropHint,
  type Edits,
  type LinkedRowItem,
  type LiveCtx,
  type SelectedSheetCell,
  type Stage,
  type SubRowLinked,
} from './types';

export function cellKeyForColumn(causeId: string, scenarioId: string, column: Column, merged: boolean): string {
  if (column.id === 'cause') return `${causeId}:text`;
  if (column.id === 'consequence') return `${scenarioId}:detail`;
  if (column.id === 'safeguards') return `add:safeguard:${scenarioId}`;
  if (column.id === 'recommendations') return `add:recommendation:${scenarioId}`;
  if (column.type === 'risk') return `${scenarioId}:risk:${stageOf(column)}`;
  return merged ? `${causeId}:col:${column.id}` : `${scenarioId}:col:${column.id}`;
}

export const placeItems = (id: string, at: number, count: number, what: string, edits: Edits) =>
  [
    { name: `Move ${what} up`, run: () => edits.move(id, -1), disabled: at <= 0 },
    { name: `Move ${what} down`, run: () => edits.move(id, 1), disabled: at >= count - 1 },
    { name: `Delete ${what}`, run: () => edits.remove(id) },
  ] as const;

export function causeMenu(
  causeId: string,
  causeRef: string,
  deviationId: string,
  lastScenarioId: string,
  at: number,
  count: number,
  ctxRef: MutableRefObject<LiveCtx>,
): MenuItem[] {
  const { edits, copiedConsequence, copiedCause, copyFullCause, pasteFullCause } = ctxRef.current;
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
    { name: 'Copy cause (duplicate here)', keys: 'Ctrl+D', run: () => edits.copyCause(causeId) },
    { name: 'Copy to clipboard (any deviation/node)', run: () => copyFullCause(causeId, causeRef, 'copy') },
    { name: 'Cut cause to clipboard', run: () => copyFullCause(causeId, causeRef, 'cut') },
    ...(copiedCause
      ? [
          {
            name: `Paste cause below (“${copiedCause.preview}”)`,
            run: () => pasteFullCause(deviationId, causeId),
          },
        ]
      : []),
    { ...up, keys: 'Alt+Up' },
    { ...down, keys: 'Alt+Down' },
    { ...remove, keys: 'Ctrl+Shift+Del' },
  ];
}

export function subRowContextMenu(
  causeId: string,
  nodeId: string,
  deviationId: string,
  causeAt: number,
  causeCount: number,
  scenarioId: string,
  subAt: number,
  subCount: number,
  subRef: string,
  columnId: string,
  clickedCellKey: string | null,
  ctxRef: MutableRefObject<LiveCtx>,
  hasBowtie: boolean,
): MenuItem[] {
  const {
    edits,
    columns,
    onParkCell,
    copiedConsequence,
    setCopiedConsequence,
    copiedSlice,
    copyProceeding,
    pasteProceeding,
    copiedCell,
    copyCell,
    pasteCell,
    copiedCause,
    copyFullCause,
    pasteFullCause,
    openMoveDialog,
    entries,
  } = ctxRef.current;
  const [cUp, cDown, cDel] = placeItems(causeId, causeAt, causeCount, 'cause', edits);
  const [sUp, sDown, sDel] = placeItems(scenarioId, subAt, subCount, 'consequence', edits);
  const scenarioText = entries.get(scenarioId)?.detail.trim() || subRef;
  const targetCol = columns.find((c) => c.id === columnId);
  const merged = targetCol ? isCauseSide(columns, targetCol.id) : columnId === 'cause';
  const cellKey = clickedCellKey || (targetCol ? cellKeyForColumn(causeId, scenarioId, targetCol, merged) : `${scenarioId}:detail`);
  const cellTarget: SelectedSheetCell = {
    cell: cellKey,
    causeId,
    scenarioId,
    deviationId,
    nodeId,
    columnId,
    ref: subRef,
  };
  return [
    { name: 'Copy cell', keys: 'Ctrl+C', run: () => copyCell(cellTarget, 'copy') },
    { name: 'Cut cell', keys: 'Ctrl+X', run: () => copyCell(cellTarget, 'cut') },
    ...(copiedCell
      ? [
          {
            name: `Paste cell (${copiedCell.columnName})`,
            keys: 'Ctrl+V',
            run: () => pasteCell(cellTarget),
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
    { name: 'Copy cause (duplicate here)', keys: 'Ctrl+D', run: () => edits.copyCause(causeId) },
    { name: 'Copy to clipboard (entire cause)', run: () => copyFullCause(causeId, subRef, 'copy') },
    { name: 'Cut cause to clipboard', run: () => copyFullCause(causeId, subRef, 'cut') },
    ...(copiedCause
      ? [
          {
            name: `Paste cause below (“${copiedCause.preview}”)`,
            run: () => pasteFullCause(deviationId, causeId),
          },
        ]
      : []),
    { ...cUp, keys: 'Alt+Up' },
    { ...cDown, keys: 'Alt+Down' },
    { ...cDel, keys: 'Ctrl+Shift+Del' },
  ];
}

export type CauseGroupProps = {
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
  onContextMenu: (
    event: MouseEvent,
    causeId: string,
    nodeId: string,
    deviationId: string,
    scenarioId: string,
    subRef: string,
    colId: string,
    clickedCellKey: string | null,
  ) => void;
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
  const dropMatches = (d: DragDropHint | null, causeId: string) =>
    d && d.causeId === causeId ? `${d.scenarioId}:${d.edge}` : '';
  const cellInGroup = (cellId: string | null, g: SheetCauseGroup, linkedMap: Map<string, SubRowLinked>) => {
    if (!cellId) return '';
    if (cellId.startsWith(`${g.cause.id}:`)) return cellId;
    for (const r of g.rows) {
      if (cellId.startsWith(`${r.scenario.id}:`) || cellId.endsWith(`:${r.scenario.id}`)) return cellId;
      const lnk = linkedMap.get(r.scenario.id);
      if (lnk?.safeguards.some((x) => cellId === `${x.link.id}:${x.item.id}` || cellId.startsWith(`${x.link.id}:`)))
        return cellId;
      if (
        lnk?.recommendations.some((x) => cellId === `${x.link.id}:${x.item.id}` || cellId.startsWith(`${x.link.id}:`))
      )
        return cellId;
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
    cellInGroup(a.selectedCellId, a.group, a.linkedByScenario) !==
      cellInGroup(b.selectedCellId, b.group, b.linkedByScenario) ||
    cellInGroup(a.editingCellId, a.group, a.linkedByScenario) !==
      cellInGroup(b.editingCellId, b.group, b.linkedByScenario) ||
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

export const CauseGroupRows = memo(function CauseGroupRows(p: CauseGroupProps) {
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

  const handleTdMouseDown = (
    event: MouseEvent<HTMLTableCellElement>,
    sel: SelectedSheetCell,
    isTextCol: boolean,
  ) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, select, input, .cell, .cause-bar, .consequence-drag, .row-strip, .scope, .suggestions')) {
      return;
    }
    event.preventDefault();
    onSelectCell(sel);
    const td = event.currentTarget;
    if (isTextCol) {
      const box =
        td.querySelector<HTMLElement>(`[data-cell-box="${CSS.escape(sel.cell)}"]`) ??
        td.querySelector<HTMLElement>('[data-cell-box]');
      if (event.detail >= 2 && onStartEdit(sel.cell) !== false) {
        requestAnimationFrame(() => {
          const ta = box?.querySelector<HTMLTextAreaElement>('textarea');
          if (ta) {
            ta.focus();
            const end = ta.value.length;
            ta.setSelectionRange(end, end);
          }
        });
        return;
      }
      if (box) box.focus();
      else td.focus();
      return;
    }
    td.focus();
  };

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
              onSelectCell({
                cell: cellName,
                causeId: cause.id,
                scenarioId: firstScenario.id,
                deviationId,
                nodeId,
                columnId: 'cause',
                ref: firstRow.ref,
              })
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
            onSelectCell({
              cell: cellName,
              causeId: cause.id,
              scenarioId: firstScenario.id,
              deviationId,
              nodeId,
              columnId: column.id,
              ref: firstRow.ref,
            })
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
    const isListSel = selectedCellId === cellName;
    const selectCauseList = () =>
      onSelectCell({
        cell: cellName,
        causeId: cause.id,
        scenarioId: firstScenario.id,
        deviationId,
        nodeId,
        columnId: column.id,
        ref: firstRow.ref,
      });
    return (
      <select
        className={isListSel ? 'choice-box is-cell-selected' : 'choice-box'}
        data-cell={cellName}
        data-selected={isListSel ? 'true' : undefined}
        aria-label={column.name}
        value={ownText(column, cause) ? val : ''}
        onMouseDown={selectCauseList}
        onFocus={selectCauseList}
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
    <tbody className="cause-group" data-cause={cause.id} data-deviation={deviationId} data-node={nodeId}>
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
                onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: s.id, deviationId, nodeId, columnId, ref: sub.ref })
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
                  onSelectCell({ cell: addCell, causeId: cause.id, scenarioId: s.id, deviationId, nodeId, columnId: colId, ref: sub.ref })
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
                    onSelectCell({
                      cell: cellName,
                      causeId: cause.id,
                      scenarioId: s.id,
                      deviationId,
                      nodeId,
                      columnId: 'consequence',
                      ref: sub.ref,
                    })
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
            const riskCellBase = stage ? `${s.id}:risk:${stage.id}` : '';
            const isRiskSelected = Boolean(
              riskCellBase &&
                selectedCellId &&
                (selectedCellId === riskCellBase || selectedCellId.startsWith(`${riskCellBase}:`)),
            );
            return stage ? (
              <RiskCell
                matrix={matrix}
                entry={s}
                stage={stage}
                cell={riskCellBase}
                selected={isRiskSelected}
                onSelectCell={(riskCell) =>
                  onSelectCell({ cell: riskCell, causeId: cause.id, scenarioId: s.id, deviationId, nodeId, columnId: column.id, ref: sub.ref })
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
          const isListSel = selectedCellId === cellName;
          const selectSubList = () =>
            onSelectCell({ cell: cellName, causeId: cause.id, scenarioId: s.id, deviationId, nodeId, columnId: column.id, ref: sub.ref });
          return (
            <select
              className={isListSel ? 'choice-box is-cell-selected' : 'choice-box'}
              data-cell={cellName}
              data-selected={isListSel ? 'true' : undefined}
              aria-label={column.name}
              value={ownText(column, s) ? val : ''}
              onMouseDown={selectSubList}
              onFocus={selectSubList}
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
            data-node={nodeId}
            data-ref={sub.ref}
            className={rowClass}
            onContextMenu={(e) => {
              const targetEl = e.target as HTMLElement;
              const colEl = targetEl.closest<HTMLElement>('td[data-col]');
              const cellEl = targetEl.closest<HTMLElement>('[data-cell-box], [data-cell]');
              const clickedCellKey = cellEl?.dataset.cellBox ?? cellEl?.dataset.cell ?? null;
              onContextMenu(e, cause.id, nodeId, deviationId, s.id, sub.ref, colEl?.dataset.col ?? 'consequence', clickedCellKey);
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
                  menu={causeMenu(cause.id, causeRef, deviationId, lastScenarioId, causeIndex, totalCauses, ctxRef)}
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
                const isTdSel = selectedCellId === cellKey;
                const mergedSel: SelectedSheetCell = {
                  cell: cellKey,
                  causeId: cause.id,
                  scenarioId: s.id,
                  deviationId,
                  nodeId,
                  columnId: col.id,
                  ref: sub.ref,
                };
                return (
                  <td
                    key={col.id}
                    rowSpan={span > 1 ? span : undefined}
                    tabIndex={-1}
                    data-col={col.id}
                    data-label={col.name}
                    data-selected={isTdSel ? 'true' : undefined}
                    className={[
                      col.id === 'cause' ? 'cause-cell' : 'cause-side-cell',
                      isTdSel ? 'td-selected' : '',
                      parked?.length ? 'has-parked' : '',
                      lock ? 'is-lan-locked' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onMouseDown={(e) => handleTdMouseDown(e, mergedSel, col.type !== 'list')}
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
              let isTdSel = selectedCellId === cellKey;
              if (col.type === 'risk') {
                const stage = stageByCol.get(col.id);
                const prefix = stage ? `${s.id}:risk:${stage.id}` : '';
                isTdSel = Boolean(prefix && selectedCellId && (selectedCellId === prefix || selectedCellId.startsWith(`${prefix}:`)));
              } else if (col.id === 'safeguards' || col.id === 'recommendations') {
                const kindPrefix = col.id === 'safeguards' ? 'add:safeguard:' : 'add:recommendation:';
                if (!lock) lock = lanLockByCell.get(`${kindPrefix}${s.id}`) ?? lanLockByCell.get(`${s.id}:${col.id}`);
                const extra: ParkingLotItem[] = parked ? [...parked] : [];
                const itemList = col.id === 'safeguards' ? linked.safeguards : linked.recommendations;
                for (const { link, item } of itemList) {
                  const hit = parkedByCell.get(`${link.id}:${item.id}`);
                  if (hit) extra.push(...hit);
                  if (!lock) lock = lanLockByCell.get(`${link.id}:${item.id}`);
                  if (selectedCellId === `${link.id}:${item.id}` || selectedCellId?.startsWith(`${link.id}:`)) {
                    isTdSel = true;
                  }
                }
                parked = extra.length ? extra : undefined;
              }
              const subSel: SelectedSheetCell = {
                cell: cellKey,
                causeId: cause.id,
                scenarioId: s.id,
                deviationId,
                nodeId,
                columnId: col.id,
                ref: sub.ref,
              };
              const isTextCol = col.type !== 'risk' && col.type !== 'list';
              const tdClass =
                [
                  col.type === 'risk' ? 'rate' : '',
                  isTdSel ? 'td-selected' : '',
                  isStripCol ? 'sub-strip-cell' : '',
                  isUnderStrip ? 'under-strip' : '',
                  parked?.length ? 'has-parked' : '',
                  lock ? 'is-lan-locked' : '',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined;
              return (
                <td
                  key={col.id}
                  tabIndex={-1}
                  data-col={col.id}
                  data-label={col.name}
                  data-selected={isTdSel ? 'true' : undefined}
                  className={tdClass}
                  onMouseDown={(e) => handleTdMouseDown(e, subSel, isTextCol)}
                >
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
