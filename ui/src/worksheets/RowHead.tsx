// The start of a cause group (its number and ⋯ menu) and the foot of each consequence
// (LOPA, Bowtie and its own ⋯ menu). Everything else that can be done to a row is in the menus.
import { type MouseEvent } from 'react';
import type { Pill } from './row';

const hold = (event: MouseEvent) => event.preventDefault();
const leave = () => (document.activeElement as HTMLElement | null)?.blur();

function MoreButton({ name, onOpen }: { name: string; onOpen: (button: HTMLElement) => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="row-more"
      aria-haspopup="menu"
      aria-label={name}
      title={name}
      onMouseDown={hold}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      ⋯
    </button>
  );
}

type RowHeadProps = {
  /** Cause number such as "1.1.1", or "–" for an untouched blank cause. */
  number: string;
  /** Number of consequence sub-rows spanned by this cause. */
  rowSpan: number;
  onMenu: (button: HTMLElement) => void;
};

export function RowHead({ number, rowSpan, onMenu }: RowHeadProps) {
  return (
    <td className="row-head" rowSpan={rowSpan > 1 ? rowSpan : undefined}>
      <span className="row-no">{number}</span>
      <MoreButton name={`Actions for cause ${number}`} onOpen={onMenu} />
    </td>
  );
}

type SubRowStripProps = {
  /** Sub-row reference such as "1.1.1" or "1.1.1a". */
  refLabel: string;
  pill: Pill;
  /** Left out while the consequence is empty. */
  onLopa?: () => void;
  onBowtie?: () => void;
  onMenu: (button: HTMLElement) => void;
};

export function SubRowStrip({ refLabel, pill, onLopa, onBowtie, onMenu }: SubRowStripProps) {
  return (
    <div className="row-strip">
      {onLopa && (
        <button
          type="button"
          tabIndex={-1}
          className={`lopa-pill ${pill.state}`}
          aria-label={`${pill.text}, ${refLabel}`}
          title={pill.sheet ? 'Open the LOPA sheet for this consequence' : 'Start a LOPA sheet for this consequence'}
          onMouseDown={hold}
          onClick={onLopa}
        >
          {pill.text}
        </button>
      )}
      {onBowtie && (
        <button
          type="button"
          tabIndex={-1}
          className="row-bowtie"
          title="Open the bowtie diagram for this consequence"
          aria-label={`Bowtie, ${refLabel}`}
          onMouseDown={hold}
          onClick={() => {
            leave();
            onBowtie();
          }}
        >
          Bowtie
        </button>
      )}
      <MoreButton name={`Actions for consequence ${refLabel}`} onOpen={onMenu} />
    </div>
  );
}
