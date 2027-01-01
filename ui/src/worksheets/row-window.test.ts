import { describe, expect, it } from 'vitest';
import { toEntries, type Entry, type Kind } from '../study/model';
import { blockOfCell, nextRange, piecesOf, rangeOnScreen } from './row-window';

const heights = Array.from({ length: 100 }, () => 50); // 5000 px
const drawn = (pieces: ReturnType<typeof piecesOf>) => pieces.flatMap((p) => ('at' in p ? [p.at] : []));
const total = (pieces: ReturnType<typeof piecesOf>) =>
  pieces.reduce((sum, p) => sum + ('at' in p ? heights[p.at]! : p.gap), 0);

describe('which rows are drawn', () => {
  it('draws the rows on the screen and a little more', () => {
    expect(rangeOnScreen(heights, 0, 500, 100)).toEqual({ from: 0, to: 13 });
    expect(rangeOnScreen(heights, 2000, 500, 100)).toEqual({ from: 37, to: 53 });
    expect(rangeOnScreen(heights, 4500, 500, 100)).toEqual({ from: 87, to: 100 });
  });

  it('draws the end when the sheet has become shorter than the scroll position', () => {
    const range = rangeOnScreen(heights, 9000, 500, 100);
    expect(range.from).toBe(100);
    expect(total(piecesOf(heights, range, []))).toBe(5000);
  });

  it('does not change for a small scroll or a row that grows a little', () => {
    const range = rangeOnScreen(heights, 2000, 500, 400);
    expect(nextRange(range, heights, 2100, 500, 400)).toBe(range);
    expect(nextRange(range, heights.map((h) => h + 1), 2000, 500, 400)).toBe(range);
    const moved = nextRange(range, heights, 2400, 500, 400);
    expect(moved).toEqual(rangeOnScreen(heights, 2400, 500, 400));
    expect(nextRange({ from: 0, to: 100 }, heights, 2000, 500, 400)).toEqual(range);
  });

  it('keeps the sheet as tall as if every row were drawn', () => {
    const pieces = piecesOf(heights, { from: 40, to: 50 }, []);
    expect(drawn(pieces)).toEqual([40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
    expect(pieces[0]).toEqual({ gap: 2000, skipped: 40, after: 40 });
    expect(total(pieces)).toBe(5000);
  });

  it('keeps the row with the cursor, and the rows beside it, when they are off the screen', () => {
    const pieces = piecesOf(heights, { from: 40, to: 42 }, [90]);
    expect(drawn(pieces)).toEqual([40, 41, 86, 87, 88, 89, 90, 91, 92, 93, 94]);
    expect(total(pieces)).toBe(5000);
  });
});

describe('the row a box is in', () => {
  const entry = (id: string, kind: Kind, parent: string | null): Entry => ({
    id, kind, parent, item: null, position: 0, text: '', detail: '', values: {},
  });
  const entries = toEntries([
    entry('n', 'node', null),
    entry('d', 'deviation', 'n'),
    entry('c', 'cause', 'd'),
    entry('s', 'scenario', 'c'),
    entry('l', 'link', 's'),
    entry('old', 'scenario', 'd'),
  ]);

  it('is found for every kind of box', () => {
    expect(blockOfCell('c:text', entries)).toBe('c');
    expect(blockOfCell('s:detail', entries)).toBe('c');
    expect(blockOfCell('s:risk:before:l', entries)).toBe('c');
    expect(blockOfCell('l:item', entries)).toBe('c');
    expect(blockOfCell('add:safeguard:s', entries)).toBe('c');
    expect(blockOfCell('add:cause:d', entries)).toBe('add:d');
    expect(blockOfCell('old:text', entries)).toBe('old');
  });

  it('is nothing for the boxes of the node header', () => {
    expect(blockOfCell('n:detail', entries)).toBeNull();
    expect(blockOfCell('d:text', entries)).toBeNull();
    expect(blockOfCell('gone:text', entries)).toBeNull();
  });
});
