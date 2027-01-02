// What the progress count counts. The study tree opens this from the count itself, and
// Study setup shows it with the other worksheet settings.
import { useState } from 'react';
import type { HazopSetup, ProgressRule } from '../study/hazop';
import { measureOf, progressColumns, ruleOf } from '../study/progress';
import { Dialog } from './ui';

/** The choice in a few words, for a closed settings card. */
export function progressSummary(setup: HazopSetup): string {
  const measure = measureOf(setup);
  return measure.by === 'column' ? `Rows answered in ${measure.column.name}` : measure.by === 'hidden' ? 'Hidden' : 'Deviations done';
}

export function ProgressSettings({ setup, onChange }: { setup: HazopSetup; onChange: (rule: ProgressRule) => void }) {
  const measure = measureOf(setup);
  const rule = ruleOf(measure);
  const columns = progressColumns(setup);
  const pick = (value: string) =>
    onChange(
      value.startsWith('column:')
        ? { by: 'column', column: value.slice('column:'.length), done: [] }
        : { by: value === 'hidden' ? 'hidden' : 'causes', column: '', done: [] },
    );
  const tick = (id: string, on: boolean) => onChange({ ...rule, done: on ? [...rule.done, id] : rule.done.filter((d) => d !== id) });

  return (
    <div className="progress-settings">
      <label>
        Progress counts
        <select
          className="field"
          data-autofocus
          value={measure.by === 'column' ? `column:${measure.column.id}` : measure.by}
          onChange={(e) => pick(e.target.value)}
        >
          <option value="causes">Deviations done: every cause has a consequence written</option>
          {columns.map((c) => (
            <option key={c.id} value={`column:${c.id}`}>
              Rows answered in {c.name}
            </option>
          ))}
          <option value="hidden">Hide progress</option>
        </select>
      </label>
      {measure.by === 'column' && measure.column.choices.length > 0 && (
        <fieldset>
          <legend>Answers that count as done</legend>
          <label className="tick">
            <input type="checkbox" checked={!rule.done.length} disabled={!rule.done.length} onChange={() => onChange({ ...rule, done: [] })} />
            Any answer
          </label>
          {measure.column.choices.map((c) => (
            <label key={c.id} className="tick">
              <input type="checkbox" checked={rule.done.includes(c.id)} onChange={(e) => tick(c.id, e.target.checked)} />
              {c.name}
            </label>
          ))}
        </fieldset>
      )}
      {!columns.length && (
        <p className="hint">To count reviewed rows, add a pick-list column such as Reviewed in Study setup, HAZOP.</p>
      )}
    </div>
  );
}

/** The same choice in a box of its own. Nothing changes until Save, which is one step to undo. */
export function ProgressDialog({ setup, onSave, onClose }: { setup: HazopSetup; onSave: (rule: ProgressRule) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<ProgressRule | null>(null);
  return (
    <Dialog
      title="Progress"
      primaryText="Save"
      secondaryText="Cancel"
      primaryDisabled={!draft}
      onPrimary={() => {
        if (draft) onSave(draft);
        onClose();
      }}
      onSecondary={onClose}
      onClose={onClose}
    >
      <ProgressSettings setup={draft ? { ...setup, progress: draft } : setup} onChange={setDraft} />
    </Dialog>
  );
}
