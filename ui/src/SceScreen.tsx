// Interactive Safety-Critical Equipment (SCE) Register screen.
// Deduplicates every tag credited in HAZOP safeguards or LOPA IPLs, flags shared-tag
// and shared-loop independence issues, and exports CSV or XLSX for plant reliability teams.
import { Fragment, useMemo, useState } from 'react';
import { api } from './api';
import { scientific } from './lopa';
import { buildIndex, type Entries, type Index } from './model';
import type { PidStudioData } from './pid-studio';
import { detailsOf } from './report';
import type { JumpTarget } from './search';
import {
  buildSceRegister,
  exportSceCsv,
  exportSceXlsx,
  TAG_CATEGORIES,
  type SceEntry,
  type TagCategory,
} from './tags';
import { Button } from './ui';
import './tags.scss';

export type SceScreenProps = {
  entries: Entries;
  index?: Index;
  pidState?: PidStudioData;
  studyTitle?: string;
  onJump?: (target: JumpTarget) => void;
};

type SceSortKey = 'tag' | 'category' | 'loopFamily' | 'safeguards' | 'lopa' | 'pfd' | 'warnings';
type SortDir = 'asc' | 'desc';

function safeBaseName(raw: string): string {
  return (raw.trim() || 'Hazwright Study').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function categoryTone(category: TagCategory): string {
  switch (category) {
    case 'Relief/PSV':
      return 'relief';
    case 'SIS/Interlock':
      return 'sis';
    case 'Alarm':
      return 'alarm';
    case 'BPCS/Control':
      return 'bpcs';
    default:
      return '';
  }
}

function downloadBlob(filename: string, data: Uint8Array | string, mime: string) {
  const blobPart = typeof data === 'string' ? data : new Uint8Array(data);
  const blob = new Blob([blobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function saveExport(
  suggestedName: string,
  label: string,
  extension: string,
  bytes: Uint8Array,
  mime: string,
): Promise<string | null> {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    const path = await api.pickExportFile(suggestedName, label, extension);
    if (!path) return null;
    await api.saveBytes(path, bytes);
    return path;
  }
  downloadBlob(suggestedName, bytes, mime);
  return suggestedName;
}

export function SceScreen({ entries, index: providedIndex, pidState, studyTitle, onJump }: SceScreenProps) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<TagCategory | ''>('');
  const [warningsOnly, setWarningsOnly] = useState(false);
  const [lopaOnly, setLopaOnly] = useState(false);
  const [sort, setSort] = useState<{ key: SceSortKey; dir: SortDir }>({ key: 'pfd', dir: 'asc' });
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [status, setStatus] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  const index = useMemo(() => providedIndex ?? buildIndex(entries), [providedIndex, entries]);
  const register = useMemo(() => buildSceRegister(entries, index, pidState), [entries, index, pidState]);
  const resolvedTitle = useMemo(
    () => studyTitle?.trim() || detailsOf(entries).title || 'Hazwright Study',
    [studyTitle, entries],
  );

  const categoryCounts = useMemo(() => {
    const counts = new Map<TagCategory, number>();
    for (const row of register) {
      counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
    }
    return counts;
  }, [register]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = register.filter((row) => {
      if (categoryFilter && row.category !== categoryFilter) return false;
      if (warningsOnly && row.warningCount === 0) return false;
      if (lopaOnly && row.lopaIplCount === 0) return false;
      if (!q) return true;
      return (
        row.tag.toLowerCase().includes(q) ||
        row.loopFamily.toLowerCase().includes(q) ||
        row.category.toLowerCase().includes(q) ||
        row.performanceStandard.toLowerCase().includes(q) ||
        row.nodes.some((n) => n.nodeName.toLowerCase().includes(q)) ||
        row.causes.some(
          (c) =>
            c.ref.toLowerCase().includes(q) ||
            c.text.toLowerCase().includes(q) ||
            c.safeguardText.toLowerCase().includes(q),
        ) ||
        row.lopaLayers.some(
          (l) => l.sheetTitle.toLowerCase().includes(q) || l.layerName.toLowerCase().includes(q),
        )
      );
    });

    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sort.key) {
        case 'tag':
          return dir * a.tag.localeCompare(b.tag);
        case 'category':
          return dir * a.category.localeCompare(b.category) || a.tag.localeCompare(b.tag);
        case 'loopFamily':
          return dir * a.loopFamily.localeCompare(b.loopFamily) || a.tag.localeCompare(b.tag);
        case 'safeguards':
          return dir * (a.safeguardCount - b.safeguardCount) || a.tag.localeCompare(b.tag);
        case 'lopa':
          return dir * (a.lopaIplCount - b.lopaIplCount) || a.tag.localeCompare(b.tag);
        case 'pfd': {
          const ap = a.lowestPfd ?? Number.POSITIVE_INFINITY;
          const bp = b.lowestPfd ?? Number.POSITIVE_INFINITY;
          return dir * (ap - bp) || a.tag.localeCompare(b.tag);
        }
        case 'warnings':
          return dir * (a.warningCount - b.warningCount) || a.tag.localeCompare(b.tag);
      }
    });
  }, [register, search, categoryFilter, warningsOnly, lopaOnly, sort]);

  const totalLopaCredited = useMemo(() => register.filter((r) => r.lopaIplCount > 0).length, [register]);
  const totalWithWarnings = useMemo(() => register.filter((r) => r.warningCount > 0).length, [register]);
  const totalInPid = useMemo(() => register.filter((r) => r.inPid).length, [register]);

  const toggleSort = (key: SceSortKey, defaultDir: SortDir = 'asc') => {
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir },
    );
  };

  const toggleExpand = (tag: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setStatus(null);
    try {
      const csv = exportSceCsv(filtered);
      const bytes = new TextEncoder().encode(csv);
      const saved = await saveExport(
        `${safeBaseName(resolvedTitle)} - SCE Register.csv`,
        'CSV file',
        'csv',
        bytes,
        'text/csv;charset=utf-8',
      );
      if (saved) setStatus({ kind: 'info', text: `Exported ${filtered.length} SCE tags to ${saved}.` });
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to export CSV.' });
    } finally {
      setExporting(false);
    }
  };

  const handleExportXlsx = async () => {
    setExporting(true);
    setStatus(null);
    try {
      const bytes = exportSceXlsx(filtered, resolvedTitle);
      const saved = await saveExport(
        `${safeBaseName(resolvedTitle)} - SCE Register.xlsx`,
        'Excel workbook',
        'xlsx',
        bytes,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      if (saved) setStatus({ kind: 'info', text: `Exported ${filtered.length} SCE tags to ${saved}.` });
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to export XLSX.' });
    } finally {
      setExporting(false);
    }
  };

  const renderSortHeader = (label: string, key: SceSortKey, defaultDir: SortDir = 'asc') => {
    const active = sort.key === key;
    return (
      <th aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className="sce-sort-btn" onClick={() => toggleSort(key, defaultDir)}>
          {label}
          <span className="sce-sort-arrow" aria-hidden="true">
            {active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
          </span>
        </button>
      </th>
    );
  };

  const renderDetails = (row: SceEntry) => (
    <div className="sce-detail">
      {row.warnings.length > 0 && (
        <div className="sce-detail-card">
          <h3>IPL Independence Warnings ({row.warnings.length})</h3>
          <div className="sce-detail-list">
            {row.warnings.map((w) => (
              <div key={w.id} className={`sce-detail-item ${w.severity === 'error' ? 'error' : 'warn'}`}>
                <div className="sce-detail-item-head">
                  <strong>
                    {w.kind === 'duplicate-tag'
                      ? 'Double-counted tag'
                      : w.kind === 'shared-loop'
                        ? `Shared ISA loop (${w.family ?? w.tagOrFamily})`
                        : 'Common-cause with initiating event'}
                  </strong>
                  {onJump && (
                    <button
                      type="button"
                      className="sce-jump-btn"
                      onClick={() => onJump({ view: 'lopa', sheetId: w.sheetId })}
                    >
                      Open {w.sheetTitle}
                    </button>
                  )}
                </div>
                <div>{w.message}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="sce-detail-card">
        <h3>Linked HAZOP Scenarios ({row.causes.length})</h3>
        {row.causes.length === 0 ? (
          <p className="sce-sub">Not referenced in HAZOP safeguards (credited in LOPA only).</p>
        ) : (
          <div className="sce-detail-list">
            {row.causes.map((c, idx) => (
              <div key={`${c.causeId}-${idx}`} className="sce-detail-item">
                <div className="sce-detail-item-head">
                  {onJump ? (
                    <button
                      type="button"
                      className="sce-jump-btn"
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
                  ) : (
                    <strong>{c.ref}</strong>
                  )}
                  <span className="sce-sub">
                    Node {c.nodeNumber}: {c.nodeName} · {c.deviationName}
                  </span>
                </div>
                <div>
                  <strong>Cause:</strong> {c.text}
                </div>
                <div className="sce-sub">
                  <strong>Safeguard:</strong> {c.safeguardText}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="sce-detail-card">
        <h3>LOPA Protection Layers ({row.lopaLayers.length})</h3>
        {row.lopaLayers.length === 0 ? (
          <p className="sce-sub">Not credited in any LOPA sheet yet.</p>
        ) : (
          <div className="sce-detail-list">
            {row.lopaLayers.map((layer) => (
              <div key={layer.layerId} className="sce-detail-item">
                <div className="sce-detail-item-head">
                  {onJump ? (
                    <button
                      type="button"
                      className="sce-jump-btn"
                      onClick={() => onJump({ view: 'lopa', sheetId: layer.sheetId })}
                    >
                      LOPA-{String(layer.sheetNumber).padStart(2, '0')}
                    </button>
                  ) : (
                    <strong>LOPA-{String(layer.sheetNumber).padStart(2, '0')}</strong>
                  )}
                  <span className={`sce-pill${layer.counted ? ' counted' : ''}`}>
                    {layer.counted ? 'Counted IPL' : layer.reason || 'Not counted'}
                  </span>
                </div>
                <div>{layer.layerName}</div>
                <div className="sce-sub">
                  {layer.sheetTitle}
                  {layer.pfdValue !== null
                    ? ` · PFD ${scientific(layer.pfdValue)} (RRF ${layer.rrf}×)`
                    : ' · No valid PFD'}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="sce-detail-card">
        <h3>Performance &amp; Testing Standard</h3>
        <p className="sce-standard-note">{row.performanceStandard}</p>
      </div>
    </div>
  );

  return (
    <div className="sce-screen">
      <header className="sce-header">
        <div>
          <h1>Safety-Critical Equipment (SCE) Register</h1>
          <p>
            Deduplicated equipment &amp; instrument tags credited in HAZOP safeguards or LOPA IPLs, with ISA-5.1
            loop independence checks.
          </p>
        </div>
        <div className="sce-actions">
          <Button disabled={exporting || filtered.length === 0} onClick={handleExportCsv}>
            Export CSV
          </Button>
          <Button kind="primary" disabled={exporting || filtered.length === 0} onClick={handleExportXlsx}>
            Export XLSX
          </Button>
        </div>
      </header>

      <div className="sce-stats">
        <span className="sce-stat">
          <strong>{register.length}</strong> SCE tags
        </span>
        <span className="sce-stat">
          <strong>{totalLopaCredited}</strong> credited in LOPA
        </span>
        <span className="sce-stat">
          <strong>{totalInPid}</strong> tagged on P&amp;IDs
        </span>
        <span className={`sce-stat${totalWithWarnings > 0 ? ' warn' : ''}`}>
          <strong>{totalWithWarnings}</strong> with independence warnings
        </span>
      </div>

      {status && (
        <div className={`sce-status${status.kind === 'error' ? ' error' : ''}`} role="status">
          {status.text}
        </div>
      )}

      <div className="sce-toolbar">
        <input
          type="search"
          className="sce-search"
          aria-label="Search SCE register"
          placeholder="Search tag, ISA loop, node, cause, safeguard, or standard…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select
          aria-label="Filter by equipment category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as TagCategory | '')}
        >
          <option value="">All categories ({register.length})</option>
          {TAG_CATEGORIES.map((cat) => {
            const count = categoryCounts.get(cat) ?? 0;
            return (
              <option key={cat} value={cat}>
                {cat} ({count})
              </option>
            );
          })}
        </select>

        <label className="sce-check">
          <input
            type="checkbox"
            checked={warningsOnly}
            onChange={(e) => setWarningsOnly(e.target.checked)}
          />
          Independence warnings only
        </label>

        <label className="sce-check">
          <input type="checkbox" checked={lopaOnly} onChange={(e) => setLopaOnly(e.target.checked)} />
          Credited in LOPA only
        </label>
      </div>

      <div className="sce-table-wrap">
        <table className="sce-table">
          <thead>
            <tr>
              <th className="sce-expand-cell" aria-label="Expand details" />
              {renderSortHeader('Tag', 'tag')}
              {renderSortHeader('Category', 'category')}
              {renderSortHeader('ISA Loop', 'loopFamily')}
              <th>HAZOP Nodes</th>
              {renderSortHeader('Safeguards', 'safeguards', 'desc')}
              {renderSortHeader('LOPA IPLs', 'lopa', 'desc')}
              {renderSortHeader('Lowest PFD / Max RRF', 'pfd', 'asc')}
              {renderSortHeader('Independence', 'warnings', 'desc')}
              <th>Performance / Testing Standard</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={10} className="sce-empty">
                  {register.length === 0
                    ? 'No equipment or instrument tags found in HAZOP safeguards or LOPA IPLs yet.'
                    : 'No SCE tags match the current filters.'}
                </td>
              </tr>
            )}
            {filtered.map((row) => {
              const isOpen = expanded.has(row.tag);
              const hasError = row.warnings.some((w) => w.severity === 'error');
              return (
                <Fragment key={row.tag}>
                  <tr
                    className={`sce-row${row.warningCount > 0 ? ' sce-warn-row' : ''}${isOpen ? ' expanded' : ''}`}
                    onClick={() => toggleExpand(row.tag)}
                  >
                    <td className="sce-expand-cell">
                      <button
                        type="button"
                        className="sce-expand-btn"
                        aria-expanded={isOpen}
                        aria-label={isOpen ? `Collapse ${row.tag}` : `Expand ${row.tag}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleExpand(row.tag);
                        }}
                      >
                        {isOpen ? '▾' : '▸'}
                      </button>
                    </td>
                    <td className="sce-tag-cell">
                      <span className="sce-tag-code">{row.tag}</span>
                      {row.inPid && (
                        <span className="sce-pid-dot" title="Tagged in P&ID Studio">
                          P&amp;ID
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`sce-category ${categoryTone(row.category)}`}>{row.category}</span>
                    </td>
                    <td>
                      <span className="sce-loop">{row.loopFamily}</span>
                    </td>
                    <td>
                      {row.nodes.length ? (
                        row.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join(', ')
                      ) : (
                        <span className="sce-muted">—</span>
                      )}
                    </td>
                    <td className="sce-num">{row.safeguardCount}</td>
                    <td className="sce-num">
                      {row.lopaIplCount}
                      {row.totalLopaCount > row.lopaIplCount && (
                        <div className="sce-sub">of {row.totalLopaCount}</div>
                      )}
                    </td>
                    <td className="sce-num">
                      {row.lowestPfd !== null ? (
                        <>
                          <div>{scientific(row.lowestPfd)}</div>
                          <div className="sce-sub">
                            RRF {row.maxRrf}×{row.silBand ? ` · ${row.silBand}` : ''}
                          </div>
                        </>
                      ) : (
                        <span className="sce-muted">—</span>
                      )}
                    </td>
                    <td>
                      {row.warningCount > 0 ? (
                        <span
                          className={`sce-warn-badge${hasError ? ' error' : ''}`}
                          title={row.warnings.map((w) => w.message).join('\n')}
                        >
                          ⚠ {row.warningCount} {row.warningCount === 1 ? 'warning' : 'warnings'}
                        </span>
                      ) : (
                        <span className="sce-muted">OK</span>
                      )}
                    </td>
                    <td>
                      <div className="sce-standard-note">{row.performanceStandard}</div>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="sce-detail-row">
                      <td colSpan={10}>{renderDetails(row)}</td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
