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

  it('offers the recommendation details and Consequence category after Recommendations', () => {
    const recIdx = ROLES.findIndex(([role]) => role === 'recommendations');
    expect(ROLES.slice(recIdx + 1, recIdx + 5)).toEqual([
      ['recommendationOwner', 'Recommendation owner'],
      ['recommendationDue', 'Recommendation due date'],
      ['recommendationStatus', 'Recommendation status'],
      ['category', 'Consequence category'],
    ]);
    const tables = [table(['Cause', 'Cat']), table(['Cause', 'Cat']), table(['Other', 'Col'])];
    const next = setRole(plan, tables, 0, 1, 'category');
    expect(next.tables.map((t) => t.roles[1])).toEqual(['category', 'category', 'keep']);
  });

  it('asks for a new guess when the heading row moves', () => {
    expect(setHeaderRow(plan, 1, 3).tables[1]).toEqual({ include: true, headerRow: 3, roles: [] });
  });
});

describe('words on the screen', () => {
  it('counts causes and consequences, leaving out zeroes', () => {
    const counts = { nodes: 1, deviations: 2, causes: 2, consequences: 3, safeguards: 0, recommendations: 0, lopa: 0 };
    expect(countsText(counts)).toBe('1 node, 2 deviations, 2 causes, 3 consequences');
  });

  it('handles singular counts and legacy payloads without consequences', () => {
    expect(countsText({ nodes: 1, deviations: 1, causes: 1, consequences: 1, safeguards: 1, recommendations: 1, lopa: 1 }))
      .toBe('1 node, 1 deviation, 1 cause, 1 consequence, 1 safeguard, 1 recommendation, 1 LOPA sheet');
    expect(countsText({ nodes: 1, deviations: 2, causes: 2, safeguards: 0, recommendations: 0, lopa: 0 }))
      .toBe('1 node, 2 deviations, 2 causes, 2 consequences');
    expect(countsText({ nodes: 0, deviations: 0, causes: 0, consequences: 0, safeguards: 0, recommendations: 0, lopa: 0 }))
      .toBe('Nothing yet');
  });

  it('says how many checklists and questions come in', () => {
    const counts = { nodes: 1, deviations: 1, causes: 0, safeguards: 0, recommendations: 0, lopa: 0, checklists: 2, questions: 30 };
    expect(countsText(counts)).toBe('1 node, 1 deviation, 2 checklists, 30 checklist questions');
  });

  it('names the new study after the old file', () => {
    expect(suggestedName('C:\\work\\Unit 4 HAZOP 2021.xlsx')).toBe('Unit 4 HAZOP 2021 update.hazw');
  });
});
