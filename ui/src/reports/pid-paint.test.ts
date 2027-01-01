import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { markupShapes, pagePixels } from '../pid/pid-shapes';
import type { MarkupKind, PidMarkup } from '../pid/pid-studio';
import { paintMarks, reportZoom } from './pid-paint';

const PAGE = { width: 1224, height: 792 };
const mark = (kind: MarkupKind, more: Partial<PidMarkup> = {}): PidMarkup => ({
  id: kind, docId: 'd', page: 1, kind, color: '#e0201b', layer: 'notes', points: [{ x: 0.2, y: 0.3 }, { x: 0.6, y: 0.5 }], ...more,
});

/** A canvas that writes down what it is asked to draw. */
function recorder() {
  const calls: [string, ...unknown[]][] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (own, name: string) =>
      name in own ? own[name] : (...args: unknown[]) => { calls.push([name, ...args]); return name === 'measureText' ? { width: 40 } : undefined; },
    set: (own, name: string, value) => { own[name] = value; calls.push([`${name}=`, value]); return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, of: (name: string) => calls.filter(([n]) => n === name).map(([, ...args]) => args) };
}

const painted = (m: PidMarkup) => {
  const r = recorder();
  paintMarks(r.ctx, { markups: [m], quickLinks: [], pins: [] }, PAGE, 2142, 1386);
  return r;
};

/** What the screen draws when the page is at the zoom the report copies. */
const onScreen = (m: PidMarkup) => {
  const zoom = reportZoom(PAGE), [w, h] = pagePixels(PAGE, zoom);
  return { w, h, shapes: markupShapes(m, w, h, zoom) };
};

describe('the report draws marks as the screen does', () => {
  beforeEach(() => { vi.stubGlobal('Path2D', class { constructor(readonly d: string) {} }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  test('a cloud is the scalloped outline, not a line between its corners', () => {
    const m = mark('cloud'), { shapes } = onScreen(m), r = painted(m);
    const outline = shapes.find((s) => s.shape === 'path' && s.stroke);
    expect(outline).toBeDefined();
    expect(r.of('stroke')).toEqual([[{ d: (outline as { data: string }).data }]]);
    expect((outline as { data: string }).data.match(/A /g)!.length).toBeGreaterThan(8);
    expect(r.of('lineTo')).toEqual([]);
  });

  test('a callout has its dot at the first point and its words at the last', () => {
    const m = mark('callout', { text: 'Check valve' }), { w, h, shapes } = onScreen(m), r = painted(m);
    const label = shapes.find((s) => s.shape === 'label') as { x: number; y: number };
    const [words, x, y] = r.of('fillText')[0] as [string, number, number];
    expect(words).toBe('Check valve');
    expect([label.x, label.y]).toEqual([0.6 * w, 0.5 * h]);
    expect(x).toBe(label.x);
    expect(Math.abs(y - label.y)).toBeLessThan(1);
    expect(r.of('arc')[0]!.slice(0, 2)).toEqual([0.2 * w, 0.3 * h]);
    expect(r.of('moveTo')[0]).toEqual([0.2 * w, 0.3 * h]);
    expect(r.of('lineTo')[0]).toEqual([0.6 * w, 0.5 * h]);
  });

  test('the page is scaled to fill the picture, so the marks land on the same spots', () => {
    const { w, h } = onScreen(mark('tag'));
    expect(painted(mark('tag')).of('scale')).toEqual([[2142 / w, 1386 / h]]);
  });

  test('a highlight keeps its line type and its see-through colour', () => {
    const r = painted(mark('node-highlight', { linetype: 'DASHED' }));
    expect(r.of('setLineDash')[0]![0]).toHaveLength(2);
    expect(r.of('globalAlpha=')).toContainEqual([0.38]);
  });

  test('an arrow points along the line, with its tip on the last point', () => {
    const shapes = markupShapes(mark('flow-arrow', { points: [{ x: 0, y: 0.5 }, { x: 0.5, y: 0.5 }] }), 1000, 800, 1);
    const head = shapes.find((s) => s.shape === 'line' && s.closed) as { points: { x: number; y: number }[] };
    expect(head.points[0]).toEqual({ x: 500, y: 400 });
    expect(head.points.slice(1).every((p) => Math.abs(p.x - 488) < 1e-6)).toBe(true);
  });
});
