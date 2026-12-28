// What the Room view looks back on: every deviation with something written under it,
// in the columns the team chose, and every LOPA sheet with its answer.
import { layout, ownText, setupOf, stageOf } from './hazop';
import { KEY, asFrequency, formatNumber, notCounted, setupOf as lopaSetupOf, shortAnswer, summarize } from './lopa';
import { linkedItems, type Entries, type Index, type ItemKind } from './model';
import { matrixOf, ratingOf, ratingText } from './risk';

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

export function recorded(entries: Entries, index: Index): History {
  const matrix = matrixOf(entries);
  const columns = layout(setupOf(entries), matrix.stages).filter((c) => !c.hidden);
  const words = (scenario: string, kind: ItemKind) =>
    linkedItems(entries, index, scenario, kind).map((l) => l.item.text);

  const deviations = index.nodes.flatMap((node) =>
    index.childrenOf(node.id).flatMap((deviation) => {
      const causes = index.childrenOf(deviation.id).map((s) => ({
        id: s.id,
        cells: columns.map((column) => {
          if (column.id === 'cause') return [s.text];
          if (column.id === 'consequence') return [s.detail];
          if (column.id === 'safeguards') return words(s.id, 'safeguard');
          if (column.id === 'recommendations') return words(s.id, 'recommendation');
          if (column.type === 'risk') return [ratingText(ratingOf(matrix, s, stageOf(column)))];
          return [ownText(column, s)];
        }),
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
      event: [sheet.values[KEY.event], frequency === null ? '' : `${formatNumber(frequency)} per year`]
        .filter(Boolean)
        .join(', '),
      layers: input.layers.filter((l) => !notCounted(l, setup)).map((l) => `${l.name} (PFD ${l.pfd})`),
      result: verdict.state === 'incomplete' ? '' : `${formatNumber(verdict.mitigated)} per year`,
      target: input.target === null ? '' : `${formatNumber(input.target)} per year`,
      answer: shortAnswer(verdict),
    };
  });

  return { columns: columns.map((c) => c.name), deviations, lopa };
}
