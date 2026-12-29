// The arithmetic of dragging a row to a new place. DragHandle.tsx does the dragging.

/**
 * Where the dragged row would land: after every other row whose middle the pointer
 * has passed. `middles` are the rows' middles from top to bottom, before anything moves.
 */
export function dropIndex(middles: number[], pointer: number, from: number): number {
  return middles.filter((middle, i) => i !== from && middle < pointer).length;
}
