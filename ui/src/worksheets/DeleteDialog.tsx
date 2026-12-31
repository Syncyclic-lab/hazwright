import { Dialog } from '../shared/ui';
import type { DeletePlan } from './delete-plan';

export function DeleteDialog({ plan, onConfirm, onCancel }: { plan: DeletePlan; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog
      title={plan.title}
      primaryText={plan.primaryText}
      secondaryText="Cancel"
      onPrimary={onConfirm}
      onSecondary={onCancel}
      onClose={onCancel}
    >
      <div className="passphrase-dialog">
        <p>{plan.summary}</p>
        {plan.lopaSheets.length > 0 && (
          <div className="delete-confirm-lopa" role="alert">
            <strong>
              {plan.lopaSheets.length === 1
                ? '1 LOPA sheet will lose its HAZOP cause link:'
                : `${plan.lopaSheets.length} LOPA sheets will lose their HAZOP cause link:`}
            </strong>
            <ul>
              {plan.lopaSheets.map((name, i) => (
                <li key={`${name}-${i}`}>{name}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
