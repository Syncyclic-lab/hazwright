// Non-HAZOP Risk Assessments screen: TRA/JSA, What-If, FMEA, SWIFT, and Custom methodologies.
// Left sidebar lists assessments + "+ New assessment" picker; workspace provides group
// navigation, inline-editable spreadsheet (text, pick list, number, live FMEA RPN,
// study Risk Matrix rating via RiskCell, multi-line controls/actions), search/filter,
// CSV export, and schema customization via MethodologyBuilder.
import { useMemo, useState } from 'react';
import { api } from './api';
import {
  METHOD_CODE_LABELS,
  STANDARD_METHODOLOGIES,
  assessmentStats,
  assessmentToCsv,
  computeRpn,
  filterAssessmentGroups,
  methodologiesOf,
  newAssessmentFromSchema,
  newAssessmentFromStandard,
  newGroup,
  newRow,
  resolveRiskStage,
  rpnBand,
  type AssessmentGroup,
  type AssessmentRow,
  type MethodCode,
  type MethodColumn,
  type MethodologiesData,
  type MethodologyEdit,
  type MethodologySchema,
  type RiskAssessment,
} from './methodologies';
import { MethodologyBuilder } from './MethodologyBuilder';
import type { Entries, Entry } from './model';
import { matrixOf, type Matrix } from './risk';
import { RiskCell } from './RiskCell';
import { Button } from './ui';
import './methodologies.scss';

export type MethodologyScreenProps = {
  entries: Entries;
  /** Optional override when state is held outside `entries` (defaults to `methodologiesOf(entries)`). */
  data?: MethodologiesData;
  /** Dispatches a `MethodologyEdit` (in Wave 2: `(edit) => send({ do: 'methodology', edit })`). */
  onEdit: (edit: MethodologyEdit) => void;
};

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'assessment'
  );
}

function asMatrixEntry(row: AssessmentRow): Entry {
  return {
    id: row.id,
    kind: 'scenario',
    parent: null,
    item: null,
    position: 0,
    text: '',
    detail: '',
    values: row.riskValues,
  };
}

export function MethodologyScreen({ entries, data: dataProp, onEdit }: MethodologyScreenProps) {
  const data = dataProp ?? methodologiesOf(entries);
  const matrix = useMemo(() => matrixOf(entries), [entries]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [query, setQuery] = useState('');
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [builderMode, setBuilderMode] = useState<'create' | 'edit' | null>(null);

  const assessment: RiskAssessment | undefined =
    data.assessments.find((a) => a.id === selectedId) ?? data.assessments[0];

  const filteredGroups = useMemo(
    () => (assessment ? filterAssessmentGroups(assessment, query, matrix) : []),
    [assessment, query, matrix],
  );

  const activeGroup: AssessmentGroup | undefined = useMemo(() => {
    if (!assessment) return undefined;
    if (query.trim()) return undefined; // show all matching groups when filtering
    return assessment.groups.find((g) => g.id === selectedGroupId) ?? assessment.groups[0];
  }, [assessment, selectedGroupId, query]);

  const stats = useMemo(
    () => (assessment ? assessmentStats(assessment, matrix) : null),
    [assessment, matrix],
  );

  function handleCreateStandard(code: Exclude<MethodCode, 'custom'>) {
    const created = newAssessmentFromStandard(code);
    onEdit({ change: 'addAssessment', assessment: created });
    setSelectedId(created.id);
    setSelectedGroupId(created.groups[0]?.id ?? '');
    setNewMenuOpen(false);
  }

  function handleSaveBuilder(schema: MethodologySchema) {
    if (builderMode === 'edit' && assessment) {
      onEdit({ change: 'updateSchema', assessmentId: assessment.id, schema });
    } else {
      const created = newAssessmentFromSchema(schema, schema.name);
      onEdit({ change: 'addAssessment', assessment: created });
      setSelectedId(created.id);
      setSelectedGroupId(created.groups[0]?.id ?? '');
    }
    setBuilderMode(null);
  }

  async function handleExportCsv(target: RiskAssessment) {
    const csv = assessmentToCsv(target, matrix);
    const filename = `${slugify(target.title)}.csv`;
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      try {
        const path = await api.pickExportFile(filename, 'CSV spreadsheet', 'csv');
        if (!path) return;
        await api.saveBytes(path, new TextEncoder().encode(csv));
      } catch {
        // Ignore save cancellation / error
      }
      return;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function handleAddGroup(target: RiskAssessment) {
    const group = newGroup(`${target.schema.groupLabel} ${target.groups.length + 1}`);
    onEdit({ change: 'addGroup', assessmentId: target.id, group });
    setSelectedGroupId(group.id);
  }

  const visibleGroups = query.trim() ? filteredGroups : activeGroup ? [activeGroup] : [];

  return (
    <div className="meth-screen">
      <aside className="meth-sidebar" aria-label="Risk assessments">
        <div className="meth-sidebar-head">
          <h2>Assessments</h2>
          <Button
            kind="primary"
            className="meth-new-btn"
            aria-expanded={newMenuOpen}
            onClick={() => setNewMenuOpen((open) => !open)}
          >
            + New assessment
          </Button>
        </div>

        {newMenuOpen && (
          <div className="meth-new-menu" role="menu" aria-label="Choose methodology">
            {STANDARD_METHODOLOGIES.map((m) => (
              <button
                key={m.code}
                type="button"
                role="menuitem"
                className="meth-new-item"
                onClick={() => handleCreateStandard(m.code as Exclude<MethodCode, 'custom'>)}
              >
                <strong>{METHOD_CODE_LABELS[m.code]}</strong>
                <span>{m.name}</span>
              </button>
            ))}
            <button
              type="button"
              role="menuitem"
              className="meth-new-item is-custom"
              onClick={() => {
                setNewMenuOpen(false);
                setBuilderMode('create');
              }}
            >
              <strong>Custom Builder…</strong>
              <span>Define columns, labels, or import .hazmethod</span>
            </button>
          </div>
        )}

        <div className="meth-list" role="tablist" aria-label="Saved assessments">
          {data.assessments.map((item) => {
            const isSelected = item.id === assessment?.id;
            const count = item.groups.reduce((sum, g) => sum + g.rows.length, 0);
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className="meth-list-item"
                onClick={() => {
                  setSelectedId(item.id);
                  setSelectedGroupId(item.groups[0]?.id ?? '');
                }}
              >
                <span className="meth-list-title">{item.title}</span>
                <span className="meth-list-meta">
                  <span className="meth-code-pill">{METHOD_CODE_LABELS[item.schema.code]}</span>
                  <span>{count}</span>
                </span>
              </button>
            );
          })}
          {data.assessments.length === 0 && (
            <p className="meth-sidebar-empty">No assessments yet. Pick a methodology to begin.</p>
          )}
        </div>
      </aside>

      <main className="meth-main">
        {!assessment ? (
          <section className="meth-empty-state">
            <h1>Non-HAZOP Risk Assessments</h1>
            <p>
              Run Task-Based Risk Assessments (TRA/JSA), What-If, FMEA, SWIFT, or build your own custom risk
              methodology — all using your study&apos;s Risk Matrix.
            </p>
            <div className="meth-starter-grid">
              {STANDARD_METHODOLOGIES.map((m) => (
                <button
                  key={m.code}
                  type="button"
                  className="meth-starter-card"
                  onClick={() => handleCreateStandard(m.code as Exclude<MethodCode, 'custom'>)}
                >
                  <span className="meth-code-pill">{METHOD_CODE_LABELS[m.code]}</span>
                  <h3>{m.name}</h3>
                  <p>{m.description}</p>
                  <span className="meth-starter-cols">{m.columns.length} columns · grouped by {m.groupLabel}</span>
                </button>
              ))}
              <button
                type="button"
                className="meth-starter-card is-custom"
                onClick={() => setBuilderMode('create')}
              >
                <span className="meth-code-pill">Custom</span>
                <h3>Custom Methodology Builder</h3>
                <p>Design your own columns, pick lists, RPN scores, and risk stages, or import a .hazmethod template.</p>
                <span className="meth-starter-cols">Start from scratch or clone a standard method</span>
              </button>
            </div>
          </section>
        ) : (
          <>
            <header className="meth-header">
              <div className="meth-title-block">
                <span className="meth-code-pill">{METHOD_CODE_LABELS[assessment.schema.code]}</span>
                <input
                  type="text"
                  className="meth-title-input"
                  aria-label="Assessment title"
                  value={assessment.title}
                  onChange={(e) => onEdit({ change: 'renameAssessment', id: assessment.id, title: e.target.value })}
                />
              </div>

              <div className="meth-header-actions">
                <input
                  type="search"
                  className="meth-search"
                  aria-label="Filter rows"
                  placeholder={`Filter ${assessment.schema.itemLabel.toLowerCase()}s…`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <Button kind="secondary" onClick={() => setBuilderMode('edit')}>
                  Customize columns
                </Button>
                <Button kind="secondary" onClick={() => handleExportCsv(assessment)}>
                  Export CSV
                </Button>
                <Button
                  kind="danger"
                  onClick={() => onEdit({ change: 'removeAssessment', id: assessment.id })}
                  title="Delete this assessment"
                >
                  Delete
                </Button>
              </div>
            </header>

            <div className="meth-subheader">
              <p className="meth-desc">{assessment.schema.description}</p>
              {stats && (
                <div className="meth-stats">
                  <span>
                    {stats.groupCount} {assessment.schema.groupLabel.toLowerCase()}
                    {stats.groupCount === 1 ? '' : 's'}
                  </span>
                  <span>
                    {stats.rowCount} {assessment.schema.itemLabel.toLowerCase()}
                    {stats.rowCount === 1 ? '' : 's'}
                  </span>
                  {stats.maxRpn !== null && <span className={`meth-rpn-pill is-${rpnBand(stats.maxRpn)}`}>Max RPN {stats.maxRpn}</span>}
                </div>
              )}
            </div>

            <nav className="meth-groups-bar" aria-label={`${assessment.schema.groupLabel} navigator`}>
              <div className="meth-groups-tabs">
                {assessment.groups.map((group, idx) => {
                  const active = !query.trim() && group.id === activeGroup?.id;
                  return (
                    <button
                      key={group.id}
                      type="button"
                      className={`meth-group-tab${active ? ' is-active' : ''}`}
                      onClick={() => {
                        setQuery('');
                        setSelectedGroupId(group.id);
                      }}
                    >
                      <span>{group.name || `${assessment.schema.groupLabel} ${idx + 1}`}</span>
                      <small>{group.rows.length}</small>
                    </button>
                  );
                })}
              </div>
              <Button kind="secondary" onClick={() => handleAddGroup(assessment)}>
                + Add {assessment.schema.groupLabel}
              </Button>
            </nav>

            <div className="meth-sheet-wrap">
              {visibleGroups.length === 0 ? (
                <div className="meth-no-matches">
                  <p>{query.trim() ? `No rows match "${query}".` : `Add a ${assessment.schema.groupLabel} to begin.`}</p>
                </div>
              ) : (
                visibleGroups.map((group) => (
                  <GroupTable
                    key={group.id}
                    assessment={assessment}
                    group={group}
                    matrix={matrix}
                    canRemoveGroup={assessment.groups.length > 1}
                    onEdit={onEdit}
                  />
                ))
              )}
            </div>
          </>
        )}
      </main>

      {builderMode && (
        <MethodologyBuilder
          initialSchema={builderMode === 'edit' ? assessment?.schema : undefined}
          matrix={matrix}
          onSave={handleSaveBuilder}
          onClose={() => setBuilderMode(null)}
        />
      )}
    </div>
  );
}

type GroupTableProps = {
  assessment: RiskAssessment;
  group: AssessmentGroup;
  matrix: Matrix;
  canRemoveGroup: boolean;
  onEdit: (edit: MethodologyEdit) => void;
};

function GroupTable({ assessment, group, matrix, canRemoveGroup, onEdit }: GroupTableProps) {
  const { schema } = assessment;
  const hasMatrix = matrix.severities.length > 0 && matrix.likelihoods.length > 0 && matrix.categories.length > 0;

  return (
    <section className="meth-group-section">
      <div className="meth-group-head">
        <div className="meth-group-fields">
          <input
            type="text"
            className="meth-group-name"
            aria-label={`${schema.groupLabel} name`}
            value={group.name}
            placeholder={`${schema.groupLabel} name`}
            onChange={(e) =>
              onEdit({
                change: 'updateGroup',
                assessmentId: assessment.id,
                groupId: group.id,
                patch: { name: e.target.value },
              })
            }
          />
          <input
            type="text"
            className="meth-group-desc"
            aria-label={`${schema.groupLabel} scope or notes`}
            value={group.description}
            placeholder="Scope, location, or notes…"
            onChange={(e) =>
              onEdit({
                change: 'updateGroup',
                assessmentId: assessment.id,
                groupId: group.id,
                patch: { description: e.target.value },
              })
            }
          />
        </div>
        <div className="meth-group-actions">
          <Button
            kind="primary"
            onClick={() =>
              onEdit({
                change: 'addRow',
                assessmentId: assessment.id,
                groupId: group.id,
                row: newRow(),
              })
            }
          >
            + Add {schema.itemLabel}
          </Button>
          {canRemoveGroup && (
            <Button
              kind="danger"
              onClick={() =>
                onEdit({
                  change: 'removeGroup',
                  assessmentId: assessment.id,
                  groupId: group.id,
                })
              }
            >
              Remove {schema.groupLabel}
            </Button>
          )}
        </div>
      </div>

      <div className="meth-table-scroll">
        <table className="meth-table">
          <thead>
            <tr>
              <th className="meth-col-index">#</th>
              {schema.columns.map((col) => (
                <th key={col.id} className={`meth-col-w-${col.width} meth-col-t-${col.type}`}>
                  {col.name}
                  {col.required && <span className="meth-req" title="Required">*</span>}
                </th>
              ))}
              <th className="meth-col-row-actions" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {group.rows.map((row, rowIdx) => (
              <tr key={row.id}>
                <td className="meth-col-index">{rowIdx + 1}</td>
                {schema.columns.map((col) => (
                  <td key={col.id} className={`meth-cell meth-col-w-${col.width} meth-col-t-${col.type}`}>
                    <MethodCell
                      schema={schema}
                      column={col}
                      row={row}
                      matrix={matrix}
                      hasMatrix={hasMatrix}
                      onSetCell={(value) =>
                        onEdit({
                          change: 'setCell',
                          assessmentId: assessment.id,
                          groupId: group.id,
                          rowId: row.id,
                          columnId: col.id,
                          value,
                        })
                      }
                      onSetRisk={(values) =>
                        onEdit({
                          change: 'setRiskValues',
                          assessmentId: assessment.id,
                          groupId: group.id,
                          rowId: row.id,
                          values,
                        })
                      }
                    />
                  </td>
                ))}
                <td className="meth-col-row-actions">
                  <div className="meth-row-btns">
                    <Button
                      kind="subtle"
                      disabled={rowIdx === 0}
                      aria-label={`Move row ${rowIdx + 1} up`}
                      onClick={() =>
                        onEdit({
                          change: 'reorderRow',
                          assessmentId: assessment.id,
                          groupId: group.id,
                          rowId: row.id,
                          toIndex: rowIdx - 1,
                        })
                      }
                    >
                      ↑
                    </Button>
                    <Button
                      kind="subtle"
                      disabled={rowIdx === group.rows.length - 1}
                      aria-label={`Move row ${rowIdx + 1} down`}
                      onClick={() =>
                        onEdit({
                          change: 'reorderRow',
                          assessmentId: assessment.id,
                          groupId: group.id,
                          rowId: row.id,
                          toIndex: rowIdx + 1,
                        })
                      }
                    >
                      ↓
                    </Button>
                    <Button
                      kind="danger"
                      aria-label={`Delete row ${rowIdx + 1}`}
                      onClick={() =>
                        onEdit({
                          change: 'removeRow',
                          assessmentId: assessment.id,
                          groupId: group.id,
                          rowId: row.id,
                        })
                      }
                    >
                      ✕
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {group.rows.length === 0 && (
              <tr>
                <td colSpan={schema.columns.length + 2} className="meth-empty-row">
                  No {schema.itemLabel.toLowerCase()}s yet. Click &ldquo;+ Add {schema.itemLabel}&rdquo; above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type MethodCellProps = {
  schema: MethodologySchema;
  column: MethodColumn;
  row: AssessmentRow;
  matrix: Matrix;
  hasMatrix: boolean;
  onSetCell: (value: string) => void;
  onSetRisk: (values: Record<string, string>) => void;
};

function MethodCell({ schema, column, row, matrix, hasMatrix, onSetCell, onSetRisk }: MethodCellProps) {
  const value = row.cells[column.id] ?? '';

  switch (column.type) {
    case 'rpn': {
      const rpn = computeRpn(schema, row);
      const band = rpnBand(rpn);
      return (
        <div className={`meth-rpn-badge is-${band}`} title={rpn !== null ? `RPN = ${rpn} (${band})` : 'Enter S, O, and D'}>
          {rpn !== null ? rpn : '—'}
        </div>
      );
    }

    case 'risk': {
      if (!hasMatrix) {
        return <span className="meth-no-matrix">No matrix</span>;
      }
      const stage = resolveRiskStage(matrix, column);
      return <RiskCell matrix={matrix} entry={asMatrixEntry(row)} stage={stage} onRate={onSetRisk} />;
    }

    case 'list':
      return (
        <select
          className="meth-cell-select"
          aria-label={column.name}
          value={value}
          onChange={(e) => onSetCell(e.target.value)}
        >
          <option value="">—</option>
          {(column.choices ?? []).map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </select>
      );

    case 'number':
      return (
        <input
          type="number"
          className="meth-cell-number"
          aria-label={column.name}
          min={column.min}
          max={column.max}
          value={value}
          onChange={(e) => onSetCell(e.target.value)}
        />
      );

    case 'controls':
    case 'actions':
      return (
        <textarea
          className={`meth-cell-multi meth-cell-${column.type}`}
          aria-label={column.name}
          rows={Math.max(2, value.split('\n').length)}
          placeholder={column.type === 'controls' ? 'One control per line…' : 'One action per line…'}
          value={value}
          onChange={(e) => onSetCell(e.target.value)}
        />
      );

    case 'text':
    default:
      return (
        <textarea
          className="meth-cell-text"
          aria-label={column.name}
          rows={Math.max(1, value.split('\n').length)}
          value={value}
          onChange={(e) => onSetCell(e.target.value)}
        />
      );
  }
}
