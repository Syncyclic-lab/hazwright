// Interactive registers (Recommendations, Safeguards/IPLs, High-Risk Scenarios).
// Pure logic: no React and no Tauri. Numbering matches report-content.ts (`1.2.1`, `S1`, `R1`).
import { asChance, causeOf, KEY, layerInput, notCounted, rowsOf, setupOf as lopaOf, silFor, summarize, shortAnswer } from './lopa';
import { buildIndex, linkedItems, sameWording, type Entries, type Entry, type ItemKind } from './model';
import { detailsOf, nodeKey } from './report';
import { matrixOf, ratingOf, ratingText, type Matrix, type Named, type RiskLevel } from './risk';

export type RegisterTab = 'recommendations' | 'safeguards' | 'scenarios';
export type SortDirection = 'asc' | 'desc';

export type RiskSummary = {
  stageId: string;
  stageName: string;
  riskId: string;
  riskName: string;
  riskColor: string;
  riskIndex: number;
  severityCode: string;
  severityName: string;
  severityIndex: number;
  likelihoodCode: string;
  likelihoodName: string;
  likelihoodIndex: number;
  label: string;
};

export type CauseRefInfo = {
  causeId: string;
  ref: string;
  text: string;
  consequence: string;
  nodeId: string;
  nodeNumber: number;
  nodeName: string;
  deviationId: string;
  deviationName: string;
  linkId?: string;
  inReport: boolean;
};

export type LopaGapSummary = {
  sheetId: string;
  sheetNumber: number;
  title: string;
  state: 'met' | 'short' | 'incomplete';
  shortAnswer: string;
  gapFactor: number | null;
  sil: string | null;
  reason: string | null;
};

export type CustomColumnDef = {
  key: string;
  label: string;
};

export type RecommendationRow = {
  itemId: string;
  ref: string;
  text: string;
  primaryLinkId: string | null;
  causes: CauseRefInfo[];
  nodeIds: string[];
  nodeNames: string[];
  worstByStage: Record<string, RiskSummary | null>;
  worstBefore: RiskSummary | null;
  worstAfter: RiskSummary | null;
  lopaGaps: LopaGapSummary[];
  hasLopaGap: boolean;
  customFields: Record<string, string>;
  shared: boolean;
  inReport: boolean;
};

export type SafeguardLopaUse = {
  sheetId: string;
  sheetNumber: number;
  title: string;
  layerId: string;
  layerName: string;
  pfd: string;
  counted: boolean;
  reason: string | null;
  causeRef: string | null;
  sameCause: boolean;
};

export type SafeguardRow = {
  itemId: string;
  ref: string;
  text: string;
  primaryLinkId: string | null;
  causes: CauseRefInfo[];
  nodeIds: string[];
  nodeNames: string[];
  lopaSheets: SafeguardLopaUse[];
  countedSheetCount: number;
  totalLopaLinkCount: number;
  unlistedOnLopa: { sheetId: string; sheetNumber: number; title: string }[];
  reuseScope: 'none' | 'causes' | 'lopa' | 'both';
  commonCauseReasons: string[];
  commonCauseWarning: string | null;
  worstRisk: RiskSummary | null;
  inReport: boolean;
};

export type ScenarioRow = {
  causeId: string;
  ref: string;
  cause: string;
  consequence: string;
  nodeId: string;
  nodeNumber: number;
  nodeName: string;
  deviationId: string;
  deviationName: string;
  ratings: Record<string, RiskSummary | null>;
  before: RiskSummary | null;
  after: RiskSummary | null;
  safeguardRefs: string[];
  safeguardCount: number;
  recommendationRefs: string[];
  recommendationCount: number;
  lopaSheets: LopaGapSummary[];
  hasRecommendation: boolean;
  hasLopa: boolean;
  hasLopaGap: boolean;
  inReport: boolean;
};

export type StudyRegisters = {
  recommendations: RecommendationRow[];
  recommendationCustomColumns: CustomColumnDef[];
  safeguards: SafeguardRow[];
  scenarios: ScenarioRow[];
  matrix: Matrix;
  stages: Named[];
  risks: RiskLevel[];
  nodes: { id: string; number: number; name: string; inReport: boolean }[];
};

function summarizeRisk(matrix: Matrix, entry: Entry, stage: Named): RiskSummary | null {
  const rating = ratingOf(matrix, entry, stage.id);
  const { worst, likelihood } = rating;
  if (!worst || !likelihood) return null;
  return {
    stageId: stage.id,
    stageName: stage.name,
    riskId: worst.risk.id,
    riskName: worst.risk.name,
    riskColor: worst.risk.color,
    riskIndex: matrix.risks.findIndex((r) => r.id === worst.risk.id),
    severityCode: worst.severity.code,
    severityName: worst.severity.name,
    severityIndex: matrix.severities.findIndex((s) => s.id === worst.severity.id),
    likelihoodCode: likelihood.code,
    likelihoodName: likelihood.name,
    likelihoodIndex: matrix.likelihoods.findIndex((l) => l.id === likelihood.id),
    label: ratingText(rating),
  };
}

function compareRisk(a: RiskSummary | null, b: RiskSummary | null): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  return a.riskIndex - b.riskIndex || a.severityIndex - b.severityIndex || a.likelihoodIndex - b.likelihoodIndex;
}

function pickWorst(summaries: (RiskSummary | null)[]): RiskSummary | null {
  let best: RiskSummary | null = null;
  for (const s of summaries) {
    if (s && (!best || compareRisk(s, best) > 0)) best = s;
  }
  return best;
}

function compareRef(a: string, b: string): number {
  const numsA = a.replace(/^[A-Z]+/i, '').split('.').map(Number);
  const numsB = b.replace(/^[A-Z]+/i, '').split('.').map(Number);
  const len = Math.max(numsA.length, numsB.length);
  for (let i = 0; i < len; i++) {
    const da = numsA[i] ?? 0;
    const db = numsB[i] ?? 0;
    if (da !== db) return da - db;
  }
  return a.localeCompare(b);
}

function labelForCustomKey(key: string): string {
  const stripped = key.replace(/^(col\.|rec\.|meta\.)/, '');
  const words = stripped.replace(/[_.-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

function uniqueOrdered<T>(items: T[]): T[] {
  return [...new Set(items)];
}

/** Builds all three interactive registers in a single pass with consistent `report-content.ts` numbering. */
export function buildRegisters(entries: Entries): StudyRegisters {
  const index = buildIndex(entries);
  const matrix = matrixOf(entries);
  const details = detailsOf(entries);
  const lopaSetup = lopaOf(entries);
  const firstStage = matrix.stages[0];
  const lastStage = matrix.stages.length > 1 ? matrix.stages[matrix.stages.length - 1] : undefined;

  const nodes = index.nodes.map((node, i) => ({
    id: node.id,
    number: i + 1,
    name: node.text || `Node ${i + 1}`,
    inReport: details[nodeKey(node.id)] !== 'out',
  }));

  // Map LOPA sheets by id and by originating HAZOP cause id.
  const summarizedSheets = summarize(entries, index);
  const lopaByCause = new Map<string, LopaGapSummary[]>();
  const lopaSheetMeta = summarizedSheets.map(({ sheet, verdict }, i) => {
    const summary: LopaGapSummary = {
      sheetId: sheet.id,
      sheetNumber: i + 1,
      title: sheet.text || `LOPA ${i + 1}`,
      state: verdict.state,
      shortAnswer: shortAnswer(verdict),
      gapFactor: verdict.state === 'short' ? verdict.factor : null,
      sil: verdict.state === 'short' ? silFor(verdict.factor) : null,
      reason: verdict.state === 'incomplete' ? verdict.reason : null,
    };
    const fromId = sheet.values[KEY.from] ?? '';
    if (fromId) {
      const list = lopaByCause.get(fromId) ?? [];
      list.push(summary);
      lopaByCause.set(fromId, list);
    }
    return { sheet, summary, fromId, layers: rowsOf(index, sheet.id, 'layer') };
  });

  // Number included-in-report nodes first so refs match report-content.ts exactly.
  const passOrder = [...nodes.filter((n) => n.inReport), ...nodes.filter((n) => !n.inReport)];
  const causeRefMap = new Map<string, CauseRefInfo>();
  const items = new Map<
    string,
    { ref: string; kind: ItemKind; item: Entry; causes: CauseRefInfo[]; inReport: boolean }
  >();
  const counts = { safeguard: 0, recommendation: 0 };
  const letter = { safeguard: 'S', recommendation: 'R' };
  const scenarioOrder: string[] = [];

  for (const nodeMeta of passOrder) {
    const deviations = index.childrenOf(nodeMeta.id);
    deviations.forEach((deviation, d) => {
      const causes = index.childrenOf(deviation.id);
      causes.forEach((cause, c) => {
        const ref = `${nodeMeta.number}.${d + 1}.${c + 1}`;
        const causeInfo: CauseRefInfo = {
          causeId: cause.id,
          ref,
          text: cause.text,
          consequence: cause.detail,
          nodeId: nodeMeta.id,
          nodeNumber: nodeMeta.number,
          nodeName: nodeMeta.name,
          deviationId: deviation.id,
          deviationName: deviation.text,
          inReport: nodeMeta.inReport,
        };
        causeRefMap.set(cause.id, causeInfo);
        scenarioOrder.push(cause.id);

        for (const kind of ['safeguard', 'recommendation'] as ItemKind[]) {
          for (const { link, item } of linkedItems(entries, index, cause.id, kind)) {
            const linkedInfo: CauseRefInfo = { ...causeInfo, linkId: link.id };
            const known = items.get(item.id);
            if (known) {
              known.causes.push(linkedInfo);
              if (nodeMeta.inReport) known.inReport = true;
            } else {
              items.set(item.id, {
                ref: `${letter[kind]}${++counts[kind]}`,
                kind,
                item,
                causes: [linkedInfo],
                inReport: nodeMeta.inReport,
              });
            }
          }
        }
      });
    });
  }

  // Recommendation Register
  const customKeys = new Set<string>();
  const recommendations: RecommendationRow[] = [];
  for (const rec of items.values()) {
    if (rec.kind !== 'recommendation') continue;
    const causeEntries = rec.causes.map((c) => entries.get(c.causeId)!).filter(Boolean);
    const worstByStage: Record<string, RiskSummary | null> = {};
    for (const stage of matrix.stages) {
      worstByStage[stage.id] = pickWorst(causeEntries.map((ce) => summarizeRisk(matrix, ce, stage)));
    }
    const worstBefore = firstStage ? (worstByStage[firstStage.id] ?? null) : null;
    const worstAfter = lastStage ? (worstByStage[lastStage.id] ?? null) : null;
    const lopaGaps = rec.causes.flatMap((c) => lopaByCause.get(c.causeId) ?? []);
    const uniqueGaps = [...new Map(lopaGaps.map((g) => [g.sheetId, g])).values()];
    const customFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec.item.values)) {
      if (v) {
        customKeys.add(k);
        customFields[k] = v;
      }
    }
    recommendations.push({
      itemId: rec.item.id,
      ref: rec.ref,
      text: rec.item.text,
      primaryLinkId: rec.causes[0]?.linkId ?? null,
      causes: rec.causes,
      nodeIds: uniqueOrdered(rec.causes.map((c) => c.nodeId)),
      nodeNames: uniqueOrdered(rec.causes.map((c) => c.nodeName)),
      worstByStage,
      worstBefore,
      worstAfter,
      lopaGaps: uniqueGaps,
      hasLopaGap: uniqueGaps.some((g) => g.state === 'short'),
      customFields,
      shared: rec.causes.length > 1,
      inReport: rec.inReport,
    });
  }

  const recommendationCustomColumns: CustomColumnDef[] = [...customKeys]
    .sort()
    .map((key) => ({ key, label: labelForCustomKey(key) }));

  // Safeguard / IPL Register
  const safeguards: SafeguardRow[] = [];
  for (const sg of items.values()) {
    if (sg.kind !== 'safeguard') continue;
    const causeIds = new Set(sg.causes.map((c) => c.causeId));
    const lopaSheets: SafeguardLopaUse[] = [];
    const unlistedOnLopa: { sheetId: string; sheetNumber: number; title: string }[] = [];

    for (const meta of lopaSheetMeta) {
      const fromCause = meta.fromId ? causeRefMap.get(meta.fromId) : undefined;
      const sameCause = causeIds.has(meta.fromId);
      const matchingLayers = meta.layers.filter(
        (layer) => layer.values[KEY.from] === sg.item.id || sameWording(layer.text, sg.item.text),
      );
      if (matchingLayers.length) {
        for (const layer of matchingLayers) {
          const input = layerInput(layer, lopaSetup);
          const why = notCounted(input, lopaSetup);
          lopaSheets.push({
            sheetId: meta.summary.sheetId,
            sheetNumber: meta.summary.sheetNumber,
            title: meta.summary.title,
            layerId: layer.id,
            layerName: layer.text,
            pfd: asChance(input.pfd) !== null ? input.pfd : '',
            counted: why === null,
            reason: why,
            causeRef: fromCause?.ref ?? null,
            sameCause,
          });
        }
      } else if (sameCause) {
        unlistedOnLopa.push({
          sheetId: meta.summary.sheetId,
          sheetNumber: meta.summary.sheetNumber,
          title: meta.summary.title,
        });
      }
    }

    const countedSheetIds = new Set(lopaSheets.filter((u) => u.counted).map((u) => u.sheetId));
    const countedSheetCount = countedSheetIds.size;
    const multipleCauses = sg.causes.length > 1;
    const multipleLopa = countedSheetCount > 1;
    const commonCauseReasons: string[] = [];
    if (multipleLopa) {
      commonCauseReasons.push(
        `Credited on ${countedSheetCount} LOPA sheets (check independence / common-cause failure)`,
      );
    }
    if (multipleCauses) {
      commonCauseReasons.push(`Shared across ${sg.causes.length} HAZOP causes`);
    }
    const reuseScope: SafeguardRow['reuseScope'] =
      multipleLopa && multipleCauses ? 'both' : multipleLopa ? 'lopa' : multipleCauses ? 'causes' : 'none';

    const causeEntries = sg.causes.map((c) => entries.get(c.causeId)!).filter(Boolean);
    const worstRisk = firstStage ? pickWorst(causeEntries.map((ce) => summarizeRisk(matrix, ce, firstStage))) : null;

    safeguards.push({
      itemId: sg.item.id,
      ref: sg.ref,
      text: sg.item.text,
      primaryLinkId: sg.causes[0]?.linkId ?? null,
      causes: sg.causes,
      nodeIds: uniqueOrdered(sg.causes.map((c) => c.nodeId)),
      nodeNames: uniqueOrdered(sg.causes.map((c) => c.nodeName)),
      lopaSheets,
      countedSheetCount,
      totalLopaLinkCount: lopaSheets.length,
      unlistedOnLopa,
      reuseScope,
      commonCauseReasons,
      commonCauseWarning: commonCauseReasons.length ? commonCauseReasons.join(' · ') : null,
      worstRisk,
      inReport: sg.inReport,
    });
  }

  // High-Risk Scenarios Register
  const scenarios: ScenarioRow[] = scenarioOrder.map((causeId) => {
    const info = causeRefMap.get(causeId)!;
    const causeEntry = entries.get(causeId)!;
    const ratings: Record<string, RiskSummary | null> = {};
    for (const stage of matrix.stages) {
      ratings[stage.id] = summarizeRisk(matrix, causeEntry, stage);
    }
    const sRefs = linkedItems(entries, index, causeId, 'safeguard').map(({ item }) => items.get(item.id)!.ref);
    const rRefs = linkedItems(entries, index, causeId, 'recommendation').map(({ item }) => items.get(item.id)!.ref);
    const sheets = lopaByCause.get(causeId) ?? [];
    return {
      causeId,
      ref: info.ref,
      cause: info.text,
      consequence: info.consequence,
      nodeId: info.nodeId,
      nodeNumber: info.nodeNumber,
      nodeName: info.nodeName,
      deviationId: info.deviationId,
      deviationName: info.deviationName,
      ratings,
      before: firstStage ? (ratings[firstStage.id] ?? null) : null,
      after: lastStage ? (ratings[lastStage.id] ?? null) : null,
      safeguardRefs: sRefs,
      safeguardCount: sRefs.length,
      recommendationRefs: rRefs,
      recommendationCount: rRefs.length,
      lopaSheets: sheets,
      hasRecommendation: rRefs.length > 0,
      hasLopa: sheets.length > 0,
      hasLopaGap: sheets.some((g) => g.state === 'short'),
      inReport: info.inReport,
    };
  });

  // Default order: High-Risk Scenarios sorted worst-first by first stage.
  const defaultScenarios = sortScenarios(scenarios, 'rank', 'desc', firstStage?.id);

  return {
    recommendations,
    recommendationCustomColumns,
    safeguards,
    scenarios: defaultScenarios,
    matrix,
    stages: matrix.stages,
    risks: matrix.risks,
    nodes,
  };
}

// ---- Filtering & Sorting ----

export type RecommendationFilter = {
  search?: string;
  nodeId?: string;
  riskId?: string;
  lopaGapOnly?: boolean;
  sharedOnly?: boolean;
  inReportOnly?: boolean;
};

export type RecommendationSortKey = 'ref' | 'text' | 'causeCount' | 'worstBefore' | 'worstAfter' | 'lopaGap';

export function filterRecommendations(rows: RecommendationRow[], filter: RecommendationFilter = {}): RecommendationRow[] {
  const q = filter.search?.trim().toLowerCase() ?? '';
  return rows.filter((row) => {
    if (filter.inReportOnly && !row.inReport) return false;
    if (filter.nodeId && !row.nodeIds.includes(filter.nodeId)) return false;
    if (filter.riskId && row.worstBefore?.riskId !== filter.riskId) return false;
    if (filter.lopaGapOnly && !row.hasLopaGap) return false;
    if (filter.sharedOnly && !row.shared) return false;
    if (q) {
      const hay = [
        row.ref,
        row.text,
        ...row.causes.map((c) => `${c.ref} ${c.text} ${c.nodeName}`),
        ...row.lopaGaps.map((g) => `LOPA ${g.sheetNumber} ${g.title} ${g.shortAnswer}`),
        ...Object.values(row.customFields),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function sortRecommendations(
  rows: RecommendationRow[],
  key: RecommendationSortKey,
  dir: SortDirection = 'asc',
): RecommendationRow[] {
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    if (key === 'ref') cmp = compareRef(a.ref, b.ref);
    else if (key === 'text') cmp = a.text.localeCompare(b.text);
    else if (key === 'causeCount') cmp = a.causes.length - b.causes.length;
    else if (key === 'worstBefore') cmp = compareRisk(a.worstBefore, b.worstBefore);
    else if (key === 'worstAfter') cmp = compareRisk(a.worstAfter, b.worstAfter);
    else if (key === 'lopaGap') {
      const gapA = Math.max(0, ...a.lopaGaps.map((g) => g.gapFactor ?? 0));
      const gapB = Math.max(0, ...b.lopaGaps.map((g) => g.gapFactor ?? 0));
      cmp = Number(a.hasLopaGap) - Number(b.hasLopaGap) || gapA - gapB;
    }
    return cmp * factor || compareRef(a.ref, b.ref);
  });
}

export type SafeguardFilter = {
  search?: string;
  nodeId?: string;
  warningsOnly?: boolean;
  lopaCountedOnly?: boolean;
  inReportOnly?: boolean;
};

export type SafeguardSortKey = 'ref' | 'text' | 'causeCount' | 'countedLopa' | 'warning';

export function filterSafeguards(rows: SafeguardRow[], filter: SafeguardFilter = {}): SafeguardRow[] {
  const q = filter.search?.trim().toLowerCase() ?? '';
  return rows.filter((row) => {
    if (filter.inReportOnly && !row.inReport) return false;
    if (filter.nodeId && !row.nodeIds.includes(filter.nodeId)) return false;
    if (filter.warningsOnly && !row.commonCauseWarning) return false;
    if (filter.lopaCountedOnly && row.countedSheetCount === 0) return false;
    if (q) {
      const hay = [
        row.ref,
        row.text,
        ...row.causes.map((c) => `${c.ref} ${c.text} ${c.nodeName}`),
        ...row.lopaSheets.map((s) => `LOPA ${s.sheetNumber} ${s.title}`),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const REUSE_RANK: Record<SafeguardRow['reuseScope'], number> = { none: 0, causes: 1, lopa: 2, both: 3 };

export function sortSafeguards(
  rows: SafeguardRow[],
  key: SafeguardSortKey,
  dir: SortDirection = 'asc',
): SafeguardRow[] {
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    if (key === 'ref') cmp = compareRef(a.ref, b.ref);
    else if (key === 'text') cmp = a.text.localeCompare(b.text);
    else if (key === 'causeCount') cmp = a.causes.length - b.causes.length;
    else if (key === 'countedLopa') cmp = a.countedSheetCount - b.countedSheetCount;
    else if (key === 'warning') cmp = REUSE_RANK[a.reuseScope] - REUSE_RANK[b.reuseScope];
    return cmp * factor || compareRef(a.ref, b.ref);
  });
}

export type ScenarioFilter = {
  search?: string;
  stageId?: string;
  /** Keep only scenarios whose rating at `stageId` matches this risk id (or `'unrated'`). */
  riskId?: string;
  nodeId?: string;
  missingRec?: boolean;
  missingLopa?: boolean;
  hasLopaGap?: boolean;
  inReportOnly?: boolean;
};

export type ScenarioSortKey = 'rank' | 'ref' | 'node' | 'cause' | 'safeguards' | 'recommendations' | 'lopa';

export function filterScenarios(rows: ScenarioRow[], filter: ScenarioFilter = {}): ScenarioRow[] {
  const q = filter.search?.trim().toLowerCase() ?? '';
  return rows.filter((row) => {
    if (filter.inReportOnly && !row.inReport) return false;
    if (filter.nodeId && row.nodeId !== filter.nodeId) return false;
    if (filter.riskId) {
      const rating = filter.stageId ? (row.ratings[filter.stageId] ?? null) : row.before;
      if (filter.riskId === 'unrated') {
        if (rating !== null) return false;
      } else if (rating?.riskId !== filter.riskId) {
        return false;
      }
    }
    if (filter.missingRec && row.hasRecommendation) return false;
    if (filter.missingLopa && row.hasLopa) return false;
    if (filter.hasLopaGap && !row.hasLopaGap) return false;
    if (q) {
      const hay = [
        row.ref,
        row.nodeName,
        row.deviationName,
        row.cause,
        row.consequence,
        ...row.safeguardRefs,
        ...row.recommendationRefs,
        ...row.lopaSheets.map((g) => `LOPA ${g.sheetNumber} ${g.title} ${g.shortAnswer}`),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function sortScenarios(
  rows: ScenarioRow[],
  key: ScenarioSortKey,
  dir: SortDirection = 'desc',
  stageId?: string,
): ScenarioRow[] {
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    if (key === 'rank') {
      const ra = stageId ? (a.ratings[stageId] ?? null) : a.before;
      const rb = stageId ? (b.ratings[stageId] ?? null) : b.before;
      // Keep unrated rows at the bottom regardless of asc/desc.
      if (!ra && !rb) return compareRef(a.ref, b.ref);
      if (!ra) return 1;
      if (!rb) return -1;
      cmp = compareRisk(ra, rb);
    } else if (key === 'ref') cmp = compareRef(a.ref, b.ref);
    else if (key === 'node') cmp = a.nodeNumber - b.nodeNumber || compareRef(a.ref, b.ref);
    else if (key === 'cause') cmp = a.cause.localeCompare(b.cause);
    else if (key === 'safeguards') cmp = a.safeguardCount - b.safeguardCount;
    else if (key === 'recommendations') cmp = a.recommendationCount - b.recommendationCount;
    else if (key === 'lopa') {
      cmp = Number(a.hasLopaGap) - Number(b.hasLopaGap) || a.lopaSheets.length - b.lopaSheets.length;
    }
    return cmp * factor || compareRef(a.ref, b.ref);
  });
}

export { causeOf };
