// 5-Year Revalidation & MOC Diff Engine, Standard MOC List Import, and Extra Report Attachments.
// Pure logic (no React, no Tauri), persisted in `setup:revalidation` and `setup:attachments`
// matching `Action::SetSection` / `setup:<name>` in `crates/hazwright-core/src/setup.rs`.
import { strFromU8, unzipSync } from 'fflate';
import { moved, newId } from './columns';
import { buildIndex, linkedItems, type Entries, type Entry } from './model';
import { matrixOf, ratingOf, ratingText, type Matrix } from './risk';

/** Alias matching study records loaded from `.hazw` files (`Opened.records`). */
export type StudyRecord = Entry;

/** Record IDs in the study database (matches `setup:<name>` in `setup.rs`). */
export const REVALIDATION_ID = 'setup:revalidation';
export const REVALIDATION_NAME = 'revalidation' as const;

export const ATTACHMENTS_ID = 'setup:attachments';
export const ATTACHMENTS_NAME = 'attachments' as const;

// ============================================================================
// Shared text & date utilities
// ============================================================================

/** Normalizes text for resilient matching across whitespace and casing differences. */
export function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Extracts a leading node number if present (e.g. "Node 3: Reactor" -> "3", "N-12 Feed" -> "12"). */
export function extractNodeNumber(node: Pick<Entry, 'text' | 'values'>): string | null {
  for (const key of ['col.number', 'col.nodeNumber', 'col.node_number', 'number', 'nodeNumber', 'node_number']) {
    const val = node.values[key]?.trim();
    if (val) return normalizeText(val);
  }
  const match = node.text.trim().match(/^(?:node\s*#?\s*|n[-_.\s]*)(\d+[a-z]?)(?:\s*[:.\-\u2013\u2014)\s]|$)/i);
  if (match && match[1]) return match[1].toLowerCase();
  const bareNum = node.text.trim().match(/^(\d+[a-z]?)\s*[:.\-\u2013\u2014)]\s+/i);
  if (bareNum && bareNum[1]) return bareNum[1].toLowerCase();
  return null;
}

/** Strips a leading "Node 1:" prefix so renamed prefixes still match by core name. */
function normalizeNodeCoreName(text: string): string {
  const stripped = text
    .trim()
    .replace(/^(?:node\s*#?\s*\d+[a-z]?\s*[:.\-\u2013\u2014)]*\s*)/i, '')
    .trim();
  return normalizeText(stripped || text);
}

/** Formats a Date or ISO-ish string as YYYY-MM-DD (UTC date-only for stable comparisons). */
export function parseIsoDate(raw: string | Date | undefined | null): string | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return raw.toISOString().slice(0, 10);
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // YYYY-MM-DD or YYYY/MM/DD (with optional time suffix)
  const iso = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // MM/DD/YYYY or M/D/YYYY (US standard in PSM/MOC exports)
  const us = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) {
    const m = Number(us[1]);
    const d = Number(us[2]);
    const y = Number(us[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // Fallback to Date.parse for textual dates like "15 Jan 2025" or "Jan 15, 2025"
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

/** Whole days between two YYYY-MM-DD strings (`b - a`). */
function daysBetweenIso(aIso: string, bIso: string): number {
  const aMs = Date.parse(`${aIso}T00:00:00Z`);
  const bMs = Date.parse(`${bIso}T00:00:00Z`);
  return Math.round((bMs - aMs) / 86_400_000);
}

/** Converts an Excel serial date number (1900 date system) to YYYY-MM-DD. */
function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  // Excel epoch: 1899-12-30 accounts for the Lotus 1-2-3 1900 leap-year bug
  const utcMs = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

function todayIso(override?: string | Date): string {
  return parseIsoDate(override) ?? new Date().toISOString().slice(0, 10);
}

// ============================================================================
// Part 1: 5-Year Revalidation & MOC Diff Engine
// ============================================================================

export type DiffStatus = 'added' | 'removed' | 'modified' | 'unchanged';

export type FieldChange = {
  field: string;
  before: string;
  after: string;
};

export type NodeDelta = {
  status: DiffStatus;
  baselineId?: string;
  currentId?: string;
  nodeNumber?: string | null;
  baselineName?: string;
  currentName?: string;
  displayName: string;
  fieldChanges: FieldChange[];
  addedDeviations: string[];
  removedDeviations: string[];
  addedCauses: number;
  removedCauses: number;
  modifiedCauses: number;
};

export type CauseDelta = {
  status: 'added' | 'removed' | 'modified';
  nodeName: string;
  nodeId?: string;
  deviationName: string;
  baselineId?: string;
  currentId?: string;
  baselineCause?: string;
  currentCause?: string;
  baselineConsequence?: string;
  currentConsequence?: string;
  changes: FieldChange[];
};

export type SafeguardDelta = {
  status: 'added' | 'removed';
  nodeName: string;
  nodeId?: string;
  deviationName: string;
  causeText: string;
  itemId: string;
  text: string;
};

export type RiskDirection = 'increased' | 'decreased' | 'changed' | 'added' | 'removed';

export type RiskRatingDelta = {
  nodeName: string;
  nodeId?: string;
  deviationName: string;
  causeText: string;
  causeId: string;
  stageId: string;
  stageName: string;
  beforeRating: string;
  afterRating: string;
  beforeRiskIndex: number | null;
  afterRiskIndex: number | null;
  direction: RiskDirection;
};

export type RecommendationLifecycle = 'added' | 'closed' | 'open' | 'overdue';

export type RecommendationDelta = {
  lifecycle: RecommendationLifecycle;
  baselineId?: string;
  currentId?: string;
  text: string;
  baselineStatus: string;
  currentStatus: string;
  owner: string;
  dueDate: string;
  isOverdue: boolean;
  daysOverdue: number;
  closedReason?: 'marked-closed' | 'removed-from-study';
  nodeNames: string[];
};

export type RevalidationDiffSummary = {
  nodesAdded: number;
  nodesRemoved: number;
  nodesModified: number;
  nodesUnchanged: number;
  causesAdded: number;
  causesRemoved: number;
  causesModified: number;
  safeguardsAdded: number;
  safeguardsRemoved: number;
  riskRatingsChanged: number;
  riskIncreased: number;
  riskDecreased: number;
  recommendationsAdded: number;
  recommendationsClosed: number;
  recommendationsStillOpen: number;
  recommendationsOverdue: number;
  totalBaselineRecommendations: number;
  totalCurrentRecommendations: number;
};

export type RevalidationDiff = {
  asOfDate: string;
  nodes: NodeDelta[];
  causes: CauseDelta[];
  safeguards: SafeguardDelta[];
  riskChanges: RiskRatingDelta[];
  recommendations: RecommendationDelta[];
  summary: RevalidationDiffSummary;
};

export type DiffOptions = {
  /** Override today's date (`YYYY-MM-DD` or `Date`) for deterministic overdue checks. */
  today?: string | Date;
};

const CLOSED_STATUS_RE =
  /^(closed|complete|completed|done|implemented|verified|resolved|cancelled|canceled|rejected|superseded|withdrawn)$/i;

function getFirstValue(values: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const v = values[key]?.trim();
    if (v) return v;
  }
  // Also scan case-insensitively across `col.*` or bare keys
  const lowered = new Map<string, string>();
  for (const [k, v] of Object.entries(values)) {
    if (v.trim()) lowered.set(k.toLowerCase(), v.trim());
  }
  for (const key of keys) {
    const v = lowered.get(key.toLowerCase());
    if (v) return v;
  }
  return '';
}

function readRecStatus(entry: Entry): string {
  return getFirstValue(entry.values, [
    'status',
    'col.status',
    'state',
    'col.state',
    'rec.status',
    'action.status',
  ]);
}

function readRecDueDate(entry: Entry): string {
  const raw = getFirstValue(entry.values, [
    'dueDate',
    'due_date',
    'due',
    'targetDate',
    'target_date',
    'col.dueDate',
    'col.due_date',
    'col.due',
    'col.targetDate',
    'col.target_date',
    'deadline',
    'col.deadline',
  ]);
  return parseIsoDate(raw) ?? raw;
}

function readRecOwner(entry: Entry): string {
  return getFirstValue(entry.values, [
    'owner',
    'responsible',
    'assignee',
    'actionParty',
    'action_party',
    'col.owner',
    'col.responsible',
    'col.assignee',
    'col.actionParty',
    'col.action_party',
  ]);
}

function isClosedStatus(status: string): boolean {
  return CLOSED_STATUS_RE.test(status.trim());
}

function extractStageIds(matrix: Matrix, entry: Entry): { id: string; name: string }[] {
  const map = new Map<string, string>();
  for (const s of matrix.stages) map.set(s.id, s.name);
  for (const key of Object.keys(entry.values)) {
    const m = key.match(/^risk\.([^.]+)\.(?:l|s\..+)$/);
    if (m && m[1] && !map.has(m[1])) {
      map.set(m[1], m[1]);
    }
  }
  return [...map.entries()].map(([id, name]) => ({ id, name }));
}

function describeRisk(matrix: Matrix, entry: Entry, stageId: string): { text: string; index: number | null } {
  if (matrix.stages.length > 0 && matrix.risks.length > 0) {
    const r = ratingOf(matrix, entry, stageId);
    const label = ratingText(r);
    const idx = r.worst ? matrix.risks.findIndex((rk) => rk.id === r.worst!.risk.id) : null;
    if (label) return { text: label, index: idx !== null && idx >= 0 ? idx : null };
  }
  // Fallback when no matrix is stored: synthesize from raw `risk.<stage>.*` keys
  const l = entry.values[`risk.${stageId}.l`]?.trim() ?? '';
  const sevs = Object.entries(entry.values)
    .filter(([k, v]) => k.startsWith(`risk.${stageId}.s.`) && v.trim())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => v.trim());
  if (!l && sevs.length === 0) return { text: '', index: null };
  const text = `${sevs.join('/') || '?'}-${l || '?'}`;
  return { text, index: null };
}

function matchNodes(
  baseNodes: Entry[],
  currNodes: Entry[],
): { pairs: { base: Entry; curr: Entry }[]; added: Entry[]; removed: Entry[] } {
  const matchedBase = new Set<string>();
  const matchedCurr = new Set<string>();
  const pairs: { base: Entry; curr: Entry }[] = [];

  const currById = new Map(currNodes.map((n) => [n.id, n]));
  // Pass 1: exact id match
  for (const b of baseNodes) {
    const c = currById.get(b.id);
    if (c && !matchedCurr.has(c.id)) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  // Pass 2: normalized full name match
  for (const b of baseNodes) {
    if (matchedBase.has(b.id)) continue;
    const bNorm = normalizeText(b.text);
    if (!bNorm) continue;
    const c = currNodes.find((x) => !matchedCurr.has(x.id) && normalizeText(x.text) === bNorm);
    if (c) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  // Pass 3: normalized core name (ignoring "Node N:" prefix)
  for (const b of baseNodes) {
    if (matchedBase.has(b.id)) continue;
    const bCore = normalizeNodeCoreName(b.text);
    if (!bCore) continue;
    const c = currNodes.find((x) => !matchedCurr.has(x.id) && normalizeNodeCoreName(x.text) === bCore);
    if (c) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  // Pass 4: normalized node number match
  for (const b of baseNodes) {
    if (matchedBase.has(b.id)) continue;
    const bNum = extractNodeNumber(b);
    if (!bNum) continue;
    const c = currNodes.find((x) => !matchedCurr.has(x.id) && extractNodeNumber(x) === bNum);
    if (c) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  return {
    pairs,
    added: currNodes.filter((c) => !matchedCurr.has(c.id)),
    removed: baseNodes.filter((b) => !matchedBase.has(b.id)),
  };
}

function matchByIdOrName(
  baseList: Entry[],
  currList: Entry[],
): { pairs: { base: Entry; curr: Entry }[]; added: Entry[]; removed: Entry[] } {
  const matchedBase = new Set<string>();
  const matchedCurr = new Set<string>();
  const pairs: { base: Entry; curr: Entry }[] = [];

  const currById = new Map(currList.map((e) => [e.id, e]));
  for (const b of baseList) {
    const c = currById.get(b.id);
    if (c && !matchedCurr.has(c.id)) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  for (const b of baseList) {
    if (matchedBase.has(b.id)) continue;
    const bNorm = normalizeText(b.text);
    if (!bNorm) continue;
    const c = currList.find((x) => !matchedCurr.has(x.id) && normalizeText(x.text) === bNorm);
    if (c) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  return {
    pairs,
    added: currList.filter((c) => !matchedCurr.has(c.id)),
    removed: baseList.filter((b) => !matchedBase.has(b.id)),
  };
}

function matchScenarios(
  baseList: Entry[],
  currList: Entry[],
): { pairs: { base: Entry; curr: Entry }[]; added: Entry[]; removed: Entry[] } {
  const first = matchByIdOrName(baseList, currList);
  const matchedBase = new Set(first.pairs.map((p) => p.base.id));
  const matchedCurr = new Set(first.pairs.map((p) => p.curr.id));
  const pairs = [...first.pairs];

  // Pass 3: match remaining scenarios with identical non-empty normalized consequence (cause wording edited)
  for (const b of first.removed) {
    const bCons = normalizeText(b.detail);
    if (!bCons) continue;
    const c = first.added.find((x) => !matchedCurr.has(x.id) && normalizeText(x.detail) === bCons);
    if (c) {
      pairs.push({ base: b, curr: c });
      matchedBase.add(b.id);
      matchedCurr.add(c.id);
    }
  }

  return {
    pairs,
    added: currList.filter((c) => !matchedCurr.has(c.id)),
    removed: baseList.filter((b) => !matchedBase.has(b.id)),
  };
}

function nodeNamesForItem(entries: Entries, itemId: string): string[] {
  const names = new Set<string>();
  for (const entry of entries.values()) {
    if (entry.kind !== 'link' || entry.item !== itemId || !entry.parent) continue;
    const scenario = entries.get(entry.parent);
    const deviation = scenario?.parent ? entries.get(scenario.parent) : undefined;
    const node = deviation?.parent ? entries.get(deviation.parent) : undefined;
    if (node?.text.trim()) names.add(node.text.trim());
  }
  return [...names];
}

/**
 * Compares a baseline study snapshot against the current study records for 5-Year Revalidation.
 * Matches nodes by id/name/number, deviations by id/name, scenarios by id/cause/consequence,
 * and safeguards/recommendations by id or normalized text.
 */
export function diffStudies(
  baseline: StudyRecord[],
  current: StudyRecord[],
  options: DiffOptions = {},
): RevalidationDiff {
  const asOfDate = todayIso(options.today);
  const baseEntries: Entries = new Map(baseline.map((r) => [r.id, r]));
  const currEntries: Entries = new Map(current.map((r) => [r.id, r]));
  const baseIndex = buildIndex(baseEntries);
  const currIndex = buildIndex(currEntries);

  const baseMatrix = matrixOf(baseEntries);
  const currMatrix = matrixOf(currEntries);
  const effectiveBaseMatrix = baseMatrix.stages.length > 0 ? baseMatrix : currMatrix;
  const effectiveCurrMatrix = currMatrix.stages.length > 0 ? currMatrix : baseMatrix;

  const nodeDeltas: NodeDelta[] = [];
  const causeDeltas: CauseDelta[] = [];
  const safeguardDeltas: SafeguardDelta[] = [];
  const riskChanges: RiskRatingDelta[] = [];

  const nodeMatch = matchNodes(baseIndex.nodes, currIndex.nodes);

  // Added nodes
  for (const node of nodeMatch.added) {
    const devs = currIndex.childrenOf(node.id).filter((d) => d.kind === 'deviation');
    let addedCauses = 0;
    for (const dev of devs) {
      const scenarios = currIndex.childrenOf(dev.id).filter((s) => s.kind === 'scenario');
      for (const sc of scenarios) {
        addedCauses++;
        causeDeltas.push({
          status: 'added',
          nodeName: node.text.trim() || '(Untitled node)',
          nodeId: node.id,
          deviationName: dev.text.trim() || '(Untitled deviation)',
          currentId: sc.id,
          currentCause: sc.text,
          currentConsequence: sc.detail,
          changes: [],
        });
        for (const { item } of linkedItems(currEntries, currIndex, sc.id, 'safeguard')) {
          safeguardDeltas.push({
            status: 'added',
            nodeName: node.text.trim() || '(Untitled node)',
            nodeId: node.id,
            deviationName: dev.text.trim() || '(Untitled deviation)',
            causeText: sc.text,
            itemId: item.id,
            text: item.text,
          });
        }
      }
    }
    nodeDeltas.push({
      status: 'added',
      currentId: node.id,
      nodeNumber: extractNodeNumber(node),
      currentName: node.text,
      displayName: node.text.trim() || '(Untitled node)',
      fieldChanges: [],
      addedDeviations: devs.map((d) => d.text),
      removedDeviations: [],
      addedCauses,
      removedCauses: 0,
      modifiedCauses: 0,
    });
  }

  // Removed nodes
  for (const node of nodeMatch.removed) {
    const devs = baseIndex.childrenOf(node.id).filter((d) => d.kind === 'deviation');
    let removedCauses = 0;
    for (const dev of devs) {
      const scenarios = baseIndex.childrenOf(dev.id).filter((s) => s.kind === 'scenario');
      for (const sc of scenarios) {
        removedCauses++;
        causeDeltas.push({
          status: 'removed',
          nodeName: node.text.trim() || '(Untitled node)',
          deviationName: dev.text.trim() || '(Untitled deviation)',
          baselineId: sc.id,
          baselineCause: sc.text,
          baselineConsequence: sc.detail,
          changes: [],
        });
        for (const { item } of linkedItems(baseEntries, baseIndex, sc.id, 'safeguard')) {
          safeguardDeltas.push({
            status: 'removed',
            nodeName: node.text.trim() || '(Untitled node)',
            deviationName: dev.text.trim() || '(Untitled deviation)',
            causeText: sc.text,
            itemId: item.id,
            text: item.text,
          });
        }
      }
    }
    nodeDeltas.push({
      status: 'removed',
      baselineId: node.id,
      nodeNumber: extractNodeNumber(node),
      baselineName: node.text,
      displayName: node.text.trim() || '(Untitled node)',
      fieldChanges: [],
      addedDeviations: [],
      removedDeviations: devs.map((d) => d.text),
      addedCauses: 0,
      removedCauses,
      modifiedCauses: 0,
    });
  }

  // Matched nodes
  for (const { base, curr } of nodeMatch.pairs) {
    const nodeName = curr.text.trim() || base.text.trim() || '(Untitled node)';
    const fieldChanges: FieldChange[] = [];
    if (normalizeText(base.text) !== normalizeText(curr.text)) {
      fieldChanges.push({ field: 'Node Name', before: base.text, after: curr.text });
    }
    if (normalizeText(base.detail) !== normalizeText(curr.detail)) {
      fieldChanges.push({ field: 'Design Intent', before: base.detail, after: curr.detail });
    }
    const allValKeys = new Set([...Object.keys(base.values), ...Object.keys(curr.values)]);
    for (const key of [...allValKeys].sort()) {
      const bv = base.values[key]?.trim() ?? '';
      const cv = curr.values[key]?.trim() ?? '';
      if (normalizeText(bv) !== normalizeText(cv)) {
        fieldChanges.push({ field: key.replace(/^col\./, ''), before: bv, after: cv });
      }
    }

    const baseDevs = baseIndex.childrenOf(base.id).filter((d) => d.kind === 'deviation');
    const currDevs = currIndex.childrenOf(curr.id).filter((d) => d.kind === 'deviation');
    const devMatch = matchByIdOrName(baseDevs, currDevs);

    let addedCauses = 0;
    let removedCauses = 0;
    let modifiedCauses = 0;
    let nodeHasChildChange = false;

    for (const dev of devMatch.added) {
      nodeHasChildChange = true;
      for (const sc of currIndex.childrenOf(dev.id).filter((s) => s.kind === 'scenario')) {
        addedCauses++;
        causeDeltas.push({
          status: 'added',
          nodeName,
          nodeId: curr.id,
          deviationName: dev.text,
          currentId: sc.id,
          currentCause: sc.text,
          currentConsequence: sc.detail,
          changes: [],
        });
        for (const { item } of linkedItems(currEntries, currIndex, sc.id, 'safeguard')) {
          safeguardDeltas.push({
            status: 'added',
            nodeName,
            nodeId: curr.id,
            deviationName: dev.text,
            causeText: sc.text,
            itemId: item.id,
            text: item.text,
          });
        }
      }
    }

    for (const dev of devMatch.removed) {
      nodeHasChildChange = true;
      for (const sc of baseIndex.childrenOf(dev.id).filter((s) => s.kind === 'scenario')) {
        removedCauses++;
        causeDeltas.push({
          status: 'removed',
          nodeName,
          nodeId: curr.id,
          deviationName: dev.text,
          baselineId: sc.id,
          baselineCause: sc.text,
          baselineConsequence: sc.detail,
          changes: [],
        });
        for (const { item } of linkedItems(baseEntries, baseIndex, sc.id, 'safeguard')) {
          safeguardDeltas.push({
            status: 'removed',
            nodeName,
            nodeId: curr.id,
            deviationName: dev.text,
            causeText: sc.text,
            itemId: item.id,
            text: item.text,
          });
        }
      }
    }

    for (const { base: bDev, curr: cDev } of devMatch.pairs) {
      const devName = cDev.text.trim() || bDev.text.trim() || '(Untitled deviation)';
      const bScenarios = baseIndex.childrenOf(bDev.id).filter((s) => s.kind === 'scenario');
      const cScenarios = currIndex.childrenOf(cDev.id).filter((s) => s.kind === 'scenario');
      const scMatch = matchScenarios(bScenarios, cScenarios);

      for (const sc of scMatch.added) {
        nodeHasChildChange = true;
        addedCauses++;
        causeDeltas.push({
          status: 'added',
          nodeName,
          nodeId: curr.id,
          deviationName: devName,
          currentId: sc.id,
          currentCause: sc.text,
          currentConsequence: sc.detail,
          changes: [],
        });
        for (const { item } of linkedItems(currEntries, currIndex, sc.id, 'safeguard')) {
          safeguardDeltas.push({
            status: 'added',
            nodeName,
            nodeId: curr.id,
            deviationName: devName,
            causeText: sc.text,
            itemId: item.id,
            text: item.text,
          });
        }
      }

      for (const sc of scMatch.removed) {
        nodeHasChildChange = true;
        removedCauses++;
        causeDeltas.push({
          status: 'removed',
          nodeName,
          nodeId: curr.id,
          deviationName: devName,
          baselineId: sc.id,
          baselineCause: sc.text,
          baselineConsequence: sc.detail,
          changes: [],
        });
        for (const { item } of linkedItems(baseEntries, baseIndex, sc.id, 'safeguard')) {
          safeguardDeltas.push({
            status: 'removed',
            nodeName,
            nodeId: curr.id,
            deviationName: devName,
            causeText: sc.text,
            itemId: item.id,
            text: item.text,
          });
        }
      }

      for (const { base: bSc, curr: cSc } of scMatch.pairs) {
        const changes: FieldChange[] = [];
        if (normalizeText(bSc.text) !== normalizeText(cSc.text)) {
          changes.push({ field: 'Cause', before: bSc.text, after: cSc.text });
        }
        if (normalizeText(bSc.detail) !== normalizeText(cSc.detail)) {
          changes.push({ field: 'Consequence', before: bSc.detail, after: cSc.detail });
        }

        // Compare safeguards on this scenario by id or normalized text
        const bSgs = linkedItems(baseEntries, baseIndex, bSc.id, 'safeguard').map((x) => x.item);
        const cSgs = linkedItems(currEntries, currIndex, cSc.id, 'safeguard').map((x) => x.item);
        const sgMatch = matchByIdOrName(bSgs, cSgs);
        for (const sg of sgMatch.added) {
          nodeHasChildChange = true;
          safeguardDeltas.push({
            status: 'added',
            nodeName,
            nodeId: curr.id,
            deviationName: devName,
            causeText: cSc.text,
            itemId: sg.id,
            text: sg.text,
          });
        }
        for (const sg of sgMatch.removed) {
          nodeHasChildChange = true;
          safeguardDeltas.push({
            status: 'removed',
            nodeName,
            nodeId: curr.id,
            deviationName: devName,
            causeText: cSc.text,
            itemId: sg.id,
            text: sg.text,
          });
        }

        // Compare risk ratings across all stages
        const stageMap = new Map<string, string>();
        for (const s of extractStageIds(effectiveBaseMatrix, bSc)) stageMap.set(s.id, s.name);
        for (const s of extractStageIds(effectiveCurrMatrix, cSc)) stageMap.set(s.id, s.name);

        for (const [stageId, stageName] of stageMap.entries()) {
          const beforeR = describeRisk(effectiveBaseMatrix, bSc, stageId);
          const afterR = describeRisk(effectiveCurrMatrix, cSc, stageId);
          if (normalizeText(beforeR.text) !== normalizeText(afterR.text)) {
            nodeHasChildChange = true;
            let direction: RiskDirection = 'changed';
            if (!beforeR.text && afterR.text) direction = 'added';
            else if (beforeR.text && !afterR.text) direction = 'removed';
            else if (beforeR.index !== null && afterR.index !== null) {
              direction =
                afterR.index > beforeR.index
                  ? 'increased'
                  : afterR.index < beforeR.index
                    ? 'decreased'
                    : 'changed';
            }
            riskChanges.push({
              nodeName,
              nodeId: curr.id,
              deviationName: devName,
              causeText: cSc.text,
              causeId: cSc.id,
              stageId,
              stageName,
              beforeRating: beforeR.text || 'Unrated',
              afterRating: afterR.text || 'Unrated',
              beforeRiskIndex: beforeR.index,
              afterRiskIndex: afterR.index,
              direction,
            });
          }
        }

        if (changes.length > 0) {
          nodeHasChildChange = true;
          modifiedCauses++;
          causeDeltas.push({
            status: 'modified',
            nodeName,
            nodeId: curr.id,
            deviationName: devName,
            baselineId: bSc.id,
            currentId: cSc.id,
            baselineCause: bSc.text,
            currentCause: cSc.text,
            baselineConsequence: bSc.detail,
            currentConsequence: cSc.detail,
            changes,
          });
        }
      }
    }

    const isModified = fieldChanges.length > 0 || nodeHasChildChange;
    nodeDeltas.push({
      status: isModified ? 'modified' : 'unchanged',
      baselineId: base.id,
      currentId: curr.id,
      nodeNumber: extractNodeNumber(curr) ?? extractNodeNumber(base),
      baselineName: base.text,
      currentName: curr.text,
      displayName: nodeName,
      fieldChanges,
      addedDeviations: devMatch.added.map((d) => d.text),
      removedDeviations: devMatch.removed.map((d) => d.text),
      addedCauses,
      removedCauses,
      modifiedCauses,
    });
  }

  // Recommendation lifecycle deltas (study-wide)
  const recMatch = matchByIdOrName(baseIndex.items.recommendation, currIndex.items.recommendation);
  const recDeltas: RecommendationDelta[] = [];

  for (const rec of recMatch.added) {
    const status = readRecStatus(rec) || 'Open';
    const dueDate = readRecDueDate(rec);
    const closed = isClosedStatus(status);
    const dueIso = parseIsoDate(dueDate);
    const daysOverdue = !closed && dueIso ? Math.max(0, daysBetweenIso(dueIso, asOfDate)) : 0;
    const isOverdue = daysOverdue > 0;
    recDeltas.push({
      lifecycle: 'added',
      currentId: rec.id,
      text: rec.text,
      baselineStatus: '',
      currentStatus: status,
      owner: readRecOwner(rec),
      dueDate,
      isOverdue,
      daysOverdue,
      nodeNames: nodeNamesForItem(currEntries, rec.id),
    });
  }

  for (const rec of recMatch.removed) {
    const baseStatus = readRecStatus(rec) || 'Open';
    recDeltas.push({
      lifecycle: 'closed',
      baselineId: rec.id,
      text: rec.text,
      baselineStatus: baseStatus,
      currentStatus: 'Removed / Closed',
      owner: readRecOwner(rec),
      dueDate: readRecDueDate(rec),
      isOverdue: false,
      daysOverdue: 0,
      closedReason: 'removed-from-study',
      nodeNames: nodeNamesForItem(baseEntries, rec.id),
    });
  }

  for (const { base, curr } of recMatch.pairs) {
    const baseStatus = readRecStatus(base) || 'Open';
    const currStatus = readRecStatus(curr) || 'Open';
    const dueDate = readRecDueDate(curr) || readRecDueDate(base);
    const owner = readRecOwner(curr) || readRecOwner(base);
    const closedNow = isClosedStatus(currStatus);
    const dueIso = parseIsoDate(dueDate);
    const daysOverdue = !closedNow && dueIso ? Math.max(0, daysBetweenIso(dueIso, asOfDate)) : 0;
    const isOverdue = daysOverdue > 0;
    const lifecycle: RecommendationLifecycle = closedNow ? 'closed' : isOverdue ? 'overdue' : 'open';
    recDeltas.push({
      lifecycle,
      baselineId: base.id,
      currentId: curr.id,
      text: curr.text,
      baselineStatus: baseStatus,
      currentStatus: currStatus,
      owner,
      dueDate,
      isOverdue,
      daysOverdue,
      ...(closedNow ? { closedReason: 'marked-closed' as const } : {}),
      nodeNames: nodeNamesForItem(currEntries, curr.id),
    });
  }

  const summary: RevalidationDiffSummary = {
    nodesAdded: nodeDeltas.filter((n) => n.status === 'added').length,
    nodesRemoved: nodeDeltas.filter((n) => n.status === 'removed').length,
    nodesModified: nodeDeltas.filter((n) => n.status === 'modified').length,
    nodesUnchanged: nodeDeltas.filter((n) => n.status === 'unchanged').length,
    causesAdded: causeDeltas.filter((c) => c.status === 'added').length,
    causesRemoved: causeDeltas.filter((c) => c.status === 'removed').length,
    causesModified: causeDeltas.filter((c) => c.status === 'modified').length,
    safeguardsAdded: safeguardDeltas.filter((s) => s.status === 'added').length,
    safeguardsRemoved: safeguardDeltas.filter((s) => s.status === 'removed').length,
    riskRatingsChanged: riskChanges.length,
    riskIncreased: riskChanges.filter((r) => r.direction === 'increased').length,
    riskDecreased: riskChanges.filter((r) => r.direction === 'decreased').length,
    recommendationsAdded: recDeltas.filter((r) => r.lifecycle === 'added').length,
    recommendationsClosed: recDeltas.filter((r) => r.lifecycle === 'closed').length,
    recommendationsStillOpen: recDeltas.filter((r) => r.lifecycle === 'open' || r.lifecycle === 'overdue').length,
    recommendationsOverdue: recDeltas.filter((r) => r.isOverdue).length,
    totalBaselineRecommendations: baseIndex.items.recommendation.length,
    totalCurrentRecommendations: currIndex.items.recommendation.length,
  };

  return {
    asOfDate,
    nodes: nodeDeltas,
    causes: causeDeltas,
    safeguards: safeguardDeltas,
    riskChanges,
    recommendations: recDeltas,
    summary,
  };
}

// ============================================================================
// Revalidation Change Log Formatting (Markdown + Structured Report Data)
// ============================================================================

export type ReportTable = {
  headers: string[];
  rows: string[][];
};

export type ChangeLogSection = {
  id: string;
  title: string;
  intro?: string;
  bullets?: string[];
  table?: ReportTable;
};

export type RevalidationChangeLogMeta = {
  studyTitle?: string;
  baselineLabel?: string;
  baselineDate?: string;
  revalidationDate?: string;
  nextDueDate?: string;
  facilitator?: string;
  regulatoryBasis?: string;
  mocs?: MocItem[];
};

export type RevalidationChangeLog = {
  title: string;
  generatedAt: string;
  summary: RevalidationDiffSummary;
  sections: ChangeLogSection[];
  markdown: string;
};

function escapeMdCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || '—';
}

function renderMdTable(table: ReportTable): string {
  const headerLine = `| ${table.headers.map(escapeMdCell).join(' | ')} |`;
  const sepLine = `| ${table.headers.map(() => '---').join(' | ')} |`;
  const rowLines = table.rows.map((r) => `| ${r.map(escapeMdCell).join(' | ')} |`);
  return [headerLine, sepLine, ...rowLines].join('\n');
}

/**
 * Formats a `RevalidationDiff` into an audit-ready Revalidation Change Log
 * containing both Markdown (`markdown`) and structured tables/sections (`sections`)
 * for PDF, DOCX, and HTML report generators.
 */
export function formatRevalidationChangeLog(
  diff: RevalidationDiff,
  meta: RevalidationChangeLogMeta = {},
): RevalidationChangeLog {
  const title = meta.studyTitle
    ? `PHA 5-Year Revalidation Change Log — ${meta.studyTitle}`
    : 'PHA 5-Year Revalidation Change Log';
  const generatedAt = meta.revalidationDate || diff.asOfDate;
  const sections: ChangeLogSection[] = [];

  // 1. Metadata & Executive Summary
  const metaBullets: string[] = [];
  if (meta.baselineLabel) {
    metaBullets.push(`Baseline Study: ${meta.baselineLabel}${meta.baselineDate ? ` (${meta.baselineDate})` : ''}`);
  } else if (meta.baselineDate) {
    metaBullets.push(`Baseline Date: ${meta.baselineDate}`);
  }
  metaBullets.push(`Revalidation Date: ${generatedAt}`);
  if (meta.nextDueDate) metaBullets.push(`Next Revalidation Due: ${meta.nextDueDate}`);
  if (meta.facilitator) metaBullets.push(`Facilitator / Lead: ${meta.facilitator}`);
  metaBullets.push(`Regulatory Basis: ${meta.regulatoryBasis || 'OSHA 29 CFR 1910.119(e)(6) / EPA RMP 5-Year Revalidation'}`);

  const s = diff.summary;
  sections.push({
    id: 'summary',
    title: '1. Executive Summary',
    bullets: metaBullets,
    table: {
      headers: ['Category', 'Added', 'Modified', 'Removed / Closed', 'Open / Overdue'],
      rows: [
        ['Nodes', String(s.nodesAdded), String(s.nodesModified), String(s.nodesRemoved), `${s.nodesUnchanged} unchanged`],
        ['Causes / Scenarios', String(s.causesAdded), String(s.causesModified), String(s.causesRemoved), '—'],
        ['Safeguards', String(s.safeguardsAdded), '—', String(s.safeguardsRemoved), '—'],
        [
          'Risk Ratings',
          `${s.riskIncreased} increased`,
          `${s.riskRatingsChanged} total changed`,
          `${s.riskDecreased} decreased`,
          '—',
        ],
        [
          'Recommendations',
          String(s.recommendationsAdded),
          '—',
          `${s.recommendationsClosed} closed`,
          `${s.recommendationsStillOpen} still open (${s.recommendationsOverdue} overdue)`,
        ],
      ],
    },
  });

  // 2. Node Changes
  const changedNodes = diff.nodes.filter((n) => n.status !== 'unchanged');
  sections.push({
    id: 'nodes',
    title: '2. Node Changes',
    intro:
      changedNodes.length === 0
        ? 'No nodes were added, removed, or modified relative to the baseline study.'
        : `${changedNodes.length} node(s) changed since the baseline study.`,
    ...(changedNodes.length > 0
      ? {
          table: {
            headers: ['Status', 'Node', 'Details'],
            rows: changedNodes.map((n) => {
              const details: string[] = [];
              for (const fc of n.fieldChanges) {
                details.push(`${fc.field}: "${fc.before || '—'}" -> "${fc.after || '—'}"`);
              }
              if (n.addedDeviations.length > 0) details.push(`+${n.addedDeviations.length} deviation(s)`);
              if (n.removedDeviations.length > 0) details.push(`-${n.removedDeviations.length} deviation(s)`);
              if (n.addedCauses > 0) details.push(`+${n.addedCauses} cause(s)`);
              if (n.modifiedCauses > 0) details.push(`${n.modifiedCauses} modified cause(s)`);
              if (n.removedCauses > 0) details.push(`-${n.removedCauses} cause(s)`);
              return [n.status.toUpperCase(), n.displayName, details.join('; ') || 'Structure updated'];
            }),
          },
        }
      : {}),
  });

  // 3. Cause & Consequence Deltas
  sections.push({
    id: 'causes',
    title: '3. Cause & Consequence Changes',
    intro:
      diff.causes.length === 0
        ? 'No causes or consequences were added, removed, or modified.'
        : `${diff.causes.length} cause/scenario delta(s) identified.`,
    ...(diff.causes.length > 0
      ? {
          table: {
            headers: ['Status', 'Node', 'Deviation', 'Cause / Change'],
            rows: diff.causes.map((c) => {
              const desc =
                c.status === 'modified'
                  ? c.changes.map((ch) => `${ch.field}: "${ch.before}" -> "${ch.after}"`).join('; ')
                  : c.currentCause || c.baselineCause || '—';
              return [c.status.toUpperCase(), c.nodeName, c.deviationName, desc];
            }),
          },
        }
      : {}),
  });

  // 4. Safeguard Deltas
  sections.push({
    id: 'safeguards',
    title: '4. Safeguard Changes',
    intro:
      diff.safeguards.length === 0
        ? 'No safeguards were added or removed.'
        : `${s.safeguardsAdded} safeguard(s) added, ${s.safeguardsRemoved} removed.`,
    ...(diff.safeguards.length > 0
      ? {
          table: {
            headers: ['Change', 'Node', 'Deviation', 'Cause', 'Safeguard'],
            rows: diff.safeguards.map((sg) => [
              sg.status === 'added' ? 'ADDED' : 'REMOVED',
              sg.nodeName,
              sg.deviationName,
              sg.causeText,
              sg.text,
            ]),
          },
        }
      : {}),
  });

  // 5. Risk Rating Changes
  sections.push({
    id: 'risk',
    title: '5. Risk Rating Changes',
    intro:
      diff.riskChanges.length === 0
        ? 'No scenario risk ratings changed.'
        : `${diff.riskChanges.length} risk rating change(s) (${s.riskIncreased} increased, ${s.riskDecreased} decreased).`,
    ...(diff.riskChanges.length > 0
      ? {
          table: {
            headers: ['Node', 'Deviation', 'Cause', 'Stage', 'Baseline', 'Current', 'Direction'],
            rows: diff.riskChanges.map((r) => [
              r.nodeName,
              r.deviationName,
              r.causeText,
              r.stageName,
              r.beforeRating,
              r.afterRating,
              r.direction.toUpperCase(),
            ]),
          },
        }
      : {}),
  });

  // 6. Recommendation Lifecycle
  sections.push({
    id: 'recommendations',
    title: '6. Recommendation Lifecycle Status',
    intro:
      diff.recommendations.length === 0
        ? 'No recommendations present in either baseline or current study.'
        : `${s.recommendationsAdded} newly added, ${s.recommendationsClosed} closed, ${s.recommendationsStillOpen} still open (${s.recommendationsOverdue} overdue as of ${diff.asOfDate}).`,
    ...(diff.recommendations.length > 0
      ? {
          table: {
            headers: ['Lifecycle', 'Recommendation', 'Owner', 'Due Date', 'Status', 'Nodes'],
            rows: diff.recommendations.map((r) => {
              const lifecycleLabel =
                r.lifecycle === 'overdue'
                  ? `OVERDUE (${r.daysOverdue}d)`
                  : r.lifecycle === 'added' && r.isOverdue
                    ? `ADDED (OVERDUE ${r.daysOverdue}d)`
                    : r.lifecycle.toUpperCase();
              return [
                lifecycleLabel,
                r.text,
                r.owner || '—',
                r.dueDate || '—',
                r.currentStatus || '—',
                r.nodeNames.join(', ') || '—',
              ];
            }),
          },
        }
      : {}),
  });

  // 7. Reviewed MOCs (optional)
  if (meta.mocs && meta.mocs.length > 0) {
    sections.push({
      id: 'mocs',
      title: '7. Management of Change (MOC) Register Reviewed',
      intro: `${meta.mocs.length} MOC record(s) reviewed during this revalidation cycle.`,
      table: {
        headers: ['MOC #', 'Title', 'Date', 'Status', 'Affected Nodes / Equipment', 'Reviewer'],
        rows: meta.mocs.map((m) => [
          m.mocNumber || '—',
          m.title,
          m.date || '—',
          m.status || '—',
          m.affectedNodes || '—',
          m.reviewer || '—',
        ]),
      },
    });
  }

  // Assemble Markdown
  const mdParts: string[] = [`# ${title}`, ''];
  for (const sec of sections) {
    mdParts.push(`## ${sec.title}`, '');
    if (sec.intro) mdParts.push(sec.intro, '');
    if (sec.bullets && sec.bullets.length > 0) {
      for (const b of sec.bullets) mdParts.push(`- ${b}`);
      mdParts.push('');
    }
    if (sec.table) {
      mdParts.push(renderMdTable(sec.table), '');
    }
  }

  return {
    title,
    generatedAt,
    summary: diff.summary,
    sections,
    markdown: mdParts.join('\n').trim() + '\n',
  };
}

// ============================================================================
// Part 2: Standard MOC List Import & `setup:revalidation` Persistence
// ============================================================================

export type MocStatus = 'Open' | 'In Review' | 'Approved' | 'Implemented' | 'Closed' | 'Cancelled' | string;

export const MOC_STATUS_OPTIONS: string[] = [
  'Open',
  'In Review',
  'Approved',
  'Implemented',
  'Closed',
  'Cancelled',
];

export type MocItem = {
  id: string;
  mocNumber: string;
  title: string;
  date: string;
  affectedNodes: string;
  status: MocStatus;
  summary: string;
  reviewer: string;
  /** IDs of study nodes linked to this MOC. */
  linkedNodeIds: string[];
};

export type RevalidationMetadata = {
  baselineLabel: string;
  baselineDate: string;
  revalidationDate: string;
  nextDueDate: string;
  facilitator: string;
  methodology: string;
  regulatoryBasis: string;
  notes: string;
};

export type RevalidationData = {
  meta: RevalidationMetadata;
  mocs: MocItem[];
};

export type MocColumnField =
  | 'mocNumber'
  | 'title'
  | 'date'
  | 'affectedNodes'
  | 'status'
  | 'summary'
  | 'reviewer';

export type MocImportResult = {
  items: MocItem[];
  detectedColumns: Partial<Record<MocColumnField, string>>;
  warnings: string[];
  totalRows: number;
  skippedRows: number;
};

export function createDefaultRevalidationData(): RevalidationData {
  return {
    meta: {
      baselineLabel: '',
      baselineDate: '',
      revalidationDate: '',
      nextDueDate: '',
      facilitator: '',
      methodology: 'HAZOP Revalidation',
      regulatoryBasis: 'OSHA 29 CFR 1910.119(e)(6)',
      notes: '',
    },
    mocs: [],
  };
}

export const DEFAULT_REVALIDATION_DATA: RevalidationData = createDefaultRevalidationData();

export function newMocItem(
  fields: Partial<MocItem> & Pick<MocItem, 'title'>,
): MocItem {
  return {
    id: fields.id?.trim() || newId(),
    mocNumber: fields.mocNumber?.trim() ?? '',
    title: fields.title.trim(),
    date: fields.date?.trim() ?? '',
    affectedNodes: fields.affectedNodes?.trim() ?? '',
    status: fields.status?.trim() || 'Open',
    summary: fields.summary?.trim() ?? '',
    reviewer: fields.reviewer?.trim() ?? '',
    linkedNodeIds: Array.isArray(fields.linkedNodeIds)
      ? [...new Set(fields.linkedNodeIds.filter((x) => typeof x === 'string' && x.trim()))]
      : [],
  };
}

function normalizeMocItem(raw: Partial<MocItem> | null | undefined): MocItem {
  return newMocItem({
    id: typeof raw?.id === 'string' ? raw.id : undefined,
    mocNumber: typeof raw?.mocNumber === 'string' ? raw.mocNumber : '',
    title: typeof raw?.title === 'string' ? raw.title : '',
    date: typeof raw?.date === 'string' ? raw.date : '',
    affectedNodes: typeof raw?.affectedNodes === 'string' ? raw.affectedNodes : '',
    status: typeof raw?.status === 'string' && raw.status.trim() ? raw.status : 'Open',
    summary: typeof raw?.summary === 'string' ? raw.summary : '',
    reviewer: typeof raw?.reviewer === 'string' ? raw.reviewer : '',
    linkedNodeIds: Array.isArray(raw?.linkedNodeIds) ? raw.linkedNodeIds : [],
  });
}

export function normalizeRevalidationData(raw: Partial<RevalidationData> | null | undefined): RevalidationData {
  const def = createDefaultRevalidationData();
  if (!raw || typeof raw !== 'object') return def;
  const rawMeta: Partial<RevalidationMetadata> = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  return {
    meta: {
      baselineLabel: typeof rawMeta.baselineLabel === 'string' ? rawMeta.baselineLabel : def.meta.baselineLabel,
      baselineDate: typeof rawMeta.baselineDate === 'string' ? rawMeta.baselineDate : def.meta.baselineDate,
      revalidationDate:
        typeof rawMeta.revalidationDate === 'string' ? rawMeta.revalidationDate : def.meta.revalidationDate,
      nextDueDate: typeof rawMeta.nextDueDate === 'string' ? rawMeta.nextDueDate : def.meta.nextDueDate,
      facilitator: typeof rawMeta.facilitator === 'string' ? rawMeta.facilitator : def.meta.facilitator,
      methodology: typeof rawMeta.methodology === 'string' ? rawMeta.methodology : def.meta.methodology,
      regulatoryBasis:
        typeof rawMeta.regulatoryBasis === 'string' ? rawMeta.regulatoryBasis : def.meta.regulatoryBasis,
      notes: typeof rawMeta.notes === 'string' ? rawMeta.notes : def.meta.notes,
    },
    mocs: Array.isArray(raw.mocs) ? raw.mocs.map((m) => normalizeMocItem(m)) : [],
  };
}

export function parseRevalidationData(json: string): RevalidationData {
  if (!json.trim()) return createDefaultRevalidationData();
  return normalizeRevalidationData(JSON.parse(json) as Partial<RevalidationData>);
}

export function serializeRevalidationData(data: RevalidationData): string {
  return JSON.stringify(normalizeRevalidationData(data));
}

const revalidationCache = new WeakMap<Entry, RevalidationData>();

/** Reads revalidation metadata & MOC register from `setup:revalidation`, cached per Entry. */
export function revalidationOf(entries: Entries): RevalidationData {
  const entry = entries.get(REVALIDATION_ID);
  if (!entry) return DEFAULT_REVALIDATION_DATA;
  let data = revalidationCache.get(entry);
  if (!data) {
    try {
      data = parseRevalidationData(entry.detail);
    } catch {
      data = createDefaultRevalidationData();
    }
    revalidationCache.set(entry, data);
  }
  return data;
}

/** Pure immutable helpers for updating `RevalidationData`. */
export function updateRevalidationMeta(
  data: RevalidationData,
  patch: Partial<RevalidationMetadata>,
): RevalidationData {
  return { ...data, meta: { ...data.meta, ...patch } };
}

export function addMoc(data: RevalidationData, item: MocItem): RevalidationData {
  return { ...data, mocs: [...data.mocs, normalizeMocItem(item)] };
}

export function updateMoc(
  data: RevalidationData,
  id: string,
  patch: Partial<Omit<MocItem, 'id'>>,
): RevalidationData {
  return {
    ...data,
    mocs: data.mocs.map((m) => (m.id === id ? normalizeMocItem({ ...m, ...patch, id: m.id }) : m)),
  };
}

export function removeMoc(data: RevalidationData, id: string): RevalidationData {
  return { ...data, mocs: data.mocs.filter((m) => m.id !== id) };
}

export function setMocNodeLink(
  data: RevalidationData,
  mocId: string,
  nodeId: string,
  linked: boolean,
): RevalidationData {
  return {
    ...data,
    mocs: data.mocs.map((m) => {
      if (m.id !== mocId) return m;
      const set = new Set(m.linkedNodeIds);
      if (linked) set.add(nodeId);
      else set.delete(nodeId);
      return { ...m, linkedNodeIds: [...set] };
    }),
  };
}

/** Merges imported MOCs into existing data, updating by matching `mocNumber` when present. */
export function mergeImportedMocs(
  data: RevalidationData,
  imported: MocItem[],
): { data: RevalidationData; added: number; updated: number } {
  const next = [...data.mocs];
  const indexByNum = new Map<string, number>();
  next.forEach((m, i) => {
    const key = normalizeText(m.mocNumber);
    if (key) indexByNum.set(key, i);
  });

  let added = 0;
  let updated = 0;
  for (const item of imported) {
    const key = normalizeText(item.mocNumber);
    const existingIdx = key ? indexByNum.get(key) : undefined;
    if (existingIdx !== undefined) {
      const existing = next[existingIdx]!;
      next[existingIdx] = normalizeMocItem({
        ...existing,
        ...item,
        id: existing.id,
        linkedNodeIds: [...new Set([...existing.linkedNodeIds, ...item.linkedNodeIds])],
      });
      updated++;
    } else {
      const idx = next.length;
      next.push(normalizeMocItem(item));
      if (key) indexByNum.set(key, idx);
      added++;
    }
  }
  return { data: { ...data, mocs: next }, added, updated };
}

// ---- Delimited text (CSV / TSV) & XLSX parsing (zero extra deps) ----

/** Parses RFC-4180 CSV or TSV text into a 2D array of trimmed strings. */
export function parseDelimitedText(raw: string, delimiter?: ',' | '\t' | ';'): string[][] {
  const cleaned = raw.replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return [];

  const delim = delimiter ?? detectDelimiter(cleaned);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function detectDelimiter(sample: string): ',' | '\t' | ';' {
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? '';
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semis = (firstLine.match(/;/g) ?? []).length;
  if (tabs >= commas && tabs >= semis && tabs > 0) return '\t';
  if (semis > commas && semis > 0) return ';';
  return ',';
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Converts an Excel column letter sequence ("A" -> 0, "Z" -> 25, "AA" -> 26). */
function excelColToIndex(colLetters: string): number {
  let idx = 0;
  for (let i = 0; i < colLetters.length; i++) {
    idx = idx * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRe.exec(xml)) !== null) {
    const inner = siMatch[1] ?? '';
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    let combined = '';
    while ((tMatch = tRe.exec(inner)) !== null) {
      combined += decodeXmlEntities(tMatch[1] ?? '');
    }
    strings.push(combined);
  }
  return strings;
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRe.exec(xml)) !== null) {
    const rowBody = rowMatch[1] ?? '';
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let fallbackCol = 0;

    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const body = cellMatch[2] ?? '';
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
      const colIdx = refMatch && refMatch[1] ? excelColToIndex(refMatch[1].toUpperCase()) : fallbackCol;
      fallbackCol = colIdx + 1;

      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch?.[1] ?? '';

      let value = '';
      if (cellType === 's') {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const idx = vMatch ? Number(vMatch[1]?.trim()) : -1;
        value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : '';
      } else if (cellType === 'inlineStr') {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body)) !== null) value += decodeXmlEntities(tm[1] ?? '');
      } else if (cellType === 'b') {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        value = vMatch?.[1]?.trim() === '1' ? 'TRUE' : 'FALSE';
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        value = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : '';
      }

      while (cells.length <= colIdx) cells.push('');
      cells[colIdx] = value.trim();
    }

    if (cells.some((c) => c !== '')) {
      rows.push(cells);
    }
  }
  return rows;
}

/** Unzips an `.xlsx` workbook with `fflate` and extracts the first worksheet as a 2D string grid. */
export function parseXlsxSheet(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes);
  const sharedEntry = files['xl/sharedStrings.xml'];
  const sharedStrings = sharedEntry ? parseSharedStringsXml(strFromU8(sharedEntry)) : [];

  const sheetEntry =
    files['xl/worksheets/sheet1.xml'] ??
    Object.entries(files)
      .filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))[0]?.[1];

  if (!sheetEntry) {
    throw new Error('No worksheet (xl/worksheets/sheet1.xml) found in .xlsx archive.');
  }
  return parseWorksheetXml(strFromU8(sheetEntry), sharedStrings);
}

const MOC_COLUMN_PATTERNS: { field: MocColumnField; patterns: RegExp[] }[] = [
  {
    field: 'mocNumber',
    patterns: [
      /^moc\s*(?:#|no\.?|num(?:ber)?|id)$/i,
      /^(?:change|mcr|ecn|ecr)\s*(?:#|no\.?|num(?:ber)?|id)$/i,
      /^(?:moc|ref(?:erence)?|id|number|no\.?)$/i,
    ],
  },
  {
    field: 'title',
    patterns: [
      /^(?:moc\s*)?(?:title|name|subject)$/i,
      /^(?:change\s*)?(?:title|short\s*description|description)$/i,
    ],
  },
  {
    field: 'date',
    patterns: [
      /^(?:moc\s*)?date$/i,
      /^(?:effective|implementation|implemented|closed|approval|approved|created|initiated)\s*date$/i,
      /^(?:date\s*(?:implemented|closed|approved|opened))$/i,
    ],
  },
  {
    field: 'affectedNodes',
    patterns: [
      /^affected\s*(?:nodes?|equipment|units?|systems?|areas?|tags?|p&ids?)/i,
      /^(?:nodes?|equipment|unit|system|area|tag\s*#?s?|p&ids?|drawings?)(?:\s*\/\s*(?:nodes?|equipment|units?|systems?))?$/i,
    ],
  },
  {
    field: 'status',
    patterns: [/^(?:moc\s*)?(?:status|state|stage|phase)$/i],
  },
  {
    field: 'summary',
    patterns: [
      /^(?:summary|scope|details|notes|comments|reason|justification)$/i,
      /^(?:pha|hazard|safety)\s*(?:impact|summary|notes|review)$/i,
      /^change\s*(?:summary|scope|details)$/i,
    ],
  },
  {
    field: 'reviewer',
    patterns: [
      /^(?:reviewer|reviewed\s*by|approver|approved\s*by|owner|engineer|lead|sponsor|originator|initiator|assigned\s*to)$/i,
    ],
  },
];

function detectMocColumns(headers: string[]): {
  indexByField: Partial<Record<MocColumnField, number>>;
  detectedColumns: Partial<Record<MocColumnField, string>>;
} {
  const indexByField: Partial<Record<MocColumnField, number>> = {};
  const detectedColumns: Partial<Record<MocColumnField, string>> = {};
  const usedCols = new Set<number>();

  for (const { field, patterns } of MOC_COLUMN_PATTERNS) {
    for (const pat of patterns) {
      const idx = headers.findIndex((h, i) => !usedCols.has(i) && pat.test(h.trim()));
      if (idx >= 0) {
        indexByField[field] = idx;
        detectedColumns[field] = headers[idx]!.trim();
        usedCols.add(idx);
        break;
      }
    }
  }
  return { indexByField, detectedColumns };
}

function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function normalizeImportedDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Excel numeric serial date (e.g. 45658)
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    const iso = excelSerialToIsoDate(Number(trimmed));
    if (iso) return iso;
  }
  return parseIsoDate(trimmed) ?? trimmed;
}

/**
 * Parses a standard MOC list from CSV, TSV, or `.xlsx` (via `fflate` `unzipSync`).
 * Auto-detects MOC Number, Title, Date, Affected Nodes/Equipment, Status, Summary, and Reviewer.
 */
export function parseMocList(
  bytesOrText: Uint8Array | ArrayBuffer | string,
  filename: string,
): MocImportResult {
  const lowerName = filename.trim().toLowerCase();
  const warnings: string[] = [];
  let grid: string[][];

  if (typeof bytesOrText === 'string') {
    const delim = lowerName.endsWith('.tsv') ? '\t' : lowerName.endsWith('.csv') ? ',' : undefined;
    grid = parseDelimitedText(bytesOrText, delim);
  } else {
    const bytes = bytesOrText instanceof Uint8Array ? bytesOrText : new Uint8Array(bytesOrText);
    if (lowerName.endsWith('.xlsx') || isZipBytes(bytes)) {
      grid = parseXlsxSheet(bytes);
    } else {
      const text = strFromU8(bytes);
      const delim = lowerName.endsWith('.tsv') ? '\t' : lowerName.endsWith('.csv') ? ',' : undefined;
      grid = parseDelimitedText(text, delim);
    }
  }

  if (grid.length === 0) {
    return { items: [], detectedColumns: {}, warnings: ['File is empty.'], totalRows: 0, skippedRows: 0 };
  }

  const headers = grid[0]!;
  const { indexByField, detectedColumns } = detectMocColumns(headers);

  if (indexByField.mocNumber === undefined && indexByField.title === undefined) {
    warnings.push(
      'Could not auto-detect MOC Number or Title columns from header row; falling back to first two columns.',
    );
    indexByField.mocNumber = 0;
    if (headers.length > 1) indexByField.title = 1;
  }

  const dataRows = grid.slice(1);
  const items: MocItem[] = [];
  let skippedRows = 0;

  const cell = (row: string[], field: MocColumnField): string => {
    const idx = indexByField[field];
    return idx !== undefined ? (row[idx] ?? '').trim() : '';
  };

  for (const row of dataRows) {
    const mocNumber = cell(row, 'mocNumber');
    const title = cell(row, 'title');
    if (!mocNumber && !title) {
      skippedRows++;
      continue;
    }
    items.push(
      newMocItem({
        mocNumber,
        title: title || mocNumber,
        date: normalizeImportedDate(cell(row, 'date')),
        affectedNodes: cell(row, 'affectedNodes'),
        status: cell(row, 'status') || 'Open',
        summary: cell(row, 'summary'),
        reviewer: cell(row, 'reviewer'),
        linkedNodeIds: [],
      }),
    );
  }

  return {
    items,
    detectedColumns,
    warnings,
    totalRows: dataRows.length,
    skippedRows,
  };
}

// ============================================================================
// Part 3: Extra Report Attachments & `setup:attachments` Persistence
// ============================================================================

export type AttachmentCategory =
  | 'chemical-inventory'
  | 'pid-list'
  | 'incident-history'
  | 'process-description'
  | 'moc-summary'
  | 'custom';

export const ATTACHMENT_CATEGORIES: AttachmentCategory[] = [
  'chemical-inventory',
  'pid-list',
  'incident-history',
  'process-description',
  'moc-summary',
  'custom',
];

export const ATTACHMENT_CATEGORY_LABELS: Record<AttachmentCategory, string> = {
  'chemical-inventory': 'Chemical Inventory List',
  'pid-list': 'P&ID / Drawing List',
  'incident-history': 'Incident History',
  'process-description': 'Process Description',
  'moc-summary': 'MOC Summary',
  custom: 'Custom Appendix',
};

export type AttachmentFormat = 'csv' | 'tsv' | 'markdown' | 'text' | 'table' | 'metadata';

export type ReportAttachment = {
  id: string;
  title: string;
  category: AttachmentCategory;
  format: AttachmentFormat;
  filename: string;
  content: string;
  description: string;
  includeInReport: boolean;
  addedAt: string;
  sizeBytes?: number;
  mimeType?: string;
  headers?: string[];
  rows?: string[][];
};

export type AttachmentsData = {
  attachments: ReportAttachment[];
};

export function createDefaultAttachmentsData(): AttachmentsData {
  return { attachments: [] };
}

export const DEFAULT_ATTACHMENTS_DATA: AttachmentsData = createDefaultAttachmentsData();

function isAttachmentCategory(v: unknown): v is AttachmentCategory {
  return typeof v === 'string' && (ATTACHMENT_CATEGORIES as string[]).includes(v);
}

function isAttachmentFormat(v: unknown): v is AttachmentFormat {
  return (
    typeof v === 'string' &&
    ['csv', 'tsv', 'markdown', 'text', 'table', 'metadata'].includes(v)
  );
}

export function newReportAttachment(
  fields: Pick<ReportAttachment, 'title'> & Partial<Omit<ReportAttachment, 'title'>>,
): ReportAttachment {
  const format: AttachmentFormat = isAttachmentFormat(fields.format) ? fields.format : 'text';
  return {
    id: fields.id?.trim() || newId(),
    title: fields.title.trim() || 'Untitled Appendix',
    category: isAttachmentCategory(fields.category) ? fields.category : 'custom',
    format,
    filename: fields.filename?.trim() ?? '',
    content: fields.content ?? '',
    description: fields.description?.trim() ?? '',
    includeInReport: fields.includeInReport ?? true,
    addedAt: fields.addedAt?.trim() || new Date().toISOString().slice(0, 10),
    ...(typeof fields.sizeBytes === 'number' ? { sizeBytes: fields.sizeBytes } : {}),
    ...(typeof fields.mimeType === 'string' && fields.mimeType ? { mimeType: fields.mimeType } : {}),
    ...(Array.isArray(fields.headers) ? { headers: fields.headers.map(String) } : {}),
    ...(Array.isArray(fields.rows) ? { rows: fields.rows.map((r) => r.map(String)) } : {}),
  };
}

function normalizeAttachment(raw: Partial<ReportAttachment> | null | undefined): ReportAttachment {
  return newReportAttachment({
    id: typeof raw?.id === 'string' ? raw.id : undefined,
    title: typeof raw?.title === 'string' ? raw.title : 'Untitled Appendix',
    category: raw?.category,
    format: raw?.format,
    filename: typeof raw?.filename === 'string' ? raw.filename : '',
    content: typeof raw?.content === 'string' ? raw.content : '',
    description: typeof raw?.description === 'string' ? raw.description : '',
    includeInReport: typeof raw?.includeInReport === 'boolean' ? raw.includeInReport : true,
    addedAt: typeof raw?.addedAt === 'string' ? raw.addedAt : undefined,
    sizeBytes: typeof raw?.sizeBytes === 'number' ? raw.sizeBytes : undefined,
    mimeType: typeof raw?.mimeType === 'string' ? raw.mimeType : undefined,
    headers: Array.isArray(raw?.headers) ? raw.headers : undefined,
    rows: Array.isArray(raw?.rows) ? raw.rows : undefined,
  });
}

export function normalizeAttachmentsData(raw: Partial<AttachmentsData> | null | undefined): AttachmentsData {
  if (!raw || typeof raw !== 'object') return createDefaultAttachmentsData();
  return {
    attachments: Array.isArray(raw.attachments) ? raw.attachments.map((a) => normalizeAttachment(a)) : [],
  };
}

export function parseAttachmentsData(json: string): AttachmentsData {
  if (!json.trim()) return createDefaultAttachmentsData();
  return normalizeAttachmentsData(JSON.parse(json) as Partial<AttachmentsData>);
}

export function serializeAttachmentsData(data: AttachmentsData): string {
  return JSON.stringify(normalizeAttachmentsData(data));
}

const attachmentsCache = new WeakMap<Entry, AttachmentsData>();

/** Reads extra report attachments from `setup:attachments`, cached per Entry. */
export function attachmentsOf(entries: Entries): AttachmentsData {
  const entry = entries.get(ATTACHMENTS_ID);
  if (!entry) return DEFAULT_ATTACHMENTS_DATA;
  let data = attachmentsCache.get(entry);
  if (!data) {
    try {
      data = parseAttachmentsData(entry.detail);
    } catch {
      data = createDefaultAttachmentsData();
    }
    attachmentsCache.set(entry, data);
  }
  return data;
}

/** Pure immutable helpers for managing `AttachmentsData`. */
export function addAttachment(data: AttachmentsData, item: ReportAttachment): AttachmentsData {
  return { attachments: [...data.attachments, normalizeAttachment(item)] };
}

export function updateAttachment(
  data: AttachmentsData,
  id: string,
  patch: Partial<Omit<ReportAttachment, 'id'>>,
): AttachmentsData {
  return {
    attachments: data.attachments.map((a) =>
      a.id === id ? normalizeAttachment({ ...a, ...patch, id: a.id }) : a,
    ),
  };
}

export function removeAttachment(data: AttachmentsData, id: string): AttachmentsData {
  return { attachments: data.attachments.filter((a) => a.id !== id) };
}

export function toggleAttachmentInReport(
  data: AttachmentsData,
  id: string,
  includeInReport: boolean,
): AttachmentsData {
  return updateAttachment(data, id, { includeInReport });
}

export function reorderAttachment(data: AttachmentsData, id: string, toIndex: number): AttachmentsData {
  const from = data.attachments.findIndex((a) => a.id === id);
  if (from < 0) return data;
  const clamped = Math.max(0, Math.min(data.attachments.length - 1, toIndex));
  if (from === clamped) return data;
  return { attachments: moved(data.attachments, from, clamped - from) };
}

function inferCategoryFromFilename(filename: string): AttachmentCategory {
  const lower = filename.toLowerCase();
  if (/chem|sds|msds|inventory|material/.test(lower)) return 'chemical-inventory';
  if (/p&?id|drawing|dwg/.test(lower)) return 'pid-list';
  if (/incident|near[\s_-]?miss|event/.test(lower)) return 'incident-history';
  if (/process|description|basis|narrative/.test(lower)) return 'process-description';
  if (/moc|change/.test(lower)) return 'moc-summary';
  return 'custom';
}

function inferFormatFromFilename(filename: string): AttachmentFormat {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.tsv')) return 'tsv';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.txt')) return 'text';
  return 'metadata';
}

/** Creates a `ReportAttachment` from an uploaded text/CSV/TSV/Markdown file. */
export function parseAttachmentFile(
  content: string,
  filename: string,
  options: { category?: AttachmentCategory; title?: string; sizeBytes?: number; mimeType?: string } = {},
): ReportAttachment {
  const format = inferFormatFromFilename(filename);
  const category = options.category ?? inferCategoryFromFilename(filename);
  const stem = filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const title = options.title?.trim() || stem || 'Uploaded Appendix';

  let headers: string[] | undefined;
  let rows: string[][] | undefined;
  if (format === 'csv' || format === 'tsv') {
    const grid = parseDelimitedText(content, format === 'tsv' ? '\t' : ',');
    if (grid.length > 0) {
      headers = grid[0]!;
      rows = grid.slice(1);
    }
  }

  return newReportAttachment({
    title,
    category,
    format,
    filename,
    content,
    includeInReport: true,
    sizeBytes: options.sizeBytes ?? content.length,
    mimeType: options.mimeType,
    headers,
    rows,
  });
}

// ---- Formatting attachments into report-ready sections/tables ----

export type ReportAppendixSection = {
  id: string;
  appendixLabel: string; // e.g. "Appendix A"
  title: string;
  category: AttachmentCategory;
  categoryLabel: string;
  format: AttachmentFormat;
  filename: string;
  description: string;
  table?: ReportTable;
  paragraphs?: string[];
  rawMarkdown?: string;
};

export type FormattedReportAppendices = {
  sections: ReportAppendixSection[];
  markdown: string;
};

function appendixLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `Appendix ${out}`;
}

/**
 * Converts all included `ReportAttachment` items into clean report-ready sections/tables
 * and combined Markdown for PDF, DOCX, and HTML reports.
 */
export function formatAttachmentsForReport(data: AttachmentsData): FormattedReportAppendices {
  const included = data.attachments.filter((a) => a.includeInReport);
  const sections: ReportAppendixSection[] = [];
  const mdParts: string[] = [];

  included.forEach((att, idx) => {
    const appendixLabel = appendixLetter(idx);
    const categoryLabel = ATTACHMENT_CATEGORY_LABELS[att.category] ?? 'Custom Appendix';

    let table: ReportTable | undefined;
    let paragraphs: string[] | undefined;
    let rawMarkdown: string | undefined;

    if (att.format === 'csv' || att.format === 'tsv') {
      const grid = parseDelimitedText(att.content, att.format === 'tsv' ? '\t' : ',');
      if (grid.length > 0) {
        const headers = grid[0]!;
        const colCount = headers.length;
        const rows = grid.slice(1).map((r) => {
          const padded = [...r];
          while (padded.length < colCount) padded.push('');
          return padded.slice(0, colCount);
        });
        table = { headers, rows };
      } else if (att.headers && att.headers.length > 0) {
        table = { headers: att.headers, rows: att.rows ?? [] };
      }
    } else if (att.format === 'table' && att.headers && att.headers.length > 0) {
      table = { headers: att.headers, rows: att.rows ?? [] };
    } else if (att.format === 'markdown') {
      rawMarkdown = att.content.trim();
    } else if (att.format === 'text') {
      paragraphs = att.content
        .split(/\r?\n\s*\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
    } else if (att.format === 'metadata') {
      const metaLine = [
        att.filename ? `File: ${att.filename}` : '',
        att.sizeBytes ? `Size: ${att.sizeBytes} bytes` : '',
        att.description ? att.description : '',
      ]
        .filter(Boolean)
        .join(' — ');
      paragraphs = metaLine ? [metaLine] : ['Attached reference document.'];
    }

    const section: ReportAppendixSection = {
      id: att.id,
      appendixLabel,
      title: att.title,
      category: att.category,
      categoryLabel,
      format: att.format,
      filename: att.filename,
      description: att.description,
      ...(table ? { table } : {}),
      ...(paragraphs ? { paragraphs } : {}),
      ...(rawMarkdown ? { rawMarkdown } : {}),
    };
    sections.push(section);

    mdParts.push(`## ${appendixLabel}: ${att.title}`, '');
    if (att.description) mdParts.push(att.description, '');
    if (table) {
      mdParts.push(renderMdTable(table), '');
    } else if (rawMarkdown) {
      mdParts.push(rawMarkdown, '');
    } else if (paragraphs && paragraphs.length > 0) {
      for (const p of paragraphs) mdParts.push(p, '');
    }
  });

  return {
    sections,
    markdown: mdParts.join('\n').trim() + (mdParts.length > 0 ? '\n' : ''),
  };
}
