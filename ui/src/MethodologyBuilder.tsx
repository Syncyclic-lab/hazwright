// Interactive Custom Methodology Builder dialog: create a non-HAZOP methodology
// from scratch, clone & modify a standard methodology (TRA/JSA, What-If, FMEA, SWIFT),
// customize columns and labels, and import/export `.hazmethod` JSON templates.
import { useRef, useState, type ChangeEvent } from 'react';
import { api } from './api';
import { choicesFromLines, WIDTH_NAMES, type Width } from './columns';
import {
  METHOD_CODE_LABELS,
  METHOD_COLUMN_TYPE_LABELS,
  STANDARD_METHODOLOGIES,
  addSchemaColumn,
  cloneSchema,
  createCustomSchema,
  exportMethodTemplate,
  parseMethodTemplate,
  removeSchemaColumn,
  reorderSchemaColumn,
  updateSchemaColumn,
  updateSchemaLabels,
  type MethodColumn,
  type MethodColumnType,
  type MethodologySchema,
  type RpnFactor,
} from './methodologies';
import type { Matrix } from './risk';
import { Button, Dialog } from './ui';

const COLUMN_TYPES: MethodColumnType[] = ['text', 'list', 'number', 'risk', 'controls', 'actions', 'rpn'];
const WIDTHS: Width[] = ['narrow', 'normal', 'wide'];

export type MethodologyBuilderProps = {
  /** Existing schema when editing an assessment's schema; omit to start a new custom method. */
  initialSchema?: MethodologySchema;
  /** Study risk matrix (provides stage options for `risk` columns). */
  matrix: Matrix;
  /** Dialog title override. */
  title?: string;
  /** Label for the primary confirm button (defaults to "Create assessment" or "Save schema"). */
  confirmLabel?: string;
  onSave: (schema: MethodologySchema) => void;
  onClose: () => void;
};

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'methodology'
  );
}

export function MethodologyBuilder({
  initialSchema,
  matrix,
  title,
  confirmLabel,
  onSave,
  onClose,
}: MethodologyBuilderProps) {
  const [schema, setSchema] = useState<MethodologySchema>(() =>
    initialSchema ? cloneSchema(initialSchema, initialSchema.name) : createCustomSchema(),
  );
  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [expandedColId, setExpandedColId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const canSave = schema.name.trim().length > 0 && schema.columns.length > 0 && schema.columns.every((c) => c.name.trim().length > 0);

  function handleCloneStandard(code: string) {
    const found = STANDARD_METHODOLOGIES.find((m) => m.code === code);
    if (!found) return;
    setSchema(cloneSchema(found, `${found.name} (Custom)`));
    setExpandedColId(null);
    setNotice({ kind: 'info', text: `Loaded template from ${METHOD_CODE_LABELS[found.code]}. Customize any field or column below.` });
  }

  function handleAddColumn() {
    const next = addSchemaColumn(schema, { name: `Column ${schema.columns.length + 1}`, type: 'text' });
    setSchema(next);
    setExpandedColId(next.columns.at(-1)?.id ?? null);
  }

  async function handleExportTemplate() {
    const json = exportMethodTemplate(schema);
    const filename = `${slugify(schema.name)}.hazmethod`;
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      try {
        const path = await api.pickExportFile(filename, 'Hazwright methodology', 'hazmethod');
        if (!path) return;
        await api.saveBytes(path, new TextEncoder().encode(json));
        setNotice({ kind: 'info', text: `Exported ${filename}` });
      } catch (err) {
        setNotice({ kind: 'error', text: `Export failed: ${err instanceof Error ? err.message : String(err)}` });
      }
      return;
    }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setNotice({ kind: 'info', text: `Exported ${filename}` });
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = parseMethodTemplate(text);
      if (!result.ok) {
        setNotice({ kind: 'error', text: result.error });
        return;
      }
      setSchema(result.schema);
      setExpandedColId(null);
      setNotice({ kind: 'info', text: `Imported "${result.schema.name}" (${result.schema.columns.length} columns).` });
    } catch {
      setNotice({ kind: 'error', text: 'Could not read the selected .hazmethod file.' });
    }
  }

  const stageOptions =
    matrix.stages.length > 0
      ? matrix.stages
      : [
          { id: 'before', name: 'Initial' },
          { id: 'after', name: 'Residual' },
        ];

  return (
    <Dialog
      title={title ?? (initialSchema ? 'Customize methodology schema' : 'Custom methodology builder')}
      primaryText={confirmLabel ?? (initialSchema ? 'Save schema' : 'Create assessment')}
      secondaryText="Cancel"
      primaryDisabled={!canSave}
      onPrimary={() => {
        if (canSave) onSave(schema);
      }}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="mb-dialog">
        {notice && (
          <div className={`mb-notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
            <span>{notice.text}</span>
            <Button kind="subtle" aria-label="Dismiss" onClick={() => setNotice(null)}>
              ✕
            </Button>
          </div>
        )}

        <div className="mb-toolbar">
          <label className="mb-clone-picker">
            <span>Start from standard</span>
            <select
              aria-label="Clone from standard methodology"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) handleCloneStandard(e.target.value);
                e.target.value = '';
              }}
            >
              <option value="">Choose a template to clone…</option>
              {STANDARD_METHODOLOGIES.map((m) => (
                <option key={m.code} value={m.code}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>

          <div className="mb-io-actions">
            <input
              ref={fileInputRef}
              type="file"
              accept=".hazmethod,.json,application/json"
              hidden
              onChange={handleImportFile}
            />
            <Button kind="secondary" onClick={() => fileInputRef.current?.click()}>
              Import .hazmethod
            </Button>
            <Button kind="secondary" onClick={handleExportTemplate}>
              Export .hazmethod
            </Button>
          </div>
        </div>

        <fieldset className="mb-section">
          <legend>Methodology details</legend>
          <div className="mb-grid-2">
            <label className="mb-field mb-span-2">
              <span>Name</span>
              <input
                type="text"
                data-autofocus
                value={schema.name}
                placeholder="e.g. Confined Space Risk Assessment"
                onChange={(e) => setSchema((s) => updateSchemaLabels(s, { name: e.target.value }))}
              />
            </label>
            <label className="mb-field mb-span-2">
              <span>Description</span>
              <input
                type="text"
                value={schema.description}
                placeholder="Short guidance shown to workshop participants"
                onChange={(e) => setSchema((s) => updateSchemaLabels(s, { description: e.target.value }))}
              />
            </label>
            <label className="mb-field">
              <span>Group label</span>
              <input
                type="text"
                value={schema.groupLabel}
                placeholder="Task, Area, Subsystem, System…"
                onChange={(e) => setSchema((s) => updateSchemaLabels(s, { groupLabel: e.target.value }))}
              />
            </label>
            <label className="mb-field">
              <span>Item / row label</span>
              <input
                type="text"
                value={schema.itemLabel}
                placeholder="Step, Question, Component, Prompt…"
                onChange={(e) => setSchema((s) => updateSchemaLabels(s, { itemLabel: e.target.value }))}
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="mb-section">
          <div className="mb-section-head">
            <legend>Columns ({schema.columns.length})</legend>
            <Button kind="secondary" onClick={handleAddColumn}>
              + Add column
            </Button>
          </div>

          <div className="mb-columns">
            {schema.columns.map((col, idx) => (
              <ColumnEditorRow
                key={col.id}
                column={col}
                index={idx}
                total={schema.columns.length}
                expanded={expandedColId === col.id}
                stageOptions={stageOptions}
                onToggleExpand={() => setExpandedColId((cur) => (cur === col.id ? null : col.id))}
                onChange={(patch) => setSchema((s) => updateSchemaColumn(s, col.id, patch))}
                onMove={(by) => setSchema((s) => reorderSchemaColumn(s, idx, by))}
                onRemove={() => setSchema((s) => removeSchemaColumn(s, col.id))}
              />
            ))}
            {schema.columns.length === 0 && (
              <p className="mb-empty">Add at least one column to define this methodology.</p>
            )}
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

type ColumnEditorRowProps = {
  column: MethodColumn;
  index: number;
  total: number;
  expanded: boolean;
  stageOptions: { id: string; name: string }[];
  onToggleExpand: () => void;
  onChange: (patch: Partial<Omit<MethodColumn, 'id'>>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
};

function ColumnEditorRow({
  column,
  index,
  total,
  expanded,
  stageOptions,
  onToggleExpand,
  onChange,
  onMove,
  onRemove,
}: ColumnEditorRowProps) {
  const hasAdvanced = column.type === 'list' || column.type === 'risk' || column.type === 'number';
  const choicesText = (column.choices ?? []).map((c) => c.name).join('\n');

  return (
    <div className={`mb-col-card${expanded ? ' is-expanded' : ''}`}>
      <div className="mb-col-row">
        <input
          type="text"
          className="mb-col-name"
          aria-label={`Column ${index + 1} name`}
          value={column.name}
          placeholder="Column name"
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <select
          className="mb-col-type"
          aria-label={`Column ${index + 1} type`}
          value={column.type}
          onChange={(e) => {
            const type = e.target.value as MethodColumnType;
            const patch: Partial<Omit<MethodColumn, 'id'>> = { type };
            if (type === 'risk' && !column.stageId) patch.stageId = stageOptions[0]?.id ?? 'before';
            if (type === 'list' && !column.choices) patch.choices = [];
            onChange(patch);
          }}
        >
          {COLUMN_TYPES.map((t) => (
            <option key={t} value={t}>
              {METHOD_COLUMN_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <select
          className="mb-col-width"
          aria-label={`Column ${index + 1} width`}
          value={column.width}
          onChange={(e) => onChange({ width: e.target.value as Width })}
        >
          {WIDTHS.map((w) => (
            <option key={w} value={w}>
              {WIDTH_NAMES[w]}
            </option>
          ))}
        </select>
        <div className="mb-col-actions">
          {hasAdvanced && (
            <Button kind="subtle" onClick={onToggleExpand} aria-expanded={expanded} title="Column options">
              {expanded ? 'Hide' : 'Options'}
            </Button>
          )}
          <Button
            kind="subtle"
            disabled={index === 0}
            aria-label={`Move ${column.name} up`}
            onClick={() => onMove(-1)}
          >
            ↑
          </Button>
          <Button
            kind="subtle"
            disabled={index === total - 1}
            aria-label={`Move ${column.name} down`}
            onClick={() => onMove(1)}
          >
            ↓
          </Button>
          <Button kind="danger" aria-label={`Remove ${column.name}`} onClick={onRemove}>
            ✕
          </Button>
        </div>
      </div>

      {expanded && hasAdvanced && (
        <div className="mb-col-advanced">
          {column.type === 'list' && (
            <label className="mb-field">
              <span>Pick-list choices (one per line)</span>
              <textarea
                rows={4}
                value={choicesText}
                placeholder={'Option 1\nOption 2\nOption 3'}
                onChange={(e) => onChange({ choices: choicesFromLines(column.choices ?? [], e.target.value) })}
              />
            </label>
          )}

          {column.type === 'risk' && (
            <label className="mb-field">
              <span>Risk matrix stage</span>
              <select
                value={column.stageId ?? stageOptions[0]?.id ?? 'before'}
                onChange={(e) => onChange({ stageId: e.target.value })}
              >
                {stageOptions.map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.name} ({stage.id})
                  </option>
                ))}
              </select>
            </label>
          )}

          {column.type === 'number' && (
            <div className="mb-grid-3">
              <label className="mb-field">
                <span>Min</span>
                <input
                  type="number"
                  value={column.min ?? ''}
                  onChange={(e) => onChange({ min: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
              </label>
              <label className="mb-field">
                <span>Max</span>
                <input
                  type="number"
                  value={column.max ?? ''}
                  onChange={(e) => onChange({ max: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
              </label>
              <label className="mb-field">
                <span>RPN factor</span>
                <select
                  value={column.rpnFactor ?? ''}
                  onChange={(e) =>
                    onChange({ rpnFactor: (e.target.value || undefined) as RpnFactor | undefined })
                  }
                >
                  <option value="">None</option>
                  <option value="severity">Severity (S)</option>
                  <option value="occurrence">Occurrence (O)</option>
                  <option value="detection">Detection (D)</option>
                </select>
              </label>
            </div>
          )}

          <label className="mb-checkbox">
            <input
              type="checkbox"
              checked={Boolean(column.required)}
              onChange={(e) => onChange({ required: e.target.checked })}
            />
            <span>Required field</span>
          </label>
        </div>
      )}
    </div>
  );
}
