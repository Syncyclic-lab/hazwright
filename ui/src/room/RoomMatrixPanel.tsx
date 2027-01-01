// Projector-ready Risk Matrix panel for Room view (full-screen or split-screen, A13).
// Displays the study's matrix with high-contrast labels and highlights the active scenario's
// Before-safeguards and After-safeguards ratings directly on the grid.
import type { RoomMatrixContext } from '../study/model';
import { textOn } from '../study/risk';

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
  const activeRankIds = new Set<string>();
  for (const p of pins) {
    const lIdx = likelihoods.findIndex((l) => l.id === p.likId);
    const sIdx = severities.findIndex((s) => s.id === p.sevId);
    const rId = cells[lIdx]?.[sIdx];
    if (rId) activeRankIds.add(rId);
  }
  const dense = rowItems.length >= 6 || colItems.length >= 6;
  const panelClass = ['room-matrix-panel', compact ? 'is-compact' : '', dense ? 'is-dense' : ''].filter(Boolean).join(' ');

  return (
    <section className={panelClass} aria-label="Risk matrix">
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
                {severityOnRows ? 'Sev \\ Freq' : 'Freq \\ Sev'}
              </th>
              {colItems.map((col) => (
                <th key={col.id} title={`${col.code} ${col.name}`}>
                  <span className="axis-code">{col.code}</span>
                  <span className="axis-name">{col.name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowItems.map((row) => (
              <tr key={row.id}>
                <th scope="row" title={`${row.code} ${row.name}`}>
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
          {risks.map((r) => {
            const isCurrent = activeRankIds.has(r.id);
            return (
              <li key={r.id} className={isCurrent ? 'is-current-rank' : undefined} title={r.action || r.name}>
                <span className="swatch" style={{ background: r.color, color: textOn(r.color) }}>
                  {r.name}
                </span>
                {isCurrent && r.action && <span className="action">{r.action}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
