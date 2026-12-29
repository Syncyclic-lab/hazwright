import { describe, expect, it, vi } from 'vitest';
import type { PidMarkup } from './pid-studio';
import {
  boundsOfNodeMarkups,
  computeVisibleTiles,
  linetypeDashArray,
  markupsForNode,
  MAX_CACHED_TILES,
  pagesWithNode,
  TILE_SIZE,
  TileCache,
  tileKey,
} from './pid-tiled';

const makeMarkup = (overrides: Partial<PidMarkup> & { id: string }): PidMarkup => ({
  docId: 'doc-1',
  page: 1,
  kind: 'node-highlight',
  color: '#2563eb',
  points: [
    { x: 0.2, y: 0.2 },
    { x: 0.4, y: 0.4 },
  ],
  layer: 'nodes',
  ...overrides,
});

describe('computeVisibleTiles', () => {
  it('computes visible tile grid with 1-tile overscan margin and clamps edge tiles', () => {
    // 1100 x 850 PDF at 1x -> 3x2 tiles of 512px (widths: 512, 512, 76; heights: 512, 338)
    const tiles = computeVisibleTiles(
      { x: 0, y: 0, width: 500, height: 500 },
      { width: 1100, height: 850 },
      1,
      TILE_SIZE,
    );
    // Visible tile is (0,0); with 1-tile overscan we get tx in [0,1] and ty in [0,1]
    expect(tiles.map((t) => `${t.tx},${t.ty}`)).toEqual(['0,0', '1,0', '0,1', '1,1']);
    expect(tiles[0]).toEqual({
      tx: 0,
      ty: 0,
      x: 0,
      y: 0,
      width: 512,
      height: 512,
      key: tileKey(1, 0, 0),
    });
    // Row 1 height is clamped to 850 - 512 = 338
    expect(tiles[2].height).toBe(338);
    expect(tiles[2].width).toBe(512);
  });

  it('keeps tile count bounded at 600% zoom on Arch-E (42"x30" = 3024x2160 pt) P&IDs', () => {
    // At 6x zoom, full stage is 18,144 x 12,960 px — impossible as a single WebView canvas!
    // Viewport is 1280 x 800 centered in the middle of the sheet.
    const tiles = computeVisibleTiles(
      { x: 8000, y: 5000, width: 1280, height: 800 },
      { width: 3024, height: 2160 },
      6,
      TILE_SIZE,
    );
    // Visible span is ~3x2 tiles + 1 overscan on each side = ~5x4 = ~20 tiles (well under MAX_CACHED_TILES)
    expect(tiles.length).toBeGreaterThanOrEqual(12);
    expect(tiles.length).toBeLessThanOrEqual(MAX_CACHED_TILES);
    for (const tile of tiles) {
      expect(tile.width).toBeLessThanOrEqual(TILE_SIZE);
      expect(tile.height).toBeLessThanOrEqual(TILE_SIZE);
      expect(tile.key).toBe(`6000:${tile.tx}:${tile.ty}`);
    }
  });

  it('clamps right and bottom edge tiles accurately', () => {
    const tiles = computeVisibleTiles(
      { x: 1000, y: 700, width: 300, height: 300 },
      { width: 1100, height: 850 },
      1,
      512,
      0,
    );
    expect(tiles).toEqual([
      { tx: 1, ty: 1, x: 512, y: 512, width: 512, height: 338, key: '1000:1:1' },
      { tx: 2, ty: 1, x: 1024, y: 512, width: 76, height: 338, key: '1000:2:1' },
    ]);
  });

  it('returns empty array for invalid dimensions or far-off-screen viewports', () => {
    expect(computeVisibleTiles({ x: 0, y: 0, width: 0, height: 500 }, { width: 1000, height: 800 }, 1)).toEqual([]);
    expect(computeVisibleTiles({ x: 0, y: 0, width: 500, height: 500 }, { width: 0, height: 800 }, 1)).toEqual([]);
    expect(computeVisibleTiles({ x: 0, y: 0, width: 500, height: 500 }, { width: 1000, height: 800 }, 0)).toEqual([]);
    expect(
      computeVisibleTiles({ x: 5000, y: 5000, width: 400, height: 400 }, { width: 1000, height: 800 }, 1, 512, 1),
    ).toEqual([]);
  });
});

describe('TileCache LRU', () => {
  it('evicts least-recently-used entries beyond maxSize and refreshes recency on get()', () => {
    const evicted: Array<[string, number]> = [];
    const cache = new TileCache<number>(3, (k, v) => evicted.push([k, v]));

    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.size).toBe(3);

    // Touch 'a' so 'b' becomes least-recently-used
    expect(cache.get('a')).toBe(1);

    cache.set('d', 4);
    expect(cache.size).toBe(3);
    expect(cache.has('b')).toBe(false);
    expect(cache.keys()).toEqual(['c', 'a', 'd']);
    expect(evicted).toEqual([['b', 2]]);
  });

  it('updates existing keys without growing size and clears cleanly', () => {
    const onEvict = vi.fn();
    const cache = new TileCache<string>(2, onEvict);
    cache.set('k1', 'v1');
    cache.set('k1', 'v1-updated');
    expect(cache.size).toBe(1);
    expect(cache.get('k1')).toBe('v1-updated');

    cache.set('k2', 'v2');
    cache.clear();
    expect(cache.size).toBe(0);
    expect(onEvict).toHaveBeenCalledTimes(2);
  });

  it('defaults to MAX_CACHED_TILES capacity', () => {
    const cache = new TileCache<number>();
    expect(cache.maxSize).toBe(MAX_CACHED_TILES);
    for (let i = 0; i < MAX_CACHED_TILES + 10; i++) {
      cache.set(`tile-${i}`, i);
    }
    expect(cache.size).toBe(MAX_CACHED_TILES);
    expect(cache.has('tile-0')).toBe(false);
    expect(cache.has(`tile-${MAX_CACHED_TILES + 9}`)).toBe(true);
  });
});

describe('HAZOP node-linkage helpers', () => {
  const sampleMarkups: PidMarkup[] = [
    makeMarkup({
      id: 'm1',
      docId: 'doc-1',
      page: 1,
      nodeId: 'node-1',
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.3, y: 0.25 },
      ],
    }),
    makeMarkup({
      id: 'm2',
      docId: 'doc-1',
      page: 1,
      nodeId: 'node-1',
      kind: 'tag',
      points: [{ x: 0.5, y: 0.4 }],
      layer: 'tags',
    }),
    makeMarkup({
      id: 'm3',
      docId: 'doc-1',
      page: 2,
      nodeId: 'node-1',
      points: [
        { x: 0.6, y: 0.6 },
        { x: 0.7, y: 0.7 },
      ],
    }),
    makeMarkup({
      id: 'm4',
      docId: 'doc-2',
      page: 1,
      nodeId: 'node-1',
      points: [{ x: 0.5, y: 0.5 }],
    }),
    makeMarkup({
      id: 'm5',
      docId: 'doc-1',
      page: 1,
      nodeId: 'node-2',
      points: [
        { x: 0.8, y: 0.8 },
        { x: 0.9, y: 0.9 },
      ],
    }),
  ];

  it('filters markupsForNode across study, document, and page scopes', () => {
    expect(markupsForNode(sampleMarkups, 'node-1').map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(markupsForNode(sampleMarkups, 'node-1', 'doc-1').map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(markupsForNode(sampleMarkups, 'node-1', 'doc-1', 1).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(markupsForNode(sampleMarkups, '')).toEqual([]);
  });

  it('computes normalized bounds and ideal zoom viewport via boundsOfNodeMarkups', () => {
    const bounds = boundsOfNodeMarkups(sampleMarkups, 'doc-1', 1, 'node-1');
    expect(bounds).not.toBeNull();
    expect(bounds!.minX).toBeCloseTo(0.1, 5);
    expect(bounds!.maxX).toBeCloseTo(0.5, 5);
    expect(bounds!.minY).toBeCloseTo(0.2, 5);
    expect(bounds!.maxY).toBeCloseTo(0.4, 5);
    expect(bounds!.centerX).toBeCloseTo(0.3, 5);
    expect(bounds!.centerY).toBeCloseTo(0.3, 5);
    expect(bounds!.count).toBe(2);
    expect(bounds!.viewport.docId).toBe('doc-1');
    expect(bounds!.viewport.page).toBe(1);
    expect(bounds!.viewport.x).toBeCloseTo(0.3, 5);
    expect(bounds!.viewport.y).toBeCloseTo(0.3, 5);
    expect(bounds!.viewport.zoom).toBeGreaterThanOrEqual(1);
    expect(bounds!.viewport.zoom).toBeLessThanOrEqual(4);

    // Non-existent node on page returns null
    expect(boundsOfNodeMarkups(sampleMarkups, 'doc-1', 3, 'node-1')).toBeNull();
    expect(boundsOfNodeMarkups(sampleMarkups, 'doc-1', 1, 'node-missing')).toBeNull();
  });

  it('lists sorted pagesWithNode with markup counts', () => {
    expect(pagesWithNode(sampleMarkups, 'node-1')).toEqual([
      { docId: 'doc-1', page: 1, count: 2 },
      { docId: 'doc-1', page: 2, count: 1 },
      { docId: 'doc-2', page: 1, count: 1 },
    ]);
    expect(pagesWithNode(sampleMarkups, 'node-2')).toEqual([{ docId: 'doc-1', page: 1, count: 1 }]);
    expect(pagesWithNode(sampleMarkups, '')).toEqual([]);
  });

  it('maps NodeLinetype to Konva dash arrays', () => {
    expect(linetypeDashArray('CONTINUOUS', 2)).toBeUndefined();
    expect(linetypeDashArray('DASHED', 2)).toEqual([20, 12]);
    expect(linetypeDashArray('DOT', 1)).toEqual([2, 6]);
    expect(linetypeDashArray('DASHDOT', 1)).toEqual([10, 4, 2, 4]);
  });
});
