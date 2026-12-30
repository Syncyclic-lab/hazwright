import { describe, expect, it } from 'vitest';
import { buildIndex } from './model';
import {
  causeGroups,
  causeWording,
  compareRefs,
  countLabelOf,
  countOf,
  deviationCounts,
  filledCauseGroups,
  isBlankCauseGroup,
  isBlankScenario,
  locate,
  walkScenarios,
} from './study-walk';
import { entry, subrowStudy } from './walk-fixture';

describe('study-walk', () => {
  it('walks deviation > cause > scenario with 1.1.1a/b/c numbering, skips blank causes, and handles legacy rows', () => {
    const entries = subrowStudy();
    const index = buildIndex(entries);
    const slots = walkScenarios(entries, index);

    expect(slots.map((s) => ({ id: s.scenario.id, ref: s.ref, causeRef: s.causeRef, causeText: s.causeText, consequence: s.consequence }))).toEqual([
      { id: 's1a', ref: '1.1.1a', causeRef: '1.1.1', causeText: 'Level transmitter reads low', consequence: 'Drum overfills' },
      { id: 's1b', ref: '1.1.1b', causeRef: '1.1.1', causeText: 'Level transmitter reads low', consequence: 'Relief valve lifts to flare' },
      { id: 's1c', ref: '1.1.1c', causeRef: '1.1.1', causeText: 'Level transmitter reads low', consequence: 'Liquid carry-over to compressor' },
      { id: 's2', ref: '1.1.2', causeRef: '1.1.2', causeText: 'Outlet valve fails closed', consequence: 'Drum overfills' },
      { id: 'l1', ref: '1.2.1', causeRef: '1.2.1', causeText: 'Legacy cause wording', consequence: 'Legacy consequence' },
    ]);

    expect(countOf(slots)).toEqual({ causes: 3, consequences: 5 });
    expect(countLabelOf(slots)).toBe('3 causes, 5 consequences');
    expect(deviationCounts(index, 'd1', entries)).toEqual({ causes: 2, consequences: 4 });
    expect(deviationCounts(index, 'd2', entries)).toEqual({ causes: 1, consequences: 1 });
  });

  it('detects blank causes and blank scenarios accurately', () => {
    const entries = subrowStudy();
    const index = buildIndex(entries);
    expect(causeGroups(index, 'd1')).toHaveLength(3);
    expect(filledCauseGroups(index, 'd1', entries)).toHaveLength(2);
    expect(isBlankCauseGroup(index, entries.get('c3')!, entries)).toBe(true);
    expect(isBlankScenario(index, entries.get('s3')!, entries)).toBe(true);
    expect(isBlankCauseGroup(index, entries.get('c1')!, entries)).toBe(false);
    expect(isBlankCauseGroup(index, entries.get('l1')!, entries)).toBe(false);
  });

  it('locates scenarios, causes, and legacy scenarios and resolves causeWording', () => {
    const entries = subrowStudy();
    const atSub = locate(entries, 's1b');
    expect(atSub?.node.id).toBe('n1');
    expect(atSub?.deviation.id).toBe('d1');
    expect(atSub?.cause.id).toBe('c1');
    expect(atSub?.scenario.id).toBe('s1b');
    expect(causeWording(entries, entries.get('s1b')!)).toBe('Level transmitter reads low');

    const atCause = locate(entries, 'c1');
    expect(atCause?.deviation.id).toBe('d1');
    expect(causeWording(entries, entries.get('c1')!)).toBe('Level transmitter reads low');

    const atLegacy = locate(entries, 'l1');
    expect(atLegacy?.deviation.id).toBe('d2');
    expect(atLegacy?.cause.id).toBe('l1');
    expect(causeWording(entries, entries.get('l1')!)).toBe('Legacy cause wording');

    expect(locate(entries, 'missing')).toBeNull();
    expect(locate(entries, 'n1')).toBeNull();
  });

  it('compares refs numerically and by consequence letter', () => {
    const refs = ['1.1.10', '1.1.2', '1.1.1b', '1.1.1a', '1.1.1', '1.2.1', 'R10', 'R2', 'R1'];
    expect([...refs].sort(compareRefs)).toEqual(['1.1.1', '1.1.1a', '1.1.1b', '1.1.2', '1.1.10', '1.2.1', 'R1', 'R2', 'R10']);
  });

  it('treats a cause with only a cause-side custom value as non-blank', () => {
    const entries = subrowStudy([
      entry('c4', 'cause', { parent: 'd1', text: '', position: 3, values: { 'col.ref': 'C-9' } }),
      entry('s4', 'scenario', { parent: 'c4', position: 0 }),
    ]);
    const index = buildIndex(entries);
    expect(isBlankCauseGroup(index, entries.get('c4')!, entries)).toBe(false);
  });
});
