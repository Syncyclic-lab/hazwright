import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { api } from '../study/api';
import { newId } from '../study/columns';
import { DEFAULT_DEVIATIONS, type Entries, type Entry, type Index } from '../study/model';
import { drawingRegister, legacyDrawings, type DrawingEdit } from './pid-drawings';
import { readDrawingNumbers } from './drawing-number';
import { PidDrawingsTab } from './PidDrawingsTab';
import * as PS from './pid-studio';
import type { MarkupKind, MarkupTool, NodeLinetype, NormalizedPoint, PidEdit, PidLayoutMode, PidMarkup, PidNavHistory, PidPhaPin, PidQuickLink, PidStudioData, PidViewport, PinMode } from './pid-studio';
import { boundsOfNodeMarkups, markupsForNode, pagesWithNode, type PageSize } from './pid-tiled';
import { PidTiledCanvas, type PidCanvasSelection, type PidDraftStroke } from './pid-tiled-canvas';
import { Field } from '../shared/Field';
import { Button } from '../shared/ui';
import './pid-studio.scss';

GlobalWorkerOptions.workerSrc = workerUrl;

export type CreatePhaFromPinRequest = {
  pinMode: PinMode; text: string; nodeId?: string; newNodeName?: string; deviationId?: string;
  newDeviationName?: string; docId: string; page: number; x: number; y: number;
};
export type CreatePhaFromPinResult = { nodeId: string; deviationId: string; scenarioId: string; label: string };
export type PidStudioScreenProps = {
  data: PidStudioData; onEdit: (edit: PidEdit) => void; entries: Entries; index: Index;
  activeNodeId?: string; onSelectNode?: (nodeId: string) => void; pdfBytes?: ReadonlyMap<string, Uint8Array>;
  onPdfLoaded?: (docId: string, bytes: Uint8Array, file: File) => void; initialViewport?: PidViewport | null;
  onViewportChange?: (viewport: PidViewport) => void;
  renderWorksheetSlot?: (ctx: { selectedPin: PidPhaPin | null; activeNodeId: string | null }) => ReactNode;
  onOpenFullWorksheet?: (pin: PidPhaPin | null, returnViewport: PidViewport) => void;
  onCreatePhaFromPin?: (req: CreatePhaFromPinRequest) => Promise<CreatePhaFromPinResult | null> | CreatePhaFromPinResult | null;
  onSelectPin?: (pin: PidPhaPin) => void;
};

type StudioView = 'viewer' | 'drawings';
type DrawerTab = 'drawings' | 'bookmarks' | 'pins';
type PendingPopover = { kind: 'pin' | 'quick-link' | 'tag'; point: NormalizedPoint } | { kind: 'callout'; points: NormalizedPoint[] } | null;

const TOOLS: readonly [MarkupTool, string, string][] = [
  ['select', 'Select', 'Select markups, quick links, or PHA pins'],
  ['pan', 'Pan', 'Drag to pan (or hold Space / middle-click)'],
  ['node-highlight', 'Node Highlight', 'Highlight piping/equipment for active node'],
  ['flow-arrow', 'Flow Arrow', 'Draw process flow direction arrow'],
  ['cloud', 'Cloud', 'Draw redline revision cloud'],
  ['callout', 'Callout', 'Add leader line + callout note'],
  ['tag', 'Tag', 'Place equipment/instrument tag badge'],
  ['quick-link', 'Quick Link', 'Place off-page connector jump badge'],
  ['pin-pha', 'Pin PHA', 'Drop a PHA Cause or Consequence pin'],
];
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];
const POP_TITLES = { pin: 'Add PHA Pin', 'quick-link': 'Add Off-Page Quick Link', tag: 'Add Equipment / Instrument Tag', callout: 'Add Callout Note' } as const;

function Seg<T extends string>(p: { label: string; value: T; opts: readonly (readonly [T, string, string?])[]; onSelect: (id: T) => void }) {
  return (
    <div className="pid-segmented" role="group" aria-label={p.label}>
      {p.opts.map(([id, lbl, ttl]) => <button key={id} type="button" className={p.value === id ? 'is-active' : ''} title={ttl} onClick={() => p.onSelect(id)}>{lbl}</button>)}
    </div>
  );
}

function Card(p: { active?: boolean; badge?: ReactNode; title: string; onOpen: () => void; action?: ReactNode; del: string; onDel: () => void; meta: string; extra?: string; children?: ReactNode }) {
  return (
    <div className={`pid-drawer-item${p.active ? ' is-active' : ''}`}>
      <div className="pid-drawer-item-row">
        {p.badge}<span className="pid-drawer-title" title={p.title} onClick={p.onOpen}>{p.title}</span>{p.action}
        <Button kind="danger" aria-label={p.del} onClick={p.onDel}>✕</Button>
      </div>
      <span className="pid-drawer-meta">{p.meta}</span>
      {p.extra && <span className="pid-drawer-meta">{p.extra}</span>}
      {p.children}
    </div>
  );
}

const TxtField = (p: { label: string; v: string; set: (v: string) => void; ph?: string; auto?: boolean; list?: string; onEnter?: () => void }) => (
  <label>
    {p.label}
    <input type="text" autoFocus={p.auto} list={p.list} value={p.v} onChange={(e) => p.set(e.target.value)} placeholder={p.ph} onKeyDown={p.onEnter ? (e) => { if (e.key === 'Enter') p.onEnter!(); } : undefined} />
  </label>
);

export function ReturnToPidBanner({ viewport, docName, onReturn, onDismiss }: { viewport: PidViewport; docName?: string; onReturn: (viewport: PidViewport) => void; onDismiss?: () => void }) {
  return (
    <div className="pid-return-banner" role="region" aria-label="Return to P&ID">
      <Button kind="primary" onClick={() => onReturn(viewport)}>← Close Worksheet &amp; Return to P&amp;ID</Button>
      <span className="pid-return-meta">{docName ? `${docName} · ` : ''}Page {viewport.page} · {Math.round(viewport.zoom * 100)}%</span>
      {onDismiss && <Button kind="subtle" aria-label="Dismiss P&ID return banner" onClick={onDismiss}>✕</Button>}
    </div>
  );
}

export function PidStudioScreen({
  data, onEdit, entries, index, activeNodeId: nodeProp, onSelectNode, pdfBytes, onPdfLoaded,
  initialViewport: initVp, onViewportChange, renderWorksheetSlot, onOpenFullWorksheet, onCreatePhaFromPin, onSelectPin,
}: PidStudioScreenProps) {
  const [localBytes, setLocalBytes] = useState<Map<string, Uint8Array>>(() => new Map());
  const d0 = data.documents[0]?.id ?? '';
  const [docId, setDocId] = useState(initVp?.docId || d0);
  const [page, setPage] = useState(initVp?.page ?? 1);
  const [zoom, setZoom] = useState(initVp?.zoom ?? 1);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [vpSize, setVpSize] = useState({ width: 900, height: 640 });
  const [vpReady, setVpReady] = useState(false);
  const [pageReady, setPageReady] = useState(false);
  const [needsFit, setNeedsFit] = useState(!initVp);
  const [focus, setFocus] = useState<{ x: number; y: number; zoom: number } | null>(initVp ? { x: initVp.x, y: initVp.y, zoom: initVp.zoom } : null);
  const [history, setHistory] = useState<PidNavHistory>(() => PS.emptyNavHistory(initVp ?? (d0 ? { docId: d0, page: 1, x: 0.5, y: 0.5, zoom: 1 } : undefined)));

  const [tool, setTool] = useState<MarkupTool>('select');
  const [layout, setLayout] = useState<PidLayoutMode>('full-pid');
  const [splitRatio, setSplitRatio] = useState(0.56);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [studioView, setStudioView] = useState<StudioView>('viewer');
  const viewId = useId();
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [tab, setTab] = useState<DrawerTab>('drawings');

  const [nodeId, setNodeId] = useState(nodeProp || index.nodes[0]?.id || '');
  const [dimOthers, setDimOthers] = useState(false);
  const [color, setColor] = useState<string>(PS.NODE_COLORS[0]);
  const [linetype, setLinetype] = useState<NodeLinetype>('CONTINUOUS');

  const [sel, setSel] = useState<PidCanvasSelection>(null);
  const [popover, setPopover] = useState<PendingPopover>(null);
  const [errMsg, setErrMsg] = useState('');
  const [missingDocs, setMissingDocs] = useState<Record<string, string>>({});
  const [loadingDocId, setLoadingDocId] = useState<string | null>(null);
  const [pdfProxy, setPdfProxy] = useState<PDFDocumentProxy | null>(null);
  const [pageSize, setPageSize] = useState<PageSize>({ width: 1100, height: 850 });

  const [bmForm, setBmForm] = useState({ open: false, label: '', notes: '' });
  const [pop, setPop] = useState({ text: '', pinMode: data.defaultPinMode as PinMode, scenarioId: '', nodeId: '', newNode: '', deviationId: '', newDeviation: '', targetBookmarkId: '', busy: false });
  const patchPop = (p: Partial<typeof pop>) => setPop((s) => ({ ...s, ...p }));
  const drawings = useMemo(() => drawingRegister(entries, data), [entries, data]);
  const onDrawingEdit = useCallback(
    (edit: DrawingEdit) => onEdit({ change: 'drawing', edit, ...(data.drawings ? {} : { legacy: legacyDrawings(entries) }) }),
    [onEdit, data.drawings, entries],
  );

  const fileRef = useRef<HTMLInputElement>(null), relinkRef = useRef<HTMLInputElement>(null), wsRef = useRef<HTMLDivElement>(null);
  const b64Cache = useRef(new Map<string, { b64: string; bytes: Uint8Array }>());
  const autoEmbeddedRef = useRef(new Set<string>());
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

  const firstDevId = (nid: string) => (nid && nid !== '__new__' ? index.childrenOf(nid).find((c) => c.kind === 'deviation')?.id ?? '' : '');
  const pickNode = useCallback((nid: string) => { setNodeId(nid); if (nid) onSelectNode?.(nid); }, [onSelectNode]);

  useEffect(() => { if (nodeProp !== undefined && nodeProp !== nodeId) setNodeId(nodeProp); }, [nodeProp]);
  useEffect(() => {
    if ((!docId && data.documents[0]) || (docId && !data.documents.some((d) => d.id === docId))) { setDocId(data.documents[0]?.id ?? ''); setPage(1); }
  }, [data.documents, docId]);
  useEffect(() => {
    if (!initVp) return;
    setDocId(initVp.docId); setPage(initVp.page); setZoom(initVp.zoom);
    setFocus({ x: initVp.x, y: initVp.y, zoom: initVp.zoom }); setHistory((h) => PS.pushJump(h, initVp));
  }, [initVp]);
  useEffect(() => {
    if (!nodeId && nodeProp === undefined && index.nodes[0]) return void setNodeId(index.nodes[0].id);
    const i = index.nodes.findIndex((n) => n.id === nodeId);
    if (i >= 0) { const st = PS.nodeStyle(i + 1); setColor(st.color); setLinetype(st.linetype); }
  }, [nodeId, nodeProp, index.nodes]);

  const activeDoc = useMemo(() => data.documents.find((d) => d.id === docId) ?? null, [data.documents, docId]);
  const activeBytes = useMemo(() => {
    if (!activeDoc) return undefined;
    const ext = pdfBytes?.get(activeDoc.id) ?? localBytes.get(activeDoc.id);
    if (ext || !activeDoc.dataBase64) return ext;
    const hit = b64Cache.current.get(activeDoc.id);
    if (hit && hit.b64 === activeDoc.dataBase64) return hit.bytes;
    try {
      const bytes = PS.base64ToBytes(activeDoc.dataBase64);
      b64Cache.current.set(activeDoc.id, { b64: activeDoc.dataBase64, bytes });
      return bytes;
    } catch { return undefined; }
  }, [activeDoc, pdfBytes, localBytes]);

  const clearMissing = (id: string) => setMissingDocs((p) => { if (!(id in p)) return p; const n = { ...p }; delete n[id]; return n; });
  const assetApi = api as unknown as {
    savePidAsset?: (id: string, name: string, bytes: Uint8Array) => Promise<void>;
    loadPidAsset?: (id: string) => Promise<Uint8Array | null>;
  };

  useEffect(() => {
    if (!activeDoc) return;
    if (activeBytes) return void clearMissing(activeDoc.id);
    let dead = false;

    const loadDoc = async () => {
      // C4: Prefer loading embedded PDF bytes from the study's pid_asset table.
      if (activeDoc.assetId && assetApi.loadPidAsset) {
        setLoadingDocId(activeDoc.id);
        try {
          const bytes = await assetApi.loadPidAsset(activeDoc.assetId);
          if (dead) return;
          if (bytes && bytes.byteLength > 0) {
            setLocalBytes((p) => new Map(p).set(activeDoc.id, bytes));
            clearMissing(activeDoc.id);
            return;
          }
        } catch (e) {
          if (!dead && !activeDoc.filePath) {
            setMissingDocs((p) => ({ ...p, [activeDoc.id]: e instanceof Error ? e.message : String(e) }));
            return;
          }
        } finally {
          if (!dead) setLoadingDocId((c) => (c === activeDoc.id ? null : c));
        }
      }

      if (!activeDoc.filePath || !isTauri) return;
      // R1: Never auto-read UNC or network paths (prevents NTLM hash leakage / remote fetch).
      if (PS.isNetworkPath(activeDoc.filePath)) {
        if (!dead) {
          setMissingDocs((p) => ({
            ...p,
            [activeDoc.id]: 'Blocked network/UNC path for security. Click "Relink PDF" to embed a local copy.',
          }));
        }
        return;
      }

      setLoadingDocId(activeDoc.id);
      try {
        const b = await api.readBinaryFile(activeDoc.filePath);
        if (!dead) {
          setLocalBytes((p) => new Map(p).set(activeDoc.id, b));
          clearMissing(activeDoc.id);
          // N4: Auto-embed legacy external PDFs into the study on first load so exports include them.
          if (!activeDoc.assetId && assetApi.savePidAsset && !autoEmbeddedRef.current.has(activeDoc.id)) {
            autoEmbeddedRef.current.add(activeDoc.id);
            const assetId = newId();
            const docToEmbed = activeDoc;
            void assetApi.savePidAsset(assetId, docToEmbed.name, b).then(
              () => {
                onEditRef.current({
                  change: 'updateDocument',
                  id: docToEmbed.id,
                  patch: { assetId, filePath: undefined, sizeBytes: b.byteLength, dataBase64: undefined },
                });
              },
              () => {
                autoEmbeddedRef.current.delete(docToEmbed.id);
              },
            );
          }
        }
      } catch (e) {
        if (!dead) setMissingDocs((p) => ({ ...p, [activeDoc.id]: e instanceof Error ? e.message : String(e) }));
      } finally {
        if (!dead) setLoadingDocId((c) => (c === activeDoc.id ? null : c));
      }
    };

    void loadDoc();
    return () => { dead = true; };
  }, [activeDoc?.id, activeDoc?.assetId, activeDoc?.filePath, activeBytes, isTauri]);

  useEffect(() => {
    if (!activeBytes) return void setPdfProxy(null);
    let dead = false;
    const task = getDocument({ data: activeBytes.slice() });
    task.promise.then(
      (opened) => { if (dead) void task.destroy(); else { setErrMsg(''); setPdfProxy(opened); } },
      (e) => { if (!dead) setErrMsg(`Could not open PDF: ${String(e)}`); },
    );
    return () => { dead = true; };
  }, [activeBytes]);
  useEffect(() => () => void pdfProxy?.loadingTask.destroy(), [pdfProxy]);

  const sw = Math.max(1, Math.round(pageSize.width * zoom)), sh = Math.max(1, Math.round(pageSize.height * zoom));

  useEffect(() => {
    if (!focus || vpSize.width <= 0 || vpSize.height <= 0) return;
    setPan({
      x: Math.round(vpSize.width / 2 - focus.x * Math.max(1, Math.round(pageSize.width * focus.zoom))),
      y: Math.round(vpSize.height / 2 - focus.y * Math.max(1, Math.round(pageSize.height * focus.zoom))),
    });
    setFocus(null);
  }, [focus, pageSize, vpSize]);

  const curVp = useCallback((): PidViewport => ({ docId, page, ...PS.normalizePoint(-pan.x + vpSize.width / 2, -pan.y + vpSize.height / 2, sw, sh), zoom }), [docId, page, zoom, pan, vpSize, sw, sh]);
  useEffect(() => { if (docId && onViewportChange) onViewportChange(curVp()); }, [docId, page, zoom, curVp, onViewportChange]);

  const jumpTo = useCallback((t: PidViewport, rec = true) => {
    if (rec && docId) setHistory((h) => PS.pushJump(PS.pushJump(h, curVp()), t));
    setNeedsFit(false);
    setDocId(t.docId); setPage(t.page); setZoom(t.zoom); setFocus({ x: t.x, y: t.y, zoom: t.zoom });
  }, [curVp, docId]);

  const stepHist = (fn: typeof PS.goBack) => { const r = fn(history); if (r.target) { setHistory(r.history); jumpTo(r.target, false); } };
  const zoomCenter = (nz: number) => {
    const z = Math.max(0.25, Math.min(6, Math.round(nz * 100) / 100)), cx = vpSize.width / 2, cy = vpSize.height / 2;
    setZoom(z); setPan({ x: Math.round(cx - ((cx - pan.x) / zoom) * z), y: Math.round(cy - ((cy - pan.y) / zoom) * z) });
  };
  const fitPage = useCallback((ps = pageSize, vs = vpSize) => {
    const next = PS.computeFitPage(ps, vs);
    setZoom(next.zoom);
    setPan(next.pan);
  }, [pageSize, vpSize]);
  useEffect(() => {
    if (!needsFit || !vpReady || !activeDoc) return;
    fitPage(pageSize, vpSize);
    if (pageReady || !activeBytes) setNeedsFit(false);
  }, [needsFit, vpReady, pageReady, activeDoc, activeBytes, pageSize, vpSize, fitPage]);
  const stepZoom = (dir: -1 | 1) => zoomCenter(dir > 0 ? ZOOMS.find((z) => z > zoom + 0.01) ?? 6 : [...ZOOMS].reverse().find((z) => z < zoom - 0.01) ?? 0.5);

  const nMarkups = useMemo(() => (nodeId ? markupsForNode(data.markups, nodeId).length : 0), [data.markups, nodeId]);
  const nPins = useMemo(() => (nodeId ? PS.pinsForNode(data, nodeId).length : 0), [data, nodeId]);
  const zoomToNode = () => {
    if (!nodeId) return;
    const refs = pagesWithNode(data.markups, nodeId), np = PS.pinsForNode(data, nodeId);
    const vp = (docId && boundsOfNodeMarkups(data.markups, docId, page, nodeId)?.viewport)
      || (refs[0] && boundsOfNodeMarkups(data.markups, refs[0].docId, refs[0].page, nodeId)?.viewport)
      || (np[0] && PS.pinToViewport(np[0], Math.max(zoom, 1.5)));
    if (vp) jumpTo(vp);
  };

  const ingestPdf = async (mode: 'add' | 'relink', name: string, bytes: Uint8Array, filePath?: string, file?: File) => {
    if (mode === 'relink' && !activeDoc) return;
    const task = getDocument({ data: bytes.slice() });
    const opened = await task.promise, pageCount = opened.numPages;
    const drawingNumbers = await readDrawingNumbers(opened, 4000);
    await task.destroy();

    let assetId: string | undefined;
    if (isTauri && assetApi.savePidAsset) {
      assetId = mode === 'relink' && activeDoc?.assetId ? activeDoc.assetId : newId();
      await assetApi.savePidAsset(assetId, name, bytes);
    }

    const safePath = filePath && !PS.isNetworkPath(filePath) ? filePath : undefined;
    const dataBase64 = !assetId && PS.shouldInlinePdf(bytes.byteLength, safePath) ? PS.bytesToBase64(bytes) : undefined;
    const doc = mode === 'add'
      ? PS.newPidDocument(name, pageCount, { filePath: assetId ? undefined : safePath, assetId, sizeBytes: bytes.byteLength, dataBase64, drawingNumbers })
      : activeDoc!;
    setLocalBytes((p) => new Map(p).set(doc.id, bytes));
    if (mode === 'relink') clearMissing(doc.id);
    onPdfLoaded?.(doc.id, bytes, file ?? new File([bytes.slice()], name, { type: 'application/pdf' }));
    if (mode === 'add') {
      onEdit({ change: 'addDocument', document: doc });
      setPageReady(false);
      setNeedsFit(true);
      setDocId(doc.id);
      setPage(1);
    } else {
      onEdit({
        change: 'updateDocument',
        id: doc.id,
        patch: { filePath: assetId ? undefined : safePath, assetId, pageCount, sizeBytes: bytes.byteLength, dataBase64, drawingNumbers: { ...drawingNumbers, ...doc.drawingNumbers } },
      });
    }
  };

  const [reading, setReading] = useState(false);
  const readNumbers = async () => {
    if (!pdfProxy || !activeDoc) return;
    setReading(true);
    const numbers = await readDrawingNumbers(pdfProxy).finally(() => setReading(false));
    const blank = Object.keys(numbers).filter((p) => !activeDoc.drawingNumbers?.[Number(p)]);
    if (blank.length) onEdit({ change: 'fillDrawingNumbers', id: activeDoc.id, numbers });
    else setErrMsg('No new drawing numbers could be read from this PDF. Type them in the Drawing no. box.');
  };

  const runLoad = async (mode: 'add' | 'relink', list: { name: string; fp?: string; f?: File; load: () => Promise<Uint8Array> }[]) => {
    if (!list.length || (mode === 'relink' && !activeDoc)) return;
    setErrMsg('');
    for (const it of mode === 'relink' ? [list[0]] : list) {
      try { await ingestPdf(mode, it.name, await it.load(), it.fp, it.f); }
      catch (e) { setErrMsg(`Failed to ${mode === 'relink' ? 'relink' : 'load'} ${it.name}: ${String(e)}`); }
    }
  };

  const pickPdfs = async (mode: 'add' | 'relink') => {
    if (mode === 'relink' && !activeDoc) return;
    if (!isTauri) return void (mode === 'add' ? fileRef : relinkRef).current?.click();
    try {
      const paths = (await api.pickPdfFiles()) ?? [];
      const blocked = paths.filter((fp) => PS.isNetworkPath(fp));
      if (blocked.length) {
        setErrMsg(`Refused to read network/UNC path (${blocked[0]}). Copy the PDF to a local folder first.`);
      }
      const safePaths = paths.filter((fp) => !PS.isNetworkPath(fp));
      await runLoad(mode, safePaths.map((fp) => ({ name: fp.split(/[\\/]/).pop() || activeDoc?.name || 'drawing.pdf', fp, load: () => api.readBinaryFile(fp) })));
    } catch (e) { setErrMsg(`Could not ${mode === 'relink' ? 'relink PDF' : 'open PDF picker'}: ${String(e)}`); }
  };

  const onFileInput = (mode: 'add' | 'relink', e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []); e.target.value = '';
    void runLoad(mode, files.map((f) => ({ name: f.name, fp: (f as File & { path?: string }).path, f, load: async () => new Uint8Array(await f.arrayBuffer()) })));
  };

  const onPointTool = (t: 'tag' | 'quick-link' | 'pin-pha', point: NormalizedPoint) => {
    if (!docId) return;
    const nid = nodeId || index.nodes[0]?.id || '';
    if (t === 'pin-pha') { patchPop({ pinMode: data.defaultPinMode, text: '', scenarioId: '', nodeId: nid, newNode: '', deviationId: firstDevId(nid), newDeviation: '' }); setPopover({ kind: 'pin', point }); }
    else if (t === 'quick-link') { patchPop({ text: '', targetBookmarkId: data.bookmarks[0]?.id ?? '' }); setPopover({ kind: 'quick-link', point }); }
    else { patchPop({ text: '' }); setPopover({ kind: 'tag', point }); }
  };

  const onCompleteDraft = (d: PidDraftStroke) => {
    if (!docId) return;
    const pts = d.points, dist = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
    if (d.kind === 'callout') {
      patchPop({ text: '' });
      return void setPopover({ kind: 'callout', points: dist < 0.01 ? [pts[0], { x: Math.min(0.95, pts[0].x + 0.08), y: Math.max(0.05, pts[0].y - 0.06) }] : [pts[0], pts[pts.length - 1]] });
    }
    if (PS.isStrayStroke(pts)) return;
    const kind: MarkupKind = d.kind;
    const markup: PidMarkup = {
      id: newId(), docId, page, kind, nodeId: nodeId || undefined,
      color: kind === 'node-highlight' ? color : kind === 'cloud' ? PS.REDLINE_COLOR : kind === 'flow-arrow' ? PS.DEFAULT_FLOW_COLOR : PS.DEFAULT_NOTE_COLOR,
      linetype: kind === 'node-highlight' ? linetype : undefined, points: pts,
      strokeWidth: kind === 'node-highlight' ? 14 : kind === 'flow-arrow' ? 3 : 2.5, layer: PS.defaultLayerForKind(kind), visible: true,
    };
    onEdit({ change: 'addMarkup', markup }); setSel({ kind: 'markup', id: markup.id });
  };

  const onSplitDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault(); setDraggingSplit(true);
    const mv = (ev: PointerEvent) => { const b = wsRef.current?.getBoundingClientRect(); if (b && b.width > 0) setSplitRatio(Math.max(0.25, Math.min(0.75, (ev.clientX - b.left) / b.width))); };
    const up = () => { setDraggingSplit(false); window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };

  const allPinTargets = useMemo(() => PS.pinTargets(entries, index), [entries, index]);
  const pinTargetById = useMemo(() => new Map(allPinTargets.map((t) => [t.scenarioId, t])), [allPinTargets]);

  const submitPopover = async () => {
    const text = pop.text.trim();
    if (!popover || !docId) return;
    if (popover.kind === 'tag' || popover.kind === 'callout') {
      if (!text) return;
      const pts = popover.kind === 'callout' ? popover.points : [popover.point], isTag = popover.kind === 'tag';
      const markup: PidMarkup = { id: newId(), docId, page, kind: popover.kind, nodeId: nodeId || undefined, color: isTag ? PS.DEFAULT_TAG_COLOR : PS.DEFAULT_NOTE_COLOR, points: pts, text, layer: isTag ? 'tags' : 'notes', visible: true };
      onEdit({ change: 'addMarkup', markup }); setSel({ kind: 'markup', id: markup.id });
      return void setPopover(null);
    }
    if (popover.kind === 'quick-link') {
      if (!text || !pop.targetBookmarkId) return;
      const quickLink: PidQuickLink = { id: newId(), docId, page, x: popover.point.x, y: popover.point.y, label: text, targetBookmarkId: pop.targetBookmarkId };
      onEdit({ change: 'addQuickLink', quickLink }); setSel({ kind: 'quicklink', id: quickLink.id });
      return void setPopover(null);
    }
    if (pop.scenarioId) {
      const target = pinTargetById.get(pop.scenarioId);
      if (!target) return;
      const pin: PidPhaPin = {
        id: newId(), docId, page, x: popover.point.x, y: popover.point.y, pinMode: pop.pinMode,
        nodeId: target.nodeId, deviationId: target.deviationId,
        scenarioId: target.scenarioId, label: PS.nextPinLabel(data.pins, pop.pinMode),
      };
      onEdit({ change: 'addPin', pin }); setSel({ kind: 'pin', id: pin.id }); onSelectPin?.(pin); setPopover(null);
      return;
    }
    if (!text) return;
    patchPop({ busy: true });
    setErrMsg('');
    try {
      const req: CreatePhaFromPinRequest = {
        pinMode: pop.pinMode, text,
        nodeId: pop.nodeId && pop.nodeId !== '__new__' ? pop.nodeId : undefined,
        newNodeName: pop.nodeId === '__new__' ? pop.newNode.trim() || 'New Node' : undefined,
        deviationId: pop.deviationId && pop.deviationId !== '__new__' ? pop.deviationId : undefined,
        newDeviationName: pop.deviationId === '__new__' ? pop.newDeviation.trim() || 'More flow' : undefined,
        docId, page, x: popover.point.x, y: popover.point.y,
      };
      // C6: Never save a pin with synthetic IDs if creating the PHA scenario fails or returns null.
      if (!onCreatePhaFromPin) {
        setErrMsg('Could not create PHA scenario from pin: worksheet handler is not connected.');
        return;
      }
      const c = await onCreatePhaFromPin(req);
      if (!c || !c.nodeId || !c.deviationId || !c.scenarioId) {
        setErrMsg('Could not create the HAZOP cause/consequence for this pin. The pin was not saved.');
        return;
      }
      const pin: PidPhaPin = {
        id: newId(), docId, page, x: popover.point.x, y: popover.point.y, pinMode: pop.pinMode,
        nodeId: c.nodeId, deviationId: c.deviationId,
        scenarioId: c.scenarioId, label: c.label || PS.nextPinLabel(data.pins, pop.pinMode),
      };
      onEdit({ change: 'addPin', pin }); setSel({ kind: 'pin', id: pin.id }); onSelectPin?.(pin); setPopover(null);
    } catch (e) {
      setErrMsg(`Could not create PHA scenario from pin: ${e instanceof Error ? e.message : String(e)}`);
    } finally { patchPop({ busy: false }); }
  };

  const pageMarkups = useMemo(() => PS.markupsOnPage(data, docId, page), [data, docId, page]);
  const pageLinks = useMemo(() => PS.quickLinksOnPage(data, docId, page), [data, docId, page]);
  const pagePins = useMemo(() => PS.pinsOnPage(data, docId, page), [data, docId, page]);
  const selPin = sel?.kind === 'pin' ? data.pins.find((p) => p.id === sel.id) ?? null : null;
  const selLivePin = selPin ? PS.livePin(entries, selPin) : null;
  const selPinDesc = selPin ? PS.pinDescription(entries, selPin, pinTargetById) : undefined;
  const selMarkup = sel?.kind === 'markup' ? data.markups.find((m) => m.id === sel.id) ?? null : null;
  const selLink = sel?.kind === 'quicklink' ? data.quickLinks.find((q) => q.id === sel.id) ?? null : null;
  const popDevs: Entry[] = useMemo(() => (!pop.nodeId || pop.nodeId === '__new__' ? [] : index.childrenOf(pop.nodeId).filter((e) => e.kind === 'deviation')), [pop.nodeId, index]);
  const popTargets = useMemo(
    () => (pop.nodeId && pop.nodeId !== '__new__' ? allPinTargets.filter((t) => t.nodeId === pop.nodeId) : allPinTargets),
    [allPinTargets, pop.nodeId],
  );
  const openFull = (pin: PidPhaPin | null) => { setLayout('full-worksheet'); onOpenFullWorksheet?.(pin ? PS.livePin(entries, pin) : null, curVp()); };

  const popCoords = useMemo(() => {
    if (!popover) return null;
    const px = PS.denormalizePoint(popover.kind === 'callout' ? popover.points[popover.points.length - 1] : popover.point, sw, sh);
    return { left: Math.max(12, Math.min(Math.max(12, vpSize.width - 316), pan.x + px.x + 12)), top: Math.max(12, Math.min(Math.max(12, vpSize.height - 260), pan.y + px.y + 12)) };
  }, [popover, sw, sh, pan, vpSize]);

  const pageCount = pdfProxy?.numPages ?? activeDoc?.pageCount ?? 1, canZoomNode = Boolean(nodeId && (nMarkups > 0 || nPins > 0));
  const selBar = selMarkup
    ? { info: <span>Selected: <strong>{selMarkup.kind}</strong>{selMarkup.text ? ` “${selMarkup.text}”` : ''}{selMarkup.nodeId && entries.get(selMarkup.nodeId)?.text ? ` · ${entries.get(selMarkup.nodeId)?.text}` : ''}</span>, act: selMarkup.nodeId ? <Button onClick={() => pickNode(selMarkup.nodeId!)}>Go to Node →</Button> : null, del: { change: 'removeMarkup', id: selMarkup.id } as PidEdit }
    : selLink
      ? { info: <span>Quick Link: <strong>{selLink.label}</strong> → {PS.findBookmark(data, selLink.targetBookmarkId)?.label ?? 'Missing target'}</span>, act: <Button kind="primary" onClick={() => { const t = PS.resolveQuickLink(data, selLink.id); if (t) jumpTo(t); }}>Jump ↗</Button>, del: { change: 'removeQuickLink', id: selLink.id } as PidEdit }
      : selPin
        ? { info: <><span className={`pid-badge is-${selPin.pinMode}`}>{selPin.pinMode === 'cause' ? 'Cause' : 'Consequence'}</span><strong>{selPin.label}</strong>{selPinDesc && <span className="pid-sel-desc"> · {selPinDesc}</span>}</>, act: <Button kind="primary" onClick={() => openFull(selLivePin)}>Open in Full Worksheet →</Button>, del: { change: 'removePin', id: selPin.id } as PidEdit }
        : null;

  return (
    <section className="pid-studio" aria-label="P&ID Studio">
      <input ref={fileRef} type="file" accept="application/pdf" multiple hidden onChange={(e) => onFileInput('add', e)} />
      <input ref={relinkRef} type="file" accept="application/pdf" hidden onChange={(e) => onFileInput('relink', e)} />

      <div className="pid-mode-tabs" role="tablist" aria-label="P&ID Studio views">
        <button type="button" role="tab" id={`${viewId}-tab-viewer`} aria-selected={studioView === 'viewer'} aria-controls={`${viewId}-panel-viewer`} className={studioView === 'viewer' ? 'is-active' : ''} onClick={() => setStudioView('viewer')}>P&amp;ID Viewer</button>
        <button type="button" role="tab" id={`${viewId}-tab-drawings`} aria-selected={studioView === 'drawings'} aria-controls={`${viewId}-panel-drawings`} className={studioView === 'drawings' ? 'is-active' : ''} onClick={() => setStudioView('drawings')}>Drawings</button>
      </div>

      {studioView === 'drawings' ? (
        <PidDrawingsTab
          id={`${viewId}-panel-drawings`}
          labelledBy={`${viewId}-tab-drawings`}
          drawings={drawings}
          index={index}
          onEdit={onDrawingEdit}
          onSelectNode={onSelectNode ? (nid) => { pickNode(nid); setStudioView('viewer'); } : undefined}
        />
      ) : (
      <div id={`${viewId}-panel-viewer`} role="tabpanel" aria-labelledby={`${viewId}-tab-viewer`} className="pid-viewer-panel">

      <div className="pid-toolbar" role="toolbar" aria-label="P&ID Studio controls">
        <div className="pid-toolbar-group">
          <Button kind="primary" onClick={() => void pickPdfs('add')}>+ Upload PDF</Button>
          <Button aria-label="Back in P&ID navigation history" disabled={!PS.canGoBack(history)} onClick={() => stepHist(PS.goBack)} title="Jump Back">←</Button>
          <Button aria-label="Forward in P&ID navigation history" disabled={!PS.canGoForward(history)} onClick={() => stepHist(PS.goForward)} title="Jump Forward">→</Button>
        </div>
        <div className="pid-toolbar-group">
          <Button disabled={!activeDoc || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>◀</Button>
          <select className="pid-page-select" aria-label="Page number" disabled={!activeDoc} value={page} onChange={(e) => setPage(Number(e.target.value))}>
            {Array.from({ length: pageCount }, (_, i) => <option key={i + 1} value={i + 1}>Page {i + 1} / {pageCount}{activeDoc?.drawingNumbers?.[i + 1] ? ` · ${activeDoc.drawingNumbers[i + 1]}` : ''}</option>)}
          </select>
          <Button disabled={!activeDoc || page >= pageCount} onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>▶</Button>
          {activeDoc && (
            <label className="pid-toolbar-label">
              Drawing no.
              <Field key={`${docId}:${page}`} className="pid-drawing-no" label="Drawing no." placeholder={`p.${page}`} value={activeDoc.drawingNumbers?.[page] ?? ''} onCommit={(number) => onEdit({ change: 'setDrawingNumber', id: docId, page, number })} />
            </label>
          )}
        </div>
        <div className="pid-toolbar-group">
          <Button disabled={!activeDoc} onClick={() => stepZoom(-1)} aria-label="Zoom out">−</Button>
          <Button disabled={!activeDoc} className="pid-zoom-readout" onClick={() => zoomCenter(1)} title="Reset zoom to 100%">{Math.round(zoom * 100)}%</Button>
          <Button disabled={!activeDoc} onClick={() => stepZoom(1)} aria-label="Zoom in">+</Button>
          <Button disabled={!activeDoc} onClick={() => fitPage()}>Fit</Button>
        </div>
        <div className="pid-toolbar-group"><Seg label="Markup tools" value={tool} opts={TOOLS} onSelect={(id) => { setTool(id); setPopover(null); }} /></div>
        {index.nodes.length > 0 && (
          <div className="pid-toolbar-group pid-node-linkage">
            <label className="pid-toolbar-label">
              <span>Node markup:</span><span className="pid-node-dot" style={{ background: color }} aria-hidden="true" />
              <select className="pid-node-select" aria-label="Node markup" value={nodeId} onChange={(e) => pickNode(e.target.value)}>
                {index.nodes.map((n, i) => <option key={n.id} value={n.id}>N-{i + 1}: {n.text || 'Untitled node'}</option>)}
              </select>
            </label>
            <Button disabled={!canZoomNode} onClick={zoomToNode} title={canZoomNode ? `Pan & zoom to this HAZOP node (${nMarkups} markups, ${nPins} pins)` : 'Draw a markup or drop a pin for this HAZOP node first'}>Zoom to node</Button>
            <button type="button" className={`pid-layer-chip${dimOthers ? ' is-focused' : ''}`} aria-pressed={dimOthers} title="Dim markups from other HAZOP nodes" onClick={() => setDimOthers((v) => !v)}>Focus node</button>
          </div>
        )}
        <div className="pid-toolbar-group">
          <Seg label="Default PHA pin mode" value={data.defaultPinMode} opts={[['cause', 'Add Cause', 'Clicking in Pin PHA mode adds a Cause by default'], ['consequence', 'Add Consequence', 'Clicking in Pin PHA mode adds a Consequence by default']]} onSelect={(mode) => onEdit({ change: 'setDefaultPinMode', mode })} />
        </div>
        <div className="pid-toolbar-group" role="group" aria-label="Markup layers">
          {PS.MARKUP_LAYERS.map((layer) => {
            const on = data.layers[layer] !== false;
            return <button key={layer} type="button" className={`pid-layer-chip${on ? '' : ' is-off'}`} aria-pressed={on} onClick={() => onEdit({ change: 'toggleLayer', layer })}>{PS.LAYER_LABELS[layer]}</button>;
          })}
        </div>
        <span className="pid-toolbar-spacer" />
        <div className="pid-toolbar-group">
          <Seg label="Layout mode" value={layout} opts={[['full-pid', 'Full P&ID'], ['split', 'Split Screen'], ['full-worksheet', 'Full Worksheet']]} onSelect={(m) => (m === 'full-worksheet' ? openFull(selPin) : setLayout(m))} />
        </div>
      </div>

      <div className="pid-body">
        <aside className={`pid-drawer${drawerOpen ? '' : ' is-collapsed'}`} aria-label="P&ID navigation">
          {!drawerOpen ? <Button kind="subtle" aria-label="Expand P&ID drawer" onClick={() => setDrawerOpen(true)}>»</Button> : (
            <>
              <div className="pid-drawer-tabs" role="tablist">
                {([['drawings', `PDFs (${data.documents.length})`], ['bookmarks', `Bookmarks (${data.bookmarks.length})`], ['pins', `Pins (${data.pins.length})`]] as const).map(([id, lbl]) => (
                  <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} onClick={() => setTab(id)}>{lbl}</button>
                ))}
                <button type="button" className="pid-drawer-collapse" aria-label="Collapse drawer" onClick={() => setDrawerOpen(false)}>«</button>
              </div>
              <div className="pid-drawer-content">
                {tab === 'drawings' && (
                  <>
                    <Button onClick={() => void pickPdfs('add')}>+ Upload PDF(s)</Button>
                    {!data.documents.length && <p className="pid-drawer-meta">No P&amp;ID PDFs loaded yet. Upload one or more PDF drawings.</p>}
                    {data.documents.map((doc) => (
                      <Card key={doc.id} active={doc.id === docId} title={doc.name} onOpen={() => jumpTo({ docId: doc.id, page: 1, x: 0.5, y: 0.5, zoom })} del={`Remove ${doc.name}`} onDel={() => onEdit({ change: 'removeDocument', id: doc.id })} meta={`${doc.pageCount} ${doc.pageCount === 1 ? 'page' : 'pages'}${doc.assetId ? ' · Embedded in study' : doc.filePath ? ' · Linked file' : ''}`}>
                        {doc.id === docId && Array.from({ length: doc.pageCount }, (_, i) => i + 1).some((p) => !doc.drawingNumbers?.[p]) && (
                          <Button disabled={!pdfProxy || reading} title="Reads the number in each title block. What you typed is kept." onClick={() => void readNumbers()}>{reading ? 'Reading…' : 'Read drawing numbers'}</Button>
                        )}
                        {doc.pageCount > 1 && (
                          <div className="pid-page-pills">
                            {Array.from({ length: doc.pageCount }, (_, i) => i + 1).map((p) => (
                              <button key={p} type="button" className={doc.id === docId && page === p ? 'is-active' : ''} onClick={() => jumpTo({ docId: doc.id, page: p, x: 0.5, y: 0.5, zoom })} title={`Page ${p}`}>{PS.pageLabel(doc, p)}</button>
                            ))}
                          </div>
                        )}
                      </Card>
                    ))}
                  </>
                )}
                {tab === 'bookmarks' && (
                  <>
                    <Button disabled={!activeDoc} onClick={() => setBmForm((f) => ({ open: !f.open, label: `${activeDoc?.name ?? 'P&ID'} ${PS.pageLabel(activeDoc ?? undefined, page)}`, notes: '' }))}>+ Bookmark current view</Button>
                    {bmForm.open && (
                      <div className="pid-inline-form">
                        <TxtField label="Label" v={bmForm.label} set={(label) => setBmForm((f) => ({ ...f, label }))} ph="e.g. Feed Pump Suction (P-101)" />
                        <TxtField label="Notes (optional)" v={bmForm.notes} set={(notes) => setBmForm((f) => ({ ...f, notes }))} ph="Off-page tie-in details" />
                        <div className="pid-form-actions">
                          <Button kind="subtle" onClick={() => setBmForm((f) => ({ ...f, open: false }))}>Cancel</Button>
                          <Button kind="primary" onClick={() => { if (!docId) return; onEdit({ change: 'addBookmark', bookmark: { id: newId(), label: bmForm.label.trim() || `${activeDoc?.name ?? 'P&ID'} ${PS.pageLabel(activeDoc ?? undefined, page)}`, ...curVp(), nodeId: nodeId || undefined, notes: bmForm.notes.trim() || undefined } }); setBmForm({ open: false, label: '', notes: '' }); }}>Save</Button>
                        </div>
                      </div>
                    )}
                    {!data.bookmarks.length && <p className="pid-drawer-meta">Save bookmarks for key equipment or off-page tie-ins, then link them with Quick Links.</p>}
                    {data.bookmarks.map((bm) => (
                      <Card key={bm.id} title={bm.label} onOpen={() => jumpTo(PS.bookmarkToViewport(bm))} del={`Delete bookmark ${bm.label}`} onDel={() => onEdit({ change: 'removeBookmark', id: bm.id })} meta={`${data.documents.find((d) => d.id === bm.docId)?.name ?? 'Drawing'} · ${PS.pageLabel(data.documents.find((d) => d.id === bm.docId), bm.page)} · ${Math.round(bm.zoom * 100)}%`} extra={bm.notes} />
                    ))}
                  </>
                )}
                {tab === 'pins' && (
                  <>
                    {!data.pins.length && <p className="pid-drawer-meta">Switch to <strong>Pin PHA</strong> tool and click anywhere on a P&amp;ID to drop a Cause or Consequence pin.</p>}
                    {data.pins.map((pin) => {
                      const live = PS.livePin(entries, pin);
                      const ne = entries.get(live.nodeId);
                      return (
                        <Card key={pin.id} active={sel?.kind === 'pin' && sel.id === pin.id} badge={<span className={`pid-badge is-${pin.pinMode}`}>{pin.pinMode === 'cause' ? 'Cause' : 'Conseq.'}</span>} title={pin.label} onOpen={() => { setSel({ kind: 'pin', id: pin.id }); onSelectPin?.(live); jumpTo(PS.pinToViewport(pin, Math.max(zoom, 1.25))); }} action={<Button kind="subtle" title="Open in Full Worksheet" onClick={() => openFull(live)}>↗</Button>} del={`Remove pin ${pin.label}`} onDel={() => onEdit({ change: 'removePin', id: pin.id })} meta={`${ne?.text ? `${ne.text} · ` : ''}${PS.pageLabel(data.documents.find((d) => d.id === pin.docId), pin.page)}`} extra={PS.pinDescription(entries, pin, pinTargetById)} />
                      );
                    })}
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        <div ref={wsRef} className="pid-workspace">
          <div className="pid-canvas-pane" style={{ flex: layout === 'split' ? `0 0 ${(splitRatio * 100).toFixed(2)}%` : '1 1 auto' }}>
            {errMsg && <div className="message error pid-message" role="alert"><p>{errMsg}</p><Button kind="subtle" aria-label="Close message" onClick={() => setErrMsg('')}>✕</Button></div>}
            {!activeDoc ? (
              <div className="pid-empty-wrap"><div className="pid-empty-state"><h3>P&amp;ID PDF Studio</h3><p>Upload P&amp;ID PDFs to highlight PHA nodes, draw flow arrows and clouds, bookmark off-page tie-ins, and drop Causes or Consequences directly onto the drawing.</p><Button kind="primary" onClick={() => void pickPdfs('add')}>+ Upload P&amp;ID PDF</Button></div></div>
            ) : (
              <>
                {!activeBytes && loadingDocId !== activeDoc.id && (
                  <div className="message error pid-missing-banner" role="alert">
                    <p><strong>PDF file not found</strong>{activeDoc.filePath ? ` (${activeDoc.filePath})` : ''}{missingDocs[activeDoc.id] ? ` — ${missingDocs[activeDoc.id]}` : ''}</p>
                    <Button kind="primary" onClick={() => void pickPdfs('relink')}>Relink PDF</Button>
                  </div>
                )}
                <PidTiledCanvas
                  pdfProxy={pdfProxy} docId={docId} page={page} pageSize={pageSize}
                  onPageSizeChange={(s) => { setPageSize(s); setPageReady(true); }}
                  zoom={zoom} pan={pan} onPanChange={setPan} onZoomAndPanChange={(z, p) => { setZoom(z); setPan(p); }}
                  onViewportSizeChange={(s) => { setVpSize(s); setVpReady(true); }} tool={tool} activeNodeId={nodeId || undefined}
                  activeColor={color} activeLinetype={linetype} dimOtherNodes={dimOthers}
                  markups={pageMarkups} quickLinks={pageLinks} pins={pagePins} selection={sel}
                  onSelectItem={setSel} onSelectNode={pickNode}
                  onClickQuickLink={(ql) => { setSel({ kind: 'quicklink', id: ql.id }); const t = PS.resolveQuickLink(data, ql.id); if (t) jumpTo(t); }}
                  onClickPin={(p) => { const live = PS.livePin(entries, p); setSel({ kind: 'pin', id: p.id }); if (live.nodeId) pickNode(live.nodeId); onSelectPin?.(live); }}
                  onPointToolClick={onPointTool} onCompleteDraft={onCompleteDraft}
                />
                {tool === 'node-highlight' && index.nodes.length > 0 && (
                  <div className="pid-palette pid-palette-floating" role="group" aria-label="Node highlight colors" onPointerDown={(e) => e.stopPropagation()}>
                    {PS.NODE_COLORS.slice(0, 8).map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`pid-color-swatch${color === c ? ' is-active' : ''}`}
                        style={{ background: c }}
                        aria-label={`Color ${c}`}
                        onClick={() => setColor(c)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {activeDoc && popover && popCoords && (
              <div className="pid-popover" style={{ left: popCoords.left, top: popCoords.top }} onPointerDown={(e) => e.stopPropagation()}>
                <header><span>{POP_TITLES[popover.kind]}</span><Button kind="subtle" aria-label="Close popover" onClick={() => setPopover(null)}>✕</Button></header>
                {popover.kind === 'pin' && (
                  <>
                    <Seg label="Pin entry type" value={pop.pinMode} opts={[['cause', 'Cause'], ['consequence', 'Consequence']]} onSelect={(pinMode) => patchPop({ pinMode })} />
                    <label>Node<select value={pop.nodeId} onChange={(e) => { const nid = e.target.value; patchPop({ nodeId: nid, deviationId: firstDevId(nid), scenarioId: '' }); }}>{index.nodes.map((n, i) => <option key={n.id} value={n.id}>N-{i + 1}: {n.text || 'Untitled'}</option>)}<option value="__new__">+ New Node…</option></select></label>
                    {pop.nodeId === '__new__' && <TxtField label="New Node Name" v={pop.newNode} set={(newNode) => patchPop({ newNode })} ph="e.g. Feed Pump P-101 to Reactor" />}
                    {popTargets.length > 0 && pop.nodeId !== '__new__' && (
                      <label>
                        Link existing consequence
                        <select aria-label="Link existing consequence" value={pop.scenarioId} onChange={(e) => patchPop({ scenarioId: e.target.value })}>
                          <option value="">+ Create new {pop.pinMode === 'cause' ? 'cause' : 'consequence'}…</option>
                          {popTargets.map((t) => <option key={t.scenarioId} value={t.scenarioId}>{t.label}</option>)}
                        </select>
                      </label>
                    )}
                    {!pop.scenarioId && (
                      <>
                        <label>Deviation<select value={pop.deviationId} onChange={(e) => patchPop({ deviationId: e.target.value })}>{popDevs.map((d) => <option key={d.id} value={d.id}>{d.text}</option>)}<option value="__new__">+ New Deviation…</option></select></label>
                        {(pop.deviationId === '__new__' || !popDevs.length) && (
                          <>
                            <TxtField label="Deviation Name" list="pid-default-deviations" v={pop.newDeviation} set={(newDeviation) => patchPop({ newDeviation })} ph="e.g. High pressure" />
                            <datalist id="pid-default-deviations">{DEFAULT_DEVIATIONS.map((d) => <option key={d} value={d} />)}</datalist>
                          </>
                        )}
                        <label>{pop.pinMode === 'cause' ? 'Cause description' : 'Consequence description'}<textarea autoFocus value={pop.text} onChange={(e) => patchPop({ text: e.target.value })} placeholder={pop.pinMode === 'cause' ? 'e.g. FV-101 fails closed on instrument air loss' : 'e.g. Pump deadheads, seal failure and flammable release'} /></label>
                      </>
                    )}
                  </>
                )}
                {popover.kind === 'quick-link' && (
                  <>
                    <TxtField label="Badge Label" auto v={pop.text} set={(text) => patchPop({ text })} ph="e.g. To P&ID-102 (Feed)" />
                    <label>Target Bookmark<select value={pop.targetBookmarkId} onChange={(e) => patchPop({ targetBookmarkId: e.target.value })}>{!data.bookmarks.length && <option value="">(Create a bookmark first)</option>}{data.bookmarks.map((b) => <option key={b.id} value={b.id}>{b.label} (p.{b.page})</option>)}</select></label>
                  </>
                )}
                {(popover.kind === 'tag' || popover.kind === 'callout') && (
                  <TxtField label={popover.kind === 'tag' ? 'Equipment / Instrument Tag' : 'Callout Text'} auto v={pop.text} set={(text) => patchPop({ text })} ph={popover.kind === 'tag' ? 'e.g. PSV-101' : 'e.g. Verify check valve'} onEnter={() => void submitPopover()} />
                )}
                <div className="pid-form-actions">
                  <Button kind="subtle" onClick={() => setPopover(null)}>Cancel</Button>
                  <Button kind="primary" disabled={pop.busy || (popover.kind === 'pin' ? !pop.scenarioId && !pop.text.trim() : !pop.text.trim()) || (popover.kind === 'quick-link' && !pop.targetBookmarkId)} onClick={() => void submitPopover()}>{pop.busy ? 'Saving…' : 'Place'}</Button>
                </div>
              </div>
            )}

            {selBar && (
              <div className="pid-selection-bar" role="region" aria-label="Selected item actions">
                {selBar.info}{selBar.act}
                <Button kind="danger" onClick={() => { onEdit(selBar.del); setSel(null); }}>Delete</Button>
                <Button kind="subtle" aria-label="Clear selection" onClick={() => setSel(null)}>✕</Button>
              </div>
            )}
          </div>

          {layout === 'split' && (
            <>
              <div className={`pid-splitter${draggingSplit ? ' is-dragging' : ''}`} role="separator" aria-orientation="vertical" aria-label="Resize P&ID and HAZOP worksheet split" onPointerDown={onSplitDown} />
              <div className="pid-worksheet-pane">
                {renderWorksheetSlot ? renderWorksheetSlot({ selectedPin: selLivePin, activeNodeId: nodeId || null }) : (
                  <div className="pid-worksheet-empty"><h4>HAZOP Worksheet (Split View)</h4><p>Connect `renderWorksheetSlot` from App to edit the live HAZOP worksheet beside the P&amp;ID.</p></div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      </div>
      )}
    </section>
  );
}
