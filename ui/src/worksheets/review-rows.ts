// Which rows the "Not yet reviewed" filter leaves on the sheet, and which rows "Set Review to"
// changes. "Reviewed" is whatever the study's progress counts (study/progress.ts). Pure logic.
import type { Column } from '../study/columns';
import type { Entry } from '../study/model';
import { answerRows, isAnswered, type ColumnMeasure } from '../study/progress';
import type { SheetCauseGroup } from './sheet-model';

/** A cause on the sheet, with its place among all the causes of its deviation. */
export type ShownCause = { group: SheetCauseGroup; causeIndex: number };
export type Shown<S> = S & { shown: ShownCause[]; isFirstOfNode: boolean };

const answers = (measure: ColumnMeasure, group: SheetCauseGroup): Entry[] =>
  answerRows(measure, { cause: group.cause, scenarios: group.rows.map((r) => r.scenario) });

/** The rows of a cause with no answer yet. A blank cause is not a row to review. */
export const waitingRows = (measure: ColumnMeasure, group: SheetCauseGroup): Entry[] =>
  group.isBlank ? [] : answers(measure, group).filter((row) => !isAnswered(measure, row));

/**
 * The sheet with only the causes that still wait for an answer, or all of it when `measure`
 * is null. A cause is kept whole, so that its consequences are read together. Causes in `held`
 * and blank ones stay too, so that a row never goes while someone is working in it.
 */
export function showRows<S extends { node: Entry; groups: SheetCauseGroup[] }>(
  sections: readonly S[],
  measure: ColumnMeasure | null,
  held: string | null,
  keepEmpty: boolean,
): Shown<S>[] {
  let lastNode = '';
  return sections.flatMap((section) => {
    const all = section.groups.map((group, causeIndex) => ({ group, causeIndex }));
    const shown = measure
      ? all.filter(({ group }) => group.isBlank || group.cause.id === held || waitingRows(measure, group).length > 0)
      : all;
    if (measure && !shown.length && !keepEmpty) return [];
    const isFirstOfNode = section.node.id !== lastNode;
    lastNode = section.node.id;
    return [{ ...section, shown, isFirstOfNode }];
  });
}

/**
 * The rows that setting a pick list on the ticked causes changes; `planBulkReview` makes them one
 * step. With `waiting` only the rows with no answer yet are set, so that an answer the filter
 * keeps on the sheet beside them is never written over.
 */
export function rowsToSet(groups: readonly SheetCauseGroup[], column: Column, causeSide: boolean, waiting: ColumnMeasure | null = null): Entry[] {
  const target: ColumnMeasure = { by: 'column', column, causeSide, done: null };
  return groups.flatMap((group) =>
    group.isBlank ? [] : waiting?.column.id === column.id ? waitingRows(waiting, group) : answers(target, group),
  );
}
