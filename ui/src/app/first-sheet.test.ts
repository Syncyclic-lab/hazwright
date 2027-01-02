import { expect, test } from 'vitest';
import { firstSheet } from './first-sheet';

const data = (mode: Parameters<typeof firstSheet>[0], method?: Parameters<typeof firstSheet>[1]) => {
  const made = firstSheet(mode, method)!;
  return { made, json: JSON.parse((made.action as { json: string }).json) };
};

test('a study of one method opens its own sheet, with the cursor in its first row', () => {
  for (const [mode, method, code] of [
    ['dha', undefined, 'dha'], ['whatif-checklist', undefined, 'whatif-checklist'],
    ['risk-assessment', undefined, 'tra'], ['risk-assessment', 'fmea', 'fmea'], ['risk-assessment', 'custom', 'custom'],
  ] as const) {
    const { made, json } = data(mode, method);
    const [sheet] = json.assessments;
    expect(sheet.schema.code).toBe(code);
    const [row, column] = made.open!.cell!.split(':');
    expect(made.open).toMatchObject({ view: 'methodologies', assessmentId: sheet.id, groupId: sheet.groups[0].id });
    expect(sheet.groups[0].rows[0].id).toBe(row);
    expect(sheet.schema.columns.find((c: { id: string }) => c.id === column)?.type).toBe('text');
  }
});

test('a bowtie study opens a blank diagram, and the others need nothing', () => {
  expect(data('bowtie-only').json.diagrams).toHaveLength(1);
  for (const mode of ['hazop-lopa', 'hazop-only', 'lopa-only', 'pid-pha', 'checklists-only'] as const) expect(firstSheet(mode)).toBeNull();
});
