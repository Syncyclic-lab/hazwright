// The few words a closed settings card shows, so nobody has to open it to know what is inside.
import type { Column } from '../study/columns';

/** "1 node type", "3 node types". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function columnsSummary(columns: Column[]): string {
  if (!columns.length) return 'None yet';
  const hidden = columns.filter((c) => c.hidden).length;
  const own = columns.filter((c) => !c.builtin && c.type !== 'risk').length;
  return [`${columns.length - hidden} shown`, hidden && `${hidden} hidden`, own && `${own} of your own`]
    .filter(Boolean)
    .join(', ');
}
