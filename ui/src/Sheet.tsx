// The Scribe sheet: nodes and deviations on the left, one row per cause on the right.
import { Cell } from './Cell';
import { RiskCell } from './RiskCell';
import { matrixOf } from './risk';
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
import type { Named } from './risk';

export type Edits = {
  setText: (id: string, field: 'text' | 'detail', value: string) => void;
  addCause: (deviation: string, after: string | null, cause: string) => void;
  addItem: (scenario: string, kind: ItemKind, text: string) => void;
  editItem: (link: Entry, item: Entry, text: string, causes: string[]) => void;
  setValues: (id: string, values: Record<string, string>) => void;
  draft: (cell: string, text: string | null) => void;
  typing: (scenario: string | null, text: string) => void;
};

/** The share of the table, in percent, that each rating column takes. */
const RATING_WIDTH = 8;

type Props = {
  entries: Entries;
  index: Index;
  node: Entry;
  deviation: Entry;
  restored: Draft | null;
  edits: Edits;
  onDeviation: (id: string) => void;
  onNode: (id: string) => void;
};

export function Sheet({ entries, index, node, deviation, restored, edits, onDeviation, onNode }: Props) {
  const deviations = index.childrenOf(node.id);
  const causes = index.childrenOf(deviation.id);
  const done = deviations.filter((d) => index.childrenOf(d.id).length > 0).length;
  const saved = (cell: string) => (restored?.cell === cell ? restored.text : undefined);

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

  const items = (scenario: Entry, kind: ItemKind) => {
    const linked = linkedItems(entries, index, scenario.id, kind);
    const taken = new Set(linked.map((l) => l.item.id));
    const addCell = `add:${kind}:${scenario.id}`;
    return (
      <td>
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
      </td>
    );
  };

  // The first rating sits after the consequence, the second after the safeguards it
  // takes into account, and any more at the end.
  const matrix = matrixOf(entries);
  const [before, after, ...later] = matrix.stages;
  const ratings = matrix.stages.length;
  const textShare = 100 - ratings * RATING_WIDTH;
  const widths = [
    6,
    6,
    ...(before ? [0] : []),
    7,
    ...(after ? [0] : []),
    5,
    ...later.map(() => 0),
  ].map((parts) => (parts ? (parts / 24) * textShare : RATING_WIDTH));

  const ratingCell = (scenario: Entry, stage: Named) => (
    <td className="rate" key={stage.id}>
      <RiskCell
        matrix={matrix}
        entry={scenario}
        stage={stage}
        onRate={(values) => edits.setValues(scenario.id, values)}
      />
    </td>
  );

  return (
    <div className="body">
      <nav aria-label="Nodes and deviations">
        <h2>Nodes</h2>
        {index.nodes.map((n, i) => (
          <button key={n.id} aria-current={n.id === node.id || undefined} onClick={() => onNode(n.id)}>
            {i + 1} {n.text || '(unnamed node)'}
          </button>
        ))}
        <h2>Deviations</h2>
        {deviations.map((d) => (
          <button key={d.id} aria-current={d.id === deviation.id || undefined} onClick={() => onDeviation(d.id)}>
            {d.text || '(unnamed)'}
            <span>{index.childrenOf(d.id).length || ''}</span>
          </button>
        ))}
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
          <label>
            Deviation{' '}
            {cell(`${deviation.id}:text`, 'Deviation', deviation.text, null, (t) =>
              edits.setText(deviation.id, 'text', t),
            )}
          </label>
          <span className="done">
            {done} of {deviations.length} deviations started
          </span>
        </div>
        <table>
          {/* Text columns share what the ratings leave, in 24ths, after Ant Design's grid. */}
          <colgroup>
            {widths.map((width, i) => (
              <col key={i} style={{ width: `${width}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>Cause</th>
              <th>Consequence</th>
              {before && <th>{before.name}</th>}
              <th>Safeguards</th>
              {after && <th>{after.name}</th>}
              <th>Recommendations</th>
              {later.map((stage) => (
                <th key={stage.id}>{stage.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {causes.map((s) => (
              <tr key={s.id} data-scenario={s.id}>
                <td>{cell(`${s.id}:text`, 'Cause', s.text, s.id, (t) => edits.setText(s.id, 'text', t))}</td>
                <td>
                  {cell(`${s.id}:detail`, 'Consequence', s.detail, s.id, (t) => edits.setText(s.id, 'detail', t))}
                </td>
                {before && ratingCell(s, before)}
                {items(s, 'safeguard')}
                {after && ratingCell(s, after)}
                {items(s, 'recommendation')}
                {later.map((stage) => ratingCell(s, stage))}
              </tr>
            ))}
            <tr>
              <td>
                <Cell
                  key={`add:cause:${deviation.id}`}
                  isAdd
                  cell={`add:cause:${deviation.id}`}
                  label="Add cause"
                  placeholder="Type a new cause"
                  value=""
                  restored={saved(`add:cause:${deviation.id}`)}
                  onCommit={(t) => t.trim() && edits.addCause(deviation.id, null, t)}
                  onDraft={edits.draft}
                  onFocusText={(t) => edits.typing(null, t)}
                />
              </td>
              <td colSpan={widths.length - 1} />
            </tr>
          </tbody>
        </table>
      </main>
    </div>
  );
}
