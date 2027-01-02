// How much of the study is on the sheet: one deviation, one node, or all of it.
import { SCOPES, type SheetScope } from './sheet/types';

export function ScopeSwitch({ scope, onScope }: { scope: SheetScope; onScope: (scope: SheetScope) => void }) {
  return (
    <div className="scope-switch" role="group" aria-label="Show on the sheet">
      <span>Show:</span>
      {SCOPES.map(({ id, name, about }) => (
        <button key={id} type="button" aria-pressed={scope === id} title={about} onClick={() => onScope(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}
