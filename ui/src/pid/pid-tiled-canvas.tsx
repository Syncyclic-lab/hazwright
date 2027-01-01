import Konva from 'konva';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_FLOW_COLOR, DEFAULT_NOTE_COLOR, normalizePoint,
  REDLINE_COLOR, type MarkupTool, type NodeLinetype, type NormalizedPoint, type PidMarkup, type PidPhaPin, type PidQuickLink,
} from './pid-studio';
import { markupShapes, pagePixels as sDim, PID_FONT, pinShapes, quickLinkShapes, type PidShape } from './pid-shapes';
import { computeVisibleTiles, MAX_CACHED_TILES, TILE_SIZE, TileCache, type PageSize } from './pid-tiled';

export type PidCanvasSelection = { kind: 'markup'; id: string } | { kind: 'quicklink'; id: string } | { kind: 'pin'; id: string } | null;
export type PidDraftStroke = { kind: 'node-highlight' | 'flow-arrow' | 'cloud' | 'callout'; points: NormalizedPoint[] };
export type PidTiledCanvasProps = {
  pdfProxy: PDFDocumentProxy | null; docId: string; page: number; pageSize: PageSize;
  onPageSizeChange?: (size: PageSize) => void; zoom: number; pan: { x: number; y: number };
  onPanChange: (pan: { x: number; y: number }) => void;
  onZoomAndPanChange: (zoom: number, pan: { x: number; y: number }) => void;
  onViewportSizeChange?: (size: { width: number; height: number }) => void;
  tool: MarkupTool; activeNodeId?: string; activeColor: string; activeLinetype: NodeLinetype; dimOtherNodes?: boolean;
  markups: PidMarkup[]; quickLinks: PidQuickLink[]; pins: PidPhaPin[]; selection: PidCanvasSelection;
  onSelectItem: (sel: PidCanvasSelection) => void; onSelectNode?: (nodeId: string) => void;
  onClickQuickLink: (ql: PidQuickLink) => void; onClickPin: (pin: PidPhaPin) => void;
  onPointToolClick: (tool: 'tag' | 'quick-link' | 'pin-pha', point: NormalizedPoint) => void;
  onCompleteDraft: (draft: PidDraftStroke) => void;
};

const clampZ = (z: number) => (!Number.isFinite(z) || z <= 0 ? 1 : Math.max(0.25, Math.min(6, Math.round(z * 100) / 100)));

function wire(node: Konva.Node, on: boolean, click?: () => void, hover?: (h: boolean) => void) {
  if (!on) return void node.listening(false);
  node.on('mousedown tap', (ev) => {
    if (ev.evt instanceof MouseEvent && ev.evt.button !== 0) return;
    ev.cancelBubble = true; click?.();
  });
  if (hover) { node.on('mouseenter', () => hover(true)); node.on('mouseleave', () => hover(false)); }
}

const shadowOf = (s: PidShape) => (s.shadow ? { shadowColor: s.shadow.color, shadowBlur: s.shadow.blur, shadowOffsetY: s.shadow.y ?? 0, shadowOpacity: s.shadow.opacity ?? 1 } : {});

function shapeNode(s: PidShape): Konva.Shape | Konva.Label {
  const common = { opacity: s.opacity ?? 1, listening: s.hit !== 0, ...shadowOf(s) };
  switch (s.shape) {
    case 'line':
      return new Konva.Line({ ...common, points: s.points.flatMap((p) => [p.x, p.y]), stroke: s.stroke, strokeWidth: s.width, dash: s.dash, closed: s.closed, fill: s.fill, lineCap: 'round', lineJoin: 'round', hitStrokeWidth: s.hit });
    case 'path':
      return new Konva.Path({ ...common, data: s.data, stroke: s.stroke, strokeWidth: s.width, fill: s.fill, lineCap: 'round', lineJoin: 'round', hitStrokeWidth: s.hit });
    case 'circle':
      return new Konva.Circle({ ...common, x: s.x, y: s.y, radius: s.radius, fill: s.fill, stroke: s.stroke, strokeWidth: s.width, dash: s.dash });
    case 'label': {
      const l = new Konva.Label({ x: s.x, y: s.y }), t = new Konva.Text({ text: s.text, fontFamily: PID_FONT, fontStyle: 'bold', fontSize: s.fontSize, fill: s.color, padding: s.padding });
      l.add(new Konva.Tag({ ...shadowOf(s), fill: s.fill, stroke: s.stroke, strokeWidth: s.width, cornerRadius: s.radius }), t); l.offset({ x: t.width() / 2, y: t.height() / 2 });
      return l;
    }
    case 'text':
      return new Konva.Text({ ...common, x: s.x, y: s.y, text: s.text, fontFamily: PID_FONT, fontSize: s.fontSize, fontStyle: 'bold', fill: s.color, align: 'center', verticalAlign: 'middle', width: s.boxWidth, height: s.boxWidth, offsetX: s.boxWidth / 2, offsetY: s.boxWidth / 2 });
  }
}

function groupOf(shapes: PidShape[], opacity = 1): Konva.Group | null {
  if (!shapes.length) return null;
  const g = new Konva.Group({ opacity });
  g.add(...shapes.map(shapeNode));
  return g;
}

export function PidTiledCanvas(props: PidTiledCanvasProps) {
  const { pdfProxy, docId, page, pageSize, zoom, pan, tool, activeNodeId, dimOtherNodes = false, markups, quickLinks, pins, selection } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const layersRef = useRef<{ pdf: Konva.Layer; paper: Konva.Rect; tiles: Konva.Group; markup: Konva.Layer; committed: Konva.Group } | null>(null);
  const tileCacheRef = useRef(new TileCache<HTMLCanvasElement>(MAX_CACHED_TILES));
  const mountedRef = useRef(new Map<string, Konva.Image>());
  const shapesRef = useRef(new Map<string, { sig: string; node: Konva.Shape | Konva.Group }>());
  const pdfPageRef = useRef<PDFPageProxy | null>(null);
  const tileJobRef = useRef<(() => void) | null>(null);
  const gridSigRef = useRef('');
  const spaceRef = useRef(false);
  const latestRef = useRef(props);
  latestRef.current = props;

  const [vpSize, setVpSize] = useState({ width: 900, height: 640 });
  const [pageSeq, setPageSeq] = useState(0);
  const [panning, setPanning] = useState(false);
  const [hoverHit, setHoverHit] = useState(false);
  const [sw, sh] = sDim(pageSize, zoom);

  useEffect(() => {
    const isEd = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable || Boolean(t.closest('[contenteditable="true"], [contenteditable=""]')));
    const kd = (e: KeyboardEvent) => { if (e.code === 'Space' && !isEd(e.target)) { e.preventDefault(); spaceRef.current = true; } };
    const ku = (e: KeyboardEvent) => { if (e.code === 'Space') spaceRef.current = false; };
    const bl = () => { spaceRef.current = false; };
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku); window.addEventListener('blur', bl);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', bl); };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const w0 = Math.max(100, host.clientWidth || 900), h0 = Math.max(100, host.clientHeight || 640);
    setVpSize({ width: w0, height: h0 }); latestRef.current.onViewportSizeChange?.({ width: w0, height: h0 });

    const stage = new Konva.Stage({ container: host, width: w0, height: h0 });
    const pdf = new Konva.Layer({ listening: false }), tiles = new Konva.Group({ listening: false });
    const paper = new Konva.Rect({ x: 0, y: 0, width: 1100, height: 850, fill: '#fff', shadowColor: 'rgba(15,23,42,0.16)', shadowBlur: 18, shadowOffsetY: 4, listening: false });
    pdf.add(paper, tiles);

    const markup = new Konva.Layer(), committed = new Konva.Group(), draftGroup = new Konva.Group({ listening: false });
    markup.add(committed, draftGroup); stage.add(pdf, markup);
    layersRef.current = { pdf, paper, tiles, markup, committed };

    let panDrag: { sx: number; sy: number; px: number; py: number } | null = null, draft: PidDraftStroke | null = null;
    let rafPan: number | null = null, nextPan: { x: number; y: number } | null = null;
    let rafZoom: number | null = null, nextZoom: { zoom: number; pan: { x: number; y: number } } | null = null;
    let rafDraft: number | null = null;

    const paintDraft = (d: PidDraftStroke | null) => {
      draftGroup.destroyChildren();
      if (d) {
        const cur = latestRef.current, [dw, dh] = sDim(cur.pageSize, cur.zoom);
        const color = d.kind === 'node-highlight' ? cur.activeColor : d.kind === 'cloud' ? REDLINE_COLOR : d.kind === 'flow-arrow' ? DEFAULT_FLOW_COLOR : DEFAULT_NOTE_COLOR;
        const n = groupOf(markupShapes({ id: '__draft__', docId: cur.docId, page: cur.page, kind: d.kind, color, linetype: d.kind === 'node-highlight' ? cur.activeLinetype : undefined, points: d.points, strokeWidth: d.kind === 'node-highlight' ? 14 : 3, layer: 'nodes' }, dw, dh, cur.zoom, { draft: true }));
        if (n) draftGroup.add(n);
      }
      markup.batchDraw();
    };

    stage.on('wheel', (e) => {
      e.evt.preventDefault();
      const ptr = stage.getPointerPosition();
      if (!ptr) return;
      const b = nextZoom ?? { zoom: latestRef.current.zoom, pan: latestRef.current.pan };
      const z = clampZ(b.zoom * (e.evt.deltaY < 0 ? 1.15 : 1 / 1.15));
      if (Math.abs(z - b.zoom) < 0.001) return;
      nextZoom = { zoom: z, pan: { x: Math.round(ptr.x - ((ptr.x - b.pan.x) / b.zoom) * z), y: Math.round(ptr.y - ((ptr.y - b.pan.y) / b.zoom) * z) } };
      if (rafZoom === null) rafZoom = window.requestAnimationFrame(() => {
        rafZoom = null; if (nextZoom) { const v = nextZoom; nextZoom = null; latestRef.current.onZoomAndPanChange(v.zoom, v.pan); }
      });
    });

    stage.on('mousedown', (e) => {
      const cur = latestRef.current, btn = e.evt.button;
      if (btn === 1 || cur.tool === 'pan' || spaceRef.current) { panDrag = { sx: e.evt.clientX, sy: e.evt.clientY, px: cur.pan.x, py: cur.pan.y }; setPanning(true); return; }
      if (btn !== 0) return;
      if (cur.tool === 'select') { if (e.target === stage) cur.onSelectItem(null); return; }
      const ptr = stage.getPointerPosition();
      if (!ptr) return;
      const [dw, dh] = sDim(cur.pageSize, cur.zoom), pt = normalizePoint(ptr.x - cur.pan.x, ptr.y - cur.pan.y, dw, dh);
      if (cur.tool === 'pin-pha' || cur.tool === 'quick-link' || cur.tool === 'tag') cur.onPointToolClick(cur.tool, pt);
      else { draft = { kind: cur.tool, points: [pt, pt] }; paintDraft(draft); }
    });

    stage.on('mousemove', (e) => {
      if (panDrag) {
        const p = { x: Math.round(panDrag.px + e.evt.clientX - panDrag.sx), y: Math.round(panDrag.py + e.evt.clientY - panDrag.sy) };
        pdf.position(p); markup.position(p); pdf.batchDraw(); markup.batchDraw(); nextPan = p;
        if (rafPan === null) rafPan = window.requestAnimationFrame(() => {
          rafPan = null; if (nextPan) { latestRef.current.onPanChange(nextPan); nextPan = null; }
        });
        return;
      }
      if (!draft) return;
      const ptr = stage.getPointerPosition();
      if (!ptr) return;
      const cur = latestRef.current, [dw, dh] = sDim(cur.pageSize, cur.zoom), pt = normalizePoint(ptr.x - cur.pan.x, ptr.y - cur.pan.y, dw, dh);
      if (draft.kind === 'node-highlight') {
        const last = draft.points[draft.points.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) <= 0.004) return;
        draft = { ...draft, points: [...draft.points, pt] };
      } else draft = { ...draft, points: [draft.points[0], pt] };
      if (rafDraft === null) rafDraft = window.requestAnimationFrame(() => { rafDraft = null; paintDraft(draft); });
    });

    const finish = () => {
      if (panDrag) { panDrag = null; setPanning(false); if (nextPan) { latestRef.current.onPanChange(nextPan); nextPan = null; } }
      if (draft) {
        const done = draft; draft = null;
        if (rafDraft !== null) { window.cancelAnimationFrame(rafDraft); rafDraft = null; }
        paintDraft(null); latestRef.current.onCompleteDraft(done);
      }
    };
    stage.on('mouseup', finish); window.addEventListener('mouseup', finish);

    const ro = new ResizeObserver((es) => {
      const r = es[0]?.contentRect;
      if (!r) return;
      const width = Math.max(100, Math.round(r.width)), height = Math.max(100, Math.round(r.height));
      stage.size({ width, height }); setVpSize({ width, height }); latestRef.current.onViewportSizeChange?.({ width, height });
    });
    ro.observe(host);

    return () => {
      ro.disconnect(); window.removeEventListener('mouseup', finish);
      for (const id of [rafPan, rafZoom, rafDraft]) if (id !== null) window.cancelAnimationFrame(id);
      tileJobRef.current?.(); tileJobRef.current = null;
      mountedRef.current.clear(); shapesRef.current.clear(); stage.destroy(); layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    tileJobRef.current?.(); tileJobRef.current = null; gridSigRef.current = '';
    tileCacheRef.current.clear(); mountedRef.current.clear();
    layersRef.current?.tiles.destroyChildren(); layersRef.current?.pdf.batchDraw();
    if (!pdfProxy) { pdfPageRef.current = null; return; }

    let cancelled = false, loaded: PDFPageProxy | null = null;
    void pdfProxy.getPage(Math.max(1, Math.min(pdfProxy.numPages, page))).then((p) => {
      if (cancelled) return void p.cleanup();
      loaded = pdfPageRef.current = p;
      const vp = p.getViewport({ scale: 1 });
      latestRef.current.onPageSizeChange?.({ width: vp.width, height: vp.height });
      setPageSeq((s) => s + 1);
    }).catch(() => {});
    return () => { cancelled = true; tileJobRef.current?.(); tileJobRef.current = null; pdfPageRef.current = null; loaded?.cleanup(); };
  }, [pdfProxy, page]);

  useEffect(() => {
    const L = layersRef.current;
    if (!L) return;
    L.pdf.position(pan); L.markup.position(pan); L.paper.size({ width: sw, height: sh }); L.pdf.batchDraw(); L.markup.batchDraw();
  }, [pan, sw, sh]);

  useEffect(() => {
    const pdfPage = pdfPageRef.current, L = layersRef.current;
    if (!pdfPage || !L) return;
    const vis = computeVisibleTiles({ x: -pan.x, y: -pan.y, width: vpSize.width, height: vpSize.height }, pageSize, zoom, TILE_SIZE);
    const sig = `${docId}:${page}:${Math.round(zoom * 1000)}|${vis.map((t) => `${t.tx},${t.ty}`).join(';')}`;
    if (sig === gridSigRef.current) return;
    gridSigRef.current = sig;

    const visKeys = new Set(vis.map((t) => `${docId}:${page}:${t.key}`)), mounted = mountedRef.current;
    for (const [k, img] of mounted) if (!visKeys.has(k)) { img.destroy(); mounted.delete(k); }

    const mount = (k: string, image: HTMLCanvasElement, t: (typeof vis)[number]) => {
      const img = new Konva.Image({ image, x: t.x, y: t.y, width: t.width, height: t.height, listening: false });
      L.tiles.add(img); mounted.set(k, img);
    };

    const cx = -pan.x + vpSize.width / 2, cy = -pan.y + vpSize.height / 2;
    const miss: Array<{ tile: (typeof vis)[number]; key: string; dist: number }> = [];
    for (const tile of vis) {
      const key = `${docId}:${page}:${tile.key}`;
      if (mounted.has(key)) continue;
      const hit = tileCacheRef.current.get(key);
      if (hit) mount(key, hit, tile);
      else miss.push({ tile, key, dist: Math.hypot(tile.x + tile.width / 2 - cx, tile.y + tile.height / 2 - cy) });
    }
    L.pdf.batchDraw();
    if (!miss.length) return;

    tileJobRef.current?.(); miss.sort((a, b) => a.dist - b.dist);
    let cancelled = false, task: { cancel: () => void } | null = null;
    tileJobRef.current = () => { cancelled = true; task?.cancel(); };

    const dpr = Math.min(window.devicePixelRatio || 1, 2), rvp = pdfPage.getViewport({ scale: zoom * dpr });
    void (async () => {
      for (const { tile, key } of miss) {
        if (cancelled || tileCacheRef.current.has(key)) continue;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(tile.width * dpr)); canvas.height = Math.max(1, Math.ceil(tile.height * dpr));
        const r = pdfPage.render({ canvas, viewport: rvp, transform: [1, 0, 0, 1, -tile.x * dpr, -tile.y * dpr] });
        task = r;
        try { await r.promise; } catch { if (cancelled) break; continue; } finally { task = null; }
        if (cancelled) break;
        tileCacheRef.current.set(key, canvas);
        if (!mounted.has(key) && layersRef.current) { mount(key, canvas, tile); layersRef.current.pdf.batchDraw(); }
      }
    })();
  }, [docId, page, pageSeq, pageSize, zoom, pan, vpSize]);

  useEffect(() => {
    const L = layersRef.current;
    if (!L) return;
    const cache = shapesRef.current, isSel = tool === 'select', seen = new Set<string>(), bSig = `${sw}x${sh}:${zoom}`;
    let orderDirty = false;

    const put = (key: string, sig: string, create: () => Konva.Shape | Konva.Group | null) => {
      seen.add(key);
      const hit = cache.get(key);
      if (hit && hit.sig === sig) { if (orderDirty) hit.node.moveToTop(); return; }
      if (hit) { hit.node.destroy(); cache.delete(key); }
      const node = create();
      if (node) { L.committed.add(node); cache.set(key, { sig, node }); orderDirty = true; }
    };

    for (const m of markups) {
      const sel = selection?.kind === 'markup' && selection.id === m.id;
      const act = Boolean(activeNodeId && m.nodeId && m.nodeId === activeNodeId);
      const dim = Boolean(dimOtherNodes && activeNodeId && m.nodeId !== activeNodeId);
      const sig = `${bSig}:${m.kind}:${m.color}:${m.linetype ?? ''}:${m.strokeWidth ?? ''}:${m.text ?? ''}:${m.points.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(';')}:${+sel}${+act}${+dim}${+isSel}`;
      put(`m:${m.id}`, sig, () => {
        const g = groupOf(markupShapes(m, sw, sh, zoom, { selected: sel, active: act }), dim ? 0.25 : 1);
        if (g) wire(g, isSel, () => { latestRef.current.onSelectItem({ kind: 'markup', id: m.id }); if (m.nodeId) latestRef.current.onSelectNode?.(m.nodeId); }, setHoverHit);
        return g;
      });
    }

    for (const ql of quickLinks) {
      const sel = selection?.kind === 'quicklink' && selection.id === ql.id;
      put(`q:${ql.id}`, `${sw}x${sh}:${ql.x.toFixed(4)},${ql.y.toFixed(4)}:${ql.label}:${+sel}`, () => {
        const g = groupOf(quickLinkShapes(ql, sw, sh, { selected: sel }))!;
        wire(g, true, () => latestRef.current.onClickQuickLink(ql), setHoverHit);
        return g;
      });
    }

    for (const pin of pins) {
      const sel = selection?.kind === 'pin' && selection.id === pin.id;
      const act = Boolean(activeNodeId && pin.nodeId === activeNodeId);
      const dim = Boolean(dimOtherNodes && activeNodeId && pin.nodeId !== activeNodeId);
      put(`p:${pin.id}`, `${sw}x${sh}:${pin.x.toFixed(4)},${pin.y.toFixed(4)}:${pin.pinMode}:${pin.label}:${+sel}${+act}${+dim}`, () => {
        const g = groupOf(pinShapes(pin, sw, sh, { selected: sel, active: act }), dim ? 0.35 : 1)!;
        wire(g, true, () => latestRef.current.onClickPin(pin), setHoverHit);
        return g;
      });
    }

    for (const [k, e] of cache) if (!seen.has(k)) { e.node.destroy(); cache.delete(k); }
    L.markup.batchDraw();
  }, [markups, quickLinks, pins, sw, sh, zoom, selection, activeNodeId, dimOtherNodes, tool]);

  const cur = panning ? 'is-panning' : tool === 'pan' ? 'tool-pan' : tool !== 'select' ? 'tool-draw' : hoverHit ? 'is-pointer' : '';
  return (
    <div
      ref={hostRef}
      className={`pid-konva-host${cur ? ` ${cur}` : ''}`}
      data-testid="pid-tiled-canvas"
      data-page-left={Math.round(pan.x)}
      data-page-top={Math.round(pan.y)}
      data-page-right={Math.round(pan.x + sw)}
      data-page-bottom={Math.round(pan.y + sh)}
    />
  );
}
