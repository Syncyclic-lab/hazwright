// The standard Cause Category column. Its choices link one to one to the LOPA initiating events.
import type { Choice, Column } from './columns';
import type { LibraryRow } from './lopa';

export const CAUSE_CATEGORY_COLUMN_ID = 'cause-category';

/** Builds a standard Cause Category pick list column whose choices link 1-to-1 to LOPA Initiating Events. */
export function buildCauseCategoryColumn(events: LibraryRow[]): Column {
  const choices: Choice[] = events.map((ev, i) => ({
    id: `cc-${ev.id || i + 1}`,
    name: ev.name,
    lopaIeId: ev.id,
  }));
  return {
    id: CAUSE_CATEGORY_COLUMN_ID,
    name: 'Cause Category',
    type: 'list',
    choices,
    width: 'normal',
    hidden: false,
    builtin: false,
  };
}
