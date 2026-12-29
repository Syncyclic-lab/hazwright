// The LOPA screen: the study's sheets on the left, and on the right one sheet laid
// out in the order of the sum. The sum and its answer are pinned at the top, so the
// whole room watches the gap change as layers are ticked (docs/lessons/22).
import { useMemo, type FocusEvent } from 'react';
import type { Action } from './api';
import { Cell } from './Cell';
import { valueKey } from './hazop';
import {
  asChance,
  asFrequency,
  causeOf,
  count,
  formatNumber,
  frequencyWords,
  KEY,
  kept,
  layerInput,
  notCounted,
  rowsOf,
  scientific,
  setupOf,
  shortAnswer,
  shown,
  silFor,
  sumOf,
  summarize,
  times,
  unlisted,
  type LibraryRow,
  type LopaInput,
  type LopaSetup,
  type Numbers,
  type Verdict,
} from './lopa';
import { Menu } from './Menu';
import type { Draft, Entries, Entry, Index, Patch } from './model';
import { matrixOf } from './risk';
import { auditLopaSheetTagIndependence, type TagCatalogEntry } from './tags';
import { Button } from './ui';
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
  tagCatalog?: TagCatalogEntry[];
  onOpenBowtieFromLopa?: (sheetId: string) => void;
};

/** "LOPA-01": the sheet's place in the list, short enough to say aloud. */
const numberOf = (at: number) => `LOPA-${String(at + 1).padStart(2, '0')}`;

export function Lopa(props: Props) {
  const { entries, index, send } = props;
  const setup = setupOf(entries);
  const sheets = useMemo(() => summarize(entries, index), [entries, index]);
  const at = Math.max(
    0,
    sheets.findIndex((s) => s.sheet.id === props.sheetId),
  );
  const current = sheets[at];
  const started = useMemo(() => new Set(sheets.map((s) => s.sheet.values[KEY.from])), [sheets]);
  const met = sheets.filter((s) => s.verdict.state === 'met').length;

  const add = (from: string | null) =>
    send({ do: 'addLopa', from }, (patch) => {
      const added = patch.changes.find((c) => !c.before && c.after?.kind === 'lopa')?.after;
      if (!added) return;
      props.onSheet(added.id);
      props.focus(`${added.id}:${from ? KEY.frequency : 'text'}`);
    });

  const causes = useMemo(
    () =>
      index.nodes.flatMap((node) =>
        index.childrenOf(node.id).flatMap((deviation) =>
          index.childrenOf(deviation.id).map((cause) => ({
            id: cause.id,
            label: `${node.text} › ${deviation.text}: ${cause.text || '(no cause written)'}`,
          })),
        ),
      ),
    [index],
  );

  return (
    <div className="body">
      <nav aria-label="LOPA sheets">
        <div className="lopa-new">
          <Button kind="primary" onClick={() => add(null)}>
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
        {sheets.map(({ sheet, verdict }, i) => (
          <button
            key={sheet.id}
            className="lopa-link"
            aria-current={sheet.id === current?.sheet.id || undefined}
            onClick={() => props.onSheet(sheet.id)}
          >
            <small>{numberOf(i)}</small>
            {sheet.text || '(untitled)'}
            <span className={`pill ${verdict.state}`}>{shortAnswer(verdict)}</span>
          </button>
        ))}
        <div className="lopa-new">
          <Button onClick={props.onSetup}>LOPA setup</Button>
        </div>
      </nav>
      <main className="lopa" onFocus={clearOfPinned}>
        {current ? (
          <SheetView
            key={current.sheet.id}
            {...props}
            setup={setup}
            sheet={current.sheet}
            input={current.input}
            verdict={current.verdict}
            number={numberOf(at)}
            first={at === 0}
            last={at === sheets.length - 1}
          />
        ) : (
          <div className="lopa-empty">
            <h1>Layer of Protection Analysis</h1>
            <p>
              A LOPA sheet checks one serious consequence: how often its cause happens, what stands in the way, and
              whether that is enough.
            </p>
            <p>Start a blank sheet, or choose a HAZOP cause on the left to carry its words and safeguards over.</p>
            <Button kind="primary" onClick={() => add(null)}>
              New LOPA sheet
            </Button>
          </div>
        )}
      </main>
    </div>
  );
}

/** Tabbing backwards can put the cursor underneath the pinned sum. This brings it out. */
function clearOfPinned({ currentTarget: main, target }: FocusEvent<HTMLElement>) {
  const pinned = main.querySelector('.lopa-pinned');
  if (!pinned || pinned.contains(target)) return;
  // The browser scrolls to the new box just after this event, so look on the next frame.
  requestAnimationFrame(() => {
    const hidden = pinned.getBoundingClientRect().bottom - target.getBoundingClientRect().top;
    if (hidden > 0) main.scrollBy(0, -hidden - 8);
  });
}

type SheetProps = Props & {
  setup: LopaSetup;
  sheet: Entry;
  input: LopaInput;
  verdict: Verdict;
  number: string;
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
  const tagWarnings = useMemo(
    () => auditLopaSheetTagIndependence(sheet, from?.cause.text ?? '', index, setup),
    [sheet, from?.cause.text, index, setup],
  );
  const severity = matrix.severities.find((s) => s.id === sheet.values[KEY.severity]);
  const setValues = (id: string, values: Record<string, string>) => send({ do: 'setValues', id, values });
  // A team that works by reduction factor types and reads the inverse of each number.
  const byFactor = setup.numbers === 'factor';
  const words = byFactor
    ? { howOften: 'Once in how many years', pfd: 'RRF', chance: 'Reduction factor' }
    : { howOften: 'How often, per year', pfd: 'PFD', chance: 'Chance' };
  /** A usual value as it is offered in a list: "0.01", "RRF 100" or "1 in 10 years". */
  const usual = (value: number | null, isEvent = false) => {
    if (value === null) return '';
    if (!byFactor) return ` (${formatNumber(value)})`;
    return ` (${isEvent ? frequencyWords(value, 'factor') : `RRF ${shown(String(value), 'factor')}`})`;
  };
  // Up to five checks get a column each. More than that would squeeze the layer's name.
  const checks = setup.requireChecks ? setup.checks : [];
  const spread = checks.length <= 5;

  /** One typed box. It is saved on Enter or on leaving, with the same safety copy as the worksheet. */
  const field = (
    cell: string,
    label: string,
    value: string,
    commit: (text: string) => void,
    problem?: string,
    allowTags = true,
  ) => {
    return (
      <>
        <Cell
          key={cell}
          cell={cell}
          label={label}
          value={value}
          restored={props.restored?.cell === cell ? props.restored.text : undefined}
          tagCatalog={allowTags ? props.tagCatalog : undefined}
          preferredNodeId={from?.node.id}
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
    const problem = value && valid(value) === null ? problemWith(valid, setup.numbers) : undefined;
    const commit = (next: string) => setValues(entry.id, { [key]: kept(next, setup.numbers) });
    return field(`${entry.id}:${key}`, label, shown(value, setup.numbers), commit, problem, false);
  };

  const addRow = (kind: 'layer' | 'modifier', name: string, values: Record<string, string>) =>
    send({ do: 'addLopaRow', lopa: sheet.id, kind, name, values }, (patch) => {
      const added = patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;
      if (added) props.focus(`${added.id}:${name ? (kind === 'layer' ? KEY.pfd : KEY.chance) : 'text'}`);
    });

  /**
   * The list under a table: the team's usual rows with their numbers, or an empty one.
   * A native list, because Windows always draws it on screen, however low the button sits.
   */
  const addList = (label: string, kind: 'layer' | 'modifier', rows: LibraryRow[], key: string) => (
    <select
      className="add"
      aria-label={label}
      value=""
      onChange={(e) => {
        const row = rows.find((r) => r.id === e.target.value);
        if (row) addRow(kind, row.name, { [key]: stored(row.value) });
        else if (e.target.value) addRow(kind, '', {});
      }}
    >
      <option value="">+ {label}</option>
      {rows.map((row) => (
        <option key={row.id} value={row.id}>
          {row.name}
          {usual(row.value)}
        </option>
      ))}
      <option value="blank">A blank one</option>
    </select>
  );

  const stored = (value: number | null) => (value === null ? '' : String(value));

  /** Layers and modifiers share one order, so a move jumps to the neighbour of the same kind. */
  const move = (rows: Entry[], at: number, by: number) => {
    const all = index.childrenOf(sheet.id);
    send({ do: 'move', id: rows[at].id, by: all.indexOf(rows[at + by]) - all.indexOf(rows[at]) });
  };
  const rowMenu = (name: string, rows: Entry[], at: number) => (
    <span className="at-end up">
      <Menu
        label="Actions"
        name={`Actions for ${name} ${at + 1}`}
        items={[
          { name: 'Move up', disabled: at === 0, run: () => move(rows, at, -1) },
          { name: 'Move down', disabled: at === rows.length - 1, run: () => move(rows, at, 1) },
          { name: 'Remove (Undo brings it back)', run: () => send({ do: 'delete', id: rows[at].id }) },
        ]}
      />
    </span>
  );

  /** One check. Its column shows Yes or No; a narrow window shows the check's name instead. */
  const tick = (layer: Entry, check: { id: string; name: string }, inColumn: boolean) => (
    <label>
      <input
        type="checkbox"
        aria-label={check.name}
        checked={Boolean(layer.values[KEY.check(check.id)])}
        onChange={(e) => setValues(layer.id, { [KEY.check(check.id)]: e.target.checked ? 'yes' : '' })}
      />
      {inColumn && <span className="word">{layer.values[KEY.check(check.id)] ? 'Yes' : 'No'}</span>}
      <span className={inColumn ? 'name in-column' : 'name'}>{check.name}</span>
    </label>
  );

  return (
    <>
      <header className="lopa-pinned answer">
        <div className="lopa-head">
          <span className="lopa-number">{props.number}</span>
          <div className="lopa-name">
            {text(sheet, 'Sheet title')}
            <p>{from ? `From HAZOP: ${from.node.text} › ${from.deviation.text}` : 'Not linked to a HAZOP cause'}</p>
          </div>
          {from && <Button onClick={() => props.onCause(from.node.id, from.deviation.id)}>Go to HAZOP cause</Button>}
          {props.onOpenBowtieFromLopa && (
            <Button
              onClick={() => props.onOpenBowtieFromLopa!(sheet.id)}
              title="Open or generate a BowTie diagram from this LOPA sheet"
            >
              BowTie
            </Button>
          )}
          <span className="at-end">
            <Menu
              label="Sheet"
              items={[
                { name: 'Copy this sheet', run: () => send({ do: 'copyLopa', id: sheet.id }) },
                {
                  name: 'Move up the list',
                  disabled: props.first,
                  run: () => send({ do: 'move', id: sheet.id, by: -1 }),
                },
                {
                  name: 'Move down the list',
                  disabled: props.last,
                  run: () => send({ do: 'move', id: sheet.id, by: 1 }),
                },
                {
                  name: 'Delete this sheet (Undo brings it back)',
                  run: () => send({ do: 'delete', id: sheet.id }),
                },
              ]}
            />
          </span>
          <Badge verdict={verdict} />
        </div>
        <Equation
          input={input}
          setup={setup}
          verdict={verdict}
          event={sheet.values[KEY.event] ?? ''}
          severity={severity?.name}
        />
      </header>

      <div className="lopa-inputs">
        <section>
          <h2>Consequence</h2>
          <label>What could happen {text(sheet, 'What could happen', 'detail')}</label>
          <label>
            Severity (sets the target)
            <select
              className="severity"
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
          {severity?.description && <p className="hint">{severity.description}</p>}
        </section>

        <section>
          <h2>Initiating event</h2>
          <label>
            What starts it
            {field(`${sheet.id}:${KEY.event}`, 'What starts it', sheet.values[KEY.event] ?? '', (value) =>
              setValues(sheet.id, { [KEY.event]: value }),
            )}
          </label>
          {from && from.cause.text !== (sheet.values[KEY.event] ?? '') && (
            <p className="hint">The HAZOP cause now reads “{from.cause.text}”.</p>
          )}
          <div className="pair">
            <label>
              {words.howOften} {number(sheet, KEY.frequency, words.howOften, asFrequency)}
            </label>
            <select
              aria-label="Use a usual value"
              value=""
              onChange={(e) => {
                const row = setup.events.find((r) => r.id === e.target.value);
                if (row) setValues(sheet.id, { [KEY.event]: row.name, [KEY.frequency]: stored(row.value) });
                else if (e.target.value) props.focus(`${sheet.id}:${KEY.event}`);
              }}
            >
              <option value="">Use a usual value…</option>
              {setup.events.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                  {usual(row.value, true)}
                </option>
              ))}
              <option value="blank">Type my own</option>
            </select>
          </div>
        </section>
      </div>

      {setup.showModifiers && (
        <section>
          <h2>{setup.names.modifiers}</h2>
          {modifiers.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>What has to be true</th>
                  <th className="number">{byFactor ? 'Reduction factor' : 'Chance (0 to 1)'}</th>
                  <th className="change">
                    <span className="sr-only">Change</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {modifiers.map((modifier, i) => (
                  <tr key={modifier.id}>
                    <td>{text(modifier, 'Modifier')}</td>
                    <td>{number(modifier, KEY.chance, words.chance, asChance)}</td>
                    <td>{rowMenu('modifier', modifiers, i)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="hint">None. Add one only if the harm needs something else to be true as well.</p>
          )}
          {addList('Add a modifier', 'modifier', setup.modifiers, KEY.chance)}
        </section>
      )}

      <section>
        <h2>{setup.names.layers}</h2>
        {tagWarnings.length > 0 && (
          <div className="tag-independence-banner" role="alert" aria-label="IPL tag independence warnings">
            {tagWarnings.map((w) => (
              <div key={w.id} className={`tag-independence-item${w.severity === 'error' ? ' error' : ''}`}>
                <span aria-hidden="true">{w.severity === 'error' ? '⛔' : '⚠'}</span>
                <div>
                  <strong>
                    {w.kind === 'duplicate-tag'
                      ? `Double-counted tag (${w.tagOrFamily}): `
                      : w.kind === 'shared-loop'
                        ? `Shared ISA loop (${w.family ?? w.tagOrFamily}): `
                        : `Common-cause with initiating event (${w.tagOrFamily}): `}
                  </strong>
                  {w.message}
                </div>
              </div>
            ))}
          </div>
        )}
        {missing.length > 0 && (
          <div className="notice">
            <span>
              The HAZOP cause has {missing.length} safeguard(s) not listed here: {missing.map((m) => m.text).join('; ')}
            </span>
            <Button
              onClick={() =>
                send({
                  do: 'batch',
                  label: 'list safeguards',
                  actions: missing.map((item) => ({
                    do: 'addLopaRow' as const,
                    lopa: sheet.id,
                    kind: 'layer' as const,
                    name: item.text,
                    values: { [KEY.from]: item.id },
                  })),
                })
              }
            >
              List them
            </Button>
          </div>
        )}
        {layers.length > 0 ? (
          <table className="layers">
            <thead>
              <tr>
                <th>Layer</th>
                <th className="number">{byFactor ? 'RRF (1 or more)' : 'PFD (0 to 1)'}</th>
                {checks.length > 0 &&
                  (spread ? (
                    checks.map((check) => (
                      <th key={check.id} className="check">
                        {check.name}
                      </th>
                    ))
                  ) : (
                    <th>Checks</th>
                  ))}
                <th className="status">Status</th>
                <th className="change">
                  <span className="sr-only">Change</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {layers.map((layer, i) => {
                const why = notCounted(layerInput(layer, setup), setup);
                return (
                  <tr key={layer.id} className={why ? 'uncounted' : 'counted'}>
                    <td>{text(layer, 'Layer')}</td>
                    <td data-title={words.pfd}>{number(layer, KEY.pfd, words.pfd, asChance)}</td>
                    {checks.length > 0 &&
                      (spread ? (
                        checks.map((check) => (
                          <td key={check.id} className="check">
                            {tick(layer, check, true)}
                          </td>
                        ))
                      ) : (
                        <td className="check many">
                          {checks.map((c) => (
                            <div key={c.id}>{tick(layer, c, false)}</div>
                          ))}
                        </td>
                      ))}
                    <td>
                      <span className={why ? 'pill excluded' : 'pill met'}>{why ? 'Excluded' : 'Counted'}</span>
                      {why && <small className="why">{why}</small>}
                    </td>
                    <td>{rowMenu('layer', layers, i)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="hint">None yet. Without one, the initiating event goes straight to the consequence.</p>
        )}
        {addList('Add a layer', 'layer', setup.layers, KEY.pfd)}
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
    </>
  );
}

function problemWith(valid: (text: string) => number | null, numbers: Numbers) {
  if (numbers === 'factor') {
    return valid === asChance ? 'Type a factor of 1 or more, such as 10' : 'Type the years, such as 10 or 100000';
  }
  return valid === asChance
    ? 'Type a number above 0, up to 1, such as 0.1'
    : 'Type a number above 0, such as 0.1 or 1e-5';
}

/** The answer in a few words, beside the sheet's title. */
function Badge({ verdict }: { verdict: Verdict }) {
  const words =
    verdict.state === 'met'
      ? 'Target met'
      : verdict.state === 'short'
        ? `Gap: ${times(verdict.factor)} RRF needed (${silFor(verdict.factor)})`
        : 'Not finished';
  return (
    <strong className={`verdict ${verdict.state}`} role="status">
      {words}
    </strong>
  );
}

type EquationProps = { input: LopaInput; setup: LopaSetup; verdict: Verdict; event: string; severity?: string };

/**
 * The sum, one box for each term, in the order anyone in the room would say it.
 * By probability it multiplies down to events per year, and lower is better. By
 * reduction factor the same sum is upside down: years times factors, higher is better.
 */
function Equation({ input, setup, verdict, event, severity }: EquationProps) {
  const sum = sumOf(input, setup);
  const byFactor = setup.numbers === 'factor';
  const often = (value: number | null) => {
    if (value === null) return '—';
    return byFactor ? frequencyWords(value, 'factor') : `${scientific(value)} /yr`;
  };
  const part = (product: number) => (byFactor ? count(1 / product) : scientific(product));
  const counted = (of: { counted: number; total: number }) =>
    of.total === 0 ? 'none listed' : `${of.counted} of ${of.total} counted`;
  // By factor, the layers also say what they have to add up to.
  const needed =
    byFactor && input.target !== null && sum.frequency !== null
      ? (sum.frequency * sum.modifiers.product) / input.target
      : null;
  const layersNote = [counted(sum.layers), needed !== null && needed > 1 ? `${count(needed)} needed` : '']
    .filter(Boolean)
    .join(', ');
  // How far the result is from the target, the same count whichever way up the numbers are.
  const distance =
    verdict.state === 'incomplete'
      ? 'not finished'
      : verdict.state === 'short'
        ? `${times(verdict.factor)} short of target`
        : verdict.mitigated === input.target
          ? 'exactly on target'
          : `${times(input.target! / verdict.mitigated)} better than target`;
  const term = (label: string, value: string, note: string, className = '') => (
    <div className={`term ${className}`}>
      <span>{label}</span>
      <b>{value}</b>
      <small>{note}</small>
    </div>
  );
  const sign = (mark: string) => <span className="sign">{mark}</span>;
  return (
    <>
      <div className="equation">
        {term('Initiating event', often(sum.frequency), event || 'not described')}
        {setup.showModifiers && (
          <>
            {sign('×')}
            {term(
              byFactor ? `${setup.names.modifiers}: factor` : setup.names.modifiers,
              part(sum.modifiers.product),
              counted(sum.modifiers),
            )}
          </>
        )}
        {sign('×')}
        {term(`${setup.names.layers}: ${byFactor ? 'RRF' : 'PFD'}`, part(sum.layers.product), layersNote)}
        {sign('=')}
        {term(
          byFactor ? 'Mitigated (higher is better)' : 'Mitigated frequency',
          often(sum.mitigated),
          distance,
          `result ${verdict.state}`,
        )}
        {sign('vs')}
        {term('Target (TMEL)', often(input.target), severity ?? 'choose a severity', 'target')}
      </div>
      {verdict.state === 'incomplete' && <p className="needs">{verdict.reason}.</p>}
      {verdict.state === 'short' && <p className="needs">Needs: {verdict.needs}.</p>}
      {verdict.state !== 'incomplete' &&
        verdict.warnings.map((warning) => (
          <p key={warning} className="warning">
            Check: {warning}.
          </p>
        ))}
    </>
  );
}
