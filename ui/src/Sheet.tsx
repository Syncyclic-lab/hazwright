// The Scribe sheet: nodes and deviations on the left, one row per cause on the right.
// Which columns there are, and in what order, comes from the team's HAZOP setup.
import { useState } from 'react';
import { AddDeviation } from './AddDeviation';
import { Cell } from './Cell';
import { shares, type Column, type Width } from './columns';
import { boxAfterCause, layout, ownText, stageOf, valueKey, type HazopSetup } from './hazop';
import { Menu } from './Menu';
import { formatNumber, setupOf, targetFor } from './lopa';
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

export type Edits = {
  setText: (id: string, field: 'text' | 'detail', value: string) => void;
  setValue: (id: string, key: string, value: string) => void;
  /** A risk rating, which is several values set together. */
  setValues: (id: string, values: Record<string, string>) => void;
  /** `then` names the box to move to once the new cause is saved. */
  addCause: (deviation: string, after: string | null, cause: string, then?: (scenario: string) => string) => void;
  addItem: (scenario: string, kind: ItemKind, text: string) => void;
  editItem: (link: Entry, item: Entry, text: string, causes: string[]) => void;
  copy: (id: string) => void;
  lopa: (cause: string) => void;
  move: (id: string, by: number) => void;
  remove: (id: string) => void;
  addNode: (nodeType: string) => void;
  addDeviation: (node: string, name: string) => void;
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
  onDeviation: (id: string) => void;
  onNode: (id: string) => void;
};

/** The narrowest each column may be, in pixels, before the sheet scrolls sideways. */
const NARROWEST: Record<Width, number> = { narrow: 104, normal: 136, wide: 184 };
const ACTIONS_WIDTH = 104;
/** Rating columns are a fixed width, so that a level's name always shows in its box. */
const RATING_WIDTHS: Record<Width, number> = { narrow: 148, normal: 168, wide: 200 };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function Sheet(props: Props) {
  const { entries, index, node, deviation, setup, matrix, restored, edits, onDeviation, onNode } = props;
  const [addingDeviation, setAddingDeviation] = useState(false);
  const deviations = index.childrenOf(node.id);
  const causes = index.childrenOf(deviation.id);
  const done = deviations.filter((d) => index.childrenOf(d.id).length > 0).length;
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);
  const all = layout(setup, matrix.stages);
  const columns = all.filter((c) => !c.hidden);
  const words = columns.filter((c) => c.type !== 'risk');
  const wordShares = shares(words);
  const widthOf = (c: Column) => (c.type === 'risk' ? RATING_WIDTHS[c.width] : `${wordShares[words.indexOf(c)]}%`);
  const narrowest = (c: Column) => (c.type === 'risk' ? RATING_WIDTHS : NARROWEST)[c.width];
  const lopaSetup = setupOf(entries);
  const severities = matrix.severities.map((level) => level.id);
  const lopaTarget = (severity: string) => {
    const target = targetFor(lopaSetup, severities, severity);
    return target === null ? null : formatNumber(target);
  };
  const count = (kind: ItemKind) =>
    new Set(causes.flatMap((c) => linkedItems(entries, index, c.id, kind).map((l) => l.item.id))).size;

  const cell = (
    cellName: string,
    label: string,
    value: string,
    scenario: string | null,
    onCommit: (t: string) => void,
  ) => (
    <Cell
      key={cellName}
      cell={cellName}
      label={label}
      value={value}
      restored={saved(cellName)}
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
        {linked.map(({ link, item }) => (
          <div className="item" key={link.id}>
            {cell(`${link.id}:${item.id}`, `${kind} wording`, item.text, scenario.id, (text) =>
              edits.editItem(link, item, text, causesUsing(entries, item.id)),
            )}
            {(index.usage.get(item.id) ?? 0) > 1 && (
              <span className="shared" title="Shared with other causes">
                ×{index.usage.get(item.id)}
              </span>
            )}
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
          usage={index.usage}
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
          const stage = matrix.stages.find((st) => st.id === stageOf(column))!;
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

  const addBox = `add:cause:${deviation.id}`;
  const addCause = () => {
    const typed = document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(addBox)}"]`);
    // Leaving a box with words in it adds them. An empty box adds a blank row.
    if (typed?.dataset.dirty) typed.blur();
    else edits.addCause(deviation.id, null, '');
  };

  return (
    <div className="body">
      <nav aria-label="Nodes and deviations">
        <h2>Nodes</h2>
        {index.nodes.map((n, i) => (
          <button key={n.id} aria-current={n.id === node.id || undefined} onClick={() => onNode(n.id)}>
            {i + 1} {n.text || '(unnamed node)'}
          </button>
        ))}
        <div className="add">
          <Menu
            label="Add node"
            items={setup.nodeTypes.map((type) => ({ name: type.name, run: () => edits.addNode(type.id) }))}
          />
        </div>
        <h2>Deviations</h2>
        {deviations.map((d) => (
          <button key={d.id} aria-current={d.id === deviation.id || undefined} onClick={() => onDeviation(d.id)}>
            {d.text || '(unnamed)'}
            <span>{index.childrenOf(d.id).length || ''}</span>
          </button>
        ))}
        <div className="add">
          <button type="button" className="plain" onClick={() => setAddingDeviation(true)}>
            Add deviation
          </button>
        </div>
      </nav>
      <main>
        <div className="heading">
          <label>
            Node {cell(`${node.id}:text`, 'Node name', node.text, null, (t) => edits.setText(node.id, 'text', t))}
          </label>
          <label className="wide">
            Design intent{' '}
            {cell(`${node.id}:detail`, 'Design intent', node.detail, null, (t) => edits.setText(node.id, 'detail', t))}
          </label>
          {setup.nodeFields
            .filter((field) => !field.hidden)
            .map((field) => (
              <label key={field.id}>
                {field.name} {own(field, node, `${node.id}:col:${field.id}`, null)}
              </label>
            ))}
          <label>
            Deviation{' '}
            {cell(`${deviation.id}:text`, 'Deviation', deviation.text, null, (t) =>
              edits.setText(deviation.id, 'text', t),
            )}
          </label>
          <div className="summary">
            <span>
              {plural(causes.length, 'cause')}, {plural(count('safeguard'), 'safeguard')},{' '}
              {plural(count('recommendation'), 'recommendation')} here. {done} of {deviations.length} deviations started
              in this node.
            </span>
            <Menu label="Node" items={placeItems(node, index.nodes, 'node')} />
            <Menu label="This deviation" items={placeItems(deviation, deviations, 'deviation')} />
          </div>
        </div>
        <table
          className="sheet"
          style={{ minWidth: ACTIONS_WIDTH + columns.reduce((sum, c) => sum + narrowest(c), 0) }}
        >
          <colgroup>
            <col style={{ width: ACTIONS_WIDTH }} />
            {columns.map((column) => (
              <col key={column.id} style={{ width: widthOf(column) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>No.</th>
              {columns.map((column) => (
                <th key={column.id}>{column.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {causes.map((s, row) => (
              <tr key={s.id} data-scenario={s.id}>
                <td className="row-actions">
                  {row + 1}
                  <Menu
                    label="Actions"
                    name={`Actions for cause ${row + 1}`}
                    items={[
                      {
                        name: 'Add cause below',
                        run: () => edits.addCause(deviation.id, s.id, '', (id) => `${id}:text`),
                      },
                      { name: 'Copy cause', run: () => edits.copy(s.id) },
                      ...placeItems(s, causes, 'cause'),
                    ]}
                  />
                  <button
                    type="button"
                    className="plain"
                    aria-label={`LOPA for cause ${row + 1}`}
                    onClick={() => edits.lopa(s.id)}
                  >
                    LOPA
                  </button>
                </td>
                {columns.map((column) => (
                  <td key={column.id} className={column.type === 'risk' ? 'rate' : undefined}>
                    {box(column, s)}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td className="row-actions">
                {/* Holding the mouse down keeps the cursor in the box, so its words are not saved twice. */}
                <button type="button" className="plain" onMouseDown={(e) => e.preventDefault()} onClick={addCause}>
                  Add cause
                </button>
              </td>
              {columns.map((column) => (
                <td key={column.id}>
                  {column.id === 'cause' && (
                    <Cell
                      key={addBox}
                      isAdd
                      cell={addBox}
                      label="Add cause"
                      placeholder="Type a new cause"
                      value=""
                      restored={saved(addBox)}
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
      </main>
      {addingDeviation && (
        <AddDeviation
          setup={setup}
          taken={deviations.map((d) => d.text)}
          onAdd={(name) => edits.addDeviation(node.id, name)}
          onClose={() => setAddingDeviation(false)}
        />
      )}
    </div>
  );
}
