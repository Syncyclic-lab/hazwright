import { describe, expect, it } from 'vitest';
import { newColumn, type Column } from '../study/columns';
import { columnsSummary, count } from './setup-summary';

const builtin = (name: string, more: Partial<Column> = {}): Column => ({
  ...newColumn(name, 'text'),
  builtin: true,
  ...more,
});

describe('what a closed settings card says', () => {
  it('counts one thing and several', () => {
    expect(count(1, 'node type')).toBe('1 node type');
    expect(count(0, 'box', 'boxes')).toBe('0 boxes');
  });

  it('says how many columns show, are hidden and are the team’s own', () => {
    expect(columnsSummary([builtin('Cause')])).toBe('1 shown');
    expect(
      columnsSummary([builtin('Cause'), builtin('Consequence', { hidden: true }), newColumn('Owner', 'text')]),
    ).toBe('2 shown, 1 hidden, 1 of your own');
  });

  it('does not count a rating column as the team’s own', () => {
    expect(columnsSummary([{ ...newColumn('Before', 'risk') }])).toBe('1 shown');
  });

  it('says when there is nothing yet', () => {
    expect(columnsSummary([])).toBe('None yet');
  });
});
