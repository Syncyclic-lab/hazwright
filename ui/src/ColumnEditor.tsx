// Where a person builds their own columns: add, rename, reorder, resize, hide, remove.
// It only hands back a new list. The tab that uses it decides how to save it.
import { Button } from '@carbon/react';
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
} from './columns';

type Props = {
  columns: Column[];
  onChange: (columns: Column[]) => void;
  /** Kinds of column that can be added here. */
  types?: ColumnType[];
  /** A built-in column that must stay on screen. */
  alwaysShown?: string;
  /** How many rows hold a value, so removing a column can warn first. */
  used?: (column: string) => number;
};

export function ColumnEditor({ columns, onChange, types = ['text', 'list'], alwaysShown, used }: Props) {
  const [name, setName] = useState('');
  const [type, setType] = useState<ColumnType>('text');
  const [removing, setRemoving] = useState('');

  const change = (id: string, part: Partial<Column>) =>
    onChange(columns.map((c) => (c.id === id ? { ...c, ...part } : c)));

  const add = () => {
    if (!name.trim()) return;
    onChange([...columns, newColumn(name, type)]);
    setName('');
  };

  const remove = (id: string) => {
    setRemoving('');
    onChange(columns.filter((c) => c.id !== id));
  };

  return (
    <div className="column-editor">
      <ul>
        {columns.map((column, i) => (
          <li key={column.id}>
            <div className="row">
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
              <Button size="sm" kind="ghost" disabled={i === 0} onClick={() => onChange(moved(columns, i, -1))}>
                Move up
              </Button>
              <Button
                size="sm"
                kind="ghost"
                disabled={i === columns.length - 1}
                onClick={() => onChange(moved(columns, i, 1))}
              >
                Move down
              </Button>
              {!column.builtin && column.type !== 'risk' && (
                <Button size="sm" kind="danger--ghost" onClick={() => setRemoving(column.id)}>
                  Remove
                </Button>
              )}
            </div>
            {column.type === 'list' && (
              <label className="choices">
                Choices, one on each line
                <textarea
                  key={column.choices.map((c) => c.name).join('\n')}
                  rows={Math.max(3, column.choices.length + 1)}
                  defaultValue={column.choices.map((c) => c.name).join('\n')}
                  onBlur={(e) => {
                    const choices = choicesFromLines(column.choices, e.target.value);
                    if (JSON.stringify(choices) !== JSON.stringify(column.choices)) change(column.id, { choices });
                  }}
                />
              </label>
            )}
            {removing === column.id && (
              <div className="confirm" role="alert">
                <span>
                  Remove “{column.name}”?
                  {used?.(column.id) ? ` ${used(column.id)} row(s) have something in it, which goes too.` : ''} Undo
                  brings it back.
                </span>
                <Button size="sm" kind="danger" onClick={() => remove(column.id)}>
                  Remove column
                </Button>
                <Button size="sm" kind="ghost" onClick={() => setRemoving('')}>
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
          placeholder="New column name"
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
        <Button size="sm" type="submit" disabled={!name.trim()}>
          Add column
        </Button>
      </form>
    </div>
  );
}
