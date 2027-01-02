// LOPA: Layer of Protection Analysis. Pure logic, so every number can be tested.
//
//   how often it happens = initiating event frequency
//                        x each conditional modifier (a chance from 0 to 1)
//                        x each protection layer's PFD (chance it fails when needed)
//
// and that is compared with the target frequency the risk matrix gives the
// consequence's severity.

import type { Column } from './columns';
import type { Action } from './api';
import type { Entries, Entry, Index } from './model';
import { matrixOf, type Matrix, type Named } from './risk';
import { auditLopaSheetTagIndependence, layerNameKey, unresolvedIndependenceWarnings } from './tags';

// ---- the team's settings, which crates/hazwright-core/src/lopa.rs alone changes ----

/** A starting value the team can pick from, and change. */
export type LibraryRow = { id: string; name: string; value: number | null };

/**
 * How the team writes its numbers. The study always holds events per year and
 * probabilities, so switching changes what is typed and shown, never a verdict.
 */
export type Numbers = 'probability' | 'factor';

/** What a small number looks like: 0.0001, 1 × 10⁻⁴ or 1E-4. Only the look: what was typed is kept. */
export type Looks = 'plain' | 'power' | 'exponent';

/** The team's two choices about numbers, for anything that writes one. */
export type Writing = { numbers: Numbers; looks: Looks };

/** Everything a team can change about its own LOPA. */
export type LopaSetup = {
  events: LibraryRow[];
  layers: LibraryRow[];
  modifiers: LibraryRow[];
  /** Questions a layer must pass before it gets any credit. */
  checks: Named[];
  requireChecks: boolean;
  showModifiers: boolean;
  numbers: Numbers;
  looks: Looks;
  /** What this team calls the parts of the sheet. */
  names: { modifiers: string; layers: string };
  /** Severity id to the highest acceptable events per year. */
  targets: Record<string, number>;
  /** The team's own extra boxes. */
  columns: Column[];
};

export type Library = 'events' | 'layers' | 'modifiers';

export type LopaEdit =
  | { change: 'addRow'; list: Library }
  | { change: 'setRow'; list: Library; id: string; field: 'name' | 'value'; value: string }
  | { change: 'removeRow'; list: Library; id: string }
  | { change: 'addCheck' }
  | { change: 'setCheck'; id: string; name: string }
  | { change: 'removeCheck'; id: string }
  | { change: 'setRequireChecks'; on: boolean }
  | { change: 'setShowModifiers'; on: boolean }
  | { change: 'setNumbers'; numbers: Numbers }
  | { change: 'setLooks'; looks: Looks }
  | { change: 'setName'; part: 'modifiers' | 'layers'; name: string }
  | { change: 'setTarget'; severity: string; value: string }
  | { change: 'setColumns'; columns: Column[] };

export const LOPA_ID = 'setup:lopa';
/** Only covers the moment before a study has loaded: every study holds its settings. */
export const EMPTY_SETUP: LopaSetup = {
  events: [],
  layers: [],
  modifiers: [],
  checks: [],
  requireChecks: true,
  showModifiers: true,
  numbers: 'probability',
  looks: 'power',
  names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
  targets: {},
  columns: [],
};

const setupCache = new WeakMap<Entry, LopaSetup>();

export function setupOf(entries: Entries): LopaSetup {
  const entry = entries.get(LOPA_ID);
  if (!entry) return EMPTY_SETUP;
  let setup = setupCache.get(entry);
  if (!setup) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<LopaSetup>;
      setup = parsed && typeof parsed === 'object' ? { ...EMPTY_SETUP, ...parsed } : EMPTY_SETUP;
    } catch {
      setup = EMPTY_SETUP;
    }
    setupCache.set(entry, setup);
  }
  return setup;
}

/**
 * The target for one severity. `severities` runs from mildest to most severe.
 * Until the team sets its own, the worst gets 1 in 100,000 years and each step
 * down is ten times more often.
 */
export function targetFor(setup: LopaSetup, severities: string[], severity: string): number | null {
  const rank = severities.indexOf(severity);
  if (rank < 0) return null;
  return setup.targets[severity] ?? Number(`1e-${Math.max(1, 5 - (severities.length - 1 - rank))}`);
}

// ---- the arithmetic ----

/** Reads "0.01", "1e-2" or "1/100". Anything else, or below zero, is null. */
export function parseNumber(text: string): number | null {
  const parts = text.trim().split('/');
  if (parts.length > 2 || parts.some((part) => !/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(part.trim()))) return null;
  const [top, bottom = 1] = parts.map(Number);
  const value = top / bottom;
  return Number.isFinite(value) ? value : null;
}

/** A frequency must be above zero. */
export const asFrequency = (text: string): number | null => {
  const value = parseNumber(text);
  return value !== null && value > 0 ? value : null;
};

/** A chance, or a PFD, must be above zero and no more than one. */
export const asChance = (text: string): number | null => {
  const value = asFrequency(text);
  return value !== null && value <= 1 ? value : null;
};

/**
 * Every frequency, PFD and chance on screen and in a report is written here. The one rule:
 * from 0.01 up to 9,999 a number is written out (0.1, 0.01, 1). Anything smaller or larger
 * takes the look the team chose, such as 1.2 × 10⁻⁴.
 */
export function formatNumber(value: number, looks: Looks, digits = 3): string {
  if (!Number.isFinite(value)) return '—';
  const round = Number(value.toPrecision(digits));
  const size = Math.abs(round);
  if (looks === 'plain' || round === 0 || (size >= 0.01 && size < 10000)) {
    return round.toLocaleString('en-US', { maximumSignificantDigits: digits, useGrouping: false });
  }
  const [mantissa, power] = round.toExponential().split('e') as [string, string];
  const exponent = String(Number(power));
  if (looks === 'exponent') return `${mantissa}E${exponent}`;
  return `${mantissa} × 10${[...exponent].map((c) => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]).join('')}`;
}

/** The same rule for a number cell in Excel, which stays a number and cannot hold a raised power. */
export const excelNumberFormat = (looks: Looks): string =>
  looks === 'plain' ? '[>=0.01]General;[>0]0.000##########;General' : '[>=0.01]General;[>0]0.0#E-0;General';

// ---- the two ways of writing numbers ----

/** A plain count with commas, "100,000", as factors and years are read aloud. */
export const count = (value: number): string => value.toLocaleString('en-US', { maximumSignificantDigits: 3 });

/**
 * What a box shows for what the study holds. By factor, a PFD of 0.01 shows as 100
 * and 0.1 events a year shows as 10 (years). Words that are not a number show as
 * they are, so that they can be put right.
 */
export function shown(stored: string, numbers: Numbers): string {
  if (numbers === 'probability') return stored;
  const typed = /^1\/([^/]+)$/.exec(stored.trim())?.[1];
  if (typed !== undefined && parseNumber(typed) !== null) return typed;
  const value = parseNumber(stored);
  return value === null || value === 0 ? stored : String(Number((1 / value).toPrecision(4)));
}

/** What the study holds for what was typed: the other half of `shown`. */
export function kept(typed: string, numbers: Numbers): string {
  const value = parseNumber(typed);
  if (numbers === 'probability' || value === null || value === 0) return typed;
  const [top, bottom] = typed.trim().split('/');
  return bottom === undefined ? `1/${top}` : `${bottom.trim()}/${top.trim()}`;
}

/** What the study holds, as a sheet, the Room view and a report show it. Words that are not a number stay as they are. */
export function written(stored: string, { numbers, looks }: Writing): string {
  const value = parseNumber(shown(stored, numbers));
  if (value === null) return stored;
  // More digits than elsewhere, so that a number someone typed never reads as a different one.
  return numbers === 'factor'
    ? value.toLocaleString('en-US', { maximumSignificantDigits: 6 })
    : formatNumber(value, looks, 6);
}

/** "0.1 per year", or "1 in 10 years". */
export function frequencyWords(perYear: number, { numbers, looks }: Writing): string {
  if (numbers === 'probability') return `${formatNumber(perYear, looks)} per year`;
  const years = count(1 / perYear);
  return `1 in ${years} ${years === '1' ? 'year' : 'years'}`;
}

/** `passed` and `failed` hold the checks answered Yes and No. Any other check has not been answered. */
export type LayerInput = { name: string; pfd: string; passed: string[]; failed?: string[] };
export type ModifierInput = { name: string; chance: string };

export type LopaInput = {
  frequency: string;
  modifiers: ModifierInput[];
  layers: LayerInput[];
  target: number | null;
};

/** Why a layer is or is not counted. `null` means it is counted. */
export function notCounted(layer: LayerInput, setup: LopaSetup): string | null {
  if (asChance(layer.pfd) === null) {
    const byFactor = setup.numbers === 'factor';
    if (!layer.pfd.trim()) return byFactor ? 'No reduction factor yet' : 'No PFD yet';
    return byFactor ? 'The reduction factor must be 1 or more' : 'The PFD must be between 0 and 1';
  }
  if (!setup.requireChecks) return null;
  const missing = setup.checks.filter((check) => !layer.passed.includes(check.id));
  const saidNo = (check: Named) => layer.failed?.includes(check.id) ?? false;
  const list = (words: string, checks: Named[]) =>
    checks.length ? [`${words}: ${checks.map((check) => check.name).join(', ')}`] : [];
  const why = [
    ...list('Answered No', missing.filter(saidNo)),
    ...list('Not answered', missing.filter((check) => !saidNo(check))),
  ];
  return why.length ? why.join('. ') : null;
}

export const INDEPENDENCE_BLOCK_REASON =
  'Numbers meet target, but an independence warning is open — stop crediting the layer or record why it is independent.';

export type Verdict =
  | { state: 'incomplete'; reason: string }
  | { state: 'met'; mitigated: number; warnings: string[] }
  | { state: 'check'; mitigated: number; warnings: string[]; reason: string; openIndependenceWarnings: number }
  | { state: 'short'; mitigated: number; factor: number; needs: string; warnings: string[] };

/**
 * Blocks a "met" verdict while one or more independence warnings are unresolved,
 * without altering the numerical LOPA math (mitigated frequency / RRF / gap factor).
 */
export function applyIndependence(verdict: Verdict, openWarningCount: number): Verdict {
  if (verdict.state !== 'met' || openWarningCount <= 0) return verdict;
  return {
    state: 'check',
    mitigated: verdict.mitigated,
    warnings: verdict.warnings,
    reason: INDEPENDENCE_BLOCK_REASON,
    openIndependenceWarnings: openWarningCount,
  };
}

/** Rounds away the tiny errors of computer arithmetic, so 100 does not show as 100.00000000000001. */
const tidy = (value: number) => Number(value.toPrecision(12));

/** A gap reads best as a plain count: "10,000×", not a power of ten. */
export const times = (factor: number): string =>
  Number.isFinite(factor) ? `${Number(factor.toPrecision(3)).toLocaleString('en-US')}×` : '—';

/** The IEC 61511 band a single safety function would need to close this gap alone. */
export function silFor(factor: number): string {
  if (factor <= 10) return 'below SIL 1';
  if (factor <= 100) return 'SIL 1';
  if (factor <= 1000) return 'SIL 2';
  if (factor <= 10000) return 'SIL 3';
  return 'beyond one function';
}

/** What it takes to close a gap, using the IEC 61511 bands for a function used on demand. */
export function needsFor(factor: number, numbers: Numbers = 'probability'): string {
  const enough = numbers === 'factor' ? 'a reduction factor of 10 or more' : 'a PFD of 0.1 or better';
  if (factor <= 10) return `One more layer with ${enough} (below SIL 1)`;
  if (factor <= 100) return 'A SIL 1 function, or more layers';
  if (factor <= 1000) return 'A SIL 2 function, or more layers';
  if (factor <= 10000) return 'A SIL 3 function. Look for more layers or a safer design first';
  return 'More than one safety function should carry. Change the design';
}

/**
 * The sum term by term, as the screen shows it. A term with a missing or wrong
 * number takes no credit, which errs on the safe side. `assess` reads its result
 * from here, so the numbers on screen cannot disagree with the answer.
 */
export function sumOf(input: LopaInput, setup: LopaSetup) {
  const warnings: string[] = [];
  const repeated: string[] = [];
  const modifiers = { counted: 0, total: 0, product: 1 };
  for (const modifier of setup.showModifiers ? input.modifiers : []) {
    modifiers.total += 1;
    const chance = asChance(modifier.chance);
    const wanted = setup.numbers === 'factor' ? 'reduction factor of 1 or more' : 'chance between 0 and 1';
    if (chance === null) warnings.push(`“${modifier.name}” has no ${wanted}, so it is ignored`);
    else {
      modifiers.counted += 1;
      modifiers.product *= chance;
    }
  }
  const layers = { counted: 0, total: input.layers.length, product: 1 };
  const seen = new Set<string>();
  for (const layer of input.layers) {
    if (notCounted(layer, setup)) continue;
    const key = layerNameKey(layer.name);
    if (key && seen.has(key)) repeated.push(`“${layer.name}” is counted twice. Is it really two separate layers?`);
    seen.add(key);
    layers.counted += 1;
    layers.product *= asChance(layer.pfd)!;
  }
  modifiers.product = tidy(modifiers.product);
  layers.product = tidy(layers.product);
  const frequency = asFrequency(input.frequency);
  const mitigated = frequency === null ? null : tidy(frequency * modifiers.product * layers.product);
  return { frequency, modifiers, layers, mitigated, warnings, repeated };
}

/** `namesAudited` leaves out the warning for a repeated layer name, for a caller that shows the independence audit. */
export function assess(input: LopaInput, setup: LopaSetup, namesAudited = false): Verdict {
  const sum = sumOf(input, setup);
  const { mitigated } = sum;
  const warnings = namesAudited ? sum.warnings : [...sum.warnings, ...sum.repeated];
  if (mitigated === null) {
    const reason = input.frequency.trim()
      ? 'The initiating event frequency is not a number above zero'
      : 'Enter how often the initiating event happens';
    return { state: 'incomplete', reason };
  }
  if (input.target === null) return { state: 'incomplete', reason: 'Choose how severe the consequence is' };

  const factor = tidy(mitigated / input.target);
  return factor <= 1
    ? { state: 'met', mitigated, warnings }
    : { state: 'short', mitigated, factor, needs: needsFor(factor, setup.numbers), warnings };
}

// ---- reading sheets out of the study ----

/** The names under which a sheet and its rows keep their values. */
export const KEY = {
  event: 'lopa.event',
  frequency: 'lopa.frequency',
  severity: 'lopa.severity',
  from: 'lopa.from',
  pfd: 'lopa.pfd',
  chance: 'lopa.chance',
  independentNote: 'lopa.independentNote',
  check: (id: string) => `lopa.check.${id}`,
};

export const sheetsOf = (entries: Entries): Entry[] =>
  [...entries.values()].filter((e) => e.kind === 'lopa').sort((a, b) => a.position - b.position);

export const rowsOf = (index: Index, sheet: string, kind: 'layer' | 'modifier'): Entry[] =>
  index.childrenOf(sheet).filter((e) => e.kind === kind);

export type CheckAnswer = 'yes' | 'no' | null;

/**
 * How one check on a layer was answered. Studies from before "no" was kept hold nothing for
 * an unticked check, so that reads as not answered. Only "yes" ever earns credit.
 */
export function checkAnswer(layer: Entry, check: string): CheckAnswer {
  const value = (layer.values[KEY.check(check)] ?? '').trim().toLowerCase();
  if (!value) return null;
  return ['true', '1', 'yes'].includes(value) ? 'yes' : 'no';
}

export function layerInput(layer: Entry, setup: LopaSetup): LayerInput {
  const answered = (answer: CheckAnswer) =>
    setup.checks.filter((check) => checkAnswer(layer, check.id) === answer).map((check) => check.id);
  return { name: layer.text, pfd: layer.values[KEY.pfd] ?? '', passed: answered('yes'), failed: answered('no') };
}

export function inputOf(setup: LopaSetup, matrix: Matrix, index: Index, sheet: Entry): LopaInput {
  return {
    frequency: sheet.values[KEY.frequency] ?? '',
    modifiers: rowsOf(index, sheet.id, 'modifier').map((m) => ({ name: m.text, chance: m.values[KEY.chance] ?? '' })),
    layers: rowsOf(index, sheet.id, 'layer').map((layer) => layerInput(layer, setup)),
    target: targetFor(
      setup,
      matrix.severities.map((s) => s.id),
      sheet.values[KEY.severity] ?? '',
    ),
  };
}

/** "Target met", "Check independence", "Short by 50×" or "Not finished": the answer in a few words. */
export function shortAnswer(verdict: Verdict): string {
  if (verdict.state === 'incomplete') return 'Not finished';
  if (verdict.state === 'met') return 'Target met';
  if (verdict.state === 'check') return 'Check independence';
  return `Short by ${times(verdict.factor)}`;
}

/** The name a sheet is given when it is made: its node and deviation, or "New LOPA". */
const madeName = (from: ReturnType<typeof causeOf>) => (from ? `${from.node.text}: ${from.deviation.text}` : 'New LOPA');

/**
 * What tells one sheet from the next in the list: its consequence, or the cause or title when
 * that is not written yet, with the deviation it came from below. A title someone wrote
 * themselves is shown too.
 */
export function sheetLabel(entries: Entries, sheet: Entry): { name: string; about: string } {
  const from = causeOf(entries, sheet);
  const title = sheet.text.trim();
  const name =
    [sheet.detail, from?.consequence, sheet.values[KEY.event], from?.text, title].find((words) => words?.trim())?.trim() ??
    '(untitled)';
  const own = title && title !== name && title !== madeName(from) ? title : '';
  const about = [own, from ? `${from.deviation.text} (${from.node.text})` : ''].filter(Boolean).join(' · ');
  return { name, about };
}

/** Every sheet with its answer, for the list at the side and for the projector. */
export function summarize(entries: Entries, index: Index) {
  const setup = setupOf(entries);
  const matrix = matrixOf(entries);
  return sheetsOf(entries).map((sheet) => {
    const input = inputOf(setup, matrix, index, sheet);
    const from = causeOf(entries, sheet);
    const independenceWarnings = auditLopaSheetTagIndependence(sheet, from?.text ?? '', index, setup);
    const verdict = applyIndependence(assess(input, setup, true), unresolvedIndependenceWarnings(independenceWarnings).length);
    return { sheet, input, verdict, independenceWarnings };
  });
}

/**
 * The HAZOP scenario a sheet was started from, if it is still there. A LOPA sheet covers
 * one cause with one consequence, so `lopa.from` holds a scenario id: `cause` is that
 * scenario (ratings, safeguards), `text` is the cause wording read from its cause record,
 * `consequence` is the scenario's consequence. A legacy scenario sitting straight under a
 * deviation carries its own wording.
 */
export function causeOf(entries: Entries, sheet: Entry) {
  const cause = entries.get(sheet.values[KEY.from] ?? '');
  if (!cause || (cause.kind !== 'scenario' && cause.kind !== 'cause')) return null;
  const parent = entries.get(cause.parent ?? '');
  const record = cause.kind === 'cause' ? cause : parent?.kind === 'cause' ? parent : undefined;
  const deviation = record && record !== cause ? entries.get(record.parent ?? '') : parent;
  if (deviation?.kind !== 'deviation') return null;
  const node = entries.get(deviation.parent ?? '');
  if (!node) return null;
  return {
    cause,
    deviation,
    node,
    /** The cause record, or the legacy scenario standing in for it. */
    causeEntry: record ?? cause,
    text: record ? record.text : cause.text,
    consequence: cause.kind === 'scenario' ? cause.detail : '',
  };
}

/** Safeguards on that cause which the sheet does not list as layers. */
export function unlisted(entries: Entries, index: Index, sheet: Entry): Entry[] {
  const from = causeOf(entries, sheet);
  if (!from) return [];
  const layers = rowsOf(index, sheet.id, 'layer');
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return index.childrenOf(from.cause.id).flatMap((link) => {
    const item = entries.get(link.item ?? '');
    const listed = item && layers.some((l) => l.values[KEY.from] === item.id || same(l.text, item.text));
    return item?.kind === 'safeguard' && !listed ? [item] : [];
  });
}

/** Built-in usual initiating-event names, matching `LopaSetup::default().events` in `hazwright-core`. */
export const DEFAULT_USUAL_EVENT_NAMES = [
  'Control system (BPCS) loop fails',
  'Pump or compressor stops',
  'Operator makes an error in a routine task',
  'Cooling water, power or instrument air is lost',
  'Pump seal fails',
  'Relief valve opens early',
  'Outside impact',
] as const;

/**
 * Values to apply when picking a "usual value" initiating event in LOPA.
 * Keeps an existing "What starts it" wording (e.g. carried over from a HAZOP cause
 * or typed by the user), filling in the library name when the field is blank or
 * currently holds one of the usual-value names, while always setting frequency.
 */
export function usualEventValues(
  currentEvent: string,
  usualName: string,
  storedFrequency: string,
  usualNames: readonly string[] = DEFAULT_USUAL_EVENT_NAMES,
): Record<string, string> {
  const trimmed = currentEvent.trim();
  const replaceName = !trimmed || usualNames.some((name) => name.trim() === trimmed);
  return replaceName
    ? { [KEY.event]: usualName, [KEY.frequency]: storedFrequency }
    : { [KEY.frequency]: storedFrequency };
}

/** The step that puts a usual value on a layer. Its name is filled in only when the layer has none. */
export function usualLayerAction(layer: Entry, row: { name: string; value: string }): Action {
  const pfd: Action = { do: 'setValues', id: layer.id, values: { [KEY.pfd]: row.value } };
  if (layer.text.trim()) return pfd;
  const name: Action = { do: 'setText', id: layer.id, field: 'text', value: row.name };
  return { do: 'batch', label: 'use a usual value', actions: [name, pfd] };
}
