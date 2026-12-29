// What the Room view looks back on: every deviation with something written under it,
// in the columns the team chose, and every LOPA sheet with its answer.
import { layout, ownText, setupOf, stageOf } from './hazop';
import {
  KEY,
  asFrequency,
  frequencyWords,
  notCounted,
  shown,
  setupOf as lopaSetupOf,
  shortAnswer,
  summarize,
} from './lopa';
import type { Column } from './columns';
import { linkedItems, type Entries, type Entry, type Index, type ItemKind } from './model';
import { matrixOf, ratingOf, ratingText, type Matrix } from './risk';

export type RecordedDeviation = {
  id: string;
  node: string;
  deviation: string;
  /** One list of lines for each column. */
  causes: { id: string; cells: string[][] }[];
};

export type RecordedLopa = {
  id: string;
  title: string;
  event: string;
  layers: string[];
  result: string;
  target: string;
  answer: string;
};

export type History = { columns: string[]; deviations: RecordedDeviation[]; lopa: RecordedLopa[] };

export const NOTHING: History = { columns: [], deviations: [], lopa: [] };

/** What one column of the worksheet says for one cause, as lines of words. */
export function linesFor(entries: Entries, index: Index, matrix: Matrix, column: Column, cause: Entry): string[] {
  const words = (kind: ItemKind) => linkedItems(entries, index, cause.id, kind).map((l) => l.item.text);
  if (column.id === 'cause') return [cause.text];
  if (column.id === 'consequence') return [cause.detail];
  if (column.id === 'safeguards') return words('safeguard');
  if (column.id === 'recommendations') return words('recommendation');
  if (column.type === 'risk') return [ratingText(ratingOf(matrix, cause, stageOf(column)))];
  return [ownText(column, cause)];
}

export function recorded(entries: Entries, index: Index): History {
  const matrix = matrixOf(entries);
  const columns = layout(setupOf(entries), matrix.stages).filter((c) => !c.hidden);

  const deviations = index.nodes.flatMap((node) =>
    index.childrenOf(node.id).flatMap((deviation) => {
      const causes = index.childrenOf(deviation.id).map((s) => ({
        id: s.id,
        cells: columns.map((column) => linesFor(entries, index, matrix, column, s)),
      }));
      return causes.length ? [{ id: deviation.id, node: node.text, deviation: deviation.text, causes }] : [];
    }),
  );

  const setup = lopaSetupOf(entries);
  const lopa = summarize(entries, index).map(({ sheet, input, verdict }) => {
    const frequency = asFrequency(input.frequency);
    return {
      id: sheet.id,
      title: sheet.text,
      event: [sheet.values[KEY.event], frequency === null ? '' : frequencyWords(frequency, setup.numbers)]
        .filter(Boolean)
        .join(', '),
      layers: input.layers
        .filter((l) => !notCounted(l, setup))
        .map((l) => `${l.name} (${setup.numbers === 'factor' ? 'RRF' : 'PFD'} ${shown(l.pfd, setup.numbers)})`),
      result: verdict.state === 'incomplete' ? '' : frequencyWords(verdict.mitigated, setup.numbers),
      target: input.target === null ? '' : frequencyWords(input.target, setup.numbers),
      answer: shortAnswer(verdict),
    };
  });

  return { columns: columns.map((c) => c.name), deviations, lopa };
}
