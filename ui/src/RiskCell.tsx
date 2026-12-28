// The risk rating of one entry at one stage: a button that shows it, and a
// box to choose it. Click a square of the grid, or type the two codes, such
// as 4 then C.
//
// To put a rating on any screen:
//   <RiskCell matrix={matrixOf(entries)} entry={cause} stage={stage}
//             onRate={(values) => send({ do: 'setValues', id: cause.id, values })} />
import { useEffect, useRef, useState } from 'react';
import type { Entry } from './model';
import {
  likelihoodKey,
  rankAt,
  ratingOf,
  ratingText,
  severityKey,
  textOn,
  type Level,
  type Matrix,
  type Named,
} from './risk';

type Props = {
  matrix: Matrix;
  entry: Entry;
  stage: Named;
  onRate: (values: Record<string, string>) => void;
};

export function RiskCell({ matrix, entry, stage, onRate }: Props) {
  const [open, setOpen] = useState(false);
  const rating = ratingOf(matrix, entry, stage.id);
  const text = ratingText(rating);
  const risk = rating.worst?.risk;
  return (
    <>
      <button
        className={text ? 'rating' : 'rating empty'}
        style={risk && { background: risk.color, color: textOn(risk.color) }}
        aria-label={`${stage.name}: ${text || 'not rated'}. Change rating`}
        onClick={() => setOpen(true)}
      >
        {text || 'Rate'}
      </button>
      {open && <Picker matrix={matrix} entry={entry} stage={stage} onRate={onRate} onClose={() => setOpen(false)} />}
    </>
  );
}

function Picker({ matrix, entry, stage, onRate, onClose }: Props & { onClose: () => void }) {
  const [categoryId, setCategoryId] = useState(matrix.categories[0]?.id ?? '');
  const category = matrix.categories.find((c) => c.id === categoryId) ?? matrix.categories[0]!;
  const rating = ratingOf(matrix, entry, stage.id);
  const severity = rating.severities[category.id];
  const likelihood = rating.likelihood;
  const lastKey = useRef<'severity' | 'likelihood'>('likelihood');
  const box = useRef<HTMLDivElement>(null);

  // Take the cursor on opening, and give it back to the button on closing.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => from?.focus();
  }, []);

  const choose = (values: { severity?: Level; likelihood?: Level }) =>
    onRate({
      ...(values.severity && { [severityKey(stage.id, category.id)]: values.severity.id }),
      ...(values.likelihood && { [likelihoodKey(stage.id)]: values.likelihood.id }),
    });

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') return onClose();
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    const asSeverity = matrix.severities.find((l) => l.code.toLowerCase() === key);
    const asLikelihood = matrix.likelihoods.find((l) => l.code.toLowerCase() === key);
    if (!asSeverity && !asLikelihood) return;
    event.preventDefault();
    // When both scales use the same codes, severity comes first and then likelihood.
    const severityNext = asSeverity && (!asLikelihood || lastKey.current === 'likelihood');
    lastKey.current = severityNext ? 'severity' : 'likelihood';
    choose(severityNext ? { severity: asSeverity } : { likelihood: asLikelihood });
  };

  // Draw the grid the way the team draws it, worst or most frequent at the top.
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse();
  const across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const pair = (row: Level, column: Level) =>
    matrix.severityOnRows ? { severity: row, likelihood: column } : { severity: column, likelihood: row };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="picker"
        role="dialog"
        aria-modal="true"
        aria-label={`Rate risk: ${stage.name}`}
        tabIndex={-1}
        ref={box}
        onKeyDown={onKeyDown}
      >
        <h2>{stage.name}</h2>
        <p className="hint">
          Click a square, or type the severity code and the likelihood code.
          {matrix.categories.length > 1 && ' Likelihood is shared by every category.'}
        </p>
        {matrix.categories.length > 1 && (
          <div className="tabs" role="group" aria-label="Consequence category">
            {matrix.categories.map((c) => (
              <button key={c.id} aria-pressed={c.id === category.id} onClick={() => setCategoryId(c.id)}>
                {c.name}
                <small>{rating.severities[c.id]?.code ?? '–'}</small>
              </button>
            ))}
          </div>
        )}
        <table className="pick">
          <tbody>
            {down.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  {row.code} {row.name}
                </th>
                {across.map((column) => {
                  const chosen = pair(row, column);
                  const rank = rankAt(matrix, chosen.likelihood.id, chosen.severity.id)!;
                  const meaning = chosen.severity.byCategory[category.id];
                  return (
                    <td key={column.id}>
                      <button
                        style={{ background: rank.color, color: textOn(rank.color) }}
                        aria-pressed={chosen.severity === severity && chosen.likelihood === likelihood}
                        aria-label={`${chosen.severity.name}, ${chosen.likelihood.name}: ${rank.name}`}
                        title={meaning || rank.action}
                        onClick={() => {
                          choose(chosen);
                          if (matrix.categories.length === 1) onClose();
                        }}
                      >
                        {chosen.severity.code}
                        {chosen.likelihood.code}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <td />
              {across.map((column) => (
                <th scope="col" key={column.id}>
                  {column.code} {column.name}
                </th>
              ))}
            </tr>
          </tbody>
        </table>
        <p className="chosen" role="status">
          {severity ? `${category.name}: ${severity.byCategory[category.id] || severity.name}` : 'Severity not chosen'}
          {' · '}
          {likelihood ? likelihood.name : 'Likelihood not chosen'}
          {rating.worst && ` · ${rating.worst.risk.name}. ${rating.worst.risk.action}`}
        </p>
        <div className="buttons">
          <button
            className="plain"
            onClick={() =>
              onRate(
                Object.fromEntries(
                  [likelihoodKey(stage.id), ...matrix.categories.map((c) => severityKey(stage.id, c.id))].map((key) => [
                    key,
                    '',
                  ]),
                ),
              )
            }
          >
            Clear rating
          </button>
          <button className="main" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
