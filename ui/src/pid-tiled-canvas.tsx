// Imperative Konva.js + tiled pdf.js P&ID viewer with two Konva.Layers:
//   Layer 1 (pdfLayer):   on-demand 512x512 HiDPI pdfjs-dist tiles via LRU TileCache
//   Layer 2 (markupLayer): interactive markups, node highlights, flow arrows, clouds,
//                          callouts, ISA tags, off-page Quick Links, and PHA pins
//                          with direct HAZOP Node ID linkage.
import Konva from 'konva';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { useEffect, useRef, useState } from 'react';
import {
  buildRevisionCloudPath,
  DEFAULT_FLOW_COLOR,
  DEFAULT_NOTE_COLOR,
  denormalizePoint,
  normalizePoint,
  REDLINE_COLOR,
  type MarkupTool,
  type NodeLinetype,
  type NormalizedPoint,
  type PidMarkup,
  type PidPhaPin,
  type PidQuickLink,
} from './pid-studio';
import {
  computeVisibleTiles,
  linetypeDashArray,
  MAX_CACHED_TILES,
  TILE_SIZE,
  TileCache,
  type PageSize,
} from './pid-tiled';

export type PidCanvasSelection =
  | { kind: 'markup'; id: string }
  | { kind: 'quicklink'; id: string }
  | { kind: 'pin'; id: string }
  | null;

export type PidDraftStroke = {
  kind: 'node-highlight' | 'flow-arrow' | 'cloud' | 'callout';
  points: NormalizedPoint[];
};

export type PidTiledCanvasProps = {
  pdfProxy: PDFDocumentProxy | null;
  docId: string;
  page: number;
  pageSize: PageSize;
  onPageSizeChange?: (size: PageSize) => void;
  zoom: number;
  pan: { x: number; y: number };
  onPanChange: (pan: { x: number; y: number }) => void;
  onZoomAndPanChange: (zoom: number, pan: { x: number; y: number }) => void;
  onViewportSizeChange?: (size: { width: number; height: number }) => void;
  tool: MarkupTool;
  activeNodeId?: string;
  activeColor: string;
  activeLinetype: NodeLinetype;
  dimOtherNodes?: boolean;
  markups: PidMarkup[];
  quickLinks: PidQuickLink[];
  pins: PidPhaPin[];
  selection: PidCanvasSelection;
  onSelectItem: (sel: PidCanvasSelection) => void;
  onSelectNode?: (nodeId: string) => void;
  onClickQuickLink: (ql: PidQuickLink) => void;
  onClickPin: (pin: PidPhaPin) => void;
  onPointToolClick: (tool: 'tag' | 'quick-link' | 'pin-pha', point: NormalizedPoint) => void;
  onCompleteDraft: (draft: PidDraftStroke) => void;
};

function clampZoomValue(z: number): number {
  if (!Number.isFinite(z) || z <= 0) return 1;
  return Math.max(0.25, Math.min(6, Math.round(z * 100) / 100));
}

function buildMarkupKonvaNode(
  m: PidMarkup,
  stageWidth: number,
  stageHeight: number,
  zoom: number,
  opts: {
    isDraft?: boolean;
    isSelected?: boolean;
    isActiveNode?: boolean;
    isDimmed?: boolean;
    interactive?: boolean;
    onClick?: () => void;
    onHover?: (hovering: boolean) => void;
  },
): Konva.Shape | Konva.Group | null {
  const { isDraft = false, isSelected = false, isActiveNode = false, isDimmed = false, interactive = false } = opts;
  const baseOpacity = isDimmed ? 0.25 : 1;

  const wireEvents = (node: Konva.Node) => {
    if (!interactive || isDraft) {
      node.listening(false);
      return;
    }
    node.on('mousedown tap', (ev) => {
      if (ev.evt instanceof MouseEvent && ev.evt.button !== 0) return;
      ev.cancelBubble = true;
      opts.onClick?.();
    });
    node.on('mouseenter', () => opts.onHover?.(true));
    node.on('mouseleave', () => opts.onHover?.(false));
  };

  if (m.kind === 'node-highlight' && m.points.length >= 2) {
    const flat: number[] = [];
    for (const p of m.points) {
      const d = denormalizePoint(p, stageWidth, stageHeight);
      flat.push(d.x, d.y);
    }
    const baseWidth = (m.strokeWidth ?? 14) * zoom;
    const strokeW = isActiveNode ? baseWidth + Math.max(3, 2 * zoom) : baseWidth;
    const group = new Konva.Group({ opacity: baseOpacity });

    // Subtle outer glow/outline for active HAZOP node or selected markup
    if ((isActiveNode || isSelected) && !isDraft) {
      group.add(
        new Konva.Line({
          points: flat,
          stroke: isSelected ? '#0f6cbd' : m.color,
          strokeWidth: strokeW + 6,
          opacity: isSelected ? 0.35 : 0.22,
          lineCap: 'round',
          lineJoin: 'round',
          listening: false,
        }),
      );
    }

    const line = new Konva.Line({
      points: flat,
      stroke: m.color,
      strokeWidth: strokeW,
      opacity: isActiveNode ? 0.56 : 0.38,
      lineCap: 'round',
      lineJoin: 'round',
      dash: linetypeDashArray(m.linetype, zoom),
      hitStrokeWidth: Math.max(18, strokeW),
      shadowColor: isSelected ? '#0f6cbd' : isActiveNode ? m.color : undefined,
      shadowBlur: isSelected ? 10 : isActiveNode ? 12 : 0,
      shadowOpacity: isSelected || isActiveNode ? 0.8 : 0,
    });
    group.add(line);
    wireEvents(group);
    return group;
  }

  if (m.kind === 'flow-arrow' && m.points.length >= 2) {
    const p0 = denormalizePoint(m.points[0], stageWidth, stageHeight);
    const p1 = denormalizePoint(m.points[m.points.length - 1], stageWidth, stageHeight);
    const scale = Math.max(0.8, zoom);
    const arrow = new Konva.Arrow({
      points: [p0.x, p0.y, p1.x, p1.y],
      stroke: m.color,
      fill: m.color,
      strokeWidth: ((m.strokeWidth ?? 3) + (isActiveNode ? 1 : 0)) * scale,
      pointerLength: 12 * scale,
      pointerWidth: 10 * scale,
      lineCap: 'round',
      lineJoin: 'round',
      hitStrokeWidth: 16,
      opacity: baseOpacity,
      shadowColor: isSelected ? '#0f6cbd' : isActiveNode ? m.color : undefined,
      shadowBlur: isSelected || isActiveNode ? 8 : 0,
      shadowOpacity: isSelected || isActiveNode ? 0.85 : 0,
    });
    wireEvents(arrow);
    return arrow;
  }

  if (m.kind === 'cloud' && m.points.length >= 2) {
    const data = buildRevisionCloudPath(m.points, stageWidth, stageHeight);
    if (!data) return null;
    const group = new Konva.Group({ opacity: baseOpacity });
    group.add(
      new Konva.Path({
        data,
        fill: m.color,
        opacity: 0.08,
        listening: false,
      }),
    );
    const outline = new Konva.Path({
      data,
      stroke: m.color,
      strokeWidth: isActiveNode ? 3 : 2.2,
      hitStrokeWidth: 14,
      shadowColor: isSelected ? '#0f6cbd' : isActiveNode ? m.color : undefined,
      shadowBlur: isSelected || isActiveNode ? 8 : 0,
    });
    group.add(outline);
    wireEvents(group);
    return group;
  }

  if (m.kind === 'callout' && m.points.length >= 2) {
    const tip = denormalizePoint(m.points[0], stageWidth, stageHeight);
    const box = denormalizePoint(m.points[m.points.length - 1], stageWidth, stageHeight);
    const labelText = m.text || (isDraft ? 'Note…' : 'Note');
    const group = new Konva.Group({ opacity: baseOpacity });

    group.add(
      new Konva.Line({
        points: [tip.x, tip.y, box.x, box.y],
        stroke: m.color,
        strokeWidth: isActiveNode ? 2.6 : 2,
        hitStrokeWidth: 12,
      }),
    );
    group.add(
      new Konva.Circle({
        x: tip.x,
        y: tip.y,
        radius: 3.5,
        fill: m.color,
      }),
    );

    const konvaLabel = new Konva.Label({ x: box.x, y: box.y });
    const tag = new Konva.Tag({
      fill: '#ffffff',
      stroke: isSelected ? '#0f6cbd' : m.color,
      strokeWidth: isSelected || isActiveNode ? 2.4 : 1.8,
      cornerRadius: 4,
      shadowColor: isSelected ? '#0f6cbd' : isActiveNode ? m.color : 'rgba(0,0,0,0.12)',
      shadowBlur: isSelected || isActiveNode ? 8 : 4,
      shadowOffsetY: 1,
    });
    const text = new Konva.Text({
      text: labelText,
      fontFamily: 'IBM Plex Sans, Segoe UI, sans-serif',
      fontSize: 12,
      fontStyle: 'bold',
      fill: '#18212d',
      padding: 6,
    });
    konvaLabel.add(tag, text);
    // Center label on box coordinates
    konvaLabel.offsetX(text.width() / 2);
    konvaLabel.offsetY(text.height() / 2);
    group.add(konvaLabel);

    wireEvents(group);
    return group;
  }

  if (m.kind === 'tag' && m.points.length >= 1) {
    const pt = denormalizePoint(m.points[0], stageWidth, stageHeight);
    const labelText = m.text || 'TAG';
    const konvaLabel = new Konva.Label({ x: pt.x, y: pt.y, opacity: baseOpacity });
    const tag = new Konva.Tag({
      fill: '#fef3c7',
      stroke: isSelected ? '#0f6cbd' : m.color,
      strokeWidth: isSelected || isActiveNode ? 2.5 : 1.8,
      cornerRadius: 11,
      shadowColor: isSelected ? '#0f6cbd' : isActiveNode ? m.color : undefined,
      shadowBlur: isSelected || isActiveNode ? 8 : 0,
    });
    const text = new Konva.Text({
      text: labelText,
      fontFamily: 'IBM Plex Sans, Segoe UI, sans-serif',
      fontSize: 11,
      fontStyle: 'bold',
      fill: m.color,
      padding: 5,
    });
    konvaLabel.add(tag, text);
    konvaLabel.offsetX(text.width() / 2);
    konvaLabel.offsetY(text.height() / 2);
    wireEvents(konvaLabel);
    return konvaLabel;
  }

  return null;
}

export function PidTiledCanvas({
  pdfProxy,
  docId,
  page,
  pageSize,
  onPageSizeChange,
  zoom,
  pan,
  onPanChange,
  onZoomAndPanChange,
  onViewportSizeChange,
  tool,
  activeNodeId,
  activeColor,
  activeLinetype,
  dimOtherNodes = false,
  markups,
  quickLinks,
  pins,
  selection,
  onSelectItem,
  onSelectNode,
  onClickQuickLink,
  onClickPin,
  onPointToolClick,
  onCompleteDraft,
}: PidTiledCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const pdfLayerRef = useRef<Konva.Layer | null>(null);
  const paperRectRef = useRef<Konva.Rect | null>(null);
  const tileGroupRef = useRef<Konva.Group | null>(null);
  const markupLayerRef = useRef<Konva.Layer | null>(null);
  const committedGroupRef = useRef<Konva.Group | null>(null);
  const draftGroupRef = useRef<Konva.Group | null>(null);

  const tileCacheRef = useRef<TileCache<HTMLCanvasElement>>(new TileCache<HTMLCanvasElement>(MAX_CACHED_TILES));
  const mountedTilesRef = useRef<Map<string, Konva.Image>>(new Map());
  const pdfPageRef = useRef<PDFPageProxy | null>(null);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({ width: 900, height: 640 });
  const [pageReadySeq, setPageReadySeq] = useState<number>(0);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [hoverInteractive, setHoverInteractive] = useState<boolean>(false);

  // Keep latest props in a ref for imperative Konva stage listeners
  const latestRef = useRef({
    zoom,
    pan,
    pageSize,
    tool,
    activeColor,
    activeLinetype,
    docId,
    page,
    onPanChange,
    onZoomAndPanChange,
    onPageSizeChange,
    onViewportSizeChange,
    onSelectItem,
    onSelectNode,
    onPointToolClick,
    onCompleteDraft,
  });
  latestRef.current = {
    zoom,
    pan,
    pageSize,
    tool,
    activeColor,
    activeLinetype,
    docId,
    page,
    onPanChange,
    onZoomAndPanChange,
    onPageSizeChange,
    onViewportSizeChange,
    onSelectItem,
    onSelectNode,
    onPointToolClick,
    onCompleteDraft,
  };

  const panDragRef = useRef<{ startClientX: number; startClientY: number; startPanX: number; startPanY: number } | null>(
    null,
  );
  const draftRef = useRef<PidDraftStroke | null>(null);
  const spaceHeldRef = useRef<boolean>(false);

  const stageWidth = Math.max(1, Math.round(pageSize.width * zoom));
  const stageHeight = Math.max(1, Math.round(pageSize.height * zoom));

  // Track Spacebar for temporary pan in any tool
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target.isContentEditable
      ) {
        return true;
      }
      return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditableTarget(e.target)) {
        e.preventDefault();
        spaceHeldRef.current = true;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceHeldRef.current = false;
    };
    const onBlur = () => {
      spaceHeldRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Initialize imperative Konva.Stage with two Konva.Layers (pdfLayer + markupLayer)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const initialW = Math.max(100, host.clientWidth || 900);
    const initialH = Math.max(100, host.clientHeight || 640);
    setViewportSize({ width: initialW, height: initialH });
    latestRef.current.onViewportSizeChange?.({ width: initialW, height: initialH });

    const stage = new Konva.Stage({
      container: host,
      width: initialW,
      height: initialH,
    });

    // Layer 1: Tiled PDF rendering layer
    const pdfLayer = new Konva.Layer({ listening: false });
    const paperRect = new Konva.Rect({
      x: 0,
      y: 0,
      width: 1100,
      height: 850,
      fill: '#ffffff',
      shadowColor: 'rgba(15, 23, 42, 0.16)',
      shadowBlur: 18,
      shadowOffsetY: 4,
      listening: false,
    });
    const tileGroup = new Konva.Group({ listening: false });
    pdfLayer.add(paperRect, tileGroup);

    // Layer 2: Interactive P&ID markups, Quick Links, PHA Pins, and live draft
    const markupLayer = new Konva.Layer();
    const committedGroup = new Konva.Group();
    const draftGroup = new Konva.Group({ listening: false });
    markupLayer.add(committedGroup, draftGroup);

    stage.add(pdfLayer, markupLayer);

    stageRef.current = stage;
    pdfLayerRef.current = pdfLayer;
    paperRectRef.current = paperRect;
    tileGroupRef.current = tileGroup;
    markupLayerRef.current = markupLayer;
    committedGroupRef.current = committedGroup;
    draftGroupRef.current = draftGroup;

    // Helper to redraw live draft shape on markupLayer
    const renderDraftOnLayer = (draft: PidDraftStroke | null) => {
      draftGroup.destroyChildren();
      if (draft) {
        const cur = latestRef.current;
        const sw = Math.max(1, Math.round(cur.pageSize.width * cur.zoom));
        const sh = Math.max(1, Math.round(cur.pageSize.height * cur.zoom));
        const color =
          draft.kind === 'node-highlight'
            ? cur.activeColor
            : draft.kind === 'cloud'
              ? REDLINE_COLOR
              : draft.kind === 'flow-arrow'
                ? DEFAULT_FLOW_COLOR
                : DEFAULT_NOTE_COLOR;
        const node = buildMarkupKonvaNode(
          {
            id: '__draft__',
            docId: cur.docId,
            page: cur.page,
            kind: draft.kind,
            color,
            linetype: draft.kind === 'node-highlight' ? cur.activeLinetype : undefined,
            points: draft.points,
            strokeWidth: draft.kind === 'node-highlight' ? 14 : 3,
            layer: 'nodes',
          },
          sw,
          sh,
          cur.zoom,
          { isDraft: true },
        );
        if (node) draftGroup.add(node);
      }
      markupLayer.batchDraw();
    };

    // Wheel zoom-to-cursor
    stage.on('wheel', (e) => {
      e.evt.preventDefault();
      const pointer = stage.getPointerPosition();
      if (!pointer) return;
      const cur = latestRef.current;
      const oldZoom = cur.zoom;
      const factor = e.evt.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZoom = clampZoomValue(oldZoom * factor);
      if (Math.abs(nextZoom - oldZoom) < 0.001) return;

      const pageX = (pointer.x - cur.pan.x) / oldZoom;
      const pageY = (pointer.y - cur.pan.y) / oldZoom;
      const nextPan = {
        x: Math.round(pointer.x - pageX * nextZoom),
        y: Math.round(pointer.y - pageY * nextZoom),
      };
      cur.onZoomAndPanChange(nextZoom, nextPan);
    });

    // Pointer down: pan, select clear, point tools, or draft stroke start
    stage.on('mousedown', (e) => {
      const cur = latestRef.current;
      const button = e.evt.button;
      const wantsPan = button === 1 || cur.tool === 'pan' || spaceHeldRef.current;

      if (wantsPan) {
        panDragRef.current = {
          startClientX: e.evt.clientX,
          startClientY: e.evt.clientY,
          startPanX: cur.pan.x,
          startPanY: cur.pan.y,
        };
        setIsPanning(true);
        return;
      }

      if (button !== 0) return;

      if (cur.tool === 'select') {
        if (e.target === stage) {
          cur.onSelectItem(null);
        }
        return;
      }

      const pointer = stage.getPointerPosition();
      if (!pointer) return;
      const sw = Math.max(1, Math.round(cur.pageSize.width * cur.zoom));
      const sh = Math.max(1, Math.round(cur.pageSize.height * cur.zoom));
      const pt = normalizePoint(pointer.x - cur.pan.x, pointer.y - cur.pan.y, sw, sh);

      if (cur.tool === 'pin-pha' || cur.tool === 'quick-link' || cur.tool === 'tag') {
        cur.onPointToolClick(cur.tool, pt);
        return;
      }

      if (cur.tool === 'node-highlight' || cur.tool === 'flow-arrow' || cur.tool === 'cloud' || cur.tool === 'callout') {
        draftRef.current = { kind: cur.tool, points: [pt, pt] };
        renderDraftOnLayer(draftRef.current);
      }
    });

    let rafPanId: number | null = null;
    let pendingPan: { x: number; y: number } | null = null;

    stage.on('mousemove', (e) => {
      if (panDragRef.current) {
        const dx = e.evt.clientX - panDragRef.current.startClientX;
        const dy = e.evt.clientY - panDragRef.current.startClientY;
        const nextPan = {
          x: Math.round(panDragRef.current.startPanX + dx),
          y: Math.round(panDragRef.current.startPanY + dy),
        };
        // Move Konva layers immediately for smooth 60fps panning
        pdfLayer.position(nextPan);
        markupLayer.position(nextPan);
        pdfLayer.batchDraw();
        markupLayer.batchDraw();

        pendingPan = nextPan;
        if (rafPanId === null) {
          rafPanId = window.requestAnimationFrame(() => {
            rafPanId = null;
            if (pendingPan) {
              latestRef.current.onPanChange(pendingPan);
              pendingPan = null;
            }
          });
        }
        return;
      }

      if (draftRef.current) {
        const pointer = stage.getPointerPosition();
        if (!pointer) return;
        const cur = latestRef.current;
        const sw = Math.max(1, Math.round(cur.pageSize.width * cur.zoom));
        const sh = Math.max(1, Math.round(cur.pageSize.height * cur.zoom));
        const pt = normalizePoint(pointer.x - cur.pan.x, pointer.y - cur.pan.y, sw, sh);

        if (draftRef.current.kind === 'node-highlight') {
          const last = draftRef.current.points[draftRef.current.points.length - 1];
          if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.004) {
            draftRef.current = { ...draftRef.current, points: [...draftRef.current.points, pt] };
            renderDraftOnLayer(draftRef.current);
          }
        } else {
          draftRef.current = { ...draftRef.current, points: [draftRef.current.points[0], pt] };
          renderDraftOnLayer(draftRef.current);
        }
      }
    });

    const finishPointerInteraction = () => {
      if (panDragRef.current) {
        panDragRef.current = null;
        setIsPanning(false);
        if (pendingPan) {
          latestRef.current.onPanChange(pendingPan);
          pendingPan = null;
        }
      }
      if (draftRef.current) {
        const finished = draftRef.current;
        draftRef.current = null;
        renderDraftOnLayer(null);
        latestRef.current.onCompleteDraft(finished);
      }
    };

    stage.on('mouseup', finishPointerInteraction);
    window.addEventListener('mouseup', finishPointerInteraction);

    // ResizeObserver keeps Konva.Stage sized to container across split-screen & drawer toggles
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(100, Math.round(rect.width));
      const h = Math.max(100, Math.round(rect.height));
      stage.width(w);
      stage.height(h);
      setViewportSize({ width: w, height: h });
      latestRef.current.onViewportSizeChange?.({ width: w, height: h });
    });
    ro.observe(host);

    return () => {
      ro.disconnect();
      window.removeEventListener('mouseup', finishPointerInteraction);
      if (rafPanId !== null) window.cancelAnimationFrame(rafPanId);
      mountedTilesRef.current.clear();
      stage.destroy();
      stageRef.current = null;
      pdfLayerRef.current = null;
      paperRectRef.current = null;
      tileGroupRef.current = null;
      markupLayerRef.current = null;
      committedGroupRef.current = null;
      draftGroupRef.current = null;
    };
  }, []);

  // Load active PDF page proxy & reset tile cache on doc/page change
  useEffect(() => {
    tileCacheRef.current.clear();
    mountedTilesRef.current.clear();
    tileGroupRef.current?.destroyChildren();
    pdfLayerRef.current?.batchDraw();

    if (!pdfProxy) {
      pdfPageRef.current = null;
      return;
    }

    let cancelled = false;
    let loadedPage: PDFPageProxy | null = null;
    const clampedPage = Math.max(1, Math.min(pdfProxy.numPages, page));

    void pdfProxy
      .getPage(clampedPage)
      .then((pdfPage) => {
        if (cancelled) {
          pdfPage.cleanup();
          return;
        }
        loadedPage = pdfPage;
        pdfPageRef.current = pdfPage;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        latestRef.current.onPageSizeChange?.({ width: baseViewport.width, height: baseViewport.height });
        setPageReadySeq((s) => s + 1);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      pdfPageRef.current = null;
      loadedPage?.cleanup();
    };
  }, [pdfProxy, page]);

  // Keep Konva layer positions & paper backdrop synchronized with pan & stage dimensions
  useEffect(() => {
    const pdfLayer = pdfLayerRef.current;
    const markupLayer = markupLayerRef.current;
    const paperRect = paperRectRef.current;
    if (!pdfLayer || !markupLayer || !paperRect) return;

    pdfLayer.position(pan);
    markupLayer.position(pan);
    paperRect.width(stageWidth);
    paperRect.height(stageHeight);
    pdfLayer.batchDraw();
    markupLayer.batchDraw();
  }, [pan, stageWidth, stageHeight]);

  // Layer 1: Tiled pdf.js rendering with LRU TileCache & cancellation on zoom/pan change
  useEffect(() => {
    const pdfPage = pdfPageRef.current;
    const tileGroup = tileGroupRef.current;
    const pdfLayer = pdfLayerRef.current;
    if (!pdfPage || !tileGroup || !pdfLayer) return;

    const visibleTiles = computeVisibleTiles(
      { x: -pan.x, y: -pan.y, width: viewportSize.width, height: viewportSize.height },
      pageSize,
      zoom,
      TILE_SIZE,
    );

    const visibleKeys = new Set(visibleTiles.map((t) => `${docId}:${page}:${t.key}`));
    const mounted = mountedTilesRef.current;

    // Remove off-screen or stale-zoom Konva.Image nodes
    for (const [key, imgNode] of mounted.entries()) {
      if (!visibleKeys.has(key)) {
        imgNode.destroy();
        mounted.delete(key);
      }
    }

    // Mount cached tiles immediately; queue uncached tiles sorted closest to viewport center
    const centerX = -pan.x + viewportSize.width / 2;
    const centerY = -pan.y + viewportSize.height / 2;
    const missing: Array<{ tile: (typeof visibleTiles)[number]; cacheKey: string; dist: number }> = [];

    for (const tile of visibleTiles) {
      const cacheKey = `${docId}:${page}:${tile.key}`;
      if (mounted.has(cacheKey)) continue;
      const cachedCanvas = tileCacheRef.current.get(cacheKey);
      if (cachedCanvas) {
        const img = new Konva.Image({
          image: cachedCanvas,
          x: tile.x,
          y: tile.y,
          width: tile.width,
          height: tile.height,
          listening: false,
        });
        tileGroup.add(img);
        mounted.set(cacheKey, img);
      } else {
        const dist = Math.hypot(tile.x + tile.width / 2 - centerX, tile.y + tile.height / 2 - centerY);
        missing.push({ tile, cacheKey, dist });
      }
    }

    pdfLayer.batchDraw();
    if (missing.length === 0) return;

    missing.sort((a, b) => a.dist - b.dist);

    let cancelled = false;
    let activeTask: { cancel: () => void } | null = null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const renderViewport = pdfPage.getViewport({ scale: zoom * dpr });

    void (async () => {
      for (const { tile, cacheKey } of missing) {
        if (cancelled) break;
        const offscreen = document.createElement('canvas');
        offscreen.width = Math.max(1, Math.ceil(tile.width * dpr));
        offscreen.height = Math.max(1, Math.ceil(tile.height * dpr));

        const task = pdfPage.render({
          canvas: offscreen,
          viewport: renderViewport,
          transform: [1, 0, 0, 1, -tile.x * dpr, -tile.y * dpr],
        });
        activeTask = task;

        try {
          await task.promise;
        } catch {
          // Cancelled or interrupted by zoom/pan change
          if (cancelled) break;
          continue;
        } finally {
          activeTask = null;
        }

        if (cancelled) break;

        tileCacheRef.current.set(cacheKey, offscreen);
        if (!mountedTilesRef.current.has(cacheKey) && tileGroupRef.current) {
          const img = new Konva.Image({
            image: offscreen,
            x: tile.x,
            y: tile.y,
            width: tile.width,
            height: tile.height,
            listening: false,
          });
          tileGroupRef.current.add(img);
          mountedTilesRef.current.set(cacheKey, img);
          pdfLayerRef.current?.batchDraw();
        }
      }
    })();

    return () => {
      cancelled = true;
      activeTask?.cancel();
    };
  }, [docId, page, pageReadySeq, pageSize, zoom, pan, viewportSize]);

  // Layer 2: Render all markups, Quick Link badges, and PHA pins as crisp interactive Konva shapes
  useEffect(() => {
    const committedGroup = committedGroupRef.current;
    const markupLayer = markupLayerRef.current;
    if (!committedGroup || !markupLayer) return;

    committedGroup.destroyChildren();
    const isSelectMode = tool === 'select';

    // 1. Markups (node highlights, flow arrows, revision clouds, callouts, ISA tags)
    for (const m of markups) {
      const isSelected = selection?.kind === 'markup' && selection.id === m.id;
      const isActiveNode = Boolean(activeNodeId && m.nodeId && m.nodeId === activeNodeId);
      const isDimmed = Boolean(dimOtherNodes && activeNodeId && m.nodeId !== activeNodeId);

      const node = buildMarkupKonvaNode(m, stageWidth, stageHeight, zoom, {
        isSelected,
        isActiveNode,
        isDimmed,
        interactive: isSelectMode,
        onClick: () => {
          onSelectItem({ kind: 'markup', id: m.id });
          if (m.nodeId) onSelectNode?.(m.nodeId);
        },
        onHover: setHoverInteractive,
      });
      if (node) committedGroup.add(node);
    }

    // 2. Off-page Quick Link badges
    for (const ql of quickLinks) {
      const pt = denormalizePoint({ x: ql.x, y: ql.y }, stageWidth, stageHeight);
      const isSelected = selection?.kind === 'quicklink' && selection.id === ql.id;
      const label = new Konva.Label({ x: pt.x, y: pt.y });
      const tag = new Konva.Tag({
        fill: '#0f6cbd',
        stroke: isSelected ? '#fde047' : '#ffffff',
        strokeWidth: isSelected ? 2.5 : 1.5,
        cornerRadius: 10,
        shadowColor: 'rgba(15, 23, 42, 0.25)',
        shadowBlur: 6,
        shadowOffsetY: 2,
      });
      const text = new Konva.Text({
        text: `↗ ${ql.label}`,
        fontFamily: 'IBM Plex Sans, Segoe UI, sans-serif',
        fontSize: 11,
        fontStyle: 'bold',
        fill: '#ffffff',
        padding: 6,
      });
      label.add(tag, text);
      label.offsetX(text.width() / 2);
      label.offsetY(text.height() / 2);
      label.on('mousedown tap', (ev) => {
        if (ev.evt instanceof MouseEvent && ev.evt.button !== 0) return;
        ev.cancelBubble = true;
        onClickQuickLink(ql);
      });
      label.on('mouseenter', () => setHoverInteractive(true));
      label.on('mouseleave', () => setHoverInteractive(false));
      committedGroup.add(label);
    }

    // 3. Cause / Consequence PHA pins
    for (const pin of pins) {
      const pt = denormalizePoint({ x: pin.x, y: pin.y }, stageWidth, stageHeight);
      const isSelected = selection?.kind === 'pin' && selection.id === pin.id;
      const isActiveNode = Boolean(activeNodeId && pin.nodeId === activeNodeId);
      const isDimmed = Boolean(dimOtherNodes && activeNodeId && pin.nodeId !== activeNodeId);

      const group = new Konva.Group({
        x: pt.x,
        y: pt.y,
        opacity: isDimmed ? 0.35 : 1,
      });

      if (isActiveNode || isSelected) {
        group.add(
          new Konva.Circle({
            radius: 19,
            stroke: isSelected ? '#0f6cbd' : '#f59e0b',
            strokeWidth: 2,
            dash: isSelected ? undefined : [4, 3],
            listening: false,
          }),
        );
      }

      group.add(
        new Konva.Circle({
          radius: 14,
          fill: pin.pinMode === 'cause' ? '#b45309' : '#881337',
          stroke: isSelected ? '#0f6cbd' : '#ffffff',
          strokeWidth: isSelected ? 3 : 2,
          shadowColor: 'rgba(15, 23, 42, 0.28)',
          shadowBlur: 6,
          shadowOffsetY: 2,
        }),
      );

      const text = new Konva.Text({
        text: pin.label,
        fontFamily: 'IBM Plex Sans, Segoe UI, sans-serif',
        fontSize: 10,
        fontStyle: 'bold',
        fill: '#ffffff',
        align: 'center',
        verticalAlign: 'middle',
        width: 28,
        height: 28,
        offsetX: 14,
        offsetY: 14,
        listening: false,
      });
      group.add(text);

      group.on('mousedown tap', (ev) => {
        if (ev.evt instanceof MouseEvent && ev.evt.button !== 0) return;
        ev.cancelBubble = true;
        onClickPin(pin);
      });
      group.on('mouseenter', () => setHoverInteractive(true));
      group.on('mouseleave', () => setHoverInteractive(false));
      committedGroup.add(group);
    }

    markupLayer.batchDraw();
  }, [
    markups,
    quickLinks,
    pins,
    stageWidth,
    stageHeight,
    zoom,
    selection,
    activeNodeId,
    dimOtherNodes,
    tool,
    onSelectItem,
    onSelectNode,
    onClickQuickLink,
    onClickPin,
  ]);

  const cursorClass = isPanning
    ? 'is-panning'
    : tool === 'pan'
      ? 'tool-pan'
      : tool !== 'select'
        ? 'tool-draw'
        : hoverInteractive
          ? 'is-pointer'
          : '';

  return (
    <div
      ref={hostRef}
      className={`pid-konva-host${cursorClass ? ` ${cursorClass}` : ''}`}
      data-testid="pid-tiled-canvas"
    />
  );
}
