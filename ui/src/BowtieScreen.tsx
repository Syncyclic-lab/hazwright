// Sleek Interactive Bowtie Builder screen: left diagram & generator sidebar,
// center zoom/pan interactive SVG canvas, and right inspector drawer.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import {
  applyBowtieEdit,
  BARRIER_TYPE_LABELS,
  BARRIER_TYPE_SHORT,
  BARRIER_TYPES,
  bowtieFromLopa,
  bowtieFromScenario,
  bowtiesOf,
  createBlankDiagram,
  EFFECTIVENESS_COLORS,
  EFFECTIVENESS_LABELS,
  EFFECTIVENESS_VALUES,
  layoutBowtie,
  renderBowtieSvg,
  wrapText,
  type BarrierEffectiveness,
  type BarrierType,
  type BowtieBarrier,
  type BowtieData,
  type BowtieDiagram,
  type BowtieEdit,
  type BowtieSide,
  type LayoutBarrier,
} from './bowtie';
import { sheetsOf } from './lopa';
import type { Entries, Index } from './model';
import { Button } from './ui';
import './bowtie.scss';

export type BowtieScreenProps = {
  entries: Entries;
  index: Index;
  /** Optional controlled override; defaults to reading `setup:bowties` from `entries`. */
  data?: BowtieData;
  /** Persists updated BowtieData to the study (`setup:bowties`). */
  onSave: (next: BowtieData) => void;
  /** Optional custom SVG export handler (e.g., native save dialog); falls back to browser download. */
  onExportSvg?: (diagram: BowtieDiagram, svg: string) => void;
};

type Selection =
  | { kind: 'hazard' }
  | { kind: 'topEvent' }
  | { kind: 'threat'; id: string }
  | { kind: 'consequence'; id: string }
  | { kind: 'barrier'; side: BowtieSide; branchId: string; id: string }
  | null;

type ViewportTransform = { x: number; y: number; scale: number };

const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;
const clampScale = (s: number) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));

function downloadSvgFallback(diagram: BowtieDiagram, svg: string) {
  const safeName = (diagram.name.trim() || 'bowtie').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase();
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeName}.svg`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function BowtieScreen(props: BowtieScreenProps) {
  const { entries, index, onSave, onExportSvg } = props;
  const data = props.data ?? bowtiesOf(entries);

  const [selectedDiagramId, setSelectedDiagramId] = useState<string>(() => data.diagrams[0]?.id ?? '');
  const [selection, setSelection] = useState<Selection>(null);
  const [view, setView] = useState<ViewportTransform>({ x: 24, y: 24, scale: 0.9 });
  const [panning, setPanning] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const panOrigin = useRef<{ pointerX: number; pointerY: number; viewX: number; viewY: number; moved: boolean } | null>(
    null,
  );

  const currentDiagram = useMemo(
    () => data.diagrams.find((d) => d.id === selectedDiagramId) ?? data.diagrams[0] ?? null,
    [data.diagrams, selectedDiagramId],
  );

  const layout = useMemo(() => (currentDiagram ? layoutBowtie(currentDiagram) : null), [currentDiagram]);

  // All HAZOP causes and LOPA sheets available for 1-click Bowtie generation.
  const hazopCauses = useMemo(
    () =>
      index.nodes.flatMap((node) =>
        index.childrenOf(node.id).flatMap((deviation) =>
          index.childrenOf(deviation.id).map((cause) => ({
            id: cause.id,
            label: `${node.text || 'Node'} › ${deviation.text || 'Deviation'}: ${cause.text || '(no cause)'}`,
          })),
        ),
      ),
    [index],
  );

  const lopaSheets = useMemo(
    () =>
      sheetsOf(entries).map((sheet, i) => ({
        id: sheet.id,
        label: `LOPA-${String(i + 1).padStart(2, '0')}: ${sheet.text || '(untitled)'}`,
      })),
    [entries],
  );

  const dispatch = useCallback(
    (edit: BowtieEdit) => {
      onSave(applyBowtieEdit(data, edit));
    },
    [data, onSave],
  );

  const fitToView = useCallback(() => {
    if (!layout || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = 28;
    const scaleX = (rect.width - pad * 2) / layout.width;
    const scaleY = (rect.height - pad * 2) / layout.height;
    const scale = clampScale(Math.min(scaleX, scaleY, 1.15));
    const x = (rect.width - layout.width * scale) / 2;
    const y = (rect.height - layout.height * scale) / 2;
    setView({ x, y, scale });
  }, [layout]);

  // Auto-fit whenever the active diagram changes.
  useEffect(() => {
    fitToView();
  }, [currentDiagram?.id, fitToView]);

  const handleNewBlank = () => {
    const diagram = createBlankDiagram(`Bowtie ${data.diagrams.length + 1}`);
    onSave(applyBowtieEdit(data, { change: 'createDiagram', diagram }));
    setSelectedDiagramId(diagram.id);
    setSelection({ kind: 'hazard' });
  };

  const handleGenerateFromScenario = (scenarioId: string) => {
    if (!scenarioId) return;
    const diagram = bowtieFromScenario(entries, index, scenarioId);
    if (!diagram) return;
    onSave(applyBowtieEdit(data, { change: 'createDiagram', diagram }));
    setSelectedDiagramId(diagram.id);
    setSelection(null);
  };

  const handleGenerateFromLopa = (lopaId: string) => {
    if (!lopaId) return;
    const diagram = bowtieFromLopa(entries, index, lopaId);
    if (!diagram) return;
    onSave(applyBowtieEdit(data, { change: 'createDiagram', diagram }));
    setSelectedDiagramId(diagram.id);
    setSelection(null);
  };

  const handleExportSvg = () => {
    if (!currentDiagram) return;
    const svg = renderBowtieSvg(currentDiagram);
    if (onExportSvg) onExportSvg(currentDiagram, svg);
    else downloadSvgFallback(currentDiagram, svg);
  };

  const zoomBy = (factor: number) => {
    const el = viewportRef.current;
    if (!el) {
      setView((v) => ({ ...v, scale: clampScale(v.scale * factor) }));
      return;
    }
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    setView((v) => {
      const nextScale = clampScale(v.scale * factor);
      const ratio = nextScale / v.scale;
      return {
        scale: nextScale,
        x: cx - (cx - v.x) * ratio,
        y: cy - (cy - v.y) * ratio,
      };
    });
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    setView((v) => {
      const nextScale = clampScale(v.scale * factor);
      const ratio = nextScale / v.scale;
      return {
        scale: nextScale,
        x: px - (px - v.x) * ratio,
        y: py - (py - v.y) * ratio,
      };
    });
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest('.bw-node-interactive, .bw-inline-add, .bw-inline-add-barrier')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panOrigin.current = { pointerX: e.clientX, pointerY: e.clientY, viewX: view.x, viewY: view.y, moved: false };
    setPanning(true);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!panOrigin.current) return;
    const dx = e.clientX - panOrigin.current.pointerX;
    const dy = e.clientY - panOrigin.current.pointerY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) panOrigin.current.moved = true;
    setView((v) => ({ ...v, x: panOrigin.current!.viewX + dx, y: panOrigin.current!.viewY + dy }));
  };

  const handlePointerUp = () => {
    if (panOrigin.current && !panOrigin.current.moved) {
      setSelection(null);
    }
    panOrigin.current = null;
    setPanning(false);
  };

  // Inline canvas additions
  const handleAddThreat = () => {
    if (!currentDiagram) return;
    const id = crypto.randomUUID();
    dispatch({ change: 'addThreat', diagramId: currentDiagram.id, threat: { id, title: 'New threat' } });
    setSelection({ kind: 'threat', id });
  };

  const handleAddConsequence = () => {
    if (!currentDiagram) return;
    const id = crypto.randomUUID();
    dispatch({
      change: 'addConsequence',
      diagramId: currentDiagram.id,
      consequence: { id, title: 'New consequence' },
    });
    setSelection({ kind: 'consequence', id });
  };

  const handleAddBarrier = (side: BowtieSide, branchId: string) => {
    if (!currentDiagram) return;
    const id = crypto.randomUUID();
    dispatch({
      change: 'addBarrier',
      diagramId: currentDiagram.id,
      side,
      branchId,
      barrier: {
        id,
        title: side === 'preventive' ? 'Preventive barrier' : 'Mitigative barrier',
        barrierType: side === 'preventive' ? 'engineered' : 'mitigation',
      },
    });
    setSelection({ kind: 'barrier', side, branchId, id });
  };

  return (
    <div className="bowtie-screen">
      {/* Left sidebar */}
      <aside className="bowtie-sidebar" aria-label="Bowtie diagrams">
        <div className="bowtie-sidebar-actions">
          <Button kind="primary" onClick={handleNewBlank}>
            + New blank Bowtie
          </Button>

          <label className="bowtie-gen-field">
            Generate from HAZOP cause
            <select
              aria-label="Generate from HAZOP cause"
              value=""
              disabled={!hazopCauses.length}
              onChange={(e) => handleGenerateFromScenario(e.target.value)}
            >
              <option value="">
                {hazopCauses.length ? 'Generate from HAZOP cause…' : 'No HAZOP causes yet'}
              </option>
              {hazopCauses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          <label className="bowtie-gen-field">
            Generate from LOPA sheet
            <select
              aria-label="Generate from LOPA sheet"
              value=""
              disabled={!lopaSheets.length}
              onChange={(e) => handleGenerateFromLopa(e.target.value)}
            >
              <option value="">{lopaSheets.length ? 'Generate from LOPA sheet…' : 'No LOPA sheets yet'}</option>
              {lopaSheets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="bowtie-sidebar-heading">
          <span>Diagrams</span>
          <span>{data.diagrams.length}</span>
        </div>

        <div className="bowtie-list">
          {data.diagrams.length === 0 ? (
            <p className="bowtie-empty-list">
              Create a blank Bowtie or generate one in a click from any HAZOP cause or LOPA sheet.
            </p>
          ) : (
            data.diagrams.map((diagram) => {
              const barrierCount =
                diagram.threats.reduce((sum, t) => sum + t.barriers.length, 0) +
                diagram.consequences.reduce((sum, c) => sum + c.barriers.length, 0);
              return (
                <button
                  key={diagram.id}
                  type="button"
                  className="bowtie-list-item"
                  aria-current={diagram.id === currentDiagram?.id || undefined}
                  onClick={() => {
                    setSelectedDiagramId(diagram.id);
                    setSelection(null);
                  }}
                >
                  <strong>{diagram.name || 'Untitled Bowtie'}</strong>
                  <small>
                    {diagram.threats.length} threat{diagram.threats.length === 1 ? '' : 's'} · {barrierCount} barrier
                    {barrierCount === 1 ? '' : 's'} · {diagram.consequences.length} conseq.
                  </small>
                </button>
              );
            })
          )}
        </div>

        <div className="bowtie-sidebar-footer">
          <Button disabled={!currentDiagram} onClick={handleExportSvg}>
            Export SVG
          </Button>
        </div>
      </aside>

      {/* Center interactive SVG canvas */}
      <main className="bowtie-stage" aria-label="Bowtie canvas">
        {currentDiagram && layout ? (
          <>
            <div className="bowtie-toolbar">
              <input
                type="text"
                className="bowtie-title-input"
                aria-label="Bowtie diagram name"
                value={currentDiagram.name}
                onChange={(e) =>
                  dispatch({ change: 'renameDiagram', diagramId: currentDiagram.id, name: e.target.value })
                }
              />
              <div className="bowtie-zoom-controls">
                <Button aria-label="Zoom out" onClick={() => zoomBy(1 / 1.15)}>
                  −
                </Button>
                <span className="bowtie-zoom-readout">{Math.round(view.scale * 100)}%</span>
                <Button aria-label="Zoom in" onClick={() => zoomBy(1.15)}>
                  +
                </Button>
                <Button onClick={fitToView}>Fit</Button>
              </div>
            </div>

            <div
              ref={viewportRef}
              className={`bowtie-viewport${panning ? ' is-panning' : ''}`}
              onWheel={handleWheel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              <svg aria-label={`Bowtie diagram: ${currentDiagram.name}`}>
                <defs>
                  <pattern
                    id="bw-ui-hazard-stripes"
                    width="14"
                    height="14"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <rect width="14" height="14" fill="#facc15" />
                    <rect width="7" height="14" fill="#18212d" />
                  </pattern>
                  <radialGradient id="bw-ui-top-grad" cx="35%" cy="30%" r="70%">
                    <stop offset="0%" stopColor="#fb923c" />
                    <stop offset="55%" stopColor="#ea580c" />
                    <stop offset="100%" stopColor="#b91c1c" />
                  </radialGradient>
                  <filter id="bw-ui-shadow" x="-8%" y="-8%" width="116%" height="124%">
                    <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="#18212d" floodOpacity="0.1" />
                  </filter>
                </defs>

                <g transform={`translate(${view.x}, ${view.y}) scale(${view.scale})`}>
                  {/* Connectors */}
                  <g>
                    {layout.connectors.map((c) => (
                      <path
                        key={c.id}
                        d={c.d}
                        fill="none"
                        stroke={c.kind === 'hazard-to-top' ? '#92400e' : '#94a3b8'}
                        strokeWidth={2}
                        strokeDasharray={c.kind === 'hazard-to-top' ? '5 4' : undefined}
                      />
                    ))}
                  </g>

                  {/* Left wing: Threats + Preventive Barriers */}
                  {layout.threats.map((t) => {
                    const isSelected = selection?.kind === 'threat' && selection.id === t.id;
                    const lines = wrapText(t.threat.title || 'Threat', 23, 2);
                    const freq = t.threat.frequency?.trim();
                    return (
                      <g key={t.id}>
                        <g
                          className={`bw-node-interactive${isSelected ? ' is-selected' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelection({ kind: 'threat', id: t.id });
                          }}
                        >
                          <rect
                            x={t.x}
                            y={t.y}
                            width={t.width}
                            height={t.height}
                            rx={8}
                            fill="#eff6ff"
                            stroke="#2563eb"
                            strokeWidth={1.5}
                            filter="url(#bw-ui-shadow)"
                          />
                          <text x={t.x + 12} y={t.y + 18} fontSize={9} fontWeight={700} letterSpacing={0.6} fill="#1d4ed8">
                            THREAT
                          </text>
                          {freq && (
                            <text x={t.x + t.width - 10} y={t.y + 18} textAnchor="end" fontSize={9.5} fontWeight={600} fill="#1e40af">
                              {wrapText(freq, 16, 1)[0]}
                            </text>
                          )}
                          {lines.map((line, i) => (
                            <text key={i} x={t.x + 12} y={t.y + 38 + i * 16} fontSize={12} fontWeight={600} fill="#18212d">
                              {line}
                            </text>
                          ))}
                        </g>

                        {t.barriers.map((b) => (
                          <BarrierNodeSvg
                            key={b.id}
                            node={b}
                            selected={selection?.kind === 'barrier' && selection.id === b.id}
                            onSelect={() => setSelection({ kind: 'barrier', side: 'preventive', branchId: t.id, id: b.id })}
                          />
                        ))}

                        {/* Inline + Add Preventive Barrier button */}
                        <g
                          className="bw-inline-add-barrier"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAddBarrier('preventive', t.id);
                          }}
                        >
                          <title>Add preventive barrier</title>
                          <circle cx={t.addBarrierPos.x} cy={t.addBarrierPos.y} r={11} />
                          <text x={t.addBarrierPos.x} y={t.addBarrierPos.y + 5} textAnchor="middle">
                            +
                          </text>
                        </g>
                      </g>
                    );
                  })}

                  {/* Right wing: Mitigative Barriers + Consequences */}
                  {layout.consequences.map((c) => {
                    const isSelected = selection?.kind === 'consequence' && selection.id === c.id;
                    const lines = wrapText(c.consequence.title || 'Consequence', 23, 2);
                    const sev = c.consequence.severity?.trim();
                    const accent = c.consequence.riskColor?.trim() || '#be123c';
                    return (
                      <g key={c.id}>
                        {c.barriers.map((b) => (
                          <BarrierNodeSvg
                            key={b.id}
                            node={b}
                            selected={selection?.kind === 'barrier' && selection.id === b.id}
                            onSelect={() =>
                              setSelection({ kind: 'barrier', side: 'mitigative', branchId: c.id, id: b.id })
                            }
                          />
                        ))}

                        {/* Inline + Add Mitigative Barrier button */}
                        <g
                          className="bw-inline-add-barrier"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAddBarrier('mitigative', c.id);
                          }}
                        >
                          <title>Add mitigative barrier</title>
                          <circle cx={c.addBarrierPos.x} cy={c.addBarrierPos.y} r={11} />
                          <text x={c.addBarrierPos.x} y={c.addBarrierPos.y + 5} textAnchor="middle">
                            +
                          </text>
                        </g>

                        <g
                          className={`bw-node-interactive${isSelected ? ' is-selected' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelection({ kind: 'consequence', id: c.id });
                          }}
                        >
                          <rect
                            x={c.x}
                            y={c.y}
                            width={c.width}
                            height={c.height}
                            rx={8}
                            fill="#fff1f2"
                            stroke={accent}
                            strokeWidth={1.5}
                            filter="url(#bw-ui-shadow)"
                          />
                          <rect x={c.x + c.width - 7} y={c.y} width={7} height={c.height} rx={3} fill={accent} />
                          <text x={c.x + 12} y={c.y + 18} fontSize={9} fontWeight={700} letterSpacing={0.6} fill="#9f1239">
                            CONSEQUENCE
                          </text>
                          {sev && (
                            <text x={c.x + c.width - 14} y={c.y + 18} textAnchor="end" fontSize={9.5} fontWeight={600} fill="#881337">
                              {wrapText(sev, 16, 1)[0]}
                            </text>
                          )}
                          {lines.map((line, i) => (
                            <text key={i} x={c.x + 12} y={c.y + 38 + i * 16} fontSize={12} fontWeight={600} fill="#18212d">
                              {line}
                            </text>
                          ))}
                        </g>
                      </g>
                    );
                  })}

                  {/* Inline + Add Threat affordance */}
                  <g
                    className="bw-inline-add"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleAddThreat();
                    }}
                  >
                    <rect
                      x={layout.addThreatPos.x - 64}
                      y={layout.addThreatPos.y - 14}
                      width={128}
                      height={28}
                      rx={14}
                    />
                    <text x={layout.addThreatPos.x} y={layout.addThreatPos.y + 4} textAnchor="middle">
                      + Add Threat
                    </text>
                  </g>

                  {/* Inline + Add Consequence affordance */}
                  <g
                    className="bw-inline-add"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleAddConsequence();
                    }}
                  >
                    <rect
                      x={layout.addConsequencePos.x - 76}
                      y={layout.addConsequencePos.y - 14}
                      width={152}
                      height={28}
                      rx={14}
                    />
                    <text x={layout.addConsequencePos.x} y={layout.addConsequencePos.y + 4} textAnchor="middle">
                      + Add Consequence
                    </text>
                  </g>

                  {/* Top-center Hazard box */}
                  <g
                    className={`bw-node-interactive${selection?.kind === 'hazard' ? ' is-selected' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelection({ kind: 'hazard' });
                    }}
                  >
                    <rect
                      x={layout.hazard.x}
                      y={layout.hazard.y}
                      width={layout.hazard.width}
                      height={layout.hazard.height}
                      rx={8}
                      fill="#fffbeb"
                      stroke="#18212d"
                      strokeWidth={1.75}
                      filter="url(#bw-ui-shadow)"
                    />
                    <rect
                      x={layout.hazard.x + 1}
                      y={layout.hazard.y + 1}
                      width={layout.hazard.width - 2}
                      height={20}
                      rx={7}
                      fill="url(#bw-ui-hazard-stripes)"
                    />
                    <rect
                      x={layout.hazard.x + 1}
                      y={layout.hazard.y + 14}
                      width={layout.hazard.width - 2}
                      height={7}
                      fill="url(#bw-ui-hazard-stripes)"
                    />
                    <rect
                      x={layout.hazard.x + layout.hazard.width / 2 - 34}
                      y={layout.hazard.y + 4}
                      width={68}
                      height={14}
                      rx={3}
                      fill="#18212d"
                    />
                    <text
                      x={layout.hazard.x + layout.hazard.width / 2}
                      y={layout.hazard.y + 14}
                      textAnchor="middle"
                      fontSize={9}
                      fontWeight={700}
                      letterSpacing={0.8}
                      fill="#facc15"
                    >
                      HAZARD
                    </text>
                    {wrapText(layout.hazard.title || 'Hazard', 26, 2).map((line, i) => (
                      <text
                        key={i}
                        x={layout.hazard.x + layout.hazard.width / 2}
                        y={layout.hazard.y + 44 + i * 16}
                        textAnchor="middle"
                        fontSize={13}
                        fontWeight={700}
                        fill="#18212d"
                      >
                        {line}
                      </text>
                    ))}
                  </g>

                  {/* Center Top Event knot */}
                  <g
                    className={`bw-node-interactive${selection?.kind === 'topEvent' ? ' is-selected' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelection({ kind: 'topEvent' });
                    }}
                  >
                    <circle
                      cx={layout.topEvent.cx}
                      cy={layout.topEvent.cy}
                      r={layout.topEvent.r}
                      fill="url(#bw-ui-top-grad)"
                      stroke="#9a3412"
                      strokeWidth={2.5}
                      filter="url(#bw-ui-shadow)"
                    />
                    <text
                      x={layout.topEvent.cx}
                      y={layout.topEvent.cy - 28}
                      textAnchor="middle"
                      fontSize={9}
                      fontWeight={700}
                      letterSpacing={0.8}
                      fill="#ffedd5"
                    >
                      TOP EVENT
                    </text>
                    {(() => {
                      const lines = wrapText(layout.topEvent.title || 'Top Event', 14, 3);
                      const startY = layout.topEvent.cy - ((lines.length - 1) * 15) / 2 + 8;
                      return lines.map((line, i) => (
                        <text
                          key={i}
                          x={layout.topEvent.cx}
                          y={startY + i * 15}
                          textAnchor="middle"
                          fontSize={12}
                          fontWeight={700}
                          fill="#ffffff"
                        >
                          {line}
                        </text>
                      ));
                    })()}
                  </g>
                </g>
              </svg>
            </div>
          </>
        ) : (
          <div className="bowtie-empty-stage">
            <h2>Bowtie Risk Visualizer</h2>
            <p>
              Map Hazards, Top Events, Threats, Preventive &amp; Mitigative Barriers, Degradation Factors, and
              Consequences. Start from a blank canvas or generate one from any HAZOP cause or LOPA sheet.
            </p>
            <Button kind="primary" onClick={handleNewBlank}>
              + New blank Bowtie
            </Button>
          </div>
        )}
      </main>

      {/* Right inspector drawer */}
      <aside className="bowtie-inspector" aria-label="Bowtie inspector">
        {currentDiagram ? (
          <BowtieInspector
            diagram={currentDiagram}
            selection={selection}
            dispatch={dispatch}
            onSelect={setSelection}
            onDeleteDiagram={() => {
              const remaining = data.diagrams.filter((d) => d.id !== currentDiagram.id);
              dispatch({ change: 'deleteDiagram', diagramId: currentDiagram.id });
              setSelectedDiagramId(remaining[0]?.id ?? '');
              setSelection(null);
            }}
            onAddThreat={handleAddThreat}
            onAddConsequence={handleAddConsequence}
            onAddBarrier={handleAddBarrier}
          />
        ) : (
          <div className="bowtie-inspector-header">
            <h3>Inspector</h3>
            <span className="bowtie-badge">No diagram</span>
          </div>
        )}
      </aside>
    </div>
  );
}

// ---- Interactive Barrier SVG Card ----

function BarrierNodeSvg({
  node,
  selected,
  onSelect,
}: {
  node: LayoutBarrier;
  selected: boolean;
  onSelect: () => void;
}) {
  const eff = EFFECTIVENESS_COLORS[node.barrier.effectiveness];
  const typeTag = BARRIER_TYPE_SHORT[node.barrier.barrierType];
  const titleLines = wrapText(node.barrier.title || 'Barrier', 20, 2);
  const metaParts: string[] = [];
  if (node.barrier.pfd?.trim()) metaParts.push(`PFD ${node.barrier.pfd.trim()}`);
  if (node.barrier.owner.trim()) metaParts.push(node.barrier.owner.trim());
  const metaText = metaParts.join(' · ');
  const dfCount = node.barrier.degradationFactors.length;

  return (
    <g
      className={`bw-node-interactive${selected ? ' is-selected' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx={7}
        fill="#ffffff"
        stroke="#cbd5e1"
        strokeWidth={1.25}
        filter="url(#bw-ui-shadow)"
      />
      <rect x={node.x} y={node.y} width={6} height={node.height} rx={3} fill={eff.fill} />
      <rect x={node.x + 12} y={node.y + 8} width={36} height={16} rx={4} fill="#eef2f6" />
      <text x={node.x + 30} y={node.y + 19} textAnchor="middle" fontSize={9} fontWeight={700} fill="#334155">
        {typeTag}
      </text>
      <rect x={node.x + 54} y={node.y + 8} width={68} height={16} rx={8} fill={eff.tint} />
      <text x={node.x + 88} y={node.y + 19} textAnchor="middle" fontSize={9} fontWeight={600} fill={eff.ink}>
        {EFFECTIVENESS_LABELS[node.barrier.effectiveness]}
      </text>
      {dfCount > 0 && (
        <>
          <rect
            x={node.x + node.width - 36}
            y={node.y + 8}
            width={28}
            height={16}
            rx={8}
            fill="#fef3c7"
            stroke="#f59e0b"
            strokeWidth={0.75}
          />
          <text
            x={node.x + node.width - 22}
            y={node.y + 19}
            textAnchor="middle"
            fontSize={9}
            fontWeight={700}
            fill="#92400e"
          >
            DF {dfCount}
          </text>
        </>
      )}
      {titleLines.map((line, i) => (
        <text key={i} x={node.x + 14} y={node.y + 40 + i * 15} fontSize={11.5} fontWeight={600} fill="#18212d">
          {line}
        </text>
      ))}
      {metaText && (
        <text x={node.x + 14} y={node.y + node.height - 10} fontSize={9.5} fill="#4a5567">
          {wrapText(metaText, 26, 1)[0]}
        </text>
      )}
    </g>
  );
}

// ---- Right Inspector Drawer ----

type InspectorProps = {
  diagram: BowtieDiagram;
  selection: Selection;
  dispatch: (edit: BowtieEdit) => void;
  onSelect: (sel: Selection) => void;
  onDeleteDiagram: () => void;
  onAddThreat: () => void;
  onAddConsequence: () => void;
  onAddBarrier: (side: BowtieSide, branchId: string) => void;
};

function BowtieInspector({
  diagram,
  selection,
  dispatch,
  onSelect,
  onDeleteDiagram,
  onAddThreat,
  onAddConsequence,
  onAddBarrier,
}: InspectorProps) {
  if (selection?.kind === 'hazard') {
    return (
      <>
        <div className="bowtie-inspector-header">
          <h3>Hazard</h3>
          <span className="bowtie-badge">Top Center</span>
        </div>
        <div className="bowtie-field">
          <label htmlFor="bw-hazard-title">Hazard title</label>
          <input
            id="bw-hazard-title"
            type="text"
            value={diagram.hazard.title}
            onChange={(e) => dispatch({ change: 'setHazard', diagramId: diagram.id, title: e.target.value })}
          />
        </div>
        <div className="bowtie-field">
          <label htmlFor="bw-hazard-desc">Description / energy source</label>
          <textarea
            id="bw-hazard-desc"
            value={diagram.hazard.description}
            onChange={(e) => dispatch({ change: 'setHazard', diagramId: diagram.id, description: e.target.value })}
          />
        </div>
      </>
    );
  }

  if (selection?.kind === 'topEvent') {
    return (
      <>
        <div className="bowtie-inspector-header">
          <h3>Top Event</h3>
          <span className="bowtie-badge">Center Knot</span>
        </div>
        <div className="bowtie-field">
          <label htmlFor="bw-top-title">Top event title</label>
          <input
            id="bw-top-title"
            type="text"
            value={diagram.topEvent.title}
            onChange={(e) => dispatch({ change: 'setTopEvent', diagramId: diagram.id, title: e.target.value })}
          />
        </div>
        <div className="bowtie-field">
          <label htmlFor="bw-top-desc">Description / loss of control</label>
          <textarea
            id="bw-top-desc"
            value={diagram.topEvent.description}
            onChange={(e) => dispatch({ change: 'setTopEvent', diagramId: diagram.id, description: e.target.value })}
          />
        </div>
      </>
    );
  }

  if (selection?.kind === 'threat') {
    const threatIdx = diagram.threats.findIndex((t) => t.id === selection.id);
    const threat = diagram.threats[threatIdx];
    if (threat) {
      return (
        <>
          <div className="bowtie-inspector-header">
            <h3>Threat</h3>
            <span className="bowtie-badge">Left Side</span>
          </div>
          <div className="bowtie-field">
            <label htmlFor="bw-threat-title">Threat title</label>
            <textarea
              id="bw-threat-title"
              value={threat.title}
              onChange={(e) =>
                dispatch({
                  change: 'updateThreat',
                  diagramId: diagram.id,
                  threatId: threat.id,
                  patch: { title: e.target.value },
                })
              }
            />
          </div>
          <div className="bowtie-field">
            <label htmlFor="bw-threat-freq">Initiating frequency (optional)</label>
            <input
              id="bw-threat-freq"
              type="text"
              placeholder="e.g. 0.1 /yr"
              value={threat.frequency ?? ''}
              onChange={(e) =>
                dispatch({
                  change: 'updateThreat',
                  diagramId: diagram.id,
                  threatId: threat.id,
                  patch: { frequency: e.target.value },
                })
              }
            />
          </div>
          <div className="bowtie-inspector-actions">
            <Button kind="primary" onClick={() => onAddBarrier('preventive', threat.id)}>
              + Add Barrier
            </Button>
            <Button
              disabled={threatIdx <= 0}
              onClick={() => dispatch({ change: 'reorderThreat', diagramId: diagram.id, threatId: threat.id, by: -1 })}
            >
              ↑ Up
            </Button>
            <Button
              disabled={threatIdx >= diagram.threats.length - 1}
              onClick={() => dispatch({ change: 'reorderThreat', diagramId: diagram.id, threatId: threat.id, by: 1 })}
            >
              ↓ Down
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                dispatch({ change: 'removeThreat', diagramId: diagram.id, threatId: threat.id });
                onSelect(null);
              }}
            >
              Delete Threat
            </Button>
          </div>
        </>
      );
    }
  }

  if (selection?.kind === 'consequence') {
    const conseqIdx = diagram.consequences.findIndex((c) => c.id === selection.id);
    const conseq = diagram.consequences[conseqIdx];
    if (conseq) {
      return (
        <>
          <div className="bowtie-inspector-header">
            <h3>Consequence</h3>
            <span className="bowtie-badge">Right Side</span>
          </div>
          <div className="bowtie-field">
            <label htmlFor="bw-conseq-title">Consequence title</label>
            <textarea
              id="bw-conseq-title"
              value={conseq.title}
              onChange={(e) =>
                dispatch({
                  change: 'updateConsequence',
                  diagramId: diagram.id,
                  consequenceId: conseq.id,
                  patch: { title: e.target.value },
                })
              }
            />
          </div>
          <div className="bowtie-field">
            <label htmlFor="bw-conseq-sev">Severity (optional)</label>
            <input
              id="bw-conseq-sev"
              type="text"
              placeholder="e.g. 4 Major"
              value={conseq.severity ?? ''}
              onChange={(e) =>
                dispatch({
                  change: 'updateConsequence',
                  diagramId: diagram.id,
                  consequenceId: conseq.id,
                  patch: { severity: e.target.value },
                })
              }
            />
          </div>
          <div className="bowtie-field">
            <label htmlFor="bw-conseq-color">Risk accent color</label>
            <div className="bowtie-color-row">
              <input
                id="bw-conseq-color"
                type="color"
                value={conseq.riskColor || '#be123c'}
                onChange={(e) =>
                  dispatch({
                    change: 'updateConsequence',
                    diagramId: diagram.id,
                    consequenceId: conseq.id,
                    patch: { riskColor: e.target.value },
                  })
                }
              />
              <input
                type="text"
                aria-label="Risk color hex"
                value={conseq.riskColor ?? ''}
                placeholder="#be123c"
                onChange={(e) =>
                  dispatch({
                    change: 'updateConsequence',
                    diagramId: diagram.id,
                    consequenceId: conseq.id,
                    patch: { riskColor: e.target.value },
                  })
                }
              />
            </div>
          </div>
          <div className="bowtie-inspector-actions">
            <Button kind="primary" onClick={() => onAddBarrier('mitigative', conseq.id)}>
              + Add Barrier
            </Button>
            <Button
              disabled={conseqIdx <= 0}
              onClick={() =>
                dispatch({ change: 'reorderConsequence', diagramId: diagram.id, consequenceId: conseq.id, by: -1 })
              }
            >
              ↑ Up
            </Button>
            <Button
              disabled={conseqIdx >= diagram.consequences.length - 1}
              onClick={() =>
                dispatch({ change: 'reorderConsequence', diagramId: diagram.id, consequenceId: conseq.id, by: 1 })
              }
            >
              ↓ Down
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                dispatch({ change: 'removeConsequence', diagramId: diagram.id, consequenceId: conseq.id });
                onSelect(null);
              }}
            >
              Delete Consequence
            </Button>
          </div>
        </>
      );
    }
  }

  if (selection?.kind === 'barrier') {
    const branch =
      selection.side === 'preventive'
        ? diagram.threats.find((t) => t.id === selection.branchId)
        : diagram.consequences.find((c) => c.id === selection.branchId);
    const barrierIdx = branch ? branch.barriers.findIndex((b) => b.id === selection.id) : -1;
    const barrier: BowtieBarrier | undefined = branch?.barriers[barrierIdx];

    if (branch && barrier) {
      const update = (patch: Partial<Omit<BowtieBarrier, 'id' | 'degradationFactors'>>) =>
        dispatch({
          change: 'updateBarrier',
          diagramId: diagram.id,
          side: selection.side,
          branchId: selection.branchId,
          barrierId: barrier.id,
          patch,
        });

      return (
        <>
          <div className="bowtie-inspector-header">
            <h3>{selection.side === 'preventive' ? 'Preventive Barrier' : 'Mitigative Barrier'}</h3>
            <span className="bowtie-badge">{BARRIER_TYPE_SHORT[barrier.barrierType]}</span>
          </div>

          <div className="bowtie-field">
            <label htmlFor="bw-barrier-title">Barrier title</label>
            <textarea
              id="bw-barrier-title"
              value={barrier.title}
              onChange={(e) => update({ title: e.target.value })}
            />
          </div>

          <div className="bowtie-field">
            <label htmlFor="bw-barrier-type">Barrier type</label>
            <select
              id="bw-barrier-type"
              value={barrier.barrierType}
              onChange={(e) => update({ barrierType: e.target.value as BarrierType })}
            >
              {BARRIER_TYPES.map((bt) => (
                <option key={bt} value={bt}>
                  {BARRIER_TYPE_LABELS[bt]}
                </option>
              ))}
            </select>
          </div>

          <div className="bowtie-field">
            <label>Effectiveness</label>
            <div className="bowtie-eff-group" role="group" aria-label="Barrier effectiveness">
              {EFFECTIVENESS_VALUES.map((eff: BarrierEffectiveness) => (
                <button
                  key={eff}
                  type="button"
                  className={`bowtie-eff-pill eff-${eff}${barrier.effectiveness === eff ? ' is-active' : ''}`}
                  onClick={() => update({ effectiveness: eff })}
                >
                  <span className="bowtie-dot" style={{ background: EFFECTIVENESS_COLORS[eff].fill }} />
                  {EFFECTIVENESS_LABELS[eff]}
                </button>
              ))}
            </div>
          </div>

          <div className="bowtie-row">
            <div className="bowtie-field">
              <label htmlFor="bw-barrier-pfd">PFD (optional)</label>
              <input
                id="bw-barrier-pfd"
                type="text"
                placeholder="e.g. 0.01"
                value={barrier.pfd ?? ''}
                onChange={(e) => update({ pfd: e.target.value })}
              />
            </div>
            <div className="bowtie-field">
              <label htmlFor="bw-barrier-owner">Owner</label>
              <input
                id="bw-barrier-owner"
                type="text"
                placeholder="Role / team"
                value={barrier.owner}
                onChange={(e) => update({ owner: e.target.value })}
              />
            </div>
          </div>

          {/* Degradation factors & controls */}
          <div className="bowtie-section">
            <div className="bowtie-section-head">
              <h4>Degradation Factors ({barrier.degradationFactors.length})</h4>
              <Button
                kind="subtle"
                onClick={() =>
                  dispatch({
                    change: 'addDegradationFactor',
                    diagramId: diagram.id,
                    side: selection.side,
                    branchId: selection.branchId,
                    barrierId: barrier.id,
                    factor: '',
                  })
                }
              >
                + Add
              </Button>
            </div>

            {barrier.degradationFactors.map((df) => (
              <div key={df.id} className="bowtie-df-card">
                <div className="bowtie-df-row">
                  <input
                    type="text"
                    aria-label="Degradation factor"
                    placeholder="What could defeat this barrier?"
                    value={df.factor}
                    onChange={(e) =>
                      dispatch({
                        change: 'updateDegradationFactor',
                        diagramId: diagram.id,
                        side: selection.side,
                        branchId: selection.branchId,
                        barrierId: barrier.id,
                        factorId: df.id,
                        factor: e.target.value,
                      })
                    }
                  />
                  <Button
                    kind="danger"
                    aria-label="Remove degradation factor"
                    onClick={() =>
                      dispatch({
                        change: 'removeDegradationFactor',
                        diagramId: diagram.id,
                        side: selection.side,
                        branchId: selection.branchId,
                        barrierId: barrier.id,
                        factorId: df.id,
                      })
                    }
                  >
                    ✕
                  </Button>
                </div>

                <div className="bowtie-df-controls">
                  {df.controls.map((ctrl, ci) => (
                    <div key={ci} className="bowtie-df-row">
                      <input
                        type="text"
                        aria-label="Degradation control"
                        placeholder="Control keeping barrier healthy"
                        value={ctrl}
                        onChange={(e) =>
                          dispatch({
                            change: 'updateDegradationControl',
                            diagramId: diagram.id,
                            side: selection.side,
                            branchId: selection.branchId,
                            barrierId: barrier.id,
                            factorId: df.id,
                            controlIndex: ci,
                            control: e.target.value,
                          })
                        }
                      />
                      <Button
                        kind="subtle"
                        aria-label="Remove control"
                        onClick={() =>
                          dispatch({
                            change: 'removeDegradationControl',
                            diagramId: diagram.id,
                            side: selection.side,
                            branchId: selection.branchId,
                            barrierId: barrier.id,
                            factorId: df.id,
                            controlIndex: ci,
                          })
                        }
                      >
                        ✕
                      </Button>
                    </div>
                  ))}
                  <Button
                    kind="subtle"
                    onClick={() =>
                      dispatch({
                        change: 'addDegradationControl',
                        diagramId: diagram.id,
                        side: selection.side,
                        branchId: selection.branchId,
                        barrierId: barrier.id,
                        factorId: df.id,
                        control: '',
                      })
                    }
                  >
                    + Add control
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="bowtie-inspector-actions">
            <Button
              disabled={barrierIdx <= 0}
              onClick={() =>
                dispatch({
                  change: 'reorderBarrier',
                  diagramId: diagram.id,
                  side: selection.side,
                  branchId: selection.branchId,
                  barrierId: barrier.id,
                  by: -1,
                })
              }
            >
              ← Left
            </Button>
            <Button
              disabled={barrierIdx >= branch.barriers.length - 1}
              onClick={() =>
                dispatch({
                  change: 'reorderBarrier',
                  diagramId: diagram.id,
                  side: selection.side,
                  branchId: selection.branchId,
                  barrierId: barrier.id,
                  by: 1,
                })
              }
            >
              Right →
            </Button>
            <Button
              kind="danger"
              onClick={() => {
                dispatch({
                  change: 'removeBarrier',
                  diagramId: diagram.id,
                  side: selection.side,
                  branchId: selection.branchId,
                  barrierId: barrier.id,
                });
                onSelect(null);
              }}
            >
              Delete Barrier
            </Button>
          </div>
        </>
      );
    }
  }

  // Default overview inspector
  const totalBarriers =
    diagram.threats.reduce((s, t) => s + t.barriers.length, 0) +
    diagram.consequences.reduce((s, c) => s + c.barriers.length, 0);
  const totalDFs =
    diagram.threats.reduce((s, t) => s + t.barriers.reduce((bs, b) => bs + b.degradationFactors.length, 0), 0) +
    diagram.consequences.reduce((s, c) => s + c.barriers.reduce((bs, b) => bs + b.degradationFactors.length, 0), 0);

  return (
    <>
      <div className="bowtie-inspector-header">
        <h3>Diagram Overview</h3>
        <span className="bowtie-badge">Bowtie</span>
      </div>

      <div className="bowtie-field">
        <label htmlFor="bw-diagram-name">Diagram name</label>
        <input
          id="bw-diagram-name"
          type="text"
          value={diagram.name}
          onChange={(e) => dispatch({ change: 'renameDiagram', diagramId: diagram.id, name: e.target.value })}
        />
      </div>

      <div className="bowtie-summary-grid">
        <div className="bowtie-stat">
          <strong>{diagram.threats.length}</strong>
          <span>Threats</span>
        </div>
        <div className="bowtie-stat">
          <strong>{diagram.consequences.length}</strong>
          <span>Consequences</span>
        </div>
        <div className="bowtie-stat">
          <strong>{totalBarriers}</strong>
          <span>Barriers</span>
        </div>
        <div className="bowtie-stat">
          <strong>{totalDFs}</strong>
          <span>Degradation factors</span>
        </div>
      </div>

      <div className="bowtie-inspector-actions">
        <Button onClick={() => onSelect({ kind: 'hazard' })}>Edit Hazard</Button>
        <Button onClick={() => onSelect({ kind: 'topEvent' })}>Edit Top Event</Button>
        <Button onClick={onAddThreat}>+ Add Threat</Button>
        <Button onClick={onAddConsequence}>+ Add Consequence</Button>
        <Button kind="danger" onClick={onDeleteDiagram}>
          Delete Diagram
        </Button>
      </div>
    </>
  );
}
