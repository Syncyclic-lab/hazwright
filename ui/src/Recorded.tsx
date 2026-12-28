// The lower half of the Room view: what the team has already recorded, to look back on.
import { useEffect, useState } from 'react';
import type { History } from './lookback';

type Props = { history: History; deviationId: string; causeId: string };

const LOPA = 'lopa';

export function Recorded({ history, deviationId, causeId }: Props) {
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

  return (
    <div className="recorded">
      <nav aria-label="Recorded so far">
        <h2>Recorded so far</h2>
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
            {h.node}. {h.deviation} ({h.causes.length}){h.id === deviationId && ' · now'}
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
            <tbody>
              {shown.causes.map((c) => (
                <tr key={c.id} aria-current={c.id === causeId || undefined}>
                  {c.cells.map((cell, i) => (
                    <td key={i}>{lines(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="none">Nothing recorded for this deviation yet.</p>
        )}
      </div>
    </div>
  );
}
