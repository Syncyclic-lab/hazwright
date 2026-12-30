// The HAZOP tab of Study setup, where a team builds its own version of the worksheet.
// Every change is saved at once, and Undo takes it back.
import { useState } from 'react';
import type { Action } from './api';
import { ColumnEditor } from './ColumnEditor';
import { moved } from './columns';
import { DragHandle } from './DragHandle';
import { layout, newNodeType, setupOf, valueKey, type HazopEdit, type NodeType } from './hazop';
import type { Entries, Kind } from './model';
import { matrixOf } from './risk';
import { SettingsExpander, SettingsGroup } from './SettingsCard';
import { columnsSummary, count } from './setup-summary';
import { Button } from './ui';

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
  const used = (...kinds: Kind[]) => (column: string) =>
    [...entries.values()].filter((e) => kinds.includes(e.kind) && e.values[valueKey(column)]).length;

  const types = setup.nodeTypes;
  const saveTypes = (next: NodeType[]) => change({ change: 'nodeTypes', types: next });
  const changeType = (id: string, part: Partial<NodeType>) =>
    saveTypes(types.map((t) => (t.id === id ? { ...t, ...part } : t)));

  const columns = layout(setup, matrixOf(entries).stages);

  return (
    <div className="hazop-setup">
      <SettingsGroup title="Worksheet">
        <SettingsExpander
          title="Columns"
          about="Rename, drag to reorder, resize or hide any column, and add your own. Rating columns come from the Risk matrix tab."
          state={columnsSummary(columns)}
          open
        >
          <ColumnEditor
            columns={columns}
            onChange={(columns) => change({ change: 'columns', columns })}
            alwaysShown="cause"
            used={used('cause', 'scenario')}
          />
        </SettingsExpander>
        <SettingsExpander
          title="Extra boxes on each node"
          about="Such as a drawing number, equipment tags or design conditions."
          state={columnsSummary(setup.nodeFields)}
        >
          <ColumnEditor
            columns={setup.nodeFields}
            onChange={(fields) => change({ change: 'nodeFields', fields })}
            used={used('node')}
          />
        </SettingsExpander>
      </SettingsGroup>
      <SettingsGroup title="New nodes and deviations">
        <SettingsExpander
          title="Node types"
          about="A new node starts with the deviations of its type. The New node button uses the first type. Changing a list does not change nodes you already have."
          state={count(types.length, 'node type')}
        >
          <ul className="drag-list node-types">
            {types.map((type, i) => (
              <li key={type.id} className="node-type">
                <DragHandle
                  name={type.name}
                  index={i}
                  count={types.length}
                  onMove={(from, to) => saveTypes(moved(types, from, to - from))}
                />
                <input
                  key={type.name}
                  aria-label="Node type name"
                  defaultValue={type.name}
                  onBlur={(e) => e.target.value !== type.name && changeType(type.id, { name: e.target.value })}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                />
                <details>
                  <summary>{count(type.deviations.length, 'deviation')}</summary>
                  <Lines
                    label="Deviations, one on each line"
                    value={type.deviations}
                    onSave={(deviations) => changeType(type.id, { deviations })}
                  />
                </details>
                <Button
                  kind="danger"
                  disabled={types.length === 1}
                  onClick={() => saveTypes(types.filter((t) => t.id !== type.id))}
                >
                  Remove type
                </Button>
              </li>
            ))}
          </ul>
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
            <Button kind="primary" type="submit" disabled={!typeName.trim()}>
              Add node type
            </Button>
          </form>
        </SettingsExpander>
        <SettingsExpander
          title="Words for new deviations"
          about="Add deviation offers these, so “More” and “Flow” make “More flow”."
          state={`${count(setup.guidewords.length, 'guideword')}, ${count(setup.parameters.length, 'parameter')}`}
        >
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
        </SettingsExpander>
      </SettingsGroup>
    </div>
  );
}
