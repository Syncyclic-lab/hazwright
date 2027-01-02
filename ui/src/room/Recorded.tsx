// The lower half of the Room view: what the team has already recorded, to look back on.
// Multi-consequence causes group under one shared cause cell (rowSpan) instead of repeating full rows (A15).
import { useEffect, useState } from 'react';
import type { History, RecordedRow } from './lookback';

type Props = {
  history: History;
  deviationId: string;
  causeId: string;
  fontScale?: number;
  onScaleChange?: (delta: number) => void;
  onScaleReset?: () => void;
};

const LOPA = 'lopa';

function groupRows(rows: RecordedRow[]): RecordedRow[][] {
  const groups: RecordedRow[][] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last[0]!.causeId === row.causeId && row.subCount > 1 && row.subIndex > 0) {
      last.push(row);
    } else {
      groups.push([row]);
    }
  }
  return groups;
}

export function Recorded({ history, deviationId, causeId, fontScale = 1, onScaleChange, onScaleReset }: Props) {
  // Empty means "follow the scribe". Picking a deviation holds it on screen until released.
  const [picked, setPicked] = useState('');
  const lopa = picked === LOPA && history.lopa.length > 0;
  const held = history.deviations.find((h) => h.id === picked);
  const shown = held ?? history.deviations.find((h) => h.id === deviationId);

  // Keep the cause being discussed in sight. The braces matter: see Commands.tsx.
  useEffect(() => {
    document.querySelector('.recorded [aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [causeId, shown?.id, lopa]);

  const lines = (words: string[]) => words.map((w, i) => <p key={i}>{w}</p>);
  const mergedCols = history.mergedCols ?? history.columns.map((_, i) => i === 0);

  return (
    <div className="recorded" style={fontScale !== 1 ? { fontSize: `calc(max(17px, 0.75em) * ${fontScale})` } : undefined}>
      <nav aria-label="Recorded so far">
        <div className="recorded-nav-head">
          <h2>Recorded so far</h2>
          {onScaleChange && (
            <span className="section-size" aria-label="History text size">
              <button type="button" title="Smaller history text" aria-label="Smaller history text" onClick={() => onScaleChange(-0.15)}>
                −
              </button>
              {fontScale !== 1 && onScaleReset && (
                <button type="button" className="reset" title="Reset history text size" onClick={onScaleReset}>
                  {Math.round(fontScale * 100)}%
                </button>
              )}
              <button type="button" title="Larger history text" aria-label="Larger history text" onClick={() => onScaleChange(0.15)}>
                +
              </button>
            </span>
          )}
        </div>
        {history.lopa.length > 0 && (
          <button type="button" aria-pressed={lopa} onClick={() => setPicked(LOPA)}>
            LOPA sheets ({history.lopa.length})
          </button>
        )}
        {history.deviations.map((h) => (
          <button
            type="button"
            key={h.id}
            aria-pressed={!lopa && h.id === shown?.id}
            onClick={() => setPicked(h.id === deviationId ? '' : h.id)}
          >
            {h.node}. {h.deviation} ({h.causeCount ?? h.causes.length}){h.id === deviationId && ' · now'}
          </button>
        ))}
      </nav>
      <div>
        {(lopa || (held && held.id !== deviationId)) && (
          <button type="button" className="back" onClick={() => setPicked('')}>
            Back to what is being discussed
          </button>
        )}
        {lopa ? (
          <table>
            <thead>
              <tr>
                {['LOPA sheet', 'Initiating event', 'Counted layers', 'Result', 'Target', 'Answer'].map((name) => (
                  <th key={name}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.lopa.map((row) => (
                <tr key={row.id}>
                  <td>{row.title}</td>
                  <td>{row.event}</td>
                  <td>{lines(row.layers)}</td>
                  <td>{row.result}</td>
                  <td>{row.target}</td>
                  <td>{row.answer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : shown ? (
          <table>
            <thead>
              <tr>
                {history.columns.map((name, i) => (
                  <th key={i}>{name}</th>
                ))}
              </tr>
            </thead>
            {groupRows(shown.causes).map((grp) => {
              const span = grp.length;
              return (
                <tbody key={grp[0]!.causeId} className="recorded-cause-group" data-cause={grp[0]!.causeId}>
                  {grp.map((c, idx) => (
                    <tr
                      key={c.id}
                      data-scenario={c.id}
                      className={idx > 0 ? 'is-subrow' : undefined}
                      aria-current={c.id === causeId || undefined}
                    >
                      {c.cells.map((cell, colIdx) => {
                        const isMerged = Boolean(mergedCols[colIdx]);
                        if (isMerged && idx > 0) return null;
                        return (
                          <td
                            key={colIdx}
                            rowSpan={isMerged && span > 1 ? span : undefined}
                            className={isMerged ? 'merged-cause-cell' : undefined}
                          >
                            {lines(cell)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        ) : (
          <p className="none">Nothing recorded for this deviation yet.</p>
        )}
      </div>
    </div>
  );
}
