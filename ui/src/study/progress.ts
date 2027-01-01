// How far a study has got, by the measure its team chose: deviations that have a cause, or
// rows with an answer in one pick-list column. The tree, the status bar, the sheet's filter
// and the Room view all count here, so they always agree.
import { isCauseSide, ownText, valueKey, AUTO_PROGRESS, type HazopSetup, type ProgressRule } from './hazop';
import type { Column } from './columns';
import { isDeviationResolved } from './deviation-status';
import type { Entry, Index } from './model';
import { filledCauseGroups, type CauseGroup } from './study-walk';

export type ColumnMeasure = {
  by: 'column';
  column: Column;
  /** The answer sits on the cause, so causes are counted instead of consequences. */
  causeSide: boolean;
  /** The choices that count as done, or null for any answer. */
  done: ReadonlySet<string> | null;
};
export type Measure = { by: 'causes' } | { by: 'hidden' } | ColumnMeasure;
export type Count = { done: number; total: number };

export const BY_CAUSES: Measure = { by: 'causes' };

/** The pick lists that progress can be counted by. */
export const progressColumns = (setup: HazopSetup): Column[] => setup.columns.filter((c) => c.type === 'list');

/**
 * The measure in use. Until the team chooses, and whenever the column they chose has been
 * deleted, it is the Review column an import adds, or causes in a study without one.
 */
export function measureOf(setup: HazopSetup): Measure {
  const rule = setup.progress ?? AUTO_PROGRESS;
  if (rule.by === 'hidden' || rule.by === 'causes') return { by: rule.by };
  const columns = progressColumns(setup);
  const chosen = rule.by === 'column' ? columns.find((c) => c.id === rule.column) : undefined;
  const column = chosen ?? columns.find((c) => c.id === 'review');
  if (!column) return BY_CAUSES;
  const done = chosen ? rule.done.filter((id) => column.choices.some((c) => c.id === id)) : [];
  return { by: 'column', column, causeSide: isCauseSide(setup.columns, column.id), done: done.length ? new Set(done) : null };
}

/** The same measure as a rule to save, for a screen that changes one part of it. */
export const ruleOf = (measure: Measure): ProgressRule =>
  measure.by === 'column'
    ? { by: 'column', column: measure.column.id, done: [...(measure.done ?? [])] }
    : { ...AUTO_PROGRESS, by: measure.by };

/** Whether this record, a cause or a consequence, has an answer that counts as done. */
export const isAnswered = (measure: ColumnMeasure, entry: Pick<Entry, 'values'>): boolean =>
  measure.done
    ? measure.done.has(entry.values[valueKey(measure.column.id)] ?? '')
    : ownText(measure.column, entry) !== '';

/** The records of one cause that carry the answer: the cause itself, or its consequences. */
export const answerRows = (measure: ColumnMeasure, group: Pick<CauseGroup, 'cause' | 'scenarios'>): Entry[] =>
  measure.causeSide ? [group.cause] : group.scenarios;

/** The count over some deviations. Blank rows, which no report shows, are left out. */
export function progressOf(index: Index, deviations: Entry[], measure: Measure): Count {
  if (measure.by !== 'column') {
    const done = deviations.filter((d) => isDeviationResolved(d) || filledCauseGroups(index, d.id).length > 0).length;
    return { done, total: deviations.length };
  }
  const rows = deviations.flatMap((d) => filledCauseGroups(index, d.id).flatMap((g) => answerRows(measure, g)));
  return { done: rows.filter((row) => isAnswered(measure, row)).length, total: rows.length };
}

/** Finished only when there was something to do and the last of it is done. */
export const isComplete = ({ done, total }: Count): boolean => total > 0 && done === total;

/** "Reviewed" and "Modified" are already words for a finished row; "Status" is not. */
function doneWord(column: Column): string | null {
  const name = column.name.trim();
  if (/^(update |revalidation )?review( status)?$/i.test(name)) return 'reviewed';
  return /^[a-z]*[^e]ed$/i.test(name) ? name.toLowerCase() : null;
}

const endingOf = (measure: Measure): string =>
  measure.by === 'column' ? (doneWord(measure.column) ?? `with ${measure.column.name}`) : 'done';

/** "0 of 839 reviewed", or "3 of 12 done". */
export const progressText = ({ done, total }: Count, measure: Measure): string => `${done} of ${total} ${endingOf(measure)}`;

/** The same with what is being counted: "0 of 839 rows reviewed", "3 of 12 deviations done". */
export const progressSentence = ({ done, total }: Count, measure: Measure): string =>
  `${done} of ${total} ${measure.by === 'column' ? 'rows' : 'deviations'} ${endingOf(measure)}`;

/** What to call the rows that are not done yet: "Not yet reviewed", or "No Status yet". */
export function notDoneLabel(measure: ColumnMeasure): string {
  const word = doneWord(measure.column);
  return word ? `Not yet ${word}` : `No ${measure.column.name} yet`;
}
