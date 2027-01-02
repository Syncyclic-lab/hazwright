// A short note on what was just done, such as "Undid: edit text". It floats over the page, so that
// nothing moves when it comes, and goes by itself. Errors do not use it: they stay until closed.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../shared/ui';
import { noteBottom } from './note-place';

/** Time to read it, and longer when there is an Undo button to press. */
const SHOWN = 6_000;
const SHOWN_WITH_UNDO = 10_000;
const FADE = 300;

type Props = {
  text: string;
  /** How far above the bottom of the window it sits when nothing is in its way. */
  rest: number;
  onUndo?: () => void;
  onClose: () => void;
};

/** The box with the cursor, and the list of suggestions open under it. */
function inUse(): DOMRect[] {
  const box = document.activeElement;
  if (!box?.matches('input, textarea, select, [data-cell-box]') || box.closest('.floating-note')) return [];
  const list = box.closest('.cell, .combo')?.querySelector('[role="listbox"]');
  return [box, list].flatMap((el) => (el ? [el.getBoundingClientRect()] : []));
}

export function FloatingNote({ text, rest, onUndo, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [bottom, setBottom] = useState(rest);
  const held = hovered || focused;
  const shown = onUndo ? SHOWN_WITH_UNDO : SHOWN;

  useEffect(() => {
    setLeaving(false);
    if (held) return;
    const fade = setTimeout(() => setLeaving(true), shown);
    const gone = setTimeout(() => close.current(), shown + FADE);
    return () => {
      clearTimeout(fade);
      clearTimeout(gone);
    };
  }, [held, shown]);

  useLayoutEffect(() => {
    let frame = 0;
    const place = () => {
      const { left, right, height } = box.current!.getBoundingClientRect();
      setBottom(noteBottom({ left, right, height }, inUse(), window.innerHeight, rest));
    };
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place); // after the page has drawn what was typed
    };
    place();
    const events = ['focusin', 'focusout', 'input', 'keyup', 'scroll', 'resize'];
    events.forEach((name) => window.addEventListener(name, soon, true));
    return () => {
      cancelAnimationFrame(frame);
      events.forEach((name) => window.removeEventListener(name, soon, true));
    };
  }, [rest]);

  return (
    <div
      ref={box}
      className={leaving ? 'message info floating-note is-leaving' : 'message info floating-note'}
      role="status"
      style={{ bottom }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <p>{text}</p>
      {onUndo && <Button onClick={onUndo}>Undo</Button>}
      <Button kind="subtle" aria-label="Close message" onClick={onClose}>✕</Button>
    </div>
  );
}
