// The LOPA screen: the study's sheets on the left, and on the right one sheet laid
// out in the order of the sum. The sum and its answer are pinned at the top, so the
// whole room watches the gap change as layers are ticked (docs/lessons/22).
import { useMemo, useRef, type FocusEvent } from 'react';
import type { Action } from '../study/api';
import { Cell } from '../shared/Cell';
import { valueKey } from '../study/hazop';
import {
  asChance,
  asFrequency,
  causeOf,
  checkAnswer,
  count,
  formatNumber,
  frequencyWords,
  KEY,
  kept,
  layerInput,
  notCounted,
  rowsOf,
  setupOf,
  sheetLabel,
  shortAnswer,
  shown,
  silFor,
  sumOf,
  summarize,
  times,
  unlisted,
  usualEventValues,
  usualLayerAction,
  written,
  type LibraryRow,
  type LopaInput,
  type LopaSetup,
  type Numbers,
  type Verdict,
} from '../study/lopa';
import { Menu } from '../shared/Menu';
import type { Draft, Entries, Entry, Index, Patch } from '../study/model';
import { matrixOf } from '../study/risk';
import { walkScenarios } from '../study/study-walk';
import { formatIndependenceJustification, type TagCatalogEntry, type TagIndependenceWarning } from '../study/tags';
import { Button } from '../shared/ui';
import '../shared/lopa-tables.scss';
import './lopa.scss';

type Props = {
  entries: Entries;
  index: Index;
  sheetId: string;
  restored: Draft | null;
  send: (action: Action, after?: (patch: Patch) => void) => void;
  onSheet: (id: string) => void;
  onDraft: (sheet: string, cell: string, text: string | null) => void;
  focus: (cell: string) => void;
  onCause: (node: string, deviation: string) => void;
  onSetup: () => void;
  /** Without a HAZOP in the study, nothing here speaks of HAZOP causes. */
  hazopOn: boolean;
  tagCatalog?: TagCatalogEntry[];
  onOpenBowtieFromLopa?: (sheetId: string) => void;
};

const numberOf = (at: number) => `LOPA-${String(at + 1).padStart(2, '0')}`;
const stored = (value: number | null) => (value === null ? '' : String(value));
const noop = () => {};

export function Lopa(props: Props) {
  const { entries, index, send } = props;
  const lopaEntry = entries.get('setup:lopa');
  const setup = useMemo(() => setupOf(entries), [lopaEntry]);
  const sheets = useMemo(() => summarize(entries, index), [entries, index]);
  const at = Math.max(
    0,
    sheets.findIndex((s) => s.sheet.id === props.sheetId),
  );
  const current = sheets[at];
  const started = useMemo(() => new Set(sheets.map((s) => s.sheet.values[KEY.from])), [sheets]);
  const met = useMemo(() => sheets.filter((s) => s.verdict.state === 'met').length, [sheets]);

  const add = (from: string | null) =>
    send({ do: 'addLopa', from }, (patch) => {
      const added = patch.changes.find((c) => !c.before && c.after?.kind === 'lopa')?.after;
      if (!added) return;
      props.onSheet(added.id);
      props.focus(`${added.id}:${from ? KEY.frequency : 'text'}`);
    });

  const causes = useMemo(
    () =>
      walkScenarios(entries, index).map((slot) => ({
        id: slot.scenario.id,
        label: `${slot.ref} ${slot.node.text} › ${slot.deviation.text}: ${slot.causeText || '(no cause written)'}${slot.consequence ? ` → ${slot.consequence}` : ''}`,
      })),
    [entries, index],
  );
  const hazop = props.hazopOn || causes.length > 0;

  return (
    <div className="body">
      <nav aria-label="LOPA sheets">
        <div className="lopa-new">
          <Button kind="primary" onClick={() => add(null)}>
            New LOPA sheet
          </Button>
          {hazop && (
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
          )}
        </div>
        <h2>Sheets{sheets.length > 0 && `: target met on ${met} of ${sheets.length}`}</h2>
        {sheets.map(({ sheet, verdict }, i) => {
          const label = sheetLabel(entries, sheet);
          return (
            <button
              key={sheet.id}
              className="lopa-link"
              aria-current={sheet.id === current?.sheet.id || undefined}
              title={[label.name, label.about].filter(Boolean).join('\n')}
              onClick={() => props.onSheet(sheet.id)}
            >
              <small>{numberOf(i)}</small>
              <span className="what">{label.name}</span>
              {label.about && <small>{label.about}</small>}
              <span className={`pill ${verdict.state}`}>{shortAnswer(verdict)}</span>
            </button>
          );
        })}
        <div className="lopa-new">
          <Button onClick={props.onSetup}>LOPA setup</Button>
        </div>
      </nav>
      <main className="lopa" onFocus={clearOfPinned}>
        {current ? (
          <SheetView
            key={current.sheet.id}
            {...props}
            hazopOn={hazop}
            setup={setup}
            sheet={current.sheet}
            input={current.input}
            verdict={current.verdict}
            tagWarnings={current.independenceWarnings}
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
            {hazop && <p>Start a blank sheet, or choose a HAZOP cause on the left to carry its words and safeguards over.</p>}
            <Button kind="primary" onClick={() => add(null)}>
              New LOPA sheet
            </Button>
          </div>
        )}
      </main>
    </div>
  );
}

function clearOfPinned({ currentTarget: main, target }: FocusEvent<HTMLElement>) {
  const pinned = main.querySelector('.lopa-pinned');
  if (!pinned || pinned.contains(target)) return;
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
  tagWarnings: TagIndependenceWarning[];
  number: string;
  first: boolean;
  last: boolean;
};

function SheetView(props: SheetProps) {
  const { entries, index, setup, sheet, input, verdict, tagWarnings, send } = props;
  const latest = useRef({ send, onDraft: props.onDraft, numbers: setup.numbers, sheetId: sheet.id });
  latest.current = { send, onDraft: props.onDraft, numbers: setup.numbers, sheetId: sheet.id };

  const matrixEntry = entries.get('setup:matrix');
  const matrix = useMemo(() => matrixOf(entries), [matrixEntry]);
  const modifiers = useMemo(() => rowsOf(index, sheet.id, 'modifier'), [index, sheet.id]);
  const layers = useMemo(() => rowsOf(index, sheet.id, 'layer'), [index, sheet.id]);
  const from = useMemo(() => causeOf(entries, sheet), [entries, sheet]);
  const label = useMemo(() => sheetLabel(entries, sheet), [entries, sheet]);
  const missing = useMemo(() => unlisted(entries, index, sheet), [entries, index, sheet]);
  const warningsByLayer = useMemo(() => {
    const map = new Map<string, TagIndependenceWarning[]>();
    for (const w of tagWarnings) {
      for (const id of w.layerIds) {
        const list = map.get(id);
        if (list) list.push(w);
        else map.set(id, [w]);
      }
    }
    return map;
  }, [tagWarnings]);
  const severity = matrix.severities.find((s) => s.id === sheet.values[KEY.severity]);
  const setValues = (id: string, values: Record<string, string>) => latest.current.send({ do: 'setValues', id, values });
  const byFactor = setup.numbers === 'factor';
  const words = byFactor
    ? { howOften: 'Once in how many years', pfd: 'RRF', chance: 'Reduction factor' }
    : { howOften: 'How often, per year', pfd: 'PFD', chance: 'Chance' };

  const usual = (value: number | null, isEvent = false) => {
    if (value === null) return '';
    if (!byFactor) return ` (${formatNumber(value, setup.looks)})`;
    return ` (${isEvent ? frequencyWords(value, setup) : `RRF ${shown(String(value), 'factor')}`})`;
  };
  const checks = setup.requireChecks ? setup.checks : [];
  const spread = checks.length <= 5;

  const field = (
    cell: string,
    label: string,
    value: string,
    commit: (text: string) => void,
    problem?: string,
    allowTags = true,
    display?: string,
  ) => (
    <>
      <Cell
        key={cell}
        cell={cell}
        label={label}
        value={value}
        display={display}
        restored={props.restored?.cell === cell ? props.restored.text : undefined}
        tagCatalog={allowTags ? props.tagCatalog : undefined}
        preferredNodeId={from?.node.id}
        onCommit={commit}
        onDraft={(c, text) => latest.current.onDraft(latest.current.sheetId, c, text)}
        onFocusText={noop}
      />
      {problem && <p className="problem">{problem}</p>}
    </>
  );

  const text = (entry: Entry, label: string, part: 'text' | 'detail' = 'text') =>
    field(`${entry.id}:${part}`, label, entry[part], (value) =>
      latest.current.send({ do: 'setText', id: entry.id, field: part, value }),
    );
  const number = (entry: Entry, key: string, label: string, valid: (text: string) => number | null) => {
    const value = entry.values[key] ?? '';
    const problem = value && valid(value) === null ? problemWith(valid, setup.numbers) : undefined;
    const commit = (next: string) => setValues(entry.id, { [key]: kept(next, latest.current.numbers) });
    return field(`${entry.id}:${key}`, label, shown(value, setup.numbers), commit, problem, false, written(value, setup));
  };

  const addRow = (kind: 'layer' | 'modifier', name: string, values: Record<string, string>) =>
    send({ do: 'addLopaRow', lopa: sheet.id, kind, name, values }, (patch) => {
      const added = patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;
      if (added) props.focus(`${added.id}:${name ? (kind === 'layer' ? KEY.pfd : KEY.chance) : 'text'}`);
    });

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

  const move = (rows: Entry[], at: number, by: number) => {
    const all = index.childrenOf(sheet.id);
    send({ do: 'move', id: rows[at]!.id, by: all.indexOf(rows[at + by]!) - all.indexOf(rows[at]!) });
  };
  const rowMenu = (name: string, rows: Entry[], at: number) => (
    <span className="at-end up">
      <Menu
        label="Actions"
        name={`Actions for ${name} ${at + 1}`}
        items={[
          { name: 'Move up', disabled: at === 0, run: () => move(rows, at, -1) },
          { name: 'Move down', disabled: at === rows.length - 1, run: () => move(rows, at, 1) },
          { name: 'Remove (Undo brings it back)', run: () => send({ do: 'delete', id: rows[at]!.id }) },
        ]}
      />
    </span>
  );

  /** One check on a layer. Yes is plain; No and no answer at all ask for attention. Pressing an answer again takes it back. */
  const checkOf = (layer: Entry, check: { id: string; name: string }, inColumn: boolean) => {
    const answer = checkAnswer(layer, check.id);
    return (
      <div className={`layer-check ${answer ?? 'open'}`} role="group" aria-label={check.name}>
        <span className={inColumn ? 'name in-column' : 'name'}>{check.name}</span>
        {(['yes', 'no'] as const).map((choice) => (
          <button
            type="button"
            key={choice}
            aria-pressed={answer === choice}
            onClick={() => setValues(layer.id, { [KEY.check(check.id)]: answer === choice ? '' : choice })}
          >
            {choice === 'yes' ? 'Yes' : 'No'}
          </button>
        ))}
        {answer === null && <small>Not answered</small>}
      </div>
    );
  };

  const usualPfd = (layer: Entry, at: number) => (
    <select
      className="usual"
      aria-label={`Use a usual value for layer ${at + 1}`}
      value=""
      onChange={(e) => {
        const row = setup.layers.find((r) => r.id === e.target.value);
        if (row) send(usualLayerAction(layer, { name: row.name, value: stored(row.value) }));
        else if (e.target.value) props.focus(`${layer.id}:${KEY.pfd}`);
      }}
    >
      <option value="">Use a usual value…</option>
      {setup.layers
        .filter((row) => row.value !== null)
        .map((row) => (
          <option key={row.id} value={row.id}>
            {row.name}
            {usual(row.value)}
          </option>
        ))}
      <option value="blank">Type my own</option>
    </select>
  );

  const customCols = setup.columns.filter((c) => !c.hidden);

  return (
    <>
      <header className="lopa-pinned answer">
        <div className="lopa-head">
          <span className="lopa-number">{props.number}</span>
          <div className="lopa-name">
            {text(sheet, 'Sheet title')}
            {label.name !== sheet.text.trim() && <p className="what">{label.name}</p>}
            {(from || props.hazopOn) && <p>{from ? `From HAZOP: ${from.node.text} › ${from.deviation.text}` : 'Not linked to a HAZOP cause'}</p>}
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
                { name: 'Move up the list', disabled: props.first, run: () => send({ do: 'move', id: sheet.id, by: -1 }) },
                { name: 'Move down the list', disabled: props.last, run: () => send({ do: 'move', id: sheet.id, by: 1 }) },
                { name: 'Delete this sheet (Undo brings it back)', run: () => send({ do: 'delete', id: sheet.id }) },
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
          {from && from.text !== (sheet.values[KEY.event] ?? '') && (
            <p className="hint">The HAZOP cause now reads “{from.text}”.</p>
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
                if (row)
                  setValues(
                    sheet.id,
                    usualEventValues(
                      sheet.values[KEY.event] ?? '',
                      row.name,
                      stored(row.value),
                      setup.events.map((r) => r.name),
                    ),
                  );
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
              <div
                key={w.id}
                className={`tag-independence-item${w.resolved ? ' resolved' : w.severity === 'error' ? ' error' : ''}`}
              >
                <span aria-hidden="true">{w.resolved ? '✓' : w.severity === 'error' ? '⛔' : '⚠'}</span>
                <div>
                  {w.resolved ? (
                    <>
                      <strong>Independence justified ({w.tagOrFamily}): </strong>
                      {formatIndependenceJustification(w)}
                    </>
                  ) : (
                    <>
                      <strong>
                        {w.kind === 'duplicate-tag'
                          ? `Double-counted tag (${w.tagOrFamily}): `
                          : w.kind === 'duplicate-name'
                            ? 'Same layer counted more than once: '
                            : w.kind === 'shared-loop'
                              ? `Shared ISA loop (${w.family ?? w.tagOrFamily}): `
                              : `Common-cause with initiating event (${w.tagOrFamily}): `}
                      </strong>
                      {w.message} Stop crediting the layer or record why it is independent below.
                    </>
                  )}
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
                const layerWarnings = warningsByLayer.get(layer.id) ?? [];
                const independentNote = layer.values[KEY.independentNote] ?? '';
                const hasOpenWarning = layerWarnings.some((w) => !w.resolved);
                const showNoteInput = layerWarnings.length > 0 || Boolean(independentNote.trim());
                return (
                  <tr key={layer.id} className={why ? 'uncounted' : hasOpenWarning ? 'counted flagged' : 'counted'}>
                    <td>
                      {text(layer, 'Layer')}
                      {showNoteInput && (
                        <div className={`layer-independence-note${hasOpenWarning ? ' open' : ' resolved'}`}>
                          <label>
                            <span>{hasOpenWarning ? 'Why is this independent?' : 'Independence justification'}</span>
                            <Cell
                              key={`${layer.id}:${KEY.independentNote}`}
                              cell={`${layer.id}:${KEY.independentNote}`}
                              label="Why is this independent?"
                              placeholder="Record why this layer is independent (clear to reopen warning)"
                              value={independentNote}
                              restored={
                                props.restored?.cell === `${layer.id}:${KEY.independentNote}`
                                  ? props.restored.text
                                  : undefined
                              }
                              onCommit={(value) => setValues(layer.id, { [KEY.independentNote]: value.trim() })}
                              onDraft={(c, draftText) => latest.current.onDraft(latest.current.sheetId, c, draftText)}
                              onFocusText={noop}
                            />
                          </label>
                        </div>
                      )}
                    </td>
                    <td data-title={words.pfd}>
                      {number(layer, KEY.pfd, words.pfd, asChance)}
                      {usualPfd(layer, i)}
                    </td>
                    {checks.length > 0 &&
                      (spread ? (
                        checks.map((check) => (
                          <td key={check.id} className="check">
                            {checkOf(layer, check, true)}
                          </td>
                        ))
                      ) : (
                        <td className="check many">
                          {checks.map((c) => (
                            <div key={c.id}>{checkOf(layer, c, false)}</div>
                          ))}
                        </td>
                      ))}
                    <td>
                      <span className={why ? 'pill excluded' : hasOpenWarning ? 'pill check' : 'pill met'}>
                        {why ? 'Excluded' : 'Counted'}
                      </span>
                      {why && <small className="why">{why}</small>}
                      {!why && hasOpenWarning && <small className="why">Check independence</small>}
                      {!why && !hasOpenWarning && Boolean(independentNote.trim()) && (
                        <small className="why">Independence justified</small>
                      )}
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
        {customCols.length > 0 ? (
          <div className="fields">
            {customCols.map((column) => {
              const key = valueKey(column.id);
              return (
                <label key={column.id} className={column.width === 'wide' ? 'wide' : undefined}>
                  {column.name}
                  {column.type === 'list' ? (
                    <select value={sheet.values[key] ?? ''} onChange={(e) => setValues(sheet.id, { [key]: e.target.value })}>
                      <option value="">Choose…</option>
                      {column.choices.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {choice.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    field(`${sheet.id}:${key}`, column.name, sheet.values[key] ?? '', (value) =>
                      setValues(sheet.id, { [key]: value }),
                    )
                  )}
                </label>
              );
            })}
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

function Badge({ verdict }: { verdict: Verdict }) {
  const words =
    verdict.state === 'met'
      ? 'Target met'
      : verdict.state === 'check'
        ? 'Check independence'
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

function Equation({ input, setup, verdict, event, severity }: EquationProps) {
  const sum = sumOf(input, setup);
  const byFactor = setup.numbers === 'factor';
  const often = (value: number | null) => {
    if (value === null) return '—';
    return byFactor ? frequencyWords(value, setup) : `${formatNumber(value, setup.looks)} /yr`;
  };
  const part = (product: number) => (byFactor ? count(1 / product) : formatNumber(product, setup.looks));
  const counted = (of: { counted: number; total: number }) =>
    of.total === 0 ? 'none listed' : `${of.counted} of ${of.total} counted`;
  const needed =
    byFactor && input.target !== null && sum.frequency !== null
      ? (sum.frequency * sum.modifiers.product) / input.target
      : null;
  const layersNote = [counted(sum.layers), needed !== null && needed > 1 ? `${count(needed)} needed` : '']
    .filter(Boolean)
    .join(', ');
  const distance =
    verdict.state === 'incomplete'
      ? 'not finished'
      : verdict.state === 'short'
        ? `${times(verdict.factor)} short of target`
        : verdict.state === 'check'
          ? 'low enough, but check independence'
          : verdict.mitigated === input.target
            ? 'exactly on target'
            : `${times(input.target! / verdict.mitigated)} better than target`;
  const term = (label: string, value: string, note: string, className = '', hint?: string) => (
    <div className={`term ${className}`} title={hint}>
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
        {term('Target (TMEL)', often(input.target), severity ?? 'choose a severity', 'target', 'Target mitigated event likelihood: how often, at most, this harm may happen')}
      </div>
      {verdict.state === 'incomplete' && <p className="needs">{verdict.reason}.</p>}
      {verdict.state === 'short' && <p className="needs">Needs: {verdict.needs}.</p>}
      {verdict.state === 'check' && <p className="warning">{verdict.reason}</p>}
      {verdict.state !== 'incomplete' &&
        verdict.warnings.map((warning) => (
          <p key={warning} className="warning">
            Check: {warning}.
          </p>
        ))}
    </>
  );
}
