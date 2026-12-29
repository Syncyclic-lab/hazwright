import { expect, test } from 'vitest';
import { HAZOP_METHODS, LOPA_METHODS, startFrom } from './standard';

test('a study cannot start until something is chosen for both methods', () => {
  expect(startFrom('', '', '')).toBeNull();
  expect(startFrom('', 'equipment', '')).toBeNull();
  expect(startFrom('', '', 'harm')).toBeNull();
  expect(startFrom('', 'blank', 'blank')).toEqual({ hazop: 'blank', lopa: 'blank' });
  expect(startFrom('C:\\site.hazsetup', '', '')).toEqual({ file: 'C:\\site.hazsetup' });
});

test('each method offers a blank template, last', () => {
  expect(HAZOP_METHODS.at(-1)?.id).toBe('blank');
  expect(LOPA_METHODS.at(-1)?.id).toBe('blank');
});
