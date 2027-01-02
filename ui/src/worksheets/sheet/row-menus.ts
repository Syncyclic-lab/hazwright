// What can be done to a cell, a consequence and a cause: the lists behind the ⋯ buttons and the
// right click. "Duplicate" makes a copy in place; "Copy" keeps one to paste later.
import type { MenuItem } from '../../shared/Menu';
import type { Edits, LiveCtx, SelectedSheetCell } from './types';

/** The row a menu is for. `causeAt` and `subAt` are its places in the deviation and in the cause. */
export type RowPlace = {
  nodeId: string;
  deviationId: string;
  causeId: string;
  causeRef: string;
  causeAt: number;
  causeCount: number;
  scenarioId: string;
  ref: string;
  subAt: number;
  subCount: number;
  lastScenarioId: string;
};

export const placeItems = (id: string, at: number, count: number, what: string, edits: Edits) =>
  [
    { name: `Move ${what} up`, run: () => edits.move(id, -1), disabled: at <= 0 },
    { name: `Move ${what} down`, run: () => edits.move(id, 1), disabled: at >= count - 1 },
    { name: `Delete ${what}`, run: () => edits.remove(id) },
  ] as const;

export const pasteRestName = (startColumnName: string) => `Paste cells from ${startColumnName} on`;

const quoted = (words: string) => `(“${words.slice(0, 28)}${words.length > 28 ? '…' : ''}”)`;

const addConsequence = (ctx: LiveCtx, causeId: string, after: string): MenuItem[] => [
  { name: 'Add consequence', keys: 'Ctrl+Shift+Enter', run: () => ctx.edits.addConsequence(causeId, after) },
];

const pasteConsequence = ({ copiedConsequence: copied, edits }: LiveCtx, causeId: string, after: string): MenuItem[] =>
  copied && edits.copyScenarioTo
    ? [{ name: `Paste consequence ${quoted(copied.label)}`, run: () => edits.copyScenarioTo!(copied.id, causeId, after) }]
    : [];

export function causeItems(row: RowPlace, ctx: LiveCtx): MenuItem[] {
  const { causeId, causeRef, deviationId } = row;
  const { edits, copiedCause, copyFullCause, pasteFullCause } = ctx;
  const [up, down, remove] = placeItems(causeId, row.causeAt, row.causeCount, 'cause', edits);
  return [
    ...addConsequence(ctx, causeId, row.lastScenarioId),
    ...pasteConsequence(ctx, causeId, row.lastScenarioId),
    {
      name: 'Add cause below', keys: 'Ctrl+Enter',
      run: () => edits.addCause(deviationId, causeId, '', (scenario, cause) => `${cause ?? scenario}:text`),
    },
    { name: 'Duplicate cause', keys: 'Ctrl+D', run: () => edits.copyCause(causeId) },
    { name: 'Copy cause', run: () => copyFullCause(causeId, causeRef, 'copy') },
    { name: 'Cut cause', run: () => copyFullCause(causeId, causeRef, 'cut') },
    ...(copiedCause
      ? [{ name: `Paste cause below ${quoted(copiedCause.preview)}`, run: () => pasteFullCause(deviationId, causeId) }]
      : []),
    { ...up, keys: 'Alt+Up' },
    { ...down, keys: 'Alt+Down' },
    { ...remove, keys: 'Ctrl+Shift+Delete' },
  ];
}

export function consequenceItems(row: RowPlace, ctx: LiveCtx): MenuItem[] {
  const { causeId, scenarioId } = row;
  const { edits } = ctx;
  const words = ctx.entries.get(scenarioId)?.detail.trim() ?? '';
  const label = words || row.ref;
  const [up, down, remove] = placeItems(scenarioId, row.subAt, row.subCount, 'consequence', edits);
  return [
    ...addConsequence(ctx, causeId, scenarioId),
    { name: 'Duplicate consequence', run: () => edits.copyScenario(scenarioId) },
    { name: 'Copy consequence', run: () => ctx.setCopiedConsequence({ id: scenarioId, label, causeId }) },
    ...pasteConsequence(ctx, causeId, scenarioId),
    ...(edits.moveConsequence
      ? [{ name: 'Move consequence to cause…', run: () => ctx.openMoveDialog(scenarioId, causeId, label) }]
      : []),
    { ...up, keys: 'Alt+Shift+Up' },
    { ...down, keys: 'Alt+Shift+Down' },
    remove,
    ...(ctx.onOpenBowtie && words ? [{ name: 'Open bowtie', run: () => ctx.onOpenBowtie?.(scenarioId) }] : []),
  ];
}

function cellItems(cell: SelectedSheetCell, columnName: string, ctx: LiveCtx): MenuItem[] {
  const { copiedCell, copiedSlice, onParkCell } = ctx;
  const clear = ctx.planClear(cell);
  const linkId = cell.cell.split(':')[0]!;
  const line = clear?.removes === 'recommendation'
    ? document.querySelector<HTMLElement>(`[data-track-line="${CSS.escape(linkId)}"]`)
    : null;
  return [
    { name: 'Copy cell', keys: 'Ctrl+C', run: () => ctx.copyCell(cell, 'copy') },
    { name: 'Cut cell', keys: 'Ctrl+X', run: () => ctx.copyCell(cell, 'cut') },
    ...(copiedCell ? [{ name: `Paste cell (${copiedCell.columnName})`, keys: 'Ctrl+V', run: () => ctx.pasteCell(cell) }] : []),
    ...(clear
      ? [{ name: clear.removes ? `Remove ${clear.removes}` : 'Clear cell', keys: 'Delete', run: () => ctx.clearCell(cell) }]
      : []),
    ...(line ? [{ name: 'Set owner, due date and status', run: () => line.click() }] : []),
    {
      name: 'Copy this cell and the rest of the row', keys: 'Ctrl+Shift+C',
      run: () => ctx.copyProceeding(cell.causeId, cell.scenarioId, cell.columnId, cell.ref),
    },
    ...(copiedSlice
      ? [{ name: pasteRestName(copiedSlice.startColumnName), keys: 'Ctrl+Shift+V', run: () => ctx.pasteProceeding(cell.causeId, cell.scenarioId) }]
      : []),
    ...(onParkCell
      ? [{
          name: 'Park cell',
          run: () => onParkCell({
            nodeId: cell.nodeId, deviationId: cell.deviationId, scenarioId: cell.scenarioId,
            cellKey: cell.cell, label: `${cell.ref} · ${columnName}`,
          }),
        }]
      : []),
  ];
}

/** The right click: everything for the cell, its consequence and its cause, each once. */
export function rightClickItems(row: RowPlace, cell: SelectedSheetCell, columnName: string, ctx: LiveCtx): MenuItem[] {
  const near = [...cellItems(cell, columnName, ctx), ...consequenceItems(row, ctx)];
  return [...near, ...causeItems(row, ctx).filter((item) => !near.some((n) => n.name === item.name))];
}
