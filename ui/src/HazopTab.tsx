// The HAZOP tab of Study setup, where a team builds its own version of the worksheet.
// Every change is saved at once, and Undo takes it back.
import { Button } from '@carbon/react';
import { useState } from 'react';
import type { Action } from './api';
import { ColumnEditor } from './ColumnEditor';
import { layout, newNodeType, setupOf, valueKey, type HazopEdit, type NodeType } from './hazop';
import type { Entries, Kind } from './model';
import { matrixOf } from './risk';

type Props = { entries: Entries; send: (action: Action) => void };

/** Lines typed in a box, without the empty ones. */
const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** A box of one item on each line, saved when the cursor leaves it. */
function Lines({ label, value, onSave }: { label: string; value: string[]; onSave: (value: string[]) => void }) {
  const text = value.join('\n');
  return (
    <label className="choices">
      {label}
      <textarea
        key={text}
        rows={Math.min(14, value.length + 1)}
        defaultValue={text}
        onBlur={(e) => e.target.value !== text && onSave(lines(e.target.value))}
      />
    </label>
  );
}

export function HazopTab({ entries, send }: Props) {
  const setup = setupOf(entries);
  const [typeName, setTypeName] = useState('');
  const change = (edit: HazopEdit) => send({ do: 'hazop', edit });
  const used = (kind: Kind) => (column: string) =>
    [...entries.values()].filter((e) => e.kind === kind && e.values[valueKey(column)]).length;

  const types = setup.nodeTypes;
  const saveTypes = (next: NodeType[]) => change({ change: 'nodeTypes', types: next });
  const changeType = (id: string, part: Partial<NodeType>) =>
    saveTypes(types.map((t) => (t.id === id ? { ...t, ...part } : t)));

  return (
    <div className="hazop-setup">
      <section>
        <h3>Worksheet columns</h3>
        <p>
          Rename, reorder, resize or hide any column, and add your own. Rating columns come from the Risk matrix tab.
        </p>
        <ColumnEditor
          columns={layout(setup, matrixOf(entries).stages)}
          onChange={(columns) => change({ change: 'columns', columns })}
          alwaysShown="cause"
          used={used('scenario')}
        />
      </section>
      <section>
        <h3>Extra boxes on each node</h3>
        <p>Such as a drawing number, equipment tags or design conditions.</p>
        <ColumnEditor
          columns={setup.nodeFields}
          onChange={(fields) => change({ change: 'nodeFields', fields })}
          used={used('node')}
        />
      </section>
      <section>
        <h3>Node types</h3>
        <p>
          A new node starts with the deviations of its type. Changing a list does not change nodes you already have.
        </p>
        <div className="node-types">
          {types.map((type) => (
            <div key={type.id} className="node-type">
              <input
                key={type.name}
                aria-label="Node type name"
                defaultValue={type.name}
                onBlur={(e) => e.target.value !== type.name && changeType(type.id, { name: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
              <Lines
                label="Deviations, one on each line"
                value={type.deviations}
                onSave={(deviations) => changeType(type.id, { deviations })}
              />
              <Button
                size="sm"
                kind="danger--ghost"
                disabled={types.length === 1}
                onClick={() => saveTypes(types.filter((t) => t.id !== type.id))}
              >
                Remove type
              </Button>
            </div>
          ))}
        </div>
        <form
          className="row add"
          onSubmit={(e) => {
            e.preventDefault();
            if (!typeName.trim()) return;
            saveTypes([...types, newNodeType(typeName)]);
            setTypeName('');
          }}
        >
          <input
            aria-label="New node type name"
            placeholder="New node type, such as Heat exchanger"
            value={typeName}
            onChange={(e) => setTypeName(e.target.value)}
          />
          <Button size="sm" type="submit" disabled={!typeName.trim()}>
            Add node type
          </Button>
        </form>
      </section>
      <section>
        <h3>Words for new deviations</h3>
        <p>Add deviation offers these, so “More” and “Flow” make “More flow”.</p>
        <div className="two">
          <Lines
            label="Guidewords"
            value={setup.guidewords}
            onSave={(guidewords) => change({ change: 'words', guidewords, parameters: setup.parameters })}
          />
          <Lines
            label="Parameters"
            value={setup.parameters}
            onSave={(parameters) => change({ change: 'words', guidewords: setup.guidewords, parameters })}
          />
        </div>
      </section>
    </div>
  );
}
