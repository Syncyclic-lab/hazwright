// A button that opens a short list of actions. Every action on the sheet is behind
// a button with words on it, so nobody has to know a key to do anything.
import { useEffect, useRef, useState, type MouseEvent } from 'react';

export type MenuItem = { name: string; keys?: string; /** A line under the name, in small print. */ note?: string; run: () => void; disabled?: boolean };

/** Keeps the cursor where it is until we move it. Some browsers do not focus a clicked button. */
const hold = (event: MouseEvent) => event.preventDefault();

function List({ items, onDone }: { items: MenuItem[]; onDone: () => void }) {
  return (
    <ul role="menu">
      {items.map((item) => (
        <li key={item.name} role="none">
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onMouseDown={hold}
            onClick={() => {
              onDone();
              item.run();
            }}
          >
            {item.name}
            {item.keys && <kbd>{item.keys}</kbd>}
            {item.note && <small>{item.note}</small>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The same list, opened by a right click where the pointer is. */
export function ContextMenu(props: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // Kept on screen, and given the cursor so that Escape and a click elsewhere close it.
  useEffect(() => {
    const menu = box.current!;
    const list = menu.firstElementChild as HTMLElement;
    menu.style.left = `${Math.max(4, Math.min(props.x, window.innerWidth - list.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(props.y, window.innerHeight - list.offsetHeight - 4))}px`;
    menu.focus();
  }, [props.x, props.y]);
  return (
    <div
      ref={box}
      className="menu context"
      tabIndex={-1}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && props.onClose()}
      onKeyDown={(e) => e.key === 'Escape' && props.onClose()}
    >
      <List items={props.items} onDone={props.onClose} />
    </div>
  );
}

type Props = { label: string; name?: string; caret?: boolean; /** The main action of its screen. */ primary?: boolean; buttonTabIndex?: number; items: MenuItem[] };

export function Menu({ label, name, caret = true, primary = false, buttonTabIndex, items }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="menu"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
    >
      <button
        type="button"
        className={primary ? 'btn btn-primary' : undefined}
        tabIndex={buttonTabIndex}
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={hold}
        onClick={(e) => {
          e.currentTarget.focus(); // leaving a box saves it before the menu is used
          setOpen(!open);
        }}
      >
        {label}
        {caret && ' ▾'}
      </button>
      {open && <List items={items} onDone={() => setOpen(false)} />}
    </div>
  );
}
