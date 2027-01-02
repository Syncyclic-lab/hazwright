// Where the floating note goes: near the bottom of the window, or above the box being typed in if it would cover it.

type Box = { left: number; right: number; top: number; bottom: number };

/** The note's distance from the bottom of the window. `rest` is the distance it keeps when nothing is in its way. */
export function noteBottom(note: { left: number; right: number; height: number }, inUse: Box[], windowHeight: number, rest: number): number {
  const top = windowHeight - rest - note.height;
  const covered = inUse.filter(
    (box) => box.left < note.right && box.right > note.left && box.bottom > top && box.top < windowHeight - rest,
  );
  if (!covered.length) return rest;
  const above = windowHeight - Math.min(...inUse.map((box) => box.top)) + 8;
  return Math.min(above, windowHeight - note.height - 8);
}
