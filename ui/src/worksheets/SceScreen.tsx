import { Fragment, useMemo, useState } from 'react';
import { api } from '../study/api';
import { formatNumber, setupOf as lopaOf } from '../study/lopa';
import { buildIndex, type Entries, type Index } from '../study/model';
import type { PidStudioData } from '../pid/pid-studio';
import { detailsOf, sceTagKey } from '../study/report';
import type { JumpTarget } from './search';
import { buildSceRegister, exportSceCsv, exportSceXlsx, type SceEntry } from './tag-catalog';
import { TAG_CATEGORIES, type TagCategory } from '../study/tags';
import { Button } from '../shared/ui';
import './tags.scss';

export type SceScreenProps = { entries: Entries; index?: Index; pidState?: PidStudioData; studyTitle?: string; onJump?: (target: JumpTarget) => void; embedded?: boolean };
type Key = 'tag' | 'category' | 'loopFamily' | 'safeguards' | 'lopa' | 'pfd' | 'warnings';
type Dir = 'asc' | 'desc';

const TONES: Partial<Record<TagCategory, string>> = { 'Relief/PSV': 'relief', 'SIS/Interlock': 'sis', Alarm: 'alarm', 'BPCS/Control': 'bpcs' };
const base = (s: string) => (s.trim() || 'Hazwright Study').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

async function save(name: string, label: string, ext: string, bytes: Uint8Array, mime: string) {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    const p = await api.pickExportFile(name, label, ext);
    if (!p) return null;
    await api.saveBytes(p, bytes);
    return p;
  }
  const u = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: u, download: name });
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(u);
  return name;
}

export function SceScreen({ entries, index: idxProp, pidState, studyTitle, onJump, embedded = false }: SceScreenProps) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<TagCategory | ''>('');
  const [warnOnly, setWarnOnly] = useState(false);
  const [lopaOnly, setLopaOnly] = useState(false);
  const [sort, setSort] = useState<{ k: Key; d: Dir }>({ k: 'pfd', d: 'asc' });
  const [exp, setExp] = useState<Set<string>>(() => new Set());
  const [status, setStatus] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const index = useMemo(() => idxProp ?? buildIndex(entries), [idxProp, entries]);
  const reg = useMemo(() => buildSceRegister(entries, index, pidState), [entries, index, pidState]);
  const { looks } = lopaOf(entries);
  const title = useMemo(() => studyTitle?.trim() || detailsOf(entries).title || 'Hazwright Study', [studyTitle, entries]);

  const leftOut = useMemo(() => {
    const choices = detailsOf(entries);
    return buildSceRegister(entries, index, pidState, true).filter((r) => choices[sceTagKey(r.tag)] === 'out').length;
  }, [entries, index, pidState]);

  const { counts, lopaN, warnN, pidN } = useMemo(() => {
    const c = new Map<TagCategory, number>();
    let l = 0, w = 0, p = 0;
    for (const r of reg) { c.set(r.category, (c.get(r.category) ?? 0) + 1); if (r.lopaIplCount > 0) l++; if (r.warningCount > 0) w++; if (r.inPid) p++; }
    return { counts: c, lopaN: l, warnN: w, pidN: p };
  }, [reg]);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = reg.filter((r) =>
      (!cat || r.category === cat) && (!warnOnly || r.warningCount > 0) && (!lopaOnly || r.lopaIplCount > 0) &&
      (!s || `${r.tag} ${r.loopFamily} ${r.category} ${r.performanceStandard}`.toLowerCase().includes(s) ||
        r.nodes.some((n) => n.nodeName.toLowerCase().includes(s)) ||
        r.causes.some((c) => `${c.ref} ${c.text} ${c.safeguardText}`.toLowerCase().includes(s)) ||
        r.lopaLayers.some((l) => `${l.sheetTitle} ${l.layerName}`.toLowerCase().includes(s))));
    const m = sort.d === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sort.k === 'tag') return m * a.tag.localeCompare(b.tag);
      const cmp = sort.k === 'category' ? a.category.localeCompare(b.category) : sort.k === 'loopFamily' ? a.loopFamily.localeCompare(b.loopFamily)
        : sort.k === 'safeguards' ? a.safeguardCount - b.safeguardCount : sort.k === 'lopa' ? a.lopaIplCount - b.lopaIplCount
        : sort.k === 'warnings' ? a.warningCount - b.warningCount : (a.lowestPfd ?? Infinity) - (b.lowestPfd ?? Infinity);
      return m * cmp || a.tag.localeCompare(b.tag);
    });
  }, [reg, q, cat, warnOnly, lopaOnly, sort]);

  const flip = (tag: string) => setExp((p) => { const n = new Set(p); n.has(tag) ? n.delete(tag) : n.add(tag); return n; });
  const doExport = async (fmt: 'csv' | 'xlsx') => {
    setBusy(true); setStatus(null);
    try {
      const csv = fmt === 'csv', bytes = csv ? new TextEncoder().encode(exportSceCsv(rows, looks)) : exportSceXlsx(rows, title, looks);
      const out = await save(`${base(title)} - SCE Register.${fmt}`, csv ? 'CSV file' : 'Excel workbook', fmt, bytes, csv ? 'text/csv;charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (out) setStatus({ kind: 'info', text: `Saved ${rows.length} SCE tags to ${out}.` });
    } catch (e) { setStatus({ kind: 'error', text: e instanceof Error ? e.message : `The ${fmt.toUpperCase()} file could not be saved.` }); }
    finally { setBusy(false); }
  };

  const th = (l: string, k: Key, def: Dir = 'asc', className?: string) => (
    <th className={className} aria-sort={sort.k === k ? (sort.d === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sce-sort-btn" onClick={() => setSort((p) => (p.k === k ? { k, d: p.d === 'asc' ? 'desc' : 'asc' } : { k, d: def }))}>
        {l}<span className="sce-sort-arrow" aria-hidden="true">{sort.k === k ? (sort.d === 'asc' ? ' ▲' : ' ▼') : ''}</span>
      </button>
    </th>
  );

  const details = (r: SceEntry) => (
    <div className="sce-detail">
      {r.warnings.length > 0 && (
        <div className="sce-detail-card">
          <h3>IPL Independence Warnings ({r.warnings.length})</h3>
          <div className="sce-detail-list">
            {r.warnings.map((w) => (
              <div key={w.id} className={`sce-detail-item ${w.severity === 'error' ? 'error' : 'warn'}`}>
                <div className="sce-detail-item-head">
                  <strong>{w.kind === 'duplicate-tag' ? 'Double-counted tag' : w.kind === 'duplicate-name' ? 'Same layer counted more than once' : w.kind === 'shared-loop' ? `Shared ISA loop (${w.family ?? w.tagOrFamily})` : 'Common-cause with initiating event'}</strong>
                  {onJump && <button type="button" className="sce-jump-btn" onClick={() => onJump({ view: 'lopa', sheetId: w.sheetId })}>Open {w.sheetTitle}</button>}
                </div>
                <div>{w.message}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="sce-detail-card">
        <h3>Linked HAZOP Scenarios ({r.causes.length})</h3>
        {!r.causes.length ? <p className="sce-sub">Not referenced in HAZOP safeguards (credited in LOPA only).</p> : (
          <div className="sce-detail-list">
            {r.causes.map((c, i) => (
              <div key={`${c.causeId}-${i}`} className="sce-detail-item">
                <div className="sce-detail-item-head">
                  {onJump ? <button type="button" className="sce-jump-btn" onClick={() => onJump({ view: 'hazop', nodeId: c.nodeId, deviationId: c.deviationId, scenarioId: c.causeId, cell: `${c.causeId}:detail` })}>{c.ref}</button> : <strong>{c.ref}</strong>}
                  <span className="sce-sub">Node {c.nodeNumber}: {c.nodeName} · {c.deviationName}</span>
                </div>
                <div><strong>Cause:</strong> {c.text}</div><div className="sce-sub"><strong>Safeguard:</strong> {c.safeguardText}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="sce-detail-card">
        <h3>LOPA Protection Layers ({r.lopaLayers.length})</h3>
        {!r.lopaLayers.length ? <p className="sce-sub">Not credited in any LOPA sheet yet.</p> : (
          <div className="sce-detail-list">
            {r.lopaLayers.map((l) => {
              const code = `LOPA-${String(l.sheetNumber).padStart(2, '0')}`;
              return (
                <div key={l.layerId} className="sce-detail-item">
                  <div className="sce-detail-item-head">
                    {onJump ? <button type="button" className="sce-jump-btn" onClick={() => onJump({ view: 'lopa', sheetId: l.sheetId })}>{code}</button> : <strong>{code}</strong>}
                    <span className={`sce-pill${l.counted ? ' counted' : ''}`}>{l.counted ? 'Counted IPL' : l.reason || 'Not counted'}</span>
                  </div>
                  <div>{l.layerName}</div>
                  <div className="sce-sub">{l.sheetTitle}{l.pfdValue !== null ? ` · PFD ${formatNumber(l.pfdValue, looks)} (RRF ${l.rrf}×)` : ' · No valid PFD'}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="sce-detail-card"><h3>Performance &amp; Testing Standard</h3><p className="sce-standard-note">{r.performanceStandard}</p></div>
    </div>
  );

  return (
    <div className={`sce-screen${embedded ? ' embedded' : ''}`}>
      <header className="sce-header">
        {!embedded && <div><h1>Safety-Critical Equipment (SCE) Register</h1><p>Each equipment and instrument tag once, as credited in HAZOP safeguards or LOPA IPLs, with ISA-5.1 loop independence checks.</p></div>}
        <div className="sce-actions">
          <Button disabled={busy || !rows.length} onClick={() => void doExport('csv')}>Export CSV</Button>
          <Button kind="primary" disabled={busy || !rows.length} onClick={() => void doExport('xlsx')}>Export XLSX</Button>
        </div>
      </header>

      <div className="sce-stats">
        <span className="sce-stat"><strong>{reg.length}</strong> SCE tags</span>
        <span className="sce-stat"><strong>{lopaN}</strong> credited in LOPA</span>
        <span className="sce-stat"><strong>{pidN}</strong> tagged on P&amp;IDs</span>
        <span className={`sce-stat${warnN > 0 ? ' warn' : ''}`}><strong>{warnN}</strong> with independence warnings</span>
        {leftOut > 0 && <span className="sce-stat"><strong>{leftOut}</strong> left out (change in Report, SCE Register section)</span>}
      </div>

      {status && <div className={`sce-status${status.kind === 'error' ? ' error' : ''}`} role="status">{status.text}</div>}

      <div className="sce-toolbar">
        <input type="search" className="sce-search" aria-label="Search SCE register" placeholder="Search tag, ISA loop, node, cause, safeguard, or standard…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter by equipment category" value={cat} onChange={(e) => setCat(e.target.value as TagCategory | '')}>
          <option value="">All categories ({reg.length})</option>
          {TAG_CATEGORIES.map((c) => <option key={c} value={c}>{c} ({counts.get(c) ?? 0})</option>)}
        </select>
        <label className="sce-check"><input type="checkbox" checked={warnOnly} onChange={(e) => setWarnOnly(e.target.checked)} />Independence warnings only</label>
        <label className="sce-check"><input type="checkbox" checked={lopaOnly} onChange={(e) => setLopaOnly(e.target.checked)} />Credited in LOPA only</label>
      </div>

      <div className="sce-table-wrap">
        <table className="sce-table">
          <thead>
            <tr>
              <th className="sce-expand-cell" aria-label="Expand details" />
              {th('Tag', 'tag')}{th('Category', 'category')}{th('ISA Loop', 'loopFamily')}<th>HAZOP Nodes</th>
              {th('Safeguards', 'safeguards', 'desc', 'sce-num')}{th('LOPA IPLs', 'lopa', 'desc', 'sce-num')}{th('Lowest PFD / Max RRF', 'pfd', 'asc', 'sce-num')}{th('Independence', 'warnings', 'desc')}
              <th>Performance / Testing Standard</th>
            </tr>
          </thead>
          <tbody>
            {!rows.length && <tr><td colSpan={10} className="sce-empty">{!reg.length ? 'No equipment or instrument tags found in HAZOP safeguards or LOPA IPLs yet.' : 'No SCE tags match the current filters.'}</td></tr>}
            {rows.map((r) => {
              const open = exp.has(r.tag);
              return (
                <Fragment key={r.tag}>
                  <tr className={`sce-row${r.warningCount > 0 ? ' sce-warn-row' : ''}${open ? ' expanded' : ''}`} onClick={() => flip(r.tag)}>
                    <td className="sce-expand-cell"><button type="button" className="sce-expand-btn" aria-expanded={open} aria-label={open ? `Collapse ${r.tag}` : `Expand ${r.tag}`} onClick={(e) => { e.stopPropagation(); flip(r.tag); }}>{open ? '▾' : '▸'}</button></td>
                    <td className="sce-tag-cell"><span className="sce-tag-code">{r.tag}</span>{r.inPid && <span className="sce-pid-dot" title="Tagged on a P&ID">P&amp;ID</span>}</td>
                    <td><span className={`sce-category ${TONES[r.category] ?? ''}`}>{r.category}</span></td>
                    <td><span className="sce-loop">{r.loopFamily}</span></td>
                    <td>{r.nodes.length ? r.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join(', ') : <span className="sce-muted">—</span>}</td>
                    <td className="sce-num">{r.safeguardCount}</td>
                    <td className="sce-num">{r.lopaIplCount}{r.totalLopaCount > r.lopaIplCount && <div className="sce-sub">of {r.totalLopaCount}</div>}</td>
                    <td className="sce-num">{r.lowestPfd !== null ? <><div>{formatNumber(r.lowestPfd, looks)}</div><div className="sce-sub">RRF {r.maxRrf}×{r.silBand ? ` · ${r.silBand}` : ''}</div></> : <span className="sce-muted">—</span>}</td>
                    <td>{r.warningCount > 0 ? <span className={`sce-warn-badge${r.warnings.some((w) => w.severity === 'error') ? ' error' : ''}`} title={r.warnings.map((w) => w.message).join('\n')}>⚠ {r.warningCount} {r.warningCount === 1 ? 'warning' : 'warnings'}</span> : <span className="sce-muted">OK</span>}</td>
                    <td><div className="sce-standard-note">{r.performanceStandard}</div></td>
                  </tr>
                  {open && <tr className="sce-detail-row"><td colSpan={10}>{details(r)}</td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
