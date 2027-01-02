import { expect, test } from 'vitest';
import { tidyText } from './Cell';

test('a HAZOP cell is one run of words; a list cell keeps its lines', () => {
  expect(tidyText('  High   level\nalarm ')).toBe('High level alarm');
  expect(tidyText(' High  level alarm \nRelief valve\n\n', true)).toBe('High level alarm\nRelief valve');
});
