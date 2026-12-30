import { describe, expect, it } from 'vitest';
import { toEntries } from './model';
import {
  computePrepReadiness,
  defaultPrepData,
  parsePrepData,
  PREP_ID,
  PREP_NODE_PID_KEY,
  prepOf,
  setPrepAction,
} from './prep';

describe('prep (Gate 5 A23)', () => {
  it('seeds OSHA PSI and Ready-to-Meet checklists by default and round-trips cleanly', () => {
    const base = defaultPrepData();
    expect(base.psiChecklist.length).toBeGreaterThanOrEqual(8);
    expect(base.readyChecklist.length).toBeGreaterThanOrEqual(5);

    const updated = {
      ...base,
      scope: 'Unit 400 Distillation Overhead System',
      boundaries: 'From E-401 outlet flange to V-402 liquid knockout discharge',
      psiChecklist: base.psiChecklist.map((item, i) =>
        i === 0 ? { ...item, status: 'ready' as const, refDoc: 'DWG-400-01 Rev 4' } : i === 1 ? { ...item, status: 'gap' as const } : item,
      ),
      priorItems: [
        { id: 'pr1', kind: 'moc' as const, refCode: 'MOC-2025-14', summary: 'Added bypass around FV-401', status: 'open' as const },
      ],
      teamRoster: [
        { id: 'tm1', name: 'A. Rivera', role: 'Lead Operator', discipline: 'Operations' as const, company: 'Acme', confirmed: true },
        { id: 'tm2', name: 'B. Chen', role: 'Process Eng', discipline: 'Engineering' as const, company: 'Acme', confirmed: false },
      ],
      readyChecklist: base.readyChecklist.map((item, i) => (i < 3 ? { ...item, done: true } : item)),
    };

    const action = setPrepAction(updated);
    expect(action.section).toBe('prep');
    const entries = toEntries([
      { id: PREP_ID, kind: 'setup', parent: null, item: null, position: 0, text: 'prep', detail: action.json, values: {} },
      {
        id: 'n1',
        kind: 'node',
        parent: null,
        item: null,
        position: 0,
        text: 'Overhead Receiver V-402',
        detail: 'Separate condensed overhead vapor and liquid reflux',
        values: { [PREP_NODE_PID_KEY]: 'DWG-400-01' },
      },
      {
        id: 'n2',
        kind: 'node',
        parent: null,
        item: null,
        position: 1,
        text: 'Reflux Pump P-402A/B',
        detail: '',
        values: {},
      },
    ]);

    const loaded = prepOf(entries);
    expect(loaded.scope).toBe('Unit 400 Distillation Overhead System');
    expect(loaded.priorItems).toHaveLength(1);
    expect(loaded.teamRoster).toHaveLength(2);
    expect(parsePrepData(undefined).psiChecklist.length).toBe(base.psiChecklist.length);

    const stats = computePrepReadiness(loaded, entries);
    expect(stats).toMatchObject({
      nodeCount: 2,
      nodesWithIntent: 1,
      nodesWithPidRef: 1,
      psiReady: 1,
      psiGaps: 1,
      teamConfirmed: 1,
      teamTotal: 2,
      priorOpen: 1,
      readyDone: 3,
      readyTotal: base.readyChecklist.length,
      percent: 50,
    });
  });
});
