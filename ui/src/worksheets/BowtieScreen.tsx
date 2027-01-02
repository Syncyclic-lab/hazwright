import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type WheelEvent } from 'react';
import {
  applyBowtieEdit, BARRIER_TYPE_LABELS, BARRIER_TYPE_SHORT, BARRIER_TYPES, bowtiesOf, createBlankDiagram, EFFECTIVENESS_COLORS, EFFECTIVENESS_LABELS, EFFECTIVENESS_VALUES,
  fitView, layoutBowtie, renderBowtieSvg, wrapText, type BarrierEffectiveness, type BarrierType, type BowtieBarrier,
  type BowtieData, type BowtieDiagram, type BowtieEdit, type BowtieSide, type LayoutBarrier,
} from './bowtie';
import { keepAsDrawn, rowOf, rowState, updateFromRow, type BowtieFrom } from './bowtie-row';
import { NewBowtieDialog } from './NewBowtieDialog';
import { sheetsOf } from '../study/lopa';
import type { Entries, Index } from '../study/model';
import { walkScenarios } from '../study/study-walk';
import { BufferedInput, BufferedTextarea } from '../shared/BufferedInput';
import { Button } from '../shared/ui';
import './bowtie.scss';

export type BowtieScreenProps = { entries: Entries; index: Index; data?: BowtieData; onSave: (next: BowtieData) => void; onExportSvg?: (diagram: BowtieDiagram, svg: string) => void };
type Sel = { kind: 'hazard' | 'topEvent' } | { kind: 'threat' | 'consequence'; id: string } | { kind: 'barrier'; side: BowtieSide; branchId: string; id: string } | null;

/** A large diagram may be fitted smaller than 25%, and zooming goes on from there. */
const clamp = (to: number, from: number) => Math.max(Math.min(0.25, from), Math.min(2.5, to));
const F = ({ id, l, children }: { id?: string; l: string; children: ReactNode }) => <div className="bowtie-field"><label htmlFor={id}>{l}</label>{children}</div>;
const Inp = ({ id, l, v, ph, rk, fn }: { id: string; l: string; v: string; ph?: string; rk?: string; fn: (v: string) => void }) => <F id={id} l={l}><BufferedInput id={id} type="text" placeholder={ph} value={v} resetKey={rk} onCommit={fn} /></F>;
const Ta = ({ id, l, v, rk, fn }: { id: string; l: string; v: string; rk?: string; fn: (v: string) => void }) => <F id={id} l={l}><BufferedTextarea id={id} value={v} resetKey={rk} onCommit={fn} /></F>;

export function BowtieScreen({ entries, index, data: dataProp, onSave, onExportSvg }: BowtieScreenProps) {
  const data = dataProp ?? bowtiesOf(entries);
  const [selId, setSelId] = useState(() => data.diagrams[0]?.id ?? '');
  const [sel, setSel] = useState<Sel>(null);
  const [view, setView] = useState({ x: 24, y: 24, scale: 0.9 });
  const [pan, setPan] = useState(false);
  const [asking, setAsking] = useState<BowtieFrom | null>(null);
  /** Once the user zooms or moves the view it is theirs, until they press Fit or open another diagram. */
  const ownView = useRef('');
  const vpRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ px: number; py: number; vx: number; vy: number; moved: boolean } | null>(null);

  const d = useMemo(() => data.diagrams.find((x) => x.id === selId) ?? data.diagrams[0] ?? null, [data.diagrams, selId]);
  const lo = useMemo(() => (d ? layoutBowtie(d) : null), [d]);
  const causes = useMemo(
    () => walkScenarios(entries, index).map((slot) => ({
      id: slot.scenario.id,
      label: `${slot.node.text || 'Node'} › ${slot.deviation.text || 'Deviation'}: ${slot.causeText || '(no cause)'}${slot.consequence ? ` → ${slot.consequence}` : ''}`,
    })),
    [entries, index],
  );
  const lopas = useMemo(() => sheetsOf(entries).map((s, i) => ({ id: s.id, label: `LOPA-${String(i + 1).padStart(2, '0')}: ${s.text || '(untitled)'}` })), [entries]);
  const send = useCallback((e: BowtieEdit) => onSave(applyBowtieEdit(data, e)), [data, onSave]);

  const row = useMemo(() => (d ? rowOf(entries, index, d) : null), [entries, index, d]);
  const changed = d ? rowState(d, row) : 'same';
  const rowName = d?.linkedLopaId ? 'LOPA sheet' : 'HAZOP row';

  const fit = useCallback(() => {
    const r = vpRef.current?.getBoundingClientRect();
    if (lo && r && r.width > 0 && r.height > 0) setView(fitView(lo, r.width, r.height));
  }, [lo]);
  const diagramId = d?.id ?? '';
  useLayoutEffect(() => {
    const box = vpRef.current;
    if (!box) return;
    const refit = () => { if (ownView.current !== diagramId) fit(); };
    if (ownView.current && ownView.current !== diagramId) ownView.current = '';
    refit();
    const watch = new ResizeObserver(refit);
    watch.observe(box);
    return () => watch.disconnect();
  }, [diagramId, fit]);

  const addDiag = (c: BowtieDiagram, s: Sel = null) => { onSave(applyBowtieEdit(data, { change: 'createDiagram', diagram: c })); setSelId(c.id); setSel(s); };
  const newBlank = () => addDiag(createBlankDiagram(`Bowtie ${data.diagrams.length + 1}`), { kind: 'hazard' });
  const exportSvg = () => {
    if (!d) return;
    const svg = renderBowtieSvg(d);
    if (onExportSvg) return onExportSvg(d, svg);
    const u = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: u, download: `${(d.name.trim() || 'bowtie').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase()}.svg` });
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(u);
  };
  const zoom = (f: number, ox?: number, oy?: number) => {
    const r = vpRef.current?.getBoundingClientRect(), cx = ox ?? (r ? r.width / 2 : 0), cy = oy ?? (r ? r.height / 2 : 0);
    ownView.current = diagramId;
    setView((v) => { const scale = clamp(v.scale * f, v.scale), k = scale / v.scale; return r ? { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k } : { ...v, scale }; });
  };
  const addThreat = () => { if (!d) return; const id = crypto.randomUUID(); send({ change: 'addThreat', diagramId: d.id, threat: { id, title: 'New threat' } }); setSel({ kind: 'threat', id }); };
  const addConseq = () => { if (!d) return; const id = crypto.randomUUID(); send({ change: 'addConsequence', diagramId: d.id, consequence: { id, title: 'New consequence' } }); setSel({ kind: 'consequence', id }); };
  const addBar = (side: BowtieSide, branchId: string) => {
    if (!d) return;
    const id = crypto.randomUUID(), p = side === 'preventive';
    send({ change: 'addBarrier', diagramId: d.id, side, branchId, barrier: { id, title: p ? 'Preventive barrier' : 'Mitigative barrier', barrierType: p ? 'engineered' : 'mitigation' } });
    setSel({ kind: 'barrier', side, branchId, id });
  };

  const topLines = lo ? wrapText(lo.topEvent.title || 'Top Event', 14, 3) : [];
  const gen = (l: string, empty: string, items: { id: string; label: string }[], kind: BowtieFrom['kind']) => (
    <label className="bowtie-gen-field">{l}<select aria-label={l} value="" disabled={!items.length} onChange={(e) => e.target.value && setAsking({ kind, id: e.target.value })}><option value="">{items.length ? `${l}…` : empty}</option>{items.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
  );

  return (
    <div className="bowtie-screen">
      <aside className="bowtie-sidebar" aria-label="Bowtie diagrams">
        <div className="bowtie-sidebar-actions">
          <Button kind="primary" onClick={newBlank}>+ New blank Bowtie</Button>
          {gen('Generate from HAZOP cause', 'No HAZOP causes yet', causes, 'scenario')}
          {gen('Generate from LOPA sheet', 'No LOPA sheets yet', lopas, 'lopa')}
        </div>
        <div className="bowtie-sidebar-heading"><span>Diagrams</span><span>{data.diagrams.length}</span></div>
        <div className="bowtie-list">
          {!data.diagrams.length ? <p className="bowtie-empty-list">Create a blank Bowtie or generate one in a click from any HAZOP cause or LOPA sheet.</p> : data.diagrams.map((it) => {
            const bc = it.threats.reduce((s, t) => s + t.barriers.length, 0) + it.consequences.reduce((s, c) => s + c.barriers.length, 0);
            return (
              <button key={it.id} type="button" className="bowtie-list-item" aria-current={it.id === d?.id || undefined} onClick={() => { setSelId(it.id); setSel(null); }}>
                <strong>{it.name || 'Untitled Bowtie'}</strong>
                <small>{it.threats.length} threat{it.threats.length === 1 ? '' : 's'} · {bc} barrier{bc === 1 ? '' : 's'} · {it.consequences.length} conseq.</small>
              </button>
            );
          })}
        </div>
        <div className="bowtie-sidebar-footer"><Button disabled={!d} onClick={exportSvg}>Export SVG</Button></div>
      </aside>

      <main className="bowtie-stage" aria-label="Bowtie canvas">
        {d && lo ? (
          <>
            <div className="bowtie-toolbar">
              <BufferedInput type="text" className="bowtie-title-input" aria-label="Bowtie diagram name" resetKey={d.id} value={d.name} onCommit={(name) => send({ change: 'renameDiagram', diagramId: d.id, name })} />
              <div className="bowtie-zoom-controls">
                <Button aria-label="Zoom out" onClick={() => zoom(1 / 1.15)}>−</Button>
                <span className="bowtie-zoom-readout">{Math.round(view.scale * 100)}%</span>
                <Button aria-label="Zoom in" onClick={() => zoom(1.15)}>+</Button>
                <Button onClick={() => { ownView.current = ''; fit(); }}>Fit</Button>
              </div>
            </div>
            {row && changed !== 'same' && (
              <div className="bowtie-row-changed" role="status">
                <p>{changed === 'changed'
                  ? `The ${rowName} has changed. Updating keeps what you added or reworded.`
                  : `The ${rowName} has changed, or this diagram was reworded. Updating uses the words of the ${rowName} and keeps what you added.`}</p>
                <Button kind="primary" onClick={() => send({ change: 'replaceDiagram', diagram: updateFromRow(d, row) })}>Update diagram</Button>
                <Button onClick={() => send({ change: 'replaceDiagram', diagram: keepAsDrawn(d, row) })}>Keep as it is</Button>
              </div>
            )}
            <div
              ref={vpRef} className={`bowtie-viewport${pan ? ' is-panning' : ''}`}
              onWheel={(e: WheelEvent<HTMLDivElement>) => { e.preventDefault(); const r = vpRef.current?.getBoundingClientRect(); if (r) zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top); }}
              onPointerDown={(e: PointerEvent<HTMLDivElement>) => { if (e.button !== 0 || (e.target as Element).closest('.bw-node-interactive, .bw-inline-add, .bw-inline-add-barrier')) return; e.currentTarget.setPointerCapture(e.pointerId); panRef.current = { px: e.clientX, py: e.clientY, vx: view.x, vy: view.y, moved: false }; setPan(true); }}
              onPointerMove={(e: PointerEvent<HTMLDivElement>) => { const p = panRef.current; if (!p) return; const dx = e.clientX - p.px, dy = e.clientY - p.py; if (Math.abs(dx) > 3 || Math.abs(dy) > 3) { p.moved = true; ownView.current = diagramId; } setView((v) => ({ ...v, x: p.vx + dx, y: p.vy + dy })); }}
              onPointerUp={() => { if (panRef.current && !panRef.current.moved) setSel(null); panRef.current = null; setPan(false); }}
              onPointerCancel={() => { panRef.current = null; setPan(false); }}
            >
              <svg aria-label={`Bowtie diagram: ${d.name}`}>
                <defs>
                  <pattern id="bw-ui-hazard-stripes" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="14" height="14" fill="#facc15" /><rect width="7" height="14" fill="#18212d" /></pattern>
                  <radialGradient id="bw-ui-top-grad" cx="35%" cy="30%" r="70%"><stop offset="0%" stopColor="#fb923c" /><stop offset="55%" stopColor="#ea580c" /><stop offset="100%" stopColor="#b91c1c" /></radialGradient>
                  <filter id="bw-ui-shadow" x="-8%" y="-8%" width="116%" height="124%"><feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="#18212d" floodOpacity="0.1" /></filter>
                </defs>
                <g transform={`translate(${view.x}, ${view.y}) scale(${view.scale})`}>
                  <g>{lo.connectors.map((c) => <path key={c.id} d={c.d} fill="none" stroke={c.kind === 'hazard-to-top' ? '#92400e' : '#94a3b8'} strokeWidth={2} strokeDasharray={c.kind === 'hazard-to-top' ? '5 4' : undefined} />)}</g>
                  {lo.threats.map((t) => <Wing key={t.id} s="preventive" b={t} tt={t.threat.title || 'Threat'} mt={t.threat.frequency?.trim()} on={sel?.kind === 'threat' && sel.id === t.id} onB={() => setSel({ kind: 'threat', id: t.id })} bs={t.barriers} sel={sel} onBar={(id) => setSel({ kind: 'barrier', side: 'preventive', branchId: t.id, id })} pos={t.addBarrierPos} onAdd={() => addBar('preventive', t.id)} />)}
                  {lo.consequences.map((c) => <Wing key={c.id} s="mitigative" b={c} tt={c.consequence.title || 'Consequence'} mt={c.consequence.severity?.trim()} ac={c.consequence.riskColor?.trim() || '#be123c'} on={sel?.kind === 'consequence' && sel.id === c.id} onB={() => setSel({ kind: 'consequence', id: c.id })} bs={c.barriers} sel={sel} onBar={(id) => setSel({ kind: 'barrier', side: 'mitigative', branchId: c.id, id })} pos={c.addBarrierPos} onAdd={() => addBar('mitigative', c.id)} />)}
                  {([[lo.addThreatPos, 64, '+ Add Threat', addThreat], [lo.addConsequencePos, 76, '+ Add Consequence', addConseq]] as const).map(([p, hw, l, fn]) => (
                    <g key={l} className="bw-inline-add" onClick={(e) => { e.stopPropagation(); fn(); }}><rect x={p.x - hw} y={p.y - 14} width={hw * 2} height={28} rx={14} /><text x={p.x} y={p.y + 4} textAnchor="middle">{l}</text></g>
                  ))}
                  <g className={`bw-node-interactive${sel?.kind === 'hazard' ? ' is-selected' : ''}`} onClick={(e) => { e.stopPropagation(); setSel({ kind: 'hazard' }); }}>
                    <rect x={lo.hazard.x} y={lo.hazard.y} width={lo.hazard.width} height={lo.hazard.height} rx={8} fill="#fffbeb" stroke="#18212d" strokeWidth={1.75} filter="url(#bw-ui-shadow)" />
                    <rect x={lo.hazard.x + 1} y={lo.hazard.y + 1} width={lo.hazard.width - 2} height={20} rx={7} fill="url(#bw-ui-hazard-stripes)" />
                    <rect x={lo.hazard.x + 1} y={lo.hazard.y + 14} width={lo.hazard.width - 2} height={7} fill="url(#bw-ui-hazard-stripes)" />
                    <rect x={lo.hazard.x + lo.hazard.width / 2 - 34} y={lo.hazard.y + 4} width={68} height={14} rx={3} fill="#18212d" />
                    <text x={lo.hazard.x + lo.hazard.width / 2} y={lo.hazard.y + 14} textAnchor="middle" fontSize={9} fontWeight={700} letterSpacing={0.8} fill="#facc15">HAZARD</text>
                    {wrapText(lo.hazard.title || 'Hazard', 26, 2).map((ln, i) => <text key={i} x={lo.hazard.x + lo.hazard.width / 2} y={lo.hazard.y + 44 + i * 16} textAnchor="middle" fontSize={13} fontWeight={700} fill="#18212d">{ln}</text>)}
                  </g>
                  <g className={`bw-node-interactive${sel?.kind === 'topEvent' ? ' is-selected' : ''}`} onClick={(e) => { e.stopPropagation(); setSel({ kind: 'topEvent' }); }}>
                    <circle cx={lo.topEvent.cx} cy={lo.topEvent.cy} r={lo.topEvent.r} fill="url(#bw-ui-top-grad)" stroke="#9a3412" strokeWidth={2.5} filter="url(#bw-ui-shadow)" />
                    <text x={lo.topEvent.cx} y={lo.topEvent.cy - 28} textAnchor="middle" fontSize={9} fontWeight={700} letterSpacing={0.8} fill="#ffedd5">TOP EVENT</text>
                    {topLines.map((ln, i) => <text key={i} x={lo.topEvent.cx} y={lo.topEvent.cy - ((topLines.length - 1) * 15) / 2 + 8 + i * 15} textAnchor="middle" fontSize={12} fontWeight={700} fill="#ffffff">{ln}</text>)}
                  </g>
                </g>
              </svg>
            </div>
          </>
        ) : (
          <div className="bowtie-empty-stage">
            <h2>Bowtie Risk Visualizer</h2>
            <p>Map Hazards, Top Events, Threats, Preventive &amp; Mitigative Barriers, Degradation Factors, and Consequences. Start from a blank canvas or generate one from any HAZOP cause or LOPA sheet.</p>
            <Button kind="primary" onClick={newBlank}>+ New blank Bowtie</Button>
          </div>
        )}
      </main>

      <aside className="bowtie-inspector" aria-label="Bowtie inspector">
        {d ? <Inspector d={d} sel={sel} send={send} onSel={setSel} onDel={() => { const rem = data.diagrams.filter((x) => x.id !== d.id); send({ change: 'deleteDiagram', diagramId: d.id }); setSelId(rem[0]?.id ?? ''); setSel(null); }} onAddThreat={addThreat} onAddConseq={addConseq} onAddBar={addBar} /> : <div className="bowtie-inspector-header"><h3>Inspector</h3><span className="bowtie-badge">No diagram</span></div>}
      </aside>
      {asking && <NewBowtieDialog entries={entries} from={asking} onClose={() => setAsking(null)} onCreate={(made) => { setAsking(null); addDiag(made); }} />}
    </div>
  );
}

function Wing({ s, b, tt, mt, ac = '#2563eb', on, onB, bs, sel, onBar, pos, onAdd }: { s: BowtieSide; b: { x: number; y: number; width: number; height: number }; tt: string; mt?: string; ac?: string; on: boolean; onB: () => void; bs: LayoutBarrier[]; sel: Sel; onBar: (id: string) => void; pos: { x: number; y: number }; onAdd: () => void }) {
  const p = s === 'preventive';
  const card = (
    <g className={`bw-node-interactive${on ? ' is-selected' : ''}`} onClick={(e) => { e.stopPropagation(); onB(); }}>
      <rect x={b.x} y={b.y} width={b.width} height={b.height} rx={8} fill={p ? '#eff6ff' : '#fff1f2'} stroke={ac} strokeWidth={1.5} filter="url(#bw-ui-shadow)" />
      {!p && <rect x={b.x + b.width - 7} y={b.y} width={7} height={b.height} rx={3} fill={ac} />}
      <text x={b.x + 12} y={b.y + 18} fontSize={9} fontWeight={700} letterSpacing={0.6} fill={p ? '#1d4ed8' : '#9f1239'}>{p ? 'THREAT' : 'CONSEQUENCE'}</text>
      {mt && <text x={b.x + b.width - (p ? 10 : 14)} y={b.y + 18} textAnchor="end" fontSize={9.5} fontWeight={600} fill={p ? '#1e40af' : '#881337'}>{wrapText(mt, 16, 1)[0]}</text>}
      {wrapText(tt, 23, 2).map((ln, i) => <text key={i} x={b.x + 12} y={b.y + 38 + i * 16} fontSize={12} fontWeight={600} fill="#18212d">{ln}</text>)}
    </g>
  );
  return (
    <g>
      {p && card}
      {bs.map((n) => {
        const ef = EFFECTIVENESS_COLORS[n.barrier.effectiveness], df = n.barrier.degradationFactors.length;
        const meta = [n.barrier.pfd?.trim() ? `PFD ${n.barrier.pfd.trim()}` : '', n.barrier.owner.trim()].filter(Boolean).join(' · ');
        return (
          <g key={n.id} className={`bw-node-interactive${sel?.kind === 'barrier' && sel.id === n.id ? ' is-selected' : ''}`} onClick={(e) => { e.stopPropagation(); onBar(n.id); }}>
            <rect x={n.x} y={n.y} width={n.width} height={n.height} rx={7} fill="#ffffff" stroke="#cbd5e1" strokeWidth={1.25} filter="url(#bw-ui-shadow)" />
            <rect x={n.x} y={n.y} width={6} height={n.height} rx={3} fill={ef.fill} />
            <rect x={n.x + 12} y={n.y + 8} width={36} height={16} rx={4} fill="#eef2f6" />
            <text x={n.x + 30} y={n.y + 19} textAnchor="middle" fontSize={9} fontWeight={700} fill="#334155">{BARRIER_TYPE_SHORT[n.barrier.barrierType]}</text>
            <rect x={n.x + 54} y={n.y + 8} width={68} height={16} rx={8} fill={ef.tint} />
            <text x={n.x + 88} y={n.y + 19} textAnchor="middle" fontSize={9} fontWeight={600} fill={ef.ink}>{EFFECTIVENESS_LABELS[n.barrier.effectiveness]}</text>
            {df > 0 && <><rect x={n.x + n.width - 36} y={n.y + 8} width={28} height={16} rx={8} fill="#fef3c7" stroke="#f59e0b" strokeWidth={0.75} /><text x={n.x + n.width - 22} y={n.y + 19} textAnchor="middle" fontSize={9} fontWeight={700} fill="#92400e">DF {df}</text></>}
            {wrapText(n.barrier.title || 'Barrier', 20, 2).map((ln, i) => <text key={i} x={n.x + 14} y={n.y + 40 + i * 15} fontSize={11.5} fontWeight={600} fill="#18212d">{ln}</text>)}
            {meta && <text x={n.x + 14} y={n.y + n.height - 10} fontSize={9.5} fill="#4a5567">{wrapText(meta, 26, 1)[0]}</text>}
          </g>
        );
      })}
      <g className="bw-inline-add-barrier" onClick={(e) => { e.stopPropagation(); onAdd(); }}><title>Add {s} barrier</title><circle cx={pos.x} cy={pos.y} r={11} /><text x={pos.x} y={pos.y + 5} textAnchor="middle">+</text></g>
      {!p && card}
    </g>
  );
}

function Inspector({ d, sel, send, onSel, onDel, onAddThreat, onAddConseq, onAddBar }: { d: BowtieDiagram; sel: Sel; send: (e: BowtieEdit) => void; onSel: (s: Sel) => void; onDel: () => void; onAddThreat: () => void; onAddConseq: () => void; onAddBar: (s: BowtieSide, b: string) => void }) {
  if (sel?.kind === 'hazard' || sel?.kind === 'topEvent') {
    const hz = sel.kind === 'hazard', n = hz ? d.hazard : d.topEvent, change = hz ? ('setHazard' as const) : ('setTopEvent' as const);
    return (
      <>
        <div className="bowtie-inspector-header"><h3>{hz ? 'Hazard' : 'Top Event'}</h3><span className="bowtie-badge">{hz ? 'Top Center' : 'Center Knot'}</span></div>
        <Inp id={hz ? 'bw-hazard-title' : 'bw-top-title'} l={hz ? 'Hazard title' : 'Top event title'} rk={`${d.id}-${sel.kind}`} v={n.title} fn={(title) => send({ change, diagramId: d.id, title })} />
        <Ta id={hz ? 'bw-hazard-desc' : 'bw-top-desc'} l={hz ? 'Description / energy source' : 'Description / loss of control'} rk={`${d.id}-${sel.kind}`} v={n.description} fn={(description) => send({ change, diagramId: d.id, description })} />
      </>
    );
  }
  if (sel?.kind === 'threat' || sel?.kind === 'consequence') {
    const isT = sel.kind === 'threat', list = isT ? d.threats : d.consequences, idx = list.findIndex((x) => x.id === sel.id), it = list[idx];
    if (it) {
      const pc = (patch: { title?: string; severity?: string; riskColor?: string }) => send({ change: 'updateConsequence', diagramId: d.id, consequenceId: it.id, patch });
      const rc = (it as typeof d.consequences[number]).riskColor;
      return (
        <>
          <div className="bowtie-inspector-header"><h3>{isT ? 'Threat' : 'Consequence'}</h3><span className="bowtie-badge">{isT ? 'Left Side' : 'Right Side'}</span></div>
          {isT ? (
            <>
              <Ta id="bw-threat-title" l="Threat title" rk={it.id} v={it.title} fn={(title) => send({ change: 'updateThreat', diagramId: d.id, threatId: it.id, patch: { title } })} />
              <Inp id="bw-threat-freq" l="Initiating frequency (optional)" ph="e.g. 0.1 /yr" rk={it.id} v={(it as typeof d.threats[number]).frequency ?? ''} fn={(frequency) => send({ change: 'updateThreat', diagramId: d.id, threatId: it.id, patch: { frequency } })} />
            </>
          ) : (
            <>
              <Ta id="bw-conseq-title" l="Consequence title" rk={it.id} v={it.title} fn={(title) => pc({ title })} />
              <Inp id="bw-conseq-sev" l="Severity (optional)" ph="e.g. 4 Major" rk={it.id} v={(it as typeof d.consequences[number]).severity ?? ''} fn={(severity) => pc({ severity })} />
              <F id="bw-conseq-color" l="Risk accent color"><div className="bowtie-color-row"><input id="bw-conseq-color" type="color" value={rc || '#be123c'} onChange={(e) => pc({ riskColor: e.target.value })} /><BufferedInput type="text" aria-label="Risk color hex" resetKey={it.id} value={rc ?? ''} placeholder="#be123c" onCommit={(riskColor) => pc({ riskColor })} /></div></F>
            </>
          )}
          <div className="bowtie-inspector-actions">
            <Button kind="primary" onClick={() => onAddBar(isT ? 'preventive' : 'mitigative', it.id)}>+ Add Barrier</Button>
            <Button disabled={idx <= 0} onClick={() => send(isT ? { change: 'reorderThreat', diagramId: d.id, threatId: it.id, by: -1 } : { change: 'reorderConsequence', diagramId: d.id, consequenceId: it.id, by: -1 })}>↑ Up</Button>
            <Button disabled={idx >= list.length - 1} onClick={() => send(isT ? { change: 'reorderThreat', diagramId: d.id, threatId: it.id, by: 1 } : { change: 'reorderConsequence', diagramId: d.id, consequenceId: it.id, by: 1 })}>↓ Down</Button>
            <Button kind="danger" onClick={() => { send(isT ? { change: 'removeThreat', diagramId: d.id, threatId: it.id } : { change: 'removeConsequence', diagramId: d.id, consequenceId: it.id }); onSel(null); }}>Delete {isT ? 'Threat' : 'Consequence'}</Button>
          </div>
        </>
      );
    }
  }
  if (sel?.kind === 'barrier') {
    const branch = (sel.side === 'preventive' ? d.threats : d.consequences).find((x) => x.id === sel.branchId);
    const idx = branch ? branch.barriers.findIndex((x) => x.id === sel.id) : -1, b = branch?.barriers[idx];
    if (branch && b) {
      const ctx = { diagramId: d.id, side: sel.side, branchId: sel.branchId, barrierId: b.id };
      const up = (patch: Partial<Omit<BowtieBarrier, 'id' | 'degradationFactors'>>) => send({ change: 'updateBarrier', ...ctx, patch });
      return (
        <>
          <div className="bowtie-inspector-header"><h3>{sel.side === 'preventive' ? 'Preventive Barrier' : 'Mitigative Barrier'}</h3><span className="bowtie-badge">{BARRIER_TYPE_SHORT[b.barrierType]}</span></div>
          <Ta id="bw-barrier-title" l="Barrier title" rk={b.id} v={b.title} fn={(title) => up({ title })} />
          <F id="bw-barrier-type" l="Barrier type"><select id="bw-barrier-type" value={b.barrierType} onChange={(e) => up({ barrierType: e.target.value as BarrierType })}>{BARRIER_TYPES.map((bt) => <option key={bt} value={bt}>{BARRIER_TYPE_LABELS[bt]}</option>)}</select></F>
          <F l="Effectiveness"><div className="bowtie-eff-group" role="group" aria-label="Barrier effectiveness">{EFFECTIVENESS_VALUES.map((ef: BarrierEffectiveness) => <button key={ef} type="button" className={`bowtie-eff-pill eff-${ef}${b.effectiveness === ef ? ' is-active' : ''}`} onClick={() => up({ effectiveness: ef })}><span className="bowtie-dot" style={{ background: EFFECTIVENESS_COLORS[ef].fill }} />{EFFECTIVENESS_LABELS[ef]}</button>)}</div></F>
          <div className="bowtie-row"><Inp id="bw-barrier-pfd" l="PFD (optional)" ph="e.g. 0.01" rk={b.id} v={b.pfd ?? ''} fn={(pfd) => up({ pfd })} /><Inp id="bw-barrier-owner" l="Owner" ph="Role / team" rk={b.id} v={b.owner} fn={(owner) => up({ owner })} /></div>
          <div className="bowtie-section">
            <div className="bowtie-section-head"><h4>Degradation Factors ({b.degradationFactors.length})</h4><Button kind="subtle" onClick={() => send({ change: 'addDegradationFactor', ...ctx, factor: '' })}>+ Add</Button></div>
            {b.degradationFactors.map((df) => (
              <div key={df.id} className="bowtie-df-card">
                <div className="bowtie-df-row"><BufferedInput type="text" aria-label="Degradation factor" placeholder="What could defeat this barrier?" resetKey={df.id} value={df.factor} onCommit={(factor) => send({ change: 'updateDegradationFactor', ...ctx, factorId: df.id, factor })} /><Button kind="danger" aria-label="Remove degradation factor" onClick={() => send({ change: 'removeDegradationFactor', ...ctx, factorId: df.id })}>✕</Button></div>
                <div className="bowtie-df-controls">
                  {df.controls.map((ctrl, ci) => <div key={ci} className="bowtie-df-row"><BufferedInput type="text" aria-label="Degradation control" placeholder="Control keeping barrier healthy" resetKey={`${df.id}-${ci}`} value={ctrl} onCommit={(control) => send({ change: 'updateDegradationControl', ...ctx, factorId: df.id, controlIndex: ci, control })} /><Button kind="subtle" aria-label="Remove control" onClick={() => send({ change: 'removeDegradationControl', ...ctx, factorId: df.id, controlIndex: ci })}>✕</Button></div>)}
                  <Button kind="subtle" onClick={() => send({ change: 'addDegradationControl', ...ctx, factorId: df.id, control: '' })}>+ Add control</Button>
                </div>
              </div>
            ))}
          </div>
          <div className="bowtie-inspector-actions">
            <Button disabled={idx <= 0} onClick={() => send({ change: 'reorderBarrier', ...ctx, by: -1 })}>← Left</Button>
            <Button disabled={idx >= branch.barriers.length - 1} onClick={() => send({ change: 'reorderBarrier', ...ctx, by: 1 })}>Right →</Button>
            <Button kind="danger" onClick={() => { send({ change: 'removeBarrier', ...ctx }); onSel(null); }}>Delete Barrier</Button>
          </div>
        </>
      );
    }
  }
  const bars = [...d.threats.flatMap((t) => t.barriers), ...d.consequences.flatMap((c) => c.barriers)];
  return (
    <>
      <div className="bowtie-inspector-header"><h3>Diagram Overview</h3><span className="bowtie-badge">Bowtie</span></div>
      <Inp id="bw-diagram-name" l="Diagram name" rk={d.id} v={d.name} fn={(name) => send({ change: 'renameDiagram', diagramId: d.id, name })} />
      <div className="bowtie-summary-grid">{([[d.threats.length, 'Threats'], [d.consequences.length, 'Consequences'], [bars.length, 'Barriers'], [bars.reduce((s, b) => s + b.degradationFactors.length, 0), 'Degradation factors']] as const).map(([v, l]) => <div key={l} className="bowtie-stat"><strong>{v}</strong><span>{l}</span></div>)}</div>
      <div className="bowtie-inspector-actions">
        <Button onClick={() => onSel({ kind: 'hazard' })}>Edit Hazard</Button>
        <Button onClick={() => onSel({ kind: 'topEvent' })}>Edit Top Event</Button>
        <Button onClick={onAddThreat}>+ Add Threat</Button>
        <Button onClick={onAddConseq}>+ Add Consequence</Button>
        <Button kind="danger" onClick={onDel}>Delete Diagram</Button>
      </div>
    </>
  );
}
