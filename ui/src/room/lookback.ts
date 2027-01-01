// What the Room view looks back on: every deviation with something written under it,
// in the columns the team chose, and every LOPA sheet with its answer.
import { isMergedColumn, layout, ownText, setupOf, stageOf } from '../study/hazop';
import {
  KEY,
  asFrequency,
  frequencyWords,
  notCounted,
  shown,
  setupOf as lopaSetupOf,
  shortAnswer,
  summarize,
} from '../study/lopa';
import type { Column } from '../study/columns';
import { causeOf, causeText, consequenceLetter, linkedItems, type Entries, type Entry, type Index, type ItemKind } from '../study/model';
import { matrixOf, ratingOf, ratingText, type Matrix } from '../study/risk';
import { filledCauseGroups } from '../study/study-walk';

export type RecordedRow = {
  id: string;
  causeId: string;
  subIndex: number;
  subCount: number;
  cells: string[][];
};

export type RecordedDeviation = {
  id: string;
  node: string;
  deviation: string;
  causeCount: number;
  /** One row per consequence, grouped by `causeId` with `subIndex` / `subCount` for cause-cell rowSpan. */
  causes: RecordedRow[];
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

export type History = {
  columns: string[];
  /** True for cause-side columns that should span across a cause's multiple consequences. */
  mergedCols?: boolean[];
  deviations: RecordedDeviation[];
  lopa: RecordedLopa[];
};

export const NOTHING: History = { columns: [], mergedCols: [], deviations: [], lopa: [] };

/** What one column of the worksheet says for one scenario (consequence), as lines of words. */
export function linesFor(entries: Entries, index: Index, matrix: Matrix, column: Column, scenario: Entry): string[] {
  const words = (kind: ItemKind) => linkedItems(entries, index, scenario.id, kind).map((l) => l.item.text);
  if (column.id === 'cause') return [causeText(entries, scenario)];
  if (column.id === 'consequence') return [scenario.detail];
  if (column.id === 'safeguards') return words('safeguard');
  if (column.id === 'recommendations') return words('recommendation');
  if (column.type === 'risk') return [ratingText(ratingOf(matrix, scenario, stageOf(column)))];
  const own = ownText(column, scenario);
  if (own) return [own];
  const parent = causeOf(entries, scenario);
  return [parent ? ownText(column, parent) : ''];
}

export function recorded(entries: Entries, index: Index): History {
  const matrix = matrixOf(entries);
  const allCols = layout(setupOf(entries), matrix.stages);
  const columns = allCols.filter((c) => !c.hidden);
  const mergedCols = columns.map((c) => isMergedColumn(allCols, c.id));

  const deviations = index.nodes.flatMap((node) =>
    index.childrenOf(node.id).flatMap((deviation) => {
      if (deviation.kind !== 'deviation') return [];
      const groups = filledCauseGroups(index, deviation.id, entries);
      const causes = groups.flatMap((g) => {
        const n = g.scenarios.length;
        return g.scenarios.map((s, k) => {
          const letter = consequenceLetter(k, n);
          return {
            id: s.id,
            causeId: g.cause.id,
            subIndex: k,
            subCount: n,
            cells: columns.map((column) => {
              const lines = linesFor(entries, index, matrix, column, s);
              if (column.id === 'consequence' && letter && lines[0]) return [`${letter}. ${lines[0]}`];
              return lines;
            }),
          };
        });
      });
      return causes.length
        ? [{ id: deviation.id, node: node.text, deviation: deviation.text, causeCount: groups.length, causes }]
        : [];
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

  return { columns: columns.map((c) => c.name), mergedCols, deviations, lopa };
}
