// The HAZOP tab of Study setup, where a team builds its own version of the worksheet.
// Every change is saved at once, and Undo takes it back.
import { useState } from 'react';
import type { Action } from '../study/api';
import { buildCauseCategoryColumn, CAUSE_CATEGORY_COLUMN_ID } from '../study/cause-category';
import { ColumnEditor } from '../shared/ColumnEditor';
import { moved } from '../study/columns';
import { DragHandle } from '../shared/DragHandle';
import { ReviewFirst } from '../shared/ReviewFirst';
import { EMPTY_AUTO_LOPA, layout, newNodeType, setupOf, valueKey, type AutoLopaRule, type HazopEdit, type NodeType } from '../study/hazop';
import { setupOf as lopaOf } from '../study/lopa';
import type { Entries, Kind } from '../study/model';
import { matrixOf } from '../study/risk';
import { ProgressSettings, progressSummary } from '../shared/ProgressSettings';
import { SettingsExpander, SettingsGroup } from '../shared/SettingsCard';
import { columnsSummary, count } from './setup-summary';
import { Button } from '../shared/ui';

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
  const matrix = matrixOf(entries);
  const lopaEvents = lopaOf(entries).events;
  const [typeName, setTypeName] = useState('');
  const change = (edit: HazopEdit) => send({ do: 'hazop', edit });
  const used = (...kinds: Kind[]) => (column: string) =>
    [...entries.values()].filter((e) => kinds.includes(e.kind) && e.values[valueKey(column)]).length;

  const types = setup.nodeTypes;
  const saveTypes = (next: NodeType[]) => change({ change: 'nodeTypes', types: next });
  const changeType = (id: string, part: Partial<NodeType>) =>
    saveTypes(types.map((t) => (t.id === id ? { ...t, ...part } : t)));

  const columns = layout(setup, matrix.stages);
  const listColumns = columns.filter((c) => c.type === 'list');
  const hasCauseCategory = columns.some((c) => c.id === CAUSE_CATEGORY_COLUMN_ID);
  const autoLopa: AutoLopaRule = setup.autoLopa ?? EMPTY_AUTO_LOPA;
  const saveAutoLopa = (patch: Partial<AutoLopaRule>) =>
    change({ change: 'autoLopa', rule: { ...autoLopa, ...patch } });

  const addStandardCauseCategory = () => {
    const col = buildCauseCategoryColumn(lopaEvents);
    const causeIdx = columns.findIndex((c) => c.id === 'cause');
    const nextCols = [...columns];
    nextCols.splice(causeIdx >= 0 ? causeIdx + 1 : 0, 0, col);
    const defaultMinSev = matrix.severities[Math.max(0, matrix.severities.length - 2)]?.id ?? matrix.severities[0]?.id ?? '';
    send({
      do: 'batch',
      label: 'add Cause Category & LOPA auto-bring',
      actions: [
        { do: 'hazop', edit: { change: 'columns', columns: nextCols } },
        {
          do: 'hazop',
          edit: {
            change: 'autoLopa',
            rule: {
              enabled: true,
              minSeverityId: autoLopa.minSeverityId || defaultMinSev,
              causeCategoryColumnId: CAUSE_CATEGORY_COLUMN_ID,
            },
          },
        },
      ],
    });
  };

  return (
    <div className="hazop-setup">
      <SettingsGroup title="Worksheet">
        <SettingsExpander
          title="Columns"
          about="Rename, drag to reorder, resize or hide any column, and add your own columns of words or pick lists. Rating columns come from the Risk matrix tab."
          state={columnsSummary(columns)}
          open
        >
          {!hasCauseCategory && (
            <div className="hazop-preset-bar">
              <Button kind="subtle" onClick={addStandardCauseCategory}>
                + Add standard “Cause Category” pick list (linked to LOPA IEs)
              </Button>
            </div>
          )}
          <ReviewFirst entries={entries} send={send} />
          <ColumnEditor
            columns={columns}
            onChange={(columns) => change({ change: 'columns', columns })}
            alwaysShown="cause"
            used={used('cause', 'scenario')}
            lopaEvents={lopaEvents}
          />
        </SettingsExpander>
        <SettingsExpander
          title="Progress"
          about="What the count beside the study tree counts. A revalidation can count the rows answered in its Review column, or in a column of your own."
          state={progressSummary(setup)}
        >
          <ProgressSettings setup={setup} onChange={(rule) => change({ change: 'progress', rule })} />
        </SettingsExpander>
        <SettingsExpander
          title="Auto-bring to LOPA"
          about="Automatically create a linked LOPA sheet with pre-filled initiating event frequency when severity reaches your threshold and the chosen pick list entry matches a LOPA initiating event."
          state={autoLopa.enabled ? 'Enabled' : 'Off'}
          open={autoLopa.enabled || hasCauseCategory}
        >
          <div className="auto-lopa-settings">
            <label className="tick">
              <input
                type="checkbox"
                checked={autoLopa.enabled}
                onChange={(e) => saveAutoLopa({ enabled: e.target.checked })}
              />
              Auto-bring qualifying HAZOP scenarios into LOPA
            </label>
            <div className="auto-lopa-grid">
              <label>
                Minimum severity to trigger LOPA
                <select
                  aria-label="Minimum severity for auto-LOPA"
                  value={autoLopa.minSeverityId}
                  onChange={(e) => saveAutoLopa({ minSeverityId: e.target.value })}
                >
                  <option value="">Select severity…</option>
                  {matrix.severities.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Cause Category pick list
                <select
                  aria-label="Cause category column for auto-LOPA"
                  value={autoLopa.causeCategoryColumnId}
                  onChange={(e) => saveAutoLopa({ causeCategoryColumnId: e.target.value })}
                >
                  <option value="">Choose a pick list column…</option>
                  {listColumns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!listColumns.length && (
              <p className="hint">Add a pick list column above (or click “+ Add standard Cause Category pick list”) to link cause categories to LOPA initiating events.</p>
            )}
          </div>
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
