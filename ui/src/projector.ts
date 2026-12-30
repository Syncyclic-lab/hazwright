// The Room view's logic, with no React and no Tauri, so it can be tested:
// what the projector is told about the current cause, what stays up while the
// screen is frozen, and which of the two looks was chosen.
import { layout, ownText, setupOf, stageOf } from './hazop';
import { NOTHING, linesFor, type History } from './lookback';
import type { Entries, Entry, Index, RoomData, RoomField } from './model';
import { matrixOf, ratingOf, textOn } from './risk';
import { causeGroups, filledCauseGroups } from './study-walk';

/** An unrated chip is grey. */
const NO_RANK = '#e0e0e0';

/**
 * The cause and consequence being discussed, column by column, laid out the way the team set up
 * its worksheet: their names, their order, their own columns, nothing hidden.
 * `scenario` is the scenario (or cause) the scribe is in; without one, the last scenario is shown.
 */
export function discussing(
  entries: Entries,
  index: Index,
  title: string,
  node: Entry,
  deviation: Entry,
  scenario: string | null,
): RoomData {
  const setup = setupOf(entries);
  const matrix = matrixOf(entries);
  const groups = causeGroups(index, deviation.id);
  const flat: { groupIndex: number; subIndex: number; subCount: number; cause: Entry; scenario: Entry }[] = [];
  groups.forEach((g, gi) => {
    const n = g.scenarios.length;
    g.scenarios.forEach((sc, si) => flat.push({ groupIndex: gi, subIndex: si, subCount: n, cause: g.cause, scenario: sc }));
  });
  const picked =
    flat.find((x) => x.scenario.id === scenario) ??
    flat.find((x) => x.cause.id === scenario) ??
    flat[flat.length - 1];
  const current = picked?.scenario;
  const deviations = index.childrenOf(node.id).filter((d) => d.kind === 'deviation');

  const fields = layout(setup, matrix.stages)
    .filter((column) => !column.hidden)
    .map((column): RoomField => {
      const lines = current ? linesFor(entries, index, matrix, column, current).filter(Boolean) : [];
      const name =
        column.id === 'consequence' && picked && picked.subCount > 1
          ? `${column.name} (${picked.subIndex + 1} of ${picked.subCount})`
          : column.name;
      const field = { id: column.id, name, type: column.type, lines };
      if (column.type !== 'risk') return field;
      const rank = current && ratingOf(matrix, current, stageOf(column)).worst?.risk;
      const color = rank?.color ?? NO_RANK;
      return { ...field, color, ink: textOn(color) };
    });

  return {
    title,
    node: node.text,
    intent: node.detail,
    nodeFields: setup.nodeFields.filter((f) => !f.hidden).map((f) => ({ name: f.name, value: ownText(f, node) })),
    deviation: deviation.text,
    fields,
    causeNumber: picked ? picked.groupIndex + 1 : 0,
    causeCount: groups.length,
    deviationId: deviation.id,
    causeId: current?.id ?? '',
    deviationsDone: deviations.filter((d) => filledCauseGroups(index, d.id, entries).length > 0).length,
    deviationCount: deviations.length,
    typing: '',
  };
}

// ---- Freeze ----

/** Everything the projector draws from. */
export type Picture = { data: RoomData | null; history: History };

/** `live` follows the scribe. While `held` has a picture, that is what stays up. */
export type Screen = { live: Picture; held: Picture | null };

export type ScreenEvent = { show: RoomData } | { history: History } | 'freeze';

export const BLANK: Screen = { live: { data: null, history: NOTHING }, held: null };

export function nextScreen(screen: Screen, event: ScreenEvent): Screen {
  if (event === 'freeze') {
    if (screen.held) return { ...screen, held: null };
    // Before the worksheet has sent anything there is nothing to hold.
    return screen.live.data ? { ...screen, held: screen.live } : screen;
  }
  const live = 'show' in event ? { ...screen.live, data: event.show } : { ...screen.live, history: event.history };
  return { ...screen, live };
}

// ---- Light or dark ----

export type Theme = 'light' | 'dark';

export const THEME_KEY = 'hazwright.roomTheme';

/** Anything but a stored "dark" means light, which reads best on a projector in a lit room. */
export const readTheme = (stored: string | null): Theme => (stored === 'dark' ? 'dark' : 'light');
