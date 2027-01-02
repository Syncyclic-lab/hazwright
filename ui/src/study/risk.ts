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
export type RiskLevel = {
  id: string;
  name: string;
  color: string;
  action: string;
  requiresRecommendation?: boolean;
  requiresLopa?: boolean;
  requiresOwnerDueDate?: boolean;
  suggestedDueDays?: number | null;
};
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
  /** What the levels mean is still our example wording. Missing in a matrix from before this was kept. */
  examples?: boolean;
};

export type Axis = 'severity' | 'likelihood';
export type NameList = 'categories' | 'stages';
export type LevelField =
  | { name: 'code' }
  | { name: 'name' }
  | { name: 'description' }
  | { name: 'perYear' }
  | { name: 'category'; id: string };

export type RiskField =
  | 'name'
  | 'color'
  | 'action'
  | 'requiresRecommendation'
  | 'requiresLopa'
  | 'requiresOwnerDueDate'
  | 'suggestedDueDays';

export type MatrixEdit =
  | { change: 'setLevel'; axis: Axis; id: string; field: LevelField; value: string }
  | { change: 'addLevel'; axis: Axis }
  | { change: 'removeLevel'; axis: Axis; id: string }
  | { change: 'setCell'; likelihood: string; severity: string; risk: string }
  | { change: 'addRisk' }
  | { change: 'setRisk'; id: string; field: RiskField; value: string }
  | { change: 'removeRisk'; id: string }
  | { change: 'addName'; list: NameList }
  | { change: 'setName'; list: NameList; id: string; name: string }
  | { change: 'removeName'; list: NameList; id: string }
  | { change: 'setSeverityOnRows'; on_rows: boolean }
  | { change: 'setLocked'; locked: boolean }
  | { change: 'setExamples'; on: boolean }
  | { change: 'useTemplate'; template: '3x3' | '4x4' | '5x5' };

const LEGACY_HIGH_RISK_RE = /\b(high|critical|extreme|intolerable|unacceptable|catastrophic)\b/i;

/** Whether scenarios at this matrix rank require a recommendation (or LOPA). Uses explicit matrix setting when present. */
export function rankRequiresRecommendation(matrix: Matrix, risk: RiskLevel): boolean {
  if (typeof risk.requiresRecommendation === 'boolean') return risk.requiresRecommendation;
  const idx = matrix.risks.findIndex((r) => r.id === risk.id);
  return idx === matrix.risks.length - 1 || LEGACY_HIGH_RISK_RE.test(risk.name);
}

/** Returns matrix ranks whose `requiresRecommendation` flag has never been explicitly configured (H6). */
export function unsetRankRequirements(matrix: Matrix): RiskLevel[] {
  return matrix.risks.filter((r) => typeof r.requiresRecommendation !== 'boolean');
}

/** Whether scenarios at this matrix rank explicitly require a LOPA sheet. */
export function rankRequiresLopa(risk: RiskLevel): boolean {
  return Boolean(risk.requiresLopa);
}

/** Whether recommendations on scenarios at this rank require an owner and due date. */
export function rankRequiresOwnerDueDate(matrix: Matrix, risk: RiskLevel): boolean {
  if (typeof risk.requiresOwnerDueDate === 'boolean') return risk.requiresOwnerDueDate;
  return rankRequiresRecommendation(matrix, risk);
}

/** Returns the set of matrix risk rank ids that require action (recommendation or LOPA). */
export function highActionRiskIds(matrix: Matrix): Set<string> {
  return new Set(
    matrix.risks
      .filter((r) => rankRequiresRecommendation(matrix, r) || rankRequiresLopa(r))
      .map((r) => r.id),
  );
}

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

/** How many rows are rated at one rating point (one column of the worksheet). A frequency or a severity alone counts. */
export function ratingsAt(entries: Entries, stage: string): number {
  const mine = `risk.${stage}.`;
  let count = 0;
  for (const e of entries.values()) if (e.kind === 'scenario' && Object.entries(e.values).some(([k, v]) => v && k.startsWith(mine))) count++;
  return count;
}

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

/** A few letters for each category, such as `EMP` for Employee health. Longer where two would read the same. */
export function shortNames(categories: readonly Named[]): Map<string, string> {
  const letters = categories.map((c) => c.name.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase());
  return new Map(
    categories.map((c, i) => {
      const mine = letters[i]!;
      let size = Math.min(3, mine.length);
      while (size < mine.length && letters.some((other, at) => at !== i && other.slice(0, size) === mine.slice(0, size))) size++;
      return [c.id, mine.slice(0, size) || c.name];
    }),
  );
}

/**
 * Where the rank comes from, such as `EMP 5 / 2`: the category that decides it, its severity and
 * the frequency. Before both are chosen, a dash stands for what is missing.
 */
export function rankSource(matrix: Matrix, rating: Rating): string {
  const category = rating.worst?.category ?? matrix.categories.find((c) => rating.severities[c.id]);
  if (!category && !rating.likelihood) return '';
  const severity = category && rating.severities[category.id];
  const name = category ? `${shortNames(matrix.categories).get(category.id)} ` : '';
  return `${name}${severity?.code ?? '–'} / ${rating.likelihood?.code ?? '–'}`;
}

/** A level as the lists show it, such as `4 Major`. */
export const levelLabel = (level: Level) => `${level.code} ${level.name}`;

/** Several short texts as sentences, with a full stop where one is missing. */
const sentences = (parts: string[]) =>
  parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(' ');

/** What a severity means for one category. Empty when nobody has written it. */
export const severityMeaning = (level: Level, category: string): string =>
  sentences([level.byCategory[category] || level.description]);

/** What a frequency means, with how often that is. `often` writes the number the team's way. */
export const frequencyMeaning = (level: Level, often: (perYear: number) => string): string =>
  sentences([level.description, level.perYear === null ? '' : `About ${often(level.perYear)}`]);

/** What the rank button says: the rank, or what is still missing. */
export function chipText(rating: Rating): string {
  if (rating.worst) return ratingText(rating);
  const severity = Object.keys(rating.severities).length > 0;
  if (severity && !rating.likelihood) return 'Needs frequency';
  if (rating.likelihood && !severity) return 'Needs severity';
  return 'Matrix';
}

// ---- Typing a level in a rating box ----
// A box applies what was typed only on Enter or Tab, and only when the whole entry
// names a level. A sentence typed into the wrong place ("Check the trip") changes
// nothing, even though it starts with a frequency code.

/** What the box says when the entry names no level. */
export const NO_SUCH_LEVEL = 'No such level';

const tidy = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** The level that a whole entry names: its code, its name, or both as the lists show them. Case does not matter. */
export function matchLevel(levels: Level[], typed: string): Level | undefined {
  const entry = tidy(typed);
  if (!entry) return undefined;
  return (
    levels.find((l) => tidy(l.code) === entry) ??
    levels.find((l) => tidy(l.name) === entry) ??
    levels.find((l) => tidy(levelLabel(l)) === entry)
  );
}

export type EntryResult = { kind: 'keep' } | { kind: 'clear' } | { kind: 'set'; level: Level } | { kind: 'unknown' };

/** What Enter or Tab does with an edited entry: clear (empty), keep (spaces only), set a level, or nothing (no such level). */
export function readEntry(levels: Level[], typed: string): EntryResult {
  if (typed === '') return { kind: 'clear' };
  if (!typed.trim()) return { kind: 'keep' };
  const level = matchLevel(levels, typed);
  return level ? { kind: 'set', level } : { kind: 'unknown' };
}

// ---- Typing codes in the matrix window ----

/** The keys typed so far that could still grow into a longer code, and which scale took the last code. */
export type CodeState = { buffer: string; last: Axis };
export type CodePick = { axis: Axis; level: Level };
export type CodeStep = {
  state: CodeState;
  /** The codes completed by this key, in order (at most two: one finished by this key, and this key itself). */
  picks: CodePick[];
  /** `state.buffer` is the start of a longer code and waits for the next key. */
  waiting: boolean;
  /**
   * Whether the wait may end by itself. Only when what is typed is already a whole code
   * (such as `1` before `10`): then it applies after a pause. A part code (`L` of `Lo`)
   * never times out, so a slow second key is never dropped.
   */
  expires: boolean;
};

export const FRESH_CODES: CodeState = { buffer: '', last: 'likelihood' };

const codeOf = (level: Level) => level.code.trim().toLowerCase();

/** When both scales use the same codes, severity comes first and then frequency. */
function route(matrix: Matrix, last: Axis, typed: string): CodePick | undefined {
  const severity = matrix.severities.find((l) => codeOf(l) === typed);
  const likelihood = matrix.likelihoods.find((l) => codeOf(l) === typed);
  if (severity && (!likelihood || last === 'likelihood')) return { axis: 'severity', level: severity };
  if (likelihood) return { axis: 'likelihood', level: likelihood };
  return undefined;
}

/** Reads one key typed in the matrix window. */
export function typeCode(matrix: Matrix, state: CodeState, key: string): CodeStep {
  const all = [...matrix.severities, ...matrix.likelihoods];
  const exact = (t: string) => all.some((l) => codeOf(l) === t);
  const longer = (t: string) => all.some((l) => codeOf(l).startsWith(t) && codeOf(l).length > t.length);
  const ch = key.toLowerCase();
  const picks: CodePick[] = [];
  let last = state.last;
  let typed = `${state.buffer}${ch}`;
  if (state.buffer && !exact(typed) && !longer(typed)) {
    // The key does not continue what was typed: finish that first, then read the key alone.
    const finished = route(matrix, last, state.buffer);
    if (finished) {
      picks.push(finished);
      last = finished.axis;
    }
    typed = ch;
  }
  if (longer(typed)) {
    return { state: { buffer: typed, last }, picks, waiting: true, expires: exact(typed) };
  }
  const pick = route(matrix, last, typed);
  if (pick) {
    picks.push(pick);
    last = pick.axis;
  }
  return { state: { buffer: '', last }, picks, waiting: false, expires: false };
}

/** Ends a wait: what is typed applies if it is a whole code, and is dropped otherwise. */
export function flushCode(matrix: Matrix, state: CodeState): CodeStep {
  const pick = state.buffer ? route(matrix, state.last, state.buffer) : undefined;
  return {
    state: { buffer: '', last: pick?.axis ?? state.last },
    picks: pick ? [pick] : [],
    waiting: false,
    expires: false,
  };
}

/** The codes that what is typed so far could become, for the hint in the matrix window. */
export function codesStartingWith(matrix: Matrix, buffer: string): string[] {
  const start = buffer.toLowerCase();
  if (!start) return [];
  const codes = [...matrix.severities, ...matrix.likelihoods]
    .filter((l) => codeOf(l).startsWith(start) && codeOf(l).length > start.length)
    .map((l) => l.code.trim());
  return [...new Set(codes)];
}

// ---- Moving through the categories in the matrix window ----

/** What was chosen since arriving at the current category, and whether it was fully rated on arrival. */
export type Visit = { severity: boolean; likelihood: boolean; hadBoth: boolean };

export type FlowState = {
  categories: string[];
  current: string;
  /** The current category has a severity now (chosen before or during this visit). */
  hasSeverity: boolean;
  /** The frequency is set now. */
  hasLikelihood: boolean;
  visit: Visit;
  /** A frequency was chosen at any point since the window opened. */
  likelihoodChosen: boolean;
};

export type FlowStep = 'stay' | 'close' | { go: string };

/**
 * After a choice in the matrix window: stay, move to the next category, or close after the last.
 * A category that was fully rated on arrival waits for both values, unless a frequency was already
 * chosen in this window (then its severity is all that is left to give).
 */
export function afterPick(flow: FlowState): FlowStep {
  const { visit } = flow;
  const done =
    visit.hadBoth && !flow.likelihoodChosen
      ? visit.severity && visit.likelihood
      : flow.hasSeverity && flow.hasLikelihood && (visit.severity || visit.likelihood);
  if (!done) return 'stay';
  const next = flow.categories[flow.categories.indexOf(flow.current) + 1];
  return next ? { go: next } : 'close';
}

/** Arriving at a category: nothing chosen yet, and a number typed next is read as a severity. */
export function arrive(hasSeverity: boolean, hasLikelihood: boolean): { visit: Visit; codes: CodeState } {
  return {
    visit: { severity: false, likelihood: false, hadBoth: hasSeverity && hasLikelihood },
    codes: { ...FRESH_CODES },
  };
}

/** The values that clear one category's severity, the frequency, or the whole rating at one stage. */
export function clearValues(matrix: Matrix, stage: string, what: { category: string } | 'likelihood' | 'all') {
  const keys =
    what === 'all'
      ? [likelihoodKey(stage), ...matrix.categories.map((c) => severityKey(stage, c.id))]
      : what === 'likelihood'
        ? [likelihoodKey(stage)]
        : [severityKey(stage, what.category)];
  return Object.fromEntries(keys.map((key) => [key, '']));
}

// ---- Keeping a window on screen ----

export type Box = { left: number; right: number; top: number; bottom: number };

/**
 * Where a window of this size goes beside its button so that all of it stays on screen.
 * It sits left of the button, or right when there is no room; it moves up as far as needed;
 * and when it is taller than the screen it gets a height that scrolls.
 */
export function placeBeside(
  anchor: Box,
  size: { width: number; height: number },
  room: { width: number; height: number },
  gap = 8,
): { left: number; top: number; maxHeight: number } {
  const clamp = (value: number, length: number, space: number) => Math.max(gap, Math.min(value, space - length - gap));
  const height = Math.min(size.height, Math.max(0, room.height - 2 * gap));
  const wanted = anchor.left - size.width - gap >= gap ? anchor.left - size.width - gap : anchor.right + gap;
  const left = clamp(wanted, size.width, room.width);
  const top = clamp(anchor.top - 48, height, room.height);
  return { left, top, maxHeight: Math.max(0, room.height - top - gap) };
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
