// The actions written on the Methods sheets (TRA, What-If, FMEA and the rest), in the shape the
// recommendations register, the reports and the action workbook read a recommendation in.
import type { Action } from '../study/api';
import type { Entries, Entry, Index } from '../study/model';
import { isPlaced, REC_KEY } from '../study/recommendations';
import { readTrackingField, TRACKING_KEYS } from '../study/tracking';
import { applyMethodologyEdit, METHOD_CODE_LABELS, methodologiesOf, type MethodologiesData, type MethodologySchema, type RiskAssessment } from './methodologies';

export type MethodAction = {
  /** A recommendation entry that is not in the study file: made from the row each time it is read. */
  item: Entry;
  assessmentId: string;
  groupId: string;
  rowId: string;
  /** "TRA: Pump job" */
  source: string;
  groupName: string;
  /** The row's own risk ratings, read as a scenario's are. */
  rated: { values: Record<string, string> };
};

const SHORT: Partial<Record<MethodologySchema['code'], string>> = { tra: 'TRA', dha: 'DHA' };
export const methodSource = (a: RiskAssessment): string => `${SHORT[a.schema.code] ?? METHOD_CODE_LABELS[a.schema.code]}: ${a.title}`;

/** The sheet's own owner column, by what the team called it: a column copied into a custom sheet gets a new id. */
const ownerColumn = (schema: MethodologySchema): string | undefined =>
  schema.columns.find((c) => c.type === 'text' && (c.id === 'owner' || /\b(owner|responsible|assignee|assigned to|action by)\b/i.test(c.name)))?.id;

const cache = new WeakMap<MethodologiesData, MethodAction[]>();
/** One for each row with something written in an action column. A row has one owner, due date and status. */
export function methodActionsOf(entries: Entries): MethodAction[] {
  const data = methodologiesOf(entries), hit = cache.get(data);
  if (hit) return hit;
  const out: MethodAction[] = [];
  for (const a of data.assessments) {
    const columns = a.schema.columns.filter((c) => c.type === 'actions'), owner = ownerColumn(a.schema), source = methodSource(a);
    if (!columns.length) continue;
    for (const g of a.groups) for (const row of g.rows) {
      const text = columns.map((c) => (row.cells[c.id] ?? '').trim()).filter(Boolean).join('\n');
      if (!text) continue;
      const kept = row.tracking ?? {};
      const values = { ...kept, owner: (owner && row.cells[owner]?.trim()) || (kept.owner ?? ''), status: readTrackingField(kept, 'status') || 'Open', [REC_KEY.source]: source };
      out.push({
        item: { id: `method:${a.id}:${row.id}`, kind: 'recommendation', parent: null, item: null, position: out.length, text, detail: '', values },
        assessmentId: a.id, groupId: g.id, rowId: row.id, source, groupName: g.name, rated: { values: row.riskValues },
      });
    }
  }
  cache.set(data, out);
  return out;
}

/**
 * The actions that set owner, due date, status or a ticket number on recommendations, wherever
 * each is kept: on its own record, or on its row of a Methods sheet.
 */
export function trackingActions(entries: Entries, changes: { itemId: string; values: Record<string, string> }[]): Action[] {
  const rows = new Map(methodActionsOf(entries).map((m) => [m.item.id, m])), out: Action[] = [];
  let data = methodologiesOf(entries);
  const before = data;
  for (const { itemId, values } of changes) {
    const row = rows.get(itemId);
    if (!row) {
      if (entries.get(itemId)?.kind === 'recommendation') out.push({ do: 'setValues', id: itemId, values });
      continue;
    }
    const at = { assessmentId: row.assessmentId, rowId: row.rowId };
    const column = ownerColumn(data.assessments.find((a) => a.id === row.assessmentId)!.schema);
    const { [TRACKING_KEYS.owner]: owner, ...others } = values;
    if (owner !== undefined && column) {
      data = applyMethodologyEdit(data, { change: 'setCell', ...at, groupId: row.groupId, columnId: column, value: owner });
      // So that clearing the column does not bring back a name kept before it had one.
      data = applyMethodologyEdit(data, { change: 'setTracking', ...at, values: { ...others, owner: '' } });
    } else data = applyMethodologyEdit(data, { change: 'setTracking', ...at, values });
  }
  if (data !== before) out.push({ do: 'setSection', section: 'methodologies', json: JSON.stringify(data) });
  return out;
}

/** The same for one recommendation. Null when it is no longer there. */
export const trackingAction = (entries: Entries, itemId: string, values: Record<string, string>): Action | null =>
  trackingActions(entries, [{ itemId, values }])[0] ?? null;

/** Every recommendation in use: those on a cause, a node or the study, and the Methods actions. */
export const recommendationsInUse = (entries: Entries, index: Index): Entry[] => [
  ...index.items.recommendation.filter((r) => isPlaced(r) || index.usage.get(r.id)),
  ...methodActionsOf(entries).map((m) => m.item),
];
