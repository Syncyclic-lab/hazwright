import { useMemo, useState } from 'react';
import { api } from '../study/api';
import {
  METHOD_CODE_LABELS, STANDARD_METHODOLOGIES, assessmentStats, assessmentToCsv, computeRpn,
  filterAssessmentGroups, methodologiesOf, newAssessmentFromSchema, newAssessmentFromStandard,
  newGroup, newRow, resolveRiskStage, rpnBand, type AssessmentGroup, type AssessmentRow,
  type MethodCode, type MethodColumn, type MethodologiesData, type MethodologyEdit,
  type MethodologySchema, type RiskAssessment,
} from './methodologies';
import { MethodologyBuilder } from './MethodologyBuilder';
import type { Entries, Entry } from '../study/model';
import { matrixOf, type Matrix } from '../study/risk';
import { RiskCell } from '../shared/RiskCell';
import { BufferedInput, BufferedTextarea } from '../shared/BufferedInput';
import { Button } from '../shared/ui';
import './methodologies.scss';

export type MethodologyScreenProps = { entries: Entries; data?: MethodologiesData; initialAssessmentId?: string; initialGroupId?: string; onEdit: (edit: MethodologyEdit) => void };

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'assessment';
const asEntry = (r: AssessmentRow): Entry => ({ id: r.id, kind: 'scenario', parent: null, item: null, position: 0, text: '', detail: '', values: r.riskValues });

export function MethodologyScreen({ entries, data: dataProp, initialAssessmentId = '', initialGroupId = '', onEdit }: MethodologyScreenProps) {
  const data = dataProp ?? methodologiesOf(entries);
  const matrix = useMemo(() => matrixOf(entries), [entries]);
  const [selId, setSelId] = useState(initialAssessmentId);
  const [selGrpId, setSelGrpId] = useState(initialGroupId);
  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [builder, setBuilder] = useState<'create' | 'edit' | null>(null);

  const a = data.assessments.find((x) => x.id === selId) ?? data.assessments[0];
  const filtered = useMemo(() => (a ? filterAssessmentGroups(a, query, matrix) : []), [a, query, matrix]);
  const activeGrp = useMemo(() => (!a || query.trim() ? undefined : a.groups.find((g) => g.id === selGrpId) ?? a.groups[0]), [a, selGrpId, query]);
  const stats = useMemo(() => (a ? assessmentStats(a, matrix) : null), [a, matrix]);

  const pickNew = (c: RiskAssessment) => { onEdit({ change: 'addAssessment', assessment: c }); setSelId(c.id); setSelGrpId(c.groups[0]?.id ?? ''); setMenuOpen(false); };

  async function exportCsv(target: RiskAssessment) {
    const csv = assessmentToCsv(target, matrix), fn = `${slug(target.title)}.csv`;
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      try { const p = await api.pickExportFile(fn, 'CSV spreadsheet', 'csv'); if (p) await api.saveBytes(p, new TextEncoder().encode(csv)); } catch { /* ignore */ }
      return;
    }
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const el = Object.assign(document.createElement('a'), { href: url, download: fn });
    document.body.appendChild(el); el.click(); el.remove(); URL.revokeObjectURL(url);
  }

  const visible = query.trim() ? filtered : activeGrp ? [activeGrp] : [];

  return (
    <div className="meth-screen">
      <aside className="meth-sidebar" aria-label="Risk assessments">
        <div className="meth-sidebar-head">
          <h2>Assessments</h2>
          <Button kind="primary" className="meth-new-btn" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>+ New assessment</Button>
        </div>

        {menuOpen && (
          <div className="meth-new-menu" role="menu" aria-label="Choose methodology">
            {STANDARD_METHODOLOGIES.map((m) => (
              <button key={m.code} type="button" role="menuitem" className="meth-new-item" onClick={() => pickNew(newAssessmentFromStandard(m.code as Exclude<MethodCode, 'custom'>))}>
                <strong>{METHOD_CODE_LABELS[m.code]}</strong><span>{m.name}</span>
              </button>
            ))}
            <button type="button" role="menuitem" className="meth-new-item is-custom" onClick={() => { setMenuOpen(false); setBuilder('create'); }}>
              <strong>Custom Builder…</strong><span>Define columns, labels, or import .hazmethod</span>
            </button>
          </div>
        )}

        <div className="meth-list" role="tablist" aria-label="Saved assessments">
          {data.assessments.map((it) => (
            <button key={it.id} type="button" role="tab" aria-selected={it.id === a?.id} className="meth-list-item" onClick={() => { setSelId(it.id); setSelGrpId(it.groups[0]?.id ?? ''); }}>
              <span className="meth-list-title">{it.title}</span>
              <span className="meth-list-meta"><span className="meth-code-pill">{METHOD_CODE_LABELS[it.schema.code]}</span><span>{it.groups.reduce((s, g) => s + g.rows.length, 0)}</span></span>
            </button>
          ))}
          {!data.assessments.length && <p className="meth-sidebar-empty">No assessments yet. Pick a methodology to begin.</p>}
        </div>
      </aside>

      <main className="meth-main">
        {!a ? (
          <section className="meth-empty-state">
            <h1>Non-HAZOP Risk Assessments</h1>
            <p>Run Task-Based Risk Assessments (TRA/JSA), What-If, FMEA, SWIFT, or build your own custom risk methodology — all using your study&apos;s Risk Matrix.</p>
            <div className="meth-starter-grid">
              {STANDARD_METHODOLOGIES.map((m) => (
                <button key={m.code} type="button" className="meth-starter-card" onClick={() => pickNew(newAssessmentFromStandard(m.code as Exclude<MethodCode, 'custom'>))}>
                  <span className="meth-code-pill">{METHOD_CODE_LABELS[m.code]}</span><h3>{m.name}</h3><p>{m.description}</p>
                  <span className="meth-starter-cols">{m.columns.length} columns · grouped by {m.groupLabel}</span>
                </button>
              ))}
              <button type="button" className="meth-starter-card is-custom" onClick={() => setBuilder('create')}>
                <span className="meth-code-pill">Custom</span><h3>Custom Methodology Builder</h3>
                <p>Design your own columns, pick lists, RPN scores, and risk stages, or import a .hazmethod template.</p>
                <span className="meth-starter-cols">Start from scratch or clone a standard method</span>
              </button>
            </div>
          </section>
        ) : (
          <>
            <header className="meth-header">
              <div className="meth-title-block">
                <span className="meth-code-pill">{METHOD_CODE_LABELS[a.schema.code]}</span>
                <BufferedInput type="text" className="meth-title-input" aria-label="Assessment title" resetKey={a.id} trimOnBlur value={a.title} onCommit={(title) => onEdit({ change: 'renameAssessment', id: a.id, title })} />
              </div>
              <div className="meth-header-actions">
                <input type="search" className="meth-search" aria-label="Filter rows" placeholder={`Filter ${a.schema.itemLabel.toLowerCase()}s…`} value={query} onChange={(e) => setQuery(e.target.value)} />
                <Button kind="secondary" onClick={() => setBuilder('edit')}>Customize columns</Button>
                <Button kind="secondary" onClick={() => void exportCsv(a)}>Export CSV</Button>
                <Button kind="danger" onClick={() => onEdit({ change: 'removeAssessment', id: a.id })} title="Delete this assessment">Delete</Button>
              </div>
            </header>

            <div className="meth-subheader">
              <p className="meth-desc">{a.schema.description}</p>
              {stats && (
                <div className="meth-stats">
                  <span>{stats.groupCount} {a.schema.groupLabel.toLowerCase()}{stats.groupCount === 1 ? '' : 's'}</span>
                  <span>{stats.rowCount} {a.schema.itemLabel.toLowerCase()}{stats.rowCount === 1 ? '' : 's'}</span>
                  {stats.maxRpn !== null && <span className={`meth-rpn-pill is-${rpnBand(stats.maxRpn)}`}>Max RPN {stats.maxRpn}</span>}
                </div>
              )}
            </div>

            <nav className="meth-groups-bar" aria-label={`${a.schema.groupLabel} navigator`}>
              <div className="meth-groups-tabs">
                {a.groups.map((g, idx) => (
                  <button key={g.id} type="button" className={`meth-group-tab${!query.trim() && g.id === activeGrp?.id ? ' is-active' : ''}`} onClick={() => { setQuery(''); setSelGrpId(g.id); }}>
                    <span>{g.name || `${a.schema.groupLabel} ${idx + 1}`}</span><small>{g.rows.length}</small>
                  </button>
                ))}
              </div>
              <Button kind="secondary" onClick={() => { const g = newGroup(`${a.schema.groupLabel} ${a.groups.length + 1}`); onEdit({ change: 'addGroup', assessmentId: a.id, group: g }); setSelGrpId(g.id); }}>
                + Add {a.schema.groupLabel}
              </Button>
            </nav>

            <div className="meth-sheet-wrap">
              {!visible.length ? (
                <div className="meth-no-matches"><p>{query.trim() ? `No rows match "${query}".` : `Add a ${a.schema.groupLabel} to begin.`}</p></div>
              ) : visible.map((g) => <GroupTable key={g.id} a={a} g={g} matrix={matrix} canRemove={a.groups.length > 1} onEdit={onEdit} />)}
            </div>
          </>
        )}
      </main>

      {builder && (
        <MethodologyBuilder
          initialSchema={builder === 'edit' ? a?.schema : undefined}
          matrix={matrix}
          onSave={(schema: MethodologySchema) => {
            if (builder === 'edit' && a) onEdit({ change: 'updateSchema', assessmentId: a.id, schema });
            else pickNew(newAssessmentFromSchema(schema, schema.name));
            setBuilder(null);
          }}
          onClose={() => setBuilder(null)}
        />
      )}
    </div>
  );
}

function GroupTable({ a, g, matrix, canRemove, onEdit }: { a: RiskAssessment; g: AssessmentGroup; matrix: Matrix; canRemove: boolean; onEdit: (e: MethodologyEdit) => void }) {
  const { schema } = a;
  const hasM = matrix.severities.length > 0 && matrix.likelihoods.length > 0 && matrix.categories.length > 0;
  const ctx = { assessmentId: a.id, groupId: g.id };

  return (
    <section className="meth-group-section">
      <div className="meth-group-head">
        <div className="meth-group-fields">
          <BufferedInput type="text" className="meth-group-name" aria-label={`${schema.groupLabel} name`} resetKey={g.id} value={g.name} placeholder={`${schema.groupLabel} name`} onCommit={(name) => onEdit({ change: 'updateGroup', ...ctx, patch: { name } })} />
          <BufferedInput type="text" className="meth-group-desc" aria-label={`${schema.groupLabel} scope or notes`} resetKey={g.id} value={g.description} placeholder="Scope, location, or notes…" onCommit={(description) => onEdit({ change: 'updateGroup', ...ctx, patch: { description } })} />
        </div>
        <div className="meth-group-actions">
          <Button kind="primary" onClick={() => onEdit({ change: 'addRow', ...ctx, row: newRow() })}>+ Add {schema.itemLabel}</Button>
          {canRemove && <Button kind="danger" onClick={() => onEdit({ change: 'removeGroup', ...ctx })}>Remove {schema.groupLabel}</Button>}
        </div>
      </div>

      <div className="meth-table-scroll">
        <table className="meth-table">
          <thead>
            <tr>
              <th className="meth-col-index">#</th>
              {schema.columns.map((col) => <th key={col.id} className={`meth-col-w-${col.width} meth-col-t-${col.type}`}>{col.name}{col.required && <span className="meth-req" title="Required">*</span>}</th>)}
              <th className="meth-col-row-actions" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {g.rows.map((row, idx) => (
              <tr key={row.id}>
                <td className="meth-col-index">{idx + 1}</td>
                {schema.columns.map((col) => (
                  <td key={col.id} className={`meth-cell meth-col-w-${col.width} meth-col-t-${col.type}`}>
                    <MethodCell schema={schema} col={col} row={row} matrix={matrix} hasM={hasM} onCell={(value) => onEdit({ change: 'setCell', ...ctx, rowId: row.id, columnId: col.id, value })} onRisk={(values) => onEdit({ change: 'setRiskValues', ...ctx, rowId: row.id, values })} />
                  </td>
                ))}
                <td className="meth-col-row-actions">
                  <div className="meth-row-btns">
                    <Button kind="subtle" disabled={idx === 0} aria-label={`Move row ${idx + 1} up`} onClick={() => onEdit({ change: 'reorderRow', ...ctx, rowId: row.id, toIndex: idx - 1 })}>↑</Button>
                    <Button kind="subtle" disabled={idx === g.rows.length - 1} aria-label={`Move row ${idx + 1} down`} onClick={() => onEdit({ change: 'reorderRow', ...ctx, rowId: row.id, toIndex: idx + 1 })}>↓</Button>
                    <Button kind="danger" aria-label={`Delete row ${idx + 1}`} onClick={() => onEdit({ change: 'removeRow', ...ctx, rowId: row.id })}>✕</Button>
                  </div>
                </td>
              </tr>
            ))}
            {!g.rows.length && <tr><td colSpan={schema.columns.length + 2} className="meth-empty-row">No {schema.itemLabel.toLowerCase()}s yet. Click &ldquo;+ Add {schema.itemLabel}&rdquo; above.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function MethodCell({ schema, col, row, matrix, hasM, onCell, onRisk }: {
  schema: MethodologySchema; col: MethodColumn; row: AssessmentRow; matrix: Matrix; hasM: boolean;
  onCell: (v: string) => void; onRisk: (v: Record<string, string>) => void;
}) {
  const val = row.cells[col.id] ?? '';
  if (col.type === 'rpn') {
    const rpn = computeRpn(schema, row), band = rpnBand(rpn);
    return <div className={`meth-rpn-badge is-${band}`} title={rpn !== null ? `RPN = ${rpn} (${band})` : 'Enter S, O, and D'}>{rpn ?? '—'}</div>;
  }
  if (col.type === 'risk') return hasM ? <RiskCell matrix={matrix} entry={asEntry(row)} stage={resolveRiskStage(matrix, col)} onRate={onRisk} /> : <span className="meth-no-matrix">No matrix</span>;
  if (col.type === 'list') return <select className="meth-cell-select" aria-label={col.name} value={val} onChange={(e) => onCell(e.target.value)}><option value="">—</option>{(col.choices ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>;
  if (col.type === 'number') return <BufferedInput type="number" className="meth-cell-number" aria-label={col.name} min={col.min} max={col.max} resetKey={`${row.id}-${col.id}`} value={val} onCommit={onCell} />;
  const multi = col.type === 'controls' || col.type === 'actions';
  return (
    <BufferedTextarea
      className={multi ? `meth-cell-multi meth-cell-${col.type}` : 'meth-cell-text'}
      aria-label={col.name} rows={Math.max(multi ? 2 : 1, val.split('\n').length)}
      placeholder={multi ? (col.type === 'controls' ? 'One control per line…' : 'One action per line…') : undefined}
      resetKey={`${row.id}-${col.id}`} value={val} onCommit={onCell}
    />
  );
}
