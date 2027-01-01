// Builds the PDF beside the screen rather than on it, so that typing and scrolling
// stay smooth while a long report is put together.
import bold from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-SemiBold.woff?url';
import italic from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-Italic.woff?url';
import regular from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-Regular.woff?url';
import type { Entries } from '../study/model';
import { makeReport, type Fonts, type ReportImage } from './report-pdf';

export type Ask = {
  id: number;
  entries: Entries;
  title: string;
  today: string;
  /** Pictures that are new or changed since the last ask. The worker keeps the others. */
  images: Record<string, ReportImage>;
  /** Every picture this report uses. The worker lets go of the rest. */
  uses: string[];
};
export type Answer = { id: number; bytes: Uint8Array; pages: number } | { id: number; error: string };

const fetched = (url: string) => fetch(url).then((response) => response.arrayBuffer());
let fonts: Promise<Fonts> | undefined;
let held: Record<string, ReportImage> = {};

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  const all = { ...held, ...data.images };
  const images = (held = Object.fromEntries(data.uses.flatMap((key) => (all[key] ? [[key, all[key]]] : []))));
  try {
    let loadedFonts: Fonts;
    try {
      fonts ??= Promise.all([fetched(regular), fetched(bold), fetched(italic)]).then(([regular, bold, italic]) => ({
        regular: regular!,
        bold: bold!,
        italic: italic!,
      }));
      loadedFonts = await fonts;
    } catch (error) {
      fonts = undefined;
      throw error;
    }
    const made = await makeReport(data.entries, data.title, data.today, loadedFonts, images);
    const answer: Answer = { id: data.id, ...made };
    const transferable: Transferable[] =
      made.bytes.buffer instanceof ArrayBuffer &&
      made.bytes.byteOffset === 0 &&
      made.bytes.byteLength === made.bytes.buffer.byteLength
        ? [made.bytes.buffer]
        : [];
    (self as unknown as { postMessage: (message: Answer, transfer: Transferable[]) => void }).postMessage(
      answer,
      transferable,
    );
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) } satisfies Answer);
  }
};
