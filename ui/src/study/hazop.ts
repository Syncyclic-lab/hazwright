// The team's own HAZOP layout, as the screen reads it. Pure logic, so it is easy to test.
// The shapes match crates/hazwright-core/src/hazop.rs, which alone saves them.
import type { Action } from './api';
import { newId, type Column } from './columns';
import { DEFAULT_DEVIATIONS, type Entries, type Entry } from './model';

export type NodeType = { id: string; name: string; deviations: string[] };

export type AutoLopaRule = {
  enabled: boolean;
  minSeverityId: string;
  causeCategoryColumnId: string;
};

export const EMPTY_AUTO_LOPA: AutoLopaRule = {
  enabled: false,
  minSeverityId: '',
  causeCategoryColumnId: '',
};

/** What the progress count counts. `auto` until someone chooses. `progress.ts` reads it. */
export type ProgressRule = {
  by: 'auto' | 'causes' | 'column' | 'hidden';
  /** The pick-list column, when counting by column. */
  column: string;
  /** The choices that count as done; empty means any answer. */
  done: string[];
};

export const AUTO_PROGRESS: ProgressRule = { by: 'auto', column: '', done: [] };

export type HazopSetup = {
  columns: Column[];
  nodeFields: Column[];
  nodeTypes: NodeType[];
  guidewords: string[];
  parameters: string[];
  autoLopa?: AutoLopaRule;
  progress?: ProgressRule;
};

export type HazopEdit =
  | { change: 'columns'; columns: Column[] }
  | { change: 'nodeFields'; fields: Column[] }
  | { change: 'nodeTypes'; types: NodeType[] }
  | { change: 'words'; guidewords: string[]; parameters: string[] }
  | { change: 'autoLopa'; rule: AutoLopaRule }
  | { change: 'progress'; rule: ProgressRule };

export const HAZOP_ID = 'setup:hazop';
const EMPTY: HazopSetup = {
  columns: [],
  nodeFields: [],
  nodeTypes: [],
  guidewords: [],
  parameters: [],
  autoLopa: EMPTY_AUTO_LOPA,
};

const read = new WeakMap<Entry, HazopSetup>();

/** Every study holds a setup. The empty one only covers the moment before it loads. */
export function setupOf(entries: Entries): HazopSetup {
  const entry = entries.get(HAZOP_ID);
  if (!entry) return EMPTY;
  let setup = read.get(entry);
  if (!setup) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<HazopSetup>;
      setup =
        parsed && typeof parsed === 'object'
          ? { ...EMPTY, ...parsed, autoLopa: { ...EMPTY_AUTO_LOPA, ...(parsed.autoLopa ?? {}) } }
          : EMPTY;
    } catch {
      setup = EMPTY;
    }
    read.set(entry, setup);
  }
  return setup;
}

/** Where a column's value is kept in an entry's values. */
export const valueKey = (column: string) => `col.${column}`;

/** The rating point of the matrix that a risk column shows. */
export const stageOf = (column: Column) => column.id.slice('risk:'.length);

/**
 * Every column of the worksheet, in order. The risk matrix decides which rating
 * columns exist; the setup remembers where the team put them. A rating point the
 * setup has not seen goes after the consequence (the first) or the safeguards.
 */
export function layout(setup: HazopSetup, stages: { id: string; name: string }[]): Column[] {
  const columns = setup.columns.flatMap((column): Column[] => {
    if (column.type !== 'risk') return [column];
    const stage = stages.find((s) => s.id === stageOf(column));
    return stage ? [{ ...column, name: stage.name }] : [];
  });
  stages.forEach((stage, i) => {
    const id = `risk:${stage.id}`;
    if (columns.some((c) => c.id === id)) return;
    const after = columns.findIndex((c) => c.id === (i === 0 ? 'consequence' : 'safeguards'));
    let at = after < 0 ? columns.length : after + 1;
    while (columns[at]?.type === 'risk') at++;
    columns.splice(at, 0, {
      id,
      name: stage.name,
      type: 'risk',
      choices: [],
      width: 'narrow',
      hidden: false,
      builtin: false,
    });
  });
  return columns;
}

const NEVER_CAUSE_SIDE = new Set(['cause', 'consequence', 'safeguards', 'recommendations']);

/**
 * The team's own columns that belong to the cause rather than to each consequence:
 * those placed before the Consequence column (hidden ones included), other than the
 * cause itself, ratings, safeguards, recommendations and `perRow` columns. Their values
 * live on the cause record; every other column's value lives on the scenario (one consequence).
 * Pass `layout(setup, stages)`, or the setup's columns.
 */
export function causeSideColumns(columns: Column[]): Column[] {
  const at = columns.findIndex((c) => c.id === 'consequence');
  if (at <= 0) return [];
  return columns.slice(0, at).filter((c) => !NEVER_CAUSE_SIDE.has(c.id) && c.type !== 'risk' && !c.perRow);
}

/** Is this column one of the cause-side columns (see `causeSideColumns`)? */
export function isCauseSide(columns: Column[], id: string): boolean {
  return causeSideColumns(columns).some((c) => c.id === id);
}

/** Columns shown once per cause, merged beside its sub-rows: the cause and the cause-side columns. */
export function isMergedColumn(columns: Column[], id: string): boolean {
  return id === 'cause' || isCauseSide(columns, id);
}

/**
 * The name of the box for one column of one consequence, used to move the cursor there.
 * The cause and cause-side columns are boxes of the cause record: pass `cause` to name
 * the cause box. A cause-side column named after the scenario is found by the screen.
 */
export function cellName(column: Column, scenario: string, cause?: string): string {
  if (column.id === 'cause') return `${cause ?? scenario}:text`;
  if (column.id === 'consequence') return `${scenario}:detail`;
  if (column.id === 'safeguards') return `add:safeguard:${scenario}`;
  if (column.id === 'recommendations') return `add:recommendation:${scenario}`;
  return `${scenario}:col:${column.id}`;
}
/**
 * Where the cursor goes once a cause has been typed: the next box to fill.
 * `scenario` is the cause's first consequence; `cause` the cause record.
 */
export function boxAfterCause(columns: Column[], scenario: string, cause?: string): string {
  const shown = columns.filter((c) => !c.hidden);
  const side = new Set(causeSideColumns(columns).map((c) => c.id));
  const next = shown.slice(shown.findIndex((c) => c.id === 'cause') + 1).find((c) => c.type !== 'risk');
  const target = next ?? shown.find((c) => c.id === 'cause')!;
  if (cause && side.has(target.id)) return `${cause}:col:${target.id}`;
  return cellName(target, scenario, cause);
}

/** What a person's own column says for one entry, in words. */
export function ownText(column: Column, entry: Pick<Entry, 'values'>): string {
  const value = entry.values[valueKey(column.id)] ?? '';
  return column.type === 'list' ? (column.choices.find((c) => c.id === value)?.name ?? '') : value;
}

/** A guideword and a parameter as people say them: "More" and "Flow" make "More flow". */
export function deviationName(guideword: string, parameter: string): string {
  if (!guideword || !parameter) return guideword || parameter;
  return `${guideword} ${parameter.charAt(0).toLowerCase()}${parameter.slice(1)}`;
}

export const newNodeType = (name: string): NodeType => ({ id: newId(), name, deviations: [] });

/** Where a node keeps the id of its type. A node from before types were kept has none. */
export const NODE_TYPE_KEY = 'node.type';

/** The node's type, or nothing when none was kept or the team has since taken the type away. */
export const nodeTypeOf = (setup: HazopSetup, node: Pick<Entry, 'values'>): NodeType | undefined =>
  setup.nodeTypes.find((t) => t.id === node.values[NODE_TYPE_KEY]);

/** A new node with the deviations of a type, or of the first type when none was chosen. */
export function newNodeAction(setup: HazopSetup, name: string, typeId?: string): Action {
  const type = setup.nodeTypes.find((t) => t.id === typeId) ?? setup.nodeTypes[0];
  return {
    do: 'addNode',
    name,
    intent: '',
    deviations: type?.deviations ?? DEFAULT_DEVIATIONS,
    values: type ? { [NODE_TYPE_KEY]: type.id } : {},
  };
}

/** The deviations a type has that are not in `have`, whatever the capitals. */
export function missingDeviations(type: NodeType, have: string[]): string[] {
  const key = (name: string) => name.trim().toLowerCase();
  const seen = new Set(have.map(key));
  return type.deviations.filter((d) => !seen.has(key(d)) && seen.add(key(d)));
}

/** Gives a node another type, and adds these deviations to it. Nothing on the node is taken away. */
export const nodeTypeActions = (node: string, type: NodeType, add: string[]): Action[] => [
  { do: 'setValues', id: node, values: { [NODE_TYPE_KEY]: type.id } },
  ...add.map((name): Action => ({ do: 'addDeviation', node, name })),
];
