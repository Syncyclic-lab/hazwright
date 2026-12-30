// Projector-ready Risk Matrix panel for Room view (full-screen or split-screen, A13).
// Displays the study's matrix with high-contrast labels and highlights the active scenario's
// Before-safeguards and After-safeguards ratings directly on the grid.
import type { RoomMatrixContext } from './model';
import { textOn } from './risk';

type Props = {
  context: RoomMatrixContext | undefined;
  compact?: boolean;
};

export function RoomMatrixPanel({ context, compact }: Props) {
  if (!context || !context.severities.length || !context.likelihoods.length) {
    return (
      <section className="room-matrix-panel" aria-label="Risk matrix">
        <div className="room-panel-head">
          <h2>Risk Matrix</h2>
        </div>
        <p className="none">No risk matrix configured for this study.</p>
      </section>
    );
  }

  const { severities, likelihoods, risks, cells, severityOnRows, pins } = context;
  const riskById = new Map(risks.map((r) => [r.id, r]));

  const pinsAt = (sevId: string, likId: string) =>
    pins.filter((p) => p.sevId === sevId && p.likId === likId);

  // Display rows from highest level to lowest (standard PHA orientation: top-right = highest risk).
  const rowItems = severityOnRows ? [...severities].reverse() : [...likelihoods].reverse();
  const colItems = severityOnRows ? likelihoods : severities;

  return (
    <section className={compact ? 'room-matrix-panel is-compact' : 'room-matrix-panel'} aria-label="Risk matrix">
      <div className="room-panel-head">
        <h2>Risk Matrix</h2>
        {pins.length > 0 && (
          <div className="room-matrix-pins">
            {pins.map((p, idx) => (
              <span
                key={p.stageId}
                className={idx === 0 ? 'matrix-pin-chip is-before' : 'matrix-pin-chip is-after'}
                style={{ background: p.color, color: p.ink }}
              >
                {p.stageName}: <strong>{p.label}</strong>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="room-matrix-scroll">
        <table className="room-matrix-table">
          <thead>
            <tr>
              <th className="corner">
                {severityOnRows ? 'Severity \\ Likelihood' : 'Likelihood \\ Severity'}
              </th>
              {colItems.map((col) => (
                <th key={col.id}>
                  <span className="axis-code">{col.code}</span>
                  <span className="axis-name">{col.name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowItems.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  <span className="axis-code">{row.code}</span>
                  <span className="axis-name">{row.name}</span>
                </th>
                {colItems.map((col) => {
                  const sevId = severityOnRows ? row.id : col.id;
                  const likId = severityOnRows ? col.id : row.id;
                  const lIdx = likelihoods.findIndex((l) => l.id === likId);
                  const sIdx = severities.findIndex((s) => s.id === sevId);
                  const riskId = cells[lIdx]?.[sIdx];
                  const risk = riskId ? riskById.get(riskId) : undefined;
                  const bg = risk?.color ?? '#e5e7eb';
                  const fg = textOn(bg);
                  const hit = pinsAt(sevId, likId);
                  const cls = [
                    'matrix-cell',
                    hit.length > 0 ? 'is-active-pin' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <td
                      key={`${row.id}-${col.id}`}
                      className={cls}
                      data-active-pin={hit.length > 0 ? hit.map((h) => h.stageId).join(',') : undefined}
                      style={{ background: bg, color: fg }}
                    >
                      <span className="cell-rank">{risk?.name ?? '—'}</span>
                      {hit.length > 0 && (
                        <span className="cell-pin-badges">
                          {hit.map((h, i) => (
                            <span key={h.stageId} className={i === 0 ? 'pin-tag is-before' : 'pin-tag is-after'}>
                              {h.stageName.split(' ')[0]}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {risks.length > 0 && (
        <ul className="room-matrix-legend" aria-label="Risk rank legend">
          {risks.map((r) => (
            <li key={r.id}>
              <span className="swatch" style={{ background: r.color, color: textOn(r.color) }}>
                {r.name}
              </span>
              {r.action && <span className="action">{r.action}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
