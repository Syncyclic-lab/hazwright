// The list on the left of the HAZOP sheet: every node, with its deviations under it.
// A node can be opened or closed, the box at the top filters both, and the arrow
// keys move through it.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AddDeviation } from './AddDeviation';
import type { HazopSetup } from './hazop';
import { Menu } from './Menu';
import type { Entry, Index } from './model';
import { deviationStatusOf, isDeviationResolved, DEVIATION_STATUS_LABELS } from './quality';
import { studyTree } from './tree';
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
};

/** Which nodes are open, scoped per study so IDs do not leak across closed studies. */
let openStudyKey = '';
const stillOpen = new Set<string>();

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function StudyTree(props: Props) {
  const { index, setup, studyKey = '', node, deviationId, onNode, onDeviation } = props;
  if (openStudyKey !== studyKey) {
    openStudyKey = studyKey;
    stillOpen.clear();
  }
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(() => new Set(stillOpen).add(node.id));
  const [adding, setAdding] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const filtering = filter.trim() !== '';
  const branches = studyTree(index, filter);
  const isDone = (d: Entry) => index.childrenOf(d.id).length > 0 || isDeviationResolved(d);
  const allDeviations = index.nodes.flatMap((n) => index.childrenOf(n.id));
  const progress = { started: allDeviations.filter(isDone).length, total: allDeviations.length };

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

  return (
    <nav className="tree" aria-label="Nodes and deviations">
      <div className="tree-head">
        <h2>
          Study tree
          <span title="Deviations with at least one cause or marked resolved">
            {progress.started} of {progress.total} done
          </span>
        </h2>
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
          const { number, total } = branch;
          const id = branch.node.id;
          const started = index.childrenOf(id).filter(isDone).length;
          const name = branch.node.text || '(unnamed node)';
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
                  title={`${started} of ${plural(total, 'deviation')} started or resolved`}
                  onClick={() => {
                    setNode(id, true);
                    onNode(id);
                  }}
                >
                  <span>
                    {number}. {name}
                  </span>
                  <span className={total > 0 && started === total ? 'tree-count done' : 'tree-count'}>
                    {started}/{total}
                  </span>
                  <progress value={started} max={total || 1} aria-hidden="true" />
                </button>
              </div>
              {shown && (
                <ul>
                  {branch.deviations.map((d) => {
                    const causes = index.childrenOf(d.id).length;
                    const resolved = !causes && isDeviationResolved(d);
                    const statusLabel = DEVIATION_STATUS_LABELS[deviationStatusOf(d)];
                    return (
                      <li key={d.id}>
                        <button
                          type="button"
                          className={
                            causes
                              ? 'tree-deviation started'
                              : resolved
                                ? 'tree-deviation resolved'
                                : 'tree-deviation'
                          }
                          aria-current={d.id === deviationId || undefined}
                          title={resolved ? statusLabel : plural(causes, 'cause')}
                          onClick={() => onDeviation(d.id, id)}
                        >
                          <span>{d.text || '(unnamed)'}</span>
                          <span className="tree-count">{causes || (resolved ? '✓' : '')}</span>
                        </button>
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
    </nav>
  );
}
