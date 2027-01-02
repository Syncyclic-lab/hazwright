// What the start of each worksheet row says about LOPA. Pure logic, so it is easy to test.
import { KEY, type Verdict } from '../study/lopa';
import type { Entry } from '../study/model';

export type Pill = {
  text: string;
  state: 'none' | Verdict['state'];
  /** The sheet the pill opens. Empty when the cause has none yet. */
  sheet: string | null;
};

export const NO_LOPA: Pill = { text: '+ LOPA', state: 'none', sheet: null };

/** Higher is worse. A gap beats an open independence check, which beats an unfinished sheet and a met target. */
const badness = (verdict: Verdict) =>
  verdict.state === 'short' ? 2 + verdict.factor : verdict.state === 'check' ? 1.5 : verdict.state === 'incomplete' ? 1 : 0;

function words(verdict: Verdict) {
  if (verdict.state === 'met') return 'LOPA: Target met';
  if (verdict.state === 'check') return 'LOPA: Check independence';
  if (verdict.state === 'incomplete') return 'LOPA: Not finished';
  return `LOPA: Gap ${Number(verdict.factor.toPrecision(3)).toLocaleString('en-US')}×`;
}

/**
 * One pill for every cause that has a LOPA sheet. A cause with several sheets shows
 * the worst of them, and how many there are.
 */
export function lopaPills(sheets: { sheet: Entry; verdict: Verdict }[]): Map<string, Pill> {
  const byCause = new Map<string, { sheet: Entry; verdict: Verdict }[]>();
  for (const one of sheets) {
    const cause = one.sheet.values[KEY.from];
    if (!cause) continue;
    const list = byCause.get(cause);
    if (list) list.push(one);
    else byCause.set(cause, [one]);
  }
  return new Map(
    [...byCause].map(([cause, list]) => {
      const worst = list.reduce((a, b) => (badness(b.verdict) > badness(a.verdict) ? b : a));
      const count = list.length > 1 ? ` (${list.length})` : '';
      return [cause, { text: words(worst.verdict) + count, state: worst.verdict.state, sheet: worst.sheet.id }];
    }),
  );
}
