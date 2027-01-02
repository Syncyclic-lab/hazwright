import { describe, expect, it } from 'vitest';
import { toEntries, type Entries } from '../study/model';
import { deleteParkingLotItem, SESSIONS_ID, sessionsOf, setSessionsAction, updateParkingLotItem } from '../study/session-log';
import { entry } from '../study/walk-fixture';
import type { PidStudioData } from '../pid/pid-studio';
import {
  computePrepReadiness,
  defaultPrepData,
  editPrepAction,
  logPsiGapAction,
  markReadyAction,
  parsePrepData,
  PREP_ID,
  PREP_NODE_CONDITIONS_KEY,
  PREP_NODE_PID_KEY,
  prepNodeField,
  prepOf,
  psiGapLogged,
  readPrepNodeValue,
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

  it('matches real node fields for drawings and conditions and returns undefined when absent (Task 9 / H5)', () => {
    const col = (id: string, name: string) => ({
      id,
      name,
      type: 'text' as const,
      choices: [],
      width: 'normal' as const,
      hidden: false,
      builtin: false,
    });
    const baseSetup = { columns: [], nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] };

    expect(prepNodeField(baseSetup, 'drawing')).toBeUndefined();
    expect(prepNodeField(baseSetup, 'conditions')).toBeUndefined();

    const byId = { ...baseSetup, nodeFields: [col('drawing', 'Ref sheet'), col('cond', 'Operating Conditions')] };
    expect(prepNodeField(byId, 'drawing')?.id).toBe('drawing');
    expect(prepNodeField(byId, 'conditions')?.id).toBe('cond');

    const byName = { ...baseSetup, nodeFields: [col('f1', 'P&ID / Reference'), col('f2', 'Design conditions (P/T)')] };
    expect(prepNodeField(byName, 'drawing')?.id).toBe('f1');
    expect(prepNodeField(byName, 'conditions')?.id).toBe('f2');

    const byDrawingWord = { ...baseSetup, nodeFields: [col('f3', 'Drawings / References')] };
    expect(prepNodeField(byDrawingWord, 'drawing')?.id).toBe('f3');
    expect(prepNodeField(byDrawingWord, 'conditions')).toBeUndefined();

    // readPrepNodeValue prefers col.<field.id> and falls back to legacy prep.* when real field is empty
    const legacyNode = {
      id: 'n1',
      kind: 'node' as const,
      parent: null,
      item: null,
      position: 0,
      text: 'V-101',
      detail: '',
      values: { [PREP_NODE_PID_KEY]: 'LEGACY-PID', [PREP_NODE_CONDITIONS_KEY]: '150 psig' },
    };
    expect(readPrepNodeValue(legacyNode, byName, 'drawing')).toBe('LEGACY-PID');
    expect(readPrepNodeValue(legacyNode, byName, 'conditions')).toBe('150 psig');

    const realNode = {
      ...legacyNode,
      values: { ...legacyNode.values, 'col.f1': 'REAL-PID-01', 'col.f2': '250 psig / 180 F' },
    };
    expect(readPrepNodeValue(realNode, byName, 'drawing')).toBe('REAL-PID-01');
    expect(readPrepNodeValue(realNode, byName, 'conditions')).toBe('250 psig / 180 F');
  });

  it('keeps both of two quick changes: each is made to the latest record', () => {
    const at = (json: string) => toEntries([{ id: PREP_ID, kind: 'setup', parent: null, item: null, position: 0, text: 'prep', detail: json, values: {} }]);
    const tick = (id: string) => (entries: ReturnType<typeof at>) =>
      at(editPrepAction(entries, (p) => ({ readyChecklist: p.readyChecklist.map((x) => (x.id === id ? { ...x, done: true } : x)) })).json);
    const both = tick('rdy-nodes')(tick('rdy-scope')(at('{}')));
    expect(prepOf(both).readyChecklist.filter((x) => x.done).map((x) => x.id)).toEqual(['rdy-scope', 'rdy-nodes']);
  });

  it('works out the ready checks from the study, in words, and keeps ticks made by hand', () => {
    const member = (discipline: string, confirmed = true) => ({ id: discipline, name: discipline, role: '', discipline, company: '', confirmed });
    const study = (prep: object, nodes: Entries = new Map()) =>
      new Map([...nodes, ...toEntries([entry(PREP_ID, 'setup', { detail: JSON.stringify(prep) })])]);
    const pid = (count: number) => ({ documents: Array.from({ length: count }, (_, i) => ({ id: `p${i}`, name: `p${i}.pdf`, pageCount: 1 })), markups: [], pins: [] }) as unknown as PidStudioData;
    const rows = (entries: Entries, docs = 0) => new Map(computePrepReadiness(prepOf(entries), entries, pid(docs)).ready.map((r) => [r.id, r]));

    const blank = rows(study({}));
    expect([...blank.values()].map((r) => r.ready)).toEqual([null, null, null, null, null, null]);
    expect([...blank.values()].map((r) => r.missing)).toEqual(['No scope written yet', 'No nodes yet', 'No drawings uploaded yet', null, 'No one on the team list yet', null]);

    const nodes = toEntries([
      entry('n1', 'node', { text: 'Drum', detail: 'Hold feed', values: { [PREP_NODE_PID_KEY]: 'P-1' } }),
      entry('n2', 'node', { text: 'Pump', position: 1 }),
    ]);
    const some = rows(study({ scope: 'Unit 4', teamRoster: [member('Operations'), member('Engineering', false)] }, nodes), 1);
    expect(some.get('rdy-scope')).toMatchObject({ ready: 'study', missing: '' });
    expect(some.get('rdy-nodes')).toMatchObject({ ready: null, missing: '1 of 2 nodes have no design intent; 1 of 2 nodes have no P&ID' });
    expect(some.get('rdy-pids')).toMatchObject({ ready: 'study' });
    expect(some.get('rdy-team')).toMatchObject({ ready: null, missing: 'No confirmed person from Engineering or Safety' });
    expect(rows(study({ teamRoster: ['Operations', 'Engineering', 'EHS/Safety'].map((d) => member(d)) })).get('rdy-team')?.ready).toBe('study');

    // A tick saved by an older version, and the button that makes the same one.
    const old = study({ readyChecklist: [{ id: 'rdy-scope', label: 'Study scope, battery limits, and objectives agreed', done: true, notes: '' }] });
    expect(rows(old).get('rdy-scope')).toMatchObject({ ready: 'hand', missing: 'No scope written yet', label: 'Study scope written' });
    const marked = new Map(old).set(PREP_ID, entry(PREP_ID, 'setup', { detail: markReadyAction(old, 'rdy-scope', false).json }));
    expect(rows(marked).get('rdy-scope')?.ready).toBeNull();
  });

  it('logs a PSI gap once, knows it after a reopen or a new title, and again once it is deleted', () => {
    const item = defaultPrepData().psiChecklist[0]!;
    const log = (entries: Entries): Entries => {
      const action = logPsiGapAction(entries, item.id);
      return action ? new Map(entries).set(SESSIONS_ID, entry(SESSIONS_ID, 'setup', { detail: action.json })) : entries;
    };
    const lot = (entries: Entries) => sessionsOf(entries).parkingLot;
    const once = log(toEntries([entry(PREP_ID, 'setup', { detail: '{}' })]));
    expect(lot(log(once))).toHaveLength(1);

    const edit = (change: (d: ReturnType<typeof sessionsOf>) => ReturnType<typeof sessionsOf>) =>
      new Map(once).set(SESSIONS_ID, entry(SESSIONS_ID, 'setup', { detail: setSessionsAction(change(sessionsOf(once))).json }));
    const id = lot(once)[0]!.id;
    expect(psiGapLogged(sessionsOf(edit((d) => updateParkingLotItem(d, id, { title: 'P&IDs out of date' }))), item)).toBe(true);
    const deleted = edit((d) => deleteParkingLotItem(d, id));
    expect(psiGapLogged(sessionsOf(deleted), item)).toBe(false);
    expect(lot(log(deleted))).toHaveLength(1);

    // Logged before the gap carried the item's id.
    const old = { parkingLot: [{ id: 'p1', category: 'psi-gap', title: `Missing PSI: ${item.label}` }] };
    expect(psiGapLogged(sessionsOf(toEntries([entry(SESSIONS_ID, 'setup', { detail: JSON.stringify(old) })])), item)).toBe(true);
  });
});
