// Study setup, "Risk matrix": the grid as the team draws it, edited in place.
// Every change is sent on its own and saved at once, so Undo works here too.
import { Button, Modal } from '@carbon/react';
import { useEffect, useRef, useState } from 'react';
import { Field } from './Field';
import type { Entries } from './model';
import {
  matrixOf,
  textOn,
  type Axis,
  type Level,
  type LevelField,
  type Matrix,
  type MatrixEdit,
  type NameList,
} from './risk';
import type { SetupProps } from './Setup';

/** A change that would leave some causes unrated, waiting for a yes. */
type Question = { heading: string; body: string; edit?: MatrixEdit; load?: boolean };

/** How many causes are rated using something that passes `uses`. */
function ratedWith(entries: Entries, uses: (key: string, value: string) => boolean): number {
  return [...entries.values()].filter(
    (e) => e.kind === 'scenario' && Object.entries(e.values).some(([k, v]) => k.startsWith('risk.') && uses(k, v)),
  ).length;
}

const causes = (count: number) => (count === 1 ? '1 cause is' : `${count} causes are`);

export function MatrixEditor({ entries, send, files }: SetupProps) {
  const matrix = matrixOf(entries);
  const [question, setQuestion] = useState<Question | null>(null);
  const off = matrix.locked;
  const change = (edit: MatrixEdit) => send({ do: 'matrix', edit });

  /** Asks first when something in use would go. */
  const remove = (edit: MatrixEdit, name: string, uses: (key: string, value: string) => boolean) => {
    const count = ratedWith(entries, uses);
    if (!count) return change(edit);
    setQuestion({
      heading: `Remove ${name}?`,
      body: `${causes(count)} rated with it, and will show that rating as missing. Undo brings it back.`,
      edit,
    });
  };

  const replace = (heading: string, edit?: MatrixEdit) => {
    const count = ratedWith(entries, () => true);
    setQuestion({
      heading,
      body:
        'This replaces the severity levels, frequency levels, risk ranks and grid. Undo brings them back.' +
        (count ? ` ${causes(count)} rated; check those ratings afterwards.` : ''),
      edit,
      load: !edit,
    });
  };

  return (
    <div className="matrix">
      <h1>Risk matrix</h1>
      <p className="lead">
        Make it match your company’s criteria. Changes are saved as you make them and belong to this study.
      </p>

      <div className="toolbar">
        <span className="group">
          Start from
          {(['3x3', '4x4', '5x5'] as const).map((template) => (
            <Button
              key={template}
              size="sm"
              kind="tertiary"
              disabled={off}
              onClick={() =>
                replace(`Start again from a ${template.replace('x', '×')} matrix?`, { change: 'useTemplate', template })
              }
            >
              {template.replace('x', ' × ')}
            </Button>
          ))}
        </span>
        <span className="group">
          <Button size="sm" kind="ghost" onClick={files.saveMatrix}>
            Save to a file
          </Button>
          <Button size="sm" kind="ghost" disabled={off} onClick={() => replace('Load a matrix from a file?')}>
            Load from a file
          </Button>
        </span>
        <span className="group">
          <Button
            size="sm"
            kind="ghost"
            disabled={off}
            onClick={() => change({ change: 'setSeverityOnRows', on_rows: !matrix.severityOnRows })}
          >
            Swap rows and columns
          </Button>
          <label className="check">
            <input
              type="checkbox"
              checked={matrix.locked}
              onChange={(e) => change({ change: 'setLocked', locked: e.target.checked })}
            />
            Lock against changes
          </label>
        </span>
      </div>

      <Grid matrix={matrix} change={change} remove={remove} />

      <h2>Risk ranks</h2>
      <p className="hint">Lowest first. A cause takes the highest rank of any category.</p>
      <table className="list">
        <thead>
          <tr>
            <th className="narrow">Colour</th>
            <th>Name</th>
            <th className="wide">What the company requires</th>
            <th className="narrow" />
          </tr>
        </thead>
        <tbody>
          {matrix.risks.map((risk) => (
            <tr key={risk.id}>
              <td>
                <ColorBox
                  key={risk.color}
                  label={`Colour of ${risk.name}`}
                  disabled={off}
                  value={risk.color}
                  onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'color', value })}
                />
              </td>
              <td>
                <Field
                  label="Rank name"
                  disabled={off}
                  value={risk.name}
                  onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'name', value })}
                />
              </td>
              <td>
                <Field
                  label={`Required action for ${risk.name}`}
                  disabled={off}
                  value={risk.action}
                  onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'action', value })}
                />
              </td>
              <td>
                <Button
                  size="sm"
                  kind="ghost"
                  disabled={off || matrix.risks.length <= 2}
                  onClick={() => change({ change: 'removeRisk', id: risk.id })}
                >
                  Remove
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button
        size="sm"
        kind="tertiary"
        disabled={off || matrix.risks.length >= 8}
        onClick={() => change({ change: 'addRisk' })}
      >
        Add rank
      </Button>

      <div className="pair">
        <Names
          title="Consequence categories"
          hint="Each cause gets a severity for each of these."
          add="Add category"
          list="categories"
          matrix={matrix}
          change={change}
          remove={remove}
          max={8}
        />
        <Names
          title="When risk is rated"
          hint="Each of these is a column on the worksheet."
          add="Add rating column"
          list="stages"
          matrix={matrix}
          change={change}
          remove={remove}
          max={4}
        />
      </div>

      <h2>What each severity level means</h2>
      <table className="list">
        <thead>
          <tr>
            <th className="narrow">Level</th>
            {matrix.categories.map((c) => (
              <th key={c.id}>{c.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.severities.map((level) => (
            <tr key={level.id}>
              <th scope="row">
                {level.code} {level.name}
              </th>
              {matrix.categories.map((c) => (
                <td key={c.id}>
                  <Field
                    label={`${level.name} for ${c.name}`}
                    placeholder="Describe"
                    disabled={off}
                    value={level.byCategory[c.id] ?? ''}
                    onCommit={(value) => change(setLevel('severity', level, { name: 'category', id: c.id }, value))}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <h2>What each frequency level means</h2>
      <table className="list">
        <thead>
          <tr>
            <th className="narrow">Level</th>
            <th className="wide">Description</th>
            <th>Events per year</th>
          </tr>
        </thead>
        <tbody>
          {matrix.likelihoods.map((level) => (
            <tr key={level.id}>
              <th scope="row">
                {level.code} {level.name}
              </th>
              <td>
                <Field
                  label={`Description of ${level.name}`}
                  placeholder="Describe"
                  disabled={off}
                  value={level.description}
                  onCommit={(value) => change(setLevel('likelihood', level, { name: 'description' }, value))}
                />
              </td>
              <td>
                <Field
                  label={`Events per year for ${level.name}`}
                  placeholder="Such as 0.01"
                  disabled={off}
                  value={level.perYear === null ? '' : String(level.perYear)}
                  onCommit={(value) => change(setLevel('likelihood', level, { name: 'perYear' }, value))}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Modal
        open={question !== null}
        modalHeading={question?.heading ?? ''}
        primaryButtonText={question?.load ? 'Choose a file' : 'Yes'}
        secondaryButtonText="Cancel"
        onRequestClose={() => setQuestion(null)}
        onRequestSubmit={() => {
          if (question?.edit) change(question.edit);
          else if (question?.load) files.loadMatrix();
          setQuestion(null);
        }}
      >
        <p>{question?.body}</p>
      </Modal>
    </div>
  );
}

/** The computer's own colour chooser. It saves when the chooser closes, not on every step of a drag. */
function ColorBox({ label, value, disabled, onCommit }: ColorProps) {
  const box = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  // React's onChange fires all through a drag. The browser's own "change" fires once, at the end.
  useEffect(() => {
    const input = box.current!;
    const save = () => input.value !== value && commit.current(input.value);
    input.addEventListener('change', save);
    return () => input.removeEventListener('change', save);
  }, [value]);
  return <input ref={box} type="color" aria-label={label} title={label} disabled={disabled} defaultValue={value} />;
}
type ColorProps = { label: string; value: string; disabled: boolean; onCommit: (value: string) => void };

/** What the screen calls each scale. */
const AXIS_NAME: Record<Axis, string> = { severity: 'severity', likelihood: 'frequency' };

const setLevel = (axis: Axis, level: Level, field: LevelField, value: string): MatrixEdit => ({
  change: 'setLevel',
  axis,
  id: level.id,
  field,
  value,
});

type PartProps = {
  matrix: Matrix;
  change: (edit: MatrixEdit) => void;
  remove: (edit: MatrixEdit, name: string, uses: (key: string, value: string) => boolean) => void;
};

/** The matrix itself: level names round the edge, one drop-down in each square. */
function Grid({ matrix, change, remove }: PartProps) {
  const off = matrix.locked;
  const rowAxis: Axis = matrix.severityOnRows ? 'severity' : 'likelihood';
  const columnAxis: Axis = matrix.severityOnRows ? 'likelihood' : 'severity';
  const levels = (axis: Axis) => (axis === 'severity' ? matrix.severities : matrix.likelihoods);
  const rows = [...levels(rowAxis)].reverse(); // the worst or most frequent at the top
  const columns = levels(columnAxis);

  const header = (axis: Axis, level: Level) => (
    <div className="level">
      <div>
        <Field
          className="code"
          label={`Code of ${AXIS_NAME[axis]} level ${level.name}`}
          disabled={off}
          value={level.code}
          onCommit={(value) => change(setLevel(axis, level, { name: 'code' }, value))}
        />
        <Field
          label={`Name of ${AXIS_NAME[axis]} level ${level.code}`}
          disabled={off}
          value={level.name}
          onCommit={(value) => change(setLevel(axis, level, { name: 'name' }, value))}
        />
      </div>
      <button
        className="remove"
        disabled={off || levels(axis).length <= 2}
        onClick={() =>
          remove({ change: 'removeLevel', axis, id: level.id }, `${AXIS_NAME[axis]} level ${level.name}`, (_, v) => v === level.id)
        }
        aria-label={`Remove ${AXIS_NAME[axis]} level ${level.name}`}
      >
        Remove
      </button>
    </div>
  );

  const add = (axis: Axis) => (
    <Button
      size="sm"
      kind="tertiary"
      disabled={off || levels(axis).length >= 10}
      onClick={() => change({ change: 'addLevel', axis })}
    >
      Add {AXIS_NAME[axis]} level
    </Button>
  );

  return (
    <>
      <div className="grid-scroll">
        <table className="grid">
          <caption>
            {rowAxis === 'likelihood' ? 'Frequency down, severity across' : 'Severity down, frequency across'}
          </caption>
          <thead>
            <tr>
              <th />
              {columns.map((level) => (
                <th scope="col" key={level.id}>
                  {header(columnAxis, level)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">{header(rowAxis, row)}</th>
                {columns.map((column) => {
                  const [likelihood, severity] = matrix.severityOnRows ? [column, row] : [row, column];
                  const l = matrix.likelihoods.indexOf(likelihood);
                  const s = matrix.severities.indexOf(severity);
                  const risk = matrix.risks.find((r) => r.id === matrix.cells[l]?.[s]);
                  return (
                    <td key={column.id} style={risk && { background: risk.color }}>
                      <select
                        style={risk && { color: textOn(risk.color) }}
                        aria-label={`Rank for ${severity.name} and ${likelihood.name}`}
                        disabled={off}
                        value={risk?.id ?? ''}
                        onChange={(e) =>
                          change({
                            change: 'setCell',
                            likelihood: likelihood.id,
                            severity: severity.id,
                            risk: e.target.value,
                          })
                        }
                      >
                        {matrix.risks.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="adds">
        {add(rowAxis)}
        {add(columnAxis)}
      </div>
    </>
  );
}

/** The two short lists: consequence categories and rating columns. */
function Names({
  title,
  hint,
  add,
  list,
  max,
  matrix,
  change,
  remove,
}: PartProps & { title: string; hint: string; add: string; list: NameList; max: number }) {
  const off = matrix.locked;
  const names = matrix[list];
  const uses = (id: string) => (key: string) =>
    list === 'categories' ? key.endsWith(`.s.${id}`) : key.startsWith(`risk.${id}.`);
  return (
    <section>
      <h2>{title}</h2>
      <p className="hint">{hint}</p>
      {names.map((entry) => (
        <div className="named" key={entry.id}>
          <Field
            label={`${title}: name`}
            disabled={off}
            value={entry.name}
            onCommit={(name) => change({ change: 'setName', list, id: entry.id, name })}
          />
          <Button
            size="sm"
            kind="ghost"
            disabled={off || names.length <= 1}
            onClick={() => remove({ change: 'removeName', list, id: entry.id }, entry.name, uses(entry.id))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        kind="tertiary"
        disabled={off || names.length >= max}
        onClick={() => change({ change: 'addName', list })}
      >
        {add}
      </Button>
    </section>
  );
}
