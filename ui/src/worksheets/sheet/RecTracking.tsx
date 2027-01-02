// The quiet line under a recommendation on the sheet: its owner, due date and status. Opening it
// puts the same boxes there as the Recommendations register has.
import { useLayoutEffect, useRef, useState } from 'react';
import type { Entry } from '../../study/model';
import { trackingSummary } from '../../study/tracking';
import { DueBox, OwnerBox, StatusPick } from '../TrackingBoxes';

type Props = {
  /** The link that puts the recommendation on this row. */
  linkId: string;
  item: Entry;
  uses: number;
  onSet: (key: string, value: string) => void;
  /** The line was reached, so the recommendation above it is the selected cell. */
  onSelect: () => void;
  onNavigate: (dir: 'up' | 'down' | 'left' | 'right') => void;
};

const ARROWS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' } as const;

export function RecTracking({ linkId, item, uses, onSet, onSelect, onNavigate }: Props) {
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  const boxes = useRef<HTMLDivElement>(null);
  const goBack = useRef(false);
  const name = item.text.length > 60 ? `${item.text.slice(0, 60)}…` : item.text;

  useLayoutEffect(() => {
    if (open) boxes.current?.querySelector('input')?.focus();
    else if (goBack.current) line.current?.focus();
    goBack.current = false;
  }, [open]);

  if (!open) {
    return (
      <button
        ref={line}
        type="button"
        tabIndex={-1}
        className="rec-track"
        data-track-line={linkId}
        aria-label={`${trackingSummary(item.values)}. Owner, due date and status for ${name}`}
        title="Set the owner, due date and status"
        onFocus={onSelect}
        onKeyDown={(e) => {
          const dir = ARROWS[e.key as keyof typeof ARROWS];
          if (!dir || e.ctrlKey || e.metaKey || e.altKey) return;
          e.preventDefault();
          onNavigate(dir);
        }}
        onClick={() => setOpen(true)}
      >
        {trackingSummary(item.values).replaceAll('-', '\u2011') /* so that a date stays on one line */}
      </button>
    );
  }

  const close = () => {
    goBack.current = true;
    setOpen(false);
  };
  const track = { name, itemId: item.id, values: item.values, onSet };
  return (
    <div
      ref={boxes}
      className="rec-track-edit"
      role="group"
      aria-label={`Owner, due date and status for ${name}`}
      onKeyDown={(e) => e.key === 'Escape' && close()}
      onBlur={(e) => {
        // Only when the cursor goes to another box, and not for a click on empty space.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <OwnerBox {...track} />
      <DueBox {...track} />
      <StatusPick {...track} />
      <button type="button" className="plain" onClick={close}>
        Done
      </button>
      {uses > 1 && <small>The same on all {uses} rows that share it</small>}
    </div>
  );
}
