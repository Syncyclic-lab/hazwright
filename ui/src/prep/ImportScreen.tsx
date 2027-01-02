// Bringing in a PHA from another program, to update it instead of starting again.
// Three steps on one screen: choose the file, check what was understood, create.
import { useEffect, useRef, useState } from 'react';
import { api } from '../study/api';
import {
  countsText,
  ROLES,
  setHeaderRow,
  setInclude,
  setRating,
  setRole,
  suggestedName,
  type ImportPlan,
  type Preview,
  type Role,
} from './import';
import type { Numbers } from '../study/lopa';
import { causeCountLabel, type Opened } from '../study/model';
import { NewStudy } from './NewStudy';
import { HAZOP_METHODS, LOPA_METHODS, NUMBER_STYLES, withNumbers, type StartFrom } from './standard';
import { Button, Message } from '../shared/ui';
import './import.scss';

type Props = { onDone: (opened: Opened) => void; onCancel: () => void };

/** The longest list shown on screen. The report file always holds everything. */
const SHOWN = 50;

export function Import({ onDone, onCancel }: Props) {
  const [source, setSource] = useState('');
  const [setup, setSetup] = useState('');
  const [hazopTpl, setHazopTpl] = useState('equipment');
  const [lopaTpl, setLopaTpl] = useState('harm');
  const [numStyle, setNumStyle] = useState<Numbers>('probability');
  const [asking, setAsking] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [at, setAt] = useState(0);
  const [asTemplate, setAsTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Only the answer to the latest question is shown. */
  const asked = useRef(0);

  const read = async (file: string, plan: ImportPlan | null, from: string) => {
    const mine = ++asked.current;
    setBusy(true);
    try {
      const next = await api.importPreview(file, plan, from);
      if (mine !== asked.current) return;
      setPreview(next);
      setError('');
    } catch (reason) {
      if (mine === asked.current) setError(String(reason));
    } finally {
      if (mine === asked.current) setBusy(false);
    }
  };

  const change = (plan: ImportPlan) => {
    // Show the choice at once; the counts follow when the file has been read again.
    setPreview((p) => p && { ...p, plan });
    void read(source, plan, setup);
  };

  const loadTemplateAndRead = async (file: string, from: StartFrom) => {
    setBusy(true);
    try {
      const chosen = 'file' in from ? await api.readSetup(from.file) : await api.standardSetup(from.hazop, from.lopa);
      const text = withNumbers(chosen, from.numbers);
      setSetup(text);
      // Ratings are chosen against a matrix, so a new setup starts the guessing again.
      await read(file, null, text);
    } catch (reason) {
      setBusy(false);
      setError(String(reason));
    }
  };

  const pick = async () => {
    try {
      const file = await api.pickImportFile();
      if (!file) return;
      setSource(file);
      setPreview(undefined);
      setError('');
      setAt(0);
      // Preview the file immediately using the default starting template instead of blocking on a template modal first.
      await loadTemplateAndRead(file, { hazop: hazopTpl, lopa: lopaTpl, numbers: numStyle });
    } catch (reason) {
      setError(String(reason));
    }
  };

  const startWith = async (from: StartFrom) => {
    setAsking(false);
    if (!('file' in from)) {
      setHazopTpl(from.hazop);
      setLopaTpl(from.lopa);
      setNumStyle(from.numbers);
    }
    await loadTemplateAndRead(source, from);
  };

  const create = async () => {
    if (!preview || busy) return;
    setBusy(true);
    try {
      const path = await api.pickNewFile(suggestedName(source));
      if (!path) {
        setBusy(false);
        return;
      }
      const title = path
        .split(/[\\/]/)
        .pop()!
        .replace(/\.hazw$/i, '');
      const opened = await api.importCreate(source, preview.plan, setup, path, title);
      if (asTemplate) {
        // The study is made. A template that will not save must not undo that.
        const file = await api.pickNewSetupFile();
        if (file) await api.saveSetup(file).catch((reason) => (opened.notice = `${opened.notice} ${reason}`));
      }
      onDone(opened);
    } catch (reason) {
      setBusy(false);
      setError(String(reason));
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !asking && !busy && !document.querySelector('dialog[open]')) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [asking, busy, onCancel]);

  const table = preview?.tables[at];
  const chosen = preview?.plan.tables[at];
  const report = preview?.report;

  return (
    <div className="import">
      <header>
        <h1>Import an existing PHA</h1>
        {source && <span className="file">{source.split(/[\\/]/).pop()}</span>}
        {preview && <span className="badge quiet">{preview.format}</span>}
        <span className="spacer" />
        <Button onClick={onCancel}>Cancel</Button>
        {source && <Button onClick={pick}>Choose another file</Button>}
        {preview && (
          <Button kind="primary" disabled={busy || !report?.counts.deviations} onClick={create}>
            Create study
          </Button>
        )}
      </header>
      {error && <Message kind="error" text={error} onClose={() => setError('')} />}

      <main>
        {!preview && (
          <section className="card intro">
            <p>
              Start a revalidation from the last study instead of a blank sheet. Your file is only read, never changed,
              and you check everything before a new study is made.
            </p>
            <ul>
              <li>
                <strong>Open-PHA:</strong> choose the .opha file.
              </li>
              <li>
                <strong>PHA-Pro:</strong> choose a native .pha file directly (reads the risk matrix, nodes, deviations,
                causes, consequences, safeguards, recommendations, ratings, and checklists), or import a PHA-Pro Word, Excel, CSV,
                or XML export.
              </li>
              <li>
                <strong>PHAWorks and other tools:</strong> export the worksheets to Excel, Word, CSV, or HTML, then
                choose the export.
              </li>
              <li>
                <strong>Your own spreadsheet:</strong> choose it as it is.
              </li>
            </ul>
            <div>
              <Button kind="primary" autoFocus onClick={pick}>
                Choose a file…
              </Button>
              {busy && <span role="status">Reading…</span>}
            </div>
          </section>
        )}

        {preview && report && (
          <>
            <section className="card" aria-labelledby="found-title">
              <h2 id="found-title">What will come in</h2>
              <p className="counts" role="status">
                {busy ? 'Reading…' : countsText(report.counts)}
              </p>
              {Boolean(report.counts.questions) && (
                <p>Checklist questions come in unanswered. The old answer is shown beside each one as “Last time”.</p>
              )}
              {report.warnings.length > 0 && (
                <ul className="warnings">
                  {report.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {report.leftOut.length > 0 && (
                <details>
                  <summary>Not going into the study (all of it is written to the import report)</summary>
                  {report.leftOut.map((group) => (
                    <details key={group.title} className="group">
                      <summary>
                        {group.title} ({group.lines.length})
                      </summary>
                      <ul>
                        {group.lines.slice(0, SHOWN).map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                        {group.lines.length > SHOWN && <li>and {group.lines.length - SHOWN} more</li>}
                      </ul>
                    </details>
                  ))}
                </details>
              )}
              <div className="options">
                {preview.tables.length > 0 && (
                  <label>
                    <input
                      type="checkbox"
                      checked={preview.plan.splitLines}
                      onChange={(e) => change({ ...preview.plan, splitLines: e.target.checked })}
                    />
                    Each line in a safeguard or recommendation box is a separate one
                  </label>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={preview.plan.reviewColumn}
                    onChange={(e) => change({ ...preview.plan, reviewColumn: e.target.checked })}
                  />
                  Add a Review column: still valid, changed, no longer applies or new
                </label>
                <label>
                  <input type="checkbox" checked={asTemplate} onChange={(e) => setAsTemplate(e.target.checked)} />
                  Also save this layout as one of my templates
                </label>
                <Button kind="subtle" onClick={() => setAsking(true)}>
                  Change the template
                </Button>
              </div>
            </section>

            {table && chosen && (
              <section className="card" aria-labelledby="columns-title">
                <h2 id="columns-title">Match the columns</h2>
                <div className="which">
                  {preview.tables.length > 1 && (
                    <label>
                      Sheet or table
                      <select value={at} onChange={(e) => setAt(Number(e.target.value))}>
                        {preview.tables.map((t, i) => (
                          <option key={i} value={i}>
                            {t.name} ({preview.plan.tables[i]?.include ? `${t.rows} rows` : 'not imported'})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={chosen.include}
                      onChange={(e) => change(setInclude(preview.plan, at, e.target.checked))}
                    />
                    Import this one
                  </label>
                  <label>
                    Headings are in
                    <select
                      value={chosen.headerRow ?? ''}
                      onChange={(e) =>
                        change(setHeaderRow(preview.plan, at, e.target.value === '' ? null : Number(e.target.value)))
                      }
                    >
                      <option value="">no row (all rows are data)</option>
                      {table.top.map((row, i) => (
                        <option key={i} value={i}>
                          row {i + 1}: {row.filter(Boolean).join(', ').slice(0, 60)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {chosen.include && (
                  <div className="scroll">
                    <table className="match">
                      <thead>
                        <tr>
                          {table.headings.map((heading, c) => (
                            <th key={c} scope="col">
                              <span>{heading}</span>
                              <select
                                aria-label={`What “${heading}” holds`}
                                value={chosen.roles[c] ?? 'keep'}
                                onChange={(e) =>
                                  change(setRole(preview.plan, preview.tables, at, c, e.target.value as Role))
                                }
                              >
                                {ROLES.map(([role, name]) => (
                                  <option key={role} value={role}>
                                    {name}
                                  </option>
                                ))}
                              </select>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {table.samples.map((row, r) => (
                          <tr key={r}>
                            {table.headings.map((_, c) => (
                              <td key={c}>{row[c]}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {preview.ratings.length > 0 && (
              <section className="card" aria-labelledby="ratings-title">
                <h2 id="ratings-title">Match the ratings to your matrix</h2>
                <table className="ratings">
                  <thead>
                    <tr>
                      <th scope="col">In the file</th>
                      <th scope="col">Times</th>
                      <th scope="col">In this study</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.ratings.map((rating) => {
                      const levels = rating.axis === 'severity' ? preview.severities : preview.likelihoods;
                      const name = rating.axis === 'severity' ? 'Severity' : 'Frequency';
                      return (
                        <tr key={`${rating.axis} ${rating.key}`} className={rating.level ? '' : 'unmatched'}>
                          <td>
                            {name} “{rating.value}”
                          </td>
                          <td>{rating.count}</td>
                          <td>
                            <select
                              aria-label={`Level for ${name} ${rating.value}`}
                              value={rating.level}
                              onChange={(e) => change(setRating(preview.plan, rating, e.target.value))}
                            >
                              <option value="">Keep as words, not rated</option>
                              {levels.map((level) => (
                                <option key={level.id} value={level.id}>
                                  {level.label}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            )}

            <section className="card" aria-labelledby="preview-title">
              <h2 id="preview-title">Preview</h2>
              {(() => {
                const totalConsequences = report.counts.consequences ?? report.counts.causes;
                return preview.rows.length < totalConsequences ? (
                  <p>
                    The first {preview.rows.length} of {totalConsequences} consequences (
                    {causeCountLabel(report.counts.causes, totalConsequences)}).
                  </p>
                ) : null;
              })()}
              <div className="scroll tall">
                <table className="preview">
                  <thead>
                    <tr>
                      {['Node', 'Deviation', 'Cause', 'Consequence', 'Safeguards', 'Recommendations', 'Also kept'].map(
                        (h) => (
                          <th key={h} scope="col">
                            {h}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row, i) => {
                      const span = row.span && row.span > 1 ? row.span : undefined;
                      const cons = row.letter ? `${row.letter}. ${row.consequence}`.trim() : row.consequence;
                      return (
                        <tr key={i} className={row.sameCause ? 'sub-row' : undefined}>
                          <td>{row.node}</td>
                          <td>{row.deviation}</td>
                          {!row.sameCause && <td rowSpan={span}>{row.cause}</td>}
                          <td>{cons}</td>
                          {[row.safeguards, row.recommendations, row.other].map((list, j) => (
                            <td key={j}>
                              {list.map((words, k) => (
                                <div key={`${k}:${words}`}>
                                  {words}
                                  {list === row.recommendations && row.recommendationTracking?.[k] && (
                                    <small>{row.recommendationTracking[k]}</small>
                                  )}
                                </div>
                              ))}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="card" aria-labelledby="template-title">
              <h2 id="template-title">Starting template (optional)</h2>
              <p>
                Previewed using the standard template below. Change any option and click <strong>Continue</strong> to
                re-check ratings against a different matrix, or use <strong>Change the template</strong> above to load
                one of your own <code>.hazsetup</code> files.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginTop: 8 }}>
                <fieldset style={{ border: 0, display: 'grid', gap: 6 }}>
                  <legend style={{ fontWeight: 600, fontSize: 12, color: 'var(--hw-ink-2)', marginBottom: 4 }}>HAZOP</legend>
                  {HAZOP_METHODS.filter((m) => m.id !== 'whatif-checklist' && m.id !== 'dha').map((m) => (
                    <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                      <input
                        type="radio"
                        name="import-hazop"
                        value={m.id}
                        checked={hazopTpl === m.id}
                        onChange={() => setHazopTpl(m.id)}
                      />
                      <span>{m.name}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset style={{ border: 0, display: 'grid', gap: 6 }}>
                  <legend style={{ fontWeight: 600, fontSize: 12, color: 'var(--hw-ink-2)', marginBottom: 4 }}>LOPA</legend>
                  {LOPA_METHODS.map((m) => (
                    <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                      <input
                        type="radio"
                        name="import-lopa"
                        value={m.id}
                        checked={lopaTpl === m.id}
                        onChange={() => setLopaTpl(m.id)}
                      />
                      <span>{m.name}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset style={{ border: 0, display: 'grid', gap: 6 }}>
                  <legend style={{ fontWeight: 600, fontSize: 12, color: 'var(--hw-ink-2)', marginBottom: 4 }}>LOPA numbers</legend>
                  {NUMBER_STYLES.map((n) => (
                    <label key={n.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                      <input
                        type="radio"
                        name="import-numbers"
                        value={n.id}
                        checked={numStyle === n.id}
                        onChange={() => setNumStyle(n.id)}
                      />
                      <span>{n.name}</span>
                    </label>
                  ))}
                </fieldset>
              </div>
              <div style={{ marginTop: 12 }}>
                <Button
                  kind="secondary"
                  disabled={busy}
                  onClick={() => void startWith({ hazop: hazopTpl, lopa: lopaTpl, numbers: numStyle })}
                >
                  Continue
                </Button>
              </div>
            </section>
          </>
        )}
      </main>

      {asking && (
        <NewStudy
          title="What should the update start from?"
          action="Continue"
          showModes={false}
          onCreate={startWith}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}
