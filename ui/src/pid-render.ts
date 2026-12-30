// Rasterizes highlighted P&ID pages (PDF base + node highlights, flow arrows, clouds, tags, pins)
// into PNG bytes on the UI thread for embedding into both PDF and Word (.docx) reports.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { api } from './api';
import type { Entries } from './model';
import {
  linetypeDash,
  pidStudioOf,
  type NodeLinetype,
  type PidDocument,
  type PidMarkup,
  type PidPhaPin,
} from './pid-studio';
import { reportOf } from './report';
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

function dashArrayFor(lt?: NodeLinetype): number[] {
  const raw = linetypeDash(lt);
  return raw ? raw.split(' ').map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
}

function paintMarkup(ctx: CanvasRenderingContext2D, m: PidMarkup, w: number, h: number) {
  if (!m.points.length) return;
  const scale = RENDER_SCALE;
  ctx.save();
  const baseWidth = (m.strokeWidth ?? (m.kind === 'node-highlight' ? 10 : 3)) * scale;
  ctx.strokeStyle = m.color || '#2563eb';
  ctx.fillStyle = m.color || '#2563eb';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (m.kind === 'tag' || m.kind === 'callout') {
    const p0 = m.points[0]!;
    const x = p0.x * w;
    const y = p0.y * h;
    if (m.points.length >= 2) {
      ctx.lineWidth = Math.max(2, baseWidth * 0.5);
      ctx.beginPath();
      m.points.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x * w, pt.y * h);
        else ctx.lineTo(pt.x * w, pt.y * h);
      });
      ctx.stroke();
    }
    const label = m.text || m.kind;
    const fontSize = Math.round(13 * scale);
    ctx.font = `700 ${fontSize}px sans-serif`;
    const padX = Math.round(7 * scale);
    const boxW = Math.max(Math.round(54 * scale), Math.ceil(ctx.measureText(label).width) + padX * 2);
    const boxH = Math.round(22 * scale);
    ctx.globalAlpha = 0.92;
    ctx.fillRect(x - 4 * scale, y - boxH + 4 * scale, boxW, boxH);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x - 4 * scale + padX, y - 2 * scale);
    ctx.restore();
    return;
  }

  ctx.lineWidth = baseWidth;
  ctx.setLineDash(dashArrayFor(m.linetype).map((v) => v * scale));
  ctx.globalAlpha = m.kind === 'node-highlight' ? 0.55 : 0.92;

  ctx.beginPath();
  m.points.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x * w, pt.y * h);
    else ctx.lineTo(pt.x * w, pt.y * h);
  });
  if (m.kind === 'cloud' && m.points.length >= 3) ctx.closePath();
  ctx.stroke();

  if (m.kind === 'flow-arrow' && m.points.length >= 2) {
    const prev = m.points[m.points.length - 2]!;
    const tip = m.points[m.points.length - 1]!;
    const angle = Math.atan2((tip.y - prev.y) * h, (tip.x - prev.x) * w);
    const head = Math.max(10 * scale, baseWidth * 3);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(tip.x * w, tip.y * h);
    ctx.lineTo(tip.x * w - head * Math.cos(angle - Math.PI / 6), tip.y * h - head * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(tip.x * w - head * Math.cos(angle + Math.PI / 6), tip.y * h - head * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function paintPin(ctx: CanvasRenderingContext2D, pin: PidPhaPin, w: number, h: number) {
  const scale = RENDER_SCALE;
  const x = pin.x * w;
  const y = pin.y * h;
  const r = 10 * scale;
  ctx.save();
  ctx.fillStyle = pin.pinMode === 'consequence' ? '#dc2626' : '#0f6cbd';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2 * scale;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const tag = pin.pinMode === 'consequence' ? 'Q' : 'C';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(11 * scale)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tag, x, y + 0.5);

  if (pin.label) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fontSize = Math.round(11 * scale);
    ctx.font = `600 ${fontSize}px sans-serif`;
    const padX = Math.round(5 * scale);
    const bw = Math.ceil(ctx.measureText(pin.label).width) + padX * 2;
    const bh = Math.round(18 * scale);
    ctx.fillStyle = 'rgba(24, 33, 45, 0.88)';
    ctx.fillRect(x + r + 4 * scale, y - bh / 2, bw, bh);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(pin.label, x + r + 4 * scale + padX, y);
  }
  ctx.restore();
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
  const byDoc = new Map<string, { doc: PidDocument; pages: { key: string; page: number; sig: string; markups: PidMarkup[]; pins: PidPhaPin[] }[] }>();

  for (const [key, { doc, page }] of targets) {
    const markups = studio.markups.filter(
      (m) => m.docId === doc.id && m.page === page && m.visible !== false && studio.layers[m.layer] !== false,
    );
    const pins = studio.pins.filter((p) => p.docId === doc.id && p.page === page);
    const sig = JSON.stringify({
      asset: doc.assetId ?? '',
      b64Len: doc.dataBase64?.length ?? 0,
      markups,
      pins,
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
    group.pages.push({ key, page, sig, markups, pins });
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
          for (const m of item.markups) paintMarkup(ctx, m, canvas.width, canvas.height);
          for (const p of item.pins) paintPin(ctx, p, canvas.width, canvas.height);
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

const lanPidCache = new Map<string, { sig: string; result: { name: string; dataUrl: string } }>();

/**
 * Renders the active node's highlighted P&ID page to a PNG data URL for LAN Shared Room View (H3).
 * Caches by document + markup/pin signature so it never re-renders on worksheet keystrokes.
 */
export async function renderNodePidDataUrl(
  entries: Entries,
  nodeId: string,
): Promise<{ name: string; dataUrl: string } | null> {
  if (typeof document === 'undefined') return null;
  const studio = pidStudioOf(entries);
  if (!studio.documents.length) return null;

  // Prefer the first document/page that has a highlight or pin for this node, else page 1 of first doc.
  const nodeMarkup = studio.markups.find((m) => m.nodeId === nodeId && m.visible !== false);
  const nodePin = studio.pins.find((p) => p.nodeId === nodeId);
  const targetDocId = nodeMarkup?.docId ?? nodePin?.docId ?? studio.documents[0]!.id;
  const doc = studio.documents.find((d) => d.id === targetDocId) ?? studio.documents[0]!;
  const targetPage = nodeMarkup?.page ?? nodePin?.page ?? 1;

  const markups = studio.markups.filter(
    (m) => m.docId === doc.id && m.page === targetPage && m.visible !== false && studio.layers[m.layer] !== false,
  );
  const pins = studio.pins.filter((p) => p.docId === doc.id && p.page === targetPage);
  const cacheKey = `${doc.id}:${targetPage}`;
  const sig = JSON.stringify({
    asset: doc.assetId ?? '',
    b64Len: doc.dataBase64?.length ?? 0,
    markups,
    pins,
  });
  const cached = lanPidCache.get(cacheKey);
  if (cached && cached.sig === sig) return cached.result;

  const bytes = await loadDocBytes(doc);
  if (!bytes) return null;
  let proxy: PDFDocumentProxy | undefined;
  try {
    proxy = await getDocument({ data: bytes.slice() }).promise;
    const safePage = Math.max(1, Math.min(targetPage, proxy.numPages));
    const pdfPage = await proxy.getPage(safePage);
    try {
      const viewport = pdfPage.getViewport({ scale: 1.25 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
      for (const m of markups) paintMarkup(ctx, m, canvas.width, canvas.height);
      for (const p of pins) paintPin(ctx, p, canvas.width, canvas.height);
      const result = { name: doc.name, dataUrl: canvas.toDataURL('image/png') };
      lanPidCache.set(cacheKey, { sig, result });
      return result;
    } finally {
      pdfPage.cleanup();
    }
  } catch {
    return null;
  } finally {
    if (proxy) void proxy.cleanup();
  }
}
