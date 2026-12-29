import { describe, expect, it } from 'vitest';
import { chipText, rankAt, ratingOf, ratingText, textOn, type Level, type Matrix } from './risk';

const level = (id: string, code: string): Level => ({
  id,
  code,
  name: id,
  description: '',
  byCategory: {},
  perYear: null,
});
const matrix: Matrix = {
  severities: [level('s1', '1'), level('s2', '2')],
  likelihoods: [level('l1', 'A'), level('l2', 'B')],
  risks: [
    { id: 'low', name: 'Low', color: '#24a148', action: '' },
    { id: 'high', name: 'High', color: '#da1e28', action: '' },
  ],
  categories: [
    { id: 'people', name: 'People' },
    { id: 'assets', name: 'Assets' },
  ],
  stages: [{ id: 'before', name: 'Before' }],
  cells: [
    ['low', 'low'],
    ['low', 'high'],
  ],
  severityOnRows: false,
  locked: false,
};
const rated = (values: Record<string, string>) => ratingOf(matrix, { values }, 'before');

describe('rating a cause', () => {
  it('takes the highest rank of any category', () => {
    const rating = rated({ 'risk.before.l': 'l2', 'risk.before.s.people': 's1', 'risk.before.s.assets': 's2' });
    expect(rating.worst?.category.name).toBe('Assets');
    expect(ratingText(rating)).toBe('2B High');
  });
  it('shows what is there when only half is chosen', () => {
    expect(ratingText(rated({ 'risk.before.l': 'l1' }))).toBe('?A');
    expect(ratingText(rated({ 'risk.before.s.people': 's2' }))).toBe('2?');
    expect(ratingText(rated({}))).toBe('');
  });
  it('says on the button what is still missing', () => {
    expect(chipText(rated({ 'risk.before.l': 'l2', 'risk.before.s.people': 's2' }))).toBe('2B High');
    expect(chipText(rated({ 'risk.before.l': 'l1' }))).toBe('Needs severity');
    expect(chipText(rated({ 'risk.before.s.people': 's2' }))).toBe('Needs frequency');
    expect(chipText(rated({}))).toBe('Matrix');
  });
  it('ignores a level that was removed from the matrix', () => {
    expect(ratingText(rated({ 'risk.before.l': 'gone', 'risk.before.s.people': 'gone' }))).toBe('');
  });
  it('reads a cell of the grid', () => {
    expect(rankAt(matrix, 'l2', 's2')?.id).toBe('high');
    expect(rankAt(matrix, 'l9', 's2')).toBeUndefined();
  });
  it('picks readable text for a colour', () => {
    expect(textOn('#f1c21b')).toBe('#000000');
    expect(textOn('#000000')).toBe('#ffffff');
  });
});
