// 5-Year Revalidation & MOC Diff Engine, Standard MOC List Import, and Extra Report Attachments.
import { strFromU8 } from 'fflate';
import { moved, newId } from '../study/columns';
import { buildIndex, causeCountLabel, linkedItems, type Entries, type Entry, type Index, type StudyRecord } from '../study/model';
import { filledCauseGroups, locate, walkScenarios, type CauseGroup } from '../study/study-walk';
import { colLetter, excelSerialToIso, parseCsvGrid, readXlsxRows } from '../study/ooxml';
import { matrixOf, ratingOf, ratingText, type Matrix } from '../study/risk';

export const REVALIDATION_ID = 'setup:revalidation';
export const REVALIDATION_NAME = 'revalidation' as const;
export const ATTACHMENTS_ID = 'setup:attachments';
export const ATTACHMENTS_NAME = 'attachments' as const;

export const normalizeText = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();
const NODE_NUM_BASE = ['number', 'nodeNumber', 'node_number'];

export function extractNodeNumber(node: Pick<Entry, 'text' | 'values'>): string | null {
  for (const k of NODE_NUM_BASE) { const v = (node.values[`col.${k}`] ?? node.values[k])?.trim(); if (v) return normalizeText(v); }
  const t = node.text.trim();
  const m = t.match(/^(?:node\s*#?\s*|n[-_.\s]*)(\d+[a-z]?)(?:\s*[:.\-\u2013\u2014)\s]|$)/i) ?? t.match(/^(\d+[a-z]?)\s*[:.\-\u2013\u2014)]\s+/i);
  return m?.[1] ? m[1].toLowerCase() : null;
}

const normCoreName = (t: string) => normalizeText(t.trim().replace(/^(?:node\s*#?\s*\d+[a-z]?\s*[:.\-\u2013\u2014)]*\s*)/i, '').trim() || t);
const padIso = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);

export function parseIsoDate(raw: string | Date | undefined | null): string | null {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  const t = raw.trim();
  if (!t) return null;
  const iso = t.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (iso) { const r = padIso(Number(iso[1]), Number(iso[2]), Number(iso[3])); if (r) return r; }
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) { const r = padIso(Number(us[3]), Number(us[1]), Number(us[2])); if (r) return r; }
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export type DiffStatus = 'added' | 'removed' | 'modified' | 'unchanged';
export type FieldChange = { field: string; before: string; after: string };
/**
 * Node-level counts. `addedCauses` / `removedCauses` / `modifiedCauses` count consequence deltas
 * (one per scenario); `addedCauseRecords` / `removedCauseRecords` count whole causes added or removed.
 */
export type NodeDelta = { status: DiffStatus; baselineId?: string; currentId?: string; nodeNumber?: string | null; baselineName?: string; currentName?: string; displayName: string; fieldChanges: FieldChange[]; addedDeviations: string[]; removedDeviations: string[]; addedCauses: number; removedCauses: number; modifiedCauses: number; addedCauseRecords?: number; removedCauseRecords?: number };
/** One consequence (scenario) added, removed or changed; the cause wording is read from its cause. Ids are scenario ids. */
export type CauseDelta = { status: 'added' | 'removed' | 'modified'; nodeName: string; nodeId?: string; deviationName: string; baselineId?: string; currentId?: string; baselineCause?: string; currentCause?: string; baselineConsequence?: string; currentConsequence?: string; changes: FieldChange[]; baselineRef?: string; currentRef?: string };
export type SafeguardDelta = { status: 'added' | 'removed'; nodeName: string; nodeId?: string; deviationName: string; causeText: string; consequence?: string; ref?: string; itemId: string; text: string };
export type RiskDirection = 'increased' | 'decreased' | 'changed' | 'added' | 'removed';
/** `causeId` is the SCENARIO id the rating belongs to. */
export type RiskRatingDelta = { nodeName: string; nodeId?: string; deviationName: string; causeText: string; consequence?: string; ref?: string; causeId: string; stageId: string; stageName: string; beforeRating: string; afterRating: string; beforeRiskIndex: number | null; afterRiskIndex: number | null; direction: RiskDirection };
export type RecommendationLifecycle = 'added' | 'closed' | 'open' | 'overdue';
export type RecommendationDelta = { lifecycle: RecommendationLifecycle; baselineId?: string; currentId?: string; text: string; baselineStatus: string; currentStatus: string; owner: string; dueDate: string; isOverdue: boolean; daysOverdue: number; closedReason?: 'marked-closed' | 'removed-from-study'; nodeNames: string[] };
export type RevalidationDiffSummary = { nodesAdded: number; nodesRemoved: number; nodesModified: number; nodesUnchanged: number; causesAdded: number; causesRemoved: number; causesModified: number; safeguardsAdded: number; safeguardsRemoved: number; riskRatingsChanged: number; riskIncreased: number; riskDecreased: number; recommendationsAdded: number; recommendationsClosed: number; recommendationsStillOpen: number; recommendationsOverdue: number; totalBaselineRecommendations: number; totalCurrentRecommendations: number };
export type RevalidationDiff = { asOfDate: string; nodes: NodeDelta[]; causes: CauseDelta[]; safeguards: SafeguardDelta[]; riskChanges: RiskRatingDelta[]; recommendations: RecommendationDelta[]; summary: RevalidationDiffSummary };
export type DiffOptions = { today?: string | Date };

const CLOSED_RE = /^(closed|complete|completed|done|implemented|verified|resolved|cancelled|canceled|rejected|superseded|withdrawn)$/i;
const STATUS_BASE = ['status', 'state', 'rec.status', 'action.status'];
const DUE_BASE = ['dueDate', 'due_date', 'due', 'targetDate', 'target_date', 'deadline'];
const OWNER_BASE = ['owner', 'responsible', 'assignee', 'actionParty', 'action_party'];

function firstVal(values: Record<string, string>, baseKeys: string[]): string {
  for (const k of baseKeys) { const v = (values[k] ?? values[`col.${k}`])?.trim(); if (v) return v; }
  const low = new Map<string, string>();
  for (const [k, v] of Object.entries(values)) if (v.trim()) low.set(k.toLowerCase(), v.trim());
  for (const k of baseKeys) { const v = low.get(k.toLowerCase()) ?? low.get(`col.${k.toLowerCase()}`); if (v) return v; }
  return '';
}
const recStatus = (e: Entry) => firstVal(e.values, STATUS_BASE);
const recOwner = (e: Entry) => firstVal(e.values, OWNER_BASE);
const recDue = (e: Entry) => { const r = firstVal(e.values, DUE_BASE); return parseIsoDate(r) ?? r; };

function describeRisk(matrix: Matrix, entry: Entry, stageId: string): { text: string; index: number | null } {
  if (matrix.stages.length > 0 && matrix.risks.length > 0) {
    const r = ratingOf(matrix, entry, stageId), label = ratingText(r);
    if (label) { const idx = r.worst ? matrix.risks.findIndex((rk) => rk.id === r.worst!.risk.id) : -1; return { text: label, index: idx >= 0 ? idx : null }; }
  }
  const l = entry.values[`risk.${stageId}.l`]?.trim() ?? '';
  const sevs = Object.entries(entry.values).filter(([k, v]) => k.startsWith(`risk.${stageId}.s.`) && v.trim()).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v.trim());
  return !l && !sevs.length ? { text: '', index: null } : { text: `${sevs.join('/') || '?'}-${l || '?'}`, index: null };
}

function matchEntries(baseList: Entry[], currList: Entry[], keyFns: ((e: Entry) => string | null)[]) {
  const usedB = new Set<string>(), usedC = new Set<string>(), pairs: { base: Entry; curr: Entry }[] = [], currById = new Map(currList.map((e) => [e.id, e]));
  for (const b of baseList) { const c = currById.get(b.id); if (c && !usedC.has(c.id)) { pairs.push({ base: b, curr: c }); usedB.add(b.id); usedC.add(c.id); } }
  for (const fn of keyFns) {
    if (usedB.size === baseList.length || usedC.size === currList.length) break;
    const buckets = new Map<string, Entry[]>();
    for (const c of currList) if (!usedC.has(c.id)) { const k = fn(c); if (k) { let l = buckets.get(k); if (!l) buckets.set(k, (l = [])); l.push(c); } }
    for (const b of baseList) if (!usedB.has(b.id)) { const k = fn(b), l = k ? buckets.get(k) : undefined; if (l?.length) { const c = l.shift()!; pairs.push({ base: b, curr: c }); usedB.add(b.id); usedC.add(c.id); } }
  }
  return { pairs, added: currList.filter((c) => !usedC.has(c.id)), removed: baseList.filter((b) => !usedB.has(b.id)) };
}

/**
 * Pairs the causes of two versions of one deviation. Tried in turn: the same record (the cause id, or
 * any of its scenario ids — scenario ids survive the file-version-4 upgrade that created cause records),
 * the same cause wording, then any shared consequence wording (a cause that was reworded).
 */
function matchCauseGroups(baseList: CauseGroup[], currList: CauseGroup[]) {
  const keyFns: ((g: CauseGroup) => string[])[] = [
    (g) => [g.cause.id, ...g.scenarios.map((s) => s.id)],
    (g) => [normalizeText(g.text)].filter(Boolean),
    (g) => g.scenarios.map((s) => normalizeText(s.detail)).filter(Boolean),
  ];
  const usedB = new Set<CauseGroup>(), usedC = new Set<CauseGroup>(), pairs: { base: CauseGroup; curr: CauseGroup }[] = [];
  for (const fn of keyFns) {
    if (usedB.size === baseList.length || usedC.size === currList.length) break;
    const buckets = new Map<string, CauseGroup[]>();
    for (const c of currList) if (!usedC.has(c)) for (const k of fn(c)) { let l = buckets.get(k); if (!l) buckets.set(k, (l = [])); l.push(c); }
    for (const b of baseList) {
      if (usedB.has(b)) continue;
      for (const k of fn(b)) {
        const c = buckets.get(k)?.find((x) => !usedC.has(x));
        if (c) { pairs.push({ base: b, curr: c }); usedB.add(b); usedC.add(c); break; }
      }
    }
  }
  return { pairs, added: currList.filter((c) => !usedC.has(c)), removed: baseList.filter((b) => !usedB.has(b)) };
}

const byName = (e: Entry) => normalizeText(e.text) || null;
const byCore = (e: Entry) => normCoreName(e.text) || null;
const byDetail = (e: Entry) => normalizeText(e.detail) || null;

function itemNodeNames(entries: Entries): Map<string, string[]> {
  const sets = new Map<string, Set<string>>();
  for (const e of entries.values()) {
    if (e.kind !== 'link' || !e.item || !e.parent) continue;
    const nm = locate(entries, e.parent)?.node.text.trim();
    if (nm) { let s = sets.get(e.item); if (!s) sets.set(e.item, (s = new Set())); s.add(nm); }
  }
  const out = new Map<string, string[]>();
  for (const [id, s] of sets) out.set(id, [...s]);
  return out;
}

/** Scenario id -> worksheet ref (1.1.1 or 1.1.1a). */
function refsOf(entries: Entries, index: Index): Map<string, string> {
  const out = new Map<string, string>();
  for (const slot of walkScenarios(entries, index)) out.set(slot.scenario.id, slot.ref);
  return out;
}

export function diffStudies(baseline: StudyRecord[], current: StudyRecord[], options: DiffOptions = {}): RevalidationDiff {
  const asOfDate = parseIsoDate(options.today) ?? new Date().toISOString().slice(0, 10);
  const baseE: Entries = new Map(baseline.map((r) => [r.id, r])), currE: Entries = new Map(current.map((r) => [r.id, r]));
  const baseI = buildIndex(baseE), currI = buildIndex(currE), bMat = matrixOf(baseE), cMat = matrixOf(currE);
  const effB = bMat.stages.length ? bMat : cMat, effC = cMat.stages.length ? cMat : bMat;
  const bRefs = refsOf(baseE, baseI), cRefs = refsOf(currE, currI);

  const nodes: NodeDelta[] = [], causes: CauseDelta[] = [], safeguards: SafeguardDelta[] = [], riskChanges: RiskRatingDelta[] = [];
  const kids = (idx: Index, id: string, kind: Entry['kind']) => idx.childrenOf(id).filter((x) => x.kind === kind);
  const baseGroups = (devId: string) => filledCauseGroups(baseI, devId, baseE);
  const currGroups = (devId: string) => filledCauseGroups(currI, devId, currE);

  type Where = { nodeName: string; nodeId: string | undefined; deviationName: string };
  /** One consequence added or removed, with its safeguards. */
  const emitScen = (status: 'added' | 'removed', sc: Entry, causeText: string, where: Where) => {
    const { nodeName, nodeId, deviationName } = where;
    const np = nodeId ? { nodeId } : {};
    const added = status === 'added';
    const entries = added ? currE : baseE, idx = added ? currI : baseI;
    const ref = (added ? cRefs : bRefs).get(sc.id);
    causes.push({
      status, nodeName, ...np, deviationName, changes: [],
      ...(added ? { currentId: sc.id, currentCause: causeText, currentConsequence: sc.detail } : { baselineId: sc.id, baselineCause: causeText, baselineConsequence: sc.detail }),
      ...(ref ? (added ? { currentRef: ref } : { baselineRef: ref }) : {}),
    });
    for (const { item } of linkedItems(entries, idx, sc.id, 'safeguard')) safeguards.push({ status, nodeName, ...np, deviationName, causeText, consequence: sc.detail, ...(ref ? { ref } : {}), itemId: item.id, text: item.text });
  };
  /** Whole causes added or removed: one delta per consequence. */
  const emitGroups = (status: 'added' | 'removed', groups: CauseGroup[], where: Where) => {
    let consequences = 0;
    for (const g of groups) for (const sc of g.scenarios) { emitScen(status, sc, g.text, where); consequences++; }
    return { causes: groups.length, consequences };
  };

  const nodeMatch = matchEntries(baseI.nodes, currI.nodes, [byName, byCore, extractNodeNumber]);
  for (const node of nodeMatch.added) {
    const nm = node.text.trim() || '(Untitled node)', devs = kids(currI, node.id, 'deviation');
    let ac = 0, acr = 0;
    for (const d of devs) { const n = emitGroups('added', currGroups(d.id), { nodeName: nm, nodeId: node.id, deviationName: d.text.trim() || '(Untitled deviation)' }); ac += n.consequences; acr += n.causes; }
    nodes.push({ status: 'added', currentId: node.id, nodeNumber: extractNodeNumber(node), currentName: node.text, displayName: nm, fieldChanges: [], addedDeviations: devs.map((d) => d.text), removedDeviations: [], addedCauses: ac, removedCauses: 0, modifiedCauses: 0, addedCauseRecords: acr, removedCauseRecords: 0 });
  }
  for (const node of nodeMatch.removed) {
    const nm = node.text.trim() || '(Untitled node)', devs = kids(baseI, node.id, 'deviation');
    let rc = 0, rcr = 0;
    for (const d of devs) { const n = emitGroups('removed', baseGroups(d.id), { nodeName: nm, nodeId: undefined, deviationName: d.text.trim() || '(Untitled deviation)' }); rc += n.consequences; rcr += n.causes; }
    nodes.push({ status: 'removed', baselineId: node.id, nodeNumber: extractNodeNumber(node), baselineName: node.text, displayName: nm, fieldChanges: [], addedDeviations: [], removedDeviations: devs.map((d) => d.text), addedCauses: 0, removedCauses: rc, modifiedCauses: 0, addedCauseRecords: 0, removedCauseRecords: rcr });
  }

  for (const { base, curr } of nodeMatch.pairs) {
    const nodeName = curr.text.trim() || base.text.trim() || '(Untitled node)', fieldChanges: FieldChange[] = [];
    if (normalizeText(base.text) !== normalizeText(curr.text)) fieldChanges.push({ field: 'Node Name', before: base.text, after: curr.text });
    if (normalizeText(base.detail) !== normalizeText(curr.detail)) fieldChanges.push({ field: 'Design Intent', before: base.detail, after: curr.detail });
    for (const k of [...new Set([...Object.keys(base.values), ...Object.keys(curr.values)])].sort()) {
      const bv = base.values[k]?.trim() ?? '', cv = curr.values[k]?.trim() ?? '';
      if (normalizeText(bv) !== normalizeText(cv)) fieldChanges.push({ field: k.replace(/^col\./, ''), before: bv, after: cv });
    }
    const devMatch = matchEntries(kids(baseI, base.id, 'deviation'), kids(currI, curr.id, 'deviation'), [byName]);
    let addedCauses = 0, removedCauses = 0, modifiedCauses = 0, addedCauseRecords = 0, removedCauseRecords = 0, childChanged = devMatch.added.length > 0 || devMatch.removed.length > 0;
    for (const d of devMatch.added) { const n = emitGroups('added', currGroups(d.id), { nodeName, nodeId: curr.id, deviationName: d.text }); addedCauses += n.consequences; addedCauseRecords += n.causes; }
    for (const d of devMatch.removed) { const n = emitGroups('removed', baseGroups(d.id), { nodeName, nodeId: curr.id, deviationName: d.text }); removedCauses += n.consequences; removedCauseRecords += n.causes; }

    for (const { base: bDev, curr: cDev } of devMatch.pairs) {
      const devName = cDev.text.trim() || bDev.text.trim() || '(Untitled deviation)';
      const where: Where = { nodeName, nodeId: curr.id, deviationName: devName };
      const gMatch = matchCauseGroups(baseGroups(bDev.id), currGroups(cDev.id));
      if (gMatch.added.length || gMatch.removed.length) childChanged = true;
      const ga = emitGroups('added', gMatch.added, where), gr = emitGroups('removed', gMatch.removed, where);
      addedCauses += ga.consequences; addedCauseRecords += ga.causes;
      removedCauses += gr.consequences; removedCauseRecords += gr.causes;

      for (const { base: bG, curr: cG } of gMatch.pairs) {
        // Consequences of one cause: same record, same wording, or (when single-consequence on both sides) the lone consequence.
        const onlyOne = bG.scenarios.length === 1 && cG.scenarios.length === 1;
        const scMatch = matchEntries(bG.scenarios, cG.scenarios, onlyOne ? [byDetail, () => '#0'] : [byDetail]);
        if (scMatch.added.length || scMatch.removed.length) childChanged = true;
        for (const sc of scMatch.added) { emitScen('added', sc, cG.text, where); addedCauses++; }
        for (const sc of scMatch.removed) { emitScen('removed', sc, bG.text, where); removedCauses++; }
        // A reworded cause is one change, reported on its first matched consequence.
        let causeReworded = normalizeText(bG.text) !== normalizeText(cG.text);

        for (const { base: bSc, curr: cSc } of scMatch.pairs) {
          const changes: FieldChange[] = [];
          const ref = cRefs.get(cSc.id), bRef = bRefs.get(bSc.id);
          if (causeReworded) { changes.push({ field: 'Cause', before: bG.text, after: cG.text }); causeReworded = false; }
          if (normalizeText(bSc.detail) !== normalizeText(cSc.detail)) changes.push({ field: 'Consequence', before: bSc.detail, after: cSc.detail });

          const sgMatch = matchEntries(linkedItems(baseE, baseI, bSc.id, 'safeguard').map((x) => x.item), linkedItems(currE, currI, cSc.id, 'safeguard').map((x) => x.item), [byName]);
          const sgWhere = { nodeName, nodeId: curr.id, deviationName: devName, causeText: cG.text, consequence: cSc.detail, ...(ref ? { ref } : {}) };
          for (const sg of sgMatch.added) { childChanged = true; safeguards.push({ status: 'added', ...sgWhere, itemId: sg.id, text: sg.text }); }
          for (const sg of sgMatch.removed) { childChanged = true; safeguards.push({ status: 'removed', ...sgWhere, itemId: sg.id, text: sg.text }); }

          const stages = new Map<string, string>();
          for (const s of effB.stages) stages.set(s.id, s.name);
          for (const s of effC.stages) if (!stages.has(s.id)) stages.set(s.id, s.name);
          for (const e of [bSc, cSc]) for (const k of Object.keys(e.values)) { const m = /^risk\.([^.]+)\.(?:l|s\..+)$/.exec(k); if (m?.[1] && !stages.has(m[1])) stages.set(m[1], m[1]); }

          for (const [stageId, stageName] of stages) {
            const bR = describeRisk(effB, bSc, stageId), aR = describeRisk(effC, cSc, stageId);
            if (normalizeText(bR.text) !== normalizeText(aR.text)) {
              childChanged = true;
              const direction: RiskDirection = !bR.text && aR.text ? 'added' : bR.text && !aR.text ? 'removed' : bR.index !== null && aR.index !== null ? (aR.index > bR.index ? 'increased' : aR.index < bR.index ? 'decreased' : 'changed') : 'changed';
              riskChanges.push({ nodeName, nodeId: curr.id, deviationName: devName, causeText: cG.text, consequence: cSc.detail, ...(ref ? { ref } : {}), causeId: cSc.id, stageId, stageName, beforeRating: bR.text || 'Unrated', afterRating: aR.text || 'Unrated', beforeRiskIndex: bR.index, afterRiskIndex: aR.index, direction });
            }
          }
          if (changes.length) {
            childChanged = true; modifiedCauses++;
            causes.push({ status: 'modified', nodeName, nodeId: curr.id, deviationName: devName, baselineId: bSc.id, currentId: cSc.id, baselineCause: bG.text, currentCause: cG.text, baselineConsequence: bSc.detail, currentConsequence: cSc.detail, changes, ...(bRef ? { baselineRef: bRef } : {}), ...(ref ? { currentRef: ref } : {}) });
          }
        }
      }
    }
    nodes.push({ status: fieldChanges.length > 0 || childChanged ? 'modified' : 'unchanged', baselineId: base.id, currentId: curr.id, nodeNumber: extractNodeNumber(curr) ?? extractNodeNumber(base), baselineName: base.text, currentName: curr.text, displayName: nodeName, fieldChanges, addedDeviations: devMatch.added.map((d) => d.text), removedDeviations: devMatch.removed.map((d) => d.text), addedCauses, removedCauses, modifiedCauses, addedCauseRecords, removedCauseRecords });
  }

  const bItemNodes = itemNodeNames(baseE), cItemNodes = itemNodeNames(currE), recMatch = matchEntries(baseI.items.recommendation, currI.items.recommendation, [byName]);
  const recommendations: RecommendationDelta[] = [];
  const overDays = (st: string, due: string) => { const iso = parseIsoDate(due); return !CLOSED_RE.test(st.trim()) && iso ? Math.max(0, daysBetween(iso, asOfDate)) : 0; };

  for (const r of recMatch.added) {
    const st = recStatus(r) || 'Open', due = recDue(r), days = overDays(st, due);
    recommendations.push({ lifecycle: 'added', currentId: r.id, text: r.text, baselineStatus: '', currentStatus: st, owner: recOwner(r), dueDate: due, isOverdue: days > 0, daysOverdue: days, nodeNames: cItemNodes.get(r.id) ?? [] });
  }
  for (const r of recMatch.removed) {
    recommendations.push({ lifecycle: 'closed', baselineId: r.id, text: r.text, baselineStatus: recStatus(r) || 'Open', currentStatus: 'Removed / Closed', owner: recOwner(r), dueDate: recDue(r), isOverdue: false, daysOverdue: 0, closedReason: 'removed-from-study', nodeNames: bItemNodes.get(r.id) ?? [] });
  }
  for (const { base, curr } of recMatch.pairs) {
    const bSt = recStatus(base) || 'Open', cSt = recStatus(curr) || 'Open', due = recDue(curr) || recDue(base), closed = CLOSED_RE.test(cSt.trim()), days = overDays(cSt, due);
    recommendations.push({ lifecycle: closed ? 'closed' : days > 0 ? 'overdue' : 'open', baselineId: base.id, currentId: curr.id, text: curr.text, baselineStatus: bSt, currentStatus: cSt, owner: recOwner(curr) || recOwner(base), dueDate: due, isOverdue: days > 0, daysOverdue: days, ...(closed ? { closedReason: 'marked-closed' as const } : {}), nodeNames: cItemNodes.get(curr.id) ?? [] });
  }

  const cnt = <T>(a: T[], fn: (x: T) => boolean) => a.reduce((n, x) => n + (fn(x) ? 1 : 0), 0);
  return {
    asOfDate, nodes, causes, safeguards, riskChanges, recommendations,
    summary: {
      nodesAdded: cnt(nodes, (n) => n.status === 'added'), nodesRemoved: cnt(nodes, (n) => n.status === 'removed'), nodesModified: cnt(nodes, (n) => n.status === 'modified'), nodesUnchanged: cnt(nodes, (n) => n.status === 'unchanged'),
      causesAdded: cnt(causes, (c) => c.status === 'added'), causesRemoved: cnt(causes, (c) => c.status === 'removed'), causesModified: cnt(causes, (c) => c.status === 'modified'),
      safeguardsAdded: cnt(safeguards, (s) => s.status === 'added'), safeguardsRemoved: cnt(safeguards, (s) => s.status === 'removed'),
      riskRatingsChanged: riskChanges.length, riskIncreased: cnt(riskChanges, (r) => r.direction === 'increased'), riskDecreased: cnt(riskChanges, (r) => r.direction === 'decreased'),
      recommendationsAdded: cnt(recommendations, (r) => r.lifecycle === 'added'), recommendationsClosed: cnt(recommendations, (r) => r.lifecycle === 'closed'),
      recommendationsStillOpen: cnt(recommendations, (r) => r.lifecycle === 'open' || r.lifecycle === 'overdue'), recommendationsOverdue: cnt(recommendations, (r) => r.isOverdue),
      totalBaselineRecommendations: baseI.items.recommendation.length, totalCurrentRecommendations: currI.items.recommendation.length,
    },
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const countPart = (consequences: number, causeRecords: number | undefined) =>
  causeRecords ? causeCountLabel(causeRecords, consequences) : plural(consequences, 'consequence', 'consequences');

/** "+1 cause, 3 consequences", "2 modified consequences", "-1 consequence" for a node delta. */
export function nodeCauseParts(n: NodeDelta): string[] {
  return [
    n.addedCauses ? `+${countPart(n.addedCauses, n.addedCauseRecords)}` : '',
    n.modifiedCauses ? `${n.modifiedCauses} modified ${n.modifiedCauses === 1 ? 'consequence' : 'consequences'}` : '',
    n.removedCauses ? `-${countPart(n.removedCauses, n.removedCauseRecords)}` : '',
  ].filter(Boolean);
}

/** "1.1.1a Cause → Consequence": how a consequence is named in deltas. */
export function consequenceLabel(ref: string | undefined, cause: string | undefined, consequence: string | undefined): string {
  const c = cause?.trim() || '(no cause written)';
  const q = consequence?.trim();
  return `${ref ? `${ref} ` : ''}${c}${q ? ` → ${q}` : ''}`;
}

export type ReportTable = { headers: string[]; rows: string[][] };
export type ChangeLogSection = { id: string; title: string; intro?: string; bullets?: string[]; table?: ReportTable };
export type RevalidationChangeLogMeta = { studyTitle?: string; baselineLabel?: string; baselineDate?: string; revalidationDate?: string; nextDueDate?: string; facilitator?: string; regulatoryBasis?: string; mocs?: MocItem[] };
export type RevalidationChangeLog = { title: string; generatedAt: string; summary: RevalidationDiffSummary; sections: ChangeLogSection[]; markdown: string };

const escMd = (v: string) => v.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || '—';
const mdTable = (t: ReportTable) => [`| ${t.headers.map(escMd).join(' | ')} |`, `| ${t.headers.map(() => '---').join(' | ')} |`, ...t.rows.map((r) => `| ${r.map(escMd).join(' | ')} |`)].join('\n');

export function formatRevalidationChangeLog(diff: RevalidationDiff, meta: RevalidationChangeLogMeta = {}): RevalidationChangeLog {
  const title = meta.studyTitle ? `PHA 5-Year Revalidation Change Log — ${meta.studyTitle}` : 'PHA 5-Year Revalidation Change Log';
  const generatedAt = meta.revalidationDate || diff.asOfDate;
  const bullets = [
    meta.baselineLabel ? `Baseline Study: ${meta.baselineLabel}${meta.baselineDate ? ` (${meta.baselineDate})` : ''}` : meta.baselineDate ? `Baseline Date: ${meta.baselineDate}` : '',
    `Revalidation Date: ${generatedAt}`,
    meta.nextDueDate ? `Next Revalidation Due: ${meta.nextDueDate}` : '',
    meta.facilitator ? `Facilitator / Lead: ${meta.facilitator}` : '',
    `Regulatory Basis: ${meta.regulatoryBasis || 'OSHA 29 CFR 1910.119(e)(6) / EPA RMP 5-Year Revalidation'}`,
  ].filter(Boolean);

  const s = diff.summary, cn = diff.nodes.filter((n) => n.status !== 'unchanged');
  const sec = (id: string, t: string, intro: string, headers: string[], rows: string[][]): ChangeLogSection => ({ id, title: t, intro, ...(rows.length ? { table: { headers, rows } } : {}) });
  const sections: ChangeLogSection[] = [
    {
      id: 'summary', title: '1. Executive Summary', bullets,
      table: {
        headers: ['Category', 'Added', 'Modified', 'Removed / Closed', 'Open / Overdue'],
        rows: [
          ['Nodes', String(s.nodesAdded), String(s.nodesModified), String(s.nodesRemoved), `${s.nodesUnchanged} unchanged`],
          ['Causes / Consequences', String(s.causesAdded), String(s.causesModified), String(s.causesRemoved), '—'],
          ['Safeguards', String(s.safeguardsAdded), '—', String(s.safeguardsRemoved), '—'],
          ['Risk Ratings', `${s.riskIncreased} increased`, `${s.riskRatingsChanged} total changed`, `${s.riskDecreased} decreased`, '—'],
          ['Recommendations', String(s.recommendationsAdded), '—', `${s.recommendationsClosed} closed`, `${s.recommendationsStillOpen} still open (${s.recommendationsOverdue} overdue)`],
        ],
      },
    },
    sec('nodes', '2. Node Changes', cn.length ? `${cn.length} node(s) changed since the baseline study.` : 'No nodes were added, removed, or modified relative to the baseline study.', ['Status', 'Node', 'Details'],
      cn.map((n) => [n.status.toUpperCase(), n.displayName, [...n.fieldChanges.map((f) => `${f.field}: "${f.before || '—'}" -> "${f.after || '—'}"`), n.addedDeviations.length && `+${n.addedDeviations.length} deviation(s)`, n.removedDeviations.length && `-${n.removedDeviations.length} deviation(s)`, ...nodeCauseParts(n)].filter(Boolean).join('; ') || 'Structure updated'])),
    sec('causes', '3. Cause & Consequence Changes', diff.causes.length ? `${diff.causes.length} consequence delta(s) identified.` : 'No causes or consequences were added, removed, or modified.', ['Status', 'Node', 'Deviation', 'Cause / Change'],
      diff.causes.map((c) => [c.status.toUpperCase(), c.nodeName, c.deviationName, c.status === 'modified' ? c.changes.map((ch) => `${ch.field}: "${ch.before}" -> "${ch.after}"`).join('; ') : c.status === 'added' ? consequenceLabel(c.currentRef, c.currentCause, c.currentConsequence) : consequenceLabel(c.baselineRef, c.baselineCause, c.baselineConsequence)])),
    sec('safeguards', '4. Safeguard Changes', diff.safeguards.length ? `${s.safeguardsAdded} safeguard(s) added, ${s.safeguardsRemoved} removed.` : 'No safeguards were added or removed.', ['Change', 'Node', 'Deviation', 'Cause', 'Safeguard'],
      diff.safeguards.map((sg) => [sg.status === 'added' ? 'ADDED' : 'REMOVED', sg.nodeName, sg.deviationName, consequenceLabel(sg.ref, sg.causeText, sg.consequence), sg.text])),
    sec('risk', '5. Risk Rating Changes', diff.riskChanges.length ? `${diff.riskChanges.length} risk rating change(s) (${s.riskIncreased} increased, ${s.riskDecreased} decreased).` : 'No scenario risk ratings changed.', ['Node', 'Deviation', 'Cause', 'Stage', 'Baseline', 'Current', 'Direction'],
      diff.riskChanges.map((r) => [r.nodeName, r.deviationName, consequenceLabel(r.ref, r.causeText, r.consequence), r.stageName, r.beforeRating, r.afterRating, r.direction.toUpperCase()])),
    sec('recommendations', '6. Recommendation Lifecycle Status', diff.recommendations.length ? `${s.recommendationsAdded} newly added, ${s.recommendationsClosed} closed, ${s.recommendationsStillOpen} still open (${s.recommendationsOverdue} overdue as of ${diff.asOfDate}).` : 'No recommendations present in either baseline or current study.', ['Lifecycle', 'Recommendation', 'Owner', 'Due Date', 'Status', 'Nodes'],
      diff.recommendations.map((r) => [r.lifecycle === 'overdue' ? `OVERDUE (${r.daysOverdue}d)` : r.lifecycle === 'added' && r.isOverdue ? `ADDED (OVERDUE ${r.daysOverdue}d)` : r.lifecycle.toUpperCase(), r.text, r.owner || '—', r.dueDate || '—', r.currentStatus || '—', r.nodeNames.join(', ') || '—'])),
  ];
  if (meta.mocs?.length) sections.push(sec('mocs', '7. Management of Change (MOC) Register Reviewed', `${meta.mocs.length} MOC record(s) reviewed during this revalidation cycle.`, ['MOC #', 'Title', 'Date', 'Status', 'Affected Nodes / Equipment', 'Reviewer'], meta.mocs.map((m) => [m.mocNumber || '—', m.title, m.date || '—', m.status || '—', m.affectedNodes || '—', m.reviewer || '—'])));

  const md: string[] = [`# ${title}`, ''];
  for (const sc of sections) {
    md.push(`## ${sc.title}`, '');
    if (sc.intro) md.push(sc.intro, '');
    if (sc.bullets?.length) { for (const b of sc.bullets) md.push(`- ${b}`); md.push(''); }
    if (sc.table) md.push(mdTable(sc.table), '');
  }
  return { title, generatedAt, summary: diff.summary, sections, markdown: `${md.join('\n').trim()}\n` };
}

export type MocStatus = 'Open' | 'In Review' | 'Approved' | 'Implemented' | 'Closed' | 'Cancelled' | string;
export const MOC_STATUS_OPTIONS: string[] = ['Open', 'In Review', 'Approved', 'Implemented', 'Closed', 'Cancelled'];
export type MocItem = { id: string; mocNumber: string; title: string; date: string; affectedNodes: string; status: MocStatus; summary: string; reviewer: string; linkedNodeIds: string[] };
export type RevalidationMetadata = { baselineLabel: string; baselineDate: string; revalidationDate: string; nextDueDate: string; facilitator: string; methodology: string; regulatoryBasis: string; notes: string };
export type RevalidationData = { meta: RevalidationMetadata; mocs: MocItem[] };
export type MocColumnField = 'mocNumber' | 'title' | 'date' | 'affectedNodes' | 'status' | 'summary' | 'reviewer';
export type MocImportResult = { items: MocItem[]; detectedColumns: Partial<Record<MocColumnField, string>>; warnings: string[]; totalRows: number; skippedRows: number };

export const createDefaultRevalidationData = (): RevalidationData => ({
  meta: { baselineLabel: '', baselineDate: '', revalidationDate: '', nextDueDate: '', facilitator: '', methodology: 'HAZOP Revalidation', regulatoryBasis: 'OSHA 29 CFR 1910.119(e)(6)', notes: '' },
  mocs: [],
});
export const DEFAULT_REVALIDATION_DATA: RevalidationData = createDefaultRevalidationData();
const trimStr = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function newMocItem(f: Partial<MocItem> & Pick<MocItem, 'title'>): MocItem {
  return {
    id: trimStr(f.id) || newId(), mocNumber: trimStr(f.mocNumber), title: trimStr(f.title), date: trimStr(f.date),
    affectedNodes: trimStr(f.affectedNodes), status: trimStr(f.status) || 'Open', summary: trimStr(f.summary), reviewer: trimStr(f.reviewer),
    linkedNodeIds: Array.isArray(f.linkedNodeIds) ? [...new Set(f.linkedNodeIds.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())))] : [],
  };
}
const normMoc = (raw: Partial<MocItem> | null | undefined): MocItem => newMocItem({ ...(raw ?? {}), title: typeof raw?.title === 'string' ? raw.title : '' });

export function normalizeRevalidationData(raw: Partial<RevalidationData> | null | undefined): RevalidationData {
  const def = createDefaultRevalidationData();
  if (!raw || typeof raw !== 'object') return def;
  const m = (raw.meta && typeof raw.meta === 'object' ? raw.meta : {}) as Record<string, unknown>;
  const meta = { ...def.meta };
  for (const k of Object.keys(meta) as (keyof RevalidationMetadata)[]) if (typeof m[k] === 'string') meta[k] = m[k];
  return { meta, mocs: Array.isArray(raw.mocs) ? raw.mocs.map(normMoc) : [] };
}

export const parseRevalidationData = (json: string): RevalidationData => (json.trim() ? normalizeRevalidationData(JSON.parse(json) as Partial<RevalidationData>) : createDefaultRevalidationData());
export const serializeRevalidationData = (data: RevalidationData): string => JSON.stringify(normalizeRevalidationData(data));

const revalidationCache = new WeakMap<object, { raw: string; data: RevalidationData }>();
export function revalidationOf(entries: Entries): RevalidationData {
  const entry = entries.get(REVALIDATION_ID);
  if (!entry) return DEFAULT_REVALIDATION_DATA;
  const hit = revalidationCache.get(entry);
  if (hit && hit.raw === entry.detail) return hit.data;
  let data: RevalidationData;
  try { data = parseRevalidationData(entry.detail); } catch { data = createDefaultRevalidationData(); }
  revalidationCache.set(entry, { raw: entry.detail, data });
  return data;
}

export const updateRevalidationMeta = (data: RevalidationData, patch: Partial<RevalidationMetadata>): RevalidationData => ({ ...data, meta: { ...data.meta, ...patch } });
export const addMoc = (data: RevalidationData, item: MocItem): RevalidationData => ({ ...data, mocs: [...data.mocs, normMoc(item)] });
export const updateMoc = (data: RevalidationData, id: string, patch: Partial<Omit<MocItem, 'id'>>): RevalidationData => ({ ...data, mocs: data.mocs.map((m) => (m.id === id ? normMoc({ ...m, ...patch, id: m.id }) : m)) });
export const removeMoc = (data: RevalidationData, id: string): RevalidationData => ({ ...data, mocs: data.mocs.filter((m) => m.id !== id) });
export const setMocNodeLink = (data: RevalidationData, mocId: string, nodeId: string, linked: boolean): RevalidationData => ({
  ...data, mocs: data.mocs.map((m) => { if (m.id !== mocId) return m; const s = new Set(m.linkedNodeIds); if (linked) s.add(nodeId); else s.delete(nodeId); return { ...m, linkedNodeIds: [...s] }; }),
});

export function mergeImportedMocs(data: RevalidationData, imported: MocItem[]): { data: RevalidationData; added: number; updated: number } {
  const next = [...data.mocs], byNum = new Map<string, number>();
  next.forEach((m, i) => { const k = normalizeText(m.mocNumber); if (k) byNum.set(k, i); });
  let added = 0, updated = 0;
  for (const item of imported) {
    const k = normalizeText(item.mocNumber), idx = k ? byNum.get(k) : undefined;
    if (idx !== undefined) { const ex = next[idx]!; next[idx] = normMoc({ ...ex, ...item, id: ex.id, linkedNodeIds: [...new Set([...ex.linkedNodeIds, ...item.linkedNodeIds])] }); updated++; }
    else { if (k) byNum.set(k, next.length); next.push(normMoc(item)); added++; }
  }
  return { data: { ...data, mocs: next }, added, updated };
}

export const parseDelimitedText = (raw: string, delimiter?: ',' | '\t' | ';'): string[][] => parseCsvGrid(raw, { delimiter, allowSemicolon: true, trimCells: true, skipEmptyRows: true }).rows;
export const parseXlsxSheet = (bytes: Uint8Array): string[][] => readXlsxRows(bytes).map((r) => r.cells.map((c) => c.trim())).filter((r) => r.some(Boolean));

const MOC_PATTERNS: [MocColumnField, RegExp[]][] = [
  ['mocNumber', [/^(?:moc|change|mcr|ecn|ecr)\s*(?:#|no\.?|num(?:ber)?|id)$/i, /^(?:moc|ref(?:erence)?|id|number|no\.?)$/i]],
  ['title', [/^(?:(?:moc|change)\s*)?(?:title|name|subject|short\s*description|description)$/i]],
  ['date', [/^(?:moc\s*)?date$/i, /^(?:effective|implementation|implemented|closed|approval|approved|created|initiated)\s*date$/i, /^date\s*(?:implemented|closed|approved|opened)$/i]],
  ['affectedNodes', [/^(?:affected\s*)?(?:nodes?|equipment|units?|systems?|areas?|tag\s*#?s?|p&ids?|drawings?)(?:\s*\/\s*(?:nodes?|equipment|units?|systems?))?$/i]],
  ['status', [/^(?:moc\s*)?(?:status|state|stage|phase)$/i]],
  ['summary', [/^(?:(?:change\s*)?(?:summary|scope|details)|notes|comments|reason|justification|(?:pha|hazard|safety)\s*(?:impact|summary|notes|review))$/i]],
  ['reviewer', [/^(?:reviewer|reviewed\s*by|approver|approved\s*by|owner|engineer|lead|sponsor|originator|initiator|assigned\s*to)$/i]],
];

export function parseMocList(bytesOrText: Uint8Array | ArrayBuffer | string, filename: string): MocImportResult {
  const low = filename.trim().toLowerCase(), delim = low.endsWith('.tsv') ? '\t' : low.endsWith('.csv') ? ',' : undefined;
  let grid: string[][];
  if (typeof bytesOrText === 'string') grid = parseDelimitedText(bytesOrText, delim);
  else {
    const b = bytesOrText instanceof Uint8Array ? bytesOrText : new Uint8Array(bytesOrText);
    grid = low.endsWith('.xlsx') || (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) ? parseXlsxSheet(b) : parseDelimitedText(strFromU8(b), delim);
  }
  if (!grid.length) return { items: [], detectedColumns: {}, warnings: ['File is empty.'], totalRows: 0, skippedRows: 0 };

  const headers = grid[0]!, idxMap: Partial<Record<MocColumnField, number>> = {}, detectedColumns: Partial<Record<MocColumnField, string>> = {}, used = new Set<number>();
  for (const [f, pats] of MOC_PATTERNS) for (const p of pats) { const i = headers.findIndex((h, idx) => !used.has(idx) && p.test(h.trim())); if (i >= 0) { idxMap[f] = i; detectedColumns[f] = headers[i]!.trim(); used.add(i); break; } }
  const warnings: string[] = [];
  if (idxMap.mocNumber === undefined && idxMap.title === undefined) {
    warnings.push('Could not auto-detect MOC Number or Title columns from header row; falling back to first two columns.');
    idxMap.mocNumber = 0; if (headers.length > 1) idxMap.title = 1;
  }
  const col = (r: string[], f: MocColumnField) => (idxMap[f] !== undefined ? (r[idxMap[f]!] ?? '').trim() : '');
  const normDt = (raw: string) => { const t = raw.trim(); if (!t) return ''; if (/^\d{5}(?:\.\d+)?$/.test(t)) { const iso = excelSerialToIso(Number(t)); if (iso) return iso; } return parseIsoDate(t) ?? t; };
  const items: MocItem[] = [];
  let skippedRows = 0;
  for (let i = 1; i < grid.length; i++) {
    const r = grid[i]!, mocNumber = col(r, 'mocNumber'), title = col(r, 'title');
    if (!mocNumber && !title) { skippedRows++; continue; }
    items.push(newMocItem({ mocNumber, title: title || mocNumber, date: normDt(col(r, 'date')), affectedNodes: col(r, 'affectedNodes'), status: col(r, 'status') || 'Open', summary: col(r, 'summary'), reviewer: col(r, 'reviewer'), linkedNodeIds: [] }));
  }
  return { items, detectedColumns, warnings, totalRows: grid.length - 1, skippedRows };
}

export type AttachmentCategory = 'chemical-inventory' | 'pid-list' | 'incident-history' | 'process-description' | 'moc-summary' | 'custom';
export const ATTACHMENT_CATEGORIES: AttachmentCategory[] = ['chemical-inventory', 'pid-list', 'incident-history', 'process-description', 'moc-summary', 'custom'];
export const ATTACHMENT_CATEGORY_LABELS: Record<AttachmentCategory, string> = { 'chemical-inventory': 'Chemical Inventory List', 'pid-list': 'P&ID / Drawing List', 'incident-history': 'Incident History', 'process-description': 'Process Description', 'moc-summary': 'MOC Summary', custom: 'Custom Appendix' };
export type AttachmentFormat = 'csv' | 'tsv' | 'markdown' | 'text' | 'table' | 'metadata';
const ATT_FMTS = new Set<string>(['csv', 'tsv', 'markdown', 'text', 'table', 'metadata']);

export type ReportAttachment = { id: string; title: string; category: AttachmentCategory; format: AttachmentFormat; filename: string; content: string; description: string; includeInReport: boolean; addedAt: string; sizeBytes?: number; mimeType?: string; headers?: string[]; rows?: string[][] };
export type AttachmentsData = { attachments: ReportAttachment[] };
export const createDefaultAttachmentsData = (): AttachmentsData => ({ attachments: [] });
export const DEFAULT_ATTACHMENTS_DATA: AttachmentsData = createDefaultAttachmentsData();

export function newReportAttachment(f: Pick<ReportAttachment, 'title'> & Partial<Omit<ReportAttachment, 'title'>>): ReportAttachment {
  return {
    id: trimStr(f.id) || newId(), title: trimStr(f.title) || 'Untitled Appendix',
    category: typeof f.category === 'string' && (ATTACHMENT_CATEGORIES as string[]).includes(f.category) ? f.category : 'custom',
    format: typeof f.format === 'string' && ATT_FMTS.has(f.format) ? (f.format as AttachmentFormat) : 'text',
    filename: trimStr(f.filename), content: typeof f.content === 'string' ? f.content : '', description: trimStr(f.description),
    includeInReport: typeof f.includeInReport === 'boolean' ? f.includeInReport : true, addedAt: trimStr(f.addedAt) || new Date().toISOString().slice(0, 10),
    ...(typeof f.sizeBytes === 'number' ? { sizeBytes: f.sizeBytes } : {}),
    ...(typeof f.mimeType === 'string' && f.mimeType ? { mimeType: f.mimeType } : {}),
    ...(Array.isArray(f.headers) ? { headers: f.headers.map(String) } : {}),
    ...(Array.isArray(f.rows) ? { rows: f.rows.map((r) => r.map(String)) } : {}),
  };
}
const normAtt = (raw: Partial<ReportAttachment> | null | undefined): ReportAttachment => newReportAttachment({ ...(raw ?? {}), title: typeof raw?.title === 'string' ? raw.title : 'Untitled Appendix' });
export const normalizeAttachmentsData = (raw: Partial<AttachmentsData> | null | undefined): AttachmentsData => (raw && typeof raw === 'object' && Array.isArray(raw.attachments) ? { attachments: raw.attachments.map(normAtt) } : createDefaultAttachmentsData());
export const parseAttachmentsData = (json: string): AttachmentsData => (json.trim() ? normalizeAttachmentsData(JSON.parse(json) as Partial<AttachmentsData>) : createDefaultAttachmentsData());
export const serializeAttachmentsData = (data: AttachmentsData): string => JSON.stringify(normalizeAttachmentsData(data));

const attachmentsCache = new WeakMap<object, { raw: string; data: AttachmentsData }>();
export function attachmentsOf(entries: Entries): AttachmentsData {
  const entry = entries.get(ATTACHMENTS_ID);
  if (!entry) return DEFAULT_ATTACHMENTS_DATA;
  const hit = attachmentsCache.get(entry);
  if (hit && hit.raw === entry.detail) return hit.data;
  let data: AttachmentsData;
  try { data = parseAttachmentsData(entry.detail); } catch { data = createDefaultAttachmentsData(); }
  attachmentsCache.set(entry, { raw: entry.detail, data });
  return data;
}

export const addAttachment = (data: AttachmentsData, item: ReportAttachment): AttachmentsData => ({ attachments: [...data.attachments, normAtt(item)] });
export const updateAttachment = (data: AttachmentsData, id: string, patch: Partial<Omit<ReportAttachment, 'id'>>): AttachmentsData => ({ attachments: data.attachments.map((a) => (a.id === id ? normAtt({ ...a, ...patch, id: a.id }) : a)) });
export const removeAttachment = (data: AttachmentsData, id: string): AttachmentsData => ({ attachments: data.attachments.filter((a) => a.id !== id) });
export const toggleAttachmentInReport = (data: AttachmentsData, id: string, includeInReport: boolean): AttachmentsData => updateAttachment(data, id, { includeInReport });
export function reorderAttachment(data: AttachmentsData, id: string, toIndex: number): AttachmentsData {
  const from = data.attachments.findIndex((a) => a.id === id);
  if (from < 0) return data;
  const to = Math.max(0, Math.min(data.attachments.length - 1, toIndex));
  return from === to ? data : { attachments: moved(data.attachments, from, to - from) };
}

export function parseAttachmentFile(content: string, filename: string, o: { category?: AttachmentCategory; title?: string; sizeBytes?: number; mimeType?: string } = {}): ReportAttachment {
  const low = filename.toLowerCase();
  const format: AttachmentFormat = low.endsWith('.csv') ? 'csv' : low.endsWith('.tsv') ? 'tsv' : low.endsWith('.md') || low.endsWith('.markdown') ? 'markdown' : low.endsWith('.txt') ? 'text' : 'metadata';
  const category: AttachmentCategory = o.category ?? (/chem|sds|msds|inventory|material/.test(low) ? 'chemical-inventory' : /p&?id|drawing|dwg/.test(low) ? 'pid-list' : /incident|near[\s_-]?miss|event/.test(low) ? 'incident-history' : /process|description|basis|narrative/.test(low) ? 'process-description' : /moc|change/.test(low) ? 'moc-summary' : 'custom');
  const title = o.title?.trim() || filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Uploaded Appendix';
  const grid = format === 'csv' || format === 'tsv' ? parseDelimitedText(content, format === 'tsv' ? '\t' : ',') : [];
  return newReportAttachment({ title, category, format, filename, content, includeInReport: true, sizeBytes: o.sizeBytes ?? content.length, mimeType: o.mimeType, ...(grid.length ? { headers: grid[0]!, rows: grid.slice(1) } : {}) });
}

export type ReportAppendixSection = { id: string; appendixLabel: string; title: string; category: AttachmentCategory; categoryLabel: string; format: AttachmentFormat; filename: string; description: string; table?: ReportTable; paragraphs?: string[]; rawMarkdown?: string };
export type FormattedReportAppendices = { sections: ReportAppendixSection[]; markdown: string };

const formattedCache = new WeakMap<object, FormattedReportAppendices>();
export function formatAttachmentsForReport(data: AttachmentsData): FormattedReportAppendices {
  const hit = formattedCache.get(data);
  if (hit) return hit;
  const sections: ReportAppendixSection[] = [], md: string[] = [];
  data.attachments.filter((a) => a.includeInReport).forEach((att, idx) => {
    const appendixLabel = `Appendix ${colLetter(idx)}`, categoryLabel = ATTACHMENT_CATEGORY_LABELS[att.category] ?? 'Custom Appendix';
    let table: ReportTable | undefined, paragraphs: string[] | undefined, rawMarkdown: string | undefined;
    if (att.format === 'csv' || att.format === 'tsv') {
      const grid = parseDelimitedText(att.content, att.format === 'tsv' ? '\t' : ',');
      if (grid.length) { const headers = grid[0]!, n = headers.length; table = { headers, rows: grid.slice(1).map((r) => (r.length >= n ? r.slice(0, n) : [...r, ...Array<string>(n - r.length).fill('')])) }; }
      else if (att.headers?.length) table = { headers: att.headers, rows: att.rows ?? [] };
    } else if (att.format === 'table' && att.headers?.length) table = { headers: att.headers, rows: att.rows ?? [] };
    else if (att.format === 'markdown') rawMarkdown = att.content.trim();
    else if (att.format === 'text') paragraphs = att.content.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
    else if (att.format === 'metadata') paragraphs = [[att.filename && `File: ${att.filename}`, att.sizeBytes && `Size: ${att.sizeBytes} bytes`, att.description].filter(Boolean).join(' — ') || 'Attached reference document.'];
    sections.push({ id: att.id, appendixLabel, title: att.title, category: att.category, categoryLabel, format: att.format, filename: att.filename, description: att.description, ...(table ? { table } : {}), ...(paragraphs ? { paragraphs } : {}), ...(rawMarkdown ? { rawMarkdown } : {}) });
    md.push(`## ${appendixLabel}: ${att.title}`, '');
    if (att.description) md.push(att.description, '');
    if (table) md.push(mdTable(table), ''); else if (rawMarkdown) md.push(rawMarkdown, ''); else if (paragraphs?.length) for (const p of paragraphs) md.push(p, '');
  });
  const res: FormattedReportAppendices = { sections, markdown: md.join('\n').trim() + (md.length ? '\n' : '') };
  formattedCache.set(data, res);
  return res;
}
