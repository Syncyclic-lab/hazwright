// A list of things to tick, with All and None buttons. Each button is one step to undo.
import { Button } from '../shared/ui';

export type Tick = { id: string; label: string; on: boolean };
type Props = { name: string; ticks: Tick[]; onSet: (ids: string[], on: boolean) => void };

export function TickList({ name, ticks, onSet }: Props) {
  const on = ticks.filter((t) => t.on), off = ticks.filter((t) => !t.on);
  return (
    <fieldset className="report-ticks">
      <legend>{name} ({on.length} of {ticks.length})</legend>
      <div className="report-ticks-all">
        <Button aria-label={`All: ${name}`} disabled={!off.length} onClick={() => onSet(off.map((t) => t.id), true)}>All</Button>
        <Button aria-label={`None: ${name}`} disabled={!on.length} onClick={() => onSet(on.map((t) => t.id), false)}>None</Button>
      </div>
      {ticks.map((t) => (
        <label key={t.id} className="tick">
          <input type="checkbox" checked={t.on} onChange={(e) => onSet([t.id], e.target.checked)} />
          {t.label}
        </label>
      ))}
    </fieldset>
  );
}
