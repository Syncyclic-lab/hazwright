import { describe, expect, it } from 'vitest';
import { choicesFromLines, moved, newColumn, shares } from './columns';

const choices = [
  { id: '1', name: 'Open' },
  { id: '2', name: 'Done' },
];

describe('choices typed as lines', () => {
  it('keeps the id of a line that is only moved', () => {
    expect(choicesFromLines(choices, 'Done\nOpen').map((c) => c.id)).toEqual(['2', '1']);
  });
  it('keeps the id of a reworded line, so rows follow it', () => {
    expect(choicesFromLines(choices, 'Still open\nDone')[0]).toEqual({ id: '1', name: 'Still open' });
  });
  it('gives a new line a new id and forgets a removed one', () => {
    const next = choicesFromLines(choices, 'Open\nLate\n\nDone');
    expect(next.map((c) => c.name)).toEqual(['Open', 'Late', 'Done']);
    expect(next[1].id).not.toBe('2');
    expect(choicesFromLines(choices, 'Open').map((c) => c.id)).toEqual(['1']);
  });
});

describe('columns', () => {
  it('share the sheet by width', () => {
    const wide = { ...newColumn('a', 'text'), width: 'wide' as const };
    expect(shares([wide, { ...newColumn('b', 'text'), width: 'narrow' as const }])).toEqual([75, 25]);
  });
  it('move without falling off either end', () => {
    expect(moved([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moved([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
  });
});
