import { useRef, useState, type ChangeEvent } from 'react';
import { api } from '../study/api';
import { choicesFromLines, WIDTH_NAMES, type Width } from '../study/columns';
import {
  METHOD_CODE_LABELS, METHOD_COLUMN_TYPE_LABELS, STANDARD_METHODOLOGIES, addSchemaColumn, cloneSchema,
  createCustomSchema, exportMethodTemplate, parseMethodTemplate, removeSchemaColumn, reorderSchemaColumn,
  updateSchemaColumn, updateSchemaLabels, type MethodColumn, type MethodColumnType, type MethodologySchema, type RpnFactor,
} from './methodologies';
import type { Matrix } from '../study/risk';
import { Button, Dialog } from '../shared/ui';
import './methodologies.scss';

const COL_TYPES: MethodColumnType[] = ['text', 'list', 'number', 'risk', 'controls', 'actions', 'rpn'];
const WIDTHS: Width[] = ['narrow', 'normal', 'wide'];
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'methodology';

export type MethodologyBuilderProps = {
  initialSchema?: MethodologySchema; matrix: Matrix; title?: string; confirmLabel?: string;
  onSave: (schema: MethodologySchema) => void; onClose: () => void;
};

export function MethodologyBuilder({ initialSchema, matrix, title, confirmLabel, onSave, onClose }: MethodologyBuilderProps) {
  const [schema, setSchema] = useState<MethodologySchema>(() => initialSchema ? cloneSchema(initialSchema, initialSchema.name) : createCustomSchema());
  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [expId, setExpId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const canSave = Boolean(schema.name.trim()) && schema.columns.length > 0 && schema.columns.every((c) => c.name.trim());
  const stages = matrix.stages.length ? matrix.stages : [{ id: 'before', name: 'Initial' }, { id: 'after', name: 'Residual' }];

  async function onExport() {
    const json = exportMethodTemplate(schema), fn = `${slug(schema.name)}.hazmethod`;
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      try {
        const p = await api.pickExportFile(fn, 'Hazwright methodology', 'hazmethod');
        if (!p) return;
        await api.saveBytes(p, new TextEncoder().encode(json));
        setNotice({ kind: 'info', text: `Exported ${fn}` });
      } catch (err) { setNotice({ kind: 'error', text: `Export failed: ${err instanceof Error ? err.message : String(err)}` }); }
      return;
    }
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: fn });
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    setNotice({ kind: 'info', text: `Exported ${fn}` });
  }

  async function onImport(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try {
      const r = parseMethodTemplate(await f.text());
      if (!r.ok) return setNotice({ kind: 'error', text: r.error });
      setSchema(r.schema); setExpId(null);
      setNotice({ kind: 'info', text: `Imported "${r.schema.name}" (${r.schema.columns.length} columns).` });
    } catch { setNotice({ kind: 'error', text: 'Could not read the selected .hazmethod file.' }); }
  }

  return (
    <Dialog
      title={title ?? (initialSchema ? 'Customize methodology schema' : 'Custom methodology builder')}
      primaryText={confirmLabel ?? (initialSchema ? 'Save schema' : 'Create assessment')}
      secondaryText="Cancel" primaryDisabled={!canSave}
      onPrimary={() => { if (canSave) onSave(schema); }} onSecondary={onClose} onClose={onClose}
    >
      <div className="mb-dialog">
        {notice && (
          <div className={`mb-notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
            <span>{notice.text}</span><Button kind="subtle" aria-label="Dismiss" onClick={() => setNotice(null)}>✕</Button>
          </div>
        )}

        <div className="mb-toolbar">
          <label className="mb-clone-picker">
            <span>Start from standard</span>
            <select aria-label="Clone from standard methodology" defaultValue="" onChange={(e) => {
              const found = STANDARD_METHODOLOGIES.find((m) => m.code === e.target.value);
              e.target.value = '';
              if (!found) return;
              setSchema(cloneSchema(found, `${found.name} (Custom)`)); setExpId(null);
              setNotice({ kind: 'info', text: `Loaded template from ${METHOD_CODE_LABELS[found.code]}. Customize any field or column below.` });
            }}>
              <option value="">Choose a template to clone…</option>
              {STANDARD_METHODOLOGIES.map((m) => <option key={m.code} value={m.code}>{m.name}</option>)}
            </select>
          </label>
          <div className="mb-io-actions">
            <input ref={fileRef} type="file" accept=".hazmethod,.json,application/json" hidden onChange={onImport} />
            <Button kind="secondary" onClick={() => fileRef.current?.click()}>Import .hazmethod</Button>
            <Button kind="secondary" onClick={() => void onExport()}>Export .hazmethod</Button>
          </div>
        </div>

        <fieldset className="mb-section">
          <legend>Methodology details</legend>
          <div className="mb-grid-2">
            {([
              ['Name', 'name', 'e.g. Confined Space Risk Assessment', true, true],
              ['Description', 'description', 'Short guidance shown to workshop participants', true, false],
              ['Group label', 'groupLabel', 'Task, Area, Subsystem, System…', false, false],
              ['Item / row label', 'itemLabel', 'Step, Question, Component, Prompt…', false, false],
            ] as const).map(([lbl, key, ph, span2, af]) => (
              <label key={key} className={`mb-field${span2 ? ' mb-span-2' : ''}`}>
                <span>{lbl}</span>
                <input type="text" data-autofocus={af || undefined} value={schema[key]} placeholder={ph} onChange={(e) => setSchema((s) => updateSchemaLabels(s, { [key]: e.target.value }))} />
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="mb-section">
          <div className="mb-section-head">
            <legend>Columns ({schema.columns.length})</legend>
            <Button kind="secondary" onClick={() => {
              const next = addSchemaColumn(schema, { name: `Column ${schema.columns.length + 1}`, type: 'text' });
              setSchema(next); setExpId(next.columns.at(-1)?.id ?? null);
            }}>+ Add column</Button>
          </div>
          <div className="mb-columns">
            {schema.columns.map((col, idx) => (
              <ColRow
                key={col.id} col={col} idx={idx} total={schema.columns.length} exp={expId === col.id} stages={stages}
                onToggle={() => setExpId((c) => (c === col.id ? null : col.id))}
                onChange={(p) => setSchema((s) => updateSchemaColumn(s, col.id, p))}
                onMove={(by) => setSchema((s) => reorderSchemaColumn(s, idx, by))}
                onRemove={() => setSchema((s) => removeSchemaColumn(s, col.id))}
              />
            ))}
            {!schema.columns.length && <p className="mb-empty">Add at least one column to define this methodology.</p>}
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

function ColRow({ col, idx, total, exp, stages, onToggle, onChange, onMove, onRemove }: {
  col: MethodColumn; idx: number; total: number; exp: boolean; stages: { id: string; name: string }[];
  onToggle: () => void; onChange: (p: Partial<Omit<MethodColumn, 'id'>>) => void; onMove: (by: number) => void; onRemove: () => void;
}) {
  const adv = col.type === 'list' || col.type === 'risk' || col.type === 'number';
  return (
    <div className={`mb-col-card${exp ? ' is-expanded' : ''}`}>
      <div className="mb-col-row">
        <input type="text" className="mb-col-name" aria-label={`Column ${idx + 1} name`} value={col.name} placeholder="Column name" onChange={(e) => onChange({ name: e.target.value })} />
        <select className="mb-col-type" aria-label={`Column ${idx + 1} type`} value={col.type} onChange={(e) => {
          const type = e.target.value as MethodColumnType;
          onChange({ type, ...(type === 'risk' && !col.stageId ? { stageId: stages[0]?.id ?? 'before' } : {}), ...(type === 'list' && !col.choices ? { choices: [] } : {}) });
        }}>
          {COL_TYPES.map((t) => <option key={t} value={t}>{METHOD_COLUMN_TYPE_LABELS[t]}</option>)}
        </select>
        <select className="mb-col-width" aria-label={`Column ${idx + 1} width`} value={col.width} onChange={(e) => onChange({ width: e.target.value as Width })}>
          {WIDTHS.map((w) => <option key={w} value={w}>{WIDTH_NAMES[w]}</option>)}
        </select>
        <div className="mb-col-actions">
          {adv && <Button kind="subtle" onClick={onToggle} aria-expanded={exp} title="Column options">{exp ? 'Hide' : 'Options'}</Button>}
          <Button kind="subtle" disabled={idx === 0} aria-label={`Move ${col.name} up`} onClick={() => onMove(-1)}>↑</Button>
          <Button kind="subtle" disabled={idx === total - 1} aria-label={`Move ${col.name} down`} onClick={() => onMove(1)}>↓</Button>
          <Button kind="danger" aria-label={`Remove ${col.name}`} onClick={onRemove}>✕</Button>
        </div>
      </div>
      {exp && adv && (
        <div className="mb-col-advanced">
          {col.type === 'list' && (
            <label className="mb-field"><span>Pick-list choices (one per line)</span>
              <textarea rows={4} value={(col.choices ?? []).map((c) => c.name).join('\n')} placeholder={'Option 1\nOption 2\nOption 3'} onChange={(e) => onChange({ choices: choicesFromLines(col.choices ?? [], e.target.value) })} />
            </label>
          )}
          {col.type === 'risk' && (
            <label className="mb-field"><span>Risk matrix stage</span>
              <select value={col.stageId ?? stages[0]?.id ?? 'before'} onChange={(e) => onChange({ stageId: e.target.value })}>
                {stages.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.id})</option>)}
              </select>
            </label>
          )}
          {col.type === 'number' && (
            <div className="mb-grid-3">
              <label className="mb-field"><span>Min</span><input type="number" value={col.min ?? ''} onChange={(e) => onChange({ min: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
              <label className="mb-field"><span>Max</span><input type="number" value={col.max ?? ''} onChange={(e) => onChange({ max: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
              <label className="mb-field"><span>RPN factor</span>
                <select value={col.rpnFactor ?? ''} onChange={(e) => onChange({ rpnFactor: (e.target.value || undefined) as RpnFactor | undefined })}>
                  <option value="">None</option><option value="severity">Severity (S)</option><option value="occurrence">Occurrence (O)</option><option value="detection">Detection (D)</option>
                </select>
              </label>
            </div>
          )}
          <label className="mb-checkbox"><input type="checkbox" checked={Boolean(col.required)} onChange={(e) => onChange({ required: e.target.checked })} /><span>Required field</span></label>
        </div>
      )}
    </div>
  );
}
