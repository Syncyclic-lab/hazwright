// The standard templates as the New study dialog names them. What is in each one is in
// crates/hazwright-core/src/standard.rs, under the same id.
import type { Numbers } from '../study/lopa';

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
  {
    id: 'whatif-checklist',
    name: 'What-If / Checklist',
    about: 'Structured What-If questions paired with checklist categories across process upsets, equipment, controls, human factors, utilities, and emergency response.',
  },
  {
    id: 'dha',
    name: 'Dust Hazard Analysis (DHA — NFPA 652/660)',
    about: 'NFPA 652/660 combustible dust evaluation covering the dust explosion pentagon, baghouses, silos, bucket elevators, isolation, housekeeping, and grounding.',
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

/** How LOPA numbers are written (lesson 27). The ids are the values the study keeps. */
export const NUMBER_STYLES: (Method & { id: Numbers })[] = [
  { id: 'probability', name: 'Probabilities (PFD)', about: 'A layer is 0.01. Lower is better.' },
  { id: 'factor', name: 'Reduction factors (RRF)', about: 'A layer is 100. Higher is better.' },
];

/**
 * What a new study starts from: a setup file of the team's own, or one template of each
 * method. Without `numbers`, a setup file keeps the way it writes them.
 */
export type StartFrom = { file: string; numbers?: Numbers } | { hazop: string; lopa: string; numbers: Numbers };

/** The choice made in the dialog, or nothing while it is incomplete. */
export function startFrom(own: string, hazop: string, lopa: string, numbers: Numbers | ''): StartFrom | null {
  if (!numbers) return null;
  if (own) return { file: own, numbers };
  return hazop && lopa ? { hazop, lopa, numbers } : null;
}

/** The file name to suggest for a study with this name, without the characters Windows does not allow. */
export function studyFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
  return `${safe || 'New study'}.hazw`;
}

/** How a setup file writes LOPA numbers. One that does not say means probabilities. */
export function numbersIn(setup: string): Numbers {
  try {
    return JSON.parse(setup).sections.lopa.numbers === 'factor' ? 'factor' : 'probability';
  } catch {
    return 'probability';
  }
}

/** The setup file's text with the chosen way of writing numbers put into it. */
export function withNumbers(setup: string, numbers?: Numbers): string {
  if (!numbers) return setup;
  try {
    const file = JSON.parse(setup);
    file.sections.lopa = { ...file.sections.lopa, numbers };
    return JSON.stringify(file);
  } catch {
    return setup; // not a setup file: the program says so when it reads it
  }
}
