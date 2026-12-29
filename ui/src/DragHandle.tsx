// The grip that moves a row of a list. It can be dragged, moved with the Up and Down
// keys, or clicked for "Move up" and "Move down", so nobody has to be able to drag.
//
// It uses pointer events, not the browser's drag and drop, which the Windows
// program's own file dropping would block.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { dropIndex } from './reorder';

type Props = {
  /** What is being moved, for the people who cannot see which row it is. */
  name: string;
  index: number;
  count: number;
  /** The handle's row is the nearest <li>, and its neighbours are the places it can go. */
  onMove: (from: number, to: number) => void;
};

/** A click that wobbles this far is still a click. */
const SLACK = 4;

export function DragHandle({ name, index, count, onMove }: Props) {
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ start: number; moving: boolean; to: number } | null>(null);
  const dragged = useRef(false);
  const refocus = useRef(false);

  // Moving a row takes the cursor off its handle. Put it back, so Down can be pressed again.
  useEffect(() => {
    if (refocus.current) button.current?.focus();
    refocus.current = false;
  }, [index]);

  const rows = () => [...button.current!.closest('li')!.parentElement!.children] as HTMLElement[];

  /** Draws a line where the row would land, or clears it. */
  const mark = (to: number | null) =>
    rows().forEach((row, i) => {
      delete row.dataset.drop;
      delete row.dataset.dragging;
      if (to === null) return;
      if (i === index) row.dataset.dragging = '';
      else if (i === to) row.dataset.drop = to > index ? 'after' : 'before';
    });

  const move = (to: number) => {
    setMenu(false);
    if (to === index || to < 0 || to >= count) return;
    refocus.current = true;
    onMove(index, to);
  };

  const finish = (drop: boolean) => {
    const current = drag.current;
    drag.current = null;
    if (!current?.moving) return;
    mark(null);
    if (drop) move(current.to);
  };

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.focus(); // leaving a text box saves it before anything moves
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: event.clientY, moving: false, to: index };
    dragged.current = false;
  };

  const onPointerMove = (event: PointerEvent) => {
    const current = drag.current;
    if (!current || (!current.moving && Math.abs(event.clientY - current.start) < SLACK)) return;
    current.moving = dragged.current = true;
    setMenu(false);
    const middles = rows().map((row) => {
      const box = row.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    current.to = dropIndex(middles, event.clientY, index);
    mark(current.to);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      finish(false);
      setMenu(false);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault(); // otherwise the page scrolls
      move(index + (event.key === 'ArrowUp' ? -1 : 1));
    }
  };

  return (
    <div
      className="menu drag"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setMenu(false)}
      onKeyDown={onKeyDown}
    >
      <button
        ref={button}
        type="button"
        aria-label={`Move ${name}`}
        aria-haspopup="menu"
        aria-expanded={menu}
        title="Drag to reorder, or press Up or Down"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onClick={(e) => {
          // A click that ends a drag is not a request for the menu. Enter and Space
          // have a detail of 0, so they always open it.
          if (!dragged.current || e.detail === 0) setMenu(!menu);
          dragged.current = false;
        }}
      >
        ⠿
      </button>
      {menu && (
        <ul role="menu">
          {[
            { label: 'Move up', to: index - 1 },
            { label: 'Move down', to: index + 1 },
          ].map((item) => (
            <li key={item.label} role="none">
              <button
                type="button"
                role="menuitem"
                disabled={item.to < 0 || item.to >= count}
                // The handle keeps the cursor, so the menu does not close under the click.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => move(item.to)}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
