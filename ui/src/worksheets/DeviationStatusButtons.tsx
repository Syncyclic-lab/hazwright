// The two answers for a deviation with no causes. The one that is set stays pressed, and
// pressing it again, or Reopen, takes it back.
import type { DeviationStatus } from '../study/deviation-status';
import { Button } from '../shared/ui';

const ANSWERS: [DeviationStatus, string][] = [
  ['reviewed-none', 'No causes'],
  ['not-applicable', 'Not applicable'],
];

export function DeviationStatusButtons({ status, onSet }: { status: DeviationStatus; onSet: (status: DeviationStatus) => void }) {
  return (
    <span className="dev-status" role="group" aria-label="Deviation status">
      {ANSWERS.map(([id, name]) => (
        <Button key={id} aria-pressed={status === id} onClick={() => onSet(status === id ? '' : id)}>
          {name}
        </Button>
      ))}
      {status !== '' && (
        <Button kind="subtle" onClick={() => onSet('')}>
          Reopen
        </Button>
      )}
    </span>
  );
}
