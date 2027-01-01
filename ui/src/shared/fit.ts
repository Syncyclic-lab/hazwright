// Makes a text box as tall as its text.

const boxesFitThemselves = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');
const fitted = new WeakMap<HTMLElement, { text: string; width: number }>();

/**
 * Fallback auto-height for engines without `field-sizing: content`.
 * Tracks the last fitted `(text, width)` so unchanged or empty boxes never force a layout reflow.
 */
export function fit(box: HTMLElement) {
  if (boxesFitThemselves) return;
  const text = (box as HTMLTextAreaElement).value ?? box.textContent ?? '';
  if (!text) {
    if (box.style.height) box.style.height = '';
    fitted.set(box, { text: '', width: 0 });
    return;
  }
  const width = box.clientWidth;
  const prev = fitted.get(box);
  if (prev && prev.text === text && prev.width === width && width > 0) return;
  box.style.height = 'auto';
  box.style.height = `${box.scrollHeight}px`;
  fitted.set(box, { text, width });
}

const waiting = new Set<HTMLElement>();

/**
 * `fit`, for a box that has just been drawn. All the boxes drawn together are measured in one
 * go before the screen is painted: one at a time, each would lay the whole sheet out again.
 */
export function fitSoon(box: HTMLElement) {
  if (boxesFitThemselves) return;
  if (!waiting.size) queueMicrotask(fitWaiting);
  waiting.add(box);
}

function fitWaiting() {
  const todo: { box: HTMLElement; text: string; width: number; height: number }[] = [];
  for (const box of waiting) {
    if (!box.isConnected) continue;
    const text = (box as HTMLTextAreaElement).value ?? box.textContent ?? '';
    if (text) todo.push({ box, text, width: box.clientWidth, height: 0 });
    else fit(box);
  }
  waiting.clear();
  const changed = todo.filter(({ box, text, width }) => {
    const prev = fitted.get(box);
    return !(prev && prev.text === text && prev.width === width && width > 0);
  });
  for (const { box } of changed) box.style.height = 'auto';
  for (const item of changed) item.height = item.box.scrollHeight;
  for (const { box, text, width, height } of changed) {
    box.style.height = `${height}px`;
    fitted.set(box, { text, width });
  }
}
