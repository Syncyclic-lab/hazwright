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
  type MouseEvent,
  type MutableRefObject,
} from 'react';
import type { Action } from './api';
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
  lopa: (scenarioId: string) => void;
  move: (id: string, by: number) => void;
  remove: (id: string) => void;
  bulkDelete: (causeIds: string[], orderedCauseIds: string[], onDone: () => void) => void;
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
  onOpenBowtieFromScenario?: (scenarioId: string) => void;
  onSetDeviationStatus?: (deviationId: string, status: DeviationStatus) => void;
  onOpenMergeDuplicates?: () => void;
};

const NARROWEST: Record<Width, number> = { narrow: 104, normal: 136, wide: 184 };
const RATING_WIDTHS: Record<Width, number> = { narrow: 108, normal: 124, wide: 152 };
const HEAD_WIDTH = 52;
const STRIP_WIDTH = 344;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const hold = (event: MouseEvent) => event.preventDefault();
const leave = () => (document.activeElement as HTMLElement | null)?.blur();

type LinkedRowItem = { link: Entry; item: Entry; uses: number };
type SubRowLinked = { safeguards: LinkedRowItem[]; recommendations: LinkedRowItem[] };

type LiveCtx = {
  entries: Entries;
  index: Index;
  edits: Edits;
  deviationId: string;
  consequenceCatalog: ConsequenceCatalog;
  onOpenBowtie?: (scenarioId: string) => void;
};

const placeItems = (id: string, at: number, count: number, what: string, edits: Edits) =>
  [
    { name: `Move ${what} up`, run: () => edits.move(id, -1), disabled: at <= 0 },
    { name: `Move ${what} down`, run: () => edits.move(id, 1), disabled: at >= count - 1 },
    { name: `Delete ${what}`, run: () => edits.remove(id) },
  ] as const;

function causeMenu(
  causeId: string,
  lastScenarioId: string,
  at: number,
  count: number,
  ctxRef: MutableRefObject<LiveCtx>,
): MenuItem[] {
  const { edits, deviationId } = ctxRef.current;
  const [up, down, remove] = placeItems(causeId, at, count, 'cause', edits);
  return [
    { name: '+ Consequence', keys: 'Ctrl+Shift+Enter', run: () => edits.addConsequence(causeId, lastScenarioId) },
    { name: 'Add cause below', run: () => edits.addCause(deviationId, causeId, '', (_s, c) => `${c ?? _s}:text`) },
    { name: 'Copy cause', keys: 'Ctrl+D', run: () => edits.copyCause(causeId) },
    { ...up, keys: 'Alt+Up' },
    { ...down, keys: 'Alt+Down' },
    { ...remove, keys: 'Ctrl+Shift+Del' },
  ];
}

function subRowContextMenu(
  causeId: string,
  causeAt: number,
  causeCount: number,
  scenarioId: string,
  subAt: number,
  subCount: number,
  ctxRef: MutableRefObject<LiveCtx>,
  hasBowtie: boolean,
): MenuItem[] {
  const { edits, deviationId } = ctxRef.current;
  const [cUp, cDown, cDel] = placeItems(causeId, causeAt, causeCount, 'cause', edits);
  const [sUp, sDown, sDel] = placeItems(scenarioId, subAt, subCount, 'consequence', edits);
  return [
    { name: '+ Consequence', keys: 'Ctrl+Shift+Enter', run: () => edits.addConsequence(causeId, scenarioId) },
    { name: 'Copy consequence', run: () => edits.copyScenario(scenarioId) },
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
  causeIndex: number;
  totalCauses: number;
  isSelected: boolean;
  pillsByScenario: Map<string, Pill>;
  linkedByScenario: Map<string, SubRowLinked>;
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
  onToggleRow: (causeId: string, shiftKey: boolean) => void;
  onContextMenu: (event: MouseEvent, causeId: string, scenarioId: string) => void;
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
  if (
    a.group.cause !== b.group.cause ||
    a.group.causeRef !== b.group.causeRef ||
    a.group.span !== b.group.span ||
    a.causeIndex !== b.causeIndex ||
    a.totalCauses !== b.totalCauses ||
    a.isSelected !== b.isSelected ||
    a.restored !== b.restored ||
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
    causeIndex,
    totalCauses,
    isSelected,
    pillsByScenario,
    linkedByScenario,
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
    onToggleRow,
    onContextMenu,
  } = p;

  const { cause, causeRef, span, rows } = group;
  const lastScenarioId = rows[rows.length - 1]!.scenario.id;
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);
  const onDraft = useCallback((c: string, t: string | null) => ctxRef.current.edits.draft(c, t), [ctxRef]);

  const [cUp, cDown, cDel] = placeItems(cause.id, causeIndex, totalCauses, 'cause', ctxRef.current.edits);

  const renderMergedBox = (column: Column) => {
    const firstScenario = rows[0]!.scenario;
    const onFocusCause = (t: string) => ctxRef.current.edits.typing(firstScenario.id, t);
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
            onCommit={(t) => ctxRef.current.edits.setText(cause.id, 'text', t)}
            onDraft={onDraft}
            onFocusText={onFocusCause}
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
                  ctxRef.current.edits.addCause(ctxRef.current.deviationId, cause.id, '', (_s, c) => `${c ?? _s}:text`);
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
          onCommit={(t) => ctxRef.current.edits.setValue(cause.id, key, t)}
          onDraft={onDraft}
          onFocusText={onFocusCause}
        />
      );
    }
    return (
      <select
        className="choice-box"
        data-cell={cellName}
        aria-label={column.name}
        value={ownText(column, cause) ? val : ''}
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
    <tbody className="cause-group" data-cause={cause.id}>
      {rows.map((sub, k) => {
        const s = sub.scenario;
        const linked = linkedByScenario.get(s.id) ?? { safeguards: [], recommendations: [] };
        const prevLinked = k > 0 ? linkedByScenario.get(rows[k - 1]!.scenario.id) : undefined;
        const prevSafeguards = prevLinked?.safeguards ?? [];
        const pill = pillsByScenario.get(s.id) ?? NO_LOPA;
        const onFocusScenario = (t: string) => ctxRef.current.edits.typing(s.id, t);

        const renderSubCell = (
          cellName: string,
          label: string,
          value: string,
          onCommit: (t: string, everywhere: boolean) => void,
          shared?: { count: number; causes: () => string[] },
        ) => (
          <Cell
            key={cellName}
            cell={cellName}
            label={label}
            value={value}
            restored={saved(cellName)}
            tagCatalog={tagCatalog}
            preferredNodeId={nodeId}
            shared={shared}
            onCommit={onCommit}
            onDraft={onDraft}
            onFocusText={onFocusScenario}
          />
        );

        const renderItems = (kind: ItemKind, items: LinkedRowItem[]) => {
          const addCell = `add:${kind}:${s.id}`;
          const showSameAbove = kind === 'safeguard' && k > 0 && items.length === 0 && prevSafeguards.length > 0;
          return (
            <>
              {showSameAbove && (
                <button
                  type="button"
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
                    `${kind} wording`,
                    item.text,
                    (text, everywhere) => ctxRef.current.edits.editItem(link, item, text, everywhere),
                    uses > 1 ? { count: uses, causes: () => causesUsing(ctxRef.current.entries, item.id) } : undefined,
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
                suggestions={(typed) => {
                  const { index } = ctxRef.current;
                  return suggest(index.items[kind], typed, index.usage, new Set(items.map((l) => l.item.id)));
                }}
                onCommit={(text) => ctxRef.current.edits.addItem(s.id, kind, text)}
                onDraft={onDraft}
                onFocusText={onFocusScenario}
              />
            </>
          );
        };

        const renderSubBox = (column: Column) => {
          if (column.id === 'consequence') {
            const cellName = `${s.id}:detail`;
            return (
              <div className="consequence-wrap">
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
                  onCommit={(t) => ctxRef.current.edits.setText(s.id, 'detail', t)}
                  onDraft={onDraft}
                  onFocusText={onFocusScenario}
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
                onRate={(values) => ctxRef.current.edits.setValues(s.id, values)}
                lopa={{ target: lopaTarget, open: () => ctxRef.current.edits.lopa(s.id) }}
              />
            ) : null;
          }
          const cellName = `${s.id}:col:${column.id}`;
          const key = valueKey(column.id);
          const val = s.values[key] ?? '';
          if (column.type !== 'list') {
            return renderSubCell(cellName, column.name, val, (t) => ctxRef.current.edits.setValue(s.id, key, t));
          }
          return (
            <select
              className="choice-box"
              data-cell={cellName}
              aria-label={column.name}
              value={ownText(column, s) ? val : ''}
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
        const rowClass = [isSelected ? 'is-selected' : '', k > 0 ? 'is-subrow' : '', span > 1 ? 'has-subrows' : '']
          .filter(Boolean)
          .join(' ') || undefined;

        return (
          <tr
            key={s.id}
            data-scenario={s.id}
            data-cause={cause.id}
            data-ref={sub.ref}
            className={rowClass}
            onContextMenu={(e) => onContextMenu(e, cause.id, s.id)}
          >
            {k === 0 && (
              <>
                <td className="row-select" rowSpan={span > 1 ? span : undefined}>
                  <input
                    type="checkbox"
                    aria-label={`Select cause ${causeRef}`}
                    checked={isSelected}
                    onChange={(e) => onToggleRow(cause.id, (e.nativeEvent as globalThis.MouseEvent).shiftKey)}
                  />
                </td>
                <RowHead
                  number={causeRef}
                  rowSpan={span}
                  menu={causeMenu(cause.id, lastScenarioId, causeIndex, totalCauses, ctxRef)}
                />
              </>
            )}
            {columns.map((col, colIdx) => {
              if (mergedColIds.has(col.id)) {
                if (k > 0) return null;
                return (
                  <td
                    key={col.id}
                    rowSpan={span > 1 ? span : undefined}
                    data-label={col.name}
                    className={col.id === 'cause' ? 'cause-cell' : 'cause-side-cell'}
                  >
                    {renderMergedBox(col)}
                  </td>
                );
              }
              const isStripCol = colIdx === stripColIndex;
              const isUnderStrip = colIdx === stripColIndex || colIdx === stripColIndex + 1;
              const tdClass = [
                col.type === 'risk' ? 'rate' : '',
                isStripCol ? 'sub-strip-cell' : '',
                isUnderStrip ? 'under-strip' : '',
              ]
                .filter(Boolean)
                .join(' ') || undefined;
              return (
                <td key={col.id} data-label={col.name} className={tdClass}>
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
                          run: () => ctxRef.current.edits.copyScenario(s.id),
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

  const consequenceCatalog = useMemo(() => buildConsequenceCatalog(entries), [entries]);

  const ctxRef = useRef<LiveCtx>({
    entries,
    index,
    edits,
    deviationId: deviation.id,
    consequenceCatalog,
    onOpenBowtie: props.onOpenBowtieFromScenario,
  });
  ctxRef.current = {
    entries,
    index,
    edits,
    deviationId: deviation.id,
    consequenceCatalog,
    onOpenBowtie: props.onOpenBowtieFromScenario,
  };
  const liveUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.index.usage.get(id) }), []);
  const consequenceUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.consequenceCatalog.usage.get(id) }), []);

  const all = useMemo(() => layout(setup, matrix.stages), [setup, matrix.stages]);
  const columns = useMemo(() => all.filter((c) => !c.hidden), [all]);
  const mergedColIds = useMemo(() => new Set(columns.filter((c) => isMergedColumn(all, c.id)).map((c) => c.id)), [all, columns]);
  const stripColIndex = useMemo(() => {
    const idx = columns.findIndex((c) => !mergedColIds.has(c.id));
    return idx >= 0 ? idx : 0;
  }, [columns, mergedColIds]);
  const reviewCol = useMemo(() => all.find((c) => c.id === 'review' && c.type === 'list'), [all]);

  const groups = useMemo(
    () => buildSheetRows(index, entries, nodeAt + 1, devAt + 1, deviation.id),
    [index, entries, nodeAt, devAt, deviation.id],
  );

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
  const [rightClick, setRightClick] = useState<{ x: number; y: number; causeId: string; scenarioId: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchorRow, setAnchorRow] = useState<string | null>(null);
  const [pastePlan, setPastePlan] = useState<CausePastePlan | null>(null);

  const causeIds = useMemo(() => groups.map((g) => g.cause.id), [groups]);
  const causeIndexById = useMemo(() => new Map(groups.map((g, i) => [g.cause.id, i])), [groups]);
  const selectedIds = useMemo(() => (selected.size ? causeIds.filter((id) => selected.has(id)) : []), [causeIds, selected]);
  const allSelected = groups.length > 0 && selectedIds.length === groups.length;

  useEffect(() => {
    setSelected(new Set());
    setAnchorRow(null);
    setPastePlan(null);
  }, [deviation.id]);

  const anchorRef = useRef<string | null>(null);
  anchorRef.current = anchorRow;
  const causeIdsRef = useRef(causeIds);
  causeIdsRef.current = causeIds;

  const toggleRow = useCallback((id: string, shiftKey: boolean) => {
    if (shiftKey && anchorRef.current) {
      const anchor = anchorRef.current;
      setSelected((prev) => selectRange(prev, causeIdsRef.current, anchor, id, false));
    } else {
      setSelected((prev) => toggleSelect(prev, id));
      setAnchorRow(id);
    }
  }, []);

  const openRowMenu = useCallback((event: MouseEvent, causeId: string, scenarioId: string) => {
    if ((event.target as HTMLElement).closest('textarea, input, select')) return;
    event.preventDefault();
    setRightClick({ x: event.clientX, y: event.clientY, causeId, scenarioId });
  }, []);

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!isMultiCellPaste(text)) return;
    event.preventDefault();
    const targetEl = event.target as HTMLElement | null;
    const cellAttr = targetEl?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? '';
    const anchorCauseId = targetEl?.closest<HTMLElement>('[data-cause]')?.dataset.cause ?? null;
    const anchorScenarioId = targetEl?.closest<HTMLElement>('[data-scenario]')?.dataset.scenario ?? null;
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
      deviationId: deviation.id,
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
      onFocusText={(t) => ctxRef.current.edits.typing(null, t)}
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
        {column.choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    );
  };

  const addBox = `add:cause:${deviation.id}`;
  const addCause = () => {
    const typed = document.querySelector<HTMLTextAreaElement>(`[data-cell="${CSS.escape(addBox)}"]`);
    if (typed?.dataset.dirty && typed.value.trim()) {
      if (document.activeElement === typed) typed.blur();
      else edits.addCause(deviation.id, null, typed.value.trim(), (s, c) => boxAfterCause(all, s, c));
    } else if (typed) {
      typed.focus();
      typed.scrollIntoView({ block: 'nearest' });
    }
  };

  const setDeviationStatus = (status: DeviationStatus) => {
    if (props.onSetDeviationStatus) props.onSetDeviationStatus(deviation.id, status);
    else edits.setValue(deviation.id, DEVIATION_STATUS_KEY, status);
  };

  const devStatus = deviationStatusOf(deviation);
  const nodeFields = setup.nodeFields.filter((f) => !f.hidden);
  const preview = [node.detail && `Design intent: ${node.detail}`, ...nodeFields.map((f) => ownText(f, node) && `${f.name}: ${ownText(f, node)}`)]
    .filter(Boolean)
    .join(' · ');
  const folds = [`${node.id}:detail`, ...nodeFields.map((f) => `${node.id}:col:${f.id}`)];
  const hasBowtie = Boolean(props.onOpenBowtieFromScenario);

  const rightClickGroupIdx = rightClick ? causeIndexById.get(rightClick.causeId) : undefined;
  const rightClickGroup = rightClickGroupIdx !== undefined ? groups[rightClickGroupIdx] : undefined;
  const rightClickSubIdx = rightClick && rightClickGroup
    ? rightClickGroup.rows.findIndex((r) => r.scenario.id === rightClick.scenarioId)
    : -1;

  const deviationMenuItems: MenuItem[] = [
    ...(props.onOpenMergeDuplicates ? [{ name: 'Merge rows with the same cause', run: props.onOpenMergeDuplicates }] : []),
    { name: 'No causes', disabled: devStatus === 'reviewed-none', run: () => setDeviationStatus('reviewed-none') },
    { name: 'Not applicable', disabled: devStatus === 'not-applicable', run: () => setDeviationStatus('not-applicable') },
    ...(devStatus !== '' ? [{ name: 'Reopen deviation', run: () => setDeviationStatus('') }] : []),
    ...placeItems(deviation.id, devAt, deviations.length, 'deviation', edits),
  ];

  const runBulk = (label: string, actions: Action[], clear = false) => {
    if (actions.length) edits.batch(label, actions);
    if (clear) clearSelection();
  };

  return (
    <main className="workbench">
      <NodeBanner
        number={nodeAt + 1}
        count={index.nodes.length}
        name={headerCell(`${node.id}:text`, 'Node name', node.text, (t) => ctxRef.current.edits.setText(node.id, 'text', t))}
        intent={headerCell(`${node.id}:detail`, 'Design intent', node.detail, (t) => ctxRef.current.edits.setText(node.id, 'detail', t))}
        fields={nodeFields.map((f) => ({ id: f.id, name: f.name, box: headerOwn(f, node, `${node.id}:col:${f.id}`) }))}
        deviation={headerCell(`${deviation.id}:text`, 'Deviation', deviation.text, (t) => ctxRef.current.edits.setText(deviation.id, 'text', t))}
        tally={tallyText}
        nodeMenu={<Menu label="Node" items={[...placeItems(node.id, nodeAt, index.nodes.length, 'node', edits)]} />}
        deviationMenu={<Menu label="This deviation" items={deviationMenuItems} />}
        preview={preview}
        mustOpen={folds.includes(restored?.cell ?? '')}
      />
      {selectedIds.length > 0 && (
        <div className="bulk-bar" role="toolbar" aria-label="Bulk actions for selected causes">
          <strong>{selectedIds.length} selected</strong>
          <Button kind="subtle" onClick={clearSelection}>Clear</Button>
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
              {reviewCol.choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          <Button kind="subtle" onClick={() => runBulk('copy selected causes', planBulkCopy(causeIds, selectedIds, entries), true)}>Copy</Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes up', planBulkMove(causeIds, selectedIds, -1))}>Move up</Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes down', planBulkMove(causeIds, selectedIds, 1))}>Move down</Button>
          <Button kind="subtle" className="bulk-danger" onClick={() => edits.bulkDelete(selectedIds, causeIds, clearSelection)}>Delete</Button>
        </div>
      )}
      <div className="sheet-scroll" onPaste={handlePaste}>
        <table className="sheet" style={{ minWidth: tableWidth + 28 }}>
          <colgroup>
            <col style={{ width: 28 }} />
            <col style={{ width: HEAD_WIDTH }} />
            {columns.map((c, i) => <col key={c.id} style={{ width: colWidths[i] }} />)}
          </colgroup>
          <thead>
            <tr>
              <th className="row-select">
                <input
                  type="checkbox"
                  aria-label="Select all causes"
                  checked={allSelected}
                  disabled={!groups.length}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(causeIds))}
                />
              </th>
              <th>No.</th>
              {columns.map((c) => <th key={c.id}>{c.name}</th>)}
            </tr>
          </thead>
          {groups.map((group, causeIndex) => {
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
                causeIndex={causeIndex}
                totalCauses={groups.length}
                isSelected={selected.has(group.cause.id)}
                pillsByScenario={pills}
                linkedByScenario={linkedByScenario}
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
                onToggleRow={toggleRow}
                onContextMenu={openRowMenu}
              />
            );
          })}
          <tbody className="add-cause-body">
            <tr>
              <td className="row-select" />
              <td className="row-head">
                <div className="row-strip">
                  <button type="button" className="plain" onMouseDown={hold} onClick={addCause}>+ Add cause</button>
                </div>
              </td>
              {columns.map((col, i) => (
                <td key={col.id} data-label={col.name} className={i < 2 ? 'under-strip' : undefined}>
                  {col.id === 'cause' && (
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
                        t.trim() && ctxRef.current.edits.addCause(deviation.id, null, t, (s, c) => boxAfterCause(all, s, c))
                      }
                      onDraft={(c, t) => ctxRef.current.edits.draft(c, t)}
                      onFocusText={(t) => ctxRef.current.edits.typing(null, t)}
                    />
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
        {realCauses === 0 && (
          <div className={devStatus ? 'empty-deviation-bar resolved' : 'empty-deviation-bar'} role="region" aria-label="Deviation status">
            {devStatus ? (
              <>
                <span>
                  Marked as <strong>{DEVIATION_STATUS_LABELS[devStatus]}</strong>.
                </span>
                {devStatus !== 'reviewed-none' && (
                  <Button kind="subtle" onClick={() => setDeviationStatus('reviewed-none')}>No causes</Button>
                )}
                {devStatus !== 'not-applicable' && (
                  <Button kind="subtle" onClick={() => setDeviationStatus('not-applicable')}>Not applicable</Button>
                )}
                <Button kind="subtle" onClick={() => setDeviationStatus('')}>Reopen</Button>
              </>
            ) : (
              <>
                <span>No causes recorded for this deviation.</span>
                <Button kind="subtle" onClick={() => setDeviationStatus('reviewed-none')}>No causes</Button>
                <Button kind="subtle" onClick={() => setDeviationStatus('not-applicable')}>Not applicable</Button>
              </>
            )}
          </div>
        )}
      </div>
      {rightClick && rightClickGroup && rightClickGroupIdx !== undefined && rightClickSubIdx >= 0 && (
        <ContextMenu
          x={rightClick.x}
          y={rightClick.y}
          items={subRowContextMenu(
            rightClick.causeId,
            rightClickGroupIdx,
            groups.length,
            rightClick.scenarioId,
            rightClickSubIdx,
            rightClickGroup.rows.length,
            ctxRef,
            hasBowtie,
          )}
          onClose={() => setRightClick(null)}
        />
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
              <ul className="paste-warn">{pastePlan.warnings.slice(0, 5).map((w, i) => <li key={i}>{w}</li>)}</ul>
            )}
            <table className="paste-sample">
              <thead>
                <tr><th>Cause</th><th>Consequence</th><th>Safeguards</th><th>Recommendations</th></tr>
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
    </main>
  );
}
