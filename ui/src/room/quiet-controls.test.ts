import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QUIET_AFTER_MS, quietControls } from './quiet-controls';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('shows the controls while the mouse moves and hides them about 3 s after it stops', () => {
  const seen: boolean[] = [];
  const controls = quietControls((quiet) => seen.push(quiet));
  controls.moved({ screenX: 1, screenY: 1 });
  vi.advanceTimersByTime(QUIET_AFTER_MS - 1);
  controls.moved({ screenX: 2, screenY: 1 });
  vi.advanceTimersByTime(QUIET_AFTER_MS - 1);
  expect(seen).toEqual([false, false]);
  vi.advanceTimersByTime(1);
  expect(seen).toEqual([false, false, true]);
});

it('stays quiet when only the page moves under a still mouse', () => {
  const seen: boolean[] = [];
  const controls = quietControls((quiet) => seen.push(quiet));
  controls.moved({ screenX: 5, screenY: 5 });
  vi.advanceTimersByTime(QUIET_AFTER_MS);
  controls.moved({ screenX: 5, screenY: 5 });
  expect(seen).toEqual([false, true]);
  controls.wake(); // a press on a touch screen
  controls.stop();
  vi.advanceTimersByTime(QUIET_AFTER_MS);
  expect(seen).toEqual([false, true, false]);
});
