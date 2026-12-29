// The LOPA tab of Study setup: the team's own targets, usual values, checks, names and boxes.
import type { Action } from './api';
import { ColumnEditor } from './ColumnEditor';
import { valueKey } from './hazop';
import { formatNumber, setupOf, sheetsOf, targetFor, type Library, type LopaEdit } from './lopa';
import type { Entries } from './model';
import { matrixOf } from './risk';
import { SettingsCard, SettingsExpander, SettingsGroup } from './SettingsCard';
import { columnsSummary, count } from './setup-summary';
import { Button } from './ui';
import './lopa.scss';

const LIBRARIES: { list: Library; title: string; value: string }[] = [
  { list: 'events', title: 'Usual initiating events', value: 'Times per year' },
  { list: 'layers', title: 'Usual protection layers', value: 'PFD' },
  { list: 'modifiers', title: 'Usual conditional modifiers', value: 'Chance' },
];

/** A box that is saved on Enter or on leaving it. */
function Box({ label, value, hint, save }: { label: string; value: string; hint?: string; save: (v: string) => void }) {
  return (
    <input
      // A new key after each save, so the box always shows what was stored.
      key={value}
      aria-label={label}
      defaultValue={value}
      placeholder={hint}
      onBlur={(e) => e.target.value !== value && save(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

export function LopaSetup({ entries, send }: { entries: Entries; send: (action: Action) => void }) {
  const setup = setupOf(entries);
  const severities = matrixOf(entries).severities;
  const change = (edit: LopaEdit) => send({ do: 'lopa', edit });
  const sheets = sheetsOf(entries);

  const targets = severities.filter((severity) => setup.targets[severity.id] !== undefined).length;

  return (
    <div className="lopa-setup">
      <SettingsGroup title="Risk targets">
        <SettingsExpander
          title="Target frequency for each severity"
          about="The most often each consequence may happen, per year. Leave empty for the default."
          state={targets ? `${targets} of ${severities.length} set by you` : 'All default'}
          open
        >
          <table>
            <thead>
              <tr>
                <th>Severity (from the risk matrix)</th>
                <th>Events per year</th>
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
                      value={setup.targets[severity.id]?.toString() ?? ''}
                      hint={`Default ${formatNumber(
                        targetFor(
                          { ...setup, targets: {} },
                          severities.map((s) => s.id),
                          severity.id,
                        )!,
                      )}`}
                      save={(value) => change({ change: 'setTarget', severity: severity.id, value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="Usual values">
        {LIBRARIES.map(({ list, title, value }) => (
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
                        value={row.value?.toString() ?? ''}
                        save={(v) => change({ change: 'setRow', list, id: row.id, field: 'value', value: v })}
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
        ))}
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
            A layer counts only when every check is ticked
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
