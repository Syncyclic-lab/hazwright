// The columns people define for themselves. Matches crates/hazwright-core/src/columns.rs.
// HAZOP and LOPA both use these, so nothing here knows about either.

export type ColumnType = 'text' | 'list' | 'risk';
export type Width = 'narrow' | 'normal' | 'wide';
export type Choice = { id: string; name: string; lopaIeId?: string };

export type Column = {
  id: string;
  name: string;
  type: ColumnType;
  choices: Choice[];
  width: Width;
  hidden: boolean;
  builtin: boolean;
  /** Answered for each consequence wherever the column stands, even before Consequence. */
  perRow?: boolean;
};

export const TYPE_NAMES: Record<ColumnType, string> = { text: 'Words', list: 'Pick list', risk: 'Risk rating' };
export const WIDTH_NAMES: Record<Width, string> = { narrow: 'Narrow', normal: 'Normal', wide: 'Wide' };

const PARTS: Record<Width, number> = { narrow: 2, normal: 4, wide: 6 };

/** Each shown column's share of the sheet, as a percentage. */
export function shares(columns: Column[]): number[] {
  const total = columns.reduce((sum, c) => sum + PARTS[c.width], 0);
  return columns.map((c) => (PARTS[c.width] / total) * 100);
}

export const newId = () => crypto.randomUUID();

export const newColumn = (name: string, type: ColumnType): Column => ({
  id: newId(),
  name,
  type,
  choices: [],
  width: 'normal',
  hidden: false,
  builtin: false,
});

/** A copy of the list with one entry moved up (-1) or down (1). */
export function moved<T>(list: T[], from: number, by: number): T[] {
  const to = Math.max(0, Math.min(list.length - 1, from + by));
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * The choices after someone edits them as lines of text. A line that reads the same
 * keeps its id. A reworded line keeps the id of the line it replaced, when the number
 * of lines has not changed, so rows that picked it follow the new wording.
 */
export function choicesFromLines(before: Choice[], text: string): Choice[] {
  const names = text
    .split('\n')
    .map((line) => line.split(/\s+/).filter(Boolean).join(' '))
    .filter(Boolean);
  const key = (name: string) => name.toLowerCase();
  const byName = new Map(before.map((c) => [key(c.name), c]));
  const kept = new Set(names.map(key));
  return names.map((name, i) => {
    let existing = byName.get(key(name));
    const replaced = before.length === names.length ? before[i] : undefined;
    if (!existing && replaced && !kept.has(key(replaced.name))) existing = replaced;
    return {
      id: existing?.id ?? newId(),
      name,
      ...(existing?.lopaIeId ? { lopaIeId: existing.lopaIeId } : {}),
    };
  });
}
