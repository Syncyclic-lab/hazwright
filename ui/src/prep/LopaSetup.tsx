// The LOPA tab of Study setup: the team's own targets, usual values, checks, names and boxes.
import type { Action } from '../study/api';
import { ColumnEditor } from '../shared/ColumnEditor';
import { valueKey } from '../study/hazop';
import {
  formatNumber,
  frequencyWords,
  kept,
  setupOf,
  sheetsOf,
  shown,
  targetFor,
  written,
  type Library,
  type Looks,
  type LopaEdit,
  type Numbers,
} from '../study/lopa';
import type { Entries } from '../study/model';
import { matrixOf } from '../study/risk';
import { SettingsCard, SettingsExpander, SettingsGroup } from '../shared/SettingsCard';
import { columnsSummary, count } from './setup-summary';
import { Button } from '../shared/ui';
import '../shared/lopa-tables.scss';
import './lopa-setup.scss';

const LIBRARIES: { list: Library; title: string; value: string; factor: string }[] = [
  { list: 'events', title: 'Usual initiating events', value: 'Times per year', factor: 'Once in how many years' },
  { list: 'layers', title: 'Usual protection layers', value: 'PFD', factor: 'RRF' },
  { list: 'modifiers', title: 'Usual conditional modifiers', value: 'Chance', factor: 'Reduction factor' },
];

const LOOKS: { looks: Looks; example: string }[] = [
  { looks: 'plain', example: '0.0001' },
  { looks: 'power', example: '1 × 10⁻⁴' },
  { looks: 'exponent', example: '1E-4' },
];

type BoxProps = { label: string; value: string; display?: string; hint?: string; save: (v: string) => void };

/** A box that is saved on Enter or on leaving it. `display` is how it reads while nobody is typing in it. */
function Box({ label, value, display = value, hint, save }: BoxProps) {
  return (
    <input
      // A new key after each save, so the box always shows what was stored.
      key={`${value} ${display}`}
      aria-label={label}
      defaultValue={display}
      placeholder={hint}
      onFocus={(e) => {
        if (e.target.value === display) e.target.value = value;
      }}
      onBlur={(e) => {
        if (e.target.value !== value) save(e.target.value);
        else e.target.value = display;
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

export function LopaSetup({ entries, send }: { entries: Entries; send: (action: Action) => void }) {
  const setup = setupOf(entries);
  const severities = matrixOf(entries).severities;
  const change = (edit: LopaEdit) => send({ do: 'lopa', edit });
  const defaultTarget = (severity: string) => {
    const ids = severities.map((s) => s.id);
    const perYear = targetFor({ ...setup, targets: {} }, ids, severity)!;
    return setup.numbers === 'factor' ? frequencyWords(perYear, setup) : formatNumber(perYear, setup.looks);
  };
  const sheets = sheetsOf(entries);

  const targets = severities.filter((severity) => setup.targets[severity.id] !== undefined).length;
  const byFactor = setup.numbers === 'factor';
  /** A stored number as this team types it, and back. */
  const show = (value: number | null | undefined) =>
    value === null || value === undefined ? '' : shown(String(value), setup.numbers);
  const read = (value: number | null | undefined) =>
    value === null || value === undefined ? '' : written(String(value), setup);
  const keep = (typed: string) => kept(typed, setup.numbers);

  return (
    <div className="lopa-setup">
      <SettingsGroup title="Numbers">
        <SettingsCard
          title="How numbers are written"
          about="Choose before you start. Either way gives the same verdicts; only the typing and reading change."
        >
          <select
            aria-label="How numbers are written"
            value={setup.numbers}
            onChange={(e) => change({ change: 'setNumbers', numbers: e.target.value as Numbers })}
          >
            <option value="probability">Probabilities (PFD): lower is better</option>
            <option value="factor">Reduction factors (RRF): higher is better</option>
          </select>
        </SettingsCard>
        <SettingsCard
          title="Numbers look like"
          about="For small numbers on LOPA sheets, in the Room view and in reports. 0.01, 0.1 and 1 are always written out. You can type them any way you like."
        >
          <select
            aria-label="Numbers look like"
            value={setup.looks}
            onChange={(e) => change({ change: 'setLooks', looks: e.target.value as Looks })}
          >
            {LOOKS.map(({ looks, example }) => (
              <option key={looks} value={looks}>
                {example}
              </option>
            ))}
          </select>
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="Risk targets">
        <SettingsExpander
          title="Target frequency for each severity"
          about={
            byFactor
              ? 'The fewest years allowed, on average, between events. Higher is safer. Leave empty for the default.'
              : 'The most often each consequence may happen, per year. Leave empty for the default.'
          }
          state={targets ? `${targets} of ${severities.length} set by you` : 'All default'}
          open
        >
          <table>
            <thead>
              <tr>
                <th>Severity (from the risk matrix)</th>
                <th>{byFactor ? 'One event in this many years' : 'Events per year'}</th>
              </tr>
            </thead>
            <tbody>
              {severities.map((severity) => (
                <tr key={severity.id}>
                  <td>
                    {severity.code} {severity.name}
                  </td>
                  <td>
                    <Box
                      label={`Target for ${severity.name}`}
                      value={show(setup.targets[severity.id])}
                      display={read(setup.targets[severity.id])}
                      hint={`Default ${defaultTarget(severity.id)}`}
                      save={(value) => change({ change: 'setTarget', severity: severity.id, value: keep(value) })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="Usual values">
        {LIBRARIES.map(({ list, title, value: probability, factor }) => {
          const value = byFactor ? factor : probability;
          return (
            <SettingsExpander
              key={list}
              title={title}
              about="Offered when filling in a sheet. These are common examples: use your company’s own."
              state={count(setup[list].length, 'entry', 'entries')}
            >
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>{value}</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {setup[list].map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Box
                          label="Name"
                          value={row.name}
                          save={(v) => change({ change: 'setRow', list, id: row.id, field: 'name', value: v })}
                        />
                      </td>
                      <td>
                        <Box
                          label={`${value} of ${row.name}`}
                          value={show(row.value)}
                          display={read(row.value)}
                          save={(v) => change({ change: 'setRow', list, id: row.id, field: 'value', value: keep(v) })}
                        />
                      </td>
                      <td>
                        <Button kind="danger" onClick={() => change({ change: 'removeRow', list, id: row.id })}>
                          Remove
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Button onClick={() => change({ change: 'addRow', list })}>Add a row</Button>
            </SettingsExpander>
          );
        })}
      </SettingsGroup>

      <SettingsGroup title="Rules and wording">
        <SettingsExpander
          title="Checks before a layer counts"
          about="The questions a safeguard must pass to be given credit."
          state={setup.requireChecks ? `${count(setup.checks.length, 'check')}, all required` : 'Not required'}
        >
          <label className="tick">
            <input
              type="checkbox"
              checked={setup.requireChecks}
              onChange={(e) => change({ change: 'setRequireChecks', on: e.target.checked })}
            />
            A layer counts only when every check is answered Yes
          </label>
          <table>
            <tbody>
              {setup.checks.map((check) => (
                <tr key={check.id}>
                  <td>
                    <Box
                      label="Check"
                      value={check.name}
                      save={(name) => change({ change: 'setCheck', id: check.id, name })}
                    />
                  </td>
                  <td>
                    <Button kind="danger" onClick={() => change({ change: 'removeCheck', id: check.id })}>
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button onClick={() => change({ change: 'addCheck' })}>Add a check</Button>
        </SettingsExpander>

        <SettingsCard title="Conditional modifiers" about="Leave them out if your company does not use them.">
          <label className="tick">
            <input
              type="checkbox"
              checked={setup.showModifiers}
              onChange={(e) => change({ change: 'setShowModifiers', on: e.target.checked })}
            />
            Use conditional modifiers
          </label>
        </SettingsCard>

        <SettingsExpander
          title="Your own words"
          about="What your team calls the parts of a sheet."
          state={`${setup.names.layers}, ${setup.names.modifiers}`}
        >
          {(['modifiers', 'layers'] as const).map((part) => (
            <label key={part}>
              What you call {part === 'modifiers' ? 'conditional modifiers' : 'protection layers'}
              <Box
                label={`Name for ${part}`}
                value={setup.names[part]}
                save={(name) => change({ change: 'setName', part, name })}
              />
            </label>
          ))}
        </SettingsExpander>

        <SettingsExpander
          title="Our own boxes on every sheet"
          about="Such as an action owner or a review date."
          state={columnsSummary(setup.columns)}
        >
          <ColumnEditor
            columns={setup.columns}
            onChange={(columns) => change({ change: 'setColumns', columns })}
            used={(column) => sheets.filter((sheet) => sheet.values[valueKey(column)]).length}
          />
        </SettingsExpander>
      </SettingsGroup>
    </div>
  );
}

export const lopaTab = {
  id: 'lopa',
  name: 'LOPA',
  about: 'Your targets, usual values and rules for LOPA sheets.',
  Tab: LopaSetup,
};
