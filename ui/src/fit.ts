// Makes a text box as tall as its text.

/** Newer browsers, including the one inside the Windows program, do this from the style sheet. */
const boxesFitThemselves = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

/**
 * For browsers that cannot. Measuring makes the browser lay the whole page out again, so
 * with hundreds of boxes it is very slow: 500 causes once took minutes to open on Windows.
 */
export function fit(box: HTMLElement) {
  if (boxesFitThemselves) return;
  box.style.height = 'auto';
  box.style.height = `${box.scrollHeight}px`;
}
