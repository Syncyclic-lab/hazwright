// Rasterizes highlighted P&ID pages (PDF base + node highlights, flow arrows, clouds, tags, pins)
// into PNG bytes on the UI thread for embedding into both PDF and Word (.docx) reports.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { api } from '../study/api';
import type { Entries } from '../study/model';
import { pidStudioOf, type PidDocument } from '../pid/pid-studio';
import { reportOf } from '../study/report';
import { paintMarks, type PageMarks } from './pid-paint';
import { pidImageKey } from './report-content';

GlobalWorkerOptions.workerSrc = workerUrl;

export type RenderedReportImage = {
  png: Uint8Array;
  width: number;
  height: number;
};

const RENDER_SCALE = 1.75;
const renderCache = new Map<string, { sig: string; img: RenderedReportImage }>();

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const raw = atob(clean);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob) return new Uint8Array(await blob.arrayBuffer());
  }
  return base64ToBytes(canvas.toDataURL('image/png'));
}

async function loadDocBytes(doc: PidDocument): Promise<Uint8Array | null> {
  if (doc.assetId) {
    try {
      const loaded = await api.loadPidAsset(doc.assetId);
      if (loaded && loaded.length > 0) return loaded;
    } catch {
      // Fall back to inline base64 if present.
    }
  }
  if (doc.dataBase64) {
    try {
      const decoded = base64ToBytes(doc.dataBase64);
      if (decoded.length > 0) return decoded;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Renders every highlighted P&ID page referenced by enabled `pid` sections in the report setup.
 * Returns a map keyed by `pidImageKey(docId, page)` containing PNG bytes and pixel dimensions.
 */
export async function renderReportPidImages(entries: Entries): Promise<Record<string, RenderedReportImage>> {
  if (typeof document === 'undefined') return {};
  const report = reportOf(entries);
  const pidSections = report.sections.filter((s) => s.on && s.kind === 'pid');
  if (!pidSections.length) return {};

  const studio = pidStudioOf(entries);
  if (!studio.documents.length) return {};

  // Collect all unique (doc, page) pairs needed across all P&ID sections.
  const targets = new Map<string, { doc: PidDocument; page: number }>();
  for (const sec of pidSections) {
    const docs = sec.pidDocId
      ? studio.documents.filter((d) => d.id === sec.pidDocId)
      : studio.documents;
    for (const doc of docs) {
      const total = Math.max(1, doc.pageCount || 1);
      const pages =
        sec.pidPage && sec.pidPage > 0
          ? [Math.min(sec.pidPage, total)]
          : Array.from({ length: total }, (_, i) => i + 1);
      for (const page of pages) {
        const key = pidImageKey(doc.id, page);
        if (!targets.has(key)) targets.set(key, { doc, page });
      }
    }
  }
  if (!targets.size) return {};

  const out: Record<string, RenderedReportImage> = {};
  const byDoc = new Map<string, { doc: PidDocument; pages: { key: string; page: number; sig: string; marks: PageMarks }[] }>();

  for (const [key, { doc, page }] of targets) {
    const markups = studio.markups.filter(
      (m) => m.docId === doc.id && m.page === page && m.visible !== false && studio.layers[m.layer] !== false,
    );
    const pins = studio.pins.filter((p) => p.docId === doc.id && p.page === page);
    const quickLinks = studio.quickLinks.filter((q) => q.docId === doc.id && q.page === page);
    const marks: PageMarks = { markups, quickLinks, pins };
    const sig = JSON.stringify({
      asset: doc.assetId ?? '',
      b64Len: doc.dataBase64?.length ?? 0,
      marks,
    });
    const hit = renderCache.get(key);
    if (hit && hit.sig === sig) {
      out[key] = hit.img;
      continue;
    }
    let group = byDoc.get(doc.id);
    if (!group) {
      group = { doc, pages: [] };
      byDoc.set(doc.id, group);
    }
    group.pages.push({ key, page, sig, marks });
  }

  for (const { doc, pages } of byDoc.values()) {
    const bytes = await loadDocBytes(doc);
    if (!bytes) continue;
    let proxy: PDFDocumentProxy | undefined;
    try {
      proxy = await getDocument({ data: bytes.slice() }).promise;
      for (const item of pages) {
        const safePage = Math.max(1, Math.min(item.page, proxy.numPages));
        const pdfPage = await proxy.getPage(safePage);
        try {
          const viewport = pdfPage.getViewport({ scale: RENDER_SCALE });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.ceil(viewport.width));
          canvas.height = Math.max(1, Math.ceil(viewport.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
          const unit = pdfPage.getViewport({ scale: 1 });
          paintMarks(ctx, item.marks, { width: unit.width, height: unit.height }, canvas.width, canvas.height);
          const png = await canvasToPng(canvas);
          const img: RenderedReportImage = { png, width: canvas.width, height: canvas.height };
          renderCache.set(item.key, { sig: item.sig, img });
          out[item.key] = img;
        } finally {
          pdfPage.cleanup();
        }
      }
    } catch {
      // Leave unrenderable P&ID out so the report falls back to a clean caption note instead of failing.
    } finally {
      if (proxy) void proxy.cleanup();
    }
  }

  return out;
}
