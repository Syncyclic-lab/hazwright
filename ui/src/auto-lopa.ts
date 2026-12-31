// Standard Cause Category pick-list builder and automatic HAZOP -> LOPA trigger evaluator (A08).
import type { Choice, Column } from './columns';
import { causeSideColumns, layout, setupOf as hazopOf, valueKey } from './hazop';
import { KEY as LOPA_KEY, setupOf as lopaOf, usualEventValues, type LibraryRow } from './lopa';
import type { Change, Entries } from './model';
import { matrixOf, ratingOf } from './risk';

export const CAUSE_CATEGORY_COLUMN_ID = 'cause-category';

/** Builds a standard Cause Category dropdown column whose choices link 1-to-1 to LOPA Initiating Events. */
export function buildCauseCategoryColumn(events: LibraryRow[]): Column {
  const choices: Choice[] = events.map((ev, i) => ({
    id: `cc-${ev.id || i + 1}`,
    name: ev.name,
    lopaIeId: ev.id,
  }));
  return {
    id: CAUSE_CATEGORY_COLUMN_ID,
    name: 'Cause Category',
    type: 'list',
    choices,
    width: 'normal',
    hidden: false,
    builtin: false,
  };
}

export type AutoLopaMatch = {
  scenarioId: string;
  eventId: string;
  eventName: string;
  frequency: string;
  causeCategoryName: string;
  severityCode: string;
  severityName: string;
};

/**
 * Evaluates whether a HAZOP scenario qualifies to be auto-brought into LOPA:
 * 1. `hazop.autoLopa.enabled` is true
 * 2. Scenario does not already have a linked LOPA sheet
 * 3. Scenario's highest severity (across matrix stages/categories) >= `minSeverityId`
 * 4. The chosen option in `causeCategoryColumnId` links to a LOPA initiating event (`choice.lopaIeId`)
 */
export function evaluateAutoLopa(entries: Entries, scenarioId: string): AutoLopaMatch | null {
  const hazop = hazopOf(entries);
  const rule = hazop.autoLopa;
  if (!rule?.enabled || !rule.minSeverityId || !rule.causeCategoryColumnId) return null;

  const scenario = entries.get(scenarioId);
  if (!scenario || scenario.kind !== 'scenario') return null;

  // Already has a LOPA sheet linked to this scenario?
  for (const e of entries.values()) {
    if (e.kind === 'lopa' && e.values[LOPA_KEY.from] === scenarioId) return null;
  }

  const matrix = matrixOf(entries);
  const minSevIdx = matrix.severities.findIndex((s) => s.id === rule.minSeverityId);
  if (minSevIdx < 0) return null;

  // Determine the scenario's highest recorded severity across all matrix stages & categories.
  let bestSevIdx = -1;
  let bestSev = matrix.severities[0];
  for (const st of matrix.stages) {
    const rating = ratingOf(matrix, scenario, st.id);
    for (const sev of Object.values(rating.severities)) {
      const idx = matrix.severities.findIndex((s) => s.id === sev.id);
      if (idx > bestSevIdx) {
        bestSevIdx = idx;
        bestSev = sev;
      }
    }
  }
  if (bestSevIdx < minSevIdx || !bestSev) return null;

  const cols = layout(hazop, matrix.stages);
  const col = cols.find((c) => c.id === rule.causeCategoryColumnId && c.type === 'list');
  if (!col) return null;

  const causeSide = new Set(causeSideColumns(cols).map((c) => c.id));
  const causeEntry = scenario.parent ? entries.get(scenario.parent) : undefined;
  const key = valueKey(col.id);
  const choiceId =
    causeSide.has(col.id) && causeEntry?.kind === 'cause' && causeEntry.values[key] !== undefined
      ? causeEntry.values[key]
      : scenario.values[key];
  if (!choiceId) return null;

  const choice = col.choices.find((c) => c.id === choiceId);
  if (!choice?.lopaIeId) return null;

  const lopa = lopaOf(entries);
  const ie = lopa.events.find((ev) => ev.id === choice.lopaIeId);
  if (!ie) return null;

  return {
    scenarioId,
    eventId: ie.id,
    eventName: ie.name,
    frequency: ie.value !== null && Number.isFinite(ie.value) ? String(ie.value) : '',
    causeCategoryName: choice.name,
    severityCode: bestSev.code,
    severityName: bestSev.name,
  };
}

/**
 * Values for a sheet that was just brought to LOPA. The team's cause wording always stays, even
 * when it reads like a library event; the library name only fills a blank.
 */
export function autoLopaValues(
  currentEvent: string,
  match: Pick<AutoLopaMatch, 'eventName' | 'frequency'>,
): Record<string, string> {
  const values = usualEventValues(currentEvent, match.eventName, match.frequency, []);
  if (!match.frequency) delete values[LOPA_KEY.frequency];
  return values;
}

/** Scenarios whose ratings or column values an edit or a paste changed, on themselves or on their cause. */
export function scenariosWithChangedValues(entries: Entries, changes: readonly Change[]): string[] {
  const scenarios = new Set<string>();
  const causes = new Set<string>();
  for (const { before, after } of changes) {
    if (after?.kind !== 'scenario' && after?.kind !== 'cause') continue;
    const old = before?.values ?? {};
    const changed = Object.keys({ ...old, ...after.values }).some(
      (k) => (k.startsWith('risk.') || k.startsWith('col.')) && old[k] !== after.values[k],
    );
    if (changed) (after.kind === 'cause' ? causes : scenarios).add(after.id);
  }
  if (causes.size) {
    for (const e of entries.values()) {
      if (e.kind === 'scenario' && e.parent && causes.has(e.parent)) scenarios.add(e.id);
    }
  }
  return [...scenarios];
}
