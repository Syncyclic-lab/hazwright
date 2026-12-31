// Which copy a paste uses: the one made in the worksheet, or newer text from another program.
import { isMultiCellPaste, parseClipboardGrid } from './paste';

export type AppCopyKind = 'cell' | 'cause' | 'proceeding' | 'consequence';
export type PasteChoice = { use: AppCopyKind } | { use: 'text' | 'grid'; text: string } | null;

/** Programs and systems change line endings and add a last line break. */
const sameText = (a: string, b: string) => {
  const plain = (t: string) => t.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return plain(a) === plain(b);
};

/**
 * `system` is the text on the system clipboard, `written` the text the app last put there (null when
 * it could not), and `copied` the kind of copy the app holds.
 */
export function choosePaste(o: { system: string; written: string | null; copied: AppCopyKind | null }): PasteChoice {
  if (o.copied && (o.system === '' || o.written === null || sameText(o.system, o.written))) return { use: o.copied };
  if (!o.system.trim()) return null;
  // Only a tab or a second row makes a block here. A comma is ordinary wording.
  if (isMultiCellPaste(o.system, { delimiter: '\t' })) return { use: 'grid', text: o.system };
  return { use: 'text', text: parseClipboardGrid(o.system, { delimiter: '\t' }).rows[0]?.[0] ?? '' };
}

let written: string | null = null;
export const writtenText = () => written;

/** Call it inside the key press or click that copies, or the browser may refuse. */
export function writeSystemClipboard(text: string): void {
  // An empty write can leave the old text in place, and that would then look newer.
  const out = text || '\n';
  written = null;
  let set = false;
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', out);
    event.preventDefault();
    event.stopImmediatePropagation();
    set = true;
  };
  document.addEventListener('copy', onCopy, true);
  try {
    if (document.execCommand('copy') && set) written = out;
  } catch {
    /* the fallback below tries again */
  } finally {
    document.removeEventListener('copy', onCopy, true);
  }
  if (written !== null) return;
  navigator.clipboard?.writeText(out).then(
    () => { written = out; },
    () => { /* the app copy still works without the system clipboard */ },
  );
}
