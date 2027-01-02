// Study setup, "Risk matrix": the grid as the team draws it, edited in place.
// Every change is sent on its own and saved at once, so Undo works here too.
import { SettingsCard, SettingsExpander, SettingsGroup } from '../shared/SettingsCard';
import { count } from './setup-summary';
import { Button, Dialog } from '../shared/ui';
import { useEffect, useRef, useState } from 'react';
import { Field } from '../shared/Field';
import type { Entries } from '../study/model';
import {
  matrixOf,
  rankRequiresLopa,
  rankRequiresOwnerDueDate,
  rankRequiresRecommendation,
  ratingsAt,
  textOn,
  type Axis,
  type Level,
  type LevelField,
  type Matrix,
  type MatrixEdit,
  type NameList,
} from '../study/risk';
import type { SetupProps } from './Setup';

/** A change that would leave some causes unrated, waiting for a yes. */
type Question = { heading: string; body: string; edit: MatrixEdit; yes?: string };

/** How many causes are rated using something that passes `uses`. */
function ratedWith(entries: Entries, uses: (key: string, value: string) => boolean): number {
  return [...entries.values()].filter(
    (e) => e.kind === 'scenario' && Object.entries(e.values).some(([k, v]) => k.startsWith('risk.') && uses(k, v)),
  ).length;
}

/** What to say before a whole new matrix takes the place of this one. */
export function replacesMatrix(entries: Entries): string {
  const count = ratedWith(entries, () => true);
  return (
    'This replaces the severity levels, frequency levels, risk ranks and grid. Undo brings them back.' +
    (count ? ` ${causes(count)} rated; check those ratings afterwards.` : '')
  );
}

const causes = (count: number) => (count === 1 ? '1 cause is' : `${count} causes are`);

export function MatrixEditor({ entries, send, onTab }: SetupProps) {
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

  /** A rating column takes its ratings with it, so it always asks. */
  const removeColumn = (edit: MatrixEdit, name: string) => {
    const lost = edit.change === 'removeName' ? ratingsAt(entries, edit.id) : 0;
    setQuestion({
      heading: `Remove the rating column “${name}”?`,
      body: `${lost === 0 ? 'No ratings will be lost.' : `${lost} ${lost === 1 ? 'rating' : 'ratings'} in it will be deleted too.`} Undo brings it back.`,
      edit,
      yes: 'Remove column',
    });
  };

  const replace = (heading: string, edit: MatrixEdit) => setQuestion({ heading, body: replacesMatrix(entries), edit });

  const named = (list: { name: string }[]) => list.map((entry) => entry.name).join(', ');

  return (
    <div className="matrix">
      <SettingsGroup title="Start here">
        <SettingsCard
          title="Start from a ready-made matrix"
          about="Replaces the levels, ranks and grid. You are asked first. To carry a matrix to or from another study, use Save or load."
        >
          {(['3x3', '4x4', '5x5'] as const).map((template) => (
            <Button
              key={template}
              disabled={off}
              onClick={() =>
                replace(`Start again from a ${template.replace('x', '×')} matrix?`, { change: 'useTemplate', template })
              }
            >
              {template.replace('x', ' × ')}
            </Button>
          ))}
          <Button kind="subtle" onClick={() => onTab?.('file')}>
            Save or load
          </Button>
        </SettingsCard>
        <SettingsCard title="Lock the matrix" about="Stops it being changed by accident during a meeting.">
          <label className="check">
            <input
              type="checkbox"
              checked={matrix.locked}
              onChange={(e) => change({ change: 'setLocked', locked: e.target.checked })}
            />
            Lock against changes
          </label>
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="The matrix">
        <SettingsExpander
          title="Severity and frequency grid"
          about="Name the levels round the edge and pick the rank in each square."
          state={`${matrix.severities.length} × ${matrix.likelihoods.length}`}
          open
        >
          <Button
            disabled={off}
            onClick={() => change({ change: 'setSeverityOnRows', on_rows: !matrix.severityOnRows })}
          >
            Swap rows and columns
          </Button>
          <Grid matrix={matrix} change={change} remove={remove} />
        </SettingsExpander>
        {matrix.examples && (
          <SettingsCard
            title="The definitions below are examples"
            about="Change the words to match your company’s criteria before you rate with them. Then press the button to take this note away."
          >
            <Button disabled={off} onClick={() => change({ change: 'setExamples', on: false })}>
              These are our definitions
            </Button>
          </SettingsCard>
        )}
        <SettingsExpander
          title="Severity levels"
          about="What each level means for each consequence category."
          state={count(matrix.severities.length, 'level')}
          open
        >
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
        </SettingsExpander>
        <SettingsExpander
          title="Frequency levels"
          about="What each level means, and how often it is per year."
          state={count(matrix.likelihoods.length, 'level')}
          open
        >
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
        </SettingsExpander>
        <SettingsExpander
          title="Risk ranks"
          about="Lowest first. A cause takes the highest rank of any category. Quality checks and registers follow the requirements ticked here."
          state={count(matrix.risks.length, 'rank')}
          open
        >
          <div className="list-scroll">
          <table className="list ranks">
            <thead>
              <tr>
                <th className="narrow">Colour</th>
                <th className="rank-name">Name</th>
                <th className="rank-action">What the company requires</th>
                <th className="rank-check" title="Quality checks require a recommendation (or LOPA) for this rank">Needs rec</th>
                <th className="rank-check" title="Quality checks require a linked LOPA sheet for this rank">Needs LOPA</th>
                <th className="rank-check" title="Recommendations at this rank require an owner and due date">Owner / Due</th>
                <th className="rank-days" title="Suggested due-date window in days for recommendations at this rank">Target days</th>
                <th className="narrow" />
              </tr>
            </thead>
            <tbody>
              {matrix.risks.map((risk) => {
                const reqRec = rankRequiresRecommendation(matrix, risk);
                const reqLopa = rankRequiresLopa(risk);
                const reqOwner = rankRequiresOwnerDueDate(matrix, risk);
                return (
                  <tr key={risk.id} data-risk-id={risk.id}>
                    <td>
                      <ColorBox
                        key={risk.color}
                        label={`Colour of ${risk.name}`}
                        disabled={off}
                        value={risk.color}
                        onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'color', value })}
                      />
                    </td>
                    <td className="rank-name">
                      <Field
                        className="rank-name-input"
                        label="Rank name"
                        disabled={off}
                        value={risk.name}
                        onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'name', value })}
                      />
                    </td>
                    <td className="rank-action">
                      <Field
                        label={`Required action for ${risk.name}`}
                        disabled={off}
                        value={risk.action}
                        onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'action', value })}
                      />
                    </td>
                    <td className="rank-check">
                      <input
                        type="checkbox"
                        aria-label={`Requires recommendation for ${risk.name}`}
                        disabled={off}
                        checked={reqRec}
                        onChange={(e) =>
                          change({ change: 'setRisk', id: risk.id, field: 'requiresRecommendation', value: String(e.target.checked) })
                        }
                      />
                    </td>
                    <td className="rank-check">
                      <input
                        type="checkbox"
                        aria-label={`Requires LOPA for ${risk.name}`}
                        disabled={off}
                        checked={reqLopa}
                        onChange={(e) =>
                          change({ change: 'setRisk', id: risk.id, field: 'requiresLopa', value: String(e.target.checked) })
                        }
                      />
                    </td>
                    <td className="rank-check">
                      <input
                        type="checkbox"
                        aria-label={`Requires owner and due date for ${risk.name}`}
                        disabled={off}
                        checked={reqOwner}
                        onChange={(e) =>
                          change({ change: 'setRisk', id: risk.id, field: 'requiresOwnerDueDate', value: String(e.target.checked) })
                        }
                      />
                    </td>
                    <td className="rank-days">
                      <Field
                        className="rank-days-input"
                        label={`Target due days for ${risk.name}`}
                        placeholder="—"
                        disabled={off}
                        value={risk.suggestedDueDays ? String(risk.suggestedDueDays) : ''}
                        onCommit={(value) => change({ change: 'setRisk', id: risk.id, field: 'suggestedDueDays', value })}
                      />
                    </td>
                    <td className="narrow">
                      <Button
                        kind="subtle"
                        disabled={off || matrix.risks.length <= 2}
                        onClick={() => change({ change: 'removeRisk', id: risk.id })}
                      >
                        Remove
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          <Button disabled={off || matrix.risks.length >= 8} onClick={() => change({ change: 'addRisk' })}>
            Add rank
          </Button>
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="What gets rated">
        <SettingsExpander
          title="Consequence categories"
          about="Each cause gets a severity for each of these."
          state={named(matrix.categories)}
        >
          <Names
            title="Consequence categories"
            add="Add category"
            list="categories"
            matrix={matrix}
            change={change}
            remove={remove}
            max={8}
          />
        </SettingsExpander>
        <SettingsExpander
          title="When risk is rated"
          about="Each of these is a column on the worksheet."
          state={named(matrix.stages)}
        >
          <Names
            title="When risk is rated"
            add="Add rating column"
            list="stages"
            matrix={matrix}
            change={change}
            remove={removeColumn}
            max={4}
          />
        </SettingsExpander>
      </SettingsGroup>

      {question && (
        <Dialog
          title={question.heading}
          primaryText={question.yes ?? 'Yes'}
          secondaryText="Cancel"
          secondaryFirst
          onClose={() => setQuestion(null)}
          onSecondary={() => setQuestion(null)}
          onPrimary={() => {
            change(question.edit);
            setQuestion(null);
          }}
        >
          <p>{question.body}</p>
        </Dialog>
      )}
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
      <Field
        className="code"
        label={`Code of ${AXIS_NAME[axis]} level ${level.name}`}
        disabled={off}
        value={level.code}
        onCommit={(value) => change(setLevel(axis, level, { name: 'code' }, value))}
      />
      <button
        className="remove"
        disabled={off || levels(axis).length <= 2}
        onClick={() =>
          remove(
            { change: 'removeLevel', axis, id: level.id },
            `${AXIS_NAME[axis]} level ${level.name}`,
            (_, v) => v === level.id,
          )
        }
        aria-label={`Remove ${AXIS_NAME[axis]} level ${level.name}`}
      >
        Remove
      </button>
      <Field
        label={`Name of ${AXIS_NAME[axis]} level ${level.code}`}
        disabled={off}
        value={level.name}
        onCommit={(value) => change(setLevel(axis, level, { name: 'name' }, value))}
      />
    </div>
  );

  const add = (axis: Axis) => (
    <Button
      kind="secondary"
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
                    <td key={column.id} style={risk && { background: risk.color, color: textOn(risk.color) }}>
                      <div className="grid-cell">
                        <span className="cell-code" aria-hidden="true">
                          {severity.code}
                          {likelihood.code}
                        </span>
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
                      </div>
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
  add,
  list,
  max,
  matrix,
  change,
  remove,
}: PartProps & { title: string; add: string; list: NameList; max: number }) {
  const off = matrix.locked;
  const names = matrix[list];
  const wrapRef = useRef<HTMLDivElement>(null);
  const pendingLenRef = useRef<number | null>(null);

  useEffect(() => {
    if (pendingLenRef.current !== null && names.length > pendingLenRef.current) {
      pendingLenRef.current = null;
      const inputs = wrapRef.current?.querySelectorAll<HTMLInputElement>('input.field');
      const last = inputs?.[inputs.length - 1];
      if (last) {
        last.focus();
        last.select();
      }
    }
  }, [names.length]);

  const uses = (id: string) => (key: string) =>
    list === 'categories' ? key.endsWith(`.s.${id}`) : key.startsWith(`risk.${id}.`);
  return (
    <div ref={wrapRef}>
      {names.map((entry) => (
        <div className="named" key={entry.id}>
          <Field
            label={`${title}: name`}
            disabled={off}
            value={entry.name}
            onCommit={(name) => change({ change: 'setName', list, id: entry.id, name })}
          />
          <Button
            kind="subtle"
            disabled={off || names.length <= 1}
            onClick={() => remove({ change: 'removeName', list, id: entry.id }, entry.name, uses(entry.id))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        kind="secondary"
        disabled={off || names.length >= max}
        onClick={() => {
          pendingLenRef.current = names.length;
          change({ change: 'addName', list });
        }}
      >
        {add}
      </Button>
    </div>
  );
}
