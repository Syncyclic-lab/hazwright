import { expect, it, vi } from 'vitest';
import { buildIndex, toEntries, type Entry } from '../../study/model';
import { causeItems, consequenceItems, rightClickItems, type RowPlace } from './row-menus';
import type { LiveCtx } from './types';

const entry = (kind: Entry['kind'], id: string, more: Partial<Entry> = {}): Entry => ({
  id, kind, parent: null, item: null, position: 0, text: '', detail: '', values: {}, ...more,
});
const entries = toEntries([
  entry('cause', 'c1', { text: 'Pump trips' }),
  entry('scenario', 's1', { parent: 'c1', detail: 'Loss of flow' }),
  entry('scenario', 's2', { parent: 'c1', position: 1 }),
]);
const ctx = {
  entries,
  index: buildIndex(entries),
  edits: { copyCause: vi.fn(), copyScenario: vi.fn(), copyScenarioTo: vi.fn(), moveConsequence: vi.fn() },
  onOpenBowtie: vi.fn(),
  copyFullCause: vi.fn(),
  setCopiedConsequence: vi.fn(),
  copiedConsequence: { id: 's9', label: 'Overpressure', causeId: 'c9' },
  copiedCause: null,
  copiedCell: null,
  copiedSlice: null,
  planClear: () => null,
} as unknown as LiveCtx;
const row: RowPlace = {
  nodeId: 'n1', deviationId: 'd1', causeId: 'c1', causeRef: '1.1.1', causeAt: 0, causeCount: 1,
  scenarioId: 's1', ref: '1.1.1a', subAt: 0, subCount: 2, lastScenarioId: 's2',
};
const pick = (items: { name: string; run: () => void }[], name: string) => items.find((i) => i.name === name)!.run();

it('Duplicate copies in place, and Copy keeps one to paste later', () => {
  pick(causeItems(row, ctx), 'Duplicate cause');
  expect(ctx.edits.copyCause).toHaveBeenCalledWith('c1');
  pick(causeItems(row, ctx), 'Copy cause');
  expect(ctx.copyFullCause).toHaveBeenCalledWith('c1', '1.1.1', 'copy');
  pick(consequenceItems(row, ctx), 'Duplicate consequence');
  expect(ctx.edits.copyScenario).toHaveBeenCalledWith('s1');
  pick(consequenceItems(row, ctx), 'Copy consequence');
  expect(ctx.setCopiedConsequence).toHaveBeenCalledWith({ id: 's1', label: 'Loss of flow', causeId: 'c1' });
});

it('offers no bowtie for an empty consequence', () => {
  const names = (scenarioId: string) => consequenceItems({ ...row, scenarioId }, ctx).map((i) => i.name);
  expect(names('s1')).toContain('Open bowtie');
  expect(names('s2')).not.toContain('Open bowtie');
});

it('lists everything once on a right click, after the row that was clicked', () => {
  const cell = { cell: 's1:detail', causeId: 'c1', scenarioId: 's1', deviationId: 'd1', nodeId: 'n1', columnId: 'consequence', ref: '1.1.1a' };
  const items = rightClickItems(row, cell, 'Consequence', ctx);
  const names = items.map((i) => i.name);
  expect(new Set(names).size).toBe(names.length);
  for (const { name } of [...causeItems(row, ctx), ...consequenceItems(row, ctx)]) expect(names).toContain(name);
  pick(items, 'Paste consequence (“Overpressure”)');
  expect(ctx.edits.copyScenarioTo).toHaveBeenCalledWith('s9', 'c1', 's1');
});
