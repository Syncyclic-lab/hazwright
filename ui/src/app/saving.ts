// Keeping typed words safe. Pure logic, so it can be tested without a screen.
//   1. While someone types, a safety copy goes to disk a few times a second.
//   2. If a save fails, the words are kept on screen until it works.
import type { Action } from '../study/api';
import type { MatrixEdit } from '../study/risk';

/**
 * Calls `save` with the newest value, `ms` after the first `push` that is still waiting.
 * A later `push` replaces the value but does not restart the clock, so someone who
 * types without a pause is still saved. Restarting the clock would save nothing.
 */
export function latestEvery<T>(ms: number, save: (value: T) => void) {
  let waiting: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    push(value: T) {
      waiting = { value };
      timer ??= setTimeout(() => {
        const next = waiting;
        timer = undefined;
        waiting = null;
        if (next) save(next.value);
      }, ms);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      waiting = null;
    },
  };
}

/** The words a person typed that this action would save, if there are any to lose. */
export function typedText(action: Action): string | null {
  switch (action.do) {
    case 'addScenario':
      return action.cause || null;
    case 'setText':
      return action.value || null;
    case 'addItem':
    case 'editItem':
      return action.text || null;
    case 'setValues': {
      // Only typed words matter here. A risk rating, a severity or a tick is a pick.
      const picks = /^(risk\.|lopa\.(check\.|severity$|from$))/;
      const words = Object.entries(action.values).filter(([key]) => !picks.test(key));
      return words.map(([, value]) => value).join(' ') || null;
    }
    case 'matrix':
      // Wording only. A refused code or number goes back to what it was, with the reason.
      return matrixWords(action.edit) || null;
    default:
      return null;
  }
}

function matrixWords(edit: MatrixEdit): string {
  if (edit.change === 'setName') return edit.name;
  if (edit.change === 'setRisk' && edit.field !== 'color') return edit.value;
  if (edit.change === 'setLevel' && !['code', 'perYear'].includes(edit.field.name)) return edit.value;
  return '';
}

/** True when saving `next` makes an earlier, failed `old` out of date. */
export function replaces(next: Action, old: Action): boolean {
  if (next.do === 'setText' && old.do === 'setText') return next.id === old.id && next.field === old.field;
  if (next.do === 'editItem' && old.do === 'editItem') return next.link === old.link;
  if (next.do === 'setValues' && old.do === 'setValues') {
    return next.id === old.id && Object.keys(old.values).every((key) => key in next.values);
  }
  return JSON.stringify(next) === JSON.stringify(old);
}
