// Reads a drawing's number from the words in its title block. It gives a number only when a
// "Drawing no." label points to exactly one: a blank the user fills in is better than a wrong number.
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PageSize } from './pid-tiled';

/** Words on the page. `x` is their left edge and `y` their baseline, from the top left; `h` is the letter height. */
export type PageWords = { text: string; x: number; y: number; w: number; h: number };

const LABEL = /^(?:(?:DWG|DRAWING)\.?\s*(?:NO|NUM|NUMBER|#)|DRG\.?\s*NO)\b\.?\s*:?\s*(.*)$/i;
/** The heading of any box in a title block. */
const HEADING = /\b(?:NO|NUM|NUMBER|REV|REVISION|DATE|SCALE|SHEET|JOB|PROJECT|ORDER|CONTRACT|REFERENCE|REF)\b\.?\s*:?$/i;
const DATE = /^(?:\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/. ]?[A-Z]{3}[-/. ]?\d{2,4})$/i;

/** Letters and digits in parts, such as D-100-PID-001, or one run of at least five with both. */
const isNumber = (text: string): boolean =>
  text.length >= 5 && text.length <= 40 && /\d/.test(text) && !DATE.test(text) &&
  (/^[A-Z0-9]+(?:[-_./][A-Z0-9]+)+$/i.test(text) || (/^[A-Z0-9]+$/i.test(text) && /[A-Z]/i.test(text)));

/** Joins words that CAD programs write in pieces along one line. */
function joined(words: readonly PageWords[]): PageWords[] {
  const out: PageWords[] = [];
  for (const word of words.filter((w) => w.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const before = out.find((o) => Math.abs(o.y - word.y) < o.h * 0.2 && Math.abs(o.h - word.h) < o.h * 0.2 && word.x - (o.x + o.w) > -o.h * 0.3 && word.x - (o.x + o.w) < o.h * 0.6);
    if (!before) { out.push({ ...word, text: word.text.trim() }); continue; }
    before.text += (word.x - (before.x + before.w) > before.h * 0.18 ? ' ' : '') + word.text.trim();
    before.w = word.x + word.w - before.x;
  }
  return out;
}

/** How far a box's words are from its heading: beside it on the same line, or just below it. Infinity when neither. */
function reach(heading: PageWords, value: PageWords): number {
  const down = value.y - heading.y, across = value.x - (heading.x + heading.w), tall = Math.max(heading.h, value.h);
  if (Math.abs(down) < tall * 0.6 && across > -tall * 0.3 && across < tall * 10) return Math.max(0, across);
  if (down > 0 && down < heading.h + value.h * 2.5 && value.x + value.w > heading.x - tall && value.x < heading.x + heading.w + tall * 2) return down + Math.abs(value.x - heading.x) * 0.5;
  return Infinity;
}

export function readDrawingNumber(words: readonly PageWords[], page: PageSize): string | null {
  // The title block is at the bottom right. Elsewhere, "Drawing no." heads a list of other drawings.
  const block = joined(words).filter((w) => w.x > page.width * 0.5 && w.y > page.height * 0.6);
  const headings = block.filter((w) => LABEL.test(w.text) || HEADING.test(w.text));
  const found = new Set<string>();
  for (const label of block) {
    const after = LABEL.exec(label.text)?.[1];
    if (after === undefined) continue;
    if (after) { if (isNumber(after)) found.add(after); continue; }
    // A number nearer to another heading, such as "Project no.", belongs to that one.
    for (const value of block) {
      if (isNumber(value.text) && reach(label, value) < Infinity && headings.every((h) => h === label || reach(h, value) > reach(label, value))) found.add(value.text);
    }
  }
  return found.size === 1 ? [...found][0]! : null;
}

/** The number of each page where one could be read, by page. Stops when `ms` has passed, so that a long PDF still opens soon. */
export async function readDrawingNumbers(pdf: PDFDocumentProxy, ms = Infinity): Promise<Record<number, string>> {
  const out: Record<number, string> = {}, until = performance.now() + ms;
  for (let n = 1; n <= pdf.numPages && performance.now() < until; n++) {
    try {
      const page = await pdf.getPage(n), view = page.getViewport({ scale: 1 }), [a, b, c, d, e, f] = view.transform as number[];
      const words: PageWords[] = [];
      for (const item of (await page.getTextContent()).items) {
        if (!('str' in item)) continue;
        const [ia, ib, ic, id, ie, if_] = item.transform as number[];
        const across = { x: a! * ia! + c! * ib!, y: b! * ia! + d! * ib! };
        if (across.x <= 0 || Math.abs(across.y) > across.x * 0.05) continue; // not level
        words.push({ text: item.str, x: a! * ie! + c! * if_! + e!, y: b! * ie! + d! * if_! + f!, w: item.width, h: Math.hypot(a! * ic! + c! * id!, b! * ic! + d! * id!) });
      }
      const number = readDrawingNumber(words, view);
      if (number) out[n] = number;
      page.cleanup();
    } catch { /* A page whose words cannot be read keeps its blank number. */ }
  }
  return out;
}
