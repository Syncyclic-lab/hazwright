// The standard templates as the New study dialog names them. What is in each one is in
// crates/hazwright-core/src/standard.rs, under the same id.

export type Method = { id: string; name: string; about: string };

export const HAZOP_METHODS: Method[] = [
  {
    id: 'equipment',
    name: 'Equipment deviations',
    about: 'Continuous processes. Pick a vessel, pump, reactor and so on, and its deviations are ready (CCPS).',
  },
  {
    id: 'guideword',
    name: 'Guideword HAZOP',
    about: 'IEC 61882: guidewords on each part of the design, including time and order. Records who acts.',
  },
  {
    id: 'procedure',
    name: 'Procedure HAZOP',
    about: 'Start-up, shutdown and batch steps. Two guidewords for most steps, seven for critical ones.',
  },
  { id: 'blank', name: 'Blank', about: 'The four basic columns. You add node types, words and columns.' },
];

export const LOPA_METHODS: Method[] = [
  {
    id: 'harm',
    name: 'Harm to people',
    about: 'CCPS LOPA. The target is how often harm may happen, with ignition and presence factors.',
  },
  {
    id: 'release',
    name: 'Loss of containment',
    about: 'CCPS LOPA. The target is how often a release may happen, so only enabling conditions apply.',
  },
  {
    id: 'sil',
    name: 'SIL determination',
    about: 'IEC 61511-3. Sizes a safety instrumented function: records its tag and SIL.',
  },
  { id: 'blank', name: 'Blank', about: 'Empty lists and no layer checks. You add your own.' },
];

/** What a new study starts from: a setup file of the team's own, or one template of each method. */
export type StartFrom = { file: string } | { hazop: string; lopa: string };

/** The choice made in the dialog, or nothing while it is incomplete. */
export function startFrom(own: string, hazop: string, lopa: string): StartFrom | null {
  if (own) return { file: own };
  return hazop && lopa ? { hazop, lopa } : null;
}
