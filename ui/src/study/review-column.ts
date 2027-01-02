// The Review column: what the team says about each row of an old study. It belongs beside the
// row number, where the sheet keeps it in view.
import type { Action } from './api';
import type { Column } from './columns';
import { layout, setupOf, type HazopSetup } from './hazop';
import type { Entries } from './model';
import { matrixOf } from './risk';

/** The Review column an import adds, or a pick list of that name the team made itself. */
export const reviewColumnOf = (setup: HazopSetup): Column | undefined =>
  setup.columns.find((c) => c.id === 'review' && c.type === 'list') ??
  setup.columns.find((c) => c.type === 'list' && /^(update |revalidation )?review( status)?$/i.test(c.name.trim()));

/** Whether Review is the first column on the sheet. `shown` are its columns in order, without hidden ones. */
export const isReviewFirst = (setup: HazopSetup, shown: readonly Column[]): boolean =>
  shown.length > 0 && shown[0]!.id === reviewColumnOf(setup)?.id;

/**
 * Puts Review first. Each consequence keeps its own answer. Nothing when the study has no
 * Review column, hides it, or has it first already.
 */
export function moveReviewFirst(entries: Entries): Action | null {
  const setup = setupOf(entries), review = reviewColumnOf(setup), columns = layout(setup, matrixOf(entries).stages);
  if (!review || review.hidden || isReviewFirst(setup, columns.filter((c) => !c.hidden))) return null;
  return { do: 'hazop', edit: { change: 'columns', columns: [{ ...review, perRow: true }, ...columns.filter((c) => c.id !== review.id)] } };
}
