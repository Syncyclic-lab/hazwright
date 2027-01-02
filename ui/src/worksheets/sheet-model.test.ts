import { describe, expect, it } from 'vitest';
import { KEY as LOPA_KEY } from '../study/lopa';
import { buildIndex, toEntries, type Entry, type Kind } from '../study/model';
import {
  buildConsequenceCatalog,
  buildMergeAction,
  buildSheetRows,
  computeDeleteImpact,
  cutCauseNote,
  neighbourCause,
  planDuplicateCauseMerges,
  resolveActiveRowTarget,
  sameSafeguardsActions,
  scopeShowing,
  suggestConsequences,
} from './sheet-model';

const entry = (
  id: string,
  kind: Kind,
  parent: string | null,
  position: number,
  more: Partial<Entry> = {},
): Entry => ({
  id,
  kind,
  parent,
  item: null,
  position,
  text: '',
  detail: '',
  values: {},
  ...more,
});

function sampleEntries() {
  return toEntries([
    entry('n1', 'node', null, 0, { text: 'Feed drum' }),
    entry('d1', 'deviation', 'n1', 0, { text: 'High level' }),
    entry('d2', 'deviation', 'n1', 1, { text: 'Low level' }),

    // Cause 1: 3 consequences
    entry('c1', 'cause', 'd1', 0, { text: 'Level transmitter reads low' }),
    entry('s1a', 'scenario', 'c1', 0, { detail: 'Drum overfills' }),
    entry('s1b', 'scenario', 'c1', 1, { detail: 'Relief valve lifts to flare' }),
    entry('s1c', 'scenario', 'c1', 2, { detail: 'Liquid carryover to compressor' }),

    // Blank cause (e.g. stray Ctrl+Enter): skipped in numbering
    entry('cBlank', 'cause', 'd1', 1, { text: '' }),
    entry('sBlank', 'scenario', 'cBlank', 0, { detail: '' }),

    // Cause 2: 1 consequence
    entry('c2', 'cause', 'd1', 2, { text: 'Outlet valve fails closed' }),
    entry('s2', 'scenario', 'c2', 0, { detail: 'Drum overfills' }),

    // Duplicate of Cause 2 in same deviation (different casing/spacing)
    entry('c2dup', 'cause', 'd1', 3, { text: '  outlet valve   fails closed ' }),
    entry('s2dup', 'scenario', 'c2dup', 0, { detail: 'Upstream pump deadheads' }),

    // Same cause wording in a DIFFERENT deviation (must not merge across deviations)
    entry('cOtherDev', 'cause', 'd2', 0, { text: 'Outlet valve fails closed' }),
    entry('sOtherDev', 'scenario', 'cOtherDev', 0, { detail: 'Pump cavitates' }),

    // LOPA sheets linked to specific scenarios
    entry('lopa1', 'lopa', null, 0, { text: 'Overfill LOPA', values: { [LOPA_KEY.from]: 's1a' } }),
    entry('lopa2', 'lopa', null, 1, { text: 'Carryover LOPA', values: { [LOPA_KEY.from]: 's1c' } }),
  ]);
}

describe('buildSheetRows (rowSpan grouping and numbering)', () => {
  it('assigns 1.1.1a/b/c for multi-consequence causes, 1.1.2 for single, and skips blank causes', () => {
    const entries = sampleEntries();
    const index = buildIndex(entries);
    const groups = buildSheetRows(index, entries, 1, 1, 'd1');

    expect(groups.map((g) => ({ id: g.cause.id, ref: g.causeRef, span: g.span, blank: g.isBlank }))).toEqual([
      { id: 'c1', ref: '1.1.1', span: 3, blank: false },
      { id: 'cBlank', ref: '–', span: 1, blank: true },
      { id: 'c2', ref: '1.1.2', span: 1, blank: false },
      { id: 'c2dup', ref: '1.1.3', span: 1, blank: false },
    ]);

    expect(groups[0]!.rows.map((r) => ({ id: r.scenario.id, letter: r.letter, ref: r.ref }))).toEqual([
      { id: 's1a', letter: 'a', ref: '1.1.1a' },
      { id: 's1b', letter: 'b', ref: '1.1.1b' },
      { id: 's1c', letter: 'c', ref: '1.1.1c' },
    ]);

    expect(groups[1]!.rows.map((r) => ({ id: r.scenario.id, letter: r.letter, ref: r.ref }))).toEqual([
      { id: 'sBlank', letter: '', ref: '–' },
    ]);

    expect(groups[2]!.rows.map((r) => ({ id: r.scenario.id, letter: r.letter, ref: r.ref }))).toEqual([
      { id: 's2', letter: '', ref: '1.1.2' },
    ]);
  });

  it('supports legacy scenarios sitting directly under a deviation', () => {
    const entries = toEntries([
      entry('n1', 'node', null, 0, { text: 'Node 1' }),
      entry('d1', 'deviation', 'n1', 0, { text: 'No flow' }),
      entry('s1', 'scenario', 'd1', 0, { text: 'Pump trips', detail: 'Loss of feed' }),
    ]);
    const index = buildIndex(entries);
    const groups = buildSheetRows(index, entries, 2, 3, 'd1');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.isLegacy).toBe(true);
    expect(groups[0]!.causeRef).toBe('2.3.1');
    expect(groups[0]!.rows[0]!.ref).toBe('2.3.1');
    expect(groups[0]!.rows[0]!.letter).toBe('');
  });
});

describe('consequence suggestions', () => {
  it('collects unique consequence wordings with usage counts and ranks matches', () => {
    const entries = sampleEntries();
    const catalog = buildConsequenceCatalog(entries);
    expect(catalog.usage.get('drum overfills')).toBe(2);
    expect(catalog.usage.get('relief valve lifts to flare')).toBe(1);

    const hits = suggestConsequences(catalog, 'drum');
    expect(hits.map((h) => h.text)).toEqual(['Drum overfills']);

    // Excludes currently saved wording so it does not suggest itself
    expect(suggestConsequences(catalog, 'drum', 'Drum overfills')).toEqual([]);
  });
});

describe('sameSafeguardsActions', () => {
  it('builds one batch of addItem actions and deduplicates wording', () => {
    const actions = sameSafeguardsActions('s1b', [
      'High level alarm LAH-101',
      '  high level alarm   lah-101 ',
      '',
      'LSHH-103 trip',
    ]);
    expect(actions).toEqual([
      { do: 'addItem', scenario: 's1b', kind: 'safeguard', text: 'High level alarm LAH-101' },
      { do: 'addItem', scenario: 's1b', kind: 'safeguard', text: 'LSHH-103 trip' },
    ]);
  });
});

describe('planDuplicateCauseMerges and buildMergeAction', () => {
  it('finds duplicate causes within a deviation without crossing deviations', () => {
    const entries = sampleEntries();
    const index = buildIndex(entries);

    const devGroups = planDuplicateCauseMerges(index, entries, { kind: 'deviation', deviationId: 'd1' });
    expect(devGroups).toHaveLength(1);
    expect(devGroups[0]!.into.id).toBe('c2');
    expect(devGroups[0]!.from.map((c) => c.id)).toEqual(['c2dup']);
    expect(devGroups[0]!.consequences).toEqual(['Drum overfills', 'Upstream pump deadheads']);
    expect(devGroups[0]!.mergedCount).toBe(1);

    const action = buildMergeAction(devGroups);
    expect(action).toEqual({ do: 'mergeCauses', into: 'c2', from: ['c2dup'] });

    // d2 has no duplicates of its own
    expect(planDuplicateCauseMerges(index, entries, { kind: 'deviation', deviationId: 'd2' })).toEqual([]);
    expect(buildMergeAction([])).toBeNull();
  });

  it('wraps multiple duplicate groups into a single batch for one Undo step', () => {
    const entries = toEntries([
      entry('n1', 'node', null, 0, { text: 'N1' }),
      entry('d1', 'deviation', 'n1', 0, { text: 'D1' }),
      entry('c1', 'cause', 'd1', 0, { text: 'Valve fails closed' }),
      entry('s1', 'scenario', 'c1', 0, { detail: 'A' }),
      entry('c2', 'cause', 'd1', 1, { text: 'Valve fails closed' }),
      entry('s2', 'scenario', 'c2', 0, { detail: 'B' }),
      entry('c3', 'cause', 'd1', 2, { text: 'Pump trips' }),
      entry('s3', 'scenario', 'c3', 0, { detail: 'C' }),
      entry('c4', 'cause', 'd1', 3, { text: 'pump trips' }),
      entry('s4', 'scenario', 'c4', 0, { detail: 'D' }),
    ]);
    const index = buildIndex(entries);
    const groups = planDuplicateCauseMerges(index, entries, { kind: 'study' });
    expect(groups).toHaveLength(2);
    expect(buildMergeAction(groups)).toEqual({
      do: 'batch',
      label: 'merge rows with the same cause',
      actions: [
        { do: 'mergeCauses', into: 'c1', from: ['c2'] },
        { do: 'mergeCauses', into: 'c3', from: ['c4'] },
      ],
    });
  });
});

describe('cutting a cause', () => {
  it('names the LOPA sheets that lose their scenario, and says nothing when there are none', () => {
    const entries = sampleEntries();
    const index = buildIndex(entries);
    expect(cutCauseNote(computeDeleteImpact(entries, index, ['c1']))).toBe(
      'The cut cause has LOPA sheets “Overfill LOPA” and “Carryover LOPA”. They have no scenario now. Pasting the cause links them again.',
    );
    expect(cutCauseNote({ ...computeDeleteImpact(entries, index, ['c1']), lopaSheets: ['Overfill LOPA'] })).toBe(
      'The cut cause has LOPA sheet “Overfill LOPA”. It has no scenario now. Pasting the cause links it again.',
    );
    expect(cutCauseNote(computeDeleteImpact(entries, index, ['c2']))).toBeNull();
  });

  it('moves to the cause above, else the one below, in the same deviation only', () => {
    const entries = sampleEntries();
    const index = buildIndex(entries);
    expect(neighbourCause(entries, index, 'c2')).toBe('cBlank');
    expect(neighbourCause(entries, index, 'c1')).toBe('cBlank');
    expect(neighbourCause(entries, index, 'c2dup')).toBe('c2');
    expect(neighbourCause(entries, index, 'cOtherDev')).toBeNull();
    expect(neighbourCause(entries, index, 'gone')).toBeNull();
  });
});

describe('computeDeleteImpact', () => {
  it('counts causes, consequences, and unlinked LOPA sheets for single and bulk deletes', () => {
    const entries = sampleEntries();
    const index = buildIndex(entries);

    // Single consequence with LOPA
    const scImpact = computeDeleteImpact(entries, index, ['s1a']);
    expect(scImpact.causeCount).toBe(0);
    expect(scImpact.consequenceCount).toBe(1);
    expect(scImpact.lopaSheets).toEqual(['Overfill LOPA']);

    // Whole cause with 3 consequences and 2 LOPA sheets
    const causeImpact = computeDeleteImpact(entries, index, ['c1']);
    expect(causeImpact.causeCount).toBe(1);
    expect(causeImpact.consequenceCount).toBe(3);
    expect(causeImpact.lopaSheets).toEqual(['Overfill LOPA', 'Carryover LOPA']);

    // Bulk delete of two causes
    const bulkImpact = computeDeleteImpact(entries, index, ['c1', 'c2']);
    expect(bulkImpact.causeCount).toBe(2);
    expect(bulkImpact.consequenceCount).toBe(4);
    expect(bulkImpact.lopaSheets).toEqual(['Overfill LOPA', 'Carryover LOPA']);

    // Whole node
    const nodeImpact = computeDeleteImpact(entries, index, ['n1']);
    expect(nodeImpact.causeCount).toBe(5);
    expect(nodeImpact.consequenceCount).toBe(7);
    expect(nodeImpact.lopaSheets).toEqual(['Overfill LOPA', 'Carryover LOPA']);
  });
});

describe('resolveActiveRowTarget (keyboard flow helper)', () => {
  it('resolves cause and scenario from a sub-row or from a merged cause cell', () => {
    const entries = sampleEntries();
    const index = buildIndex(entries);

    expect(resolveActiveRowTarget(entries, index, 's1b', 'c1')).toEqual({
      causeId: 'c1',
      scenarioId: 's1b',
    });

    // Focus in merged Cause cell (no specific scenario, falls back to last sub-row)
    expect(resolveActiveRowTarget(entries, index, null, 'c1')).toEqual({
      causeId: 'c1',
      scenarioId: 's1c',
    });

    expect(resolveActiveRowTarget(entries, index, null, null)).toEqual({
      causeId: null,
      scenarioId: null,
    });
  });
});

describe('scopeShowing', () => {
  const entries = toEntries([
    entry('n1', 'node', null, 0),
    entry('d1', 'deviation', 'n1', 0),
    entry('s1', 'scenario', 'd1', 0),
  ]);
  it('leaves the whole study only for a box that is not there', () => {
    expect(scopeShowing('study', 'n1:text', entries)).toBe('node');
    expect(scopeShowing('study', 'd1:text', entries)).toBe('deviation');
    expect(scopeShowing('node', 'd1:text', entries)).toBe('deviation');
    for (const cell of ['s1:detail', 'add:cause:d1']) expect(scopeShowing('study', cell, entries)).toBe('study');
  });
  it('keeps a view that has the box', () => {
    expect(scopeShowing('node', 'n1:detail', entries)).toBe('node');
    expect(scopeShowing('deviation', 'n1:detail', entries)).toBe('deviation');
  });
});
