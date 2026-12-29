// Builds the PDF beside the screen rather than on it, so that typing and scrolling
// stay smooth while a long report is put together.
import bold from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-SemiBold.woff?url';
import italic from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-Italic.woff?url';
import regular from '@ibm/plex-sans/fonts/complete/woff/IBMPlexSans-Regular.woff?url';
import type { Entries } from './model';
import { makeReport, type Fonts } from './report-pdf';

export type Ask = { id: number; entries: Entries; title: string; today: string };
export type Answer = { id: number; bytes: Uint8Array; pages: number } | { id: number; error: string };

const fetched = (url: string) => fetch(url).then((response) => response.arrayBuffer());
let fonts: Promise<Fonts> | undefined;

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  try {
    fonts ??= Promise.all([fetched(regular), fetched(bold), fetched(italic)]).then(([regular, bold, italic]) => ({
      regular: regular!,
      bold: bold!,
      italic: italic!,
    }));
    const made = await makeReport(data.entries, data.title, data.today, await fonts);
    self.postMessage({ id: data.id, ...made } satisfies Answer);
  } catch (error) {
    fonts = undefined;
    self.postMessage({ id: data.id, error: String(error) } satisfies Answer);
  }
};
