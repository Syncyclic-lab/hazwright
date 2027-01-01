// The list on the left of the HAZOP sheet: every node, with its deviations under it.
// A node can be opened or closed, the box at the top filters both, and the arrow
// keys move through it.
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { AddDeviation } from './AddDeviation';
import type { HazopSetup, ProgressRule } from '../study/hazop';
import { ContextMenu, Menu, type MenuItem } from '../shared/Menu';
import { ProgressDialog } from '../shared/ProgressSettings';
import { causeCountLabel, type Entry, type Index } from '../study/model';
import { deviationStatusOf, isDeviationResolved, DEVIATION_STATUS_LABELS, type DeviationStatus } from '../study/deviation-status';
import { isComplete, measureOf, progressOf, progressSentence, progressText } from '../study/progress';
import { deviationCounts } from '../study/study-walk';
import { LEADING_NUM_RE, studyProgress, studyTree } from './tree';
import './hazop-nav.scss';

type Props = {
  index: Index;
  setup: HazopSetup;
  /** Identifies the open study so expanded node IDs do not leak across studies. */
  studyKey?: string;
  /** The node and deviation on the sheet. */
  node: Entry;
  deviationId: string;
  onNode: (node: string) => void;
  onDeviation: (deviation: string, node: string) => void;
  onAddNode: (nodeType: string) => void;
  onAddDeviation: (node: string, name: string) => void;
  onSetDeviationStatus?: (deviationId: string, status: DeviationStatus) => void;
  onProgressRule: (rule: ProgressRule) => void;
  viewAllDeviations?: boolean;
  onToggleViewAllDeviations?: () => void;
};

/** Which nodes are open, scoped per study so IDs do not leak across closed studies. */
let openStudyKey = '';
const stillOpen = new Set<string>();

export function StudyTree(props: Props) {
  const {
    index,
    setup,
    studyKey = '',
    node,
    deviationId,
    onNode,
    onDeviation,
    onSetDeviationStatus,
    viewAllDeviations = false,
    onToggleViewAllDeviations,
  } = props;
  if (openStudyKey !== studyKey) {
    openStudyKey = studyKey;
    stillOpen.clear();
  }
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(() => new Set(stillOpen).add(node.id));
  const [adding, setAdding] = useState(false);
  const [devContext, setDevContext] = useState<{ x: number; y: number; deviation: Entry } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const filtering = filter.trim() !== '';
  const [choosingProgress, setChoosingProgress] = useState(false);
  const measure = measureOf(setup);
  const branches = studyTree(index, filter, measure);
  const progress = studyProgress(index, measure);
  const deviationTotal = index.nodes.reduce((sum, n) => sum + index.childrenOf(n.id).length, 0);

  const deviationStatusItems = (d: Entry): MenuItem[] => {
    if (!onSetDeviationStatus) return [];
    const status = deviationStatusOf(d);
    return [
      {
        name: 'No causes',
        disabled: status === 'reviewed-none',
        run: () => onSetDeviationStatus(d.id, 'reviewed-none'),
      },
      {
        name: 'Not applicable',
        disabled: status === 'not-applicable',
        run: () => onSetDeviationStatus(d.id, 'not-applicable'),
      },
      ...(status !== ''
        ? [{ name: 'Reopen', run: () => onSetDeviationStatus(d.id, '') }]
        : []),
    ];
  };

  const setNode = (id: string, shown: boolean) =>
    setOpen((before) => {
      const next = new Set(before);
      if (shown) next.add(id);
      else next.delete(id);
      return next;
    });

  useEffect(() => {
    openStudyKey = studyKey;
    stillOpen.clear();
    open.forEach((id) => stillOpen.add(id));
  }, [open, studyKey]);

  // Moving somewhere (by any route) opens that node and scrolls the tree to the place.
  useEffect(() => setNode(node.id, true), [node.id, deviationId]);
  useEffect(() => {
    list.current?.querySelector('.tree-deviation[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [node.id, deviationId, open.has(node.id)]);

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>('.tree-name, .tree-deviation') ?? [])];

  /** Up and Down move through the lines. Right opens a node; Left closes it, or goes up to it. */
  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.shiftKey) return; // those keys belong to the sheet
    const at = event.target as HTMLElement;
    const branch = at.closest<HTMLElement>('[data-node]');
    const id = branch?.dataset.node;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const all = rows();
      all[all.indexOf(at) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'ArrowRight' && id) {
      setNode(id, true);
    } else if (event.key === 'ArrowLeft' && id) {
      if (at.classList.contains('tree-deviation')) branch.querySelector<HTMLElement>('.tree-name')?.focus();
      else setNode(id, false);
    } else return;
    event.preventDefault();
  };

  const onFilterKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') setFilter('');
    else if (event.key === 'ArrowDown') rows()[0]?.focus();
    else if (event.key === 'Enter' && !event.ctrlKey && filtering) {
      // Go to the first line found, ready to type a cause.
      const first = branches[0];
      if (!first) return;
      if (first.deviations[0]) onDeviation(first.deviations[0].id, first.node.id);
      else onNode(first.node.id);
      setFilter('');
    } else return;
    event.preventDefault();
  };

  const onDeviationContext = (event: MouseEvent, d: Entry) => {
    if (!onSetDeviationStatus) return;
    event.preventDefault();
    setDevContext({ x: event.clientX, y: event.clientY, deviation: d });
  };

  return (
    <nav className="tree" aria-label="Nodes and deviations">
      <div className="tree-head">
        <h2>
          Study tree
          <button
            type="button"
            className="tree-progress"
            title={
              measure.by === 'hidden'
                ? 'Progress is hidden. Choose what to count.'
                : `${progressSentence(progress, measure)}. Change what is counted, or hide it.`
            }
            onClick={() => setChoosingProgress(true)}
          >
            {measure.by === 'hidden' ? 'Show progress' : progressText(progress, measure)} ▾
          </button>
        </h2>
        {onToggleViewAllDeviations && (
          <button
            type="button"
            className={viewAllDeviations ? 'tree-all-devs is-active' : 'tree-all-devs'}
            aria-pressed={viewAllDeviations}
            title={
              viewAllDeviations
                ? 'Return to single deviation view'
                : 'View all deviations across the entire workbook on one sheet'
            }
            onClick={onToggleViewAllDeviations}
          >
            <span>{viewAllDeviations ? 'All workbook deviations' : 'View all deviations'}</span>
            <span className="tree-count">{deviationTotal}</span>
          </button>
        )}
        <input
          type="search"
          aria-label="Filter nodes and deviations"
          placeholder="Filter nodes and deviations"
          value={filter}
          // While there are words here, Ctrl+Z undoes typing, not the study.
          data-dirty={filter || undefined}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={onFilterKey}
        />
      </div>
      <ul className="tree-list" ref={list} onKeyDown={onListKey}>
        {branches.map((branch) => {
          const { number, progress: done } = branch;
          const id = branch.node.id;
          const rawName = (branch.node.text || '(unnamed node)').trim();
          const displayName = LEADING_NUM_RE.test(rawName) ? rawName : `${number}. ${rawName}`;
          const shown = filtering || open.has(id);
          return (
            <li key={id} data-node={id}>
              <div className="tree-node" data-current={id === node.id || undefined}>
                <button
                  type="button"
                  className="tree-toggle"
                  aria-expanded={shown}
                  aria-label={`Deviations of node ${number}`}
                  disabled={filtering}
                  onClick={() => setNode(id, !shown)}
                />
                <button
                  type="button"
                  className="tree-name"
                  aria-current={id === node.id || undefined}
                  title={measure.by === 'hidden' ? displayName : `${displayName} — ${progressSentence(done, measure)}`}
                  onClick={() => {
                    setNode(id, true);
                    onNode(id);
                  }}
                >
                  <span className="tree-node-label">{displayName}</span>
                  {measure.by !== 'hidden' && (
                    <span className={isComplete(done) ? 'tree-count done' : 'tree-count'}>
                      {done.done}/{done.total}
                    </span>
                  )}
                </button>
                {measure.by !== 'hidden' && <progress value={done.done} max={done.total || 1} aria-hidden="true" />}
              </div>
              {shown && (
                <ul>
                  {branch.deviations.map((d) => {
                    const { causes, consequences } = deviationCounts(index, d.id);
                    const resolved = !causes && isDeviationResolved(d);
                    // By a column, a deviation with causes is as unfinished as its rows.
                    const answered = measure.by === 'column' && causes ? progressOf(index, [d], measure) : null;
                    const statusLabel = DEVIATION_STATUS_LABELS[deviationStatusOf(d)];
                    const items = deviationStatusItems(d);
                    return (
                      <li key={d.id} className="tree-deviation-row" data-current={d.id === deviationId || undefined}>
                        <button
                          type="button"
                          className={
                            causes && (!answered || isComplete(answered))
                              ? 'tree-deviation started'
                              : resolved
                                ? 'tree-deviation resolved'
                                : 'tree-deviation'
                          }
                          aria-current={d.id === deviationId || undefined}
                          title={
                            resolved
                              ? statusLabel
                              : [causeCountLabel(causes, consequences), answered && progressSentence(answered, measure)].filter(Boolean).join(' — ')
                          }
                          onClick={() => onDeviation(d.id, id)}
                          onContextMenu={(e) => onDeviationContext(e, d)}
                        >
                          <span>{d.text || '(unnamed)'}</span>
                          <span className="tree-count">
                            {answered ? `${answered.done}/${answered.total}` : causes || (resolved ? '✓' : '')}
                          </span>
                        </button>
                        {items.length > 0 && (
                          <Menu
                            label="⋯"
                            caret={false}
                            name={`Deviation menu for ${d.text || 'unnamed deviation'}`}
                            items={items}
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
        {!branches.length && <li className="tree-none">Nothing matches.</li>}
      </ul>
      <div className="tree-foot">
        <Menu
          label="Add node"
          items={setup.nodeTypes.map((type) => ({ name: type.name, run: () => props.onAddNode(type.id) }))}
        />
        <button type="button" className="plain" onClick={() => setAdding(true)}>
          Add deviation
        </button>
      </div>
      {adding && (
        <AddDeviation
          setup={setup}
          taken={index.childrenOf(node.id).map((d) => d.text)}
          onAdd={(name) => props.onAddDeviation(node.id, name)}
          onClose={() => setAdding(false)}
        />
      )}
      {choosingProgress && (
        <ProgressDialog setup={setup} onSave={props.onProgressRule} onClose={() => setChoosingProgress(false)} />
      )}
      {devContext && (
        <ContextMenu
          x={devContext.x}
          y={devContext.y}
          items={deviationStatusItems(devContext.deviation)}
          onClose={() => setDevContext(null)}
        />
      )}
    </nav>
  );
}
