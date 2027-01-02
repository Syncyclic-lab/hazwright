// Who owns a recommendation, when it is due and how it was closed. Registers, reports,
// the action workbook and the quality checks all read it here.
export type TrackingField = 'owner' | 'status' | 'dueDate' | 'closureDate' | 'closureNotes';
export const TRACKING_KEYS: Record<TrackingField, string> = { owner: 'owner', status: 'status', dueDate: 'dueDate', closureDate: 'closureDate', closureNotes: 'closureNotes' };
export const TRACKING_LABELS: Record<TrackingField, string> = { owner: 'Owner', status: 'Status', dueDate: 'Due Date', closureDate: 'Closure Date', closureNotes: 'Closure Notes' };
export const TRACKING_FIELDS: TrackingField[] = ['owner', 'status', 'dueDate', 'closureDate', 'closureNotes'];

/** What the Status list offers. A status typed elsewhere stays as it is. */
export const STATUS_OPTIONS = ['Open', 'In Progress', 'Closed', 'Deferred'] as const;

const FIELD_ALIASES: Record<TrackingField, string[]> = {
  owner: ['owner', 'rec.owner', 'col.owner', 'responsible', 'assignee', 'action_owner'],
  status: ['status', 'rec.status', 'col.status', 'action_status'],
  dueDate: ['dueDate', 'due_date', 'due', 'rec.dueDate', 'col.dueDate', 'targetDate', 'target_date'],
  closureDate: ['closureDate', 'closure_date', 'closedDate', 'closed_date', 'rec.closureDate', 'col.closureDate'],
  closureNotes: ['closureNotes', 'closure_notes', 'closeoutNotes', 'closeout_notes', 'rec.closureNotes', 'col.closureNotes'],
};

const CLOSED = /^(closed|complete|completed|done|implemented|verified|resolved|cancelled|canceled|rejected|superseded|withdrawn)$/i;
/** Does this status say that nothing is left to do? For comparing a study with the last one. */
export const isClosedStatus = (status: string): boolean => CLOSED.test(status.trim());

/** Still something to do: not closed, done, or turned down. */
export function isOpenAction(values: Record<string, string>): boolean {
  return !/^(closed|complete|done|rejected|cancell?ed)/i.test(readTrackingField(values, 'status').trim());
}

export function readTrackingField(values: Record<string, string>, field: TrackingField): string {
  for (const k of FIELD_ALIASES[field]) if (values[k] !== undefined) return values[k]!;
  return '';
}

/** One quiet line for the worksheet: "No owner · No due date", or "Operations · Due 2030-01-31 · Open". Open alone goes without saying. */
export function trackingSummary(values: Record<string, string>): string {
  const [owner, due, status] = (['owner', 'dueDate', 'status'] as const).map((f) => readTrackingField(values, f).trim());
  const line = [owner || 'No owner', due ? `Due ${due}` : 'No due date'];
  return (owner || due || (status && status !== 'Open') ? [...line, status || 'Open'] : line).join(' · ');
}

/** The date this many days from now, as the date boxes store it. */
export function dueInDays(days: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
