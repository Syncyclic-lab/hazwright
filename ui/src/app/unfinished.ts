// What is still unfinished in a study, for the line above the sign-off list.
import { setupOf } from '../study/hazop';
import type { Entries, Index } from '../study/model';
import { measureOf, notDoneLabel, progressOf } from '../study/progress';
import { isPlaced } from '../study/recommendations';
import { isOpenAction, readTrackingField } from '../study/tracking';
import { methodActionsOf } from '../worksheets/method-actions';

export type Unfinished = { text: string; open: 'hazop' | 'quality' | 'registers' };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `quality` is the number of errors and warnings. `hasHazop` is off in a study without HAZOP worksheets. */
export function unfinishedIn(entries: Entries, index: Index, quality: number, hasHazop: boolean): Unfinished[] {
  const out: Unfinished[] = [];
  const deviations = index.nodes.flatMap((n) => index.childrenOf(n.id)).filter((d) => d.kind === 'deviation');
  if (hasHazop || deviations.length) {
    const measure = measureOf(setupOf(entries)), { done, total } = progressOf(index, deviations, measure), left = total - done;
    if (!total) out.push({ text: 'nothing recorded in the HAZOP', open: 'hazop' });
    else if (left && measure.by === 'column') {
      const label = notDoneLabel(measure);
      out.push({ text: `${count(left, 'row')} ${label.startsWith('No ') ? `with no ${label.slice(3)}` : label.toLowerCase()}`, open: 'hazop' });
    } else if (left) out.push({ text: `${count(left, 'deviation')} not done`, open: 'hazop' });
  }
  if (quality) out.push({ text: count(quality, 'open quality finding'), open: 'quality' });
  const recommendations = [...index.items.recommendation.filter((r) => isPlaced(r) || index.usage.get(r.id)), ...methodActionsOf(entries).map((m) => m.item)];
  const noOwner = recommendations.filter((r) => r.text.trim() && isOpenAction(r.values) && !readTrackingField(r.values, 'owner').trim()).length;
  if (noOwner) out.push({ text: `${count(noOwner, 'recommendation')} with no owner`, open: 'registers' });
  return out;
}
