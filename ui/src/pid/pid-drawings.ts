// The drawing register: controlled drawings (number, title, revision, date) and the study
// nodes each one covers. It used to live on the Governance screen; it is now the
// "Drawings" tab of P&ID Studio.
//
// Storage: records keep the Governance shape ({ id, number, title, revision, date, nodeIds }).
// Studies saved before the move hold the register in `setup:governance` (`drawings`), which
// the legacy migration keeps. P&ID Studio saves through the `pid` section, so the first edit
// copies that register into `setup:pid` (`drawings`) and edits it there; from then on the
// `pid` copy is the register. Nothing else reads or writes `setup:governance` drawings.
// `drawing-links.ts` ties the register to the uploaded PDFs and to the nodes' P&ID boxes.
import { governanceOf, newDrawing, type Drawing as GovernanceDrawing } from '../study/governance';
import type { Entries, Entry, Index } from '../study/model';

/** `filled`: the nodes whose P&ID box Hazwright, not the user, wrote this number in. */
export type Drawing = GovernanceDrawing & { filled?: string[] };
export { newDrawing } from '../study/governance';

/** One change to the register (same names as the Governance edits they replace). */
export type DrawingEdit =
  | { change: 'addDrawing'; drawing: Drawing }
  | { change: 'updateDrawing'; id: string; patch: Partial<Omit<Drawing, 'id'>> }
  | { change: 'removeDrawing'; id: string }
  | { change: 'setDrawingNode'; drawingId: string; nodeId: string; linked: boolean }
  /** Drops node ids that no longer exist in the study from one drawing (or every drawing). */
  | { change: 'pruneNodes'; liveNodeIds: string[]; drawingId?: string };

const uniq = (xs: readonly string[]) => [...new Set(xs.filter((x) => typeof x === 'string' && x))];
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Cleans one stored drawing record (old studies may miss fields or repeat node ids). */
export function normalizeDrawing(raw: Partial<Drawing> | null | undefined): Drawing | null {
  if (!raw || typeof raw !== 'object' || !str(raw.id)) return null;
  return {
    id: str(raw.id), number: str(raw.number), title: str(raw.title), revision: str(raw.revision), date: str(raw.date),
    nodeIds: Array.isArray(raw.nodeIds) ? uniq(raw.nodeIds) : [],
    ...(Array.isArray(raw.filled) && raw.filled.length ? { filled: uniq(raw.filled) } : {}),
  };
}

/** Cleans a stored register; anything that is not a list reads as `undefined` (no register stored). */
export function normalizeDrawings(raw: unknown): Drawing[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>(), out: Drawing[] = [];
  for (const r of raw) {
    const d = normalizeDrawing(r as Partial<Drawing>);
    if (d && !seen.has(d.id)) { seen.add(d.id); out.push(d); }
  }
  return out;
}

/** Drawings stored before the register moved into P&ID Studio (`setup:governance`). */
export const legacyDrawings = (entries: Entries): Drawing[] => governanceOf(entries).drawings;

const toggle = (xs: string[], id: string, on: boolean) => {
  const rest = xs.filter((x) => x !== id);
  return on ? [...rest, id] : rest;
};

/** Applies one edit to a register. Pure. */
export function applyDrawingEdit(list: readonly Drawing[], e: DrawingEdit): Drawing[] {
  switch (e.change) {
    case 'addDrawing': {
      const d = normalizeDrawing(e.drawing);
      if (!d) return [...list];
      return list.some((x) => x.id === d.id) ? list.map((x) => (x.id === d.id ? d : x)) : [...list, d];
    }
    case 'updateDrawing':
      return list.map((x) => (x.id !== e.id ? x : {
        ...x, ...e.patch, id: x.id, nodeIds: e.patch.nodeIds ? uniq(e.patch.nodeIds) : x.nodeIds,
      }));
    case 'removeDrawing':
      return list.filter((x) => x.id !== e.id);
    case 'setDrawingNode':
      return list.map((x) => (x.id === e.drawingId ? { ...x, nodeIds: toggle(x.nodeIds, e.nodeId, e.linked) } : x));
    case 'pruneNodes': {
      const live = new Set(e.liveNodeIds);
      return list.map((x) => (e.drawingId && x.id !== e.drawingId) || x.nodeIds.every((id) => live.has(id))
        ? x : { ...x, nodeIds: x.nodeIds.filter((id) => live.has(id)) });
    }
  }
}

/** Builds a new drawing from the add form; `null` when the number is blank. */
export function drawingFromForm(f: { number: string; title?: string; revision?: string; date?: string }, id?: string): Drawing | null {
  if (!f.number.trim()) return null;
  return newDrawing({ ...(id ? { id } : {}), number: f.number, title: f.title ?? '', revision: f.revision ?? '', date: f.date ?? '', nodeIds: [] });
}

/** The study nodes a drawing covers, in study order; ids of deleted nodes are left out. */
export function nodesOfDrawing(index: Pick<Index, 'nodes'>, drawing: Drawing): Entry[] {
  const on = new Set(drawing.nodeIds);
  return index.nodes.filter((n) => on.has(n.id));
}

/** Node ids on a drawing that no longer exist in the study. */
export function deletedNodeIds(index: Pick<Index, 'nodes'>, drawing: Drawing): string[] {
  const live = new Set(index.nodes.map((n) => n.id));
  return drawing.nodeIds.filter((id) => !live.has(id));
}

/** The drawings that cover one node, in register order. */
export const drawingsOfNode = (list: readonly Drawing[], nodeId: string): Drawing[] => list.filter((d) => d.nodeIds.includes(nodeId));

/** node id -> drawings covering it. */
export function drawingsByNode(list: readonly Drawing[]): Map<string, Drawing[]> {
  const m = new Map<string, Drawing[]>();
  for (const d of list) for (const id of new Set(d.nodeIds)) {
    const xs = m.get(id);
    if (xs) xs.push(d); else m.set(id, [d]);
  }
  return m;
}

/** "PID-101 (Rev C)" or just the number. */
export const drawingLabel = (d: Pick<Drawing, 'number' | 'revision'>): string =>
  `${d.number.trim() || '(no number)'}${d.revision.trim() ? ` (${d.revision.trim()})` : ''}`;

export type DrawingCoverage = { drawings: number; nodes: number; covered: number; missing: Entry[] };

/** How many study nodes are among the `covered` ones; deleted node ids never count. */
export function drawingCoverage(index: Pick<Index, 'nodes'>, list: readonly Drawing[], covered: ReadonlySet<string>): DrawingCoverage {
  const missing = index.nodes.filter((n) => !covered.has(n.id));
  return { drawings: list.length, nodes: index.nodes.length, covered: index.nodes.length - missing.length, missing };
}
