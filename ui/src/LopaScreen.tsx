// The LOPA screen: the study's sheets on the left, and on the right one sheet laid
// out in the order of the sum, with the answer always in view at the top.
import { Button } from '@carbon/react';
import type { Action } from './api';
import { Cell } from './Cell';
import { valueKey } from './hazop';
import {
  asChance,
  asFrequency,
  causeOf,
  formatNumber,
  KEY,
  layerInput,
  notCounted,
  rowsOf,
  setupOf,
  shortAnswer,
  summarize,
  unlisted,
  type LibraryRow,
  type LopaInput,
  type LopaSetup,
  type Verdict,
} from './lopa';
import type { Draft, Entries, Entry, Index, Patch } from './model';
import { matrixOf } from './risk';
import './lopa.scss';

type Props = {
  entries: Entries;
  index: Index;
  sheetId: string;
  restored: Draft | null;
  send: (action: Action, after?: (patch: Patch) => void) => void;
  onSheet: (id: string) => void;
  /** Keeps a safety copy of what is being typed. */
  onDraft: (sheet: string, cell: string, text: string | null) => void;
  /** Puts the cursor in a cell once it is on screen. */
  focus: (cell: string) => void;
  onCause: (node: string, deviation: string) => void;
  onSetup: () => void;
};

export function Lopa(props: Props) {
  const { entries, index, send } = props;
  const setup = setupOf(entries);
  const sheets = summarize(entries, index);
  const current = sheets.find((s) => s.sheet.id === props.sheetId) ?? sheets[0];
  const started = new Set(sheets.map((s) => s.sheet.values[KEY.from]));
  const met = sheets.filter((s) => s.verdict.state === 'met').length;

  const add = (from: string | null) =>
    send({ do: 'addLopa', from }, (patch) => {
      const added = patch.changes.find((c) => !c.before && c.after?.kind === 'lopa')?.after;
      if (!added) return;
      props.onSheet(added.id);
      props.focus(`${added.id}:${from ? KEY.frequency : 'text'}`);
    });

  const causes = index.nodes.flatMap((node) =>
    index.childrenOf(node.id).flatMap((deviation) =>
      index.childrenOf(deviation.id).map((cause) => ({
        id: cause.id,
        label: `${node.text} › ${deviation.text}: ${cause.text || '(no cause written)'}`,
      })),
    ),
  );

  return (
    <div className="body">
      <nav aria-label="LOPA sheets">
        <div className="lopa-new">
          <Button size="sm" onClick={() => add(null)}>
            New LOPA sheet
          </Button>
          <label>
            Or start from a HAZOP cause
            <select value="" disabled={!causes.length} onChange={(e) => e.target.value && add(e.target.value)}>
              <option value="">{causes.length ? 'Choose a cause…' : 'No causes written yet'}</option>
              {causes.map((cause) => (
                <option key={cause.id} value={cause.id}>
                  {cause.label}
                  {started.has(cause.id) ? ' (has a sheet)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <h2>Sheets{sheets.length > 0 && `: ${met} of ${sheets.length} meet target`}</h2>
        {sheets.map(({ sheet, verdict }) => (
          <button
            key={sheet.id}
            className="lopa-link"
            aria-current={sheet.id === current?.sheet.id || undefined}
            onClick={() => props.onSheet(sheet.id)}
          >
            {sheet.text || '(untitled)'}
            <span className={verdict.state}>{shortAnswer(verdict)}</span>
          </button>
        ))}
        <div className="lopa-new">
          <Button size="sm" kind="tertiary" onClick={props.onSetup}>
            LOPA setup
          </Button>
        </div>
      </nav>
      <main className="lopa">
        {current ? (
          <SheetView
            key={current.sheet.id}
            {...props}
            setup={setup}
            sheet={current.sheet}
            input={current.input}
            verdict={current.verdict}
            first={current === sheets[0]}
            last={current === sheets[sheets.length - 1]}
          />
        ) : (
          <div className="lopa-empty">
            <h1>Layer of Protection Analysis</h1>
            <p>
              A LOPA sheet checks one serious consequence: how often its cause happens, what stands in the way, and
              whether that is enough.
            </p>
            <p>Start a blank sheet, or choose a HAZOP cause on the left to carry its words and safeguards over.</p>
            <Button onClick={() => add(null)}>New LOPA sheet</Button>
          </div>
        )}
      </main>
    </div>
  );
}

type SheetProps = Props & {
  setup: LopaSetup;
  sheet: Entry;
  input: LopaInput;
  verdict: Verdict;
  first: boolean;
  last: boolean;
};

function SheetView(props: SheetProps) {
  const { entries, index, setup, sheet, input, verdict, send } = props;
  const matrix = matrixOf(entries);
  const modifiers = rowsOf(index, sheet.id, 'modifier');
  const layers = rowsOf(index, sheet.id, 'layer');
  const from = causeOf(entries, sheet);
  const missing = unlisted(entries, index, sheet);
  const severity = matrix.severities.find((s) => s.id === sheet.values[KEY.severity]);
  const setValues = (id: string, values: Record<string, string>) => send({ do: 'setValues', id, values });

  /** One typed box. It is saved on Enter or on leaving, with the same safety copy as the worksheet. */
  const field = (cell: string, label: string, value: string, commit: (text: string) => void, problem?: string) => {
    return (
      <>
        <Cell
          key={cell}
          cell={cell}
          label={label}
          value={value}
          restored={props.restored?.cell === cell ? props.restored.text : undefined}
          onCommit={commit}
          onDraft={(c, text) => props.onDraft(sheet.id, c, text)}
          onFocusText={() => {}}
        />
        {problem && <p className="problem">{problem}</p>}
      </>
    );
  };
  const text = (entry: Entry, label: string, part: 'text' | 'detail' = 'text') =>
    field(`${entry.id}:${part}`, label, entry[part], (value) =>
      send({ do: 'setText', id: entry.id, field: part, value }),
    );
  const number = (entry: Entry, key: string, label: string, valid: (text: string) => number | null) => {
    const value = entry.values[key] ?? '';
    const problem = value && valid(value) === null ? problemWith(valid) : undefined;
    return field(`${entry.id}:${key}`, label, value, (next) => setValues(entry.id, { [key]: next }), problem);
  };

  const addRow = (kind: 'layer' | 'modifier', name: string, values: Record<string, string>) =>
    send({ do: 'addLopaRow', lopa: sheet.id, kind, name, values }, (patch) => {
      const added = patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;
      if (added) props.focus(`${added.id}:${name ? (kind === 'layer' ? KEY.pfd : KEY.chance) : 'text'}`);
    });

  const picker = (label: string, rows: LibraryRow[], blank: string, pick: (row: LibraryRow | null) => void) => (
    <select
      className="usual"
      aria-label={label}
      value=""
      onChange={(e) => e.target.value && pick(rows.find((r) => r.id === e.target.value) ?? null)}
    >
      <option value="">{label}…</option>
      {rows.map((row) => (
        <option key={row.id} value={row.id}>
          {row.name}
          {row.value === null ? '' : ` (${formatNumber(row.value)})`}
        </option>
      ))}
      <option value="blank">{blank}</option>
    </select>
  );

  const stored = (value: number | null) => (value === null ? '' : String(value));

  /** Layers and modifiers share one order, so a move jumps to the neighbour of the same kind. */
  const move = (rows: Entry[], at: number, by: number) => {
    const all = index.childrenOf(sheet.id);
    send({ do: 'move', id: rows[at].id, by: all.indexOf(rows[at + by]) - all.indexOf(rows[at]) });
  };
  const rowButtons = (rows: Entry[], at: number) => (
    <div className="row-buttons">
      <Button size="sm" kind="ghost" disabled={at === 0} onClick={() => move(rows, at, -1)}>
        Up
      </Button>
      <Button size="sm" kind="ghost" disabled={at === rows.length - 1} onClick={() => move(rows, at, 1)}>
        Down
      </Button>
      <Button size="sm" kind="danger--ghost" onClick={() => send({ do: 'delete', id: rows[at].id })}>
        Remove
      </Button>
    </div>
  );

  return (
    <>
      <Answer verdict={verdict} input={input} setup={setup} />

      <section className="lopa-title">
        <label>Sheet title {text(sheet, 'Sheet title')}</label>
        {from && (
          <p className="from">
            From HAZOP: {from.node.text} › {from.deviation.text}.{' '}
            {from.cause.text !== (sheet.values[KEY.event] ?? '') && `The cause now reads “${from.cause.text}”. `}
            <Button size="sm" kind="ghost" onClick={() => props.onCause(from.node.id, from.deviation.id)}>
              Go to the cause
            </Button>
          </p>
        )}
      </section>

      <section>
        <h2>Consequence</h2>
        <div className="fields">
          <label className="wide">What could happen {text(sheet, 'What could happen', 'detail')}</label>
          <label>
            Severity
            <select
              value={severity?.id ?? ''}
              onChange={(e) => setValues(sheet.id, { [KEY.severity]: e.target.value })}
            >
              <option value="">Choose…</option>
              {matrix.severities.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} {s.name}
                </option>
              ))}
            </select>
          </label>
          <div className="readout">
            Target
            <strong>{input.target === null ? '—' : `${formatNumber(input.target)} per year`}</strong>
          </div>
        </div>
        {severity?.description && <p className="hint">{severity.description}</p>}
      </section>

      <section>
        <h2>Initiating event</h2>
        <div className="fields">
          <label className="wide">
            What starts it
            {field(`${sheet.id}:${KEY.event}`, 'What starts it', sheet.values[KEY.event] ?? '', (value) =>
              setValues(sheet.id, { [KEY.event]: value }),
            )}
          </label>
          <label>How often, per year {number(sheet, KEY.frequency, 'How often, per year', asFrequency)}</label>
          {picker('Use a usual value', setup.events, 'Type my own', (row) => {
            if (!row) return props.focus(`${sheet.id}:${KEY.event}`);
            setValues(sheet.id, { [KEY.event]: row.name, [KEY.frequency]: stored(row.value) });
          })}
        </div>
      </section>

      {setup.showModifiers && (
        <section>
          <h2>{setup.names.modifiers}</h2>
          {modifiers.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>What has to be true</th>
                  <th className="short">Chance (0 to 1)</th>
                  <th className="actions">Change</th>
                </tr>
              </thead>
              <tbody>
                {modifiers.map((modifier, i) => (
                  <tr key={modifier.id}>
                    <td>{text(modifier, 'Modifier')}</td>
                    <td>{number(modifier, KEY.chance, 'Chance', asChance)}</td>
                    <td>{rowButtons(modifiers, i)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="hint">None. Add one only if the harm needs something else to be true as well.</p>
          )}
          {picker('Add a modifier', setup.modifiers, 'A blank one', (row) =>
            addRow('modifier', row?.name ?? '', row ? { [KEY.chance]: stored(row.value) } : {}),
          )}
        </section>
      )}

      <section>
        <h2>
          {setup.names.layers}
          {layers.length > 0 &&
            `: ${layers.filter((l) => !notCounted(layerInput(l, setup), setup)).length} of ${layers.length} counted`}
        </h2>
        {missing.length > 0 && (
          <div className="notice">
            <span>
              The HAZOP cause has {missing.length} safeguard(s) not listed here: {missing.map((m) => m.text).join('; ')}
            </span>
            <Button
              size="sm"
              kind="tertiary"
              onClick={() =>
                missing.forEach((item) =>
                  send({
                    do: 'addLopaRow',
                    lopa: sheet.id,
                    kind: 'layer',
                    name: item.text,
                    values: { [KEY.from]: item.id },
                  }),
                )
              }
            >
              List them
            </Button>
          </div>
        )}
        {layers.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>Layer</th>
                <th className="short">PFD (0 to 1)</th>
                {setup.requireChecks && setup.checks.length > 0 && <th>Checks</th>}
                <th>Counted?</th>
                <th className="actions">Change</th>
              </tr>
            </thead>
            <tbody>
              {layers.map((layer, i) => {
                const why = notCounted(layerInput(layer, setup), setup);
                return (
                  <tr key={layer.id} className={why ? 'uncounted' : undefined}>
                    <td>{text(layer, 'Layer')}</td>
                    <td>{number(layer, KEY.pfd, 'PFD', asChance)}</td>
                    {setup.requireChecks && setup.checks.length > 0 && (
                      <td className="checks">
                        {setup.checks.map((check) => (
                          <label key={check.id}>
                            <input
                              type="checkbox"
                              checked={Boolean(layer.values[KEY.check(check.id)])}
                              onChange={(e) =>
                                setValues(layer.id, { [KEY.check(check.id)]: e.target.checked ? 'yes' : '' })
                              }
                            />
                            {check.name}
                          </label>
                        ))}
                      </td>
                    )}
                    <td>
                      {why ? (
                        <span className="no">
                          No<small>{why}</small>
                        </span>
                      ) : (
                        <span className="yes">Yes</span>
                      )}
                    </td>
                    <td>{rowButtons(layers, i)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="hint">None yet. Without one, the initiating event goes straight to the consequence.</p>
        )}
        {picker('Add a layer', setup.layers, 'A blank one', (row) =>
          addRow('layer', row?.name ?? '', row ? { [KEY.pfd]: stored(row.value) } : {}),
        )}
      </section>

      <section>
        <h2>Our own boxes</h2>
        {setup.columns.some((c) => !c.hidden) ? (
          <div className="fields">
            {setup.columns
              .filter((c) => !c.hidden)
              .map((column) => (
                <label key={column.id} className={column.width === 'wide' ? 'wide' : undefined}>
                  {column.name}
                  {column.type === 'list' ? (
                    <select
                      value={sheet.values[valueKey(column.id)] ?? ''}
                      onChange={(e) => setValues(sheet.id, { [valueKey(column.id)]: e.target.value })}
                    >
                      <option value="">Choose…</option>
                      {column.choices.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {choice.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    field(
                      `${sheet.id}:${valueKey(column.id)}`,
                      column.name,
                      sheet.values[valueKey(column.id)] ?? '',
                      (value) => setValues(sheet.id, { [valueKey(column.id)]: value }),
                    )
                  )}
                </label>
              ))}
          </div>
        ) : (
          <p className="hint">
            Add boxes your company wants on every sheet, such as an owner or a due date, in LOPA setup.
          </p>
        )}
      </section>

      <section className="sheet-actions">
        <Button size="sm" kind="tertiary" onClick={() => send({ do: 'copyLopa', id: sheet.id })}>
          Copy this sheet
        </Button>
        <Button
          size="sm"
          kind="ghost"
          disabled={props.first}
          onClick={() => send({ do: 'move', id: sheet.id, by: -1 })}
        >
          Move up the list
        </Button>
        <Button size="sm" kind="ghost" disabled={props.last} onClick={() => send({ do: 'move', id: sheet.id, by: 1 })}>
          Move down the list
        </Button>
        <Button size="sm" kind="danger--tertiary" onClick={() => send({ do: 'delete', id: sheet.id })}>
          Delete this sheet (Undo brings it back)
        </Button>
      </section>
    </>
  );
}

const problemWith = (valid: (text: string) => number | null) =>
  valid === asChance ? 'Type a number above 0, up to 1, such as 0.1' : 'Type a number above 0, such as 0.1 or 1e-5';

/** The result, with the sum written out so that anyone in the room can follow it. */
function Answer({ verdict, input, setup }: { verdict: Verdict; input: LopaInput; setup: LopaSetup }) {
  if (verdict.state === 'incomplete') {
    return (
      <div className="answer incomplete" role="status">
        <strong>Not finished</strong>
        <span>{verdict.reason}.</span>
      </div>
    );
  }
  const factors = [
    ...(setup.showModifiers ? input.modifiers : []).flatMap((m) =>
      asChance(m.chance) === null ? [] : [`${formatNumber(asChance(m.chance)!)} (${m.name})`],
    ),
    ...input.layers.flatMap((l) => (notCounted(l, setup) ? [] : [`${formatNumber(asChance(l.pfd)!)} (${l.name})`])),
  ];
  return (
    <div className={`answer ${verdict.state}`} role="status">
      <strong>{verdict.state === 'met' ? 'Meets the target' : shortAnswer(verdict)}</strong>
      <span>
        About {formatNumber(verdict.mitigated)} per year against a target of {formatNumber(input.target!)} per year.
      </span>
      {verdict.state === 'short' && <span>Needs: {verdict.needs}.</span>}
      {factors.length > 0 && (
        <small>
          {[`${formatNumber(asFrequency(input.frequency)!)} per year`, ...factors].join(' × ')} ={' '}
          {formatNumber(verdict.mitigated)} per year
        </small>
      )}
      {verdict.warnings.map((warning) => (
        <small key={warning} className="warning">
          Check: {warning}.
        </small>
      ))}
    </div>
  );
}
