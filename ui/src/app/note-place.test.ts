import { expect, it } from 'vitest';
import { noteBottom } from './note-place';

const note = { left: 400, right: 900, height: 40 };
const at = (top: number, bottom: number, left = 500, right = 700) => ({ left, right, top, bottom });

it('stays near the bottom while nothing is in its way', () => {
  expect(noteBottom(note, [], 768, 38)).toBe(38);
  expect(noteBottom(note, [at(100, 130)], 768, 38)).toBe(38);
  expect(noteBottom(note, [at(700, 730, 0, 390)], 768, 38)).toBe(38); // beside it
});

it('goes above the box being typed in, and above its list of suggestions', () => {
  expect(noteBottom(note, [at(690, 725)], 768, 38)).toBe(768 - 690 + 8);
  expect(noteBottom(note, [at(600, 630), at(630, 740)], 768, 38)).toBe(768 - 600 + 8);
});

it('never leaves the window', () => {
  expect(noteBottom(note, [at(5, 740)], 768, 38)).toBe(768 - 40 - 8);
});
