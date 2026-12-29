// Study quality & completeness checker screen.
// Shows audit findings across HAZOP, risk matrix, LOPA, and revalidation review,
// with filtering, search, jump-to-cell navigation, and deviation status controls.
import { useMemo, useState } from 'react';
import type { Entries, Index } from './model';
import {
  auditStudy,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  DEVIATION_STATUS_LABELS,
  DEVIATION_STATUS_OPTIONS,
  deviationOverviews,
  deviationStatusOf,
  filterFindings,
  healthLabel,
  SEVERITY_LABELS,
  SEVERITY_ORDER,
  type DeviationStatus,
  type FindingCategory,
  type FindingSeverity,
  type JumpTarget,
  type QualityAudit,
} from './quality';
import { Button } from './ui';
import './quality.scss';

export type QualityScreenProps = {
  entries: Entries;
  index: Index;
  /** Optional precomputed audit (avoids recomputing when App.tsx already computes it for StatusBar). */
  audit?: QualityAudit;
  onJump: (target: JumpTarget) => void;
  onSetDeviationStatus: (deviationId: string, status: DeviationStatus) => void;
};

export function QualityScreen({ entries, index, audit: providedAudit, onJump, onSetDeviationStatus }: QualityScreenProps) {
  const [severity, setSeverity] = useState<FindingSeverity | 'all'>('all');
  const [category, setCategory] = useState<FindingCategory | 'all'>('all');
  const [query, setQuery] = useState('');

  const audit = useMemo(() => providedAudit ?? auditStudy(entries, index), [providedAudit, entries, index]);
  const deviations = useMemo(() => deviationOverviews(index), [index]);
  const visible = useMemo(
    () => filterFindings(audit.findings, { severity, category, query }),
    [audit.findings, severity, category, query],
  );

  const hasFilters = severity !== 'all' || category !== 'all' || query.trim().length > 0;
  const resetFilters = () => {
    setSeverity('all');
    setCategory('all');
    setQuery('');
  };

  const { counts, health } = audit;
  const statusText = healthLabel(health.score, counts);
  const healthClass = counts.error > 0 ? 'is-error' : counts.warning > 0 || health.score < 95 ? 'is-warn' : 'is-healthy';
  const deviationsDone = health.deviationsWithCauses + health.deviationsResolved;
  const emptyDeviations = deviations.filter((d) => d.causeCount === 0);

  const toggleSeverity = (next: FindingSeverity) => setSeverity((cur) => (cur === next ? 'all' : next));

  return (
    <main className="quality-screen" aria-label="Study quality checker">
      <div className="quality-inner">
        <header className="quality-head">
          <div>
            <h1>Study quality</h1>
            <p>
              Checks unrated causes, missing safeguards, orphan recommendations, revalidation review status, and HAZOP↔LOPA / IPL rules.
            </p>
          </div>
          <div className={`quality-health ${healthClass}`} role="status" aria-live="polite">
            <span className="quality-score">{health.score}</span>
            <span>{statusText}</span>
          </div>
        </header>

        <section className="quality-summary" aria-label="Quality summary">
          <button
            type="button"
            className={`quality-stat${counts.error > 0 ? ' is-error' : ''}`}
            aria-pressed={severity === 'error'}
            onClick={() => toggleSeverity('error')}
          >
            <span className="label">Errors</span>
            <span className="value">{counts.error}</span>
            <span className="meta">Must resolve</span>
          </button>
          <button
            type="button"
            className={`quality-stat${counts.warning > 0 ? ' is-warning' : ''}`}
            aria-pressed={severity === 'warning'}
            onClick={() => toggleSeverity('warning')}
          >
            <span className="label">Warnings</span>
            <span className="value">{counts.warning}</span>
            <span className="meta">Review recommended</span>
          </button>
          <button
            type="button"
            className={`quality-stat${counts.info > 0 ? ' is-info' : ''}`}
            aria-pressed={severity === 'info'}
            onClick={() => toggleSeverity('info')}
          >
            <span className="label">Info</span>
            <span className="value">{counts.info}</span>
            <span className="meta">Open items</span>
          </button>
          <div className={`quality-stat${health.deviations > 0 && health.deviationsEmpty === 0 ? ' is-healthy' : ''}`}>
            <span className="label">Deviations</span>
            <span className="value">
              {deviationsDone}/{health.deviations}
            </span>
            <span className="meta">
              {health.deviationsResolved > 0 ? `${health.deviationsResolved} marked` : `${health.deviationsEmpty} empty`}
            </span>
          </div>
          <div className={`quality-stat${health.causes > 0 && health.causesFullyRated === health.causes ? ' is-healthy' : ''}`}>
            <span className="label">Causes rated</span>
            <span className="value">
              {health.causesFullyRated}/{health.causes}
            </span>
            <span className="meta">
              {health.causesWithConsequence}/{health.causes} consequences
            </span>
          </div>
          <div className={`quality-stat${health.lopaSheets > 0 && health.lopaMet === health.lopaSheets ? ' is-healthy' : ''}`}>
            <span className="label">LOPA met</span>
            <span className="value">
              {health.lopaMet}/{health.lopaSheets}
            </span>
            <span className="meta">
              {health.lopaShort} short · {health.lopaIncomplete} incomplete
            </span>
          </div>
        </section>

        <section className="quality-filters" aria-label="Filter findings">
          <div className="quality-filter-group" role="group" aria-label="Filter by severity">
            <button
              type="button"
              className="quality-filter-pill"
              aria-pressed={severity === 'all'}
              onClick={() => setSeverity('all')}
            >
              All ({counts.total})
            </button>
            {SEVERITY_ORDER.map((sev) => (
              <button
                key={sev}
                type="button"
                className="quality-filter-pill"
                aria-pressed={severity === sev}
                onClick={() => setSeverity(sev)}
              >
                {SEVERITY_LABELS[sev]} ({counts[sev]})
              </button>
            ))}
          </div>

          <select
            className="quality-category-select"
            aria-label="Filter by category"
            value={category}
            onChange={(event) => setCategory(event.target.value as FindingCategory | 'all')}
          >
            <option value="all">All categories ({counts.total})</option>
            {CATEGORY_ORDER.map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat]} ({counts.byCategory[cat]})
              </option>
            ))}
          </select>

          <input
            type="search"
            className="quality-search"
            aria-label="Search findings"
            placeholder="Search findings, nodes, deviations, safeguards, recommendations, layers…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />

          {hasFilters && (
            <Button kind="subtle" onClick={resetFilters}>
              Reset filters
            </Button>
          )}
        </section>

        <section aria-labelledby="quality-findings-title">
          <div className="quality-findings-head">
            <h2 id="quality-findings-title">Findings</h2>
            <span>
              Showing {visible.length} of {counts.total}
            </span>
          </div>

          {visible.length === 0 ? (
            <div className="quality-empty" role="status">
              <h3>{counts.total === 0 ? 'No quality issues found' : 'No findings match these filters'}</h3>
              <p>
                {counts.total === 0
                  ? health.deviations === 0 && health.lopaSheets === 0
                    ? 'Add nodes, deviations, causes, or LOPA sheets to run completeness and consistency checks.'
                    : 'Every deviation, cause, safeguard, recommendation, risk rating, and LOPA/IPL check passed.'
                  : 'Try clearing your search or widening the severity and category filters.'}
              </p>
              {hasFilters && <Button onClick={resetFilters}>Clear filters</Button>}
            </div>
          ) : (
            <ul className="quality-findings">
              {visible.map((finding) => {
                const deviationId = finding.rule === 'empty-deviation' ? finding.target.deviationId : undefined;
                const devEntry = deviationId ? entries.get(deviationId) : undefined;
                const currentStatus: DeviationStatus = devEntry ? deviationStatusOf(devEntry) : '';
                const jumpText = finding.target.view === 'lopa' ? 'Open LOPA →' : 'Open HAZOP →';

                return (
                  <li key={finding.id} className={`quality-finding sev-${finding.severity}`}>
                    <button
                      type="button"
                      className="quality-finding-main"
                      onClick={() => onJump(finding.target)}
                    >
                      <div className="quality-finding-top">
                        <span className={`quality-badge sev-${finding.severity}`}>
                          {SEVERITY_LABELS[finding.severity]}
                        </span>
                        <span className="quality-badge cat">{CATEGORY_LABELS[finding.category]}</span>
                        <span className="quality-finding-location">{finding.location}</span>
                        <span className="quality-finding-jump">{jumpText}</span>
                      </div>
                      <span className="quality-finding-title">{finding.title}</span>
                      <span className="quality-finding-detail">{finding.detail}</span>
                    </button>

                    {deviationId && (
                      <div className="quality-finding-actions">
                        <label htmlFor={`status-${finding.id}`}>Status</label>
                        <select
                          id={`status-${finding.id}`}
                          aria-label={`Status for ${finding.location}`}
                          value={currentStatus}
                          onChange={(event) => onSetDeviationStatus(deviationId, event.target.value as DeviationStatus)}
                        >
                          {DEVIATION_STATUS_OPTIONS.map((opt) => (
                            <option key={opt || 'open'} value={opt}>
                              {DEVIATION_STATUS_LABELS[opt]}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {deviations.length > 0 && (
          <details className="quality-deviations" open={emptyDeviations.length > 0 && counts.total === emptyDeviations.length}>
            <summary>
              <strong>Deviation status</strong>
              <span>
                {deviationsDone}/{deviations.length} addressed ({emptyDeviations.length} empty)
              </span>
            </summary>
            <div className="quality-deviations-body">
              <table className="quality-deviations-table">
                <thead>
                  <tr>
                    <th scope="col">Node</th>
                    <th scope="col">Deviation</th>
                    <th scope="col">Causes</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {deviations.map((dev) => (
                    <tr key={dev.deviationId}>
                      <td>{dev.nodeName}</td>
                      <td>
                        <button
                          type="button"
                          className="quality-dev-link"
                          onClick={() =>
                            onJump({ view: 'hazop', nodeId: dev.nodeId, deviationId: dev.deviationId })
                          }
                        >
                          {dev.deviationName}
                        </button>
                      </td>
                      <td className="quality-dev-count">{dev.causeCount}</td>
                      <td>
                        {dev.causeCount > 0 ? (
                          <span className="quality-badge cat">Has causes</span>
                        ) : (
                          <select
                            aria-label={`Status for ${dev.nodeName} · ${dev.deviationName}`}
                            value={dev.status}
                            onChange={(event) =>
                              onSetDeviationStatus(dev.deviationId, event.target.value as DeviationStatus)
                            }
                          >
                            {DEVIATION_STATUS_OPTIONS.map((opt) => (
                              <option key={opt || 'open'} value={opt}>
                                {DEVIATION_STATUS_LABELS[opt]}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>
    </main>
  );
}
