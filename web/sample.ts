// A small made-up study, so there is something to tap on the first visit.
// It matches crates/hazwright-core/examples/sample.rs, with a second node added.
import type { Action } from '../ui/src/study/api';
import { DEFAULT_DEVIATIONS, type ItemKind, type Patch } from '../ui/src/study/model';

type Apply = (action: Action) => Patch;

export function fillSample(apply: Apply) {
  const added = (patch: Patch, kind: string) =>
    patch.changes.filter((c) => c.after?.kind === kind).map((c) => c.after!);

  const node = apply({
    do: 'addNode',
    name: 'Suction drum V-101',
    intent: 'Remove liquid from gas before compressor K-101',
    // "High level" goes first, so the worked example is what opens.
    deviations: ['High level', ...DEFAULT_DEVIATIONS.filter((name) => name !== 'High level')],
  });
  const highLevel = added(node, 'deviation').find((d) => d.text === 'High level')!.id;

  const cause = (text: string, consequence: string, items: [ItemKind, string][]) => {
    const patch = apply({ do: 'addScenario', deviation: highLevel, after: null, cause: text });
    const scenario = added(patch, 'scenario')[0].id;
    apply({ do: 'setText', id: scenario, field: 'detail', value: consequence });
    for (const [kind, words] of items) apply({ do: 'addItem', scenario, kind, text: words });
  };

  cause(
    'Level transmitter LT-101 reads low, so valve LV-101 stays closed',
    'Drum overfills and liquid carries over to compressor K-101',
    [
      ['safeguard', 'LAH-102 alarm on a separate transmitter, operator closes inlet'],
      ['safeguard', 'LSHH-103 trip closes inlet valve XV-103'],
      ['recommendation', 'Add an independent layer with a risk reduction of at least 10'],
    ],
  );
  cause('Outlet valve LV-101 sticks closed', 'Liquid level rises and reaches the compressor suction', [
    ['safeguard', 'LSHH-103 trip closes inlet valve XV-103'],
  ]);

  apply({
    do: 'addNode',
    name: 'Feed pump P-201',
    intent: 'Pump feed from tank T-200 to the reactor at a steady rate',
    deviations: DEFAULT_DEVIATIONS,
  });
}
