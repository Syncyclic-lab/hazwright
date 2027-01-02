// Owner, due date and status of one recommendation, as boxes that save when left. Used wherever
// a recommendation is listed. `onSet` gets the name the value is stored under.
import { BufferedInput } from '../shared/BufferedInput';
import { dueInDays, readTrackingField, STATUS_OPTIONS, TRACKING_KEYS } from '../study/tracking';
import './registers.scss';

type Props = {
  /** Its number, for the labels: "Owner for R4". */
  name: string;
  itemId: string;
  values: Record<string, string>;
  onSet: (key: string, value: string) => void;
};

export const OwnerBox = ({ name, itemId, values, onSet }: Props) => (
  <BufferedInput
    type="text" className="reg-owner-input" data-track="owner" aria-label={`Owner for ${name}`} placeholder="Owner"
    value={readTrackingField(values, 'owner')} resetKey={itemId} trimOnBlur onCommit={(v) => onSet(TRACKING_KEYS.owner, v)}
  />
);

/** `days` is how long the risk matrix gives for its rank. It is offered only while there is no date. */
export function DueBox({ name, itemId, values, onSet, days }: Props & { days?: number | null }) {
  const due = readTrackingField(values, 'dueDate');
  return (
    <div className="reg-due">
      <BufferedInput
        type="date" className="reg-due-input" data-track="dueDate" aria-label={`Due date for ${name}`}
        value={due} resetKey={itemId} onCommit={(v) => onSet(TRACKING_KEYS.dueDate, v)}
      />
      {days && !due ? (
        <button type="button" className="reg-target-btn" aria-label={`Set due in ${days} days for ${name}`} onClick={() => onSet(TRACKING_KEYS.dueDate, dueInDays(days))}>
          Set due in {days} days
        </button>
      ) : null}
    </div>
  );
}

export function StatusPick({ name, values, onSet }: Props) {
  const status = readTrackingField(values, 'status') || 'Open';
  const options: string[] = (STATUS_OPTIONS as readonly string[]).includes(status) ? [...STATUS_OPTIONS] : [...STATUS_OPTIONS, status];
  return (
    <select className="reg-status-select" aria-label={`Status for ${name}`} value={status} onChange={(e) => onSet(TRACKING_KEYS.status, e.target.value)}>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
