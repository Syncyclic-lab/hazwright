// The start of a cause group (merged No. cell + ⋯ menu) and the per-sub-row strip
// (LOPA pill, BowTie button, and hover action bar along the foot of each consequence).
import { memo, type MouseEvent } from 'react';
import { Menu, type MenuItem } from '../shared/Menu';
import type { Pill } from './row';

const hold = (event: MouseEvent) => event.preventDefault();
const leave = () => (document.activeElement as HTMLElement | null)?.blur();

export type Quick = { label: string; name: string; keys?: string; run: () => void; disabled?: boolean };

type RowHeadProps = {
  /** Cause number such as "1.1.1", or "–" for an untouched blank cause. */
  number: string;
  /** Number of consequence sub-rows spanned by this cause. */
  rowSpan: number;
  menu: MenuItem[];
};

export const RowHead = memo(function RowHead({ number, rowSpan, menu }: RowHeadProps) {
  return (
    <td className="row-head" rowSpan={rowSpan > 1 ? rowSpan : undefined}>
      <span className="row-no">{number}</span>
      <Menu label="⋯" caret={false} buttonTabIndex={-1} name={`Actions for cause ${number}`} items={menu} />
    </td>
  );
});

type SubRowStripProps = {
  /** Sub-row reference such as "1.1.1" or "1.1.1a". */
  refLabel: string;
  pill: Pill;
  onLopa: () => void;
  onBowtie?: () => void;
  quick: Quick[];
};

export const SubRowStrip = memo(function SubRowStrip({ refLabel, pill, onLopa, onBowtie, quick }: SubRowStripProps) {
  return (
    <div className="row-strip">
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
      {onBowtie && (
        <button
          type="button"
          tabIndex={-1}
          className="row-bowtie"
          title="Open BowTie diagram for this consequence"
          aria-label={`Open BowTie diagram for ${refLabel}`}
          onMouseDown={hold}
          onClick={() => {
            leave();
            onBowtie();
          }}
        >
          ⋈
        </button>
      )}
      <div className="row-bar" role="toolbar" aria-label={`Quick actions for ${refLabel}`}>
        {quick.map((action) => (
          <button
            type="button"
            key={action.name}
            tabIndex={-1}
            className={action.label === 'Delete' ? 'danger' : undefined}
            aria-label={action.name}
            title={action.keys ? `${action.name} (${action.keys})` : action.name}
            disabled={action.disabled}
            onMouseDown={hold}
            onClick={() => {
              leave();
              action.run();
            }}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
});
