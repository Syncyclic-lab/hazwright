// The presenter's small controls inside the panels, such as − and +, are of no use to the
// room. They show while the mouse moves and fade soon after it stops.

/** How long the controls stay after the last movement. */
export const QUIET_AFTER_MS = 3000;

type Spot = { screenX: number; screenY: number };

/**
 * Calls `set(false)` when the mouse moves and `set(true)` once it has been still for a while.
 * A page that changes under a still mouse also sends movements, at the same spot: not counted.
 */
export function quietControls(set: (quiet: boolean) => void, after = QUIET_AFTER_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Spot | null = null;
  const wake = () => {
    clearTimeout(timer);
    set(false);
    timer = setTimeout(() => set(true), after);
  };
  return {
    wake,
    moved({ screenX, screenY }: Spot) {
      if (last?.screenX === screenX && last.screenY === screenY) return;
      last = { screenX, screenY };
      wake();
    },
    stop: () => clearTimeout(timer),
  };
}
