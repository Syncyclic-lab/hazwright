// Which parts of a long sheet are drawn. A sheet is a list of blocks: a heading band, a cause
// with its consequences, or an "add cause" row. Laying out 800 rows on every key is what made
// typing slow, so only the blocks near the screen are drawn and a gap stands in for the rest.
import type { Entries } from '../study/model';

/** A sheet with fewer consequence rows than this is drawn whole. */
export const DRAW_ALL_UP_TO = 80;
/** How far above and below the screen blocks are drawn, in pixels. */
export const SPARE = 900;
/**
 * Blocks drawn on each side of one that holds the cursor, so that Tab and the arrow keys always
 * find the next box. Between two causes there can be an add row and two bands.
 */
const NEIGHBOURS = 4;

export type Range = { from: number; to: number };
export type Piece = { at: number } | { gap: number; skipped: number; after: number };

/** The blocks that touch the screen or the spare room around it, as `from` up to (not including) `to`. */
export function rangeOnScreen(heights: readonly number[], top: number, view: number, spare = SPARE): Range {
  let y = 0;
  let from = -1;
  let to = heights.length;
  for (let i = 0; i < heights.length; i++) {
    const end = y + heights[i]!;
    if (from < 0 && end >= top - spare) from = i;
    if (y > top + view + spare) {
      to = i;
      break;
    }
    y = end;
  }
  return { from: from < 0 ? heights.length : from, to };
}

/**
 * The range to draw now. The last one is kept until the spare room is half used up or is twice
 * what it should be: a row's height depends a little on the row beside it, so a range that
 * followed every pixel could draw and drop the same row for ever.
 */
export function nextRange(last: Range, heights: readonly number[], top: number, view: number, spare = SPARE): Range {
  const least = rangeOnScreen(heights, top, view, spare / 2);
  const most = rangeOnScreen(heights, top, view, spare * 2);
  const enough = last.from <= least.from && last.to >= least.to;
  const tooMuch = last.from < most.from || last.to > most.to;
  return enough && !tooMuch ? last : rangeOnScreen(heights, top, view, spare);
}

/** The blocks to draw, in order, with a gap in place of each run that is left out. */
export function piecesOf(heights: readonly number[], range: Range, pinned: readonly number[]): Piece[] {
  const draw = (i: number) => (i >= range.from && i < range.to) || pinned.some((p) => Math.abs(p - i) <= NEIGHBOURS);
  const out: Piece[] = [];
  let gap = 0;
  let skipped = 0;
  const close = (after: number) => {
    if (skipped) out.push({ gap, skipped, after });
    gap = 0;
    skipped = 0;
  };
  for (let i = 0; i < heights.length; i++) {
    if (draw(i)) {
      close(i);
      out.push({ at: i });
    } else {
      gap += heights[i]!;
      skipped++;
    }
  }
  close(heights.length);
  return out;
}

/** The block a box belongs to: a cause's id, or `add:` and a deviation's id. Null when it is not on a sheet. */
export function blockOfCell(cell: string, entries: Entries): string | null {
  if (cell.startsWith('add:cause:')) return `add:${cell.slice('add:cause:'.length)}`;
  const id = cell.startsWith('add:') ? cell.split(':')[2] : cell.split(':')[0];
  let entry = id ? entries.get(id) : undefined;
  while (entry) {
    const parent = entry.parent ? entries.get(entry.parent) : undefined;
    if (entry.kind === 'cause' || (entry.kind === 'scenario' && parent?.kind === 'deviation')) return entry.id;
    if (entry.kind !== 'scenario' && entry.kind !== 'link') return null;
    entry = parent;
  }
  return null;
}
