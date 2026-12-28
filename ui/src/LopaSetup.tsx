// The LOPA tab of Study setup: the team's own targets, usual values, checks, names and boxes.
import { Button } from '@carbon/react';
import type { Action } from './api';
import { ColumnEditor } from './ColumnEditor';
import { valueKey } from './hazop';
import { formatNumber, setupOf, sheetsOf, targetFor, type Library, type LopaEdit } from './lopa';
import type { Entries } from './model';
import { matrixOf } from './risk';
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

  return (
    <div className="lopa-setup">
      <p className="hint">
        These choices are saved in this study. The values here are common examples: replace them with your company's
        own.
      </p>

      <section>
        <h2>Target frequency for each severity</h2>
        <p className="hint">The most often each consequence may happen, per year. Leave empty for the default.</p>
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
      </section>

      {LIBRARIES.map(({ list, title, value }) => (
        <section key={list}>
          <h2>{title}</h2>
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
                    <Button
                      size="sm"
                      kind="danger--ghost"
                      onClick={() => change({ change: 'removeRow', list, id: row.id })}
                    >
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button size="sm" kind="tertiary" onClick={() => change({ change: 'addRow', list })}>
            Add a row
          </Button>
        </section>
      ))}

      <section>
        <h2>Checks before a layer counts</h2>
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
                  <Button
                    size="sm"
                    kind="danger--ghost"
                    onClick={() => change({ change: 'removeCheck', id: check.id })}
                  >
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button size="sm" kind="tertiary" onClick={() => change({ change: 'addCheck' })}>
          Add a check
        </Button>
      </section>

      <section>
        <h2>Parts of the sheet</h2>
        <label className="tick">
          <input
            type="checkbox"
            checked={setup.showModifiers}
            onChange={(e) => change({ change: 'setShowModifiers', on: e.target.checked })}
          />
          Use conditional modifiers
        </label>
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
      </section>

      <section>
        <h2>Our own boxes on every sheet</h2>
        <ColumnEditor
          columns={setup.columns}
          onChange={(columns) => change({ change: 'setColumns', columns })}
          used={(column) => sheets.filter((sheet) => sheet.values[valueKey(column)]).length}
        />
      </section>
    </div>
  );
}

export const lopaTab = { id: 'lopa', name: 'LOPA', Tab: LopaSetup };
