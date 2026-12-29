import { describe, expect, it } from 'vitest';
import { countsText, ROLES, setHeaderRow, setRole, suggestedName, type ImportPlan, type TableView } from './import';

const table = (headings: string[]): TableView => ({ name: '', headings, top: [], samples: [], rows: 0 });
const plan: ImportPlan = {
  tables: [0, 1, 2].map(() => ({ include: true, headerRow: 0, roles: ['keep', 'keep'] })),
  ratings: { severity: {}, likelihood: {} },
  splitLines: true,
  reviewColumn: true,
};

describe('matching columns', () => {
  it('changes tables with the same headings together', () => {
    const tables = [table(['A', 'B']), table(['A', 'C']), table(['A', 'B'])];
    const next = setRole(plan, tables, 0, 1, 'cause');
    expect(next.tables.map((t) => t.roles[1])).toEqual(['cause', 'keep', 'cause']);
  });

  it('offers Consequence category right after Recommendations', () => {
    const recIdx = ROLES.findIndex(([role]) => role === 'recommendations');
    expect(ROLES[recIdx + 1]).toEqual(['category', 'Consequence category']);
    const tables = [table(['Cause', 'Cat']), table(['Cause', 'Cat']), table(['Other', 'Col'])];
    const next = setRole(plan, tables, 0, 1, 'category');
    expect(next.tables.map((t) => t.roles[1])).toEqual(['category', 'category', 'keep']);
  });

  it('asks for a new guess when the heading row moves', () => {
    expect(setHeaderRow(plan, 1, 3).tables[1]).toEqual({ include: true, headerRow: 3, roles: [] });
  });
});

describe('words on the screen', () => {
  it('counts only what there is', () => {
    const counts = { nodes: 1, deviations: 2, causes: 2, safeguards: 0, recommendations: 0, lopa: 0 };
    expect(countsText(counts)).toBe('1 node, 2 deviations, 2 causes');
  });

  it('names the new study after the old file', () => {
    expect(suggestedName('C:\\work\\Unit 4 HAZOP 2021.xlsx')).toBe('Unit 4 HAZOP 2021 update.hazw');
  });
});
