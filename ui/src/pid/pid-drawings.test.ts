import { describe, expect, it } from 'vitest';
import { createDefaultGovernance, GOVERNANCE_ID } from '../study/governance';
import { buildIndex, toEntries, type Entry } from '../study/model';
import {
  applyDrawingEdit,
  deletedNodeIds,
  drawingCoverage,
  drawingFromForm,
  drawingLabel,
  drawingsByNode,
  drawingsOfNode,
  legacyDrawings,
  newDrawing,
  nodesOfDrawing,
  normalizeDrawings,
  type Drawing,
  type DrawingEdit,
} from './pid-drawings';
import { drawingRegister, pidEditAction } from './drawing-links';
import { emptyPidStudio, parsePidStudioJson, PID_ID, pidStudioOf } from './pid-studio';

const mkNode = (id: string, text: string, position: number): Entry => ({
  id,
  kind: 'node',
  parent: null,
  item: null,
  position,
  text,
  detail: '',
  values: {},
});

const mkSetup = (id: string, detail: string): Entry => ({
  id,
  kind: 'setup',
  parent: null,
  item: null,
  position: 0,
  text: id.replace(/^setup:/, ''),
  detail,
  values: {},
});

describe('pid-drawings register logic', () => {
  it('adds, updates, assigns/unassigns nodes, and removes drawings without duplicates', () => {
    const n1 = mkNode('n1', 'Feed Drum', 0);
    const n2 = mkNode('n2', 'Reactor', 1);
    const n3 = mkNode('n3', 'Separator', 2);
    const idx = buildIndex(toEntries([n1, n2, n3]));

    expect(drawingFromForm({ number: '   ', title: 'Ignored' })).toBeNull();
    const d1 = drawingFromForm({ number: ' PID-101 ', title: 'Feed Surge Drum', revision: 'Rev A', date: '2026-01-10' }, 'd1')!;
    const d2 = drawingFromForm({ number: 'PID-102', title: 'Reactor Loop', revision: 'Rev B' }, 'd2')!;

    let list: Drawing[] = [];
    list = applyDrawingEdit(list, { change: 'addDrawing', drawing: d1 });
    list = applyDrawingEdit(list, { change: 'addDrawing', drawing: d2 });
    expect(list.map((d) => d.id)).toEqual(['d1', 'd2']);

    // Assign nodes (duplicate assign does not duplicate)
    list = applyDrawingEdit(list, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n1', linked: true });
    list = applyDrawingEdit(list, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n1', linked: true });
    list = applyDrawingEdit(list, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n2', linked: true });
    list = applyDrawingEdit(list, { change: 'setDrawingNode', drawingId: 'd2', nodeId: 'n2', linked: true });

    expect(nodesOfDrawing(idx, list[0]!).map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(drawingsOfNode(list, 'n2').map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(drawingsByNode(list).get('n1')?.map((d) => d.number)).toEqual(['PID-101']);
    expect(drawingsByNode(list).get('n3')).toBeUndefined();

    const cov = drawingCoverage(idx, list, new Set(drawingsByNode(list).keys()));
    expect(cov.drawings).toBe(2);
    expect(cov.nodes).toBe(3);
    expect(cov.covered).toBe(2);
    expect(cov.missing.map((n) => n.id)).toEqual(['n3']);

    // Edit metadata (id cannot be overwritten)
    list = applyDrawingEdit(list, { change: 'updateDrawing', id: 'd1', patch: { revision: 'Rev C', title: 'Updated Drum' } });
    expect(list[0]!.revision).toBe('Rev C');
    expect(list[0]!.title).toBe('Updated Drum');
    expect(drawingLabel(list[0]!)).toBe('PID-101 (Rev C)');

    // Unassign & remove
    list = applyDrawingEdit(list, { change: 'setDrawingNode', drawingId: 'd1', nodeId: 'n2', linked: false });
    expect(drawingsOfNode(list, 'n2').map((d) => d.id)).toEqual(['d2']);

    list = applyDrawingEdit(list, { change: 'removeDrawing', id: 'd2' });
    expect(list.map((d) => d.id)).toEqual(['d1']);
    expect(drawingsOfNode(list, 'n2')).toEqual([]);
  });

  it('handles deleted study nodes gracefully and prunes stale node ids', () => {
    const n1 = mkNode('n1', 'Feed Drum', 0);
    const idxAfterDelete = buildIndex(toEntries([n1])); // n2 was deleted from study

    const d1 = newDrawing({ id: 'd1', number: 'PID-101', title: 'Feed', revision: 'A', nodeIds: ['n1', 'n2-deleted'] });
    const d2 = newDrawing({ id: 'd2', number: 'PID-102', title: 'Old unit', revision: '', nodeIds: ['n2-deleted'] });
    const list = [d1, d2];

    expect(nodesOfDrawing(idxAfterDelete, d1).map((n) => n.id)).toEqual(['n1']);
    expect(nodesOfDrawing(idxAfterDelete, d2)).toEqual([]);
    expect(deletedNodeIds(idxAfterDelete, d1)).toEqual(['n2-deleted']);
    expect(deletedNodeIds(idxAfterDelete, d2)).toEqual(['n2-deleted']);

    // Coverage counts only live nodes
    const cov = drawingCoverage(idxAfterDelete, list, new Set(drawingsByNode(list).keys()));
    expect(cov.nodes).toBe(1);
    expect(cov.covered).toBe(1);
    expect(cov.missing).toEqual([]);

    // Prune single drawing vs all drawings
    const prunedOne = applyDrawingEdit(list, { change: 'pruneNodes', liveNodeIds: ['n1'], drawingId: 'd1' });
    expect(prunedOne[0]!.nodeIds).toEqual(['n1']);
    expect(prunedOne[1]!.nodeIds).toEqual(['n2-deleted']);

    const prunedAll = applyDrawingEdit(list, { change: 'pruneNodes', liveNodeIds: ['n1'] });
    expect(prunedAll[0]!.nodeIds).toEqual(['n1']);
    expect(prunedAll[1]!.nodeIds).toEqual([]);
  });

  it('reads legacy setup:governance drawings and preserves them on first edit in setup:pid', () => {
    const legacy = newDrawing({ id: 'gov-d1', number: 'PID-001', title: 'Legacy Feed', revision: 'Rev 0', date: '2025-05-01', nodeIds: ['n1'] });
    const govData = { ...createDefaultGovernance(), drawings: [legacy] };
    const entries = toEntries([
      mkNode('n1', 'Feed Drum', 0),
      mkSetup(GOVERNANCE_ID, JSON.stringify(govData)),
      mkSetup(PID_ID, JSON.stringify(emptyPidStudio())),
    ]);

    const pid = pidStudioOf(entries);
    expect(pid.drawings).toBeUndefined();
    expect(legacyDrawings(entries)).toEqual([legacy]);
    expect(drawingRegister(entries, pid)).toEqual([legacy]);

    // First edit seeds from legacy into setup:pid and adds the new drawing
    const added = newDrawing({ id: 'pid-d2', number: 'PID-002', title: 'New Column', revision: 'Rev A', nodeIds: ['n1'] });
    const edited = (on: typeof entries, edit: DrawingEdit) => {
      const action = pidEditAction(on, { change: 'drawing', edit });
      if (action.do !== 'setSection') throw new Error(`unexpected ${action.do}`);
      return new Map(on).set(PID_ID, mkSetup(PID_ID, action.json));
    };
    const next = edited(entries, { change: 'addDrawing', drawing: added });

    // Round-trip through JSON
    const parsed = parsePidStudioJson(next.get(PID_ID)!.detail);
    expect(parsed.drawings?.map((d) => d.id)).toEqual(['gov-d1', 'pid-d2']);
    expect(drawingRegister(entries, parsed).map((d) => d.number)).toEqual(['PID-001', 'PID-002']);

    // Removing all drawings keeps an explicit empty array in setup:pid so legacy records don't resurrect
    const cleared = edited(edited(next, { change: 'removeDrawing', id: 'gov-d1' }), { change: 'removeDrawing', id: 'pid-d2' });
    const parsedCleared = pidStudioOf(cleared);
    expect(parsedCleared.drawings).toEqual([]);
    expect(drawingRegister(entries, parsedCleared)).toEqual([]);
  });

  it('normalizes malformed drawing lists and deduplicates ids and nodeIds', () => {
    expect(normalizeDrawings(undefined)).toBeUndefined();
    expect(normalizeDrawings('not-an-array')).toBeUndefined();
    const cleaned = normalizeDrawings([
      null,
      { id: '', number: 'SKIP' },
      { id: 'd1', number: 'PID-1', nodeIds: ['n1', 'n1', ''] },
      { id: 'd1', number: 'DUPLICATE' },
    ]);
    expect(cleaned).toEqual([{ id: 'd1', number: 'PID-1', title: '', revision: '', date: '', nodeIds: ['n1'] }]);
  });
});
