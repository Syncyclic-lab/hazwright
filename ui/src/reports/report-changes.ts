// The "Changes since last study" section: what the revalidation found, as report blocks.
// Counts first, then each node's changes. The comparison itself is in revalidation-diff.ts.
import { baselineOf, baselineTitle, changesSince } from './baseline';
import { cell, filled, hdg, pill, tbl, txt, type Block, type Cell, type Row, type Run } from './report-blocks';
import type { Study } from './report-content';
import { forNodes, isWorthListing, normalizeText, reviewCounts, type FieldChange, type RecommendationDelta, type RevalidationDiff, type ReviewChoice, type ReviewKind, type RiskDirection, type RiskRatingDelta, type RowDelta, type SafeguardDelta } from './revalidation-diff';

export type Changes = { diff: RevalidationDiff; label: string; date: string; rowCount: number; partial: boolean };

const shownHere = new WeakMap<Study, Changes | null>();
/** The comparison for the nodes this report shows, or null when no last study was loaded. */
export function changesIn(study: Study): Changes | null {
  let found = shownHere.get(study);
  if (found === undefined) {
    const baseline = baselineOf(study.entries), diff = changesSince(study.entries, study.today);
    const partial = study.nodes.length < study.index.nodes.length;
    found = baseline && diff
      ? { diff: partial ? forNodes(diff, new Set(study.nodes.map((n) => n.node.id))) : diff, ...baselineTitle(study.entries, baseline), rowCount: baseline.rowCount, partial }
      : null;
    shownHere.set(study, found);
  }
  return found;
}

export const DIRECTION_WORDS: Record<RiskDirection, string> = { increased: 'Increased', decreased: 'Decreased', changed: 'Changed', added: 'First rated', removed: 'Rating removed' };
const DIRECTION_COLORS: Partial<Record<RiskDirection, [string, string]>> = { increased: ['#fee2e2', '#991b1b'], decreased: ['#dcfce7', '#166534'] };
const REVIEW_COLORS: Partial<Record<ReviewKind, [string, string]>> = { changed: ['#fef3c7', '#92400e'], gone: ['#fee2e2', '#991b1b'], new: ['#dbeafe', '#1e40af'] };

export const lifecycleWords = (r: RecommendationDelta): string => {
  const late = r.isOverdue ? `, ${r.daysOverdue} ${r.daysOverdue === 1 ? 'day' : 'days'} overdue` : '';
  if (r.lifecycle === 'added') return `New${late}`;
  if (r.closedReason === 'removed-from-study') return 'No longer in the study';
  if (r.lifecycle === 'closed') return r.wasClosed ? 'Closed before' : 'Closed';
  return `Still open${late}`;
};

/** One line for each thing that changed on a row, ratings left out: they have a table of their own. */
export function rowChanges(row: RowDelta, guards: SafeguardDelta[]): FieldChange[] {
  return [
    ...row.changes,
    ...guards.map((g): FieldChange =>
      g.status === 'added' ? { field: 'Safeguard added', before: '', after: g.text }
      : g.status === 'removed' ? { field: 'Safeguard removed', before: g.text, after: '' }
      : { field: 'Safeguard reworded', before: g.before ?? '', after: g.text }),
  ];
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nums = (...values: number[]) => values.map((n) => cell(String(n)));

function grouped<T>(list: T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of list) { const k = key(x), l = out.get(k); if (l) l.push(x); else out.set(k, [x]); }
  return out;
}

/** "High level", then the cause, then "→ consequence". */
function rowCell(deviation: string, cause: string | undefined, consequence: string | undefined): Cell {
  const runs: Run[] = [{ text: deviation, muted: true }, { text: cause?.trim() || '(no cause written)' }];
  if (consequence?.trim()) runs.push({ text: `→ ${consequence.trim()}` });
  return { runs };
}

function reviewCell(row: RowDelta): Cell {
  const colors = row.review && REVIEW_COLORS[row.review.kind];
  const said = row.review ? (colors ? pill(...colors, row.review.name) : cell(row.review.name)) : cell('');
  return { ...said, runs: [...said.runs, ...(row.reviewNote ? [{ text: row.reviewNote, ...(colors ? { color: colors[1] } : {}) }] : [])] };
}

/** Column widths with the Review column given up when the study has none. */
const withReview = (review: boolean, widths: number[], head: string[], reviewShare: number, name = 'Review'): [number[], string[]] =>
  review ? [[...widths.map((w) => w * (1 - reviewShare)), reviewShare], [...head, name]] : [widths, head];

function summaryBlocks({ diff, label, date, rowCount, partial }: Changes, study: Study): Block[] {
  const s = diff.summary;
  const out: Block[] = [txt(`Compared with ${label}${date ? `, ${date}` : ''} (${count(rowCount, 'row')}). Compared on ${diff.asOfDate}.`)];
  if (partial) out.push(txt(`This covers the ${study.nodes.length} of ${study.index.nodes.length} nodes that are in this report, and nodes of the last study that are no longer in this one.`, { muted: true }));
  out.push(
    tbl([0.34, 0.11, 0.11, 0.11, 0.11], ['What changed', 'Added', 'Removed', 'Changed', 'Unchanged'], [
      { cells: [cell('Nodes'), ...nums(s.nodesAdded, s.nodesRemoved, s.nodesModified, s.nodesUnchanged)] },
      { cells: [cell('Rows (one for each consequence)'), ...nums(s.rowsAdded, s.rowsRemoved, s.rowsModified, s.rowsUnchanged)] },
      { cells: [cell('Safeguards, counted on each row'), ...nums(s.safeguardsAdded, s.safeguardsRemoved, s.safeguardsModified, s.safeguardsUnchanged)] },
      { cells: [cell('Recommendations'), ...nums(s.recommendationsAdded, s.recommendationsRemoved, s.recommendationsModified, s.recommendationsUnchanged)] },
    ]),
    tbl([0.34, 0.11], ['Risk ratings and recommendations', 'Number'], ([
      ['Risk ratings changed', s.riskRatingsChanged],
      ['Risk ratings increased', s.riskIncreased],
      ['Risk ratings decreased', s.riskDecreased],
      ['New recommendations', s.recommendationsAdded],
      ['Recommendations closed since the last study', s.recommendationsClosed],
      ['Recommendations still open from the last study', s.recommendationsStillOpen],
      ['Recommendations overdue, new ones included', s.recommendationsOverdue],
    ] as [string, number][]).map(([name, n]) => ({ cells: [cell(name), cell(String(n))] }))),
  );
  return out;
}

const SMALL = 0.09;
/** One line for each node: what changed in it, and how its rows were reviewed. */
function byNodeBlocks({ diff }: Changes, names: Map<string, string>): Block[] {
  const mine = grouped(diff.rows, (r) => r.nodeId ?? ''), ratings = grouped(diff.riskChanges, (r) => r.nodeId ?? '');
  const lines = diff.nodes.map((n) => ({
    n, name: n.currentId ? names.get(n.currentId)! : `${n.displayName} (no longer in the study)`,
    rows: n.currentId ? (mine.get(n.currentId) ?? []) : [], ratings: n.currentId ? (ratings.get(n.currentId)?.length ?? 0) : 0,
  }));
  const gone = diff.rows.filter((r) => !r.nodeId);
  const has = (rows: RowDelta[], status: RowDelta['status']) => rows.filter((r) => r.status === status).length;
  const total = (cells: Cell[]): Row => ({ cells: cells.map((c) => ({ ...c, runs: c.runs.map((r) => ({ ...r, bold: true })) })) });
  const out: Block[] = [
    hdg(3, 'Rows changed in each node'),
    tbl([0.4, SMALL, SMALL, SMALL, SMALL, SMALL], ['Node', 'Added', 'Removed', 'Changed', 'Unchanged', 'Ratings changed'], [
      ...lines.map(({ n, name, rows, ratings }) => ({ cells: [cell(name), ...(n.currentId ? nums(has(rows, 'added'), has(rows, 'removed'), has(rows, 'modified'), has(rows, 'unchanged'), ratings) : nums(0, n.removedCauses, 0, 0, 0))] })),
      total([cell('All nodes'), ...nums(has(diff.rows, 'added'), has(diff.rows, 'removed'), has(diff.rows, 'modified'), has(diff.rows, 'unchanged'), diff.riskChanges.length)]),
    ]),
  ];
  const { review } = diff;
  if (review) {
    const line = (rows: RowDelta[]) => { const { counts, blank } = reviewCounts(rows, review.choices); return nums(...counts, blank); };
    const share = Math.min(SMALL + 0.01, 0.6 / (review.choices.length + 1));
    out.push(
      hdg(3, `What the team marked in the ${review.column} column`),
      tbl([0.4, ...review.choices.map(() => share), share], ['Node', ...review.choices.map((c) => c.name), 'Not marked'], [
        ...lines.filter((l) => l.n.currentId).map((l) => ({ cells: [cell(l.name), ...line(l.rows)] })),
        total([cell('All nodes'), ...line(diff.rows.filter((r) => !gone.includes(r)))]),
      ]),
    );
  }
  return out;
}

function changedTable(rows: RowDelta[], guards: Map<string, SafeguardDelta[]>, review: boolean): Block {
  const out: Row[] = [];
  for (const r of rows) {
    const changes = rowChanges(r, guards.get(r.currentId!) ?? []);
    const lines = changes.length ? changes : [{ field: r.ratingChanges ? 'Rating only, see below' : 'Marked by the team', before: '', after: '' }];
    lines.forEach((c, k) => {
      const merged = lines.length === 1 ? {} : k === 0 ? { span: lines.length } : { cont: true };
      const ref: Cell = { runs: [{ text: r.currentRef ?? '', bold: true }, ...(r.baselineRef && r.baselineRef !== r.currentRef ? [{ text: `was ${r.baselineRef}`, muted: true }] : [])], ...merged };
      out.push({
        cells: [ref, { ...rowCell(r.deviationName, r.currentCause, r.currentConsequence), ...merged }, cell(c.field), cell(c.before), cell(c.after), ...(review ? [{ ...reviewCell(r), ...merged }] : [])],
        ...(lines.length > 1 && k === 0 ? { group: lines.length } : {}), ...(k > 0 ? { sub: true } : {}),
      });
    });
  }
  return tbl(...withReview(review, [0.07, 0.33, 0.14, 0.23, 0.23], ['No.', 'Row', 'What changed', 'Before', 'Now'], 0.16), out);
}

const isGone = (review: ReviewChoice | undefined) => review?.kind === 'gone';

function ratingTable(list: RiskRatingDelta[]): Block {
  const rated = (text: string, color: string | undefined) => (color ? filled(color, text, true) : cell(text, { muted: text === 'Unrated' }));
  return tbl([0.07, 0.43, 0.14, 0.12, 0.12, 0.12], ['No.', 'Row', 'Rating', 'Before', 'Now', 'Direction'], list.map((r) => {
    const colors = DIRECTION_COLORS[r.direction], word = DIRECTION_WORDS[r.direction];
    return { cells: [cell(r.ref ?? '', { bold: true }), rowCell(r.deviationName, r.causeText, r.consequence), cell(r.stageName), rated(r.beforeRating, r.beforeColor), rated(r.afterRating, r.afterColor), colors ? pill(...colors, word) : cell(word)] };
  }));
}

const LIFECYCLE_ORDER = (r: RecommendationDelta) => (r.lifecycle === 'added' ? 0 : r.lifecycle === 'overdue' ? 1 : r.lifecycle === 'open' ? 2 : r.wasClosed ? 4 : 3);

function recommendationTable(list: RecommendationDelta[], refOf: Map<string, string>, names: Map<string, string>, node: string): Block {
  const sorted = [...list].sort((a, b) => LIFECYCLE_ORDER(a) - LIFECYCLE_ORDER(b));
  return tbl([0.16, 0.38, 0.12, 0.12, 0.1, 0.12], ['Since last study', 'Recommendation', 'For rows', 'Owner', 'Due', 'Status'], sorted.map((r) => {
    const state = r.isOverdue ? pill('#fee2e2', '#991b1b', lifecycleWords(r)) : r.lifecycle === 'added' ? pill('#dbeafe', '#1e40af', lifecycleWords(r)) : cell(lifecycleWords(r));
    const no = r.currentId ? refOf.get(r.currentId) : undefined, others = r.nodeIds.filter((id) => id !== node && names.has(id)).map((id) => names.get(id)!.split(':')[0]!);
    const text: Cell = { runs: [{ text: `${no ? `${no}  ` : ''}${r.text}` }, ...(r.baselineText !== undefined ? [{ text: `Was: ${r.baselineText}`, muted: true }] : [])] };
    const rows: Cell = { runs: [...(r.refs.length ? [{ text: `${r.currentId ? '' : 'Was '}${r.refs.join(', ')}` }] : []), ...(others.length ? [{ text: `Also in ${others.join(', ')}`, muted: true }] : [])] };
    const status = !r.currentId ? r.baselineStatus : r.baselineStatus && normalizeText(r.baselineStatus) !== normalizeText(r.currentStatus) ? `${r.baselineStatus} → ${r.currentStatus}` : r.currentStatus;
    return { cells: [state, text, rows, cell(r.owner), cell(r.dueDate), cell(status)] };
  }));
}

/** Everything that changed in one node, a table for each sort of change. */
function detailBlocks({ diff }: Changes, study: Study, names: Map<string, string>): Block[] {
  const review = diff.review !== null, out: Block[] = [];
  const rows = grouped(diff.rows, (r) => r.nodeId ?? ''), ratings = grouped(diff.riskChanges, (r) => r.nodeId ?? '');
  const guards = grouped(diff.safeguards, (g) => g.rowId);
  const refOf = new Map([...study.items.values()].map((i) => [i.item.id, i.ref]));
  // A recommendation used in several nodes is told once, in the first of them.
  const firstNode = (r: RecommendationDelta) => study.nodes.find((n) => r.nodeIds.includes(n.node.id))?.node.id ?? '';
  const recs = grouped(diff.recommendations, firstNode);

  const newRows = (list: RowDelta[]) =>
    tbl(...withReview(review, [0.07, 0.15, 0.25, 0.28, 0.25], ['No.', 'Deviation', 'Cause', 'Consequence', 'Safeguards'], 0.16),
      list.map((r) => ({ cells: [cell(r.currentRef ?? '', { bold: true }), cell(r.deviationName), cell(r.currentCause ?? ''), cell(r.currentConsequence ?? ''), { runs: (guards.get(r.currentId!) ?? []).map((g) => ({ text: `• ${g.text}` })) }, ...(review ? [reviewCell(r)] : [])] })));
  const goneRows = (list: RowDelta[]) =>
    tbl([0.08, 0.16, 0.26, 0.28, 0.22], ['No.', 'Deviation', 'Cause', 'Consequence', 'Why it is listed'], list.map((r) => ({
      cells: r.status === 'removed'
        ? [cell(`was ${r.baselineRef ?? ''}`, { muted: true }), cell(r.deviationName), cell(r.baselineCause ?? ''), cell(r.baselineConsequence ?? ''), cell('Not in this study')]
        : [cell(r.currentRef ?? '', { bold: true }), cell(r.deviationName), cell(r.currentCause ?? ''), cell(r.currentConsequence ?? ''), reviewCell(r)],
    })));
  const part = (title: string, n: number, table: () => Block) => { if (n) out.push(hdg(3, `${title} (${n})`), table()); };

  for (const node of diff.nodes) {
    const id = node.currentId ?? '', gone = !node.currentId;
    const mine = gone ? diff.rows.filter((r) => !r.nodeId && r.baselineNodeId === node.baselineId) : (rows.get(id) ?? []);
    const added = mine.filter((r) => r.status === 'added' && !isGone(r.review));
    const away = mine.filter((r) => r.status === 'removed' || isGone(r.review));
    const changed = mine.filter((r) => r.status !== 'added' && r.status !== 'removed' && !isGone(r.review) && isWorthListing(r) && (r.changes.length > 0 || r.safeguardChanges > 0 || (r.review !== undefined && r.review.kind !== 'valid')));
    const nodeRatings = gone ? [] : (ratings.get(id) ?? []), nodeRecs = gone ? [] : (recs.get(id) ?? []);
    const facts = [
      node.status === 'added' ? 'This node is new.' : '',
      gone ? 'This node was in the last study and is not in this one.' : '',
      ...node.fieldChanges.map((f) => `${f.field === 'Node Name' ? 'Name' : f.field === 'Design Intent' ? 'Design intent' : f.field} was “${f.before || 'blank'}” and is now “${f.after || 'blank'}”.`),
      node.status === 'modified' && node.addedDeviations.length ? `Deviations added: ${node.addedDeviations.join(', ')}.` : '',
      node.status === 'modified' && node.removedDeviations.length ? `Deviations removed: ${node.removedDeviations.join(', ')}.` : '',
    ].filter(Boolean);
    if (!facts.length && !added.length && !away.length && !changed.length && !nodeRatings.length && !nodeRecs.length) continue;
    out.push(hdg(2, gone ? `Changes: ${node.displayName}` : `Changes in ${names.get(id)}`));
    if (facts.length) out.push(txt(facts.join('\n')));
    part('Changed rows', changed.length, () => changedTable(changed, guards, review));
    part('New rows', added.length, () => newRows(added));
    part('Rows removed or no longer applying', away.length, () => goneRows(away));
    part('Risk ratings changed', nodeRatings.length, () => ratingTable(nodeRatings));
    part('Recommendations', nodeRecs.length, () => recommendationTable(nodeRecs, refOf, names, id));
  }
  const loose = recs.get('') ?? [];
  if (loose.length) out.push(hdg(2, 'Recommendations that no node uses'), recommendationTable(loose, refOf, names, ''));
  return out;
}

export function changesBlocks(study: Study, depth: 'full' | 'summary'): Block[] {
  const changes = changesIn(study);
  if (!changes) return [];
  const names = new Map(study.nodes.map(({ node, number }) => [node.id, `Node ${number}: ${node.text.trim() || 'Unnamed'}`]));
  const detail = depth === 'full' ? detailBlocks(changes, study, names) : [];
  return [
    ...summaryBlocks(changes, study), ...byNodeBlocks(changes, names), ...detail,
    ...(depth === 'full' && !detail.length ? [txt('Nothing has changed since the last study.')] : []),
  ];
}
