// A button that opens a short list of actions. Every action on the sheet is behind
// a button with words on it, so nobody has to know a key to do anything.
import { useState, type MouseEvent } from 'react';

export type MenuItem = { name: string; run: () => void; disabled?: boolean };

/** Keeps the cursor where it is until we move it. Some browsers do not focus a clicked button. */
const hold = (event: MouseEvent) => event.preventDefault();

export function Menu({ label, name, items }: { label: string; name?: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="menu"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
    >
      <button
        type="button"
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={hold}
        onClick={(e) => {
          e.currentTarget.focus(); // leaving a box saves it before the menu is used
          setOpen(!open);
        }}
      >
        {label} ▾
      </button>
      {open && (
        <ul role="menu">
          {items.map((item) => (
            <li key={item.name} role="none">
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onMouseDown={hold}
                onClick={() => {
                  setOpen(false);
                  item.run();
                }}
              >
                {item.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
