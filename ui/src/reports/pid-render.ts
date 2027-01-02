// Draws P&ID pages (the PDF page and the marks on it) as PNG pictures for the PDF and Word
// reports. Which pages, and when, is worked out in pid-pages.ts.
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { api } from '../study/api';
import { base64ToBytes, type PidDocument } from '../pid/pid-studio';
import { paintMarks, type PageMarks } from './pid-paint';
import { pidPageDrawer, type PageSource, type RenderedReportImage } from './pid-pages';

GlobalWorkerOptions.workerSrc = workerUrl;

const RENDER_SCALE = 1.75;

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The page could not be turned into a picture.');
  return new Uint8Array(await blob.arrayBuffer());
}

async function loadDocBytes(doc: PidDocument): Promise<Uint8Array | null> {
  const stored = doc.assetId ? await api.loadPidAsset(doc.assetId).catch(() => null) : null;
  if (stored?.length) return stored;
  return doc.dataBase64 ? base64ToBytes(doc.dataBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')) : null;
}

async function openPages(doc: PidDocument): Promise<PageSource | null> {
  const data = await loadDocBytes(doc);
  if (!data?.length) return null;
  const task = getDocument({ data });
  // Destroying the task also ends its worker. `cleanup` alone leaves it, and the PDF, in memory.
  const close = () => void task.destroy();
  const pdf = await task.promise.catch((reason) => { close(); throw reason; });

  const draw = async (number: number, marks: PageMarks): Promise<RenderedReportImage> => {
    const page = await pdf.getPage(Math.max(1, Math.min(number, pdf.numPages)));
    const canvas = document.createElement('canvas');
    try {
      const viewport = page.getViewport({ scale: RENDER_SCALE }), unit = page.getViewport({ scale: 1 });
      const width = (canvas.width = Math.max(1, Math.ceil(viewport.width)));
      const height = (canvas.height = Math.max(1, Math.ceil(viewport.height)));
      // With no see-through pixels the PNG goes into the PDF as it is (see report-png.ts).
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('The drawing could not be drawn.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      paintMarks(ctx, marks, { width: unit.width, height: unit.height }, width, height);
      return { png: await canvasToPng(canvas), width, height };
    } finally {
      page.cleanup();
      canvas.width = canvas.height = 0; // gives the pixels back now, not at some later clean-up
    }
  };
  return { draw, close };
}

/** The picture of every P&ID page the report shows, by `pidImageKey`. */
export const renderReportPidImages = pidPageDrawer(openPages);
