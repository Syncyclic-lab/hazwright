import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { api } from '../study/api';
import { newId } from '../study/columns';
import { setupOf } from '../study/hazop';
import { DEFAULT_DEVIATIONS, type Entries, type Entry, type Index } from '../study/model';
import { readPrepNodeValue } from '../study/node-fields';
import { drawingRegister, nodesWithDrawing, removalQuestion } from './drawing-links';
import type { DrawingEdit } from './pid-drawings';
import { readDrawingNumbers } from './drawing-number';
import { PidDrawingsTab } from './PidDrawingsTab';
import * as PS from './pid-studio';
import type { MarkupKind, MarkupTool, NodeLinetype, NormalizedPoint, PidEdit, PidLayoutMode, PidMarkup, PidNavHistory, PidPhaPin, PidQuickLink, PidStudioData, PidViewport, PinMode } from './pid-studio';
import { boundsOfNodeMarkups, markupsForNode, pagesWithNode, type PageSize } from './pid-tiled';
import { PidTiledCanvas, type PidCanvasSelection, type PidDraftStroke } from './pid-tiled-canvas';
import { Field } from '../shared/Field';
import { Button, Dialog } from '../shared/ui';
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
/** What is about to go on a page, while its form is open. The last point is where its words go. */
type Placing = { kind: 'pin' | 'quick-link' | 'tag' | 'callout'; docId: string; page: number; points: NormalizedPoint[] };

const TOOLS: readonly [MarkupTool, string, string][] = [
  ['select', 'Select', 'Select markups, quick links, or PHA pins'],
  ['pan', 'Pan', 'Drag to pan (or hold Space / middle-click)'],
  ['node-highlight', 'Node Highlight', 'Highlight piping/equipment for active node'],
  ['flow-arrow', 'Flow Arrow', 'Draw process flow direction arrow'],
  ['cloud', 'Cloud', 'Draw redline revision cloud'],
  ['callout', 'Callout', 'Add leader line + callout note'],
  ['tag', 'Tag', 'Place equipment/instrument tag badge'],
  ['quick-link', 'Quick Link', 'Place off-page connector jump badge'],
  ['pin-pha', 'Pin', 'Pin a cause or a consequence to the drawing'],
];
/** Tools whose marks belong to a node. The form of a pin asks for its node itself. */
const NODE_TOOLS: readonly MarkupTool[] = ['node-highlight', 'flow-arrow', 'cloud', 'callout', 'tag'];
const VIEWS = [['full-pid', 'Drawing'], ['split', 'Side by side'], ['full-worksheet', 'Worksheet']] as const;
const PIN_WORDS = {
  cause: { title: 'Pin a cause', text: 'Cause description', ph: 'e.g. FV-101 fails closed on instrument air loss', link: 'Link to an existing cause', none: 'No, add a new cause' },
  consequence: { title: 'Pin a consequence', text: 'Consequence description', ph: 'e.g. Pump deadheads, seal failure and flammable release', link: 'Link to an existing consequence', none: 'No, add a new consequence' },
} as const;
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];
const FORM_TITLES = { 'quick-link': 'Add a quick link', tag: 'Add a tag', callout: 'Add a callout' } as const;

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

const TxtField = (p: { label: string; v: string; set: (v: string) => void; ph?: string; first?: boolean; list?: string }) => (
  <label>
    {p.label}
    <input type="text" data-first={p.first || undefined} list={p.list} value={p.v} onChange={(e) => p.set(e.target.value)} placeholder={p.ph} />
  </label>
);

const ShowToggle = (p: { on: boolean; label: string; title?: string; onClick: () => void }) => (
  <button type="button" className="pid-layer-chip" aria-pressed={p.on} title={p.title} onClick={p.onClick}>{p.label}</button>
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
  const [placing, setPlacing] = useState<Placing | null>(null);
  const [removing, setRemoving] = useState<{ edit: PidEdit; title: string; goes: string; stays: string } | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const [missingDocs, setMissingDocs] = useState<Record<string, string>>({});
  const [loadingDocId, setLoadingDocId] = useState<string | null>(null);
  const [pdfProxy, setPdfProxy] = useState<PDFDocumentProxy | null>(null);
  const [pageSize, setPageSize] = useState<PageSize>({ width: 1100, height: 850 });

  const [bmForm, setBmForm] = useState({ open: false, label: '', notes: '' });
  const [pop, setPop] = useState({ text: '', scenarioId: '', nodeId: '', newNode: '', deviationId: '', newDeviation: '', targetBookmarkId: '', busy: false });
  const patchPop = (p: Partial<typeof pop>) => setPop((s) => ({ ...s, ...p }));
  const drawings = useMemo(() => drawingRegister(entries, data), [entries, data]);
  const onDrawingEdit = useCallback((edit: DrawingEdit) => onEdit({ change: 'drawing', edit }), [onEdit]);
  const hazop = setupOf(entries);
  const covered = useMemo(() => nodesWithDrawing(entries, index.nodes, data, hazop), [entries, index, data, hazop]);

  const fileRef = useRef<HTMLInputElement>(null), relinkRef = useRef<HTMLInputElement>(null), wsRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null), paneLeft = useRef<number | null>(null), formRef = useRef<HTMLFormElement>(null), refitRef = useRef(false);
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

  // The side panel takes its width from the drawing's left. The drawing stays where it is on the
  // screen, unless that would put the place just clicked behind the panel.
  const panelOpen = drawerOpen || Boolean(placing);
  useLayoutEffect(() => {
    const left = paneRef.current?.getBoundingClientRect().left ?? null, moved = left === null || paneLeft.current === null ? 0 : left - paneLeft.current;
    paneLeft.current = left;
    if (!moved) return;
    const spot = placing?.points.at(-1);
    if (moved > 0 && spot && pan.x + spot.x * sw - moved < 24) return;
    setPan((p) => ({ ...p, x: p.x - moved }));
  }, [panelOpen, studioView, Boolean(activeDoc)]);

  // A click on the drawing takes the cursor away again when it ends, so this waits for that.
  useEffect(() => {
    if (!placing) return;
    const timer = setTimeout(() => formRef.current?.querySelector<HTMLElement>('[data-first]')?.focus());
    return () => clearTimeout(timer);
  }, [placing]);

  const showLayout = (next: PidLayoutMode) => {
    if (next === layout) return;
    refitRef.current = true;
    setLayout(next);
  };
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

  const startPlacing = (kind: Placing['kind'], points: NormalizedPoint[]) => {
    // Another click while the form is open only moves the place. The words typed so far stay.
    if (placing?.kind !== kind) {
      const nid = nodeId || index.nodes[0]?.id || '__new__';
      patchPop({ text: '', scenarioId: '', nodeId: nid, newNode: '', deviationId: firstDevId(nid), newDeviation: '', targetBookmarkId: data.bookmarks[0]?.id ?? '' });
    }
    setPlacing({ kind, docId, page, points });
  };
  const onPointTool = (t: 'tag' | 'quick-link' | 'pin-pha', point: NormalizedPoint) => {
    if (docId) startPlacing(t === 'pin-pha' ? 'pin' : t, [point]);
  };

  const onCompleteDraft = (d: PidDraftStroke) => {
    if (!docId) return;
    const pts = d.points, dist = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
    if (d.kind === 'callout') return startPlacing('callout', dist < 0.01 ? [pts[0], { x: Math.min(0.95, pts[0].x + 0.08), y: Math.max(0.05, pts[0].y - 0.06) }] : [pts[0], pts[pts.length - 1]]);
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

  const canPlace = placing?.kind === 'pin' ? Boolean(pop.scenarioId || pop.text.trim()) : Boolean(pop.text.trim()) && (placing?.kind !== 'quick-link' || Boolean(pop.targetBookmarkId));
  const place = async () => {
    const text = pop.text.trim(), pinMode = data.defaultPinMode;
    if (!placing || !canPlace) return;
    const { docId, page, points } = placing, point = points[0]!;
    if (placing.kind === 'tag' || placing.kind === 'callout') {
      const isTag = placing.kind === 'tag';
      const markup: PidMarkup = { id: newId(), docId, page, kind: placing.kind, nodeId: nodeId || undefined, color: isTag ? PS.DEFAULT_TAG_COLOR : PS.DEFAULT_NOTE_COLOR, points, text, layer: isTag ? 'tags' : 'notes', visible: true };
      onEdit({ change: 'addMarkup', markup }); setSel({ kind: 'markup', id: markup.id });
      return void setPlacing(null);
    }
    if (placing.kind === 'quick-link') {
      const quickLink: PidQuickLink = { id: newId(), docId, page, x: point.x, y: point.y, label: text, targetBookmarkId: pop.targetBookmarkId };
      onEdit({ change: 'addQuickLink', quickLink }); setSel({ kind: 'quicklink', id: quickLink.id });
      return void setPlacing(null);
    }
    if (pop.scenarioId) {
      const target = pinTargetById.get(pop.scenarioId);
      if (!target) return;
      const pin: PidPhaPin = {
        id: newId(), docId, page, x: point.x, y: point.y, pinMode,
        nodeId: target.nodeId, deviationId: target.deviationId,
        scenarioId: target.scenarioId, label: PS.nextPinLabel(data.pins, pinMode),
      };
      onEdit({ change: 'addPin', pin }); setSel({ kind: 'pin', id: pin.id }); onSelectPin?.(pin); setPlacing(null);
      return;
    }
    patchPop({ busy: true });
    setErrMsg('');
    try {
      const req: CreatePhaFromPinRequest = {
        pinMode, text,
        nodeId: pop.nodeId && pop.nodeId !== '__new__' ? pop.nodeId : undefined,
        newNodeName: pop.nodeId === '__new__' ? pop.newNode.trim() || `Node ${index.nodes.length + 1}` : undefined,
        deviationId: pop.deviationId && pop.deviationId !== '__new__' ? pop.deviationId : undefined,
        newDeviationName: pop.deviationId === '__new__' ? pop.newDeviation.trim() || 'More flow' : undefined,
        docId, page, x: point.x, y: point.y,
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
        id: newId(), docId, page, x: point.x, y: point.y, pinMode,
        nodeId: c.nodeId, deviationId: c.deviationId,
        scenarioId: c.scenarioId, label: c.label || PS.nextPinLabel(data.pins, pinMode),
      };
      onEdit({ change: 'addPin', pin }); setSel({ kind: 'pin', id: pin.id }); onSelectPin?.(pin); setPlacing(null);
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
  const choices = useMemo(() => PS.pinChoices(allPinTargets.filter((t) => t.nodeId === pop.nodeId), data.defaultPinMode), [allPinTargets, pop.nodeId, data.defaultPinMode]);
  /** The pin being placed shows on the drawing, so that the place is clear while its form is filled in. */
  const shownPins = useMemo(() => {
    if (placing?.kind !== 'pin' || placing.docId !== docId || placing.page !== page) return pagePins;
    return [...pagePins, { id: '', docId, page, ...placing.points[0]!, pinMode: data.defaultPinMode, nodeId: '', deviationId: '', scenarioId: '', label: PS.nextPinLabel(data.pins, data.defaultPinMode) }];
  }, [placing, pagePins, docId, page, data]);
  const remove = (edit: PidEdit) => {
    const ask = removalQuestion(entries, data, edit);
    if (ask) setRemoving({ edit, ...ask });
    else { onEdit(edit); setSel(null); }
  };
  const openFull = (pin: PidPhaPin | null) => { setLayout('full-worksheet'); onOpenFullWorksheet?.(pin ? PS.livePin(entries, pin) : null, curVp()); };

  const pageCount = pdfProxy?.numPages ?? activeDoc?.pageCount ?? 1, canZoomNode = Boolean(nodeId && (nMarkups > 0 || nPins > 0));
  const selBar = selMarkup
    ? { info: <span>Selected: <strong>{selMarkup.kind}</strong>{selMarkup.text ? ` “${selMarkup.text}”` : ''}{selMarkup.nodeId && entries.get(selMarkup.nodeId)?.text ? ` · ${entries.get(selMarkup.nodeId)?.text}` : ''}</span>, act: selMarkup.nodeId ? <Button onClick={() => pickNode(selMarkup.nodeId!)}>Go to node</Button> : null, del: { change: 'removeMarkup', id: selMarkup.id } as PidEdit }
    : selLink
      ? { info: <span>Quick Link: <strong>{selLink.label}</strong> → {PS.findBookmark(data, selLink.targetBookmarkId)?.label ?? 'Missing target'}</span>, act: <Button kind="primary" onClick={() => { const t = PS.resolveQuickLink(data, selLink.id); if (t) jumpTo(t); }}>Jump ↗</Button>, del: { change: 'removeQuickLink', id: selLink.id } as PidEdit }
      : selPin
        ? { info: <><span className={`pid-badge is-${selPin.pinMode}`}>{selPin.pinMode === 'cause' ? 'Cause' : 'Consequence'}</span><strong>{selPin.label}</strong>{selPinDesc && <span className="pid-sel-desc"> · {selPinDesc}</span>}</>, act: <Button kind="primary" onClick={() => openFull(selLivePin)}>Open in worksheet</Button>, del: { change: 'removePin', id: selPin.id } as PidEdit }
        : null;

  const nodeNumber = index.nodes.findIndex((n) => n.id === nodeId) + 1;
  const view = activeDoc ? layout : 'full-pid';
  const words = PIN_WORDS[data.defaultPinMode];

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
          covered={covered}
          boxText={(n) => readPrepNodeValue(n, hazop, 'drawing')}
          index={index}
          onEdit={onDrawingEdit}
          onSelectNode={onSelectNode ? (nid) => { pickNode(nid); setStudioView('viewer'); } : undefined}
        />
      ) : (
      <div id={`${viewId}-panel-viewer`} role="tabpanel" aria-labelledby={`${viewId}-tab-viewer`} className="pid-viewer-panel">

      {activeDoc && (
      <div className="pid-toolbar" role="toolbar" aria-label="P&ID Studio controls">
        <div className="pid-toolbar-row">
          <div className="pid-toolbar-group">
            <Button kind="primary" onClick={() => void pickPdfs('add')}>+ Upload PDF</Button>
            <Button aria-label="Back in P&ID navigation history" disabled={!PS.canGoBack(history)} onClick={() => stepHist(PS.goBack)} title="Jump Back">←</Button>
            <Button aria-label="Forward in P&ID navigation history" disabled={!PS.canGoForward(history)} onClick={() => stepHist(PS.goForward)} title="Jump Forward">→</Button>
          </div>
          <div className="pid-toolbar-group">
            <Button aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>◀</Button>
            <select className="pid-page-select" aria-label="Page number" value={page} onChange={(e) => setPage(Number(e.target.value))}>
              {Array.from({ length: pageCount }, (_, i) => <option key={i + 1} value={i + 1}>Page {i + 1} / {pageCount}{activeDoc.drawingNumbers?.[i + 1] ? ` · ${activeDoc.drawingNumbers[i + 1]}` : ''}</option>)}
            </select>
            <Button aria-label="Next page" disabled={page >= pageCount} onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>▶</Button>
            <label className="pid-toolbar-label">
              Drawing no.
              <Field key={`${docId}:${page}`} className="pid-drawing-no" label="Drawing no." placeholder={`p.${page}`} value={activeDoc.drawingNumbers?.[page] ?? ''} onCommit={(number) => onEdit({ change: 'setDrawingNumber', id: docId, page, number })} />
            </label>
          </div>
          <div className="pid-toolbar-group">
            <Button onClick={() => stepZoom(-1)} aria-label="Zoom out">−</Button>
            <Button className="pid-zoom-readout" onClick={() => zoomCenter(1)} title="Reset zoom to 100%">{Math.round(zoom * 100)}%</Button>
            <Button onClick={() => stepZoom(1)} aria-label="Zoom in">+</Button>
            <Button onClick={() => fitPage()}>Fit</Button>
            {nodeNumber > 0 && <Button disabled={!canZoomNode} onClick={zoomToNode} title={canZoomNode ? `Show where ${entries.get(nodeId)?.text || 'this node'} is marked (${nMarkups} marks, ${nPins} pins)` : 'Highlight or pin this node on a drawing first'}>Zoom to N-{nodeNumber}</Button>}
          </div>
          <div className="pid-toolbar-group is-last"><Seg label="View" value={layout} opts={VIEWS} onSelect={(m) => (m === 'full-worksheet' ? openFull(selPin) : showLayout(m))} /></div>
        </div>
        <div className="pid-toolbar-row">
          <div className="pid-toolbar-group"><Seg label="Markup tools" value={tool} opts={TOOLS} onSelect={(id) => { setTool(id); setPlacing(null); }} /></div>
          {tool === 'pin-pha' && (
            <div className="pid-toolbar-group">
              <span className="pid-toolbar-label">Pin marks a:</span>
              <Seg label="Pin marks a" value={data.defaultPinMode} opts={[['cause', 'Cause'], ['consequence', 'Consequence']]} onSelect={(mode) => { patchPop({ scenarioId: '' }); onEdit({ change: 'setDefaultPinMode', mode }); }} />
            </div>
          )}
          {NODE_TOOLS.includes(tool) && index.nodes.length > 0 && (
            <label className="pid-toolbar-group pid-toolbar-label">
              <span>Node:</span><span className="pid-node-dot" style={{ background: color }} aria-hidden="true" />
              <select className="pid-node-select" aria-label="Node to mark" value={nodeId} onChange={(e) => pickNode(e.target.value)}>
                {index.nodes.map((n, i) => <option key={n.id} value={n.id}>N-{i + 1}: {n.text || 'Untitled node'}</option>)}
              </select>
            </label>
          )}
          <div className="pid-toolbar-group is-last" role="group" aria-label="Show on the drawing">
            <span className="pid-toolbar-label">Show:</span>
            {PS.MARKUP_LAYERS.map((layer) => <ShowToggle key={layer} on={data.layers[layer] !== false} label={PS.LAYER_LABELS[layer]} onClick={() => onEdit({ change: 'toggleLayer', layer })} />)}
            <ShowToggle on={!dimOthers} label="Other nodes" title="Turn off to fade the marks of every node but the chosen one" onClick={() => setDimOthers((v) => !v)} />
          </div>
        </div>
      </div>
      )}

      <div className="pid-body">
        {activeDoc && (
        <aside className={`pid-drawer${panelOpen ? '' : ' is-collapsed'}`} aria-label="P&ID navigation">
          {placing ? (
            <form ref={formRef} className="pid-form" aria-label={placing.kind === 'pin' ? words.title : FORM_TITLES[placing.kind]} onSubmit={(e) => { e.preventDefault(); void place(); }}>
              <h3>{placing.kind === 'pin' ? words.title : FORM_TITLES[placing.kind]}</h3>
              <div className="pid-form-fields">
                {placing.kind === 'pin' && (
                  <>
                    <label>{words.text}<textarea data-first disabled={Boolean(pop.scenarioId)} value={pop.scenarioId ? '' : pop.text} onChange={(e) => patchPop({ text: e.target.value })} placeholder={pop.scenarioId ? 'Uses the words on the worksheet' : words.ph} /></label>
                    <label>Node<select value={pop.nodeId} onChange={(e) => { const nid = e.target.value; patchPop({ nodeId: nid, deviationId: firstDevId(nid), scenarioId: '' }); }}>{index.nodes.map((n, i) => <option key={n.id} value={n.id}>N-{i + 1}: {n.text || 'Untitled'}</option>)}<option value="__new__">+ New Node…</option></select></label>
                    {pop.nodeId === '__new__' && <TxtField label="New Node Name" v={pop.newNode} set={(newNode) => patchPop({ newNode })} ph="e.g. Feed Pump P-101 to Reactor" />}
                    <label>Deviation<select disabled={Boolean(pop.scenarioId)} value={pop.deviationId} onChange={(e) => patchPop({ deviationId: e.target.value })}>{popDevs.map((d) => <option key={d.id} value={d.id}>{d.text}</option>)}<option value="__new__">+ New Deviation…</option></select></label>
                    {!pop.scenarioId && (pop.deviationId === '__new__' || !popDevs.length) && (
                      <>
                        <TxtField label="Deviation Name" list="pid-default-deviations" v={pop.newDeviation} set={(newDeviation) => patchPop({ newDeviation })} ph="e.g. High pressure" />
                        <datalist id="pid-default-deviations">{DEFAULT_DEVIATIONS.map((d) => <option key={d} value={d} />)}</datalist>
                      </>
                    )}
                    {choices.length > 0 && (
                      <label>{words.link}<select value={pop.scenarioId} onChange={(e) => patchPop({ scenarioId: e.target.value })}><option value="">{words.none}</option>{choices.map((c) => <option key={c.scenarioId} value={c.scenarioId}>{c.label}</option>)}</select></label>
                    )}
                  </>
                )}
                {placing.kind === 'quick-link' && (
                  <>
                    <TxtField label="Badge Label" first v={pop.text} set={(text) => patchPop({ text })} ph="e.g. To P&ID-102 (Feed)" />
                    <label>Target Bookmark<select value={pop.targetBookmarkId} onChange={(e) => patchPop({ targetBookmarkId: e.target.value })}>{!data.bookmarks.length && <option value="">(Create a bookmark first)</option>}{data.bookmarks.map((b) => <option key={b.id} value={b.id}>{b.label} (p.{b.page})</option>)}</select></label>
                  </>
                )}
                {(placing.kind === 'tag' || placing.kind === 'callout') && (
                  <TxtField label={placing.kind === 'tag' ? 'Equipment / Instrument Tag' : 'Callout Text'} first v={pop.text} set={(text) => patchPop({ text })} ph={placing.kind === 'tag' ? 'e.g. PSV-101' : 'e.g. Verify check valve'} />
                )}
              </div>
              <div className="pid-form-actions">
                <Button kind="subtle" onClick={() => setPlacing(null)}>Cancel</Button>
                <Button type="submit" kind="primary" disabled={pop.busy || !canPlace}>{pop.busy ? 'Saving…' : 'Place'}</Button>
              </div>
            </form>
          ) : !drawerOpen ? <Button kind="subtle" aria-label="Expand P&ID drawer" onClick={() => setDrawerOpen(true)}>»</Button> : (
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
                    {data.documents.map((doc) => (
                      <Card key={doc.id} active={doc.id === docId} title={doc.name} onOpen={() => jumpTo({ docId: doc.id, page: 1, x: 0.5, y: 0.5, zoom })} del={`Remove ${doc.name}`} onDel={() => remove({ change: 'removeDocument', id: doc.id })} meta={`${doc.pageCount} ${doc.pageCount === 1 ? 'page' : 'pages'}${doc.assetId ? ' · Embedded in study' : doc.filePath ? ' · Linked file' : ''}`}>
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
                    {!data.pins.length && <p className="pid-drawer-meta">Choose the <strong>Pin</strong> tool and click the drawing to pin a cause or a consequence.</p>}
                    {data.pins.map((pin) => {
                      const live = PS.livePin(entries, pin);
                      const ne = entries.get(live.nodeId);
                      return (
                        <Card key={pin.id} active={sel?.kind === 'pin' && sel.id === pin.id} badge={<span className={`pid-badge is-${pin.pinMode}`}>{pin.pinMode === 'cause' ? 'Cause' : 'Conseq.'}</span>} title={pin.label} onOpen={() => { setSel({ kind: 'pin', id: pin.id }); onSelectPin?.(live); jumpTo(PS.pinToViewport(pin, Math.max(zoom, 1.25))); }} action={<Button kind="subtle" title="Open in worksheet" onClick={() => openFull(live)}>↗</Button>} del={`Remove pin ${pin.label}`} onDel={() => remove({ change: 'removePin', id: pin.id })} meta={`${ne?.text ? `${ne.text} · ` : ''}${PS.pageLabel(data.documents.find((d) => d.id === pin.docId), pin.page)}`} extra={PS.pinDescription(entries, pin, pinTargetById)} />
                      );
                    })}
                  </>
                )}
              </div>
            </>
          )}
        </aside>
        )}

        <div ref={wsRef} className="pid-workspace">
          <div ref={paneRef} className="pid-canvas-pane" style={{ flex: view === 'split' ? `0 0 ${(splitRatio * 100).toFixed(2)}%` : '1 1 auto' }}>
            {errMsg && <div className="message error pid-message" role="alert"><p>{errMsg}</p><Button kind="subtle" aria-label="Close message" onClick={() => setErrMsg('')}>✕</Button></div>}
            {!activeDoc ? (
              <div className="pid-empty-wrap"><div className="pid-empty-state"><h3>P&amp;ID PDF Studio</h3><p>Upload P&amp;ID PDFs to highlight PHA nodes, draw flow arrows and clouds, bookmark off-page tie-ins, and pin causes or consequences directly onto the drawing. Each drawing goes into the register in the Drawings tab.</p><Button kind="primary" onClick={() => void pickPdfs('add')}>+ Upload P&amp;ID PDF</Button></div></div>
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
                  onViewportSizeChange={(s) => { setVpSize(s); setVpReady(true); if (refitRef.current) { refitRef.current = false; setNeedsFit(true); } }} tool={tool} activeNodeId={nodeId || undefined}
                  activeColor={color} activeLinetype={linetype} dimOtherNodes={dimOthers}
                  markups={pageMarkups} quickLinks={pageLinks} pins={shownPins} selection={sel}
                  onSelectItem={setSel} onSelectNode={pickNode}
                  onClickQuickLink={(ql) => { setSel({ kind: 'quicklink', id: ql.id }); const t = PS.resolveQuickLink(data, ql.id); if (t) jumpTo(t); }}
                  onClickPin={(p) => { if (!p.id) return; const live = PS.livePin(entries, p); setSel({ kind: 'pin', id: p.id }); if (live.nodeId) pickNode(live.nodeId); onSelectPin?.(live); }}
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

            {selBar && (
              <div className="pid-selection-bar" role="region" aria-label="Selected item actions">
                {selBar.info}{selBar.act}
                <Button kind="danger" onClick={() => remove(selBar.del)}>Delete</Button>
                <Button kind="subtle" aria-label="Clear selection" onClick={() => setSel(null)}>✕</Button>
              </div>
            )}
          </div>

          {view === 'split' && (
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
      {removing && (
        <Dialog title={removing.title} primaryText={removing.edit.change === 'removeDocument' ? 'Remove' : 'Delete'} secondaryText="Cancel" onClose={() => setRemoving(null)} onSecondary={() => setRemoving(null)} onPrimary={() => { onEdit(removing.edit); setSel(null); setRemoving(null); }}>
          <p>{removing.goes}</p>
          <p><strong>What stays:</strong> {removing.stays}</p>
        </Dialog>
      )}
    </section>
  );
}
