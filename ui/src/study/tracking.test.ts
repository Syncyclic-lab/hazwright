import { expect, it } from 'vitest';
import { trackingSummary } from './tracking';

it('says in one line who has a recommendation, until when, and how it stands', () => {
  expect(trackingSummary({})).toBe('No owner · No due date');
  expect(trackingSummary({ status: 'Open' })).toBe('No owner · No due date');
  expect(trackingSummary({ owner: 'Operations' })).toBe('Operations · No due date · Open');
  expect(trackingSummary({ responsible: 'Operations', due: '2030-01-31', status: 'In Progress' })).toBe('Operations · Due 2030-01-31 · In Progress');
  expect(trackingSummary({ status: 'Closed' })).toBe('No owner · No due date · Closed');
});
