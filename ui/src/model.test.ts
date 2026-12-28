import { describe, expect, it } from 'vitest';
import { applyPatch, buildIndex, causesUsing, linkedItems, sameWording, suggest, toEntries, type Entry } from './model';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id,
  kind,
  parent: null,
  item: null,
  position: 0,
  text: id,
  detail: '',
  values: {},
  ...more,
});

const study = toEntries([
  entry('s1', 'scenario', { text: 'Pump stops', position: 1 }),
  entry('s0', 'scenario', { text: 'Valve shuts', position: 0 }),
  entry('trip', 'safeguard', { text: 'LSHH-103 trip closes XV-103' }),
  entry('alarm', 'safeguard', { text: 'High level alarm' }),
  entry('l1', 'link', { parent: 's0', item: 'trip' }),
  entry('l2', 'link', { parent: 's1', item: 'trip' }),
]);
const index = buildIndex(study);
const ids = (items: Entry[]) => items.map((i) => i.id);
const find = (typed: string, taken: string[] = []) =>
  ids(suggest(index.items.safeguard, typed, index.usage, new Set(taken)));

describe('suggest', () => {
  it('matches the start of the text or of any word, such as a tag', () => {
    expect(find('lsh')).toEqual(['trip']);
    expect(find('alar')).toEqual(['alarm']);
    expect(find('closes trip')).toEqual(['trip']);
  });
  it('offers nothing for empty text, exact wording or items already in the cell', () => {
    expect(find('  ')).toEqual([]);
    expect(find('high level ALARM')).toEqual([]);
    expect(find('l', ['trip'])).toEqual(['alarm']);
  });
  it('puts text that starts with the typing first', () => {
    expect(find('l')).toEqual(['trip', 'alarm']);
  });
});

describe('the screen copy of the study', () => {
  it('follows additions, changes and deletions', () => {
    const next = applyPatch(study, {
      undo: null,
      redo: null,
      changes: [
        { id: 'alarm', before: study.get('alarm')!, after: null },
        { id: 'n', before: null, after: entry('n', 'node') },
      ],
    });
    expect([next.has('alarm'), next.has('n'), study.has('alarm')]).toEqual([false, true, true]);
  });
  it('lists causes in order and shows where a shared safeguard is used', () => {
    expect(ids(linkedItems(study, index, 's0', 'safeguard').map((l) => l.item))).toEqual(['trip']);
    expect(causesUsing(study, 'trip')).toEqual(['Valve shuts', 'Pump stops']);
    expect(index.usage.get('trip')).toBe(2);
  });
});

describe('sameWording', () => {
  it('ignores capitals and spacing, as the study file does', () => {
    expect(sameWording('lshh-103  trip ', 'LSHH-103 trip')).toBe(true);
    expect(sameWording('LSHH-103 trip', 'LSHH-104 trip')).toBe(false);
  });
});
