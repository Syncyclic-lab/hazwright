import { moved, newId } from '../study/columns';
import { causeOf, KEY, layerInput, notCounted, rowsOf, setupOf as lopaSetupOf } from '../study/lopa';
import { linkedItems, type Entries, type Entry, type Index } from '../study/model';
import { levelLabel, matrixOf, ratingOf, type Matrix } from '../study/risk';
import { causeWording, locate } from '../study/study-walk';

export const BOWTIES_ID = 'setup:bowties';
export type BarrierType = 'engineered' | 'sis' | 'procedural' | 'alarm' | 'passive' | 'mitigation';
export type BarrierEffectiveness = 'effective' | 'degraded' | 'failed' | 'unassessed';
export type BowtieSide = 'preventive' | 'mitigative';
export type DegradationFactor = { id: string; factor: string; controls: string[] };
export type BowtieBarrier = { id: string; title: string; barrierType: BarrierType; effectiveness: BarrierEffectiveness; pfd?: string; owner: string; linkedSafeguardId?: string; degradationFactors: DegradationFactor[] };
export type BowtieThreat = { id: string; title: string; frequency?: string; barriers: BowtieBarrier[] };
export type BowtieConsequence = { id: string; title: string; severity?: string; riskColor?: string; barriers: BowtieBarrier[] };
export type BowtieNodeText = { title: string; description: string };
export type BowtieDiagram = { id: string; name: string; hazard: BowtieNodeText; topEvent: BowtieNodeText; linkedNodeId?: string; linkedScenarioId?: string; linkedLopaId?: string; threats: BowtieThreat[]; consequences: BowtieConsequence[] };
export type BowtieData = { diagrams: BowtieDiagram[] };

export const EMPTY_BOWTIES: BowtieData = { diagrams: [] };
export const BARRIER_TYPES: BarrierType[] = ['engineered', 'sis', 'procedural', 'alarm', 'passive', 'mitigation'];
export const BARRIER_TYPE_LABELS: Record<BarrierType, string> = { engineered: 'Engineered', sis: 'SIS / SIF', procedural: 'Procedural', alarm: 'Alarm + Operator', passive: 'Passive', mitigation: 'Mitigation' };
export const BARRIER_TYPE_SHORT: Record<BarrierType, string> = { engineered: 'ENG', sis: 'SIS', procedural: 'PROC', alarm: 'ALM', passive: 'PASS', mitigation: 'MIT' };
export const EFFECTIVENESS_VALUES: BarrierEffectiveness[] = ['effective', 'degraded', 'failed', 'unassessed'];
export const EFFECTIVENESS_LABELS: Record<BarrierEffectiveness, string> = { effective: 'Effective', degraded: 'Degraded', failed: 'Failed', unassessed: 'Unassessed' };
export const EFFECTIVENESS_COLORS: Record<BarrierEffectiveness, { fill: string; tint: string; ink: string }> = {
  effective: { fill: '#15803d', tint: '#dcfce7', ink: '#14532d' },
  degraded: { fill: '#d97706', tint: '#fef3c7', ink: '#92400e' },
  failed: { fill: '#be123c', tint: '#ffe4e6', ink: '#881337' },
  unassessed: { fill: '#64748b', tint: '#f1f5f9', ink: '#334155' },
};

const readCache = new WeakMap<object, BowtieData>();
export function bowtiesOf(entries: Entries): BowtieData {
  const e = entries.get(BOWTIES_ID);
  if (!e) return EMPTY_BOWTIES;
  let d = readCache.get(e);
  if (!d) {
    try { const p = JSON.parse(e.detail) as Partial<BowtieData>; d = p && Array.isArray(p.diagrams) ? { diagrams: p.diagrams } : EMPTY_BOWTIES; }
    catch { d = EMPTY_BOWTIES; }
    readCache.set(e, d);
  }
  return d;
}

export const createBlankBarrier = (o: Partial<BowtieBarrier> = {}): BowtieBarrier => ({
  id: o.id ?? newId(), title: o.title ?? 'New barrier', barrierType: o.barrierType ?? 'engineered',
  effectiveness: o.effectiveness ?? 'unassessed', ...(o.pfd !== undefined ? { pfd: o.pfd } : {}),
  owner: o.owner ?? '', ...(o.linkedSafeguardId !== undefined ? { linkedSafeguardId: o.linkedSafeguardId } : {}),
  degradationFactors: o.degradationFactors ?? [],
});
export const createBlankThreat = (o: Partial<BowtieThreat> = {}): BowtieThreat => ({ id: o.id ?? newId(), title: o.title ?? 'New threat', ...(o.frequency !== undefined ? { frequency: o.frequency } : {}), barriers: o.barriers ?? [] });
export const createBlankConsequence = (o: Partial<BowtieConsequence> = {}): BowtieConsequence => ({ id: o.id ?? newId(), title: o.title ?? 'New consequence', ...(o.severity !== undefined ? { severity: o.severity } : {}), ...(o.riskColor !== undefined ? { riskColor: o.riskColor } : {}), barriers: o.barriers ?? [] });
export const createBlankDiagram = (name = 'Untitled Bowtie', id: string = newId()): BowtieDiagram => ({
  id, name, hazard: { title: 'Process Hazard', description: '' }, topEvent: { title: 'Loss of Containment / Control', description: '' }, threats: [], consequences: [],
});

type BRef = { diagramId: string; side: BowtieSide; branchId: string };
type BarRef = BRef & { barrierId: string };

export type BowtieEdit =
  | { change: 'createDiagram'; diagram?: BowtieDiagram; id?: string; name?: string }
  | { change: 'deleteDiagram'; diagramId: string }
  | { change: 'renameDiagram'; diagramId: string; name: string }
  | { change: 'setHazard'; diagramId: string; title?: string; description?: string }
  | { change: 'setTopEvent'; diagramId: string; title?: string; description?: string }
  | { change: 'addThreat'; diagramId: string; threat?: Partial<BowtieThreat> }
  | { change: 'updateThreat'; diagramId: string; threatId: string; patch: Partial<Pick<BowtieThreat, 'title' | 'frequency'>> }
  | { change: 'removeThreat'; diagramId: string; threatId: string }
  | { change: 'reorderThreat'; diagramId: string; threatId: string; by: number }
  | { change: 'addConsequence'; diagramId: string; consequence?: Partial<BowtieConsequence> }
  | { change: 'updateConsequence'; diagramId: string; consequenceId: string; patch: Partial<Pick<BowtieConsequence, 'title' | 'severity' | 'riskColor'>> }
  | { change: 'removeConsequence'; diagramId: string; consequenceId: string }
  | { change: 'reorderConsequence'; diagramId: string; consequenceId: string; by: number }
  | (BRef & { change: 'addBarrier'; barrier?: Partial<BowtieBarrier> })
  | (BarRef & { change: 'updateBarrier'; patch: Partial<Omit<BowtieBarrier, 'id' | 'degradationFactors'>> })
  | (BarRef & { change: 'removeBarrier' })
  | (BarRef & { change: 'reorderBarrier'; by: number })
  | (BarRef & { change: 'addDegradationFactor'; factor?: string; id?: string })
  | (BarRef & { change: 'updateDegradationFactor'; factorId: string; factor: string })
  | (BarRef & { change: 'removeDegradationFactor'; factorId: string })
  | (BarRef & { change: 'addDegradationControl'; factorId: string; control: string })
  | (BarRef & { change: 'updateDegradationControl'; factorId: string; controlIndex: number; control: string })
  | (BarRef & { change: 'removeDegradationControl'; factorId: string; controlIndex: number });

const mD = (data: BowtieData, id: string, fn: (d: BowtieDiagram) => BowtieDiagram): BowtieData => {
  let hit = false;
  const diagrams = data.diagrams.map((d) => (d.id === id ? ((hit = true), fn(d)) : d));
  return hit ? { diagrams } : data;
};
const mBr = (d: BowtieDiagram, side: BowtieSide, bid: string, fn: (bs: BowtieBarrier[]) => BowtieBarrier[]): BowtieDiagram =>
  side === 'preventive'
    ? { ...d, threats: d.threats.map((t) => (t.id === bid ? { ...t, barriers: fn(t.barriers) } : t)) }
    : { ...d, consequences: d.consequences.map((c) => (c.id === bid ? { ...c, barriers: fn(c.barriers) } : c)) };
const mBar = (d: BowtieDiagram, e: BarRef, fn: (b: BowtieBarrier) => BowtieBarrier) => mBr(d, e.side, e.branchId, (bs) => bs.map((b) => (b.id === e.barrierId ? fn(b) : b)));
const mDf = (d: BowtieDiagram, e: BarRef & { factorId: string }, fn: (df: DegradationFactor) => DegradationFactor) => mBar(d, e, (b) => ({ ...b, degradationFactors: b.degradationFactors.map((df) => (df.id === e.factorId ? fn(df) : df)) }));
const mvId = <T extends { id: string }>(l: T[], id: string, by: number) => { const i = l.findIndex((x) => x.id === id); return i < 0 ? l : moved(l, i, by); };

export function applyBowtieEdit(data: BowtieData, e: BowtieEdit): BowtieData {
  switch (e.change) {
    case 'createDiagram': return { diagrams: [...data.diagrams, e.diagram ?? createBlankDiagram(e.name ?? 'Untitled Bowtie', e.id ?? newId())] };
    case 'deleteDiagram': return { diagrams: data.diagrams.filter((d) => d.id !== e.diagramId) };
    case 'renameDiagram': return mD(data, e.diagramId, (d) => ({ ...d, name: e.name }));
    case 'setHazard': return mD(data, e.diagramId, (d) => ({ ...d, hazard: { title: e.title ?? d.hazard.title, description: e.description ?? d.hazard.description } }));
    case 'setTopEvent': return mD(data, e.diagramId, (d) => ({ ...d, topEvent: { title: e.title ?? d.topEvent.title, description: e.description ?? d.topEvent.description } }));
    case 'addThreat': return mD(data, e.diagramId, (d) => ({ ...d, threats: [...d.threats, createBlankThreat(e.threat)] }));
    case 'updateThreat': return mD(data, e.diagramId, (d) => ({ ...d, threats: d.threats.map((t) => (t.id === e.threatId ? { ...t, ...e.patch } : t)) }));
    case 'removeThreat': return mD(data, e.diagramId, (d) => ({ ...d, threats: d.threats.filter((t) => t.id !== e.threatId) }));
    case 'reorderThreat': return mD(data, e.diagramId, (d) => ({ ...d, threats: mvId(d.threats, e.threatId, e.by) }));
    case 'addConsequence': return mD(data, e.diagramId, (d) => ({ ...d, consequences: [...d.consequences, createBlankConsequence(e.consequence)] }));
    case 'updateConsequence': return mD(data, e.diagramId, (d) => ({ ...d, consequences: d.consequences.map((c) => (c.id === e.consequenceId ? { ...c, ...e.patch } : c)) }));
    case 'removeConsequence': return mD(data, e.diagramId, (d) => ({ ...d, consequences: d.consequences.filter((c) => c.id !== e.consequenceId) }));
    case 'reorderConsequence': return mD(data, e.diagramId, (d) => ({ ...d, consequences: mvId(d.consequences, e.consequenceId, e.by) }));
    case 'addBarrier': return mD(data, e.diagramId, (d) => mBr(d, e.side, e.branchId, (bs) => [...bs, createBlankBarrier({ barrierType: e.side === 'mitigative' ? 'mitigation' : 'engineered', ...e.barrier })]));
    case 'updateBarrier': return mD(data, e.diagramId, (d) => mBar(d, e, (b) => ({ ...b, ...e.patch })));
    case 'removeBarrier': return mD(data, e.diagramId, (d) => mBr(d, e.side, e.branchId, (bs) => bs.filter((b) => b.id !== e.barrierId)));
    case 'reorderBarrier': return mD(data, e.diagramId, (d) => mBr(d, e.side, e.branchId, (bs) => mvId(bs, e.barrierId, e.by)));
    case 'addDegradationFactor': return mD(data, e.diagramId, (d) => mBar(d, e, (b) => ({ ...b, degradationFactors: [...b.degradationFactors, { id: e.id ?? newId(), factor: e.factor ?? 'Degradation factor', controls: [] }] })));
    case 'updateDegradationFactor': return mD(data, e.diagramId, (d) => mDf(d, e, (df) => ({ ...df, factor: e.factor })));
    case 'removeDegradationFactor': return mD(data, e.diagramId, (d) => mBar(d, e, (b) => ({ ...b, degradationFactors: b.degradationFactors.filter((df) => df.id !== e.factorId) })));
    case 'addDegradationControl': return mD(data, e.diagramId, (d) => mDf(d, e, (df) => ({ ...df, controls: [...df.controls, e.control] })));
    case 'updateDegradationControl': return mD(data, e.diagramId, (d) => mDf(d, e, (df) => ({ ...df, controls: df.controls.map((c, i) => (i === e.controlIndex ? e.control : c)) })));
    case 'removeDegradationControl': return mD(data, e.diagramId, (d) => mDf(d, e, (df) => ({ ...df, controls: df.controls.filter((_, i) => i !== e.controlIndex) })));
  }
}

export function inferBarrierType(text: string): BarrierType {
  const s = text.toLowerCase();
  return /\b(sis|sif|esd|interlock|trip|shutdown|sil\s*[1-4])\b/.test(s) ? 'sis'
    : /\b(alarm|alert|indicator|annunciator|high[- ]level|low[- ]level|lah|lal|pah|tah)\b/.test(s) ? 'alarm'
    : /\b(sop|procedure|operator|training|permit|checklist|inspection|administrative)\b/.test(s) ? 'procedural'
    : /\b(dike|bund|berm|containment|rupture\s*dis[ck]|psv|prv|relief|blast\s*wall|passive)\b/.test(s) ? 'passive'
    : /\b(deluge|firewater|sprinkler|scrubber|flare|mitigat|emergency\s*response|ppe)\b/.test(s) ? 'mitigation'
    : 'engineered';
}

function stageRate(m: Matrix, c: Entry): { severity?: string; riskColor?: string } {
  let severity: string | undefined;
  for (let i = m.stages.length - 1; i >= 0; i--) {
    const r = ratingOf(m, c, m.stages[i].id);
    if (r.worst) return { severity: levelLabel(r.worst.severity), riskColor: r.worst.risk.color };
    const f = Object.values(r.severities)[0];
    if (f && !severity) severity = levelLabel(f);
  }
  return { severity };
}

export function bowtieFromScenario(entries: Entries, index: Index, scenarioId: string): BowtieDiagram | null {
  const sc = entries.get(scenarioId);
  if (!sc || sc.kind !== 'scenario') return null;
  const loc = locate(entries, scenarioId);
  const dev = loc?.deviation, node = loc?.node;
  const { severity, riskColor } = stageRate(matrixOf(entries), sc);
  const barriers = linkedItems(entries, index, sc.id, 'safeguard').map(({ item }) => createBlankBarrier({ title: item.text || 'Safeguard', barrierType: inferBarrierType(item.text), linkedSafeguardId: item.id }));
  const nt = node?.text?.trim() || 'Process Hazard', dt = dev?.text?.trim() || 'Loss of Control';
  return {
    id: newId(), name: node?.text?.trim() ? `${nt} — ${dt}` : dt,
    hazard: { title: nt, description: node?.detail?.trim() ?? '' }, topEvent: { title: dt, description: dev?.detail?.trim() ?? '' },
    ...(node ? { linkedNodeId: node.id } : {}), linkedScenarioId: sc.id,
    threats: [createBlankThreat({ title: causeWording(entries, sc).trim() || 'Initiating cause', barriers })],
    consequences: [createBlankConsequence({ title: sc.detail.trim() || 'Consequence', ...(severity ? { severity } : {}), ...(riskColor ? { riskColor } : {}) })],
  };
}

export function bowtieFromLopa(entries: Entries, index: Index, lopaId: string): BowtieDiagram | null {
  const sh = entries.get(lopaId);
  if (!sh || sh.kind !== 'lopa') return null;
  const from = causeOf(entries, sh), setup = lopaSetupOf(entries), m = matrixOf(entries);
  const barriers = rowsOf(index, sh.id, 'layer').map((l) => {
    const inp = layerInput(l, setup), pfd = inp.pfd.trim(), sg = l.values[KEY.from] || undefined;
    return createBlankBarrier({ title: l.text.trim() || 'Protection layer', barrierType: inferBarrierType(l.text), effectiveness: notCounted(inp, setup) === null ? 'effective' : !pfd ? 'unassessed' : 'degraded', ...(pfd ? { pfd } : {}), ...(sg ? { linkedSafeguardId: sg } : {}) });
  });
  const sid = sh.values[KEY.severity] ?? '', sl = m.severities.find((s) => s.id === sid);
  const severity = sl ? levelLabel(sl) : sid.trim() || undefined;
  let riskColor = from?.cause ? stageRate(m, from.cause).riskColor : undefined;
  if (!riskColor && sl && m.risks.length) {
    const col = m.severities.indexOf(sl);
    let best = -1;
    for (const row of m.cells) { const idx = m.risks.findIndex((r) => r.id === row?.[col]); if (idx > best) best = idx; }
    if (best >= 0) riskColor = m.risks[best].color;
  }
  const ht = from?.node.text.trim() || sh.text.trim() || 'Process Hazard', tt = from?.deviation.text.trim() || sh.text.trim() || 'Loss of Control', fq = sh.values[KEY.frequency]?.trim() || undefined;
  return {
    id: newId(), name: sh.text.trim() || `${ht} — ${tt}`,
    hazard: { title: ht, description: from?.node.detail.trim() ?? '' }, topEvent: { title: tt, description: sh.detail.trim() || from?.deviation.detail.trim() || '' },
    ...(from?.node ? { linkedNodeId: from.node.id } : {}), ...(from?.cause ? { linkedScenarioId: from.cause.id } : {}), linkedLopaId: sh.id,
    threats: [createBlankThreat({ title: sh.values[KEY.event]?.trim() || from?.text.trim() || 'Initiating event', ...(fq ? { frequency: fq } : {}), barriers })],
    consequences: [createBlankConsequence({ title: sh.detail.trim() || from?.consequence.trim() || sh.text.trim() || 'Consequence', ...(severity ? { severity } : {}), ...(riskColor ? { riskColor } : {}) })],
  };
}

export type Box = { x: number; y: number; width: number; height: number };
export type LayoutHazard = Box & { title: string; description: string };
export type LayoutTopEvent = Box & { cx: number; cy: number; r: number; title: string; description: string };
export type LayoutBarrier = Box & { id: string; side: BowtieSide; branchId: string; barrier: BowtieBarrier };
export type LayoutThreat = Box & { id: string; threat: BowtieThreat; barriers: LayoutBarrier[]; addBarrierPos: { x: number; y: number } };
export type LayoutConsequence = Box & { id: string; consequence: BowtieConsequence; barriers: LayoutBarrier[]; addBarrierPos: { x: number; y: number } };
export type LayoutConnector = { id: string; kind: 'hazard-to-top' | 'threat-to-barrier' | 'barrier-to-barrier' | 'barrier-to-top' | 'threat-to-top' | 'top-to-barrier' | 'barrier-to-consequence' | 'top-to-consequence'; d: string; branchId?: string };
export type BowtieLayout = { width: number; height: number; centerX: number; centerY: number; hazard: LayoutHazard; topEvent: LayoutTopEvent; threats: LayoutThreat[]; consequences: LayoutConsequence[]; connectors: LayoutConnector[]; addThreatPos: { x: number; y: number }; addConsequencePos: { x: number; y: number } };

const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const dx = Math.max(24, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
};

export function layoutBowtie(d: BowtieDiagram): BowtieLayout {
  const span = (n: number) => (n > 0 ? n * 176 + (n - 1) * 32 : 0);
  const maxP = Math.max(0, ...d.threats.map((t) => t.barriers.length)), maxM = Math.max(0, ...d.consequences.map((c) => c.barriers.length));
  const leftW = 204 + (maxP > 0 ? 128 + span(maxP) : 112), rightW = 204 + (maxM > 0 ? 128 + span(maxM) : 112);
  const centerX = Math.max(48 + leftW + 68, 176), totalW = Math.max(centerX + 68 + rightW + 48, centerX + 176);
  const leftH = d.threats.length ? d.threats.length * 116 - 28 : 0, rightH = d.consequences.length ? d.consequences.length * 116 - 28 : 0;
  const wingH = Math.max(leftH, rightH, 136), centerY = 176 + wingH / 2;

  const hazard: LayoutHazard = { x: centerX - 128, y: 40, width: 256, height: 88, ...d.hazard };
  const topEvent: LayoutTopEvent = { x: centerX - 68, y: centerY - 68, width: 136, height: 136, cx: centerX, cy: centerY, r: 68, ...d.topEvent };
  const connectors: LayoutConnector[] = [{ id: 'conn-hazard-top', kind: 'hazard-to-top', d: `M ${centerX} 128 L ${centerX} ${centerY - 68}` }];

  const chain = (side: BowtieSide, bid: string, bs: BowtieBarrier[], sx: number, my: number, p1: [number, number], p2: [number, number]) => {
    const barriers: LayoutBarrier[] = bs.map((barrier, i) => ({ id: barrier.id, side, branchId: bid, barrier, x: sx + i * 208, y: my - 44, width: 176, height: 88 }));
    const pr = side === 'preventive';
    if (!barriers.length) connectors.push({ id: pr ? `conn-t-top-${bid}` : `conn-top-c-${bid}`, kind: pr ? 'threat-to-top' : 'top-to-consequence', branchId: bid, d: curve(p1[0], p1[1], p2[0], p2[1]) });
    else {
      connectors.push({ id: pr ? `conn-t-b-${bid}-${barriers[0].id}` : `conn-top-b-${barriers[0].id}`, kind: pr ? 'threat-to-barrier' : 'top-to-barrier', branchId: bid, d: curve(p1[0], p1[1], barriers[0].x, my) });
      for (let i = 0; i < barriers.length - 1; i++) connectors.push({ id: `conn-b-b-${barriers[i].id}-${barriers[i + 1].id}`, kind: 'barrier-to-barrier', branchId: bid, d: curve(barriers[i].x + 176, my, barriers[i + 1].x, my) });
      const last = barriers[barriers.length - 1];
      connectors.push({ id: pr ? `conn-b-top-${last.id}` : `conn-b-c-${last.id}-${bid}`, kind: pr ? 'barrier-to-top' : 'barrier-to-consequence', branchId: bid, d: curve(last.x + 176, my, p2[0], p2[1]) });
    }
    return { barriers, addBarrierPos: { x: ((barriers.length ? barriers[barriers.length - 1].x + 176 : p1[0]) + p2[0]) / 2, y: my } };
  };

  const tx = centerX - 68 - leftW, lsy = centerY - leftH / 2, kl = centerX - 68;
  const threats: LayoutThreat[] = d.threats.map((threat, i) => {
    const my = lsy + i * 116 + 44;
    return { x: tx, y: my - 41, width: 204, height: 82, id: threat.id, threat, ...chain('preventive', threat.id, threat.barriers, tx + 260, my, [tx + 204, my], [kl, centerY]) };
  });

  const cx = centerX + 68 + rightW - 204, rsy = centerY - rightH / 2, kr = centerX + 68;
  const consequences: LayoutConsequence[] = d.consequences.map((consequence, i) => {
    const my = rsy + i * 116 + 44;
    return { x: cx, y: my - 41, width: 204, height: 82, id: consequence.id, consequence, ...chain('mitigative', consequence.id, consequence.barriers, centerX + 140, my, [kr, centerY], [cx, my]) };
  });

  return {
    width: Math.ceil(totalW), height: Math.ceil(176 + wingH + 92), centerX, centerY, hazard, topEvent, threats, consequences, connectors,
    addThreatPos: { x: tx + 102, y: threats.length ? threats[threats.length - 1].y + 110 : centerY },
    addConsequencePos: { x: cx + 102, y: consequences.length ? consequences[consequences.length - 1].y + 110 : centerY },
  };
}

export const escapeXml = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const c = text.trim().replace(/\s+/g, ' ');
  if (!c) return [''];
  const out: string[] = [];
  let cur = '';
  for (const w of c.split(' ')) {
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length <= maxChars) cur = cand;
    else {
      if (cur) out.push(cur);
      if (out.length === maxLines) { const l = out[maxLines - 1]; out[maxLines - 1] = `${l.length >= maxChars ? l.slice(0, maxChars - 1) : l}…`; return out; }
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 1)}…` : w;
    }
  }
  if (cur) {
    if (out.length < maxLines) out.push(cur);
    else if (!out[maxLines - 1].endsWith('…')) out[maxLines - 1] = `${out[maxLines - 1].slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return out;
}

const txs = (ls: string[], x: number, y: number, lh: number, a: string) => ls.map((l, i) => `<text x="${x}" y="${y + i * lh}" ${a}>${escapeXml(l)}</text>`).join('');

function barSvg(b: LayoutBarrier): string {
  const eff = EFFECTIVENESS_COLORS[b.barrier.effectiveness], df = b.barrier.degradationFactors.length;
  const meta = [b.barrier.pfd?.trim() ? `PFD ${b.barrier.pfd.trim()}` : '', b.barrier.owner.trim()].filter(Boolean).join(' · ');
  return `<g class="bw-barrier" data-id="${escapeXml(b.id)}"><rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="7" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.25" filter="url(#bw-shadow)"/><rect x="${b.x}" y="${b.y}" width="6" height="${b.height}" rx="3" fill="${eff.fill}"/><rect x="${b.x + 12}" y="${b.y + 8}" width="36" height="16" rx="4" fill="#eef2f6"/><text x="${b.x + 30}" y="${b.y + 19}" text-anchor="middle" font-size="9" font-weight="700" fill="#334155">${escapeXml(BARRIER_TYPE_SHORT[b.barrier.barrierType])}</text><rect x="${b.x + 54}" y="${b.y + 8}" width="68" height="16" rx="8" fill="${eff.tint}"/><text x="${b.x + 88}" y="${b.y + 19}" text-anchor="middle" font-size="9" font-weight="600" fill="${eff.ink}">${escapeXml(EFFECTIVENESS_LABELS[b.barrier.effectiveness])}</text>${df > 0 ? `<rect x="${b.x + b.width - 36}" y="${b.y + 8}" width="28" height="16" rx="8" fill="#fef3c7" stroke="#f59e0b" stroke-width="0.75"/><text x="${b.x + b.width - 22}" y="${b.y + 19}" text-anchor="middle" font-size="9" font-weight="700" fill="#92400e">DF ${df}</text>` : ''}${txs(wrapText(b.barrier.title || 'Barrier', 20, 2), b.x + 14, b.y + 40, 15, 'font-size="11.5" font-weight="600" fill="#18212d"')}${meta ? `<text x="${b.x + 14}" y="${b.y + b.height - 10}" font-size="9.5" fill="#4a5567">${escapeXml(wrapText(meta, 26, 1)[0])}</text>` : ''}</g>`;
}

export function renderBowtieSvg(diagram: BowtieDiagram): string {
  const lo = layoutBowtie(diagram), hz = lo.hazard, te = lo.topEvent, tl = wrapText(te.title || 'Top Event', 14, 3);
  const conns = lo.connectors.map((c) => `<path d="${c.d}" fill="none" stroke="${c.kind === 'hazard-to-top' ? '#92400e' : '#94a3b8'}" stroke-width="2"${c.kind === 'hazard-to-top' ? ' stroke-dasharray="5 4"' : ''}/>`).join('');
  const card = (cls: string, id: string, b: Box, fl: string, st: string, tg: string, tf: string, mt: string | undefined, mf: string, mo: number, tt: string, sp?: string) =>
    `<g class="${cls}" data-id="${escapeXml(id)}"><rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="8" fill="${fl}" stroke="${st}" stroke-width="1.5" filter="url(#bw-shadow)"/>${sp ? `<rect x="${b.x + b.width - 7}" y="${b.y}" width="7" height="${b.height}" rx="3" fill="${sp}"/>` : ''}<text x="${b.x + 12}" y="${b.y + 18}" font-size="9" font-weight="700" letter-spacing="0.6" fill="${tf}">${tg}</text>${mt ? `<text x="${b.x + b.width - mo}" y="${b.y + 18}" text-anchor="end" font-size="9.5" font-weight="600" fill="${mf}">${escapeXml(wrapText(mt, 16, 1)[0])}</text>` : ''}${txs(wrapText(tt, 23, 2), b.x + 12, b.y + 38, 16, 'font-size="12" font-weight="600" fill="#18212d"')}</g>`;
  const ts = lo.threats.map((t) => card('bw-threat', t.id, t, '#eff6ff', '#2563eb', 'THREAT', '#1d4ed8', t.threat.frequency?.trim(), '#1e40af', 10, t.threat.title || 'Threat') + t.barriers.map(barSvg).join('')).join('');
  const cs = lo.consequences.map((c) => { const ac = escapeXml(c.consequence.riskColor?.trim() || '#be123c'); return c.barriers.map(barSvg).join('') + card('bw-consequence', c.id, c, '#fff1f2', ac, 'CONSEQUENCE', '#9f1239', c.consequence.severity?.trim(), '#881337', 14, c.consequence.title || 'Consequence', ac); }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${lo.width} ${lo.height}" width="${lo.width}" height="${lo.height}" font-family="'Segoe UI Variable Text', 'IBM Plex Sans', system-ui, sans-serif"><title>${escapeXml(diagram.name || 'Bowtie Diagram')}</title><defs><pattern id="bw-hazard-stripes" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="14" height="14" fill="#facc15"/><rect width="7" height="14" fill="#18212d"/></pattern><radialGradient id="bw-top-grad" cx="35%" cy="30%" r="70%"><stop offset="0%" stop-color="#fb923c"/><stop offset="55%" stop-color="#ea580c"/><stop offset="100%" stop-color="#b91c1c"/></radialGradient><filter id="bw-shadow" x="-8%" y="-8%" width="116%" height="124%"><feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="#18212d" flood-opacity="0.1"/></filter></defs><rect width="${lo.width}" height="${lo.height}" fill="#f8fafc"/><g class="bw-connectors">${conns}</g>${ts}${cs}<g class="bw-hazard"><rect x="${hz.x}" y="${hz.y}" width="${hz.width}" height="${hz.height}" rx="8" fill="#fffbeb" stroke="#18212d" stroke-width="1.75" filter="url(#bw-shadow)"/><rect x="${hz.x + 1}" y="${hz.y + 1}" width="${hz.width - 2}" height="20" rx="7" fill="url(#bw-hazard-stripes)"/><rect x="${hz.x + 1}" y="${hz.y + 14}" width="${hz.width - 2}" height="7" fill="url(#bw-hazard-stripes)"/><rect x="${hz.x + hz.width / 2 - 34}" y="${hz.y + 4}" width="68" height="14" rx="3" fill="#18212d"/><text x="${hz.x + hz.width / 2}" y="${hz.y + 14}" text-anchor="middle" font-size="9" font-weight="700" letter-spacing="0.8" fill="#facc15">HAZARD</text>${txs(wrapText(hz.title || 'Hazard', 26, 2), hz.x + hz.width / 2, hz.y + 44, 16, 'text-anchor="middle" font-size="13" font-weight="700" fill="#18212d"')}</g><g class="bw-top-event"><circle cx="${te.cx}" cy="${te.cy}" r="${te.r}" fill="url(#bw-top-grad)" stroke="#9a3412" stroke-width="2.5" filter="url(#bw-shadow)"/><text x="${te.cx}" y="${te.cy - 28}" text-anchor="middle" font-size="9" font-weight="700" letter-spacing="0.8" fill="#ffedd5">TOP EVENT</text>${txs(tl, te.cx, te.cy - ((tl.length - 1) * 15) / 2 + 8, 15, 'text-anchor="middle" font-size="12" font-weight="700" fill="#ffffff"')}</g></svg>`;
}
