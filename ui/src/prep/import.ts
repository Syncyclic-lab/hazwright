// The import screen's logic: no React and no Tauri, so it is easy to test.
// The shapes match crates/hazwright-import/src/lib.rs, which does the reading.

/** What a column becomes, in the order the list offers them. */
export const ROLES = [
  ['keep', 'Own column, same heading'],
  ['node', 'Node'],
  ['nodeIntent', 'Design intent'],
  ['deviation', 'Deviation'],
  ['guideword', 'Guide word'],
  ['parameter', 'Parameter'],
  ['cause', 'Cause'],
  ['consequence', 'Consequence'],
  ['safeguards', 'Safeguards'],
  ['recommendations', 'Recommendations'],
  ['recommendationOwner', 'Recommendation owner'],
  ['recommendationDue', 'Recommendation due date'],
  ['recommendationStatus', 'Recommendation status'],
  ['category', 'Consequence category'],
  ['severityBefore', 'Severity, before safeguards'],
  ['likelihoodBefore', 'Frequency, before safeguards'],
  ['riskBefore', 'Risk rank, before safeguards'],
  ['severity', 'Severity, with safeguards'],
  ['likelihood', 'Frequency, with safeguards'],
  ['risk', 'Risk rank, with safeguards'],
  ['skip', 'Leave out (listed in the report)'],
] as const;

export type Role = (typeof ROLES)[number][0];

export type TablePlan = { include: boolean; headerRow: number | null; roles: Role[] };
export type RatingChoices = { severity: Record<string, string>; likelihood: Record<string, string> };
export type ImportPlan = {
  tables: TablePlan[];
  ratings: RatingChoices;
  splitLines: boolean;
  reviewColumn: boolean;
};

export type TableView = { name: string; headings: string[]; top: string[][]; samples: string[][]; rows: number };
export type RatingValue = { axis: 'severity' | 'likelihood'; key: string; value: string; count: number; level: string };
export type LevelChoice = { id: string; label: string };
export type PreviewRow = {
  node: string;
  deviation: string;
  cause: string;
  consequence: string;
  safeguards: string[];
  recommendations: string[];
  /** Owner, due date and status of each recommendation, in words; "" when it has none. */
  recommendationTracking?: string[];
  other: string[];
  /** True when this row is another consequence of the cause on the previous preview row. */
  sameCause?: boolean;
  /** Letter within the cause ("a", "b", …) when the cause has >1 consequence, else "". */
  letter?: string;
  /** Number of preview rows this cause spans (set on the first row of a cause, 0 on later rows). */
  span?: number;
};
export type Report = {
  counts: {
    nodes: number;
    deviations: number;
    causes: number;
    consequences?: number;
    safeguards: number;
    recommendations: number;
    lopa: number;
    checklists?: number;
    /** Questions in all the checklists together. */
    questions?: number;
  };
  warnings: string[];
  leftOut: { title: string; lines: string[] }[];
};
export type Preview = {
  format: string;
  plan: ImportPlan;
  tables: TableView[];
  ratings: RatingValue[];
  severities: LevelChoice[];
  likelihoods: LevelChoice[];
  rows: PreviewRow[];
  report: Report;
};

const sameHeadings = (a: TableView, b: TableView) => a.headings.join('\u0000') === b.headings.join('\u0000');

/**
 * Says what a column means. Tables with exactly the same headings, such as the many
 * tables of one Word report, are changed together.
 */
export function setRole(
  plan: ImportPlan,
  tables: TableView[],
  at: number,
  column: number,
  role: Role,
): ImportPlan {
  return {
    ...plan,
    tables: plan.tables.map((table, i) =>
      i === at || sameHeadings(tables[i]!, tables[at]!)
        ? { ...table, roles: table.roles.map((r, c) => (c === column ? role : r)) }
        : table,
    ),
  };
}

/** A new heading row means the columns are guessed again, so their roles are cleared. */
export function setHeaderRow(plan: ImportPlan, at: number, headerRow: number | null): ImportPlan {
  return {
    ...plan,
    tables: plan.tables.map((table, i) => (i === at ? { include: true, headerRow, roles: [] } : table)),
  };
}

export function setInclude(plan: ImportPlan, at: number, include: boolean): ImportPlan {
  return { ...plan, tables: plan.tables.map((table, i) => (i === at ? { ...table, include } : table)) };
}

export function setRating(plan: ImportPlan, rating: RatingValue, level: string): ImportPlan {
  const axis = { ...plan.ratings[rating.axis], [rating.key]: level };
  return { ...plan, ratings: { ...plan.ratings, [rating.axis]: axis } };
}

/** "3 nodes, 12 deviations, 40 causes, 55 consequences" and so on, leaving out what there is none of. */
export function countsText(counts: Report['counts']): string {
  const consequences = counts.consequences ?? counts.causes;
  const words: [number, string, string][] = [
    [counts.nodes, 'node', 'nodes'],
    [counts.deviations, 'deviation', 'deviations'],
    [counts.causes, 'cause', 'causes'],
    [consequences, 'consequence', 'consequences'],
    [counts.safeguards, 'safeguard', 'safeguards'],
    [counts.recommendations, 'recommendation', 'recommendations'],
    [counts.lopa, 'LOPA sheet', 'LOPA sheets'],
    [counts.checklists ?? 0, 'checklist', 'checklists'],
    [counts.questions ?? 0, 'checklist question', 'checklist questions'],
  ];
  const found = words.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  return found.length ? found.join(', ') : 'Nothing yet';
}

/** The new study's name: the old file's, marked as the update. */
export function suggestedName(source: string): string {
  const name = source.split(/[\\/]/).pop() ?? 'PHA';
  return `${name.replace(/\.[^.]*$/, '')} update.hazw`;
}
