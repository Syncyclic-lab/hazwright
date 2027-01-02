import { describe, expect, it } from 'vitest';
import type { Verdict } from '../study/lopa';
import type { Entry } from '../study/model';
import { lopaPills } from './row';

const sheet = (id: string, from: string | undefined, verdict: Verdict) => ({
  sheet: { id, values: from ? { 'lopa.from': from } : {} } as unknown as Entry,
  verdict,
});
const met: Verdict = { state: 'met', mitigated: 1e-6, warnings: [] };
const short = (factor: number): Verdict => ({ state: 'short', mitigated: 1e-4, factor, needs: '', warnings: [] });
const unfinished: Verdict = { state: 'incomplete', reason: '' };

describe('the LOPA pill on a cause', () => {
  it('is missing for a cause with no sheet, and for a sheet with no cause', () => {
    expect(lopaPills([sheet('a', undefined, met)]).size).toBe(0);
  });
  it('says the answer in a few words and knows which sheet to open', () => {
    const pills = lopaPills([sheet('a', 'c1', met), sheet('b', 'c2', short(10)), sheet('d', 'c3', unfinished)]);
    expect(pills.get('c1')).toEqual({ text: 'LOPA: Target met', state: 'met', sheet: 'a' });
    expect(pills.get('c2')).toEqual({ text: 'LOPA: Gap 10×', state: 'short', sheet: 'b' });
    expect(pills.get('c3')?.text).toBe('LOPA: Not finished');
  });
  it('shows the worst of several sheets', () => {
    const list = [sheet('a', 'c', met), sheet('b', 'c', short(10)), sheet('d', 'c', short(1000))];
    expect(lopaPills([...list, sheet('e', 'c', unfinished)]).get('c')).toEqual({
      text: 'LOPA: Gap 1,000× (4)',
      state: 'short',
      sheet: 'd',
    });
    expect(lopaPills([sheet('a', 'c', met), sheet('b', 'c', unfinished)]).get('c')?.sheet).toBe('b');
    const check: Verdict = {
      state: 'check',
      mitigated: 1e-6,
      warnings: [],
      reason: 'Open independence warning',
      openIndependenceWarnings: 1,
    };
    expect(lopaPills([sheet('a', 'c', met), sheet('b', 'c', check)]).get('c')).toEqual({
      text: 'LOPA: Check independence (2)',
      state: 'check',
      sheet: 'b',
    });
  });
});
