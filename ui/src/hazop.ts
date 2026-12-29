// The team's own HAZOP layout, as the screen reads it. Pure logic, so it is easy to test.
// The shapes match crates/hazwright-core/src/hazop.rs, which alone saves them.
import { newId, type Column } from './columns';
import type { Entries, Entry } from './model';

export type NodeType = { id: string; name: string; deviations: string[] };

export type HazopSetup = {
  columns: Column[];
  nodeFields: Column[];
  nodeTypes: NodeType[];
  guidewords: string[];
  parameters: string[];
};

export type HazopEdit =
  | { change: 'columns'; columns: Column[] }
  | { change: 'nodeFields'; fields: Column[] }
  | { change: 'nodeTypes'; types: NodeType[] }
  | { change: 'words'; guidewords: string[]; parameters: string[] };

export const HAZOP_ID = 'setup:hazop';
const EMPTY: HazopSetup = { columns: [], nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] };

const read = new WeakMap<Entry, HazopSetup>();

/** Every study holds a setup. The empty one only covers the moment before it loads. */
export function setupOf(entries: Entries): HazopSetup {
  const entry = entries.get(HAZOP_ID);
  if (!entry) return EMPTY;
  let setup = read.get(entry);
  if (!setup) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<HazopSetup>;
      setup = parsed && typeof parsed === 'object' ? { ...EMPTY, ...parsed } : EMPTY;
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

/** The name of the box for one column of one cause, used to move the cursor there. */
export function cellName(column: Column, scenario: string): string {
  if (column.id === 'cause') return `${scenario}:text`;
  if (column.id === 'consequence') return `${scenario}:detail`;
  if (column.id === 'safeguards') return `add:safeguard:${scenario}`;
  if (column.id === 'recommendations') return `add:recommendation:${scenario}`;
  return `${scenario}:col:${column.id}`;
}

/** Where the cursor goes once a cause has been typed: the next box to fill. */
export function boxAfterCause(columns: Column[], scenario: string): string {
  const shown = columns.filter((c) => !c.hidden);
  const next = shown.slice(shown.findIndex((c) => c.id === 'cause') + 1).find((c) => c.type !== 'risk');
  return cellName(next ?? shown.find((c) => c.id === 'cause')!, scenario);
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
