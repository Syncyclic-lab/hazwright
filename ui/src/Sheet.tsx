// The Scribe sheet: the node's header on top, one row per cause under it.
// Which columns there are, and in what order, comes from the team's HAZOP setup.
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
import { planBulkCopy, planBulkDelete, planBulkMove, planBulkReview, selectRange, toggleSelect } from './bulk';
import { Cell } from './Cell';
import { shares, type Column, type Width } from './columns';
import { boxAfterCause, layout, ownText, stageOf, valueKey, type HazopSetup } from './hazop';
import { frequencyWords, setupOf, summarize, targetFor } from './lopa';
import { ContextMenu, Menu, type MenuItem } from './Menu';
import { causesUsing, suggest, type Draft, type Entries, type Entry, type Index, type ItemKind } from './model';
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
import { RowHead } from './RowHead';
import type { TagCatalogEntry } from './tags';
import { Button, Dialog } from './ui';
import './hazop-rows.scss';

type Stage = Matrix['stages'][number];

export type Edits = {
  setText: (id: string, field: 'text' | 'detail', value: string) => void;
  setValue: (id: string, key: string, value: string) => void;
  setValues: (id: string, values: Record<string, string>) => void;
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
  onSetDeviationStatus?: (deviationId: string, status: DeviationStatus) => void;
  onAddConsequence?: (causeId: string) => void;
};

const NARROWEST: Record<Width, number> = { narrow: 104, normal: 136, wide: 184 };
const RATING_WIDTHS: Record<Width, number> = { narrow: 108, normal: 124, wide: 152 };
const HEAD_WIDTH = 44;
const STRIP_WIDTH = 344;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const underStrip = (i: number) => (i < 2 ? 'under-strip' : '');

function isRealCause(entry: Entry, index: Index): boolean {
  if (entry.kind !== 'scenario') return false;
  if (entry.text.trim() || entry.detail.trim()) return true;
  if (index.childrenOf(entry.id).length > 0) return true;
  for (const [k, v] of Object.entries(entry.values)) {
    if (k !== 'cause.group' && v.trim()) return true;
  }
  return false;
}

type LinkedRowItem = { link: Entry; item: Entry; uses: number };
type LiveCtx = {
  entries: Entries;
  index: Index;
  edits: Edits;
  deviationId: string;
  onOpenBowtie?: (causeId: string) => void;
  onAddConsequence?: (causeId: string) => void;
};

const placeItems = (id: string, at: number, count: number, what: string, edits: Edits) =>
  [
    { name: `Move ${what} up`, run: () => edits.move(id, -1), disabled: at <= 0 },
    { name: `Move ${what} down`, run: () => edits.move(id, 1), disabled: at >= count - 1 },
    { name: `Delete ${what}`, run: () => edits.remove(id) },
  ] as const;

function causeMenu(
  id: string,
  at: number,
  count: number,
  ctxRef: MutableRefObject<LiveCtx>,
  hasBowtie: boolean,
  hasAddConsequence: boolean,
): MenuItem[] {
  const [up, down, remove] = placeItems(id, at, count, 'cause', ctxRef.current.edits);
  return [
    { name: 'Add cause below', run: () => ctxRef.current.edits.addCause(ctxRef.current.deviationId, id, '', (s) => `${s}:text`) },
    ...(hasAddConsequence ? [{ name: '+ Consequence', run: () => ctxRef.current.onAddConsequence?.(id) }] : []),
    ...(hasBowtie ? [{ name: 'Open BowTie view', run: () => ctxRef.current.onOpenBowtie?.(id) }] : []),
    { name: 'Copy cause', keys: 'Ctrl+D', run: () => ctxRef.current.edits.copy(id) },
    { ...up, keys: 'Alt+Up' },
    { ...down, keys: 'Alt+Down' },
    { ...remove, keys: 'Ctrl+Shift+Del' },
  ];
}

type RowProps = {
  scenario: Entry;
  row: number;
  totalRows: number;
  isFirst: boolean;
  isLast: boolean;
  isSelected: boolean;
  sameCauseAsAbove: boolean;
  pill: Pill;
  safeguards: LinkedRowItem[];
  recommendations: LinkedRowItem[];
  restored: Draft | null;
  columns: Column[];
  stageByCol: Map<string, Stage>;
  matrix: Matrix;
  lopaTarget: (severity: string) => string | null;
  nodeId: string;
  tagCatalog?: TagCatalogEntry[];
  hasBowtie: boolean;
  hasAddConsequence: boolean;
  liveUsage: Pick<Map<string, number>, 'get'>;
  ctxRef: MutableRefObject<LiveCtx>;
  onToggleRow: (id: string, shiftKey: boolean) => void;
  onContextMenu: (event: MouseEvent, causeId: string) => void;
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

const ScenarioRow = memo(
  function ScenarioRow(p: RowProps) {
    const {
      scenario: s,
      row,
      totalRows,
      isSelected,
      sameCauseAsAbove,
      pill,
      safeguards,
      recommendations,
      restored,
      columns,
      stageByCol,
      matrix,
      lopaTarget,
      nodeId,
      tagCatalog,
      hasBowtie,
      hasAddConsequence,
      liveUsage,
      ctxRef,
      onToggleRow,
      onContextMenu,
    } = p;
    const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);
    const onDraft = useCallback((c: string, t: string | null) => ctxRef.current.edits.draft(c, t), [ctxRef]);
    const onFocusScenario = useCallback((t: string) => ctxRef.current.edits.typing(s.id, t), [ctxRef, s.id]);

    const renderCell = (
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

    const renderItems = (kind: ItemKind, linked: LinkedRowItem[]) => {
      const addCell = `add:${kind}:${s.id}`;
      return (
        <>
          {linked.map(({ link, item, uses }) => (
            <div className="item" key={link.id}>
              {renderCell(
                `${link.id}:${item.id}`,
                `${kind} wording`,
                item.text,
                (text, everywhere) => ctxRef.current.edits.editItem(link, item, text, everywhere),
                uses > 1 ? { count: uses, causes: () => causesUsing(ctxRef.current.entries, item.id) } : undefined,
              )}
              {uses > 1 && <span className="shared" title="Shared with other causes">×{uses}</span>}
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
              return suggest(index.items[kind], typed, index.usage, new Set(linked.map((l) => l.item.id)));
            }}
            onCommit={(text) => ctxRef.current.edits.addItem(s.id, kind, text)}
            onDraft={onDraft}
            onFocusText={onFocusScenario}
          />
        </>
      );
    };

    const renderBox = (column: Column) => {
      if (column.id === 'cause') {
        if (sameCauseAsAbove) {
          return (
            <div className="same-cause-indicator" title={s.text ? `Same cause: ${s.text}` : 'Same cause as row above'}>
              ↳ Same cause
            </div>
          );
        }
        return renderCell(`${s.id}:text`, column.name, s.text, (t) => ctxRef.current.edits.setText(s.id, 'text', t));
      }
      if (column.id === 'consequence') return renderCell(`${s.id}:detail`, column.name, s.detail, (t) => ctxRef.current.edits.setText(s.id, 'detail', t));
      if (column.id === 'safeguards') return renderItems('safeguard', safeguards);
      if (column.id === 'recommendations') return renderItems('recommendation', recommendations);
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
      if (column.type !== 'list') return renderCell(cellName, column.name, val, (t) => ctxRef.current.edits.setValue(s.id, key, t));
      return (
        <select
          className="choice-box"
          data-cell={cellName}
          aria-label={column.name}
          value={ownText(column, s) ? val : ''}
          onChange={(e) => ctxRef.current.edits.setValue(s.id, key, e.target.value)}
        >
          <option value="">—</option>
          {column.choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      );
    };

    const [up, down, remove] = placeItems(s.id, row, totalRows, 'cause', ctxRef.current.edits);
    const rowClass = [isSelected ? 'is-selected' : '', sameCauseAsAbove ? 'same-cause-row' : ''].filter(Boolean).join(' ') || undefined;
    return (
      <tr data-scenario={s.id} className={rowClass} onContextMenu={(e) => onContextMenu(e, s.id)}>
        <td className="row-select">
          <input
            type="checkbox"
            aria-label={`Select cause ${row + 1}`}
            checked={isSelected}
            onChange={(e) => onToggleRow(s.id, (e.nativeEvent as globalThis.MouseEvent).shiftKey)}
          />
        </td>
        <RowHead
          number={row + 1}
          pill={pill}
          onLopa={() => ctxRef.current.edits.lopa(s.id)}
          onBowtie={hasBowtie ? () => ctxRef.current.onOpenBowtie?.(s.id) : undefined}
          menu={causeMenu(s.id, row, totalRows, ctxRef, hasBowtie, hasAddConsequence)}
          onAddBelow={() => ctxRef.current.edits.addCause(ctxRef.current.deviationId, s.id, '', (id) => `${id}:text`)}
          quick={[
            { label: 'Copy', name: 'Copy cause', keys: 'Ctrl+D', run: () => ctxRef.current.edits.copy(s.id) },
            { ...up, label: '↑' },
            { ...down, label: '↓' },
            { ...remove, label: 'Delete' },
          ]}
        />
        {columns.map((col, i) => (
          <td key={col.id} data-label={col.name} className={`${col.type === 'risk' ? 'rate' : ''} ${underStrip(i)}`}>
            {renderBox(col)}
          </td>
        ))}
      </tr>
    );
  },
  (a, b) =>
    a.scenario === b.scenario &&
    a.row === b.row &&
    a.isFirst === b.isFirst &&
    a.isLast === b.isLast &&
    a.isSelected === b.isSelected &&
    a.sameCauseAsAbove === b.sameCauseAsAbove &&
    a.pill.state === b.pill.state &&
    a.pill.text === b.pill.text &&
    a.pill.sheet === b.pill.sheet &&
    a.restored === b.restored &&
    a.columns === b.columns &&
    a.matrix === b.matrix &&
    a.lopaTarget === b.lopaTarget &&
    a.nodeId === b.nodeId &&
    a.tagCatalog === b.tagCatalog &&
    a.hasBowtie === b.hasBowtie &&
    a.hasAddConsequence === b.hasAddConsequence &&
    sameLinked(a.safeguards, b.safeguards) &&
    sameLinked(a.recommendations, b.recommendations),
);

export function Sheet(props: Props) {
  const { entries, index, node, deviation, setup, matrix, restored, edits } = props;
  const deviations = index.childrenOf(node.id);
  const causes = index.childrenOf(deviation.id);
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);

  const ctxRef = useRef<LiveCtx>({
    entries,
    index,
    edits,
    deviationId: deviation.id,
    onOpenBowtie: props.onOpenBowtieFromScenario,
    onAddConsequence: props.onAddConsequence,
  });
  ctxRef.current = {
    entries,
    index,
    edits,
    deviationId: deviation.id,
    onOpenBowtie: props.onOpenBowtieFromScenario,
    onAddConsequence: props.onAddConsequence,
  };
  const liveUsage = useMemo(() => ({ get: (id: string) => ctxRef.current.index.usage.get(id) }), []);

  const all = useMemo(() => layout(setup, matrix.stages), [setup, matrix.stages]);
  const columns = useMemo(() => all.filter((c) => !c.hidden), [all]);
  const reviewCol = useMemo(() => all.find((c) => c.id === 'review' && c.type === 'list'), [all]);

  const { colWidths, tableWidth, stageByCol } = useMemo(() => {
    const words = columns.filter((c) => c.type !== 'risk');
    const wordShares = shares(words);
    const shareByCol = new Map<string, number>();
    words.forEach((c, i) => shareByCol.set(c.id, wordShares[i]!));
    const widths = columns.map((c) => (c.type === 'risk' ? RATING_WIDTHS[c.width] : `${shareByCol.get(c.id) ?? 0}%`));
    const fixed = HEAD_WIDTH + columns.reduce((s, c) => s + (c.type === 'risk' ? RATING_WIDTHS[c.width] : 0), 0);
    let foot = HEAD_WIDTH;
    let share = 0;
    for (const c of columns.slice(0, 2)) {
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
  }, [columns, matrix.stages]);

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
  const [rightClick, setRightClick] = useState<{ x: number; y: number; cause: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchorRow, setAnchorRow] = useState<string | null>(null);
  const [pastePlan, setPastePlan] = useState<CausePastePlan | null>(null);

  const causeIds = useMemo(() => causes.map((c) => c.id), [causes]);
  const causeIndexById = useMemo(() => new Map(causes.map((c, i) => [c.id, i])), [causes]);
  const selectedIds = useMemo(() => (selected.size ? causeIds.filter((id) => selected.has(id)) : []), [causeIds, selected]);
  const allSelected = causes.length > 0 && selectedIds.length === causes.length;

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

  const openRowMenu = useCallback((event: MouseEvent, cause: string) => {
    if ((event.target as HTMLElement).closest('textarea, input, select')) return;
    event.preventDefault();
    setRightClick({ x: event.clientX, y: event.clientY, cause });
  }, []);

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!isMultiCellPaste(text)) return;
    event.preventDefault();
    const cellAttr = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? '';
    const startColumnId = cellAttr.endsWith(':detail')
      ? 'consequence'
      : cellAttr.startsWith('add:safeguard:')
        ? 'safeguards'
        : cellAttr.startsWith('add:recommendation:')
          ? 'recommendations'
          : cellAttr.includes(':col:')
            ? cellAttr.slice(cellAttr.indexOf(':col:') + 5)
            : 'cause';
    const plan = planCausePaste(text, { deviationId: deviation.id, columns, startColumnId, matrix });
    if (plan.rows.length > 0) setPastePlan(plan);
  };

  const clearSelection = () => {
    setSelected(new Set());
    setAnchorRow(null);
  };

  const { rowLinked, tallyText } = useMemo(() => {
    const sgIds = new Set<string>();
    const recIds = new Set<string>();
    const perRow = causes.map((c) => {
      const safeguards: LinkedRowItem[] = [];
      const recommendations: LinkedRowItem[] = [];
      for (const link of index.childrenOf(c.id)) {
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
      return { safeguards, recommendations };
    });
    const realCount = causes.filter((c) => isRealCause(c, index)).length;
    return {
      rowLinked: perRow,
      tallyText: `${plural(realCount, 'cause')}, ${plural(sgIds.size, 'safeguard')}, ${plural(recIds.size, 'recommendation')}`,
    };
  }, [causes, entries, index]);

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
      else edits.addCause(deviation.id, null, typed.value.trim(), (id) => boxAfterCause(all, id));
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
  const realCauses = causes.filter((c) => isRealCause(c, index)).length;
  const nodeFields = setup.nodeFields.filter((f) => !f.hidden);
  const preview = [node.detail && `Design intent: ${node.detail}`, ...nodeFields.map((f) => ownText(f, node) && `${f.name}: ${ownText(f, node)}`)]
    .filter(Boolean)
    .join(' · ');
  const folds = [`${node.id}:detail`, ...nodeFields.map((f) => `${node.id}:col:${f.id}`)];
  const nodeAt = index.nodes.findIndex((n) => n.id === node.id);
  const devAt = deviations.findIndex((d) => d.id === deviation.id);
  const hasBowtie = Boolean(props.onOpenBowtieFromScenario);
  const hasAddConsequence = Boolean(props.onAddConsequence);
  const rightClickAt = rightClick ? causeIndexById.get(rightClick.cause) : undefined;

  const deviationMenuItems: MenuItem[] = [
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
              onChange={(e) => e.target.value && runBulk('bulk review status', planBulkReview(entries, selectedIds, reviewCol.id, e.target.value, { orderedIds: causeIds }))}
            >
              <option value="">Set {reviewCol.name}…</option>
              {reviewCol.choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          <Button kind="subtle" onClick={() => runBulk('copy selected causes', planBulkCopy(causeIds, selectedIds), true)}>Copy</Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes up', planBulkMove(causeIds, selectedIds, -1))}>Move up</Button>
          <Button kind="subtle" onClick={() => runBulk('move selected causes down', planBulkMove(causeIds, selectedIds, 1))}>Move down</Button>
          <Button kind="subtle" className="bulk-danger" onClick={() => runBulk('delete selected causes', planBulkDelete(causeIds, selectedIds), true)}>Delete</Button>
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
                  disabled={!causes.length}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(causeIds))}
                />
              </th>
              <th>No.</th>
              {columns.map((c) => <th key={c.id}>{c.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {causes.map((s, row) => {
              const { safeguards, recommendations } = rowLinked[row]!;
              const prev = row > 0 ? causes[row - 1] : undefined;
              const group = s.values['cause.group']?.trim() ?? '';
              const sameCauseAsAbove = Boolean(group && prev && prev.values['cause.group']?.trim() === group);
              const rowRestored =
                restored &&
                (restored.cell.startsWith(`${s.id}:`) ||
                  restored.cell.endsWith(`:${s.id}`) ||
                  safeguards.some(({ link, item }) => restored.cell === `${link.id}:${item.id}`) ||
                  recommendations.some(({ link, item }) => restored.cell === `${link.id}:${item.id}`))
                  ? restored
                  : null;
              return (
                <ScenarioRow
                  key={s.id}
                  scenario={s}
                  row={row}
                  totalRows={causes.length}
                  isFirst={row === 0}
                  isLast={row === causes.length - 1}
                  isSelected={selected.has(s.id)}
                  sameCauseAsAbove={sameCauseAsAbove}
                  pill={pills.get(s.id) ?? NO_LOPA}
                  safeguards={safeguards}
                  recommendations={recommendations}
                  restored={rowRestored}
                  columns={columns}
                  stageByCol={stageByCol}
                  matrix={matrix}
                  lopaTarget={lopaTarget}
                  nodeId={node.id}
                  tagCatalog={props.tagCatalog}
                  hasBowtie={hasBowtie}
                  hasAddConsequence={hasAddConsequence}
                  liveUsage={liveUsage}
                  ctxRef={ctxRef}
                  onToggleRow={toggleRow}
                  onContextMenu={openRowMenu}
                />
              );
            })}
            <tr>
              <td className="row-select" />
              <td className="row-head">
                <div className="row-strip">
                  <button type="button" className="plain" onMouseDown={(e) => e.preventDefault()} onClick={addCause}>+ Add cause</button>
                </div>
              </td>
              {columns.map((col, i) => (
                <td key={col.id} data-label={col.name} className={underStrip(i)}>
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
                      onCommit={(t) => t.trim() && ctxRef.current.edits.addCause(deviation.id, null, t, (id) => boxAfterCause(all, id))}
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
      {rightClick && rightClickAt !== undefined && (
        <ContextMenu
          x={rightClick.x}
          y={rightClick.y}
          items={causeMenu(rightClick.cause, rightClickAt, causes.length, ctxRef, hasBowtie, hasAddConsequence)}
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
