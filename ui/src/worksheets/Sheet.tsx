// The Scribe sheet: the node's header on top, one cause group per cause with one <tr>
// per consequence sub-row under it. No., Cause, and cause-side columns span all sub-rows
// of the cause via rowSpan; Consequence, ratings, safeguards, recommendations, LOPA, and
// right-hand columns belong to each sub-row.
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent,
  type MutableRefObject,
} from 'react';
import type { Action } from '../study/api';
import { planBulkCopy, planBulkMove, planBulkReview, selectRange, toggleSelect } from './bulk';
import { appearanceOf } from '../shared/appearance';
import { Cell } from '../shared/Cell';
import { choosePaste, writeSystemClipboard, writtenText } from './clipboard';
import { shares, type Column } from '../study/columns';
import { boxAfterCause, isCauseSide, isMergedColumn, layout, ownText, stageOf, valueKey, type HazopSetup } from '../study/hazop';
import { frequencyWords, setupOf, summarize, targetFor } from '../study/lopa';
import { ContextMenu, Menu, type MenuItem } from '../shared/Menu';
import { causeCountLabel, type Draft, type Entries, type Entry, type Index } from '../study/model';
import { NodeBanner, StudyBanner } from './NodeBanner';
import { NodeTypePicker } from './NodeTypePicker';
import { DeviationStatusButtons } from './DeviationStatusButtons';
import { ScopeSwitch } from './ScopeSwitch';
import { isGridPasteWhileTyping, planCausePaste, type CausePastePlan } from './paste';
import { DEVIATION_STATUS_KEY, DEVIATION_STATUS_LABELS, deviationStatusOf, type DeviationStatus } from '../study/deviation-status';
import { measureOf, notDoneLabel } from '../study/progress';
import type { Matrix } from '../study/risk';
import { isReviewFirst } from '../study/review-column';
import { rowsToSet, showRows, waitingRows, type Shown } from './review-rows';
import { lopaPills } from './row';
import {
  buildCellPasteActions,
  buildPasteCauseAction,
  buildProceedingPasteActions,
  buildTextPasteActions,
  captureCellClipboard,
  captureFullCause,
  captureProceedingSlice,
  cellCopyText,
  columnIdFromCell,
  planClear,
  proceedingCopyText,
  type CellClipboard,
  type CopiedCause,
  type ProceedingSlice,
} from './scenario-copy';
import type { ParkingLotItem } from '../study/session-log';
import { blockOfCell } from './row-window';
import { buildConsequenceCatalog, buildSheetRows, neighbourCause, type SheetCauseGroup } from './sheet-model';
import type { TagCatalogEntry } from '../study/tags';
import { withoutLeadingNumber } from './tree';
import { Button, Dialog } from '../shared/ui';
import { CauseGroupRows, cellKeyForColumn } from './sheet/CauseGroupRows';
import { causeItems, consequenceItems, pasteRestName, placeItems, rightClickItems } from './sheet/row-menus';
import {
  HEAD_WIDTH,
  hold,
  MULTI_RATING_WIDTHS,
  NARROWEST,
  plural,
  RATING_WIDTHS,
  type CopiedConsequence,
  type Edits,
  type LinkedRowItem,
  type LiveCtx,
  type ParkCellTarget,
  type RowMenu,
  type SelectedSheetCell,
  type SheetScope,
  type Stage,
  type SubRowLinked,
} from './sheet/types';
import { useConsequenceDrag } from './sheet/useConsequenceDrag';
import { useRowWindow, type Block } from './sheet/useRowWindow';
import './hazop-rows.scss';

export { SCOPES } from './sheet/types';
export type { CellClipboard, CopiedCause, CopiedConsequence, Edits, ParkCellTarget, SelectedSheetCell, SheetScope };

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
  scope: SheetScope;
  onScope: (scope: SheetScope) => void;
  /** Goes up when someone asks for this deviation, so that a sheet showing more than it scrolls there. */
  lookAt: number;
  /** Chooses the node and deviation from lists in the header, where there is no study tree beside the sheet. */
  onPick?: (node: string, deviation?: string) => void;
  /** Set to a function that draws the row of a box that is off the screen. True when it will now be there. */
  revealRef?: MutableRefObject<((cell: string) => boolean) | null>;
  copiedConsequence?: CopiedConsequence | null;
  onCopyConsequence?: (item: CopiedConsequence | null) => void;
  copiedSlice?: ProceedingSlice | null;
  onCopySlice?: (slice: ProceedingSlice | null) => void;
  copiedCell?: CellClipboard | null;
  onCopyCell?: (clip: CellClipboard | null) => void;
  copiedCause?: CopiedCause | null;
  onCopyCause?: (cause: CopiedCause | null) => void;
  parkingLot?: ParkingLotItem[];
  onParkCell?: (target: ParkCellTarget) => void;
  onOpenParkingLot?: () => void;
  onOpenBowtieFromScenario?: (scenarioId: string) => void;
  onSetDeviationStatus?: (deviationId: string, status: DeviationStatus) => void;
  onOpenMergeDuplicates?: () => void;
};

type WholeSection = {
  node: Entry;
  nodeIndex: number;
  deviation: Entry;
  devIndex: number;
  /** Every cause of the deviation. The filter decides which of them are `shown`. */
  groups: SheetCauseGroup[];
};
type Section = Shown<WholeSection>;

/**
 * One piece of the sheet: a heading band, a cause with its consequences, or an "add cause" row.
 * Where several deviations are shown, one with no causes is a single `empty` line.
 */
type SheetBlock = Block & { section: Section } & (
    | { kind: 'node-band' | 'band' | 'add' | 'empty' }
    | { kind: 'cause'; group: SheetCauseGroup; causeIndex: number }
  );

/** Saving what was typed before a change takes the cursor off its box. This puts it back. */
const keepFocus = (change: () => void) => {
  const focused = document.activeElement as HTMLElement | null;
  change();
  if (document.activeElement === document.body) focused?.focus();
};

export function Sheet(props: Props) {
  const { entries, index, node, deviation, setup, matrix, restored, edits } = props;
  const deviations = index.childrenOf(node.id);
  const nodeAt = index.nodes.findIndex((n) => n.id === node.id);
  const devAt = deviations.findIndex((d) => d.id === deviation.id);
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);

  const { scope, onScope, lookAt, onPick } = props;
  /** More than one deviation is on the sheet, so each has a heading band. */
  const multi = scope !== 'deviation';

  const [localCopiedConsequence, setLocalCopiedConsequence] = useState<CopiedConsequence | null>(null);
  const [localCopiedSlice, setLocalCopiedSlice] = useState<ProceedingSlice | null>(null);
  const [localCopiedCell, setLocalCopiedCell] = useState<CellClipboard | null>(null);
  const [localCopiedCause, setLocalCopiedCause] = useState<CopiedCause | null>(null);
  const copiedConsequence = props.onCopyConsequence ? (props.copiedConsequence ?? null) : localCopiedConsequence;
  const setCopiedConsequence = props.onCopyConsequence ?? setLocalCopiedConsequence;
  const copiedSlice = props.onCopySlice ? (props.copiedSlice ?? null) : localCopiedSlice;
  const setCopiedSlice = props.onCopySlice ?? setLocalCopiedSlice;
  const copiedCell = props.onCopyCell ? (props.copiedCell ?? null) : localCopiedCell;
  const setCopiedCell = props.onCopyCell ?? setLocalCopiedCell;
  const copiedCause = props.onCopyCause ? (props.copiedCause ?? null) : localCopiedCause;
  const setCopiedCause = props.onCopyCause ?? setLocalCopiedCause;

  // The app holds one copy at a time, so an older one can never win over a newer one.
  const holdCopy = useCallback(
    (
      copy: { cell?: CellClipboard; cause?: CopiedCause; slice?: ProceedingSlice; consequence?: CopiedConsequence },
      text: string,
    ) => {
      setCopiedCell(copy.cell ?? null);
      setCopiedCause(copy.cause ?? null);
      setCopiedSlice(copy.slice ?? null);
      setCopiedConsequence(copy.consequence ?? null);
      writeSystemClipboard(text);
    },
    [setCopiedCell, setCopiedCause, setCopiedSlice, setCopiedConsequence],
  );
  const copyConsequence = useCallback(
    (item: CopiedConsequence | null) => (item ? holdCopy({ consequence: item }, item.label) : setCopiedConsequence(null)),
    [holdCopy, setCopiedConsequence],
  );

  const [selectedCell, setSelectedCell] = useState<SelectedSheetCell | null>(null);
  /** The cursor is in a box that is not in a row, such as the one for a new cause. Then no cell is selected. */
  const [otherBox, setOtherBox] = useState<{ name: string; deviationId?: string } | null>(null);
  const [editingCell, setEditingCell] = useState<string | null>(null);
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
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const workbenchRef = useRef<HTMLElement | null>(null);
  const consequenceCatalog = useMemo(() => buildConsequenceCatalog(entries), [entries]);

  const all = useMemo(() => layout(setup, matrix.stages), [setup, matrix.stages]);
  const columns = useMemo(() => all.filter((c) => !c.hidden), [all]);
  const mergedColIds = useMemo(() => new Set(columns.filter((c) => isMergedColumn(all, c.id)).map((c) => c.id)), [all, columns]);
  const stripColIndex = useMemo(() => {
    const idx = columns.findIndex((c) => !mergedColIds.has(c.id) && !c.perRow);
    return idx >= 0 ? idx : 0;
  }, [columns, mergedColIds]);
  // Review beside the row number stays in view when the sheet scrolls sideways.
  const pinned = !isReviewFirst(setup, columns) ? '' : columns[0]!.perRow ? ' pins-review each-row' : ' pins-review';

  // Filling in one pick list, such as Review, for many rows.
  const measure = useMemo(() => measureOf(setup), [setup]);
  const progressBy = measure.by === 'column' ? measure : null;
  const [onlyWaiting, setOnlyWaiting] = useState(false);
  const waitingFilter = onlyWaiting ? progressBy : null;
  const [setColumnId, setSetColumnId] = useState('');
  const progressColumnId = progressBy?.column.id ?? 'review';
  const settable = useMemo(
    () => all.filter((c) => c.type === 'list' && c.choices.length > 0 && (!c.hidden || c.id === progressColumnId)),
    [all, progressColumnId],
  );
  const setColumn = settable.find((c) => c.id === setColumnId) ?? settable.find((c) => c.id === progressColumnId) ?? settable[0];

  const totalWorkbookDevs = useMemo(
    () => index.nodes.reduce((sum, n) => sum + index.childrenOf(n.id).length, 0),
    [index],
  );

  // Moving to another deviation must not rebuild a sheet that shows them all.
  const onlyNode = scope === 'study' ? null : node;
  const onlyDeviation = scope === 'deviation' ? deviation : null;
  const allSections = useMemo<WholeSection[]>(
    () =>
      index.nodes.flatMap((n, ni) =>
        onlyNode && n.id !== onlyNode.id
          ? []
          : index
              .childrenOf(n.id)
              .map((d, di) => ({ deviation: d, devIndex: di }))
              .filter((x) => !onlyDeviation || x.deviation.id === onlyDeviation.id)
              .map((x) => ({
                ...x,
                node: n,
                nodeIndex: ni,
                groups: buildSheetRows(index, entries, ni + 1, x.devIndex + 1, x.deviation.id),
              })),
      ),
    [onlyNode, onlyDeviation, index, entries],
  );
  const heldCause = waitingFilter ? (selectedCell?.causeId ?? null) : null;
  const sections = useMemo<Section[]>(
    () => showRows(allSections, waitingFilter, heldCause, !multi),
    [allSections, waitingFilter, heldCause, multi],
  );
  const waitingCount = useMemo(
    () => (progressBy ? allSections.reduce((n, sec) => n + sec.groups.reduce((m, g) => m + waitingRows(progressBy, g).length, 0), 0) : 0),
    [allSections, progressBy],
  );

  const groupEntries = useMemo(
    () =>
      sections.flatMap((sec) =>
        sec.shown.map(({ group, causeIndex }) => ({
          group,
          nodeId: sec.node.id,
          deviationId: sec.deviation.id,
          causeIndex,
          totalCauses: sec.groups.length,
        })),
      ),
    [sections],
  );
  const groups = useMemo(() => groupEntries.map((x) => x.group), [groupEntries]);
  const allGroups = useMemo(() => allSections.flatMap((sec) => sec.groups), [allSections]);

  const copyCell = useCallback(
    (target: SelectedSheetCell, mode: 'copy' | 'cut') => {
      const captured = captureCellClipboard(
        ctxRef.current.entries,
        ctxRef.current.index,
        columns,
        matrix,
        target,
        mode,
      );
      if (!captured) return;
      holdCopy({ cell: captured.payload }, cellCopyText(captured.payload));
      if (mode === 'cut' && captured.cutActions.length) {
        ctxRef.current.edits.batch(`cut ${captured.payload.columnName.toLowerCase()}`, captured.cutActions);
      }
    },
    [columns, matrix, holdCopy],
  );

  const applyCellPaste = useCallback(
    (target: SelectedSheetCell, label: string, actions: Action[]) => {
      if (!actions.length) return;
      const targetCause = ctxRef.current.entries.get(target.causeId);
      const siblingCount = ctxRef.current.index
        .childrenOf(target.causeId)
        .filter((e) => e.kind === 'scenario').length;
      const changesCauseText = actions.some(
        (a) => a.do === 'setText' && a.id === target.causeId && a.field === 'text' && a.value !== (targetCause?.text ?? ''),
      );
      if (changesCauseText && siblingCount > 1) {
        setConfirmCausePaste({ label, actions, count: siblingCount });
        return;
      }
      ctxRef.current.edits.batch(label, actions);
    },
    [],
  );

  const pasteCell = useCallback(
    (target: SelectedSheetCell) => {
      if (!copiedCell) return;
      const { entries, index } = ctxRef.current;
      applyCellPaste(
        target,
        `paste ${copiedCell.columnName.toLowerCase()}`,
        buildCellPasteActions(copiedCell, target, entries, index, columns, matrix),
      );
    },
    [copiedCell, columns, matrix, applyCellPaste],
  );

  const planClearOf = (target: SelectedSheetCell, oneLevel?: boolean) => planClear(entries, index, columns, matrix, target, oneLevel);
  const clearCell = (target: SelectedSheetCell, oneLevel?: boolean) => {
    const plan = planClearOf(target, oneLevel);
    if (!plan) return;
    if (plan.removes) {
      // The box is about to go, and would take the cursor with it.
      const box = tableRef.current?.querySelector<HTMLElement>(`[data-cell-box="${CSS.escape(target.cell)}"]`);
      const boxes = [...(box?.closest('td')?.querySelectorAll<HTMLElement>('[data-cell-box]') ?? [])];
      const next = boxes[boxes.indexOf(box!) + 1];
      if (next) focusCellTarget(next);
    }
    keepFocus(() => edits.batch(plan.label, plan.actions, plan.note));
  };

  const focusBeforeCutRef = useRef<(causeId: string) => void>(() => {});
  const copyFullCause = useCallback(
    (causeId: string, sourceRef: string, mode: 'copy' | 'cut') => {
      const captured = captureFullCause(ctxRef.current.entries, ctxRef.current.index, causeId, sourceRef, mode);
      if (!captured) return;
      holdCopy({ cause: captured }, captured.causeText);
      if (mode === 'cut') {
        setEditingCell(null);
        focusBeforeCutRef.current(causeId);
        keepFocus(() => {
          if (ctxRef.current.edits.cutCause) ctxRef.current.edits.cutCause(causeId);
          else ctxRef.current.edits.batch('cut cause', [{ do: 'delete', id: causeId }]);
        });
      }
    },
    [holdCopy],
  );

  const pasteFullCause = useCallback(
    (targetDeviationId: string, afterCauseId: string | null) => {
      if (!copiedCause || !targetDeviationId) return;
      const afterEntry = afterCauseId ? ctxRef.current.entries.get(afterCauseId) : undefined;
      const validAfter =
        afterEntry && afterEntry.parent === targetDeviationId ? afterCauseId : null;
      const action = buildPasteCauseAction(copiedCause, targetDeviationId, validAfter);
      if (ctxRef.current.edits.pasteCause) {
        ctxRef.current.edits.pasteCause(action);
      } else {
        ctxRef.current.edits.batch('paste cause', [action]);
      }
    },
    [copiedCause],
  );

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
      if (slice) holdCopy({ slice }, proceedingCopyText(slice));
    },
    [columns, matrix, holdCopy],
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

  const live: LiveCtx = {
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
    setCopiedConsequence: copyConsequence,
    copiedSlice,
    copyProceeding,
    pasteProceeding,
    copiedCell,
    copyCell,
    pasteCell,
    planClear: planClearOf,
    clearCell,
    copiedCause,
    copyFullCause,
    pasteFullCause,
    openMoveDialog,
  };
  const ctxRef = useRef(live);
  ctxRef.current = live;
  const liveUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.index.usage.get(id) }), []);
  const consequenceUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.consequenceCatalog.usage.get(id) }), []);

  const { colWidths, tableWidth, stageByCol } = useMemo(() => {
    const riskWidths = matrix.categories.length > 1 && matrix.categories.length <= 3 ? MULTI_RATING_WIDTHS : RATING_WIDTHS;
    const words = columns.filter((c) => c.type !== 'risk');
    const wordShares = shares(words);
    const shareByCol = new Map<string, number>();
    words.forEach((c, i) => shareByCol.set(c.id, wordShares[i]!));
    const widths = columns.map((c) => (c.type === 'risk' ? riskWidths[c.width] : `${shareByCol.get(c.id) ?? 0}%`));
    const minCols = HEAD_WIDTH + columns.reduce((s, c) => s + (c.type === 'risk' ? riskWidths : NARROWEST)[c.width], 0);
    const stages = new Map<string, Stage>();
    for (const c of columns) {
      if (c.type === 'risk') {
        const st = matrix.stages.find((s) => s.id === stageOf(c));
        if (st) stages.set(c.id, st);
      }
    }
    return { colWidths: widths, tableWidth: minCols, stageByCol: stages };
  }, [columns, matrix.categories.length, matrix.stages]);

  const lopaEntry = entries.get('setup:lopa');
  const lopaSetup = useMemo(() => setupOf(entries), [lopaEntry]);
  const lopaTargets = useMemo(() => {
    const sevIds = matrix.severities.map((l) => l.id);
    const map = new Map<string, string | null>();
    for (const id of sevIds) {
      const t = targetFor(lopaSetup, sevIds, id);
      map.set(id, t === null ? null : frequencyWords(t, lopaSetup));
    }
    return map;
  }, [lopaSetup, matrix.severities]);
  const lopaTarget = useCallback((sev: string) => lopaTargets.get(sev) ?? null, [lopaTargets]);

  const pills = useMemo(() => lopaPills(summarize(entries, index)), [entries, index]);
  const [rowMenu, setRowMenu] = useState<RowMenu | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchorRow, setAnchorRow] = useState<string | null>(null);
  const [pastePlan, setPastePlan] = useState<CausePastePlan | null>(null);
  const [goal, setGoal] = useState<{ key: string; asked: boolean } | null>(null);

  const causeIds = useMemo(() => groups.map((g) => g.cause.id), [groups]);
  /** With the filter on, rows still move past the ones it leaves out. */
  const allCauseIds = useMemo(() => allGroups.map((g) => g.cause.id), [allGroups]);
  const groupEntryById = useMemo(() => new Map(groupEntries.map((ge) => [ge.group.cause.id, ge])), [groupEntries]);
  const selectedIds = useMemo(() => (selected.size ? causeIds.filter((id) => selected.has(id)) : []), [causeIds, selected]);
  const allSelected = groups.length > 0 && selectedIds.length === groups.length;

  useEffect(() => {
    setSelected(new Set());
    setAnchorRow(null);
    setPastePlan(null);
    setRowMenu(null);
    if (!multi) {
      setSelectedCell(null);
      setOtherBox(null);
      setEditingCell(null);
    }
    // Choosing a cell in another deviation keeps the ticked rows while both are on the sheet.
  }, [multi, onlyDeviation?.id, onlyNode?.id, scope]);

  const anchorRef = useRef<string | null>(null);
  anchorRef.current = anchorRow;
  const causeIdsRef = useRef(causeIds);
  causeIdsRef.current = causeIds;

  const selectCell = useCallback((sel: SelectedSheetCell) => {
    setSelectedCell(sel);
    setOtherBox(null);
    setEditingCell((prev) => (prev === sel.cell ? prev : null));
    ctxRef.current.edits.selectScenario?.(sel.scenarioId, sel.deviationId, sel.columnId, sel.nodeId);
  }, []);

  const selectOther = (name: string, deviationId?: string) => {
    setOtherBox({ name, deviationId });
    setSelectedCell(null);
    setEditingCell(null);
  };

  const startEdit = useCallback((cell: string): boolean => {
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
      const targetNodeId = tr.dataset.node ?? ctxRef.current.nodeId;
      const refLabel = tr.dataset.ref ?? '';
      const columnId = td?.dataset.col ?? columnIdFromCell(cellName);
      selectCell({ cell: cellName, causeId, scenarioId, deviationId: devId, nodeId: targetNodeId, columnId, ref: refLabel });
    }
    el.focus();
  }, [selectCell]);

  // The cut row is about to vanish and would take the focus with it, and then Ctrl+V would do nothing.
  focusBeforeCutRef.current = (causeId) => {
    const row = (id: string) => tableRef.current?.querySelector<HTMLElement>(`tr[data-cause="${CSS.escape(id)}"]`);
    if (!selectedCell || selectedCell.causeId === causeId) {
      const next = neighbourCause(entries, index, causeId);
      const box = next ? row(next)?.querySelector<HTMLElement>('[data-cell-box]') : null;
      if (box) return focusCellTarget(box);
      setSelectedCell(null);
      // With every deviation in view, a paste must still go where the cause was cut.
      const from = row(causeId)?.dataset;
      if (from?.deviation && from.deviation !== deviation.id) edits.selectScenario?.(null, from.deviation, null, from.node);
    }
    workbenchRef.current?.focus();
  };

  // A row above that goes or comes changes the numbers below it.
  useEffect(() => {
    setSelectedCell((prev) => {
      const now = prev && groupEntryById.get(prev.causeId)?.group.rows.find((r) => r.scenario.id === prev.scenarioId);
      return now && now.ref !== prev.ref ? { ...prev, ref: now.ref } : prev;
    });
  }, [groupEntryById]);

  const navigateGrid = useCallback(
    (fromCell: string, dir: 'up' | 'down' | 'left' | 'right') => {
      const table = tableRef.current;
      if (!table) return;
      const currentEl =
        table.querySelector<HTMLElement>(`[data-cell-box="${CSS.escape(fromCell)}"]`) ??
        table.querySelector<HTMLElement>(`[data-cell="${CSS.escape(fromCell)}"]`) ??
        table.querySelector<HTMLElement>(`[data-track-line="${CSS.escape(fromCell.replace('track:', ''))}"]`);
      if (!currentEl) return;

      if (dir === 'left' || dir === 'right') {
        const targets = Array.from(
          table.querySelectorAll<HTMLElement>(
            'tbody tr[data-scenario] :is([data-cell-box], select[data-cell], input[data-cell], button[data-cell], [data-track-line])',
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

  const { dragScenarioId, dropHint, onPointerDownScenario } = useConsequenceDrag(tableRef, ctxRef);

  const blocks = useMemo<SheetBlock[]>(
    () =>
      sections.flatMap((section): SheetBlock[] => {
        const dev = section.deviation.id;
        return [
          ...(scope === 'study' && index.nodes.length > 1 && section.isFirstOfNode
            ? [{ kind: 'node-band' as const, key: `node-band:${section.node.id}`, rows: 0, section }]
            : []),
          ...(multi && !section.groups.length
            ? [{ kind: 'empty' as const, key: `add:${dev}`, rows: 0, section }]
            : multi
              ? [{ kind: 'band' as const, key: `band:${dev}`, rows: 0, section }]
              : []),
          ...section.shown.map(({ group, causeIndex }) => ({
            kind: 'cause' as const,
            key: group.cause.id,
            rows: group.rows.length,
            section,
            group,
            causeIndex,
          })),
          ...(multi && !section.groups.length ? [] : [{ kind: 'add' as const, key: `add:${dev}`, rows: 0, section }]),
        ];
      }),
    [sections, scope, multi, index],
  );
  const { pieces, windowed, onFocus: onSheetFocus, reveal } = useRowWindow(scrollRef, blocks, [
    selectedCell?.causeId ?? null,
    dragScenarioId ? blockOfCell(dragScenarioId, entries) : null,
    goal?.key ?? null,
  ]);

  // With several deviations on the sheet, going to one scrolls to its heading. `goal` is held
  // above, so the heading is drawn by the time the second effect looks for it.
  const lookedAt = useRef(lookAt);
  useLayoutEffect(() => {
    const asked = lookedAt.current !== lookAt;
    lookedAt.current = lookAt;
    if (!multi) {
      scrollRef.current?.scrollTo({ top: 0 });
      return;
    }
    if (asked) {
      setSelectedCell(null);
      setEditingCell(null);
    }
    const there = sections.find((sec) => sec.deviation.id === deviation.id);
    if (!there && asked) setOnlyWaiting(false); // as in `reveal` below
    const first = there ? there.isFirstOfNode : devAt === 0;
    const key =
      scope === 'study' && index.nodes.length > 1 && first
        ? `node-band:${node.id}`
        : (there ? there.groups.length : index.childrenOf(deviation.id).length)
          ? `band:${deviation.id}`
          : `add:${deviation.id}`;
    setGoal({ key, asked });
  }, [lookAt, scope]);
  useLayoutEffect(() => {
    const host = scrollRef.current;
    const heading = goal && host?.querySelector<HTMLElement>(`tbody[data-block="${CSS.escape(goal.key)}"]`);
    if (!host || !heading) return;
    const working = document.activeElement?.closest('tr[data-scenario]');
    if (!goal.asked && working && host.contains(working)) return working.scrollIntoView({ block: 'nearest' });
    const titles = host.querySelector('thead')?.offsetHeight ?? 0;
    host.scrollTop += heading.getBoundingClientRect().top - host.getBoundingClientRect().top - titles;
  }, [goal]);
  const { revealRef } = props;
  useLayoutEffect(() => {
    if (!revealRef) return;
    revealRef.current = (cell) => {
      const key = blockOfCell(cell, entries);
      if (reveal(key)) return true;
      // Going to a row that the filter leaves out turns the filter off.
      if (!waitingFilter || key === null || blocks.some((b) => b.key === key)) return false;
      if (!allSections.some((sec) => key === `add:${sec.deviation.id}` || sec.groups.some((g) => g.cause.id === key))) return false;
      setOnlyWaiting(false);
      return true;
    };
    return () => {
      revealRef.current = null;
    };
  });

  const toggleRow = useCallback((id: string, shiftKey: boolean) => {
    if (shiftKey && anchorRef.current) {
      const anchor = anchorRef.current;
      setSelected((prev) => selectRange(prev, causeIdsRef.current, anchor, id, false));
    } else {
      setSelected((prev) => toggleSelect(prev, id));
      setAnchorRow(id);
    }
  }, []);

  /** A second click on the same ⋯ closes its menu. */
  const openRowMenu = useCallback((menu: RowMenu) => {
    setRowMenu((was) => (was && was.part === menu.part && was.scenarioId === menu.scenarioId && menu.part !== 'cell' ? null : menu));
  }, []);

  const typingState = () => {
    const active = document.activeElement as HTMLElement | null;
    const isCleanRiskInput = Boolean(active?.matches('input.level-entry') && !active.dataset.dirty);
    const inEditableText = Boolean(
      editingCell ||
        (active &&
          !isCleanRiskInput &&
          ((active.matches('textarea') && !(active as HTMLTextAreaElement).readOnly) ||
            (active.matches('input') && !active.matches('[type="checkbox"]')) ||
            active.isContentEditable)),
    );
    return { active, isCleanRiskInput, inEditableText };
  };

  /** The parts of a cell that have the cursor while nothing is being typed. */
  const CELL_AT_REST = '[data-cell-box], td[data-col], select[data-cell], button[data-cell], input.level-entry';

  const handleSheetKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const at = event.target as HTMLElement;
    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) &&
      selectedCell && tableRef.current?.contains(at) && at.matches(CELL_AT_REST) && !typingState().inEditableText
    ) {
      event.preventDefault();
      // Held down, it would go on to the next safeguard and the next.
      if (!event.repeat) clearCell(selectedCell, at.matches('input.level-entry'));
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();

    // Ctrl+Shift+C / Ctrl+Shift+V: proceeding slice copy/paste (A06)
    if (event.shiftKey) {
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
      return;
    }

    // Standard Ctrl+C / Ctrl+X when a worksheet cell is selected and NOT actively typing in an editor
    // (Ctrl+V is left alone, so the paste event brings the system text to handleCellPaste).
    if (key !== 'c' && key !== 'x') return;
    const { isCleanRiskInput, inEditableText } = typingState();
    if (inEditableText) return;
    const selectedText = window.getSelection()?.toString() ?? '';
    if (!isCleanRiskInput && selectedText) return;

    if (key === 'c' && selectedCell) {
      event.preventDefault();
      copyCell(selectedCell, 'copy');
    } else if (key === 'x' && selectedCell) {
      event.preventDefault();
      copyCell(selectedCell, 'cut');
    }
  };

  // Pasting into a box that is being edited. Every other paste goes to handleCellPaste.
  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    if (!typingState().inEditableText) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!isGridPasteWhileTyping(text)) return;
    event.preventDefault();
    openGridPaste(text, event.target as HTMLElement | null);
  };

  const openGridPaste = (text: string, targetEl: HTMLElement | null) => {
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

  // On the document, because with no text box in focus browsers differ on where the paste event lands.
  const handleCellPasteRef = useRef<(event: ClipboardEvent) => void>(() => {});
  handleCellPasteRef.current = (event) => {
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
    const { active, isCleanRiskInput, inEditableText } = typingState();
    if (inEditableText || !active || !(isCleanRiskInput || workbenchRef.current?.contains(active))) return;
    const choice = choosePaste({
      system: event.clipboardData?.getData('text/plain') ?? '',
      written: writtenText(),
      copied: copiedCell ? 'cell' : copiedCause ? 'cause' : copiedSlice ? 'proceeding' : copiedConsequence ? 'consequence' : null,
    });
    // Text from elsewhere still goes into the empty rating box that has the cursor.
    if (!choice || (choice.use === 'text' && isCleanRiskInput)) return;
    event.preventDefault();
    if (choice.use === 'grid') {
      const row = active.closest<HTMLElement>('[data-cause]');
      const box = selectedCell && tableRef.current?.querySelector<HTMLElement>(`[data-cell-box="${CSS.escape(selectedCell.cell)}"]`);
      openGridPaste(choice.text, row ? active : (box ?? active));
    } else if (choice.use === 'cause') {
      pasteFullCause(selectedCell?.deviationId ?? deviation.id, selectedCell?.causeId ?? null);
    } else if (!selectedCell) {
      return;
    } else if (choice.use === 'text') {
      applyCellPaste(
        selectedCell,
        `paste ${selectedColName.toLowerCase()}`,
        buildTextPasteActions(choice.text, selectedCell, entries, index, columns, matrix),
      );
    } else if (choice.use === 'cell') {
      pasteCell(selectedCell);
    } else if (choice.use === 'proceeding') {
      pasteProceeding(selectedCell.causeId, selectedCell.scenarioId);
    } else if (copiedConsequence) {
      edits.copyScenarioTo?.(copiedConsequence.id, selectedCell.causeId, selectedCell.scenarioId);
    }
  };
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => handleCellPasteRef.current(event);
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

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

    for (const g of allGroups) {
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
  }, [allGroups, entries, index]);

  const headerCell = (cellName: string, label: string, value: string, onCommit: (t: string) => void) => (
    <Cell
      key={cellName}
      cell={cellName}
      label={label}
      value={value}
      restored={saved(cellName)}
      tagCatalog={props.tagCatalog}
      preferredNodeId={node.id}
      onSelectCell={() => selectOther(label)}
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
        onFocus={() => selectOther(column.name)}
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
  const folds = [
    `${node.id}:detail`,
    ...nodeFields.map((f) => `${node.id}:col:${f.id}`),
    ...(onPick ? [`${node.id}:text`, `${deviation.id}:text`] : []),
  ];
  const scopeSwitch = <ScopeSwitch scope={scope} onScope={onScope} />;
  const pickers = onPick && {
    node: (
      <select aria-label="Split view node" value={node.id} onChange={(e) => onPick(e.target.value)}>
        {index.nodes.map((n) => <option key={n.id} value={n.id}>{n.text || 'Unnamed node'}</option>)}
      </select>
    ),
    deviation: (
      <select aria-label="Split view deviation" value={deviation.id} onChange={(e) => onPick(node.id, e.target.value)}>
        {deviations.map((d) => <option key={d.id} value={d.id}>{d.text || 'Unnamed deviation'}</option>)}
      </select>
    ),
  };
  const hasBowtie = Boolean(props.onOpenBowtieFromScenario);
  const showTracking = !appearanceOf(entries).hideRecTracking;

  const rowMenuItems = (menu: RowMenu): MenuItem[] | null => {
    const entry = groupEntryById.get(menu.causeId);
    const rows = entry?.group.rows ?? [];
    const subAt = rows.findIndex((r) => r.scenario.id === menu.scenarioId);
    if (!entry || subAt < 0) return null;
    const { ref } = rows[subAt]!;
    const { causeId, scenarioId, columnId } = menu;
    const { nodeId, deviationId } = entry;
    const row = {
      nodeId, deviationId, causeId, causeRef: entry.group.causeRef, causeAt: entry.causeIndex, causeCount: entry.totalCauses,
      scenarioId, ref, subAt, subCount: rows.length, lastScenarioId: rows[rows.length - 1]!.scenario.id,
    };
    if (menu.part === 'cause') return causeItems(row, live);
    if (menu.part === 'consequence') return consequenceItems(row, live);
    const column = columns.find((c) => c.id === columnId);
    const cell = menu.cell ?? (column ? cellKeyForColumn(causeId, scenarioId, column, mergedColIds.has(columnId)) : `${scenarioId}:detail`);
    return rightClickItems(row, { cell, causeId, scenarioId, deviationId, nodeId, columnId, ref }, column?.name ?? columnId, live);
  };
  const openItems = rowMenu && rowMenuItems(rowMenu);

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

  /** Ticks these causes, or unticks them when they all are. */
  const toggleAll = (ids: string[]) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const on = !ids.every((id) => prev.has(id));
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });
  const selectAllButton = (ids: string[], what: string) =>
    ids.length > 0 && (
      <Button kind="subtle" className="band-select" tabIndex={-1} title={`Tick every cause of this ${what}`} onClick={() => toggleAll(ids)}>
        {ids.every((id) => selected.has(id)) ? `Clear ${what}` : `Select ${what} (${ids.length})`}
      </Button>
    );

  const bandTitle = (sec: Section) => (
    <>
      <strong className="dev-band-title" title={sec.deviation.text || undefined}>
        {sec.nodeIndex + 1}.{sec.devIndex + 1} {sec.deviation.text || 'Unnamed deviation'}
      </strong>
      {scope === 'study' && index.nodes.length > 1 && (
        <span className="dev-band-node" title={sec.node.text || undefined}>
          {withoutLeadingNumber(sec.node.text) || `Node ${sec.nodeIndex + 1}`}
        </span>
      )}
    </>
  );
  const pasteInto = (devId: string) =>
    copiedCause && (
      <Button kind="subtle" className="dev-band-paste" onClick={() => pasteFullCause(devId, null)}>
        Paste cause here
      </Button>
    );
  const addCauseButton = (devId: string) => (
    <button type="button" tabIndex={-1} className="plain" onMouseDown={hold} onClick={() => addCauseIn(devId)}>
      + Add cause
    </button>
  );
  const addCauseBox = (sec: Section) => {
    const box = `add:cause:${sec.deviation.id}`;
    return (
      <Cell
        key={box}
        isAdd
        cell={box}
        label={multi ? `Add cause to ${sec.deviation.text || 'deviation'}` : 'Add cause'}
        placeholder="Type a new cause"
        value=""
        restored={saved(box)}
        tagCatalog={props.tagCatalog}
        preferredNodeId={sec.node.id}
        onSelectCell={() => selectOther('New cause', sec.deviation.id)}
        onCommit={(t) => t.trim() && ctxRef.current.edits.addCause(sec.deviation.id, null, t, (s, c) => boxAfterCause(all, s, c))}
        onDraft={(c, t) => ctxRef.current.edits.draft(c, t)}
        onFocusText={(t) => ctxRef.current.edits.typing(null, t, box)}
      />
    );
  };

  const drawBlock = (block: SheetBlock) => {
    const sec = block.section;
    const secNode = sec.node;
    const secDev = sec.deviation;
    if (block.kind === 'empty') {
      return (
        <tbody
          key={block.key}
          data-block={block.key}
          className="deviation-band is-empty"
          data-deviation-band={secDev.id}
          data-deviation={secDev.id}
          data-node-id={secNode.id}
          data-here={secDev.id === deviation.id || undefined}
        >
          <tr>
            <td colSpan={columns.length + 2}>
              <div className="dev-band-row">
                {bandTitle(sec)}
                {addCauseButton(secDev.id)}
                {addCauseBox(sec)}
                <DeviationStatusButtons status={deviationStatusOf(secDev)} onSet={(status) => setDeviationStatus(secDev.id, status)} />
                {pasteInto(secDev.id)}
              </div>
            </td>
          </tr>
        </tbody>
      );
    }
    if (block.kind === 'node-band') {
      return (
        <tbody key={block.key} data-block={block.key} className="node-band" data-node-band={secNode.id}>
          <tr>
            <td colSpan={columns.length + 2}>
              <div className="node-band-row">
                <strong className="node-band-title">
                  Node {sec.nodeIndex + 1}: {withoutLeadingNumber(secNode.text) || 'Unnamed node'}
                </strong>
                {selectAllButton(
                  sections.flatMap((s) => (s.node.id === secNode.id ? s.shown.map((x) => x.group.cause.id) : [])),
                  'node',
                )}
                {secNode.detail && <span className="node-band-intent">{secNode.detail}</span>}
              </div>
            </td>
          </tr>
        </tbody>
      );
    }
    if (block.kind === 'band') {
      const secStatus = deviationStatusOf(secDev);
      return (
        <tbody
          key={block.key}
          data-block={block.key}
          className="deviation-band"
          data-deviation-band={secDev.id}
          data-node-id={secNode.id}
          data-here={secDev.id === deviation.id || undefined}
        >
          <tr>
            <td colSpan={columns.length + 2}>
              <div className="dev-band-row">
                {bandTitle(sec)}
                <span className="dev-band-meta">
                  {secStatus
                    ? DEVIATION_STATUS_LABELS[secStatus]
                    : causeCountLabel(
                        sec.groups.filter((g) => !g.isBlank).length,
                        sec.groups.reduce((sum, g) => sum + (g.isBlank ? 0 : g.rows.length), 0),
                      )}
                </span>
                {selectAllButton(sec.shown.map((x) => x.group.cause.id), 'deviation')}
                {sec.groups.every((g) => g.isBlank) && (
                  <DeviationStatusButtons status={secStatus} onSet={(status) => setDeviationStatus(secDev.id, status)} />
                )}
                {pasteInto(secDev.id)}
              </div>
            </td>
          </tr>
        </tbody>
      );
    }
    if (block.kind === 'cause') {
      const { group } = block;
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
          isSelected={selected.has(group.cause.id)}
          selectedCellId={selectedCell?.cell ?? null}
          editingCellId={editingCell}
          dragScenarioId={dragScenarioId}
          dropHint={dropHint}
          pillsByScenario={pills}
          linkedByScenario={linkedByScenario}
          parkedByCell={parkedByCell}
          restored={groupRestored}
          columns={columns}
          mergedColIds={mergedColIds}
          stripColIndex={stripColIndex}
          stageByCol={stageByCol}
          matrix={matrix}
          lopaTarget={lopaTarget}
          nodeId={secNode.id}
          tagCatalog={props.tagCatalog}
          hasBowtie={hasBowtie}
          showTracking={showTracking}
          liveUsage={liveUsage}
          consequenceUsage={consequenceUsage}
          ctxRef={ctxRef}
          onSelectCell={selectCell}
          onStartEdit={startEdit}
          onExitEdit={exitEdit}
          onNavigateGrid={navigateGrid}
          onPointerDownScenario={onPointerDownScenario}
          onToggleRow={toggleRow}
          onRowMenu={openRowMenu}
        />
      );
    }
    return (
      <tbody key={block.key} data-block={block.key} className="add-cause-body" data-deviation={secDev.id}>
        <tr>
          <td className="row-select" />
          <td className="row-head" />
          {columns.map((col) => (
            <td key={col.id} data-label={col.name}>
              {col.id === 'cause' && addCauseBox(sec)}
              {col.id === 'cause' && addCauseButton(secDev.id)}
            </td>
          ))}
        </tr>
      </tbody>
    );
  };

  const selectedColName = selectedCell
    ? columns.find((c) => c.id === selectedCell.columnId)?.name ?? selectedCell.columnId
    : '';

  const otherSection = otherBox?.deviationId ? sections.find((sec) => sec.deviation.id === otherBox.deviationId) : undefined;
  const otherRef = otherSection && `${otherSection.nodeIndex + 1}.${otherSection.devIndex + 1}`;
  const clearPlan = selectedCell && planClearOf(selectedCell);
  const pasteDeviationId = otherBox?.deviationId ?? deviation.id;

  const hasClipboard = Boolean(copiedCell || copiedCause || copiedSlice || copiedConsequence);
  const showCellBar = Boolean(selectedCell || hasClipboard);
  const clearAllClipboards = () => {
    setCopiedCell(null);
    setCopiedCause(null);
    setCopiedSlice(null);
    setCopiedConsequence(null);
  };

  return (
    <main ref={workbenchRef} className="workbench" tabIndex={-1} onKeyDown={handleSheetKeyDown}>
      {scope === 'study' ? (
        <StudyBanner
          tally={`${plural(index.nodes.length, 'node')}, ${plural(totalWorkbookDevs, 'deviation')}, ${tallyText}`}
          scopeSwitch={scopeSwitch}
          pickers={pickers}
        />
      ) : (
        <NodeBanner
          number={nodeAt + 1}
          count={index.nodes.length}
          name={headerCell(`${node.id}:text`, 'Node name', node.text, (t) => ctxRef.current.edits.setText(node.id, 'text', t))}
          intent={headerCell(`${node.id}:detail`, 'Design intent', node.detail, (t) => ctxRef.current.edits.setText(node.id, 'detail', t))}
          fields={nodeFields.map((f) => ({ id: f.id, name: f.name, box: headerOwn(f, node, `${node.id}:col:${f.id}`) }))}
          deviation={
            multi ? (
              <span className="banner-all-devs">All {plural(deviations.length, 'deviation')} of this node</span>
            ) : (
              headerCell(`${deviation.id}:text`, 'Deviation', deviation.text, (t) => ctxRef.current.edits.setText(deviation.id, 'text', t))
            )
          }
          tally={tallyText}
          nodeMenu={<Menu label="Node" items={[...placeItems(node.id, nodeAt, index.nodes.length, 'node', edits)]} />}
          deviationMenu={multi ? null : <Menu label="This deviation" items={deviationMenuItems} />}
          typePicker={
            <NodeTypePicker
              key={node.id}
              setup={setup}
              node={node}
              deviations={deviations.map((d) => d.text)}
              onChange={(actions) => edits.batch('change node type', actions)}
            />
          }
          scopeSwitch={scopeSwitch}
          pickers={pickers}
          preview={preview}
          mustOpen={folds.includes(restored?.cell ?? '')}
        />
      )}
      <div
        className={showCellBar ? 'cell-action-bar' : 'cell-action-bar is-idle'}
        role="toolbar"
        aria-label="Cell and scenario copy tools"
      >
        {otherBox && (
          <span className="cell-action-loc">
            {otherRef && `${otherRef} · `}
            {otherBox.name}
          </span>
        )}
        {!showCellBar && (
          <span className="cell-action-hint">
            {otherBox
              ? otherBox.deviationId ? 'Type it here and press Enter' : ''
              : 'Click a cell and type to replace its words · Double-click or press Enter to edit · Right-click or ⋯ for more'}
          </span>
        )}
        {selectedCell && (
          <>
            <span className="cell-action-loc">
              {selectedCell.ref !== '–'
                ? `${selectedCell.ref} · ${selectedColName}`
                : selectedCell.columnId === 'cause' ? 'New cause' : `New cause · ${selectedColName}`}
            </span>
              <Button kind="subtle" title="Copy this cell (Ctrl+C)" onClick={() => copyCell(selectedCell, 'copy')}>
                Copy cell
              </Button>
              <Button kind="subtle" title="Cut this cell (Ctrl+X)" onClick={() => copyCell(selectedCell, 'cut')}>
                Cut cell
              </Button>
              {copiedCell && (
                <Button
                  kind="primary"
                  title={`Paste ${copiedCell.columnName} (“${copiedCell.preview}”) into this cell (Ctrl+V)`}
                  onClick={() => pasteCell(selectedCell)}
                >
                  Paste cell
                </Button>
              )}
              <Button
                kind="subtle"
                title={clearPlan?.removes ? `Remove this ${clearPlan.removes} from this row (Delete)` : 'Empty this cell (Delete)'}
                disabled={!clearPlan}
                onMouseDown={hold}
                onClick={() => clearCell(selectedCell)}
              >
                {clearPlan?.removes ? `Remove ${clearPlan.removes}` : 'Clear cell'}
              </Button>
              {props.onParkCell && (
                <Button
                  kind="subtle"
                  onClick={() =>
                    props.onParkCell!({
                      nodeId: selectedCell.nodeId || node.id,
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
              {copiedCause && (
                <Button
                  kind="primary"
                  title={`Paste cause “${copiedCause.preview}” below ${selectedCell.ref}`}
                  onClick={() => pasteFullCause(selectedCell.deviationId, selectedCell.causeId)}
                >
                  Paste cause
                </Button>
              )}
              {copiedSlice && (
                <Button kind="primary" title="Ctrl+Shift+V" onClick={() => pasteProceeding(selectedCell.causeId, selectedCell.scenarioId)}>
                  {pasteRestName(copiedSlice.startColumnName)}
                </Button>
              )}
            </>
          )}
          {!selectedCell && copiedCell && (
            <span className="cell-action-clip">
              {copiedCell.mode === 'cut' ? 'Cut' : 'Copied'} {copiedCell.columnName} from {copiedCell.sourceRef}: “{copiedCell.preview}”. Click a cell to paste
            </span>
          )}
          {!selectedCell && copiedCause && (
            <>
              <span className="cell-action-clip">
                {copiedCause.mode === 'cut' ? 'Cut' : 'Copied'} cause from {copiedCause.sourceRef}: “{copiedCause.preview}” ({plural(copiedCause.consequences.length, 'consequence')})
              </span>
              <Button
                kind="primary"
                onClick={() => pasteFullCause(pasteDeviationId, null)}
              >
                Paste cause here
              </Button>
            </>
          )}
          {!selectedCell && copiedSlice && (
            <span className="cell-action-clip">
              Copied {copiedSlice.sourceRef} from {copiedSlice.startColumnName} on. Click a row to paste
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
            </>
          )}
          {hasClipboard && (
            <Button kind="subtle" onClick={clearAllClipboards}>
              Clear clipboard
            </Button>
          )}
          <span className="sheet-pick" role="group" aria-label="Find and select rows">
            {progressBy && (
              <Button
                className="sheet-filter"
                aria-pressed={onlyWaiting}
                title={onlyWaiting ? 'Show every row again' : `Show only the rows with nothing chosen yet in ${progressBy.column.name}`}
                onClick={() => {
                  setOnlyWaiting(!onlyWaiting);
                  clearSelection();
                }}
              >
                {notDoneLabel(progressBy)} ({waitingCount})
              </Button>
            )}
            {causeIds.length > 0 && (
              <Button
                title={`${allSelected ? 'Untick' : 'Tick'} every cause on this sheet. Or tick one row and Shift+click another to take the rows between.`}
                onClick={() => toggleAll(causeIds)}
              >
                {allSelected ? 'Clear selection' : `Select all (${causeIds.length})`}
              </Button>
            )}
          </span>
      </div>
      {selectedIds.length > 0 && (
        <div className="bulk-bar" role="toolbar" aria-label="Bulk actions for selected causes">
          <strong>{selectedIds.length} selected</strong>
          {setColumn && (
            <span className="bulk-set">
              Set
              {settable.length > 1 ? (
                <select aria-label="Column to set for selected causes" value={setColumn.id} onChange={(e) => setSetColumnId(e.target.value)}>
                  {settable.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : (
                <b>{setColumn.name}</b>
              )}
              to
              <select
                className="bulk-answer"
                aria-label={`Set ${setColumn.name} for selected causes`}
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  const causeSide = isCauseSide(all, setColumn.id);
                  const rows = rowsToSet(groups.filter((g) => selected.has(g.cause.id)), setColumn, causeSide, waitingFilter);
                  runBulk(
                    `set ${setColumn.name} on ${plural(rows.length, 'row')}`,
                    planBulkReview(entries, rows.map((r) => r.id), setColumn.id, e.target.value, { causeSide }),
                    Boolean(waitingFilter), // the rows just set leave the sheet
                  );
                }}
              >
                <option value="">Choose…</option>
                {setColumn.choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </span>
          )}
          <Button kind="subtle" onClick={clearSelection}>
            Clear
          </Button>
          <Button kind="subtle" onClick={() => runBulk('copy selected causes', planBulkCopy(allCauseIds, selectedIds, entries), true)}>
            Copy
          </Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes up', planBulkMove(allCauseIds, selectedIds, -1))}>
            Move up
          </Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes down', planBulkMove(allCauseIds, selectedIds, 1))}>
            Move down
          </Button>
          <Button kind="subtle" className="bulk-danger" onClick={() => edits.bulkDelete(selectedIds, allCauseIds, clearSelection)}>
            Delete
          </Button>
          {selectedIds.length === 1 && groups.length > 1 && (
            <span className="bulk-hint">Shift+click another box to select the rows between</span>
          )}
        </div>
      )}
      <div ref={scrollRef} className={windowed ? 'sheet-scroll is-windowed' : 'sheet-scroll'} onPaste={handlePaste}>
        <table ref={tableRef} className={`sheet${pinned}`} onFocus={onSheetFocus} style={{ minWidth: tableWidth + 28 }}>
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
          {pieces.map((piece) => {
            if ('at' in piece) return drawBlock(blocks[piece.at]!);
            const gap = (
              <tbody className="sheet-gap" aria-hidden="true">
                <tr style={{ height: piece.gap }}>
                  <td colSpan={columns.length + 2} />
                </tr>
              </tbody>
            );
            // An even number of left-out parts is stood in for by two, so that the striped rows keep their stripes.
            return <Fragment key={`gap:${blocks[piece.after]?.key ?? 'end'}`}>{gap}{piece.skipped % 2 === 0 && <tbody />}</Fragment>;
          })}
        </table>
        {waitingFilter && realCauses > 0 && !causeIds.length && (
          <div className="empty-deviation-bar resolved" role="status">
            <span>Nothing left here: every row has an answer in {waitingFilter.column.name}.</span>
            <Button kind="subtle" onClick={() => setOnlyWaiting(false)}>
              Show all rows
            </Button>
          </div>
        )}
        {!multi && realCauses === 0 && (
          <div className={devStatus ? 'empty-deviation-bar resolved' : 'empty-deviation-bar'} role="region" aria-label="Deviation status">
            {devStatus ? (
              <span>
                Marked as <strong>{DEVIATION_STATUS_LABELS[devStatus]}</strong>.
              </span>
            ) : (
              <>
                <span>No causes recorded for this deviation.</span>
                {copiedCause && (
                  <Button kind="primary" onClick={() => pasteFullCause(deviation.id, null)}>
                    Paste cause here (“{copiedCause.preview}”)
                  </Button>
                )}
              </>
            )}
            <DeviationStatusButtons status={devStatus} onSet={(status) => setDeviationStatus(deviation.id, status)} />
          </div>
        )}
      </div>
      {rowMenu && openItems && <ContextMenu x={rowMenu.x} y={rowMenu.y} items={openItems} onClose={() => setRowMenu(null)} />}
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

