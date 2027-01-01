// Draws only the rows near the screen on a long sheet. The sums are in row-window.ts; this
// reads the scroll position and the real height of each row, and keeps what the user is
// looking at still while rows above it come and go.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type MutableRefObject } from 'react';
import { DRAW_ALL_UP_TO, nextRange, piecesOf, type Piece, type Range } from '../row-window';

/** One `<tbody data-block={key}>`. `rows` is how many consequences it holds; a band has none. */
export type Block = { key: string; rows: number };

/** Heights before a block has been drawn once. They only affect the scroll bar. */
const ROW_GUESS = 120;
const BAND_GUESS = 36;

export function useRowWindow(hostRef: MutableRefObject<HTMLDivElement | null>, blocks: readonly Block[], held: readonly (string | null)[]) {
  const rows = useMemo(() => blocks.reduce((sum, b) => sum + b.rows, 0), [blocks]);
  const on = rows > DRAW_ALL_UP_TO;
  const at = useMemo(() => new Map(blocks.map((b, i) => [b.key, i])), [blocks]);
  const measured = useRef(new Map<string, number>());
  const width = useRef(0);
  const [range, setRange] = useState<Range>({ from: 0, to: 30 });
  const [focused, setFocused] = useState<string | null>(null);
  /** The first block on the screen, and how far down the sheet it was. */
  const anchor = useRef<{ key: string; y: number } | null>(null);

  const heightsNow = () => blocks.map((b) => measured.current.get(b.key) ?? (b.rows ? b.rows * ROW_GUESS : BAND_GUESS));

  const look = () => {
    const host = hostRef.current;
    if (!host || !on) return;
    if (width.current !== host.clientWidth) {
      width.current = host.clientWidth;
      measured.current.clear();
    }
    const top = host.getBoundingClientRect().top - host.scrollTop;
    anchor.current = null;
    for (const el of host.querySelectorAll<HTMLElement>('tbody[data-block]')) {
      const box = el.getBoundingClientRect();
      measured.current.set(el.dataset.block!, box.height);
      if (!anchor.current && box.bottom - top > host.scrollTop) anchor.current = { key: el.dataset.block!, y: box.top - top };
    }
    const heights = heightsNow();
    setRange((last) => nextRange(last, heights, host.scrollTop, host.clientHeight));
  };
  const lookRef = useRef(look);
  lookRef.current = look;

  // After the drawn rows change, and before they are painted. The wait lets every new box fit
  // itself to its words first (shared/fit.ts).
  useLayoutEffect(() => {
    if (!on) return;
    let stale = false;
    queueMicrotask(() => {
      const host = hostRef.current;
      if (stale || !host) return;
      const was = anchor.current;
      const el = was && host.querySelector<HTMLElement>(`tbody[data-block="${CSS.escape(was.key)}"]`);
      if (was && el) {
        const moved = el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop - was.y;
        if (Math.abs(moved) > 0.5) host.scrollTop += moved;
      }
      lookRef.current();
    });
    return () => {
      stale = true;
    };
  }, [on, blocks, range, hostRef]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !on) return;
    const again = () => lookRef.current();
    const watch = new ResizeObserver(again);
    watch.observe(host);
    host.addEventListener('scroll', again, { passive: true });
    return () => {
      watch.disconnect();
      host.removeEventListener('scroll', again);
    };
  }, [on, hostRef]);

  const pieces: Piece[] = on
    ? piecesOf(
        heightsNow(),
        range,
        // The first block too, so that Tab out of the node header has somewhere to go.
        [0, ...[focused, ...held].flatMap((key) => (key !== null && at.has(key) ? [at.get(key)!] : []))],
      )
    : blocks.map((_, i) => ({ at: i }));
  const drawn = useRef(new Set<string>());
  drawn.current = new Set(pieces.flatMap((p) => ('at' in p ? [blocks[p.at]!.key] : [])));

  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    const key = event.target.closest<HTMLElement>('tbody[data-block]')?.dataset.block;
    if (key) setFocused(key);
  }, []);

  /** Draws a block that is off the screen, so that the cursor can go there. False when there is nothing to draw. */
  const reveal = (key: string | null): boolean => {
    if (key === null || !at.has(key) || drawn.current.has(key)) return false;
    setFocused(key);
    return true;
  };

  return { windowed: on, pieces, onFocus, reveal };
}
