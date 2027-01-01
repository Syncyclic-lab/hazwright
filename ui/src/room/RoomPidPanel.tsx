// Projector-ready Highlighted P&ID panel for Room view (full-screen or split-screen, A12).
// Loads the active node's P&ID PDF asset directly via `api.loadPidAsset`, renders the page
// onto a crisp canvas via pdfjs-dist, and draws all visible vector markups, node highlights,
// and PHA pins in a synchronized SVG overlay.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../study/api';
import type { RoomPidContext } from '../study/model';
import { linetypeDash, type NodeLinetype } from '../pid/pid-studio';
import { Button } from '../shared/ui';

GlobalWorkerOptions.workerSrc = workerUrl;

type Props = {
  context: RoomPidContext | undefined;
  compact?: boolean;
};

function base64ToBytes(b64: string): Uint8Array {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function RoomPidPanel({ context, compact }: Props) {
  const docs = context?.documents ?? [];
  const activeNodeId = context?.activeNodeId ?? '';

  // Auto-pick the document & page that carries markups or pins for the active node.
  const defaultTarget = useMemo(() => {
    if (!context || !docs.length) return { docId: '', page: 1 };
    const nodeMarkup = context.markups.find((m) => m.nodeId === activeNodeId && m.visible !== false);
    if (nodeMarkup) return { docId: nodeMarkup.docId, page: nodeMarkup.page };
    const nodePin = context.pins.find((p) => p.nodeId === activeNodeId);
    if (nodePin) return { docId: nodePin.docId, page: nodePin.page };
    return { docId: docs[0]!.id, page: 1 };
  }, [context, docs, activeNodeId]);

  const [docId, setDocId] = useState(defaultTarget.docId);
  const [page, setPage] = useState(defaultTarget.page);
  const [zoom, setZoom] = useState(1);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [pageDims, setPageDims] = useState<{ w: number; h: number }>({ w: 600, h: 400 });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<{ id: string; proxy: PDFDocumentProxy } | null>(null);

  const activeDoc = docs.find((d) => d.id === docId) ?? docs[0];

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const padX = parseFloat(style.paddingLeft || '0') + parseFloat(style.paddingRight || '0');
      const padY = parseFloat(style.paddingTop || '0') + parseFloat(style.paddingBottom || '0');
      const w = Math.max(0, Math.floor(el.clientWidth - padX - 4));
      const h = Math.max(0, Math.floor(el.clientHeight - padY - 4));
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeDoc?.id]);

  useEffect(() => {
    if (defaultTarget.docId) {
      setDocId(defaultTarget.docId);
      setPage(defaultTarget.page);
    }
  }, [defaultTarget.docId, defaultTarget.page]);

  useEffect(() => {
    let cancelled = false;
    const render = async () => {
      if (!activeDoc) return;
      setLoading(true);
      setLoadError('');
      try {
        let proxy: PDFDocumentProxy;
        if (pdfDocRef.current?.id === activeDoc.id) {
          proxy = pdfDocRef.current.proxy;
        } else {
          let bytes: Uint8Array | null = null;
          if (activeDoc.assetId) {
            bytes = await api.loadPidAsset(activeDoc.assetId);
          }
          if (!bytes && activeDoc.dataBase64) {
            bytes = base64ToBytes(activeDoc.dataBase64);
          }
          if (!bytes || bytes.length === 0) {
            if (!cancelled) {
              setLoadError('Drawing file is not embedded in this study yet.');
              setLoading(false);
            }
            return;
          }
          const task = getDocument({ data: bytes.slice() });
          proxy = await task.promise;
          if (cancelled) {
            void proxy.cleanup();
            return;
          }
          void pdfDocRef.current?.proxy.cleanup();
          pdfDocRef.current = { id: activeDoc.id, proxy };
        }
        const safePage = Math.max(1, Math.min(page, proxy.numPages));
        const pdfPage = await proxy.getPage(safePage);
        if (cancelled) return;
        const unitVp = pdfPage.getViewport({ scale: 1 });
        // Scale to fit both width and height of the stage at 100% (Task 11 / M2).
        const fitScale =
          stageSize.w > 40 && stageSize.h > 40
            ? Math.max(0.15, Math.min(stageSize.w / unitVp.width, stageSize.h / unitVp.height))
            : compact
              ? 0.85
              : 1.0;
        const displayScale = fitScale * zoom;
        const cssW = Math.max(1, Math.floor(unitVp.width * displayScale));
        const cssH = Math.max(1, Math.floor(unitVp.height * displayScale));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const viewport = pdfPage.getViewport({ scale: displayScale * dpr });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        setPageDims({ w: cssW, h: cssH });
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
      } catch (err) {
        if (!cancelled) setLoadError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void render();
    return () => {
      cancelled = true;
    };
  }, [activeDoc, page, zoom, compact, stageSize.w, stageSize.h]);

  useEffect(
    () => () => {
      void pdfDocRef.current?.proxy.cleanup();
      pdfDocRef.current = null;
    },
    [],
  );

  const visibleMarkups = useMemo(() => {
    if (!context || !activeDoc) return [];
    return context.markups.filter(
      (m) =>
        m.docId === activeDoc.id &&
        m.page === page &&
        m.visible !== false &&
        context.layers[m.layer] !== false,
    );
  }, [context, activeDoc, page]);

  const visiblePins = useMemo(() => {
    if (!context || !activeDoc) return [];
    return context.pins.filter((p) => p.docId === activeDoc.id && p.page === page);
  }, [context, activeDoc, page]);

  const pageCount = activeDoc?.pageCount ?? 1;

  return (
    <section className={compact ? 'room-pid-panel is-compact' : 'room-pid-panel'} aria-label="P&ID drawing">
      <div className="room-panel-head">
        <h2>
          P&amp;ID {context?.activeNodeName ? `· ${context.activeNodeName}` : ''}
        </h2>
        {activeDoc && (
          <div className="room-pid-controls">
            {docs.length > 1 && (
              <select
                aria-label="Choose P&ID drawing"
                value={activeDoc.id}
                onChange={(e) => {
                  setDocId(e.target.value);
                  setPage(1);
                }}
              >
                {docs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
            {pageCount > 1 && (
              <span className="pid-page-nav">
                <Button kind="subtle" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  ‹
                </Button>
                <span>
                  Page {page}/{pageCount}
                </span>
                <Button kind="subtle" disabled={page >= pageCount} onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>
                  ›
                </Button>
              </span>
            )}
            <span className="pid-zoom-nav">
              <Button kind="subtle" title="Zoom out P&ID" onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}>
                −
              </Button>
              <Button kind="subtle" title="Reset P&ID zoom" onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </Button>
              <Button kind="subtle" title="Zoom in P&ID" onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))}>
                +
              </Button>
            </span>
          </div>
        )}
      </div>

      {!activeDoc ? (
        <div className="room-pid-empty">
          <p className="none">No P&amp;ID PDF uploaded yet. Open P&amp;ID Studio on the scribe screen to attach and highlight drawings.</p>
          {context && context.drawings.length > 0 && (
            <div className="room-pid-register">
              <h3>Study Drawing Register</h3>
              <ul>
                {context.drawings.map((d, i) => (
                  <li key={i}>
                    <strong>{d.number}</strong> {d.title} {d.rev && <span>(Rev {d.rev})</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <div ref={stageRef} className="room-pid-stage">
          {loading && <div className="room-pid-status">Rendering P&amp;ID…</div>}
          {loadError && <div className="room-pid-status is-err">{loadError}</div>}
          <div className="room-pid-canvas-wrap" style={{ width: pageDims.w, height: pageDims.h }}>
            <canvas ref={canvasRef} />
            <svg
              className="room-pid-overlay"
              viewBox={`0 0 ${pageDims.w} ${pageDims.h}`}
              width={pageDims.w}
              height={pageDims.h}
              aria-label="P&ID markups and node highlights"
            >
              {visibleMarkups.map((m) => {
                const pts = m.points.map((pt) => `${pt.x * pageDims.w},${pt.y * pageDims.h}`).join(' ');
                const dash = linetypeDash(m.linetype as NodeLinetype | undefined);
                const isActiveNode = Boolean(m.nodeId && m.nodeId === activeNodeId);
                const sw = (m.strokeWidth ?? (m.kind === 'node-highlight' ? 10 : 3)) * zoom;
                if (m.kind === 'tag' || m.kind === 'callout') {
                  const p0 = m.points[0];
                  if (!p0) return null;
                  const x = p0.x * pageDims.w;
                  const y = p0.y * pageDims.h;
                  return (
                    <g key={m.id}>
                      {m.points.length >= 2 && (
                        <polyline points={pts} fill="none" stroke={m.color} strokeWidth={Math.max(2, sw * 0.5)} />
                      )}
                      <rect x={x - 4} y={y - 18} width={Math.max(54, (m.text?.length ?? 3) * 9 + 14)} height={22} rx={4} fill={m.color} opacity={0.92} />
                      <text x={x + 3} y={y - 3} fill="#fff" fontSize={13} fontWeight={700}>
                        {m.text || m.kind}
                      </text>
                    </g>
                  );
                }
                return (
                  <polyline
                    key={m.id}
                    points={pts}
                    fill="none"
                    stroke={m.color}
                    strokeWidth={isActiveNode ? sw * 1.25 : sw}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={dash}
                    opacity={m.kind === 'node-highlight' ? (isActiveNode ? 0.65 : 0.35) : 0.9}
                  />
                );
              })}
              {visiblePins.map((p) => {
                const cx = p.x * pageDims.w;
                const cy = p.y * pageDims.h;
                const isCurrent = p.scenarioId === context?.activeScenarioId;
                return (
                  <g key={p.id} className={isCurrent ? 'pid-pin is-current' : 'pid-pin'}>
                    {isCurrent && <circle cx={cx} cy={cy} r={18} fill="#2563eb" opacity={0.28} />}
                    <circle cx={cx} cy={cy} r={10} fill={isCurrent ? '#2563eb' : '#0f766e'} stroke="#fff" strokeWidth={2.5} />
                    <text x={cx + 14} y={cy + 5} fill="#0f172a" fontSize={13} fontWeight={700}>
                      {p.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      )}
    </section>
  );
}
