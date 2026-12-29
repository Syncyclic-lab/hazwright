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
