// How far a study has got, by the measure its team chose: deviations that are done, or
// rows with an answer in one pick-list column. The tree, the status bar, the sheet's filter
// and the Room view, the start screen, Project and Quality all count here, so they always agree.
import { isCauseSide, ownText, setupOf, valueKey, AUTO_PROGRESS, type HazopSetup, type ProgressRule } from './hazop';
import type { Column } from './columns';
import { isDeviationResolved } from './deviation-status';
import type { Entries, Entry, Index } from './model';
import { statesNoCause } from './no-cause';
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

export type DeviationState = 'done' | 'started' | 'not-started';

/** A cause and at least one consequence are written, or the row says that no cause was found. */
const isWritten = (group: CauseGroup): boolean =>
  group.text.trim() !== '' && (group.scenarios.some((s) => s.detail.trim() !== '') || statesNoCause(group.text));

/** Done when every cause in it is written, or when it is marked No causes or Not applicable. */
export function deviationState(index: Index, deviation: Entry): DeviationState {
  if (isDeviationResolved(deviation)) return 'done';
  const groups = filledCauseGroups(index, deviation.id);
  if (!groups.length) return 'not-started';
  return groups.every(isWritten) ? 'done' : 'started';
}

/** The count over some deviations. Blank rows, which no report shows, are left out. */
export function progressOf(index: Index, deviations: Entry[], measure: Measure): Count {
  if (measure.by !== 'column') {
    const done = deviations.filter((d) => deviationState(index, d) === 'done').length;
    return { done, total: deviations.length };
  }
  const rows = deviations.flatMap((d) => filledCauseGroups(index, d.id).flatMap((g) => answerRows(measure, g)));
  return { done: rows.filter((row) => isAnswered(measure, row)).length, total: rows.length };
}

/** The same over the whole study. */
export const studyProgress = (index: Index, measure: Measure = BY_CAUSES): Count =>
  progressOf(index, index.nodes.flatMap((node) => index.childrenOf(node.id)), measure);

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

/** A count that can be kept without the study: `unit` is "deviations done" or "rows reviewed", or '' where progress is hidden. */
export type KeptCount = Count & { unit: string };

const unitOf = (measure: Measure): string => `${measure.by === 'column' ? 'rows' : 'deviations'} ${endingOf(measure)}`;

export const keptSentence = ({ done, total, unit }: KeptCount): string => `${done} of ${total} ${unit}`;

/** The same with what is being counted: "0 of 839 rows reviewed", "3 of 12 deviations done". */
export const progressSentence = (count: Count, measure: Measure): string => keptSentence({ ...count, unit: unitOf(measure) });

/** The count of the whole study, for the lists that show it while it is closed. */
export function keptProgress(entries: Entries, index: Index): KeptCount {
  const measure = measureOf(setupOf(entries));
  return { ...studyProgress(index, measure), unit: measure.by === 'hidden' ? '' : unitOf(measure) };
}

/** What to call the rows that are not done yet: "Not yet reviewed", or "No Status yet". */
export function notDoneLabel(measure: ColumnMeasure): string {
  const word = doneWord(measure.column);
  return word ? `Not yet ${word}` : `No ${measure.column.name} yet`;
}
