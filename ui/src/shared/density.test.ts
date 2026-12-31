import { expect, test } from 'vitest';
import { otherDensity, readDensity } from './density';

test('rows are compact unless this computer was set to comfortable', () => {
  expect(readDensity(null)).toBe('compact');
  expect(readDensity('something else')).toBe('compact');
  expect(readDensity('comfortable')).toBe('comfortable');
});

test('switching goes back and forth', () => {
  expect(otherDensity('compact')).toBe('comfortable');
  expect(otherDensity('comfortable')).toBe('compact');
});
