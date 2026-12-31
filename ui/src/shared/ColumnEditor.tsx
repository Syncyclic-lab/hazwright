// Where a person builds their own columns: add, rename, drag to reorder, resize, hide, remove.
// It only hands back a new list. The tab that uses it decides how to save it.
import { useState } from 'react';
import {
  choicesFromLines,
  moved,
  newColumn,
  TYPE_NAMES,
  WIDTH_NAMES,
  type Column,
  type ColumnType,
  type Width,
} from '../study/columns';
import { DragHandle } from './DragHandle';
import type { LibraryRow } from '../study/lopa';
import { Button } from './ui';

type Props = {
  columns: Column[];
  onChange: (columns: Column[]) => void;
  /** Kinds of column that can be added here. */
  types?: ColumnType[];
  /** A built-in column that must stay on screen. */
  alwaysShown?: string;
  /** How many rows hold a value, so removing a column can warn first. */
  used?: (column: string) => number;
  /** Optional default type for newly added columns (defaults to first allowed type, typically 'text'). */
  defaultType?: ColumnType;
  /** Optional LOPA initiating events so pick-list choices can link to IE tags for auto-bring to LOPA. */
  lopaEvents?: LibraryRow[];
};

export function ColumnEditor({ columns, onChange, types = ['text', 'list'], defaultType, alwaysShown, used, lopaEvents }: Props) {
  const [name, setName] = useState('');
  const [type, setType] = useState<ColumnType>(defaultType ?? types[0] ?? 'text');
  const [removing, setRemoving] = useState('');

  const change = (id: string, part: Partial<Column>) =>
    onChange(columns.map((c) => (c.id === id ? { ...c, ...part } : c)));

  const add = (overrideType?: ColumnType) => {
    if (!name.trim()) return;
    onChange([...columns, newColumn(name, overrideType ?? type)]);
    setName('');
  };

  const remove = (id: string) => {
    setRemoving('');
    onChange(columns.filter((c) => c.id !== id));
  };

  return (
    <div className="column-editor">
      <ul className="drag-list">
        {columns.map((column, i) => (
          <li key={column.id} data-column-id={column.id}>
            <div className="column-row">
              <DragHandle
                name={column.name}
                index={i}
                count={columns.length}
                onMove={(from, to) => onChange(moved(columns, from, to - from))}
              />
              <input
                disabled={column.type === 'risk'}
                // A new key after each save, so the box always shows what was stored.
                key={column.name}
                aria-label={`Name of column ${i + 1}`}
                defaultValue={column.name}
                onBlur={(e) => e.target.value !== column.name && change(column.id, { name: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
              <span className="type" title={column.type === 'risk' ? 'Named on the Risk matrix tab' : undefined}>
                {column.builtin ? 'Built in' : TYPE_NAMES[column.type]}
              </span>
              <select
                aria-label={`Width of ${column.name}`}
                value={column.width}
                onChange={(e) => change(column.id, { width: e.target.value as Width })}
              >
                {Object.entries(WIDTH_NAMES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <label className="shown">
                <input
                  type="checkbox"
                  checked={!column.hidden}
                  disabled={column.id === alwaysShown}
                  onChange={(e) => change(column.id, { hidden: !e.target.checked })}
                />
                Shown
              </label>
              {!column.builtin && column.type !== 'risk' && (
                <Button kind="danger" onClick={() => setRemoving(column.id)}>
                  Remove
                </Button>
              )}
            </div>
            {column.type === 'list' && (
              <div className="column-list-config">
                <label className="choices">
                  Dropdown choices, one on each line
                  <textarea
                    aria-label={`Choices for ${column.name}`}
                    key={column.choices.map((c) => c.name).join('\n')}
                    rows={Math.max(3, Math.min(10, column.choices.length + 1))}
                    defaultValue={column.choices.map((c) => c.name).join('\n')}
                    onBlur={(e) => {
                      const choices = choicesFromLines(column.choices, e.target.value);
                      if (JSON.stringify(choices) !== JSON.stringify(column.choices)) change(column.id, { choices });
                    }}
                  />
                </label>
                {lopaEvents && lopaEvents.length > 0 && column.choices.length > 0 && (
                  <details className="lopa-ie-links">
                    <summary>
                      LOPA Initiating Event links ({column.choices.filter((c) => c.lopaIeId).length} of {column.choices.length} linked)
                    </summary>
                    <table className="list">
                      <thead>
                        <tr>
                          <th>Dropdown choice</th>
                          <th>Linked LOPA Initiating Event</th>
                        </tr>
                      </thead>
                      <tbody>
                        {column.choices.map((choice) => (
                          <tr key={choice.id}>
                            <td>{choice.name}</td>
                            <td>
                              <select
                                aria-label={`LOPA initiating event for ${choice.name}`}
                                value={choice.lopaIeId ?? ''}
                                onChange={(e) => {
                                  const lopaIeId = e.target.value || undefined;
                                  const nextChoices = column.choices.map((c) =>
                                    c.id === choice.id
                                      ? { id: c.id, name: c.name, ...(lopaIeId ? { lopaIeId } : {}) }
                                      : c,
                                  );
                                  change(column.id, { choices: nextChoices });
                                }}
                              >
                                <option value="">None (not linked)</option>
                                {lopaEvents.map((ev) => (
                                  <option key={ev.id} value={ev.id}>
                                    {ev.name} {ev.value !== null ? `(${ev.value} /yr)` : ''}
                                  </option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
              </div>
            )}
            {removing === column.id && (
              <div className="confirm" role="alert">
                <span>
                  Remove “{column.name}”?
                  {used?.(column.id) ? ` ${used(column.id)} row(s) have something in it, which goes too.` : ''} Undo
                  brings it back.
                </span>
                <Button kind="danger" onClick={() => remove(column.id)}>
                  Remove column
                </Button>
                <Button kind="subtle" onClick={() => setRemoving('')}>
                  Keep it
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form
        className="row add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          aria-label="New column name"
          placeholder="New column name (e.g. Cause Category, Area, Status)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select aria-label="New column type" value={type} onChange={(e) => setType(e.target.value as ColumnType)}>
          {types.map((t) => (
            <option key={t} value={t}>
              {TYPE_NAMES[t]}
            </option>
          ))}
        </select>
        <Button kind="primary" type="submit" disabled={!name.trim()}>
          Add column
        </Button>
      </form>
    </div>
  );
}
