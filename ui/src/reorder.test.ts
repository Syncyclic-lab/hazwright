import { describe, expect, it } from 'vitest';
import { dropIndex } from './reorder';

describe('dragging a row to a new place', () => {
  const middles = [10, 30, 50]; // the middle of each row, down the screen

  it('lands after every other row whose middle it has passed', () => {
    expect(dropIndex(middles, 5, 0)).toBe(0);
    expect(dropIndex(middles, 35, 0)).toBe(1);
    expect(dropIndex(middles, 60, 0)).toBe(2);
  });

  it('works upwards too', () => {
    expect(dropIndex(middles, 5, 2)).toBe(0);
    expect(dropIndex(middles, 20, 2)).toBe(1);
    expect(dropIndex(middles, 45, 2)).toBe(2);
  });

  it('stays put until another row is passed', () => {
    expect(dropIndex(middles, 45, 1)).toBe(1);
    expect(dropIndex(middles, 15, 1)).toBe(1);
  });
});
