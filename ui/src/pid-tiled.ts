// Pure tiled-viewport math, LRU tile cache, and HAZOP-node linkage helpers for
// the Konva + pdf.js P&ID viewer. No React, no DOM required, 100% unit-testable.
import { clamp01, type NodeLinetype, type PidMarkup, type PidViewport } from './pid-studio';

/** Tile edge length in CSS pixels at the current zoom level. */
export const TILE_SIZE = 512;

/** Maximum number of rendered offscreen tile canvases kept in memory. */
export const MAX_CACHED_TILES = 48;

export type ViewportRect = {
  /** Left edge of the visible viewport in zoomed stage pixels. */
  x: number;
  /** Top edge of the visible viewport in zoomed stage pixels. */
  y: number;
  /** Width of the visible viewport in CSS pixels. */
  width: number;
  /** Height of the visible viewport in CSS pixels. */
  height: number;
};

export type PageSize = {
  width: number;
  height: number;
};

export type TileSpec = {
  /** 0-based tile column index. */
  tx: number;
  /** 0-based tile row index. */
  ty: number;
  /** Left edge of this tile in zoomed stage pixels. */
  x: number;
  /** Top edge of this tile in zoomed stage pixels. */
  y: number;
  /** Width of this tile in zoomed stage pixels (clamped at right page edge). */
  width: number;
  /** Height of this tile in zoomed stage pixels (clamped at bottom page edge). */
  height: number;
  /** Deterministic cache key for this zoom level and tile coordinate. */
  key: string;
};

export type NodeMarkupBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  count: number;
  viewport: PidViewport;
};

export type NodePageRef = {
  docId: string;
  page: number;
  count: number;
};

/** Build a deterministic tile key for a given zoom factor and tile grid coordinate. */
export function tileKey(zoom: number, tx: number, ty: number, scope?: string): string {
  const zoomBucket = Math.round(zoom * 1000);
  return scope ? `${scope}:${zoomBucket}:${tx}:${ty}` : `${zoomBucket}:${tx}:${ty}`;
}

/**
 * Compute the exact grid of tiles intersecting the visible viewport (with a
 * configurable overscan margin, default 1 tile) so huge Arch-E / A0 P&IDs stay
 * razor-sharp at 400-600% zoom without hitting WebView canvas size limits.
 */
export function computeVisibleTiles(
  viewport: ViewportRect,
  pageSize: PageSize,
  zoom: number,
  tileSize = TILE_SIZE,
  overscan = 1,
): TileSpec[] {
  if (
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(pageSize.width) ||
    !Number.isFinite(pageSize.height) ||
    pageSize.width <= 0 ||
    pageSize.height <= 0 ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return [];
  }

  const stageWidth = Math.ceil(pageSize.width * zoom);
  const stageHeight = Math.ceil(pageSize.height * zoom);
  if (stageWidth <= 0 || stageHeight <= 0) return [];

  const margin = Math.max(0, Math.floor(overscan));
  const cols = Math.ceil(stageWidth / tileSize);
  const rows = Math.ceil(stageHeight / tileSize);

  const rawMinTx = Math.floor(viewport.x / tileSize) - margin;
  const rawMaxTx = Math.ceil((viewport.x + viewport.width) / tileSize) - 1 + margin;
  const rawMinTy = Math.floor(viewport.y / tileSize) - margin;
  const rawMaxTy = Math.ceil((viewport.y + viewport.height) / tileSize) - 1 + margin;

  const minTx = Math.max(0, rawMinTx);
  const maxTx = Math.min(cols - 1, rawMaxTx);
  const minTy = Math.max(0, rawMinTy);
  const maxTy = Math.min(rows - 1, rawMaxTy);

  if (minTx > maxTx || minTy > maxTy) return [];

  const tiles: TileSpec[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    const y = ty * tileSize;
    const height = Math.min(tileSize, stageHeight - y);
    if (height <= 0) continue;
    for (let tx = minTx; tx <= maxTx; tx++) {
      const x = tx * tileSize;
      const width = Math.min(tileSize, stageWidth - x);
      if (width <= 0) continue;
      tiles.push({
        tx,
        ty,
        x,
        y,
        width,
        height,
        key: tileKey(zoom, tx, ty),
      });
    }
  }
  return tiles;
}

/**
 * Simple LRU cache backed by Map insertion order. Automatically evicts the
 * least-recently-used tile when capacity (`maxSize`) is exceeded.
 */
export class TileCache<T = HTMLCanvasElement> {
  private readonly store = new Map<string, T>();
  readonly maxSize: number;
  private readonly onEvict?: (key: string, value: T) => void;

  constructor(maxSize = MAX_CACHED_TILES, onEvict?: (key: string, value: T) => void) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
    this.onEvict = onEvict;
  }

  get size(): number {
    return this.store.size;
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  get(key: string): T | undefined {
    const value = this.store.get(key);
    if (value === undefined) return undefined;
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    this.store.set(key, value);
    while (this.store.size > this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.store.get(oldestKey);
      this.store.delete(oldestKey);
      if (oldestVal !== undefined) {
        this.onEvict?.(oldestKey, oldestVal);
      }
    }
  }

  delete(key: string): boolean {
    const existing = this.store.get(key);
    if (existing === undefined) return false;
    this.store.delete(key);
    this.onEvict?.(key, existing);
    return true;
  }

  clear(): void {
    if (this.onEvict) {
      for (const [k, v] of this.store) {
        this.onEvict(k, v);
      }
    }
    this.store.clear();
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}

// ---- Konva dash helper aligned with pid-studio's NodeLinetype ----

export function linetypeDashArray(linetype?: NodeLinetype, scale = 1): number[] | undefined {
  const s = Math.max(0.5, scale);
  switch (linetype) {
    case 'DASHED':
      return [10 * s, 6 * s];
    case 'DOT':
      return [2 * s, 6 * s];
    case 'DASHDOT':
      return [10 * s, 4 * s, 2 * s, 4 * s];
    default:
      return undefined;
  }
}

// ---- HAZOP Node ID linkage helpers ----

/** Filter markups linked to a specific HAZOP node ID (optionally scoped to docId and/or page). */
export function markupsForNode(
  markups: readonly PidMarkup[],
  nodeId: string,
  docId?: string,
  page?: number,
): PidMarkup[] {
  if (!nodeId) return [];
  return markups.filter((m) => {
    if (m.nodeId !== nodeId) return false;
    if (docId !== undefined && m.docId !== docId) return false;
    if (page !== undefined && m.page !== page) return false;
    return true;
  });
}

/**
 * Compute the normalized bounding box and ideal viewport `{ docId, page, x, y, zoom }`
 * to pan and zoom directly to a HAZOP node's markups on a given document page.
 */
export function boundsOfNodeMarkups(
  markups: readonly PidMarkup[],
  docId: string,
  page: number,
  nodeId: string,
  padding = 0.08,
): NodeMarkupBounds | null {
  const matching = markupsForNode(markups, nodeId, docId, page);
  if (matching.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let pointCount = 0;

  for (const m of matching) {
    for (const pt of m.points) {
      const x = clamp01(pt.x);
      const y = clamp01(pt.y);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      pointCount++;
    }
  }

  if (pointCount === 0) return null;

  const width = maxX - minX;
  const height = maxY - minY;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  const pad = Math.max(0, padding);
  const spanX = Math.max(0.12, width + pad * 2);
  const spanY = Math.max(0.12, height + pad * 2);
  const idealZoom = Math.min(1 / spanX, 1 / spanY);
  const zoom = Math.max(0.5, Math.min(4, Math.round(idealZoom * 100) / 100));

  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    centerX,
    centerY,
    count: matching.length,
    viewport: {
      docId,
      page,
      x: centerX,
      y: centerY,
      zoom,
    },
  };
}

/**
 * List every `(docId, page)` containing markups for `nodeId`, sorted by `docId` then `page`.
 */
export function pagesWithNode(markups: readonly PidMarkup[], nodeId: string): NodePageRef[] {
  if (!nodeId) return [];
  const counts = new Map<string, NodePageRef>();
  for (const m of markups) {
    if (m.nodeId !== nodeId) continue;
    const key = `${m.docId}\0${m.page}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { docId: m.docId, page: m.page, count: 1 });
    }
  }
  return Array.from(counts.values()).sort((a, b) => {
    if (a.docId !== b.docId) return a.docId.localeCompare(b.docId);
    return a.page - b.page;
  });
}
