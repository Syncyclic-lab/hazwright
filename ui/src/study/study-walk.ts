// Walks a study the way every secondary screen reads it:
//   node > deviation > cause > scenario (one consequence of the cause).
// Cause wording is read once from the cause record; ratings, safeguards,
// recommendations, LOPA sheets and pins belong to the scenario.
//
// Legacy fallback: a scenario sitting directly under a deviation (a study held in
// memory from before file version 4, or a test fixture) is read as a cause with that
// single consequence, its own `text` being the cause wording.
import { buildIndex, consequenceLetter, consequencesOf, causeCountLabel, type Entries, type Entry, type Index } from './model';

/** One cause and its consequences, in worksheet order. */
export type CauseGroup = {
  /** The cause record, or the legacy scenario standing in for it. */
  cause: Entry;
  /** Cause wording, typed once. */
  text: string;
  scenarios: Entry[];
};

const hasValues = (values: Record<string, string>) => {
  for (const k in values) if (k !== 'cause.group' && values[k]!.trim()) return true;
  return false;
};
const hasLinks = (index: Index, id: string, entries?: Entries) =>
  index.childrenOf(id).some((lk) => Boolean(lk.item && (!entries || entries.has(lk.item))));

/** An untouched consequence: no wording, no links, no ratings or other values. */
export function isBlankScenario(index: Index, scenario: Entry, entries?: Entries): boolean {
  if (scenario.detail.trim()) return false;
  // Legacy scenarios carry the cause wording themselves.
  if (scenario.text.trim()) return false;
  return !hasLinks(index, scenario.id, entries) && !hasValues(scenario.values);
}

/** An untouched cause: no wording, no cause-side values, and only blank consequences. */
export function isBlankCauseGroup(index: Index, cause: Entry, entries?: Entries): boolean {
  if (cause.kind === 'scenario') return isBlankScenario(index, cause, entries);
  if (cause.text.trim() || hasValues(cause.values)) return false;
  return consequencesOf(index, cause.id).every((sc) => isBlankScenario(index, sc, entries));
}

/** The causes under a deviation, each with its consequences (legacy rows become one-consequence causes). */
export function causeGroups(index: Index, deviation: string): CauseGroup[] {
  const out: CauseGroup[] = [];
  for (const child of index.childrenOf(deviation)) {
    if (child.kind === 'cause') out.push({ cause: child, text: child.text, scenarios: consequencesOf(index, child.id) });
    else if (child.kind === 'scenario') out.push({ cause: child, text: child.text, scenarios: [child] });
  }
  return out;
}

/** Causes worth reading: blank ones (a stray Ctrl+Enter) are left out, as the worksheet counts them. */
export function filledCauseGroups(index: Index, deviation: string, entries?: Entries): CauseGroup[] {
  return causeGroups(index, deviation).filter((g) => !isBlankCauseGroup(index, g.cause, entries));
}

/** Every scenario a reader should see: one per consequence. */
export type ScenarioSlot = {
  node: Entry;
  /** 1-based, in node order. */
  nodeNumber: number;
  deviation: Entry;
  /** 1-based among the node's deviations. */
  deviationNumber: number;
  cause: Entry;
  /** 1-based among the deviation's filled causes. */
  causeNumber: number;
  causeText: string;
  scenario: Entry;
  consequence: string;
  /** 0-based within the cause. */
  consequenceIndex: number;
  consequenceCount: number;
  /** '' when the cause has one consequence, else a, b, … */
  letter: string;
  /** 1.2.3 or 1.2.3a / 1.2.3b. */
  ref: string;
  /** 1.2.3: the cause's own number. */
  causeRef: string;
};

/** Every scenario of the study in worksheet order, blank causes left out. */
export function walkScenarios(entries: Entries, index: Index = buildIndex(entries), nodes: Entry[] = index.nodes): ScenarioSlot[] {
  const out: ScenarioSlot[] = [];
  for (const node of nodes) {
    const nodeNumber = index.nodes.indexOf(node) + 1;
    index.childrenOf(node.id).forEach((deviation, d) => {
      if (deviation.kind !== 'deviation') return;
      out.push(...walkDeviation(entries, index, node, nodeNumber, deviation, d + 1));
    });
  }
  return out;
}

/** The scenarios of one deviation, numbered as the worksheet numbers them. */
export function walkDeviation(entries: Entries, index: Index, node: Entry, nodeNumber: number, deviation: Entry, deviationNumber: number): ScenarioSlot[] {
  const out: ScenarioSlot[] = [];
  filledCauseGroups(index, deviation.id, entries).forEach((g, c) => {
    const causeRef = `${nodeNumber}.${deviationNumber}.${c + 1}`;
    const n = g.scenarios.length;
    g.scenarios.forEach((scenario, k) => {
      const letter = consequenceLetter(k, n);
      out.push({
        node, nodeNumber, deviation, deviationNumber, cause: g.cause, causeNumber: c + 1, causeText: g.text,
        scenario, consequence: scenario.detail, consequenceIndex: k, consequenceCount: n, letter,
        ref: `${causeRef}${letter}`, causeRef,
      });
    });
  });
  return out;
}

/** Cause and consequence counts for a set of slots. */
export function countOf(slots: ScenarioSlot[]): { causes: number; consequences: number } {
  const causes = new Set<string>();
  for (const s of slots) causes.add(s.cause.id);
  return { causes: causes.size, consequences: slots.length };
}

/** "2 causes, 3 consequences" for a set of slots. */
export const countLabelOf = (slots: ScenarioSlot[]): string => {
  const { causes, consequences } = countOf(slots);
  return causeCountLabel(causes, consequences);
};

/** Counts for one deviation (filled causes only). */
export function deviationCounts(index: Index, deviation: string, entries?: Entries): { causes: number; consequences: number } {
  const groups = filledCauseGroups(index, deviation, entries);
  let consequences = 0;
  for (const g of groups) consequences += g.scenarios.length;
  return { causes: groups.length, consequences };
}

/** The cause wording for any scenario id, legacy rows included. */
export function causeWording(entries: Entries, scenario: Entry): string {
  if (scenario.kind === 'cause') return scenario.text;
  const parent = scenario.parent ? entries.get(scenario.parent) : undefined;
  return parent?.kind === 'cause' ? parent.text : scenario.text;
}

/** Where a scenario (or cause) sits: its cause, deviation and node, whichever shape it has. */
export function locate(entries: Entries, id: string): { scenario: Entry; cause: Entry; deviation: Entry; node: Entry } | null {
  const scenario = entries.get(id);
  if (!scenario || (scenario.kind !== 'scenario' && scenario.kind !== 'cause')) return null;
  const parent = scenario.parent ? entries.get(scenario.parent) : undefined;
  const cause = scenario.kind === 'scenario' && parent?.kind === 'cause' ? parent : scenario;
  const deviation = cause === scenario ? parent : cause.parent ? entries.get(cause.parent) : undefined;
  if (deviation?.kind !== 'deviation') return null;
  const node = deviation.parent ? entries.get(deviation.parent) : undefined;
  return node ? { scenario, cause, deviation, node } : null;
}

/** "1.2.3a" refs sort as numbers then letters: 1.1.2 < 1.1.10, 1.1.1a < 1.1.1b < 1.1.2. */
export function compareRefs(a: string, b: string): number {
  const pa = a.split('.'), pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '', y = pb[i] ?? '';
    const mx = /^([A-Za-z]*)(\d*)([a-z]*)$/.exec(x), my = /^([A-Za-z]*)(\d*)([a-z]*)$/.exec(y);
    if (!mx || !my) {
      const c = x.localeCompare(y);
      if (c) return c;
      continue;
    }
    const p = mx[1]!.localeCompare(my[1]!);
    if (p) return p;
    const n = (Number(mx[2]) || 0) - (Number(my[2]) || 0);
    if (n) return n;
    const l = mx[3]!.length - my[3]!.length || mx[3]!.localeCompare(my[3]!);
    if (l) return l;
  }
  return 0;
}
