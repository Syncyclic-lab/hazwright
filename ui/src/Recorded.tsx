// The lower half of the Room view: what the team has already recorded, to look back on.
import { useEffect, useState } from 'react';
import type { Recorded as Past } from './model';

type Props = { history: Past[]; deviationId: string; causeId: string };

export function Recorded({ history, deviationId, causeId }: Props) {
  // Empty means "follow the scribe". Picking a deviation holds it on screen until released.
  const [picked, setPicked] = useState('');
  const held = history.find((h) => h.id === picked);
  const shown = held ?? history.find((h) => h.id === deviationId);

  // Keep the cause being discussed in sight. The braces matter: see Commands.tsx.
  useEffect(() => {
    document.querySelector('.recorded [aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [causeId, shown?.id]);

  const lines = (words: string[]) => words.map((w, i) => <p key={i}>{w}</p>);

  return (
    <div className="recorded">
      <nav aria-label="Recorded so far">
        <h2>Recorded so far</h2>
        {history.map((h) => (
          <button
            type="button"
            key={h.id}
            aria-pressed={h.id === shown?.id}
            onClick={() => setPicked(h.id === deviationId ? '' : h.id)}
          >
            {h.node}. {h.deviation} ({h.causes.length}){h.id === deviationId && ' · now'}
          </button>
        ))}
      </nav>
      <div>
        {held && held.id !== deviationId && (
          <button type="button" className="back" onClick={() => setPicked('')}>
            Back to what is being discussed
          </button>
        )}
        {shown ? (
          <table>
            <thead>
              <tr>
                <th>Cause</th>
                <th>Consequence</th>
                <th>Safeguards</th>
                <th>Recommendations</th>
              </tr>
            </thead>
            <tbody>
              {shown.causes.map((c) => (
                <tr key={c.id} aria-current={c.id === causeId || undefined}>
                  <td>{c.cause}</td>
                  <td>{c.consequence}</td>
                  <td>{lines(c.safeguards)}</td>
                  <td>{lines(c.recommendations)}</td>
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
