// Which P&ID pages the report shows, and when each has to be drawn again. Drawing a page is
// slow and its picture is large, so a page is drawn once and kept until its marks change.
import type { Entries } from '../study/model';
import { reportOf, type Section } from '../study/report';
import { markupsOnPage, pidStudioOf, pinsOnPage, quickLinksOnPage, type PidDocument, type PidStudioData } from '../pid/pid-studio';
import { inTurn } from './in-turn';
import type { PageMarks } from './pid-paint';

export type RenderedReportImage = { png: Uint8Array; width: number; height: number };
export type ReportImages = Record<string, RenderedReportImage>;
export type PidPage = { doc: PidDocument; page: number };

/** An open PDF that pages can be drawn from. */
export type PageSource = { draw: (page: number, marks: PageMarks) => Promise<RenderedReportImage>; close: () => void };

/** Pictures kept for pages that the report does not show at the moment. */
export const KEPT_BYTES = 150 * 1024 * 1024;

export const pidImageKey = (docId: string, page: number): string => `pid:${docId}:${page}`;

/** The pages one P&ID section of the report shows, in order. */
export function pidPagesOf(studio: PidStudioData, section: Pick<Section, 'pidDocId' | 'pidPage' | 'pidMarkedOnly'>): PidPage[] {
  const docs = section.pidDocId ? studio.documents.filter((d) => d.id === section.pidDocId) : studio.documents;
  return docs.flatMap((doc) => {
    const total = Math.max(1, doc.pageCount || 1);
    if (section.pidPage && section.pidPage > 0) return [{ doc, page: Math.min(section.pidPage, total) }];
    const pages = Array.from({ length: total }, (_, i) => ({ doc, page: i + 1 }));
    return section.pidMarkedOnly ? pages.filter((p) => isMarked(studio, p)) : pages;
  });
}

/** Whether the report would print any mark or pin on a page. A badge that only links to another page is not one. */
const isMarked = (studio: PidStudioData, { doc, page }: PidPage): boolean =>
  markupsOnPage(studio, doc.id, page).length > 0 || pinsOnPage(studio, doc.id, page).length > 0;

const marksOn = (studio: PidStudioData, { doc, page }: PidPage): PageMarks => ({
  markups: markupsOnPage(studio, doc.id, page),
  quickLinks: quickLinksOnPage(studio, doc.id, page),
  pins: pinsOnPage(studio, doc.id, page),
});

/**
 * Makes the function that gives the report its P&ID pictures, keyed by `pidImageKey`.
 * Calls take turns, so two never draw the same page. A call whose signal is aborted stops
 * before its next page; the pages it finished are kept for the call after it.
 */
export function pidPageDrawer(open: (doc: PidDocument) => Promise<PageSource | null>, keptBytes = KEPT_BYTES) {
  const turn = inTurn();
  const kept = new Map<string, { made: string; image: RenderedReportImage }>();

  /** Lets go of the pages used longest ago, but never one this report shows. */
  const tidy = (shown: ReadonlyMap<string, unknown>) => {
    let bytes = 0;
    for (const { image } of kept.values()) bytes += image.png.byteLength;
    for (const [key, { image }] of kept) {
      if (bytes <= keptBytes) return;
      if (shown.has(key)) continue;
      kept.delete(key);
      bytes -= image.png.byteLength;
    }
  };

  return (entries: Entries, signal?: AbortSignal): Promise<ReportImages> =>
    turn(async () => {
      signal?.throwIfAborted();
      const studio = pidStudioOf(entries);
      const shown = new Map<string, PidPage>();
      for (const section of reportOf(entries).sections) {
        if (section.on && section.kind === 'pid') for (const p of pidPagesOf(studio, section)) shown.set(pidImageKey(p.doc.id, p.page), p);
      }

      const images: ReportImages = {};
      const toDraw = new Map<PidDocument, { key: string; page: number; marks: PageMarks; made: string }[]>();
      for (const [key, shownPage] of shown) {
        const { doc, page } = shownPage, marks = marksOn(studio, shownPage);
        // A relinked PDF keeps its asset id, so its size tells it from the old one.
        const made = JSON.stringify([doc.assetId, doc.sizeBytes, doc.dataBase64?.length, marks]);
        const hit = kept.get(key);
        if (hit?.made === made) {
          kept.delete(key);
          kept.set(key, hit); // used last
          images[key] = hit.image;
        } else toDraw.set(doc, [...(toDraw.get(doc) ?? []), { key, page, marks, made }]);
      }

      for (const [doc, pages] of toDraw) {
        signal?.throwIfAborted();
        // A PDF or page that cannot be drawn is left out: the report prints its caption instead.
        const source = await open(doc).catch(() => null);
        if (!source) continue;
        try {
          for (const { key, page, marks, made } of pages) {
            signal?.throwIfAborted();
            const image = await source.draw(page, marks).catch(() => null);
            if (!image) continue;
            kept.delete(key);
            kept.set(key, { made, image });
            images[key] = image;
          }
        } finally {
          source.close();
        }
      }
      tidy(shown);
      return images;
    });
}

/** The pictures the PDF builder does not hold yet, compared with those it was sent before. */
export const notYetSent = (images: ReportImages, sent: ReportImages): ReportImages =>
  Object.fromEntries(Object.entries(images).filter(([key, image]) => sent[key] !== image));
