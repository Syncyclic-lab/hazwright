// Pure study quality & completeness audit logic (HAZOP, risk matrix, LOPA, and revalidation).
// No React and no Tauri, so every rule is fast and easy to test.
import { cellName, ownText, setupOf as hazopSetupOf } from './hazop';
import {
  asChance,
  causeOf,
  count,
  formatNumber,
  KEY,
  layerInput,
  notCounted,
  rowsOf,
  setupOf as lopaSetupOf,
  shortAnswer,
  summarize,
  unlisted,
} from './lopa';
import { linkedItems, type Entries, type Entry, type Index } from './model';
import { matrixOf, ratingOf, type Level, type Matrix, type Named, type Rating, type RiskLevel } from './risk';

// ---- Deviation status ----

export const DEVIATION_STATUS_KEY = 'dev.status';

export type DeviationStatus = '' | 'reviewed-none' | 'not-applicable';

export const DEVIATION_STATUS_OPTIONS: DeviationStatus[] = ['', 'reviewed-none', 'not-applicable'];

export const DEVIATION_STATUS_LABELS: Record<DeviationStatus, string> = {
  '': 'Open',
  'reviewed-none': 'Reviewed — no causes',
  'not-applicable': 'Not applicable',
};

/** Reads a deviation's intentional status, normalizing unknown or blank values to `''`. */
export function deviationStatusOf(entry: Pick<Entry, 'values'>): DeviationStatus {
  const raw = entry.values[DEVIATION_STATUS_KEY] ?? '';
  return raw === 'reviewed-none' || raw === 'not-applicable' ? raw : '';
}

/** True when an empty deviation has been deliberately resolved rather than left untouched. */
export function isDeviationResolved(entry: Pick<Entry, 'values'>): boolean {
  return deviationStatusOf(entry) !== '';
}

// ---- Finding types ----

export type FindingSeverity = 'error' | 'warning' | 'info';
export type FindingCategory = 'hazop' | 'risk' | 'lopa' | 'revalidation';

export const SEVERITY_ORDER: FindingSeverity[] = ['error', 'warning', 'info'];
export const CATEGORY_ORDER: FindingCategory[] = ['hazop', 'risk', 'lopa', 'revalidation'];

export const SEVERITY_LABELS: Record<FindingSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  info: 'Info',
};

export const CATEGORY_LABELS: Record<FindingCategory, string> = {
  hazop: 'HAZOP',
  risk: 'Risk',
  lopa: 'LOPA',
  revalidation: 'Revalidation',
};

export type JumpTarget = {
  view: 'hazop' | 'lopa';
  nodeId?: string;
  deviationId?: string;
  scenarioId?: string;
  sheetId?: string;
  cell?: string;
};

export type FindingRule =
  | 'empty-deviation'
  | 'missing-consequence'
  | 'missing-safeguard'
  | 'orphan-recommendation'
  | 'missing-risk'
  | 'risk-increased'
  | 'high-risk-unmitigated'
  | 'unreviewed-row'
  | 'lopa-unlisted-safeguard'
  | 'lopa-unchecked-ipl'
  | 'lopa-severity-mismatch'
  | 'lopa-no-recommendation'
  | 'lopa-bpcs-double-count'
  | 'lopa-aggressive-alarm-pfd';

export type Finding = {
  id: string;
  rule: FindingRule;
  severity: FindingSeverity;
  category: FindingCategory;
  title: string;
  detail: string;
  /** Short breadcrumb such as "Node 1 · High pressure". */
  location: string;
  target: JumpTarget;
};

export type QualityCounts = {
  total: number;
  error: number;
  warning: number;
  info: number;
  byCategory: Record<FindingCategory, number>;
};

export type HealthBreakdown = {
  nodes: number;
  deviations: number;
  deviationsWithCauses: number;
  deviationsResolved: number;
  deviationsEmpty: number;
  causes: number;
  causesWithConsequence: number;
  causesFullyRated: number;
  lopaSheets: number;
  lopaMet: number;
  lopaShort: number;
  lopaIncomplete: number;
  /** 0–100 integer score summarizing completeness and rule compliance. */
  score: number;
};

export type QualityAudit = {
  findings: Finding[];
  counts: QualityCounts;
  health: HealthBreakdown;
};

export type QualityFilter = {
  severity?: FindingSeverity | 'all';
  category?: FindingCategory | 'all';
  query?: string;
};

export type DeviationOverview = {
  nodeId: string;
  nodeName: string;
  deviationId: string;
  deviationName: string;
  causeCount: number;
  status: DeviationStatus;
};

// ---- Rule helpers ----

const SEVERITY_RANK: Record<FindingSeverity, number> = { error: 0, warning: 1, info: 2 };

const HIGH_RISK_RE = /\b(high|critical|extreme|intolerable|unacceptable|catastrophic)\b/i;

const BPCS_RE =
  /\b(bpcs|basic process control|control (?:loop|system|valve)|dcs|pid|auto(?:matic)? control|fic|lic|pic|tic|fcv|lcv|pcv|tcv)\b/i;
const PLC_RE = /\bplc\b/i;
const SIS_RE = /\b(sis|sif|safety instrumented|safety plc)\b/i;

const OPERATOR_ALARM_RE =
  /\b(operator|alarm|human|manual (?:response|action|intervention|shutdown|isolation|trip)|alert|annunciat(?:or|ion)|high[- ]?(?:level|pressure|temp(?:erature)?|flow) alarm|low[- ]?(?:level|pressure|temp(?:erature)?|flow) alarm|lah|lal|pah|pal|tah|tal|fah|fal)\b/i;

const ALARM_PFD_FLOOR = 0.1;
const FLOAT_EPS = 1e-12;

/** True if text references a Basic Process Control System rather than a dedicated SIS/SIF. */
export function mentionsBpcs(text: string): boolean {
  if (!text.trim()) return false;
  if (BPCS_RE.test(text)) return true;
  return PLC_RE.test(text) && !SIS_RE.test(text);
}

/** True if layer wording describes operator response to an alarm or manual action. */
export function isOperatorOrAlarmLayer(text: string): boolean {
  return OPERATOR_ALARM_RE.test(text);
}

function riskOrder(matrix: Matrix, risk: RiskLevel): number {
  return matrix.risks.findIndex((r) => r.id === risk.id);
}

function isHighRisk(matrix: Matrix, risk: RiskLevel): boolean {
  if (matrix.risks.length === 0) return false;
  const idx = riskOrder(matrix, risk);
  if (idx < 0) return false;
  if (idx === matrix.risks.length - 1) return true;
  return HIGH_RISK_RE.test(risk.name);
}

function stagePair(matrix: Matrix): { before?: Named; after?: Named; all: Named[] } {
  const before = matrix.stages.find((s) => s.id === 'before') ?? matrix.stages[0];
  const after =
    matrix.stages.find((s) => s.id === 'after') ??
    (matrix.stages.length > 1 ? matrix.stages[matrix.stages.length - 1] : undefined);
  return {
    before,
    after: after && after.id !== before?.id ? after : undefined,
    all: matrix.stages,
  };
}

function worstSeverityOf(matrix: Matrix, rating: Rating | undefined): Level | undefined {
  if (!rating) return undefined;
  if (rating.worst) return rating.worst.severity;
  const levels = Object.values(rating.severities);
  if (levels.length === 0) return undefined;
  const rank = (level: Level) => matrix.severities.findIndex((s) => s.id === level.id);
  return levels.reduce((best, current) => (rank(current) > rank(best) ? current : best));
}

function missingRatingDetail(rating: Rating, stageName: string, causeText: string): string {
  const hasSeverity = Object.keys(rating.severities).length > 0;
  const hasLikelihood = Boolean(rating.likelihood);
  if (hasSeverity && !hasLikelihood) return `“${causeText}” is missing likelihood for ${stageName}.`;
  if (!hasSeverity && hasLikelihood) return `“${causeText}” is missing severity for ${stageName}.`;
  if (hasSeverity && hasLikelihood) return `“${causeText}” has an incomplete ${stageName} risk rating.`;
  return `“${causeText}” has no ${stageName} risk rating yet.`;
}

function labelFor(entry: Entry | undefined, fallback: string): string {
  const text = entry?.text.trim();
  return text || fallback;
}

function computeScore(counts: QualityCounts): number {
  const penalty = counts.error * 12 + counts.warning * 5 + counts.info * 1;
  return Math.max(0, Math.min(100, 100 - penalty));
}

/** Short status label matching the health score. */
export function healthLabel(score: number, counts: QualityCounts): string {
  if (counts.error > 0) return 'Action required';
  if (counts.warning > 0 || score < 95) return 'Needs attention';
  return 'Healthy';
}

/** Compact one-line summary for StatusBar or badges. */
export function qualitySummaryText(counts: QualityCounts): string {
  if (counts.total === 0) return 'Quality: clean';
  const parts: string[] = [];
  if (counts.error > 0) parts.push(`${counts.error} ${counts.error === 1 ? 'error' : 'errors'}`);
  if (counts.warning > 0) parts.push(`${counts.warning} ${counts.warning === 1 ? 'warning' : 'warnings'}`);
  if (counts.info > 0) parts.push(`${counts.info} info`);
  return `Quality: ${parts.join(', ')}`;
}

// ---- Main audit ----

/** Lists every deviation in study order with its cause count and review status. */
export function deviationOverviews(index: Index): DeviationOverview[] {
  const list: DeviationOverview[] = [];
  for (const node of index.nodes) {
    const nodeName = labelFor(node, '(unnamed node)');
    for (const dev of index.childrenOf(node.id)) {
      if (dev.kind !== 'deviation') continue;
      const causes = index.childrenOf(dev.id).filter((e) => e.kind === 'scenario');
      list.push({
        nodeId: node.id,
        nodeName,
        deviationId: dev.id,
        deviationName: labelFor(dev, '(unnamed deviation)'),
        causeCount: causes.length,
        status: deviationStatusOf(dev),
      });
    }
  }
  return list;
}

/** Audits every HAZOP deviation/cause and LOPA sheet in a study. */
export function auditStudy(entries: Entries, index: Index): QualityAudit {
  const findings: Finding[] = [];
  const matrix = matrixOf(entries);
  const hazopSetup = hazopSetupOf(entries);
  const lopaSetup = lopaSetupOf(entries);
  const stages = stagePair(matrix);
  const reviewCol = hazopSetup.columns.find((c) => c.id === 'review');

  const lopaSummaries = summarize(entries, index);
  const lopaByCause = new Map<string, (typeof lopaSummaries)[number][]>();
  for (const item of lopaSummaries) {
    const fromId = item.sheet.values[KEY.from];
    if (!fromId) continue;
    const list = lopaByCause.get(fromId);
    if (list) list.push(item);
    else lopaByCause.set(fromId, [item]);
  }

  let deviations = 0;
  let deviationsWithCauses = 0;
  let deviationsResolved = 0;
  let deviationsEmpty = 0;
  let causes = 0;
  let causesWithConsequence = 0;
  let causesFullyRated = 0;

  // 1. HAZOP completeness, risk integrity, and revalidation checks
  for (const node of index.nodes) {
    const nodeName = labelFor(node, '(unnamed node)');
    for (const dev of index.childrenOf(node.id)) {
      if (dev.kind !== 'deviation') continue;
      deviations += 1;
      const devName = labelFor(dev, '(unnamed deviation)');
      const devLocation = `${nodeName} · ${devName}`;
      const scenarios = index.childrenOf(dev.id).filter((e) => e.kind === 'scenario');

      if (scenarios.length === 0) {
        if (isDeviationResolved(dev)) {
          deviationsResolved += 1;
        } else {
          deviationsEmpty += 1;
          findings.push({
            id: `empty-deviation:${dev.id}`,
            rule: 'empty-deviation',
            severity: 'info',
            category: 'hazop',
            title: `Untouched empty deviation`,
            detail: `“${devName}” has no causes and is not marked as reviewed or not applicable.`,
            location: devLocation,
            target: { view: 'hazop', nodeId: node.id, deviationId: dev.id },
          });
        }
        continue;
      }

      deviationsWithCauses += 1;

      for (const scenario of scenarios) {
        causes += 1;
        const causeText = labelFor(scenario, '(no cause written)');
        const hasConsequence = scenario.detail.trim().length > 0;
        if (hasConsequence) {
          causesWithConsequence += 1;
        } else {
          findings.push({
            id: `missing-consequence:${scenario.id}`,
            rule: 'missing-consequence',
            severity: 'warning',
            category: 'hazop',
            title: 'Cause missing consequence',
            detail: `“${causeText}” has no consequence recorded.`,
            location: devLocation,
            target: {
              view: 'hazop',
              nodeId: node.id,
              deviationId: dev.id,
              scenarioId: scenario.id,
              cell: `${scenario.id}:detail`,
            },
          });
        }

        const stageRatings = new Map<string, Rating>();
        let hasAnyRating = false;
        for (const stage of stages.all) {
          const rating = ratingOf(matrix, scenario, stage.id);
          stageRatings.set(stage.id, rating);
          if (rating.worst || rating.likelihood || Object.keys(rating.severities).length > 0) {
            hasAnyRating = true;
          }
        }
        const beforeRating = stages.before ? stageRatings.get(stages.before.id) : undefined;
        const afterRating = stages.after ? stageRatings.get(stages.after.id) : undefined;

        const linkedSafeguards = linkedItems(entries, index, scenario.id, 'safeguard');
        if ((hasConsequence || hasAnyRating) && linkedSafeguards.length === 0) {
          findings.push({
            id: `missing-safeguard:${scenario.id}`,
            rule: 'missing-safeguard',
            severity: 'warning',
            category: 'hazop',
            title: 'Cause has no safeguards',
            detail: `“${causeText}” has no safeguards recorded.`,
            location: devLocation,
            target: {
              view: 'hazop',
              nodeId: node.id,
              deviationId: dev.id,
              scenarioId: scenario.id,
              cell: `add:safeguard:${scenario.id}`,
            },
          });
        }

        let allStagesRated = stages.all.length > 0;
        for (const stage of stages.all) {
          const rating = stageRatings.get(stage.id)!;
          if (!rating.worst) {
            allStagesRated = false;
            findings.push({
              id: `missing-risk:${scenario.id}:${stage.id}`,
              rule: 'missing-risk',
              severity: 'warning',
              category: 'risk',
              title: `Missing ${stage.name} risk rating`,
              detail: missingRatingDetail(rating, stage.name, causeText),
              location: devLocation,
              target: {
                view: 'hazop',
                nodeId: node.id,
                deviationId: dev.id,
                scenarioId: scenario.id,
                cell: `${scenario.id}:col:risk:${stage.id}`,
              },
            });
          }
        }
        if (allStagesRated) causesFullyRated += 1;

        if (stages.before && stages.after && beforeRating?.worst && afterRating?.worst) {
          const beforeRank = riskOrder(matrix, beforeRating.worst.risk);
          const afterRank = riskOrder(matrix, afterRating.worst.risk);
          if (afterRank > beforeRank) {
            findings.push({
              id: `risk-increased:${scenario.id}`,
              rule: 'risk-increased',
              severity: 'error',
              category: 'risk',
              title: `Risk increased after safeguards`,
              detail: `“${causeText}” moves from ${beforeRating.worst.severity.code}${beforeRating.likelihood?.code ?? ''} ${beforeRating.worst.risk.name} (${stages.before.name}) to ${afterRating.worst.severity.code}${afterRating.likelihood?.code ?? ''} ${afterRating.worst.risk.name} (${stages.after.name}).`,
              location: devLocation,
              target: {
                view: 'hazop',
                nodeId: node.id,
                deviationId: dev.id,
                scenarioId: scenario.id,
                cell: `${scenario.id}:col:risk:${stages.after.id}`,
              },
            });
          }
        }

        const effectiveWorst = afterRating?.worst ?? beforeRating?.worst;
        const effectiveStage = afterRating?.worst ? stages.after : stages.before;
        if (effectiveWorst && effectiveStage && isHighRisk(matrix, effectiveWorst.risk)) {
          const hasRecommendation = linkedItems(entries, index, scenario.id, 'recommendation').length > 0;
          const hasLopa = (lopaByCause.get(scenario.id)?.length ?? 0) > 0;
          if (!hasRecommendation && !hasLopa) {
            findings.push({
              id: `high-risk-unmitigated:${scenario.id}`,
              rule: 'high-risk-unmitigated',
              severity: 'error',
              category: 'risk',
              title: `High-risk cause needs recommendation or LOPA`,
              detail: `“${causeText}” is rated ${effectiveWorst.risk.name} (${effectiveStage.name}) with neither a recommendation nor a linked LOPA sheet.`,
              location: devLocation,
              target: {
                view: 'hazop',
                nodeId: node.id,
                deviationId: dev.id,
                scenarioId: scenario.id,
                cell: `add:recommendation:${scenario.id}`,
              },
            });
          }
        }

        if (reviewCol) {
          const reviewValue = ownText(reviewCol, scenario).trim();
          if (!reviewValue) {
            findings.push({
              id: `unreviewed-row:${scenario.id}`,
              rule: 'unreviewed-row',
              severity: 'warning',
              category: 'revalidation',
              title: 'Unreviewed revalidation row',
              detail: `“${causeText}” has no value in the ${reviewCol.name} column.`,
              location: devLocation,
              target: {
                view: 'hazop',
                nodeId: node.id,
                deviationId: dev.id,
                scenarioId: scenario.id,
                cell: cellName(reviewCol, scenario.id),
              },
            });
          }
        }
      }
    }
  }

  // 1b. Orphan, dangling, or empty recommendations
  const linksByItem = new Map<string, Entry[]>();
  for (const entry of entries.values()) {
    if (entry.kind !== 'link' || !entry.item) continue;
    const list = linksByItem.get(entry.item);
    if (list) list.push(entry);
    else linksByItem.set(entry.item, [entry]);
  }

  for (const rec of index.items.recommendation) {
    const recText = rec.text.trim();
    const isEmpty = recText.length === 0;
    const usageCount = index.usage.get(rec.id) ?? 0;

    if (usageCount === 0) {
      findings.push({
        id: `orphan-recommendation:${rec.id}`,
        rule: 'orphan-recommendation',
        severity: 'warning',
        category: 'hazop',
        title: isEmpty ? 'Empty orphan recommendation' : 'Orphan recommendation',
        detail: isEmpty
          ? 'A recommendation has empty wording and is not linked to any cause.'
          : `“${recText}” is not linked to any cause.`,
        location: 'Recommendations',
        target: { view: 'hazop' },
      });
      continue;
    }

    const links = linksByItem.get(rec.id) ?? [];
    const liveScenarios: Entry[] = [];
    let danglingCount = 0;
    for (const link of links) {
      const targetScenario = link.parent ? entries.get(link.parent) : undefined;
      if (targetScenario && targetScenario.kind === 'scenario') {
        liveScenarios.push(targetScenario);
      } else {
        danglingCount += 1;
      }
    }

    if (danglingCount > 0) {
      const recLabel = labelFor(rec, '(empty recommendation)');
      findings.push({
        id: `orphan-recommendation:dangling:${rec.id}`,
        rule: 'orphan-recommendation',
        severity: 'warning',
        category: 'hazop',
        title: liveScenarios.length === 0 ? 'Recommendation points to missing cause' : 'Recommendation has dangling link',
        detail:
          liveScenarios.length === 0
            ? `“${recLabel}” only links to a deleted or missing cause.`
            : `“${recLabel}” has ${danglingCount} ${danglingCount === 1 ? 'link' : 'links'} pointing to a deleted or missing cause.`,
        location: 'Recommendations',
        target: { view: 'hazop' },
      });
    }

    if (isEmpty && liveScenarios.length > 0) {
      const firstScenario = liveScenarios[0]!;
      const dev = firstScenario.parent ? entries.get(firstScenario.parent) : undefined;
      const node = dev?.parent ? entries.get(dev.parent) : undefined;
      const recLocation =
        node && dev
          ? `${labelFor(node, '(unnamed node)')} · ${labelFor(dev, '(unnamed deviation)')}`
          : 'Recommendations';
      findings.push({
        id: `orphan-recommendation:empty:${rec.id}`,
        rule: 'orphan-recommendation',
        severity: 'warning',
        category: 'hazop',
        title: 'Recommendation has empty wording',
        detail: `A recommendation linked to “${labelFor(firstScenario, '(no cause written)')}” has no wording.`,
        location: recLocation,
        target:
          node && dev
            ? {
                view: 'hazop',
                nodeId: node.id,
                deviationId: dev.id,
                scenarioId: firstScenario.id,
                cell: `add:recommendation:${firstScenario.id}`,
              }
            : { view: 'hazop' },
      });
    }
  }

  // 2. HAZOP ↔ LOPA consistency and CCPS / IEC 61511 rule checks
  let lopaMet = 0;
  let lopaShort = 0;
  let lopaIncomplete = 0;

  for (const { sheet, verdict } of lopaSummaries) {
    if (verdict.state === 'met') lopaMet += 1;
    else if (verdict.state === 'short') lopaShort += 1;
    else lopaIncomplete += 1;

    const from = causeOf(entries, sheet);
    const sheetTitle = labelFor(sheet, '(unnamed LOPA sheet)');
    const location = from
      ? `LOPA · ${labelFor(from.node, '(unnamed node)')} · ${labelFor(from.deviation, '(unnamed deviation)')}`
      : `LOPA · ${sheetTitle}`;
    const baseTarget: JumpTarget = {
      view: 'lopa',
      sheetId: sheet.id,
      ...(from ? { nodeId: from.node.id, deviationId: from.deviation.id, scenarioId: from.cause.id } : {}),
    };

    // 2a. Unlisted safeguards added on the linked HAZOP cause
    const missingSafeguards = unlisted(entries, index, sheet);
    if (missingSafeguards.length > 0) {
      const names = missingSafeguards.map((s) => s.text.trim() || '(unnamed safeguard)').join(', ');
      findings.push({
        id: `lopa-unlisted-safeguard:${sheet.id}`,
        rule: 'lopa-unlisted-safeguard',
        severity: 'warning',
        category: 'lopa',
        title: `LOPA missing ${missingSafeguards.length} linked ${missingSafeguards.length === 1 ? 'safeguard' : 'safeguards'}`,
        detail: `Safeguards on the HAZOP cause not listed on “${sheetTitle}”: ${names}.`,
        location,
        target: baseTarget,
      });
    }

    // 2b. Severity mismatch between linked HAZOP cause and LOPA sheet
    const lopaSeverityId = sheet.values[KEY.severity] ?? '';
    const lopaSeverity = lopaSeverityId ? matrix.severities.find((s) => s.id === lopaSeverityId) : undefined;
    if (from && lopaSeverity) {
      const beforeRating = stages.before ? ratingOf(matrix, from.cause, stages.before.id) : undefined;
      const afterRating = stages.after ? ratingOf(matrix, from.cause, stages.after.id) : undefined;
      const beforeSev = worstSeverityOf(matrix, beforeRating);
      const afterSev = worstSeverityOf(matrix, afterRating);
      const hazopSeverity = beforeSev ?? afterSev;
      const hazopStage = beforeSev ? stages.before : stages.after;
      if (hazopSeverity && hazopStage && hazopSeverity.id !== lopaSeverity.id) {
        findings.push({
          id: `lopa-severity-mismatch:${sheet.id}`,
          rule: 'lopa-severity-mismatch',
          severity: 'error',
          category: 'lopa',
          title: 'HAZOP and LOPA severity mismatch',
          detail: `HAZOP rates ${hazopSeverity.code} ${hazopSeverity.name} (${hazopStage.name}), but “${sheetTitle}” uses ${lopaSeverity.code} ${lopaSeverity.name}.`,
          location,
          target: baseTarget,
        });
      }
    }

    // 2c. Incomplete or short-target LOPA sheet with no recommendation on the linked cause
    if (from && (verdict.state === 'short' || verdict.state === 'incomplete')) {
      const hasRec = linkedItems(entries, index, from.cause.id, 'recommendation').length > 0;
      if (!hasRec) {
        const isShort = verdict.state === 'short';
        const reason = isShort ? verdict.needs : verdict.reason;
        findings.push({
          id: `lopa-no-recommendation:${sheet.id}`,
          rule: 'lopa-no-recommendation',
          severity: isShort ? 'error' : 'warning',
          category: 'lopa',
          title: isShort ? 'Short LOPA sheet has no recommendation' : 'Incomplete LOPA sheet has no recommendation',
          detail: `“${sheetTitle}” is ${shortAnswer(verdict).toLowerCase()} (${reason}), and linked cause “${labelFor(from.cause, '(no cause written)')}” has no recommendation.`,
          location,
          target: {
            view: 'hazop',
            nodeId: from.node.id,
            deviationId: from.deviation.id,
            scenarioId: from.cause.id,
            sheetId: sheet.id,
            cell: `add:recommendation:${from.cause.id}`,
          },
        });
      }
    }

    // 2d. Protection layer rules: unchecked IPLs, BPCS double-counting & aggressive operator/alarm PFD
    const countedLayers: Entry[] = [];
    for (const layer of rowsOf(index, sheet.id, 'layer')) {
      const reason = notCounted(layerInput(layer, lopaSetup), lopaSetup);
      if (reason !== null) {
        const layerName = labelFor(layer, '(unnamed layer)');
        findings.push({
          id: `lopa-unchecked-ipl:${sheet.id}:${layer.id}`,
          rule: 'lopa-unchecked-ipl',
          severity: 'warning',
          category: 'lopa',
          title: 'LOPA layer excluded from credit',
          detail: `Layer “${layerName}” on “${sheetTitle}” is not counted (${reason}).`,
          location,
          target: { ...baseTarget, cell: `${layer.id}:${KEY.pfd}` },
        });
      } else {
        countedLayers.push(layer);
      }
    }
    const countedBpcs = countedLayers.filter((layer) => mentionsBpcs(layer.text));
    const eventText = sheet.values[KEY.event] ?? '';

    if (mentionsBpcs(eventText) && countedBpcs.length > 0) {
      const names = countedBpcs.map((l) => `“${l.text.trim()}”`).join(', ');
      findings.push({
        id: `lopa-bpcs-double-count:ie:${sheet.id}`,
        rule: 'lopa-bpcs-double-count',
        severity: 'error',
        category: 'lopa',
        title: 'BPCS double-counted as initiator and layer',
        detail: `Initiating event “${eventText.trim()}” involves BPCS, and counted layer ${names} also relies on BPCS (CCPS / IEC 61511 independence rule).`,
        location,
        target: baseTarget,
      });
    }

    if (countedBpcs.length > 1) {
      const names = countedBpcs.map((l) => `“${l.text.trim()}”`).join(', ');
      findings.push({
        id: `lopa-bpcs-double-count:multi:${sheet.id}`,
        rule: 'lopa-bpcs-double-count',
        severity: 'error',
        category: 'lopa',
        title: `Multiple BPCS layers counted (${countedBpcs.length})`,
        detail: `“${sheetTitle}” takes credit for ${countedBpcs.length} BPCS layers (${names}). Confirm independence per CCPS / IEC 61511.`,
        location,
        target: baseTarget,
      });
    }

    for (const layer of countedLayers) {
      if (!isOperatorOrAlarmLayer(layer.text)) continue;
      const pfd = asChance(layer.values[KEY.pfd] ?? '');
      if (pfd !== null && pfd < ALARM_PFD_FLOOR - FLOAT_EPS) {
        findings.push({
          id: `lopa-aggressive-alarm-pfd:${sheet.id}:${layer.id}`,
          rule: 'lopa-aggressive-alarm-pfd',
          severity: 'warning',
          category: 'lopa',
          title: `Aggressive operator/alarm PFD (${formatNumber(pfd)})`,
          detail: `Layer “${layer.text.trim()}” claims PFD ${formatNumber(pfd)} (RRF ${count(1 / pfd)}), stronger than the typical 0.1 limit (RRF 10) for operator/alarm response.`,
          location,
          target: { ...baseTarget, cell: `${layer.id}:${KEY.pfd}` },
        });
      }
    }
  }

  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  const counts: QualityCounts = {
    total: findings.length,
    error: 0,
    warning: 0,
    info: 0,
    byCategory: { hazop: 0, risk: 0, lopa: 0, revalidation: 0 },
  };
  for (const finding of findings) {
    counts[finding.severity] += 1;
    counts.byCategory[finding.category] += 1;
  }

  const health: HealthBreakdown = {
    nodes: index.nodes.length,
    deviations,
    deviationsWithCauses,
    deviationsResolved,
    deviationsEmpty,
    causes,
    causesWithConsequence,
    causesFullyRated,
    lopaSheets: lopaSummaries.length,
    lopaMet,
    lopaShort,
    lopaIncomplete,
    score: computeScore(counts),
  };

  return { findings, counts, health };
}

/** Filters findings by severity, category, and free-text search query. */
export function filterFindings(findings: Finding[], filter: QualityFilter): Finding[] {
  const severity = filter.severity ?? 'all';
  const category = filter.category ?? 'all';
  const q = (filter.query ?? '').trim().toLowerCase();
  return findings.filter((f) => {
    if (severity !== 'all' && f.severity !== severity) return false;
    if (category !== 'all' && f.category !== category) return false;
    if (!q) return true;
    return (
      f.title.toLowerCase().includes(q) ||
      f.detail.toLowerCase().includes(q) ||
      f.location.toLowerCase().includes(q) ||
      f.rule.toLowerCase().includes(q) ||
      CATEGORY_LABELS[f.category].toLowerCase().includes(q)
    );
  });
}
