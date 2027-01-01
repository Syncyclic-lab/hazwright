import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { markupShapes, pagePixels } from '../pid/pid-shapes';
import type { MarkupKind, PidMarkup } from '../pid/pid-studio';
import type { RoomPidContext } from '../study/model';
import { RoomPidMarks } from './RoomPidMarks';

const PAGE = { width: 1000, height: 800 };
const mark = (kind: MarkupKind, more: Partial<PidMarkup> = {}): PidMarkup => ({
  id: kind, docId: 'd', page: 1, kind, color: '#e0201b', layer: 'notes', points: [{ x: 0.2, y: 0.3 }, { x: 0.6, y: 0.5 }], ...more,
});
const context = (markups: PidMarkup[], pins: RoomPidContext['pins'] = []): RoomPidContext => ({
  activeNodeId: 'n1', activeNodeName: 'Feed', activeNodeIndex: 1, activeScenarioId: 's1',
  documents: [{ id: 'd', name: 'Made-up drawing', pageCount: 1 }], markups, pins, layers: { nodes: true, notes: true, tags: false }, drawings: [],
});
const drawn = (c: RoomPidContext, zoom = 0.5) =>
  renderToStaticMarkup(createElement(RoomPidMarks, { context: c, docId: 'd', page: 1, size: PAGE, zoom }));

describe('the Room view draws marks as the Studio does', () => {
  test('a cloud is the scalloped outline, not a line between its corners', () => {
    const [w, h] = pagePixels(PAGE, 0.5);
    const outline = markupShapes(mark('cloud'), w, h, 0.5).find((s) => s.shape === 'path' && s.stroke) as { data: string };
    const html = drawn(context([mark('cloud')]));
    expect(outline.data.match(/A /g)!.length).toBeGreaterThan(8);
    expect(html).toContain(`d="${outline.data}"`);
    expect(html).not.toContain('<polyline');
  });

  test('a callout has its dot at the first point and its words at the last', () => {
    const html = drawn(context([mark('callout', { text: 'Check valve' })]));
    expect(html).toContain('<circle cx="100" cy="120"');
    expect(html).toMatch(/<text x="300" y="200"[^>]*>Check valve<\/text>/);
  });

  test('on a big screen everything grows with the page', () => {
    expect(drawn(context([]), 3)).toContain('viewBox="0 0 1000 800"');
  });

  test('the node and the cause in discussion stand out', () => {
    const line = (nodeId: string) => drawn(context([mark('node-highlight', { nodeId, layer: 'nodes' })]));
    expect(line('n1').match(/<polyline/g)).toHaveLength(2);
    expect(line('n2').match(/<polyline/g)).toHaveLength(1);
    const pin = (scenarioId: string) => ({ id: 'p', docId: 'd', page: 1, x: 0.5, y: 0.5, pinMode: 'cause', nodeId: 'n1', deviationId: 'd1', scenarioId, label: 'C-1' });
    expect(drawn(context([], [pin('s1')]))).toContain('is-current');
    expect(drawn(context([], [pin('s2')]))).not.toContain('is-current');
  });

  test('leaves out hidden marks, hidden layers and other pages', () => {
    const html = drawn(context([mark('cloud', { visible: false }), mark('tag', { layer: 'tags' }), mark('callout', { page: 2 })]));
    expect(html).not.toContain('<g');
  });
});
