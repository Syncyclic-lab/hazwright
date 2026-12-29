// The Scribe sheet: the node's header on top, one row per cause under it.
// Which columns there are, and in what order, comes from the team's HAZOP setup.
import { useEffect, useMemo, useState, type ClipboardEvent, type MouseEvent } from 'react';
import type { Action } from './api';
import { planBulkCopy, planBulkDelete, planBulkMove, planBulkReview, selectRange, toggleSelect } from './bulk';
import { Cell } from './Cell';
import { shares, type Column, type Width } from './columns';
import { boxAfterCause, layout, ownText, stageOf, valueKey, type HazopSetup } from './hazop';
import { ContextMenu, Menu, type MenuItem } from './Menu';
import { NodeBanner } from './NodeBanner';
import { frequencyWords, setupOf, summarize, targetFor } from './lopa';
import { isMultiCellPaste, planCausePaste, type CausePastePlan } from './paste';
import { RiskCell } from './RiskCell';
import {
  causesUsing,
  linkedItems,
  suggest,
  type Draft,
  type Entries,
  type Entry,
  type Index,
  type ItemKind,
} from './model';
import type { Matrix } from './risk';
import { lopaPills, NO_LOPA } from './row';
import { RowHead } from './RowHead';
import type { TagCatalogEntry } from './tags';
import { Button, Dialog } from './ui';
import './hazop-rows.scss';

export type Edits = {
  setText: (id: string, field: 'text' | 'detail', value: string) => void;
  setValue: (id: string, key: string, value: string) => void;
  /** A risk rating, which is several values set together. */
  setValues: (id: string, values: Record<string, string>) => void;
  /** `then` names the box to move to once the new cause is saved. */
  addCause: (deviation: string, after: string | null, cause: string, then?: (scenario: string) => string) => void;
  addItem: (scenario: string, kind: ItemKind, text: string) => void;
  editItem: (link: Entry, item: Entry, text: string, everywhere: boolean) => void;
  copy: (id: string) => void;
  lopa: (cause: string) => void;
  move: (id: string, by: number) => void;
  remove: (id: string) => void;
  batch: (label: string, actions: Action[]) => void;
  pasteCauses: (plan: CausePastePlan) => void;
  draft: (cell: string, text: string | null) => void;
  typing: (scenario: string | null, text: string) => void;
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
  onOpenBowtieFromScenario?: (causeId: string) => void;
};

/** The narrowest each column may be, in pixels, before the sheet scrolls sideways. */
const NARROWEST: Record<Width, number> = { narrow: 104, normal: 136, wide: 184 };
/** The number and ⋯ menu. The LOPA pill and the row's actions lie along its bottom. */
const HEAD_WIDTH = 44;
/** What the pill and the action bar need, from the left edge of the sheet. */
const STRIP_WIDTH = 344;
/** Rating columns are a fixed width, so that a level's name always shows in its box. */
const RATING_WIDTHS: Record<Width, number> = { narrow: 148, normal: 168, wide: 200 };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function Sheet(props: Props) {
  const { entries, index, node, deviation, setup, matrix, restored, edits } = props;
  const deviations = index.childrenOf(node.id);
  const causes = index.childrenOf(deviation.id);
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);
  const all = layout(setup, matrix.stages);
  const columns = all.filter((c) => !c.hidden);
  // The pill and the action bar lie across the foot of the first two columns, which
  // keep that strip free of words.
  const underStrip = (i: number) => (i < 2 ? 'under-strip' : '');
  const pills = useMemo(() => lopaPills(summarize(entries, index)), [entries, index]);
  const [rightClick, setRightClick] = useState<{ x: number; y: number; cause: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchorRow, setAnchorRow] = useState<string | null>(null);
  const [pastePlan, setPastePlan] = useState<CausePastePlan | null>(null);
  const causeIds = useMemo(() => causes.map((c) => c.id), [causes]);
  const selectedIds = useMemo(() => causeIds.filter((id) => selected.has(id)), [causeIds, selected]);
  const reviewCol = all.find((c) => c.id === 'review' && c.type === 'list');
  const allSelected = causes.length > 0 && selectedIds.length === causes.length;

  useEffect(() => {
    setSelected(new Set());
    setAnchorRow(null);
    setPastePlan(null);
  }, [deviation.id]);

  const toggleRow = (id: string, shiftKey: boolean) => {
    if (shiftKey && anchorRow) {
      setSelected((prev) => selectRange(prev, causeIds, anchorRow, id, false));
    } else {
      setSelected((prev) => toggleSelect(prev, id));
      setAnchorRow(id);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!isMultiCellPaste(text)) return;
    event.preventDefault();
    const cellAttr = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? '';
    let startColumnId = 'cause';
    if (cellAttr.endsWith(':detail')) startColumnId = 'consequence';
    else if (cellAttr.startsWith('add:safeguard:')) startColumnId = 'safeguards';
    else if (cellAttr.startsWith('add:recommendation:')) startColumnId = 'recommendations';
    else if (cellAttr.includes(':col:')) startColumnId = cellAttr.slice(cellAttr.indexOf(':col:') + 5);
    const plan = planCausePaste(text, {
      deviationId: deviation.id,
      columns,
      startColumnId,
      matrix,
    });
    if (plan.rows.length > 0) setPastePlan(plan);
  };

  const clearSelection = () => {
    setSelected(new Set());
    setAnchorRow(null);
  };
  const words = columns.filter((c) => c.type !== 'risk');
  const wordShares = shares(words);
  const widthOf = (c: Column) => (c.type === 'risk' ? RATING_WIDTHS[c.width] : `${wordShares[words.indexOf(c)]}%`);
  const narrowest = (c: Column) => (c.type === 'risk' ? RATING_WIDTHS : NARROWEST)[c.width];
  // Wide enough for every column, and for the first two to hold the pill and actions.
  // Word columns share what the rating columns leave, so work back from that share.
  const fixed = HEAD_WIDTH + columns.reduce((sum, c) => sum + (c.type === 'risk' ? RATING_WIDTHS[c.width] : 0), 0);
  const [foot, share] = columns
    .slice(0, 2)
    .reduce(
      ([px, percent], c) =>
        c.type === 'risk' ? [px + RATING_WIDTHS[c.width], percent] : [px, percent! + wordShares[words.indexOf(c)]!],
      [HEAD_WIDTH, 0],
    );
  const forStrip = share && foot! < STRIP_WIDTH ? fixed + ((STRIP_WIDTH - foot!) * 100) / share : 0;
  const tableWidth = Math.ceil(Math.max(forStrip, HEAD_WIDTH + columns.reduce((sum, c) => sum + narrowest(c), 0)));
  const lopaSetup = setupOf(entries);
  const severities = matrix.severities.map((level) => level.id);
  const lopaTarget = (severity: string) => {
    const target = targetFor(lopaSetup, severities, severity);
    return target === null ? null : frequencyWords(target, lopaSetup.numbers);
  };
  const count = (kind: ItemKind) =>
    new Set(causes.flatMap((c) => linkedItems(entries, index, c.id, kind).map((l) => l.item.id))).size;

  const cell = (
    cellName: string,
    label: string,
    value: string,
    scenario: string | null,
    onCommit: (t: string, everywhere: boolean) => void,
    shared?: { count: number; causes: () => string[] },
  ) => (
    <Cell
      key={cellName}
      cell={cellName}
      label={label}
      value={value}
      restored={saved(cellName)}
      tagCatalog={props.tagCatalog}
      preferredNodeId={node.id}
      shared={shared}
      onCommit={onCommit}
      onDraft={edits.draft}
      onFocusText={(text) => edits.typing(scenario, text)}
    />
  );

  /** A box of the team's own, on a cause or a node. */
  const own = (column: Column, entry: Entry, cellName: string, scenario: string | null) => {
    const value = entry.values[valueKey(column.id)] ?? '';
    if (column.type !== 'list') {
      return cell(cellName, column.name, value, scenario, (text) =>
        edits.setValue(entry.id, valueKey(column.id), text),
      );
    }
    return (
      <select
        className="choice-box"
        data-cell={cellName}
        aria-label={column.name}
        value={ownText(column, entry) ? value : ''}
        onChange={(e) => edits.setValue(entry.id, valueKey(column.id), e.target.value)}
      >
        <option value="">—</option>
        {column.choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name}
          </option>
        ))}
      </select>
    );
  };

  const items = (scenario: Entry, kind: ItemKind) => {
    const linked = linkedItems(entries, index, scenario.id, kind);
    const taken = new Set(linked.map((l) => l.item.id));
    const addCell = `add:${kind}:${scenario.id}`;
    return (
      <>
        {linked.map(({ link, item }) => {
          const uses = index.usage.get(item.id) ?? 0;
          return (
            <div className="item" key={link.id}>
              {cell(
                `${link.id}:${item.id}`,
                `${kind} wording`,
                item.text,
                scenario.id,
                (text, everywhere) => edits.editItem(link, item, text, everywhere),
                uses > 1 ? { count: uses, causes: () => causesUsing(entries, item.id) } : undefined,
              )}
              {uses > 1 && (
                <span className="shared" title="Shared with other causes">
                  ×{uses}
                </span>
              )}
            </div>
          );
        })}
        <Cell
          key={addCell}
          isAdd
          cell={addCell}
          label={`Add ${kind}`}
          placeholder={`Add ${kind}`}
          value=""
          restored={saved(addCell)}
          usage={index.usage}
          tagCatalog={props.tagCatalog}
          preferredNodeId={node.id}
          suggestions={(typed) => suggest(index.items[kind], typed, index.usage, taken)}
          onCommit={(text) => edits.addItem(scenario.id, kind, text)}
          onDraft={edits.draft}
          onFocusText={(text) => edits.typing(scenario.id, text)}
        />
      </>
    );
  };

  const box = (column: Column, scenario: Entry) => {
    switch (column.id) {
      case 'cause':
        return cell(`${scenario.id}:text`, column.name, scenario.text, scenario.id, (t) =>
          edits.setText(scenario.id, 'text', t),
        );
      case 'consequence':
        return cell(`${scenario.id}:detail`, column.name, scenario.detail, scenario.id, (t) =>
          edits.setText(scenario.id, 'detail', t),
        );
      case 'safeguards':
        return items(scenario, 'safeguard');
      case 'recommendations':
        return items(scenario, 'recommendation');
      default:
        if (column.type === 'risk') {
          const stage = matrix.stages.find((st) => st.id === stageOf(column));
          if (!stage) return null;
          return (
            <RiskCell
              matrix={matrix}
              entry={scenario}
              stage={stage}
              onRate={(values) => edits.setValues(scenario.id, values)}
              lopa={{ target: lopaTarget, open: () => edits.lopa(scenario.id) }}
            />
          );
        }
        return own(column, scenario, `${scenario.id}:col:${column.id}`, scenario.id);
    }
  };

  /** Actions on one entry among its neighbours. */
  const placeItems = (entry: Entry, among: Entry[], what: string) => {
    const at = among.findIndex((e) => e.id === entry.id);
    return [
      { name: `Move ${what} up`, run: () => edits.move(entry.id, -1), disabled: at === 0 },
      { name: `Move ${what} down`, run: () => edits.move(entry.id, 1), disabled: at === among.length - 1 },
      { name: `Delete ${what}`, run: () => edits.remove(entry.id) },
    ];
  };

  const addBelow = (after: string) => edits.addCause(deviation.id, after, '', (id) => `${id}:text`);

  /** What can be done to one cause, for its ⋯ menu and for a right click. */
  const rowItems = (cause: Entry): MenuItem[] => {
    const [up, down, remove] = placeItems(cause, causes, 'cause');
    return [
      { name: 'Add cause below', run: () => addBelow(cause.id) },
      ...(props.onOpenBowtieFromScenario
        ? [{ name: 'Open BowTie view', run: () => props.onOpenBowtieFromScenario!(cause.id) }]
        : []),
      { name: 'Copy cause', keys: 'Ctrl+D', run: () => edits.copy(cause.id) },
      { ...up!, keys: 'Alt+Up' },
      { ...down!, keys: 'Alt+Down' },
      { ...remove!, keys: 'Ctrl+Shift+Del' },
    ];
  };

  const openRowMenu = (event: MouseEvent, cause: string) => {
    // Inside a box the right click keeps Windows' own menu: cut, copy, paste, spelling.
    if ((event.target as HTMLElement).closest('textarea, input, select')) return;
    event.preventDefault();
    setRightClick({ x: event.clientX, y: event.clientY, cause });
  };

  const addBox = `add:cause:${deviation.id}`;
  const addCause = () => {
    const typed = document.querySelector<HTMLTextAreaElement>(`[data-cell="${CSS.escape(addBox)}"]`);
    // Leaving a focused box with words in it adds them. An unfocused recovered draft commits directly.
    if (typed?.dataset.dirty) {
      if (document.activeElement === typed) typed.blur();
      else if (typed.value.trim()) edits.addCause(deviation.id, null, typed.value.trim());
      else edits.addCause(deviation.id, null, '');
    } else edits.addCause(deviation.id, null, '');
  };

  const nodeFields = setup.nodeFields.filter((field) => !field.hidden);
  // What the folded header says on its one line.
  const preview = [
    node.detail && `Design intent: ${node.detail}`,
    ...nodeFields.map((field) => ownText(field, node) && `${field.name}: ${ownText(field, node)}`),
  ]
    .filter(Boolean)
    .join(' · ');
  const folds = [`${node.id}:detail`, ...nodeFields.map((field) => `${node.id}:col:${field.id}`)];

  return (
    <main className="workbench">
      <NodeBanner
        number={index.nodes.findIndex((n) => n.id === node.id) + 1}
        count={index.nodes.length}
        name={cell(`${node.id}:text`, 'Node name', node.text, null, (t) => edits.setText(node.id, 'text', t))}
        intent={cell(`${node.id}:detail`, 'Design intent', node.detail, null, (t) =>
          edits.setText(node.id, 'detail', t),
        )}
        fields={nodeFields.map((field) => ({
          id: field.id,
          name: field.name,
          box: own(field, node, `${node.id}:col:${field.id}`, null),
        }))}
        deviation={cell(`${deviation.id}:text`, 'Deviation', deviation.text, null, (t) =>
          edits.setText(deviation.id, 'text', t),
        )}
        tally={`${plural(causes.length, 'cause')}, ${plural(count('safeguard'), 'safeguard')}, ${plural(count('recommendation'), 'recommendation')}`}
        nodeMenu={<Menu label="Node" items={placeItems(node, index.nodes, 'node')} />}
        deviationMenu={<Menu label="This deviation" items={placeItems(deviation, deviations, 'deviation')} />}
        preview={preview}
        mustOpen={folds.includes(restored?.cell ?? '')}
      />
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
              onChange={(e) => {
                if (!e.target.value) return;
                const actions = planBulkReview(entries, selectedIds, reviewCol.id, e.target.value, {
                  orderedIds: causeIds,
                });
                if (actions.length) edits.batch('bulk review status', actions);
              }}
            >
              <option value="">Set {reviewCol.name}…</option>
              {reviewCol.choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.name}
                </option>
              ))}
            </select>
          )}
          <Button
            kind="subtle"
            onClick={() => {
              const actions = planBulkCopy(causeIds, selectedIds);
              if (actions.length) edits.batch('copy selected causes', actions);
              clearSelection();
            }}
          >
            Copy
          </Button>
          <Button
            kind="subtle"
            onClick={() => {
              const actions = planBulkMove(causeIds, selectedIds, -1);
              if (actions.length) edits.batch('move selected causes up', actions);
            }}
          >
            Move up
          </Button>
          <Button
            kind="subtle"
            onClick={() => {
              const actions = planBulkMove(causeIds, selectedIds, 1);
              if (actions.length) edits.batch('move selected causes down', actions);
            }}
          >
            Move down
          </Button>
          <Button
            kind="subtle"
            className="bulk-danger"
            onClick={() => {
              const actions = planBulkDelete(causeIds, selectedIds);
              if (actions.length) edits.batch('delete selected causes', actions);
              clearSelection();
            }}
          >
            Delete
          </Button>
        </div>
      )}
      <div className="sheet-scroll" onPaste={handlePaste}>
        <table className="sheet" style={{ minWidth: tableWidth + 28 }}>
          <colgroup>
            <col style={{ width: 28 }} />
            <col style={{ width: HEAD_WIDTH }} />
            {columns.map((column) => (
              <col key={column.id} style={{ width: widthOf(column) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="row-select">
                <input
                  type="checkbox"
                  aria-label="Select all causes"
                  checked={allSelected}
                  disabled={!causes.length}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(causeIds))}
                />
              </th>
              <th>No.</th>
              {columns.map((column) => (
                <th key={column.id}>{column.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {causes.map((s, row) => {
              const [up, down, remove] = placeItems(s, causes, 'cause');
              const isSelected = selected.has(s.id);
              return (
                <tr
                  key={s.id}
                  data-scenario={s.id}
                  className={isSelected ? 'is-selected' : undefined}
                  onContextMenu={(e) => openRowMenu(e, s.id)}
                >
                  <td className="row-select">
                    <input
                      type="checkbox"
                      aria-label={`Select cause ${row + 1}`}
                      checked={isSelected}
                      onChange={(e) => toggleRow(s.id, (e.nativeEvent as globalThis.MouseEvent).shiftKey)}
                    />
                  </td>
                  <RowHead
                    number={row + 1}
                    pill={pills.get(s.id) ?? NO_LOPA}
                    onLopa={() => edits.lopa(s.id)}
                    menu={rowItems(s)}
                    onAddBelow={() => addBelow(s.id)}
                    quick={[
                      ...(props.onOpenBowtieFromScenario
                        ? [
                            {
                              label: 'BowTie',
                              name: 'Open BowTie diagram for this cause',
                              run: () => props.onOpenBowtieFromScenario!(s.id),
                            },
                          ]
                        : []),
                      { label: 'Copy', name: 'Copy cause', keys: 'Ctrl+D', run: () => edits.copy(s.id) },
                      { ...up!, label: '↑' },
                      { ...down!, label: '↓' },
                      { ...remove!, label: 'Delete' },
                    ]}
                  />
                  {columns.map((column, i) => (
                    <td
                      key={column.id}
                      data-label={column.name}
                      className={`${column.type === 'risk' ? 'rate' : ''} ${underStrip(i)}`}
                    >
                      {box(column, s)}
                    </td>
                  ))}
                </tr>
              );
            })}
            <tr>
              <td className="row-select" />
              <td className="row-head">
                <div className="row-strip">
                  {/* Holding the mouse down keeps the cursor in the box, so its words are not saved twice. */}
                  <button type="button" className="plain" onMouseDown={(e) => e.preventDefault()} onClick={addCause}>
                    + Add cause
                  </button>
                </div>
              </td>
              {columns.map((column, i) => (
                <td key={column.id} data-label={column.name} className={underStrip(i)}>
                  {column.id === 'cause' && (
                    <Cell
                      key={addBox}
                      isAdd
                      cell={addBox}
                      label="Add cause"
                      placeholder="Type a new cause"
                      value=""
                      restored={saved(addBox)}
                      tagCatalog={props.tagCatalog}
                      preferredNodeId={node.id}
                      onCommit={(t) =>
                        t.trim() && edits.addCause(deviation.id, null, t, (id) => boxAfterCause(all, id))
                      }
                      onDraft={edits.draft}
                      onFocusText={(t) => edits.typing(null, t)}
                    />
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {rightClick && causes.some((c) => c.id === rightClick.cause) && (
        <ContextMenu
          x={rightClick.x}
          y={rightClick.y}
          items={rowItems(causes.find((c) => c.id === rightClick.cause)!)}
          onClose={() => setRightClick(null)}
        />
      )}
      {pastePlan && (
        <Dialog
          title={`Paste ${pastePlan.rows.length} ${pastePlan.rows.length === 1 ? 'cause' : 'causes'}?`}
          primaryText={`Paste ${pastePlan.rows.length}`}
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
              Columns detected:{' '}
              {pastePlan.mappedColumns
                .filter((c) => c.kind !== 'skip')
                .map((c) => c.columnName)
                .join(', ') || 'Cause'}
              {pastePlan.hasHeader ? ' (header row skipped)' : ''}
            </p>
            {pastePlan.truncated && (
              <p className="paste-warn">
                Clipboard exceeded the paste safety limit; only the first {pastePlan.rows.length} rows will be pasted.
              </p>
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
                    <td>{r.cause || '—'}</td>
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
    </main>
  );
}
