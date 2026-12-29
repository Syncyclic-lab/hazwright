// The start of a worksheet row: its number, the ⋯ menu, the LOPA pill and, on the
// row being worked on, a bar of actions. The pill and the bar lie along the bottom
// of the row, so they take no column of their own.
import type { MouseEvent } from 'react';
import { Menu, type MenuItem } from './Menu';
import type { Pill } from './row';

/** Keeps the cursor in its box while a button is pressed. */
const hold = (event: MouseEvent) => event.preventDefault();

/** Leaving the box saves what is in it, so the action that follows sees the new words. */
const leave = () => (document.activeElement as HTMLElement | null)?.blur();

export type Quick = { label: string; name: string; keys?: string; run: () => void; disabled?: boolean };

type Props = {
  number: number;
  pill: Pill;
  onLopa: () => void;
  onBowtie?: () => void;
  menu: MenuItem[];
  quick: Quick[];
  /** The cause cannot go below its own words until they are saved. */
  onAddBelow: () => void;
};

export function RowHead({ number, pill, onLopa, onBowtie, menu, quick, onAddBelow }: Props) {
  const buttons: Quick[] = [
    {
      label: '+ Below',
      name: 'Add cause below',
      run: () => {
        leave();
        onAddBelow();
      },
    },
    ...quick,
  ];
  return (
    <td className="row-head">
      <span>{number}</span>
      <Menu label="⋯" caret={false} name={`Actions for cause ${number}`} items={menu} />
      {onBowtie && (
        <button
          type="button"
          className="row-bowtie"
          title="Open BowTie diagram for this cause"
          aria-label={`Open BowTie diagram for cause ${number}`}
          onMouseDown={hold}
          onClick={() => {
            leave();
            onBowtie();
          }}
        >
          ⋈
        </button>
      )}
      <div className="row-strip">
        <button
          type="button"
          className={`lopa-pill ${pill.state}`}
          aria-label={`${pill.text}, cause ${number}`}
          title={pill.sheet ? 'Open the LOPA sheet for this cause' : 'Start a LOPA sheet for this cause'}
          onMouseDown={hold}
          onClick={onLopa}
        >
          {pill.text}
        </button>
        {/* Out of the Tab order: the ⋯ menu and the shortcut keys do the same from the keyboard. */}
        <div className="row-bar" role="toolbar" aria-label={`Quick actions for cause ${number}`}>
          {buttons.map((action) => (
            <button
              type="button"
              key={action.name}
              tabIndex={-1}
              className={action.label === 'Delete' ? 'danger' : undefined}
              aria-label={action.name}
              title={action.keys ? `${action.name} (${action.keys})` : action.name}
              disabled={action.disabled}
              onMouseDown={hold}
              onClick={action.run}
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </td>
  );
}
