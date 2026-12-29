// The team's risk matrix, as the screen reads it. Pure logic, so it is easy to test.
// The shapes match crates/hazwright-core/src/matrix.rs, which alone changes them.
//
// Any screen that needs a rating uses these:
//   matrixOf(entries)            the study's matrix
//   ratingOf(matrix, entry, id)  how an entry is rated at one stage
//   <RiskCell>                   the button that shows a rating and changes it
import type { Entries, Entry } from './model';

export type Level = {
  id: string;
  code: string;
  name: string;
  description: string;
  byCategory: Record<string, string>;
  perYear: number | null;
};
export type RiskLevel = { id: string; name: string; color: string; action: string };
export type Named = { id: string; name: string };

export type Matrix = {
  severities: Level[]; // mildest first
  likelihoods: Level[]; // rarest first
  risks: RiskLevel[]; // lowest first
  categories: Named[];
  stages: Named[];
  cells: string[][]; // cells[likelihood][severity] is a risk id
  severityOnRows: boolean;
  locked: boolean;
};

export type Axis = 'severity' | 'likelihood';
export type NameList = 'categories' | 'stages';
export type LevelField =
  | { name: 'code' }
  | { name: 'name' }
  | { name: 'description' }
  | { name: 'perYear' }
  | { name: 'category'; id: string };

export type MatrixEdit =
  | { change: 'setLevel'; axis: Axis; id: string; field: LevelField; value: string }
  | { change: 'addLevel'; axis: Axis }
  | { change: 'removeLevel'; axis: Axis; id: string }
  | { change: 'setCell'; likelihood: string; severity: string; risk: string }
  | { change: 'addRisk' }
  | { change: 'setRisk'; id: string; field: 'name' | 'color' | 'action'; value: string }
  | { change: 'removeRisk'; id: string }
  | { change: 'addName'; list: NameList }
  | { change: 'setName'; list: NameList; id: string; name: string }
  | { change: 'removeName'; list: NameList; id: string }
  | { change: 'setSeverityOnRows'; on_rows: boolean }
  | { change: 'setLocked'; locked: boolean }
  | { change: 'useTemplate'; template: '3x3' | '4x4' | '5x5' };

export const MATRIX_ID = 'setup:matrix';
const EMPTY: Matrix = {
  severities: [],
  likelihoods: [],
  risks: [],
  categories: [],
  stages: [],
  cells: [],
  severityOnRows: false,
  locked: false,
};

const read = new WeakMap<Entry, Matrix>();

/** Every study holds a matrix. The empty one only covers the moment before it loads. */
export function matrixOf(entries: Entries): Matrix {
  const entry = entries.get(MATRIX_ID);
  if (!entry) return EMPTY;
  let matrix = read.get(entry);
  if (!matrix) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<Matrix>;
      matrix = parsed && typeof parsed === 'object' ? { ...EMPTY, ...parsed } : EMPTY;
    } catch {
      matrix = EMPTY;
    }
    read.set(entry, matrix);
  }
  return matrix;
}

export const likelihoodKey = (stage: string) => `risk.${stage}.l`;
export const severityKey = (stage: string, category: string) => `risk.${stage}.s.${category}`;

/** What one cell of the grid means. */
export function rankAt(matrix: Matrix, likelihood: string, severity: string): RiskLevel | undefined {
  const row = matrix.likelihoods.findIndex((l) => l.id === likelihood);
  const column = matrix.severities.findIndex((s) => s.id === severity);
  const id = matrix.cells[row]?.[column];
  return matrix.risks.find((r) => r.id === id);
}

export type Rating = {
  likelihood?: Level;
  /** The severity chosen for each category, by category id. */
  severities: Record<string, Level>;
  /** The highest rank of any category, with that category's severity. */
  worst?: { risk: RiskLevel; severity: Level; category: Named };
};

/** Ratings that name a level the matrix no longer has count as not rated. */
export function ratingOf(matrix: Matrix, entry: Pick<Entry, 'values'>, stage: string): Rating {
  const likelihood = matrix.likelihoods.find((l) => l.id === entry.values[likelihoodKey(stage)]);
  const rating: Rating = { likelihood, severities: {} };
  const order = (risk: RiskLevel) => matrix.risks.indexOf(risk);
  for (const category of matrix.categories) {
    const severity = matrix.severities.find((s) => s.id === entry.values[severityKey(stage, category.id)]);
    if (!severity) continue;
    rating.severities[category.id] = severity;
    const risk = likelihood && rankAt(matrix, likelihood.id, severity.id);
    if (risk && (!rating.worst || order(risk) > order(rating.worst.risk))) rating.worst = { risk, severity, category };
  }
  return rating;
}

/** The short form shown in a cell, such as `4C High`. */
export function ratingText(rating: Rating): string {
  const { worst, likelihood } = rating;
  if (worst && likelihood) return `${worst.severity.code}${likelihood.code} ${worst.risk.name}`;
  const severity = Object.values(rating.severities)[0];
  return severity || likelihood ? `${severity?.code ?? '?'}${likelihood?.code ?? '?'}` : '';
}

/** A level as the lists show it, such as `4 Major`. */
export const levelLabel = (level: Level) => `${level.code} ${level.name}`;

/** What the rank button says: the rank, or what is still missing. */
export function chipText(rating: Rating): string {
  if (rating.worst) return ratingText(rating);
  const severity = Object.keys(rating.severities).length > 0;
  if (severity && !rating.likelihood) return 'Needs frequency';
  if (rating.likelihood && !severity) return 'Needs severity';
  return 'Matrix';
}

/** Black or white, whichever can be read on the colour. */
export function textOn(color: string): string {
  const channel = (at: number) => {
    const c = parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return light > 0.179 ? '#000000' : '#ffffff';
}
