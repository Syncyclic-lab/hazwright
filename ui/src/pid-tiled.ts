import { clamp01, type NodeLinetype, type PidMarkup, type PidViewport } from './pid-studio';

export const TILE_SIZE = 512;
export const MAX_CACHED_TILES = 48;

export type ViewportRect = { x: number; y: number; width: number; height: number };
export type PageSize = { width: number; height: number };
export type TileSpec = { tx: number; ty: number; x: number; y: number; width: number; height: number; key: string };
export type NodeMarkupBounds = {
  minX: number; minY: number; maxX: number; maxY: number; width: number; height: number;
  centerX: number; centerY: number; count: number; viewport: PidViewport;
};
export type NodePageRef = { docId: string; page: number; count: number };

export const tileKey = (zoom: number, tx: number, ty: number, scope?: string): string => {
  const zb = Math.round(zoom * 1000);
  return scope ? `${scope}:${zb}:${tx}:${ty}` : `${zb}:${tx}:${ty}`;
};

const pos = (v: number) => Number.isFinite(v) && v > 0;

export function computeVisibleTiles(vp: ViewportRect, ps: PageSize, zoom: number, tileSize = TILE_SIZE, overscan = 1): TileSpec[] {
  if (!pos(zoom) || !pos(tileSize) || !pos(ps.width) || !pos(ps.height) || !pos(vp.width) || !pos(vp.height)) return [];
  const sw = Math.ceil(ps.width * zoom), sh = Math.ceil(ps.height * zoom), m = Math.max(0, Math.floor(overscan));
  const minTx = Math.max(0, Math.floor(vp.x / tileSize) - m), maxTx = Math.min(Math.ceil(sw / tileSize) - 1, Math.ceil((vp.x + vp.width) / tileSize) - 1 + m);
  const minTy = Math.max(0, Math.floor(vp.y / tileSize) - m), maxTy = Math.min(Math.ceil(sh / tileSize) - 1, Math.ceil((vp.y + vp.height) / tileSize) - 1 + m);
  if (minTx > maxTx || minTy > maxTy) return [];

  const zb = Math.round(zoom * 1000), tiles: TileSpec[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    const y = ty * tileSize, height = Math.min(tileSize, sh - y);
    if (height <= 0) continue;
    for (let tx = minTx; tx <= maxTx; tx++) {
      const x = tx * tileSize, width = Math.min(tileSize, sw - x);
      if (width > 0) tiles.push({ tx, ty, x, y, width, height, key: `${zb}:${tx}:${ty}` });
    }
  }
  return tiles;
}

export class TileCache<T = HTMLCanvasElement> {
  private readonly store = new Map<string, T>();
  readonly maxSize: number;
  constructor(maxSize = MAX_CACHED_TILES, private readonly onEvict?: (key: string, value: T) => void) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
  }
  get size(): number { return this.store.size; }
  has(k: string): boolean { return this.store.has(k); }
  keys(): string[] { return Array.from(this.store.keys()); }
  get(k: string): T | undefined {
    const v = this.store.get(k);
    if (v !== undefined) { this.store.delete(k); this.store.set(k, v); }
    return v;
  }
  set(k: string, v: T): void {
    if (this.store.has(k)) this.store.delete(k);
    this.store.set(k, v);
    while (this.store.size > this.maxSize) {
      const oldK = this.store.keys().next().value;
      if (oldK === undefined) break;
      const oldV = this.store.get(oldK);
      this.store.delete(oldK);
      if (oldV !== undefined) this.onEvict?.(oldK, oldV);
    }
  }
  delete(k: string): boolean {
    const v = this.store.get(k);
    if (v === undefined) return false;
    this.store.delete(k); this.onEvict?.(k, v);
    return true;
  }
  clear(): void {
    if (this.onEvict) for (const [k, v] of this.store) this.onEvict(k, v);
    this.store.clear();
  }
}

export const linetypeDashArray = (lt?: NodeLinetype, scale = 1): number[] | undefined => {
  const s = Math.max(0.5, scale);
  return lt === 'DASHED' ? [10 * s, 6 * s] : lt === 'DOT' ? [2 * s, 6 * s] : lt === 'DASHDOT' ? [10 * s, 4 * s, 2 * s, 4 * s] : undefined;
};

export const markupsForNode = (markups: readonly PidMarkup[], nodeId: string, docId?: string, page?: number): PidMarkup[] =>
  !nodeId ? [] : markups.filter((m) => m.nodeId === nodeId && (docId === undefined || m.docId === docId) && (page === undefined || m.page === page));

export function boundsOfNodeMarkups(markups: readonly PidMarkup[], docId: string, page: number, nodeId: string, padding = 0.08): NodeMarkupBounds | null {
  const matching = markupsForNode(markups, nodeId, docId, page);
  if (!matching.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, pts = 0;
  for (const m of matching) for (const pt of m.points) {
    const x = clamp01(pt.x), y = clamp01(pt.y);
    if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    pts++;
  }
  if (!pts) return null;
  const width = maxX - minX, height = maxY - minY, centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2, pad = Math.max(0, padding) * 2;
  const zoom = Math.max(0.5, Math.min(4, Math.round(Math.min(1 / Math.max(0.12, width + pad), 1 / Math.max(0.12, height + pad)) * 100) / 100));
  return { minX, minY, maxX, maxY, width, height, centerX, centerY, count: matching.length, viewport: { docId, page, x: centerX, y: centerY, zoom } };
}

export function pagesWithNode(markups: readonly PidMarkup[], nodeId: string): NodePageRef[] {
  if (!nodeId) return [];
  const counts = new Map<string, NodePageRef>();
  for (const m of markups) if (m.nodeId === nodeId) {
    const k = `${m.docId}\0${m.page}`, cur = counts.get(k);
    if (cur) cur.count++; else counts.set(k, { docId: m.docId, page: m.page, count: 1 });
  }
  return Array.from(counts.values()).sort((a, b) => (a.docId !== b.docId ? a.docId.localeCompare(b.docId) : a.page - b.page));
}
