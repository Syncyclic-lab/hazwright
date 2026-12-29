// Interactive P&ID PDF Studio + PHA Prep markups + Bookmarks/Quick Links +
// Single-Screen / Split-Screen P&ID-based PHA workflow powered by tiled pdf.js + Konva.js.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { api } from './api';
import { newId } from './columns';
import { DEFAULT_DEVIATIONS, type Entries, type Entry, type Index } from './model';
import {
  base64ToBytes,
  bookmarkToViewport,
  bytesToBase64,
  canGoBack,
  canGoForward,
  DEFAULT_FLOW_COLOR,
  DEFAULT_NOTE_COLOR,
  DEFAULT_TAG_COLOR,
  defaultLayerForKind,
  denormalizePoint,
  emptyNavHistory,
  findBookmark,
  goBack,
  goForward,
  LAYER_LABELS,
  MARKUP_LAYERS,
  markupsOnPage,
  newPidDocument,
  nextPinLabel,
  NODE_COLORS,
  nodeStyle,
  normalizePoint,
  pinsForNode,
  pinsOnPage,
  pinToViewport,
  pushJump,
  quickLinksOnPage,
  REDLINE_COLOR,
  resolveQuickLink,
  shouldInlinePdf,
  type MarkupKind,
  type MarkupTool,
  type NodeLinetype,
  type NormalizedPoint,
  type PidBookmark,
  type PidEdit,
  type PidLayoutMode,
  type PidMarkup,
  type PidNavHistory,
  type PidPhaPin,
  type PidQuickLink,
  type PidStudioData,
  type PidViewport,
  type PinMode,
} from './pid-studio';
import { boundsOfNodeMarkups, markupsForNode, pagesWithNode, type PageSize } from './pid-tiled';
import {
  PidTiledCanvas,
  type PidCanvasSelection,
  type PidDraftStroke,
} from './pid-tiled-canvas';
import { Button } from './ui';
import './pid-studio.scss';

GlobalWorkerOptions.workerSrc = workerUrl;

export type CreatePhaFromPinRequest = {
  pinMode: PinMode;
  text: string;
  nodeId?: string;
  newNodeName?: string;
  deviationId?: string;
  newDeviationName?: string;
  docId: string;
  page: number;
  x: number;
  y: number;
};

export type CreatePhaFromPinResult = {
  nodeId: string;
  deviationId: string;
  scenarioId: string;
  label: string;
};

export type PidStudioScreenProps = {
  data: PidStudioData;
  onEdit: (edit: PidEdit) => void;
  entries: Entries;
  index: Index;
  /** Optional active HAZOP node ID from App/HAZOP for live highlight & markup linkage. */
  activeNodeId?: string;
  /** Called when the user selects a HAZOP node on the P&ID (via markup click, pin click, or toolbar). */
  onSelectNode?: (nodeId: string) => void;
  /** Optional external in-memory PDF byte store keyed by PidDocument.id. */
  pdfBytes?: ReadonlyMap<string, Uint8Array>;
  /** Called when the user uploads a PDF so App/Tauri can retain bytes or file paths. */
  onPdfLoaded?: (docId: string, bytes: Uint8Array, file: File) => void;
  /** Exact viewport to restore when returning from the Full Worksheet tab. */
  initialViewport?: PidViewport | null;
  /** Notifies App whenever the active P&ID viewport changes. */
  onViewportChange?: (viewport: PidViewport) => void;
  /** Renders the live HAZOP worksheet inside the right pane in Split Screen mode. */
  renderWorksheetSlot?: (ctx: { selectedPin: PidPhaPin | null; activeNodeId: string | null }) => ReactNode;
  /** Opens the full HAZOP worksheet tab focused on a pin, with returnViewport for one-click return. */
  onOpenFullWorksheet?: (pin: PidPhaPin | null, returnViewport: PidViewport) => void;
  /** Creates a Cause or Consequence in the HAZOP study from a P&ID pin popover. */
  onCreatePhaFromPin?: (
    req: CreatePhaFromPinRequest,
  ) => Promise<CreatePhaFromPinResult | null> | CreatePhaFromPinResult | null;
  /** Called when a PHA pin is selected on the P&ID canvas or in the drawer. */
  onSelectPin?: (pin: PidPhaPin) => void;
};

type DrawerTab = 'drawings' | 'bookmarks' | 'pins';

type PendingPopover =
  | { kind: 'pin'; point: NormalizedPoint }
  | { kind: 'quick-link'; point: NormalizedPoint }
  | { kind: 'tag'; point: NormalizedPoint }
  | { kind: 'callout'; points: NormalizedPoint[] }
  | null;

const TOOLS: { id: MarkupTool; label: string; title: string }[] = [
  { id: 'select', label: 'Select', title: 'Select markups, quick links, or PHA pins' },
  { id: 'pan', label: 'Pan', title: 'Drag to pan around the P&ID (or hold Space / middle-click)' },
  { id: 'node-highlight', label: 'Node Highlight', title: 'Highlight piping or equipment for the active node' },
  { id: 'flow-arrow', label: 'Flow Arrow', title: 'Draw process flow direction arrow' },
  { id: 'cloud', label: 'Cloud', title: 'Draw redline revision cloud' },
  { id: 'callout', label: 'Callout', title: 'Add leader line + callout note' },
  { id: 'tag', label: 'Tag', title: 'Place equipment or instrument tag badge' },
  { id: 'quick-link', label: 'Quick Link', title: 'Place off-page connector jump badge' },
  { id: 'pin-pha', label: 'Pin PHA', title: 'Click to drop a PHA Cause or Consequence pin' },
];

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];

/** Drop-in banner for App.tsx when viewing the Full Worksheet tab from a P&ID pin. */
export function ReturnToPidBanner({
  viewport,
  docName,
  onReturn,
  onDismiss,
}: {
  viewport: PidViewport;
  docName?: string;
  onReturn: (viewport: PidViewport) => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="pid-return-banner" role="region" aria-label="Return to P&ID">
      <Button kind="primary" onClick={() => onReturn(viewport)}>
        ← Close Worksheet &amp; Return to P&amp;ID
      </Button>
      <span className="pid-return-meta">
        {docName ? `${docName} · ` : ''}Page {viewport.page} · {Math.round(viewport.zoom * 100)}%
      </span>
      {onDismiss && (
        <Button kind="subtle" aria-label="Dismiss P&ID return banner" onClick={onDismiss}>
          ✕
        </Button>
      )}
    </div>
  );
}

export function PidStudioScreen({
  data,
  onEdit,
  entries,
  index,
  activeNodeId: activeNodeIdProp,
  onSelectNode,
  pdfBytes,
  onPdfLoaded,
  initialViewport,
  onViewportChange,
  renderWorksheetSlot,
  onOpenFullWorksheet,
  onCreatePhaFromPin,
  onSelectPin,
}: PidStudioScreenProps) {
  // Local fallback byte cache so uploaded PDFs render immediately even without external pdfBytes prop.
  const [localBytes, setLocalBytes] = useState<Map<string, Uint8Array>>(() => new Map());

  const firstDocId = data.documents[0]?.id ?? '';
  const [docId, setDocId] = useState<string>(initialViewport?.docId || firstDocId);
  const [page, setPage] = useState<number>(initialViewport?.page ?? 1);
  const [zoom, setZoom] = useState<number>(initialViewport?.zoom ?? 1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 24, y: 24 });
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({ width: 900, height: 640 });
  const [pendingFocus, setPendingFocus] = useState<{ x: number; y: number; zoom: number } | null>(
    initialViewport
      ? { x: initialViewport.x, y: initialViewport.y, zoom: initialViewport.zoom }
      : { x: 0.5, y: 0.5, zoom: 1 },
  );

  const [history, setHistory] = useState<PidNavHistory>(() =>
    initialViewport
      ? emptyNavHistory(initialViewport)
      : firstDocId
        ? emptyNavHistory({ docId: firstDocId, page: 1, x: 0.5, y: 0.5, zoom: 1 })
        : emptyNavHistory(),
  );

  const [tool, setTool] = useState<MarkupTool>('select');
  const [layoutMode, setLayoutMode] = useState<PidLayoutMode>('full-pid');
  const [splitRatio, setSplitRatio] = useState<number>(0.56);
  const [draggingSplit, setDraggingSplit] = useState<boolean>(false);

  const [drawerOpen, setDrawerOpen] = useState<boolean>(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('drawings');

  const [activeNodeId, setActiveNodeId] = useState<string>(activeNodeIdProp || index.nodes[0]?.id || '');
  const [dimOtherNodes, setDimOtherNodes] = useState<boolean>(false);
  const [activeColor, setActiveColor] = useState<string>(NODE_COLORS[0]);
  const [activeLinetype, setActiveLinetype] = useState<NodeLinetype>('CONTINUOUS');

  const [selection, setSelection] = useState<PidCanvasSelection>(null);
  const [popover, setPopover] = useState<PendingPopover>(null);
  const [statusError, setStatusError] = useState<string>('');
  const [missingFileDocs, setMissingFileDocs] = useState<Record<string, string>>({});
  const [loadingFileDocId, setLoadingFileDocId] = useState<string | null>(null);

  // PDF document proxy & natural page dimensions at scale=1
  const [pdfProxy, setPdfProxy] = useState<PDFDocumentProxy | null>(null);
  const [pageSize, setPageSize] = useState<PageSize>({ width: 1100, height: 850 });

  // Bookmark inline form state
  const [bookmarkFormOpen, setBookmarkFormOpen] = useState<boolean>(false);
  const [bookmarkLabel, setBookmarkLabel] = useState<string>('');
  const [bookmarkNotes, setBookmarkNotes] = useState<string>('');

  // Popover form states
  const [popText, setPopText] = useState<string>('');
  const [popPinMode, setPopPinMode] = useState<PinMode>(data.defaultPinMode);
  const [popNodeId, setPopNodeId] = useState<string>('');
  const [popNewNode, setPopNewNode] = useState<string>('');
  const [popDeviationId, setPopDeviationId] = useState<string>('');
  const [popNewDeviation, setPopNewDeviation] = useState<string>('');
  const [popTargetBookmarkId, setPopTargetBookmarkId] = useState<string>('');
  const [popSubmitting, setPopSubmitting] = useState<boolean>(false);

  // Refs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const decodedBase64Ref = useRef<Map<string, { b64: string; bytes: Uint8Array }>>(new Map());

  const isTauriEnv = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

  // Sync external activeNodeId prop when provided by App/HAZOP
  useEffect(() => {
    if (activeNodeIdProp !== undefined && activeNodeIdProp !== activeNodeId) {
      setActiveNodeId(activeNodeIdProp);
    }
  }, [activeNodeIdProp]);

  const selectNode = useCallback(
    (nodeId: string) => {
      setActiveNodeId(nodeId);
      if (nodeId) onSelectNode?.(nodeId);
    },
    [onSelectNode],
  );

  // Keep active doc valid when documents change
  useEffect(() => {
    if (!docId && data.documents[0]) {
      setDocId(data.documents[0].id);
      setPage(1);
    } else if (docId && !data.documents.some((d) => d.id === docId)) {
      const fallback = data.documents[0]?.id ?? '';
      setDocId(fallback);
      setPage(1);
    }
  }, [data.documents, docId]);

  // Restore viewport when initialViewport prop changes
  useEffect(() => {
    if (!initialViewport) return;
    setDocId(initialViewport.docId);
    setPage(initialViewport.page);
    setZoom(initialViewport.zoom);
    setPendingFocus({ x: initialViewport.x, y: initialViewport.y, zoom: initialViewport.zoom });
    setHistory((h) => pushJump(h, initialViewport));
  }, [initialViewport]);

  // Sync active node style with pid-editor's 60-style palette when switching activeNodeId
  useEffect(() => {
    if (!activeNodeId && activeNodeIdProp === undefined && index.nodes[0]) {
      setActiveNodeId(index.nodes[0].id);
      return;
    }
    const idx = index.nodes.findIndex((n) => n.id === activeNodeId);
    if (idx >= 0) {
      const st = nodeStyle(idx + 1);
      setActiveColor(st.color);
      setActiveLinetype(st.linetype);
    }
  }, [activeNodeId, activeNodeIdProp, index.nodes]);

  const activeDoc = useMemo(() => data.documents.find((d) => d.id === docId) ?? null, [data.documents, docId]);

  // Resolve bytes for activeDoc from external map, local cache, or cached inline base64 decode
  const activeBytes = useMemo(() => {
    if (!activeDoc) return undefined;
    const fromProp = pdfBytes?.get(activeDoc.id);
    if (fromProp) return fromProp;
    const fromLocal = localBytes.get(activeDoc.id);
    if (fromLocal) return fromLocal;
    if (activeDoc.dataBase64) {
      const cached = decodedBase64Ref.current.get(activeDoc.id);
      if (cached && cached.b64 === activeDoc.dataBase64) return cached.bytes;
      try {
        const bytes = base64ToBytes(activeDoc.dataBase64);
        decodedBase64Ref.current.set(activeDoc.id, { b64: activeDoc.dataBase64, bytes });
        return bytes;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }, [activeDoc, pdfBytes, localBytes]);

  // Reload linked PDFs (> 4 MB or external filePath) from disk via Tauri on study reopen
  useEffect(() => {
    if (!activeDoc) return;
    if (activeBytes) {
      setMissingFileDocs((prev) => {
        if (!(activeDoc.id in prev)) return prev;
        const next = { ...prev };
        delete next[activeDoc.id];
        return next;
      });
      return;
    }
    const filePath = activeDoc.filePath;
    if (!filePath || !isTauriEnv) return;

    let cancelled = false;
    setLoadingFileDocId(activeDoc.id);
    void api
      .readBinaryFile(filePath)
      .then((bytes) => {
        if (cancelled) return;
        setLocalBytes((prev) => {
          const next = new Map(prev);
          next.set(activeDoc.id, bytes);
          return next;
        });
        setMissingFileDocs((prev) => {
          if (!(activeDoc.id in prev)) return prev;
          const next = { ...prev };
          delete next[activeDoc.id];
          return next;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setMissingFileDocs((prev) => ({
          ...prev,
          [activeDoc.id]: err instanceof Error ? err.message : String(err),
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingFileDocId((cur) => (cur === activeDoc.id ? null : cur));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeDoc?.id, activeDoc?.filePath, activeBytes, isTauriEnv]);

  // Load pdfjs-dist document whenever activeBytes changes
  useEffect(() => {
    if (!activeBytes) {
      setPdfProxy(null);
      return;
    }
    let cancelled = false;
    const task = getDocument({ data: activeBytes.slice() });
    task.promise.then(
      (opened) => {
        if (cancelled) {
          void task.destroy();
          return;
        }
        setStatusError('');
        setPdfProxy(opened);
      },
      (err) => {
        if (!cancelled) setStatusError(`Could not open PDF: ${String(err)}`);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeBytes]);

  useEffect(() => () => void pdfProxy?.loadingTask.destroy(), [pdfProxy]);

  const stageWidth = Math.max(1, Math.round(pageSize.width * zoom));
  const stageHeight = Math.max(1, Math.round(pageSize.height * zoom));

  // Center pendingFocus (x, y normalized) inside the Konva viewport
  useEffect(() => {
    if (!pendingFocus || viewportSize.width <= 0 || viewportSize.height <= 0) return;
    const sw = Math.max(1, Math.round(pageSize.width * pendingFocus.zoom));
    const sh = Math.max(1, Math.round(pageSize.height * pendingFocus.zoom));
    setPan({
      x: Math.round(viewportSize.width / 2 - pendingFocus.x * sw),
      y: Math.round(viewportSize.height / 2 - pendingFocus.y * sh),
    });
    setPendingFocus(null);
  }, [pendingFocus, pageSize, viewportSize]);

  // Compute current center viewport for bookmarks, jumps, and Full Worksheet return
  const captureCurrentViewport = useCallback((): PidViewport => {
    if (stageWidth <= 0 || stageHeight <= 0) {
      return { docId, page, x: 0.5, y: 0.5, zoom };
    }
    const centerX = -pan.x + viewportSize.width / 2;
    const centerY = -pan.y + viewportSize.height / 2;
    const norm = normalizePoint(centerX, centerY, stageWidth, stageHeight);
    return { docId, page, x: norm.x, y: norm.y, zoom };
  }, [docId, page, zoom, pan, viewportSize, stageWidth, stageHeight]);

  useEffect(() => {
    if (!docId || !onViewportChange) return;
    onViewportChange(captureCurrentViewport());
  }, [docId, page, zoom, captureCurrentViewport, onViewportChange]);

  const jumpToViewport = useCallback(
    (target: PidViewport, recordHistory = true) => {
      if (recordHistory && docId) {
        const current = captureCurrentViewport();
        setHistory((h) => pushJump(pushJump(h, current), target));
      }
      setDocId(target.docId);
      setPage(target.page);
      setZoom(target.zoom);
      setPendingFocus({ x: target.x, y: target.y, zoom: target.zoom });
    },
    [captureCurrentViewport, docId],
  );

  const handleBack = () => {
    const res = goBack(history);
    if (!res.target) return;
    setHistory(res.history);
    jumpToViewport(res.target, false);
  };

  const handleForward = () => {
    const res = goForward(history);
    if (!res.target) return;
    setHistory(res.history);
    jumpToViewport(res.target, false);
  };

  const applyZoomAnchoredCenter = useCallback(
    (nextZoom: number) => {
      const clamped = Math.max(0.25, Math.min(6, Math.round(nextZoom * 100) / 100));
      const cx = viewportSize.width / 2;
      const cy = viewportSize.height / 2;
      const pageX = (cx - pan.x) / zoom;
      const pageY = (cy - pan.y) / zoom;
      setZoom(clamped);
      setPan({
        x: Math.round(cx - pageX * clamped),
        y: Math.round(cy - pageY * clamped),
      });
    },
    [pan, zoom, viewportSize],
  );

  const handleFitWidth = () => {
    if (pageSize.width <= 0) return;
    const available = Math.max(200, viewportSize.width - 48);
    const nextZoom = Math.max(0.25, Math.min(6, Math.round((available / pageSize.width) * 100) / 100));
    setZoom(nextZoom);
    setPan({
      x: Math.round((viewportSize.width - pageSize.width * nextZoom) / 2),
      y: 24,
    });
  };

  const stepZoom = (dir: -1 | 1) => {
    if (dir > 0) {
      const next = ZOOM_STEPS.find((z) => z > zoom + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      applyZoomAnchoredCenter(next);
    } else {
      const prev = [...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.01) ?? ZOOM_STEPS[0];
      applyZoomAnchoredCenter(prev);
    }
  };

  // Pan & zoom straight to the active HAZOP node's markups (jumping docs/pages if needed)
  const activeNodeMarkupCount = useMemo(
    () => (activeNodeId ? markupsForNode(data.markups, activeNodeId).length : 0),
    [data.markups, activeNodeId],
  );
  const activeNodePinCount = useMemo(
    () => (activeNodeId ? pinsForNode(data, activeNodeId).length : 0),
    [data, activeNodeId],
  );

  const handleZoomToNode = useCallback(() => {
    if (!activeNodeId) return;
    // Prefer markups on the current doc/page first
    if (docId) {
      const onCurrent = boundsOfNodeMarkups(data.markups, docId, page, activeNodeId);
      if (onCurrent) {
        jumpToViewport(onCurrent.viewport, true);
        return;
      }
    }
    // Otherwise jump to the first page/doc that has markups for this HAZOP node
    const refs = pagesWithNode(data.markups, activeNodeId);
    if (refs.length > 0) {
      const targetBounds = boundsOfNodeMarkups(data.markups, refs[0].docId, refs[0].page, activeNodeId);
      if (targetBounds) {
        jumpToViewport(targetBounds.viewport, true);
        return;
      }
    }
    // Fall back to the first PHA pin for this node
    const nodePins = pinsForNode(data, activeNodeId);
    if (nodePins.length > 0) {
      jumpToViewport(pinToViewport(nodePins[0], Math.max(zoom, 1.5)), true);
    }
  }, [activeNodeId, docId, page, data, zoom, jumpToViewport]);

  const addLoadedPdf = async (name: string, bytes: Uint8Array, filePath?: string, file?: File) => {
    const task = getDocument({ data: bytes.slice() });
    const opened = await task.promise;
    const pageCount = opened.numPages;
    await task.destroy();

    const inline = shouldInlinePdf(bytes.byteLength, filePath);
    const doc = newPidDocument(name, pageCount, {
      filePath,
      sizeBytes: bytes.byteLength,
      dataBase64: inline ? bytesToBase64(bytes) : undefined,
    });

    setLocalBytes((prev) => {
      const next = new Map(prev);
      next.set(doc.id, bytes);
      return next;
    });
    if (onPdfLoaded) {
      const fileObj = file ?? new File([bytes.slice()], name, { type: 'application/pdf' });
      onPdfLoaded(doc.id, bytes, fileObj);
    }
    onEdit({ change: 'addDocument', document: doc });

    const target: PidViewport = { docId: doc.id, page: 1, x: 0.5, y: 0.5, zoom: 1 };
    setDocId(doc.id);
    setPage(1);
    setZoom(1);
    setPendingFocus({ x: 0.5, y: 0.5, zoom: 1 });
    setHistory((h) => pushJump(h, target));
  };

  const relinkActiveDocWithBytes = async (name: string, bytes: Uint8Array, filePath?: string, file?: File) => {
    if (!activeDoc) return;
    const task = getDocument({ data: bytes.slice() });
    const opened = await task.promise;
    const pageCount = opened.numPages;
    await task.destroy();

    const inline = shouldInlinePdf(bytes.byteLength, filePath);
    setLocalBytes((prev) => {
      const next = new Map(prev);
      next.set(activeDoc.id, bytes);
      return next;
    });
    setMissingFileDocs((prev) => {
      if (!(activeDoc.id in prev)) return prev;
      const next = { ...prev };
      delete next[activeDoc.id];
      return next;
    });
    if (onPdfLoaded) {
      const fileObj = file ?? new File([bytes.slice()], name, { type: 'application/pdf' });
      onPdfLoaded(activeDoc.id, bytes, fileObj);
    }
    onEdit({
      change: 'updateDocument',
      id: activeDoc.id,
      patch: {
        filePath,
        pageCount,
        sizeBytes: bytes.byteLength,
        dataBase64: inline ? bytesToBase64(bytes) : undefined,
      },
    });
  };

  // Pick PDF(s) via native Tauri dialog (preserves real filePath for >4 MB reload) or browser file input
  const handlePickPdfs = async () => {
    if (!isTauriEnv) {
      fileInputRef.current?.click();
      return;
    }
    setStatusError('');
    try {
      const paths = await api.pickPdfFiles();
      if (!paths || paths.length === 0) return;
      for (const filePath of paths) {
        const name = filePath.split(/[\\/]/).pop() || 'drawing.pdf';
        try {
          const bytes = await api.readBinaryFile(filePath);
          await addLoadedPdf(name, bytes, filePath);
        } catch (err) {
          setStatusError(`Failed to load ${name}: ${String(err)}`);
        }
      }
    } catch (err) {
      setStatusError(`Could not open PDF picker: ${String(err)}`);
    }
  };

  const handleRelinkActiveDoc = async () => {
    if (!activeDoc) return;
    if (!isTauriEnv) {
      relinkInputRef.current?.click();
      return;
    }
    setStatusError('');
    try {
      const paths = await api.pickPdfFiles();
      const filePath = paths?.[0];
      if (!filePath) return;
      const name = filePath.split(/[\\/]/).pop() || activeDoc.name;
      const bytes = await api.readBinaryFile(filePath);
      await relinkActiveDocWithBytes(name, bytes, filePath);
    } catch (err) {
      setStatusError(`Failed to relink PDF: ${String(err)}`);
    }
  };

  // Handle PDF file upload(s) from browser <input type="file">
  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    setStatusError('');

    for (const file of Array.from(files)) {
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const filePath = (file as File & { path?: string }).path;
        await addLoadedPdf(file.name, bytes, filePath, file);
      } catch (err) {
        setStatusError(`Failed to load ${file.name}: ${String(err)}`);
      }
    }
    event.target.value = '';
  };

  const handleRelinkFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !activeDoc) return;
    setStatusError('');
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const filePath = (file as File & { path?: string }).path;
      await relinkActiveDocWithBytes(file.name, bytes, filePath, file);
    } catch (err) {
      setStatusError(`Failed to relink ${file.name}: ${String(err)}`);
    }
  };

  // Callbacks from PidTiledCanvas
  const handleZoomAndPanChange = useCallback((nextZoom: number, nextPan: { x: number; y: number }) => {
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  const handlePointToolClick = useCallback(
    (clickedTool: 'tag' | 'quick-link' | 'pin-pha', pt: NormalizedPoint) => {
      if (!docId) return;
      if (clickedTool === 'pin-pha') {
        const targetNodeId = activeNodeId || index.nodes[0]?.id || '';
        setPopPinMode(data.defaultPinMode);
        setPopText('');
        setPopNodeId(targetNodeId);
        setPopNewNode('');
        const firstDev = targetNodeId
          ? index.childrenOf(targetNodeId).find((c) => c.kind === 'deviation')?.id ?? ''
          : '';
        setPopDeviationId(firstDev);
        setPopNewDeviation('');
        setPopover({ kind: 'pin', point: pt });
        return;
      }
      if (clickedTool === 'quick-link') {
        setPopText('');
        setPopTargetBookmarkId(data.bookmarks[0]?.id ?? '');
        setPopover({ kind: 'quick-link', point: pt });
        return;
      }
      if (clickedTool === 'tag') {
        setPopText('');
        setPopover({ kind: 'tag', point: pt });
      }
    },
    [docId, data.defaultPinMode, data.bookmarks, activeNodeId, index],
  );

  const handleCompleteDraft = useCallback(
    (finished: PidDraftStroke) => {
      if (!docId) return;
      const pts = finished.points;
      const dist = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);

      if (finished.kind === 'callout') {
        setPopText('');
        setPopover({
          kind: 'callout',
          points:
            dist < 0.01
              ? [pts[0], { x: Math.min(0.95, pts[0].x + 0.08), y: Math.max(0.05, pts[0].y - 0.06) }]
              : [pts[0], pts[pts.length - 1]],
        });
        return;
      }

      if (dist < 0.006) return;

      const kind: MarkupKind = finished.kind;
      const color =
        kind === 'node-highlight'
          ? activeColor
          : kind === 'cloud'
            ? REDLINE_COLOR
            : kind === 'flow-arrow'
              ? DEFAULT_FLOW_COLOR
              : DEFAULT_NOTE_COLOR;

      const markup: PidMarkup = {
        id: newId(),
        docId,
        page,
        kind,
        nodeId: activeNodeId || undefined,
        color,
        linetype: kind === 'node-highlight' ? activeLinetype : undefined,
        points: finished.points,
        strokeWidth: kind === 'node-highlight' ? 14 : kind === 'flow-arrow' ? 3 : 2.5,
        layer: defaultLayerForKind(kind),
        visible: true,
      };
      onEdit({ change: 'addMarkup', markup });
      setSelection({ kind: 'markup', id: markup.id });
    },
    [docId, page, activeNodeId, activeColor, activeLinetype, onEdit],
  );

  const handleClickQuickLink = useCallback(
    (ql: PidQuickLink) => {
      setSelection({ kind: 'quicklink', id: ql.id });
      const target = resolveQuickLink(data, ql.id);
      if (target) jumpToViewport(target, true);
    },
    [data, jumpToViewport],
  );

  const handleClickPin = useCallback(
    (pin: PidPhaPin) => {
      setSelection({ kind: 'pin', id: pin.id });
      if (pin.nodeId) selectNode(pin.nodeId);
      onSelectPin?.(pin);
    },
    [selectNode, onSelectPin],
  );

  // Draggable vertical splitter in Split Screen mode
  const handleSplitterPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDraggingSplit(true);
    const onMove = (moveEv: PointerEvent) => {
      const box = workspaceRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0) return;
      const ratio = (moveEv.clientX - box.left) / box.width;
      setSplitRatio(Math.max(0.25, Math.min(0.75, ratio)));
    };
    const onUp = () => {
      setDraggingSplit(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Submit popovers
  const handleSubmitPopover = async () => {
    if (!popover || !docId) return;

    if (popover.kind === 'tag') {
      const text = popText.trim();
      if (!text) return;
      const markup: PidMarkup = {
        id: newId(),
        docId,
        page,
        kind: 'tag',
        nodeId: activeNodeId || undefined,
        color: DEFAULT_TAG_COLOR,
        points: [popover.point],
        text,
        layer: 'tags',
        visible: true,
      };
      onEdit({ change: 'addMarkup', markup });
      setSelection({ kind: 'markup', id: markup.id });
      setPopover(null);
      return;
    }

    if (popover.kind === 'callout') {
      const text = popText.trim();
      if (!text) return;
      const markup: PidMarkup = {
        id: newId(),
        docId,
        page,
        kind: 'callout',
        nodeId: activeNodeId || undefined,
        color: DEFAULT_NOTE_COLOR,
        points: popover.points,
        text,
        layer: 'notes',
        visible: true,
      };
      onEdit({ change: 'addMarkup', markup });
      setSelection({ kind: 'markup', id: markup.id });
      setPopover(null);
      return;
    }

    if (popover.kind === 'quick-link') {
      const label = popText.trim();
      if (!label || !popTargetBookmarkId) return;
      const quickLink: PidQuickLink = {
        id: newId(),
        docId,
        page,
        x: popover.point.x,
        y: popover.point.y,
        label,
        targetBookmarkId: popTargetBookmarkId,
      };
      onEdit({ change: 'addQuickLink', quickLink });
      setSelection({ kind: 'quicklink', id: quickLink.id });
      setPopover(null);
      return;
    }

    if (popover.kind === 'pin') {
      const text = popText.trim();
      if (!text) return;
      setPopSubmitting(true);
      try {
        const req: CreatePhaFromPinRequest = {
          pinMode: popPinMode,
          text,
          nodeId: popNodeId && popNodeId !== '__new__' ? popNodeId : undefined,
          newNodeName: popNodeId === '__new__' ? popNewNode.trim() || 'New Node' : undefined,
          deviationId: popDeviationId && popDeviationId !== '__new__' ? popDeviationId : undefined,
          newDeviationName: popDeviationId === '__new__' ? popNewDeviation.trim() || 'More flow' : undefined,
          docId,
          page,
          x: popover.point.x,
          y: popover.point.y,
        };
        const created = onCreatePhaFromPin ? await onCreatePhaFromPin(req) : null;
        const pin: PidPhaPin = {
          id: newId(),
          docId,
          page,
          x: popover.point.x,
          y: popover.point.y,
          pinMode: popPinMode,
          nodeId: created?.nodeId ?? req.nodeId ?? 'node-local',
          deviationId: created?.deviationId ?? req.deviationId ?? 'dev-local',
          scenarioId: created?.scenarioId ?? newId(),
          label: created?.label ?? nextPinLabel(data.pins, popPinMode),
        };
        onEdit({ change: 'addPin', pin });
        setSelection({ kind: 'pin', id: pin.id });
        onSelectPin?.(pin);
        setPopover(null);
      } finally {
        setPopSubmitting(false);
      }
    }
  };

  // Add bookmark for current view
  const handleAddBookmark = () => {
    if (!docId) return;
    const label = bookmarkLabel.trim() || `${activeDoc?.name ?? 'P&ID'} p.${page}`;
    const vp = captureCurrentViewport();
    const bookmark: PidBookmark = {
      id: newId(),
      label,
      docId: vp.docId,
      page: vp.page,
      x: vp.x,
      y: vp.y,
      zoom: vp.zoom,
      nodeId: activeNodeId || undefined,
      notes: bookmarkNotes.trim() || undefined,
    };
    onEdit({ change: 'addBookmark', bookmark });
    setBookmarkLabel('');
    setBookmarkNotes('');
    setBookmarkFormOpen(false);
  };

  // Filtered page items
  const pageMarkups = useMemo(() => markupsOnPage(data, docId, page), [data, docId, page]);
  const pageQuickLinks = useMemo(() => quickLinksOnPage(data, docId, page), [data, docId, page]);
  const pagePins = useMemo(() => pinsOnPage(data, docId, page), [data, docId, page]);

  const selectedPin = useMemo(
    () => (selection?.kind === 'pin' ? data.pins.find((p) => p.id === selection.id) ?? null : null),
    [selection, data.pins],
  );
  const selectedMarkup = useMemo(
    () => (selection?.kind === 'markup' ? data.markups.find((m) => m.id === selection.id) ?? null : null),
    [selection, data.markups],
  );
  const selectedQuickLink = useMemo(
    () => (selection?.kind === 'quicklink' ? data.quickLinks.find((q) => q.id === selection.id) ?? null : null),
    [selection, data.quickLinks],
  );

  const deviationsForPopNode: Entry[] = useMemo(() => {
    if (!popNodeId || popNodeId === '__new__') return [];
    return index.childrenOf(popNodeId).filter((e) => e.kind === 'deviation');
  }, [popNodeId, index]);

  const openFullWorksheet = (pin: PidPhaPin | null) => {
    setLayoutMode('full-worksheet');
    onOpenFullWorksheet?.(pin, captureCurrentViewport());
  };

  // Compute popover pixel position safely inside the Konva canvas pane
  const popoverCoords = useMemo(() => {
    if (!popover) return null;
    const anchor = popover.kind === 'callout' ? popover.points[popover.points.length - 1] : popover.point;
    const px = denormalizePoint(anchor, stageWidth, stageHeight);
    const maxLeft = Math.max(12, viewportSize.width - 316);
    const maxTop = Math.max(12, viewportSize.height - 260);
    return {
      left: Math.max(12, Math.min(maxLeft, pan.x + px.x + 12)),
      top: Math.max(12, Math.min(maxTop, pan.y + px.y + 12)),
    };
  }, [popover, stageWidth, stageHeight, pan, viewportSize]);

  const pageCount = pdfProxy?.numPages ?? activeDoc?.pageCount ?? 1;
  const canZoomToNode = Boolean(activeNodeId && (activeNodeMarkupCount > 0 || activeNodePinCount > 0));

  return (
    <section className="pid-studio" aria-label="P&ID Studio">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf"
        multiple
        hidden
        onChange={handleFileChange}
      />
      <input
        ref={relinkInputRef}
        type="file"
        accept="application/pdf"
        hidden
        onChange={handleRelinkFileChange}
      />

      {/* ---- Top Toolbar ---- */}
      <div className="pid-toolbar" role="toolbar" aria-label="P&ID Studio controls">
        <div className="pid-toolbar-group">
          <Button kind="primary" onClick={() => void handlePickPdfs()}>
            + Upload PDF
          </Button>
          <Button
            aria-label="Back in P&ID navigation history"
            disabled={!canGoBack(history)}
            onClick={handleBack}
            title="Jump Back"
          >
            ←
          </Button>
          <Button
            aria-label="Forward in P&ID navigation history"
            disabled={!canGoForward(history)}
            onClick={handleForward}
            title="Jump Forward"
          >
            →
          </Button>
        </div>

        <div className="pid-toolbar-group">
          <Button disabled={!activeDoc || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            ◀
          </Button>
          <select
            className="pid-page-select"
            aria-label="Page number"
            disabled={!activeDoc}
            value={page}
            onChange={(e) => setPage(Number(e.target.value))}
          >
            {Array.from({ length: pageCount }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                Page {i + 1} / {pageCount}
              </option>
            ))}
          </select>
          <Button disabled={!activeDoc || page >= pageCount} onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>
            ▶
          </Button>
        </div>

        <div className="pid-toolbar-group">
          <Button disabled={!activeDoc} onClick={() => stepZoom(-1)} aria-label="Zoom out">
            −
          </Button>
          <Button
            disabled={!activeDoc}
            className="pid-zoom-readout"
            onClick={() => applyZoomAnchoredCenter(1)}
            title="Reset zoom to 100%"
          >
            {Math.round(zoom * 100)}%
          </Button>
          <Button disabled={!activeDoc} onClick={() => stepZoom(1)} aria-label="Zoom in">
            +
          </Button>
          <Button disabled={!activeDoc} onClick={handleFitWidth}>
            Fit
          </Button>
        </div>

        <div className="pid-toolbar-group">
          <div className="pid-segmented" role="group" aria-label="Markup tools">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={tool === t.id ? 'is-active' : ''}
                title={t.title}
                onClick={() => {
                  setTool(t.id);
                  setPopover(null);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Direct HAZOP Node markup linkage selector + Zoom to node + Focus filter */}
        {index.nodes.length > 0 && (
          <div className="pid-toolbar-group pid-node-linkage">
            <label className="pid-toolbar-label">
              <span>Node markup:</span>
              <span className="pid-node-dot" style={{ background: activeColor }} aria-hidden="true" />
              <select
                className="pid-node-select"
                aria-label="Node markup"
                value={activeNodeId}
                onChange={(e) => selectNode(e.target.value)}
              >
                {index.nodes.map((n, i) => (
                  <option key={n.id} value={n.id}>
                    N-{i + 1}: {n.text || 'Untitled node'}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={!canZoomToNode}
              onClick={handleZoomToNode}
              title={
                canZoomToNode
                  ? `Pan & zoom to this HAZOP node (${activeNodeMarkupCount} markups, ${activeNodePinCount} pins)`
                  : 'Draw a markup or drop a pin for this HAZOP node first'
              }
            >
              Zoom to node
            </Button>
            <button
              type="button"
              className={`pid-layer-chip${dimOtherNodes ? ' is-focused' : ''}`}
              aria-pressed={dimOtherNodes}
              title="Dim markups from other HAZOP nodes"
              onClick={() => setDimOtherNodes((v) => !v)}
            >
              Focus node
            </button>
            {tool === 'node-highlight' && (
              <div className="pid-palette" role="group" aria-label="Node highlight colors">
                {NODE_COLORS.slice(0, 8).map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`pid-color-swatch${activeColor === c ? ' is-active' : ''}`}
                    style={{ background: c }}
                    aria-label={`Color ${c}`}
                    onClick={() => setActiveColor(c)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Pin Mode Preference: Add Cause vs Add Consequence */}
        <div className="pid-toolbar-group">
          <div className="pid-segmented" role="group" aria-label="Default PHA pin mode">
            <button
              type="button"
              className={data.defaultPinMode === 'cause' ? 'is-active' : ''}
              onClick={() => onEdit({ change: 'setDefaultPinMode', mode: 'cause' })}
              title="Clicking in Pin PHA mode adds a Cause by default"
            >
              Add Cause
            </button>
            <button
              type="button"
              className={data.defaultPinMode === 'consequence' ? 'is-active' : ''}
              onClick={() => onEdit({ change: 'setDefaultPinMode', mode: 'consequence' })}
              title="Clicking in Pin PHA mode adds a Consequence by default"
            >
              Add Consequence
            </button>
          </div>
        </div>

        {/* Layer visibility toggles */}
        <div className="pid-toolbar-group" role="group" aria-label="Markup layers">
          {MARKUP_LAYERS.map((layer) => {
            const on = data.layers[layer] !== false;
            return (
              <button
                key={layer}
                type="button"
                className={`pid-layer-chip${on ? '' : ' is-off'}`}
                aria-pressed={on}
                onClick={() => onEdit({ change: 'toggleLayer', layer })}
              >
                {LAYER_LABELS[layer]}
              </button>
            );
          })}
        </div>

        <span className="pid-toolbar-spacer" />

        {/* Single-screen / Split-screen / Full Worksheet workflow */}
        <div className="pid-toolbar-group">
          <div className="pid-segmented" role="group" aria-label="Layout mode">
            <button
              type="button"
              className={layoutMode === 'full-pid' ? 'is-active' : ''}
              onClick={() => setLayoutMode('full-pid')}
            >
              Full P&amp;ID
            </button>
            <button
              type="button"
              className={layoutMode === 'split' ? 'is-active' : ''}
              onClick={() => setLayoutMode('split')}
            >
              Split Screen
            </button>
            <button
              type="button"
              className={layoutMode === 'full-worksheet' ? 'is-active' : ''}
              onClick={() => openFullWorksheet(selectedPin)}
            >
              Full Worksheet
            </button>
          </div>
        </div>
      </div>

      {statusError && (
        <div className="message error" role="alert">
          <p>{statusError}</p>
          <Button kind="subtle" onClick={() => setStatusError('')}>
            ✕
          </Button>
        </div>
      )}

      {/* ---- Body: Collapsible Drawer + P&ID / Split Workspace ---- */}
      <div className="pid-body">
        <aside className={`pid-drawer${drawerOpen ? '' : ' is-collapsed'}`} aria-label="P&ID navigation">
          {!drawerOpen ? (
            <Button kind="subtle" aria-label="Expand P&ID drawer" onClick={() => setDrawerOpen(true)}>
              »
            </Button>
          ) : (
            <>
              <div className="pid-drawer-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'drawings'}
                  className={drawerTab === 'drawings' ? 'is-active' : ''}
                  onClick={() => setDrawerTab('drawings')}
                >
                  Drawings ({data.documents.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'bookmarks'}
                  className={drawerTab === 'bookmarks' ? 'is-active' : ''}
                  onClick={() => setDrawerTab('bookmarks')}
                >
                  Bookmarks ({data.bookmarks.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'pins'}
                  className={drawerTab === 'pins' ? 'is-active' : ''}
                  onClick={() => setDrawerTab('pins')}
                >
                  Pins ({data.pins.length})
                </button>
                <button
                  type="button"
                  className="pid-drawer-collapse"
                  aria-label="Collapse drawer"
                  onClick={() => setDrawerOpen(false)}
                >
                  «
                </button>
              </div>

              <div className="pid-drawer-content">
                {drawerTab === 'drawings' && (
                  <>
                    <Button onClick={() => void handlePickPdfs()}>+ Upload PDF(s)</Button>
                    {data.documents.length === 0 && (
                      <p className="pid-drawer-meta">No P&amp;ID PDFs loaded yet. Upload one or more PDF drawings.</p>
                    )}
                    {data.documents.map((doc) => {
                      const active = doc.id === docId;
                      return (
                        <div key={doc.id} className={`pid-drawer-item${active ? ' is-active' : ''}`}>
                          <div className="pid-drawer-item-row">
                            <span
                              className="pid-drawer-title"
                              title={doc.name}
                              onClick={() => jumpToViewport({ docId: doc.id, page: 1, x: 0.5, y: 0.5, zoom })}
                            >
                              {doc.name}
                            </span>
                            <Button
                              kind="danger"
                              aria-label={`Remove ${doc.name}`}
                              onClick={() => onEdit({ change: 'removeDocument', id: doc.id })}
                            >
                              ✕
                            </Button>
                          </div>
                          <span className="pid-drawer-meta">
                            {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}
                            {doc.filePath ? ' · Linked file' : ''}
                          </span>
                          {doc.pageCount > 1 && (
                            <div className="pid-page-pills">
                              {Array.from({ length: doc.pageCount }, (_, i) => {
                                const p = i + 1;
                                return (
                                  <button
                                    key={p}
                                    type="button"
                                    className={active && page === p ? 'is-active' : ''}
                                    onClick={() => jumpToViewport({ docId: doc.id, page: p, x: 0.5, y: 0.5, zoom })}
                                  >
                                    p.{p}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}

                {drawerTab === 'bookmarks' && (
                  <>
                    <Button
                      disabled={!activeDoc}
                      onClick={() => {
                        setBookmarkLabel(`${activeDoc?.name ?? 'P&ID'} p.${page}`);
                        setBookmarkNotes('');
                        setBookmarkFormOpen((v) => !v);
                      }}
                    >
                      + Bookmark current view
                    </Button>

                    {bookmarkFormOpen && (
                      <div className="pid-inline-form">
                        <label>
                          Label
                          <input
                            type="text"
                            value={bookmarkLabel}
                            onChange={(e) => setBookmarkLabel(e.target.value)}
                            placeholder="e.g. Feed Pump Suction (P-101)"
                          />
                        </label>
                        <label>
                          Notes (optional)
                          <input
                            type="text"
                            value={bookmarkNotes}
                            onChange={(e) => setBookmarkNotes(e.target.value)}
                            placeholder="Off-page tie-in details"
                          />
                        </label>
                        <div className="pid-form-actions">
                          <Button kind="subtle" onClick={() => setBookmarkFormOpen(false)}>
                            Cancel
                          </Button>
                          <Button kind="primary" onClick={handleAddBookmark}>
                            Save
                          </Button>
                        </div>
                      </div>
                    )}

                    {data.bookmarks.length === 0 && (
                      <p className="pid-drawer-meta">
                        Save bookmarks for key equipment or off-page tie-ins, then link them with Quick Links.
                      </p>
                    )}

                    {data.bookmarks.map((bm) => {
                      const bmDoc = data.documents.find((d) => d.id === bm.docId);
                      return (
                        <div key={bm.id} className="pid-drawer-item">
                          <div className="pid-drawer-item-row">
                            <span
                              className="pid-drawer-title"
                              onClick={() => jumpToViewport(bookmarkToViewport(bm))}
                            >
                              {bm.label}
                            </span>
                            <Button
                              kind="danger"
                              aria-label={`Delete bookmark ${bm.label}`}
                              onClick={() => onEdit({ change: 'removeBookmark', id: bm.id })}
                            >
                              ✕
                            </Button>
                          </div>
                          <span className="pid-drawer-meta">
                            {bmDoc?.name ?? 'Drawing'} · p.{bm.page} · {Math.round(bm.zoom * 100)}%
                          </span>
                          {bm.notes && <span className="pid-drawer-meta">{bm.notes}</span>}
                        </div>
                      );
                    })}
                  </>
                )}

                {drawerTab === 'pins' && (
                  <>
                    {data.pins.length === 0 && (
                      <p className="pid-drawer-meta">
                        Switch to <strong>Pin PHA</strong> tool and click anywhere on a P&amp;ID to drop a Cause or
                        Consequence pin.
                      </p>
                    )}
                    {data.pins.map((pin) => {
                      const nodeEntry = entries.get(pin.nodeId);
                      const scenarioEntry = entries.get(pin.scenarioId);
                      const isSelected = selection?.kind === 'pin' && selection.id === pin.id;
                      return (
                        <div key={pin.id} className={`pid-drawer-item${isSelected ? ' is-active' : ''}`}>
                          <div className="pid-drawer-item-row">
                            <span className={`pid-badge is-${pin.pinMode}`}>
                              {pin.pinMode === 'cause' ? 'Cause' : 'Conseq.'}
                            </span>
                            <span
                              className="pid-drawer-title"
                              onClick={() => {
                                setSelection({ kind: 'pin', id: pin.id });
                                onSelectPin?.(pin);
                                jumpToViewport(pinToViewport(pin, Math.max(zoom, 1.25)));
                              }}
                            >
                              {pin.label}
                            </span>
                            <Button
                              kind="subtle"
                              title="Open in Full Worksheet"
                              onClick={() => openFullWorksheet(pin)}
                            >
                              ↗
                            </Button>
                            <Button
                              kind="danger"
                              aria-label={`Remove pin ${pin.label}`}
                              onClick={() => onEdit({ change: 'removePin', id: pin.id })}
                            >
                              ✕
                            </Button>
                          </div>
                          <span className="pid-drawer-meta">
                            {nodeEntry?.text ? `${nodeEntry.text} · ` : ''}p.{pin.page}
                          </span>
                          {scenarioEntry && (
                            <span className="pid-drawer-meta">
                              {pin.pinMode === 'cause' ? scenarioEntry.text : scenarioEntry.detail}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        {/* ---- Workspace (P&ID Canvas + Optional Split Worksheet) ---- */}
        <div ref={workspaceRef} className="pid-workspace">
          <div
            className="pid-canvas-pane"
            style={{ flex: layoutMode === 'split' ? `0 0 ${(splitRatio * 100).toFixed(2)}%` : '1 1 auto' }}
          >
            {!activeDoc ? (
              <div className="pid-empty-wrap">
                <div className="pid-empty-state">
                  <h3>P&amp;ID PDF Studio</h3>
                  <p>
                    Upload P&amp;ID PDFs to highlight PHA nodes, draw flow arrows and clouds, bookmark off-page tie-ins,
                    and drop Causes or Consequences directly onto the drawing.
                  </p>
                  <Button kind="primary" onClick={() => void handlePickPdfs()}>
                    + Upload P&amp;ID PDF
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {!activeBytes && loadingFileDocId !== activeDoc.id && (
                  <div
                    className="message error"
                    role="alert"
                    style={{
                      position: 'absolute',
                      top: 12,
                      left: 12,
                      right: 12,
                      zIndex: 20,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <p style={{ margin: 0 }}>
                      <strong>PDF file not found</strong>
                      {activeDoc.filePath ? ` (${activeDoc.filePath})` : ''}
                      {missingFileDocs[activeDoc.id] ? ` — ${missingFileDocs[activeDoc.id]}` : ''}
                    </p>
                    <Button kind="primary" onClick={() => void handleRelinkActiveDoc()}>
                      Relink PDF
                    </Button>
                  </div>
                )}
                <PidTiledCanvas
                  pdfProxy={pdfProxy}
                  docId={docId}
                  page={page}
                  pageSize={pageSize}
                  onPageSizeChange={setPageSize}
                  zoom={zoom}
                  pan={pan}
                  onPanChange={setPan}
                  onZoomAndPanChange={handleZoomAndPanChange}
                  onViewportSizeChange={setViewportSize}
                  tool={tool}
                  activeNodeId={activeNodeId || undefined}
                  activeColor={activeColor}
                  activeLinetype={activeLinetype}
                  dimOtherNodes={dimOtherNodes}
                  markups={pageMarkups}
                  quickLinks={pageQuickLinks}
                  pins={pagePins}
                  selection={selection}
                  onSelectItem={setSelection}
                  onSelectNode={selectNode}
                  onClickQuickLink={handleClickQuickLink}
                  onClickPin={handleClickPin}
                  onPointToolClick={handlePointToolClick}
                  onCompleteDraft={handleCompleteDraft}
                />
              </>
            )}

            {/* Inline Popover for Pin PHA / Quick Link / Tag / Callout */}
            {activeDoc && popover && popoverCoords && (
              <div
                className="pid-popover"
                style={{ left: popoverCoords.left, top: popoverCoords.top }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <header>
                  <span>
                    {popover.kind === 'pin'
                      ? 'Add PHA Pin'
                      : popover.kind === 'quick-link'
                        ? 'Add Off-Page Quick Link'
                        : popover.kind === 'tag'
                          ? 'Add Equipment / Instrument Tag'
                          : 'Add Callout Note'}
                  </span>
                  <Button kind="subtle" aria-label="Close popover" onClick={() => setPopover(null)}>
                    ✕
                  </Button>
                </header>

                {popover.kind === 'pin' && (
                  <>
                    <div className="pid-segmented" role="group" aria-label="Pin entry type">
                      <button
                        type="button"
                        className={popPinMode === 'cause' ? 'is-active' : ''}
                        onClick={() => setPopPinMode('cause')}
                      >
                        Cause
                      </button>
                      <button
                        type="button"
                        className={popPinMode === 'consequence' ? 'is-active' : ''}
                        onClick={() => setPopPinMode('consequence')}
                      >
                        Consequence
                      </button>
                    </div>

                    <label>
                      Node
                      <select
                        value={popNodeId}
                        onChange={(e) => {
                          const nextNodeId = e.target.value;
                          setPopNodeId(nextNodeId);
                          if (nextNodeId && nextNodeId !== '__new__') {
                            const firstDev =
                              index.childrenOf(nextNodeId).find((c) => c.kind === 'deviation')?.id ?? '';
                            setPopDeviationId(firstDev);
                          } else {
                            setPopDeviationId('');
                          }
                        }}
                      >
                        {index.nodes.map((n, i) => (
                          <option key={n.id} value={n.id}>
                            N-{i + 1}: {n.text || 'Untitled'}
                          </option>
                        ))}
                        <option value="__new__">+ New Node…</option>
                      </select>
                    </label>

                    {popNodeId === '__new__' && (
                      <label>
                        New Node Name
                        <input
                          type="text"
                          value={popNewNode}
                          onChange={(e) => setPopNewNode(e.target.value)}
                          placeholder="e.g. Feed Pump P-101 to Reactor"
                        />
                      </label>
                    )}

                    <label>
                      Deviation
                      <select value={popDeviationId} onChange={(e) => setPopDeviationId(e.target.value)}>
                        {deviationsForPopNode.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.text}
                          </option>
                        ))}
                        <option value="__new__">+ New Deviation…</option>
                      </select>
                    </label>

                    {(popDeviationId === '__new__' || deviationsForPopNode.length === 0) && (
                      <label>
                        Deviation Name
                        <input
                          type="text"
                          list="pid-default-deviations"
                          value={popNewDeviation}
                          onChange={(e) => setPopNewDeviation(e.target.value)}
                          placeholder="e.g. High pressure"
                        />
                        <datalist id="pid-default-deviations">
                          {DEFAULT_DEVIATIONS.map((d) => (
                            <option key={d} value={d} />
                          ))}
                        </datalist>
                      </label>
                    )}

                    <label>
                      {popPinMode === 'cause' ? 'Cause description' : 'Consequence description'}
                      <textarea
                        autoFocus
                        value={popText}
                        onChange={(e) => setPopText(e.target.value)}
                        placeholder={
                          popPinMode === 'cause'
                            ? 'e.g. FV-101 fails closed on instrument air loss'
                            : 'e.g. Pump deadheads, seal failure and flammable release'
                        }
                      />
                    </label>
                  </>
                )}

                {popover.kind === 'quick-link' && (
                  <>
                    <label>
                      Badge Label
                      <input
                        type="text"
                        autoFocus
                        value={popText}
                        onChange={(e) => setPopText(e.target.value)}
                        placeholder="e.g. To P&ID-102 (Feed)"
                      />
                    </label>
                    <label>
                      Target Bookmark
                      <select
                        value={popTargetBookmarkId}
                        onChange={(e) => setPopTargetBookmarkId(e.target.value)}
                      >
                        {data.bookmarks.length === 0 && <option value="">(Create a bookmark first)</option>}
                        {data.bookmarks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.label} (p.{b.page})
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}

                {(popover.kind === 'tag' || popover.kind === 'callout') && (
                  <label>
                    {popover.kind === 'tag' ? 'Equipment / Instrument Tag' : 'Callout Text'}
                    <input
                      type="text"
                      autoFocus
                      value={popText}
                      onChange={(e) => setPopText(e.target.value)}
                      placeholder={popover.kind === 'tag' ? 'e.g. PSV-101' : 'e.g. Verify check valve'}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSubmitPopover();
                      }}
                    />
                  </label>
                )}

                <div className="pid-form-actions">
                  <Button kind="subtle" onClick={() => setPopover(null)}>
                    Cancel
                  </Button>
                  <Button
                    kind="primary"
                    disabled={
                      popSubmitting ||
                      !popText.trim() ||
                      (popover.kind === 'quick-link' && !popTargetBookmarkId)
                    }
                    onClick={() => void handleSubmitPopover()}
                  >
                    {popSubmitting ? 'Saving…' : 'Place'}
                  </Button>
                </div>
              </div>
            )}

            {/* Floating selection bar */}
            {selection && (
              <div className="pid-selection-bar" role="region" aria-label="Selected item actions">
                {selectedMarkup && (
                  <>
                    <span>
                      Selected: <strong>{selectedMarkup.kind}</strong>
                      {selectedMarkup.text ? ` “${selectedMarkup.text}”` : ''}
                      {selectedMarkup.nodeId && entries.get(selectedMarkup.nodeId)?.text
                        ? ` · ${entries.get(selectedMarkup.nodeId)?.text}`
                        : ''}
                    </span>
                    {selectedMarkup.nodeId && (
                      <Button onClick={() => selectNode(selectedMarkup.nodeId!)}>
                        Go to Node →
                      </Button>
                    )}
                    <Button
                      kind="danger"
                      onClick={() => {
                        onEdit({ change: 'removeMarkup', id: selectedMarkup.id });
                        setSelection(null);
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
                {selectedQuickLink && (
                  <>
                    <span>
                      Quick Link: <strong>{selectedQuickLink.label}</strong> →{' '}
                      {findBookmark(data, selectedQuickLink.targetBookmarkId)?.label ?? 'Missing target'}
                    </span>
                    <Button
                      kind="primary"
                      onClick={() => {
                        const target = resolveQuickLink(data, selectedQuickLink.id);
                        if (target) jumpToViewport(target, true);
                      }}
                    >
                      Jump ↗
                    </Button>
                    <Button
                      kind="danger"
                      onClick={() => {
                        onEdit({ change: 'removeQuickLink', id: selectedQuickLink.id });
                        setSelection(null);
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
                {selectedPin && (
                  <>
                    <span className={`pid-badge is-${selectedPin.pinMode}`}>
                      {selectedPin.pinMode === 'cause' ? 'Cause' : 'Consequence'}
                    </span>
                    <strong>{selectedPin.label}</strong>
                    <Button kind="primary" onClick={() => openFullWorksheet(selectedPin)}>
                      Open in Full Worksheet →
                    </Button>
                    <Button
                      kind="danger"
                      onClick={() => {
                        onEdit({ change: 'removePin', id: selectedPin.id });
                        setSelection(null);
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
                <Button kind="subtle" aria-label="Clear selection" onClick={() => setSelection(null)}>
                  ✕
                </Button>
              </div>
            )}
          </div>

          {/* Split-Screen Resizable Worksheet Slot */}
          {layoutMode === 'split' && (
            <>
              <div
                className={`pid-splitter${draggingSplit ? ' is-dragging' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize P&ID and HAZOP worksheet split"
                onPointerDown={handleSplitterPointerDown}
              />
              <div className="pid-worksheet-pane" style={{ flex: '1 1 auto' }}>
                {renderWorksheetSlot ? (
                  renderWorksheetSlot({ selectedPin, activeNodeId: activeNodeId || null })
                ) : (
                  <div className="pid-worksheet-empty">
                    <h4>HAZOP Worksheet (Split View)</h4>
                    <p>Connect `renderWorksheetSlot` from App to edit the live HAZOP worksheet beside the P&amp;ID.</p>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
