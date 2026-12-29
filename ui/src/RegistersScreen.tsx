// Interactive Registers screen: Recommendations, Safeguards / IPLs, High-Risk Scenarios.
import { useMemo, useState } from 'react';
import type { Action } from './api';
import type { Entries } from './model';
import {
  buildRegisters,
  filterRecommendations,
  filterSafeguards,
  filterScenarios,
  sortRecommendations,
  sortSafeguards,
  sortScenarios,
  type CauseRefInfo,
  type LopaGapSummary,
  type RecommendationRow,
  type RecommendationSortKey,
  type RegisterTab,
  type RiskSummary,
  type SafeguardRow,
  type SafeguardSortKey,
  type ScenarioSortKey,
  type SortDirection,
} from './registers';
import { textOn } from './risk';
import type { JumpTarget } from './search';
import { Button } from './ui';
import './registers.scss';

export type RegistersScreenProps = {
  entries: Entries;
  initialTab?: RegisterTab;
  onJump: (target: JumpTarget) => void;
  /** Reword a safeguard or recommendation via Action::EditItem. */
  onEditItem?: (linkId: string, text: string, everywhere: boolean) => void;
  /** Optional fallback action dispatcher if `onEditItem` is not supplied. */
  onSend?: (action: Action) => void;
  /** Open or generate a BowTie diagram directly from a High-Risk Scenario cause. */
  onOpenBowtieFromScenario?: (causeId: string) => void;
  undo?: string | null;
  onUndo?: () => void;
};

type EditingItem = {
  itemId: string;
  linkId: string;
  text: string;
  everywhere: boolean;
  causeCount: number;
};

const TAB_LABELS: { id: RegisterTab; label: string; about: string }[] = [
  {
    id: 'recommendations',
    label: 'Recommendations',
    about: 'Every recommendation once, with linked causes, risk ranks, and LOPA gaps.',
  },
  {
    id: 'safeguards',
    label: 'Safeguards / IPLs',
    about: 'Every safeguard once, showing credited LOPA sheets and common-cause reuse warnings.',
  },
  {
    id: 'scenarios',
    label: 'High-Risk Scenarios',
    about: 'All HAZOP causes ranked by severity and likelihood, with missing-rec and missing-LOPA filters.',
  },
];

function RiskBadge({ risk }: { risk: RiskSummary | null }) {
  if (!risk) return <span className="reg-muted">—</span>;
  return (
    <span
      className="reg-risk-chip"
      style={{ backgroundColor: risk.riskColor, color: textOn(risk.riskColor) }}
      title={`${risk.stageName}: ${risk.severityCode} ${risk.severityName} / ${risk.likelihoodCode} ${risk.likelihoodName}`}
    >
      {risk.label}
    </span>
  );
}

function LopaPill({ gap, onJump }: { gap: LopaGapSummary; onJump: (t: JumpTarget) => void }) {
  const tone = gap.state === 'short' ? 'danger' : gap.state === 'met' ? 'success' : 'muted';
  return (
    <button
      type="button"
      className={`reg-pill ${tone}`}
      title={gap.reason ?? gap.title}
      onClick={() => onJump({ view: 'lopa', sheetId: gap.sheetId })}
    >
      LOPA {gap.sheetNumber}: {gap.shortAnswer}
      {gap.sil ? ` (${gap.sil})` : ''}
    </button>
  );
}

function CauseLinks({ causes, onJump }: { causes: CauseRefInfo[]; onJump: (t: JumpTarget) => void }) {
  return (
    <div className="reg-link-list">
      {causes.map((c) => (
        <button
          key={`${c.causeId}-${c.linkId ?? ''}`}
          type="button"
          className="reg-ref-btn"
          title={`${c.nodeName} · ${c.deviationName}: ${c.text || '(no cause text)'}`}
          onClick={() =>
            onJump({
              view: 'hazop',
              nodeId: c.nodeId,
              deviationId: c.deviationId,
              scenarioId: c.causeId,
              cell: `${c.causeId}:text`,
            })
          }
        >
          {c.ref}
        </button>
      ))}
    </div>
  );
}

function SortHeader<K extends string>({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
}: {
  label: string;
  sortKey: K;
  activeKey: K;
  direction: SortDirection;
  onSort: (key: K) => void;
}) {
  const isActive = activeKey === sortKey;
  return (
    <th aria-sort={isActive ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="reg-sort-btn" onClick={() => onSort(sortKey)}>
        {label}
        <span className="reg-sort-arrow" aria-hidden="true">
          {isActive ? (direction === 'asc' ? ' ▲' : ' ▼') : ''}
        </span>
      </button>
    </th>
  );
}

export function RegistersScreen({
  entries,
  initialTab = 'recommendations',
  onJump,
  onEditItem,
  onSend,
  onOpenBowtieFromScenario,
  undo,
  onUndo,
}: RegistersScreenProps) {
  const [tab, setTab] = useState<RegisterTab>(initialTab);
  const [search, setSearch] = useState('');
  const [nodeFilter, setNodeFilter] = useState('');
  const [riskFilter, setRiskFilter] = useState('');
  const [lopaGapOnly, setLopaGapOnly] = useState(false);
  const [sharedOnly, setSharedOnly] = useState(false);
  const [warningsOnly, setWarningsOnly] = useState(false);
  const [lopaCountedOnly, setLopaCountedOnly] = useState(false);
  const [missingRecOnly, setMissingRecOnly] = useState(false);
  const [missingLopaOnly, setMissingLopaOnly] = useState(false);
  const [stageFilter, setStageFilter] = useState('');

  const [recSort, setRecSort] = useState<{ key: RecommendationSortKey; dir: SortDirection }>({
    key: 'ref',
    dir: 'asc',
  });
  const [sgSort, setSgSort] = useState<{ key: SafeguardSortKey; dir: SortDirection }>({
    key: 'ref',
    dir: 'asc',
  });
  const [scSort, setScSort] = useState<{ key: ScenarioSortKey; dir: SortDirection }>({
    key: 'rank',
    dir: 'desc',
  });

  const [editing, setEditing] = useState<EditingItem | null>(null);

  const registers = useMemo(() => buildRegisters(entries), [entries]);
  const activeStageId = stageFilter || registers.stages[0]?.id || '';
  const canEdit = Boolean(onEditItem || onSend);

  const recRows = useMemo(() => {
    const filtered = filterRecommendations(registers.recommendations, {
      search,
      nodeId: nodeFilter || undefined,
      riskId: riskFilter || undefined,
      lopaGapOnly,
      sharedOnly,
    });
    return sortRecommendations(filtered, recSort.key, recSort.dir);
  }, [registers.recommendations, search, nodeFilter, riskFilter, lopaGapOnly, sharedOnly, recSort]);

  const sgRows = useMemo(() => {
    const filtered = filterSafeguards(registers.safeguards, {
      search,
      nodeId: nodeFilter || undefined,
      warningsOnly,
      lopaCountedOnly,
    });
    return sortSafeguards(filtered, sgSort.key, sgSort.dir);
  }, [registers.safeguards, search, nodeFilter, warningsOnly, lopaCountedOnly, sgSort]);

  const scRows = useMemo(() => {
    const filtered = filterScenarios(registers.scenarios, {
      search,
      stageId: activeStageId || undefined,
      riskId: riskFilter || undefined,
      nodeId: nodeFilter || undefined,
      missingRec: missingRecOnly,
      missingLopa: missingLopaOnly,
      hasLopaGap: lopaGapOnly,
    });
    return sortScenarios(filtered, scSort.key, scSort.dir, activeStageId || undefined);
  }, [
    registers.scenarios,
    search,
    activeStageId,
    riskFilter,
    nodeFilter,
    missingRecOnly,
    missingLopaOnly,
    lopaGapOnly,
    scSort,
  ]);

  const toggleSort = <K extends string>(
    current: { key: K; dir: SortDirection },
    setter: (next: { key: K; dir: SortDirection }) => void,
    key: K,
    defaultDir: SortDirection = 'asc',
  ) => {
    if (current.key === key) {
      setter({ key, dir: current.dir === 'asc' ? 'desc' : 'asc' });
    } else {
      setter({ key, dir: defaultDir });
    }
  };

  const commitEdit = () => {
    if (!editing) return;
    const trimmed = editing.text.trim();
    if (!trimmed) return;
    if (onEditItem) {
      onEditItem(editing.linkId, trimmed, editing.everywhere);
    } else if (onSend) {
      onSend({ do: 'editItem', link: editing.linkId, text: trimmed, everywhere: editing.everywhere });
    }
    setEditing(null);
  };

  const startEdit = (row: RecommendationRow | SafeguardRow) => {
    if (!row.primaryLinkId) return;
    setEditing({
      itemId: row.itemId,
      linkId: row.primaryLinkId,
      text: row.text,
      everywhere: true,
      causeCount: row.causes.length,
    });
  };

  const renderEditableText = (row: RecommendationRow | SafeguardRow) => {
    const isEditing = editing?.itemId === row.itemId;
    if (isEditing && editing) {
      return (
        <div className="reg-edit-box">
          <textarea
            autoFocus
            rows={2}
            aria-label={`Reword ${row.ref}`}
            value={editing.text}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(null);
              } else if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                commitEdit();
              }
            }}
          />
          <div className="reg-edit-controls">
            {editing.causeCount > 1 && (
              <label className="reg-check">
                <input
                  type="checkbox"
                  checked={editing.everywhere}
                  onChange={(e) => setEditing({ ...editing, everywhere: e.target.checked })}
                />
                Update all {editing.causeCount} causes
              </label>
            )}
            <Button kind="subtle" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button kind="primary" disabled={!editing.text.trim()} onClick={commitEdit}>
              Save
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div className="reg-wording">
        <span>{row.text}</span>
        {canEdit && row.primaryLinkId && (
          <Button
            kind="subtle"
            className="reg-reword-btn"
            aria-label={`Reword ${row.ref}`}
            onClick={() => startEdit(row)}
          >
            Reword
          </Button>
        )}
      </div>
    );
  };

  const counts: Record<RegisterTab, number> = {
    recommendations: registers.recommendations.length,
    safeguards: registers.safeguards.length,
    scenarios: registers.scenarios.length,
  };
  const warningCount = registers.safeguards.filter((s) => s.commonCauseWarning).length;
  const activeTabInfo = TAB_LABELS.find((t) => t.id === tab)!;

  return (
    <div className="registers-screen">
      <header className="reg-header">
        <div>
          <h1>Registers</h1>
          <p>{activeTabInfo.about}</p>
        </div>
        {onUndo && (
          <Button disabled={!undo} onClick={onUndo}>
            {undo ? `Undo: ${undo}` : 'Nothing to undo'}
          </Button>
        )}
      </header>

      <div className="reg-tabs" role="tablist" aria-label="Registers">
        {TAB_LABELS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`reg-tab${tab === item.id ? ' active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <span>{item.label}</span>
            <span className="reg-tab-count">{counts[item.id]}</span>
            {item.id === 'safeguards' && warningCount > 0 && (
              <span className="reg-tab-warn" title={`${warningCount} reuse warnings`}>
                {warningCount} !
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="reg-toolbar">
        <input
          type="search"
          className="reg-search"
          aria-label="Filter register rows"
          placeholder="Search ref, wording, node, cause, or LOPA…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select
          aria-label="Filter by node"
          value={nodeFilter}
          onChange={(e) => setNodeFilter(e.target.value)}
        >
          <option value="">All nodes</option>
          {registers.nodes.map((node) => (
            <option key={node.id} value={node.id}>
              Node {node.number}: {node.name}
            </option>
          ))}
        </select>

        {tab === 'scenarios' && registers.stages.length > 1 && (
          <select
            aria-label="Risk rating stage"
            value={activeStageId}
            onChange={(e) => setStageFilter(e.target.value)}
          >
            {registers.stages.map((stage) => (
              <option key={stage.id} value={stage.id}>
                Stage: {stage.name}
              </option>
            ))}
          </select>
        )}

        {(tab === 'recommendations' || tab === 'scenarios') && (
          <select
            aria-label="Filter by risk rank"
            value={riskFilter}
            onChange={(e) => setRiskFilter(e.target.value)}
          >
            <option value="">All risk ranks</option>
            {[...registers.risks].reverse().map((risk) => (
              <option key={risk.id} value={risk.id}>
                {risk.name}
              </option>
            ))}
            {tab === 'scenarios' && <option value="unrated">Not rated</option>}
          </select>
        )}

        {tab === 'recommendations' && (
          <>
            <label className="reg-check">
              <input type="checkbox" checked={lopaGapOnly} onChange={(e) => setLopaGapOnly(e.target.checked)} />
              LOPA gaps only
            </label>
            <label className="reg-check">
              <input type="checkbox" checked={sharedOnly} onChange={(e) => setSharedOnly(e.target.checked)} />
              Shared only
            </label>
          </>
        )}

        {tab === 'safeguards' && (
          <>
            <label className="reg-check">
              <input type="checkbox" checked={warningsOnly} onChange={(e) => setWarningsOnly(e.target.checked)} />
              Reuse warnings only
            </label>
            <label className="reg-check">
              <input
                type="checkbox"
                checked={lopaCountedOnly}
                onChange={(e) => setLopaCountedOnly(e.target.checked)}
              />
              Credited in LOPA
            </label>
          </>
        )}

        {tab === 'scenarios' && (
          <>
            <label className="reg-check">
              <input type="checkbox" checked={missingRecOnly} onChange={(e) => setMissingRecOnly(e.target.checked)} />
              Missing rec
            </label>
            <label className="reg-check">
              <input
                type="checkbox"
                checked={missingLopaOnly}
                onChange={(e) => setMissingLopaOnly(e.target.checked)}
              />
              Missing LOPA
            </label>
            <label className="reg-check">
              <input type="checkbox" checked={lopaGapOnly} onChange={(e) => setLopaGapOnly(e.target.checked)} />
              LOPA gap
            </label>
          </>
        )}
      </div>

      <div className="reg-table-wrap">
        {tab === 'recommendations' && (
          <table className="reg-table">
            <thead>
              <tr>
                <SortHeader
                  label="Ref"
                  sortKey="ref"
                  activeKey={recSort.key}
                  direction={recSort.dir}
                  onSort={(k) => toggleSort(recSort, setRecSort, k)}
                />
                <SortHeader
                  label="Recommendation"
                  sortKey="text"
                  activeKey={recSort.key}
                  direction={recSort.dir}
                  onSort={(k) => toggleSort(recSort, setRecSort, k)}
                />
                <SortHeader
                  label="Linked causes"
                  sortKey="causeCount"
                  activeKey={recSort.key}
                  direction={recSort.dir}
                  onSort={(k) => toggleSort(recSort, setRecSort, k, 'desc')}
                />
                <SortHeader
                  label={registers.stages[0]?.name ?? 'Before risk'}
                  sortKey="worstBefore"
                  activeKey={recSort.key}
                  direction={recSort.dir}
                  onSort={(k) => toggleSort(recSort, setRecSort, k, 'desc')}
                />
                {registers.stages.length > 1 && (
                  <SortHeader
                    label={registers.stages[registers.stages.length - 1]!.name}
                    sortKey="worstAfter"
                    activeKey={recSort.key}
                    direction={recSort.dir}
                    onSort={(k) => toggleSort(recSort, setRecSort, k, 'desc')}
                  />
                )}
                <SortHeader
                  label="LOPA status"
                  sortKey="lopaGap"
                  activeKey={recSort.key}
                  direction={recSort.dir}
                  onSort={(k) => toggleSort(recSort, setRecSort, k, 'desc')}
                />
                {registers.recommendationCustomColumns.map((col) => (
                  <th key={col.key}>{col.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!recRows.length && (
                <tr>
                  <td colSpan={6 + registers.recommendationCustomColumns.length} className="reg-empty">
                    No recommendations match the current filters.
                  </td>
                </tr>
              )}
              {recRows.map((row) => (
                <tr key={row.itemId}>
                  <td className="reg-ref-cell">
                    <strong>{row.ref}</strong>
                  </td>
                  <td className="reg-wide">{renderEditableText(row)}</td>
                  <td>
                    <CauseLinks causes={row.causes} onJump={onJump} />
                    <div className="reg-sub">{row.nodeNames.join(', ')}</div>
                  </td>
                  <td>
                    <RiskBadge risk={row.worstBefore} />
                  </td>
                  {registers.stages.length > 1 && (
                    <td>
                      <RiskBadge risk={row.worstAfter} />
                    </td>
                  )}
                  <td>
                    {row.lopaGaps.length ? (
                      <div className="reg-link-list">
                        {row.lopaGaps.map((g) => (
                          <LopaPill key={g.sheetId} gap={g} onJump={onJump} />
                        ))}
                      </div>
                    ) : (
                      <span className="reg-muted">—</span>
                    )}
                  </td>
                  {registers.recommendationCustomColumns.map((col) => (
                    <td key={col.key}>{row.customFields[col.key] || <span className="reg-muted">—</span>}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'safeguards' && (
          <table className="reg-table">
            <thead>
              <tr>
                <SortHeader
                  label="Ref"
                  sortKey="ref"
                  activeKey={sgSort.key}
                  direction={sgSort.dir}
                  onSort={(k) => toggleSort(sgSort, setSgSort, k)}
                />
                <SortHeader
                  label="Safeguard / IPL"
                  sortKey="text"
                  activeKey={sgSort.key}
                  direction={sgSort.dir}
                  onSort={(k) => toggleSort(sgSort, setSgSort, k)}
                />
                <SortHeader
                  label="HAZOP causes"
                  sortKey="causeCount"
                  activeKey={sgSort.key}
                  direction={sgSort.dir}
                  onSort={(k) => toggleSort(sgSort, setSgSort, k, 'desc')}
                />
                <SortHeader
                  label="LOPA sheets"
                  sortKey="countedLopa"
                  activeKey={sgSort.key}
                  direction={sgSort.dir}
                  onSort={(k) => toggleSort(sgSort, setSgSort, k, 'desc')}
                />
                <SortHeader
                  label="Reuse check"
                  sortKey="warning"
                  activeKey={sgSort.key}
                  direction={sgSort.dir}
                  onSort={(k) => toggleSort(sgSort, setSgSort, k, 'desc')}
                />
              </tr>
            </thead>
            <tbody>
              {!sgRows.length && (
                <tr>
                  <td colSpan={5} className="reg-empty">
                    No safeguards match the current filters.
                  </td>
                </tr>
              )}
              {sgRows.map((row) => (
                <tr key={row.itemId} className={row.reuseScope === 'lopa' || row.reuseScope === 'both' ? 'reg-warn-row' : undefined}>
                  <td className="reg-ref-cell">
                    <strong>{row.ref}</strong>
                  </td>
                  <td className="reg-wide">{renderEditableText(row)}</td>
                  <td>
                    <CauseLinks causes={row.causes} onJump={onJump} />
                    <div className="reg-sub">{row.nodeNames.join(', ')}</div>
                  </td>
                  <td>
                    {row.lopaSheets.length ? (
                      <div className="reg-link-list">
                        {row.lopaSheets.map((use) => (
                          <button
                            key={use.layerId}
                            type="button"
                            className={`reg-pill ${use.counted ? 'success' : 'muted'}`}
                            title={use.reason ?? `Counted on ${use.title}${use.pfd ? ` (PFD ${use.pfd})` : ''}`}
                            onClick={() => onJump({ view: 'lopa', sheetId: use.sheetId })}
                          >
                            LOPA {use.sheetNumber}: {use.counted ? 'Counted' : 'Not counted'}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="reg-muted">—</span>
                    )}
                    {row.unlistedOnLopa.length > 0 && (
                      <div className="reg-sub">
                        Unlisted on{' '}
                        {row.unlistedOnLopa.map((u, idx) => (
                          <span key={u.sheetId}>
                            {idx > 0 && ', '}
                            <button
                              type="button"
                              className="reg-inline-link"
                              onClick={() => onJump({ view: 'lopa', sheetId: u.sheetId })}
                            >
                              LOPA {u.sheetNumber}
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    {row.commonCauseWarning ? (
                      <span
                        className={`reg-warn-badge ${row.reuseScope === 'causes' ? 'soft' : 'strong'}`}
                        title={row.commonCauseWarning}
                      >
                        {row.reuseScope === 'both'
                          ? `⚠ ${row.countedSheetCount} LOPA · ${row.causes.length} causes`
                          : row.reuseScope === 'lopa'
                            ? `⚠ ${row.countedSheetCount} LOPA sheets`
                            : `Shared · ${row.causes.length} causes`}
                      </span>
                    ) : (
                      <span className="reg-muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'scenarios' && (
          <table className="reg-table">
            <thead>
              <tr>
                <SortHeader
                  label="Ref"
                  sortKey="ref"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k)}
                />
                <SortHeader
                  label="Node / Deviation"
                  sortKey="node"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k)}
                />
                <SortHeader
                  label="Cause & consequence"
                  sortKey="cause"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k)}
                />
                <SortHeader
                  label={
                    registers.stages.find((s) => s.id === activeStageId)?.name ?? 'Risk rank'
                  }
                  sortKey="rank"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k, 'desc')}
                />
                <SortHeader
                  label="Safeguards"
                  sortKey="safeguards"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k, 'desc')}
                />
                <SortHeader
                  label="Recommendations"
                  sortKey="recommendations"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k, 'desc')}
                />
                <SortHeader
                  label="LOPA"
                  sortKey="lopa"
                  activeKey={scSort.key}
                  direction={scSort.dir}
                  onSort={(k) => toggleSort(scSort, setScSort, k, 'desc')}
                />
              </tr>
            </thead>
            <tbody>
              {!scRows.length && (
                <tr>
                  <td colSpan={7} className="reg-empty">
                    No scenarios match the current filters.
                  </td>
                </tr>
              )}
              {scRows.map((row) => (
                <tr key={row.causeId}>
                  <td className="reg-ref-cell">
                    <button
                      type="button"
                      className="reg-ref-btn"
                      onClick={() =>
                        onJump({
                          view: 'hazop',
                          nodeId: row.nodeId,
                          deviationId: row.deviationId,
                          scenarioId: row.causeId,
                          cell: `${row.causeId}:text`,
                        })
                      }
                    >
                      {row.ref}
                    </button>
                  </td>
                  <td>
                    <div className="reg-strong">Node {row.nodeNumber}: {row.nodeName}</div>
                    <div className="reg-sub">{row.deviationName}</div>
                  </td>
                  <td className="reg-wide">
                    <div>{row.cause || <span className="reg-muted">(no cause written)</span>}</div>
                    {row.consequence && <div className="reg-sub">{row.consequence}</div>}
                  </td>
                  <td>
                    <RiskBadge risk={activeStageId ? (row.ratings[activeStageId] ?? null) : row.before} />
                  </td>
                  <td>
                    {row.safeguardRefs.length ? (
                      row.safeguardRefs.join(', ')
                    ) : (
                      <span className="reg-muted">None</span>
                    )}
                  </td>
                  <td>
                    {row.recommendationRefs.length ? (
                      row.recommendationRefs.join(', ')
                    ) : (
                      <span className="reg-pill warn">Missing</span>
                    )}
                  </td>
                  <td>
                    <div className="reg-link-list">
                      {row.lopaSheets.length ? (
                        row.lopaSheets.map((g) => <LopaPill key={g.sheetId} gap={g} onJump={onJump} />)
                      ) : (
                        <span className="reg-muted">None</span>
                      )}
                      {onOpenBowtieFromScenario && (
                        <button
                          type="button"
                          className="reg-pill muted"
                          title="Open or generate BowTie diagram for this scenario"
                          onClick={() => onOpenBowtieFromScenario(row.causeId)}
                        >
                          BowTie
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
