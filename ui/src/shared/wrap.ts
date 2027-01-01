// Where a line may break in a box that is too narrow.

/** A run of text shorter than this fits in the narrowest column as it is. */
const LONG_RUN = 14;
const MAY_BREAK = '\u200b';

/**
 * The words with an invisible break point after each slash of a long run, so that
 * "instrumentation/electrical" breaks there and not inside a word. Web views do not break at a
 * slash by themselves. For showing only: never save it or let anyone type in it.
 */
export function breakAtSlashes(text: string): string {
  if (!text.includes('/')) return text;
  return text.replace(/\S+/g, (run) => (run.length < LONG_RUN ? run : run.replace(/\/(?=[^/])/g, `/${MAY_BREAK}`)));
}

/** The words without those break points, in case typing starts before the plain words are back. */
export const withoutBreaks = (text: string) => text.replaceAll(MAY_BREAK, '');
