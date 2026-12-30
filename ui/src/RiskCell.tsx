// The risk rating of one entry at one stage: pick a severity and a frequency,
// and the team's matrix gives the rank. The rank is also a button that opens
// the matrix itself, a second way to choose the same two values.
//
// To put a rating on any screen:
//   <RiskCell matrix={matrixOf(entries)} entry={cause} stage={stage}
//             onRate={(values) => send({ do: 'setValues', id: cause.id, values })} />
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Entry } from './model';
import {
  chipText,
  levelLabel,
  likelihoodKey,
  rankAt,
  ratingOf,
  severityKey,
  textOn,
  type Level,
  type Matrix,
  type Named,
} from './risk';
import './risk.scss';

/** What the matrix shows about LOPA, on screens where a LOPA sheet can be started. */
export type LopaLink = {
  /** The target frequency for one severity, in words. */
  target: (severity: string) => string | null;
  open: () => void;
};

type Props = {
  matrix: Matrix;
  entry: Entry;
  stage: Named;
  cell?: string;
  onRate: (values: Record<string, string>) => void;
  lopa?: LopaLink;
};

export function RiskCell(props: Props) {
  const { matrix, entry, stage, cell } = props;
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const rating = ratingOf(matrix, entry, stage.id);
  const risk = rating.worst?.risk;
  const hasAny = Boolean(rating.worst || rating.likelihood || Object.keys(rating.severities).length > 0);
  const buttonText = hasAny ? chipText(rating) : 'Rate…';
  const categorySummary =
    matrix.categories.length > 1
      ? matrix.categories
          .map((c) => `${c.name}: ${rating.severities[c.id] ? levelLabel(rating.severities[c.id]!) : '—'}`)
          .join(' · ')
      : '';
  const tooltip = [risk?.action, categorySummary].filter(Boolean).join('\n') || 'Open the risk matrix';

  return (
    <div className="rating-set">
      <button
        ref={chip}
        type="button"
        data-cell={cell ?? `${entry.id}:risk:${stage.id}`}
        className={risk ? 'rating' : 'rating empty'}
        style={risk && { background: risk.color, color: textOn(risk.color) }}
        aria-label={`${stage.name}: ${risk ? chipText(rating) : 'not rated'}. Open the risk matrix`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tooltip}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            return;
          }
          // #1: Prevent stray printable keys (including Space) from opening the flyout
          // or changing a rating if the user starts typing a sentence while focused here.
          if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
            event.preventDefault();
          }
        }}
      >
        {buttonText}
      </button>
      {open && <Flyout {...props} anchor={chip.current!} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Where to put a box of this size so that it sits beside its button and stays on screen. */
function beside(anchor: DOMRect, width: number, height: number) {
  const gap = 8;
  const fits = (value: number, size: number, room: number) => Math.max(gap, Math.min(value, room - size - gap));
  const left = anchor.left - width - gap >= gap ? anchor.left - width - gap : anchor.right + gap;
  return { left: fits(left, width, window.innerWidth), top: fits(anchor.top - 48, height, window.innerHeight) };
}

type FlyoutProps = Props & { anchor: HTMLElement; onClose: () => void };

function Flyout({ matrix, entry, stage, onRate, lopa, anchor, onClose }: FlyoutProps) {
  const [categoryId, setCategoryId] = useState(matrix.categories[0]?.id ?? '');
  const [pointed, setPointed] = useState<{ severity: Level; likelihood: Level } | null>(null);
  const [place, setPlace] = useState({ left: 8, top: 8 });
  const category = matrix.categories.find((c) => c.id === categoryId) ?? matrix.categories[0]!;
  const rating = ratingOf(matrix, entry, stage.id);
  const chosenSeverity = rating.severities[category.id];
  const chosenLikelihood = rating.likelihood;
  const lastKey = useRef<'severity' | 'likelihood'>('likelihood');
  const codeBuffer = useRef<{ text: string; timer?: ReturnType<typeof setTimeout> }>({ text: '' });
  const picked = useRef<{ severity: boolean; likelihood: boolean; hadBoth: boolean }>({
    severity: false,
    likelihood: false,
    hadBoth: Boolean(chosenSeverity && chosenLikelihood),
  });
  const box = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = box.current!;
    setPlace(beside(anchor.getBoundingClientRect(), element.offsetWidth, element.offsetHeight));
  }, [anchor, categoryId]);

  // Take the cursor on opening, and give it back to the button on closing.
  useLayoutEffect(() => {
    box.current?.focus();
    const buf = codeBuffer.current;
    return () => {
      clearTimeout(buf.timer);
      anchor.focus();
    };
  }, [anchor]);

  const switchCategory = (nextId: string) => {
    setCategoryId(nextId);
    picked.current = {
      severity: false,
      likelihood: false,
      hadBoth: Boolean(rating.severities[nextId] && rating.likelihood),
    };
  };

  const choose = (values: { severity?: Level; likelihood?: Level }, fromClick = false) => {
    onRate({
      ...(values.severity && { [severityKey(stage.id, category.id)]: values.severity.id }),
      ...(values.likelihood && { [likelihoodKey(stage.id)]: values.likelihood.id }),
    });
    if (values.severity) picked.current.severity = true;
    if (values.likelihood) picked.current.likelihood = true;

    const hasSev = Boolean(values.severity || chosenSeverity || picked.current.severity);
    const hasLik = Boolean(values.likelihood || chosenLikelihood || picked.current.likelihood);
    const bothChosenNow = fromClick
      ? hasSev && hasLik
      : picked.current.hadBoth
        ? picked.current.severity && picked.current.likelihood
        : hasSev && hasLik;

    if (bothChosenNow) {
      if (matrix.categories.length <= 1) {
        onClose();
      } else {
        const allRated = matrix.categories.every((c) => c.id === category.id ? hasSev : Boolean(rating.severities[c.id]));
        if (allRated) onClose();
      }
    }
  };

  const clear = () => {
    const keys = [likelihoodKey(stage.id), ...matrix.categories.map((c) => severityKey(stage.id, c.id))];
    onRate(Object.fromEntries(keys.map((key) => [key, ''])));
    picked.current = { severity: false, likelihood: false, hadBoth: false };
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') return onClose();
    if (event.ctrlKey || event.altKey || event.metaKey || event.key.length !== 1) return;
    const ch = event.key.toLowerCase();
    const buf = codeBuffer.current;
    clearTimeout(buf.timer);
    const candidate = `${buf.text}${ch}`;
    const hasExact = (code: string) =>
      matrix.severities.some((l) => l.code.toLowerCase() === code) ||
      matrix.likelihoods.some((l) => l.code.toLowerCase() === code);
    const hasPrefix = (code: string) =>
      matrix.severities.some((l) => l.code.toLowerCase().startsWith(code) && l.code.length > code.length) ||
      matrix.likelihoods.some((l) => l.code.toLowerCase().startsWith(code) && l.code.length > code.length);
    const typed = hasExact(candidate) || hasPrefix(candidate) ? candidate : ch;
    const asSeverity = matrix.severities.find((l) => l.code.toLowerCase() === typed);
    const asLikelihood = matrix.likelihoods.find((l) => l.code.toLowerCase() === typed);
    if (!asSeverity && !asLikelihood) {
      if (hasPrefix(typed)) {
        event.preventDefault();
        buf.text = typed;
        buf.timer = setTimeout(() => {
          buf.text = '';
        }, 650);
      } else {
        buf.text = '';
      }
      return;
    }
    event.preventDefault();
    if (hasPrefix(typed)) {
      buf.text = typed;
      buf.timer = setTimeout(() => {
        buf.text = '';
      }, 650);
    } else {
      buf.text = '';
    }
    // When both scales use the same codes, severity comes first and then frequency.
    const severityNext = asSeverity && (!asLikelihood || lastKey.current === 'likelihood');
    lastKey.current = severityNext ? 'severity' : 'likelihood';
    choose(severityNext ? { severity: asSeverity } : { likelihood: asLikelihood });
  };

  // Draw the grid the way the team draws it, worst or most frequent at the top.
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse();
  const across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const pair = (row: Level, column: Level) =>
    matrix.severityOnRows ? { severity: row, likelihood: column } : { severity: column, likelihood: row };

  // The panel describes the square being pointed at, or else the one chosen.
  const severity = pointed?.severity ?? chosenSeverity;
  const likelihood = pointed?.likelihood ?? chosenLikelihood;
  const rank = severity && likelihood && rankAt(matrix, likelihood.id, severity.id);
  const lit = (level: Level) => (level === severity || level === likelihood ? 'lit' : undefined);
  const target = severity && lopa?.target(severity.id);

  return createPortal(
    <div className="flyout-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="picker"
        role="dialog"
        aria-modal="true"
        aria-label={`Risk matrix: ${stage.name}`}
        tabIndex={-1}
        ref={box}
        style={place}
        onKeyDown={onKeyDown}
      >
        <div className="title">
          <h2>{stage.name}</h2>
          <span className="keys-hint">
            Type the codes: {matrix.severities.at(-1)?.code} then {matrix.likelihoods[0]?.code}
          </span>
          <button type="button" className="close" onClick={onClose}>
            Done
          </button>
        </div>
        {matrix.categories.length > 1 && (
          <div className="tabs" role="group" aria-label="Consequence category">
            {matrix.categories.map((c) => (
              <button type="button" key={c.id} aria-pressed={c.id === category.id} onClick={() => switchCategory(c.id)}>
                {c.name} <small>{rating.severities[c.id]?.code ?? '–'}</small>
              </button>
            ))}
          </div>
        )}
        <div className="body-row">
          <table className="pick" onMouseLeave={() => setPointed(null)}>
            <tbody>
              {down.map((row) => (
                <tr key={row.id}>
                  <th scope="row" className={lit(row)}>
                    {levelLabel(row)}
                  </th>
                  {across.map((column) => {
                    const square = pair(row, column);
                    const here = rankAt(matrix, square.likelihood.id, square.severity.id)!;
                    return (
                      <td key={column.id}>
                        <button
                          type="button"
                          className="pick-cell"
                          style={{ background: here.color, color: textOn(here.color) }}
                          aria-pressed={square.severity === chosenSeverity && square.likelihood === chosenLikelihood}
                          aria-label={`${square.severity.name}, ${square.likelihood.name}: ${here.name}`}
                          onMouseEnter={() => setPointed(square)}
                          onFocus={() => setPointed(square)}
                          onClick={() => choose(square, true)}
                        >
                          <span className="pick-code">
                            {square.severity.code}
                            {square.likelihood.code}
                          </span>
                          <span className="pick-rank">{here.name}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td />
                {across.map((column) => (
                  <th scope="col" key={column.id} className={lit(column)}>
                    {levelLabel(column)}
                  </th>
                ))}
              </tr>
            </tbody>
          </table>
          <aside role="status">
            <p className="result">
              {rank ? `${severity.code}${likelihood.code} · ${rank.name}` : 'Pick a severity and a frequency'}
            </p>
            {severity && (
              <p>
                <strong>Severity {levelLabel(severity)}.</strong> {severity.byCategory[category.id]}
              </p>
            )}
            {likelihood && (
              <p>
                <strong>Frequency {levelLabel(likelihood)}.</strong> {likelihood.description}
                {likelihood.perYear !== null && ` About ${likelihood.perYear} per year.`}
              </p>
            )}
            {rank && rank.action && <p>{rank.action}</p>}
            {lopa && (
              <div className="lopa-link">
                {target && <p>LOPA target for this severity: {target}.</p>}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    lopa.open();
                  }}
                >
                  Open LOPA for this cause
                </button>
              </div>
            )}
            <button type="button" onClick={clear}>
              Clear rating
            </button>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  );
}
