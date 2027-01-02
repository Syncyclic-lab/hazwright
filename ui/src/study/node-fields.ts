// The boxes beside a node's name that Prep, the HAZOP screen and the P&ID screen all write in:
// its P&ID drawing numbers and its design conditions.
import type { Column } from './columns';
import type { HazopSetup } from './hazop';
import type { Entry } from './model';

export const PREP_NODE_PID_KEY = 'prep.pids';
export const PREP_NODE_CONDITIONS_KEY = 'prep.conditions';

/**
 * Finds the study's real node field corresponding to Prep Work's P&ID Drawings or Design Conditions column (H5).
 * Matches id `drawing` or a name containing "drawing" / "P&ID" for drawings, and a name containing "condition" for conditions.
 */
export function prepNodeField(setup: HazopSetup, kind: 'drawing' | 'conditions'): Column | undefined {
  const fields = setup.nodeFields ?? [];
  if (kind === 'drawing') {
    return (
      fields.find((f) => f.id === 'drawing') ??
      fields.find((f) => /drawing|p&id|\bpid\b/i.test(f.name))
    );
  }
  return (
    fields.find((f) => f.id === 'conditions') ??
    fields.find((f) => /condition/i.test(f.name))
  );
}

/** Reads a node's drawing or conditions value from the real `col.<id>` field, falling back to legacy `prep.*` when empty. */
export function readPrepNodeValue(node: Entry, setup: HazopSetup, kind: 'drawing' | 'conditions'): string {
  const field = prepNodeField(setup, kind);
  const realVal = field ? (node.values[`col.${field.id}`] ?? '') : '';
  if (realVal.trim().length > 0) return realVal;
  return node.values[kind === 'drawing' ? PREP_NODE_PID_KEY : PREP_NODE_CONDITIONS_KEY] ?? '';
}

/** The box that holds a node's drawing numbers, and whether the study still has to be given one. */
export function drawingBox(setup: HazopSetup): { field: Column; isNew: boolean } {
  const field = prepNodeField(setup, 'drawing');
  if (field) return { field, isNew: false };
  // A box and a column may not share an id.
  const id = setup.columns.some((c) => c.id === 'drawing') ? 'node_drawings' : 'drawing';
  return { field: { id, name: 'P&ID Drawings', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false }, isNew: true };
}
